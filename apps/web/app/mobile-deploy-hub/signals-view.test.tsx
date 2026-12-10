import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseStatus } from "./board-model";
import { buildStrip } from "./signals-model";
import { SignalsStrip } from "./signals-view";
import { checked, live, older, signalled } from "./fixtures";
(globalThis as Record<string, unknown>).React = React;
const render = (doc: unknown, now = Date.parse(checked)) => { const result = parseStatus(doc); assert.ok(result.ok); return renderToStaticMarkup(<SignalsStrip strip={buildStrip(result.status, now)} />); };
test("all served signals, blockers and unknown values render", () => {
  const html = render(signalled);
  for (const value of ["starving", "waiting", "robot", "alice", "runner", "#1", "+2 more", "lease l-abc by alice", "offline", "reading 2m ago", "no reading time", "retire suggestion", "hot", "s24", "2026-12-10T12:05:00Z"]) assert.ok(html.includes(value), value);
  assert.match(html, /Starving 1 · Pending 2 · Away 1 · Retire 1 · Other 1 · 1 listed, not yet due/);
  const holderLine = html.match(/<li>holder · lease · alice · test · until <time datetime="2026-12-10T12:05:00Z">2026-12-10T12:05:00Z<\/time><\/li>/i);
  assert.ok(holderLine);
  const holder = html.indexOf(holderLine[0]);
  const ahead = html.indexOf("ahead · #1 · job · runner");
  assert.ok(holder >= 0);
  assert.ok(ahead >= 0);
  assert.ok(holder < ahead);
  assert.match(html, /<li><strong>S26 \(s26\)<\/strong> <span[^>]*>starving<\/span>[^<]*claimant robot · holder starving-claimant/);
  assert.match(html, /<time datetime=/i);
});
test("starving and pending fields retain labels even when other fields are absent", () => {
  const html = render({ ...live, signals: {
    starving: [{ pool: "emulators", lock: "adb", lease_id: "l-1", request: "r-1", claimant: { repo: "o/app", run: "5" } }],
    pending: [{ host: "linux", event_id: "e-1", lock: "adb", repo: "o/app", run: "5", job: "build" }],
  } });
  assert.match(html, /pool emulators · lock adb · lease l-1 · request r-1 · repo o\/app · run 5/);
  assert.match(html, /host linux · event e-1 · lock adb · repo o\/app · run 5 · job build/);
  assert.doesNotMatch(html, /claimant null|holder null|host null/);
});
test("away and retire labels change at the served threshold", () => {
  const doc = { ...live, signals: { away: [{ resource: "away-test", flag_at: checked }], retire: [{ resource: "retire-test", suggest_at: checked }] } };
  const before = render(doc, Date.parse(checked) - 1);
  assert.match(before, /away-test<\/strong> <span[^>]*>watching<\/span>/);
  assert.match(before, /retire-test<\/strong> <span[^>]*>watching<\/span>/);
  assert.match(before, /Away 0 · Retire 0 · Other 0 · 2 listed, not yet due/);
  const at = render(doc, Date.parse(checked));
  assert.match(at, /away-test<\/strong> <span[^>]*>away<\/span>/);
  assert.match(at, /retire-test<\/strong> <span[^>]*>retire suggestion<\/span>/);
  assert.match(at, /Away 1 · Retire 1/);
});
test("older, empty and unnamed blockers", () => {
  assert.match(render(older), /predates signals/);
  assert.match(render(live), /No signals/);
  const html = render({ ...live, signals: { pending: [{ holds: [] }, { holds: [], blocked_by: "x" }], away: [{ state: "novel", flag_at: "broken" }], future: 7 } });
  for (const value of ["blocking Holds are not named", "blocked by x", "novel", "broken", "future", "7"]) assert.ok(html.includes(value));
});
