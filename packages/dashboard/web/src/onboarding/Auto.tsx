/** Automatic setup: finds what's here, applies safe defaults, and ticks each one off as it finishes. */
import { useEffect, useRef, useState } from "react";
import type { AutoPart, AutoResult } from "../../../server/onboarding.ts";
import { call } from "../api.ts";
import { Icon } from "../icons.tsx";
import { Button } from "../parts.tsx";
import { AgentSignIns } from "./AgentSignIns.tsx";
import "../styles/onboarding.css";

const PARTS: readonly (readonly [AutoPart, string, string])[] = [
  ["computer", "This computer", "Looking at your hardware and tools"],
  ["agents", "Starting agent", "Looking for coding agents"],
  ["model", "Default model", "Choosing a model"],
  ["safety", "Safety", "Setting how much agents may do alone"],
  ["project", "Project", "Finding your latest project"],
  ["email", "Email", "Checking email delivery"],
];

/** The server limits each check too. This covers a server that stops answering. */
const PATIENCE = 40_000;

export interface AutoChoices { safety?: "ask-all" | "ask-edits" | "edit-free"; model?: { provider: string; model: string }; projects?: string[] }

export function Auto({ onDone, onManual }: { onDone(): void; onManual(answers: AutoChoices): void }) {
  const [results, setResults] = useState<Partial<Record<AutoPart, AutoResult>>>({});
  const started = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const finished = PARTS.filter(([part]) => results[part]).length;
  const ready = finished === PARTS.length;

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    for (const [part] of PARTS) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("late")), PATIENCE); });
      void Promise.race([call("autoSetup", { part }), late])
        .catch((): AutoResult => ({ state: "note", value: "Skipped for now", why: "Couldn't check. You can set this later." }))
        .then((result) => setResults((old) => ({ ...old, [part]: result })))
        .finally(() => clearTimeout(timer));
    }
  }, []);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [ready]);

  const choices = (): AutoChoices => {
    const safety = results.safety?.choice?.safety;
    const model = results.model?.choice?.model;
    const project = results.project?.choice?.project;
    return { ...(safety ? { safety } : {}), ...(model ? { model } : {}), ...(project ? { projects: [project] } : {}) };
  };

  return (
    <div className="onboarding">
      <header className="ob-top">
        <b className="ob-mark">SPECIALISE</b>
        <span className="ob-count">{finished} of {PARTS.length}</span>
      </header>
      <main className="ob-body">
        <div className="ob-card wide">
          <h1 ref={heading} tabIndex={-1}>{ready ? "You're set" : "Setting things up"}</h1>
          <p className="lead" role="status">{ready ? "Here is what was chosen. Nothing was signed in to, downloaded or bought." : "Nothing for you to do. This takes a few seconds."}</p>
          <div className="ob-meter" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={PARTS.length} aria-valuenow={finished}><i style={{ width: `${(finished / PARTS.length) * 100}%` }} /></div>
          <ul className="ob-list ob-auto">
            {PARTS.map(([part, title, working]) => {
              const result = results[part];
              return (
                <li key={part} className={result ? result.state : "busy"}>
                  <span className="mark" aria-hidden="true">{result?.state === "done" ? <Icon name="check" /> : result ? "!" : null}</span>
                  <div>
                    <span className="what">{title}<span className="sr">{result ? (result.state === "done" ? ", done" : ", needs a look later") : ", in progress"}</span></span>
                    <b>{result ? result.value : working}</b>
                    {result?.why && <small>{result.why}</small>}
                    {result?.cost && <small className="pays">Who pays: {result.cost}</small>}
                    {part === "agents" && result && <AgentSignIns onSignedIn={(next) => setResults((old) => ({ ...old, agents: next }))} />}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </main>
      <footer className="ob-foot">
        <button type="button" className="text-button" onClick={() => onManual(choices())}>{ready ? "Change anything" : "Set up manually"}</button>
        <span className="ob-actions">
          {!ready && <Button kind="quiet" onClick={onDone}>Skip</Button>}
          <Button kind="solid" disabled={!ready} onClick={onDone}>Looks good</Button>
        </span>
      </footer>
    </div>
  );
}
