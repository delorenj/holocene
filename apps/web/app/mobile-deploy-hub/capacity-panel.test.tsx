import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { act, create } from "react-test-renderer";
import { parseTarget, parseUtilisation } from "./capacity-model";
import { CapacityPanel, CapacityTargetView, UtilisationView } from "./capacity-panel";
import { capacityAnswer, capacityPredates, lowDataTarget, phonePoolTarget, s26Target, unstableTarget, utilisationAnswer } from "./fixtures";

const g = globalThis as Record<string, unknown>;
g.React = React;
g.IS_REACT_ACT_ENVIRONMENT = true;
const target = (raw: Record<string, unknown>) => renderToStaticMarkup(<CapacityTargetView target={parseTarget(raw)} />);
const rowsOf = (html: string) => [...html.matchAll(/<tr><th scope="row">([^<]*)<\/th><td>([^<]*)<\/td><td>([^<]*)<\/td><\/tr>/g)];

test("the phone Pool shows UJ-4: measured waits, the replayed range at one more, savings, pinned demand and the method notes", () => {
  const html = target(phonePoolTarget);
  for (const text of [
    "One more device saves 3.5–4.4 hours of waiting per week",
    "Pinned demand: 80 of 230 arrivals (35%) named one device and cannot move to a new one.",
    "Membership is read from current Registry attributes",
    "Method: btr · warm-up 24 h · 15 traces · 2 scenarios",
    "arrivals 230 · holds 212 · flexible 150 · pinned 80 · censored 2",
    "hub job 4",
    "Model: erlang-c-allen-cunneen, offered 1.31 erlangs",
  ]) assert.ok(html.includes(text), text);
  const rows = rowsOf(html);
  assert.ok(rows.length >= 14);
  // low_data and pinned_share sit beside every figure.
  assert.ok(rows.every((r) => r[3] === "enough data · pinned 35%"));
  assert.ok(rows.some((r) => r[1] === "Measured wait mean" && r[2] === "9m"));
  assert.ok(rows.some((r) => r[1] === "Replayed wait mean with one more" && r[2] === "1m–2m"));
  assert.ok(rows.some((r) => r[1] === "Modelled wait mean with one more" && r[2] === "1m 24s"));
  assert.ok(rows.some((r) => r[1] === "Hold variance" && r[2] === "27.78 min²"));
  // The headline, the model line and the chart carry the same qualifiers as the rows.
  assert.equal((html.match(/\(enough data · pinned 35%\)/g) ?? []).length, 2);
  assert.match(html, /<figcaption>[^]*enough data · pinned 35%<\/figcaption>/);
  assert.ok(html.includes("the hub answered at") === false, "a target alone has no answer time");
});

test("the wait history plots each bucket with its size, and the starved and pending entries list with their times", () => {
  const html = target(phonePoolTarget);
  assert.match(html, /Wait history, buckets of 1 d/);
  assert.equal((html.match(/<rect /g) ?? []).length, 2, "a bucket with no wait draws no bar");
  assert.match(html, /<title>2026-12-09T00:00:00.000Z: 19 arrivals, mean 11m, p95 40m, 1 starved<\/title>/);
  assert.match(html, /agent@big-chungus · agent · pool phone · lease l-0123456789ab · linux · since <time[^>]*>2026-12-09T10:00:00.000Z<\/time> · starving at <time[^>]*>2026-12-09T10:20:00.000Z<\/time> · ended <time/);
  assert.match(html, /delorenj\/tower · run 48500000001 · job deliver · lock adb · linux · at <time[^>]*>2026-12-09T11:00:00.000Z<\/time> · open · blocked by holder · lease · agent@big-chungus · l-aaaaaaaaaaaa · qa/);
  assert.match(target({ ...phonePoolTarget, bucket_ms: 3_600_000 }), /buckets of 1 h/);
  // A readable equivalent of the chart: the range, the scale and every bucket's values.
  assert.match(html, /<time dateTime="2026-12-08T00:00:00.000Z">2026-12-08T00:00:00.000Z<\/time> to <time dateTime="2026-12-10T00:00:00.000Z">[^<]*<\/time> · top of scale 40m/);
  assert.match(html, /<summary>Bucket values<\/summary>/);
  assert.match(html, /<td>19<\/td><td>11m<\/td><td>40m<\/td><td>1<\/td>/);
});

test("low data: replayed range, no point number, qualifiers on every row, an unknown flag as text", () => {
  const html = target(lowDataTarget);
  assert.match(html, /Low data: replayed range only, no point estimate/);
  assert.doesNotMatch(html, /Modelled wait/);
  assert.doesNotMatch(html, /16m|1m 51s/, "the served-but-invalid model figures never render");
  assert.ok(rowsOf(html).every((r) => r[3] === "low data · pinned 66.67%"));
  assert.match(html, /<span class="hub-tag is-broken" title="brand-new-flag">brand-new-flag<\/span>/);
  assert.match(html, /<span class="hub-tag is-stuck" title="low-data">low data<\/span>/);
});

test("the phone Pool names each member's pinned arrivals from that member's own estimate", () => {
  const all = [phonePoolTarget, s26Target, lowDataTarget].map(parseTarget);
  assert.match(renderToStaticMarkup(<CapacityTargetView target={all[0]} all={all} />), /By member, from each one&#x27;s own estimate below: s24 12 of 18 arrivals pinned · s26 80 of 80 arrivals pinned\./);
});

test("no flexible demand is the headline; an unstable model reads no steady state with a transient replay", () => {
  assert.match(target(s26Target), /mdh-capacity-headline is-none">No flexible demand: every arrival named one device/);
  const html = target(unstableTarget);
  assert.match(html, /Model: no steady state at c=2 \(offered 2.4 erlangs, needs ≥ 3\)/);
  assert.doesNotMatch(html, /Modelled wait/);
  assert.match(html, /1h–2h \(transient\)/);
});

test("utilisation lists each Resource's five classes as share and duration, slots under their Pool", () => {
  const parsed = parseUtilisation(utilisationAnswer);
  assert.equal(parsed.state, "ok");
  if (parsed.state !== "ok") return;
  const html = renderToStaticMarkup(<UtilisationView value={parsed.value} />);
  assert.match(html, /S26 · phone · linux<\/th><td>50% \(7d\)<\/td><td>25% \(3d 12h\)<\/td><td>12.5% \(1d 18h\)<\/td><td>6.25% \(21h\)<\/td><td>6.25% \(21h\)<\/td>/);
  assert.match(html, /the hub answered at <time/);
  assert.match(html, /emulator emulator-1<\/th><td>50%/);
  const partial = parseUtilisation({ ...utilisationAnswer, utilisation: { ...utilisationAnswer.utilisation, partial: true, synced_through: { linux: "2026-12-10T12:00:00.000Z", mac: null } } });
  if (partial.state === "ok") assert.match(renderToStaticMarkup(<UtilisationView value={partial.value} />), /Partial: a peer&#x27;s log may not cover the window.*mac synced through never/);
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
async function mountPanel(answer: (url: string) => Response) {
  const requests: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    requests.push(String(input));
    return answer(String(input));
  }) as typeof fetch;
  let page!: ReturnType<typeof create>;
  await act(async () => {
    page = create(<CapacityPanel fetchImpl={fetchImpl} />);
  });
  const settle = () => act(async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); });
  const button = (label: string) => page.root.find((n) => n.type === "button" && n.children.join("") === label);
  const text = () => JSON.stringify(page.toJSON());
  return { page, requests, settle, button, text };
}

test("an older hub: the capacity half says the hub predates it and utilisation still renders", async () => {
  const p = await mountPanel((url) => json(url.includes("/capacity?") ? capacityPredates : utilisationAnswer));
  assert.equal(p.requests.length, 0, "closed reads nothing");
  await act(async () => p.button("History and capacity").props.onClick());
  await p.settle();
  assert.deepEqual(p.requests, ["/api/modules/mobile-deploy-hub/capacity?window=14", "/api/modules/mobile-deploy-hub/utilisation?window=14"]);
  assert.match(p.text(), /The hub predates the capacity estimate/);
  assert.match(p.text(), /S26 · phone · linux/);
  await act(async () => p.page.unmount());
});

test("one half down shows its problem, the other renders; a stale copy says how old it is", async () => {
  const stale = { ...capacityAnswer, source: { ...capacityAnswer.source, value: "stale", down: true, ageSeconds: 90, detail: "connect ECONNREFUSED" } };
  const p = await mountPanel((url) =>
    url.includes("/utilisation?") ? json({ code: "MDH_HUB_DOWN", detail: "connect ECONNREFUSED", status: 502 }, 502) : json(stale),
  );
  await act(async () => p.button("History and capacity").props.onClick());
  await p.settle();
  assert.match(p.text(), /utilisation history: MDH_HUB_DOWN: connect ECONNREFUSED/);
  assert.match(p.text(), /Stale copy from 1m 30s ago: connect ECONNREFUSED/);
  assert.match(p.text(), /One more device saves 3.5–4.4 hours of waiting per week/);
  await act(async () => p.page.unmount());
});
