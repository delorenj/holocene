import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseStatus } from "./board-model";
import { buildStrip } from "./signals-model";
import { SignalsStrip } from "./signals-view";
import { checked, live, older, signalled } from "./fixtures";
(globalThis as Record<string, unknown>).React = React;
const render = (doc: unknown) => { const result = parseStatus(doc); assert.ok(result.ok); return renderToStaticMarkup(<SignalsStrip strip={buildStrip(result.status, Date.parse(checked))} />); };
test("all served signals, blockers and unknown values render", () => {
  const html = render(signalled);
  for (const value of ["starving", "waiting", "robot", "alice", "runner", "#1", "+2 more", "lease l-abc by alice", "offline", "reading 2m ago", "no reading time", "retire suggestion", "hot", "s24", "2026-12-10T12:05:00Z"]) assert.ok(html.includes(value), value);
  assert.ok(html.indexOf("holder · lease · alice") < html.indexOf("ahead · #1"));
  assert.match(html, /<time datetime=/i);
});
test("older, empty and unnamed blockers", () => {
  assert.match(render(older), /predates signals/);
  assert.match(render(live), /No signals/);
  const html = render({ ...live, signals: { pending: [{ holds: [] }], away: [{ state: "novel", flag_at: "broken" }], future: 7 } });
  for (const value of ["blocking Holds are not named", "novel", "broken", "future", "7"]) assert.ok(html.includes(value));
});
