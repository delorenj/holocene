import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { burstRows } from "./project-activity-candidate-fixtures.js";
import { createProjectActivity, registerProjectActivityRoutes } from "./project-activity.js";
test("candidate coincident/near/dense controls exercise distinct source facts through actual GET", async () => {
  const clock = Date.parse("2026-11-28T12:00:00Z");
  for (const burst of ["coincident", "near", "dense"] as const) {
    const rows = burstRows(burst, clock), count = burst === "dense" ? 500 : 4;
    assert.equal(rows.length, count); assert.equal(new Set(rows.map((r) => r.id)).size, count);
    const activity = createProjectActivity({ projects: async () => ({ projects: [{ id: "alpha", name: "Alpha", repoPath: "/fixture/alpha", indexed: true }] }), crank: async () => "[]", declaration: async () => ({ commit: "a".repeat(40), raw: "mode: develop" }), events: () => ({ rows, capped: false }), now: () => clock });
    const app = Fastify(); registerProjectActivityRoutes(app, activity);
    try {
      const response = await app.inject({ method: "GET", url: "/api/modules/project-activity/alpha/timeline?window=24h" });
      assert.equal(response.statusCode, 200);
      const t = response.json(); assert.equal(t.work.length, count);
      assert.equal(t.work.find((w: { id: string }) => w.id === `${burst}-0`).outcome, "failed");
      assert.equal(t.work.filter((w: { outcome: string }) => w.outcome === "failed").length, 1);
      assert.equal(new Set(t.work.map((w: { at: string }) => w.at)).size, burst === "coincident" ? 1 : count);
    } finally { await app.close(); }
  }
});
