/**
 * Checks every connector SPECIALISE offers against the real services and prints a table.
 *
 * Nothing private is sent: no keys, no sign-ins, and the only prompt is "Reply with the word ready".
 * Sign-in connectors are followed as far as their sign-in address. Registering the app with a
 * service creates an app identity there, so that step is left to the person who wants it.
 *
 *   npm run connectors                         everything
 *   npm run connectors -- providers mcp        only some parts: providers, models, mcp, agents
 *   npm run connectors -- --no-kilo            skip the one prompt sent to Kilo Gateway's free model
 */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CATALOG, CLAUDE, connect, DEFAULT_RULES, listModels, needsKey, Session, settingsFor,
  type CatalogEntry, type EventBody, type KeyStore,
} from "@specialise/engine";
import { AcpRunner } from "../server/agents/acp.ts";
import { findAgents } from "../server/agents/known.ts";
import { startApp } from "../server/app.ts";
import { Connectors } from "../server/connectors.ts";
import { Store } from "../server/store.ts";
import type { AgentInfo, ChatEvent, ConnectorInfo } from "../shared/types.ts";

type Result = "pass" | "fail" | "skip";
interface Row { connector: string; kind: string; result: Result; ms: number; note: string }

const PROMPT = "Reply with the word ready";
const args = process.argv.slice(2);
const parts = args.filter((arg) => !arg.startsWith("--"));
const wanted = (part: string) => parts.length === 0 || parts.includes(part);
const fixtures = join(import.meta.dirname, "../test/fixtures");

// Run from inside Claude Code, that session's own settings would stand in for the person's sign-in.
if (process.env.CLAUDECODE) {
  for (const name of Object.keys(process.env)) {
    if (/^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_AGENT_SDK_|ANTHROPIC_)/.test(name)) delete process.env[name];
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const short = (text: string, length = 60) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > length ? `${line.slice(0, length - 3)}...` : line;
};

class MemoryKeys implements KeyStore {
  readonly permanent = false;
  readonly #saved = new Map<string, string>();
  async get(id: string) { return this.#saved.get(id); }
  async set(id: string, key: string) { this.#saved.set(id, key); }
  async remove(id: string) { this.#saved.delete(id); }
}

const rows: Row[] = [];
async function check(connector: string, kind: string, work: () => Promise<[Result, string]>): Promise<void> {
  const start = performance.now();
  let outcome: [Result, string];
  try {
    outcome = await work();
  } catch (error) {
    outcome = ["fail", messageOf(error)];
  }
  rows.push({ connector, kind, result: outcome[0], ms: Math.round(performance.now() - start), note: short(outcome[1], 110) });
}

async function pool<T>(items: readonly T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: size }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  }));
}

async function scratch<T>(use: (folder: string) => Promise<T>): Promise<T> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "specialise-check-")));
  try {
    return await use(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

// Model providers ------------------------------------------------------------

/** What a provider says to a chat request with a made-up key. Some only check the key there. */
async function chatStatus(base: string): Promise<string> {
  const response = await fetch(`${base}/chat/completions`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000),
    headers: { "content-type": "application/json", authorization: "Bearer not-a-real-key" },
    body: JSON.stringify({ model: "none", messages: [] }),
  }).catch((error: unknown) => ({ status: String((error as Error).cause ?? messageOf(error)) }));
  return String(response.status);
}

async function provider(entry: CatalogEntry): Promise<void> {
  const local = entry.access === "local";
  await check(entry.name, local ? "local model" : "model provider", async () => {
    const settings = Object.fromEntries(settingsFor(entry).map((name) => [name, "0".repeat(32)]));
    try {
      const models = await listModels(entry, { settings });
      if (!needsKey(entry)) return ["pass", `Listed ${models.length} models without a key`];
      // The app checks a new key by listing models, which proves nothing where the list is public.
      const caught = await listModels(entry, { settings, key: "not-a-real-key-123" }).then(() => false, () => true);
      return ["pass", `Listed ${models.length} models without a key. ${caught ? "A wrong key is refused" : "A wrong key isn't caught when connecting"}`];
    } catch (error) {
      const message = messageOf(error);
      if (local) return ["skip", "Not running on this Mac"];
      if (/didn't accept that key/.test(message)) return ["pass", "Answers, and asks for a key"];
      const base = settingsFor(entry).reduce((url, name) => url.replace(`{${name}}`, "0".repeat(32)), entry.baseURL);
      const status = await chatStatus(base);
      return ["400", "401", "402", "403", "422", "429"].includes(status)
        ? ["pass", `Chat answers ${status} without a key. Model list: ${message}`]
        : ["fail", `${message} Chat answered ${status}.`];
    }
  });
}

/** One real conversation through the engine's own Session, in an empty folder, with every action denied. */
async function converse(entry: CatalogEntry, model: string): Promise<[Result, string]> {
  return scratch(async (root) => {
    const session = new Session({
      root, provider: connect(entry), model, tools: [], maxRetries: 0, approve: async () => "deny",
    });
    const limit = setTimeout(() => session.stop(), 300_000);
    const result = await session.send(PROMPT).finally(() => clearTimeout(limit));
    if (result.status !== "completed") return ["fail", `${model}: ${result.status}. ${result.detail ?? ""}`];
    const said = short(result.text, 40);
    return /\bready\b/i.test(result.text) ? ["pass", `${model} said "${said}"`] : ["fail", `${model} said "${said}"`];
  });
}

async function models(): Promise<void> {
  const ollama = CATALOG.find(({ id }) => id === "ollama") as CatalogEntry;
  await check("Ollama", "real model", async () => {
    const listed = await listModels(ollama).catch(() => null);
    if (listed === null) return ["skip", "Ollama isn't running. Start it with ollama serve."];
    const model = listed.find(({ id }) => id === "qwen3.5:9b") ?? listed[0];
    if (!model) return ["skip", "No models that can use tools are installed."];
    return converse(ollama, model.id);
  });

  const kilo = CATALOG.find(({ id }) => id === "kilo") as CatalogEntry;
  await check("Kilo Gateway", "real model", async () => {
    if (args.includes("--no-kilo")) return ["skip", "Left out with --no-kilo"];
    const listed = await listModels(kilo);
    const model = listed.find(({ id }) => id === kilo.suggest);
    if (!model) return ["fail", `${kilo.suggest} isn't listed any more. ${listed.length} models are.`];
    return converse(kilo, model.id);
  });
}

// MCP connectors -------------------------------------------------------------

interface Preset { name: string; url: string; about: string; token: boolean }

/** Read from the page itself, so the check can't drift from what people are offered. */
async function presets(): Promise<Preset[]> {
  const page = await readFile(join(import.meta.dirname, "../web/src/pages/Connections.tsx"), "utf8");
  const block = page.slice(page.indexOf("const PRESETS"), page.indexOf("];", page.indexOf("const PRESETS")));
  return [...block.matchAll(/\{ name: "([^"]+)", url: "([^"]+)", about: "([^"]+)"(, token: "[^"]+")? \}/g)]
    .map(([, name = "", url = "", about = "", token]) => ({ name, url, about, token: token !== undefined }));
}

/** A harmless, read-only call for each connector that needs no account. */
const READ_ONLY: Record<string, [string, Record<string, unknown>]> = {
  "Context7": ["resolve-library-id", { libraryName: "react", query: "How do I use useState?" }],
  "DeepWiki": ["read_wiki_structure", { repoName: "facebook/react" }],
  "Cloudflare docs": ["search_cloudflare_documentation", { query: "Workers KV limits" }],
  "Hugging Face": ["hub_repo_details", { repo_ids: ["google-bert/bert-base-uncased"] }],
};

/** Starts an MCP conversation without any key, as the app's first request does. */
async function initialize(url: string): Promise<{ status: number; challenge: string; body: string }> {
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000),
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "specialise-check", version: "0.1.0" } },
    }),
  });
  const body = await response.text();
  return { status: response.status, challenge: response.headers.get("www-authenticate") ?? "", body };
}

async function json(url: string): Promise<Record<string, unknown> | null> {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20_000), headers: { accept: "application/json" } }).catch(() => null);
  if (!response?.ok) return null;
  const value: unknown = await response.json().catch(() => null);
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : null;
}

/** The same discovery the MCP library does before it registers, stopping short of registering. */
async function discover(url: string, challenge: string) {
  const address = new URL(url);
  const path = address.pathname.replace(/\/$/, "");
  const named = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
  let resource: Record<string, unknown> | null = null;
  for (const candidate of [named, `${address.origin}/.well-known/oauth-protected-resource${path}`, `${address.origin}/.well-known/oauth-protected-resource`]) {
    if (candidate && (resource = await json(candidate))) break;
  }
  const servers = resource?.authorization_servers;
  const issuer = new URL(Array.isArray(servers) && typeof servers[0] === "string" ? servers[0] : address.origin);
  const issuerPath = issuer.pathname.replace(/\/$/, "");
  const candidates = issuerPath
    ? [`/.well-known/oauth-authorization-server${issuerPath}`, `/.well-known/openid-configuration${issuerPath}`, `${issuerPath}/.well-known/openid-configuration`]
    : ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"];
  let server: Record<string, unknown> | null = null;
  for (const candidate of candidates) if ((server = await json(`${issuer.origin}${candidate}`))) break;
  return { resource, server };
}

const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

async function signInPreset({ name, url }: Preset): Promise<[Result, string]> {
  const { status, challenge } = await initialize(url);
  if (status !== 401 || !/^Bearer/i.test(challenge)) return ["fail", `Expected a sign-in request, got ${status}`];
  const { resource, server } = await discover(url, challenge);
  if (!server) return ["fail", "Asks for sign-in but publishes no sign-in details"];
  const authorize = typeof server.authorization_endpoint === "string" ? new URL(server.authorization_endpoint) : null;
  const problems = [
    !authorize || authorize.protocol !== "https:" ? "its sign-in page isn't https" : "",
    typeof server.registration_endpoint !== "string" ? "it doesn't let apps register themselves, so the app's sign-in can't work" : "",
    !list(server.code_challenge_methods_supported).includes("S256") ? "no S256 code challenge" : "",
  ].filter(Boolean);
  const notes = [
    `Sign-in at ${authorize?.host ?? "?"}`,
    resource ? "" : "no resource details, falls back to the service's own address",
    list(server.token_endpoint_auth_methods_supported).includes("none") ? "" : "may want a client secret, which the app's registration doesn't ask for",
  ].filter(Boolean);
  return problems.length > 0 ? ["fail", `${name}: ${problems.join("; ")}`] : ["pass", notes.join("; ")];
}

async function tokenPreset({ name, url }: Preset): Promise<[Result, string]> {
  const { status } = await initialize(url);
  if (status !== 401) return ["fail", `Answered ${status} without a token`];
  // Through the app too, with a made-up token shaped like a real one, which must be refused rather than half-connected.
  const connectors = new Connectors({ store: new Store(":memory:"), keys: new MemoryKeys(), redirectUrl: () => "http://127.0.0.1:1/oauth/callback", changed() {} });
  try {
    await connectors.add({ kind: "http", name, url, token: `ghp_${"0".repeat(36)}` });
    const [info] = connectors.list();
    return info?.state === "failed" && /didn't accept/.test(info.problem ?? "")
      ? ["pass", "Refuses without a token, and the app says a made-up token wasn't accepted"]
      : ["fail", `With a made-up token the app showed ${info?.state}: ${info?.problem ?? ""}`];
  } finally {
    await connectors.closeAll();
  }
}

async function openPreset({ name, url }: Preset): Promise<[Result, string]> {
  const connectors = new Connectors({ store: new Store(":memory:"), keys: new MemoryKeys(), redirectUrl: () => "http://127.0.0.1:1/oauth/callback", changed() {} });
  try {
    await connectors.add({ kind: "http", name, url });
    const [info] = connectors.list() as [ConnectorInfo];
    if (info.state !== "ready") return ["fail", `${info.state}: ${info.problem ?? ""}`];
    const [tool, input] = READ_ONLY[name] ?? [];
    const found = connectors.tools().find(({ spec }) => spec.name.endsWith(`__${tool?.replace(/[^a-zA-Z0-9_-]/g, "_")}`));
    if (!tool || !found) return ["fail", `${info.tools.length} tools, but not ${tool ?? "a known read-only one"}`];
    const prepared = await found.prepare(input, {} as never);
    const output = await prepared.execute("", AbortSignal.timeout(60_000));
    return ["pass", `${info.tools.length} tools. ${tool} gave ${output.length} characters`];
  } finally {
    await connectors.closeAll();
  }
}

async function mcp(): Promise<void> {
  const all = await presets();
  if (all.length === 0) {
    rows.push({ connector: "Connector presets", kind: "MCP", result: "fail", ms: 0, note: "Couldn't read them from Connections.tsx" });
    return;
  }
  await pool(all, 6, (preset) => {
    const open = /no account/.test(preset.about);
    const kind = open ? "MCP, no account" : preset.token ? "MCP, token" : "MCP, sign-in";
    return check(preset.name, kind, () => (open ? openPreset(preset) : preset.token ? tokenPreset(preset) : signInPreset(preset)));
  });

  await check("Command connector (fixture)", "MCP, command", async () => {
    const connectors = new Connectors({ store: new Store(":memory:"), keys: new MemoryKeys(), redirectUrl: () => "http://127.0.0.1:1/oauth/callback", changed() {} });
    try {
      await connectors.add({ kind: "command", name: "Notes", command: process.execPath, args: [join(fixtures, "mcp-server.ts")], env: { NOTES_KEY: "k1" } });
      const shout = connectors.tools().find(({ spec }) => spec.name === "notes__shout");
      if (!shout) return ["fail", connectors.list()[0]?.problem ?? "No tools"];
      const output = await (await shout.prepare({ text: "hi" }, {} as never)).execute("", AbortSignal.timeout(10_000));
      return output.startsWith("HI k1") ? ["pass", `Started, listed ${connectors.tools().length} tools, answered "${output}"`] : ["fail", output];
    } finally {
      await connectors.closeAll();
    }
  });
}

// Coding agents --------------------------------------------------------------

async function claudeCode(info: AgentInfo | undefined): Promise<[Result, string]> {
  if (!info?.installed) return ["skip", `Not installed. ${info?.help ?? ""}`];
  return scratch(async (home) => {
    const work = join(home, "work");
    await mkdir(join(home, "web"), { recursive: true });
    await mkdir(work);
    await writeFile(join(home, "web/index.html"), "<title>check</title>");
    const secret = randomUUID();
    const app = await startApp({
      database: join(home, "app.db"), keys: new MemoryKeys(), settings: { connected: [], values: {} },
      settingsPath: join(home, "settings.json"), port: 0, secret, web: join(home, "web"),
    });
    const call = async (name: string, input: unknown = {}): Promise<unknown> => {
      const response = await fetch(`http://127.0.0.1:${app.port}/api/${name}`, { method: "POST", headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(input) });
      const body = await response.json() as { error?: string };
      if (!response.ok) throw new Error(body.error);
      return body;
    };
    try {
      await call("addProject", { path: work });
      const chat = await call("startChat", { folder: work, agent: "claude-code", provider: null, model: null, text: PROMPT }) as { id: string };
      const deadline = Date.now() + 180_000;
      for (;;) {
        const { events } = await call("readChat", { id: chat.id }) as { events: ChatEvent[] };
        const finished = events.find((event): event is ChatEvent & Extract<EventBody, { type: "run_finished" }> => event.type === "run_finished");
        if (finished) {
          const signedIn = info.signedIn === true;
          if (finished.status === "completed") return ["pass", `Version ${info.version}, signed in, answered`];
          if (!signedIn && /claude auth login/.test(finished.detail ?? "")) return ["pass", `Version ${info.version}, not signed in, and the chat says how to sign in`];
          return ["fail", `${finished.status}: ${finished.detail ?? ""}`];
        }
        if (Date.now() > deadline) return ["fail", "No answer in 3 minutes"];
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    } finally {
      await app.close();
    }
  });
}

async function agents(): Promise<void> {
  const found = await findAgents();
  await check("Claude Code", "coding agent", () => claudeCode(found.find(({ id }) => id === "claude-code")));
  for (const agent of found.filter(({ id }) => id !== "claude-code")) {
    rows.push({
      connector: agent.name, kind: "ACP agent", result: agent.installed ? "pass" : "skip", ms: 0,
      note: agent.installed ? "Installed" : `Not installed${agent.help ? `. ${agent.help}` : ""}`,
    });
  }
  await check("ACP agent (fixture)", "ACP agent", () => scratch(async (folder) => {
    const asked: string[] = [];
    const runner = new AcpRunner({
      folder, rules: () => DEFAULT_RULES, tools: () => [], emit() {}, external: () => null, saveExternal() {},
      ask: async (proposal) => { asked.push(`${proposal.action} ${proposal.target}`); return "once"; },
    }, "Fixture", { command: process.execPath, args: [join(fixtures, "acp-agent.ts")] });
    try {
      const result = await runner.send("go");
      return result.status === "completed" && result.text === "Answer was yes" && asked[0] === "shell npm test"
        ? ["pass", "Started through the real adapter, asked before running npm test, then finished"]
        : ["fail", `${result.status}: ${result.text} ${result.detail ?? ""}`];
    } finally {
      runner.close();
    }
  }));
}

// Run ------------------------------------------------------------------------

const started = performance.now();
if (wanted("providers")) await pool([...CATALOG, CLAUDE], 10, provider);
if (wanted("models")) await models();
if (wanted("mcp")) await mcp();
if (wanted("agents")) await agents();

const headings = ["Connector", "Kind", "Result", "Time", "Note"];
const table = rows.map((row) => [row.connector, row.kind, row.result, row.ms < 1000 ? `${row.ms} ms` : `${(row.ms / 1000).toFixed(1)} s`, row.note]);
const widths = headings.slice(0, 4).map((heading, column) => Math.max(heading.length, ...table.map((cells) => (cells[column] ?? "").length)));
const line = (cells: string[]) => cells.map((cell, column) => (column < 4 ? cell.padEnd(widths[column] ?? 0) : cell)).join("  ").trimEnd();
console.log(line(headings));
console.log(line(widths.map((width) => "-".repeat(width)).concat("-".repeat(4))));
for (const cells of table) console.log(line(cells));

const count = (result: Result) => rows.filter((row) => row.result === result).length;
console.log(`\n${count("pass")} passed, ${count("skip")} skipped, ${count("fail")} failed, in ${((performance.now() - started) / 1000).toFixed(0)} s.`);
process.exitCode = count("fail") > 0 ? 1 : 0;
