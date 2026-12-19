import { useState, type ReactNode } from "react";
import type { Chat } from "../../../shared/types.ts";
import { call } from "../api.ts";
import { ApprovalCard } from "../approvals.tsx";
import { Ago, Button, chatStatus, Dialog, Empty, folderName, Lamp, Link, Page, tokens } from "../parts.tsx";
import { ModelPicker, ProjectForm } from "../pickers.tsx";
import { attempt, go, useApp, useQuery } from "../state.ts";

export function Control() {
  const { chats, approvals, projects } = useApp();
  const active = chats.filter(({ status }) => status === "running");
  const earlier = chats.filter(({ status }) => status !== "running").slice(0, 12);
  return (
    <div className="page control">
      <NewTask />
      {approvals.length > 0 && (
        <section>
          <h2>Needs you</h2>
          <div className="stack">{approvals.map((approval) => <ApprovalCard key={approval.id} approval={approval} from={chats.find(({ id }) => id === approval.chatId)?.title ?? ""} />)}</div>
        </section>
      )}
      <section>
        <header className="section-head"><h2>On the job</h2>{active.length > 1 && <Button kind="danger" onClick={() => attempt(() => call("stopAll"), "Stopped every agent")}>Stop all</Button>}</header>
        {active.length === 0 ? <p className="quiet-text">No agents are working.</p> : <ul className="board">{active.map((chat) => <Job key={chat.id} chat={chat} />)}</ul>}
      </section>
      {projects.length > 0 && <Connected />}
      {earlier.length > 0 && (
        <section>
          <h2>Earlier</h2>
          <ul className="rows">
            {earlier.map((chat) => {
              const { tone, text } = chatStatus(chat);
              return (
                <li key={chat.id}><Link to={`/chats/${chat.id}`} className="row">
                  <Lamp tone={tone} /><b>{chat.title}</b><span>{text}</span><span>{folderName(chat.folder)}</span>
                  <span className="number">{tokens(chat.tokensIn + chat.tokensOut)} tokens</span><Ago time={chat.updatedAt} />
                </Link></li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

function Job({ chat }: { chat: Chat }) {
  const { tone, text } = chatStatus(chat);
  const paused = chat.state === "paused";
  return (
    <li>
      <div className="job">
        <Lamp tone={tone} />
        <Link to={`/chats/${chat.id}`} className="job-name"><b>{chat.title}</b><small>{folderName(chat.folder)}, {chat.agent === "engine" ? chat.model : chat.agent}</small></Link>
        <span className="job-state">{text}<small>{chat.doing}</small></span>
        <span className="actions">
          {chat.abilities.pause && <Button kind="quiet" onClick={() => attempt(() => call(paused ? "resume" : "pause", { id: chat.id }))}>{paused ? "Carry on" : "Pause"}</Button>}
          <Button kind="quiet" onClick={() => attempt(() => call("stop", { id: chat.id }))}>Stop</Button>
        </span>
      </div>
      {chat.subAgents.length > 0 && (
        <ul>
          {chat.subAgents.map(({ id, title, state }) => {
            const child = chatStatus({ state, status: "running" });
            return (
              <li key={id} className="job">
                <Lamp tone={child.tone} /><span className="job-name"><b>{title}</b><small>Sub-agent</small></span><span className="job-state">{child.text}</span>
                <span className="actions">{chat.abilities.subAgents && <Button kind="quiet" onClick={() => attempt(() => call("stop", { id: chat.id, agent: id }))}>Stop</Button>}</span>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

function NewTask() {
  const { projects, defaults } = useApp();
  const agents = useQuery("agents", {});
  const [text, setText] = useState("");
  const [folder, setFolder] = useState<string | null>(null);
  const [agent, setAgent] = useState("engine");
  const [picked, setPicked] = useState<{ provider: string; model: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const where = folder ?? defaults.folder;
  const model = picked ?? defaults;
  const installed = agents.data?.filter((one) => one.installed) ?? [];
  const missing = where === null ? "Open a project folder first." : agent === "engine" && model.model === null ? "Choose a model first." : null;
  const start = () => attempt(async () => {
    const chat = await call("startChat", { folder: where ?? "", agent, provider: agent === "engine" ? model.provider : null, model: agent === "engine" ? model.model : null, text });
    setText("");
    go(`/chats/${chat.id}`);
  });
  return (
    <section className="new-task">
      <h1><label htmlFor="task">What needs doing?</label></h1>
      <textarea id="task" rows={3} value={text} placeholder="Add a pricing page, and test it on a phone screen"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && text.trim() && !missing) { event.preventDefault(); void start(); } }} />
      <div className="task-options">
        <Select label="Project" value={where ?? ""} onChange={(value) => (value === "+" ? setAdding(true) : setFolder(value))}>
          {where === null && <option value="">Choose a project</option>}
          {projects.map(({ path, name }) => <option key={path} value={path}>{name}</option>)}
          <option value="+">Open another folder</option>
        </Select>
        <Select label="Agent" value={agent} onChange={setAgent}>
          <option value="engine">SPECIALISE</option>
          {installed.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </Select>
        {agent === "engine" && <ModelPicker value={model} onPick={(provider, id) => setPicked({ provider, model: id })} />}
        <Button kind="solid" disabled={text.trim() === "" || missing !== null} onClick={start}>Start</Button>
      </div>
      {missing && <p className="hint">{missing} {where === null && <button type="button" className="text-button" onClick={() => setAdding(true)}>Open a folder</button>}</p>}
      {adding && <Dialog title="Open a project" onClose={() => setAdding(false)}><ProjectForm onDone={(path) => { setFolder(path); setAdding(false); }} /></Dialog>}
    </section>
  );
}

function Select({ label, value, onChange, children }: { label: string; value: string; onChange(value: string): void; children: ReactNode }) {
  return <label className="select"><span className="unseen">{label}</span><select value={value} onChange={(event) => onChange(event.target.value)}>{children}</select></label>;
}

/** What's plugged in, in one line each. */
function Connected() {
  const providers = useQuery("providers", {}, "connections");
  const services = useQuery("services", {}, "connections");
  const connectors = useQuery("connectors", {}, "connectors");
  const agents = useQuery("agents", {}, "connections");
  const models = providers.data?.filter(({ connected }) => connected).map(({ name }) => name) ?? [];
  const broken = connectors.data?.filter(({ state }) => state === "failed" || state === "sign-in") ?? [];
  const line = (label: string, names: string[], none: string, bad = false) => (
    <li><Link to="/connections" className="row"><Lamp tone={bad ? "bad" : names.length > 0 ? "good" : "off"} /><b>{label}</b><span>{names.length > 0 ? names.join(", ") : none}</span></Link></li>
  );
  if (!providers.data || !services.data || !connectors.data || !agents.data) return null;
  const shipped = services.data.filter(({ connected }) => connected);
  return (
    <section>
      <h2>Connected</h2>
      <ul className="rows connected">
        {line("Models", models, "None yet. Ollama and Kilo Gateway are free.")}
        {line("Agents", ["SPECIALISE", ...agents.data.filter(({ installed, signedIn }) => installed && signedIn !== false).map(({ name }) => name)], "")}
        {line("Shipping", shipped.map(({ id }) => (id === "vercel" ? "Vercel" : "Cloudflare")), "Connect Vercel to deploy and Cloudflare to edit DNS.", shipped.some(({ problem }) => problem))}
        {line("Connectors", connectors.data.filter(({ state }) => state !== "off").map(({ name, state }) => (state === "sign-in" ? `${name} needs signing in` : state === "failed" ? `${name} isn't working` : name)), "Give agents tools such as GitHub or Linear.", broken.length > 0)}
      </ul>
    </section>
  );
}

export function NeedsYou() {
  const { approvals, chats } = useApp();
  return (
    <Page title="Needs you" lead="Every question from every agent. They wait until you answer.">
      {approvals.length === 0
        ? <Empty title="Nothing is waiting"><p>When an agent wants to change a file, run a command or deploy, it asks here first.</p></Empty>
        : <div className="stack">{approvals.map((approval) => {
            const chat = chats.find(({ id }) => id === approval.chatId);
            return <div key={approval.id}><ApprovalCard approval={approval} from={chat?.title ?? ""} />{chat && <Link to={`/chats/${chat.id}`} className="below">Open the chat</Link>}</div>;
          })}</div>}
    </Page>
  );
}
