import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Dns } from "../server/dns.ts";
import { Hosts } from "../server/hosts.ts";
import { DNS } from "../server/hosts/dns.ts";
import { bySets, plainValue, wireValue } from "../server/hosts/kit.ts";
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

/** A Netlify stand-in with a CNAME, which has to go before anything can replace it. `refuse` turns adds away. */
async function cnameStandIn(t: Parameters<typeof fakeService>[0], refuse: (content: string) => boolean) {
  const records = [{ id: "c1", type: "CNAME", hostname: "www.example.com", value: "old.example.net", ttl: 3600 }];
  let next = 0;
  const service = await fakeService(t, ({ method, url, json }) => {
    if (url.pathname === "/user") return { body: { email: "me@example.com" } };
    if (url.pathname === "/dns_zones") return { body: [{ id: "z1", name: "example.com", account_name: "Me" }] };
    if (method === "POST") {
      const body = json();
      if (refuse(body.value) || records.some((one) => one.hostname === body.hostname)) return { status: 422, body: { message: "refused" } };
      const made = { id: `n${++next}`, ...body };
      records.push(made);
      return { status: 201, body: made };
    }
    if (method === "DELETE") {
      records.splice(records.findIndex(({ id }) => url.pathname.endsWith(`/${id}`)), 1);
      return { status: 204 };
    }
    return { body: records };
  });
  return { ...service, records };
}

async function changeCname(t: Parameters<typeof fakeService>[0], refuse: (content: string) => boolean) {
  const netlify = await cnameStandIn(t, refuse);
  const made = setup({ netlify: netlify.url });
  await made.hosts.connect("netlify", "nfp_token_value_1234");
  const zone = (await made.hosts.zones()).zones[0]!;
  const draft = await made.dns.add(zone, [{ kind: "edit", recordId: "c1", fields: { type: "CNAME", name: "www", content: "new.example.net", ttl: 3600, proxied: false } }], null);
  const error = await made.dns.apply(zone, draft.map(({ id }) => id)).then(() => null, (cause: Error) => cause.message);
  return { ...made, netlify, zone, error };
}

test("a Netlify change that fails after the delete puts the old record back and says so", async (t) => {
  const { netlify, dns, zone, error } = await changeCname(t, (content) => content === "new.example.net");
  assert.match(error ?? "", /deleted and then put back/);
  assert.doesNotMatch(error ?? "", /Nothing was applied/);
  assert.deepEqual(netlify.records.map(({ value }) => value), ["old.example.net"]);
  const [left] = dns.draft(zone.id);
  assert.equal(left?.kind === "edit" && left.before.id, netlify.records[0]?.id, "the draft follows the new id, so it can be retried");
});

test("a record that can't be put back is in the history, and the draft offers to add the new one", async (t) => {
  const { netlify, dns, zone, error } = await changeCname(t, () => true);
  assert.match(error ?? "", /couldn't be put back/);
  assert.doesNotMatch(error ?? "", /Nothing was applied/);
  assert.equal(netlify.records.length, 0);
  assert.deepEqual(dns.applied()[0]?.changes.map(({ kind }) => kind), ["delete"]);
  assert.deepEqual(dns.draft(zone.id).map(({ kind }) => kind), ["add"]);
});

test("a delete made to clear the way for a new record is undone when the add fails", async (t) => {
  const netlify = await cnameStandIn(t, (content) => content === "192.0.2.7");
  const { hosts, dns } = setup({ netlify: netlify.url });
  await hosts.connect("netlify", "nfp_token_value_1234");
  const zone = (await hosts.zones()).zones[0]!;
  const draft = await dns.add(zone, [{ kind: "delete", recordId: "c1" }, { kind: "add", fields: { type: "A", name: "www", content: "192.0.2.7", ttl: 3600, proxied: false } }], null);
  await assert.rejects(dns.apply(zone, draft.map(({ id }) => id)), /deleted and then put back/);
  assert.deepEqual(netlify.records.map(({ value }) => value), ["old.example.net"]);
  assert.equal(dns.applied().length, 0);
  assert.equal(dns.draft(zone.id).length, 2);
});

test("a renamed set record is added before the old one is removed", async () => {
  const sets = new Map([["a.example.com TXT", ["one"]]]);
  const order: string[] = [];
  const api = bySets({
    read: async () => [...sets].map(([key, values]) => ({ name: key.split(" ")[0]!, type: "TXT", ttl: 3600, values })),
    write: async (_zone, name, type, _ttl, values) => { order.push(`write ${name}`); sets.set(`${name} ${type}`, values); },
    remove: async (_zone, name, type) => { order.push(`remove ${name}`); sets.delete(`${name} ${type}`); },
  });
  const zone = { id: "z", name: "example.com" };
  const [record] = await api.records(zone);
  await api.edit(zone, record!, { type: "TXT", name: "b.example.com", content: "one", ttl: 3600, proxied: false });
  assert.deepEqual(order, ["write b.example.com", "remove a.example.com"]);
});

test("Hetzner reads every page, so adding a TXT keeps the ones past the first hundred", async (t) => {
  const many = Array.from({ length: 100 }, (_, n) => ({ name: `h${n}`, type: "A", ttl: 3600, records: [{ value: "192.0.2.1" }] }));
  const spf = { name: "@", type: "TXT", ttl: 3600, records: [{ value: '"v=spf1 -all"' }] };
  const hetzner = await fakeService(t, ({ method, url }) => {
    if (method === "POST") return { body: {} };
    const second = url.searchParams.get("page") === "2";
    return { body: { rrsets: second ? [spf] : many, meta: { pagination: { next_page: second ? null : 2 } } } };
  });
  const api = DNS.hetzner!({ secret: "t", base: hetzner.url });
  await api.add({ id: "1", name: "example.com" }, { type: "TXT", name: "example.com", content: "verify=1", ttl: 3600, proxied: false });
  assert.deepEqual(hetzner.asked.at(-1)?.json().records, [{ value: '"v=spf1 -all"' }, { value: '"verify=1"' }]);
});

test("a long TXT value in several strings survives being read and written again", () => {
  const key = `v=DKIM1; k=rsa; p=${"A".repeat(400)}`;
  const wire = `"${key.slice(0, 255)}" "${key.slice(255)}"`;
  assert.equal(plainValue("TXT", wire), key);
  assert.equal(wireValue("TXT", key), wire);
  assert.equal(wireValue("TXT", wire), wire);
  assert.equal(plainValue("TXT", wireValue("TXT", 'say "hi" \\ bye')), 'say "hi" \\ bye');
});
