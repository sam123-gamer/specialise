import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { NOTICES } from "../../packages/accounts/src/templates.ts";
import worker, { type Env } from "../index.ts";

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
    ...["see www.evil.example", "https://evil", "me@evil", "a\nb", "x".repeat(61)].map((device) => ({ ...good, template: "signin", device })),
    "not json",
  ];
  for (const one of bad) assert.equal((await post(one)).status, 400, JSON.stringify(one));
  assert.equal((await post(good, "text/plain")).status, 415);
  assert.equal((await post({ ...good, pad: "x".repeat(5000) })).status, 413);
  assert.equal(sent.length, 0);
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
