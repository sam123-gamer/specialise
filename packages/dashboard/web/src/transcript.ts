import type { PlanStep, ProposedAction, RunStatus } from "@specialise/engine";
import type { ChatEvent } from "../../shared/types.ts";

export type Item = { key: number; version: number } & (
  | { type: "user"; text: string; guidance: boolean }
  | { type: "answer"; text: string }
  | { type: "note"; text: string; tone: "info" | "bad"; more?: string }
  | {
    type: "tool"; callId: string; name: string; proposal?: ProposedAction; output?: string; failed: boolean; startedAt: string; /** When it began running, after any approval. */ ranAt?: string; endedAt?: string;
    agent?: { id: string; title: string; task: string; startedAt: string; items: Item[] };
  }
);
type Tool = Extract<Item, { type: "tool" }>;

/** One task the user asked for: from their message to the agent's last word. */
export interface Run {
  /** The key of the user's message that started it. */
  key: number;
  prompt: string;
  startedAt: string;
  endedAt?: string;
  status?: RunStatus;
  /** Steps that failed, not counting ones the user said no to. */
  failed: number;
  /** Whether it changed files, and whether Undo has put them back since. */
  edited: boolean;
  undone: boolean;
  /** What Undo did to this task's files, once it has been used. */
  undoResult?: { restored: number; skipped: number };
  /** Each file it changed, with the lines added and removed, counted from the changes themselves. */
  files: { path: string; added: number; removed: number }[];
}

export const DENIED = "The user denied this.";

const ENDINGS: Record<string, string> = {
  stopped: "Stopped.", refused: "The model declined this request.", limit: "It reached a limit before finishing.", failed: "It couldn't finish.",
};

/** Turns a chat's events into what's shown, whether they're being replayed or arriving now. */
export class Transcript {
  readonly items: Item[] = [];
  readonly runs: Run[] = [];
  plan: PlanStep[] = [];
  /** What the main agent is thinking right now. */
  thinking = "";
  /** The last event included. */
  n = 0;
  readonly #lists = new Map<string | undefined, Item[]>([[undefined, this.items]]);
  readonly #plans = new Map<string, PlanStep[]>();

  apply(event: ChatEvent): void {
    this.n = Math.max(this.n, event.n);
    const list = this.#lists.get(event.agent) ?? this.items;
    const add = (item: Record<string, unknown>) => void list.push({ key: event.n, version: 0, ...item } as unknown as Item);
    const last = list.at(-1);
    const tool = (callId: string) => list.findLast((item): item is Tool => item.type === "tool" && item.callId === callId);
    if (event.agent === undefined && event.type !== "thinking" && event.type !== "state") this.thinking = "";

    switch (event.type) {
      case "run_started":
        if (event.agent === undefined) {
          add({ type: "user", text: event.prompt, guidance: false });
          this.runs.push({ key: event.n, prompt: event.prompt, startedAt: event.at, failed: 0, edited: false, undone: false, files: [] });
        }
        break;
      case "steered": add({ type: "user", text: event.text, guidance: true }); break;
      case "thinking": if (event.agent === undefined) this.thinking = (this.thinking + event.text).slice(-600); break;
      case "text":
        if (last?.type === "answer") {
          last.text += event.text;
          last.version += 1;
        } else add({ type: "answer", text: event.text });
        break;
      case "turn_discarded": if (last?.type === "answer") list.pop(); break;
      case "retrying": add({ type: "note", tone: "info", text: `${event.reason} Trying again in ${Math.ceil(event.delayMs / 1000)} seconds.` }); break;
      case "compacted": add({ type: "note", tone: "info", text: "The conversation was getting long, so it was condensed.", more: event.summary }); break;
      case "tool_requested": {
        const steps = planFrom(event.call.name, event.call.input);
        if (steps && event.agent === undefined) this.#plans.set(event.call.id, steps);
        add({ type: "tool", callId: event.call.id, name: event.call.name, failed: false, startedAt: event.at });
        break;
      }
      case "agent_started": {
        const item = tool(event.callId);
        if (!item) break;
        item.agent = { id: event.id, title: event.title, task: event.task, startedAt: event.at, items: [] };
        item.version += 1;
        this.#lists.set(event.id, item.agent.items);
        break;
      }
      case "approval_requested":
      case "tool_started": {
        const item = tool(event.callId);
        if (item) Object.assign(item, { proposal: event.proposal, ...(event.type === "tool_started" ? { ranAt: event.at } : {}), version: item.version + 1 });
        break;
      }
      case "tool_finished": {
        const item = tool(event.callId);
        if (item) Object.assign(item, { output: event.output, failed: event.isError, endedAt: event.at, version: item.version + 1 });
        const run = this.runs.at(-1);
        if (run && event.isError && event.output !== DENIED) run.failed += 1;
        if (run && !event.isError && item?.proposal?.action === "edit") {
          run.edited = true;
          const { added, removed } = countLines(item.proposal.preview);
          const file = run.files.find(({ path }) => path === item.proposal?.target);
          if (file) { file.added += added; file.removed += removed; } else run.files.push({ path: item.proposal.target, added, removed });
        }
        const steps = this.#plans.get(event.callId);
        if (steps && !event.isError) this.plan = steps;
        break;
      }
      case "run_finished":
        if (event.agent === undefined) {
          const run = this.runs.at(-1);
          if (run) Object.assign(run, { endedAt: event.at, status: event.status });
        }
        if (event.status !== "completed" && event.agent === undefined) {
          add({ type: "note", tone: event.status === "stopped" ? "info" : "bad", text: event.detail ?? ENDINGS[event.status] });
        }
        break;
      case "undone": {
        // Undo works on the latest task that changed files and hasn't been undone. Once it has run, nothing of that task is left to undo.
        const run = this.runs.findLast(({ edited, undone }) => edited && !undone);
        if (run) { run.undone = true; run.undoResult = { restored: event.restored.length, skipped: event.skipped.length }; }
        const left = event.skipped.length === 1 ? `${event.skipped[0]} changed after the agent edited it, so it was left alone.`
          : event.skipped.length > 1 ? `${event.skipped.join(", ")} changed after the agent edited them, so they were left alone.` : "";
        const parts = [event.restored.length > 0 ? `Put back ${event.restored.join(", ")}.` : "", left].filter(Boolean);
        add({ type: "note", tone: "info", text: parts.length > 0 ? parts.join(" ") : "Nothing left to undo." });
        break;
      }
    }
    // A sub-agent's items live inside its tool, so that tool has to be drawn again too.
    if (event.agent !== undefined) {
      const owner = this.items.find((item): item is Tool => item.type === "tool" && item.agent?.id === event.agent);
      if (owner) owner.version += 1;
    }
  }
}

function countLines(diff: string): { added: number; removed: number } {
  let added = 0, removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
  }
  return { added, removed };
}

function planFrom(name: string, input: unknown): PlanStep[] | null {
  if (name === "update_plan") {
    const { steps } = (input ?? {}) as { steps?: unknown };
    return Array.isArray(steps) ? steps as PlanStep[] : null;
  }
  if (name === "TodoWrite") { // Claude Code's own version of a plan.
    const { todos } = (input ?? {}) as { todos?: { content?: string; status?: string }[] };
    return Array.isArray(todos) ? todos.map(({ content = "", status }) => ({
      text: content, status: status === "completed" ? "done" : status === "in_progress" ? "active" : "pending",
    })) : null;
  }
  return null;
}
