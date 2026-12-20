import { useDeferredValue, useState } from "react";
import type { Activity } from "../../../shared/types.ts";
import { Icon, type IconName } from "../icons.tsx";
import { Empty, Link, Output, Page, Waiting } from "../parts.tsx";
import { useApp, useQuery } from "../state.ts";

const KINDS: Record<string, [string, IconName]> = {
  task: ["Task", "chat"], approval: ["Answer", "check"], failure: ["Failure", "close"], dns: ["DNS", "globe"], deploy: ["Deploy", "deploy"],
  connector: ["Connector", "plug"], provider: ["Model", "stack"], service: ["Service", "bolt"], rules: ["Rules", "shield"],
};
const LIMIT = 200;

/** Today, Yesterday, then dates. The year only shows when it isn't this one. */
function dayName(at: string): string {
  const day = new Date(at), now = new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (day.toDateString() === now.toDateString()) return "Today";
  if (day.toDateString() === yesterday.toDateString()) return "Yesterday";
  return day.toLocaleDateString("en", { weekday: "long", day: "numeric", month: "long", ...(day.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

export function History() {
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search);
  const history = useQuery("history", { query, limit: LIMIT });
  const days = new Map<string, Activity[]>();
  for (const entry of history.data ?? []) {
    const name = dayName(entry.at);
    days.set(name, [...(days.get(name) ?? []), entry]);
  }
  return (
    <Page title="History" lead="What was asked, what you allowed, and what changed. Kept on this computer only.">
      <div className="search"><Icon name="search" /><input type="search" aria-label="Search history" placeholder="Search tasks, commands, files and domains" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
      <Waiting {...history} loading={history.loading && !history.data} what="history" />
      {history.data?.length === 0 && <Empty title={query ? "No matches" : "Nothing has happened yet"}>{!query && <p><Link to="/">Start a task</Link> and it will show up here.</p>}</Empty>}
      {[...days].map(([name, entries]) => (
        <section key={name} className="day">
          <h2>{name}</h2>
          <ol className="card log">{entries.map((entry, i) => <Entry key={`${entry.at}-${i}`} entry={entry} />)}</ol>
        </section>
      ))}
      {history.data?.length === LIMIT && <p className="quiet-text">These are the latest {LIMIT}. Search to find older ones.</p>}
    </Page>
  );
}

function Entry({ entry: { at, kind, title, detail, chatId } }: { entry: Activity }) {
  const { chats } = useApp();
  const [kindName, icon] = KINDS[kind] ?? [kind, "clock"];
  const inChat = chats.some(({ id }) => id === chatId);
  const more = detail !== "" && detail !== title;
  const time = new Date(at);
  const line = (
    <>
      <span className={kind === "failure" ? "dot bad" : "dot"}><Icon name={kind === "approval" && title.startsWith("Denied") ? "close" : icon} /></span>
      <span className="what"><b>{title}</b><small>{kindName}</small></span>
      <time dateTime={time.toISOString()} title={time.toLocaleString()}>{time.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
    </>
  );
  if (!more && !inChat) return <li><div className="event">{line}</div></li>;
  return (
    <li>
      <details>
        <summary className="event">{line}</summary>
        <div className="more">
          {more && <Output text={detail} />}
          {inChat && <Link to={`/chats/${chatId}`}>Open the chat</Link>}
        </div>
      </details>
    </li>
  );
}
