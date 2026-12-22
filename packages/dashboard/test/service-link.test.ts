import assert from "node:assert/strict";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { startApp } from "../server/app.ts";
import { secureFolder } from "../server/cli-bridge.ts";
import { LocalServer } from "../server/http.ts";
import type { Api } from "../server/api.ts";
import { FakeKeys, folder } from "./helpers.ts";

const secret = "test-secret";
const password = "a long test passphrase";

async function launch(t: TestContext, keys = new FakeKeys()) {
  const home = await folder(t);
  await mkdir(join(home, "web"), { recursive: true });
  await writeFile(join(home, "web/index.html"), "<title>page</title>");
  const mail: { text: string }[] = [];
  const app = await startApp({
    database: join(home, "app.db"), keys, settings: { connected: [], values: {} }, settingsPath: join(home, "settings.json"),
    port: 0, secret, web: join(home, "web"), serviceFolder: join(home, "service"), printMail: (email) => void mail.push(email as { text: string }),
  });
  t.after(() => app.close());
  const url = `http://127.0.0.1:${app.port}`;
  const { cliKey } = JSON.parse(await readFile(join(home, "service", "service.json"), "utf8")) as { cliKey: string };
  const post = async (name: string, input: unknown = {}, session?: string) => {
    const response = await fetch(`${url}/api/${name}`, { method: "POST", headers: { authorization: `Bearer ${secret}`, ...(session ? { "x-specialise-session": session } : {}) }, body: JSON.stringify(input) });
    return { status: response.status, body: await response.json() as any };
  };
  const join_ = async (email: string, session?: string) => {
    const { body } = await post("signUp", { email, name: "A", password }, session);
    const code = /\b(\d{6})\b/.exec(mail.at(-1)?.text ?? "")?.[1] ?? "";
    return (await post("verifyCode", { challenge: body.challenge, code })).body.session as string;
  };
  const link = async () => {
    const response = await fetch(`${url}/cli/link?path=/deploy/abc`, { headers: { authorization: `Bearer ${cliKey}` } });
    return await response.json() as { url: string };
  };
  const redeem = (ticket: string, origin?: string) => fetch(`${url}/cli/redeem`, { method: "POST", headers: origin ? { origin } : {}, body: JSON.stringify({ ticket }) });
  return { url, post, link, redeem, join: join_ };
}

test("spc links carry a one-time ticket, never the launch secret", async (t) => {
  const { link, redeem, url } = await launch(t);
  const { url: made } = await link();
  assert.ok(!made.includes(secret), "the secret isn't in the link");
  assert.ok(made.startsWith(`${url}/deploy/abc#ticket=`));
  const ticket = made.split("#ticket=")[1]!;
  const first = await redeem(ticket, url);
  assert.equal(first.status, 200);
  assert.equal(((await first.json()) as { key: string }).key, secret);
  assert.equal((await redeem(ticket, url)).status, 403, "a ticket works once");
  assert.equal((await redeem("made-up", url)).status, 403);
});

test("tickets expire after a minute and need our own origin", async (t) => {
  const { link, redeem, url } = await launch(t);
  const ticket = (await link()).url.split("#ticket=")[1]!;
  assert.equal((await redeem(ticket, "http://evil.example")).status, 403);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 61_000);
  assert.equal((await redeem(ticket, url)).status, 403);
});

test("once an account exists, signing up another needs a signed-in session", async (t) => {
  const { post, join } = await launch(t);
  const owner = await join("owner@example.com");
  assert.ok(owner);
  const refused = await post("signUp", { email: "b@example.com", name: "B", password });
  assert.equal(refused.status, 401);
  assert.equal(refused.body.code, "signed_out");
  assert.ok(await join("b@example.com", owner));
});

test("a live stream ends when its session does", async (t) => {
  let active = true;
  const server = new LocalServer({
    port: 0, secret, web: "/nowhere", api: {} as Api, heartbeat: 30,
    finishSignIn: async () => "x", signedIn: () => active,
  });
  await server.listen();
  t.after(() => server.close());
  const response = await fetch(`http://127.0.0.1:${server.port}/api/live`, { headers: { authorization: `Bearer ${secret}`, "x-specialise-session": "s1" } });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  await reader.read();
  active = false;
  const ended = await Promise.race([
    (async () => { for (;;) if ((await reader.read()).done) return true; })(),
    new Promise((resolve) => setTimeout(() => resolve(false), 2000)),
  ]);
  assert.equal(ended, true);
});

test("a broadcast doesn't reach a stream whose session ended", async (t) => {
  let active = true;
  const server = new LocalServer({
    port: 0, secret, web: "/nowhere", api: {} as Api, heartbeat: 60_000,
    finishSignIn: async () => "x", signedIn: () => active,
  });
  await server.listen();
  t.after(() => server.close());
  const response = await fetch(`http://127.0.0.1:${server.port}/api/live`, { headers: { authorization: `Bearer ${secret}`, "x-specialise-session": "s1" } });
  const reader = response.body!.getReader();
  await reader.read();
  active = false;
  server.broadcast({ type: "changed", what: "signins" });
  assert.equal((await reader.read()).done, true);
});

test("the data folder is made private every start", async (t) => {
  const dir = join(await folder(t), "data");
  await mkdir(dir, { mode: 0o755 });
  await chmod(dir, 0o755);
  await secureFolder(dir);
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
});

test("account codes are sealed with a secret kept in the keychain, made once", async (t) => {
  const keys = new FakeKeys();
  await launch(t, keys);
  const pepper = keys.saved.get("accounts-pepper");
  assert.ok(pepper && pepper.length >= 32);
});
