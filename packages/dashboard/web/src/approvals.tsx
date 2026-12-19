import { useEffect, useState } from "react";
import type { Approval } from "../../shared/types.ts";
import { call } from "./api.ts";
import { Ago, Button, Diff, Output } from "./parts.tsx";
import { attempt } from "./state.ts";

/** A click or key meant for something else shouldn't answer a question that has just appeared. */
const SETTLE_MS = 700;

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
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [id]);
  const answer = (decision: "once" | "session" | "deny") => attempt(() => call("answer", { id, decision }));
  return (
    <section className="approval" aria-label="Needs your answer">
      <header><h3>{QUESTION[proposal.action](proposal.target)}</h3><p>{from && <>{from}, </>}asked <Ago time={askedAt} /></p></header>
      {proposal.action === "edit" ? <Diff text={proposal.preview} /> : proposal.action === "read" ? null : <Output text={proposal.preview} />}
      <p className="effect">{proposal.reversible ? "This can be undone." : proposal.action === "shell" ? "Undo can't reverse what a command does." : "SPECIALISE can't undo this for you."}</p>
      <div className="actions">
        <Button kind="solid" disabled={!ready} onClick={() => answer("once")}>Allow once</Button>
        {!proposal.onceOnly && <Button disabled={!ready} onClick={() => answer("session")}>{proposal.action === "shell" ? "Allow this command in this chat" : "Allow in this chat"}</Button>}
        <Button kind="danger" disabled={!ready} onClick={() => answer("deny")}>Don't allow</Button>
      </div>
    </section>
  );
}
