import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { test } from "node:test";
import { enrollmentTranscript, newEnrollmentNonce, parseEnrollmentPublicKey, verifyEnrollmentProof } from "./auto-enrollment-proof.js";

const id = "1".repeat(32);
const make = () => {
  const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const encoded = keys.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
  const key = parseEnrollmentPublicKey(encoded);
  assert.ok(key);
  return { ...keys, encoded, key };
};

test("P-256 Android-compatible DER signatures bind purpose, request, fresh challenge and key", () => {
  const a = make(), b = make();
  const challenge = newEnrollmentNonce();
  const signature = sign("sha256", enrollmentTranscript("redeem", id, challenge), a.privateKey).toString("base64url");
  assert.equal(verifyEnrollmentProof(a.key, "redeem", id, challenge, signature), true);
  assert.equal(verifyEnrollmentProof(a.key, "create", id, challenge, signature), false);
  assert.equal(verifyEnrollmentProof(a.key, "redeem", "2".repeat(32), challenge, signature), false);
  assert.equal(verifyEnrollmentProof(a.key, "redeem", id, newEnrollmentNonce(), signature), false);
  assert.equal(verifyEnrollmentProof(b.key, "redeem", id, challenge, signature), false);
  assert.equal(verifyEnrollmentProof(a.privateKey, "redeem", id, challenge, signature), false);
  assert.equal(verifyEnrollmentProof(a.key, "redeem", id, challenge, signature + "="), false);
  assert.equal(verifyEnrollmentProof(a.key, "redeem", id, challenge, "AA"), false);
});

test("key parser rejects private, non-P256, malformed and noncanonical inputs", () => {
  const pair = make();
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const other = generateKeyPairSync("ec", { namedCurve: "secp384r1" });
  assert.equal(parseEnrollmentPublicKey(pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url")), null);
  assert.equal(parseEnrollmentPublicKey(rsa.publicKey.export({ format: "der", type: "spki" }).toString("base64url")), null);
  assert.equal(parseEnrollmentPublicKey(other.publicKey.export({ format: "der", type: "spki" }).toString("base64url")), null);
  assert.equal(parseEnrollmentPublicKey(pair.encoded + "="), null);
  assert.equal(parseEnrollmentPublicKey(randomBytes(40).toString("base64url")), null);
  assert.equal(parseEnrollmentPublicKey(null), null);
  assert.deepEqual(pair.key.export({ format: "der", type: "spki" }), pair.publicKey.export({ format: "der", type: "spki" }));
});

test("transcript is canonical and cannot inject a second field", () => {
  const challenge = newEnrollmentNonce();
  assert.equal(enrollmentTranscript("create", id, challenge).toString(), `holocene-auto-enrollment-v1\ncreate\n${id}\n${challenge}`);
  assert.throws(() => enrollmentTranscript("create", `${id}\n`, challenge));
  assert.throws(() => enrollmentTranscript("create", id, challenge + "\n"));
  assert.throws(() => enrollmentTranscript("create", id, "A".repeat(42) + "B"));
});

test("status proof is canonical DER/base64url and domain/request/challenge/key bound, intentionally replayable", () => {
  const a = make(), b = make(), challenge = newEnrollmentNonce();
  assert.equal(enrollmentTranscript("status", id, challenge).toString("ascii"),
    `holocene-auto-enrollment-v1\nstatus\n${id}\n${challenge}`);
  const proof = sign("sha256", enrollmentTranscript("status", id, challenge), a.privateKey).toString("base64url");
  for (let i = 0; i < 3; i++) assert.equal(verifyEnrollmentProof(a.key, "status", id, challenge, proof), true);
  for (const purpose of ["create", "redeem"] as const) {
    const wrong = sign("sha256", enrollmentTranscript(purpose, id, challenge), a.privateKey).toString("base64url");
    assert.equal(verifyEnrollmentProof(a.key, "status", id, challenge, wrong), false);
    assert.equal(verifyEnrollmentProof(a.key, purpose, id, challenge, proof), false);
  }
  assert.equal(verifyEnrollmentProof(a.key, "status", "2".repeat(32), challenge, proof), false);
  assert.equal(verifyEnrollmentProof(a.key, "status", id, newEnrollmentNonce(), proof), false);
  assert.equal(verifyEnrollmentProof(b.key, "status", id, challenge, proof), false);
  assert.equal(verifyEnrollmentProof(a.key, "status", id, challenge, undefined), false);
  assert.equal(verifyEnrollmentProof(a.key, "status", id, challenge, proof + "="), false);
});
