import { ServiceCatalog } from "./ServiceCatalog.tsx";
import { DomainChecks } from "./DomainChecks.tsx";
import { useEffect, useRef, useState } from "react";
import type { DnsApplied, DnsChange, DnsFields, DnsRecord } from "../../../shared/types.ts";
import { call, type Output } from "../api.ts";
import { Icon, type IconName } from "../icons.tsx";
import { Ago, Button, Dialog, Lamp, Link, Page, TextField, Waiting } from "../parts.tsx";
import { attempt, messageOf, toast, useQuery } from "../state.ts";

const TYPES = ["A", "AAAA", "CNAME", "TXT", "MX", "NS"] as const;
const CAN_PROXY = ["A", "AAAA", "CNAME"];
const TTLS: [number, string][] = [[1, "Automatic"], [60, "1 minute"], [300, "5 minutes"], [3600, "1 hour"], [86_400, "1 day"]];

/** What a page shows before its service is connected. Deploys uses it too. */
export function ConnectIntro({ icon, title, service, children }: { icon: IconName; title: string; service: string; children: string }) {
  return (
    <div className="page">
      <div className="connect-intro">
        <span className="connect-icon"><Icon name={icon} /></span>
        <h1>{title}</h1>
        <p>{children}</p>
        <Link to="/connections" className="button solid">Connect {service}</Link>
      </div>
    </div>
  );
}

export function Badge({ name }: { name: string }) {
  return <span className="provider-badge">{name}</span>;
}

export function Domains({ zoneId }: { zoneId: string | undefined }) {
  const zones = useQuery("hostZones", {}, "hosts");
  const drafts = useQuery("hostZones", {}, "dns");
  const all = drafts.data?.zones ?? zones.data?.zones ?? [];
  const errors = drafts.data?.errors ?? zones.data?.errors ?? [];
  if (!zones.data && !drafts.data) return <Page title="Domains"><Waiting {...zones} what="domains" /></Page>;
  if (all.length === 0) {
    return <Page title="Domains" lead="Check public records or inspect a page’s HTML.">
      <DomainChecks />
      {errors.map(({ provider, message }) => <p key={provider} className="error" role="alert">{provider}: {message}</p>)}
      <ServiceCatalog kind="registrar" />
      <p className="quiet-text">Connect a DNS provider above to edit records, review drafts and undo changes.</p>
    </Page>;
  }
  const zone = all.find(({ id }) => id === zoneId) ?? (all.length === 1 ? all[0] : undefined);
  if (zone) return <Zone key={zone.id} zone={zone} more={all.length > 1} />;
  return (
    <Page title="Domains" lead="Your domains on every connected DNS provider.">
      <DomainChecks>
      {errors.map(({ provider, message }) => <p key={provider} className="error" role="alert">{provider}: {message}</p>)}
      <ul className="zone-cards">{all.map(({ id, name, status, account, draft, provider, providerName }) => (
        <li key={id}><Link to={`/domains/${id}`} className="card zone-card">
          <span className="zone-top"><b>{name}</b><Badge name={providerName} /></span>
          <span className="zone-state"><Lamp tone={status === "active" ? "good" : "ask"} />{status === "active" ? "Active" : `Status: ${status}`}</span>
          <span className="zone-foot"><span>{account || provider}</span>{draft > 0 && <span className="zone-draft">{draft} {draft === 1 ? "change" : "changes"} drafted</span>}</span>
        </Link></li>
      ))}</ul>
      {all.some(({ provider }) => provider === "cloudflare") && <Apps />}
      </DomainChecks>
      <ServiceCatalog kind="registrar" />
    </Page>
  );
}

function Apps() {
  const apps = useQuery("cloudflareApps", {});
  if (!apps.data || apps.data.length === 0) return apps.error ? <p className="quiet-text">Workers and Pages aren't shown. The token needs read access to them.</p> : null;
  return (
    <section><h2>Workers and Pages</h2><ul className="rows">{apps.data.map(({ name, kind, url, updatedAt }) => (
      <li key={`${kind}-${name}`} className="row app-row"><b>{name}</b><span><span className="capsule">{kind}</span></span><span>{url && <a href={`https://${url}`} target="_blank" rel="noopener noreferrer">{url}</a>}</span>{updatedAt && <Ago time={updatedAt} />}</li>
    ))}</ul></section>
  );
}

type ZoneInfo = Output<"hostZones">["zones"][number];

function Zone({ zone, more }: { zone: ZoneInfo; more: boolean }) {
  const query = useQuery("hostRecords", { zoneId: zone.id }, "dns");
  const [search, setSearch] = useState("");
  const [type, setType] = useState("");
  const [form, setForm] = useState<DnsRecord | "new" | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const { records = [], draft = [], applied = [] } = query.data ?? {};
  const proxy = zone.proxy;
  const word = search.trim().toLowerCase();
  const shown = records.filter((record) => (type === "" || record.type === type) && `${record.name} ${record.content} ${record.comment ?? ""}`.toLowerCase().includes(word));
  const drafted = new Map(draft.flatMap((change) => (change.kind === "add" ? [] : [[change.before.id, change.kind] as const])));
  const remove = (record: DnsRecord) => attempt(() => call("draftHostDns", { zoneId: zone.id, changes: [{ kind: "delete", recordId: record.id }] }));
  return (
    <div className="page zone">
      <header className="page-head">
        <div>{more && <Link to="/domains" className="back">All domains</Link>}<h1>{zone.name}</h1><p><Badge name={zone.providerName} />{zone.account && ` ${zone.account}`}</p></div>
        <div className="actions"><Button onClick={query.reload} busy={query.loading && !!query.data}>Refresh</Button><Button kind="solid" onClick={() => setForm("new")}>Add record</Button></div>
      </header>
      <DomainChecks host={zone.name}>
      <div className="filter">
        <input type="search" aria-label="Search records" placeholder="Search records" value={search} onChange={(event) => setSearch(event.target.value)} />
        <label className="select"><span className="unseen">Type</span><select value={type} onChange={(event) => setType(event.target.value)}><option value="">All types</option>{[...new Set(records.map((record) => record.type))].sort().map((one) => <option key={one}>{one}</option>)}</select></label>
        {query.data && <p className="tally" role="status">{shown.length === records.length ? `${records.length} ${records.length === 1 ? "record" : "records"}` : `${shown.length} of ${records.length} records`}</p>}
      </div>
      <Waiting {...query} loading={query.loading && !query.data} what="records" />
      {query.data && (
        <div className="records">
          {/* Narrow screens lay the rows out as blocks, which can make a browser forget this is a table. The roles keep it one. */}
          <table role="table" aria-label="DNS records">
            <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Type</th><th role="columnheader" scope="col">Name</th><th role="columnheader" scope="col">Content</th>{proxy ? <th role="columnheader" scope="col">Proxy</th> : <th role="columnheader" scope="col" className="unseen">Proxy</th>}<th role="columnheader" scope="col">TTL</th><th role="columnheader" scope="col"><span className="unseen">Actions</span></th></tr></thead>
            <tbody role="rowgroup">{shown.map((record) => {
              const change = drafted.get(record.id);
              return (
                <tr role="row" key={record.id} className={change ?? ""}>
                  <td role="cell" className="type"><span className="capsule">{record.type}</span></td>
                  <td role="cell" className="name"><Name name={record.name} zone={zone.name} /></td>
                  <td role="cell" className="content"><Clamped text={`${record.priority === undefined ? "" : `${record.priority} `}${record.content}`} of={`${record.type} ${record.name}`} />{record.comment && <small>{record.comment}</small>}</td>
                  <td role="cell" className="fact">{proxy ? (record.proxied ? "Proxied" : record.proxiable ? "DNS only" : "") : ""}</td><td role="cell" className="fact">{ttlName(record.ttl)}</td>
                  <td role="cell" className="does"><div className="actions">{change ? <span className="drafted">{change === "delete" ? "Delete drafted" : "Edit drafted"}</span> : <>
                    {(TYPES as readonly string[]).includes(record.type) && <Button kind="quiet" aria-label={`Edit ${record.type} ${record.name}`} onClick={() => setForm(record)}>Edit</Button>}
                    <Button className="button quiet remove" aria-label={`Delete ${record.type} ${record.name}`} onClick={() => remove(record)}>Delete</Button></>}</div></td>
                </tr>
              );
            })}</tbody>
          </table>
          {shown.length === 0 && <p className="quiet-text">{records.length === 0 ? "This domain has no records yet." : "No records match."}</p>}
        </div>
      )}
      <Past applied={applied} onUndo={() => setReviewing(true)} />
      </DomainChecks>
      {draft.length > 0 && (
        <div className="draft-dock"><div className="draft-bar" role="status">
          <p><b>{draft.length} {draft.length === 1 ? "change" : "changes"} drafted.</b> Nothing is live yet.</p>
          <div className="actions"><Button kind="quiet" onClick={() => attempt(() => call("discardDns", { zoneId: zone.id }), "Discarded the draft")}>Discard all</Button><Button kind="solid" onClick={() => setReviewing(true)}>Review changes</Button></div>
        </div></div>
      )}
      {form && <RecordForm zone={zone} record={form === "new" ? null : form} onClose={() => setForm(null)} />}
      {reviewing && draft.length > 0 && <Review zone={zone} draft={draft} onClose={() => setReviewing(false)} />}
    </div>
  );
}

/** The part that tells records apart stands out. The domain they share doesn't. */
function Name({ name, zone }: { name: string; zone: string }) {
  if (!name.endsWith(`.${zone}`)) return name;
  return <>{name.slice(0, -zone.length - 1)}<span>.{zone}</span></>;
}

/** Two lines of a long value such as a DKIM key, with a way to see the rest. */
function Clamped({ text, of }: { text: string; of: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [all, setAll] = useState(false);
  const [long, setLong] = useState(false);
  useEffect(() => {
    const value = ref.current;
    if (!value || all) return;
    const watch = new ResizeObserver(() => setLong(value.scrollHeight > value.clientHeight + 1));
    watch.observe(value);
    return () => watch.disconnect();
  }, [all, text]);
  return (
    <>
      <div ref={ref} className={all ? "" : "clamped"}>{text}</div>
      {long && <button type="button" className="text-button" aria-expanded={all} aria-label={`${all ? "Show less" : "Show all"} of ${of}`} onClick={() => setAll(!all)}>{all ? "Show less" : "Show all"}</button>}
    </>
  );
}

const ttlName = (ttl: number) => TTLS.find(([seconds]) => seconds === ttl)?.[1] ?? `${ttl} seconds`;

function RecordForm({ zone, record, onClose }: { zone: ZoneInfo; record: DnsRecord | null; onClose(): void }) {
  const [fields, setFields] = useState<DnsFields>(record ?? { type: "A", name: "", content: "", ttl: 1, proxied: false });
  const [priority, setPriority] = useState(String(record?.priority ?? 10));
  const [error, setError] = useState<string | null>(null);
  const change = (next: Partial<DnsFields>) => setFields({ ...fields, ...next });
  const proxy = zone.proxy && CAN_PROXY.includes(fields.type);
  const save = async () => {
    setError(null);
    const { type, name, content, ttl, comment } = fields;
    const input = {
      type: type as (typeof TYPES)[number], name, content, ttl, proxied: proxy && (fields.proxied ?? false),
      ...(type === "MX" ? { priority: Number(priority) } : {}), ...(comment ? { comment } : {}),
    };
    try {
      await call("draftHostDns", { zoneId: zone.id, changes: [record ? { kind: "edit", recordId: record.id, fields: input } : { kind: "add", fields: input }] });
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

/** Everything about a record that a change can touch, in the order it's read. */
const factsOf = ({ type, name, content, ttl, proxied, priority, comment }: DnsFields): [string, string][] => [
  ["type", type], ["name", name], ["content", `${priority === undefined ? "" : `${priority} `}${content}`], ["fact", ttlName(ttl)],
  ["fact", CAN_PROXY.includes(type) ? (proxied ? "Proxied" : "DNS only") : ""], ["fact", comment ? `Comment: ${comment}` : ""],
];

/** Marks the part of a value that isn't in the other one, so two changed letters in a long key can be seen. */
function Marked({ kind, text, other }: { kind: string; text: string; other: string }) {
  if (text === other) return text;
  if (kind === "fact" || kind === "type") return <mark>{text}</mark>;
  let start = 0;
  while (start < text.length && text[start] === other[start]) start += 1;
  let end = 0;
  while (end < Math.min(text.length, other.length) - start && text.at(-1 - end) === other.at(-1 - end)) end += 1;
  const middle = text.slice(start, text.length - end);
  return <>{text.slice(0, start)}{middle && <mark>{middle}</mark>}{text.slice(text.length - end)}</>;
}

function ChangeLine({ sign, fields, other }: { sign: "-" | "+"; fields: DnsFields; other?: DnsFields }) {
  const others = other && factsOf(other);
  return (
    <div className={sign === "-" ? "removed" : "added"}>
      <span className="sign" aria-hidden="true">{sign}</span>
      <p><span className="when">{sign === "-" ? "Before" : "After"}</span>{factsOf(fields).map(([kind, text], i) => text && (
        <span key={i} className={kind}>{others ? <Marked kind={kind} text={text} other={others[i]?.[1] ?? ""} /> : text} </span>
      ))}</p>
    </div>
  );
}

/** The record before and after. What differs between the two is marked. */
function ChangeView({ change }: { change: DnsChange }) {
  return (
    <div className="change">
      {change.kind !== "add" && <ChangeLine sign="-" fields={change.before} {...(change.kind === "edit" && { other: change.after })} />}
      {change.kind !== "delete" && <ChangeLine sign="+" fields={change.after} {...(change.kind === "edit" && { other: change.before })} />}
    </div>
  );
}

const Warning = () => <svg className="warning" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 22 20.5H2z" /><path d="M12 10v4.5M12 17.4v.1" /></svg>;

const describe = (change: DnsChange) => { const { type, name } = change.kind === "add" ? change.after : change.before; return `${type} ${name}`; };

function Review({ zone, draft, onClose }: { zone: ZoneInfo; draft: DnsChange[]; onClose(): void }) {
  const [error, setError] = useState<string | null>(null);
  // What's on screen is what gets applied, even if an agent adds to the draft meanwhile.
  const [seen, setSeen] = useState(draft);
  const extra = draft.filter(({ id }) => !seen.some((change) => change.id === id)).length;
  const still = seen.filter(({ id }) => draft.some((change) => change.id === id));
  const risky = still.filter(({ risks }) => risks.length > 0).length;
  const apply = async () => {
    setError(null);
    try {
      await call("applyHostDns", { zoneId: zone.id, reviewed: still.map(({ id }) => id) });
      toast(`Applied ${still.length} ${still.length === 1 ? "change" : "changes"}`);
      onClose();
    } catch (problem) {
      setError(messageOf(problem));
    }
  };
  const drop = async (changeId: string) => {
    setError(null);
    try {
      await call("discardDns", { zoneId: zone.id, changeId });
      if (draft.length === 1) onClose();
    } catch (problem) {
      setError(messageOf(problem));
    }
  };
  return (
    <Dialog title={`Review changes to ${zone.name}`} onClose={onClose} wide>
      {risky > 0 && <p className="risk-count"><Warning />{risky === 1 ? "1 change has a warning." : `${risky} changes have warnings.`} Read {risky === 1 ? "it" : "them"} before you apply.</p>}
      <ul className="review">{still.map((change) => (
        <li key={change.id}>
          <header><b>{{ add: "Add", edit: "Change", delete: "Delete" }[change.kind]}</b>{change.by && <span>Drafted by {change.by}</span>}<Button kind="quiet" aria-label={`Remove from draft: ${describe(change)}`} onClick={() => drop(change.id)}>Remove from draft</Button></header>
          <ChangeView change={change} />
          {change.risks.map((risk) => <p key={risk} className="risk"><Warning /><span><b>Warning.</b> {risk}</span></p>)}
        </li>
      ))}</ul>
      <div role="status" className="arrived">{extra > 0 && <p>{extra} more {extra === 1 ? "change was" : "changes were"} drafted while you were reading. <button type="button" className="text-button" onClick={() => setSeen(draft)}>Show {extra === 1 ? "it" : "them"}</button></p>}</div>
      <p className="quiet-text">{zone.changes === "atomic" ? `${zone.providerName} saves all of these or none.` : `${zone.providerName} applies these one at a time, in order, and stops at the first one it refuses. What was applied before that stays applied, and can be undone.`} Old answers can linger around the internet for a while, and undo drafts the reverse change.</p>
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
    <section className="past"><h2>Applied here</h2><ul className="rows">{applied.map(({ id, at, changes }) => (
      <li key={id}><details className="entry"><summary><b>{changes.length} {changes.length === 1 ? "change" : "changes"}</b><Ago time={at} /></summary>{changes.map((change) => <ChangeView key={change.id} change={change} />)}<Button onClick={() => undo(id)}>Draft the reverse</Button></details></li>
    ))}</ul></section>
  );
}
