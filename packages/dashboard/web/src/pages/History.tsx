import { useDeferredValue, useState } from "react";
import { Ago, Empty, Link, Output, Page, Waiting } from "../parts.tsx";
import { useApp, useQuery } from "../state.ts";

const KINDS: Record<string, string> = {
  task: "Task", approval: "Answer", failure: "Failure", dns: "DNS", deploy: "Deploy", connector: "Connector", provider: "Model", service: "Service", rules: "Rules",
};

export function History() {
  const { chats } = useApp();
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search);
  const history = useQuery("history", { query, limit: 200 });
  return (
    <Page title="History" lead="What was asked, what you allowed, and what changed. Kept on this computer only.">
      <input type="search" className="search" aria-label="Search history" placeholder="Search tasks, commands, files and domains" value={search} onChange={(event) => setSearch(event.target.value)} />
      <Waiting {...history} loading={history.loading && !history.data} what="history" />
      {history.data?.length === 0 && <Empty title={query ? "No matches" : "Nothing has happened yet"}>{!query && <p><Link to="/">Start a task</Link> and it will show up here.</p>}</Empty>}
      <ul className="rows">
        {history.data?.map(({ at, kind, title, detail, chatId }, i) => (
          <li key={`${at}-${i}`}><details className="entry"><summary><span className="kind">{KINDS[kind] ?? kind}</span><b>{title}</b><Ago time={at} /></summary>
            {detail && <Output text={detail} />}
            {chats.some(({ id }) => id === chatId) && <Link to={`/chats/${chatId}`} className="below">Open the chat</Link>}
          </details></li>
        ))}
      </ul>
    </Page>
  );
}
