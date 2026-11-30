// HOLOC-85: the hub candidate's own conformance() over every policy app; Holocene is read from this worktree, every
// other app from its remote main through the hub's own remoteRepo (gh api, read-only).
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const [hub, app_root] = process.argv.slice(2);
const { conformance, remoteRepo } = await import(join(hub, 'tools/conformance.mjs'));
const local = {
  read: path => readFileSync(join(app_root, path), 'utf8'),
  list: dir => { try { return readdirSync(join(app_root, dir)).map(name => `${dir}/${name}`); } catch { return []; } },
};
const problems = conformance({ open: repo => repo === 'delorenj/holocene' ? local : remoteRepo(repo) });
console.log(problems.length === 0 ? 'ALL_POLICY_APPS_CONFORMANCE_OK' : `ALL_POLICY_APPS_CONFORMANCE_FAIL ${problems.length}`);
process.exitCode = problems.length === 0 ? 0 : 1;
