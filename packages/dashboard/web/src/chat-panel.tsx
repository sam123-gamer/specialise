import { useEffect, useRef, useState } from "react";
import type { Chat, TerminalRun } from "../../shared/types.ts";
import { call } from "./api.ts";
import { Button, Diff, Lamp, Output, Waiting } from "./parts.tsx";
import { attempt, hear, useQuery } from "./state.ts";
import type { Item, Transcript } from "./transcript.ts";

export type Tab = "agents" | "changes" | "files" | "terminal";
const TABS: readonly (readonly [Tab, string])[] = [["agents", "Agents"], ["changes", "Changes"], ["files", "Files"], ["terminal", "Terminal"]];

/** How long something ran or has been running, like "4s" or "1m 12s". */
export function span(from: string, to?: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round(((to ? Date.parse(to) : now) - Date.parse(from)) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** Counts up once a second while something is running. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

export function Side({ chat, transcript, tab, onTab, undone, asked, onClose }: {
  chat: Chat; transcript: Transcript | null; tab: Tab; onTab(tab: Tab): void; undone: number; asked: boolean; onClose(): void;
}) {
  const refs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});
  const move = (event: React.KeyboardEvent, at: number) => {
    const next = event.key === "ArrowRight" ? at + 1 : event.key === "ArrowLeft" ? at - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const target = TABS[(next + TABS.length) % TABS.length]?.[0];
    if (target) { onTab(target); refs.current[target]?.focus(); }
  };
  return (
    <aside className="side" aria-label="Project">
      <div className="panel-head">
        <div className="panel-tabs" role="tablist" aria-label="Panel">
          {TABS.map(([id, text], at) => (
            <button key={id} type="button" role="tab" id={`tab-${id}`} aria-selected={tab === id} aria-controls="panel-body" tabIndex={tab === id ? 0 : -1}
              ref={(node) => { refs.current[id] = node; }} onClick={() => onTab(id)} onKeyDown={(event) => move(event, at)}>{text}</button>
          ))}
        </div>
        <Button kind="quiet" aria-label="Close the panel" onClick={onClose}>Close</Button>
      </div>
      {asked && <div className="side-asks"><p>A question is waiting for you</p><Button kind="solid" onClick={onClose}>See it</Button></div>}
      <div id="panel-body" role="tabpanel" aria-labelledby={`tab-${tab}`} className="panel-body">
        {tab === "agents" ? <Agents chat={chat} transcript={transcript} />
          : tab === "changes" ? <Changes chat={chat} transcript={transcript} undone={undone} />
          : tab === "files" ? <Files folder={chat.folder} />
          : <ChatTerminal id={chat.id} />}
      </div>
    </aside>
  );
}

type Tool = Extract<Item, { type: "tool" }>;

function stepsOf(items: Item[], out: Tool[] = []): Tool[] {
  for (const item of items) {
    if (item.type !== "tool") continue;
    out.push(item);
    if (item.agent) stepsOf(item.agent.items, out);
  }
  return out;
}

const VERB = { read: "Read", edit: "Edit", shell: "Run", agent: "Sub-agent", connector: "Use", deploy: "Deploy", dns: "DNS" };

/** The action and what it touched, like "Edit src/cart.ts" or "Run npm test". */
function stepName({ proposal, name }: Tool): string {
  if (!proposal) return name;
  if (proposal.action === "read") return proposal.preview.split("\n")[0] ?? name;
  const target = proposal.target.split("\n")[0] ?? "";
  return target ? `${VERB[proposal.action]} ${target}` : VERB[proposal.action];
}

function Agents({ chat, transcript }: { chat: Chat; transcript: Transcript | null }) {
  const all = transcript ? stepsOf(transcript.items) : [];
  const agents = all.filter((tool) => tool.agent);
  const running = chat.status === "running";
  const now = useNow(running);
  const steps = all.filter((tool) => !tool.agent && tool.endedAt && tool.name !== "update_plan" && tool.name !== "TodoWrite").slice(-40).reverse();
  const failed = steps.filter((tool) => tool.failed && tool.output !== "The user denied this.").length;
  return (
    <>
      <section aria-label="Sub-agents">
        <h3 className="panel-title">Sub-agents</h3>
        {agents.length === 0 ? <p className="quiet-text">No sub-agents in this chat yet.</p> : (
          <ul className="task-list">
            {agents.map((tool) => {
              const { agent } = tool;
              const live = tool.endedAt === undefined && running;
              return agent && (
                <li key={agent.id}>
                  <Lamp tone={live ? "work" : tool.failed ? "bad" : "good"} />
                  <span className="task-name" title={agent.task}>{agent.title}</span>
                  <small>{live ? `Running, ${span(agent.startedAt, undefined, now)}` : `${tool.failed ? "Failed" : "Done"}, ${span(agent.startedAt, tool.endedAt)}`}</small>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section aria-label="Finished steps">
        <h3 className="panel-title">Finished steps{failed > 0 && <small className="outcome"> {failed} failed</small>}</h3>
        {steps.length === 0 ? <p className="quiet-text">Steps show here as they finish.</p> : (
          <ul className="task-list">
            {steps.map((tool) => {
              const denied = tool.output === "The user denied this.";
              return (
                <li key={tool.key}>
                  <Lamp tone={denied ? "off" : tool.failed ? "bad" : "good"} />
                  <span className="task-name" title={tool.proposal?.target}>{stepName(tool)}</span>
                  <small>{denied ? "Not allowed" : tool.failed ? "Failed" : span(tool.ranAt ?? tool.startedAt, tool.endedAt)}</small>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}

/** What this chat's tasks changed, from the same record as the summary card and Undo. */
function ChatChanges({ transcript }: { transcript: Transcript | null }) {
  const runs = transcript?.runs.filter(({ files }) => files.length > 0) ?? [];
  if (runs.length === 0) return null;
  const state = ({ undoResult }: Transcript["runs"][number]) => !undoResult ? "" : undoResult.restored > 0 && undoResult.skipped === 0 ? "Put back" : undoResult.restored > 0 ? "Partly put back" : undoResult.skipped > 0 ? "Left alone" : "Nothing left to undo";
  return (
    <section aria-label="Changed in this chat">
      <h3 className="panel-title">Changed in this chat</h3>
      <ul className="task-list">
        {runs.flatMap((run) => run.files.map(({ path, added, removed }) => (
          <li key={`${run.key}-${path}`}>
            <Lamp tone={run.undone ? "off" : "good"} />
            <span className="task-name" title={path}>{path}</span>
            <small>{run.undone ? state(run) : `+${added} -${removed}`}</small>
          </li>
        )))}
      </ul>
    </section>
  );
}

function Changes({ chat, transcript, undone }: { chat: Chat; transcript: Transcript | null; undone: number }) {
  const query = useQuery("changes", { folder: chat.folder });
  const { reload } = query;
  useEffect(() => { void reload(); }, [chat.doing, chat.status, undone, reload]);
  if (!query.data) return <><ChatChanges transcript={transcript} /><Waiting {...query} what="changes" /></>;
  const { branch, changes } = query.data;
  if (branch === null) return <><ChatChanges transcript={transcript} /><p className="quiet-text">This folder isn't using Git, so there's nothing to compare with.</p></>;
  if (changes.length === 0) return <><ChatChanges transcript={transcript} /><p className="quiet-text">No changes since the last commit on {branch}.</p></>;
  return (
    <>
      <ChatChanges transcript={transcript} />
      <p className="quiet-text">{changes.length} {changes.length === 1 ? "file differs" : "files differ"} from the last commit on {branch}, including changes you made yourself.</p>
      {changes.map(({ path, state, diff }) => (
        <details key={path} className="file-change"><summary><span className="target" title={path}><bdi>{path}</bdi></span><small>{state}</small></summary>{diff && <Diff text={diff} max={200} />}</details>
      ))}
    </>
  );
}

function Files({ folder }: { folder: string }) {
  const query = useQuery("files", { folder });
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const file = useQuery(open === null ? null : "file", { folder, path: open ?? "" });
  if (open !== null) {
    return (
      <div className="file-view">
        <Button kind="quiet" onClick={() => setOpen(null)}>Back to files</Button>
        <h3>{open}</h3>
        <Waiting {...file} loading={file.loading && !file.data} what="the file" />
        {file.data && (file.data.text === null ? <p className="quiet-text">{file.data.note}</p> : <Output text={file.data.text} />)}
      </div>
    );
  }
  const found = query.data?.paths.filter((path) => path.toLowerCase().includes(search.trim().toLowerCase())) ?? [];
  return (
    <>
      <input type="search" aria-label="Search files" placeholder="Search files" value={search} onChange={(event) => setSearch(event.target.value)} />
      <Waiting {...query} loading={query.loading && !query.data} what="files" />
      <ul className="files">{found.slice(0, 300).map((path) => <li key={path}><button type="button" onClick={() => setOpen(path)}>{path}</button></li>)}</ul>
      {found.length > 300 && <p className="quiet-text">{found.length - 300} more. Search to narrow them down.</p>}
    </>
  );
}

/** Runs one command at a time in the chat's folder. Output streams in from the server as it's produced. */
function ChatTerminal({ id }: { id: string }) {
  const [command, edit] = useState("");
  const [run, setRun] = useState<TerminalRun | null>(null);
  const first = useQuery("terminal", { id });
  const screen = useRef<HTMLPreElement>(null);
  const runRef = useRef<TerminalRun | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const keepFocus = useRef(false);
  runRef.current = run;
  const { reload } = first;
  useEffect(() => { if (first.data !== undefined) setRun(first.data); }, [first.data]);
  useEffect(() => hear((message) => {
    if (message.type !== "terminal" || message.chatId !== id) return;
    const current = runRef.current;
    if (!current || current.id !== message.run || message.at !== current.output.length) { void reload(); return; }
    setRun({ ...current, output: current.output + message.text, ended: message.ended ?? current.ended });
  }), [id, reload]);
  useEffect(() => {
    const box = screen.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [run?.output]);
  const running = run !== null && run.ended === null;
  // The input is disabled while a command runs, which drops focus; put it back when the run ends.
  useEffect(() => {
    if (running) { keepFocus.current = keepFocus.current || document.activeElement === box.current; return; }
    if (keepFocus.current) { keepFocus.current = false; box.current?.focus(); }
  }, [running]);
  const submit = () => {
    const typed = command.trim();
    if (typed === "" || running) return;
    keepFocus.current = true;
    void attempt(async () => { setRun(await call("runCommand", { id, command: typed })); edit(""); });
  };
  const end = run?.ended;
  const how = end ? end.problem ?? (end.reason === "exited" ? (end.code === 0 ? "Done" : `Exited with code ${end.code ?? "none"}`) : { stopped: "Stopped", timeout: "Stopped at the time limit", limit: "Stopped at the output limit", failed: "Couldn't start" }[end.reason]) : null;
  return (
    <section className="terminal" aria-label="Terminal">
      <pre className="screen" ref={screen} tabIndex={0} role="log" aria-label="Command output">
        {run ? <><span className="prompt">$ {run.command}{"\n"}</span>{run.output}</> : <span className="faint">{first.data === undefined ? (first.error ?? "Loading") : "Nothing has been run in this chat yet."}</span>}
      </pre>
      {run && <p className="status" role="status">{running ? "Running" : `${how}, ${end?.seconds}s`}</p>}
      <form className="command" onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <span aria-hidden="true">$</span>
        <input ref={box} aria-label="Command" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={4000} placeholder={running ? "Running" : "Type a command"}
          value={command} disabled={running} onChange={(event) => edit(event.target.value)} />
        {running
          ? <Button type="button" onClick={() => attempt(() => call("stopCommand", { id }))}>Stop</Button>
          : <Button type="submit" disabled={command.trim() === ""}>Run</Button>}
      </form>
      <p className="quiet-text">Not a full terminal. One command at a time, no typing into a running program. It runs in the project folder with the same limits as the agent.</p>
    </section>
  );
}
