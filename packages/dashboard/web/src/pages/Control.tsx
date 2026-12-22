import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Chat, DayTotals } from "../../../shared/types.ts";
import { call } from "../api.ts";
import { ApprovalCard } from "../approvals.tsx";
import { Card, Stat } from "../cards.tsx";
import { DayChart } from "../charts.tsx";
import { Icon } from "../icons.tsx";
import { newTask, PICK_FOLDER } from "../features/actions.ts";
import { LiveFeed } from "../features/LiveFeed.tsx";
import { Checklist } from "../onboarding/Checklist.tsx";
import { Ago, Button, chatStatus, Dialog, Empty, folderName, Lamp, Link, Page, Skeleton, tokens, Waiting } from "../parts.tsx";
import { ModelPicker, ProjectForm } from "../pickers.tsx";
import { attempt, go, useApp, useQuery } from "../state.ts";

export function Control() {
  const { chats, approvals } = useApp();
  const active = chats.filter(({ status }) => status === "running");
  const [first] = approvals;
  return (
    <div className="page control">
      <header className="page-head"><div><h1>Dashboard</h1><p>What your agents are doing, and what they've done.</p></div></header>
      <Numbers>
        {/* The start of everything, so it sits in the page's one soft glow. */}
        <div className="start glow"><NewTask /></div>
        {/* Below the task box, so a new question never moves the box while someone types in it. */}
        {first && (
          <section className="waiting">
            <header className="section-head"><h2>Needs you</h2>{approvals.length > 1 && <Link to="/needs-you">See {approvals.length - 1} more</Link>}</header>
            <ApprovalCard key={first.id} approval={first} from={chats.find(({ id }) => id === first.chatId)?.title ?? ""} />
          </section>
        )}
      </Numbers>
      {/* Under the numbers, so the task box stays the first thing on the page. */}
      <Checklist />
      {active.length > 0 && (
        <section>
          <header className="section-head"><h2>On the job</h2>{active.length > 1 && <Button onClick={() => attempt(() => call("stopAll"), "Stopped every agent")}>Stop all</Button>}</header>
          <ul className="rows board">{active.map((chat) => <Job key={chat.id} chat={chat} />)}</ul>
        </section>
      )}
      <div className="lower">
        <Projects />
        <LiveFeed />
      </div>
      <Connected />
      {chats.length > 0 && (
        <section className="chats-narrow">
          <h2>Chats</h2>
          <ul className="rows">{chats.slice(0, 20).map((chat) => {
            const { tone, text } = chatStatus(chat);
            return <li key={chat.id}><Link to={`/chats/${chat.id}`} className="row"><Lamp tone={tone} /><b>{chat.title}</b><span>{text}, {folderName(chat.folder)}</span></Link></li>;
          })}</ul>
        </section>
      )}
    </div>
  );
}

/** Asks again when a task starts or ends, and every minute, since tokens are spent and days end in between. */
function useFresh(reload: () => unknown): void {
  const { chats, approvals } = useApp();
  const moment = [...chats.map(({ id, status }) => id + status), ...approvals.map(({ id }) => id)].join();
  const seen = useRef(moment);
  useEffect(() => {
    if (seen.current === moment) return;
    seen.current = moment;
    void reload();
  }, [moment, reload]);
  useEffect(() => {
    const look = () => { if (!document.hidden) void reload(); };
    const timer = setInterval(look, 60_000);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [reload]);
}

const total = (days: DayTotals[], of: (day: DayTotals) => number) => days.reduce((sum, day) => sum + of(day), 0);
const used = ({ tokensIn, tokensOut }: DayTotals) => tokensIn + tokensOut;

/** How two numbers compare, in words. */
function compare(now: number, before: number, than: string, show: (n: number) => string = String): string {
  if (before === 0) return now === 0 ? "None so far" : `Nothing ${than}`;
  if (now === before) return `The same as ${than}`;
  return `${show(Math.abs(now - before))} ${now > before ? "more" : "fewer"} than ${than}`;
}

/** Four numbers and three charts, from the totals kept for each day. What's inside goes between them. */
function Numbers({ children }: { children: ReactNode }) {
  const { chats, approvals } = useApp();
  const days = useQuery("days", { count: 28 });
  useFresh(days.reload);
  const { data } = days;
  const loadedAt = useMemo(() => (data ? Date.now() : 0), [data]);

  const working = chats.filter(({ status }) => status === "running").length;
  const waiting = new Set(approvals.map(({ chatId }) => chatId)).size;
  const today = data?.at(-1), yesterday = data?.at(-2);
  const finished = (from: number, to?: number) => total(data?.slice(from, to) ?? [], (day) => day.finished);
  const unknown = days.error ? "Couldn't load this" : "Loading";
  const blank = days.error ? "\u00a0" : <span className="blank" />;
  const chart = (title: string, count: number, of: (day: DayTotals) => number, verb: string, kind: "bars" | "line", unit: readonly [string, string], show: (n: number) => string = String) => {
    const part = data?.slice(-count) ?? [];
    const sum = total(part, of);
    return (
      <Card title={title} sub={sum > 0 ? `${show(sum)} ${verb} in the last ${count} days` : `The last ${count} days`}
        foot={data ? <><Icon name="clock" /><span>Updated <Ago time={loadedAt} /></span></> : unknown}>
        {data ? <DayChart kind={kind} name={title} unit={unit} points={part.map((day) => ({ day: day.day, value: of(day) }))} empty="Nothing yet. This fills in as agents work." /> : <div className={days.error ? "chart" : "chart blank"} />}
      </Card>
    );
  };
  return (
    <>
      {days.error && <Waiting loading={false} error={days.error} reload={days.reload} what="numbers" />}
      <div className="stats">
        <Stat label="Agents working now" icon="agent" value={String(working)} note={waiting > 0 ? <Link to="/needs-you">{waiting} waiting for you</Link> : working > 0 ? "None waiting for you" : "All quiet"} />
        <Stat label="Tasks today" icon="bolt" value={today ? String(today.runs) : blank} note={today ? compare(today.runs, yesterday?.runs ?? 0, "yesterday") : unknown} />
        <Stat label="Tokens today" icon="stack" value={today ? tokens(used(today)) : blank} note={today ? compare(used(today), yesterday ? used(yesterday) : 0, "yesterday", tokens) : unknown} />
        <Stat label="Finished in 7 days" icon="check" value={data ? String(finished(-7)) : blank} note={data ? compare(finished(-7), finished(-14, -7), "the 7 days before") : unknown} />
      </div>
      {children}
      <div className="charts">
        {chart("Tasks", 7, ({ runs }) => runs, "ended", "bars", ["task", "tasks"])}
        {chart("Tokens", 14, used, "used", "line", ["token", "tokens"], tokens)}
        {chart("Finished tasks", 28, (day) => day.finished, "finished", "line", ["finished", "finished"])}
      </div>
    </>
  );
}

const SHOWN = 6;

/** Every folder with work in it, the latest first. A row opens its latest chat. */
function Projects() {
  const { projects, chats } = useApp();
  const [all, setAll] = useState(false);
  const folders = new Map<string, Chat[]>(projects.map(({ path }) => [path, []]));
  for (const chat of chats) folders.set(chat.folder, [...(folders.get(chat.folder) ?? []), chat]);
  const rows = [...folders].map(([path, own]) => ({
    path, name: projects.find((project) => project.path === path)?.name ?? folderName(path), count: own.length,
    spent: own.reduce((sum, { tokensIn, tokensOut }) => sum + tokensIn + tokensOut, 0),
    latest: own.reduce<Chat | undefined>((best, chat) => (best && best.updatedAt >= chat.updatedAt ? best : chat), undefined),
  })).sort((a, b) => (b.latest?.updatedAt ?? "").localeCompare(a.latest?.updatedAt ?? ""));
  return (
    <Card title="Projects" className="projects" sub={rows.length === 0 ? "None yet" : `${rows.length} ${rows.length === 1 ? "folder" : "folders"}, ${chats.length} ${chats.length === 1 ? "chat" : "chats"}`}
      action={rows.length > SHOWN && <button type="button" className="text-button" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${rows.length}`}</button>}>
      {rows.length === 0 ? <><p className="quiet-text">Open a folder, and its work shows up here.</p><Button onClick={() => newTask()}>Choose one above</Button></> : (
        <table>
          <thead><tr><th scope="col">Project</th><th scope="col">Latest task</th><th scope="col" className="number">Chats</th><th scope="col" className="number">Tokens</th><th scope="col" className="when">Last active</th></tr></thead>
          <tbody>
            {(all ? rows : rows.slice(0, SHOWN)).map(({ path, name, count, spent, latest }) => {
              const status = latest && chatStatus(latest);
              return (
                <tr key={path} className={latest ? "opens" : ""} onClick={(event) => { if (latest && !(event.target as Element).closest("a")) go(`/chats/${latest.id}`); }}>
                  <th scope="row" title={path}>{name}</th>
                  <td className="latest">{latest && status ? <><Link to={`/chats/${latest.id}`}>{latest.title}</Link><small><Lamp tone={status.tone} />{status.text}</small></> : <small>No chats yet</small>}</td>
                  <td className="number">{count}<span className="unit"> {count === 1 ? "chat" : "chats"}</span></td>
                  <td className="number">{tokens(spent)}<span className="unit"> tokens</span></td>
                  <td className="when">{latest && <Ago time={latest.updatedAt} />}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Card>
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
  const [text, setText] = useState(() => new URLSearchParams(location.search).get("task") ?? "");
  const [folder, setFolder] = useState<string | null>(null);
  // The agent first-run setup chose, until someone picks another.
  const saved = useQuery("setupDefaults", {});
  const [chosen, setAgent] = useState<string | null>(null);
  const agent = chosen ?? saved.data?.agent ?? "engine";
  const [picked, setPicked] = useState<{ provider: string; model: string } | null>(null);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    const pick = (event: Event) => setFolder((event as CustomEvent<string>).detail);
    addEventListener(PICK_FOLDER, pick);
    return () => removeEventListener(PICK_FOLDER, pick);
  }, []);
  const where = folder ?? defaults.folder;
  const model = picked ?? defaults;
  const installed = agents.data?.filter((one) => one.installed) ?? [];
  const unsigned = installed.find((one) => one.id === agent && one.signedIn === false);
  const missing = unsigned ? (unsigned.help ? `Sign in to ${unsigned.name}: run ${unsigned.help}, then return here.` : `Sign in to ${unsigned.name} on Connections.`) : where === null ? "Open a project folder first." : agent === "engine" && model.model === null ? "Choose a model first." : null;
  const start = () => attempt(async () => {
    const chat = await call("startChat", { folder: where ?? "", agent, provider: agent === "engine" ? model.provider : null, model: agent === "engine" ? model.model : null, text });
    setText("");
    go(`/chats/${chat.id}`);
  });
  return (
    <section className="card new-task">
      <h2><label htmlFor="task">What needs doing?</label></h2>
      <textarea id="task" rows={2} value={text} placeholder="Add a pricing page, and test it on a phone screen"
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
      {missing && <p className="hint">{missing} {unsigned && <Link to="/connections">Open Connections</Link>} {where === null && <button type="button" className="text-button" onClick={() => setAdding(true)}>Open a folder</button>}</p>}
      {adding && <Dialog title="Open a project" onClose={() => setAdding(false)}><ProjectForm onDone={(path) => { setFolder(path); setAdding(false); }} /></Dialog>}
    </section>
  );
}

function Select({ label, value, onChange, children }: { label: string; value: string; onChange(value: string): void; children: ReactNode }) {
  return <label className="select"><span className="unseen">{label}</span><select value={value} onChange={(event) => onChange(event.target.value)}>{children}</select></label>;
}

/** What's plugged in, in a few words each. */
function Connected() {
  const providers = useQuery("providers", {}, "connections");
  const services = useQuery("services", {}, "connections");
  const connectors = useQuery("connectors", {}, "connectors");
  const agents = useQuery("agents", {}, "connections");
  const models = providers.data?.filter(({ connected }) => connected).map(({ name }) => name) ?? [];
  const broken = connectors.data?.filter(({ state }) => state === "failed" || state === "sign-in") ?? [];
  const line = (label: string, names: string[], none: string, bad = false) => (
    <li><Link to="/connections"><Lamp tone={bad ? "bad" : names.length > 0 ? "good" : "off"} /><span><b>{label}</b><small>{names.length > 0 ? names.join(", ") : none}</small></span></Link></li>
  );
  if (!providers.data || !services.data || !connectors.data || !agents.data) {
    return providers.error || services.error || connectors.error || agents.error ? null : <Skeleton label="Loading what's connected" />;
  }
  const shipped = services.data.filter(({ connected }) => connected);
  return (
    <section>
      <h2>Connected</h2>
      <ul className="rows plugged">
        {line("Models", models, "None yet. Ollama and Kilo Gateway are free.")}
        {line("Agents", ["SPECIALISE", ...agents.data.filter(a => a.installed).map(a => a.name + (a.signedIn === false ? " (sign in)" : a.id === "claude-code" && a.signedIn === undefined ? " (check sign-in)" : ""))], "")}
        {line("Shipping", shipped.map(({ id }) => (id === "vercel" ? "Vercel" : "Cloudflare")), "Connect Vercel to deploy and Cloudflare to edit DNS.", shipped.some(({ problem }) => problem))}
        {line("Connectors", connectors.data.filter(({ state }) => state !== "off").map(({ name, state }) => (state === "sign-in" ? `${name} needs signing in` : state === "failed" ? `${name} isn't working` : name)), "Give agents tools such as GitHub or Linear.", broken.length > 0)}
      </ul>
    </section>
  );
}

export function NeedsYou() {
  const { approvals, chats } = useApp();
  const [action, setAction] = useState("");
  const visible = approvals.filter(a => !action || a.proposal.action === action);
  return (
    <Page title="Needs you" lead="Every question from every agent. They wait until you answer.">
      <div className="memo-line">
        <label>Review <select value={action} onChange={e => setAction(e.target.value)}>
          <option value="">All actions</option>
          {[...new Set([action,...approvals.map(a => a.proposal.action)])].filter(Boolean).map(a => <option key={a}>{a}</option>)}
        </select></label>
        <small>{visible.length} of {approvals.length} waiting</small>
        <Link to="/rules">Review rules</Link><Link to="/history">View decisions</Link>
      </div>
      {visible.length === 0
        ? <Empty title={action ? "No matching requests" : "Nothing is waiting"}><p>When an agent wants to change a file, run a command or deploy, it asks here first.</p>{action ? <Button onClick={() => setAction("")}>Show all requests</Button> : <Button kind="solid" onClick={() => newTask()}>Start a task</Button>}</Empty>
        : <div className="stack">{visible.map((approval) => {
            const chat = chats.find(({ id }) => id === approval.chatId);
            return <div key={approval.id} className="question"><ApprovalCard approval={approval} from={chat?.title ?? ""} />{chat && <Link to={`/chats/${chat.id}`} className="below">Open the chat</Link>}</div>;
          })}</div>}
    </Page>
  );
}
