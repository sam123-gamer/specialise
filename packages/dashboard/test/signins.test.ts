import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Live } from "../shared/types.ts";
import type { App } from "../server/api.ts";
import { configureSignins, finishOpenRouter, signinsMethods } from "../server/signins.ts";
import { fakeService, folder, until } from "./helpers.ts";

/** Puts stand-in programs first on the PATH. Each prints what it's told and records how it was run. */
async function programs(t: TestContext, scripts: Record<string, string>): Promise<string> {
  const dir = await folder(t);
  for (const [name, body] of Object.entries(scripts)) {
    await writeFile(join(dir, name), `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(join(dir, `${name}.ran`))}, process.argv.slice(2).join(" ") + "\\n");\n${body}\n`, { mode: 0o755 });
  }
  const before = process.env.PATH;
  process.env.PATH = `${dir}:${before}`;
  t.after(() => { process.env.PATH = before; });
  return dir;
}

function app() {
  const messages: Live[] = [];
  const connected: string[] = [];
  const saved: { id: string; key?: string }[] = [];
  const value = {
    store: { log: () => undefined },
    broadcast: (message: Live) => void messages.push(message),
    models: {
      settings: { connected },
      connect: async (id: string, input: { key?: string }) => { connected.push(id); saved.push({ id, ...(input.key ? { key: input.key } : {}) }); return []; },
      disconnect: async (id: string) => { connected.splice(connected.indexOf(id), 1); },
    },
  } as unknown as App;
  return { value, messages, saved };
}

test("status comes from each tool's own status command", async (t) => {
  await programs(t, {
    claude: `console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "me@example.com", subscriptionType: "max" }));`,
    codex: `console.log("Logged in using ChatGPT");`,
  });
  const { signIns } = signinsMethods(app().value);
  const all = await signIns.run({});
  const claude = all.find(({ id }) => id === "claude-code");
  assert.deepEqual([claude?.installed, claude?.signedIn, claude?.account, claude?.billing, claude?.command], [true, true, "me@example.com · max", "Billed to your Claude plan", "claude auth login"]);
  const codex = all.find(({ id }) => id === "codex");
  assert.deepEqual([codex?.signedIn, codex?.account, codex?.command], [true, "ChatGPT", "codex login"]);
  assert.equal(all.find(({ id }) => id === "kilo")?.signedIn, true);
});

test("a signed-out tool is shown as signed out", async (t) => {
  await programs(t, { claude: `console.log(JSON.stringify({ loggedIn: false, authMethod: "none" }));`, codex: `console.error("Not logged in"); process.exit(1);` });
  const all = await signinsMethods(app().value).signIns.run({});
  assert.deepEqual([all.find(({ id }) => id === "claude-code")?.signedIn, all.find(({ id }) => id === "codex")?.signedIn], [false, false]);
});

test("starting a sign-in runs the official command, then tells the page when it finishes", async (t) => {
  const dir = await programs(t, {
    claude: `if (process.argv[2] === "auth" && process.argv[3] === "status") { const done = require("node:fs").existsSync(${JSON.stringify("MARK")}); console.log(JSON.stringify({ loggedIn: done })); }
      else if (process.argv[3] === "login") require("node:fs").writeFileSync(${JSON.stringify("MARK")}, "1");`,
  });
  const marker = join(dir, "signed-in");
  await writeFile(join(dir, "claude"), (await readFile(join(dir, "claude"), "utf8")).replaceAll("MARK", marker), { mode: 0o755 });
  const { value, messages } = app();
  const result = await signinsMethods(value).startSignIn.run({ id: "claude-code" });
  assert.deepEqual(result, { started: true, command: "claude auth login" });
  await until(() => messages.filter((message) => message.type === "changed" && message.what === "signins").length >= 2, 9000);
  assert.match(await readFile(join(dir, "claude.ran"), "utf8"), /auth login/);
});

test("signing out runs the tool's own sign-out", async (t) => {
  const dir = await programs(t, { codex: `` });
  const { value, messages } = app();
  await signinsMethods(value).signOutOf.run({ id: "codex" });
  assert.match(await readFile(join(dir, "codex.ran"), "utf8"), /^logout$/m);
  assert.ok(messages.some((message) => message.type === "changed" && message.what === "signins"));
});

test("OpenRouter signs in with PKCE and saves the key it is given", async (t) => {
  const service = await fakeService(t, () => ({ body: { key: "sk-or-v1-from-the-exchange" } }));
  process.env.SPECIALISE_OPENROUTER_URL = service.url;
  t.after(() => { delete process.env.SPECIALISE_OPENROUTER_URL; });
  const { value, saved } = app();
  const { startSignIn } = signinsMethods(value);
  configureSignins({ base: () => "http://127.0.0.1:4343" });
  const started = await startSignIn.run({ id: "openrouter" });
  assert.ok("url" in started);
  const url = new URL(started.url);
  assert.equal(url.origin + url.pathname, "https://openrouter.ai/auth");
  const callback = new URL(url.searchParams.get("callback_url")!);
  assert.equal(callback.origin + callback.pathname, "http://127.0.0.1:4343/oauth/openrouter");
  const state = callback.searchParams.get("state")!;
  assert.ok(state.length >= 16);
  // A wrong or missing state is refused, and doesn't use up the sign-in.
  await assert.rejects(finishOpenRouter(new URLSearchParams({ code: "abc", state: "wrong" })), /didn't start here/);
  await assert.rejects(finishOpenRouter(new URLSearchParams({ code: "abc" })), /didn't start here/);
  assert.equal(service.asked.length, 0);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(await finishOpenRouter(new URLSearchParams({ code: "abc", state })), "OpenRouter");
  const asked = service.asked[0]!;
  assert.equal(asked.url.pathname, "/api/v1/auth/keys");
  const body = asked.json();
  assert.equal(body.code, "abc");
  assert.equal(createHash("sha256").update(body.code_verifier).digest("base64url"), url.searchParams.get("code_challenge"));
  assert.deepEqual(saved, [{ id: "openrouter", key: "sk-or-v1-from-the-exchange" }]);
  await assert.rejects(finishOpenRouter(new URLSearchParams({ code: "abc", state })), /expired/);
});

test("a failed OpenRouter exchange leaves the sign-in open to try again", async (t) => {
  let fail = true;
  const service = await fakeService(t, () => fail ? { status: 500, body: {} } : { body: { key: "sk-or-v1-second-try" } });
  process.env.SPECIALISE_OPENROUTER_URL = service.url;
  t.after(() => { delete process.env.SPECIALISE_OPENROUTER_URL; });
  const { value } = app();
  configureSignins({ base: () => "http://127.0.0.1:4343" });
  const started = await signinsMethods(value).startSignIn.run({ id: "openrouter" });
  assert.ok("url" in started);
  const state = new URL(new URL(started.url).searchParams.get("callback_url")!).searchParams.get("state")!;
  await assert.rejects(finishOpenRouter(new URLSearchParams({ code: "abc", state })), /wouldn't give out a key/);
  fail = false;
  assert.equal(await finishOpenRouter(new URLSearchParams({ code: "abc", state })), "OpenRouter");
});
