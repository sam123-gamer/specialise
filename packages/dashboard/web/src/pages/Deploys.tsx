import { useEffect, useState } from "react";
import type { Deployment } from "../../../shared/types.ts";
import { call, type Output } from "../api.ts";
import { Icon } from "../icons.tsx";
import { Ago, Button, Choice, Dialog, Empty, External, Lamp, Link, Output as Code, Page, TextField, Waiting, type Tone } from "../parts.tsx";
import { attempt, messageOf, toast, useApp, useQuery } from "../state.ts";
import { ConnectIntro } from "./Domains.tsx";

const STATE: Record<string, [Tone, string]> = {
  READY: ["good", "Ready"], ERROR: ["bad", "Failed"], CANCELED: ["off", "Cancelled"], BLOCKED: ["bad", "Blocked"],
  BUILDING: ["work", "Building"], QUEUED: ["work", "Waiting to build"], INITIALIZING: ["work", "Starting"],
};
const stateOf = ({ state }: Deployment): [Tone, string] => STATE[state] ?? ["off", state.toLowerCase()];
const building = (list: Deployment[] | undefined) => list?.some(({ state }) => ["BUILDING", "QUEUED", "INITIALIZING"].includes(state)) ?? false;

/** Vercel doesn't tell us when a build ends, so look again while one is running. */
function useWatch(active: boolean, reload: () => unknown): void {
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(reload, 4000);
    return () => clearInterval(timer);
  }, [active, reload]);
}

export function Deploys({ projectId }: { projectId: string | undefined }) {
  const services = useQuery("services", {}, "connections");
  const connected = services.data?.find(({ id }) => id === "vercel")?.connected;
  const query = useQuery(connected ? "vercel" : null, {}, "deploys");
  const [deploying, setDeploying] = useState(false);
  useWatch(building(query.data?.deployments), query.reload);
  if (!services.data) return <Page title="Deploys"><Waiting {...services} what="deploys" /></Page>;
  if (!connected) {
    return <ConnectIntro icon="deploy" title="Put your project online" service="Vercel">Start with a private preview, promote it when it looks right, and approve every deploy an agent asks for.</ConnectIntro>;
  }
  const project = query.data?.projects.find(({ id }) => id === projectId);
  if (projectId && project) return <Project project={project} />;
  const { teams = [], team = null, projects = [], deployments = [] } = query.data ?? {};
  return (
    <Page title="Deploys" lead="Your projects on Vercel." actions={<>
      {teams.length > 0 && <label className="select"><span className="unseen">Account</span><select value={team ?? ""} onChange={(event) => void attempt(() => call("setVercelTeam", { team: event.target.value || null }))}><option value="">Personal account</option>{teams.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></label>}
      <Button kind="solid" onClick={() => setDeploying(true)}>Deploy a project</Button></>}>
      <Waiting {...query} loading={query.loading && !query.data} what="projects" />
      {query.data && projects.length === 0 && <Empty title="No projects yet"><p>Your first deploy creates one.</p></Empty>}
      {projects.length > 0 && <ul className="project-cards">{projects.map(({ id, name, framework, live, updatedAt }) => (
        <li key={id}><Link to={`/deploys/${id}`} className="card project-card">
          <span className="project-top">
            <span><b>{name}</b><span className="project-live"><Lamp tone={live ? "good" : "off"} /><span>{live ? <><span className="unseen">Live at </span>{live.replace("https://", "")}</> : "Not live yet"}</span></span></span>
            <span className="tile"><Icon name="deploy" /></span>
          </span>
          <span className="project-foot"><Icon name="clock" /><span>Changed <Ago time={updatedAt} /></span>{framework && <span className="capsule">{framework}</span>}</span>
        </Link></li>
      ))}</ul>}
      {deployments.length > 0 && <section><h2>Latest deployments</h2><Deployments list={deployments} /></section>}
      {deploying && <DeployForm onClose={() => setDeploying(false)} />}
    </Page>
  );
}

function Deployments({ list, projectId }: { list: Deployment[]; projectId?: string }) {
  const [logs, setLogs] = useState<Deployment | null>(null);
  const [moving, setMoving] = useState<{ deployment: Deployment; back: boolean } | null>(null);
  const current = list.find(({ production, state }) => production && state === "READY")?.id;
  return (
    <>
      <div className="deployments"><ul className="rows">{list.map((deployment) => {
        const [tone, text] = stateOf(deployment);
        const { id, name, url, production, createdAt, canRollBack, state, problem } = deployment;
        return (
          <li key={id} className="deployment">
            <Lamp tone={tone} /><b>{projectId && url ? url.replace("https://", "") : name}</b><span className="deploy-state">{text}{problem && <small>{problem}</small>}</span><span className="deploy-kind"><span className="capsule">{production ? "Production" : "Preview"}</span></span><Ago time={createdAt} />
            <span className="actions">
              {url && state === "READY" && <a className="button quiet" href={url} target="_blank" rel="noopener noreferrer">Open</a>}
              <Button kind="quiet" onClick={() => setLogs(deployment)}>Build log</Button>
              {projectId && state === "READY" && !production && <Button kind="quiet" onClick={() => setMoving({ deployment, back: false })}>Promote</Button>}
              {projectId && state === "READY" && production && canRollBack && id !== current && <Button kind="quiet" onClick={() => setMoving({ deployment, back: true })}>Roll back to this</Button>}
            </span>
          </li>
        );
      })}</ul></div>
      {logs && <Logs deployment={logs} onClose={() => setLogs(null)} />}
      {moving && projectId && (
        <Move {...moving} project={projectId} onClose={() => setMoving(null)} />
      )}
    </>
  );
}

function Move({ deployment, back, project, onClose }: { deployment: Deployment; back: boolean; project: string; onClose(): void }) {
  const [error, setError] = useState<string | null>(null);
  const move = async () => {
    setError(null);
    try {
      await call("promote", { project, id: deployment.id, back });
      toast(back ? "Rolled back" : "Promoted");
      onClose();
    } catch (problem) {
      setError(messageOf(problem));
    }
  };
  return (
    <Dialog title={back ? "Roll back production?" : "Promote to production?"} onClose={onClose}>
      <p>Everyone who visits {deployment.name} will see the version from <Ago time={deployment.createdAt} /> instead. You can {back ? "promote a newer one" : "roll back"} afterwards.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions"><Button kind="solid" onClick={move}>{back ? "Roll back" : "Promote"}</Button><Button onClick={onClose}>Cancel</Button></div>
    </Dialog>
  );
}

function Logs({ deployment, onClose }: { deployment: Deployment; onClose(): void }) {
  const query = useQuery("deployLogs", { id: deployment.id });
  useWatch(building([deployment]), query.reload);
  return <Dialog title={`Build log for ${deployment.name}`} onClose={onClose} wide><Waiting {...query} loading={query.loading && !query.data} what="the log" />{query.data && <Code text={query.data.join("\n") || "The log is empty."} />}</Dialog>;
}

function DeployForm({ onClose }: { onClose(): void }) {
  const { projects } = useApp();
  const [folder, setFolder] = useState(projects[0]?.path ?? "");
  const suggested = useQuery(folder ? "suggestProjectName" : null, { folder });
  const [name, setName] = useState<string | null>(null);
  const [target, setTarget] = useState<"preview" | "production">("preview");
  const [error, setError] = useState<string | null>(null);
  const [left, setLeft] = useState<{ deployment: Deployment; left: string[] } | null>(null);
  const project = name ?? suggested.data ?? "";
  const deploy = async () => {
    setError(null);
    try {
      const result = await call("deploy", { folder, project, production: target === "production" });
      setLeft(result);
    } catch (problem) {
      setError(messageOf(problem));
    }
  };
  if (left) {
    return (
      <Dialog title="Vercel is building it" onClose={onClose}>
        <p>The files are uploaded. {left.deployment.url && <>It will open at <External href={left.deployment.url}>{left.deployment.url.replace("https://", "")}</External> when the build finishes.</>}</p>
        {left.left.length > 0 && <p className="quiet-text">These weren't uploaded because they may hold secrets: {left.left.join(", ")}. Add what the app needs as variables instead.</p>}
        <div className="actions"><Button kind="solid" onClick={onClose}>Done</Button></div>
      </Dialog>
    );
  }
  return (
    <Dialog title="Deploy a project" onClose={onClose}>
      {projects.length === 0 ? <p>Open a project on the <Link to="/">Dashboard</Link> page first.</p> : (
        <form className="record-form" onSubmit={(event) => event.preventDefault()}>
          <div className="field"><label htmlFor="deploy-folder">Project folder</label><select id="deploy-folder" value={folder} onChange={(event) => { setFolder(event.target.value); setName(null); }}>{projects.map(({ path, name: label }) => <option key={path} value={path}>{label}</option>)}</select></div>
          <TextField label="Name on Vercel" value={project} onChange={setName} hint="An existing name updates that project. A new one creates it." />
          <Choice label="Where" value={target} options={[["preview", "Preview"], ["production", "Production"]]} onChange={setTarget} />
          <p className="quiet-text">{target === "preview" ? "Makes a separate copy with its own address. The live site doesn't change." : "Replaces what people see on the live site."}</p>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="actions"><Button kind="solid" disabled={!project} onClick={deploy}>{target === "preview" ? "Deploy preview" : "Deploy to production"}</Button></div>
        </form>
      )}
    </Dialog>
  );
}

function Project({ project }: { project: Output<"vercel">["projects"][number] }) {
  const query = useQuery("vercelProject", { project: project.id }, "deploys");
  useWatch(building(query.data?.deployments), query.reload);
  return (
    <Page title={project.name} lead={project.live && <External href={project.live}>{project.live.replace("https://", "")}</External>} back={<Link to="/deploys" className="back">All projects</Link>}>
      <Waiting {...query} loading={query.loading && !query.data} what="the project" />
      {query.data && (
        <>
          <section><h2>Deployments</h2>{query.data.deployments.length === 0 ? <p className="quiet-text">Nothing deployed yet.</p> : <Deployments list={query.data.deployments} projectId={project.id} />}</section>
          <DomainsOf project={project.id} domains={query.data.domains} reload={query.reload} />
          <Variables project={project.id} variables={query.data.variables} reload={query.reload} />
        </>
      )}
    </Page>
  );
}

function DomainsOf({ project, domains, reload }: { project: string; domains: Output<"vercelProject">["domains"]; reload(): unknown }) {
  const [domain, setDomain] = useState("");
  const [result, setResult] = useState<(Output<"setUpDomain"> & { domain: string }) | null>(null);
  const [checks, setChecks] = useState<Record<string, string>>({});
  const add = () => attempt(async () => {
    setResult({ ...(await call("setUpDomain", { project, domain })), domain });
    setDomain("");
    reload();
  });
  const check = (name: string) => attempt(async () => {
    const { verified, working } = await call("checkDomain", { project, domain: name });
    setChecks({ ...checks, [name]: working ? "Working" : verified ? "Verified, waiting for DNS" : "Not verified yet" });
  });
  return (
    <section>
      <h2>Domains</h2>
      {domains.length > 0 && <ul className="rows">{domains.map(({ name, verified }) => (
        <li key={name} className="row"><Lamp tone={verified ? "good" : "ask"} /><b>{name}</b><span>{checks[name] ?? (verified ? "Verified" : "Not verified yet")}</span><span className="actions"><Button kind="quiet" aria-label={`Check ${name}`} onClick={() => check(name)}>Check</Button></span></li>
      ))}</ul>}
      <div className="boxed set-up">
        <form className="inline-form" onSubmit={(event) => { event.preventDefault(); void add(); }}>
          <TextField label="Use your own domain" value={domain} onChange={setDomain} placeholder="shop.example.com" hint="If it's on your Cloudflare account, the DNS records are drafted for you to review." />
          <Button type="submit" kind="solid" disabled={!domain.trim()}>Set up domain</Button>
        </form>
        {result && (
          <div className="result" role="status">
            {result.ready ? <p>{result.domain} already points to this project.</p>
              : result.zoneId ? <><p>The DNS records for {result.domain} are drafted. It goes live once you apply them.</p><Link to={`/domains/${result.zoneId}`} className="button solid">Review the DNS changes</Link></>
              : <><p>Add {result.needed.length === 1 ? "this record" : "these records"} where you manage DNS for {result.domain}:</p><Code text={result.needed.map(({ type, name, content }) => `${type}  ${name}  ${content}`).join("\n")} /></>}
          </div>
        )}
      </div>
    </section>
  );
}

const TARGETS = ["production", "preview", "development"] as const;

function Variables({ project, variables, reload }: { project: string; variables: Output<"vercelProject">["variables"]; reload(): unknown }) {
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [targets, setTargets] = useState<readonly (typeof TARGETS)[number][]>(["production", "preview"]);
  const save = () => attempt(async () => {
    await call("setVariable", { project, key, value, targets: [...targets] });
    setKey("");
    setValue("");
    reload();
  }, `Set ${key}. It applies from the next deploy.`);
  return (
    <section>
      <h2>Variables</h2>
      <p className="quiet-text">Only names are shown here. The values stay at Vercel.</p>
      {variables.length > 0 && <ul className="rows">{variables.map(({ id, key: name, targets: where }) => (
        <li key={id} className="row variable"><code>{name}</code><span>{where.join(", ")}</span><span className="actions"><Button className="button quiet remove" aria-label={`Remove ${name}`} onClick={() => attempt(async () => { await call("removeVariable", { project, id }); reload(); }, `Removed ${name}`)}>Remove</Button></span></li>
      ))}</ul>}
      <form className="inline-form boxed set-up" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <TextField label="Name" value={key} onChange={setKey} placeholder="DATABASE_URL" />
        <TextField label="Value" secret value={value} onChange={setValue} />
        <fieldset className="checks"><legend>Used in</legend>{TARGETS.map((target) => (
          <label key={target} className="check"><input type="checkbox" checked={targets.includes(target)} onChange={(event) => setTargets(event.target.checked ? [...targets, target] : targets.filter((one) => one !== target))} />{target[0]?.toUpperCase()}{target.slice(1)}</label>
        ))}</fieldset>
        <Button type="submit" kind="solid" disabled={!key || !value || targets.length === 0}>Save variable</Button>
      </form>
    </section>
  );
}
