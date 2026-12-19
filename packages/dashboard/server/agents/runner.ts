import { randomUUID } from "node:crypto";
import { decide, type Approval, type EventBody, type ProposedAction, type Rule, type RunResult, type Tool } from "@specialise/engine";

/** Whatever does the work in a chat: our engine, or another company's agent. */
export interface Runner {
  send(prompt: string): Promise<RunResult>;
  steer(text: string, agent?: string): void;
  pause(): void;
  resume(): void;
  stop(agent?: string): void;
  undo(): Promise<unknown>;
  close(): void;
}

export interface Host {
  folder: string;
  emit(body: EventBody, agent?: string): void;
  ask(proposal: ProposedAction, signal: AbortSignal, from: { callId: string; agent?: string }): Promise<Approval>;
  rules(): readonly Rule[];
  tools(): Tool[];
  /** The agent's own id for this conversation, if it has one to go back to. */
  external(): string | null;
  saveExternal(id: string): void;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The parts every connected agent shares: one run at a time, stopping, and our rules. */
export abstract class ExternalRunner implements Runner {
  protected readonly host: Host;
  protected controller: AbortController | null = null;
  readonly #approved = new Set<string>();

  constructor(host: Host) {
    this.host = host;
  }

  protected abstract run(prompt: string, signal: AbortSignal): Promise<RunResult>;
  abstract steer(text: string): void;
  close(): void {
    this.stop();
  }

  async send(prompt: string): Promise<RunResult> {
    if (this.controller) throw new Error("This chat is already working.");
    const controller = new AbortController();
    this.controller = controller;
    this.host.emit({ type: "run_started", prompt });
    this.host.emit({ type: "state", state: "thinking" });
    let result: RunResult;
    try {
      result = await this.run(prompt, controller.signal);
      if (controller.signal.aborted) result = { status: "stopped", text: result.text };
    } catch (error) {
      result = controller.signal.aborted ? { status: "stopped", text: "" } : { status: "failed", text: "", detail: messageOf(error) };
    }
    this.controller = null;
    this.host.emit({ type: "state", state: "idle" });
    this.host.emit({ type: "run_finished", status: result.status, ...(result.detail === undefined ? {} : { detail: result.detail }) });
    return result;
  }

  stop(): void {
    this.controller?.abort(new Error("Stopped by the user."));
  }
  pause(): void {
    throw new Error("This agent can't be paused. You can stop it instead.");
  }
  resume(): void {}
  async undo(): Promise<unknown> {
    throw new Error("Undo only covers SPECIALISE's own engine. Use Git to undo this agent's changes.");
  }

  /** Applies the same rules as our engine. Returns null if allowed, or the reason it isn't. */
  protected async check(proposal: ProposedAction, signal: AbortSignal, from: { callId?: string; agent?: string } = {}): Promise<string | null> {
    const effect = decide(this.host.rules(), proposal.action, proposal.target);
    if (effect === "deny") return "The user's rules don't allow this.";
    const key = `${proposal.action}\0${proposal.target}`;
    if (effect === "allow" || this.#approved.has(key)) return null;
    const { callId = randomUUID(), agent } = from;
    this.host.emit({ type: "state", state: "awaiting_approval" }, agent);
    this.host.emit({ type: "approval_requested", callId, proposal }, agent);
    const decision = await this.host.ask(proposal, signal, { callId, ...(agent === undefined ? {} : { agent }) });
    this.host.emit({ type: "approval_resolved", callId, decision }, agent);
    this.host.emit({ type: "state", state: "running_tool" }, agent);
    if (decision === "session" && !proposal.onceOnly) this.#approved.add(key);
    return decision === "once" || decision === "session" ? null : "The user denied this.";
  }
}
