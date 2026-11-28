// The canonical project list the Candybar project picker offers (GET /api/modules/projects).

export type ProjectChoice = { id: string; name: string };
export type Loaded = { ok: true; projects: ProjectChoice[] } | { ok: false; error: string };

let shared: Promise<Loaded> | undefined;
/** One registry read per page load, shared by every open panel; a failed read is tried again next time. */
export function loadProjects(fetcher: typeof fetch = fetch): Promise<Loaded> {
  shared ??= fetcher("/api/modules/projects", { cache: "no-store" })
    .then(async (res) => {
      const body = (await res.json().catch(() => ({}))) as { projects?: unknown; error?: unknown };
      if (!res.ok || !Array.isArray(body.projects)) return { ok: false as const, error: typeof body.error === "string" ? body.error : `HTTP ${res.status}` };
      const projects = body.projects.filter((p): p is ProjectChoice => !!p && typeof (p as ProjectChoice).id === "string" && typeof (p as ProjectChoice).name === "string");
      return { ok: true as const, projects };
    })
    .catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }))
    .then((r) => { if (!r.ok) shared = undefined; return r; });
  return shared;
}

/** The options to offer: the registry's projects, plus the current one when the registry no longer lists it. */
export function pickerOptions(projects: ProjectChoice[], current: ProjectChoice | undefined): ProjectChoice[] {
  return current && !projects.some((p) => p.id === current.id) ? [current, ...projects] : projects;
}


/** Tests only: forget the shared read. */
export function resetProjects() { shared = undefined; }
