import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { startApp } from "../server/app.ts";
import { FakeKeys, fakeService, folder } from "./helpers.ts";

const secret = "test-secret";
const password = "a long test passphrase";

/** Sets environment variables for one test and puts them back afterwards. */
function setEnv(t: TestContext, values: Record<string, string | undefined>) {
  const apply = (name: string, value: string | undefined) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  for (const [name, value] of Object.entries(values)) {
    const before = process.env[name];
    apply(name, value);
    t.after(() => apply(name, before));
  }
}

async function launch(t: TestContext, env: Record<string, string | undefined> = { SPECIALISE_MAIL: "outbox" }) {
  setEnv(t, { SPECIALISE_MAIL: undefined, SPECIALISE_MAIL_RELAY: undefined, SPECIALISE_RESEND_URL: undefined, RESEND_API_KEY: undefined, SPECIALISE_MAIL_FROM: undefined, ...env });
  const home = await folder(t);
  await mkdir(join(home, "web"), { recursive: true });
  await writeFile(join(home, "web/index.html"), "<title>page</title>");
  const mail: { to: string; text: string }[] = [];
  const app = await startApp({
    database: join(home, "app.db"), keys: new FakeKeys(), settings: { connected: [], values: {} }, settingsPath: join(home, "settings.json"), port: 0, secret, web: join(home, "web"),
    printMail: (email) => void mail.push(email as { to: string; text: string }),
  });
  t.after(() => app.close());
  const url = `http://127.0.0.1:${app.port}`;
  const post = async (name: string, input: unknown = {}, session?: string) => {
    const response = await fetch(`${url}/api/${name}`, { method: "POST", headers: { authorization: `Bearer ${secret}`, ...(session ? { "x-specialise-session": session } : {}) }, body: JSON.stringify(input) });
    return { status: response.status, body: await response.json() as any };
  };
  const lastCode = () => /\b(\d{6})\b/.exec(mail.at(-1)?.text ?? "")?.[1] ?? "";
  const join_ = async (email = "a@example.com", session?: string) => {
    const { body } = await post("signUp", { email, name: "A", password }, session);
    return (await post("verifyCode", { challenge: body.challenge, code: lastCode() })).body.session as string;
  };
  return { post, mail, lastCode, join: join_ };
}

test("the app refuses everything without a session, except sign-in steps", async (t) => {
  const { post } = await launch(t);
  assert.equal((await post("accountState")).status, 200);
  const refused = await post("agents");
  assert.equal(refused.status, 401);
  assert.equal(refused.body.code, "signed_out");
});

test("sign-up needs the emailed code, which works once", async (t) => {
  const { post, lastCode, mail } = await launch(t);
  const { body } = await post("signUp", { email: "a@example.com", name: "A", password });
  const code = lastCode();
  assert.match(code, /^\d{6}$/);
  assert.ok(!JSON.stringify(body).includes(code), "the code never goes back to the page");
  const wrong = await post("verifyCode", { challenge: body.challenge, code: code === "000000" ? "111111" : "000000" });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.code, "wrong_code");
  const right = await post("verifyCode", { challenge: body.challenge, code });
  assert.ok(right.body.session);
  const again = await post("verifyCode", { challenge: body.challenge, code });
  assert.ok(again.status >= 400 && !again.body.session, "a used code can't be used again");
  assert.equal(mail.length, 1);
  assert.equal((await post("me", {}, right.body.session)).body.email, "a@example.com");
});

test("sign-in answers the same for a missing account and a wrong password", async (t) => {
  const { post, join } = await launch(t);
  await join();
  const missing = await post("signIn", { email: "nobody@example.com", password });
  const wrong = await post("signIn", { email: "a@example.com", password: "not the right one at all" });
  assert.equal(missing.status, wrong.status);
  assert.equal(missing.body.error, wrong.body.error);
  assert.equal(missing.body.code, wrong.body.code);
});

test("password reset gives the same answer for unknown emails and signs other sessions out", async (t) => {
  const { post, join, mail, lastCode } = await launch(t);
  const session = await join();
  const unknown = await post("requestReset", { email: "nobody@example.com" });
  const known = await post("requestReset", { email: "a@example.com" });
  assert.equal(unknown.status, known.status);
  assert.deepEqual(Object.keys(unknown.body).sort(), Object.keys(known.body).sort());
  assert.equal(mail.filter((one) => one.to === "nobody@example.com").length, 0);
  const done = await post("resetPassword", { challenge: known.body.challenge, code: lastCode(), password: "another long passphrase here" });
  assert.ok(done.body.session);
  assert.equal((await post("me", {}, session)).status, 401);
});

test("signing out ends the session", async (t) => {
  const { post, join } = await launch(t);
  const session = await join();
  assert.equal((await post("signOut", {}, session)).status, 200);
  assert.equal((await post("me", {}, session)).status, 401);
});

test("too many wrong passwords are slowed down and refused for a while", async (t) => {
  const { post, join } = await launch(t);
  await join();
  let last = { status: 0, body: {} as any };
  for (let i = 0; i < 12; i += 1) last = await post("signIn", { email: "a@example.com", password: "wrong wrong wrong wrong" });
  assert.equal(last.body.code, "wait", "repeated tries are slowed down");
  assert.ok(last.body.retryAfter > 0);
  const right = await post("signIn", { email: "a@example.com", password });
  assert.ok(!right.body.challenge && !right.body.session, "the right password doesn't get through during the wait");
});

test("a weak password is refused, and only the first account can set up email", async (t) => {
  const { post, join } = await launch(t);
  assert.equal((await post("signUp", { email: "b@example.com", name: "B", password: "short" })).status, 400);
  const owner = await join();
  const second = await join("c@example.com", owner);
  const refused = await post("setUpEmail", { key: "re_abcdefghijkl", from: "SPECIALISE <login@example.com>" }, second);
  assert.equal(refused.status, 400);
  assert.equal((await post("me", {}, second)).body.owner, false);
});

test("codes are routed to the terminal unless something carries them", async (t) => {
  const { codeRoute } = await import("../server/account.ts");
  assert.equal(codeRoute(undefined), "terminal");
  assert.equal(codeRoute(() => {}), "notification");
  const { post } = await launch(t);
  assert.equal((await post("accountState")).body.codes, "notification");
});

test("RESEND_API_KEY alone sends codes through Resend, from its test sender until one is saved", async (t) => {
  const { createServer } = await import("node:http");
  const { TEST_SENDER } = await import("../server/account.ts");
  const sent: { auth?: string; body: { from: string; to: string[]; text: string } }[] = [];
  const resend = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      sent.push({ auth: request.headers.authorization, body: JSON.parse(raw) });
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "test" }));
    });
  });
  await new Promise<void>((done) => resend.listen(0, "127.0.0.1", done));
  t.after(() => void resend.close());

  const { post, mail } = await launch(t, { RESEND_API_KEY: "re_from_the_environment", SPECIALISE_RESEND_URL: `http://127.0.0.1:${(resend.address() as { port: number }).port}` });
  assert.equal((await post("accountState")).body.mail, "resend");
  const { body } = await post("signUp", { email: "a@example.com", name: "A", password });
  assert.equal(mail.length, 0, "nothing falls back to the local outbox");
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.auth, "Bearer re_from_the_environment");
  assert.equal(sent[0]?.body.from, TEST_SENDER);
  assert.deepEqual(sent[0]?.body.to, ["a@example.com"]);
  const code = /\b(\d{6})\b/.exec(sent[0]?.body.text ?? "")?.[1] ?? "";
  const session = (await post("verifyCode", { challenge: body.challenge, code })).body.session as string;

  const me = (await post("me", {}, session)).body;
  assert.equal(me.keyFrom, "environment");
  // A sender can be saved without pasting the key again.
  assert.equal((await post("setUpEmail", { from: "SPECIALISE <login@example.com>" }, session)).status, 200);
  assert.equal((await post("sendTestEmail", {}, session)).status, 200);
  assert.equal(sent.at(-1)?.body.from, "SPECIALISE <login@example.com>");
});

test("without a key, only the template's fields go to the relay", async (t) => {
  const relay = await fakeService(t, () => ({ body: {} }));
  const { post, mail } = await launch(t, { SPECIALISE_MAIL_RELAY: `${relay.url}/api/mail` });
  assert.equal((await post("accountState")).body.mail, "relay");
  const { body } = await post("signUp", { email: "a@example.com", name: "A", password });
  const sent = relay.asked[0]?.json();
  assert.deepEqual(Object.keys(sent).sort(), ["code", "template", "to"]);
  assert.equal(sent.template, "verify");
  assert.equal(sent.to, "a@example.com");
  assert.equal(relay.asked[0]?.url.pathname, "/api/mail");
  assert.equal(mail.length, 0);
  const session = (await post("verifyCode", { challenge: body.challenge, code: sent.code })).body.session as string;
  assert.equal((await post("me", {}, session)).body.mail, "relay");
  assert.equal((await post("sendTestEmail", {}, session)).status, 200);
  assert.deepEqual(relay.asked.at(-1)?.json(), { template: "test", to: "a@example.com" });
});

test("an unreachable relay leaves the code on this computer", async (t) => {
  // Port 1 has nothing listening.
  const { post, mail, lastCode } = await launch(t, { SPECIALISE_MAIL_RELAY: "http://127.0.0.1:1/api/mail" });
  const logged = t.mock.method(console, "error", () => {});
  const { body } = await post("signUp", { email: "a@example.com", name: "A", password });
  assert.equal(mail.length, 1);
  assert.ok(logged.mock.calls.some((call) => String(call.arguments[0]).includes("email relay")));
  assert.ok(!JSON.stringify(logged.mock.calls.map((call) => call.arguments)).includes(lastCode()), "the reason never includes the code");
  assert.ok((await post("verifyCode", { challenge: body.challenge, code: lastCode() })).body.session);
});

for (const [name, reply] of [
  ["isn't there (404)", { status: 404, body: "not found", headers: { "content-type": "text/plain" } }],
  ["is down (503)", { status: 503, body: { message: "down" } }],
  ["isn't the relay (html)", { status: 200, body: "<html></html>", headers: { "content-type": "text/html" } }],
  ["doesn't know this email (400)", { status: 400, body: { message: "That isn't an email SPECIALISE sends." } }],
  ["can't send from its domain yet (502)", { status: 502, body: { message: "SPECIALISE can't email this address yet." } }],
] as const) {
  test(`a relay that ${name} leaves the code on this computer`, async (t) => {
    const relay = await fakeService(t, () => reply);
    const { post, mail, lastCode } = await launch(t, { SPECIALISE_MAIL_RELAY: `${relay.url}/api/mail` });
    const logged = t.mock.method(console, "error", () => {});
    const { body } = await post("signUp", { email: "a@example.com", name: "A", password });
    assert.equal(mail.length, 1);
    assert.equal((await post("accountState")).body.kept, true);
    assert.ok(!JSON.stringify(logged.mock.calls.map((call) => call.arguments)).includes(lastCode()), "the log never includes the code");
    assert.ok((await post("verifyCode", { challenge: body.challenge, code: lastCode() })).body.session);
  });
}

test("a relay that refuses the address is reported", async (t) => {
  const relay = await fakeService(t, () => ({ status: 422, body: { message: "That address isn't valid." } }));
  const { post, mail } = await launch(t, { SPECIALISE_MAIL_RELAY: `${relay.url}/api/mail` });
  const refused = await post("signUp", { email: "a@example.com", name: "A", password });
  assert.equal(refused.body.code, "mail_failed");
  assert.equal(mail.length, 0);
});

test("a relay that refuses is reported, not worked around", async (t) => {
  const relay = await fakeService(t, () => ({ status: 429, body: { message: "Too many" } }));
  const { post, mail } = await launch(t, { SPECIALISE_MAIL_RELAY: `${relay.url}/api/mail` });
  const refused = await post("signUp", { email: "a@example.com", name: "A", password });
  assert.equal(refused.body.code, "mail_failed");
  assert.equal(mail.length, 0);
});

test("the test runner never sends real mail by itself", async (t) => {
  const { post } = await launch(t, { RESEND_API_KEY: "re_not_a_real_key" });
  assert.equal((await post("accountState")).body.mail, "outbox");
});

test("your own Resend key that Resend turns down leaves the code on this computer", async (t) => {
  const resend = await fakeService(t, () => ({ status: 403, body: { message: "You can only send testing emails to your own email address." } }));
  const { post, mail, lastCode } = await launch(t, { RESEND_API_KEY: "re_refused_key_for_tests", SPECIALISE_RESEND_URL: resend.url });
  const logged = t.mock.method(console, "error", () => {});
  assert.equal((await post("accountState")).body.mail, "resend");
  const { body } = await post("signUp", { email: "someone-else@example.com", name: "B", password });
  assert.equal(mail.length, 1);
  assert.equal((await post("accountState")).body.kept, true);
  assert.ok(logged.mock.calls.some((call) => String(call.arguments[0]).startsWith("Resend couldn't send this")));
  assert.ok((await post("verifyCode", { challenge: body.challenge, code: lastCode() })).body.session);
});
