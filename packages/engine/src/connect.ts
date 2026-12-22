import { settingsFor, type CatalogEntry } from "./catalog.ts";
import type { Provider } from "./provider.ts";
import { AnthropicProvider } from "./providers/anthropic.ts";
import { parseModels, type ModelInfo } from "./providers/models.ts";
import { Ollama, OllamaProvider } from "./providers/ollama.ts";
import { OpenAICompatibleProvider } from "./providers/openai-compatible.ts";

export interface Credentials {
  key?: string;
  /** Values the provider's address needs, such as an account ID. */
  settings?: Record<string, string>;
}

function address(entry: CatalogEntry, settings: Record<string, string> = {}): string {
  return settingsFor(entry).reduce((url, name) => {
    const value = settings[name];
    if (!value) throw new Error(`${entry.name} needs ${name}.`);
    return url.replace(`{${name}}`, encodeURIComponent(value));
  }, entry.baseURL);
}

export function connect(entry: CatalogEntry, { key, settings }: Credentials = {}): Provider {
  if (entry.kind === "ollama") return new OllamaProvider();
  if (entry.kind === "anthropic") return new AnthropicProvider(key === undefined ? {} : { apiKey: key });
  return new OpenAICompatibleProvider({
    id: entry.id, baseURL: address(entry, settings), ...(key === undefined ? {} : { apiKey: key }),
  });
}

const headers = (entry: CatalogEntry, key: string | undefined): Record<string, string> =>
  key === undefined ? {} : entry.kind === "anthropic"
    ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
    : { authorization: `Bearer ${key}` };

const refused = (entry: CatalogEntry) => new Error(`${entry.name} didn't accept that key.`);

export interface Connection {
  models: ModelInfo[];
  /** Whether the provider itself said the key is good. False when there's no key or nothing could check it. */
  keyChecked: boolean;
}

/**
 * Asks the provider which models it has and, given a key, whether it takes it.
 * Where the model list is public the key is checked at the address the catalogue names.
 */
export async function tryConnection(entry: CatalogEntry, { key, settings }: Credentials = {}, signal?: AbortSignal): Promise<Connection> {
  const limit = AbortSignal.timeout(20_000);
  const either = signal ? AbortSignal.any([signal, limit]) : limit;
  if (entry.kind === "ollama") return { models: (await new Ollama().models(either)).filter((model) => model.tools !== false), keyChecked: false };

  const base = address(entry, settings);
  const url = entry.id === "cloudflare-workers-ai"
    ? `${base.replace(/\/v1$/, "")}/models/search?task=Text%20Generation&per_page=100`
    : `${base}/models${entry.kind === "anthropic" ? "?limit=100" : ""}`;
  const reach = async (target: string, init: RequestInit = {}): Promise<Response> => {
    try {
      return await fetch(target, { ...init, signal: either, redirect: "error", headers: { ...headers(entry, key), ...init.headers as Record<string, string> } });
    } catch (cause) {
      signal?.throwIfAborted();
      const hint = entry.access === "local" ? ` ${entry.note}` : " Check your connection.";
      throw new Error(`Couldn't reach ${entry.name}.${hint}`, { cause });
    }
  };
  const separate = key !== undefined && entry.keyCheck !== undefined && entry.keyCheck !== "first-task";
  const [response, checked] = await Promise.all([reach(url), separate ? checkKey(entry, base, reach) : Promise.resolve(key !== undefined && entry.keyCheck === undefined)]);
  if (response.status === 401 || response.status === 403) throw refused(entry);
  if (!response.ok) throw new Error(`${entry.name} answered ${response.status} when asked for its models.`);
  const body: unknown = await response.json().catch((cause: unknown) => {
    signal?.throwIfAborted();
    throw new Error(either.aborted ? `${entry.name} took too long to answer.` : `${entry.name} sent its models in an unknown format.`, { cause });
  });
  const models = parseModels(body);
  const suggested = models.filter((model) => model.id === entry.suggest);
  return { models: [...suggested, ...models.filter((model) => model.id !== entry.suggest)], keyChecked: checked };
}

/** Asks the provider which models it has. Given a key, it also finds out if the key works. */
export async function listModels(entry: CatalogEntry, credentials: Credentials = {}, signal?: AbortSignal): Promise<ModelInfo[]> {
  return (await tryConnection(entry, credentials, signal)).models;
}

/** True when the provider accepted the key, false when its answer settles nothing, such as being busy. */
async function checkKey(entry: CatalogEntry, base: string, reach: (target: string, init?: RequestInit) => Promise<Response>): Promise<boolean> {
  const response = await (entry.keyCheck === "chat"
    // No messages and no such model, so nothing runs and nothing is spent.
    ? reach(`${base}/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "none", messages: [], max_tokens: 1 }) })
    : reach(`${base}${entry.keyCheck}`)).catch(() => null);
  if (response === null) return false;
  await response.body?.cancel().catch(() => {});
  if (response.status === 401 || response.status === 403) throw refused(entry);
  return response.ok || [400, 402, 404, 405, 422].includes(response.status);
}
