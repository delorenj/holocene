import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

export const NOT_IN_TEST_LIST: Record<string, string> = {
  "src/review-bloodbank.contract.test.ts": "Runs through mise run contract:bloodbank against Bloodbank's real adapter; requires BLOODBANK_SRC."
};

export function checkTestList(script: string, files: string[], exclusions: Record<string, string>): string[] {
  const listed = new Set(script.split(/\s+/).filter((word) => word.startsWith("src/") && word.endsWith(".test.ts")));
  const present = new Set(files);
  const errors: string[] = [];
  for (const file of present) {
    if (!listed.has(file) && !(file in exclusions)) errors.push(`unlisted test: ${file}`);
  }
  for (const file of listed) {
    if (!present.has(file)) errors.push(`missing listed test: ${file}`);
    if (file in exclusions) errors.push(`listed and excluded: ${file}`);
  }
  for (const [file, reason] of Object.entries(exclusions)) {
    if (!present.has(file)) errors.push(`missing excluded test: ${file}`);
    if (!reason.trim()) errors.push(`exclusion has no reason: ${file}`);
  }
  return errors.sort();
}

async function testFiles(root: string, dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return testFiles(root, path);
    return entry.isFile() && entry.name.endsWith(".test.ts") ? [relative(root, path).split(sep).join("/")] : [];
  }));
  return nested.flat();
}

test("test list detects omissions, stale entries, and conflicting exclusions", () => {
  const excluded = { "src/contract.test.ts": "separate contract suite" };
  assert.deepEqual(checkTestList("node --test src/a.test.ts", ["src/a.test.ts", "src/contract.test.ts"], excluded), []);
  assert.deepEqual(checkTestList("node --test src/a.test.ts", ["src/a.test.ts", "src/nested/x.test.ts"], {}), ["unlisted test: src/nested/x.test.ts"]);
  assert.deepEqual(checkTestList("node --test src/gone.test.ts", [], {}), ["missing listed test: src/gone.test.ts"]);
  assert.deepEqual(checkTestList("node --test src/contract.test.ts", ["src/contract.test.ts"], excluded), ["listed and excluded: src/contract.test.ts"]);
  assert.deepEqual(checkTestList("node --test", [], excluded), ["missing excluded test: src/contract.test.ts"]);
  assert.deepEqual(checkTestList("node --test", ["src/a.test.ts"], { "src/a.test.ts": "" }), ["exclusion has no reason: src/a.test.ts"]);
});

test("every API test is listed or explicitly excluded", async () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { scripts: { test: string } };
  const errors = checkTestList(pkg.scripts.test, await testFiles(root, join(root, "src")), NOT_IN_TEST_LIST);
  assert.deepEqual(errors, [], errors.join("\n"));
});
