"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Brand, ThemeToggle, useTheme } from "../../hub/hub-app";
import { HubShell } from "../../hub/hub-shell";
import { operatorSignIn } from "../../operator-auth/operator-auth";
import { approveCode, type ApprovalResult } from "./approval";

const messages: Record<Exclude<ApprovalResult, "approved">, string> = {
  invalid: "That code is invalid, expired or already used. Get a new code from the installation and try again.",
  "sign-in": "Approval was denied. Check that you used the operator’s Google account; if it still fails, contact the Holocene operator to check approval configuration.",
  "rate-limit": "Too many attempts. Wait a moment, then try again.",
  unavailable: "Approval could not be confirmed; it may have succeeded. Check the installation. If it still needs approval, get a new code and try again."
};

export function EnrollmentApp({ clientId }: { clientId: string }) {
  const [theme, toggleTheme] = useTheme();
  const [code, setCode] = useState("");
  const [state, setState] = useState<"enter" | "identity" | "sending" | "approved">("enter");
  const [message, setMessage] = useState("");
  const button = useRef<HTMLDivElement>(null);
  const attempt = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; attempt.current?.abort(); };
  }, []);

  useEffect(() => {
    if (state !== "identity" || !clientId || !button.current) return;
    const controller = new AbortController();
    const selectedCode = code;
    attempt.current = controller;
    const fail = () => { if (!controller.signal.aborted) setMessage("Google sign-in could not load. Check your connection and try again."); };
    void operatorSignIn(button.current, clientId, async credential => {
      if (controller.signal.aborted || submitting.current || !mounted.current) return;
      submitting.current = true;
      controller.abort();
      setState("sending");
      const result = await approveCode(selectedCode, credential);
      submitting.current = false;
      if (!mounted.current) return;
      if (result === "approved") { setCode(""); setState("approved"); setMessage(""); }
      else { setState("enter"); setMessage(messages[result]); }
    }, fail, controller.signal).catch(fail);
    return () => { controller.abort(); if (attempt.current === controller) attempt.current = null; };
  }, [state, clientId, code]);

  function begin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^\d{8}$/.test(code)) { setMessage("Enter the eight-digit code shown by the installation."); return; }
    setMessage("");
    setState("identity");
  }
  function back() { attempt.current?.abort(); setMessage(""); setState("enter"); }

  return <div className="hub-root" data-theme={theme}>
    <HubShell current="auto-enroll"><Brand /><ThemeToggle theme={theme} onToggle={toggleTheme} /></HubShell>
    <main id="hub-content" className="enrollment">
      <a className="enrollment-back" href="/">← Holocene</a>
      <h1>Approve an installation</h1>
      <p>Enter the eight-digit code from Holocene Auto. Only approve an installation you started.</p>
      {state === "approved" ? <section className="enrollment-status" role="status">
        <h2>Approval sent</h2><p>The installation can now continue. Approval does not mean setup has finished.</p>
        <button type="button" onClick={() => { setCode(""); setState("enter"); }}>Approve another installation</button>
      </section> : <>
        {state === "enter" && <form onSubmit={begin} noValidate>
          <label htmlFor="enrollment-code">Installation code</label>
          <p id="code-hint">Eight digits, shown by the installation.</p>
          <input id="enrollment-code" type="text" inputMode="numeric" autoComplete="off" pattern="[0-9]*" maxLength={8}
            aria-describedby="code-hint" value={code} onChange={e => { setCode(e.target.value.replace(/[^0-9]/g, "").slice(0, 8)); setMessage(""); }} />
          <button className="enrollment-primary" type="submit">Continue</button>
        </form>}
        {state === "identity" && <section className="enrollment-status">
          <h2>Confirm it’s you</h2><p>Continue with the operator’s Google account to approve this code. Google sign-in is separate from your Holocene session.</p>
          {!clientId ? <p role="alert">Approval sign-in is not configured. Contact the Holocene operator.</p> : <div ref={button} />}
          <button type="button" onClick={back}>Change code</button>
        </section>}
        {state === "sending" && <p className="enrollment-status" role="status">Checking and sending approval…</p>}
        {message && <p className="enrollment-error" role="alert">{message}</p>}
      </>}
    </main>
  </div>;
}
