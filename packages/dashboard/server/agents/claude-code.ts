import type { query as Query, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Checkpoints, commandEnvironment, describeChange, Workspace, type ProposedAction, type RunResult, type Tool } from "@specialise/engine";
import { ExternalRunner, type Host } from "./runner.ts";

/** Settings Claude Code needs to find the user's own sign-in. Everything else is withheld, as for commands. */
const PASSED_ON = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CONFIG_DIR"];
const OURS = "mcp__specialise__";

/** Says what to do when the answer is only that nobody is signed in. */
const explain = (problem: string): string =>
  /log(ged)? ?in|\/login|api key|authenticat/i.test(problem) ? "Claude Code isn't signed in. Run claude auth login in a terminal, then try again." : problem;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Puts one of Claude Code's tool requests in our terms, so the same rules and approvals apply. */
export function propose(name: string, input: Record<string, unknown>, folder: string): ProposedAction {
  const path = text(input.file_path) || text(input.notebook_path) || text(input.path);
  const target = path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path;
  if (name === "Bash") {
    const command = text(input.command);
    return { action: "shell", target: command, preview: command, reversible: false };
  }
  if (name === "Edit") {
    return { action: "edit", target, preview: describeChange(text(input.old_string), text(input.new_string)), reversible: false };
  }
  if (name === "Write") {
    return { action: "edit", target, preview: `Write the whole file\n${describeChange("", text(input.content))}`, reversible: false };
  }
  if (name === "NotebookEdit") return { action: "edit", target, preview: JSON.stringify(input, null, 2), reversible: false };
  if (["Read", "Glob", "Grep", "LS"].includes(name)) {
    return { action: "read", target: target || ".", preview: `${name} ${target || text(input.pattern)}`, reversible: true };
  }
  return { action: "connector", target: `claude-code/${name}`, preview: JSON.stringify(input, null, 2), reversible: false };
}

/** Messages to a running agent, which can keep arriving until it's closed. */
class Inbox implements AsyncIterable<SDKUserMessage> {
  readonly #waiting: SDKUserMessage[] = [];
  #wake = Promise.withResolvers<void>();
  #closed = false;

  add(content: string): void {
    this.#waiting.push({ type: "user", message: { role: "user", content }, parent_tool_use_id: null });
    this.#wake.resolve();
  }
  close(): void {
    this.#closed = true;
    this.#wake.resolve();
  }
  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    for (;;) {
      for (let next = this.#waiting.shift(); next; next = this.#waiting.shift()) yield next;
      if (this.#closed) return;
      await this.#wake.promise;
      this.#wake = Promise.withResolvers<void>();
    }
  }
}

/** Runs the user's own Claude Code, with their own sign-in, and reports it like any other agent. */
export class ClaudeCodeRunner extends ExternalRunner {
  readonly #executable: string;
  readonly #query: typeof Query | undefined;
  #inbox: Inbox | null = null;
  #unanswered = 0;

  constructor(host: Host, executable: string, query?: typeof Query) {
    super(host);
    this.#executable = executable;
    this.#query = query;
  }

  steer(message: string): void {
    if (!this.#inbox) throw new Error("Nothing is running.");
    this.#inbox.add(message);
    this.#unanswered += 1;
    this.host.emit({ type: "steered", text: message });
  }

  /** Offers our connectors, deploys and DNS drafts to Claude Code. They're checked here, not by it. */
  #server(tools: Tool[], signal: AbortSignal) {
    const server = new Server({ name: "specialise", version: "0.1.0" }, { capabilities: { tools: {} } });
    const env = { workspace: new Workspace(this.host.folder), checkpoints: new Checkpoints() };
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: tools.map(({ spec }) => ({ name: spec.name, description: spec.description, inputSchema: { type: "object" as const, ...spec.inputSchema } })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }, { requestId }) => {
      const answer = (output: string, isError = false) => ({ content: [{ type: "text" as const, text: output }], isError });
      try {
        const tool = tools.find(({ spec }) => spec.name === params.name);
        if (!tool) return answer("There is no such tool.", true);
        const callId = `specialise-${requestId}`;
        const prepared = await tool.prepare(params.arguments ?? {}, { ...env, callId });
        const refused = await this.check(prepared.proposal, signal, { callId });
        return refused ? answer(refused, true) : answer(await prepared.execute("", signal));
      } catch (error) {
        return answer(error instanceof Error ? error.message : String(error), true);
      }
    });
    return server;
  }

  protected async run(prompt: string, signal: AbortSignal): Promise<RunResult> {
    const query = this.#query ?? (await import("@anthropic-ai/claude-agent-sdk")).query;
    const { host } = this;
    const inbox = new Inbox();
    this.#inbox = inbox;
    this.#unanswered = 1;
    inbox.add(prompt);
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    const env = commandEnvironment();
    for (const name of ["CI", "NO_COLOR"]) delete env[name];
    for (const name of PASSED_ON) if (process.env[name]) env[name] = process.env[name];

    const external = host.external();
    const tools = host.tools();
    const agents = new Set<string>();
    let answer = "";
    let result: RunResult = { status: "failed", text: "", detail: "Claude Code ended without an answer." };
    try {
      const running = query({
        prompt: inbox,
        options: {
          cwd: host.folder, env, abortController: controller, pathToClaudeCodeExecutable: this.#executable,
          settingSources: ["user", "project", "local"], systemPrompt: { type: "preset", preset: "claude_code" },
          includePartialMessages: true, disallowedTools: ["AskUserQuestion"],
          ...(tools.length === 0 ? {} : {
            mcpServers: { specialise: { type: "sdk" as const, name: "specialise", instance: this.#server(tools, signal) as never } },
          }),
          ...(external === null ? {} : { resume: external }),
          canUseTool: async (name, input, { toolUseID, agentID }) => {
            if (name.startsWith(OURS)) return { behavior: "allow", updatedInput: input }; // Checked when it reaches our server.
            const from = { callId: toolUseID, ...(agentID !== undefined && agents.has(agentID) ? { agent: agentID } : {}) };
            const refused = await this.check(propose(name, input, host.folder), signal, from);
            return refused === null ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: refused };
          },
        },
      });
      for await (const message of running) {
        if (message.type === "system" && message.subtype === "init") host.saveExternal(message.session_id);
        else if (message.type === "stream_event" && message.parent_tool_use_id === null) {
          const { event } = message;
          if (event.type !== "content_block_delta") continue;
          if (event.delta.type === "text_delta") {
            answer += event.delta.text;
            host.emit({ type: "text", text: event.delta.text });
          } else if (event.delta.type === "thinking_delta") host.emit({ type: "thinking", text: event.delta.thinking });
        } else if (message.type === "assistant") {
          const agent = message.parent_tool_use_id ?? undefined;
          for (const block of message.message.content) {
            if (block.type === "text" && agent !== undefined) host.emit({ type: "text", text: block.text }, agent);
            if (block.type !== "tool_use") continue;
            const input = (block.input ?? {}) as Record<string, unknown>;
            host.emit({ type: "tool_requested", call: { id: block.id, name: block.name, input } }, agent);
            if (block.name === "Task" || block.name === "Agent") {
              agents.add(block.id);
              host.emit({
                type: "agent_started", id: block.id, callId: block.id, title: text(input.description) || "Sub-agent",
                task: text(input.prompt), model: text(input.model) || message.message.model,
              });
              host.emit({ type: "state", state: "thinking" }, block.id);
            } else if (!block.name.startsWith(OURS)) {
              host.emit({ type: "tool_started", callId: block.id, proposal: propose(block.name, input, host.folder) }, agent);
            }
            host.emit({ type: "state", state: "running_tool" }, agent);
          }
        } else if (message.type === "user" && Array.isArray(message.message.content)) {
          const agent = message.parent_tool_use_id ?? undefined;
          for (const block of message.message.content) {
            if (block.type !== "tool_result") continue;
            const output = typeof block.content === "string" ? block.content
              : (block.content ?? []).map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join("\n");
            if (agents.has(block.tool_use_id)) host.emit({ type: "run_finished", status: block.is_error ? "failed" : "completed" }, block.tool_use_id);
            host.emit({ type: "tool_finished", callId: block.tool_use_id, output, isError: block.is_error ?? false }, agent);
            host.emit({ type: "state", state: "thinking" }, agent);
          }
        } else if (message.type === "result") {
          const { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite } = message.usage;
          host.emit({ type: "model_answered", model: Object.keys(message.modelUsage)[0] ?? "claude", usage: { input, output, cacheRead: cacheRead ?? 0, cacheWrite: cacheWrite ?? 0 } });
          if (message.subtype !== "success") result = { status: message.subtype === "error_max_turns" ? "limit" : "failed", text: answer, detail: message.errors.join("\n") || "Claude Code couldn't finish." };
          else if (message.is_error) result = { status: "failed", text: "", detail: explain(message.result) };
          else result = { status: "completed", text: message.result };
          // Guidance sent while it worked gets its own answer, so wait for that too.
          this.#unanswered -= 1;
          if (this.#unanswered <= 0 || result.status !== "completed") inbox.close();
        }
      }
      return result;
    } catch (error) {
      throw new Error(explain(error instanceof Error ? error.message : String(error)), { cause: error });
    } finally {
      signal.removeEventListener("abort", onAbort);
      inbox.close();
      this.#inbox = null;
    }
  }
}
