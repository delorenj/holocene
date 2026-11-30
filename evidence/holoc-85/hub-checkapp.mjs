// HOLOC-85: run the reviewed MOBI-54 hub candidate's own checkApp and gate checkConformance (read-only) against this worktree.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const [hub, app_root] = process.argv.slice(2);
const { checkApp, checkTasks, checkShipTask } = await import(join(hub, 'tools/conformance.mjs'));
const { checkConformance } = await import(join(hub, 'tools/ci/commands/gate.mjs'));
const { loadPolicy } = await import(join(hub, 'tools/ci/lib/policy.mjs'));
const { policy, short } = loadPolicy();
const repo = 'delorenj/holocene';
const app = policy.apps[repo];
console.log(`HUB_POLICY sha256=${short} app=${JSON.stringify(app)}`);
const read = path => readFileSync(join(app_root, path), 'utf8');
const list = dir => { try { return readdirSync(join(app_root, dir)).map(name => `${dir}/${name}`); } catch { return []; } };
const tasks = checkTasks(repo, read('mise.toml'), read);
console.log(`CHECK_TASKS ${tasks.length === 0 ? 'OK' : 'FAIL'} ${JSON.stringify(tasks)}`);
const ship = checkShipTask(repo, read('mise.toml'));
console.log(`CHECK_SHIP ${ship.length === 0 ? 'OK' : 'FAIL'} ${JSON.stringify(ship)}`);
const problems = checkApp({ repo, app, policy, read, list });
console.log(problems.length === 0 ? `CHECK_APP_OK ${repo}` : problems.map(p => `CHECK_APP_FAIL ${p}`).join('\n'));
try {
  checkConformance({ policy, app, config: { cwd: app_root }, env: { GITHUB_REPOSITORY: repo } });
  console.log(`GATE_CHECK_CONFORMANCE_OK ${repo}`);
} catch (error) { console.log(`GATE_CHECK_CONFORMANCE_REFUSED ${error.message}`); }
process.exitCode = problems.length === 0 ? 0 : 1;
