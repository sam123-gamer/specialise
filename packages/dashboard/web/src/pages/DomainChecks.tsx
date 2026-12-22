import { useMemo, useState, type ReactNode } from "react";
import { call, type Input, type Output } from "../api.ts";
import { Ago, Button, Field, Lamp, TextField } from "../parts.tsx";
import { messageOf } from "../state.ts";
import "../styles/domain-checks.css";

const labels = ["DNS", "Nameservers", "Propagation status", "SEO", "AEO", "GEO"] as const;
type Tab = (typeof labels)[number];
type Audit = "SEO" | "AEO" | "GEO";

export function DomainChecks({ host = "", children }: { host?: string; children?: ReactNode }) {
  const [tab, setTab] = useState<Tab>("DNS");
  const [name, setName] = useState(() => new URLSearchParams(location.search).get("domain") ?? host);
  const [source, setSource] = useState("");
  return <>
    <nav className="domain-tabs" aria-label="Domain tools">{labels.map((label) =>
      <button key={label} type="button" aria-pressed={tab === label} onClick={() => setTab(label)}>{label}</button>
    )}</nav>
    {tab === "DNS" && children ? children :
      tab === "SEO" || tab === "AEO" || tab === "GEO" ? <AuditPanel mode={tab} source={source} setSource={setSource} /> :
      <Resolve key={tab} name={name} setName={setName} tab={tab} />}
  </>;
}

type RecordType = Input<"domainLookup">["type"];
function Resolve({ tab, name, setName }: { tab: Tab; name: string; setName(name: string): void }) {
  const nameservers = tab === "Nameservers";
  const [type, setType] = useState<RecordType>(nameservers ? "NS" : "A");
  const [report, setReport] = useState<Output<"domainLookup">>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function check() {
    if (busy) return;
    setError("");
    setReport(undefined);
    setBusy(true);
    try {
      setReport(await call("domainLookup", { name, type }));
    } catch (problem) {
      setError(messageOf(problem));
    } finally {
      setBusy(false);
    }
  }
  return <div className="domain-tool card">
    <h2>{nameservers ? "Published nameservers" : tab === "DNS" ? "Public DNS lookup" : "Compare resolver answers"}</h2>
    <p>{nameservers ? "Enter the root domain and compare the results with your registrar’s delegation." :
      "Query Cloudflare and Google over HTTPS. Matching answers cover these two resolvers only. CDNs may return different addresses."}</p>
    <form onSubmit={(event) => { event.preventDefault(); void check(); }}>
      <TextField label="Domain" value={name} onChange={setName} placeholder="example.com" required />
      {!nameservers && <Field label="Record type">{(id) =>
        <select id={id} value={type} onChange={(event) => setType(event.target.value as RecordType)}>
          {["A", "AAAA", "NS", "CNAME", "MX", "TXT", "CAA"].map((kind) => <option key={kind}>{kind}</option>)}
        </select>}
      </Field>}
      <Button kind="solid" type="submit" busy={busy} disabled={!name.trim()}>Check {type}</Button>
    </form>
    {nameservers && <small>This sends the name to Cloudflare and Google over HTTPS.</small>}
    {error && <p role="alert" className="error">{error}</p>}
    {report && <div role="status">
      <h3>{report.name} · {report.type} · {report.consensus}</h3>
      <small>Checked <Ago time={report.at} /></small>
      <ul>{report.results.map(({ resolver, records, error }) =>
        <li key={resolver}><strong>{resolver}</strong><div>{records.length ?
          records.map(({ data, ttl }, i) => <div key={i}><code>{data}</code> <small>TTL {ttl}s</small></div>) :
          error || "No " + report.type + " record"}</div></li>
      )}</ul>
    </div>}
  </div>;
}

const titles = { SEO: "Search engine optimization", AEO: "Answer engine optimization", GEO: "Generative engine optimization" };
type Check = [string, boolean, string];

function inspect(source: string): Record<Audit, Check[]> {
  // A template keeps scripts, network resources and custom elements inert. Never mount the fragment.
  const template = document.createElement("template");
  template.innerHTML = source;
  const root = template.content;
  const all = (selector: string) => Array.from(root.querySelectorAll(selector));
  const hasText = (selector: string) => all(selector).some((node) => !!node.textContent?.trim());
  const meta = (key: string) => root.querySelector('meta[name="' + key + '" i]')?.getAttribute("content")?.trim();
  const headings = all("h1,h2,h3,h4").filter((node) => node.textContent?.trim().endsWith("?"));
  const missing = all("img:not([alt])").length;
  const schema = all('script[type="application/ld+json" i]').some((node) => {
    try {
      const data = JSON.parse(node.textContent || "");
      return [data].flat().some((item) => item?.["@type"] || item?.["@graph"]?.length);
    } catch { return false; }
  });
  return {
    SEO: [
      ["Title", hasText("title"), "Give this page a descriptive title."],
      ["Description", !!meta("description"), "Summarize the page in a meta description."],
      ["Main heading", all("h1").length === 1 && hasText("h1"), "Use one descriptive H1."],
      ["Canonical URL", !!root.querySelector('link[rel~="canonical" i]')?.getAttribute("href")?.trim(), "Specify the preferred URL for this page."],
      ["Image alternatives", !missing, "Review " + missing + " image(s) without alt attributes."],
      ["Robots meta", !/\b(noindex|none)\b/i.test(meta("robots") ?? ""), "Check whether exclusion from indexing is intentional."],
    ],
    AEO: [
      ["Questions", headings.length > 0, "Use a question heading for a common reader question."],
      ["Direct answers", headings.some((h) => h.nextElementSibling?.matches("p,ul,ol") && h.nextElementSibling.textContent?.trim()), "Answer a question directly after its heading."],
      ["Structure", hasText("ol li,ul li,table td,dl dd"), "Use a list, definitions or a table for structured information."],
      ["Structured data", schema, "Consider JSON-LD describing the visible content."],
    ],
    GEO: [
      ["Attribution", !!meta("author") || hasText('[rel~="author"],[itemprop="author"]'), "Identify the author."],
      ["Dates", !!root.querySelector("time[datetime],meta[property='article:modified_time'],meta[property='article:published_time']"), "Mark the publication or update date."],
      ["Sources", hasText("cite,article a[href^='https://'],main a[href^='https://']"), "Cite original sources where relevant."],
      ["Entities", schema, "Describe the content and its entities with JSON-LD."],
    ],
  };
}

function AuditPanel({ mode, source, setSource }: { mode: Audit; source: string; setSource(value: string): void }) {
  const report = useMemo(() => source.trim() ? inspect(source) : null, [source]);
  const rows = report?.[mode];
  return <div className="domain-tool card">
    <h2>{titles[mode]}</h2>
    <p>Paste a page’s HTML once to inspect all three views locally. These checks flag markup patterns. They cannot predict rankings or citations.</p>
    <Field label="Page HTML">{(id) => <textarea id={id} value={source} maxLength={500000} rows={5} spellCheck={false}
      placeholder="Paste HTML source here (up to 500,000 characters)" onChange={(e) => setSource(e.target.value)} />}</Field>
    {rows && <>
      <div className="section-head"><h3 role="status">{rows.filter(([, ok]) => ok).length} of {rows.length} checks passed</h3>
        <Button kind="quiet" onClick={() => setSource("")}>Clear HTML</Button></div>
      <ul>{rows.map(([title, ok, fix]) => <li key={title}>
        <strong><Lamp tone={ok ? "good" : "ask"} />{title}</strong><span>{ok ? "Passed" : fix}</span>
      </li>)}</ul>
    </>}
  </div>;
}
