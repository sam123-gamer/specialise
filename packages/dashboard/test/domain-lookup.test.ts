import { test } from "node:test";
import assert from "node:assert/strict";
import { lookup, LookupInput } from "../server/domain-lookup.ts";

test("the input allows DNS labels and excludes URLs and unsupported types", () => {
  assert.deepEqual(LookupInput.parse({ name: " _DMARC.Example.COM ", type: "TXT" }), { name: "_dmarc.example.com", type: "TXT" });
  for (const name of ["localhost", "https://example.com", "example.com/hi", "example..com", "a.com?x=1", "127.0.0.1"]) {
    assert.equal(LookupInput.safeParse({ name, type: "A" }).success, false);
  }
  assert.equal(LookupInput.safeParse({ name: "example.com", type: "ANY" }).success, false);
});

test("both resolvers match despite TTL, alias, case and ordering differences", async () => {
  const destinations: string[] = [];
  const report = await lookup({ name: "example.com", type: "NS" }, async (url) => {
    destinations.push(String(url));
    const names = destinations.length === 1 ? ["A.com", "B.com"] : ["b.com.", "a.com."];
    return Response.json({ Status: 0, Answer: [
      ...names.map((data) => ({ type: 2, TTL: destinations.length, data })),
      { type: 5, TTL: 1, data: "alias.com" },
    ] });
  });
  assert.deepEqual(destinations, ["https://cloudflare-dns.com/dns-query?name=example.com&type=NS", "https://dns.google/resolve?name=example.com&type=NS"]);
  assert.equal(report.consensus, "Answers match");
  assert.equal(report.results[0]?.records.length, 2);
});

test("different answers, resolver failures and absence are distinguishable", async () => {
  const input = { name: "example.com", type: "TXT" } as const;
  const answer = (data: string) => Response.json({ Status: 0, Answer: [{ type: 16, TTL: 1, data }] });
  const different = await lookup(input, async (url) => answer(String(url).includes("google") ? "A" : "a"));
  assert.equal(different.consensus, "Answers differ");
  const fail = await lookup(input, async (url) => {
    if (String(url).includes("google")) throw new Error();
    return answer("useful");
  });
  assert.equal(fail.consensus, "Inconclusive");
  assert.equal(fail.results[0]?.records[0]?.data, "useful");
  assert.equal(fail.results[1]?.error, "Resolver unavailable");
  const empty = await lookup(input, async () => Response.json({ Status: 0 }));
  assert.equal(empty.consensus, "Inconclusive");
});
