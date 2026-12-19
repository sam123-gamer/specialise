import { z } from "zod";

export interface ModelInfo {
  id: string;
  /** True only when the provider says so. */
  free: boolean;
  /** Whether it can use tools, which coding needs. Missing means the provider didn't say. */
  tools?: boolean;
  context?: number;
  note?: string;
}

const price = z.union([z.string(), z.number()]).nullish();
const Listed = z.object({
  id: z.string().optional(),
  name: z.string().nullish(),
  isFree: z.boolean().nullish(),
  context_length: z.number().nullish(),
  max_input_tokens: z.number().nullish(),
  supported_parameters: z.array(z.string()).nullish(),
  pricing: z.object({ prompt: price, completion: price }).nullish().catch(null),
  properties: z.array(z.object({ property_id: z.string(), value: z.unknown() })).nullish().catch(null),
});

/** Models that can't hold a conversation, going by their names. */
const NOT_CHAT = /embed|whisper|rerank|guard|moderation|transcri|\btts\b|-tts|speech|image|diffusion|flux|veo|sora|lyria|bge-|ocr/i;

/** Reads the model lists providers return. They agree on little beyond a name. */
export function parseModels(body: unknown): ModelInfo[] {
  const { data, result, models } = (Array.isArray(body) ? { data: body } : body ?? {}) as Record<string, unknown>;
  const list = [data, result, models].find(Array.isArray) ?? [];
  const found = new Map<string, ModelInfo>();
  for (const item of list) {
    const parsed = Listed.safeParse(item);
    if (!parsed.success) continue;
    const model = parsed.data;
    // Cloudflare's `id` is an internal number and its `name` is what requests need.
    const id = model.properties ? model.name : model.id ?? model.name;
    if (!id || NOT_CHAT.test(id)) continue;
    const property = model.properties?.find(({ property_id }) => property_id === "function_calling");
    const tools = model.properties ? property !== undefined : model.supported_parameters?.includes("tools");
    const { prompt, completion } = model.pricing ?? {};
    const context = model.context_length ?? model.max_input_tokens;
    const costsNothing = prompt != null && completion != null && Number(prompt) === 0 && Number(completion) === 0;
    found.set(id, {
      id,
      free: model.isFree === true || costsNothing || /[:-]free$/.test(id),
      ...(tools === undefined ? {} : { tools }),
      ...(context ? { context } : {}),
    });
  }
  return [...found.values()]
    .filter((model) => model.tools !== false)
    .sort((a, b) => Number(b.free) - Number(a.free) || a.id.localeCompare(b.id));
}
