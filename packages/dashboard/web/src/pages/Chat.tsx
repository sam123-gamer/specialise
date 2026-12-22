import { Fragment, memo, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Chat } from "../../../shared/types.ts";
import { call } from "../api.ts";
import { ApprovalCard } from "../approvals.tsx";
import { Side, type Tab } from "../chat-panel.tsx";
import { Button, chatStatus, Diff, Empty, External, folderName, Lamp, Output, tokens } from "../parts.tsx";
import { Icon } from "../icons.tsx";
import { ModelPicker } from "../pickers.tsx";
import { attempt, go, useApp, useQuery, useTranscript } from "../state.ts";
import type { Item, Run, Transcript } from "../transcript.ts";

const VERB = { read: "Read", edit: "Change", shell: "Run", agent: "Sub-agent", connector: "Use", deploy: "Deploy", dns: "DNS" };

export function ChatPage({ id }: { id: string }) {
  const { chats, approvals } = useApp();
  const chat = chats.find((one) => one.id === id);
  const { transcript, error } = useTranscript(id);
  const asked = approvals.filter(({ chatId }) => chatId === id);
  const scroller = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLElement>(null);
  const following = useRef(true);
  /** Counts undos, because the files change without the chat itself changing. */
  const [undone, setUndone] = useState(0);
  const [side, setSide] = useState(() => innerWidth > 1120);
  const [tab, setTab] = useState<Tab>("agents");
  const showChanges = () => { setTab("changes"); setSide(true); };

  useEffect(() => {
    const box = scroller.current;
    if (box && following.current) box.scrollTop = box.scrollHeight;
  });
  // The composer, plan and questions change height on their own, which would cover the last lines.
  const found = chat !== undefined;
  useEffect(() => {
    const [box, foot] = [scroller.current, dock.current];
    if (!box || !foot) return;
    const watch = new ResizeObserver(() => {
      box.style.scrollPaddingBottom = `${foot.offsetHeight}px`; // So a focused step never hides behind the composer.
      if (following.current) box.scrollTop = box.scrollHeight;
    });
    watch.observe(foot);
    watch.observe(box);
    return () => watch.disconnect();
  }, [found]);

  if (!chat) return <Empty title="This chat is gone"><p>It was deleted, or it belongs to another computer.</p></Empty>;
  const { tone, text } = chatStatus(chat);
  const running = chat.status === "running";
  const paused = chat.state === "paused";
  // The card goes after the last thing each task said, and Undo only ever reverses the latest task that changed files.
  const cards = new Map<number, Run>();
  const runs = transcript?.runs ?? [];
  const items = transcript?.items ?? [];
  runs.forEach((run, at) => {
    if (run.files.length === 0 || run.endedAt === undefined) return;
    const next = runs[at + 1];
    const end = next ? items.findIndex((item) => item.key === next.key) - 1 : items.length - 1;
    const last = items[end];
    if (last) cards.set(last.key, run);
  });
  const undoable = runs.findLast(({ edited, undone }) => edited && !undone);

  return (
    <div className={`chat ${side ? "with-side" : ""}`}>
      <header className="chat-head">
        <div>
          <h1 title={chat.title}>{chat.title}</h1>
          <p><span className="state"><Lamp tone={tone} /><span role="status">{text}</span></span><span title={chat.folder}>{folderName(chat.folder)}</span><span>{tokens(chat.tokensIn)} in, {tokens(chat.tokensOut)} out</span></p>
        </div>
        <div className="actions">
          {chat.abilities.pause && <Button className="pause-slot" disabled={!running} aria-hidden={!running} data-idle={!running || undefined} onClick={() => attempt(() => call(paused ? "resume" : "pause", { id }))}>{paused ? "Carry on" : "Pause"}</Button>}
          <Button kind="quiet" aria-pressed={side} aria-label={side ? "Hide the side panel" : "Show the side panel"} onClick={() => setSide(!side)}><Icon name="sidebar" />Panel</Button>
          <MoreMenu id={id} running={running} />
        </div>
      </header>
      <div className="thread" ref={scroller} tabIndex={0} role="region" aria-label="Conversation"
        onScroll={({ currentTarget: box }) => { following.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80; }}>
        <div className="conversation">
          {error && <p className="problem" role="alert">{error}</p>}
          {items.map((item) => {
            const done = cards.get(item.key);
            return <Fragment key={item.key}>
              <ItemView item={item} version={item.version} chat={chat} />
              {done && <ChangeCard run={done} undoable={undoable === done && !running && chat.abilities.undo} onView={showChanges} onUndo={() => attempt(() => call("undo", { id })).then(() => setUndone((n) => n + 1))} />}
            </Fragment>;
          })}
          {transcript && running && asked.length === 0 && <p className="now"><Lamp tone={tone} /><span>{transcript.thinking ? transcript.thinking.trim().split("\n").at(-1) : text}</span></p>}
        </div>
        <footer className="dock" ref={dock}>
          <div>
            {asked.map((approval) => <ApprovalCard key={approval.id} approval={approval} from={approval.agent === undefined ? "" : `Sub-agent: ${chat.subAgents.find(({ id: agent }) => agent === approval.agent)?.title ?? ""}`} />)}
            {transcript && transcript.plan.length > 0 && <Plan transcript={transcript} />}
            <Composer chat={chat} />
          </div>
        </footer>
      </div>
      {side && <Side chat={chat} transcript={transcript ?? null} tab={tab} onTab={setTab} undone={undone} asked={asked.length > 0} onClose={() => setSide(false)} />}
    </div>
  );
}

/** Delete lives apart, at the far end, so a click aimed at Pause or Panel can never land on it. */
function MoreMenu({ id, running }: { id: string; running: boolean }) {
  const [open, setOpen] = useState(false);
  const [sure, setSure] = useState(false);
  const close = () => { setOpen(false); setSure(false); };
  const menu = useRef<HTMLDivElement>(null);
  // Not on blur: Safari doesn't focus a pressed button, so the menu would close before the press landed.
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !menu.current?.contains(event.target)) close(); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  return (
    <div className="more-menu" ref={menu} onKeyDown={(event) => { if (event.key === "Escape" && open) { event.stopPropagation(); close(); } }}>
      <Button kind="quiet" aria-label="More" aria-haspopup="true" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}><Icon name="more" /></Button>
      {open && (
        <div className="pop more" role="group" aria-label="More">
          {!sure
            ? <button type="button" className="danger-item" disabled={running} onClick={() => setSure(true)}>{running ? "Delete (stop the chat first)" : "Delete this chat"}</button>
            : <>
              <p>Delete this chat for good?</p>
              <div className="actions">
                <Button kind="danger" onClick={async () => { if (await attempt(() => call("deleteChat", { id }), "Deleted the chat")) go("/"); }}>Delete for good</Button>
                <Button kind="quiet" autoFocus onClick={close}>Keep</Button>
              </div>
            </>}
        </div>
      )}
    </div>
  );
}

function Plan({ transcript: { plan } }: { transcript: Transcript }) {
  const done = plan.filter(({ status }) => status === "done").length;
  const now = plan.find(({ status }) => status === "active");
  return (
    <details className="plan">
      <summary>Plan, {done} of {plan.length} done{now && <span className="step">{now.text}</span>}</summary>
      <ol>{plan.map(({ text, status }, i) => <li key={i} className={status}><Lamp tone={status === "done" ? "good" : status === "active" ? "work" : "off"} /><span>{text}<span className="unseen">, {status}</span></span></li>)}</ol>
    </details>
  );
}

// `version` changes whenever the item does, which is how memo knows to draw it again.
const ItemView = memo(function ItemView({ item, chat }: { item: Item; version: number; chat: Chat }) {
  switch (item.type) {
    case "user": return <div className={`said ${item.guidance ? "guidance" : ""}`}>{item.guidance && <small>Guidance</small>}<p>{item.text}</p></div>;
    case "answer": return <div className="answer"><Answer text={item.text} /></div>;
    case "note": return <div className={`note ${item.tone}`}><p>{item.text}</p>{item.more && <details><summary>Show the summary</summary><p>{item.more}</p></details>}</div>;
    case "tool": return <ToolView item={item} chat={chat} />;
  }
}, (before, after) => before.item === after.item && before.version === after.version && before.chat.id === after.chat.id && before.chat.status === after.chat.status);

/** Images are left out, because loading one could tell its owner what you're working on. */
const Answer = ({ text }: { text: string }) => (
  <Markdown remarkPlugins={[remarkGfm]} disallowedElements={["img"]} components={{ a: ({ href = "", children }) => <External href={href}>{children}</External> }}>{text}</Markdown>
);

function ToolView({ item, chat }: { item: Extract<Item, { type: "tool" }>; chat: Chat }) {
  const { proposal, output, failed, agent, name } = item;
  if (name === "update_plan" || name === "TodoWrite") return null; // Shown as the plan instead.
  const waiting = output === undefined && chat.status === "running";
  const looking = /^(Find|Search) /.exec(proposal?.action === "read" ? proposal.preview : "")?.[1];
  const verb = looking ?? (proposal ? VERB[proposal.action] : name);
  const target = proposal?.action === "read" ? proposal.preview.replace(/^(Read|Search|Find) /, "") : proposal?.target.split("\n")[0] ?? "";
  const denied = output === "The user denied this.";
  const tone = waiting ? "work" : denied ? "off" : failed ? "bad" : output === undefined ? "off" : "good";
  const head = <><Lamp tone={tone} /><span className="verb">{verb}</span><span className="target" title={target}>{target}</span>{failed && <span className={denied ? "verb" : "outcome"}>{denied ? "Not allowed" : "Failed"}</span>}</>;
  if (agent) {
    return (
      <details className="tool sub-agent" open={waiting}>
        <summary>{head}</summary>
        <div className="sub-items">
          <p className="task">{agent.task}</p>
          {agent.items.map((child) => <ItemView key={child.key} item={child} version={child.version} chat={chat} />)}
          {waiting && <div className="actions"><Guide chat={chat} agent={agent.id} /><Button kind="quiet" onClick={() => attempt(() => call("stop", { id: chat.id, agent: agent.id }))}>Stop this sub-agent</Button></div>}
        </div>
      </details>
    );
  }
  const changes = proposal?.action === "edit" && output !== undefined && !failed; // Until then, the question shows it.
  return (
    <details className="tool" open={changes}>
      <summary>{head}</summary>
      {proposal && proposal.action === "shell" && proposal.target.includes("\n") && <Output text={proposal.target} />}
      {changes ? <Diff text={proposal.preview} max={14} /> : output !== undefined && <Output text={output || "(no output)"} />}
    </details>
  );
}

function Guide({ chat, agent }: { chat: Chat; agent: string }) {
  const [text, setText] = useState("");
  if (!chat.abilities.subAgents) return null;
  return (
    <form className="guide" onSubmit={(event) => { event.preventDefault(); void attempt(() => call("send", { id: chat.id, text, agent })).then((ok) => { if (ok) setText(""); }); }}>
      <input aria-label="Guidance for this sub-agent" placeholder="Guide this sub-agent" value={text} onChange={(event) => setText(event.target.value)} />
      <Button type="submit" disabled={text.trim() === ""}>Send</Button>
    </form>
  );
}

function undoText(result: Run["undoResult"]): string {
  if (!result || (result.restored === 0 && result.skipped === 0)) return "Nothing left to undo";
  if (result.skipped === 0) return "Put back";
  return result.restored > 0 ? "Partly put back" : "Left alone";
}

function ChangeCard({ run, undoable, onView, onUndo }: { run: Run; undoable: boolean; onView(): void; onUndo(): unknown }) {
  const added = run.files.reduce((sum, file) => sum + file.added, 0);
  const removed = run.files.reduce((sum, file) => sum + file.removed, 0);
  const widest = Math.max(1, ...run.files.map((file) => file.added + file.removed));
  const n = run.files.length;
  return (
    <section className="changed" aria-label="Files this task changed">
      <header>
        <h3>Changed {n} {n === 1 ? "file" : "files"} <span className="plus">+{added}</span> <span className="minus">-{removed}</span></h3>
        <div className="actions">
          <Button kind="quiet" onClick={onView}>View changes</Button>
          {run.undone ? <small>{undoText(run.undoResult)}</small> : undoable && <Button kind="quiet" onClick={onUndo}>Undo</Button>}
        </div>
      </header>
      <ul>
        {run.files.slice(0, 12).map(({ path, added: a, removed: r }) => (
          <li key={path}>
            <span className="target" title={path}><bdi>{path}</bdi></span>
            <span className="delta" aria-hidden="true">
              <span className="column gain" style={{ width: `${Math.round((a / widest) * 100)}%` }} />
              <span className="column loss" style={{ width: `${Math.round((r / widest) * 100)}%` }} />
            </span>
            <small><span className="plus">+{a}</span> <span className="minus">-{r}</span></small>
          </li>
        ))}
      </ul>
      {n > 12 && <p className="quiet-text">{n - 12} more in the Changes tab.</p>}
    </section>
  );
}

function Composer({ chat }: { chat: Chat }) {
  const [text, setText] = useState("");
  const [menu, setMenu] = useState<"closed" | "menu" | "path">("closed");
  const [path, setPath] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  const running = chat.status === "running";
  const blocked = running && !chat.abilities.steer;
  const changes = useQuery("changes", { folder: chat.folder });
  const branch = changes.data?.branch ?? null;
  const send = async () => {
    const sent = text;
    setText("");
    if (!(await attempt(() => call("send", { id: chat.id, text: sent })))) setText(sent);
  };
  const attach = () => {
    const typed = path.trim();
    if (typed) setText((before) => `${before}${before && !before.endsWith(" ") && !before.endsWith("\n") ? " " : ""}${typed} `);
    setPath("");
    setMenu("closed");
    area.current?.focus();
  };
  return (
    <div className="composer-wrap">
      <div className="composer">
        <textarea ref={area} rows={1} aria-label="Message" value={text} disabled={blocked}
          placeholder={blocked ? "This agent can't take guidance while it works. Stop it first." : running ? "Add guidance. It sees this before its next step." : "What next?"}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (text.trim() && !blocked) void send(); } }} />
        <div className="actions">
          <div className="add" onKeyDown={(event) => { if (event.key === "Escape" && menu !== "closed") { event.stopPropagation(); setMenu("closed"); } }}>
            <button type="button" className="plus-button" aria-label="Add to this message" aria-haspopup="true" aria-expanded={menu !== "closed"} disabled={blocked}
              onClick={() => setMenu(menu === "closed" ? "menu" : "closed")}><Icon name="plus" /></button>
            {menu === "menu" && (
              <ul className="pop" aria-label="Add">
                <li><button type="button" onClick={() => setMenu("path")}>Attach a project file path</button></li>
                <li><button type="button" onClick={() => go("/")}>Start a new chat</button></li>
              </ul>
            )}
            {menu === "path" && (
              <form className="pop path" onSubmit={(event) => { event.preventDefault(); attach(); }}>
                <label className="unseen" htmlFor={`attach-${chat.id}`}>File path</label>
                <input id={`attach-${chat.id}`} autoFocus placeholder="src/index.ts" spellCheck={false} autoComplete="off" value={path} onChange={(event) => setPath(event.target.value)} />
                <Button type="submit" disabled={path.trim() === ""}>Add</Button>
              </form>
            )}
          </div>
          {running && <Button onClick={() => attempt(() => call("stop", { id: chat.id }))}>Stop</Button>}
          <button type="button" className="send" aria-label={running ? "Send guidance" : "Send"} disabled={text.trim() === "" || blocked} onClick={send}><Icon name="arrowUp" /></button>
        </div>
      </div>
      <div className="chips">
        <span className="chip" title={chat.folder}><Icon name="folder" />{folderName(chat.folder)}</span>
        <span className="chip">Local</span>
        {branch && <span className="chip" title="Git branch">{branch}</span>}
        {chat.abilities.model
          ? <ModelPicker value={chat} disabled={running} onPick={(provider, model) => attempt(() => call("setModel", { id: chat.id, provider, model }))} />
          : <span className="chip">Uses its own model settings</span>}
      </div>
    </div>
  );
}
