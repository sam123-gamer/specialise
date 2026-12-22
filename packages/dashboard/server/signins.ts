/** Sign-ins for agents and models. Each one uses the provider's own sanctioned route and never touches another tool's credentials. */
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import type { SignIn } from "../shared/signins.ts";
import { claudeEnvironment, findCommand } from "./agents/known.ts";
import type { App } from "./api.ts";

interface Entry {
  id: string;
  name: string;
  kind: SignIn["kind"];
  how: SignIn["how"];
  binary?: string;
  /** Arguments of the sign-in, after the binary. */
  login?: string[];
  /** Arguments that print the status, after the binary. */
  status?: string[];
  logout?: string[];
  /** The sign-in is a full-screen or prompting program, so it needs a terminal window. */
  interactive?: boolean;
  billing: string;
  help: string;
  install?: string;
  docs: string;
}

const ENTRIES: Entry[] = [
  { id: "claude-code", name: "Claude Code", kind: "agent", how: "cli", binary: "claude", login: ["auth", "login"], status: ["auth", "status", "--json"], logout: ["auth", "logout"],
    billing: "Billed to your Claude plan", help: "Opens your browser to sign in with your Claude subscription. Chats run through your own claude program, with no API key.",
    install: "npm install -g @anthropic-ai/claude-code", docs: "https://code.claude.com/docs/en/authentication" },
  { id: "codex", name: "Codex", kind: "agent", how: "cli", binary: "codex", login: ["login"], status: ["login", "status"], logout: ["logout"],
    billing: "Billed to your ChatGPT plan", help: "Sign in with ChatGPT through the official Codex program. SPECIALISE never sees or copies the sign-in.",
    install: "npm install -g @openai/codex", docs: "https://developers.openai.com/codex/auth" },
  { id: "opencode", name: "OpenCode", kind: "agent", how: "cli", binary: "opencode", login: ["auth", "login"], status: ["auth", "list"], logout: ["auth", "logout"], interactive: true,
    billing: "Billed by the provider you choose in OpenCode", help: "OpenCode asks which provider to sign in to, including ChatGPT, in a terminal window.",
    install: "npm install -g opencode-ai", docs: "https://opencode.ai/docs/providers/" },
  { id: "gemini", name: "Gemini CLI", kind: "agent", how: "cli", binary: "gemini", login: [], interactive: true,
    billing: "Your Google account's Gemini allowance", help: "Run gemini and choose Sign in with Google. It has no status command, so SPECIALISE can't tell if you're signed in.",
    install: "npm install -g @google/gemini-cli", docs: "https://geminicli.com/docs/get-started/authentication/" },
  { id: "copilot", name: "GitHub Copilot", kind: "agent", how: "cli", binary: "copilot", login: ["login"], interactive: true,
    billing: "Your GitHub Copilot plan", help: "Signs in with your GitHub account in a terminal window. It has no status command, so SPECIALISE can't tell if you're signed in.",
    install: "npm install -g @github/copilot", docs: "https://docs.github.com/copilot/concepts/agents/about-copilot-cli" },
  { id: "ollama-cloud", name: "Ollama Cloud", kind: "models", how: "cli", binary: "ollama", login: ["signin"], logout: ["signout"],
    billing: "Your Ollama plan", help: "Signs in through the Ollama app, then saves nothing here. Add an Ollama key under Models to use cloud models in SPECIALISE.",
    install: "brew install ollama", docs: "https://docs.ollama.com/cloud" },
  { id: "openrouter", name: "OpenRouter", kind: "models", how: "oauth",
    billing: "Your OpenRouter credits", help: "Sign in in your browser. OpenRouter gives SPECIALISE a key for your account, which is kept in your keychain.",
    docs: "https://openrouter.ai/docs/use-cases/oauth-pkce" },
  { id: "kilo", name: "Kilo Gateway", kind: "models", how: "none",
    billing: "Free models, with a shared limit", help: "Needs no account. Free models may log your prompts.", docs: "https://kilo.ai/docs/gateway/authentication" },
];

const run = promisify(execFile);
const output = (path: string, args: string[]): Promise<{ text: string; ok: boolean }> =>
  run(path, args, { env: claudeEnvironment(), timeout: 10_000 }).then(
    ({ stdout, stderr }) => ({ text: `${stdout}${stderr}`, ok: true }),
    (error: { stdout?: string; stderr?: string }) => ({ text: `${error.stdout ?? ""}${error.stderr ?? ""}`, ok: false }),
  );

const Claude = z.object({ loggedIn: z.boolean(), authMethod: z.string().optional(), email: z.string().optional(), subscriptionType: z.string().optional() });

/** Reads only what the tool's own status command prints. */
export function readStatus(id: string, result: { text: string; ok: boolean }): { signedIn: boolean; account?: string } {
  const { text, ok } = result;
  if (id === "claude-code") {
    const parsed = Claude.safeParse((() => { try { return JSON.parse(text); } catch { return null; } })());
    if (!parsed.success || !parsed.data.loggedIn) return { signedIn: false };
    const { email, subscriptionType, authMethod } = parsed.data;
    const account = [email, subscriptionType ?? (authMethod && authMethod !== "none" ? authMethod : undefined)].filter(Boolean).join(" · ");
    return { signedIn: true, ...(account ? { account } : {}) };
  }
  if (id === "codex") {
    const using = /logged in using (.+)/i.exec(text)?.[1]?.trim();
    return ok && /logged in/i.test(text) && !/not logged in/i.test(text) ? { signedIn: true, ...(using ? { account: using } : {}) } : { signedIn: false };
  }
  if (id === "opencode") {
    const count = /(\d+)\s+credentials?/i.exec(text)?.[1];
    return ok && count !== undefined && Number(count) > 0 ? { signedIn: true, account: `${count} provider${count === "1" ? "" : "s"}` } : { signedIn: false };
  }
  return { signedIn: false };
}

function shellWord(word: string): string {
  return /^[\w./:=@%+-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

/** The exact text that is run, for people to read and copy. */
export const commandLine = (entry: Entry): string | undefined =>
  entry.binary && entry.login ? [entry.binary, ...entry.login].map(shellWord).join(" ") : undefined;

interface Runtime {
  app: App;
  /** The address this app answers on, for the browser to come back to. */
  base(): string;
  /** Opens the user's terminal with a command. Returns false where that isn't possible. */
  terminal(command: string): Promise<boolean>;
}

let runtime: Runtime | null = null;
/** Only one browser sign-in at a time. The code verifier is what ties the answer to us. */
let pending: { verifier: string; state: string; at: number } | null = null;
const watching = new Map<string, NodeJS.Timeout>();

export function configureSignins(options: Pick<Runtime, "base"> & Partial<Pick<Runtime, "terminal">>): void {
  if (!runtime) throw new Error("Sign-ins aren't ready.");
  runtime = { ...runtime, base: options.base, ...(options.terminal ? { terminal: options.terminal } : {}) };
}

async function openTerminal(command: string): Promise<boolean> {
  if (process.platform !== "darwin") return false;
  const script = `tell application "Terminal"\nactivate\ndo script ${JSON.stringify(command)}\nend tell`;
  return new Promise((resolve) => execFile("osascript", ["-e", script], (error) => resolve(!error)));
}

const entryOf = (id: string): Entry => {
  const entry = ENTRIES.find((candidate) => candidate.id === id);
  if (!entry) throw new Error("There's no such sign-in.");
  return entry;
};

async function describe(entry: Entry, app: App): Promise<SignIn> {
  const base = { id: entry.id, name: entry.name, kind: entry.kind, how: entry.how, billing: entry.billing, help: entry.help, docs: entry.docs };
  const command = commandLine(entry);
  if (entry.how === "none") return { ...base, installed: true, signedIn: true };
  if (entry.how === "oauth") {
    const connected = app.models.settings.connected.includes(entry.id);
    return { ...base, installed: true, signedIn: connected, ...(connected ? { account: "Key saved in your keychain" } : {}) };
  }
  const path = entry.binary ? await findCommand(entry.binary) : null;
  const result = { ...base, installed: path !== null, signedIn: false, ...(command ? { command } : {}) };
  if (!path) return { ...result, help: `${entry.help} Install it yourself with: ${entry.install ?? "see its website"}` };
  if (!entry.status) return result;
  const status = readStatus(entry.id, await output(path, entry.status));
  return { ...result, ...status };
}

function startWatching(id: string, before: boolean): void {
  if (!runtime) return;
  const { app } = runtime;
  clearInterval(watching.get(id));
  const startedAt = Date.now();
  let last = before;
  const timer = setInterval(() => {
    void describe(entryOf(id), app).then(({ signedIn }) => {
      if (signedIn !== last) app.broadcast({ type: "changed", what: "signins" });
      last = signedIn;
      if (signedIn || Date.now() - startedAt > 180_000) {
        clearInterval(timer);
        watching.delete(id);
      }
    }).catch(() => undefined);
  }, 2000);
  timer.unref();
  watching.set(id, timer);
  app.broadcast({ type: "changed", what: "signins" });
}

/** Finishes OpenRouter's browser sign-in: swaps the one-time code for a key and keeps it like any pasted key. */
export async function finishOpenRouter(params: URLSearchParams): Promise<string> {
  if (!runtime) throw new Error("Sign-ins aren't ready.");
  const { app } = runtime;
  const code = params.get("code");
  const one = pending;
  if (!one || Date.now() - one.at > 600_000) throw new Error("That sign-in has expired. Start it again from SPECIALISE.");
  // A page that doesn't know our state can't use up or finish the sign-in.
  const given = Buffer.from(params.get("state") ?? "");
  const wanted = Buffer.from(one.state);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) throw new Error("That sign-in didn't start here. Start it again from SPECIALISE.");
  if (!code) throw new Error("OpenRouter didn't send a code.");
  const response = await fetch(`${openRouterApi()}/api/v1/auth/keys`, {
    method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({ code, code_verifier: one.verifier, code_challenge_method: "S256" }),
  });
  const body = z.object({ key: z.string().min(8) }).safeParse(await response.json().catch(() => null));
  if (!response.ok || !body.success) throw new Error("OpenRouter wouldn't give out a key. Try again.");
  await app.models.connect("openrouter", { key: body.data.key });
  if (pending === one) pending = null;
  app.broadcast({ type: "changed", what: "signins" });
  return "OpenRouter";
}

const openRouterApi = (): string => process.env.SPECIALISE_OPENROUTER_URL ?? "https://openrouter.ai";

export function signinsMethods(app: App) {
  runtime = { app, base: () => "http://127.0.0.1", terminal: openTerminal };
  const method = <S extends z.ZodType, R>(input: S, handler: (input: z.infer<S>) => R | Promise<R>) => ({ input, run: handler });
  const id = z.object({ id: z.string() });
  return {
    signIns: method(z.object({}), (): Promise<SignIn[]> => Promise.all(ENTRIES.map((entry) => describe(entry, app)))),
    startSignIn: method(id, async ({ id }): Promise<{ started: true; command: string } | { url: string }> => {
      const entry = entryOf(id);
      if (entry.how === "none") throw new Error(`${entry.name} needs no sign-in.`);
      if (entry.how === "oauth") {
        const verifier = randomBytes(32).toString("base64url");
        const state = randomBytes(16).toString("base64url");
        pending = { verifier, state, at: Date.now() };
        const callback = new URL("/oauth/openrouter", runtime?.base());
        callback.searchParams.set("state", state);
        const url = new URL("https://openrouter.ai/auth");
        url.searchParams.set("callback_url", callback.href);
        url.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
        url.searchParams.set("code_challenge_method", "S256");
        app.store.log("provider", "Started OpenRouter sign-in");
        return { url: url.href };
      }
      const path = entry.binary ? await findCommand(entry.binary) : null;
      const command = commandLine(entry);
      if (!path || !entry.login || !command) throw new Error(`${entry.name} isn't installed. Install it yourself with: ${entry.install ?? "see its website"}`);
      const before = (await describe(entry, app)).signedIn;
      if (entry.interactive) {
        const opened = (await runtime?.terminal([path, ...entry.login].map(shellWord).join(" "))) ?? false;
        if (!opened) throw new Error(`Run this in a terminal: ${command}`);
      } else {
        const child = spawn(path, entry.login, { env: claudeEnvironment(), stdio: "ignore", detached: false });
        child.on("error", () => undefined);
        child.unref();
      }
      app.store.log("provider", `Started ${entry.name} sign-in`, command);
      startWatching(entry.id, before);
      return { started: true, command };
    }),
    signOutOf: method(id, async ({ id }): Promise<void> => {
      const entry = entryOf(id);
      if (entry.how === "oauth") {
        await app.models.disconnect(entry.id);
      } else {
        const path = entry.binary ? await findCommand(entry.binary) : null;
        if (!path || !entry.logout) throw new Error(`Sign out of ${entry.name} in its own program.`);
        if (entry.interactive) {
          if (!(await runtime?.terminal([path, ...entry.logout].map(shellWord).join(" ")))) throw new Error(`Run this in a terminal: ${entry.binary} ${entry.logout.join(" ")}`);
        } else {
          const result = await output(path, entry.logout);
          if (!result.ok) throw new Error(`${entry.name} wouldn't sign out: ${result.text.trim().slice(0, 200)}`);
        }
      }
      app.store.log("provider", `Signed out of ${entry.name}`);
      app.broadcast({ type: "changed", what: "signins" });
    }),
  };
}
