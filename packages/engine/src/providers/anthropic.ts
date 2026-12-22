import Anthropic from "@anthropic-ai/sdk";
import type { Message, ToolCall } from "../messages.ts";
import {
  kindFromStatus, MAX_ANSWER_CHARS, ProviderError, retryAfter,
  type ModelEvent, type ModelRequest, type Provider, type ProviderErrorKind, type StopReason,
} from "../provider.ts";

export interface AnthropicOptions {
  /** Without a key, the SDK finds the machine's own API credentials. */
  apiKey?: string;
  baseURL?: string;
  maxTokens?: number;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
}

const KINDS: Record<string, ProviderErrorKind> = {
  authentication_error: "auth",
  permission_error: "auth",
  rate_limit_error: "rate_limit",
  overloaded_error: "overloaded",
  api_error: "overloaded",
  timeout_error: "network",
};

function toProviderError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  if (error instanceof Anthropic.APIConnectionError) {
    return new ProviderError("network", "Couldn't reach Anthropic.", { cause: error });
  }
  if (error instanceof Anthropic.APIError) {
    // An error sent partway through a stream has a type but no status.
    const byType = error.type ? KINDS[error.type] : undefined;
    const kind = byType ?? (error.status === undefined ? "network" : kindFromStatus(error.status, error.message));
    const wait = retryAfter(error.headers?.get("retry-after"));
    return new ProviderError(kind, error.message, { cause: error, ...(wait === undefined ? {} : { retryAfterMs: wait }) });
  }
  if (error instanceof Anthropic.AnthropicError) {
    return /credential|api.?key|authentication/i.test(error.message)
      ? new ProviderError("auth", error.message, { cause: error })
      : new ProviderError("bad_output", error.message, { cause: error });
  }
  return new ProviderError("network", "The connection to Anthropic broke.", { cause: error });
}

const safeId = (id: string): string => id.replace(/[^a-zA-Z0-9_-]/g, "_");

function toParam(message: Message): Anthropic.MessageParam | null {
  if (message.role === "user") return { role: "user", content: message.text };
  if (message.role === "tool") {
    return {
      role: "user",
      content: message.results.map((result) => ({
        type: "tool_result",
        tool_use_id: safeId(result.callId),
        content: result.output || "(no output)",
        is_error: result.isError,
      })),
    };
  }
  if (message.native?.provider === "anthropic") {
    return { role: "assistant", content: message.native.content as Anthropic.ContentBlockParam[] };
  }
  const content: Anthropic.ContentBlockParam[] = [];
  if (message.text.trim() !== "") content.push({ type: "text", text: message.text });
  for (const call of message.calls) {
    const input = typeof call.input === "object" && call.input !== null ? call.input : {};
    content.push({ type: "tool_use", id: safeId(call.id), name: call.name, input });
  }
  return content.length > 0 ? { role: "assistant", content } : null;
}

const STOPS: Record<string, StopReason> = {
  end_turn: "end", stop_sequence: "end", tool_use: "tools", max_tokens: "length",
  model_context_window_exceeded: "length", refusal: "refusal",
};

export class AnthropicProvider implements Provider {
  readonly id = "anthropic";
  readonly #options: AnthropicOptions;
  #client: Anthropic | undefined;

  constructor(options: AnthropicOptions = {}) {
    this.#options = options;
  }

  async *stream(request: ModelRequest, signal: AbortSignal): AsyncGenerator<ModelEvent> {
    const { apiKey, baseURL, maxTokens = 64_000, effort = "high" } = this.#options;
    // Haiku 4.5 is the one current model without adaptive thinking or effort.
    const adaptive = !request.model.startsWith("claude-haiku-4-5");
    const partial = new Map<number, string>();
    const malformed = new Map<string, string>();
    try {
      this.#client ??= new Anthropic({
        ...(apiKey === undefined ? {} : { apiKey }),
        ...(baseURL === undefined ? {} : { baseURL }),
        maxRetries: 0, // The session retries, so the user can see it happening.
      });
      const stream = this.#client.messages.stream(
        {
          model: request.model,
          max_tokens: maxTokens,
          ...(adaptive ? { thinking: { type: "adaptive" as const, display: "summarized" as const }, output_config: { effort } } : {}),
          cache_control: { type: "ephemeral" },
          system: request.system,
          tools: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.inputSchema as Anthropic.Tool.InputSchema,
            eager_input_streaming: true,
          })),
          messages: request.messages.map(toParam).filter((param) => param !== null),
        },
        { signal },
      );

      let written = 0;
      for await (const event of stream) {
        if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
          partial.set(event.index, "");
        } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          written += event.delta.text.length;
          if (written > MAX_ANSWER_CHARS) {
            stream.abort();
            throw new ProviderError("bad_output", `The answer was far longer than expected, so it was cut off.`);
          }
          yield { type: "text", text: event.delta.text };
        } else if (event.type === "content_block_delta" && event.delta.type === "thinking_delta") {
          yield { type: "thinking", text: event.delta.thinking };
        } else if (event.type === "content_block_delta" && event.delta.type === "input_json_delta") {
          partial.set(event.index, (partial.get(event.index) ?? "") + event.delta.partial_json);
        }
      }
      const answer = await stream.finalMessage();

      // The SDK repairs broken arguments, which could silently shorten a file.
      // Parse them again strictly so that a damaged call is never run.
      for (const [index, json] of partial) {
        const block = answer.content[index];
        if (block?.type !== "tool_use" || json === "") continue;
        try {
          JSON.parse(json);
        } catch {
          malformed.set(block.id, json);
        }
      }
      const calls: ToolCall[] = answer.content
        .filter((block) => block.type === "tool_use")
        .map(({ id, name, input }) => {
          const raw = malformed.get(id);
          return { id, name, input, ...(raw === undefined ? {} : { malformed: raw }) };
        });
      const stop = answer.stop_reason === null ? undefined : STOPS[answer.stop_reason];
      if (stop === undefined) {
        throw new ProviderError("bad_output", `Unexpected stop reason: ${answer.stop_reason}.`);
      }
      yield {
        type: "done",
        stop,
        model: answer.model,
        message: {
          role: "assistant",
          text: answer.content.filter((block) => block.type === "text").map((block) => block.text).join(""),
          calls,
          native: { provider: this.id, content: answer.content },
        },
        usage: {
          input: answer.usage.input_tokens,
          cacheRead: answer.usage.cache_read_input_tokens ?? 0,
          cacheWrite: answer.usage.cache_creation_input_tokens ?? 0,
          output: answer.usage.output_tokens,
        },
      };
    } catch (error) {
      signal.throwIfAborted();
      throw toProviderError(error);
    }
  }
}
