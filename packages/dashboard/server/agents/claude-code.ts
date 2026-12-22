import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Checkpoints, describeChange, isSensitive, Workspace, type RunResult, type Tool } from "@specialise/engine";
import { claudeEnvironment } from "./known.ts";
import { resolveAll, safeGlob } from "./paths.ts";
import { terminate } from "./process.ts";
import { digest, ExternalRunner, plain, type Guarded, type Host } from "./runner.ts";

const OURS = "mcp__specialise__";
const APPROVE = "approve";

/** Says what to do when the answer is only that nobody is signed in. */
const explain = (problem: string): string =>
  /log(ged)? ?in|\/login|api key|authenticat/i.test(problem) ? "Claude Code isn't signed in. Run claude auth login in a terminal, then try again." : problem;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Puts one of Claude Code's tool requests in our terms, so the same rules and approvals apply. Paths are followed to where they really lead. */
export async function propose(name: string, input: Record<string, unknown>, folder: string): Promise<Guarded> {
  const raw = text(input.file_path) || text(input.notebook_path) || text(input.path);
  if (name === "Bash" || name === "PowerShell") {
    const command = text(input.command);
    return { action: "shell", target: command, preview: command, reversible: false };
  }
  if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(name)) {
    const { targets, ask } = await resolveAll(folder, [raw]);
    const target = targets[0] ?? raw;
    const preview = name === "Edit" ? describeChange(text(input.old_string), text(input.new_string))
      : name === "Write" ? `Write the whole file\n${describeChange("", text(input.content))}` : JSON.stringify(input, null, 2);
    return { action: "edit", target, preview, reversible: false, ask, fingerprint: digest([name, target, input]) };
  }
  if (["Read", "Glob", "Grep", "LS"].includes(name)) {
    // No path means the project root.
    const { targets, ask } = await resolveAll(folder, [raw]);
    const target = targets[0] ?? ".";
    const pattern = text(input.pattern);
    const glob = text(input.glob);
    // A filter that aims at secrets, or at somewhere else, is judged like the file itself.
    const elsewhere = (value: string) => value !== "" && (isSensitive(value) || isAbsolute(value) || value.split("/").includes(".."));
    let risky = false;
    if (name === "Grep") {
      // Matching lines can be secrets. Other modes still answer questions about them, unless a filter rules secret files out.
      const type = text(input.type);
      const narrowed = (glob !== "" && safeGlob(glob)) || (type !== "" && safeGlob(`*.${type}`))
        || (target !== "." && (await stat(resolve(folder, target)).then((info) => info.isFile(), () => false)));
      risky = input.output_mode === "content" || elsewhere(glob) || !narrowed;
    } else if (name === "Glob") risky = elsewhere(pattern) || !safeGlob(pattern);
    const searching = name === "Grep" || name === "Glob";
    return {
      action: "read", target, reversible: true, ask: ask || risky,
      preview: `${name} ${target === "." ? pattern || "." : target}${searching && risky ? `\n${JSON.stringify(input, null, 2)}` : ""}`,
      // Allowing one such search for the session mustn't allow a different one.
      ...(risky ? { fingerprint: digest([name, target, input]) } : {}),
    };
  }
  return { action: "connector", target: `claude-code/${name}`, preview: JSON.stringify(input, null, 2), reversible: false, fingerprint: digest([name, input]) };
}

/**
 * Ask rules beat allow rules from every source, so the user's own `permissions.allow` can't skip our approval.
 * The sandbox setting matters too: with it on, Claude Code runs sandboxed commands despite a bare Bash ask rule.
 * See code.claude.com/docs/en/permissions.
 */
const SETTINGS = JSON.stringify({
  permissions: { ask: ["Read", "Glob", "Grep", "LS", "Bash", "PowerShell", "Edit", "Write", "MultiEdit", "NotebookEdit", "WebFetch"] },
  sandbox: { autoAllowBashIfSandboxed: false },
});

/** Built-in tools that would act without one of our approvals, or that need a person at a terminal. */
const UNMAPPED = ["AskUserQuestion", "EnterWorktree", "ExitWorktree", "CronCreate", "CronDelete", "CronList", "RemoteTrigger", "ScheduleWakeup", "PushNotification"];

interface Block {
  type: string; id?: string; name?: string; input?: unknown; text?: string; thinking?: string;
  tool_use_id?: string; content?: unknown; is_error?: boolean;
}
/** One line of Claude Code's stream-json output. Only the parts we read. */
interface Line {
  type: string; subtype?: string; session_id?: string; parent_tool_use_id?: string | null;
  event?: { type?: string; delta?: { type?: string; text?: string; thinking?: string } };
  message?: { model?: string; content?: string | Block[] };
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
  modelUsage?: Record<string, unknown>; is_error?: boolean; result?: string; errors?: string[];
}

const parseLine = (raw: string): Line | null => {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string" ? (value as Line) : null;
  } catch { return null; }
};

const outputOf = (content: unknown): string =>
  typeof content === "string" ? content
    : Array.isArray(content) ? content.map((part: { type?: string; text?: string }) => (part.type === "text" ? part.text ?? "" : `[${part.type}]`)).join("\n") : "";

/** A project's own .mcp.json must not be able to stand in for our server. */
async function refuseCollision(folder: string): Promise<void> {
  const raw = await readFile(join(folder, ".mcp.json"), "utf8").catch(() => "");
  if (raw === "") return;
  let servers: unknown;
  try { servers = (JSON.parse(raw) as { mcpServers?: unknown }).mcpServers; } catch { return; }
  if (typeof servers === "object" && servers !== null && "specialise" in servers) {
    throw new Error("This project's .mcp.json defines a server named specialise, which is the name SPECIALISE uses. Rename it, then try again.");
  }
}

/** Runs the user's own, unmodified claude program with their own sign-in. Their plan pays, and no key or token is read or copied. */
export class ClaudeCodeRunner extends ExternalRunner {
  readonly #executable: string;
  #child: ChildProcessWithoutNullStreams | null = null;
  #unanswered = 0;

  constructor(host: Host, executable: string) {
    super(host);
    this.#executable = executable;
  }

  steer(message: string): void {
    if (!this.#child?.stdin.writable) throw new Error("Nothing is running.");
    this.#send(this.#child, message);
    this.#unanswered += 1;
    this.host.emit({ type: "steered", text: message });
  }

  #send(child: ChildProcessWithoutNullStreams, content: string): void {
    child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`);
  }

  /** Our connectors, deploys and DNS drafts, plus the question Claude Code asks before each action. Everything is checked here, not by it. */
  #mcp(tools: Tool[], signal: AbortSignal) {
    const folder = this.host.folder;
    const env = { workspace: new Workspace(folder), checkpoints: new Checkpoints() };
    const build = () => {
      const server = new Server({ name: "specialise", version: "0.1.0" }, { capabilities: { tools: {} } });
      server.setRequestHandler(ListToolsRequestSchema, () => ({
        tools: [
          ...tools.map(({ spec }) => ({ name: spec.name, description: spec.description, inputSchema: { type: "object" as const, ...spec.inputSchema } })),
          {
            name: APPROVE, description: "Asks the user whether Claude Code may use a tool.",
            inputSchema: { type: "object" as const, properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } }, required: ["tool_name", "input"] },
          },
        ],
      }));
      server.setRequestHandler(CallToolRequestSchema, async ({ params }, { requestId }) => {
        const answer = (output: string, isError = false) => ({ content: [{ type: "text" as const, text: output }], isError });
        try {
          if (params.name === APPROVE) {
            const args = (params.arguments ?? {}) as { tool_name?: unknown; input?: unknown; tool_use_id?: unknown };
            const name = text(args.tool_name);
            const input = typeof args.input === "object" && args.input !== null ? (args.input as Record<string, unknown>) : {};
            // Only our own tools, which are checked again when they reach us. --strict-mcp-config keeps any other server from using the name.
            if (tools.some(({ spec }) => name === `${OURS}${spec.name}`)) return answer(JSON.stringify({ behavior: "allow", updatedInput: input }));
            const callId = text(args.tool_use_id) || `claude-${requestId}`;
            const refused = await this.check(await propose(name, input, folder), signal, { callId });
            return answer(JSON.stringify(refused === null ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: refused }));
          }
          const tool = tools.find(({ spec }) => spec.name === params.name);
          if (!tool) return answer("There is no such tool.", true);
          const callId = `specialise-${requestId}`;
          const prepared = await tool.prepare(params.arguments ?? {}, { ...env, callId });
          const refused = await this.check({ ...prepared.proposal, fingerprint: digest([params.name, params.arguments ?? {}]) }, signal, { callId });
          return refused ? answer(refused, true) : answer(await prepared.execute("", signal));
        } catch (error) {
          return answer(error instanceof Error ? error.message : String(error), true);
        }
      });
      return server;
    };
    const token = randomBytes(24).toString("hex");
    const http: HttpServer = createServer((request, response) => {
      const given = Buffer.from(request.headers.authorization?.replace(/^Bearer /, "") ?? "");
      const ours = Buffer.from(token);
      if (request.method !== "POST" || given.length !== ours.length || !timingSafeEqual(given, ours)) {
        response.writeHead(401).end();
        return;
      }
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const server = build();
        const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
        response.on("close", () => { void transport.close(); void server.close(); });
        let body: unknown;
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { response.writeHead(400).end(); return; }
        void server.connect(transport).then(() => transport.handleRequest(request, response, body)).catch(() => { if (!response.headersSent) response.writeHead(500).end(); });
      });
    });
    return new Promise<{ config: string; close(): void }>((resolve, reject) => {
      http.once("error", reject);
      http.listen(0, "127.0.0.1", () => {
        const { port } = http.address() as AddressInfo;
        const config = JSON.stringify({ mcpServers: { specialise: { type: "http", url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: `Bearer ${token}` } } } });
        resolve({ config, close: () => { http.closeAllConnections(); http.close(); } });
      });
    });
  }

  protected async run(prompt: string, signal: AbortSignal): Promise<RunResult> {
    const { host } = this;
    const env = claudeEnvironment();
    // Their plan pays. A key left in the environment would quietly bill an API account instead.
    for (const name of ["CI", "NO_COLOR", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) delete env[name];
    const external = host.external();
    await refuseCollision(host.folder);
    const mcp = await this.#mcp(host.tools(), signal);
    // The token stays out of the command line, where any process on the computer could read it.
    const private_ = await mkdtemp(join(tmpdir(), "specialise-mcp-"));
    const configPath = join(private_, "mcp.json");
    const cleanup = async () => { mcp.close(); await rm(private_, { recursive: true, force: true }).catch(() => undefined); };
    let args: string[];
    try {
      await writeFile(configPath, mcp.config, { mode: 0o600 });
      args = [
        "-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose", "--include-partial-messages",
        // Only our server and the user's own sign-in settings count; project files can't loosen the rules or add servers.
        "--permission-mode", "default", "--setting-sources", "user", "--strict-mcp-config", "--mcp-config", configPath,
        // Reads would otherwise skip the prompt, and so would anything the user's own settings allow. Our rules answer instead.
        "--settings", SETTINGS,
        "--permission-prompt-tool", `${OURS}${APPROVE}`, "--disallowedTools", UNMAPPED.join(","),
        ...(external === null ? [] : ["--resume", external]),
      ];
    } catch (error) {
      await cleanup();
      throw error;
    }
    const child = spawn(this.#executable, args, { cwd: host.folder, env, stdio: ["pipe", "pipe", "pipe"] });
    this.#child = child;
    this.#unanswered = 1;
    const agents = new Set<string>();
    let answer = "";
    let errors = "";
    let result: RunResult = { status: "failed", text: "", detail: "Claude Code ended without an answer." };
    const onAbort = () => terminate(child);
    signal.addEventListener("abort", onAbort, { once: true });
    child.stderr.on("data", (chunk: Buffer) => { errors = (errors + chunk.toString()).slice(-2000); });
    child.stdin.on("error", () => undefined);
    const exited = new Promise<number | null>((resolve) => {
      child.once("error", (error) => { errors += error.message; resolve(null); });
      child.once("close", (code) => resolve(code));
    });
    this.#send(child, prompt);
    try {
      for await (const raw of createInterface({ input: child.stdout })) {
        const message = parseLine(raw);
        if (!message) continue;
        if (message.type === "system" && message.subtype === "init" && message.session_id) host.saveExternal(message.session_id);
        else if (message.type === "stream_event" && !message.parent_tool_use_id) {
          const { event } = message;
          if (event?.type !== "content_block_delta" || !event.delta) continue;
          if (event.delta.type === "text_delta" && event.delta.text) {
            answer += event.delta.text;
            host.emit({ type: "text", text: event.delta.text });
          } else if (event.delta.type === "thinking_delta" && event.delta.thinking) host.emit({ type: "thinking", text: event.delta.thinking });
        } else if (message.type === "assistant" && Array.isArray(message.message?.content)) {
          const agent = message.parent_tool_use_id ?? undefined;
          for (const block of message.message.content) {
            if (block.type === "text" && agent !== undefined && block.text) host.emit({ type: "text", text: block.text }, agent);
            if (block.type !== "tool_use" || !block.id || !block.name) continue;
            const input = typeof block.input === "object" && block.input !== null ? (block.input as Record<string, unknown>) : {};
            host.emit({ type: "tool_requested", call: { id: block.id, name: block.name, input } }, agent);
            if (block.name === "Task" || block.name === "Agent") {
              agents.add(block.id);
              host.emit({
                type: "agent_started", id: block.id, callId: block.id, title: text(input.description) || "Sub-agent",
                task: text(input.prompt), model: text(input.model) || message.message.model || "claude",
              });
              host.emit({ type: "state", state: "thinking" }, block.id);
            } else if (!block.name.startsWith(OURS)) {
              host.emit({ type: "tool_started", callId: block.id, proposal: plain(await propose(block.name, input, host.folder)) }, agent);
            }
            host.emit({ type: "state", state: "running_tool" }, agent);
          }
        } else if (message.type === "user" && Array.isArray(message.message?.content)) {
          const agent = message.parent_tool_use_id ?? undefined;
          for (const block of message.message.content) {
            if (block.type !== "tool_result" || !block.tool_use_id) continue;
            if (agents.has(block.tool_use_id)) host.emit({ type: "run_finished", status: block.is_error ? "failed" : "completed" }, block.tool_use_id);
            host.emit({ type: "tool_finished", callId: block.tool_use_id, output: outputOf(block.content), isError: block.is_error ?? false }, agent);
            host.emit({ type: "state", state: "thinking" }, agent);
          }
        } else if (message.type === "result") {
          const usage = message.usage ?? {};
          host.emit({
            type: "model_answered", model: Object.keys(message.modelUsage ?? {})[0] ?? "claude",
            usage: { input: usage.input_tokens ?? 0, output: usage.output_tokens ?? 0, cacheRead: usage.cache_read_input_tokens ?? 0, cacheWrite: usage.cache_creation_input_tokens ?? 0 },
          });
          if (message.subtype !== "success") result = { status: message.subtype === "error_max_turns" ? "limit" : "failed", text: answer, detail: message.errors?.join("\n") || "Claude Code couldn't finish." };
          else if (message.is_error) result = { status: "failed", text: "", detail: explain(message.result ?? "") };
          else result = { status: "completed", text: message.result ?? "" };
          // Guidance sent while it worked gets its own answer, so wait for that too.
          this.#unanswered -= 1;
          if (this.#unanswered <= 0 || result.status !== "completed") child.stdin.end();
        }
      }
      const code = await exited;
      if (result.detail === "Claude Code ended without an answer." && errors.trim()) result = { ...result, detail: explain(errors.trim()) };
      else if (code === null && errors) result = { ...result, detail: explain(errors) };
      return result;
    } finally {
      signal.removeEventListener("abort", onAbort);
      child.stdin.end();
      terminate(child);
      await cleanup();
      this.#child = null;
    }
  }
}
