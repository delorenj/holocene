import { spawn } from "node:child_process";
import { open, mkdir } from "node:fs/promises";

/** Linux flock is tied to an open file description, NOT a PID or an expiring lease.
 * The parent and every effect child share this descriptor. Close, never LOCK_UN:
 * a surviving child must retain the fence even after the API dies or times out.
 * Lock files must never be unlinked while the durable enrollment DB is in use.
 */
export type EnrollmentFence = { fd: number };
export class EnrollmentFenceBusy extends Error {}

export async function withEnrollmentFence<T>(directory: string, id: string, fn: (fence: EnrollmentFence) => Promise<T>): Promise<T> {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("invalid fence");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = await open(`${directory}/${id}.lock`, "a+", 0o600);
  try {
    await new Promise<void>((resolve, reject) => {
      const p = spawn("/usr/bin/flock", ["--exclusive", "--wait", "2", "3"], {
        env: { PATH: "/usr/bin:/bin" }, stdio: ["ignore", "ignore", "ignore", file.fd],
      });
      p.once("error", () => reject(new EnrollmentFenceBusy()));
      p.once("close", code => code === 0 ? resolve() : reject(new EnrollmentFenceBusy()));
    });
    return await fn({ fd: file.fd });
  } finally { await file.close(); }
}
