import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { startApp } from "../server/app.ts";
import { FakeKeys, folder } from "./helpers.ts";

const secret = "test-secret";
const password = "a long test passphrase";

async function launch(t: TestContext) {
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
  const before = { key: process.env.RESEND_API_KEY, url: process.env.SPECIALISE_RESEND_URL };
  process.env.RESEND_API_KEY = "re_from_the_environment";
  process.env.SPECIALISE_RESEND_URL = `http://127.0.0.1:${(resend.address() as { port: number }).port}`;
  t.after(() => {
    resend.close();
    for (const [name, value] of [["RESEND_API_KEY", before.key], ["SPECIALISE_RESEND_URL", before.url]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });

  const { post, mail } = await launch(t);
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
