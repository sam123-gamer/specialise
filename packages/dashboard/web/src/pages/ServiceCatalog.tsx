import { useDeferredValue, useState } from "react";
import { call } from "../api.ts";
import { Button, Link, Waiting } from "../parts.tsx";
import { attempt, go, useQuery } from "../state.ts";
import type { ListedService, ServiceKind } from "../../../shared/service-catalog.ts";

const options = {
  hosting: ["Projects", "Deployments", "Domains", "Environment", "Logs", "Health"],
  registrar: ["DNS", "Nameservers", "Propagation", "SEO", "AEO", "GEO"],
};

export function ServiceCatalog({ kind }: { kind: ServiceKind }) {
  const catalog = useQuery("serviceCatalog", {});
  const saved = useQuery("linkedServices", {});
  const [filter, search] = useState("");
  const [chosen, choose] = useState<ListedService | null>(null);
  const [name, setName] = useState("");
  const [website, setWebsite] = useState("");
  const [resource, setResource] = useState("");
  const [notes, setNotes] = useState("");
  const [removing, confirm] = useState("");
  const query = useDeferredValue(filter.toLowerCase());
  const entries = (kind === "hosting" ? catalog.data?.hosting : catalog.data?.registrars) ?? [];
  const visible = entries.filter(item => item.name.toLowerCase().includes(query)).slice(0, 50);
  const linked = saved.data?.filter(item => item.kind === kind) ?? [];
  const chooseOne = (item: ListedService) => { choose(item); setName(item.name); setWebsite(item.website); };
  const custom = () => { choose({ kind, name: "Custom", website: "", connection: "manual" }); setName(""); setWebsite(""); };
  const save = async () => {
    if (await attempt(() => call("linkService", { kind, name, website, resource, notes }), "Service added")) {
      choose(null); setResource(""); setNotes(""); await saved.reload();
    }
  };
  return <section className="memo">
    <h2>{kind === "hosting" ? "Add a hosting service" : "Add a domain registrar"}</h2>
    <p>Connect an account here to organise its projects or domains. Public checks work for any domain. Direct deployment and record editing need a supported provider connection or a connector.</p>
    {linked.map(item => <article className="card memo" key={item.id}>
      <div className="memo-line"><strong>{item.name}</strong><small>{item.resource}</small>
        <a className="button" href={item.website} target="_blank" rel="noopener noreferrer">Open provider</a></div>
      <p>{item.notes}</p>
      <div className="memo-line">{options[kind].map(label =>
        <button className="button quiet" type="button" key={label} onClick={() => {
          if (kind === "registrar") go("/domains?domain=" + encodeURIComponent(item.resource));
          else if (label === "Domains") go("/domains");
          else go("/?task=" + encodeURIComponent("Review " + label.toLowerCase() + " for " + item.name + " " + item.resource + ". " + item.notes));
        }}>{label}</button>)}</div>
      <div className="memo-line">
        <Button onClick={() => go("/?task=" + encodeURIComponent("Configure " + item.name + " for " + item.resource + " in Specialise. Use the available connector or official API documentation. Ask before any external change. " + item.notes))}>Configure with agent</Button>
        <Link to="/connections">Add provider connector</Link>
        {removing === item.id ? <><Button kind="danger" onClick={async () => { await attempt(() => call("unlinkService",{id:item.id}),"Removed service"); confirm(""); await saved.reload(); }}>Confirm remove</Button><Button onClick={() => confirm("")}>Cancel</Button></> :
          <Button kind="quiet" onClick={() => confirm(item.id)}>Remove</Button>}
      </div>
    </article>)}
    <Waiting {...catalog} what="service catalog" />
    <Waiting {...saved} what="linked services" />
    <div className="memo-line"><input type="search" aria-label={"Find " + kind} placeholder={"Search 50 " + (kind === "hosting" ? "hosts" : "registrars")} value={filter} onChange={event => search(event.target.value)} />
      <Button onClick={custom}>Add any service</Button></div>
    <div className="catalog-list">{visible.map(item => <Button key={item.name} onClick={() => chooseOne(item)}>{item.name}</Button>)}</div>
    {chosen && <div className="card memo">
      <h3>{chosen.name === "Custom" ? "Custom service" : "Add " + chosen.name}</h3>
      <label>Name <input maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
      <label>Provider website <input type="url" value={website} onChange={event => setWebsite(event.target.value)} placeholder="https://example.com" /></label>
      <label>{kind === "registrar" ? "Domain" : "Project or site"} <input value={resource} maxLength={253} onChange={event => setResource(event.target.value)} placeholder={kind === "registrar" ? "example.com" : "My project"} /></label>
      <label>Setup notes for the agent <textarea value={notes} maxLength={1000} onChange={event => setNotes(event.target.value)} placeholder="Account, project, workflow or approved connector. Do not include keys." /></label>
      <div className="memo-line"><Button kind="solid" disabled={!name.trim() || !website.startsWith("https://") || kind === "registrar" && !resource.trim()} onClick={save}>Add to Specialise</Button><Button onClick={() => choose(null)}>Cancel</Button></div>
      <p className="quiet-text">{chosen.connection === "native" ? "Native connection available in Connections." : chosen.connection === "connector" ? "Use an official API or MCP connector for account controls." : "The provider's website and public checks are available. Account controls depend on a provider connector."}</p>
    </div>}
  </section>;
}
