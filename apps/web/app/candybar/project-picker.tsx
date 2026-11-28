"use client";

import { useEffect, useState } from "react";
import { postAction } from "./candybar-api";
import { loadProjects, pickerOptions, type Loaded, type ProjectChoice } from "./project-choices";
import type { CandybarRow } from "./types";

// The operator's own project for a candybar (steward-contract.md: a manual project). Choices are the canonical
// PJangler projects (GET /api/modules/projects); the API resolves the id again before it writes, so the name stored is
// always the registry's. The steward keeps a manual project when it enriches again.

const UNSET = "";
const HOW = { ledger: "from the ledger", jev: "from the journal", manual: "set by you" } as const;

export function ProjectPicker({ c, onChanged }: { c: CandybarRow; onChanged: () => void }) {
  const current = c.profile?.project ?? undefined;
  const [loaded, setLoaded] = useState<Loaded | undefined>();
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ error?: string; done?: string } | undefined>();
  useEffect(() => {
    let live = true;
    void loadProjects().then((r) => { if (live) setLoaded(r); });
    return () => { live = false; };
  }, []);

  const choose = async (value: string) => {
    if (value === (current?.id ?? UNSET)) return;
    setSaving(true);
    setNote(undefined);
    const r = await postAction(c.id, "project", { projectId: value === UNSET ? null : value });
    setSaving(false);
    if (!r.ok) return setNote({ error: `Not changed: ${r.error}` });
    const name = (r.body.project as ProjectChoice | null)?.name;
    setNote({ done: name ? `Now in ${name}.` : "Now unclassified." });
    onChanged();
  };

  const selectId = `cb-project-${c.id}`;
  const options = loaded?.ok ? pickerOptions(loaded.projects, current) : current ? [current] : [];
  return (
    <span className="cb-project-pick">
      <label className="cb-sr-only" htmlFor={selectId}>Project for {c.name}</label>
      <select
        id={selectId}
        className="cb-select"
        value={current?.id ?? UNSET}
        disabled={saving || !loaded?.ok}
        aria-busy={saving || !loaded ? true : undefined}
        onChange={(e) => void choose(e.target.value)}
      >
        <option value={UNSET}>Unclassified</option>
        {options.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      {current && !note ? <span className="cb-project-how">{HOW[current.method]}</span> : null}
      {loaded && !loaded.ok ? <span className="cb-project-how is-warn">Projects could not be read ({loaded.error}).</span> : null}
      {note ? <span className={`cb-project-how${note.error ? " is-warn" : ""}`} role="status">{note.error ?? note.done}</span> : null}
    </span>
  );
}
