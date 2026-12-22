/** Fields for signing in and for account settings. They work with password managers, paste and screen readers. */
import { passwordRules } from "@specialise/accounts/rules";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Refused } from "../api.ts";

/** A problem to show, and when the person may try again if they have to wait. */
export interface Problem {
  text: string;
  /** Which field it's about, if one. */
  field?: string;
  /** Time (ms since 1970) after which trying again can work. */
  until?: number;
  code?: string;
}

/** Turns anything thrown by a request into words to show. */
export function problemOf(error: unknown, field?: string): Problem {
  if (error instanceof Refused) {
    const until = error.retryAfter ? Date.now() + error.retryAfter * 1000 : undefined;
    return { text: error.message, ...(error.code ? { code: error.code } : {}), ...(until ? { until } : {}), ...(field && error.code === "weak_password" ? { field } : {}) };
  }
  return { text: error instanceof Error ? error.message : String(error) };
}

/** Seconds until a moment, ticking once a second. */
const secondsUntil = (until: number | undefined): number => (until ? Math.max(0, Math.ceil((until - Date.now()) / 1000)) : 0);

export function useCountdown(until: number | undefined): number {
  const [seconds, setSeconds] = useState(() => secondsUntil(until));
  useEffect(() => {
    setSeconds(secondsUntil(until));
    if (!until) return;
    const timer = setInterval(() => {
      const next = secondsUntil(until);
      setSeconds(next);
      if (next === 0) clearInterval(timer);
    }, 250);
    return () => clearInterval(timer);
  }, [until]);
  return seconds;
}

/** 0:28, or 14:05. */
export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** The problem with a form, read out when it appears. A wait shows its countdown without repeating itself. */
export function Alert({ problem, quietly }: { problem: Problem | null; /** Read out only, when the field shows it already. */ quietly?: boolean }) {
  const left = useCountdown(problem?.until);
  return (
    <div className="auth-alert-slot">
      <div role="alert">{problem && <p className={quietly ? "unseen" : "auth-alert"}>{problem.text}</p>}</div>
      {problem?.until !== undefined && !quietly && (
        <p className="auth-wait">{left > 0 ? <>You can try again in <span className="tabular">{clock(left)}</span>.</> : "You can try again now."}</p>
      )}
    </div>
  );
}

interface InputProps {
  label: string;
  value: string;
  onChange(value: string): void;
  autoComplete: string;
  type?: "text" | "email";
  hint?: ReactNode;
  error?: string | undefined;
  autoFocus?: boolean;
  aside?: ReactNode;
  name?: string;
}

/** A labelled field. `aside` sits at the end of the label row, such as "Forgot password?". */
export function Input({ label, value, onChange, autoComplete, type = "text", hint, error, autoFocus, aside, name }: InputProps) {
  const id = useId();
  const described = [hint ? `${id}-hint` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  return (
    <div className="field auth-field">
      <div className="auth-label"><label htmlFor={id}>{label}</label>{aside}</div>
      <input id={id} name={name} type={type} value={value} autoComplete={autoComplete} autoFocus={autoFocus} spellCheck={false}
        autoCapitalize={type === "email" ? "off" : "words"} aria-invalid={error ? true : undefined} aria-describedby={described}
        onChange={(event) => onChange(event.target.value)} />
      {hint && <p className="hint" id={`${id}-hint`}>{hint}</p>}
      {error && <p className="auth-field-error" id={`${id}-error`}>{error}</p>}
    </div>
  );
}

/** A password with a show button, and the rules beside a new one. */
export function Password({ label = "Password", value, onChange, isNew, email = "", error, autoFocus, aside }: {
  label?: string; value: string; onChange(value: string): void; isNew?: boolean; email?: string; error?: string | undefined; autoFocus?: boolean; aside?: ReactNode;
}) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const described = [isNew ? `${id}-rules` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  return (
    <div className="field auth-field">
      <div className="auth-label"><label htmlFor={id}>{label}</label>{aside}</div>
      <div className="auth-secret">
        <input id={id} type={shown ? "text" : "password"} value={value} autoComplete={isNew ? "new-password" : "current-password"} autoFocus={autoFocus}
          spellCheck={false} autoCapitalize="off" autoCorrect="off" maxLength={200} aria-invalid={error ? true : undefined} aria-describedby={described}
          onChange={(event) => onChange(event.target.value)} />
        <button type="button" className="auth-reveal" aria-pressed={shown} aria-label={shown ? "Hide password" : "Show password"} onClick={() => setShown(!shown)}>
          {shown ? "Hide" : "Show"}
        </button>
      </div>
      {isNew && <Rules id={`${id}-rules`} password={value} email={email} />}
      {error && <p className="auth-field-error" id={`${id}-error`}>{error}</p>}
    </div>
  );
}

export const passwordReady = (password: string, email = ""): boolean => passwordRules(password, email).every(({ met }) => met);

function Rules({ id, password, email }: { id: string; password: string; email: string }) {
  return (
    <ul className="auth-rules" id={id}>
      {passwordRules(password, email).map(({ id: rule, text, met }) => (
        <li key={rule} data-met={met || undefined}>
          <svg viewBox="0 0 16 16" aria-hidden="true">{met ? <path d="m4 8.5 2.5 2.5L12 5.5" /> : <circle cx="8" cy="8" r="2" />}</svg>
          <span className="unseen">{met ? "Done: " : "Needed: "}</span>{text}
        </li>
      ))}
    </ul>
  );
}

/**
 * One box for a 6-digit code, or a recovery code. Takes a pasted or autofilled
 * code whole, ignores spaces and dashes in it, and sends it once all 6 digits are in.
 */
export function CodeInput({ value, onChange, onComplete, recovery, error, label, busy }: {
  value: string; onChange(value: string): void; onComplete?(code: string): void; recovery?: boolean; error?: string | undefined; label: string; busy?: boolean;
}) {
  const id = useId();
  const box = useRef<HTMLInputElement>(null);
  const sent = useRef("");
  // After a wrong code, select it so typing replaces it.
  useEffect(() => { if (error) { box.current?.focus(); box.current?.select(); } }, [error]);
  useEffect(() => { box.current?.focus(); }, [recovery]);
  const tidy = (text: string) => recovery
    ? text.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 11)
    : text.replace(/\D/g, "").slice(0, 6);
  return (
    <div className="field auth-field">
      <label htmlFor={id}>{label}</label>
      <input id={id} ref={box} className={`auth-code ${recovery ? "recovery" : ""}`} value={value} name={recovery ? "recovery-code" : "code"}
        autoComplete={recovery ? "off" : "one-time-code"} inputMode={recovery ? "text" : "numeric"} enterKeyHint="go"
        placeholder={recovery ? "xxxxx-xxxxx" : undefined} spellCheck={false} autoCapitalize="off" autoCorrect="off" autoFocus
        aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => {
          const next = tidy(event.target.value);
          onChange(next);
          if (!recovery && next.length === 6 && next !== sent.current && !busy) {
            sent.current = next;
            onComplete?.(next);
          }
          if (next.length < 6) sent.current = "";
        }} />
      {error && <p className="auth-field-error" id={`${id}-error`}>{error}</p>}
    </div>
  );
}

/** The product mark, larger, for the top of the sign-in card. */
export const Mark = () => <span className="mark auth-mark" aria-hidden="true"><svg viewBox="0 0 32 32"><path d="M9 16h14M16 9v14" /></svg></span>;
