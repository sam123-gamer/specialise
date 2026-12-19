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

/** Asks the provider which models it has. Also a cheap way to find out if a key works. */
export async function listModels(entry: CatalogEntry, { key, settings }: Credentials = {}, signal?: AbortSignal): Promise<ModelInfo[]> {
  const limit = AbortSignal.timeout(20_000);
  const either = signal ? AbortSignal.any([signal, limit]) : limit;
  if (entry.kind === "ollama") return (await new Ollama().models(either)).filter((model) => model.tools !== false);

  const base = address(entry, settings);
  const url = entry.id === "cloudflare-workers-ai"
    ? `${base.replace(/\/v1$/, "")}/models/search?task=Text%20Generation&per_page=100`
    : `${base}/models${entry.kind === "anthropic" ? "?limit=100" : ""}`;
  let response: Response;
  try {
    response = await fetch(url, {
      signal: either,
      redirect: "error",
      headers: key === undefined ? {} : entry.kind === "anthropic"
        ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
        : { authorization: `Bearer ${key}` },
    });
  } catch (cause) {
    signal?.throwIfAborted();
    const hint = entry.access === "local" ? ` ${entry.note}` : " Check your connection.";
    throw new Error(`Couldn't reach ${entry.name}.${hint}`, { cause });
  }
  if (response.status === 401 || response.status === 403) throw new Error(`${entry.name} didn't accept that key.`);
  if (!response.ok) throw new Error(`${entry.name} answered ${response.status} when asked for its models.`);
  const models = parseModels(await response.json());
  const suggested = models.filter((model) => model.id === entry.suggest);
  return [...suggested, ...models.filter((model) => model.id !== entry.suggest)];
}
