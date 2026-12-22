import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { SignIn } from "../../../shared/signins.ts";
import type { AgentInfo, ConnectorInfo, ProviderInfo, ServiceInfo } from "../../../shared/types.ts";
import { call, Refused } from "../api.ts";
import { Icon } from "../icons.tsx";
import { OptimisticSwitch } from "../features/OptimisticSwitch.tsx";
import { Button, Choice, Dialog, External, gigabytes, Lamp, Page, TextField, useConfirm, Waiting, type Tone } from "../parts.tsx";
import { attempt, messageOf, openLater, toast, useApp, useQuery } from "../state.ts";

/** An answer from the service, with a way to ask again. */
interface Asked<T> { data?: T[]; error?: string; loading: boolean; reload(): Promise<void> }

export function Connections() {
  const { keysSaved } = useApp();
  const providers = useQuery("providers", {}, "connections");
  const agents = useQuery("agents", {});
  const services = useQuery("services", {}, "connections");
  const connectors = useQuery("connectors", {}, "connectors");
  const signins = useQuery("signIns", {}, "signins");
  return (
    <Page title="Connections" lead={<Summary providers={providers} agents={agents} services={services} connectors={connectors} />}>
      <p className="keys-note"><Icon name="shield" />Keys {keysSaved ? "are saved in this Mac's keychain" : "last until you close SPECIALISE"}, and agents never see them.</p>
      <Jump />
      <SignIns query={signins} />
      <Providers query={providers} />
      <Agents query={agents} />
      <Shipping query={services} />
      <Connectors query={connectors} />
    </Page>
  );
}

const agentReady = ({ id, installed, signedIn }: AgentInfo) => installed && (id === "claude-code" ? signedIn === true : signedIn !== false);
const list = new Intl.ListFormat("en-GB");

/** What's connected, in one line. Anything that couldn't be checked is left out, as its own section says why. */
function Summary({ providers, agents, services, connectors }: { providers: Asked<ProviderInfo>; agents: Asked<AgentInfo>; services: Asked<ServiceInfo>; connectors: Asked<ConnectorInfo> }) {
  if ([providers, agents, services, connectors].some(({ data, loading }) => !data && loading)) return "Checking what's connected";
  const counts: [number, string][] = [
    [providers.data?.filter(({ connected }) => connected).length ?? 0, "model provider"],
    [1 + (agents.data?.filter(agentReady).length ?? 0), "agent"], // SPECIALISE itself is always there.
    [services.data?.filter(({ connected, problem }) => connected && !problem).length ?? 0, "shipping service"],
    [connectors.data?.filter(({ state }) => state === "ready").length ?? 0, "connector"],
  ];
  const ready = counts.filter(([count]) => count > 0).map(([count, name]) => `${count} ${name}${count === 1 ? "" : "s"}`);
  const waiting = (services.data?.filter(({ problem }) => problem).length ?? 0) + (connectors.data?.filter(({ state }) => state === "sign-in" || state === "failed").length ?? 0);
  return `You have ${list.format(ready)} ready to use.${waiting > 0 ? ` ${waiting} ${waiting === 1 ? "needs" : "need"} your attention.` : ""}`;
}

const SECTIONS = [["signins", "Sign-ins"], ["models", "Models"], ["agents", "Agents"], ["shipping", "Shipping"], ["connectors", "Connectors"]] as const;

/** Stays at the top while the page scrolls, shows which section is on screen, and jumps to the others. */
function Jump() {
  const nav = useRef<HTMLElement>(null);
  const [current, setCurrent] = useState<string>("signins");
  useEffect(() => {
    const scroller = nav.current?.closest("main");
    if (!scroller) return;
    const look = () => {
      const line = scroller.getBoundingClientRect().top + 84; // where a jump lands a section (scroll-margin-top)
      const passed = SECTIONS.filter(([id]) => (document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) <= line + 1);
      const atEnd = scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      setCurrent((atEnd ? SECTIONS.at(-1) : passed.at(-1))?.[0] ?? "signins");
    };
    look();
    scroller.addEventListener("scroll", look, { passive: true });
    return () => scroller.removeEventListener("scroll", look);
  }, []);
  const jump = (event: MouseEvent, id: string) => {
    event.preventDefault();
    const section = document.getElementById(id);
    section?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    section?.focus({ preventScroll: true });
  };
  return (
    <nav ref={nav} className="jump" aria-label="On this page">
      {SECTIONS.map(([id, name]) => <a key={id} href={`#${id}`} aria-current={current === id ? "true" : undefined} onClick={(event) => jump(event, id)}>{name}</a>)}
    </nav>
  );
}

function Section({ id, title, about, action, children }: { id: (typeof SECTIONS)[number][0]; title: string; about: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="connect-section" tabIndex={-1} aria-labelledby={`${id}-title`}>
      <header><div><h2 id={`${id}-title`}>{title}</h2><p>{about}</p></div>{action}</header>
      {children}
    </section>
  );
}

/** One service: what it is, how it's doing in words, and what to press. Longer work opens over the page, so the grid never moves. */
function ServiceCard({ name, about, tone, state, corner, children }: { name: string; about: string; tone: Tone; state: ReactNode; corner?: ReactNode; children?: ReactNode }) {
  return (
    <li className="card service">
      <div className="service-top">
        <span className="tile" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
        <div><h3>{name}</h3><p>{about}</p></div>
        {corner}
      </div>
      <div className="service-foot"><p className={tone === "bad" ? "state bad" : "state"}><Lamp tone={tone} /><span>{state}</span></p>{children && <span className="actions">{children}</span>}</div>
    </li>
  );
}

/** A button and the dialog it opens. Closing puts the keyboard back on the button. */
function Opens({ verb, name, title = name, solid, wide, children }: { verb: string; name: string; title?: string; solid?: boolean; wide?: boolean; children(close: () => void): ReactNode }) {
  const [open, setOpen] = useState(false);
  const home = useRef<HTMLSpanElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) home.current?.querySelector("button")?.focus();
    wasOpen.current = open;
  }, [open]);
  const close = () => setOpen(false);
  return (
    <span ref={home} className="opens">
      <Button kind={solid ? "solid" : "plain"} aria-haspopup="dialog" aria-label={name ? `${verb} ${name}` : undefined} onClick={() => setOpen(true)}>{verb}</Button>
      {open && <Dialog title={title} onClose={close} {...(wide ? { wide } : {})}><div className="sheet">{children(close)}</div></Dialog>}
    </span>
  );
}

/**
 * Runs a form's work and shows any problem beside it, where it can be fixed. An address inside the
 * user's own network comes back as `local_address`, which asks first and then repeats the work with `true`.
 */
function useForm() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState<(() => Promise<boolean>) | null>(null);
  const submit = async (work: (allowLocal: boolean) => Promise<unknown>, done?: string, after?: () => void, allowLocal = false): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setAgain(null);
    try {
      await work(allowLocal);
      if (done) toast(done);
      after?.();
      return true;
    } catch (problem) {
      if (problem instanceof Refused && problem.code === "local_address") setAgain(() => () => submit(work, done, after, true));
      else setError(messageOf(problem));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const confirm = again && (
    <div className="local-confirm" role="alert">
      <p>This address is on your own network or this Mac. Only connect if you trust it.</p>
      <div className="actions">
        <Button kind="solid" busy={busy} onClick={() => again()}>Connect anyway</Button>
        <Button kind="quiet" onClick={() => setAgain(null)}>Cancel</Button>
      </div>
    </div>
  );
  return { error: <>{error && <p className="error" role="alert">{error}</p>}{confirm}</>, confirm, problem: error, busy, submit };
}

// Models

type Filter = "suggested" | "free" | "all";
/** Good places to start: one on this computer, one without an account, then the strongest. */
const SUGGESTED = ["ollama", "kilo", "anthropic", "openrouter", "groq"];

/** How many to list before asking. Nearly a hundred at once would bury the rest of the page. */
const FEW = 12;

function Providers({ query }: { query: Asked<ProviderInfo> }) {
  const [filter, setFilter] = useState<Filter>("suggested");
  const [search, setSearch] = useState("");
  const [everything, setEverything] = useState(false);
  const all = query.data ?? [];
  const connected = all.filter((provider) => provider.connected);
  const word = search.trim().toLowerCase();
  const wanted = (provider: ProviderInfo) =>
    word !== "" ? provider.name.toLowerCase().includes(word)
    : filter === "suggested" ? SUGGESTED.includes(provider.id)
    : filter === "all" || provider.access !== "paid";
  const others = all.filter((provider) => !provider.connected && wanted(provider));
  if (filter === "suggested") others.sort((a, b) => SUGGESTED.indexOf(a.id) - SUGGESTED.indexOf(b.id));
  const shown = everything ? others : others.slice(0, FEW);
  return (
    <Section id="models" title="Models" about="The SPECIALISE agent can use any of these. The terminal app shares the same connections."
      action={<Opens verb="Add another address" name="" title="Add another address">{(close) => <CustomProvider onDone={close} />}</Opens>}>
      <Waiting {...query} loading={query.loading && !query.data} what="providers" />
      {connected.length > 0 && <ul className="rows">{connected.map((provider) => <Provider key={provider.id} provider={provider} />)}</ul>}
      {query.data && (
        <>
          <div className="filter">
            <Choice label="Show providers" value={filter} options={[["suggested", "Suggested"], ["free", "Free to start"], ["all", `All ${all.length}`]]} onChange={(next) => { setFilter(next); setEverything(false); }} />
            <input type="search" aria-label="Search providers" placeholder="Search providers" value={search} onChange={(event) => setSearch(event.target.value)} />
          </div>
          {shown.length > 0 && <ul className="rows">{shown.map((provider) => <Provider key={provider.id} provider={provider} />)}</ul>}
          {shown.length < others.length && <p className="more"><Button onClick={() => setEverything(true)}>Show {others.length - shown.length} more</Button></p>}
          {word !== "" && others.length === 0 && <p className="quiet-text">{connected.some(wanted) ? "That one is already connected." : "No provider has that name. If it offers an OpenAI-compatible address, add it yourself."}</p>}
        </>
      )}
    </Section>
  );
}

const ACCESS = { local: "On this computer", none: "Free, no account", free: "Free account", trial: "Trial credit", paid: "Paid" };

function Provider({ provider }: { provider: ProviderInfo }) {
  const { id, name, access, kind, connected, custom, note } = provider;
  const [open, setOpen] = useState(false);
  const status = connected === "environment" ? "Connected through your terminal's settings" : connected ? "Connected" : custom ? note : ACCESS[access];
  const verb = open ? "Close" : connected ? "Manage" : "Connect";
  const { ask, dialog } = useConfirm();
  const disconnect = () => ask({
    title: `Disconnect ${name}?`, verb: "Disconnect",
    body: access === "local" ? `SPECIALISE stops using ${name}. Downloaded models stay on this computer.`
      : `SPECIALISE deletes the key it saved for ${name}${custom ? " and removes this address from your list" : ""}. To use it again, you'll have to connect it again.`,
    run: () => attempt(() => call("disconnectProvider", { id }), `Disconnected ${name}`),
  });
  return (
    <li className="connection">
      <div className="row">
        <Lamp tone={connected ? "good" : "off"} /><b>{name}</b><span>{status}</span>
        <span className="actions"><Button kind="quiet" aria-expanded={open} aria-label={`${verb} ${name}`} onClick={() => setOpen(!open)}>{verb}</Button></span>
      </div>
      {open && (
        <div className="detail">
          {note && <p className="quiet-text">{note}</p>}
          {kind === "ollama" ? <Ollama provider={provider} /> : <ProviderForm provider={provider} />}
          {connected && connected !== "environment" && <Button kind="danger" onClick={disconnect}>Disconnect</Button>}
          {dialog}
        </div>
      )}
    </li>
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
    <form className="sheet-form" onSubmit={(event) => { event.preventDefault(); void form.submit((allowLocal) => call("addProvider", { name, url, key, ...(allowLocal ? { allowLocal } : {}) }), `${name} is connected`, onDone); }}>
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
  const fetching = useForm();
  const have = new Set(models.data?.map(({ id }) => id));
  const get = (model: string) => fetching.submit(() => call("download", { model }));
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
              <span className={error ? "bad" : undefined}><b>{model}</b> {error ?? (status === "done" ? "Ready" : total > 0 ? `${gigabytes(completed)} of ${gigabytes(total)} GB` : status)}</span>
              {!error && status !== "done" && <><progress aria-label={`Downloading ${model}`} max={1} value={total > 0 ? completed / total : undefined} /><Button kind="quiet" onClick={() => call("cancelDownload", { model })}>Cancel</Button></>}
            </div>
          ))}
          <h3>Download a model</h3>
          <ul className="suggestions">
            {server.data.suggested.filter(({ id }) => !have.has(id)).map(({ id, gigabytes: size, memory, about }) => (
              <li key={id}><div><b>{id}</b><small>{about} {size} GB download, for {memory} GB of memory or more.</small></div><Button disabled={downloads[id] !== undefined && !downloads[id].error && downloads[id].status !== "done"} aria-label={`Download ${id}`} onClick={() => get(id)}>Download</Button></li>
            ))}
          </ul>
          <form className="inline-form" onSubmit={(event) => { event.preventDefault(); void get(name).then((ok) => { if (ok) setName(""); }); }}>
            <TextField label="Any other model" value={name} onChange={setName} placeholder="A name from ollama.com" />
            <Button type="submit" disabled={!name.trim()}>Download</Button>
            {fetching.error}
          </form>
        </>
      )}
    </>
  );
}

// Sign-ins

function SignIns({ query }: { query: Asked<SignIn> }) {
  return (
    <Section id="signins" title="Sign-ins" about="Use the agents and models you already pay for. Each one signs in the way its own company intends, and SPECIALISE never reads or copies the sign-in."
      action={<Button onClick={query.reload} busy={query.loading && !!query.data}>Check again</Button>}>
      <Waiting {...query} loading={query.loading && !query.data} what="sign-ins" />
      <ul className="services signins">
        {query.data?.map((one) => <SignInCard key={one.id} one={one} />)}
      </ul>
    </Section>
  );
}

function SignInCard({ one }: { one: SignIn }) {
  const { id, name, kind, how, installed, signedIn, account, billing, command, help, docs } = one;
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const { ask, dialog } = useConfirm();
  const signOut = () => ask({
    title: `Sign out of ${name}?`, verb: "Sign out",
    body: how === "oauth" ? `SPECIALISE forgets the key it saved for ${name}. To use it again, you'll have to sign in again.`
      : `This runs ${name}'s own sign-out on this computer, so you're signed out in your terminal and other apps that share that sign-in too.`,
    run: () => attempt(() => call("signOutOf", { id }), `Signed out of ${name}.`),
  });
  const tone: Tone = signedIn ? "good" : installed ? "ask" : "off";
  const state = how === "none" ? "Nothing to sign in to" : !installed ? "Not installed" : signedIn ? `Signed in${account ? ` as ${account}` : ""}` : "Not signed in";
  const start = async () => {
    setBusy(true);
    setUrl(null);
    const tab = how === "oauth" ? openLater() : null; // Before the await, or the browser blocks it.
    const worked = await attempt(async () => {
      const result = await call("startSignIn", { id });
      if ("url" in result) {
        setUrl(result.url);
        tab?.show(result.url);
      } else tab?.close();
    });
    if (!worked) tab?.close();
    setBusy(false);
    if (worked) toast(how === "oauth" ? `Finish signing in to ${name} in your browser.` : `Started. Finish signing in to ${name} in the window that opened.`);
  };
  return (
    <li className="card service signin">
      <div className="service-top">
        <span className="tile" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
        <div><h3>{name}</h3><p>{kind === "agent" ? "Agent" : "Models"} · {how === "cli" ? "its own program signs you in" : how === "oauth" ? "browser sign-in" : how === "token" ? "pasted key" : "no account"}</p></div>
      </div>
      <p className="pays"><b>Who pays</b> {billing}</p>
      {command && <pre className="command" aria-label={`Command for ${name}`}>{command}</pre>}
      <p className="quiet-text">{help}</p>
      {url && !signedIn && <p className="quiet-text"><External href={url}>Open the {name} sign-in page</External></p>}
      {dialog}
      <div className="service-foot">
        <p className="state" role="status"><Lamp tone={tone} /><span>{state}</span></p>
        <span className="actions">
          <External href={docs}>Docs</External>
          {how !== "none" && installed && !signedIn && <Button kind="solid" busy={busy} onClick={start}>Sign in<span className="unseen"> to {name}</span></Button>}
          {how !== "none" && installed && signedIn && <Button kind="plain" onClick={signOut}>Sign out<span className="unseen"> of {name}</span></Button>}
        </span>
      </div>
    </li>
  );
}

// Agents

function Agents({ query }: { query: Asked<AgentInfo> }) {
  const rank = (agent: AgentInfo) => (agentReady(agent) ? 0 : agent.installed ? 1 : 2);
  return (
    <Section id="agents" title="Agents" about="SPECIALISE finds the coding agents on this computer and runs them with your own sign-in."
      action={<Button onClick={query.reload} busy={query.loading && !!query.data}>Look again</Button>}>
      <Waiting {...query} loading={query.loading && !query.data} what="agents" />
      <ul className="services">
        <ServiceCard name="SPECIALISE" about="Pause, guide, stop and undo every step, including sub-agents." tone="good" state="Built in" />
        {query.data?.toSorted((a, b) => rank(a) - rank(b)).map((agent) => <Agent key={agent.id} agent={agent} />)}
      </ul>
    </Section>
  );
}

function Agent({ agent }: { agent: AgentInfo }) {
  const { id, name, installed, version, signedIn, help, docs, abilities } = agent;
  const ready = agentReady(agent);
  const status = !installed ? "Not installed" : id === "claude-code" && signedIn === undefined ? "Installed · check sign-in" : signedIn === false ? "Installed, but not signed in" : `Ready${version ? `, version ${version}` : ""}`;
  return (
    <ServiceCard name={name} about={abilities.steer ? "You can guide it while it works." : "Takes guidance once it stops."} tone={ready ? "good" : installed ? "ask" : "off"} state={status}>
      <Opens verb={ready ? "Details" : installed ? "Sign in" : "Set up"} name={name} solid={installed && !ready}>
        {() => (
          <>
            <p className="state"><Lamp tone={ready ? "good" : installed ? "ask" : "off"} />{status}</p>
            {agent.executable && <p className="quiet-text address">{agent.executable} · {version}</p>}
            {!ready && help && <div><p>{installed ? "Sign in by running this in a terminal:" : "Install it by running this in a terminal:"}</p><pre className="command">{help}</pre></div>}
            <p className="quiet-text">You can start it, answer its questions and stop it. {abilities.steer ? "You can guide it while it works." : "Guidance has to wait until it stops."} Use Git to undo its changes.</p>
            {id === "claude-code" && <p className="quiet-text">Claude Code's own settings also apply. Anything you've allowed there runs without asking here.</p>}
            <p><External href={docs}>Read its documentation</External></p>
          </>
        )}
      </Opens>
    </ServiceCard>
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

function Shipping({ query }: { query: Asked<ServiceInfo> }) {
  return (
    <Section id="shipping" title="Shipping" about="Agents ask before each deploy, and can only draft DNS changes. Applying a draft is always up to you.">
      <Waiting {...query} loading={query.loading && !query.data} what="services" />
      {query.data && <ul className="services">{query.data.map((service) => <Service key={service.id} service={service} />)}</ul>}
    </Section>
  );
}

function Service({ service: { id, connected, account, problem } }: { service: ServiceInfo }) {
  const { name, about, link, hint } = SERVICES[id];
  const [token, setToken] = useState("");
  const form = useForm();
  const { ask, dialog } = useConfirm();
  const disconnect = (close: () => void) => ask({
    title: `Disconnect ${name}?`, verb: `Disconnect ${name}`,
    body: `SPECIALISE deletes the ${name} token it saved, and can't use your account until you paste a token again. Nothing at ${name} changes, and the token stays valid there until you revoke it.`,
    run: () => form.submit(() => call("disconnectService", { id }), `Disconnected ${name}`).then((ok) => { if (ok) close(); }),
  });
  return (
    <ServiceCard name={name} about={about} tone={problem ? "bad" : connected ? "good" : "off"} state={problem ?? (connected ? `Connected${account ? ` to ${account}` : ""}` : "Not connected")}>
      <Opens verb={connected && !problem ? "Manage" : "Connect"} name={name} solid={!connected || !!problem}>
        {(close) => (
          <>
            {problem && <p className="error">{problem}</p>}
            <form className="sheet-form" onSubmit={(event) => { event.preventDefault(); void form.submit(() => call("connectService", { id, token }), `${name} is connected`).then((ok) => { if (ok) { setToken(""); close(); } }); }}>
              <TextField secret label={connected ? "New token" : "Token"} value={token} onChange={setToken} hint={<>{hint} <External href={link}>Open {name}'s token page</External></>} />
              <Button type="submit" kind="solid" busy={form.busy} disabled={!token.trim()}>Connect</Button>
              {form.error}
            </form>
            {connected && <footer><Button kind="danger" onClick={() => disconnect(close)}>Disconnect {name}</Button></footer>}
            {dialog}
          </>
        )}
      </Opens>
    </ServiceCard>
  );
}

// Connectors

type Preset = { name: string; url: string; about: string; token?: string };
const PRESETS: Preset[] = [
  { name: "GitHub", url: "https://api.githubcopilot.com/mcp/", about: "Issues, pull requests and code", token: "https://github.com/settings/personal-access-tokens" },
  { name: "Railway", url: "https://mcp.railway.com", about: "Railway projects and deployments" },
  { name: "Render", url: "https://mcp.render.com/mcp", about: "Render services and deployments" },
  { name: "Slack", url: "https://mcp.slack.com/mcp", about: "Slack conversations and search" },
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

function Connectors({ query }: { query: Asked<ConnectorInfo> }) {
  const addresses = new Set(query.data?.map(({ address }) => address));
  const presets = PRESETS.filter(({ url }) => !addresses.has(url));
  return (
    <Section id="connectors" title="Connectors" about="Tools for the SPECIALISE agent and Claude Code, connected once. Each use asks first unless your rules allow it. New chats pick up changes."
      action={<Opens verb="Add your own" name="" title="Add your own connector">{(close) => <OwnConnector onDone={close} />}</Opens>}>
      <Waiting {...query} loading={query.loading && !query.data} what="connectors" />
      {query.data && query.data.length > 0 && <ul className="services">{query.data.map((connector) => <Connector key={connector.id} connector={connector} />)}</ul>}
      {query.data && query.data.length > 0 && presets.length > 0 && <h3 className="group">Ready to add</h3>}
      {query.data && <ul className="services">{presets.map((preset) => <PresetCard key={preset.name} preset={preset} />)}</ul>}
    </Section>
  );
}

function PresetCard({ preset: { name, url, about, token: page } }: { preset: Preset }) {
  const [token, setToken] = useState("");
  const form = useForm();
  const add = () => form.submit((allowLocal) => call("addConnector", { kind: "http", name, url, ...(token ? { token } : {}), ...(allowLocal ? { allowLocal } : {}) }), `Added ${name}`);
  return (
    <ServiceCard name={name} about={about} tone={form.problem ? "bad" : "off"} state={form.problem ? <span role="alert">{form.problem}</span> : "Not added"}>
      {page ? (
        <Opens verb="Add" name={name}>
          {() => (
            <form className="sheet-form" onSubmit={(event) => { event.preventDefault(); void add(); }}>
              <TextField secret label="Access token" value={token} onChange={setToken} hint={<External href={page}>Create one at {name}, limited to what agents need</External>} />
              <Button type="submit" kind="solid" busy={form.busy} disabled={!token.trim()}>Connect</Button>
              {form.error}
            </form>
          )}
        </Opens>
      ) : <><Button aria-label={`Add ${name}`} onClick={add}>Add</Button>{form.confirm}</>}
    </ServiceCard>
  );
}

const STATES: Record<ConnectorInfo["state"], [Tone, string]> = {
  off: ["off", "Off"], connecting: ["work", "Connecting"], ready: ["good", "Connected"], "sign-in": ["ask", "Needs you to sign in"], failed: ["bad", "Not working"],
};

/** The library's raw "fetch failed" tells nobody what to do. */
const friendly = (problem: string | undefined, address: string): string | undefined =>
  problem && /fetch failed/i.test(problem) ? `Couldn't reach ${address}. Check the address and your connection.` : problem;

function Connector({ connector: { id, name, state, problem: raw, signInUrl, tools, address } }: { connector: ConnectorInfo }) {
  const problem = friendly(raw, address);
  const form = useForm();
  const [tone, text] = STATES[state];
  const { ask, dialog } = useConfirm();
  const remove = () => ask({
    title: `Remove ${name}?`, verb: `Remove ${name}`,
    body: `SPECIALISE removes ${name} and deletes any sign-in or token it saved for it. Agents lose its tools until you add it again.`,
    run: () => form.submit(() => call("removeConnector", { id }), `Removed ${name}`),
  });
  const active = tools.filter(({ on }) => on).length;
  const about = PRESETS.find(({ url }) => url === address)?.about ?? address;
  return (
    <ServiceCard name={name} about={about} tone={tone} state={problem ?? (state === "ready" ? `${active} of ${tools.length} tools on` : text)}
      corner={<OptimisticSwitch label={`${name} on`} on={state !== "off"} change={(on) => attempt(() => call("turnConnector", { id, on }))} />}>
      {signInUrl && <a className="button solid" href={signInUrl} target="_blank" rel="noopener noreferrer">Sign in<span className="unseen"> to {name}</span></a>}
      {state === "failed" && <Button aria-label={`Try ${name} again`} onClick={() => attempt(() => call("reconnect", { id }))}>Try again</Button>}
      <Opens verb="Manage" name={name} wide={tools.length > 0}>
        {() => (
          <>
            <p className="quiet-text address">{address}</p>
            {form.error}
            {tools.length > 0 && <ul className="tools">{tools.map((tool) => (
              <li key={tool.name}><div><b>{tool.name}</b><small>{tool.description}</small></div><OptimisticSwitch label={tool.name} on={tool.on} change={(on) => form.submit(() => call("turnTool", { id, tool: tool.name, on }))} /></li>
            ))}</ul>}
            <footer><Button kind="danger" onClick={remove}>Remove {name}</Button></footer>
            {dialog}
          </>
        )}
      </Opens>
    </ServiceCard>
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
  const submit = () => form.submit(async (allowLocal) => {
    if (kind === "http") return call("addConnector", { kind, name, url: where, ...(secret ? { token: secret } : {}), ...(allowLocal ? { allowLocal } : {}) });
    const [command = "", ...args] = words(where);
    const env = Object.fromEntries(secret.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
      const at = line.indexOf("=");
      if (at < 1) throw new Error("Write each setting as NAME=value, one to a line.");
      return [line.slice(0, at), line.slice(at + 1)];
    }));
    return call("addConnector", { kind, name, command, args, ...(Object.keys(env).length > 0 ? { env } : {}) });
  }, `Added ${name}`, onDone);
  return (
    <form className="sheet-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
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
