/** Sign-ins offered in the setup summary, for agents that are installed but not signed in. */
import { useEffect, useState } from "react";
import type { AutoResult } from "../../../server/onboarding.ts";
import type { SignIn } from "../../../shared/signins.ts";
import { call } from "../api.ts";
import { Button } from "../parts.tsx";
import { messageOf, openLater } from "../state.ts";

const OFFERED = ["claude-code", "codex", "opencode"] as const;
type Offered = (typeof OFFERED)[number];
const offered = (id: string): id is Offered => OFFERED.some((one) => one === id);

/** How long to keep looking after a sign-in starts. The server stops watching then too. */
const PATIENCE = 180_000;

export function AgentSignIns({ onSignedIn }: { onSignedIn(result: AutoResult): void }) {
  const [agents, setAgents] = useState<SignIn[]>([]);
  useEffect(() => {
    let live = true;
    // If this can't be checked, nothing is offered: Connections still has every sign-in.
    call("signIns", {}).then((all) => live && setAgents(all.filter((one) => offered(one.id) && one.installed && !one.signedIn)), () => {});
    return () => { live = false; };
  }, []);
  if (agents.length === 0) return null;
  return <ul className="ob-signins">{agents.map((one) => <Offer key={one.id} agent={one} onSignedIn={onSignedIn} />)}</ul>;
}

function Offer({ agent: { id, name, how, billing, command }, onSignedIn }: { agent: SignIn; onSignedIn(result: AutoResult): void }) {
  const [state, setState] = useState<"idle" | "starting" | "waiting" | "done">("idle");
  const [url, setUrl] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // Once a sign-in has been tried, by us or by hand in a terminal, look until it lands.
  const [watching, setWatching] = useState(false);

  useEffect(() => {
    if (!watching || !offered(id)) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const until = Date.now() + PATIENCE;
    const look = async () => {
      const result = await call("useSignedInAgent", { id }).catch(() => null);
      if (!live) return;
      if (result) { setState("done"); setWatching(false); onSignedIn(result); }
      else if (Date.now() < until) timer = setTimeout(look, 3000);
      else { setState("idle"); setWatching(false); setProblem("No sign-in seen yet. Try again, or do it later on Connections."); }
    };
    timer = setTimeout(look, 3000);
    return () => { live = false; clearTimeout(timer); };
  }, [watching]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    setState("starting");
    setProblem(null);
    const tab = how === "oauth" ? openLater() : null; // Before the await, or the browser blocks it.
    try {
      const result = await call("startSignIn", { id });
      if ("url" in result) { setUrl(result.url); tab?.show(result.url); } else tab?.close();
      setState("waiting");
    } catch (error) {
      tab?.close();
      setState("idle");
      setProblem(messageOf(error));
    }
    setWatching(true);
  };
  const copy = () => navigator.clipboard.writeText(command ?? "").then(() => setCopied(true), () => setProblem("Couldn't copy. Select the command and copy it."));

  return (
    <li>
      <div className="ob-signin-head">
        <span><b>{name}</b><small>{state === "done" ? "Signed in" : `Installed, not signed in. ${billing}.`}</small></span>
        {state !== "done" && <Button busy={state === "starting"} hold={state === "waiting"} onClick={start}>Sign in<span className="sr"> to {name}</span></Button>}
      </div>
      {state !== "done" && command && <div className="ob-command"><code>{command}</code><Button kind="quiet" onClick={copy}>{copied ? "Copied" : "Copy"}<span className="sr"> the {name} command</span></Button></div>}
      {state === "waiting" && <small className="wait" role="status">Waiting for you to finish. {url ? <a href={url} target="_blank" rel="noopener noreferrer">Open the {name} sign-in page</a> : "Follow your browser or the terminal window."}</small>}
      {problem && <small role="alert">{problem}</small>}
    </li>
  );
}
