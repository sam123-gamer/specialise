import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdir, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { TLSSocket } from "node:tls";
import { startApp } from "../server/app.ts";
import { FakeKeys, folder, signUp, until } from "./helpers.ts";

const secret = "test-secret";

interface Answer { status: number; body: any; fingerprint: string; headers: IncomingMessage["headers"] }

/** Talks to the phone server the way the app does: any certificate, then check which one it was. */
function send(port: number, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const asked = request({ host: "127.0.0.1", port, method, path, headers, rejectUnauthorized: false, agent: false }, (response) => {
      const fingerprint = (response.socket as TLSSocket).getPeerCertificate().fingerprint256.replaceAll(":", "").toLowerCase();
      let text = "";
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: JSON.parse(text), fingerprint, headers: response.headers }));
    });
    asked.on("error", reject);
    asked.end(body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body));
  });
}

async function launch(t: TestContext) {
  const home = await folder(t);
  await mkdir(join(home, "web"), { recursive: true });
  await writeFile(join(home, "web/index.html"), "<title>page</title>");
  const mail: { text: string }[] = [];
  const start = () => startApp({
    database: join(home, "app.db"), keys, settings: { connected: [], values: {} }, settingsPath: join(home, "settings.json"), port: 0, secret, web: join(home, "web"),
    printMail: (email) => void mail.push(email),
  });
  const keys = new FakeKeys();
  let app = await start();
  let open = true;
  t.after(async () => { if (open) await app.close(); });
  const url = () => `http://127.0.0.1:${app.port}`;
  const session = await signUp(url(), secret, mail);
  const call = async (name: string, input: unknown = {}): Promise<any> => {
    const response = await fetch(`${url()}/api/${name}`, { method: "POST", headers: { authorization: `Bearer ${secret}`, "x-specialise-session": session }, body: JSON.stringify(input) });
    const body = await response.json() as any;
    if (!response.ok) throw new Error(body.error);
    return body;
  };
  const restart = async () => { open = false; await app.close(); app = await start(); open = true; };
  return { home, session, mail, call, restart, url };
}

async function pairing(t: TestContext) {
  const app = await launch(t);
  const code = await app.call("startPairing");
  const link = new URL(code.link);
  const port = Number(link.searchParams.get("p"));
  const fingerprint = link.searchParams.get("f") ?? "";
  const proof = (digits: string) => createHmac("sha256", digits).update(fingerprint).digest("hex");
  const pair = (digits: string) => send(port, "POST", "/phone/pair", { proof: proof(digits), device: "Test iPhone" });
  const wrong = code.code === "000000" ? "111111" : "000000";
  return { ...app, code, port, fingerprint, pair, wrong };
}

async function paired(t: TestContext) {
  const app = await pairing(t);
  const { body } = await app.pair(app.code.code);
  const token = body.token as string;
  const api = (name: string, input: unknown = {}, session?: string) =>
    send(app.port, "POST", `/phone/api/${name}`, input, { authorization: `Bearer ${token}`, ...(session ? { "x-specialise-session": session } : {}) });
  return { ...app, token, api };
}

test("hello gives the fingerprint the certificate really has", async (t) => {
  const { port, fingerprint, code, home, call } = await pairing(t);
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  const hello = await send(port, "GET", "/phone/hello");
  assert.equal(hello.status, 200);
  assert.deepEqual(Object.keys(hello.body), ["app", "name", "fingerprint"]);
  assert.equal(hello.body.fingerprint, fingerprint);
  assert.equal(hello.fingerprint, fingerprint);
  assert.equal(hello.headers["x-content-type-options"], "nosniff");
  assert.equal(hello.headers["access-control-allow-origin"], undefined);
  assert.match(code.code, /^\d{6}$/);
  assert.match(code.qr, /<svg/);
  assert.equal((await stat(join(home, "phone-key.pem"))).mode & 0o777, 0o600);
  assert.equal((await stat(join(home, "phone-cert.pem"))).mode & 0o777, 0o600);
  const access = await call("phoneAccess");
  assert.equal(access.on, true);
  assert.equal(access.port, port);
  assert.equal(access.fingerprint, fingerprint);
});

test("a wrong proof is refused, and five use up the code", async (t) => {
  const { pair, code, wrong } = await pairing(t);
  for (let turn = 0; turn < 5; turn += 1) {
    const answer = await pair(wrong);
    assert.equal(answer.status, 400);
    assert.equal(typeof answer.body.error, "string");
  }
  assert.equal((await pair(code.code)).status, 400);
});

test("pairing attempts are limited", async (t) => {
  const { pair, wrong } = await pairing(t);
  for (let turn = 0; turn < 10; turn += 1) assert.equal((await pair(wrong)).status, 400);
  assert.equal((await pair(wrong)).status, 429);
});

test("the right proof gives a token, once, and only its hash is kept", async (t) => {
  const { pair, code, port, token, api, call } = await paired(t);
  assert.match(token, /^[\w-]{43}$/);
  assert.equal((await pair(code.code)).status, 400);
  const state = await api("accountState");
  assert.equal(state.status, 200);
  assert.equal(state.body.hasAccounts, true);
  const { devices } = await call("phoneAccess");
  assert.deepEqual(Object.keys(devices[0]), ["id", "name", "pairedAt", "lastSeenAt"]);
  assert.equal(devices[0].name, "Test iPhone");
  const stranger = await send(port, "POST", "/phone/api/accountState", {}, { authorization: "Bearer nobody" });
  assert.deepEqual([stranger.status, stranger.body.error], [401, "This phone isn't paired any more. Pair it again from your Mac."]);
});

test("a phone gets only the listed requests, and needs to be signed in for most", async (t) => {
  const { api, session, mail, call } = await paired(t);
  for (const name of ["deploy", "phoneAccess", "startPairing", "forgetPhone", "runCommand", "constructor"]) {
    assert.equal((await api(name, {}, session)).status, 404, name);
  }
  const out = await api("overview");
  assert.deepEqual([out.status, out.body.code], [401, "signed_out"]);
  assert.equal((await api("overview", {}, "made-up-session")).status, 401);
  assert.equal((await api("overview", {}, session)).status, 200);
  assert.equal((await api("days", { count: 0 }, session)).status, 400);
  assert.equal((await api("accountState", "not json")).status, 400);
  assert.equal((await api("accountState", { big: "x".repeat(70_000) })).status, 413);

  const { body } = await api("signIn", { email: "tester@example.com", password: "a long test passphrase" });
  const code = /\b(\d{6})\b/.exec(mail.at(-1)?.text ?? "")?.[1];
  const mine = (await api("verifyCode", { challenge: body.challenge, code })).body.session;
  assert.equal((await api("me", {}, mine)).status, 200);
  assert.ok((await call("accountSessions")).some((one: { label: string }) => one.label === "Test iPhone (SPECIALISE for iPhone)"));
});

test("the live stream carries what changes, and forgetting a phone ends it and its token", async (t) => {
  const { api, session, port, token, call, home } = await paired(t);
  let seen = "";
  let ended = false;
  const stream = request({ host: "127.0.0.1", port, path: "/phone/live", rejectUnauthorized: false, agent: false,
    headers: { authorization: `Bearer ${token}`, "x-specialise-session": session } }, (response) => {
    response.on("data", (chunk) => { seen += chunk; });
    response.on("end", () => { ended = true; });
  });
  stream.on("error", () => {});
  stream.end();
  t.after(() => stream.destroy());
  await until(() => seen.includes(": open"));
  await call("addProject", { path: home });
  await until(() => seen.includes('data: {"type":"changed","what":"projects"}'));
  const [device] = (await call("phoneAccess")).devices;
  await call("forgetPhone", { id: device.id });
  await until(() => ended);
  assert.equal((await api("accountState")).status, 401);
  assert.deepEqual((await call("phoneAccess")).devices, []);
});

test("paired phones work again after a restart, and not while access is off", async (t) => {
  const { api, call, restart, port } = await paired(t);
  await restart();
  assert.equal((await api("accountState")).status, 200);
  await call("stopPhoneAccess");
  await assert.rejects(api("accountState"));
  await restart();
  await assert.rejects(send(port, "GET", "/phone/hello"));
  assert.equal((await call("phoneAccess")).on, false);
  assert.equal((await call("phoneAccess")).devices.length, 1);
});
