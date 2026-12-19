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
  /** Yields text as it arrives, then exactly one `done`. Throws ProviderError otherwise. */
  stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent>;
}

export type ProviderErrorKind =
  | "auth"
  | "rate_limit"
  | "overloaded"
  | "network"
  | "bad_output"
  | "bad_request";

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

export function kindFromStatus(status: number): ProviderErrorKind {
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
