import "./device.css";
import { useCallback, useEffect, useState } from "react";
import { Button, Dialog, Output, Lamp, Link, Page, Waiting } from "../parts.tsx";
import { call } from "../api.ts";
import { attempt, useApp, useQuery } from "../state.ts";
import { AgentUsageCards, MachineLive, MachineSummary } from "../machine/index.ts";


export function Device() {
  const { chats } = useApp();
  const query = useQuery("device", {});
  const scan = useQuery("machineScan", {});
  const { data } = query;
  const [tab, view] = useState("Overview");
  const host = useQuery(tab === "Processes" || tab === "Ports" ? "inspectHost" : null, {});
  const docker = useQuery(tab === "Docker" ? "containers" : null, {});
  const services = useQuery(tab === "Services" ? "managed" : null, {});
  const reload = useCallback(async () => {
    await Promise.all([query.reload(),scan.reload(),host.reload(),docker.reload(),services.reload()]);
  },[query.reload,scan.reload,host.reload,docker.reload,services.reload]);
  const {projects} = useApp();
  const [selected, select] = useState("");
  const folder = projects.find(p => p.path === selected)?.path ?? projects[0]?.path;
  const [script, setScript] = useState<"dev"|"start"|"preview">("dev");
  const [filter, search] = useState("");
  const [ask, confirm] = useState<{title:string; detail:string; run:()=>Promise<unknown>}>();
  const rows = (tab === "Processes" ? host.data?.tasks : host.data?.ports)?.filter(row =>
    [row.pid, row.name, "address" in row ? row.address : ""].join(" ").toLowerCase().includes(filter.toLowerCase()));

  const [live, set] = useState(false);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => void reload(), 5000);
    return () => clearInterval(timer);
  }, [live, reload]);
  const active = chats.filter(c => c.status === "running");
  return <Page title="Device" lead={scan.data ? `${scan.data.hardware.chip}, ${scan.data.system.name} ${scan.data.system.version}` : undefined} actions={<><Button onClick={() => set(!live)}>{live ? "Pause updates" : "Update every 5s"}</Button><Button onClick={reload}>Refresh</Button></>}>
    <div className="segmented" role="group" aria-label="Device sections">{["Overview","Processes","Ports","Services","Docker"].map(name =>
      <button type="button" key={name} aria-pressed={name === tab} onClick={() => {view(name);search("");}}>{name}</button>)}</div>
    {ask && <Dialog title={ask.title} onClose={() => confirm(undefined)}><div className="memo">
      <p>{ask.detail}</p>
      <div className="memo-line"><Button kind="danger" onClick={async () => {
        if (await attempt(ask.run)) { confirm(undefined); await reload(); }
      }}>Confirm</Button><Button onClick={() => confirm(undefined)}>Cancel</Button></div>
    </div></Dialog>}
    {(tab === "Processes" || tab === "Ports") && <section className="memo card">
      <h2>{tab === "Processes" ? "Running processes" : "Listening TCP ports"}</h2>
      <p>Read only. Use Services to stop a project you started here.</p>
      <input type="search" aria-label="Filter host entries" placeholder="Filter by name, PID or port" value={filter} onChange={e => search(e.target.value)} />
      <Waiting {...host} loading={host.loading && !host.data} what="host activity" />
      {host.data && !rows && <p>Unavailable. Check local process permissions.</p>}
      {rows && <><small>{rows.length} matches</small><div className="device-list">{rows.map((row,i) =>
        <div className="memo-line" key={i}><small>{row.pid} {row.name}</small>
          {"address" in row ? row.address : `${row.cpu}% CPU, ${Math.round(row.memory/2**20)} MB`}
        </div>)}</div></>}
    </section>}
    {tab === "Services" && <section className="memo card">
      <h2>Project services</h2>
      <p>Run npm scripts from trusted projects. Services stop after 24 hours, 400,000 output characters or when the app quits.</p>
      {folder ? <><label>Project <select value={folder} onChange={e => select(e.target.value)}>
        {projects.map(p => <option key={p.path} value={p.path}>{p.path}</option>)}</select></label>
        <div className="memo-line"><select aria-label="Script" value={script} onChange={e => setScript(e.target.value as typeof script)}>
          {["dev","start","preview"].map(n => <option key={n} value={n}>npm run {n}</option>)}</select>
          <Button onClick={() => confirm({title:"Run npm script?",detail:"npm run " + script + " in " + folder + " runs project code with your account permissions. It can change files or expose network services.",run:() => call("changeService",{action:"start",folder,script,confirmed:true})})}>Start service</Button>
        </div></> : <Link to="/workbench">Open a project in Workbench</Link>}
      <Waiting {...services} loading={services.loading && !services.data} what="services" />
      {services.data?.map(job => <article className="memo card" key={job.id}>
        <b>{job.command}: {job.ended ? (job.ended.reason + " " + (job.ended.code ?? "")).trim() : "Running"}</b>
        <p>{job.folder}</p>
        {!job.ended && <Button onClick={() => confirm({title:"Stop service?",detail:job.command + " in " + job.folder + " and its child processes will stop.",run:() => call("changeService",{action:"stop",id:job.id,confirmed:true})})}>Stop service</Button>}
        <Output text={job.output || job.ended?.problem || "No output yet"} />
      </article>)}
    </section>}
    {tab === "Docker" && <section className="memo card">
      <h2>Local containers</h2>
      <Waiting {...docker} loading={docker.loading && !docker.data} what="Docker" />
      {docker.data?.length === 0 && <p>No containers found.</p>}
      {docker.data?.map(c => {
        const action = c.State === "running" ? "stop" : "start";
        return <article key={c.ID} className="memo card">
          <b>{c.Names} ({c.State})</b><p>{c.Image}, {c.ID.slice(0,12)}</p><p>{c.Ports}</p>
          {["running","created","exited"].includes(c.State) && <Button onClick={() => confirm({
            title:action === "start" ? "Start container?" : "Stop container?",
            detail:c.Names + ", " + c.ID.slice(0,12) + (action === "start" ? " will run with its existing mounts and ports." : " will stop and disconnect clients."),
            run:() => call("changeContainer",{action,id:c.ID,confirmed:true})
          })}>{action === "start" ? "Start" : "Stop"}</Button>}
        </article>;
      })}
    </section>}
    {!data && <Waiting {...query} what="device" />}
    {tab === "Overview" && <>
      <section className="card device-block"><h2>This computer</h2>
        {scan.data ? <MachineSummary scan={scan.data} /> : <Waiting {...scan} loading={scan.loading && !scan.data} what="this computer" />}
      </section>
      <section className="card device-block"><h2>Live readings</h2><MachineLive />
        {data && <p className="machine-quiet">Up {Math.floor(data.uptime / 3600)} hours.</p>}
      </section>
      <section className="device-block"><h2>Coding agents</h2><p className="machine-quiet">Token counts read from each agent's own local records. Message text is never read.</p><AgentUsageCards /></section>
      {scan.data && <section className="card device-block"><h2>Projects found</h2>
        {scan.data.projects.length === 0 && <p className="machine-quiet">No projects found in the usual folders.</p>}
        <div className="device-list short">{scan.data.projects.slice(0, 12).map(p => <div className="memo-line" key={p.path}><b>{p.name}</b><small>{p.kind}</small><small className="device-path">{p.path}</small></div>)}</div>
      </section>}
      <section className="card device-block"><h2>Active chats: {active.length}</h2>
        {active.map(c => <Link key={c.id} to={"/chats/"+c.id}>{c.title}</Link>)}
        <div className="memo-line"><Link to="/">Start a task</Link><Link to="/needs-you">Review requests</Link><Link to="/workbench">Open Workbench</Link></div>
      </section>
      <section className="card device-block"><h2>Tools</h2><p className="machine-quiet">Checked on the app's PATH. Installation and account connections are separate.</p>
        {data?.tools.map(t => { const version = scan.data?.runtimes.find(r => r.name === t.name)?.version;
          return <div className="memo-line" key={t.name}><Lamp tone={t.found ? "good" : "off"} /><small>{t.name}</small>{t.found ? (version ?? "Available") : "Not found"}</div>; })}
        {scan.data && <p className="machine-quiet">Ollama: {scan.data.ollama.installed ? (scan.data.ollama.running ? `running, ${scan.data.ollama.models.length} models` : "installed, not running") : "not installed"}. Docker: {scan.data.docker.installed ? (scan.data.docker.running ? "running" : "installed, not running") : "not installed"}.</p>}
        <Link to="/connections">Manage connections</Link>
      </section>
    </>}
  </Page>;
}
