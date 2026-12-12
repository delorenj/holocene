import { randomBytes, randomInt } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { newEnrollmentNonce, parseEnrollmentPublicKey, verifyEnrollmentProof } from "./auto-enrollment-proof.js";

type Row = { id: string; key: string; challenge: string; code: string; state: string; expires: number };
export type EnrollmentIssuer = { issue: (installId: string) => Promise<{ secret: string; reference: string }> };
export type EnrollmentRegistry = { enroll: (installId: string, reference: string) => Promise<void> };
export class EnrollmentError extends Error { constructor(public readonly status: number, public readonly code: string) { super(code); } }
const invalid = () => new EnrollmentError(400, "invalid_request");
const conflict = () => new EnrollmentError(409, "unavailable");
const ID = /^[a-f0-9]{32}$/;
const CODE = /^[0-9]{8}$/;

/** Every state mutation is an immediate SQLite transaction, including the rate counter. */
export class EnrollmentStore {
  private db: DatabaseSync;
  constructor(path: string, private clock = Date.now) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path); if (path !== ":memory:") chmodSync(path, 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS enrollment (id TEXT PRIMARY KEY, key TEXT NOT NULL, challenge TEXT NOT NULL, code TEXT NOT NULL UNIQUE, state TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS enrollment_limits (bucket TEXT PRIMARY KEY, start INTEGER NOT NULL, count INTEGER NOT NULL);`);
  }
  close() { this.db.close(); }
  private tx<T>(fn: () => T): T { this.db.exec("BEGIN IMMEDIATE"); try { const result = fn(); this.db.exec("COMMIT"); return result; } catch (e) { this.db.exec("ROLLBACK"); throw e; } }
  /** Global, fixed-size buckets: no attacker-controlled key cardinality, shared across processes and restarts. */
  limit(action: "create" | "approve" | "redeem" | "status") {
    const now = this.clock(), cap = { create: 30, approve: 30, redeem: 60, status: 120 }[action];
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
      this.db.prepare("DELETE FROM enrollment WHERE expires < ? AND state NOT IN ('issuing')").run(now - 86400000);
      const count = this.db.prepare("SELECT count(*) AS n FROM enrollment").get() as { n: number };
      if (count.n >= 2048) throw new EnrollmentError(503, "capacity");
      const id = randomBytes(16).toString("hex"), challenge = newEnrollmentNonce();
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
  status(id: unknown) {
    if (typeof id !== "string" || !ID.test(id)) throw invalid();
    const row = this.row(id); if (!row) throw new EnrollmentError(404, "not_found");
    return { status: row.expires <= this.clock() && !["redeemed", "failed", "issuing"].includes(row.state) ? "expired" : row.state, expires_at: row.expires };
  }
  private row(id: string): Row | undefined { return this.db.prepare("SELECT * FROM enrollment WHERE id=?").get(id) as Row | undefined; }
  async redeem(id: unknown, proof: unknown, issuer: EnrollmentIssuer, registry: EnrollmentRegistry) {
    if (typeof id !== "string" || !ID.test(id)) throw invalid();
    this.tx(() => {
      const row = this.row(id); if (!row || row.state !== "approved" || row.expires <= this.clock()) throw conflict();
      const key = parseEnrollmentPublicKey(row.key);
      if (!key || !verifyEnrollmentProof(key, "redeem", id, row.challenge, proof)) throw invalid();
      this.db.prepare("UPDATE enrollment SET state='issuing' WHERE id=?").run(id);
    });
    // No retry after this durable intent: all ambiguous outcomes require operator recovery.
    try {
      const installId = `auto-${id}`;
      const credential = await issuer.issue(installId);
      if (!/^[\x21-\x7e]{32,256}$/.test(credential.secret) || credential.secret.startsWith("op://") ||
          !/^op:\/\/DeLoSecrets\/[^/?#\r\n]+\/[^/?#\r\n]+$/i.test(credential.reference)) throw new Error("invalid issuer result");
      await registry.enroll(installId, credential.reference);
      this.tx(() => { if (this.row(id)?.state !== "issuing") throw conflict(); this.db.prepare("UPDATE enrollment SET state='redeemed' WHERE id=?").run(id); });
      return { status: "redeemed", install_id: installId, credential: credential.secret };
    } catch {
      try { this.tx(() => { this.db.prepare("UPDATE enrollment SET state='failed' WHERE id=? AND state='issuing'").run(id); }); } catch { /* persistent issuing is also terminal */ }
      throw new EnrollmentError(503, "issuance_failed");
    }
  }
}
