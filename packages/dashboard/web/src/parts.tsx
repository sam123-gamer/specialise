/** Small pieces used on every page. */
import { useEffect, useId, useRef, useState, useSyncExternalStore, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Chat } from "../../shared/types.ts";
import { keepPlace } from "./focus.ts";
import { go } from "./state.ts";

export function Link({ to, children, ...rest }: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "onClick"> & { to: string; children: ReactNode }) {
  const open = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return; // The key is kept per tab, so a new one will ask for the link.
    event.preventDefault();
    go(to);
  };
  return <a href={to} onClick={open} {...rest}>{children}</a>;
}

/** A button that shows when its work is under way, and can't be pressed twice. */
export function Button({ kind = "plain", busy, hold, children, onClick, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & {
  kind?: "solid" | "plain" | "quiet" | "danger"; busy?: boolean; onClick?(): unknown;
  /** Ignores presses for now, but keeps the keyboard on it, which `disabled` wouldn't. */
  hold?: boolean;
}) {
  const [working, setWorking] = useState(false);
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const button = useRef<HTMLButtonElement>(null);
  const press = async () => {
    const held = document.activeElement === button.current;
    const result = onClick?.();
    if (held) void Promise.resolve(result).finally(() => keepPlace(button.current)).catch(() => {});
    if (!(result instanceof Promise)) return;
    setWorking(true);
    await result.finally(() => { if (here.current) setWorking(false); });
  };
  const waiting = busy || working;
  const still = waiting || hold;
  return (
    <button type="button" ref={button} className={`button ${kind}`} {...rest} aria-disabled={still || undefined} aria-busy={waiting || undefined}
      onClick={(event) => {
        if (still) event.preventDefault(); // Also stops a form being sent twice.
        else if (onClick) void press();
      }}>
      {children}
    </button>
  );
}

export type Tone = "off" | "work" | "ask" | "good" | "bad";

/** A round signal lamp, like the ones on the website's job board. Always sits beside words that say the same. */
export const Lamp = ({ tone }: { tone: Tone }) => <i className={`lamp ${tone}`} aria-hidden="true" />;

export function chatStatus({ state, status, subAgents = [] }: Pick<Chat, "state" | "status"> & Partial<Pick<Chat, "subAgents">>): { tone: Tone; text: string } {
  if (state === "awaiting_approval" || subAgents.some((agent) => agent.state === "awaiting_approval")) return { tone: "ask", text: "Needs you" };
  if (state === "paused") return { tone: "ask", text: "Paused" };
  if (status === "running") return { tone: "work", text: state === "running_tool" ? "Working" : "Thinking" };
  return {
    new: { tone: "off", text: "Not started" }, completed: { tone: "good", text: "Finished" }, stopped: { tone: "off", text: "Stopped" },
    refused: { tone: "bad", text: "Declined" }, limit: { tone: "bad", text: "Hit a limit" }, failed: { tone: "bad", text: "Failed" },
    interrupted: { tone: "off", text: "Cut short when the app closed" },
  }[status] as { tone: Tone; text: string };
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children(id: string, hintId: string | undefined): ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id, hint ? `${id}-hint` : undefined)}
      {hint && <p className="hint" id={`${id}-hint`}>{hint}</p>}
    </div>
  );
}

export function TextField({ label, hint, value, onChange, secret, autoFocus, ...rest }: {
  label: string; hint?: ReactNode; value: string; onChange(value: string): void; secret?: boolean; placeholder?: string; autoFocus?: boolean; required?: boolean; className?: string;
}) {
  return (
    <Field label={label} hint={hint}>
      {(id, hintId) => (
        <input id={id} aria-describedby={hintId} type={secret ? "password" : "text"} value={value} autoComplete={secret ? "new-password" : "off"}
          autoCapitalize="off" spellCheck={false} data-1p-ignore data-lpignore="true" autoFocus={autoFocus} data-first={autoFocus || undefined} onChange={(event) => onChange(event.target.value)} {...rest} />
      )}
    </Field>
  );
}

export function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange(value: NoInfer<T>): void }) {
  const name = useId();
  return (
    <fieldset className="choice">
      <legend className="unseen">{label}</legend>
      {options.map(([id, text]) => (
        <label key={id}><input type="radio" name={name} checked={id === value} onChange={() => onChange(id)} /><span>{text}</span></label>
      ))}
    </fieldset>
  );
}

export function Switch({ on, label, onChange }: { on: boolean; label: string; onChange(on: boolean): void }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className="switch" onClick={() => onChange(!on)}><i /></button>;
}

/** The browser's own dialog, which keeps the keyboard inside and closes with Escape. */
export function Dialog({ title, onClose, children, wide, className = "" }: { title: string; onClose(): void; children: ReactNode; wide?: boolean; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [opener] = useState(() => document.activeElement); // Read now, before anything inside takes the keyboard.
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      // Opening moves the keyboard to the Close button, which is rarely what anyone wants first.
      (dialog.querySelector<HTMLElement>("[data-first]") ?? dialog.querySelector<HTMLElement>("input:not([type=radio]), select, textarea"))?.focus();
    }
    return () => {
      dialog?.close();
      if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) opener.focus();
      keepPlace(opener);
    };
  }, [opener]);
  return (
    <dialog ref={ref} aria-labelledby={id} className={`${wide ? "wide" : ""} ${className}`.trim()} onCancel={(event) => { if (event.target !== event.currentTarget) return; event.preventDefault(); onClose(); }}
      onMouseDown={(event) => { if (event.target === ref.current) onClose(); }}>
      <div className="dialog-body">
        <header><h2 id={id}>{title}</h2><Button kind="quiet" onClick={onClose}>Close</Button></header>
        {children}
      </div>
    </dialog>
  );
}

export interface Confirmation { title: string; body: ReactNode; verb: string; run(): unknown }

/** Asks before something that can't be taken back. Call `ask`, and render `dialog` anywhere. */
export function useConfirm() {
  const [asking, ask] = useState<Confirmation | null>(null);
  const close = () => ask(null);
  // Drawn on the body, so the styles around the button that asked don't reach into it.
  const dialog = asking && createPortal(
    <Dialog title={asking.title} onClose={close}>
      <p>{asking.body}</p>
      <div className="actions">
        <Button kind="danger" onClick={async () => { await asking.run(); close(); }}>{asking.verb}</Button>
        <Button kind="quiet" data-first onClick={close}>Cancel</Button>
      </div>
    </Dialog>, document.body);
  return { ask, dialog };
}

/** Added and removed lines. The signs stay, so it reads without colour. */
export function Diff({ text, max }: { text: string; max?: number }) {
  const [all, setAll] = useState(false);
  const lines = text.split("\n");
  const shown = max === undefined || all ? lines : lines.slice(0, max);
  return (
    <div className="code diff" tabIndex={0} role="region" aria-label="Changes">
      <pre>{shown.map((line, i) => (
        <span key={i} className={line.startsWith("@@") ? "place" : line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : ""}>{line || " "}{"\n"}</span>
      ))}</pre>
      {shown.length < lines.length && <Button kind="quiet" onClick={() => setAll(true)}>Show {lines.length - shown.length} more lines</Button>}
    </div>
  );
}

export const Output = ({ text }: { text: string }) => <div className="code" tabIndex={0} role="region" aria-label="Output"><pre>{text}</pre></div>;

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><h2>{title}</h2>{children}</div>;
}

export function Page({ title, lead, back, actions, children }: { title: string; back?: ReactNode; lead?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="page">
      <header className="page-head"><div>{back}<h1>{title}</h1>{lead && <p>{lead}</p>}</div>{actions && <div className="actions">{actions}</div>}</header>
      {children}
    </div>
  );
}

/** Grey lines where content is on its way, with words for screen readers. */
export function Skeleton({ label, page }: { label: string; page?: boolean }) {
  return <div className={`skeleton ${page ? "page" : ""}`.trim()} role="status"><span className="unseen">{label}</span><i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" /></div>;
}

/** What a page shows while it waits, or when asking failed. */
export function Waiting({ loading, error, reload, what }: { loading: boolean; error?: string | undefined; reload(): unknown; what: string }) {
  if (error) return <div className="problem" role="alert"><p>{error}</p><Button onClick={reload}>Try again</Button></div>;
  return loading ? <Skeleton label={`Loading ${what}`} /> : null;
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
export function ago(time: string | number): string {
  const seconds = (new Date(time).getTime() - Date.now()) / 1000;
  for (const [unit, size] of [["day", 86_400], ["hour", 3600], ["minute", 60]] as const) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  }
  return "just now";
}
// One clock for every relative time on screen. It only runs while something shows one.
let tick = 0, clock = 0;
const ticking = new Set<() => void>();
const onTick = (listener: () => void) => {
  ticking.add(listener);
  clock ||= window.setInterval(() => { tick += 1; for (const one of ticking) one(); }, 20_000);
  return () => {
    ticking.delete(listener);
    if (ticking.size === 0) { clearInterval(clock); clock = 0; }
  };
};
export function Ago({ time }: { time: string | number }) {
  useSyncExternalStore(onTick, () => tick);
  return <time dateTime={new Date(time).toISOString()} title={new Date(time).toLocaleString()}>{ago(time)}</time>;
}

export const tokens = (n: number): string => (n < 1000 ? String(n) : n < 1e6 ? `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K` : `${(n / 1e6).toFixed(1)}M`);
export const folderName = (path: string): string => path.split("/").filter(Boolean).at(-1) ?? path;
export const gigabytes = (bytes: number): string => (bytes / 1e9).toFixed(1);
export const External = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
