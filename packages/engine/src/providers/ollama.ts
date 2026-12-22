import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { totalmem } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { Message, ToolCall } from "../messages.ts";
import { CUT_NOTE, kindFromStatus, MAX_ANSWER_CHARS, ProviderError, type ModelEvent, type ModelRequest, type Provider } from "../provider.ts";
import type { ModelInfo } from "./models.ts";

const DEFAULT_URL = "http://127.0.0.1:11434";
const GIB = 1024 ** 3;

/**
 * How much of the conversation Ollama keeps in memory. Left alone it may keep as
 * little as 4,000 tokens, and then quietly forgets the instructions and tools.
 */
export const defaultContext = (memory = totalmem()): number => (memory < 16 * GIB ? 32_768 : 65_536);

/** Coding models worth starting with. Sizes are the largest ollama.com lists for each; Macs get a bigger version. */
export const OLLAMA_DOWNLOADS = [
  { id: "qwen3.5:4b", gigabytes: 4, memory: 8, about: "Light. Fine for small edits." },
  { id: "qwen3.5:9b", gigabytes: 7.6, memory: 16, about: "A good balance of skill and memory." },
  { id: "devstral-small-2:24b", gigabytes: 15, memory: 32, about: "Made for coding agents." },
  { id: "qwen3.8:27b", gigabytes: 19, memory: 36, about: "Stronger, but needs a lot of memory." },
];

const Chunk = z.object({
  model: z.string().optional(),
  error: z.string().optional(),
  message: z.object({
    content: z.string().optional(),
    thinking: z.string().optional(),
    tool_calls: z.array(z.object({
      id: z.string().optional(),
      function: z.object({ name: z.string(), arguments: z.unknown() }),
    })).nullish(),
  }).optional(),
  done: z.boolean().optional(),
  done_reason: z.string().optional(),
  prompt_eval_count: z.number().optional(),
  eval_count: z.number().optional(),
});

const Tags = z.object({ models: z.array(z.object({ name: z.string(), remote_host: z.string().optional() })) });
const Show = z.object({
  capabilities: z.array(z.string()).nullish(),
  model_info: z.record(z.string(), z.unknown()).nullish(),
});
const Progress = z.object({
  status: z.string().optional(),
  error: z.string().optional(),
  total: z.number().optional(),
  completed: z.number().optional(),
});

async function* jsonLines(body: AsyncIterable<Uint8Array>): AsyncGenerator<unknown> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const bytes of body) {
    buffer += decoder.decode(bytes, { stream: true });
    for (let end = buffer.indexOf("\n"); end !== -1; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (line !== "") yield JSON.parse(line);
    }
  }
  if (buffer.trim() !== "") yield JSON.parse(buffer);
}

async function errorText(response: Response): Promise<string> {
  const body = await response.text();
  try {
    const { error } = JSON.parse(body) as { error?: unknown };
    if (typeof error === "string") return error;
  } catch {
    // Not JSON. Show it as it came.
  }
  return body.slice(0, 500);
}

/** OLLAMA_HOST is often written without a scheme or port, or as the address the server listens on. */
export function ollamaURL(host = process.env.OLLAMA_HOST): string {
  if (!host) return DEFAULT_URL;
  const url = new URL(/^https?:\/\//.test(host) ? host : `http://${host}`);
  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
  const explicitPort = /:\d+$/.test(url.host) || /:\d+\/?$/.test(host);
  if (!explicitPort && url.protocol === "http:") url.port = "11434";
  return url.origin;
}

/** Talks to the Ollama server about itself: is it running, what models are there, get another. */
export class Ollama {
  readonly url: string;

  constructor(url = ollamaURL()) {
    this.url = url.replace(/\/+$/, "");
  }

  /** The server's version, or null if it isn't running. */
  async version(): Promise<string | null> {
    try {
      const response = await fetch(`${this.url}/api/version`, { signal: AbortSignal.timeout(2000), redirect: "error" });
      const { version } = (await response.json()) as { version?: unknown };
      return typeof version === "string" ? version : null;
    } catch {
      return null;
    }
  }

  /** Starts the server if Ollama is installed. It keeps running after we close. */
  async start(signal?: AbortSignal): Promise<void> {
    if (await this.version()) return;
    const child = spawn("ollama", ["serve"], { detached: true, stdio: "ignore" });
    try {
      await once(child, "spawn");
    } catch (cause) {
      throw new Error("Ollama isn't installed. Get it from ollama.com/download, then try again.", { cause });
    }
    child.unref();
    for (let tries = 0; tries < 60; tries += 1) {
      await sleep(250, undefined, signal ? { signal } : {});
      if (await this.version()) return;
      if (child.exitCode !== null) break;
    }
    throw new Error("Ollama didn't start. Run `ollama serve` in a terminal to see why.");
  }

  async models(signal?: AbortSignal): Promise<ModelInfo[]> {
    const response = await fetch(`${this.url}/api/tags`, { redirect: "error", ...(signal ? { signal } : {}) });
    if (!response.ok) throw new Error(`Ollama answered ${response.status}: ${await errorText(response)}`);
    const { models } = Tags.parse(await response.json());
    return Promise.all(models.map(async ({ name, remote_host }): Promise<ModelInfo> => {
      const { tools, context } = await this.describe(name, signal);
      return {
        id: name,
        free: remote_host === undefined,
        ...(tools === undefined ? {} : { tools }),
        ...(context === undefined ? {} : { context }),
        ...(remote_host === undefined ? {} : { note: "runs on Ollama's servers" }),
      };
    }));
  }

  async describe(model: string, signal?: AbortSignal): Promise<{ tools?: boolean; context?: number }> {
    const response = await fetch(`${this.url}/api/show`, {
      method: "POST", redirect: "error", body: JSON.stringify({ model }), ...(signal ? { signal } : {}),
    });
    if (!response.ok) return {};
    const { capabilities, model_info } = Show.parse(await response.json());
    const context = Object.entries(model_info ?? {}).find(([key]) => key.endsWith(".context_length"))?.[1];
    return {
      ...(capabilities ? { tools: capabilities.includes("tools") } : {}),
      ...(typeof context === "number" ? { context } : {}),
    };
  }

  /** Downloads a model. Stopping is safe: asking again carries on from there. */
  async pull(
    model: string,
    onProgress: (progress: { status: string; completed: number; total: number }) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const response = await fetch(`${this.url}/api/pull`, {
      method: "POST", signal, redirect: "error", body: JSON.stringify({ model, stream: true }),
    });
    if (!response.ok || !response.body) throw new Error(await errorText(response));
    let succeeded = false;
    for await (const line of jsonLines(response.body)) {
      const { status = "", error, completed = 0, total = 0 } = Progress.parse(line);
      if (error !== undefined) throw new Error(error);
      if (status === "success") succeeded = true;
      onProgress({ status, completed, total });
    }
    if (!succeeded) throw new Error("The download ended early. Try again to carry on.");
  }
}

function toWire(message: Message, names: Map<string, string>): object[] {
  if (message.role === "user") return [{ role: "user", content: message.text }];
  if (message.role === "tool") {
    return message.results.map(({ callId, output, isError }) => ({
      role: "tool",
      tool_call_id: callId,
      tool_name: names.get(callId) ?? "",
      content: isError ? `Error: ${output}` : output,
    }));
  }
  for (const call of message.calls) names.set(call.id, call.name);
  return [{
    role: "assistant",
    content: message.text,
    ...(message.native?.provider === "ollama" ? { thinking: message.native.content } : {}),
    ...(message.calls.length === 0 ? {} : {
      tool_calls: message.calls.map((call) => ({
        id: call.id,
        function: { name: call.name, arguments: call.malformed === undefined ? call.input : {} },
      })),
    }),
  }];
}

/**
 * Uses Ollama's own API rather than its OpenAI-compatible one, because only
 * this one lets us say how much of the conversation to keep in memory.
 */
export class OllamaProvider implements Provider {
  readonly id = "ollama";
  readonly #server: Ollama;
  readonly #context: number;
  readonly #limits = new Map<string, number>();

  constructor(options: { url?: string; context?: number } = {}) {
    this.#server = new Ollama(options.url);
    this.#context = options.context ?? defaultContext();
  }

  async *stream(request: ModelRequest, signal: AbortSignal): AsyncGenerator<ModelEvent> {
    try {
      yield* this.#stream(request, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ProviderError) throw error;
      if (error instanceof SyntaxError || error instanceof z.ZodError) {
        throw new ProviderError("bad_output", "Ollama sent an answer in an unknown format.", { cause: error });
      }
      throw new ProviderError("network", "Couldn't reach Ollama. Check that it's running.", { cause: error });
    }
  }

  async *#stream(request: ModelRequest, signal: AbortSignal): AsyncGenerator<ModelEvent> {
    const names = new Map<string, string>();
    const response = await fetch(`${this.#server.url}/api/chat`, {
      method: "POST",
      signal,
      redirect: "error",
      body: JSON.stringify({
        model: request.model,
        stream: true,
        // Fail loudly when the conversation no longer fits, instead of dropping the start of it.
        truncate: false,
        shift: false,
        options: { num_ctx: await this.contextSize(request.model, signal) },
        messages: [
          { role: "system", content: request.system },
          ...request.messages.flatMap((message) => toWire(message, names)),
        ],
        tools: request.tools.map((tool) => ({
          type: "function",
          function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
        })),
      }),
    });
    if (!response.ok || !response.body) {
      const detail = await errorText(response);
      // Ollama reports its own failures, such as running out of memory, as 500. Trying again won't help.
      const known = kindFromStatus(response.status, detail);
      const kind = response.status === 500 && known !== "too_long" ? "bad_request" : known;
      throw new ProviderError(kind, `Ollama: ${detail}`);
    }

    let text = "";
    let thinking = "";
    let cut = false;
    const calls: ToolCall[] = [];
    for await (const line of jsonLines(response.body)) {
      const chunk = Chunk.parse(line);
      if (chunk.error !== undefined) throw new ProviderError("bad_output", `Ollama: ${chunk.error}`);
      const thought = chunk.message?.thinking ?? "";
      if (thought !== "") {
        thinking += thought;
        yield { type: "thinking", text: thought };
      }
      const said = chunk.message?.content ?? "";
      if (said !== "" && !cut) {
        const kept = said.slice(0, MAX_ANSWER_CHARS - text.length);
        cut = kept.length < said.length;
        text += kept;
        yield { type: "text", text: kept + (cut ? CUT_NOTE : "") };
      }
      for (const { id, function: { name, arguments: input } } of chunk.message?.tool_calls ?? []) {
        calls.push({ id: id || `call_${randomUUID()}`, name, input: input ?? {} });
      }
      if (!chunk.done) continue;
      yield {
        type: "done",
        stop: chunk.done_reason === "length" || cut ? "length" : calls.length > 0 ? "tools" : "end",
        model: chunk.model ?? request.model,
        usage: chunk.eval_count === undefined ? null : {
          input: chunk.prompt_eval_count ?? 0, cacheRead: 0, cacheWrite: 0, output: chunk.eval_count,
        },
        message: {
          role: "assistant", text: cut ? text + CUT_NOTE : text, calls,
          ...(thinking === "" ? {} : { native: { provider: this.id, content: thinking } }),
        },
      };
      return;
    }
    throw new ProviderError("network", "The answer from Ollama ended early.");
  }

  async contextSize(model: string, signal: AbortSignal): Promise<number> {
    const known = this.#limits.get(model);
    if (known !== undefined) return known;
    const { context = this.#context } = await this.#server.describe(model, signal);
    const limit = Math.min(context, this.#context);
    this.#limits.set(model, limit);
    return limit;
  }
}
