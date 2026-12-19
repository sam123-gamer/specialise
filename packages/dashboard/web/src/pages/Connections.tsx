import { useState, type ReactNode } from "react";
import type { AgentInfo, ConnectorInfo, ProviderInfo, ServiceInfo } from "../../../shared/types.ts";
import { call } from "../api.ts";
import { Button, Choice, External, gigabytes, Lamp, Page, Switch, TextField, Waiting, type Tone } from "../parts.tsx";
import { attempt, messageOf, toast, useApp, useQuery } from "../state.ts";

export function Connections() {
  const { keysSaved } = useApp();
  return (
    <Page title="Connections" lead={`Everything your agents can use. Keys ${keysSaved ? "are saved in this Mac's keychain" : "last until you close SPECIALISE"}, and agents never see them.`}>
      <Providers />
      <Agents />
      <Shipping />
      <Connectors />
    </Page>
  );
}

/** One connection: a line that's always visible, and the details when it's open. */
function Row({ tone, name, status, children, action }: { tone: Tone; name: string; status: ReactNode; children?: ReactNode; action?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const verb = open ? "Close" : tone === "good" ? "Manage" : "Connect";
  return (
    <li className="connection">
      <div className="row">
        <Lamp tone={tone} /><b>{name}</b><span>{status}</span>
        <span className="actions">{action}{children && <Button kind="quiet" aria-expanded={open} aria-label={`${verb} ${name}`} onClick={() => setOpen(!open)}>{verb}</Button>}</span>
      </div>
      {open && <div className="detail">{children}</div>}
    </li>
  );
}

/** Runs a form's work and shows any problem beside it, where it can be fixed. */
function useForm() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (work: () => Promise<unknown>, done: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await work();
      toast(done);
      return true;
    } catch (problem) {
      setError(messageOf(problem));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { error: error && <p className="error" role="alert">{error}</p>, busy, submit };
}

// Models

type Filter = "suggested" | "free" | "all";
/** Good places to start: one on this computer, one without an account, then the strongest. */
const SUGGESTED = ["ollama", "kilo", "anthropic", "openrouter", "groq"];

function Providers() {
  const query = useQuery("providers", {}, "connections");
  const [filter, setFilter] = useState<Filter>("suggested");
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const all = query.data ?? [];
  const connected = all.filter((provider) => provider.connected);
  const word = search.trim().toLowerCase();
  const wanted = (provider: ProviderInfo) =>
    word !== "" ? provider.name.toLowerCase().includes(word)
    : filter === "suggested" ? SUGGESTED.includes(provider.id)
    : filter === "all" || provider.access !== "paid";
  const others = all.filter((provider) => !provider.connected && wanted(provider));
  if (filter === "suggested") others.sort((a, b) => SUGGESTED.indexOf(a.id) - SUGGESTED.indexOf(b.id));
  return (
    <section>
      <header className="section-head"><h2>Models</h2><Button onClick={() => setAdding(!adding)} aria-expanded={adding}>Add another address</Button></header>
      <p className="quiet-text">The SPECIALISE agent can use any of these. The terminal app shares the same connections.</p>
      {adding && <CustomProvider onDone={() => setAdding(false)} />}
      <Waiting {...query} loading={query.loading && !query.data} what="providers" />
      {connected.length > 0 && <ul className="rows">{connected.map((provider) => <Provider key={provider.id} provider={provider} />)}</ul>}
      <div className="filter">
        <Choice label="Show providers" value={filter} options={[["suggested", "Suggested"], ["free", "Free to start"], ["all", `All ${all.length}`]]} onChange={setFilter} />
        <input type="search" aria-label="Search providers" placeholder="Search providers" value={search} onChange={(event) => setSearch(event.target.value)} />
      </div>
      <ul className="rows">{others.map((provider) => <Provider key={provider.id} provider={provider} />)}</ul>
      {query.data && word !== "" && others.length === 0 && <p className="quiet-text">No provider has that name. If it offers an OpenAI-compatible address, add it yourself.</p>}
    </section>
  );
}

const ACCESS = { local: "On this computer", none: "Free, no account", free: "Free account", trial: "Trial credit", paid: "Paid" };

function Provider({ provider }: { provider: ProviderInfo }) {
  const { id, name, access, kind, connected, custom, note } = provider;
  const status = connected === "environment" ? "Connected through your terminal's settings" : connected ? "Connected" : custom ? note : ACCESS[access];
  return (
    <Row tone={connected ? "good" : "off"} name={name} status={status}>
      {note && <p className="quiet-text">{note}</p>}
      {kind === "ollama" ? <Ollama provider={provider} /> : <ProviderForm provider={provider} />}
      {connected && connected !== "environment" && <Button kind="danger" onClick={() => attempt(() => call("disconnectProvider", { id }), `Disconnected ${name}`)}>Disconnect</Button>}
    </Row>
  );
}

function ProviderForm({ provider: { id, name, docs, needsKey, settings, connected, custom, access } }: { provider: ProviderInfo }) {
  const [key, setKey] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const form = useForm();
  const submit = () => form.submit(async () => {
    const models = await call("connectProvider", { id, ...(key ? { key } : {}), ...(Object.keys(values).length > 0 ? { settings: values } : {}) });
    setKey("");
    return models;
  }, `${name} is connected`);
  return (
    <form className="inline-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      {settings.map((setting) => (
        <TextField key={setting} label={setting === "CLOUDFLARE_ACCOUNT_ID" ? "Account ID" : setting} value={values[setting] ?? ""} onChange={(value) => setValues({ ...values, [setting]: value })} />
      ))}
      {access !== "local" && (
        <TextField secret label={connected === "key" ? "New key" : needsKey ? "Key" : "Key, if you have one"} value={key} onChange={setKey}
          hint={custom ? undefined : <External href={docs}>Get a key from {name}</External>} />
      )}
      <Button type="submit" kind="solid" busy={form.busy} disabled={needsKey && key === "" && connected === null}>{connected ? "Check again" : "Connect"}</Button>
      {form.error}
    </form>
  );
}

function CustomProvider({ onDone }: { onDone(): void }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const form = useForm();
  return (
    <form className="inline-form boxed" onSubmit={(event) => { event.preventDefault(); void form.submit(() => call("addProvider", { name, url, key }), `${name} is connected`).then((ok) => { if (ok) onDone(); }); }}>
      <TextField label="Name" value={name} onChange={setName} autoFocus />
      <TextField label="Address" value={url} onChange={setUrl} placeholder="https://api.example.com/v1" hint="Any OpenAI-compatible address, up to and including the version" />
      <TextField label="Key, if it needs one" secret value={key} onChange={setKey} />
      <Button type="submit" kind="solid" busy={form.busy} disabled={!name.trim() || !url.trim()}>Connect</Button>
      {form.error}
    </form>
  );
}

function Ollama({ provider }: { provider: ProviderInfo }) {
  const { downloads } = useApp();
  const server = useQuery("ollama", {}, "connections");
  const models = useQuery(server.data?.running ? "models" : null, { id: provider.id }, "connections");
  const [name, setName] = useState("");
  const form = useForm();
  const have = new Set(models.data?.map(({ id }) => id));
  const get = (model: string) => attempt(() => call("download", { model }));
  const active = Object.values(downloads).filter(({ status, model }) => !(status === "done" && have.has(model)));
  if (!server.data) return <Waiting {...server} what="Ollama" />;
  return (
    <>
      {!provider.connected || !server.data.running ? (
        <div className="inline-form"><Button kind="solid" busy={form.busy} onClick={() => form.submit(() => call("connectProvider", { id: provider.id }), "Ollama is connected")}>{server.data.running ? "Connect" : "Start Ollama"}</Button>{form.error}</div>
      ) : null}
      {server.data.running && (
        <>
          {models.data && models.data.length > 0 && <p><b>Downloaded:</b> {models.data.map(({ id }) => id).join(", ")}</p>}
          {active.map(({ model, status, completed, total, error }) => (
            <div key={model} className="download">
              <span>{model}: {error ?? (status === "done" ? "Ready" : total > 0 ? `${gigabytes(completed)} of ${gigabytes(total)} GB` : status)}</span>
              {!error && status !== "done" && <><progress aria-label={`Downloading ${model}`} max={1} value={total > 0 ? completed / total : undefined} /><Button kind="quiet" onClick={() => call("cancelDownload", { model })}>Cancel</Button></>}
            </div>
          ))}
          <h3>Download a model</h3>
          <ul className="suggestions">
            {server.data.suggested.filter(({ id }) => !have.has(id)).map(({ id, gigabytes: size, memory, about }) => (
              <li key={id}><div><b>{id}</b><small>{about} {size} GB download, for {memory} GB of memory or more.</small></div><Button disabled={downloads[id] !== undefined && !downloads[id].error && downloads[id].status !== "done"} onClick={() => get(id)}>Download</Button></li>
            ))}
          </ul>
          <form className="inline-form" onSubmit={(event) => { event.preventDefault(); void get(name).then(() => setName("")); }}>
            <TextField label="Any other model" value={name} onChange={setName} placeholder="A name from ollama.com" />
            <Button type="submit" disabled={!name.trim()}>Download</Button>
          </form>
        </>
      )}
    </>
  );
}

// Agents

function Agents() {
  const query = useQuery("agents", {});
  return (
    <section>
      <header className="section-head"><h2>Agents</h2><Button onClick={query.reload} busy={query.loading && !!query.data}>Look again</Button></header>
      <p className="quiet-text">SPECIALISE finds the coding agents on this computer and runs them with your own sign-in.</p>
      <Waiting {...query} loading={query.loading && !query.data} what="agents" />
      <ul className="rows">
        <li className="connection"><div className="row"><Lamp tone="good" /><b>SPECIALISE</b><span>Built in. Pause, guide, stop and undo every step, including sub-agents.</span></div></li>
        {query.data?.map((agent) => <Agent key={agent.id} agent={agent} />)}
      </ul>
    </section>
  );
}

function Agent({ agent: { id, name, installed, version, signedIn, help, docs, abilities } }: { agent: AgentInfo }) {
  const ready = installed && signedIn !== false;
  const status = !installed ? "Not installed" : signedIn === false ? "Installed, but not signed in" : `Ready${version ? `, version ${version}` : ""}`;
  return (
    <Row tone={ready ? "good" : installed ? "ask" : "off"} name={name} status={status}>
      <p className="quiet-text">You can start it, answer its questions and stop it. {abilities.steer ? "You can guide it while it works." : "Guidance has to wait until it stops."} Use Git to undo its changes.</p>
      {id === "claude-code" && <p className="quiet-text">Claude Code's own settings also apply. Anything you've allowed there runs without asking here.</p>}
      {!ready && help && <><p>{installed ? "Sign in by running this in a terminal:" : "Install it by running this in a terminal:"}</p><pre className="command">{help}</pre></>}
      <p><External href={docs}>Read its documentation</External></p>
    </Row>
  );
}

// Vercel and Cloudflare

const SERVICES = {
  vercel: {
    name: "Vercel", about: "Deploy projects, promote and roll back, and manage domains and variables.", link: "https://vercel.com/account/tokens",
    hint: "Create a token and choose the team it should reach.",
  },
  cloudflare: {
    name: "Cloudflare", about: "Edit DNS records as a draft you review first.", link: "https://dash.cloudflare.com/profile/api-tokens",
    hint: "Use the Edit zone DNS template and pick your domains. Add Workers Scripts and Pages with Read to see those too.",
  },
};

function Shipping() {
  const query = useQuery("services", {}, "connections");
  return (
    <section>
      <h2>Shipping</h2>
      <p className="quiet-text">Agents ask before each deploy, and can only draft DNS changes. Applying a draft is always up to you.</p>
      <Waiting {...query} loading={query.loading && !query.data} what="services" />
      <ul className="rows">{query.data?.map((service) => <Service key={service.id} service={service} />)}</ul>
    </section>
  );
}

function Service({ service: { id, connected, account, problem } }: { service: ServiceInfo }) {
  const { name, about, link, hint } = SERVICES[id];
  const [token, setToken] = useState("");
  const form = useForm();
  return (
    <Row tone={problem ? "bad" : connected ? "good" : "off"} name={name} status={problem ?? (connected ? `Connected${account ? ` to ${account}` : ""}` : about)}>
      <form className="inline-form" onSubmit={(event) => { event.preventDefault(); void form.submit(() => call("connectService", { id, token }), `${name} is connected`).then((ok) => { if (ok) setToken(""); }); }}>
        <TextField secret label={connected ? "New token" : "Token"} value={token} onChange={setToken} hint={<>{hint} <External href={link}>Open {name}'s token page</External></>} />
        <Button type="submit" kind="solid" busy={form.busy} disabled={!token.trim()}>Connect</Button>
        {form.error}
      </form>
      {connected && <Button kind="danger" onClick={() => attempt(() => call("disconnectService", { id }), `Disconnected ${name}`)}>Disconnect</Button>}
    </Row>
  );
}

// Connectors

type Preset = { name: string; url: string; about: string; token?: string };
const PRESETS: Preset[] = [
  { name: "GitHub", url: "https://api.githubcopilot.com/mcp/", about: "Issues, pull requests and code", token: "https://github.com/settings/personal-access-tokens" },
  { name: "Linear", url: "https://mcp.linear.app/mcp", about: "Issues and projects" },
  { name: "Notion", url: "https://mcp.notion.com/mcp", about: "Pages and databases" },
  { name: "Sentry", url: "https://mcp.sentry.dev/mcp", about: "Errors and traces" },
  { name: "Supabase", url: "https://mcp.supabase.com/mcp", about: "Databases and auth" },
  { name: "Neon", url: "https://mcp.neon.tech/mcp", about: "Postgres databases" },
  { name: "Stripe", url: "https://mcp.stripe.com", about: "Payments and customers" },
  { name: "Atlassian", url: "https://mcp.atlassian.com/v1/mcp", about: "Jira and Confluence" },
  { name: "Resend", url: "https://mcp.resend.com/mcp", about: "Email" },
  { name: "Context7", url: "https://mcp.context7.com/mcp", about: "Current library documentation, no account" },
  { name: "DeepWiki", url: "https://mcp.deepwiki.com/mcp", about: "Explains public repositories, no account" },
  { name: "Cloudflare docs", url: "https://docs.mcp.cloudflare.com/mcp", about: "Search Cloudflare's documentation, no account" },
  { name: "Hugging Face", url: "https://huggingface.co/mcp", about: "Models, datasets and papers, no account" },
];

function Connectors() {
  const query = useQuery("connectors", {}, "connectors");
  const [adding, setAdding] = useState(false);
  const addresses = new Set(query.data?.map(({ address }) => address));
  return (
    <section>
      <header className="section-head"><h2>Connectors</h2><Button onClick={() => setAdding(!adding)} aria-expanded={adding}>Add your own</Button></header>
      <p className="quiet-text">Tools for the SPECIALISE agent and Claude Code, connected once. Each use asks first unless your rules allow it. New chats pick up changes.</p>
      {adding && <OwnConnector onDone={() => setAdding(false)} />}
      <Waiting {...query} loading={query.loading && !query.data} what="connectors" />
      {query.data && query.data.length > 0 && <ul className="rows">{query.data.map((connector) => <Connector key={connector.id} connector={connector} />)}</ul>}
      {query.data && <ul className="presets">{PRESETS.filter(({ url }) => !addresses.has(url)).map((preset) => <PresetRow key={preset.name} preset={preset} />)}</ul>}
    </section>
  );
}

function PresetRow({ preset: { name, url, about, token: page } }: { preset: Preset }) {
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState("");
  const add = () => attempt(() => call("addConnector", { kind: "http", name, url, ...(token ? { token } : {}) }));
  return (
    <li>
      <div><b>{name}</b><small>{about}</small></div>
      {page ? <Button aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Close" : "Add"}</Button> : <Button aria-label={`Add ${name}`} onClick={add}>Add</Button>}
      {open && page && (
        <form className="inline-form" onSubmit={(event) => { event.preventDefault(); void add(); }}>
          <TextField secret label="Access token" value={token} onChange={setToken} hint={<External href={page}>Create one at {name}, limited to what agents need</External>} />
          <Button type="submit" kind="solid" disabled={!token.trim()}>Connect</Button>
        </form>
      )}
    </li>
  );
}

const STATES: Record<ConnectorInfo["state"], [Tone, string]> = {
  off: ["off", "Off"], connecting: ["work", "Connecting"], ready: ["good", "Connected"], "sign-in": ["ask", "Needs you to sign in"], failed: ["bad", "Not working"],
};

function Connector({ connector: { id, name, state, problem, signInUrl, tools, address } }: { connector: ConnectorInfo }) {
  const [tone, text] = STATES[state];
  const active = tools.filter(({ on }) => on).length;
  return (
    <li className="connection">
      <div className="row">
        <Lamp tone={tone} /><b>{name}</b><span>{problem ?? (state === "ready" ? `${active} of ${tools.length} tools on` : text)}</span>
        <span className="actions">
          {signInUrl && <a className="button solid" href={signInUrl} target="_blank" rel="noopener noreferrer">Sign in</a>}
          {state === "failed" && <Button onClick={() => attempt(() => call("reconnect", { id }))}>Try again</Button>}
          <Switch label={`${name} on`} on={state !== "off"} onChange={(on) => void attempt(() => call("turnConnector", { id, on }))} />
        </span>
      </div>
      <details className="detail">
        <summary>Details</summary>
        <p className="quiet-text address">{address}</p>
        {tools.length > 0 && <ul className="tools">{tools.map((tool) => (
          <li key={tool.name}><Switch label={tool.name} on={tool.on} onChange={(on) => void attempt(() => call("turnTool", { id, tool: tool.name, on }))} /><div><b>{tool.name}</b><small>{tool.description}</small></div></li>
        ))}</ul>}
        <Button kind="danger" onClick={() => attempt(() => call("removeConnector", { id }), `Removed ${name}`)}>Remove {name}</Button>
      </details>
    </li>
  );
}

/** Splits a command the way a shell would for plain quoting. Nothing is expanded. */
const words = (line: string) => [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(([, a, b, c]) => a ?? b ?? c ?? "");

function OwnConnector({ onDone }: { onDone(): void }) {
  const [kind, setKind] = useState<"http" | "command">("http");
  const [name, setName] = useState("");
  const [where, setWhere] = useState("");
  const [secret, setSecret] = useState("");
  const form = useForm();
  const submit = () => form.submit(async () => {
    if (kind === "http") return call("addConnector", { kind, name, url: where, ...(secret ? { token: secret } : {}) });
    const [command = "", ...args] = words(where);
    const env = Object.fromEntries(secret.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
      const at = line.indexOf("=");
      if (at < 1) throw new Error("Write each setting as NAME=value, one to a line.");
      return [line.slice(0, at), line.slice(at + 1)];
    }));
    return call("addConnector", { kind, name, command, args, ...(Object.keys(env).length > 0 ? { env } : {}) });
  }, `Added ${name}`).then((ok) => { if (ok) onDone(); });
  return (
    <form className="inline-form boxed" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <Choice label="Kind" value={kind} options={[["http", "Web address"], ["command", "Command"]]} onChange={(next) => { setKind(next); setWhere(""); setSecret(""); }} />
      <TextField label="Name" value={name} onChange={setName} autoFocus />
      {kind === "http" ? (
        <>
          <TextField label="Address" value={where} onChange={setWhere} placeholder="https://example.com/mcp" />
          <TextField label="Access token" secret value={secret} onChange={setSecret} hint="Leave empty to sign in on its website instead" />
        </>
      ) : (
        <>
          <TextField label="Command" value={where} onChange={setWhere} placeholder="npx -y @playwright/mcp" hint="Runs on this computer with your access to files. Only add ones you trust." />
          <div className="field"><label htmlFor="env">Settings and keys</label><textarea id="env" rows={2} value={secret} placeholder="API_KEY=value" spellCheck={false} onChange={(event) => setSecret(event.target.value)} /></div>
        </>
      )}
      <Button type="submit" kind="solid" busy={form.busy} disabled={!name.trim() || !where.trim()}>Add connector</Button>
      {form.error}
    </form>
  );
}
