export type ApprovalResult = "approved" | "invalid" | "sign-in" | "rate-limit" | "unavailable";

export const APPROVAL_TIMEOUT_MS = 15_000;

/** Only the exact confirmed backend response is success. The deadline includes reading the body. */
export async function approveCode(code: string, idToken: string, send: typeof fetch = fetch, timeoutMs = APPROVAL_TIMEOUT_MS): Promise<ApprovalResult> {
  if (!/^\d{8}$/.test(code)) return "invalid";
  if (!idToken) return "sign-in";
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<ApprovalResult>(resolve => {
    timer = setTimeout(() => { controller.abort(); resolve("unavailable"); }, timeoutMs);
  });
  const request = async (): Promise<ApprovalResult> => {
    try {
      const response = await send("/api/auto-enrollment/approve", {
        method: "POST", cache: "no-store", redirect: "manual", signal: controller.signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ code })
      });
      if (response.status === 401 || response.status === 403) return "sign-in";
      if (response.status === 409 || response.status === 400) return "invalid";
      if (response.status === 429) return "rate-limit";
      if (!response.ok) return "unavailable";
      const result: unknown = await response.json();
      return result !== null && typeof result === "object" && (result as { status?: unknown }).status === "approved"
        ? "approved" : "unavailable";
    } catch {
      return "unavailable";
    }
  };
  try { return await Promise.race([request(), deadline]); }
  finally { clearTimeout(timer); }
}
