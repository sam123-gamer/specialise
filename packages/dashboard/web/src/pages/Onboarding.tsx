import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { HostProvider } from "../../../shared/hosts.ts";
import type { MachineSample, MachineScan } from "../../../shared/machine.ts";
import type { SignIn } from "../../../shared/signins.ts";
import { ask, call } from "../api.ts";
import { Icon } from "../icons.tsx";
import { Auto } from "../onboarding/Auto.tsx";
import { recommend, type Recommendation } from "../onboarding/recommend.ts";
import { Button, folderName, gigabytes } from "../parts.tsx";
import { setPrefs, usePrefs } from "../prefs.ts";
import { attempt, go as visit, openLater, hear, messageOf, useQuery } from "../state.ts";
import "../styles/onboarding.css";

const STEPS = ["welcome", "uses", "scan", "signin", "model", "safety", "look", "done"] as const;
type Step = (typeof STEPS)[number];
type Safety = "ask-all" | "ask-edits" | "edit-free";

interface Answers {
  uses?: string[];
  projects?: string[];
  model?: { provider: string; model: string } | null;
  safety?: Safety;
  skipped?: string[];
}
interface Applied { set: { what: string; value: string }[]; left: { what: string; why: string }[] }

const USES = [
  ["build", "Build a website or app", "Agents write code in your folders."],
  ["fix", "Fix bugs and tidy code", "Small, careful changes you can review."],
  ["ship", "Deploy and manage domains", "Publish sites and change DNS, with your say."],
  ["local", "Run models on this Mac", "Private, and free after the download."],
] as const;

const SAFETY: readonly { id: Safety; title: string; text: string; recommended?: true }[] = [
  { id: "ask-all", title: "Ask for everything", text: "Agents ask before they read, edit, or run anything. The most careful, and the most clicks." },
  { id: "ask-edits", title: "Ask before edits and commands", text: "Agents read freely, and ask before changing a file or running a command.", recommended: true },
  { id: "edit-free", title: "Let it edit, ask before commands", text: "Edits go ahead without asking (you can undo them in Git). Commands and deploys still ask." },
];

/** Whether a call failed because the service doesn't have it yet. Shown as "couldn't check", never as an empty result. */
function useAsk<T>(name: string, fresh = 0): { data: T | null; error: string | null; loading: boolean; reload(): void } {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let live = true;
    setState((old) => ({ ...old, loading: true }));
    ask(name, {}).then((data) => live && setState({ data: data as T, error: null, loading: false }), (error) => live && setState({ data: null, error: messageOf(error), loading: false }));
    return () => { live = false; };
  }, [name, turn, fresh]);
  return { ...state, reload: () => setTurn((n) => n + 1) };
}

/** Setup runs by itself. The step-by-step screens are there for anyone who wants them, or left them half done. */
export function Onboarding({ onDone }: { onDone(): void }) {
  const [manual, setManual] = useState<{ step: Step; answers: Answers } | null | "unknown">("unknown");

  // Pick up where an earlier manual visit stopped. A missing or failing answer runs the automatic setup.
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => live && setManual((now) => (now === "unknown" ? null : now)), 5000);
    call("onboardingState", {}).then((saved) => {
      const at = STEPS.find((name) => name === saved.step);
      if (live) setManual((now) => (now !== "unknown" ? now : at && at !== "welcome" && at !== "done" ? { step: at, answers: saved.answers as Answers } : null));
    }, () => live && setManual((now) => (now === "unknown" ? null : now)));
    return () => { live = false; clearTimeout(timer); };
  }, []);

  if (manual === "unknown") return <div className="onboarding"><p className="loading" role="status">Getting ready</p></div>;
  if (manual) return <Manual start={manual} onDone={onDone} />;
  return (
    <Auto
      onDone={() => { void call("saveOnboarding", { done: true, step: "done", answers: {} }).catch(() => {}); visit("/"); onDone(); }}
      onManual={(answers) => {
        void call("saveOnboarding", { done: false, step: "uses", answers: { ...answers } }).catch(() => {});
        setManual({ step: "uses", answers });
      }}
    />
  );
}

function Manual({ start, onDone }: { start: { step: Step; answers: Answers }; onDone(): void }) {
  const [step, setStep] = useState<Step>(start.step);
  const [answers, setAnswers] = useState<Answers>(start.answers);
  const [applied, setApplied] = useState<Applied | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const index = STEPS.indexOf(step);

  const scan = useAsk<MachineScan>("machineScan");
  const signIns = useAsk<SignIn[]>("signIns");
  const providers = useQuery("providers", {});
  const recommendation = useMemo(() => recommend(scan.data, signIns.data, providers.data ?? null, answers.uses?.includes("local")), [scan.data, signIns.data, providers.data, answers.uses]);

  useEffect(() => { body.current?.focus({ preventScroll: true }); }, [step]);

  const save = useCallback((next: Step, change: Answers, done = false) => {
    const merged = { ...answers, ...change };
    setAnswers(merged);
    void call("saveOnboarding", { step: next, answers: merged, done }).catch(() => {});
    return merged;
  }, [answers]);

  const apply = async (final: Answers) => {
    setApplyError(null);
    try {
      setApplied(await call("applySetup", {
        ...(final.model ? { model: final.model } : {}), ...(final.safety ? { safety: final.safety } : {}), ...(final.projects?.length ? { projects: final.projects } : {}),
      }));
    } catch (error) { setApplyError(messageOf(error)); }
  };

  const go = (to: Step, change: Answers = {}) => {
    const final = save(to, change);
    setStep(to);
    if (to === "done") void apply(final);
  };
  const next = (change: Answers = {}) => go(STEPS[Math.min(index + 1, STEPS.length - 1)]!, change);
  const back = () => go(STEPS[Math.max(index - 1, 0)]!);
  const skip = () => next({ skipped: [...new Set([...(answers.skipped ?? []), step])] });
  const finish = async () => {
    save("done", {}, true);
    visit("/");
    onDone();
  };

  // Enter continues, unless it's pressing a button or typing.
  const payload = (): Answers =>
    step === "uses" ? { uses: answers.uses ?? [] }
      : step === "scan" ? { projects: answers.projects ?? defaultProjects(scan.data) }
      : step === "model" ? { model: answers.model ?? (recommendation.model ? { provider: recommendation.provider!, model: recommendation.model } : null) }
      : step === "safety" ? { safety: answers.safety ?? "ask-edits" }
      : {};
  const key = useRef<() => void>(() => {});
  key.current = () => (step === "done" ? void finish() : next(payload()));
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.key !== "Enter" || event.isComposing || target.closest("button,a,input,textarea,select,[role=radio]")) return;
      event.preventDefault();
      key.current();
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, []);

  return (
    <div className="onboarding">
      <header className="ob-top">
        <b className="ob-mark">SPECIALISE</b>
        <nav aria-label="Setup progress"><ol className="ob-dots">
          {STEPS.map((name, at) => <li key={name} className={at < index ? "past" : at === index ? "now" : ""}><span className="sr">{name}</span></li>)}
        </ol></nav>
        <span className="ob-count" aria-live="polite">Step {index + 1} of {STEPS.length}</span>
      </header>
      <main className="ob-body" ref={body} tabIndex={-1} aria-label={`Setup, step ${index + 1} of ${STEPS.length}`}>
        <div className={`ob-card ${step === "scan" || step === "signin" || step === "done" ? "wide" : ""}`} key={step}>
          {step === "welcome" && <Welcome />}
          {step === "uses" && <Uses value={answers.uses ?? []} onChange={(uses) => setAnswers({ ...answers, uses })} />}
          {step === "scan" && <Scan scan={scan} signIns={signIns.data} selected={answers.projects ?? defaultProjects(scan.data)} onSelect={(projects) => setAnswers({ ...answers, projects })} />}
          {step === "signin" && <SignInStep signIns={signIns} wantsHosting={answers.uses?.includes("ship") ?? false} />}
          {step === "model" && <Model rec={recommendation} loading={scan.loading || signIns.loading} chosen={answers.model} onChoose={(model) => setAnswers({ ...answers, model })} />}
          {step === "safety" && <Safety value={answers.safety ?? "ask-edits"} onChange={(safety) => setAnswers({ ...answers, safety })} />}
          {step === "look" && <Look />}
          {step === "done" && <Done applied={applied} error={applyError} retry={() => void apply(answers)} answers={answers} scan={scan.data} />}
        </div>
      </main>
      <footer className="ob-foot">
        {index > 0 && step !== "done" ? <Button kind="quiet" onClick={back}>Back</Button> : <span />}
        <span className="ob-actions">
          {step !== "welcome" && step !== "done" && step !== "look" && <Button kind="quiet" onClick={skip}>Skip</Button>}
          {step === "done" ? <Button kind="solid" onClick={finish}>Open the dashboard</Button>
            : step === "welcome" ? <Button kind="solid" onClick={() => next()}>Let's go</Button>
            : <Button kind="solid" onClick={() => next(payload())}>
              {step === "look" ? "Finish" : "Continue"}
            </Button>}
        </span>
      </footer>
    </div>
  );
}

const defaultProjects = (scan: MachineScan | null): string[] => scan?.projects.slice(0, 3).map(({ path }) => path) ?? [];

function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return <><h1>{title}</h1>{children && <p className="lead">{children}</p>}</>;
}

function Welcome() {
  return (
    <>
      <Heading title="Welcome to SPECIALISE">Set up takes about 2 minutes. We look at this Mac so you don't have to answer questions we can find out ourselves.</Heading>
      <ol className="ob-plan">
        <li><b>Look around</b><span>Your hardware, agents, models and projects.</span></li>
        <li><b>Sign in</b><span>Only to what you want to use. Skip any of it.</span></li>
        <li><b>Choose a default</b><span>A model and how much agents may do alone.</span></li>
      </ol>
      <p className="note">Nothing is signed in or downloaded until you say so. Every step can be skipped and redone later.</p>
    </>
  );
}

function Uses({ value, onChange }: { value: string[]; onChange(value: string[]): void }) {
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((one) => one !== id) : [...value, id]);
  return (
    <>
      <Heading title="What will you use it for?">Pick any. This puts the right sign-ins first and picks a sensible default. It doesn't limit anything.</Heading>
      <div className="ob-choices" role="group" aria-label="Uses">
        {USES.map(([id, title, text]) => (
          <button key={id} type="button" className="ob-choice" role="checkbox" aria-checked={value.includes(id)} onClick={() => toggle(id)}>
            <span className="box" aria-hidden="true">{value.includes(id) && <Icon name="check" />}</span><span><b>{title}</b><small>{text}</small></span>
          </button>
        ))}
      </div>
    </>
  );
}

const size = (bytes: number) => `${gigabytes(bytes)} GB`;

function Row({ tone, label, value, note }: { tone: "good" | "off" | "work" | "bad"; label: string; value: ReactNode; note?: ReactNode }) {
  return <li className="ob-row"><i className={`pip ${tone}`} aria-hidden="true" /><span className="what">{label}</span><span className="val">{value}{note && <small>{note}</small>}</span></li>;
}

function Scan({ scan, signIns, selected, onSelect }: { scan: ReturnType<typeof useAsk<MachineScan>>; signIns: SignIn[] | null; selected: string[]; onSelect(paths: string[]): void }) {
  const s = scan.data;
  const toggle = (path: string) => onSelect(selected.includes(path) ? selected.filter((one) => one !== path) : [...selected, path]);
  return (
    <>
      <Heading title="Scanning this Mac">Read-only. Nothing leaves the computer.</Heading>
      {scan.loading && !s && <p className="loading" role="status">Looking at your hardware, tools and projects</p>}
      {scan.error && !s && <div className="ob-problem" role="alert"><p>Couldn't check this Mac. {scan.error}</p><Button onClick={scan.reload}>Try again</Button></div>}
      {s && (
        <>
          <h2>This Mac</h2>
          <ul className="ob-list">
            <Row tone="good" label="Hardware" value={`${s.hardware.chip}, ${Math.round(s.hardware.memory / 1e9)} GB memory`} note={`${s.hardware.cores.total} cores · ${size(s.disk.free)} free of ${size(s.disk.total)}`} />
            <Row tone="good" label="System" value={`${s.system.name} ${s.system.version}`} />
          </ul>
          <h2>Agents</h2>
          <ul className="ob-list">
            {signIns === null ? <Row tone="off" label="Agents" value="Couldn't check sign-ins" />
              : signIns.filter(({ kind }) => kind === "agent").map((a) => (
                <Row key={a.id} tone={a.signedIn ? "good" : a.installed ? "work" : "off"} label={a.name} value={a.signedIn ? `Signed in${a.account ? ` as ${a.account}` : ""}` : a.installed ? "Installed, not signed in" : "Not installed"} />
              ))}
          </ul>
          <h2>Models</h2>
          <ul className="ob-list">
            <Row tone={s.ollama.models.length ? "good" : "off"} label="Ollama" value={!s.ollama.installed ? "Not installed" : s.ollama.models.length ? `${s.ollama.models.length} installed${s.ollama.running ? "" : ", not running"}` : "Installed, no models yet"}
              note={s.ollama.models.slice(0, 4).map(({ name, size: b }) => `${name} (${size(b)})`).join(" · ") || undefined} />
            <Row tone="good" label="Memory for local models" value={`${Math.round(s.hardware.memory / 1e9)} GB`} note={s.hardware.memory >= 16e9 ? "Enough for most local coding models." : "Small local models only."} />
          </ul>
          <h2>Editors and tools</h2>
          <ul className="ob-list">
            <Row tone={s.editors.length ? "good" : "off"} label="Editors" value={s.editors.map(({ name }) => name).join(", ") || "None found"} />
            <Row tone="good" label="Tools" value={s.runtimes.filter(({ version }) => version).map(({ name }) => name).join(", ") || "None found"} />
          </ul>
          <h2>Projects found</h2>
          {s.projects.length === 0 ? <p className="note">No Git projects found in the usual folders. Add one from the Workbench later.</p> : (
            <ul className="ob-projects" aria-label="Projects to add">
              {s.projects.slice(0, 8).map(({ name, path, kind }) => (
                <li key={path}><button type="button" role="checkbox" aria-checked={selected.includes(path)} onClick={() => toggle(path)}>
                  <span className="box" aria-hidden="true">{selected.includes(path) && <Icon name="check" />}</span><span><b>{name}</b><small>{kind} · {path.replace(/^\/Users\/[^/]+/, "~")}</small></span>
                </button></li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}

function SignInStep({ signIns, wantsHosting }: { signIns: ReturnType<typeof useAsk<SignIn[]>>; wantsHosting: boolean }) {
  const [tick, setTick] = useState(0);
  const hosts = useAsk<HostProvider[]>("hosts", tick);
  const [started, setStarted] = useState<Record<string, { text: string; url?: string }>>({});
  // After starting a sign-in, look again every few seconds until it lands.
  useEffect(() => {
    if (Object.keys(started).length === 0) return;
    const timer = setInterval(() => { signIns.reload(); setTick((n) => n + 1); }, 3000);
    return () => clearInterval(timer);
  }, [started]); // eslint-disable-line react-hooks/exhaustive-deps
  const begin = async (id: string, browser: boolean, run: () => Promise<unknown>) => {
    const tab = browser ? openLater() : null; // Before the await, or the browser blocks it.
    const worked = await attempt(async () => {
      const result = await run() as { command?: string; url?: string; state?: string; code?: string };
      const url = result.state === "connected" ? undefined : result.url;
      if (url) tab?.show(url); else tab?.close();
      setStarted((old) => ({ ...old, [id]: url ? { text: "", url } : { text: result.command ?? "Finish in the window that opened." } }));
    });
    if (!worked) tab?.close();
  };
  const waiting = (id: string, name: string) => {
    const one = started[id];
    return one && <small className="wait" role="status">Waiting for you to finish. {one.url ? <a href={one.url} target="_blank" rel="noopener noreferrer">Open the {name} sign-in page</a> : one.text}</small>;
  };
  const models = (signIns.data ?? []).filter(({ how }) => how !== "none");
  const agentCards = (
    <section aria-label="Agents and models">
      <h2>Agents and models</h2>
      {signIns.loading && !signIns.data && <p className="loading" role="status">Checking sign-ins</p>}
      {signIns.error && <div className="ob-problem" role="alert"><p>Couldn't check sign-ins. {signIns.error}</p><Button onClick={signIns.reload}>Try again</Button></div>}
      {models.length === 0 && signIns.data && <p className="note">Nothing needs signing in. Skip ahead.</p>}
      <ul className="ob-cards">
        {models.map((s) => (
          <li key={s.id} className="ob-card-row">
            <div><b>{s.name}</b><small>{s.signedIn ? `Signed in${s.account ? ` as ${s.account}` : ""}` : s.installed || s.kind === "models" ? s.help : `Not installed. ${s.help}`}</small>
              <small className="pays">Who pays: {s.billing}</small>
              {!s.signedIn && s.command && <code>{s.command}</code>}
              {!s.signedIn && waiting(s.id, s.name)}</div>
            {s.signedIn ? <span className="ok"><i className="pip good" aria-hidden="true" /> Signed in</span>
              : <Button disabled={!s.installed && s.kind === "agent"} onClick={() => begin(s.id, s.how === "oauth", () => call("startSignIn", { id: s.id }))}>Sign in</Button>}
          </li>
        ))}
      </ul>
    </section>
  );
  const hostCards = (
    <section aria-label="Hosting and domains">
      <h2>Hosting and domains</h2>
      {hosts.loading && !hosts.data && <p className="loading" role="status">Checking hosting accounts</p>}
      {hosts.error && <div className="ob-problem" role="alert"><p>Couldn't check hosting accounts. You can connect them later on Connections.</p><Button onClick={hosts.reload}>Try again</Button></div>}
      <ul className="ob-cards">
        {(hosts.data ?? []).slice(0, 6).map((h) => (
          <li key={h.id} className="ob-card-row">
            <div><b>{h.name}</b><small>{h.connected ? `Connected${h.account ? ` as ${h.account}` : ""}` : h.why}</small>
              <small className="pays">Who pays: you, to {h.name}, for what you deploy. Connecting is free.</small>
              {!h.connected && waiting(h.id, h.name)}</div>
            {h.connected ? <span className="ok"><i className="pip good" aria-hidden="true" /> Connected</span>
              : h.signIn === "token" ? <span className="note">Needs a token. Do it on Connections.</span>
              : <Button onClick={() => begin(h.id, h.signIn === "oauth", () => ask("connectHost", { id: h.id }))}>Sign in</Button>}
          </li>
        ))}
      </ul>
    </section>
  );
  return (
    <>
      <Heading title="Sign in to what you use">Each sign-in is yours to start. We show the exact command and who pays before anything runs. Skip all of it if you like.</Heading>
      {wantsHosting ? <>{hostCards}{agentCards}</> : <>{agentCards}{hostCards}</>}
    </>
  );
}

function Model({ rec, loading, chosen, onChoose }: { rec: Recommendation; loading: boolean; chosen: Answers["model"] | undefined; onChoose(model: Answers["model"]): void }) {
  const free = { provider: "kilo", model: "kilo-auto/free" };
  const useRec = rec.model && rec.provider ? { provider: rec.provider, model: rec.model } : null;
  const picked = chosen === undefined ? useRec : chosen;
  return (
    <>
      <Heading title="Your default model">Used for new tasks. You can change it for any task.</Heading>
      {loading ? <p className="loading" role="status">Choosing from what we found</p> : (
        <div className="ob-choices" role="radiogroup" aria-label="Default model">
          <button type="button" className="ob-choice" role="radio" aria-checked={picked?.model === useRec?.model && picked?.provider === useRec?.provider} onClick={() => onChoose(useRec)}>
            <span className="dot" aria-hidden="true" /><span><b>{rec.label} <em>Recommended</em></b><small>{rec.reason}</small><small className="pays">Who pays: {rec.cost}</small>
              {rec.kind === "agent" && <small>Agents are picked per task. We'll keep this as your starting agent and use Kilo's free model for plain chat.</small>}</span>
          </button>
          {rec.kind !== "free" && (
            <button type="button" className="ob-choice" role="radio" aria-checked={picked?.provider === free.provider} onClick={() => onChoose(free)}>
              <span className="dot" aria-hidden="true" /><span><b>Kilo free models</b><small>No account. Shared limit, and free models may log prompts.</small><small className="pays">Who pays: nobody.</small></span>
            </button>
          )}
        </div>
      )}
    </>
  );
}

function Safety({ value, onChange }: { value: Safety; onChange(value: Safety): void }) {
  return (
    <>
      <Heading title="How much may agents do alone?">Running commands and deploying always ask unless you write a rule that says otherwise on the Rules page.</Heading>
      <div className="ob-choices" role="radiogroup" aria-label="Safety">
        {SAFETY.map(({ id, title, text, recommended }) => (
          <button key={id} type="button" className="ob-choice" role="radio" aria-checked={value === id} onClick={() => onChange(id)}>
            <span className="dot" aria-hidden="true" /><span><b>{title} {recommended && <em>Recommended</em>}</b><small>{text}</small></span>
          </button>
        ))}
      </div>
    </>
  );
}

function Look() {
  const { theme } = usePrefs();
  const options = [["light", "Light"], ["dark", "Dark"], ["system", "Match my Mac"]] as const;
  return (
    <>
      <Heading title="How should it look?">The page changes as you choose.</Heading>
      <div className="ob-choices row" role="radiogroup" aria-label="Theme">
        {options.map(([id, label]) => (
          <button key={id} type="button" className="ob-choice" role="radio" aria-checked={theme === id} onClick={() => setPrefs({ theme: id })}>
            <span className="dot" aria-hidden="true" /><b>{label}</b>
          </button>
        ))}
      </div>
      <div className="ob-preview" aria-hidden="true"><i /><i /><i className="short" /><span>Preview</span></div>
    </>
  );
}

function useLive(): MachineSample | null {
  const [sample, setSample] = useState<MachineSample | null>(null);
  useEffect(() => {
    const stop = hear((message) => { if (message.type === "machine") setSample(message.sample); });
    ask("watchMachine", {}).then((watch) => setSample((old) => old ?? (watch as { sample: MachineSample | null }).sample)).catch(() => {});
    return stop;
  }, []);
  return sample;
}

function Done({ applied, error, retry, answers, scan }: { applied: Applied | null; error: string | null; retry(): void; answers: Answers; scan: MachineScan | null }) {
  const sample = useLive();
  const skipped = answers.skipped ?? [];
  return (
    <>
      <Heading title="You're set">Here is what we set up, and what we left alone.</Heading>
      {error && <div className="ob-problem" role="alert"><p>Couldn't apply your choices. {error}</p><Button onClick={retry}>Try again</Button></div>}
      {!applied && !error && <p className="loading" role="status">Applying your choices</p>}
      {applied && (
        <ul className="ob-list">
          {applied.set.map(({ what, value }) => <Row key={what} tone="good" label={what} value={value} />)}
          {applied.left.map(({ what, why }) => <Row key={what} tone="work" label={folderName(what)} value="Left as it was" note={why} />)}
          {applied.set.length === 0 && applied.left.length === 0 && <Row tone="off" label="Nothing changed" value="You skipped every step" note="SPECIALISE works with its safe defaults. Redo setup from Settings any time." />}
          {skipped.length > 0 && <Row tone="off" label="Skipped" value={skipped.join(", ")} note="You can come back to these from the Get started list." />}
        </ul>
      )}
      <h2>This Mac, right now</h2>
      {sample ? (
        <dl className="ob-stats" aria-live="off">
          <div><dt>CPU</dt><dd>{Math.round(sample.cpu)}%</dd></div>
          <div><dt>Memory</dt><dd>{gigabytes(sample.memory.used)} of {gigabytes(sample.memory.total)} GB</dd></div>
          <div><dt>Disk free</dt><dd>{gigabytes(sample.disk.free)} GB</dd></div>
        </dl>
      ) : scan ? <p className="note">{scan.hardware.chip} · {Math.round(scan.hardware.memory / 1e9)} GB memory · {gigabytes(scan.disk.free)} GB free. Live numbers aren't available right now.</p> : <p className="note">Live numbers aren't available right now.</p>}
    </>
  );
}
