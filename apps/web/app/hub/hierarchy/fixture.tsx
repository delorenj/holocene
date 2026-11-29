import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { merge } from "@holocene/org-model";
import { HierarchyView } from "./hierarchy-view";
import type { HierarchyInput } from "./model";

const names = ["director", "quiet", "nested", "commercial", "unmapped"];
const agents = names.map((id) => ({ agentId: id, displayName: ({ director: "Platform director", quiet: "Quiet project manager", nested: "Reporting leaf", commercial: "Commercial director", unmapped: "Unmapped agent" } as Record<string, string>)[id], repo: id, projectPath: `/fixture/${id}` }));
const generatedAt = "2026-11-28T12:00:00.000Z";
const organization = merge({ config: { ceo: { display_name: "Jarad" }, departments: [{ id: "platform", name: "Platform", manager: "director", members: ["quiet", "nested"] }, { id: "commercial", name: "Commercial", manager: "commercial" }] }, agents, generatedAt, source: "Deterministic Phase C fixture (not live)" });
const joined: HierarchyInput["agents"] = agents.map((a) => ({ id: a.agentId, name: a.displayName, reportsTo: a.agentId === "quiet" ? "director" : a.agentId === "nested" ? "quiet" : "ceo", reportsBasis: "recorded", project: a.agentId === "unmapped" ? undefined : { id: a.agentId === "quiet" ? "quiet-project" : a.agentId, name: `${a.displayName} project`, repoPath: a.projectPath, indexed: true, basis: "project_path" } }));
const canonical = [...joined.flatMap((a) => a.project ? [{ id: a.project.id, name: a.project.name }] : []), { id: "no-pm", name: "Registered project without a PM" }];
function Fixture() {
  const [dataset, setDataset] = useState("normal");
  const [growth, setGrowth] = useState(0);
  const [selected, setSelected] = useState("ceo");
  const [hidden, setHidden] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [night, setNight] = useState(false);
  const [reparented, setReparented] = useState(false);
  const currentOrg = reparented ? merge({ config: { departments: [{ id: "platform", name: "Platform", manager: "director", members: ["quiet"] }, { id: "commercial", name: "Commercial", manager: "commercial", members: ["nested"] }] }, agents, generatedAt, source: "Authoritative reparenting fixture (not live)" }) : organization;
  const currentAgents = reparented ? joined.map((a) => a.id === "nested" ? { ...a, reportsTo: "commercial" } : a) : joined;
  let data: HierarchyInput = { org: currentOrg, agents: currentAgents, projects: [...canonical, ...Array.from({ length: growth }, (_, i) => ({ id: `added-${i}`, name: `Added quiet project ${i}` }))] };
  if (dataset === "empty") data = { org: merge({ config: { ceo: { display_name: "Jarad" } }, agents: [], generatedAt, source: "empty fixture" }), agents: [], projects: [] };
  if (dataset === "missing") data = { ...data, org: undefined };
  if (dataset === "wide") data = { ...data, projects: [...data.projects, ...Array.from({ length: 80 }, (_, i) => ({ id: `wide-${i}`, name: `Quiet canonical project ${i}` }))] };
  if (dataset === "deep") {
    const chain = Array.from({ length: 18 }, (_, i) => ({ agentId: `chain-${i}`, displayName: `Reporting level ${i}`, projectPath: `/fixture/chain-${i}`, repo: `chain-${i}` }));
    data = {
      org: merge({ config: { departments: [{ id: "deep", name: "Deep reporting", manager: "chain-0", members: chain.slice(1).map((a) => a.agentId) }] }, agents: chain, generatedAt, source: "deep fixture" }),
      agents: chain.map((a, i) => ({ id: a.agentId, name: a.displayName, reportsTo: i ? `chain-${i - 1}` : "ceo", reportsBasis: "recorded" })),
      projects: []
    };
  }
  return <main className="fixture" data-theme={night ? "night" : "day"}>
    <header><h1>Hierarchy · Phase C candidate</h1><p>Deterministic fixtures only. No live API, collectors, Send or operational controls. <code id="candidate">{document.documentElement.dataset.candidate}</code></p></header>
    <div className="fixture-controls">
      <label>Fixture <select aria-label="Fixture" value={dataset} onChange={(e) => setDataset(e.target.value)}>{["normal", "wide", "deep", "empty", "missing"].map((d) => <option key={d}>{d}</option>)}</select></label>
      <button onClick={() => setGrowth((g) => g + 1)}>Add canonical project</button>
      <button onClick={() => setSelected("not-a-known-id")}>Unknown selection</button>
      <button onClick={() => setHidden((h) => !h)}>{hidden ? "Show canvas container" : "Hide canvas container"}</button>
      <button onClick={() => setNarrow((v) => !v)}>Toggle outer sidebar</button>
      <button onClick={() => setNight((v) => !v)}>Toggle night theme</button>
      <button onClick={() => setSelected("agent:nested")}>Select reporting branch externally</button>
      <button onClick={() => setReparented((v) => !v)}>Toggle reporting parent</button>
      <button onClick={() => { setReparented(false); setDataset("normal"); setSelected("ceo"); }}>Reset R1 fixture</button>
    </div>
    <div style={{ display: hidden ? "none" : "block", maxWidth: narrow ? "70%" : "100%" }}>
      <HierarchyView {...data} selectedId={selected} onSelectionChange={setSelected} />
    </div>
  </main>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
