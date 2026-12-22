import { randomUUID } from "node:crypto";
import type { Approval as Decision, EventBody, ProposedAction, Rule, Tool } from "@specialise/engine";
import type { Approval, Chat, ChatEvent, Live } from "../shared/types.ts";
import { withMemory } from "@specialise/engine";
import { AcpRunner } from "./agents/acp.ts";
import { ClaudeCodeRunner } from "./agents/claude-code.ts";
import { EngineRunner, type ModelChoice } from "./agents/engine.ts";
import { abilitiesOf, acpCommand, agentName, findCommand } from "./agents/known.ts";
import type { Host, Runner } from "./agents/runner.ts";
import type { Store } from "./store.ts";

export interface ChatsOptions {
  store: Store;
  broadcast(message: Live): void;
  rules(): readonly Rule[];
  /** Tools beyond coding: connectors, deploys and DNS drafts. */
  tools(chat: Chat): Tool[];
  model(provider: string, model: string): Promise<ModelChoice>;
}

interface Open {
  chat: Chat;
  runner: Runner | null;
  /** The provider and model the runner was made with. */
  using: string;
  n: number;
  /** Text still arriving, by agent. It's saved as one event once it's whole. */
  partial: Map<string, ChatEvent & { type: "text" }>;
}

const MAIN = "";

const DOING: Record<ProposedAction["action"], string> = {
  read: "Reading", edit: "Changing", shell: "Running", agent: "Sub-agent:", connector: "Using", deploy: "Deploying", dns: "Looking at DNS for",
};

/** The first line of the task, shortened between words. */
export function titleFrom(text: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  if (line.length <= 70) return line || "New chat";
  return `${line.slice(0, 70).replace(/\s+\S*$/, "")}…`;
}

/** Every conversation, and the agents working in them. */
export class Chats {
  onCompleted?: (id: string) => void;
  readonly #options: ChatsOptions;
  readonly #open = new Map<string, Open>();
  readonly #approvals = new Map<string, { approval: Approval; decide(decision: Decision): void }>();

  constructor(options: ChatsOptions) {
    this.#options = options;
    for (const chat of options.store.chats()) {
      const interrupted = chat.status === "running";
      if (interrupted) Object.assign(chat, { state: "idle", status: "interrupted", subAgents: [] });
      this.#open.set(chat.id, { chat, runner: null, using: "", n: options.store.lastEvent(chat.id), partial: new Map() });
      if (interrupted) options.store.saveChat(chat);
    }
  }

  list(): Chat[] {
    return [...this.#open.values()].map(({ chat }) => chat).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }

  approvals(): Approval[] {
    return [...this.#approvals.values()].map(({ approval }) => approval);
  }

  #get(id: string): Open {
    const open = this.#open.get(id);
    if (!open) throw new Error("That chat was deleted.");
    return open;
  }

  get(id: string): Chat {
    return this.#get(id).chat;
  }

  /** The whole conversation so far. `n` is the last event it includes. */
  read(id: string): { events: ChatEvent[]; n: number } {
    const open = this.#get(id);
    return { events: [...this.#options.store.events(id), ...open.partial.values()].sort((a, b) => a.n - b.n), n: open.n };
  }

  create(input: { folder: string; agent: string; provider: string | null; model: string | null }): Chat {
    const now = new Date().toISOString();
    const chat: Chat = {
      ...input, id: randomUUID(), title: "New chat", state: "idle", status: "new", doing: "", createdAt: now, updatedAt: now,
      tokensIn: 0, tokensOut: 0, subAgents: [], abilities: abilitiesOf(input.agent),
    };
    this.#open.set(chat.id, { chat, runner: null, using: "", n: 0, partial: new Map() });
    this.#save(chat);
    return chat;
  }

  #save(chat: Chat): void {
    chat.updatedAt = new Date().toISOString();
    this.#options.store.saveChat(chat);
    this.#options.broadcast({ type: "chat", chat });
  }

  async #runner(open: Open): Promise<Runner> {
    const { chat } = open;
    const { store } = this.#options;
    const using = `${chat.provider}\0${chat.model}`;
    if (open.runner && (chat.agent !== "engine" || open.using === using)) return open.runner;
    const host: Host = {
      folder: chat.folder,
      emit: (body, agent) => this.#emit(open, body, agent),
      ask: (proposal, signal, from) => this.#ask(chat, proposal, signal, from),
      shellMode: () => store.setting("shellMode", "standard"),
      rules: () => this.#options.rules(),
      tools: () => this.#options.tools(chat),
      external: () => store.external(chat.id),
      saveExternal: (id) => store.saveExternal(chat.id, id),
    };
    if (chat.agent === "engine") {
      if (chat.provider === null || chat.model === null) throw new Error("Choose a model first.");
      const choice = await this.#options.model(chat.provider, chat.model);
      if (open.runner) (open.runner as EngineRunner).use(choice);
      else open.runner = new EngineRunner(host, choice, store.history(chat.id), (history) => store.saveHistory(chat.id, history));
      open.using = using;
    } else if (chat.agent === "claude-code") {
      const command = await findCommand("claude");
      if (!command) throw new Error("Claude Code isn't installed on this computer.");
      open.runner = new ClaudeCodeRunner(host, command);
    } else open.runner = new AcpRunner(host, agentName(chat.agent), await acpCommand(chat.agent));
    return open.runner;
  }

  /** Starts a task, or adds guidance to the one that's running. */
  async send(id: string, text: string, agent?: string): Promise<void> {
    const open = this.#get(id);
    const { chat } = open;
    if (chat.status === "running") return open.runner?.steer(text, agent);
    if (agent !== undefined) throw new Error("That sub-agent has finished.");
    const message = withMemory(chat.agent, chat.folder, text);
    chat.status = "running"; // Set before anything slow, so a second message can't start a second task.
    let runner: Runner;
    try {
      runner = await this.#runner(open);
    } catch (error) {
      chat.status = "failed";
      this.#save(chat);
      throw error;
    }
    if (chat.title === "New chat") chat.title = titleFrom(text);
    this.#save(chat);
    this.#options.store.log("task", chat.title, text, id);
    void runner.send(message).catch((error: unknown) => {
      this.#emit(open, { type: "run_finished", status: "failed", detail: error instanceof Error ? error.message : String(error) });
    });
  }

  stop(id: string, agent?: string): void { this.#get(id).runner?.stop(agent); }
  pause(id: string): void { this.#get(id).runner?.pause(); }
  resume(id: string): void { this.#get(id).runner?.resume(); }

  stopAll(): void {
    for (const { runner } of this.#open.values()) runner?.stop();
  }

  async undo(id: string): Promise<void> {
    const { runner } = this.#get(id);
    if (!runner) throw new Error("Undo lasts until the app closes, and this chat hasn't changed anything since it opened.");
    await runner.undo();
  }

  setModel(id: string, provider: string, model: string): void {
    const { chat } = this.#get(id);
    if (chat.status === "running") throw new Error("Stop the task before changing the model.");
    Object.assign(chat, { provider, model });
    this.#save(chat);
  }

  remove(id: string): void {
    const open = this.#get(id);
    open.runner?.close();
    this.#open.delete(id);
    this.#options.store.removeChat(id);
    this.#options.broadcast({ type: "chat_removed", id });
  }

  /** Stops everything and gives it a moment to tidy up. */
  async closeAll(): Promise<void> {
    for (const { runner } of this.#open.values()) runner?.close();
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && this.list().some(({ status }) => status === "running")) await new Promise((resolve) => setTimeout(resolve, 50));
  }

  answer(approvalId: string, decision: Decision): void {
    const waiting = this.#approvals.get(approvalId);
    if (!waiting) throw new Error("That question was already answered, or the task was stopped.");
    waiting.decide(decision);
    const { chatId, proposal } = waiting.approval;
    this.#options.store.log("approval", `${decision === "deny" ? "Denied" : "Allowed"}: ${proposal.action} ${proposal.target}`.slice(0, 300), proposal.preview, chatId);
  }

  #ask(chat: Chat, proposal: ProposedAction, signal: AbortSignal, from: { callId: string; agent?: string }): Promise<Decision> {
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const settle = () => {
        this.#approvals.delete(id);
        signal.removeEventListener("abort", onAbort);
        this.#options.broadcast({ type: "approvals", approvals: this.approvals() });
      };
      const onAbort = () => {
        settle();
        reject(signal.reason);
      };
      if (signal.aborted) return reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      this.#approvals.set(id, {
        approval: { id, chatId: chat.id, ...from, proposal, askedAt: new Date().toISOString() },
        decide(decision) {
          settle();
          resolve(decision);
        },
      });
      this.#options.broadcast({ type: "approvals", approvals: this.approvals() });
    });
  }

  #emit(open: Open, body: EventBody, agent?: string): void {
    const { chat, partial } = open;
    const { store, broadcast } = this.#options;
    if (!this.#open.has(chat.id)) return; // Deleted while it was stopping.
    open.n += 1;
    const event = { ...body, n: open.n, seq: open.n, runId: "", at: new Date().toISOString(), ...(agent === undefined ? {} : { agent }) } as ChatEvent;
    broadcast({ type: "event", chatId: chat.id, event });
    if (event.type === "thinking") return; // Only worth seeing as it happens.

    const from = agent ?? MAIN;
    if (event.type === "text") {
      const soFar = partial.get(from);
      if (soFar) soFar.text += event.text;
      else partial.set(from, { ...event });
      return;
    }
    const whole = partial.get(from);
    if (whole && event.type !== "state") {
      partial.delete(from);
      if (event.type !== "turn_discarded") store.addEvent(chat.id, whole);
    }
    if (event.type !== "state" && event.type !== "turn_discarded") store.addEvent(chat.id, event);
    if (this.#summarise(chat, event)) this.#save(chat);
    if (event.type === "run_finished" && !event.agent && event.status === "completed") this.onCompleted?.(chat.id);
  }

  /** Keeps the one-line summary of a chat current. Returns whether anything changed. */
  #summarise(chat: Chat, event: ChatEvent): boolean {
    const child = event.agent === undefined ? undefined : chat.subAgents.find(({ id }) => id === event.agent);
    switch (event.type) {
      case "state":
        if (child) child.state = event.state;
        else if (event.agent === undefined) chat.state = event.state;
        return true;
      case "agent_started":
        chat.subAgents.push({ id: event.id, title: event.title, state: "thinking" });
        return true;
      case "tool_started":
        if (event.agent === undefined) chat.doing = `${DOING[event.proposal.action]} ${event.proposal.target}`.split("\n")[0]?.slice(0, 120) ?? "";
        return true;
      case "model_answered":
        if (!event.usage) return false;
        chat.tokensIn += event.usage.input + event.usage.cacheRead + event.usage.cacheWrite;
        chat.tokensOut += event.usage.output;
        this.#options.store.addUsage(event.usage.input + event.usage.cacheRead + event.usage.cacheWrite, event.usage.output);
        return true;
      case "run_finished":
        if (event.agent !== undefined) {
          chat.subAgents = chat.subAgents.filter(({ id }) => id !== event.agent);
          return true;
        }
        this.#options.store.addRun(event.status);
        Object.assign(chat, { status: event.status, state: "idle", doing: event.detail ?? "", subAgents: [] });
        if (event.status === "failed") this.#options.store.log("failure", chat.title, event.detail ?? "", chat.id);
        return true;
      default:
        return false;
    }
  }
}
