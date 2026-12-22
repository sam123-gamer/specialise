import { useEffect, useRef, useState } from "react";
import type { Activity } from "../../../shared/types.ts";
import { asks } from "../approvals.tsx";
import { Card } from "../cards.tsx";
import { Icon, type IconName } from "../icons.tsx";
import { kindOf } from "../kinds.ts";
import { Ago, Button, Choice, Lamp, Link, Waiting } from "../parts.tsx";
import { hear, useApp, useQuery } from "../state.ts";
import { newTask } from "./actions.ts";
import { FILTERS, only, type Filter } from "./feed.ts";

const SHOWN = 8;

/** Deploys under way, told by the service as they happen. */
function useDeploying(): number {
  const [running, setRunning] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => hear((message) => {
    if (message.type !== "deploy") return;
    setRunning((old) => {
      if (old.has(message.session) === (message.state === "running")) return old;
      const next = new Set(old);
      if (!next.delete(message.session)) next.add(message.session);
      return next;
    });
  }), []);
  return running.size;
}

/** What's happening now, then what happened lately. */
export function LiveFeed() {
  const { chats, approvals } = useApp();
  const history = useQuery("history", { query: "", limit: 60 }, "deploys");
  const [filter, setFilter] = useState<Filter>("all");
  const deploying = useDeploying();
  const running = chats.filter(({ status }) => status === "running");

  // The history is written as agents work, so it's asked again when one starts, ends or asks.
  const moment = [...chats.map(({ id, status }) => id + status), ...approvals.map(({ id }) => id)].join();
  const seen = useRef(moment);
  useEffect(() => {
    if (seen.current === moment) return;
    seen.current = moment;
    void history.reload();
  }, [moment, history.reload]);

  const entries = only(filter, history.data ?? []).slice(0, SHOWN);
  // Only what arrived after the feed was first drawn is marked as new.
  const [opened] = useState(() => Date.now());

  const row = (key: string, icon: IconName, title: string, note: React.ReactNode, to?: string, tone = "") => (
    <li key={key} className={tone}>
      <Icon name={icon} />
      <div>{to ? <Link to={to}>{title}</Link> : <span>{title}</span>}<small>{note}</small></div>
    </li>
  );
  const now = [
    ...(filter === "all" || filter === "approvals" ? approvals.map((one) => row(one.id, "bell", asks(one.proposal), <><Lamp tone="ask" />Waiting, asked <Ago time={one.askedAt} /></>, "/needs-you")) : []),
    ...(filter === "all" || filter === "agents" ? running.map((chat) => row(chat.id, "agent", chat.title, <><Lamp tone="work" />{chat.doing || "Working"}</>, `/chats/${chat.id}`)) : []),
    ...((filter === "all" || filter === "deploys") && deploying > 0 ? [row("deploying", "deploy", deploying === 1 ? "A deploy is running" : `${deploying} deploys are running`, <><Lamp tone="work" />Live</>, "/deploys")] : []),
  ];
  const past = ({ at, kind, title, chatId }: Activity, i: number) => {
    const { name, icon } = kindOf({ kind, title });
    const to = chats.some(({ id }) => id === chatId) ? `/chats/${chatId}` : undefined;
    return row(`${at}-${kind}-${title}-${i}`, icon, title, <>{name}, <Ago time={at} /></>, to, `${kind === "failure" ? "bad" : ""} ${Date.parse(at) > opened ? "fresh" : ""}`.trim());
  };

  return (
    <Card title="Activity" className="lately" sub="Live from your agents" action={<Link to="/history">History</Link>}>
      <Choice label="Show" value={filter} options={FILTERS} onChange={setFilter} />
      <Waiting {...history} loading={history.loading && !history.data} what="activity" />
      {now.length > 0 && <ol aria-label="Happening now">{now}</ol>}
      {entries.length > 0 && <ol aria-label="Lately">{entries.map(past)}</ol>}
      {history.data && entries.length === 0 && now.length === 0 && (
        <div className="feed-none">
          <p className="quiet-text">{filter === "all" ? "Nothing has happened yet." : "Nothing of this kind yet."}</p>
          {filter === "all" ? <Button onClick={() => newTask()}>Start a task</Button> : <Button onClick={() => setFilter("all")}>Show everything</Button>}
        </div>
      )}
    </Card>
  );
}
