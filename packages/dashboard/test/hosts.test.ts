import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Dns } from "../server/dns.ts";
import { Hosts } from "../server/hosts.ts";
import { Services } from "../server/services.ts";
import { Store } from "../server/store.ts";
import { FakeKeys, fakeService, folder } from "./helpers.ts";

function setup(addresses: Record<string, string>) {
  const store = new Store(":memory:");
  const keys = new FakeKeys();
  const services = new Services({ store, keys, changed: () => {} });
  const dns = new Dns(store, () => services.cloudflare(), () => {});
  const hosts = new Hosts({ store, keys, services, dns, changed: () => {}, addresses });
  return { store, keys, services, dns, hosts };
}

test("a pasted token is sent as the provider wants it, and the list takes one call", async (t) => {
  const render = await fakeService(t, ({ url }) => url.pathname === "/owners"
    ? { body: [{ owner: { email: "me@example.com" } }] }
    : { body: [{ cursor: "c", service: { id: "srv-1", name: "api", type: "web_service", updatedAt: "2026-01-01T00:00:00Z", serviceDetails: { url: "https://api.onrender.com" } } }] });
  const { hosts, keys } = setup({ render: render.url });
  const result = await hosts.connect("render", "rnd_secret_token_value");
  assert.equal(result.state, "connected");
  assert.equal(render.asked[0]?.headers.authorization, "Bearer rnd_secret_token_value");
  assert.equal(keys.saved.get("host-render"), "rnd_secret_token_value");
  render.asked.length = 0;
  const { sites, errors } = await hosts.sites();
  assert.deepEqual(errors, []);
  assert.equal(render.asked.filter(({ url }) => url.pathname === "/services").length, 1);
  assert.equal(sites[0]?.name, "api");
  assert.equal(sites[0]?.kind, "Web service");
  assert.equal(sites[0]?.providerName, "Render");
  const listed = (await hosts.list()).find(({ id }) => id === "render");
  assert.equal(listed?.connected, true);
  assert.equal(listed?.account, "me@example.com");
  assert.equal(JSON.stringify(await hosts.list()).includes("rnd_secret_token_value"), false);
});

test("a token the CLI officially prints is used, and asked for each time", async (t) => {
  const bin = join(await folder(t), "bin");
  await mkdir(bin);
  await writeFile(join(bin, "gh"), '#!/bin/sh\n[ "$1 $2" = "auth token" ] && echo gho_from_the_cli_1234\n');
  await chmod(join(bin, "gh"), 0o755);
  const was = process.env.PATH;
  process.env.PATH = `${bin}:${was ?? ""}`;
  t.after(() => { process.env.PATH = was; });
  const github = await fakeService(t, ({ url }) => url.pathname === "/user"
    ? { body: { login: "octo" } }
    : { body: [{ name: "octo.github.io", full_name: "octo/octo.github.io", has_pages: true, owner: { login: "octo" }, pushed_at: "2026-02-02T00:00:00Z" }, { name: "x", full_name: "octo/x", has_pages: false, owner: { login: "octo" } }] });
  const { hosts, keys } = setup({ github: github.url });
  const result = await hosts.connect("github");
  assert.equal(result.state, "connected");
  assert.equal(result.state === "connected" && result.provider.via, "cli");
  assert.equal(keys.saved.size, 0, "a CLI token isn't copied into the keychain");
  const { sites } = await hosts.sites();
  assert.equal(github.asked.at(-1)?.headers.authorization, "Bearer gho_from_the_cli_1234");
  assert.deepEqual(sites.map(({ url }) => url), ["https://octo.github.io/"]);
});

test("a CLI that isn't signed in is left to the person, and a missing one says so", async (t) => {
  const bin = join(await folder(t), "bin");
  await mkdir(bin);
  await writeFile(join(bin, "fly"), "#!/bin/sh\nexit 1\n");
  await chmod(join(bin, "fly"), 0o755);
  const was = process.env.PATH;
  process.env.PATH = bin;
  t.after(() => { process.env.PATH = was; });
  const { hosts } = setup({});
  const fly = await hosts.connect("fly");
  assert.equal(fly.state, "run-yourself");
  assert.equal(fly.state === "run-yourself" && fly.command, "fly auth login");
  assert.equal((await hosts.connect("surge")).state, "install");
  const porkbun = await hosts.connect("porkbun");
  assert.equal(porkbun.state, "needs-token");
});

/** A Netlify DNS stand-in that can be told to fail on the Nth record it's asked to add. */
async function dnsStandIn(t: Parameters<typeof fakeService>[0], failOn: number | null) {
  const records = [{ id: "r1", type: "A", hostname: "example.com", value: "192.0.2.1", ttl: 3600 }];
  let adds = 0;
  let next = 1;
  const service = await fakeService(t, ({ method, url, json }: any) => {
    const path = url.pathname;
    if (path === "/user") return { body: { email: "me@example.com" } };
    if (path === "/dns_zones") return { body: [{ id: "z1", name: "example.com", account_name: "Me" }] };
    if (path === "/dns_zones/z1/dns_records" && method === "GET") return { body: records };
    if (path === "/dns_zones/z1/dns_records" && method === "POST") {
      adds += 1;
      if (adds === failOn) return { status: 500, body: { message: "internal trouble" } };
      const body = json();
      const made = { id: `n${++next}`, ...body };
      records.push(made);
      return { status: 201, body: made };
    }
    if (method === "DELETE") {
      const at = records.findIndex(({ id }) => path.endsWith(`/${id}`));
      if (at >= 0) records.splice(at, 1);
      return { status: 204 };
    }
    return { status: 404, body: { message: "no" } };
  });
  return { ...service, records };
}

const add = (name: string, content: string) => ({ kind: "add" as const, fields: { type: "TXT" as const, name, content, ttl: 3600, proxied: false } });

test("DNS drafts apply step by step and undo, on a provider that isn't Cloudflare", async (t) => {
  const netlify = await dnsStandIn(t, null);
  const { hosts, dns, store } = setup({ netlify: netlify.url });
  await hosts.connect("netlify", "nfp_token_value_1234");
  const { zones } = await hosts.zones();
  const zone = zones.find(({ provider }) => provider === "netlify");
  assert.ok(zone);
  assert.equal(zone.id, "netlify:z1");
  assert.equal(zone.changes, "steps");
  const draft = await dns.add(zone, [add("a", "one"), add("b", "two")], "an agent");
  assert.equal(netlify.records.length, 1, "drafting changes nothing");
  const applied = await dns.apply(zone, draft.map(({ id }) => id));
  assert.equal(netlify.records.length, 3);
  assert.equal(dns.draft(zone.id).length, 0);
  assert.equal(netlify.asked.at(-2)?.headers.authorization, "Bearer nfp_token_value_1234");
  await dns.draftUndo(applied.id);
  const undo = dns.draft(zone.id);
  assert.deepEqual(undo.map(({ kind }) => kind), ["delete", "delete"]);
  await dns.apply(zone, undo.map(({ id }) => id));
  assert.deepEqual(netlify.records.map(({ id }) => id), ["r1"]);
  assert.ok(store.log);
});

test("a failure part way stops there, says what was applied, and keeps the rest in the draft", async (t) => {
  const netlify = await dnsStandIn(t, 2);
  const { hosts, dns } = setup({ netlify: netlify.url });
  await hosts.connect("netlify", "nfp_token_value_1234");
  const zone = (await hosts.zones()).zones[0];
  assert.ok(zone);
  const draft = await dns.add(zone, [add("a", "one"), add("b", "two"), add("c", "three")], null);
  await assert.rejects(dns.apply(zone, draft.map(({ id }) => id)), (error: Error) => {
    assert.match(error.message, /Stopped at "Add TXT b\.example\.com two"/);
    assert.match(error.message, /Applied before it: Add TXT a\.example\.com one/);
    assert.match(error.message, /Not applied, still in the draft: Add TXT b/);
    return true;
  });
  assert.equal(netlify.records.length, 2, "only the first add landed, and the third wasn't tried");
  assert.deepEqual(dns.draft(zone.id).map((change) => change.kind === "add" && change.after.content), ["two", "three"]);
  assert.equal(dns.applied().length, 1, "what did land can be undone");
});

test("a record changed elsewhere stops the whole draft before anything is written", async (t) => {
  const netlify = await dnsStandIn(t, null);
  const { hosts, dns } = setup({ netlify: netlify.url });
  await hosts.connect("netlify", "nfp_token_value_1234");
  const zone = (await hosts.zones()).zones[0];
  assert.ok(zone);
  const draft = await dns.add(zone, [{ kind: "delete", recordId: "r1" }, add("a", "one")], null);
  const first = netlify.records[0];
  assert.ok(first);
  first.value = "192.0.2.99";
  await assert.rejects(dns.apply(zone, draft.map(({ id }) => id)), /changed somewhere else/);
  assert.equal(netlify.records.length, 1);
});
