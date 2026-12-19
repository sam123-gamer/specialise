/** The internal conversation format. Providers translate to and from it. */

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
  /** Set when the model's arguments weren't valid JSON. Such a call must never run. */
  malformed?: string;
}

export interface ToolResult {
  callId: string;
  output: string;
  isError: boolean;
}

export interface AssistantMessage {
  role: "assistant";
  text: string;
  calls: ToolCall[];
  /**
   * The provider's own version of this turn. It's sent back untouched, because
   * some providers reject or ignore reasoning that has been rebuilt.
   */
  native?: { provider: string; content: unknown };
}

export type Message =
  | { role: "user"; text: string }
  | AssistantMessage
  | { role: "tool"; results: ToolResult[] };

export interface Usage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}
