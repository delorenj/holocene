import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const root = resolve(process.cwd(), "../..");
test("retired HQ routes and bot smoke task stay absent; browser Mini remains", () => {
  for (const path of ["apps/web/app/hq/page.tsx", "apps/web/app/hq/api/action/route.ts", "apps/web/app/hq/api/org-tree/route.ts", "apps/web/app/hq/api/snapshot/route.ts", "apps/web/tools/mini-smoke.mjs"]) {
    assert.equal(existsSync(resolve(root, path)), false, path);
  }
  assert.equal(existsSync(resolve(root, "apps/web/app/mini/page.tsx")), true);
  assert.doesNotMatch(readFileSync(resolve(root, "mise.toml"), "utf8"), /\[tasks\."mini:smoke"\]/);
});
