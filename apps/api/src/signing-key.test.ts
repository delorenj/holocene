import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import Fastify from "fastify";
import { registerArtifactRoutes } from "./artifacts.js";
import { registerReviewRoutes, reviewSignature } from "./reviews.js";
import { signingKeyProblem, signingKeys } from "./signing-key.js";

const NEW = "n".repeat(43), OLD = "old-token-value";
const empty = async () => ({ items: [], sources: {}, retryAfterMs: 0 });

test("the problem names the setting and never the value", () => {
  assert.equal(signingKeyProblem({ HOLOCENE_INTERNAL_SIGNING_KEY: NEW }), undefined);
  assert.match(signingKeyProblem({})!, /HOLOCENE_INTERNAL_SIGNING_KEY is not set/);
  assert.match(signingKeyProblem({ HOLOCENE_INTERNAL_SIGNING_KEY: "op://DeLoSecrets/a-long-enough-item-name/credential" })!, /unresolved op/);
  const short = signingKeyProblem({ HOLOCENE_INTERNAL_SIGNING_KEY: "tiny-value" })!;
  assert.match(short, /shorter than 32/);
  assert.doesNotMatch(short, /tiny-value/);
  assert.deepEqual(signingKeys({}), []);
});

async function probe(env: Record<string, string>, key: string) {
  const names = ["HOLOCENE_INTERNAL_SIGNING_KEY", "TELEGRAM_HQ_BOT_TOKEN"];
  const prior = names.map((name) => process.env[name]);
  for (const name of names) { if (env[name] === undefined) delete process.env[name]; else process.env[name] = env[name]; }
  const app = Fastify();
  try {
    registerArtifactRoutes(app, empty as never);
    await registerReviewRoutes(app, empty as never, { registry: async () => ({ projects: { holocene: { repo_path: "/h" } } }) });
    const ts = String(Date.now()), path = "/api/modules/projects/nope/home";
    const artifacts = await app.inject({ url: "/api/modules/artifacts/catalog", headers: { "x-artifacts-timestamp": ts, "x-artifacts-signature": createHmac("sha256", key).update(`artifacts:${ts}`).digest("hex") } });
    const review = await app.inject({ url: path, headers: { "x-review-user": "op@example.com", "x-review-timestamp": ts, "x-review-signature": reviewSignature(key, "GET", path, "", "op@example.com", ts) } });
    return { artifacts, review };
  } finally {
    await app.close();
    names.forEach((name, i) => { if (prior[i] === undefined) delete process.env[name]; else process.env[name] = prior[i]; });
  }
}

test("both routes accept the dedicated key, and the old token only while it is configured", async () => {
  const both = { HOLOCENE_INTERNAL_SIGNING_KEY: NEW, TELEGRAM_HQ_BOT_TOKEN: OLD };
  for (const key of [NEW, OLD]) {
    const r = await probe(both, key);
    assert.equal(r.artifacts.statusCode, 200);
    assert.notEqual(r.review.statusCode, 401);
    assert.notEqual(r.review.statusCode, 503);
  }
  const wrong = await probe(both, "w".repeat(43));
  assert.deepEqual([wrong.artifacts.statusCode, wrong.review.statusCode], [401, 401]);
  const retired = await probe({ HOLOCENE_INTERNAL_SIGNING_KEY: NEW }, OLD);
  assert.deepEqual([retired.artifacts.statusCode, retired.review.statusCode], [401, 401]);
});

test("without a key both routes say what to configure", async () => {
  const r = await probe({}, NEW);
  for (const res of [r.artifacts, r.review]) {
    assert.equal(res.statusCode, 503);
    assert.match(res.json().error, /HOLOCENE_INTERNAL_SIGNING_KEY is not set/);
  }
});
