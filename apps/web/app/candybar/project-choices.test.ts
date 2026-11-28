import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { loadProjects, pickerOptions, resetProjects } from "./project-choices";

beforeEach(() => resetProjects());
const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

test("the registry's projects are offered, plus the current one when the registry no longer lists it", () => {
  const list = [{ id: "a", name: "A" }, { id: "b", name: "B" }];
  assert.deepEqual(pickerOptions(list, { id: "a", name: "A" }), list);
  assert.deepEqual(pickerOptions(list, undefined), list);
  assert.deepEqual(pickerOptions(list, { id: "gone", name: "Gone" }).map((p) => p.id), ["gone", "a", "b"]);
});

test("one read is shared; malformed rows are dropped; a failed read is tried again", async () => {
  let reads = 0;
  const ok = (async () => { reads += 1; return new Response(JSON.stringify({ projects: [{ id: "a", name: "A" }, { id: 3 }] })); }) as unknown as typeof fetch;
  const [x, y] = await Promise.all([loadProjects(ok), loadProjects(ok)]);
  assert.equal(reads, 1);
  assert.deepEqual(x, { ok: true, projects: [{ id: "a", name: "A" }] });
  assert.equal(x, y);
  resetProjects();
  assert.deepEqual(await loadProjects(answer({ error: "Project registry unavailable" }, 503)), { ok: false, error: "Project registry unavailable" });
  assert.deepEqual(await loadProjects(answer({ projects: [] })), { ok: true, projects: [] }, "the failure was not cached");
});
