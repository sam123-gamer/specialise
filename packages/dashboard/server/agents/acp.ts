import { spawn, type ChildProcess } from "node:child_process";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { commandEnvironment, describeChange, type ProposedAction, type RunResult } from "@specialise/engine";
import { ExternalRunner, type Host } from "./runner.ts";

export interface Command { command: string; args: string[] }

const START_MS = 60_000;

/** Puts an agent's request in our terms. Agents describe their own actions, so this shows what they claim. */
export function propose(call: acp.ToolCallUpdate, folder: string): ProposedAction {
  const title = call.title ?? "Use a tool";
  const shown = (path: string) => (path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path);
  const diffs = (call.content ?? []).filter((part) => part.type === "diff");
  if (diffs.length > 0) {
    return {
      action: "edit", target: shown(diffs[0]?.path ?? ""), reversible: false,
      preview: diffs.map((diff) => `${diffs.length > 1 ? `${shown(diff.path)}\n` : ""}${describeChange(diff.oldText ?? "", diff.newText)}`).join("\n\n"),
    };
  }
  const path = call.locations?.[0]?.path;
  const raw = call.rawInput === undefined || call.rawInput === null ? "" : JSON.stringify(call.rawInput, null, 2);
  if (call.kind === "execute") {
    const command = (call.rawInput as { command?: unknown } | null | undefined)?.command;
    const line = Array.isArray(command) ? command.join(" ") : typeof command === "string" ? command : title;
    return { action: "shell", target: line, preview: line, reversible: false };
  }
  if (path !== undefined && (call.kind === "read" || call.kind === "search")) return { action: "read", target: shown(path) || ".", preview: title, reversible: true };
  if (path !== undefined && ["edit", "delete", "move"].includes(call.kind ?? "")) {
    return { action: "edit", target: shown(path), preview: [title, raw].filter(Boolean).join("\n"), reversible: false };
  }
  return { action: "connector", target: `agent/${title}`, preview: raw || title, reversible: false };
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
    this.#child?.kill();
    this.#connection = null;
  }

  async #connect(): Promise<acp.ClientConnection> {
    if (this.#connection && !this.#connection.signal.aborted) return this.#connection;
    const { command, args } = this.#command;
    const child = spawn(command, args, { cwd: this.host.folder, env: commandEnvironment(), stdio: ["pipe", "pipe", "ignore"] });
    const failed = new Promise<never>((_, reject) => {
      child.once("error", () => reject(new Error(`${this.#name} couldn't be started. Check that it's installed.`)));
      child.once("exit", (code) => reject(new Error(`${this.#name} closed unexpectedly${code ? ` with code ${code}` : ""}. Run it once in a terminal to check it's signed in.`)));
    });
    failed.catch(() => {});
    this.#child = child;
    const stream = acp.ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>);
    const connection = acp.client({ name: "specialise" })
      .onRequest(acp.methods.client.session.requestPermission, ({ params }) => this.#permission(params))
      .onNotification(acp.methods.client.session.update, ({ params }) => this.#update(params.update))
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
      child.kill();
      throw /auth/i.test(error instanceof Error ? error.message : "")
        ? new Error(`${this.#name} isn't signed in. Open it once in a terminal and sign in, then try again.`) : error;
    }
    return connection;
  }

  async #permission({ toolCall, options }: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> {
    const signal = this.#signal;
    if (!signal || signal.aborted) return { outcome: { outcome: "cancelled" } };
    const refused = await this.check(propose(toolCall, this.host.folder), signal, { callId: toolCall.toolCallId })
      .catch(() => "stopped");
    if (signal.aborted) return { outcome: { outcome: "cancelled" } };
    // Only ever pick the one-time option: lasting permission is ours to remember, so it can be taken back.
    const option = options.find(({ kind }) => kind === (refused === null ? "allow_once" : "reject_once"));
    return { outcome: option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } };
  }

  #update(update: acp.SessionUpdate): void {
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
      if (update.title || (update.content?.length ?? 0) > 0) host.emit({ type: "tool_started", callId: id, proposal: propose(update, host.folder) });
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
      if (stopReason === "refusal") return { status: "refused", text: this.#answer, detail: `${this.#name} declined this request.` };
      if (stopReason === "max_tokens" || stopReason === "max_turn_requests") return { status: "limit", text: this.#answer, detail: `${this.#name} reached its limit.` };
      return { status: stopReason === "cancelled" ? "stopped" : "completed", text: this.#answer };
    } finally {
      signal.removeEventListener("abort", cancel);
      this.#signal = null;
    }
  }
}
