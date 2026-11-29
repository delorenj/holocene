"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { HubShell } from "../hub/hub-shell";
import { Brand, ThemeToggle, useTheme } from "../hub/hub-app";
import { NavIcon } from "../hub/nav-icons";
import { usePublished } from "../hub/published-video";
import { FEATURED, type FeaturedRef } from "./featured";
import { DayNavigator } from "./day-navigator";
import { CATALOG_ZONE, GROUP_BY, collectionLabel, collectionOf, dayKindLabel, dayLabel, dayOf, deepLink, isGroupBy, parseDeepLink, placeOf, sameView, sectionLabel, sectionRuns, type Category, type DayGroup, type GroupBy, type Item, type NavState, type ProjectFacet, type Section } from "./navigator-model";

type Mode = "files" | "pictures" | "video" | "days";
type ResponseData = { items?: Item[]; groups?: DayGroup[]; sections?: Section[]; facets?: { projects: ProjectFacet[] }; matched?: number; total: number; page: number; limit: number; retryAfterMs: number; excludedUnknownDates: number; complete: boolean; sources: Record<string, { ok: boolean; stale: boolean; fetchedAt?: string }> };
const types: Array<[Category, string]> = [["all", "All files"], ["images", "Images"], ["videos", "Videos"], ["audio", "Audio"], ["pdfs", "PDFs"], ["other", "Other"]];

function Preview({ item }: { item: Item }) {
  const [broken, setBroken] = useState(false);
  if (!item.mediaUrl || broken) return <div className="artifact-fallback">Preview unavailable. Open the published original below.</div>;
  if (item.category === "images") return <img loading="lazy" src={item.mediaUrl} alt={item.title} onError={() => setBroken(true)} />;
  if (item.category === "videos") return <video controls preload="none" poster={item.posterUrl} src={item.mediaUrl} onError={() => setBroken(true)} />;
  if (item.category === "audio") return <audio controls preload="none" src={item.mediaUrl} onError={() => setBroken(true)} />;
  if (item.category === "pdfs") return <div className="artifact-fallback">PDF · Open the published original to view the document.</div>;
  return <div className="artifact-fallback">Open the published original to view this file.</div>;
}

// Per-viewer convenience only: the chosen grouping survives a reload. Storage may be unavailable.
const VIEW_KEY = "holocene.artifacts.groupBy";
const readGroupBy = (): GroupBy => { try { const v = window.localStorage.getItem(VIEW_KEY); return isGroupBy(v) ? v : "none"; } catch { return "none"; } };
const writeGroupBy = (v: GroupBy) => { try { window.localStorage.setItem(VIEW_KEY, v); } catch { /* not remembered */ } };

function ItemCard({ item, zone, heading, onView }: { item: Item; zone: string; heading: "h3" | "h4"; onView: (item: Item) => void }) {
  const Heading = heading;
  return <article className="artifact-card">
    <div className="artifact-preview"><Preview key={item.id} item={item} /></div>
    <div className="artifact-card-body"><p className="artifact-meta"><span className="hub-tag">{item.category}</span> {item.project ? `${item.project} · ` : ""}{item.source}{item.variant ? ` · variant ${item.variant}` : ""}</p>
      <Heading>{item.title}</Heading>{item.description && <p>{item.description}</p>}{item.gallery && <p className="artifact-gallery-label">Gallery: {item.gallery}</p>}
      <p className="artifact-date">{item.date ? `${item.dateKind === "published" ? "Published" : "Modified"} ${new Date(item.date).toLocaleString(undefined, { timeZone: zone })}` : "Date unknown"}</p>
      <p className="artifact-place">{collectionLabel(collectionOf(item))} › {dayLabel(dayOf(item))} <span>({dayKindLabel([item.dayKind])})</span></p>
      <div className="artifact-links"><button type="button" className="artifact-view" onClick={() => onView(item)} aria-label={`View day: ${item.title}`}>View day</button><a href={item.originalUrl} target="_blank" rel="noopener noreferrer">Open original ↗</a>{item.galleryUrl && <a href={item.galleryUrl} target="_blank" rel="noopener noreferrer">Open gallery ↗</a>}</div>
    </div></article>;
}

const sectionId = (key: string) => `artifact-section-${encodeURIComponent(key)}`;
/** Scroll a section into view and move focus to its heading, so keyboard users land there too. */
function revealSection(key: string) {
  const section = document.getElementById(sectionId(key));
  section?.scrollIntoView({ block: "start" });
  section?.querySelector<HTMLElement>("h3")?.focus({ preventScroll: true });
}

const sourceTag = (state: { ok: boolean; stale: boolean }) => state.ok ? "is-cleared" : state.stale ? "is-stuck" : "is-broken";

function FeaturedEntry({ entry, zone, retry }: { entry: FeaturedRef; zone: string; retry: number }) {
  const state = usePublished<Item>(entry, zone, retry);
  const item = state.item;
  if (!item) return <article className="artifact-featured is-placeholder">
    <p role="status">{state.status === "loading" ? "Loading featured artifact…" : state.status === "missing" ? "This featured artifact is no longer in the catalog." : "Featured artifact unavailable while catalog sources are incomplete."} <a href={entry.originalUrl} target="_blank" rel="noopener noreferrer">Open the published original ↗</a></p>
  </article>;
  return <article className="artifact-featured">
    <div className="artifact-featured-media">{item.category === "videos" && item.mediaUrl
      ? <video controls playsInline preload={item.posterUrl ? "none" : "metadata"} poster={item.posterUrl} src={item.mediaUrl} aria-label={entry.title ?? item.title} />
      : <Preview item={item} />}</div>
    <div className="artifact-featured-body">
      <p className="hub-chips"><span className="hub-tag">{item.category}</span><span className="hub-chip">{item.source}{item.project ? ` · ${item.project}` : ""}</span></p>
      <h3>{entry.title ?? item.title}</h3>
      {entry.note ? <p>{entry.note}</p> : null}
      {item.description && item.description !== entry.note && item.description.toLowerCase() !== (entry.title ?? item.title).toLowerCase() && item.description !== item.title ? <p>{item.description}</p> : null}
      <p className="artifact-date">{item.date ? `${item.dateKind === "published" ? "Published" : "Modified"} ${new Date(item.date).toLocaleString(undefined, { timeZone: zone })}` : "Date unknown"}</p>
      <div className="artifact-links"><a href={item.originalUrl} target="_blank" rel="noopener noreferrer">Open share page ↗</a></div>
    </div>
  </article>;
}

export function ArtifactsApp() {
  const [theme, toggleTheme] = useTheme();
  const [search, setSearch] = useState("");
  const [type, setType] = useState<Category>("all");
  const [mode, setMode] = useState<Mode>("files");
  const [project, setProject] = useState("");
  const [groupBy, setGroupBy] = useState<GroupBy>("none");
  const [projects, setProjects] = useState<ProjectFacet[]>([]);
  // A section chip on another page sets this; the section scrolls into view once that page renders.
  const pendingSection = useRef<string | undefined>(undefined);
  useEffect(() => { setGroupBy(readGroupBy()); }, []);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const forceRefresh = useRef(false);
  const requestGeneration = useRef(0);
  const refresh = () => { forceRefresh.current = true; setRetry((v) => v + 1); };
  const [data, setData] = useState<ResponseData>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [zone, setZone] = useState<{ name: string; fallback: boolean }>({ name: "UTC", fallback: true });
  // HOLOC-69: the day navigator lives in the URL (?project=&day=&artifact=&file=) so every view is a
  // stable deep link and Back closes it. `pushed` is true when this page opened it with pushState.
  const [nav, setNav] = useState<NavState>();
  const pushed = useRef(false);
  useEffect(() => {
    const sync = () => { const next = parseDeepLink(window.location.search); setNav((prior) => sameView(prior, next) ? prior : next); if (!next) pushed.current = false; };
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  const openDay = (state: NavState) => {
    try { window.history.pushState(null, "", deepLink(state)); pushed.current = true; } catch { /* state still opens */ }
    setNav(state);
  };
  const moveDay = (state: NavState) => {
    try { window.history.replaceState(null, "", deepLink(state)); } catch { /* state still moves */ }
    setNav(state);
  };
  const closeDay = () => {
    if (pushed.current) { pushed.current = false; window.history.back(); return; }
    try { window.history.replaceState(null, "", "/artifacts"); } catch { /* closes anyway */ }
    setNav(undefined);
  };
  useEffect(() => {
    try {
      const name = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (name) { new Intl.DateTimeFormat("en-US", { timeZone: name }); setZone({ name, fallback: false }); }
    } catch { /* UTC is explicitly shown below */ }
  }, []);
  useEffect(() => {
    const generation = ++requestGeneration.current;
    if ((from && !to) || (!from && to)) { setError("Choose both start and end dates (the same date for one day)."); setLoading(false); return; }
    if (from && to && from > to) { setError("The end date must not be before the start date."); setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true); setError("");
    const params = new URLSearchParams({ search, type: mode === "pictures" ? "images" : mode === "video" ? "videos" : type, page: String(page), zone: zone.name });
    if (mode === "days") params.set("group", "days");
    else if (groupBy !== "none") params.set("groupBy", groupBy);
    if (project) params.set("project", project);
    if (from && to) { params.set("from", from); params.set("to", to); }
    const timer = setTimeout(() => {
      if (forceRefresh.current) { params.set("refresh", "1"); forceRefresh.current = false; }
      fetch(`/api/artifacts/catalog?${params}`, { cache: "no-store", signal: controller.signal })
        .then(async (response) => { if (!response.ok) throw Error(response.status === 401 ? "Catalog access denied." : "Catalog unavailable. Try again."); return response.json() as Promise<ResponseData>; })
        .then((result) => { if (!controller.signal.aborted && generation === requestGeneration.current) { setData(result); if (result.facets) setProjects(result.facets.projects); setLoading(false); } })
        .catch((reason: unknown) => { if (!controller.signal.aborted && generation === requestGeneration.current) { setError(reason instanceof Error ? reason.message : "Catalog unavailable. Try again."); setLoading(false); } });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [search, type, mode, project, groupBy, from, to, page, zone.name, retry]);
  useEffect(() => {
    const key = pendingSection.current;
    if (loading || !key) return;
    pendingSection.current = undefined;
    revealSection(key);
  }, [loading, data]);
  useEffect(() => {
    if (!data || data.complete || error || loading) return;
    const timer = setTimeout(refresh, Math.max(1000, data.retryAfterMs + 100));
    return () => clearTimeout(timer);
  }, [data, error, loading]);
  const updateSearch = (v: string) => { setSearch(v); setPage(1); };
  const changeMode = (v: Mode) => { setMode(v); setPage(1); };
  const typeEnabled = mode === "files" || mode === "days";
  const groupEnabled = mode !== "days";
  const grouping = groupEnabled && groupBy !== "none" ? groupBy : undefined;
  const changeGroupBy = (v: GroupBy) => { setGroupBy(v); writeGroupBy(v); setPage(1); };
  // Keep a chosen project listed even if the latest catalog no longer has it, so the filter stays visible.
  const projectOptions = project && !projects.some((p) => p.collection === project) ? [...projects, { collection: project, count: 0 }] : projects;
  const viewItem = (item: Item) => openDay(placeOf(item));
  const jumpTo = (section: Section, offset: number) => {
    if (!data) return;
    const target = Math.floor(offset / data.limit) + 1;
    if (target === page) { revealSection(section.key); return; }
    pendingSection.current = section.key;
    setPage(target);
  };
  return <main className="hub-root artifacts-shell" data-theme={theme}>
    <HubShell current="artifacts"><Brand /><div className="hub-header-end"><ThemeToggle theme={theme} onToggle={toggleTheme} /></div></HubShell>
    <div className="artifact-content" id="hub-content" tabIndex={-1}><div className="artifact-heading"><p className="hub-label">Published library</p><h1>Artifacts</h1><p>Files in MinIO and video publications in R2, together.</p></div>
    {FEATURED.length ? <section className="hub-panel artifact-featured-panel" aria-labelledby="artifacts-featured">
      <div className="hub-panel-head"><NavIcon name="genesis" /><h2 id="artifacts-featured">Featured</h2><span className="hub-panel-count">{FEATURED.length}<span className="hub-sr-only"> pinned</span></span><span className="hub-panel-meta">pinned by published URL · plays from R2</span></div>
      <div className="hub-panel-body artifact-featured-list">{FEATURED.map((entry) => <FeaturedEntry key={entry.originalUrl} entry={entry} zone={zone.name} retry={retry} />)}</div>
    </section> : null}
    <section className="hub-panel artifact-browse" aria-labelledby="artifacts-browse">
    <div className="hub-panel-head is-quiet"><NavIcon name="settings" /><h2 id="artifacts-browse">Browse</h2><span className="hub-panel-meta">search, project, type, grouping and date filters</span></div>
    <div className="artifact-controls" aria-label="Browse artifacts" role="group">
      <div className="artifact-modes" aria-label="Gallery mode">
        {([["files", "All files"], ["pictures", "Picture gallery"], ["video", "Video gallery"], ["days", "Project days"]] as const).map(([id, text]) => <button key={id} type="button" aria-pressed={mode === id} onClick={() => changeMode(id)}>{text}</button>)}
      </div>
      <div className="artifact-filters">
        <label>Search metadata<input value={search} placeholder="Title, filename or description" onChange={(event) => updateSearch(event.target.value)} /></label>
        <label>Project<select value={project} onChange={(event) => { setProject(event.target.value); setPage(1); }}>
          <option value="">All projects</option>
          {projectOptions.map((p) => <option key={p.collection} value={p.collection}>{collectionLabel(p.collection)} ({p.count})</option>)}
        </select></label>
        <label>Type<select disabled={!typeEnabled} value={typeEnabled ? type : mode === "pictures" ? "images" : "videos"} onChange={(event) => { setType(event.target.value as Category); setPage(1); }}>{types.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <label>Group by<select disabled={!groupEnabled} value={groupEnabled ? groupBy : "fixed"} onChange={(event) => { if (isGroupBy(event.target.value)) changeGroupBy(event.target.value); }}>{groupEnabled ? GROUP_BY.map(([id, name]) => <option key={id} value={id}>{name}</option>) : <option value="fixed">Project and day (fixed)</option>}</select></label>
        <label>From<input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(1); }} /></label>
        <label>Through<input type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(1); }} /></label>
        <button type="button" onClick={() => { setFrom(""); setTo(""); setPage(1); }}>Clear dates</button>
      </div>
      <p className="artifact-timezone">Dates use {zone.name}{zone.fallback ? " (UTC fallback; browser timezone unavailable)" : " (browser timezone)"}. Each selected day includes local midnight, excluding midnight of the following day. Items without a known date are excluded from date filters. Project days follow {CATALOG_ZONE}: a dated folder gives the published day; older session folders, share links and videos without published metadata use the day they were last modified.</p>
    </div></section>
    <section className="hub-panel artifact-results-panel" aria-labelledby="artifacts-results">
    <div className="hub-panel-head"><NavIcon name="artifacts" /><h2 id="artifacts-results">Results</h2>{!loading && data && !error ? <span className="hub-panel-count">{data.total}<span className="hub-sr-only"> {data.total === 1 ? "result" : "results"}</span></span> : null}<span className="hub-panel-meta">{mode === "files" ? "all published files" : mode === "pictures" ? "picture gallery" : mode === "video" ? "video gallery" : "project days with matches"}{project ? ` · ${collectionLabel(project)}` : ""}{grouping ? ` · by ${GROUP_BY.find(([id]) => id === grouping)![1].toLowerCase()}` : ""}</span></div>
    <div className="artifact-results" aria-live="polite">
      {error && <div className="artifact-alert" role="alert">{error} <button type="button" onClick={refresh}>Retry</button></div>}
      {loading && <p>Loading catalog…</p>}
      {!loading && data && !error && <>
        <div className="artifact-status"><strong>{data.groups ? `${data.total} ${data.total === 1 ? "day" : "days"} · ${data.matched ?? 0} ${data.matched === 1 ? "artifact" : "artifacts"}` : `${data.total} ${data.total === 1 ? "result" : "results"}`}</strong><button type="button" onClick={refresh}>Refresh sources</button></div>
        <ul className="artifact-sources">{Object.entries(data.sources).map(([name, state]) => <li key={name} className="hub-chip"><span className={`hub-tag ${sourceTag(state)}`}>{state.ok ? "ok" : state.stale ? "stale" : "down"}</span> {name}: {state.ok ? "available" : state.stale ? "unavailable · showing cached snapshot" : "unavailable"}{state.fetchedAt ? ` · fetched ${new Date(state.fetchedAt).toLocaleString()}` : " · no snapshot"}</li>)}</ul>
        {!data.complete && <p className="artifact-alert">{Object.values(data.sources).some((s) => s.ok || s.stale) ? "Results are incomplete. One or more sources are unavailable; cached items may be stale." : "All sources are unavailable. No current catalog could be loaded."} Retrying automatically while this page is open; Refresh sources retries now.</p>}
        {data.excludedUnknownDates > 0 && <p>{data.excludedUnknownDates} undated items excluded by the date filter.</p>}
        {!(data.items ?? data.groups ?? []).length && <p className="artifact-empty">{data.complete ? "No artifacts match these filters." : "No results from the available sources. Other sources may still contain matches."}</p>}
        {data.groups ? <div className="artifact-grid artifact-days">{data.groups.map((group) => <article className="artifact-card artifact-day" key={`${group.collection}|${group.day}`}>
          <div className="artifact-card-body"><p className="artifact-meta"><span className="hub-tag">{collectionLabel(group.collection)}</span> {dayKindLabel(group.dayKinds)}</p>
            <h3>{dayLabel(group.day)}</h3>
            <p className="artifact-date">{group.matched === group.count ? `${group.count} ${group.count === 1 ? "artifact" : "artifacts"}` : `${group.matched} of ${group.count} artifacts match`}</p>
            <ul className="artifact-day-titles">{group.titles.map((title) => <li key={title}>{title}</li>)}</ul>
            <div className="artifact-links"><button type="button" className="artifact-view" onClick={() => openDay({ project: group.collection, day: group.day })}>View day</button>{group.hubUrl ? <a href={group.hubUrl} target="_blank" rel="noopener noreferrer">Published day index ↗</a> : null}</div>
          </div></article>)}</div> : null}
        {data.items && grouping && data.sections && data.sections.length > 1 ? <nav className="artifact-section-index" aria-label="Jump to section">{data.sections.reduce<{ offset: number; chips: ReactNode[] }>((acc, section) => {
          const offset = acc.offset;
          acc.chips.push(<button key={section.key} type="button" onClick={() => jumpTo(section, offset)}>{sectionLabel(section.key, grouping)} <span>{section.count}<span className="hub-sr-only"> {section.count === 1 ? "artifact" : "artifacts"}</span></span></button>);
          return { offset: offset + section.count, chips: acc.chips };
        }, { offset: 0, chips: [] }).chips}</nav> : null}
        {data.items && grouping ? <div className="artifact-sections">{sectionRuns(data.items, grouping, data.sections).map((run, index) => <section className="artifact-section" key={`${run.key}|${index}`} id={sectionId(run.key)} aria-labelledby={`artifact-section-head-${index}`}>
          <header className="artifact-section-head"><h3 id={`artifact-section-head-${index}`} tabIndex={-1}>{run.label}</h3><span className="hub-panel-count">{run.total}<span className="hub-sr-only"> {run.total === 1 ? "artifact" : "artifacts"}</span></span>{run.items.length < run.total ? <span className="artifact-section-note">{run.items.length} on this page</span> : null}</header>
          <div className={`artifact-grid ${mode !== "files" ? "is-gallery" : ""}`}>{run.items.map((item) => <ItemCard key={item.id} item={item} zone={zone.name} heading="h4" onView={viewItem} />)}</div>
        </section>)}</div> : null}
        {data.items && !grouping ? <div className={`artifact-grid ${mode !== "files" ? "is-gallery" : ""}`}>{data.items.map((item) => <ItemCard key={item.id} item={item} zone={zone.name} heading="h3" onView={viewItem} />)}</div> : null}
        {data.total > data.limit && <nav className="artifact-pagination" aria-label="Result pages"><button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span>Page {page} of {Math.ceil(data.total / data.limit)}</span><button disabled={page * data.limit >= data.total} onClick={() => setPage(page + 1)}>Next</button></nav>}
      </>}
    </div></section></div>
    {nav ? <DayNavigator state={nav} theme={theme} onNavigate={moveDay} onClose={closeDay} /> : null}
  </main>;
}
