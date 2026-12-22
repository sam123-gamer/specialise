import { useEffect, useState } from "react";
import type { DeployCommands, DeployProvider, DeployRun, DeploySession } from "../../../shared/deploy.ts";
import type { HostConnect } from "../../../shared/hosts.ts";
import { call } from "../api.ts";
import { Button, Choice, External, Link, Output, TextField, Waiting } from "../parts.tsx";
import { attempt, hear, messageOf, useQuery } from "../state.ts";
import "../styles/deploy-flow.css";

/** The page `spc deploy` opens: check the project, pick a provider, sign in, deploy. */
export function DeployFlow({ id }: { id: string }) {
  const query = useQuery("deploySession", { id }, "hosts");
  return (
    <div className="deploy-flow">
      <header><h1>Deploy</h1><Link to="/deploys">All deploys</Link></header>
      {query.data ? <Steps session={query.data} reload={query.reload} />
        : <Waiting {...query} what="your project" />}
    </div>
  );
}

function Steps({ session, reload }: { session: DeploySession; reload(): unknown }) {
  const { id, folder, detected, providers } = session;
  const [build, setBuild] = useState(detected.build);
  const [output, setOutput] = useState(detected.output);
  const [chosen, setChosen] = useState(session.run?.provider ?? "");
  const [name, setName] = useState(session.run?.name ?? session.name);
  const [target, setTarget] = useState<"preview" | "production">("production");
  const [error, setError] = useState<string | null>(null);
  const run = useRun(id, session.run, reload);
  const provider = providers.find((one) => one.id === chosen);
  const running = run?.state === "running";
  const production = !provider?.preview || target === "production";
  const validName = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name);
  const builds = chosen !== "vercel";
  const [plan, setPlan] = useState<DeployCommands | null>(null);
  const [planProblem, setPlanProblem] = useState<string | null>(null);
  const trimmed = build.trim();
  const needsApproval = builds && trimmed !== "";
  useEffect(() => {
    setPlan(null);
    setPlanProblem(null);
    if (!needsApproval) return;
    let current = true;
    call("deployCommands", { id, build: trimmed }).then((found) => { if (current) setPlan(found); }, (problem: unknown) => { if (current) setPlanProblem(messageOf(problem)); });
    return () => { current = false; };
  }, [id, trimmed, needsApproval]);
  const approve = async () => {
    setError(null);
    try { setPlan(await call("approveDeployCommands", { id, build: trimmed })); } catch (problem) { setError(messageOf(problem)); }
  };

  const why = running ? null : !validName ? "Fix the name above: use small letters, numbers and dashes."
    : builds && !output.trim() ? "Enter the output folder above."
    : needsApproval && planProblem ? "Deploy is off because the build command can't be read. See the message above."
    : needsApproval && !plan ? "Reading the build command."
    : needsApproval && !plan?.approved ? "Approve the commands above to turn on Deploy." : null;

  const deploy = async () => {
    setError(null);
    try {
      await call("runDeploy", { id, provider: chosen as "surge", name, production, output, ...(build.trim() ? { build: build.trim() } : {}) });
      await reload();
    } catch (problem) {
      setError(messageOf(problem));
    }
  };

  return (
    <ol className="flow">
      <li className="card">
        <h2><b>1</b>Project</h2>
        <p className="flow-folder"><code>{folder}</code><span className="capsule">{detected.framework}</span></p>
        <div className="flow-fields">
          <TextField label="Build command" hint="Usually a script from package.json. Leave empty to upload as it is." value={build} onChange={setBuild} />
          <TextField label="Output folder" hint="Relative to the project. A dot means the project folder." value={output} onChange={setOutput} />
        </div>
        {detected.note && <p className="quiet-text">{detected.note}</p>}
      </li>

      <li className="card">
        <h2><b>2</b>Provider</h2>
        <div className="flow-providers" role="group" aria-label="Provider">
          {providers.map((one) => (
            <button key={one.id} type="button" className="flow-provider" aria-pressed={one.id === chosen} disabled={running} onClick={() => { setChosen(one.id); setError(null); }}>
              <span><b>{one.name}</b><em data-ready={one.ready || undefined}>{one.ready ? "Ready" : one.install && one.id !== "cloudflare" ? "Needs its tool" : "Sign in"}</em></span>
              <small>{one.signIn}</small>
              <small>{one.pays}</small>
            </button>
          ))}
        </div>
      </li>

      {provider && !provider.ready && (
        <li className="card">
          <h2><b>3</b>Sign in to {provider.name}</h2>
          <SignIn key={provider.id} provider={provider} onReady={reload} />
        </li>
      )}

      {provider?.ready && (
        <li className="card">
          <h2><b>3</b>Deploy to {provider.name}</h2>
          <p className="quiet-text">Signed in{provider.account ? ` as ${provider.account}` : ""}.</p>
          {provider.problem && <p className="quiet-text">{provider.name} didn't confirm the sign-in just now: {provider.problem}{/[.!?]$/.test(provider.problem) ? "" : "."} The deploy will tell you if it fails.</p>}
          <div className="flow-fields">
            <TextField label="Name" hint={validName ? "The site's name at the provider. An existing one is updated." : "Use small letters, numbers and dashes."} value={name} onChange={setName} />
          </div>
          {provider.preview
            ? <Choice label="Kind of deploy" value={target} onChange={setTarget} options={[["preview", "Preview"], ["production", "Production"]]} />
            : <p className="quiet-text">This goes straight to the live site. {provider.name} has no separate preview here.</p>}
          {!builds && <p className="quiet-text">Vercel gets the source and builds it itself, so the build and output settings above aren't used.</p>}
          {needsApproval && (
            <div className="flow-commands">
              <p className="quiet-text">This runs on your computer, with your files. Check what it will run.</p>
              {planProblem && <p className="error" role="alert">{planProblem}</p>}
              {plan?.commands.map((one) => <p key={one.text}><code>{one.text}</code><span className="quiet-text"> from {one.source}</span></p>)}
              {plan && !plan.approved && <Button onClick={() => void approve()}>Approve these commands</Button>}
              {plan?.approved && <p className="quiet-text">Approved for this project. If a command changes, you'll be asked again.</p>}
            </div>
          )}
          <p className="quiet-text">Files that look like secrets aren't uploaded.</p>
          <div className="actions">
            <Button kind="solid" busy={running} disabled={running || !validName || (builds && !output.trim()) || (needsApproval && !plan?.approved)} onClick={deploy}>
              {running ? "Deploying" : `Deploy ${production ? "to production" : "a preview"}`}
            </Button>
            {running && <Button kind="danger" onClick={() => void attempt(() => call("cancelDeploy", { id }))}>Stop</Button>}
          </div>
          {why && <p className="quiet-text" role="status">{why}</p>}
          {error && <p className="error" role="alert">{error}</p>}
        </li>
      )}

      {run && (
        <li className="card">
          <h2><b>4</b>{run.state === "running" ? "Deploying" : run.state === "done" ? "Deployed" : "It didn't deploy"}</h2>
          {run.state === "done" && (run.url
            ? <Result url={run.url} />
            : <p>Done, but no address was printed. Check the log below or the provider's site.</p>)}
          {run.state === "failed" && <p className="error" role="alert">The deploy stopped with an error. The log below says why.</p>}
          {run.lines.length > 0 && <Output text={run.lines.join("\n")} />}
          <p className="unseen" role="status">{run.state === "done" ? "Deployed" : run.state === "failed" ? "Deploy failed" : "Deploy running"}</p>
        </li>
      )}
    </ol>
  );
}

/** The session's deploy, with lines added as they're sent. */
function useRun(id: string, saved: DeployRun | null, reload: () => unknown): DeployRun | null {
  const [run, setRun] = useState(saved);
  useEffect(() => setRun(saved), [saved]);
  useEffect(() => hear((message) => {
    if (message.type !== "deploy" || message.session !== id) return;
    const { line, state, url } = message;
    setRun((old) => old && { ...old, state, lines: line ? [...old.lines, line].slice(-500) : old.lines, ...(url ? { url } : {}) });
    if (state !== "running") void reload();
  }), [id, reload]);
  return run;
}

function Result({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flow-result">
      <External href={url}>{url.replace("https://", "")}</External>
      <div className="actions">
        <a className="button solid" href={url} target="_blank" rel="noopener noreferrer">Open</a>
        <Button onClick={() => void attempt(async () => { await navigator.clipboard.writeText(url); setCopied(true); })}>{copied ? "Copied" : "Copy"}</Button>
      </div>
    </div>
  );
}

function SignIn({ provider, onReady }: { provider: DeployProvider; onReady(): unknown }) {
  const [step, setStep] = useState<HostConnect | { state: "ready" } | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = async (withToken?: string) => {
    setBusy(true);
    setError(null);
    try {
      const next = await call("deploySignIn", { provider: provider.id as "surge", ...(withToken ? { token: withToken } : {}) });
      setStep(next);
      if (next.state === "ready") { setToken(""); await onReady(); }
    } catch (problem) {
      setError(messageOf(problem));
    } finally {
      setBusy(false);
    }
  };
  // While the person signs in from Terminal, keep looking.
  const waiting = step?.state === "run-yourself" || step?.state === "waiting";
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void call("deploySignIn", { provider: provider.id as "surge" }).then(async (next) => {
      if (next.state === "ready") { setStep(next); await onReady(); }
    }, () => {}), 5000);
    return () => clearInterval(timer);
  }, [waiting, provider.id, onReady]);

  return (
    <div className="flow-signin">
      <p>{provider.signIn}</p>
      {provider.problem && <p className="error">{provider.problem}</p>}
      {(step?.state === "run-yourself" || step?.state === "waiting") && <>
        {step.state === "run-yourself" && <p>{step.why}</p>}
        <pre className="command">{step.command}</pre>
        <p className="quiet-text" role="status">Waiting for you to sign in.</p>
      </>}
      {step?.state === "install" && <>
        <p>{provider.name} deploys with its own tool, which isn't installed. Run this in Terminal, then check again.</p>
        <pre className="command">{step.command}</pre>
        <p><External href={step.docs}>{provider.name} instructions</External></p>
      </>}
      {step?.state === "needs-token" && (
        <form onSubmit={(event) => { event.preventDefault(); void check(token); }}>
          <p><External href={step.help.url}>Create a token at {provider.name}</External> with:</p>
          <ul>{step.help.permissions.map((one) => <li key={one}>{one}</li>)}</ul>
          <TextField secret label="Token" value={token} onChange={setToken} hint="Kept in your keychain." />
          <Button type="submit" kind="solid" busy={busy} disabled={!token.trim()}>Connect</Button>
        </form>
      )}
      {step?.state !== "needs-token" && <div className="actions"><Button kind="solid" busy={busy} disabled={busy} onClick={() => check()}>{step ? "Check again" : "Sign in"}</Button></div>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
