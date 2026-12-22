import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { setTimeout as sleep } from "node:timers/promises";
import { Checkpoints } from "./checkpoints.ts";
import { CHARS_PER_TOKEN, CONDENSE_PROMPT, condensed, transcript } from "./condense.ts";
import type { EngineEvent, EngineState, EventBody, ProposedAction, RunStatus } from "./events.ts";
import type { Message, ToolCall, ToolResult } from "./messages.ts";
import { projectNotes } from "./notes.ts";
import { decide, DEFAULT_RULES, type Rule } from "./permissions.ts";
import { notesMessage, systemPrompt } from "./prompt.ts";
import { ProviderError, type ModelEvent, type Provider } from "./provider.ts";
import { CODING_TOOLS } from "./tools/index.ts";
import { defineTool, type Tool } from "./tools/tool.ts";
import { Workspace } from "./workspace.ts";

/** What "allow for session" covers. Reads and commands by their exact target; changes only when identical. */
function approvalKey({ action, target, preview }: ProposedAction): string {
  if (action === "read" || action === "shell") return `${action}\0${target}`;
  return `${action}\0${target}\0${createHash("sha256").update(preview).digest("hex")}`;
}

/** `session` approves this exact action and target until the session ends. */
export type Approval = "once" | "session" | "deny";

export interface SessionOptions {
  root: string;
  provider: Provider;
  model: string;
  /** Asked whenever a rule says so. Must settle or reject when the signal aborts. */
  approve(proposal: ProposedAction, signal: AbortSignal, from: { callId: string; agent?: string }): Promise<Approval>;
  onEvent?(event: EngineEvent): void;
  /** Give a function if the rules can change while the session is open. */
  rules?: readonly Rule[] | (() => readonly Rule[]);
  tools?: readonly Tool[];
  /** A conversation to carry on from, as `history` gave it. */
  history?: readonly Message[];
  /** How many tokens the model can hold, if known. Long conversations are condensed before they reach it. */
  context?: number;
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
const SUB_AGENT_TURNS = 50;
/** Sub-agents running at once. More wait their turn. */
const MAX_AGENTS_AT_ONCE = 4;
/** Sub-agents one task may start in all. */
const MAX_AGENTS_PER_TASK = 12;
/** The same call this many times in a row means the model is stuck. */
const MAX_REPEATS = 5;
/** Condense once this much of the model's memory is in use. */
const FULL_AT = 0.8;
/** Assumed when condensing for a model whose size nobody has told us. */
const SMALL_CONTEXT = 32_000;

interface Parent {
  session: Session;
  id: string;
  runId: string;
}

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
 * request starts with exactly what was sent before. The one exception is
 * condensing it when it would no longer fit in the model's memory.
 */
export class Session {
  readonly #options: SessionOptions;
  #provider: Provider;
  #model: string;
  readonly #workspace: Workspace;
  readonly #parent: Parent | null;
  readonly #checkpoints: Checkpoints;
  readonly #tools: Map<string, Tool>;
  readonly #system: string;
  readonly #rules: () => readonly Rule[];
  /** Exact actions approved for the session. Kept apart from rules so targets are never patterns. */
  readonly #approved: Set<string>;
  readonly #notes: string | null;
  #agentsStarted = 0;
  #agentsRunning = 0;
  readonly #agentQueue: (() => void)[] = [];
  readonly #history: Message[];
  readonly #children = new Map<string, Session>();
  /** Settles when the user has answered everything asked so far, so questions come one at a time. */
  #asking: Promise<void> = Promise.resolve();
  #context: number | undefined;
  /** Tokens in use at the last answer. */
  #used = 0;
  #lastCall = { key: "", times: 0 };
  readonly #steering: string[] = [];
  #state: EngineState = "idle";
  #resume: PromiseWithResolvers<void> | null = null;
  #controller: AbortController | null = null;
  #runId = "";
  #seq = 0;
  #undoNote = "";

  /** `parent` is only for sub-agents, which the session creates itself. */
  constructor(options: SessionOptions, parent?: Parent) {
    this.#parent = parent ?? null;
    this.#checkpoints = parent ? parent.session.#checkpoints : new Checkpoints();
    this.#approved = parent ? parent.session.#approved : new Set();
    this.#history = structuredClone([...(options.history ?? [])]);
    this.#context = options.context;
    this.#options = options;
    this.#provider = options.provider;
    this.#model = options.model;
    this.#workspace = new Workspace(options.root);
    this.#tools = new Map((options.tools ?? CODING_TOOLS).map((tool) => [tool.spec.name, tool]));
    if (!parent) this.#tools.set("delegate", this.#delegateTool());
    const notes = projectNotes(this.#workspace.root);
    this.#notes = notes ? notesMessage(notes) : null;
    this.#system = systemPrompt(this.#workspace.root, {
      subAgent: parent !== undefined,
    });
    const { rules = DEFAULT_RULES } = options;
    this.#rules = typeof rules === "function" ? rules : () => rules;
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
    this.#runId = this.#parent?.runId ?? randomUUID();
    this.#lastCall = { key: "", times: 0 };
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

  /** Changes the model for the next task. The conversation carries on. */
  use(provider: Provider, model: string, context?: number): void {
    if (this.#controller) throw new Error("Stop the current task before changing the model.");
    this.#provider = provider;
    this.#model = model;
    this.#context = context;
  }

  /** Adds guidance to a running task, or to one of its sub-agents. The model sees it before its next step. */
  steer(text: string, agent?: string): void {
    if (agent !== undefined) {
      const child = this.#children.get(agent);
      if (!child) throw new Error("That sub-agent has already finished.");
      return child.steer(text);
    }
    if (!this.#controller) throw new Error("Nothing is running. Use send() instead.");
    this.#steering.push(text);
  }

  /** Holds before the next model request or tool. Work already under way finishes. */
  pause(): void {
    if (this.#controller) this.#resume ??= Promise.withResolvers<void>();
    for (const child of this.#children.values()) child.pause();
  }

  resume(): void {
    this.#resume?.resolve();
    this.#resume = null;
    for (const child of this.#children.values()) child.resume();
  }

  /** Stops everything, or just one sub-agent. The main agent is told and carries on. */
  stop(agent?: string): void {
    const target = agent === undefined ? this : this.#children.get(agent);
    if (target) target.#controller?.abort(new Error("Stopped by the user."));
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
    let justCondensed = false;
    for (let turn = 0; turn < maxTurns; turn += 1) {
      await this.#gate(signal);
      this.#takeSteering();
      if (!justCondensed && await this.#nearlyFull(signal)) await this.#condense(signal);
      let answer: Answer;
      try {
        answer = await this.#ask(this.#history, signal);
      } catch (error) {
        const tooLong = error instanceof ProviderError && error.kind === "too_long";
        if (!tooLong || justCondensed || this.#history.length < 2) throw error;
        await this.#condense(signal);
        justCondensed = true;
        continue;
      }
      justCondensed = false;
      const { message, stop } = answer;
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

  async #contextSize(signal: AbortSignal): Promise<number | undefined> {
    return (await this.#provider.contextSize?.(this.#model, signal).catch(() => undefined)) ?? this.#context;
  }

  async #nearlyFull(signal: AbortSignal): Promise<boolean> {
    if (this.#used === 0 || this.#history.length < 2) return false;
    const context = await this.#contextSize(signal);
    return context !== undefined && this.#used > context * FULL_AT;
  }

  /** Replaces the conversation with a summary of it, written by the same model. */
  async #condense(signal: AbortSignal): Promise<void> {
    const context = await this.#contextSize(signal) ?? SMALL_CONTEXT;
    const text = transcript(this.#history, Math.floor(context * CHARS_PER_TOKEN / 2));
    const { message } = await this.#ask([{ role: "user", text }], signal, true);
    if (message.text.trim() === "") throw new Error("The conversation got too long, and the model couldn't summarise it. Start a new one.");
    this.#history.splice(0, this.#history.length, condensed(message.text, this.#history));
    this.#used = 0;
    this.#emit({ type: "compacted", summary: message.text });
  }

  /** Asks the model once, trying again when the problem is likely to pass. Condensing happens out of sight. */
  async #ask(messages: readonly Message[], signal: AbortSignal, condensing = false): Promise<Answer> {
    const maxRetries = this.#options.maxRetries ?? 3;
    for (let attempt = 1; ; attempt += 1) {
      this.#setState("thinking");
      let shown = false;
      try {
        for await (const event of this.#provider.stream(
          {
            model: this.#model,
            system: condensing ? CONDENSE_PROMPT : this.#system,
            tools: condensing ? [] : [...this.#tools.values()].map((tool) => tool.spec),
            messages: condensing || this.#notes === null ? messages : [{ role: "user", text: this.#notes }, ...messages],
          },
          signal,
        )) {
          signal.throwIfAborted();
          if (event.type === "done") {
            const { usage } = event;
            this.#used = usage ? usage.input + usage.cacheRead + usage.cacheWrite + usage.output : 0;
            this.#emit({ type: "model_answered", model: event.model, usage });
            return event;
          }
          if (condensing) continue;
          if (event.type === "thinking") {
            this.#emit({ type: "thinking", text: event.text });
            continue;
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
      while (results.length < calls.length) {
        const rest = calls.slice(results.length);
        // Sub-agents asked for together work at the same time. Everything else takes turns.
        const other = rest.findIndex((call) => call.name !== "delegate");
        const group = rest.slice(0, other === -1 ? rest.length : Math.max(1, other));
        const settled = await Promise.allSettled(group.map((call) => this.#runCall(call, signal)));
        for (const outcome of settled) {
          if (outcome.status === "rejected") throw outcome.reason;
          results.push(outcome.value);
        }
      }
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
      this.#refuseRepeats(call);
      const prepared = await tool.prepare(call.input, { workspace: this.#workspace, checkpoints: this.#checkpoints, callId: call.id });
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
    const effect = decide(this.#rules(), proposal.action, proposal.target);
    if (effect === "deny") throw new Error("The user's rules don't allow this.");
    const key = approvalKey(proposal);
    const approved = () => this.#approved.has(key);
    if (effect === "allow" || approved()) return;

    const agent = this.#parent?.id;
    const root = this.#parent?.session ?? this;
    const earlier = root.#asking;
    const answered = Promise.withResolvers<void>();
    root.#asking = earlier.then(() => answered.promise);
    this.#setState("awaiting_approval");
    try {
      await untilAborted(earlier, signal);
      if (approved()) return; // The question before this one covered it.
      this.#emit({ type: "approval_requested", callId, proposal });
      const decision = await untilAborted(
        this.#options.approve(proposal, signal, { callId, ...(agent === undefined ? {} : { agent }) }), signal,
      );
      this.#emit({ type: "approval_resolved", callId, decision });
      if (decision === "session" && !proposal.onceOnly) {
        this.#approved.add(key);
      } else if (decision !== "once" && decision !== "session") {
        throw new Error("The user denied this.");
      }
    } finally {
      answered.resolve();
    }
  }

  /** Weaker models can ask for the same thing for ever. */
  #refuseRepeats({ name, input }: ToolCall): void {
    const key = `${name}\0${JSON.stringify(input)}`;
    this.#lastCall = { key, times: key === this.#lastCall.key ? this.#lastCall.times + 1 : 1 };
    if (this.#lastCall.times >= MAX_REPEATS) {
      throw new Error("You've made this exact call several times in a row. Try something different, or tell the user what's blocking you.");
    }
  }

  #delegateTool(): Tool {
    return defineTool({
      name: "delegate",
      description: "Give a self-contained task to a sub-agent with the same tools. It can't see this conversation, so include everything it needs. Returns its report. Calls made together run at the same time, so never give two of them the same files to change.",
      input: z.object({
        title: z.string().min(1).max(80).describe("A few words the user will see"),
        task: z.string().min(1),
      }),
      prepare: async ({ title, task }, { callId }) => ({
        proposal: { action: "agent", target: title, preview: task, reversible: true },
        execute: (runId, signal) => this.#delegate(title, task, callId, runId, signal),
      }),
    });
  }

  async #delegate(title: string, task: string, callId: string, runId: string, signal: AbortSignal): Promise<string> {
    if (this.#agentsStarted >= MAX_AGENTS_PER_TASK) {
      throw new Error(`You've already started ${MAX_AGENTS_PER_TASK} sub-agents for this task, which is the limit. Do the rest yourself.`);
    }
    this.#agentsStarted += 1;
    if (this.#agentsRunning >= MAX_AGENTS_AT_ONCE) {
      // Waits until another sub-agent finishes and hands over its place.
      const turn = Promise.withResolvers<void>();
      this.#agentQueue.push(turn.resolve);
      try {
        await untilAborted(turn.promise, signal);
      } catch (error) {
        const at = this.#agentQueue.indexOf(turn.resolve);
        if (at !== -1) this.#agentQueue.splice(at, 1);
        else this.#releaseAgent();
        throw error;
      }
    } else {
      this.#agentsRunning += 1;
    }
    try {
      return await this.#runAgent(title, task, callId, runId, signal);
    } finally {
      this.#releaseAgent();
    }
  }

  #releaseAgent(): void {
    const next = this.#agentQueue.shift();
    if (next) next();
    else this.#agentsRunning -= 1;
  }

  async #runAgent(title: string, task: string, callId: string, runId: string, signal: AbortSignal): Promise<string> {
    const { history: _history, ...options } = this.#options;
    const id = randomUUID().slice(0, 8);
    const child = new Session({
      ...options, provider: this.#provider, model: this.#model, maxTurns: SUB_AGENT_TURNS,
      ...(this.#context === undefined ? {} : { context: this.#context }),
    }, { session: this, id, runId });
    const stop = () => child.stop();
    this.#children.set(id, child);
    this.#emit({ type: "agent_started", id, callId, title, task, model: this.#model });
    signal.addEventListener("abort", stop, { once: true });
    try {
      const running = child.send(task);
      if (signal.aborted) child.stop();
      if (this.#resume) child.pause();
      const { status, text, detail } = await running;
      signal.throwIfAborted();
      if (status === "completed") return text || "(It finished without a report.)";
      const reason = status === "stopped" ? "The user stopped this sub-agent." : detail ?? "It couldn't finish.";
      throw new Error(text === "" ? reason : `${reason}\n\nIts last words:\n${text}`);
    } finally {
      signal.removeEventListener("abort", stop);
      this.#children.delete(id);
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

  #emit(body: EventBody, agent?: string): void {
    if (this.#parent) return this.#parent.session.#emit(body, this.#parent.id);
    this.#seq += 1;
    this.#options.onEvent?.({
      ...body, seq: this.#seq, runId: this.#runId, at: new Date().toISOString(), ...(agent === undefined ? {} : { agent }),
    });
  }
}
