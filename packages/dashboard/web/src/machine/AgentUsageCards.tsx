import type { AgentUsage, UsageTotals } from "../../../shared/machine.ts";
import { DayChart } from "../charts.tsx";
import { Ago, Lamp, Waiting, tokens } from "../parts.tsx";
import { useQuery } from "../state.ts";
import "./machine.css";

const sum = (t: UsageTotals) => t.input + t.output;

function Card({ agent }: { agent: AgentUsage }) {
  const active = agent.week.requests > 0;
  return <article className="card agent-usage">
    <header>
      <div><h3><Lamp tone={!agent.found ? "off" : active ? "good" : "work"} /> {agent.name}</h3>
        <p>{agent.found ? (agent.lastActive ? <>Last active <Ago time={agent.lastActive} /></> : "No recent activity") : "Not found on this computer"}</p></div>
    </header>
    {agent.found && <>
      <dl className="usage-numbers">
        <div><dt>Today</dt><dd>{tokens(sum(agent.today))}</dd><small>{agent.today.requests} requests</small></div>
        <div><dt>7 days</dt><dd>{tokens(sum(agent.week))}</dd><small>{agent.sessions} sessions</small></div>
        <div><dt>From cache</dt><dd>{tokens(agent.week.cached)}</dd><small>last 7 days</small></div>
      </dl>
      {agent.note
        ? <p className="machine-quiet">{agent.note}</p>
        : <DayChart empty="No usage in the last 14 days." kind="bars" name={`${agent.name} tokens per day`} unit={["token", "tokens"]}
            points={agent.byDay.map((d) => ({ day: d.day, value: d.input + d.output }))} />}
      {agent.models.length > 0 && <ul className="usage-models">{agent.models.map((m) => <li key={m.model}><span>{m.model}</span><b>{tokens(m.tokens)}</b></li>)}</ul>}
    </>}
    {!agent.found && agent.note && <p className="machine-quiet">{agent.note}</p>}
  </article>;
}

/** One card per coding agent: tokens today and this week, a 14 day chart and the top models. Updates when the agents work. */
export function AgentUsageCards({ onlyFound }: { onlyFound?: boolean } = {}) {
  const query = useQuery("agentUsage", {}, "usage");
  const list = onlyFound ? query.data?.filter((a) => a.found) : query.data;
  return <div className="usage-cards">
    <Waiting {...query} loading={query.loading && !query.data} what="agent usage" />
    {list?.map((agent) => <Card key={agent.id} agent={agent} />)}
  </div>;
}
