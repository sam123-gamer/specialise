import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Dns, risks, tidy } from "../server/dns.ts";
import { Services } from "../server/services.ts";
import { Store } from "../server/store.ts";
import { deployFiles, projectName } from "../server/vercel.ts";
import { fakeService, FakeKeys, folder } from "./helpers.ts";

const zone = { id: "z1", name: "example.com" };

/** Behaves like Cloudflare's DNS API, including all-or-nothing batches. */
async function cloudflare(t: TestContext) {
  let next = 10;
  const records = new Map<string, any>([
    ["r1", { id: "r1", type: "A", name: "example.com", content: "192.0.2.1", ttl: 1, proxied: true, proxiable: true, comment: null }],
    ["r2", { id: "r2", type: "MX", name: "example.com", content: "mail.example.com", ttl: 300, proxied: false, proxiable: false, priority: 10, comment: "keep" }],
    ["r3", { id: "r3", type: "SRV", name: "_x._tcp.example.com", content: "1 5 80 a.example.com", ttl: 1, proxied: false, proxiable: false, data: { port: 80 } }],
  ]);
  const ok = (result: unknown, page = 1, total = 1) => ({ body: { success: true, errors: [], result, result_info: { page, total_pages: total } } });
  const service = await fakeService(t, ({ url, headers, method, json }) => {
    if (headers.authorization !== "Bearer good-token") return { status: 401, body: { success: false, errors: [{ code: 1, message: "Bad token" }], result: null } };
    if (url.pathname === "/zones") return ok([{ ...zone, status: "active", account: { id: "a1", name: "Mine" } }]);
    if (url.pathname === "/zones/z1/dns_records") { // Two pages, to prove both are read.
      const page = Number(url.searchParams.get("page"));
      const all = [...records.values()];
      return ok(page === 1 ? all.slice(0, 2) : all.slice(2), page, 2);
    }
    if (url.pathname === "/zones/z1/dns_records/batch" && method === "POST") {
      const { deletes, patches, posts } = json();
      for (const { id } of deletes) records.delete(id);
      for (const patch of patches) records.set(patch.id, { ...records.get(patch.id), ...patch });
      const added = posts.map((post: any) => ({ proxiable: post.type === "A", ...post, id: `n${next++}` }));
      for (const record of added) records.set(record.id, record);
      return ok({ deletes, patches, posts: added });
    }
    return { status: 404, body: { success: false, errors: [{ message: "No route" }], result: null } };
  });
  return { ...service, records };
}

async function connected(t: TestContext) {
  const cf = await cloudflare(t);
  const store = new Store(":memory:");
  const keys = new FakeKeys();
  const services = new Services({ store, keys, addresses: { cloudflare: cf.url }, changed() {} });
  await services.connect("cloudflare", "good-token");
  return { cf, store, keys, services, dns: new Dns(store, () => services.cloudflare(), () => {}) };
}
const a = (name: string, content: string) => ({ type: "A" as const, name, content, ttl: 1, proxied: false });

test("a refused token isn't saved, and a good one goes only to the keychain", async (t) => {
  const { services, keys, store } = await connected(t);
  await assert.rejects(services.connect("cloudflare", "wrong-token"), /didn't accept that token/);
  assert.equal(keys.saved.get("service-cloudflare"), "good-token");
  assert.equal(services.list().find(({ id }) => id === "cloudflare")?.account, "example.com");
  assert.ok(!JSON.stringify(store.activity("", 100)).includes("good-token"));
});

test("drafting changes nothing live, applying sends one batch, and undo drafts the reverse", async (t) => {
  const { cf, dns } = await connected(t);
  const [add] = await dns.add(zone, [{ kind: "add", fields: a("www", "192.0.2.9") }], null);
  const draft = await dns.add(zone, [{ kind: "delete", recordId: "r3" }, { kind: "edit", recordId: "r1", fields: a("@", "192.0.2.2") }], "An agent");
  assert.equal(add?.kind === "add" && add.after.name, "www.example.com");
  assert.equal(draft.length, 3);
  assert.equal(cf.records.size, 3);
  assert.ok(!cf.asked.some(({ method }) => method === "POST"));

  const applied = await dns.apply(zone, draft.map(({ id }) => id));
  assert.equal(cf.asked.filter(({ method }) => method === "POST").length, 1);
  assert.equal(cf.records.get("r1").content, "192.0.2.2");
  assert.ok(!cf.records.has("r3"));
  assert.deepEqual(dns.draft(zone.id), []);

  await dns.draftUndo(applied.id);
  const undo = dns.draft(zone.id);
  assert.deepEqual(undo.map(({ kind }) => kind).sort(), ["add", "delete", "edit"]);
  await dns.apply(zone, undo.map(({ id }) => id));
  assert.equal(cf.records.get("r1").content, "192.0.2.1");
  assert.equal(cf.records.get("r1").proxied, true);
  assert.ok([...cf.records.values()].some((record) => record.type === "SRV" && record.data.port === 80));
  assert.ok(![...cf.records.values()].some(({ name }) => name === "www.example.com"));
});

test("only what was reviewed is applied, and a record changed elsewhere stops everything", async (t) => {
  const { cf, dns } = await connected(t);
  const reviewed = (await dns.add(zone, [{ kind: "add", fields: a("one", "192.0.2.5") }], null)).map(({ id }) => id);
  await dns.add(zone, [{ kind: "add", fields: a("sneaky", "192.0.2.6") }], "An agent");
  await dns.apply(zone, reviewed);
  assert.ok([...cf.records.values()].some(({ name }) => name === "one.example.com"));
  assert.ok(![...cf.records.values()].some(({ name }) => name === "sneaky.example.com"));
  assert.equal(dns.draft(zone.id).length, 1);

  const all = (await dns.add(zone, [{ kind: "delete", recordId: "r1" }], null)).map(({ id }) => id);
  cf.records.get("r1").content = "203.0.113.1";
  await assert.rejects(dns.apply(zone, all), /changed somewhere else[\s\S]*Nothing was applied/);
  assert.ok(cf.records.has("r1"));
  await assert.rejects(dns.apply(zone, ["not-in-the-draft"]), /changed since you reviewed/);
});

test("mistakes are caught before they reach Cloudflare, and risky changes say why", () => {
  const base = { ttl: 1, proxied: false };
  assert.throws(() => tidy({ ...base, type: "A", name: "x", content: "999.1.1.1" }, zone.name), /IPv4/);
  assert.throws(() => tidy({ ...base, type: "MX", name: "@", content: "mail.example.com" }, zone.name), /priority/);
  assert.throws(() => tidy({ ...base, type: "TXT", name: "x", content: "hi", proxied: true }, zone.name), /can't proxy/);
  assert.throws(() => tidy({ ...base, type: "CNAME", name: "a b", content: "x.com" }, zone.name), /valid name/);
  assert.equal(tidy({ ...base, type: "A", name: "*.dev", content: "192.0.2.1" }, zone.name).name, "*.dev.example.com");
  const mail = { id: "1", proxiable: false, type: "TXT", name: "example.com", content: "v=spf1 -all", ttl: 1 };
  assert.match(risks({ kind: "delete", before: mail } as never, zone.name).join(), /Email/);
});

test("deploys leave out secrets, ignored files and links, and name projects safely", async (t) => {
  const root = await folder(t);
  await mkdir(join(root, "node_modules/x"), { recursive: true });
  for (const [path, text] of Object.entries({ "index.html": "hi", ".env": "KEY=1", "skip.log": "x", ".gitignore": "*.log\n", "node_modules/x/i.js": "" })) await writeFile(join(root, path), text);
  await symlink("/etc/hosts", join(root, "hosts"));
  const plain = await deployFiles(root);
  assert.deepEqual(plain.paths.filter((path) => path !== "skip.log"), [".gitignore", "index.html"]);
  execFileSync("git", ["init", "-q"], { cwd: root });
  const tracked = await deployFiles(root);
  assert.deepEqual(tracked.paths.sort(), [".gitignore", "index.html"]);
  assert.deepEqual(tracked.left, [".env"]);
  assert.equal(projectName("/x/My Great_App!"), "my-great_app");
});

test("a deploy uploads each file, waits for the build, and setting up a domain drafts its DNS", async (t) => {
  const { cf, store, keys } = await connected(t);
  const root = await folder(t);
  await writeFile(join(root, "index.html"), "<h1>hi</h1>");
  let checks = 0;
  const deployment = (readyState: string) => ({ id: "dpl_1", name: "shop", projectId: "prj_1", url: "shop-1.vercel.app", readyState, target: "production", createdAt: 5 });
  const vercel = await fakeService(t, ({ url, method, headers }) => {
    if (headers.authorization !== "Bearer vercel-token") return { status: 403, body: { error: { message: "Not authorized", invalidToken: true } } };
    const path = `${method} ${url.pathname}`;
    if (path === "GET /v2/user") return { body: { user: { username: "sam" } } };
    if (path === "POST /v2/files") return { body: {} };
    if (path === "POST /v13/deployments") return { body: deployment("QUEUED") };
    if (path === "GET /v13/deployments/dpl_1") return { body: deployment(++checks > 1 ? "READY" : "BUILDING") };
    if (path === "GET /v9/projects/shop/domains") return { body: { domains: [] } };
    if (path === "POST /v10/projects/shop/domains") return { body: { name: "shop.example.com", verified: false, verification: [{ type: "TXT", domain: "_vercel.example.com", value: "vc-domain-verify=shop.example.com,abc" }] } };
    if (path === "GET /v6/domains/shop.example.com/config") return { body: { misconfigured: true, recommendedCNAME: [{ rank: 2, value: "old." }, { rank: 1, value: "abc.vercel-dns-017.com." }], recommendedIPv4: [] } };
    return { status: 404, body: { error: { message: `No ${path}` } } };
  });
  const services = new Services({ store, keys, addresses: { vercel: vercel.url, cloudflare: cf.url }, changed() {} });
  await assert.rejects(services.connect("vercel", "wrong-token"), /didn't accept/);
  await services.connect("vercel", "vercel-token");
  await services.connect("cloudflare", "good-token");

  const result = await services.deploy({ folder: root, project: "shop", production: true, wait: AbortSignal.timeout(20_000) });
  assert.equal(result.deployment.state, "READY");
  const upload = vercel.asked.find(({ url }) => url.pathname === "/v2/files");
  assert.equal(upload?.body.toString(), "<h1>hi</h1>");
  const sent = vercel.asked.find(({ method, url }) => method === "POST" && url.pathname === "/v13/deployments")?.json();
  assert.deepEqual([sent.name, sent.target, sent.files[0].file, sent.files[0].sha], ["shop", "production", "index.html", upload?.headers["x-vercel-digest"]]);

  const dns = new Dns(store, () => services.cloudflare(), () => {});
  const setUp = await services.setUpDomain("shop", "https://Shop.example.com/", dns);
  assert.deepEqual([setUp.zoneId, setUp.ready], ["z1", false]);
  assert.deepEqual(dns.draft("z1").map((change) => change.kind === "add" && [change.after.type, change.after.name, change.after.content, change.after.proxied]), [
    ["CNAME", "shop.example.com", "abc.vercel-dns-017.com", false],
    ["TXT", "_vercel.example.com", "vc-domain-verify=shop.example.com,abc", false],
  ]);
  assert.equal(cf.asked.filter(({ method }) => method === "POST").length, 0, "nothing goes live until it's applied");
});
