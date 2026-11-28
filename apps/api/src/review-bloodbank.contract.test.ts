// HOLOC-70 contract test against a real Bloodbank source tree (mise run contract:bloodbank). Skipped without
// BLOODBANK_SRC. It proves Holocene's two adapter calls agree with Bloodbank's: the --check validation yields the
// command id Bloodbank's builders derive, and Bloodbank's own gateway fact envelopes, judged by its own
// --feedback-evidence join (BB-70), fold to the right projection. Nothing publishes; the PubAck is stood in.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { bbEmitFeedback, deliverSubmission, wireRow } from "./review-delivery.js";
import { bbEmitEvidence, projectSubmission, type Fact } from "./review-evidence.js";
import { ReviewStore } from "./review-store.js";
import { freezeFeedback } from "./reviews.js";

const SRC = process.env.BLOODBANK_SRC;
test("Bloodbank contract: check, then real gateway facts through the real evidence join", { skip: !SRC && "set BLOODBANK_SRC (mise run contract:bloodbank)" }, async () => {
  const bb = join(SRC!, "bin/bb-emit");
  const store = new ReviewStore(":memory:");
  const REV = "b".repeat(64);
  store.putRevision({ revisionId: REV, projectId: "greeninbetween", artifactId: "artifact-1", title: "t", entry: "index.html", sourceUrl: "u", snapshotBaseUrl: "s/", snapshotUrl: "x", entrySha256: "0".repeat(64), manifest: [], createdAt: "now", createdBy: "reviewer@example.com" });
  store.createAnnotation({ id: "saved-1", revisionId: REV, projectId: "greeninbetween", artifactId: "artifact-1", author: "reviewer@example.com", status: "saved", kind: "text", anchor: { quote: "scene" }, comment: "Spacing" } as never);
  const frozen = freezeFeedback(store.annotations(REV), "Review this scene.");
  let sub = store.createSubmission({ submissionId: randomUUID(), projectId: "greeninbetween", revisionId: REV, artifactId: "artifact-1", author: "reviewer@example.com",
    recipient: "green-in-between-pm", note: "Review this scene.", annotations: frozen.annotations, digest: frozen.digest, stateDetail: "saved" }).submission;

  sub = await deliverSubmission(store, sub, "check", bbEmitFeedback(bb));
  assert.equal(sub.state, "saved");
  assert.ok(sub.commandId, sub.stateDetail);
  const f = JSON.parse(execFileSync("python3", [join(import.meta.dirname, "../contract/bloodbank_facts.py")], { input: JSON.stringify(wireRow(sub)), env: { ...process.env, BLOODBANK_SRC: SRC } }).toString()) as Record<string, Fact> & { command_id: string };
  assert.equal(f.command_id, sub.commandId, "Holocene records the command id Bloodbank derives");

  const judge = bbEmitEvidence(bb);
  const verdict = async (k: string) => { const j = await judge(wireRow(sub), f[k], sub.recipient); assert.ok(j.ok, `${k}: ${!j.ok && j.detail}`); return j.ok ? j.state : undefined; };
  assert.deepEqual(await Promise.all(["spoof", "completed", "queued", "running", "uncertain", "answered"].map(verdict)), [null, null, "queued", "running", "uncertain", "answered"]);

  store.recordDelivery(sub.submissionId, { state: "uncertain", stateDetail: "publishing", attempted: true });
  sub = store.recordDelivery(sub.submissionId, { state: "published", stateDetail: "in stream", receipt: { stream: "BLOODBANK_COMMANDS", seq: 1, duplicate: false } })!;
  const src = (...ks: string[]) => async () => ({ ok: true as const, facts: ks.map((k) => f[k]) });
  sub = await projectSubmission(store, sub, src("running", "spoof", "completed", "queued"), judge);
  assert.equal(sub.evidence?.stage, "running");
  sub = await projectSubmission(store, sub, src("running", "spoof", "completed", "queued", "answered"), judge);
  assert.equal(sub.state, "answered");
  assert.equal(sub.evidence?.answer?.body, "Native review answer: spacing fixed.");
  assert.equal(sub.evidence?.answer?.nativeSessionId, "observed-session");
});
