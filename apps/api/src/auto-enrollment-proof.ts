import { createPublicKey, randomBytes, verify, type KeyObject } from "node:crypto";

/** The signing transcript is stable across Node and Android SHA256withECDSA.
 * All strings are ASCII and individually validated before concatenation.
 * Only the public SPKI key and challenge need persist; signatures must not be logged.
 */
const ID = /^[a-f0-9]{32}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const PURPOSES = new Set(["create", "redeem", "status"]);

export type ProofPurpose = "create" | "redeem" | "status";

export function newEnrollmentNonce(): string {
  return randomBytes(32).toString("base64url");
}

export function enrollmentTranscript(purpose: ProofPurpose, requestId: string, challenge: string): Buffer {
  if (!PURPOSES.has(purpose) || requestId.length !== 32 || !ID.test(requestId) || challenge.length !== 43 || !CHALLENGE.test(challenge)) throw new Error("invalid proof input");
  // Reject non-canonical encodings even if a base64 decoder accepts them.
  if (Buffer.from(challenge, "base64url").toString("base64url") !== challenge) throw new Error("invalid proof input");
  return Buffer.from(`holocene-auto-enrollment-v1\n${purpose}\n${requestId}\n${challenge}`, "ascii");
}

/** Strictly accept a canonical DER P-256 SPKI public key, never a private key. */
export function parseEnrollmentPublicKey(encoded: unknown): KeyObject | null {
  if (typeof encoded !== "string" || encoded.length > 256 || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  try {
    const der = Buffer.from(encoded, "base64url");
    if (der.toString("base64url") !== encoded) return null;
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    if (key.type !== "public" || key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return null;
    if (!key.export({ format: "der", type: "spki" }).equals(der)) return null;
    return key;
  } catch { return null; }
}

/** DER ECDSA signature as returned by Android Keystore SHA256withECDSA. */
export function verifyEnrollmentProof(key: KeyObject, purpose: ProofPurpose, requestId: string, challenge: string, signature: unknown): boolean {
  if (key.type !== "public" || key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return false;
  if (typeof signature !== "string" || signature.length > 128 || !/^[A-Za-z0-9_-]+$/.test(signature)) return false;
  try {
    const bytes = Buffer.from(signature, "base64url");
    if (bytes.length < 8 || bytes.toString("base64url") !== signature) return false;
    return verify("sha256", enrollmentTranscript(purpose, requestId, challenge), key, bytes);
  } catch { return false; }
}
