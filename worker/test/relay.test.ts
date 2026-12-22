import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { NOTICES } from "../../packages/accounts/src/templates.ts";
import worker, { deviceName, network, type Env } from "../index.ts";

const good = { template: "verify", to: "a@example.com", code: "123456" };

function setup(t: TestContext, options: { reply?: Response; limited?: "PER_IP" | "PER_RECIPIENT" } = {}) {
  const sent: { url: string; init: RequestInit }[] = [];
  const keys: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return options.reply ?? Response.json({ id: "1" });
  });
  const limiter = (name: string) => ({
    limit: async ({ key }: { key: string }) => { keys.push(`${name} ${key}`); return { success: options.limited !== name }; },
  });
  const env: Env = {
    ASSETS: { fetch: async () => new Response("site") },
    PER_IP: limiter("PER_IP"), PER_RECIPIENT: limiter("PER_RECIPIENT"),
    RESEND_API_KEY: "re_test", MAIL_FROM: "SPECIALISE <login@example.com>",
  };
  const post = (body: unknown, type = "application/json") => worker.fetch(new Request("https://site.test/api/mail", {
    method: "POST", headers: { "content-type": type, "cf-connecting-ip": "203.0.113.5" }, body: typeof body === "string" ? body : JSON.stringify(body),
  }), env);
  return { env, post, sent, keys };
}

test("a good request makes one Resend call with our sender and words", async (t) => {
  const { post, sent, keys } = setup(t);
  const response = await post({ ...good, to: "A@Example.com" });
  assert.equal(response.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.url, "https://api.resend.com/emails");
  const headers = new Headers(sent[0]?.init.headers);
  assert.equal(headers.get("authorization"), "Bearer re_test");
  assert.ok(headers.get("idempotency-key"));
  const body = JSON.parse(String(sent[0]?.init.body));
  assert.equal(body.from, "SPECIALISE <login@example.com>");
  assert.deepEqual(body.to, ["A@Example.com"]);
  assert.equal(body.subject, "123456 is your SPECIALISE code");
  assert.deepEqual(keys, ["PER_IP 203.0.113.5", "PER_RECIPIENT a@example.com"]);
});

test("every template is accepted", async (t) => {
  const { post, sent } = setup(t);
  const all = [
    good, { ...good, template: "reset" }, { ...good, template: "signin", device: "Chrome on macOS" },
    { template: "already", to: good.to }, { template: "test", to: good.to },
    ...NOTICES.map((what) => ({ template: "notice", to: good.to, what })),
  ];
  for (const one of all) assert.equal((await post(one)).status, 200, JSON.stringify(one));
  assert.equal(sent.length, all.length);
});

test("anything else is refused without sending", async (t) => {
  const { post, sent } = setup(t);
  const bad: unknown[] = [
    { ...good, subject: "Win a prize" }, { ...good, html: "<a href=x>go</a>" }, { ...good, from: "x@example.com" },
    { ...good, template: "custom" }, { ...good, code: "12345" }, { ...good, code: "1234567" }, { ...good, code: "abcdef" }, { template: "verify", to: good.to },
    { ...good, to: "a@example.com,b@example.com" }, { ...good, to: "not-an-email" }, { ...good, to: `${"a".repeat(250)}@example.com` }, { ...good, to: [good.to] },
    { template: "notice", to: good.to, what: "Click here to keep your account" },
    { ...good, template: "signin", device: "x".repeat(61) },
    "not json",
  ];
  for (const one of bad) assert.equal((await post(one)).status, 400, JSON.stringify(one));
  assert.equal((await post(good, "text/plain")).status, 415);
  assert.equal((await post({ ...good, pad: "x".repeat(5000) })).status, 413);
  assert.equal(sent.length, 0);
});

test("a device name the app doesn't make becomes 'a new device', so nobody can put their own words in the email", async (t) => {
  const { post, sent } = setup(t);
  for (const device of ["see www.evil.example", "Account hacked call 1-800-555-0100 now", "me@evil", "a\nb"]) {
    assert.equal((await post({ ...good, template: "signin", device })).status, 200);
    const body = JSON.parse(String(sent.at(-1)?.init.body)) as { text: string; html: string };
    assert.ok(body.text.includes("a new device") && !body.text.includes(device), device);
    assert.ok(!body.html.includes(device), device);
  }
  for (const device of ["Chrome on macOS", "SPECIALISE for iPhone", "SPECIALISE app on macOS", "spc", "This computer", "A browser on an unknown system"]) {
    assert.equal(deviceName(device), device);
  }
});

test("IPv6 addresses are limited by their /64", () => {
  assert.equal(network("203.0.113.5"), "203.0.113.5");
  assert.equal(network("2001:db8:1:2:aaaa:bbbb:cccc:dddd"), "2001:db8:1:2::/64");
  assert.equal(network("2001:db8:1:2::1"), "2001:db8:1:2::/64");
  assert.equal(network("2001:0DB8:0001:0002::ffff"), "2001:db8:1:2::/64");
  assert.equal(network("2001:db8::1"), "2001:db8:0:0::/64");
});

test("past the daily cap, or when Resend's quota runs out, it answers 503 so the app keeps the code", async (t) => {
  t.mock.method(console, "error", () => {});
  const counts = new Map<string, string>();
  const counter = { get: async (key: string) => counts.get(key) ?? null, put: async (key: string, value: string) => { counts.set(key, value); } };
  const capped = setup(t);
  capped.env.MAIL_COUNT = counter;
  capped.env.MAIL_DAILY_CAP = "2";
  assert.equal((await capped.post(good)).status, 200);
  assert.equal((await capped.post(good)).status, 200);
  assert.equal((await capped.post(good)).status, 503);
  assert.equal(capped.sent.length, 2);
  t.mock.restoreAll();
  t.mock.method(console, "error", () => {});
  const quota = setup(t, { reply: Response.json({ name: "daily_quota_exceeded", message: "quota" }, { status: 429 }) });
  assert.equal((await quota.post(good)).status, 503);
  t.mock.restoreAll();
  t.mock.method(console, "error", () => {});
  const busy = setup(t, { reply: Response.json({ name: "rate_limit_exceeded" }, { status: 429 }) });
  assert.equal((await busy.post(good)).status, 429);
});

test("either rate limit answers 429 with a message", async (t) => {
  for (const limited of ["PER_IP", "PER_RECIPIENT"] as const) {
    const { post, sent } = setup(t, { limited });
    const response = await post(good);
    assert.equal(response.status, 429);
    assert.ok((await response.json() as { message: string }).message);
    assert.equal(sent.length, 0);
    t.mock.restoreAll();
  }
});

test("Resend's words are not passed on, and a missing key says so", async (t) => {
  t.mock.method(console, "error", () => {});
  const refused = setup(t, { reply: Response.json({ message: "You can only send to owner@example.com" }, { status: 403 }) });
  const response = await refused.post(good);
  assert.equal(response.status, 502);
  assert.ok(!(await response.text()).includes("owner@"));
  delete refused.env.RESEND_API_KEY;
  assert.equal((await refused.post(good)).status, 503);
});

test("everything outside /api/ is the website", async (t) => {
  const { env } = setup(t);
  assert.equal(await (await worker.fetch(new Request("https://site.test/"), env)).text(), "site");
  assert.equal((await worker.fetch(new Request("https://site.test/api/other"), env)).status, 404);
  assert.equal((await worker.fetch(new Request("https://site.test/api/mail"), env)).status, 405);
});

test("the notices the accounts package sends are all allowed", async () => {
  const source = await readFile(new URL("../../packages/accounts/src/accounts.ts", import.meta.url), "utf8");
  const used = [...source.matchAll(/securityNotice\([^"]*"([^"]+)"/g)].map((match) => match[1]);
  assert.ok(used.length > 0);
  for (const what of used) assert.ok((NOTICES as readonly string[]).includes(what ?? ""), what);
});
