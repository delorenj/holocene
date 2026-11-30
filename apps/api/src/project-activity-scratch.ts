// Ownership and cleanup of the HOLOC-81 scratch index directories. The index is
// rebuildable disk state under the temp dir (180-600 MB at live scale). A clean
// shutdown removes it; a crash, SIGKILL or a build that predates shutdown cleanup
// leaves it behind, so every directory records its owner and startup sweeps the
// ones nobody owns.
import { existsSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const SCRATCH_PREFIX = "holocene-work-";
const OWNER_FILE = "owner.json";
/** A directory with no owner file is left alone this long: its creator may not have written one yet. */
const LEGACY_GRACE_MS = 60_000;

/** Kernel start time of a process (clock ticks since boot), the half of its identity a recycled pid cannot share. */
function processStart(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch { return undefined; }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

export function claimScratch(dir: string): void {
  writeFileSync(join(dir, OWNER_FILE), JSON.stringify({ pid: process.pid, start: processStart(process.pid) ?? null }));
}

/** True when `pid` is the process that claimed a directory, not an unrelated process that reused the number. */
function ownerLives(dir: string): boolean | undefined {
  let owner: { pid?: unknown; start?: unknown };
  try { owner = JSON.parse(readFileSync(join(dir, OWNER_FILE), "utf8")); } catch { return undefined; }
  if (typeof owner.pid !== "number" || !alive(owner.pid)) return false;
  if (typeof owner.start !== "string") return true;
  const now = processStart(owner.pid);
  return now === undefined || now === owner.start;
}

/** Linux only: does any process we can inspect hold a file under `dir` open? */
function heldOpen(dir: string): boolean {
  let pids: string[];
  try { pids = readdirSync("/proc").filter((n) => /^\d+$/.test(n)); } catch { return false; }
  const prefix = `${dir}/`;
  for (const pid of pids) {
    let fds: string[];
    try { fds = readdirSync(`/proc/${pid}/fd`); } catch { continue; }
    for (const fd of fds) {
      try { if (readlinkSync(`/proc/${pid}/fd/${fd}`).startsWith(prefix)) return true; } catch { /* closed meanwhile */ }
    }
  }
  return false;
}

/** Removes `holocene-work-*` directories under `root` that no live process owns. Returns the removed names. */
export function sweepStaleScratch(root: string = tmpdir(), nowMs: number = Date.now()): string[] {
  const removed: string[] = [];
  let names: string[];
  try { names = readdirSync(root).filter((n) => n.startsWith(SCRATCH_PREFIX)); } catch { return removed; }
  for (const name of names) {
    const dir = join(root, name);
    try {
      if (!statSync(dir).isDirectory()) continue;
      const lives = ownerLives(dir);
      if (lives === true) continue;
      // No owner file: written by a build before ownership marks. Stale only when idle and not open anywhere.
      if (lives === undefined && (nowMs - statSync(dir).mtimeMs < LEGACY_GRACE_MS || heldOpen(dir))) continue;
      rmSync(dir, { recursive: true, force: true });
      if (!existsSync(dir)) removed.push(name);
    } catch { /* another sweeper or the owner got there first */ }
  }
  return removed;
}
