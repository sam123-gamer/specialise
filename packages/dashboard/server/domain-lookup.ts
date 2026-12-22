import { z } from "zod";

const codes = { A: 1, NS: 2, CNAME: 5, MX: 15, TXT: 16, AAAA: 28, CAA: 257 } as const;
export const LookupInput = z.object({
  name: z.string().trim().toLowerCase().max(253).regex(
    /^(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
    "Enter a domain name like example.com without https:// or a path.",
  ),
  type: z.enum(codesKeys()),
});

function codesKeys() {
  return Object.keys(codes) as (keyof typeof codes)[];
}

const resolvers = [
  ["Cloudflare", "https://cloudflare-dns.com/dns-query"],
  ["Google", "https://dns.google/resolve"],
] as const;

const ResponseBody = z.object({
  Status: z.number(),
  Answer: z.array(z.object({ type: z.number(), TTL: z.number(), data: z.string() })).optional(),
});

type Input = z.infer<typeof LookupInput>;

// Only these two endpoints receive the name. A typed host is never a request destination.
export async function lookup({ name, type }: Input, request: typeof fetch) {
  const results = await Promise.all(resolvers.map(async ([resolver, endpoint]) => {
    try {
      const url = new URL(endpoint);
      url.search = new URLSearchParams({ name, type }).toString();
      const response = await request(url, {
        headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(6500), redirect: "error",
      });
      if (!response.ok) throw new Error();
      const { Status, Answer } = ResponseBody.parse(await response.json());
      if (Status !== 0) return { resolver, records: [], error: Status === 3 ? "Domain does not exist" : "DNS error " + Status };
      const records = (Answer ?? []).filter((row) => row.type === codes[type])
        .map(({ data, TTL }) => ({ data: type === "TXT" ? data : data.toLowerCase().replace(/\.$/, ""), ttl: TTL }))
        .sort((a, b) => a.data.localeCompare(b.data));
      return { resolver, records, error: "" };
    } catch {
      return { resolver, records: [], error: "Resolver unavailable" };
    }
  }));
  const populated = results.filter((item) => item.records.length);
  const unique = new Set(populated.map((item) => JSON.stringify(item.records.map(({ data }) => data))));
  const consensus = populated.length !== results.length ? "Inconclusive" : unique.size === 1 ? "Answers match" : "Answers differ";
  return { results, name, type, consensus, at: new Date().toISOString() };
}

export const domainLookup = (input: Input) => lookup(input, fetch);
