import type { AssistantMessage, Message, Usage } from "./messages.ts";

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ModelRequest {
  model: string;
  system: string;
  tools: ToolSpec[];
  messages: readonly Message[];
}

/** Why the model stopped. `length` and `refusal` can cut a tool call in half. */
export type StopReason = "end" | "tools" | "length" | "refusal";

export type ModelEvent =
  | { type: "text"; text: string }
  /** Reasoning, for showing progress only. It is never part of the answer. */
  | { type: "thinking"; text: string }
  | {
      type: "done";
      message: AssistantMessage;
      stop: StopReason;
      /** Null means the provider didn't say. It is not zero. */
      usage: Usage | null;
      /** The model that actually answered, as reported by the provider. */
      model: string;
    };

export interface Provider {
  readonly id: string;
  /** How many tokens of conversation the model can hold, when the provider knows. */
  contextSize?(model: string, signal: AbortSignal): Promise<number | undefined>;
  /** Yields text as it arrives, then exactly one `done`. Throws ProviderError otherwise. */
  stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent>;
}

/** The most text one streamed answer may hold. A server that never stops can't fill memory. */
export const MAX_ANSWER_CHARS = 400_000;
export const CUT_NOTE = "\n\n[The answer was cut here because it was far longer than expected.]";

export type ProviderErrorKind =
  | "auth"
  | "rate_limit"
  | "overloaded"
  | "network"
  | "bad_output"
  | "bad_request"
  /** The conversation no longer fits in the model's memory. */
  | "too_long";

const RETRYABLE: readonly ProviderErrorKind[] = ["rate_limit", "overloaded", "network", "bad_output"];

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly retryAfterMs: number | undefined;

  constructor(kind: ProviderErrorKind, message: string, options: { retryAfterMs?: number; cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = "ProviderError";
    this.kind = kind;
    this.retryAfterMs = options.retryAfterMs;
  }

  get retryable(): boolean {
    return RETRYABLE.includes(this.kind);
  }
}

/** How providers say a conversation is too big. There's no shared code for it. */
const TOO_LONG = /context[ _-]?(length|window|size|limit)|maximum context|prompt is too long|too many (input )?tokens|exceeds? the (model's )?(available |maximum )?(context|input)|input (is too long|length)/i;

export function kindFromStatus(status: number, detail = ""): ProviderErrorKind {
  if ((status === 400 || status === 413 || status === 422 || status === 500) && TOO_LONG.test(detail)) return "too_long";
  if (status === 413) return "too_long";
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limit";
  if (status === 408) return "network";
  if (status >= 500) return "overloaded";
  return "bad_request";
}

export function retryAfter(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}
