import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Message, ToolCall, Usage } from "../messages.ts";
import {
  CUT_NOTE, kindFromStatus, MAX_ANSWER_CHARS, ProviderError, retryAfter,
  type ModelEvent, type ModelRequest, type Provider, type StopReason,
} from "../provider.ts";

export interface OpenAICompatibleOptions {
  /** Up to and including the version, such as http://127.0.0.1:11434/v1 */
  baseURL: string;
  apiKey?: string;
  id?: string;
}

const Chunk = z.object({
  model: z.string().nullish(),
  error: z.unknown().optional(),
  choices: z.array(z.object({
    finish_reason: z.string().nullish(),
    delta: z.object({
      // Mistral sends a list of parts when the model reasons.
      content: z.union([z.string(), z.array(z.object({ type: z.string(), text: z.string().nullish() }))]).nullish(),
      reasoning_content: z.string().nullish(),
      reasoning: z.string().nullish(),
      refusal: z.string().nullish(),
      tool_calls: z.array(z.object({
        index: z.number().nullish(),
        id: z.string().nullish(),
        function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish(),
      })).nullish(),
    }).nullish(),
  })).nullish(),
  usage: z.object({
    prompt_tokens: z.number(),
    completion_tokens: z.number(),
    prompt_tokens_details: z.object({ cached_tokens: z.number().nullish() }).nullish(),
  }).nullish(),
});

/** Yields the data of each server-sent event. */
export async function* serverSentEvents(body: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  for await (const bytes of body) {
    buffer += decoder.decode(bytes, { stream: true });
    // A trailing \r may be the first half of \r\n, so wait for what follows it.
    for (let end = buffer.search(/\r\n|\n|\r(?!$)/); end !== -1; end = buffer.search(/\r\n|\n|\r(?!$)/)) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + (buffer.startsWith("\r\n", end) ? 2 : 1));
      if (line === "") {
        if (data.length > 0) yield data.join("\n");
        data = [];
      } else if (line.startsWith("data:")) {
        data.push(line.slice(5).replace(/^ /, ""));
      }
    }
  }
  if (buffer.startsWith("data:")) data.push(buffer.slice(5).trim());
  if (data.length > 0) yield data.join("\n");
}

function plainText(content: string | { type: string; text?: string | null | undefined }[] | null | undefined): string {
  if (typeof content === "string") return content;
  return (content ?? []).map((part) => (part.type === "text" ? part.text ?? "" : "")).join("");
}

function toWire(message: Message, providerId: string): object[] {
  if (message.role === "user") return [{ role: "user", content: message.text }];
  if (message.role === "tool") {
    return message.results.map(({ callId, output, isError }) => ({
      role: "tool",
      tool_call_id: callId,
      content: isError ? `Error: ${output}` : output,
    }));
  }
  return [{
    role: "assistant",
    content: message.text || null,
    // DeepSeek, Moonshot and others reject a tool result whose reasoning has gone missing.
    ...(message.native?.provider === providerId ? { reasoning_content: message.native.content } : {}),
    ...(message.calls.length === 0 ? {} : {
      tool_calls: message.calls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: JSON.stringify(call.malformed === undefined ? call.input : {}) },
      })),
    }),
  }];
}

function parseCall(id: string, name: string, json: string): ToolCall {
  try {
    return { id, name, input: json.trim() === "" ? {} : JSON.parse(json) };
  } catch {
    return { id, name, input: {}, malformed: json };
  }
}

function describe(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } | string };
    const message = typeof parsed.error === "string" ? parsed.error : parsed.error?.message;
    if (typeof message === "string") return message;
  } catch {
    // Not JSON. Show it as it came.
  }
  return body.slice(0, 500);
}

/** Works with OpenAI's chat completions format: OpenAI, OpenRouter, Ollama, LM Studio, vLLM and others. */
export class OpenAICompatibleProvider implements Provider {
  readonly id: string;
  readonly #url: string;
  readonly #apiKey: string | undefined;
  /** A few servers reject `stream_options`. Once one does, we stop sending it. */
  #asksForUsage = true;

  constructor(options: OpenAICompatibleOptions) {
    const url = new URL(options.baseURL);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !local && options.apiKey !== undefined) {
      throw new Error("Use https for a remote provider. Otherwise your key would be sent unprotected.");
    }
    this.id = options.id ?? url.host;
    this.#url = `${options.baseURL.replace(/\/+$/, "")}/chat/completions`;
    this.#apiKey = options.apiKey;
  }

  async *stream(request: ModelRequest, signal: AbortSignal): AsyncGenerator<ModelEvent> {
    try {
      yield* this.#stream(request, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ProviderError) throw error;
      throw new ProviderError("network", `Couldn't reach ${this.id}, or the connection broke.`, { cause: error });
    }
  }

  async *#stream(request: ModelRequest, signal: AbortSignal): AsyncGenerator<ModelEvent> {
    let response = await this.#post(request, signal);
    if (this.#asksForUsage && (response.status === 400 || response.status === 422)) {
      const body = await response.text();
      if (body.includes("stream_options")) {
        this.#asksForUsage = false;
        response = await this.#post(request, signal);
      } else {
        throw new ProviderError(kindFromStatus(response.status, body), `${this.id} answered ${response.status}: ${describe(body)}`);
      }
    }
    if (!response.ok || !response.body) {
      const wait = retryAfter(response.headers.get("retry-after"));
      const body = await response.text();
      throw new ProviderError(
        kindFromStatus(response.status, body),
        `${this.id} answered ${response.status}: ${describe(body)}`,
        wait === undefined ? {} : { retryAfterMs: wait },
      );
    }

    let text = "";
    let model = request.model;
    let reasoning = "";
    let finish: string | undefined;
    let refused = false;
    let usage: Usage | null = null;
    const calls = new Map<number, { id: string; name: string; json: string }>();
    let current = -1;
    let cut = false;

    for await (const data of serverSentEvents(response.body)) {
      if (data === "[DONE]") break;
      let json: unknown;
      try {
        json = JSON.parse(data);
      } catch (cause) {
        throw new ProviderError("bad_output", `${this.id} sent something that isn't valid JSON.`, { cause });
      }
      const parsed = Chunk.safeParse(json);
      if (!parsed.success) {
        throw new ProviderError("bad_output", `${this.id} sent an answer in an unknown format.`, { cause: parsed.error });
      }
      const chunk = parsed.data;
      if (chunk.error) throw new ProviderError("overloaded", `${this.id}: ${describe(data)}`);
      if (chunk.model) model = chunk.model;
      if (chunk.usage) {
        const cacheRead = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
        usage = { input: chunk.usage.prompt_tokens - cacheRead, cacheRead, cacheWrite: 0, output: chunk.usage.completion_tokens };
      }
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finish = choice.finish_reason;
      if (choice.delta?.refusal) refused = true;
      reasoning += choice.delta?.reasoning_content ?? "";
      const thought = choice.delta?.reasoning_content || choice.delta?.reasoning;
      if (thought) yield { type: "thinking", text: thought };
      const said = plainText(choice.delta?.content) + (choice.delta?.refusal ?? "");
      if (said !== "" && !cut) {
        const room = MAX_ANSWER_CHARS - text.length;
        const kept = said.slice(0, room);
        cut = kept.length < said.length;
        text += kept;
        yield { type: "text", text: kept + (cut ? CUT_NOTE : "") };
      }
      for (const piece of choice.delta?.tool_calls ?? []) {
        // Some servers leave out the index. A new id then means a new call.
        const known = calls.get(current);
        const startsNew = known === undefined || (!!piece.id && piece.id !== known.id);
        current = piece.index ?? (startsNew ? calls.size : current);
        const call = calls.get(current) ?? { id: piece.id || `call_${randomUUID()}`, name: "", json: "" };
        call.name += piece.function?.name ?? "";
        if (call.json.length < MAX_ANSWER_CHARS) call.json += piece.function?.arguments ?? "";
        calls.set(current, call);
      }
    }

    if (finish === undefined) throw new ProviderError("network", `The answer from ${this.id} ended early.`);
    let stop: StopReason = calls.size > 0 ? "tools" : "end"; // Some servers say "stop" even with tool calls.
    if (finish === "length" || cut) stop = "length";
    if (finish === "content_filter" || refused) stop = "refusal";
    yield {
      type: "done",
      stop,
      model,
      usage,
      message: {
        role: "assistant",
        text: cut ? text + CUT_NOTE : text,
        calls: [...calls.values()].map(({ id, name, json }) => parseCall(id, name, json)),
        ...(reasoning === "" ? {} : { native: { provider: this.id, content: reasoning } }),
      },
    };
  }
  #post(request: ModelRequest, signal: AbortSignal): Promise<Response> {
    return fetch(this.#url, {
      method: "POST",
      signal,
      redirect: "error", // A redirect could carry the key and the user's code somewhere else.
      headers: {
        "content-type": "application/json",
        ...(this.#apiKey === undefined ? {} : { authorization: `Bearer ${this.#apiKey}` }),
      },
      body: JSON.stringify({
        model: request.model,
        stream: true,
        ...(this.#asksForUsage ? { stream_options: { include_usage: true } } : {}),
        messages: [{ role: "system", content: request.system }, ...request.messages.flatMap((message) => toWire(message, this.id))],
        ...(request.tools.length === 0 ? {} : {
          tools: request.tools.map((tool) => ({
            type: "function",
            function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
          })),
        }),
      }),
    });
  }
}
