import { createHash, randomBytes, randomInt } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import { tmpdir } from "node:os";
import { newEnrollmentNonce, parseEnrollmentPublicKey, verifyEnrollmentProof } from "./auto-enrollment-proof.js";
import { EnrollmentFenceBusy, withEnrollmentFence, type EnrollmentFence } from "./auto-enrollment-fence.js";

type Row = { id: string; key: string; challenge: string; code: string; state: string; expires: number };
export type EnrollmentIssuer = { issue: (installId: string, fence: EnrollmentFence) => Promise<{ secret: string; reference: string }> };
export type RegistryDisposition = "revoked" | "absent";
export type EnrollmentRegistry = {
  ready?: () => Promise<void>;
  enroll: (installId: string, reference: string, expectedDigest: string, fence: EnrollmentFence) => Promise<void>;
  revokeMatching?: (installId: string, reference: string, fence: EnrollmentFence) => Promise<RegistryDisposition>;
};
export class EnrollmentError extends Error { constructor(public readonly status: number, public readonly code: string) { super(code); } }
/** Startup diagnostics contain only fixed classifications, never SQL/error text. */
export class EnrollmentStartupError extends Error {
  readonly reason: "sqlite_busy" | "sqlite_locked" | "unclassified";
  constructor(readonly phase: "busy_handler" | "wal" | "schema", error: unknown) {
    super("enrollment_startup_failed");
    const code = (error as { errcode?: unknown } | null)?.errcode;
    this.reason = typeof code === "number" && (code & 255) === 5 ? "sqlite_busy" :
      typeof code === "number" && (code & 255) === 6 ? "sqlite_locked" : "unclassified";
  }
}
const invalid = () => new EnrollmentError(400, "invalid_request");
const conflict = () => new EnrollmentError(409, "unavailable");
const ID = /^[a-f0-9]{32}$/;
const CODE = /^[0-9]{8}$/;

/** Every state mutation is an immediate SQLite transaction, including the rate counter. */
export function enrollmentReference(id: string): string { return `op://DeLoSecrets/Holocene Auto auto-${id}/credential`; }

export class EnrollmentStore {
  private db: DatabaseSync;
  private fenceDirectory: string;
  private memory: boolean;
  constructor(path: string, private clock = Date.now) {
    this.memory = path === ":memory:";
    this.fenceDirectory = this.memory ? mkdtempSync(`${tmpdir()}/enrollment-fence-`) : `${path}.effects`;
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path); if (path !== ":memory:") chmodSync(path, 0o600);
    if (!this.memory) this.fenceDirectory = `${realpathSync(path)}.effects`;
    // Install the busy handler BEFORE concurrent first-open WAL/schema work.
    const init = (phase: "busy_handler" | "wal" | "schema", sql: string) => {
      const deadline = Date.now() + 5000;
      for (;;) {
        try { this.db.exec(sql); return; }
        catch (e) {
          const classified = new EnrollmentStartupError(phase, e);
          // Concurrent fresh connections can return BUSY during journal-mode
          // negotiation without waiting on busy_timeout. Retry ONLY that
          // idempotent pragma, with a real wall-clock bound (not injected TTL).
          if (phase !== "wal" || classified.reason !== "sqlite_busy" || Date.now() >= deadline) throw classified;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
      }
    };
    try {
      init("busy_handler", "PRAGMA busy_timeout=5000");
      init("wal", "PRAGMA journal_mode=WAL");
      init("schema", `PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS enrollment (id TEXT PRIMARY KEY, key TEXT NOT NULL, challenge TEXT NOT NULL, code TEXT NOT NULL UNIQUE, state TEXT NOT NULL, expires INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS enrollment_pending_expiry ON enrollment(expires) WHERE state IN ('challenged','pending','approved');
        CREATE TABLE IF NOT EXISTS enrollment_limits (bucket TEXT PRIMARY KEY, start INTEGER NOT NULL, count INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS enrollment_effects (id TEXT PRIMARY KEY, reference TEXT NOT NULL, progress TEXT NOT NULL);`);
      this.tx(() => {
        const columns = this.db.prepare("PRAGMA table_info(enrollment_effects)").all() as { name: string }[];
        if (!columns.some(c => c.name === "fence_version"))
          this.db.exec("ALTER TABLE enrollment_effects ADD COLUMN fence_version INTEGER NOT NULL DEFAULT 0");
        // Free the speakable code namespace, without removing historical
        // identities, keys/challenges or effects. Old histories migrate in place.
        this.db.exec(`UPDATE enrollment SET code='retired-' || id
          WHERE code != 'retired-' || id AND
            (state NOT IN ('challenged','pending','approved')
             OR EXISTS (SELECT 1 FROM enrollment_effects WHERE enrollment_effects.id=enrollment.id))`);
      });
    } catch (e) {
      this.db.close();
      throw e instanceof EnrollmentStartupError ? e : new EnrollmentStartupError("schema", e);
    }
  }
  close() { this.db.close(); if (this.memory) rmSync(this.fenceDirectory, { recursive: true, force: true }); }
  private tx<T>(fn: () => T): T { this.db.exec("BEGIN IMMEDIATE"); try { const result = fn(); this.db.exec("COMMIT"); return result; } catch (e) { this.db.exec("ROLLBACK"); throw e; } }
  /** Global, fixed-size buckets: no attacker-controlled key cardinality, shared across processes and restarts. */
  limit(action: "create" | "approve" | "approve_anonymous" | "redeem" | "status" | "recover") {
    const now = this.clock(), cap = { create: 30, approve: 30, approve_anonymous: 30, redeem: 60, status: 120, recover: 30 }[action];
    const allowed = this.tx(() => {
      const old = this.db.prepare("SELECT start,count FROM enrollment_limits WHERE bucket=?").get(action) as { start: number; count: number } | undefined;
      const reset = !old || now < old.start || now - old.start >= 60000;
      const count = reset ? 1 : old.count + 1;
      this.db.prepare("INSERT INTO enrollment_limits VALUES(?,?,?) ON CONFLICT(bucket) DO UPDATE SET start=excluded.start,count=excluded.count").run(action, reset ? now : old.start, count);
      return count <= cap;
    });
    if (!allowed) throw new EnrollmentError(429, "rate_limited");
  }
  begin(key: unknown) {
    if (!parseEnrollmentPublicKey(key) || typeof key !== "string") throw invalid();
    return this.tx(() => {
      const now = this.clock();
      // Expired reservations can be removed immediately, but an effect identity
      // must survive even a partially migrated/inconsistent pre-effect state.
      this.db.prepare(`DELETE FROM enrollment WHERE expires <= ? AND state IN ('challenged','pending','approved')
        AND NOT EXISTS (SELECT 1 FROM enrollment_effects WHERE enrollment_effects.id=enrollment.id)`).run(now);
      const count = this.db.prepare(`SELECT count(*) AS n FROM enrollment
        WHERE expires > ? AND state IN ('challenged','pending','approved')
        AND NOT EXISTS (SELECT 1 FROM enrollment_effects WHERE enrollment_effects.id=enrollment.id)`).get(now) as { n: number };
      if (count.n >= 2048) throw new EnrollmentError(503, "capacity");
      let id = "";
      for (let i = 0; i < 20; i++) {
        const candidate = randomBytes(16).toString("hex");
        if (!this.db.prepare("SELECT id FROM enrollment WHERE id=? UNION ALL SELECT id FROM enrollment_effects WHERE id=?").get(candidate, candidate)) {
          id = candidate; break;
        }
      }
      if (!id) throw new EnrollmentError(503, "capacity");
      const challenge = newEnrollmentNonce();
      let code = "";
      for (let i = 0; i < 20; i++) {
        code = String(randomInt(100000000)).padStart(8, "0");
        if (!this.db.prepare("SELECT id FROM enrollment WHERE code=?").get(code)) break;
        code = "";
      }
      if (!code) throw new EnrollmentError(503, "capacity");
      const expires = now + 600000;
      this.db.prepare("INSERT INTO enrollment VALUES(?,?,?,?,?,?)").run(id, key, challenge, code, "challenged", expires);
      return { request_id: id, challenge, expires_at: expires };
    });
  }
  confirm(id: unknown, proof: unknown) {
    if (typeof id !== "string" || !ID.test(id)) throw invalid();
    return this.tx(() => {
      const row = this.row(id); if (!row || row.state !== "challenged" || row.expires <= this.clock()) throw conflict();
      const key = parseEnrollmentPublicKey(row.key);
      if (!key || !verifyEnrollmentProof(key, "create", id, row.challenge, proof)) throw invalid();
      const challenge = newEnrollmentNonce();
      this.db.prepare("UPDATE enrollment SET state='pending',challenge=? WHERE id=?").run(challenge, id);
      return { status: "pending", code: row.code, challenge, expires_at: row.expires };
    });
  }
  approve(code: unknown) {
    if (typeof code !== "string" || !CODE.test(code)) throw invalid();
    return this.tx(() => {
      const row = this.db.prepare("SELECT * FROM enrollment WHERE code=?").get(code) as Row | undefined;
      if (!row || row.state !== "pending" || row.expires <= this.clock()) throw conflict();
      this.db.prepare("UPDATE enrollment SET state='approved' WHERE id=?").run(row.id);
      return { status: "approved" };
    });
  }
  status(id: unknown, proof: unknown) {
    if (typeof id !== "string" || id.length !== 32 || !ID.test(id)) throw invalid();
    const row = this.row(id); if (!row) throw new EnrollmentError(404, "not_found");
    const key = parseEnrollmentPublicKey(row.key);
    // A read is intentionally replayable on the current challenge, including
    // after TTL for retained effects. It never changes state or returns a bearer.
    if (!key || !verifyEnrollmentProof(key, "status", id, row.challenge, proof)) throw invalid();
    return { status: row.expires <= this.clock() && ["challenged", "pending", "approved"].includes(row.state) ? "expired" : row.state, expires_at: row.expires };
  }
  private row(id: string): Row | undefined { return this.db.prepare("SELECT * FROM enrollment WHERE id=?").get(id) as Row | undefined; }
  async redeem(id: unknown, proof: unknown, issuer: EnrollmentIssuer, registry: EnrollmentRegistry) {
    if (typeof id !== "string" || !ID.test(id)) throw invalid();
    // Verify before any subprocess work, and recheck under the cross-process fence.
    const initial = this.row(id);
    if (!initial || initial.state !== "approved" || initial.expires <= this.clock()) throw conflict();
    const key = parseEnrollmentPublicKey(initial.key);
    if (!key || !verifyEnrollmentProof(key, "redeem", id, initial.challenge, proof)) throw invalid();
    // Refuse before any external effect unless the owner exposes atomic digest binding.
    if (!registry.ready) throw new EnrollmentError(503, "registry_contract_unavailable");
    try { await registry.ready(); } catch { throw new EnrollmentError(503, "registry_contract_unavailable"); }
    return this.fenced(id, async fence => {
      this.tx(() => {
        const row = this.row(id); if (!row || row.state !== "approved" || row.expires <= this.clock()) throw conflict();
        const key = parseEnrollmentPublicKey(row.key);
        if (!key || !verifyEnrollmentProof(key, "redeem", id, row.challenge, proof)) throw invalid();
        this.db.prepare("UPDATE enrollment SET state='issuing',code='retired-' || id WHERE id=?").run(id);
        this.db.prepare("INSERT INTO enrollment_effects(id,reference,progress,fence_version) VALUES(?,?,?,1)").run(id, enrollmentReference(id), "intent");
      });
      // No retry after this durable intent: all ambiguous outcomes require operator recovery.
      try {
        const installId = `auto-${id}`;
        const credential = await issuer.issue(installId, fence);
        if (!/^[\x21-\x7e]{32,256}$/.test(credential.secret) || credential.secret.startsWith("op://") || credential.reference !== enrollmentReference(id)) throw new Error("invalid issuer result");
        this.tx(() => {
          const row = this.row(id); if (!row || row.state !== "issuing" || row.expires <= this.clock()) throw conflict();
          this.db.prepare("UPDATE enrollment_effects SET progress='issued' WHERE id=?").run(id);
        });
        await registry.enroll(installId, credential.reference, createHash("sha256").update(credential.secret, "ascii").digest("hex"), fence);
        this.tx(() => {
          const row = this.row(id); if (!row || row.state !== "issuing" || row.expires <= this.clock()) throw conflict();
          this.db.prepare("UPDATE enrollment_effects SET progress='published' WHERE id=?").run(id);
          this.db.prepare("UPDATE enrollment SET state='redeemed' WHERE id=?").run(id);
        });
        return { status: "redeemed", install_id: installId, credential: credential.secret };
      } catch {
        try { this.tx(() => { this.db.prepare("UPDATE enrollment SET state='failed' WHERE id=? AND state='issuing'").run(id); }); } catch { /* persistent issuing also requires recovery */ }
        throw new EnrollmentError(503, "issuance_failed");
      }
    });
  }
  async recover(id: unknown, registry: EnrollmentRegistry) {
    if (typeof id !== "string" || !ID.test(id)) throw invalid();
    const reference = this.tx(() => {
      const row = this.row(id); if (!row || !["issuing", "failed", "redeemed", "recovering", "recovered"].includes(row.state)) throw conflict();
      const effect = this.db.prepare("SELECT reference,fence_version FROM enrollment_effects WHERE id=?").get(id) as { reference: string; fence_version: number } | undefined;
      if (!effect || effect.reference !== enrollmentReference(id)) throw conflict();
      // A lock added today cannot fence a child started by the old unfenced
      // candidate. Do not silently certify those historical effects as recovered.
      if (effect.fence_version !== 1) throw new EnrollmentError(409, "legacy_effects_unfenced");
      if (row.state !== "recovered") this.db.prepare("UPDATE enrollment SET state='recovering' WHERE id=?").run(id);
      return effect.reference;
    });
    // Intent first: an issuer that still holds the fence may finish, but cannot
    // return a credential or proceed to publication after observing this state.
    return this.fenced(id, async fence => {
      if (!registry.revokeMatching || !registry.ready) throw new EnrollmentError(503, "registry_contract_unavailable");
      let disposition: RegistryDisposition;
      try {
        await registry.ready();
        disposition = await registry.revokeMatching(`auto-${id}`, reference, fence);
        if (disposition !== "revoked" && disposition !== "absent") throw new Error("unconfirmed recovery");
      } catch (e) {
        if (e instanceof EnrollmentError && e.code === "recovery_conflict") throw e;
        throw new EnrollmentError(503, "recovery_failed");
      }
      this.tx(() => {
        this.db.prepare("UPDATE enrollment SET state='recovered' WHERE id=? AND state='recovering'").run(id);
        this.db.prepare("UPDATE enrollment_effects SET progress='recovered' WHERE id=?").run(id);
      });
      // Remote HTTP may have committed even after its client was killed. Do not
      // pretend DELETE establishes quiescence: quarantine this never-reused ref.
      return { status: "recovered", install_id: `auto-${id}`, reference,
        registry_disposition: disposition, vault_disposition: "quarantined_unregistered" };
    });
  }
  private async fenced<T>(id: string, fn: (fence: EnrollmentFence) => Promise<T>): Promise<T> {
    try { return await withEnrollmentFence(this.fenceDirectory, id, fn); }
    catch (e) {
      if (e instanceof EnrollmentFenceBusy) throw new EnrollmentError(503, "effects_busy");
      throw e;
    }
  }
}
