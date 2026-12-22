import { useEffect, useRef, useState } from "react";
import type { Approval } from "../../shared/types.ts";
import { call } from "./api.ts";
import { Ago, Button, Diff, Output } from "./parts.tsx";
import { attempt, useApp } from "./state.ts";

/** A click or key meant for something else shouldn't answer a question that has just appeared. */
const SETTLE_MS = 700;

/** The question, in words. */
export const asks = ({ action, target }: Approval["proposal"]): string => QUESTION[action](target);

const QUESTION: Record<Approval["proposal"]["action"], (target: string) => string> = {
  read: (target) => `Read ${target}?`,
  edit: (target) => `Change ${target}?`,
  shell: () => "Run this command?",
  agent: (target) => `Start a sub-agent for ${target}?`,
  connector: (target) => `Use ${target.replace("/", ": ")}?`,
  deploy: (target) => `Deploy ${target}?`,
  dns: (target) => `Work on DNS for ${target}?`,
};

export function ApprovalCard({ approval, from }: { approval: Approval; from?: string }) {
  const { id, proposal, askedAt } = approval;
  const { approvals } = useApp();
  const waiting = approvals.map((one) => one.id).join();
  const [ready, setReady] = useState(false);
  // It slides in once, when it's asked, not each time a page shows it.
  const [isNew] = useState(() => Date.now() - Date.parse(askedAt) < 3000);
  const [whole, setWhole] = useState(false);
  const [cut, setCut] = useState(false);
  const detail = useRef<HTMLDivElement>(null);
  // Waits again when another question comes or goes, because that can slide this one under the pointer.
  useEffect(() => {
    setReady(false);
    const timer = setTimeout(() => setReady(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [id, waiting]);
  useEffect(() => {
    const box = detail.current?.querySelector(".code");
    if (!box) return;
    const watch = new ResizeObserver(() => setCut(box.scrollHeight > box.clientHeight + 1));
    watch.observe(box);
    return () => watch.disconnect();
  }, []);
  const answer = (decision: "once" | "session" | "deny") => attempt(() => call("answer", { id, decision }));
  return (
    <section className={`approval gradient-edge ${isNew ? "new" : ""}`} aria-labelledby={`ask-${id}`} tabIndex={-1}>
      <header><h3 id={`ask-${id}`}>{asks(proposal)}</h3><p>{from && <span>{from}</span>}<span>Asked <Ago time={askedAt} /></span></p></header>
      {proposal.action !== "read" && (
        <div className={`detail ${whole ? "whole" : ""}`} ref={detail}>
          {proposal.action === "edit" ? <Diff text={proposal.preview} /> : <Output text={proposal.preview} />}
          {(cut || whole) && <Button kind="quiet" aria-expanded={whole} onClick={() => setWhole(!whole)}>{whole ? "Show less" : `There's more. Show all ${proposal.preview.split("\n").length} lines`}</Button>}
        </div>
      )}
      <p className="effect">{proposal.reversible ? "This can be undone." : proposal.action === "shell" ? "Undo can't reverse what a command does." : "SPECIALISE can't undo this for you."}</p>
      <div className="actions">
        <Button kind="solid" aria-describedby={`ask-${id}`} hold={!ready} onClick={() => answer("once")}>Allow once</Button>
        {!proposal.onceOnly && <Button aria-describedby={`ask-${id}`} hold={!ready} onClick={() => answer("session")}>{proposal.action === "shell" ? "Allow this command in this chat" : "Allow in this chat"}</Button>}
        <Button aria-describedby={`ask-${id}`} hold={!ready} onClick={() => answer("deny")}>Don't allow</Button>
      </div>
    </section>
  );
}
