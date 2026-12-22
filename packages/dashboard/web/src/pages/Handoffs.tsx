import { useEffect, useState } from "react";
import { call } from "../api.ts";
import { attempt, useApp, useQuery } from "../state.ts";
import { Button, Link, Page, Waiting } from "../parts.tsx";
import { ModelPicker, type Picked } from "../pickers.tsx";

export function Handoffs() {
  const { chats, defaults } = useApp();
  const agents = useQuery("agents", {});
  const jobs = useQuery("handoffs", {});
  const [source, pick] = useState("");
  const [agent, assign] = useState("engine");
  const [model, select] = useState<Picked>(defaults);
  const [task, write] = useState("");
  const [files, setFiles] = useState("");
  const [criteria, require] = useState("");
  const [includeAnswer, share] = useState(false);
  const [automatic, auto] = useState(false);
  const selected = chats.find(c => c.id === source);
  const nameOf = (id: string) => id === "engine" ? "SPECIALISE agent" : agents.data?.find(a => a.id === id)?.name ?? "Another agent";
  const reload = jobs.reload;
  useEffect(() => { const timer = setInterval(() => void reload(), 4000); return () => clearInterval(timer); }, [reload]);
  return <Page title="Handoffs" lead="Pass a task to another agent in the same project. Dispatch waits for a successful source and an idle folder.">
    {!chats.length ? <section className="memo card memo-empty"><h3>No chats to hand off yet</h3><p className="memo-hint">A handoff passes a finished chat to another agent. Start a chat first.</p><Link to="/">Start a chat</Link></section> : <section className="memo card">
      <label className="memo-field">Source chat <select value={source} onChange={e => pick(e.target.value)}><option value="">Choose a chat</option>
        {chats.map(c => <option key={c.id} value={c.id}>{c.title} ({nameOf(c.agent)}, {c.status})</option>)}</select></label>
      {selected && <p className="memo-hint">{selected.folder}</p>}
      <div className="memo-line"><label className="memo-field">Next agent <select value={agent} onChange={e => assign(e.target.value)}>
        <option value="engine">Specialise</option>{agents.data?.filter(a => a.installed).map(a => <option key={a.id} value={a.id} disabled={a.signedIn === false}>{a.name}</option>)}</select></label>
        {agent === "engine" && <ModelPicker value={model} onPick={(provider, model) => select({provider, model})} />}</div>
      <textarea aria-label="Next task" placeholder="What should the next agent do?" maxLength={4000} value={task} onChange={e => write(e.target.value)} />
      <textarea aria-label="Relevant files" placeholder="Relevant files" maxLength={1500} value={files} onChange={e => setFiles(e.target.value)} />
      <textarea aria-label="Acceptance criteria" placeholder="How should the result be verified?" maxLength={2000} value={criteria} onChange={e => require(e.target.value)} />
      <label><input type="checkbox" checked={includeAnswer} onChange={e => share(e.target.checked)} /> Send the last answer excerpt to the next provider (up to 4,000 characters)</label>
      <label><input type="checkbox" checked={automatic} onChange={e => auto(e.target.checked)} /> Start automatically on success, or now if complete. Provider charges may apply.</label>
      <Button kind="solid" disabled={!selected || !task.trim() || agent === "engine" && !model.model} onClick={async () => {
        if (await attempt(() => call("queueHandoff", {source,agent,provider:agent==="engine" ? model.provider:null,model:agent==="engine" ? model.model:null,task,files,criteria,automatic,includeAnswer}))) {
          write(""); setFiles(""); require(""); share(false); auto(false); await reload();
        }
      }}>{automatic ? "Schedule automatic handoff" : "Queue for review"}</Button>
    </section>}
    <h2 className="memo-h">Queue and history</h2>
    <Waiting {...jobs} what="handoffs" loading={jobs.loading && !jobs.data} />
    {jobs.data?.length === 0 && <section className="memo card memo-empty"><h3>No handoffs yet</h3><p className="memo-hint">Queued and finished handoffs appear here.</p></section>}
    {jobs.data?.map(j => <section className="memo card" key={j.id}>
      <div className="memo-line"><b>{nameOf(j.agent)}</b><small>{j.state}</small><small>{j.automatic ? "Automatic" : "Manual"}</small><small>{new Date(j.created).toLocaleString()}</small></div>
      <p>{j.task}</p>{(j.files || j.criteria) && <p className="memo-hint">{[j.files, j.criteria].filter(Boolean).join("\n")}</p>}
      {j.error && <p role="alert">{j.error}</p>}
      <div className="memo-line"><Link to={"/chats/"+j.source}>Source</Link>{j.target && <Link to={"/chats/"+j.target}>Open next chat</Link>}
        {["waiting","blocked"].includes(j.state) && <>
          <Button onClick={async () => { await attempt(() => call("dispatch",{id:j.id})); await reload(); }}>Start now</Button>
          <Button onClick={async () => { await attempt(() => call("cancelHandoff",{id:j.id})); await reload(); }}>Cancel</Button>
        </>}</div>
    </section>)}
  </Page>;
}
