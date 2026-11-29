"use client";
import { useEffect, useState, type ReactNode } from "react";
import type { OrgTree } from "@holocene/org-model";
import { HierarchyView } from "./hierarchy/hierarchy-view";
import type { AgentsPayload } from "./types";
import { RecentProjects } from "../activity/activity-view";
import { agentsTab, dateLabel, type Source } from "../activity/model";
import { useRead } from "../activity/use-read";

function Hierarchy({ agents }: { agents?: AgentsPayload }) {
  const directory = useRead<{ fixture?: string; projects: { id: string; name: string }[]; source: Source; conflicts: string[] }>("/api/modules/project-activity/registered");
  const org = useRead<OrgTree>("/api/modules/org/tree");
  const [selection, setSelection] = useState("ceo");
  return <section aria-label="Organizational hierarchy">
    {directory.data?.fixture ? <p className="activity-warning">{directory.data.fixture}</p> : null}
    <p>All canonical registered projects, including quiet projects and projects without a PM. This is not the project dependency map.</p>
    <p role="status">Registry: {directory.failure !== undefined ? `unavailable${directory.at ? ` · last good read ${dateLabel(directory.at)}` : ""}` : directory.data ? `${directory.data.source.state} · observation ${dateLabel(directory.data.source.snapshotAt)}` : "reading"} · organization: {org.failure !== undefined ? `unavailable${org.at ? ` · last good read ${dateLabel(org.at)}` : ""}` : org.data ? `read ${dateLabel(org.at)}` : "reading"}</p>
    {directory.data?.conflicts.length ? <p className="activity-warning">Conflicting registry identities omitted: {directory.data.conflicts.join(", ")}</p> : null}
    {!directory.data ? <p>No canonical project snapshot available yet; the tree below is incomplete.</p> : null}
    <HierarchyView org={org.data} agents={agents?.agents ?? []} projects={directory.data?.projects ?? []} selectedId={selection} onSelectionChange={setSelection} />
  </section>;
}
export function AgentsExperience({ agents, focused, focus }: { agents?: AgentsPayload; focused: ReactNode; focus?: string }) {
  const [chosenTab, setTab] = useState<ReturnType<typeof agentsTab>>("recent");
  const tab = focus ? "focus" : chosenTab;
  useEffect(() => { const sync = () => setTab(agentsTab(window.location.search)); sync(); window.addEventListener("popstate", sync); return () => window.removeEventListener("popstate", sync); }, []);
  return <>
    <nav className="activity-tabs" aria-label="Agents views">
      <a href="/?view=agents" aria-current={tab === "recent" ? "page" : undefined}>Recent projects</a>
      <a href="/?view=agents&agents=hierarchy" aria-current={tab === "hierarchy" ? "page" : undefined}>Hierarchy</a>
      <a href="/?view=agents&agents=focus" aria-current={tab === "focus" ? "page" : undefined}>Agent focus</a>
      <a href="/?view=projects">Project dependency map</a>
    </nav>
    {tab === "recent" ? <RecentProjects /> : tab === "hierarchy" ? <Hierarchy agents={agents} /> : focused}
  </>;
}
