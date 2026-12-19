import type { ToolCall, Usage } from "./messages.ts";
import type { Action } from "./permissions.ts";

export type EngineState = "idle" | "thinking" | "awaiting_approval" | "running_tool" | "paused";

export type RunStatus =
  /** The model finished its answer. */
  | "completed"
  /** The user stopped it. */
  | "stopped"
  /** The model declined the request. */
  | "refused"
  /** It reached the turn limit or the length limit of one answer. */
  | "limit"
  | "failed";

/** What the user is asked to approve: the exact action, its target and its effect. */
export interface ProposedAction {
  action: Action;
  target: string;
  preview: string;
  reversible: boolean;
}

export type EventBody =
  | { type: "run_started"; prompt: string }
  | { type: "state"; state: EngineState }
  | { type: "text"; text: string }
  /** Text shown since the last turn came from an answer that broke off. Discard it. */
  | { type: "turn_discarded" }
  | { type: "retrying"; reason: string; attempt: number; delayMs: number }
  | { type: "model_answered"; model: string; usage: Usage | null }
  | { type: "steered"; text: string }
  | { type: "tool_requested"; call: ToolCall }
  | { type: "approval_requested"; callId: string; proposal: ProposedAction }
  | { type: "approval_resolved"; callId: string; decision: "once" | "session" | "deny" }
  | { type: "tool_started"; callId: string; proposal: ProposedAction }
  | { type: "tool_finished"; callId: string; output: string; isError: boolean }
  | { type: "run_finished"; status: RunStatus; detail?: string }
  | { type: "undone"; restored: string[]; skipped: string[] };

export type EngineEvent = EventBody & { seq: number; runId: string; at: string };
