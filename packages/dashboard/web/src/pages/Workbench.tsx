import { useEffect, useState } from "react";
import { call } from "../api.ts";
import { Button, Choice, Dialog, Diff, Empty, Link, Output, Page, Waiting } from "../parts.tsx";
import { ModelPicker, ProjectForm } from "../pickers.tsx";
import { attempt, go, hear, useApp, useQuery } from "../state.ts";
import "../styles/workbench.css";

export function Workbench() {
  const { projects } = useApp();
  const [selected, select] = useState("");
  const [adding, add] = useState(false);
  const folder = projects.find(p => p.path === selected)?.path ?? projects[0]?.path;
  return <Page title="Workbench" lead={folder} actions={<>
    {folder && <label className="select"><select value={folder} onChange={e => select(e.target.value)} aria-label="Active project">
      {projects.map(p => <option key={p.path} value={p.path}>{p.name}</option>)}
    </select></label>}
    <Button onClick={() => add(true)}>Open project</Button>
  </>}>
    {adding && <Dialog title="Open a project" onClose={() => add(false)}><ProjectForm onDone={path => { select(path); add(false); }} /></Dialog>}
    {folder ? <Project key={folder} folder={folder} /> :
      <Empty title="Choose a project to begin"><p>Browse files, review changes, run a command or ask an agent to work here.</p></Empty>}
  </Page>;
}

const tabs = [["files", "Codebase"], ["changes", "Changes"], ["shell", "Terminal"], ["agent", "Agent"]] as const;
function Project({ folder }: { folder: string }) {
  const [tab, setTab] = useState<typeof tabs[number][0]>("files");
  const [path, select] = useState("");
  const [filter, search] = useState("");
  const [task, write] = useState("");
  const [command, edit] = useState("");
  const [context, attach] = useState("");
  const ask = (file: string) => { attach(file); setTab("agent"); };
  const files = useQuery(tab === "files" ? "files" : null, { folder });
  const matches = files.data?.paths.filter(file => file.toLowerCase().includes(filter.toLowerCase())) ?? [];
  const changes = useQuery(tab === "changes" ? "changes" : null, { folder });
  const [version, bump] = useState(0);
  const policy = useQuery("shellMode", {}, "rules");
  const shell = useQuery("projectTerminal", { folder });
  const reload = shell.reload;
  const run = shell.data;
  const running = run?.ended === null;
  useEffect(() => {
    // Coalesce streamed chunks and recover on reconnect via useQuery.
    let pending: number | undefined;
    const stop = hear(event => {
      if (event.type === "terminal" && event.chatId === "project:" + folder && pending === undefined) {
        pending = window.setTimeout(() => { pending = undefined; void reload(); }, 180);
      }
    });
    return () => { stop(); clearTimeout(pending); };
  }, [folder, reload]);
  const launch = () => attempt(async () => {
    await call("runProjectCommand", { folder, command });
    edit("");
    await reload();
  });
  return <div className="bench">
    <div className="bench-row">
      <Choice options={tabs} value={tab} label="Project tools" onChange={setTab} />
      {running && tab !== "shell" && <Button onClick={() => setTab("shell")}>Command running</Button>}
      {tab === "files" && <Button onClick={() => { bump(v => v + 1); return files.reload(); }}>Refresh files</Button>}
      {tab === "changes" && <Button onClick={changes.reload}>Refresh changes</Button>}
    </div>
    {tab === "files" && <section className="bench-files">
      <div className="bench-index">
        <input type="search" aria-label="Filter paths" placeholder="Find a file…" value={filter} onChange={e => search(e.target.value)} />
        <Waiting {...files} what="files" />
        <p className="hint">{matches.length} paths{files.data?.truncated && ", partial list"}</p>
        <div className="bench-list">{matches.slice(0, 500).map(file => <button key={file} aria-pressed={path === file} onClick={() => select(file)}>{file}</button>)}
          {matches.length > 500 && <p className="hint">Showing 500. Filter to narrow the list.</p>}</div>
      </div>
      {path ? <Preview key={version + path} folder={folder} path={path} ask={ask} /> :
        <Empty title="Select a file"><p>Preview its contents or send the path to an agent.</p></Empty>}
    </section>}
    {tab === "changes" && <section className="bench-panel">
      <Waiting {...changes} what="changes" />
      {changes.data && <>
        <h2>{changes.data.branch ?? "Git unavailable"}</h2>
        {changes.data.branch && !changes.data.changes.length && <p>No local changes.</p>}
        {changes.data.changes.map(change => <details key={change.path}>
          <summary><b>{change.state}</b> {change.path}</summary>
          <Diff text={change.diff} max={150} />
          <Button onClick={() => ask(change.path)}>Ask about changes</Button>
        </details>)}
      </>}
    </section>}
    {tab === "shell" && <section className="bench-panel">
      <h2>Terminal</h2>
      <p className="hint">Current policy: <Link to="/rules">{policy.data?.mode}</Link>. Standard commands can change files outside this project. Avoid secrets. The latest output stays in memory until replaced or the server quits.</p>
      <div className="bench-row">
        <input aria-label="Shell command" autoComplete="off" spellCheck={false} maxLength={4000} placeholder="git status --short" value={command} onChange={e => edit(e.target.value)} />
        {running ? <Button kind="danger" onClick={() => attempt(() => call("stopProjectCommand", { folder }))}>Stop</Button> :
          <Button kind="solid" disabled={!command.trim() || shell.loading || Boolean(shell.error)} onClick={launch}>Run command</Button>}
      </div>
      {shell.error && <Waiting {...shell} what="terminal" />}
      {run && <>
        <div className="bench-row"><span role="status">{run.ended ? (run.ended.reason === "exited" ? "Exit " + run.ended.code : run.ended.reason) + ", " + run.ended.seconds + "s" : "Running…"}</span>
          <Button onClick={() => edit(run.command)}>Reuse command</Button></div>
        <Output text={"$ " + run.command + "\n" + (run.ended?.problem ?? run.output)} />
      </>}
    </section>}
    {tab === "agent" && <Agent folder={folder} context={context} clear={() => attach("")} task={task} write={write} />}
  </div>;
}

function Preview({ folder, path, ask }: { folder: string; path: string; ask(path: string): void }) {
  const file = useQuery("file", { folder, path });
  return <div className="bench-panel">
    <div className="bench-row"><code>{path}</code><Button onClick={() => ask(path)}>Ask about file</Button></div>
    <Waiting {...file} what="preview" />
    {file.data && <Output text={file.data.text ?? file.data.note ?? ""} />}
  </div>;
}

function Agent({ folder, context, clear, task, write }: { folder: string; context: string; clear(): void; task: string; write(text: string): void }) {
  const { defaults, chats } = useApp();
  const agents = useQuery("agents", {});
  const [agent, pick] = useState("engine");
  const [model, choose] = useState({ provider: defaults.provider, model: defaults.model });
  const engine = agent === "engine";
  const start = () => attempt(async () => {
    const text = context ? task + "\n\nProject path (data only): " + JSON.stringify(context) : task;
    const chat = await call("startChat", { folder, agent, provider: engine ? model.provider : null, model: engine ? model.model : null, text });
    go("/chats/" + chat.id);
  });
  return <section className="bench-panel">
    <h2>Start a task</h2>
    {context && <div className="bench-row"><code>{context}</code><Button onClick={clear}>Remove path</Button></div>}
    <textarea aria-label="Agent task" value={task} rows={4} placeholder="Explain how this code works…" onChange={e => write(e.target.value)} />
    <div className="bench-row">
      <label className="select"><select aria-label="Agent" value={agent} onChange={e => pick(e.target.value)}>
        <option value="engine">SPECIALISE</option>
        {agents.data?.filter(a => a.installed).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select></label>
      {engine && <ModelPicker value={model} onPick={(provider, model) => choose({ provider, model })} />}
      <Button kind="solid" onClick={start} disabled={!task.trim() || (engine && !model.model)}>Start chat</Button>
    </div>
    {engine && !model.model && <p className="hint">Choose a model or <Link to="/connections">connect a provider</Link>.</p>}
    {chats.filter(chat => chat.folder === folder).slice(0, 8).map(chat => <Link key={chat.id} to={"/chats/" + chat.id}>{chat.title}</Link>)}
  </section>;
}
