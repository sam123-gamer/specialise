import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { realpathSync } from "node:fs";
import { startApp } from "../server/app.ts";
import type { Chat, ConnectorInfo, Live } from "../shared/types.ts";
import { fakeService, FakeKeys, folder, until } from "./helpers.ts";

const secret = "test-secret";

async function launch(t: TestContext, data?: string, keys = new FakeKeys()) {
  const home = data ?? await folder(t);
  await mkdir(join(home, "web"), { recursive: true });
  await writeFile(join(home, "web/index.html"), "<title>page</title>");
  const app = await startApp({
    database: join(home, "app.db"), keys, settings: { connected: [], values: {} }, settingsPath: join(home, "settings.json"), port: 0, secret, web: join(home, "web"),
  });
  let open = true;
  const close = async () => { if (open) { open = false; await app.close(); } };
  t.after(close);
  const url = `http://127.0.0.1:${app.port}`;
  const raw = (name: string, input: unknown = {}, headers: Record<string, string> = {}) =>
    fetch(`${url}/api/${name}`, { method: "POST", headers: { authorization: `Bearer ${secret}`, ...headers }, body: JSON.stringify(input) });
  const call = async (name: string, input: unknown = {}): Promise<any> => {
    const response = await raw(name, input);
    const body = await response.json();
    if (!response.ok) throw new Error((body as { error: string }).error);
    return body;
  };
  const live: Live[] = [];
  const controller = new AbortController();
  t.after(() => controller.abort());
  const stream = await fetch(`${url}/api/live`, { headers: { authorization: `Bearer ${secret}` }, signal: controller.signal });
  void (async () => {
    let buffer = "";
    for await (const chunk of stream.body!.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
        if (buffer.startsWith("data: ")) live.push(JSON.parse(buffer.slice(6, end)));
        buffer = buffer.slice(end + 2);
      }
    }
  })().catch(() => {});
  return { app, url, raw, call, live, home, keys, close };
}

/** A model that edits a file on its first turn and finishes on its second. */
const model = (t: TestContext) => fakeService(t, ({ url, json, headers }) => {
  if (headers.authorization !== "Bearer model-key-1") return { status: 401, body: {} };
  if (url.pathname === "/v1/models") return { body: { data: [{ id: "tiny", context_length: 50_000 }] } };
  const { messages } = json();
  const last = messages.at(-1);
  const delta = last.role === "tool" || last.content !== "edit it"
    ? { content: `Seen ${messages.filter(({ role }: { role: string }) => role === "user").length}` }
    : { tool_calls: [{ index: 0, id: `c${messages.length}`, function: { name: "write_file", arguments: JSON.stringify({ path: "new.txt", content: "made" }) } }] };
  return { headers: { "content-type": "text/event-stream" }, body: `data: ${JSON.stringify({ choices: [{ delta, finish_reason: "stop" }], usage: { prompt_tokens: 9, completion_tokens: 3 } })}\n\ndata: [DONE]\n\n` };
});

test("only the app's own page, with this launch's secret, can use the service", async (t) => {
  const { url, raw, app } = await launch(t);
  assert.equal((await raw("overview", {}, { authorization: "Bearer wrong" })).status, 401);
  assert.equal((await fetch(`${url}/api/live`)).status, 401);
  assert.equal((await raw("overview", {}, { origin: "https://evil.example" })).status, 403);
  // A page that points its own domain at this computer sends that domain as the host.
  const rebound = await new Promise<number>((resolve) => {
    request({ port: app.port, host: "127.0.0.1", path: "/", headers: { host: "evil.example" } }, (response) => resolve(response.statusCode ?? 0)).end();
  });
  assert.equal(rebound, 403);
  const page = await fetch(`${url}/chats/any`);
  assert.match(await page.text(), /page/);
  assert.match(page.headers.get("content-security-policy") ?? "", /script-src 'self';.*frame-ancestors 'none'/);
  assert.equal((await fetch(`${url}/%2e%2e/app.db.js`)).status, 404);
  assert.equal((await raw("constructor")).status, 404);
});

test("a task asks, edits, saves and can be undone, then carries on after a restart", async (t) => {
  const provider = await model(t);
  const work = realpathSync(await folder(t));
  const one = await launch(t);
  await assert.rejects(one.call("startChat", { folder: work, agent: "engine", provider: "x", model: "y", text: "hi" }), /Open this folder/);
  await one.call("addProject", { path: work });
  await assert.rejects(one.call("addProvider", { name: "Mine", url: `${provider.url}/v1`, key: "wrong-key-1" }), /didn't accept/);
  assert.ok(!(await one.call("providers")).some(({ custom }: { custom: boolean }) => custom), "a failed connection leaves nothing behind");
  const { id: providerId } = await one.call("addProvider", { name: "Mine", url: `${provider.url}/v1`, key: "model-key-1" });

  const chat: Chat = await one.call("startChat", { folder: work, agent: "engine", provider: providerId, model: "tiny", text: "edit it" });
  const [approval] = await until(async () => { const { approvals } = await one.call("overview"); return approvals.length > 0 && approvals; });
  assert.deepEqual([approval.chatId, approval.proposal.target], [chat.id, "new.txt"]);
  await assert.rejects(readFile(join(work, "new.txt")));
  await one.call("answer", { id: approval.id, decision: "once" });
  await assert.rejects(one.call("answer", { id: approval.id, decision: "once" }), /already answered/);
  const ended = () => one.live.some((message) => message.type === "event" && message.event.type === "run_finished");
  await until(ended);
  assert.equal(await readFile(join(work, "new.txt"), "utf8"), "made");
  const { events, n } = await one.call("readChat", { id: chat.id });
  assert.deepEqual(events.map(({ type }: { type: string }) => type), [
    "run_started", "model_answered", "tool_requested", "approval_requested", "approval_resolved", "tool_started", "tool_finished", "text", "model_answered", "run_finished",
  ]);
  assert.equal(n, one.live.filter((message) => message.type === "event").at(-1)!.event.n);
  await one.call("undo", { id: chat.id });
  await assert.rejects(readFile(join(work, "new.txt")));
  assert.equal((await one.call("overview")).chats[0].tokensOut, 6);
  const days = await one.call("days", { count: 7 });
  assert.deepEqual([days.length, days[6].runs, days[6].finished, days[6].tokensIn, days[6].tokensOut, days[0].runs], [7, 1, 1, 18, 6, 0]);
  assert.ok((await one.call("history", { query: "new.txt", limit: 10 })).length > 0);
  await one.close();

  const two = await launch(t, one.home, one.keys);
  two.app; // Settings are read by main.ts, so connect again by hand here.
  await two.call("connectProvider", { id: providerId, key: "model-key-1" });
  await two.call("send", { id: chat.id, text: "more" });
  const said = await until(async () => {
    const { events: after } = await two.call("readChat", { id: chat.id });
    const last = after.filter(({ type }: { type: string }) => type === "text").at(-1);
    return last.text === "Seen 2" && last;
  });
  assert.ok(said, "the model still had the earlier conversation");
  assert.ok(!(await readFile(join(one.home, "app.db"))).includes("model-key-1"));
});

test("your own rules apply at once, to every agent", async (t) => {
  const provider = await model(t);
  const work = realpathSync(await folder(t));
  const { call } = await launch(t);
  await call("addProject", { path: work });
  const { id: providerId } = await call("addProvider", { name: "Mine", url: `${provider.url}/v1`, key: "model-key-1" });
  await call("saveRules", { rules: [{ effect: "allow", action: "edit", pattern: "*.txt" }] });
  await call("startChat", { folder: work, agent: "engine", provider: providerId, model: "tiny", text: "edit it" });
  await until(async () => (await call("overview")).chats[0].status === "completed");
  assert.equal(await readFile(join(work, "new.txt"), "utf8"), "made");
});

test("a connector that runs as a command gets only its own secrets, and its tools can be turned off", async (t) => {
  process.env.HIDDEN_FROM_TOOLS = "leaked";
  t.after(() => { delete process.env.HIDDEN_FROM_TOOLS; });
  const { Connectors } = await import("../server/connectors.ts");
  const { Store } = await import("../server/store.ts");
  const keys = new FakeKeys();
  const store = new Store(":memory:");
  const connectors = new Connectors({ store, keys, redirectUrl: () => "http://127.0.0.1:1/x", changed() {} });
  t.after(() => connectors.closeAll());
  const id = await connectors.add({ kind: "command", name: "My Notes", command: process.execPath, args: [join(import.meta.dirname, "fixtures/mcp-server.ts")], env: { NOTES_KEY: "k123" } });
  assert.deepEqual([id, connectors.list()[0]?.state, connectors.list()[0]?.problem], ["my-notes", "ready", undefined]);
  const [shout, fail] = connectors.tools();
  assert.equal(shout?.spec.name, "my-notes__shout");
  const signal = new AbortController().signal;
  const prepared = await shout!.prepare({ text: "hi" }, {} as never);
  assert.deepEqual([prepared.proposal.action, prepared.proposal.target], ["connector", "my-notes/shout"]);
  assert.equal(await prepared.execute("", signal), "HI k123 nothing leaked");
  await assert.rejects((await fail!.prepare({}, {} as never)).execute("", signal), /Broken on purpose/);
  connectors.turnTool(id, "fail", false);
  assert.equal(connectors.tools().length, 1);
  assert.ok(!JSON.stringify(store.setting("connectors", [])).includes("k123"));
  await connectors.add({ kind: "command", name: "Gone", command: "/no/such/thing", args: [] });
  assert.match(connectors.list()[1]?.problem ?? "", /Couldn't find/);
  await connectors.remove(id);
  assert.equal(await keys.get("connector-my-notes"), undefined);
});

test("signing in to a connector works end to end, once, and only with the right state", async (t) => {
  const service = await fakeService(t, ({ url, headers, json, body, method }, base) => {
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return { body: { resource: `${base}/mcp`, authorization_servers: [base] } };
    if (url.pathname.startsWith("/.well-known/")) {
      return { body: {
        issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`,
        response_types_supported: ["code"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], grant_types_supported: ["authorization_code"],
      } };
    }
    if (url.pathname === "/register") return { status: 201, body: { ...json(), client_id: "client-1" } };
    if (url.pathname === "/token") {
      const form = new URLSearchParams(body.toString());
      return form.get("code") === "good" && form.get("code_verifier") ? { body: { access_token: "at-1", token_type: "bearer" } } : { status: 400, body: { error: "invalid_grant" } };
    }
    if (headers.authorization !== "Bearer at-1") return { status: 401, headers: { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }, body: {} };
    if (method !== "POST") return { status: 405, body: {} };
    const { id, method: name } = json();
    if (name === "initialize") return { body: { jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "s", version: "1" } } } };
    if (name === "tools/list") return { body: { jsonrpc: "2.0", id, result: { tools: [{ name: "find", inputSchema: { type: "object" } }] } } };
    return id === undefined ? { status: 202 } : { body: { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } } };
  });
  const { call, url, keys } = await launch(t);
  await call("addConnector", { kind: "http", name: "Board", url: `${service.url}/mcp` });
  const [waiting]: ConnectorInfo[] = await call("connectors");
  assert.equal(waiting?.state, "sign-in", waiting?.problem);
  const page = new URL(waiting!.signInUrl!);
  assert.equal(page.searchParams.get("redirect_uri"), `${url}/oauth/callback`);
  const state = page.searchParams.get("state")!;

  assert.match(await (await fetch(`${url}/oauth/callback?code=good&state=guess`)).text(), /expired/);
  assert.match(await (await fetch(`${url}/oauth/callback?code=good&state=${state}`)).text(), /Signed in to Board/);
  const [ready]: ConnectorInfo[] = await call("connectors");
  assert.deepEqual([ready?.state, ready?.tools.map(({ name }) => name)], ["ready", ["find"]]);
  assert.match(keys.saved.get("connector-board") ?? "", /at-1/);
  assert.match(await (await fetch(`${url}/oauth/callback?code=good&state=${state}`)).text(), /expired/);
});
