import { memo, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Chat } from "../../../shared/types.ts";
import { call } from "../api.ts";
import { ApprovalCard } from "../approvals.tsx";
import { Button, chatStatus, Choice, Diff, Empty, External, folderName, Lamp, Output, tokens, Waiting } from "../parts.tsx";
import { ModelPicker } from "../pickers.tsx";
import { attempt, go, useApp, useQuery, useTranscript } from "../state.ts";
import type { Item, Transcript } from "../transcript.ts";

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
  const [side, setSide] = useState(() => innerWidth > 1180);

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
  const changed = transcript?.items.some((item) => item.type === "tool" && item.proposal?.action === "edit" && item.output !== undefined && !item.failed)
    || transcript?.items.some((item) => item.type === "tool" && item.agent);

  return (
    <div className={`chat ${side ? "with-side" : ""}`}>
      <header className="chat-head">
        <div>
          <h1 title={chat.title}>{chat.title}</h1>
          <p><span className="state"><Lamp tone={tone} /><span role="status">{text}</span></span><span title={chat.folder}>{folderName(chat.folder)}</span><span>{tokens(chat.tokensIn)} in, {tokens(chat.tokensOut)} out</span></p>
        </div>
        <div className="actions">
          {running && chat.abilities.pause && <Button onClick={() => attempt(() => call(paused ? "resume" : "pause", { id }))}>{paused ? "Carry on" : "Pause"}</Button>}
          {!running && chat.abilities.undo && changed && <Button onClick={() => attempt(() => call("undo", { id })).then(() => setUndone((n) => n + 1))}>Undo file changes</Button>}
          <Button aria-pressed={side} onClick={() => setSide(!side)}>{side ? "Hide files" : "Show files"}</Button>
          {!running && <DeleteChat id={id} />}
        </div>
      </header>
      <div className="thread" ref={scroller} tabIndex={0} role="region" aria-label="Conversation"
        onScroll={({ currentTarget: box }) => { following.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80; }}>
        <div className="conversation">
          {error && <p className="problem" role="alert">{error}</p>}
          {transcript?.items.map((item) => <ItemView key={item.key} item={item} version={item.version} chat={chat} />)}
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
      {side && <Side chat={chat} undone={undone} asked={asked.length > 0} onClose={() => setSide(false)} />}
    </div>
  );
}

function DeleteChat({ id }: { id: string }) {
  const [sure, setSure] = useState(false);
  if (!sure) return <Button kind="danger" onClick={() => setSure(true)}>Delete</Button>;
  return <><Button kind="danger" onClick={async () => { if (await attempt(() => call("deleteChat", { id }), "Deleted the chat")) go("/"); }}>Delete for good</Button><Button kind="quiet" onClick={() => setSure(false)}>Keep</Button></>;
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

function Composer({ chat }: { chat: Chat }) {
  const [text, setText] = useState("");
  const running = chat.status === "running";
  const blocked = running && !chat.abilities.steer;
  const send = async () => {
    const sent = text;
    setText("");
    if (!(await attempt(() => call("send", { id: chat.id, text: sent })))) setText(sent);
  };
  return (
    <div className="composer">
      <textarea rows={1} aria-label="Message" value={text} disabled={blocked}
        placeholder={blocked ? "This agent can't take guidance while it works. Stop it first." : running ? "Add guidance. It sees this before its next step." : "What next?"}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (text.trim()) void send(); } }} />
      <div className="actions">
        {chat.abilities.model
          ? <ModelPicker value={chat} disabled={running} onPick={(provider, model) => attempt(() => call("setModel", { id: chat.id, provider, model }))} />
          : <span className="hint">Uses its own model settings</span>}
        {running && <Button onClick={() => attempt(() => call("stop", { id: chat.id }))}>Stop</Button>}
        <Button kind="solid" disabled={text.trim() === "" || blocked} onClick={send}>{running ? "Guide" : "Send"}</Button>
      </div>
    </div>
  );
}

function Side({ chat, undone, asked, onClose }: { chat: Chat; undone: number; asked: boolean; onClose(): void }) {
  const [tab, setTab] = useState<"changes" | "files">("changes");
  return (
    <aside className="side" aria-label="Project">
      {asked && <div className="side-asks"><p>A question is waiting for you</p><Button kind="solid" onClick={onClose}>See it</Button></div>}
      <Choice label="Show" value={tab} options={[["changes", "Changes"], ["files", "Files"]]} onChange={setTab} />
      {tab === "changes" ? <Changes chat={chat} undone={undone} /> : <Files folder={chat.folder} />}
    </aside>
  );
}

function Changes({ chat, undone }: { chat: Chat; undone: number }) {
  const query = useQuery("changes", { folder: chat.folder });
  const { reload } = query;
  useEffect(() => { void reload(); }, [chat.doing, chat.status, undone, reload]);
  if (!query.data) return <Waiting {...query} what="changes" />;
  const { branch, changes } = query.data;
  if (branch === null) return <p className="quiet-text">This folder isn't using Git, so there's nothing to compare with.</p>;
  if (changes.length === 0) return <p className="quiet-text">No changes since the last commit on {branch}.</p>;
  return (
    <>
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
