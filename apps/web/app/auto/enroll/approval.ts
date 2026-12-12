export type ApprovalResult = "approved" | "invalid" | "sign-in" | "rate-limit" | "unavailable";

/** Only the exact confirmed backend response is success. Never display the code or token in an error. */
export async function approveCode(code: string, idToken: string, send: typeof fetch = fetch): Promise<ApprovalResult> {
  if (!/^\d{8}$/.test(code)) return "invalid";
  if (!idToken) return "sign-in";
  try {
    const response = await send("/api/auto-enrollment/approve", {
      method: "POST", cache: "no-store", redirect: "manual",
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
}
