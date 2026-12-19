import { useState } from "react";
import type { DnsApplied, DnsChange, DnsFields, DnsRecord } from "../../../shared/types.ts";
import { call, type Output } from "../api.ts";
import { Ago, Button, Dialog, Empty, Lamp, Link, Page, TextField, Waiting } from "../parts.tsx";
import { attempt, messageOf, useQuery } from "../state.ts";

const TYPES = ["A", "AAAA", "CNAME", "TXT", "MX", "NS"] as const;
const CAN_PROXY = ["A", "AAAA", "CNAME"];
const TTLS: [number, string][] = [[1, "Automatic"], [60, "1 minute"], [300, "5 minutes"], [3600, "1 hour"], [86_400, "1 day"]];

export function Domains({ zoneId }: { zoneId: string | undefined }) {
  const services = useQuery("services", {}, "connections");
  const connected = services.data?.find(({ id }) => id === "cloudflare")?.connected;
  const zones = useQuery(connected ? "zones" : null, {}, "dns");
  if (!services.data) return <Page title="Domains"><Waiting {...services} what="domains" /></Page>;
  if (!connected) {
    return (
      <Page title="Domains">
        <Empty title="Connect Cloudflare to see your domains">
          <p>You can then search, add and edit DNS records here. Edits collect as a draft, and nothing goes live until you've reviewed it.</p>
          <Link to="/connections" className="button solid">Connect Cloudflare</Link>
        </Empty>
      </Page>
    );
  }
  const zone = zones.data?.find(({ id }) => id === zoneId) ?? (zones.data?.length === 1 ? zones.data[0] : undefined);
  if (zone) return <Zone key={zone.id} zone={zone} more={(zones.data?.length ?? 0) > 1} />;
  return (
    <Page title="Domains" lead="Your domains on Cloudflare.">
      <Waiting {...zones} loading={zones.loading && !zones.data} what="domains" />
      <ul className="rows">{zones.data?.map(({ id, name, status, account, draft }) => (
        <li key={id}><Link to={`/domains/${id}`} className="row"><Lamp tone={status === "active" ? "good" : "ask"} /><b>{name}</b><span>{status === "active" ? "Active" : `Status: ${status}`}</span><span>{account}</span>{draft > 0 && <span>{draft} drafted</span>}</Link></li>
      ))}</ul>
      <Apps />
    </Page>
  );
}

function Apps() {
  const apps = useQuery("cloudflareApps", {});
  if (!apps.data || apps.data.length === 0) return apps.error ? <p className="quiet-text">Workers and Pages aren't shown. The token needs read access to them.</p> : null;
  return (
    <section><h2>Workers and Pages</h2><ul className="rows">{apps.data.map(({ name, kind, url, updatedAt }) => (
      <li key={`${kind}-${name}`} className="row"><Lamp tone="good" /><b>{name}</b><span>{kind}</span><span>{url && <a href={`https://${url}`} target="_blank" rel="noopener noreferrer">{url}</a>}</span>{updatedAt && <Ago time={updatedAt} />}</li>
    ))}</ul></section>
  );
}

type ZoneInfo = Output<"zones">[number];

function Zone({ zone, more }: { zone: ZoneInfo; more: boolean }) {
  const query = useQuery("records", { zoneId: zone.id }, "dns");
  const [search, setSearch] = useState("");
  const [type, setType] = useState("");
  const [form, setForm] = useState<DnsRecord | "new" | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const { records = [], draft = [], applied = [] } = query.data ?? {};
  const word = search.trim().toLowerCase();
  const shown = records.filter((record) => (type === "" || record.type === type) && `${record.name} ${record.content} ${record.comment ?? ""}`.toLowerCase().includes(word));
  const drafted = new Map(draft.flatMap((change) => (change.kind === "add" ? [] : [[change.before.id, change.kind] as const])));
  const remove = (record: DnsRecord) => attempt(() => call("draftDns", { zoneId: zone.id, changes: [{ kind: "delete", recordId: record.id }] }));
  return (
    <div className="page zone">
      <header className="page-head">
        <div>{more && <Link to="/domains" className="back">All domains</Link>}<h1>{zone.name}</h1></div>
        <div className="actions"><Button onClick={query.reload} busy={query.loading && !!query.data}>Refresh</Button><Button kind="solid" onClick={() => setForm("new")}>Add record</Button></div>
      </header>
      <div className="filter">
        <input type="search" aria-label="Search records" placeholder="Search records" value={search} onChange={(event) => setSearch(event.target.value)} />
        <label className="select"><span className="unseen">Type</span><select value={type} onChange={(event) => setType(event.target.value)}><option value="">All types</option>{[...new Set(records.map((record) => record.type))].sort().map((one) => <option key={one}>{one}</option>)}</select></label>
      </div>
      <Waiting {...query} loading={query.loading && !query.data} what="records" />
      {query.data && (
        <div className="table" tabIndex={0} role="region" aria-label="DNS records">
          <table>
            <thead><tr><th scope="col">Type</th><th scope="col">Name</th><th scope="col">Content</th><th scope="col">Proxy</th><th scope="col">TTL</th><th scope="col"><span className="unseen">Actions</span></th></tr></thead>
            <tbody>{shown.map((record) => {
              const change = drafted.get(record.id);
              return (
                <tr key={record.id} className={change ?? ""}>
                  <td><b>{record.type}</b></td><td className="name">{record.name}</td>
                  <td className="content">{record.priority !== undefined && `${record.priority} `}{record.content}{record.comment && <small>{record.comment}</small>}</td>
                  <td>{record.proxied ? "Proxied" : record.proxiable ? "DNS only" : ""}</td><td>{ttlName(record.ttl)}</td>
                  <td><div className="actions">{change ? <span className="drafted">{change === "delete" ? "Delete drafted" : "Edit drafted"}</span> : <>
                    {(TYPES as readonly string[]).includes(record.type) && <Button kind="quiet" aria-label={`Edit ${record.type} ${record.name}`} onClick={() => setForm(record)}>Edit</Button>}
                    <Button kind="quiet" aria-label={`Delete ${record.type} ${record.name}`} onClick={() => remove(record)}>Delete</Button></>}</div></td>
                </tr>
              );
            })}</tbody>
          </table>
          {shown.length === 0 && <p className="quiet-text">{records.length === 0 ? "This domain has no records yet." : "No records match."}</p>}
        </div>
      )}
      <Past applied={applied} onUndo={() => setReviewing(true)} />
      {draft.length > 0 && (
        <div className="draft-bar" role="status"><p><b>{draft.length} {draft.length === 1 ? "change" : "changes"} drafted.</b> Nothing is live yet.</p><div className="actions"><Button kind="quiet" onClick={() => attempt(() => call("discardDns", { zoneId: zone.id }), "Discarded the draft")}>Discard all</Button><Button kind="solid" onClick={() => setReviewing(true)}>Review changes</Button></div></div>
      )}
      {form && <RecordForm zone={zone} record={form === "new" ? null : form} onClose={() => setForm(null)} />}
      {reviewing && draft.length > 0 && <Review zone={zone} draft={draft} onClose={() => setReviewing(false)} />}
    </div>
  );
}

const ttlName = (ttl: number) => TTLS.find(([seconds]) => seconds === ttl)?.[1] ?? `${ttl} seconds`;

function RecordForm({ zone, record, onClose }: { zone: ZoneInfo; record: DnsRecord | null; onClose(): void }) {
  const [fields, setFields] = useState<DnsFields>(record ?? { type: "A", name: "", content: "", ttl: 1, proxied: false });
  const [priority, setPriority] = useState(String(record?.priority ?? 10));
  const [error, setError] = useState<string | null>(null);
  const change = (next: Partial<DnsFields>) => setFields({ ...fields, ...next });
  const proxy = CAN_PROXY.includes(fields.type);
  const save = async () => {
    setError(null);
    const { type, name, content, ttl, comment } = fields;
    const input = {
      type: type as (typeof TYPES)[number], name, content, ttl, proxied: proxy && (fields.proxied ?? false),
      ...(type === "MX" ? { priority: Number(priority) } : {}), ...(comment ? { comment } : {}),
    };
    try {
      await call("draftDns", { zoneId: zone.id, changes: [record ? { kind: "edit", recordId: record.id, fields: input } : { kind: "add", fields: input }] });
      onClose();
    } catch (problem) {
      setError(messageOf(problem));
    }
  };
  const placeholder = { A: "192.0.2.1", AAAA: "2001:db8::1", CNAME: "target.example.com", TXT: "Any text", MX: "mail.example.com", NS: "ns1.example.com" }[fields.type] ?? "";
  return (
    <Dialog title={record ? `Edit ${record.name}` : "Add a record"} onClose={onClose}>
      <form className="record-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <div className="pair">
          <div className="field"><label htmlFor="type">Type</label><select id="type" value={fields.type} onChange={(event) => change({ type: event.target.value })}>{TYPES.map((one) => <option key={one}>{one}</option>)}</select></div>
          <TextField label="Name" value={fields.name} onChange={(name) => change({ name })} placeholder="www, or @ for the domain itself" autoFocus />
        </div>
        <TextField label={fields.type === "TXT" ? "Text" : "Points to"} value={fields.content} onChange={(content) => change({ content })} placeholder={placeholder} />
        <div className="pair">
          <div className="field"><label htmlFor="ttl">Remembered for</label><select id="ttl" disabled={proxy && fields.proxied} value={proxy && fields.proxied ? 1 : fields.ttl} onChange={(event) => change({ ttl: Number(event.target.value) })}>
            {!TTLS.some(([seconds]) => seconds === fields.ttl) && <option value={fields.ttl}>{fields.ttl} seconds</option>}{TTLS.map(([seconds, name]) => <option key={seconds} value={seconds}>{name}</option>)}</select></div>
          {fields.type === "MX" && <TextField label="Priority, lowest first" value={priority} onChange={setPriority} />}
        </div>
        {proxy && <label className="check"><input type="checkbox" checked={fields.proxied ?? false} onChange={(event) => change({ proxied: event.target.checked })} />Send visits through Cloudflare's proxy</label>}
        <TextField label="Comment" value={fields.comment ?? ""} onChange={(comment) => change({ comment })} />
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions"><Button type="submit" kind="solid" disabled={!fields.name.trim() || !fields.content.trim()}>Add to draft</Button></div>
      </form>
    </Dialog>
  );
}

const line = ({ type, name, content, ttl, proxied, priority }: DnsFields) =>
  `${type}  ${name}  ${priority === undefined ? "" : `${priority} `}${content}  ${ttlName(ttl)}${CAN_PROXY.includes(type) ? proxied ? "  Proxied" : "  DNS only" : ""}`;

function ChangeView({ change }: { change: DnsChange }) {
  return (
    <div className="code diff"><pre>
      {change.kind !== "add" && <span className="removed">-{line(change.before)}{"\n"}</span>}
      {change.kind !== "delete" && <span className="added">+{line(change.after)}</span>}
    </pre></div>
  );
}

function Review({ zone, draft, onClose }: { zone: ZoneInfo; draft: DnsChange[]; onClose(): void }) {
  const [error, setError] = useState<string | null>(null);
  // What's on screen is what gets applied, even if an agent adds to the draft meanwhile.
  const [seen, setSeen] = useState(draft);
  const extra = draft.filter(({ id }) => !seen.some((change) => change.id === id)).length;
  const still = seen.filter(({ id }) => draft.some((change) => change.id === id));
  const apply = async () => {
    setError(null);
    try {
      await call("applyDns", { zoneId: zone.id, reviewed: still.map(({ id }) => id) });
      onClose();
    } catch (problem) {
      setError(messageOf(problem));
    }
  };
  return (
    <Dialog title={`Review changes to ${zone.name}`} onClose={onClose} wide>
      <ul className="review">{still.map((change) => (
        <li key={change.id}>
          <header><b>{{ add: "Add", edit: "Change", delete: "Delete" }[change.kind]}</b>{change.by && <span>Drafted by {change.by}</span>}<Button kind="quiet" onClick={() => attempt(() => call("discardDns", { zoneId: zone.id, changeId: change.id }))}>Remove from draft</Button></header>
          <ChangeView change={change} />
          {change.risks.map((risk) => <p key={risk} className="risk"><Lamp tone="ask" />{risk}</p>)}
        </li>
      ))}</ul>
      {extra > 0 && <p className="hint">{extra} more {extra === 1 ? "change was" : "changes were"} drafted while you were reading. <button type="button" className="text-button" onClick={() => setSeen(draft)}>Show them</button></p>}
      <p className="quiet-text">Cloudflare saves all of these or none. Old answers can linger around the internet for a while, and undo drafts the reverse change.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions"><Button kind="solid" onClick={apply} disabled={still.length === 0}>Apply {still.length} {still.length === 1 ? "change" : "changes"}</Button><Button onClick={onClose}>Keep as draft</Button></div>
    </Dialog>
  );
}

function Past({ applied, onUndo }: { applied: DnsApplied[]; onUndo(): void }) {
  if (applied.length === 0) return null;
  const undo = (id: string) => attempt(async () => {
    const { missing } = await call("undoDns", { appliedId: id });
    if (missing.length > 0) throw new Error(`These are already gone, so they're left out: ${missing.join(", ")}.`);
  }).then((ok) => { if (ok) onUndo(); });
  return (
    <section><h2>Applied here</h2><ul className="rows">{applied.map(({ id, at, changes }) => (
      <li key={id}><details className="entry"><summary><b>{changes.length} {changes.length === 1 ? "change" : "changes"}</b><Ago time={at} /></summary>{changes.map((change) => <ChangeView key={change.id} change={change} />)}<Button onClick={() => undo(id)}>Draft the reverse</Button></details></li>
    ))}</ul></section>
  );
}
