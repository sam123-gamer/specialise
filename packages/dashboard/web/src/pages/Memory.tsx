import { useState, useEffect } from "react";
import { call } from "../api.ts";
import { Button, Dialog, Page, Waiting } from "../parts.tsx";
import { attempt, useApp, useQuery } from "../state.ts";
import "./memory.css";

function Access({ initial, close }: { initial: string[]; close(): void }) {
  const agents = useQuery("agents", {});
  const [selected, set] = useState(initial);
  const save = async (ids: string[]) => {
    if (await attempt(() => call("configureSharing", { agents: ids }), "Saved memory settings")) close();
  };
  return <Dialog title="Set up agent access" onClose={close}>
    <div className="memo">
      <p>Choose which agents get matching notes when you start a task in Specialise. Notes can reach the agent’s model provider and stay in chat history. No past conversations are imported.</p>
      <p className="quiet-text">This controls automatic sharing only. Local programs running as you can still read notes with spc. Keep secrets out.</p>
      <Waiting {...agents} what="local agents" />
      {[{id:"engine", name:"Specialise", installed:true}, ...agents.data ?? []].map(a =>
        <label className="memo-agent" key={a.id}><input type="checkbox" checked={selected.includes(a.id)} onChange={e => set(e.target.checked ? [...selected,a.id] : selected.filter(id => id !== a.id))} /> {a.name}
          <small>{a.id === "engine" ? "Built in" : a.installed ? "Detected" : "Adapter missing"}</small></label>)}
      <div className="memo-line"><Button kind="solid" onClick={() => save(selected)}>Save access</Button><Button onClick={() => save([])}>Keep sharing off</Button></div>
    </div>
  </Dialog>;
}

export function FirstRun() {
  const prefs = useQuery("sharing", {});
  const [closed, set] = useState(false);
  return !closed && prefs.data === null ? <Access initial={[]} close={() => set(true)} /> : null;
}

export function Memory() {
  const { projects } = useApp();
  const [folder, choose] = useState(projects[0]?.path ?? "");
  const [body, write] = useState("");
  const [query, search] = useState("");
  const [open, show] = useState(false);
  const [remove, confirm] = useState<number>();
  const [undo, setUndo] = useState<{ folder: string; body: string }>();
  useEffect(() => { if (!undo) return; const t = setTimeout(() => setUndo(undefined), 10000); return () => clearTimeout(t); }, [undo]);
  const prefs = useQuery("sharing", {});
  const notes = useQuery("recall", { folder, query });
  useEffect(() => {
    const update = () => void notes.reload();
    window.addEventListener("focus", update);
    return () => window.removeEventListener("focus", update);
  }, [notes.reload]);
  return <Page title="Shared memory" lead="Pass decisions between agents on this computer. Save project notes in their exact folder or share them across projects."
    actions={<Button onClick={() => show(true)}>Agent access</Button>}>
    <section className="memo card">
      <label className="memo-field">Save and search in <select value={folder} onChange={e => choose(e.target.value)}>
        <option value="">Entire device</option>{projects.map(p => <option key={p.path} value={p.path}>{p.path}</option>)}</select></label>
      <textarea aria-label="New note" maxLength={2000} rows={3} placeholder="A decision, convention or handoff. Leave out secrets." value={body} onChange={e => write(e.target.value)} />
      <div className="memo-line"><Button kind="solid" disabled={!body.trim()} onClick={async () => {
        if (await attempt(() => call("remember", { folder, body }), "Saved note")) { write(""); search(""); await notes.reload(); }
      }}>Save note</Button><small>{folder ? "Project only" : "Visible across projects"}</small><small>{body.length}/2000</small></div>
    </section>
    <div className="memo-tools"><input aria-label="Search notes" type="search" value={query} maxLength={2000} placeholder="Search notes" onChange={e => search(e.target.value)} /><Button onClick={notes.reload}>Refresh</Button></div>
    <Waiting {...notes} what="notes" />
    {notes.data?.length === 0 && <div className="memo card memo-empty"><h3>No matching notes</h3><p className="memo-hint">From a terminal, try <code>spc remember "Run npm test before shipping"</code>.</p></div>}
    {undo && <div className="memo-line" role="status"><span>Note deleted.</span><Button onClick={async () => {
      if (await attempt(() => call("remember", undo), "Note restored")) { setUndo(undefined); await notes.reload(); }
    }}>Undo</Button></div>}
    {notes.data?.map(note => <article className="memo card" key={note.id}>
      <div className="memo-line"><small>#{note.id}</small><small>{note.folder ? "Project" : "Device"}</small><small>{new Date(note.created).toLocaleString()}</small>
      {remove === note.id ? <><Button kind="danger" onClick={async () => {
        if (await attempt(() => call("forget", { id: note.id }))) { confirm(undefined); setUndo({ folder: note.folder ?? "", body: note.body }); await notes.reload(); }
      }}>Confirm delete</Button><Button onClick={() => confirm(undefined)}>Cancel</Button></> : <Button kind="quiet" onClick={() => confirm(note.id)}>Delete</Button>}</div>
      <p>{note.body}</p></article>)}
    <p className="memo-hint">Latest 100 matches including device notes. Search from any agent with <code>spc recall</code>.</p>
    {open && <Access initial={prefs.data ?? []} close={() => { show(false); void prefs.reload(); }} />}
  </Page>;
}
