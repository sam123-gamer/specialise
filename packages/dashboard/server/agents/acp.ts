import { spawn, type ChildProcess } from "node:child_process";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { commandEnvironment, describeChange, type RunResult } from "@specialise/engine";
import { resolvePath } from "./paths.ts";
import { terminate, track } from "./process.ts";
import { digest, ExternalRunner, plain, type Guarded, type Host } from "./runner.ts";

export interface Command { command: string; args: string[]; /** Added to the filtered environment. */ env?: Record<string, string> }

const START_MS = 60_000;

/** Puts an agent's request in our terms. Agents describe their own actions, so this shows what they claim. Every path they touch is judged. */
export async function propose(call: acp.ToolCallUpdate, folder: string): Promise<Guarded> {
  const title = call.title ?? "Use a tool";
  const diffs = (call.content ?? []).filter((part) => part.type === "diff");
  const shownIn = new Map<string, string>();
  const resolved = async (paths: readonly string[]) => {
    const found = await Promise.all(paths.map((path) => resolvePath(folder, path)));
    paths.forEach((path, index) => shownIn.set(path, found[index]?.shown ?? path));
    return { targets: [...new Set(found.map(({ shown }) => shown))], ask: found.some(({ ask }) => ask) };
  };
  if (diffs.length > 0) {
    const { targets, ask } = await resolved(diffs.map((diff) => diff.path));
    return {
      action: "edit", target: targets.join(", "), targets, ask, reversible: false, fingerprint: digest(diffs),
      preview: diffs.map((diff) => `${diffs.length > 1 ? `${shownIn.get(diff.path) ?? diff.path}\n` : ""}${describeChange(diff.oldText ?? "", diff.newText)}`).join("\n\n"),
    };
  }
  const paths = (call.locations ?? []).map(({ path }) => path);
  const raw = call.rawInput === undefined || call.rawInput === null ? "" : JSON.stringify(call.rawInput, null, 2);
  if (call.kind === "execute") {
    const command = (call.rawInput as { command?: unknown } | null | undefined)?.command;
    const line = Array.isArray(command) ? command.join(" ") : typeof command === "string" ? command : title;
    return { action: "shell", target: line, preview: line, reversible: false };
  }
  if (paths.length > 0 && (call.kind === "read" || call.kind === "search")) {
    const { targets, ask } = await resolved(paths);
    // A search returns file contents and we can't tell which files it covers, so each different one is asked about.
    const search = call.kind === "search" ? { ask: true, fingerprint: digest([title, call.rawInput]), preview: raw ? `${title}\n${raw}` : title } : { ask, preview: title };
    return { action: "read", target: targets.join(", ") || ".", targets, reversible: true, ...search };
  }
  if (paths.length > 0 && ["edit", "delete", "move"].includes(call.kind ?? "")) {
    const { targets, ask } = await resolved(paths);
    return { action: "edit", target: targets.join(", "), targets, ask, preview: [title, raw].filter(Boolean).join("\n"), reversible: false, fingerprint: digest([call.kind, paths, call.rawInput]) };
  }
  return { action: "connector", target: `agent/${title}`, preview: raw || title, reversible: false, fingerprint: digest([title, call.rawInput]) };
}

const contentText = (content: readonly acp.ToolCallContent[] | null | undefined): string =>
  (content ?? []).map((part) => (part.type === "content" && part.content.type === "text" ? part.content.text : "")).filter(Boolean).join("\n");

/** Runs any agent that speaks the Agent Client Protocol, such as OpenCode or Gemini CLI. */
export class AcpRunner extends ExternalRunner {
  readonly #name: string;
  readonly #command: Command;
  #child: ChildProcess | null = null;
  #connection: acp.ClientConnection | null = null;
  #sessionId = "";
  #signal: AbortSignal | null = null;
  #answer = "";
  readonly #started = new Set<string>();
  /** Updates are handled one at a time, in order, because working out a path takes a moment. */
  #updates: Promise<void> = Promise.resolve();

  constructor(host: Host, name: string, command: Command) {
    super(host);
    this.#name = name;
    this.#command = command;
  }

  steer(): void {
    throw new Error(`${this.#name} can't take guidance while it works. Stop it first, then send your message.`);
  }

  override close(): void {
    super.close();
    this.#connection?.close();
    if (this.#child) terminate(this.#child, { group: true });
    this.#child = null;
    this.#connection = null;
  }

  async #connect(): Promise<acp.ClientConnection> {
    if (this.#connection && !this.#connection.signal.aborted) return this.#connection;
    const { command, args, env } = this.#command;
    if (this.#child) terminate(this.#child, { group: true });
    // Detached gives it a process group of its own, so closing also ends what it started.
    const child = spawn(command, args, { cwd: this.host.folder, env: { ...commandEnvironment(), ...env }, stdio: ["pipe", "pipe", "ignore"], detached: process.platform !== "win32" });
    track(child);
    const failed = new Promise<never>((_, reject) => {
      child.once("error", () => reject(new Error(`${this.#name} couldn't be started. Check that it's installed.`)));
      child.once("exit", (code) => reject(new Error(`${this.#name} closed unexpectedly${code ? ` with code ${code}` : ""}. Run it once in a terminal to check it's signed in.`)));
    });
    failed.catch(() => {});
    this.#child = child;
    const stream = acp.ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>);
    const connection = acp.client({ name: "specialise" })
      .onRequest(acp.methods.client.session.requestPermission, ({ params }) => this.#permission(params))
      .onNotification(acp.methods.client.session.update, ({ params }) => { this.#updates = this.#updates.then(() => this.#update(params.update)).catch(() => undefined); })
      .connect(stream);
    this.#connection = connection;
    const timeout = AbortSignal.timeout(START_MS);
    const late = new Promise<never>((_, reject) => timeout.addEventListener("abort", () => reject(new Error(`${this.#name} didn't respond.`)), { once: true }));
    try {
      const begin = async () => {
        await connection.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: "specialise", version: "0.1.0" },
        });
        const { sessionId } = await connection.agent.request(acp.methods.agent.session.new, { cwd: this.host.folder, mcpServers: [] });
        this.#sessionId = sessionId;
      };
      await Promise.race([begin(), failed, late]);
    } catch (error) {
      this.#connection = null;
      connection.close();
      terminate(child, { group: true });
      this.#child = null;
      throw /auth/i.test(error instanceof Error ? error.message : "")
        ? new Error(`${this.#name} isn't signed in. Open it once in a terminal and sign in, then try again.`) : error;
    }
    return connection;
  }

  async #permission({ toolCall, options }: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> {
    const signal = this.#signal;
    if (!signal || signal.aborted) return { outcome: { outcome: "cancelled" } };
    const refused = await this.check(await propose(toolCall, this.host.folder), signal, { callId: toolCall.toolCallId })
      .catch(() => "stopped");
    if (signal.aborted) return { outcome: { outcome: "cancelled" } };
    // Only ever pick the one-time option: lasting permission is ours to remember, so it can be taken back.
    const option = options.find(({ kind }) => kind === (refused === null ? "allow_once" : "reject_once"));
    return { outcome: option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } };
  }

  async #update(update: acp.SessionUpdate): Promise<void> {
    const { host } = this;
    if (!this.controller) return;
    if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
      this.#answer += update.content.text;
      host.emit({ type: "text", text: update.content.text });
    } else if (update.sessionUpdate === "agent_thought_chunk" && update.content.type === "text") {
      host.emit({ type: "thinking", text: update.content.text });
    } else if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      const id = update.toolCallId;
      if (!this.#started.has(id)) {
        this.#started.add(id);
        host.emit({ type: "tool_requested", call: { id, name: update.title ?? "tool", input: update.rawInput ?? {} } });
        host.emit({ type: "state", state: "running_tool" });
      }
      if (update.title || (update.content?.length ?? 0) > 0) host.emit({ type: "tool_started", callId: id, proposal: plain(await propose(update, host.folder)) });
      if (update.status === "completed" || update.status === "failed") {
        const raw = update.rawOutput === undefined || update.rawOutput === null ? "" : typeof update.rawOutput === "string" ? update.rawOutput : JSON.stringify(update.rawOutput, null, 2);
        host.emit({ type: "tool_finished", callId: id, output: contentText(update.content) || raw, isError: update.status === "failed" });
        host.emit({ type: "state", state: "thinking" });
      }
    }
  }

  protected async run(prompt: string, signal: AbortSignal): Promise<RunResult> {
    this.#signal = signal;
    this.#answer = "";
    const connection = await this.#connect();
    const cancel = () => void connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: this.#sessionId }).catch(() => {});
    if (signal.aborted) return { status: "stopped", text: "" };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const { stopReason } = await connection.agent.request(acp.methods.agent.session.prompt, {
        sessionId: this.#sessionId, prompt: [{ type: "text", text: prompt }],
      });
      await this.#updates;
      if (stopReason === "refusal") return { status: "refused", text: this.#answer, detail: `${this.#name} declined this request.` };
      if (stopReason === "max_tokens" || stopReason === "max_turn_requests") return { status: "limit", text: this.#answer, detail: `${this.#name} reached its limit.` };
      return { status: stopReason === "cancelled" ? "stopped" : "completed", text: this.#answer };
    } finally {
      signal.removeEventListener("abort", cancel);
      this.#signal = null;
    }
  }
}
