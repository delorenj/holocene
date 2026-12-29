"use client";

type GoogleCredential = { credential?: string; state?: string };
type GoogleIdentity = {
  initialize(options: { client_id: string; callback(response: GoogleCredential): void }): void;
  renderButton(element: HTMLElement, options: { theme: string; size: string; text: string; width: number; state: string }): void;
};
declare global { interface Window { google?: { accounts: { id: GoogleIdentity } } } }

const GIS_URL = "https://accounts.google.com/gsi/client";
let loading: Promise<GoogleIdentity> | undefined;
type Attempt = { state: string; cancelled: boolean; finish: (credential: string | null) => void };
let active: Attempt | undefined;
const owners = new WeakMap<HTMLElement, Attempt>();
let initialized: { api: GoogleIdentity; clientId: string } | undefined;

/** Load only Google's fixed GIS script. No token is stored or serialized by this helper. */
export function loadOperatorIdentity(): Promise<GoogleIdentity> {
  if (window.google?.accounts.id) return Promise.resolve(window.google.accounts.id);
  if (loading) return loading;
  loading = new Promise<GoogleIdentity>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = GIS_URL; script.async = true;
    script.onload = () => window.google?.accounts.id ? resolve(window.google.accounts.id) : reject(new Error("GIS unavailable"));
    script.onerror = () => reject(new Error("GIS unavailable"));
    document.head.appendChild(script);
  }).catch(error => { loading = undefined; throw error; });
  return loading;
}

/** Pass a signal created before calling; abort works even while GIS is loading. */
export async function operatorSignIn(element: HTMLElement, clientId: string, onCredential: (credential: string) => void, onError: () => void, signal: AbortSignal): Promise<() => void> {
  if (!clientId) throw new Error("Google client ID unavailable");
  const random = new Uint8Array(16); crypto.getRandomValues(random);
  const state = Array.from(random, b => b.toString(16).padStart(2, "0")).join("");
  const attempt: Attempt = { state, cancelled: false, finish: credential => credential ? onCredential(credential) : onError() };
  const cleanup = () => {
    attempt.cancelled = true;
    if (active === attempt) active = undefined;
    if (owners.get(element) === attempt) { owners.delete(element); element.replaceChildren(); }
    signal.removeEventListener("abort", cleanup);
  };
  if (signal.aborted) { cleanup(); return cleanup; }
  signal.addEventListener("abort", cleanup, { once: true });
  try {
    const api = await loadOperatorIdentity();
    if (attempt.cancelled || signal.aborted) { cleanup(); return cleanup; }
    if (active) { const previous = active; active = undefined; previous.cancelled = true; previous.finish(null); }
    if (initialized?.api !== api || initialized.clientId !== clientId) {
      api.initialize({ client_id: clientId, callback: response => {
        if (!active || active.cancelled || response.state !== active.state) return;
        const current = active; active = undefined;
        current.finish(typeof response.credential === "string" && response.credential ? response.credential : null);
      } });
      initialized = { api, clientId };
    }
    if (attempt.cancelled || signal.aborted) { cleanup(); return cleanup; }
    active = attempt; owners.set(element, attempt);
    element.replaceChildren();
    api.renderButton(element, { theme: "outline", size: "large", text: "continue_with", width: 280, state });
    return cleanup;
  } catch (error) { cleanup(); throw error; }
}

export function submitEvaluationAssessment(path: string, assessment: unknown, credential: string, signal?: AbortSignal): Promise<Response> {
  return fetch("/api/operator-assessment", { method: "POST", credentials: "same-origin", cache: "no-store", signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${credential}` }, body: JSON.stringify({ path, assessment }) });
}

export function readGenesisPrivate(path: string, credential: string, signal?: AbortSignal): Promise<Response> {
  return fetch("/api/operator-private-read", { method: "POST", credentials: "same-origin", cache: "no-store", signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${credential}` }, body: JSON.stringify({ path }) });
}
