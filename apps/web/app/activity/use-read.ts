"use client";
import { useEffect, useState } from "react";

/** Per-resource last-good state; a changed identity never renders the previous resource's response. */
export function useRead<T>(url: string) {
  const [value, setValue] = useState<{ url: string; data: T; at: string }>();
  const [failure, setFailure] = useState<{ url: string; status: number }>();
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    const read = async () => {
      try {
        const response = await fetch(url, { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
        if (!response.ok) { if (live) setFailure({ url, status: response.status }); return; }
        const data = await response.json() as T;
        if (live) { setValue({ url, data, at: new Date().toISOString() }); setFailure(undefined); }
      } catch { if (live) setFailure({ url, status: 0 }); }
      finally { if (live) timer = setTimeout(read, document.hidden ? 20000 : 5000); }
    };
    void read();
    return () => { live = false; clearTimeout(timer); controller.abort(); };
  }, [url, nonce]);
  return { data: value?.url === url ? value.data : undefined, at: value?.url === url ? value.at : undefined,
    failure: failure?.url === url ? failure.status : undefined, reload: () => setNonce((n) => n + 1) };
}
