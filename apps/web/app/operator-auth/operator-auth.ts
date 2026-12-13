"use client";

type GoogleCredential = { credential?: string; state?: string };
type GoogleIdentity = {
  initialize(options: { client_id: string; callback(response: GoogleCredential): void }): void;
  renderButton(element: HTMLElement, options: { theme: string; size: string; text: string; width: number; state: string }): void;
};
declare global { interface Window { google?: { accounts: { id: GoogleIdentity } } } }

const GIS_URL = "https://accounts.google.com/gsi/client";
let loading: Promise<GoogleIdentity> | undefined;
let active: { state: string; finish: (credential: string | null) => void } | undefined;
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

/** Render one state-bound GIS attempt. Cancelling invalidates late callbacks. */
export async function operatorSignIn(element: HTMLElement, clientId: string, onCredential: (credential: string) => void, onError: () => void): Promise<() => void> {
  if (!clientId) throw new Error("Google client ID unavailable");
  const api = await loadOperatorIdentity();
  if (active) { active.finish(null); active = undefined; }
  if (initialized?.api !== api || initialized.clientId !== clientId) {
    api.initialize({ client_id: clientId, callback: response => {
      if (!active || response.state !== active.state) return;
      const attempt = active; active = undefined;
      attempt.finish(typeof response.credential === "string" && response.credential ? response.credential : null);
    } });
    initialized = { api, clientId };
  }
  const random = new Uint8Array(16); crypto.getRandomValues(random);
  const state = Array.from(random, b => b.toString(16).padStart(2, "0")).join("");
  active = { state, finish: credential => credential ? onCredential(credential) : onError() };
  element.replaceChildren();
  api.renderButton(element, { theme: "outline", size: "large", text: "continue_with", width: 280, state });
  return () => { if (active?.state === state) active = undefined; element.replaceChildren(); };
}

export function readGenesisPrivate(path: string, credential: string, signal?: AbortSignal): Promise<Response> {
  return fetch("/api/operator-private-read", { method: "POST", credentials: "same-origin", cache: "no-store", signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${credential}` }, body: JSON.stringify({ path }) });
}
