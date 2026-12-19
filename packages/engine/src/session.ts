import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Checkpoints } from "./checkpoints.ts";
import type { EngineEvent, EngineState, EventBody, ProposedAction, RunStatus } from "./events.ts";
import type { Message, ToolCall, ToolResult } from "./messages.ts";
import { decide, DEFAULT_RULES, type Rule } from "./permissions.ts";
import { systemPrompt } from "./prompt.ts";
import { ProviderError, type ModelEvent, type Provider } from "./provider.ts";
import { CODING_TOOLS } from "./tools/index.ts";
import type { Tool } from "./tools/tool.ts";
import { Workspace } from "./workspace.ts";

/** `session` approves this exact action and target until the session ends. */
export type Approval = "once" | "session" | "deny";

export interface SessionOptions {
  root: string;
  provider: Provider;
  model: string;
  /** Asked whenever a rule says so. Must settle or reject when the signal aborts. */
  approve(proposal: ProposedAction, signal: AbortSignal): Promise<Approval>;
  onEvent?(event: EngineEvent): void;
  rules?: readonly Rule[];
  tools?: readonly Tool[];
  maxTurns?: number;
  maxRetries?: number;
  retryDelayMs?: number;
}

export interface RunResult {
  status: RunStatus;
  text: string;
  detail?: string;
}

type Answer = Extract<ModelEvent, { type: "done" }>;

const MAX_CUT_OFF = 3;
const MAX_RETRY_WAIT_MS = 60_000;

/** Settles with the promise, or rejects as soon as the signal aborts. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  const onAbort = () => reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * One conversation with one agent. History is only ever added to, so every
 * request starts with exactly what was sent before.
 */
export class Session {
  readonly #options: SessionOptions;
  readonly #workspace: Workspace;
  readonly #checkpoints = new Checkpoints();
  readonly #tools: Map<string, Tool>;
  readonly #system: string;
  readonly #rules: readonly Rule[];
  /** Exact actions approved for the session. Kept apart from rules so targets are never patterns. */
  readonly #approved = new Set<string>();
  readonly #history: Message[] = [];
  readonly #steering: string[] = [];
  #state: EngineState = "idle";
  #resume: PromiseWithResolvers<void> | null = null;
  #controller: AbortController | null = null;
  #runId = "";
  #seq = 0;
  #undoNote = "";

  constructor(options: SessionOptions) {
    this.#options = options;
    this.#workspace = new Workspace(options.root);
    this.#tools = new Map((options.tools ?? CODING_TOOLS).map((tool) => [tool.spec.name, tool]));
    this.#system = systemPrompt(this.#workspace.root);
    this.#rules = [...(options.rules ?? DEFAULT_RULES)];
  }

  get state(): EngineState {
    return this.#state;
  }

  get history(): readonly Message[] {
    return this.#history;
  }

  /** Runs until the model finishes, the user stops it, or it can't go on. */
  async send(prompt: string): Promise<RunResult> {
    if (this.#controller) throw new Error("This session is already running. Use steer() instead.");
    const controller = new AbortController();
    this.#controller = controller;
    this.#runId = randomUUID();
    this.#emit({ type: "run_started", prompt });
    this.#history.push({ role: "user", text: this.#undoNote + prompt });
    this.#undoNote = "";

    let result: RunResult;
    try {
      result = await this.#loop(controller.signal);
    } catch (error) {
      result = controller.signal.aborted
        ? { status: "stopped", text: "" }
        : { status: "failed", text: "", detail: messageOf(error) };
    }
    // Guidance that arrived too late to use belongs to the next run, not to nobody.
    for (const text of this.#steering.splice(0)) this.#history.push({ role: "user", text });
    this.#controller = null;
    this.#resume?.resolve();
    this.#resume = null;
    this.#setState("idle");
    const { status, detail } = result;
    this.#emit({ type: "run_finished", status, ...(detail === undefined ? {} : { detail }) });
    return result;
  }

  /** Adds guidance to a running task. The model sees it before its next step. */
  steer(text: string): void {
    if (!this.#controller) throw new Error("Nothing is running. Use send() instead.");
    this.#steering.push(text);
  }

  /** Holds before the next model request or tool. Work already under way finishes. */
  pause(): void {
    if (this.#controller) this.#resume ??= Promise.withResolvers<void>();
  }

  resume(): void {
    this.#resume?.resolve();
    this.#resume = null;
  }

  stop(): void {
    this.#controller?.abort(new Error("Stopped by the user."));
  }

  /** Puts back files changed by the latest run, except any edited since. */
  async undo(): Promise<{ restored: string[]; skipped: string[] }> {
    if (this.#controller) throw new Error("Stop the current task before undoing.");
    const undone = await this.#checkpoints.undoLast();
    const { restored, skipped } = undone ?? { restored: [], skipped: [] };
    if (restored.length > 0) {
      this.#undoNote += `[The user undid your changes to: ${restored.join(", ")}]\n\n`;
    }
    this.#emit({ type: "undone", restored, skipped });
    return { restored, skipped };
  }

  async #loop(signal: AbortSignal): Promise<RunResult> {
    const maxTurns = this.#options.maxTurns ?? 100;
    let cutOff = 0;
    for (let turn = 0; turn < maxTurns; turn += 1) {
      await this.#gate(signal);
      this.#takeSteering();
      const { message, stop } = await this.#ask(signal);
      if (message.text !== "" || message.calls.length > 0) this.#history.push(message);

      if (stop === "refusal" || stop === "length") {
        // The last call may be incomplete even if it looks valid, so none of them run.
        this.#refuseCalls(message.calls, "Your answer was cut off, so this didn't run. Try again in smaller steps.");
        if (stop === "refusal") {
          return { status: "refused", text: message.text, detail: "The model declined this request." };
        }
        cutOff += 1;
        if (message.calls.length > 0 && cutOff < MAX_CUT_OFF) continue;
        return { status: "limit", text: message.text, detail: "The answer reached the model's length limit." };
      }
      cutOff = 0;

      if (message.calls.length === 0) {
        if (this.#steering.length > 0) continue;
        return { status: "completed", text: message.text };
      }
      await this.#runCalls(message.calls, signal);
    }
    return { status: "limit", text: "", detail: `Stopped after ${maxTurns} turns.` };
  }

  /** Asks the model once, trying again when the problem is likely to pass. */
  async #ask(signal: AbortSignal): Promise<Answer> {
    const maxRetries = this.#options.maxRetries ?? 3;
    for (let attempt = 1; ; attempt += 1) {
      this.#setState("thinking");
      let shown = false;
      try {
        for await (const event of this.#options.provider.stream(
          {
            model: this.#options.model,
            system: this.#system,
            tools: [...this.#tools.values()].map((tool) => tool.spec),
            messages: this.#history,
          },
          signal,
        )) {
          signal.throwIfAborted();
          if (event.type === "done") {
            this.#emit({ type: "model_answered", model: event.model, usage: event.usage });
            return event;
          }
          shown = true;
          this.#emit({ type: "text", text: event.text });
        }
        throw new ProviderError("network", "The answer ended early.");
      } catch (error) {
        if (shown) this.#emit({ type: "turn_discarded" });
        signal.throwIfAborted();
        if (!(error instanceof ProviderError) || !error.retryable || attempt > maxRetries) throw error;
        const backoff = (this.#options.retryDelayMs ?? 1000) * 2 ** (attempt - 1);
        const delayMs = Math.max(error.retryAfterMs ?? 0, backoff * (1 + Math.random() / 4));
        if (delayMs > MAX_RETRY_WAIT_MS) throw error;
        this.#emit({ type: "retrying", reason: error.message, attempt, delayMs: Math.round(delayMs) });
        await sleep(delayMs, undefined, { signal });
      }
    }
  }

  /** Every call gets a result, even after a stop. Providers reject history without one. */
  async #runCalls(calls: readonly ToolCall[], signal: AbortSignal): Promise<void> {
    const results: ToolResult[] = [];
    try {
      for (const call of calls) results.push(await this.#runCall(call, signal));
    } finally {
      for (const call of calls.slice(results.length)) {
        results.push(this.#finished(call.id, "The user stopped the task. This may not have finished.", true));
      }
      this.#history.push({ role: "tool", results });
    }
  }

  async #runCall(call: ToolCall, signal: AbortSignal): Promise<ToolResult> {
    await this.#gate(signal);
    this.#emit({ type: "tool_requested", call });
    try {
      if (call.malformed !== undefined) throw new Error("The arguments weren't valid JSON. Send them again.");
      const tool = this.#tools.get(call.name);
      if (!tool) throw new Error(`There is no tool called ${call.name}.`);
      const prepared = await tool.prepare(call.input, { workspace: this.#workspace, checkpoints: this.#checkpoints });
      await this.#authorise(call.id, prepared.proposal, signal);
      await this.#gate(signal);
      this.#setState("running_tool");
      this.#emit({ type: "tool_started", callId: call.id, proposal: prepared.proposal });
      return this.#finished(call.id, await prepared.execute(this.#runId, signal), false);
    } catch (error) {
      signal.throwIfAborted();
      return this.#finished(call.id, messageOf(error), true);
    }
  }

  /** The only way to a tool. Returns if allowed, throws if not. */
  async #authorise(callId: string, proposal: ProposedAction, signal: AbortSignal): Promise<void> {
    const effect = decide(this.#rules, proposal.action, proposal.target);
    if (effect === "deny") throw new Error("The user's rules don't allow this.");
    if (effect === "allow" || this.#approved.has(`${proposal.action}\0${proposal.target}`)) return;

    this.#setState("awaiting_approval");
    this.#emit({ type: "approval_requested", callId, proposal });
    const decision = await untilAborted(this.#options.approve(proposal, signal), signal);
    this.#emit({ type: "approval_resolved", callId, decision });
    if (decision === "session") {
      this.#approved.add(`${proposal.action}\0${proposal.target}`);
    } else if (decision !== "once") {
      throw new Error("The user denied this.");
    }
  }

  #refuseCalls(calls: readonly ToolCall[], reason: string): void {
    if (calls.length === 0) return;
    this.#history.push({ role: "tool", results: calls.map((call) => this.#finished(call.id, reason, true)) });
  }

  #finished(callId: string, output: string, isError: boolean): ToolResult {
    this.#emit({ type: "tool_finished", callId, output, isError });
    return { callId, output, isError };
  }

  #takeSteering(): void {
    for (const text of this.#steering.splice(0)) {
      this.#history.push({ role: "user", text });
      this.#emit({ type: "steered", text });
    }
  }

  async #gate(signal: AbortSignal): Promise<void> {
    while (this.#resume) {
      this.#setState("paused");
      await untilAborted(this.#resume.promise, signal);
    }
    signal.throwIfAborted();
  }

  #setState(state: EngineState): void {
    if (state === this.#state) return;
    this.#state = state;
    this.#emit({ type: "state", state });
  }

  #emit(body: EventBody): void {
    this.#seq += 1;
    this.#options.onEvent?.({ ...body, seq: this.#seq, runId: this.#runId, at: new Date().toISOString() });
  }
}
