import { plainShapeErrors, sendLimited } from "./rate-limit.ts";
import { z } from "zod";
import type { DnsFields, DnsRecord } from "../shared/types.ts";

const Envelope = z.object({
  success: z.boolean(),
  errors: z.array(z.object({ code: z.number().optional(), message: z.string() })).nullish(),
  result: z.unknown().optional(),
  result_info: z.object({ page: z.number(), total_pages: z.number().optional() }).nullish(),
});
const ZoneShape = z.object({
  id: z.string(), name: z.string(), status: z.string().nullish(), account: z.object({ id: z.string(), name: z.string().nullish() }),
});
const RecordShape = z.object({
  id: z.string(), type: z.string(), name: z.string(), content: z.string().nullish(), ttl: z.number(),
  proxied: z.boolean().nullish(), proxiable: z.boolean().nullish(), priority: z.number().nullish(),
  comment: z.string().nullish(), data: z.unknown().optional(),
});
const WorkerShape = z.object({ id: z.string(), modified_on: z.string().nullish() });
const PagesShape = z.object({
  name: z.string(), subdomain: z.string().nullish(), domains: z.array(z.string()).nullish(),
  latest_deployment: z.object({ modified_on: z.string().nullish() }).nullish(),
});

export interface ZoneInfo { id: string; name: string; status: string; account: string; accountId: string }
export interface Batch {
  deletes?: { id: string }[];
  patches?: (Partial<DnsFields> & { id: string })[];
  posts?: (DnsFields & { data?: unknown })[];
}

function toRecord(value: unknown): DnsRecord {
  const { id, type, name, content, ttl, proxied, proxiable, priority, comment, data } = RecordShape.parse(value);
  return {
    id, type, name, content: content ?? "", ttl, proxiable: proxiable ?? false, proxied: proxied ?? false,
    ...(priority == null ? {} : { priority }), ...(comment ? { comment } : {}), ...(data == null ? {} : { data }),
  };
}

export class Cloudflare {
  readonly #token: string;
  readonly #base: string;

  constructor(token: string, base = "https://api.cloudflare.com/client/v4") {
    this.#token = token;
    this.#base = base;
  }

  async #call(path: string, body?: unknown): Promise<z.infer<typeof Envelope>> {
    const response = await sendLimited("Cloudflare", () => fetch(`${this.#base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${this.#token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch((cause: unknown) => {
      throw new Error("Couldn't reach Cloudflare. Check your connection.", { cause });
    }));
    const parsed = Envelope.safeParse(await response.json().catch((cause: unknown) => {
      if (cause instanceof SyntaxError) return null;
      throw new Error("Couldn't reach Cloudflare. Check your connection.", { cause });
    }));
    if (!parsed.success || (parsed.data.success && !("result" in parsed.data))) throw new Error(`Cloudflare answered ${response.status} in an unknown format.`);
    if (!response.ok || !parsed.data.success) {
      const why = parsed.data.errors?.map(({ message }) => message).join(" ") || `It answered ${response.status}.`;
      if (response.status === 401 || parsed.data.errors?.some(error => [9109, 1000, 6003].includes(error.code ?? 0))) throw new Error("Cloudflare didn't accept that token.");
      if (response.status === 403) throw new Error(`That token isn't allowed to do this. ${why}`);
      throw new Error(`Cloudflare: ${why}`);
    }
    return parsed.data;
  }

  async #all(path: string, perPage: number): Promise<unknown[]> {
    const items: unknown[] = [];
    for (let page = 1; ; page += 1) {
      const { result, result_info } = await this.#call(`${path}${path.includes("?") ? "&" : "?"}page=${page}&per_page=${perPage}`);
      items.push(...z.array(z.unknown()).parse(result ?? []));
      if (page >= (result_info?.total_pages ?? 1)) return items;
    }
  }

  async zones(): Promise<ZoneInfo[]> {
    return (await this.#all("/zones", 50)).map((zone) => {
      const { id, name, status, account } = ZoneShape.parse(zone);
      return { id, name, status: status ?? "unknown", account: account.name ?? "", accountId: account.id };
    });
  }

  async accounts(): Promise<{ id: string; name: string }[]> {
    return (await this.#all("/accounts", 50)).map((account) => z.object({ id: z.string(), name: z.string().nullish() }).parse(account)).map(({ id, name }) => ({ id, name: name ?? "" }));
  }

  async records(zoneId: string): Promise<DnsRecord[]> {
    return (await this.#all(`/zones/${encodeURIComponent(zoneId)}/dns_records`, 500)).map(toRecord);
  }

  /** Cloudflare saves every change in the batch, or none of them. Returns the records it added, in order. */
  async batch(zoneId: string, batch: Batch): Promise<{ added: DnsRecord[] }> {
    const { result } = await this.#call(`/zones/${encodeURIComponent(zoneId)}/dns_records/batch`, batch);
    const { posts } = z.object({ posts: z.array(z.unknown()).nullish() }).parse(result);
    return { added: (posts ?? []).map(toRecord) };
  }

  async apps(accountId: string): Promise<{ name: string; kind: "Worker" | "Pages"; updatedAt: string | null; url: string | null }[]> {
    const account = encodeURIComponent(accountId);
    const [workers, pages] = await Promise.all([
      this.#call(`/accounts/${account}/workers/scripts`).then(({ result }) => z.array(WorkerShape).parse(result ?? [])),
      this.#all(`/accounts/${account}/pages/projects`, 10).then((list) => z.array(PagesShape).parse(list)),
    ]);
    return [
      ...workers.map(({ id, modified_on }) => ({ name: id, kind: "Worker" as const, updatedAt: modified_on ?? null, url: null })),
      ...pages.map(({ name, subdomain, domains, latest_deployment }) => ({
        name, kind: "Pages" as const, updatedAt: latest_deployment?.modified_on ?? null,
        url: domains?.find((domain) => !domain.endsWith(".pages.dev")) ?? subdomain ?? null,
      })),
    ];
  }
}

plainShapeErrors("Cloudflare", Cloudflare);
