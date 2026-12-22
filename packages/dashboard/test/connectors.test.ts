/**
 * Every kind of connector, against local stand-ins built from each service's published API.
 * `npm run connectors` checks the real services.
 */
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { connect, DEFAULT_RULES, listModels, Session, type CatalogEntry, type EventBody } from "@specialise/engine";
import { AcpRunner } from "../server/agents/acp.ts";
import { Cloudflare } from "../server/cloudflare.ts";
import { Connectors } from "../server/connectors.ts";
import { Store } from "../server/store.ts";
import { Vercel } from "../server/vercel.ts";
import { fakeService, FakeKeys, folder, type Asked, type Reply } from "./helpers.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const TOKEN = "tok_live_abcdef123456";

/** Makes every client timeout short, so slow answers can be tested quickly. */
function shortTimeouts(t: TestContext, ms = 300): void {
  const original = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (wanted: number) => original(Math.min(wanted, ms)));
}

/** For answers fakeService can't give: ones that stop halfway or never come. */
async function rawService(t: TestContext, handle: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  const server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const failure = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("It worked, but it should have failed.");
};

const connectors = (t: TestContext, keys = new FakeKeys()) => {
  const value = new Connectors({ store: new Store(":memory:"), keys, redirectUrl: () => "http://127.0.0.1:1/oauth/callback", changed() {} });
  t.after(() => value.closeAll());
  return value;
};

// Model providers ------------------------------------------------------------

const entry = (url: string): CatalogEntry => ({ id: "stand-in", name: "Stand-in", baseURL: `${url}/v1`, access: "paid", keyEnv: "STAND_IN_KEY", docs: "", kind: "openai", suggest: "best" });

test("a provider's model list sends the key, puts the suggested model first and explains refusals", async (t) => {
  const service = await fakeService(t, ({ url, headers }) => {
    if (url.pathname === "/v1/models" && headers.authorization === `Bearer ${TOKEN}`) return { body: { data: [{ id: "other" }, { id: "best", context_length: 9000 }] } };
    if (url.pathname === "/v1/models" && headers.authorization) return { status: 401, body: { error: { message: "bad key" } } };
    return { status: 500, body: "<html>down</html>" };
  });
  assert.deepEqual((await listModels(entry(service.url), { key: TOKEN })).map(({ id }) => id), ["best", "other"]);
  assert.match(await failure(listModels(entry(service.url), { key: "wrong-key-123" })), /didn't accept that key/);
  assert.match(await failure(listModels(entry(service.url))), /answered 500/);
  const moved = await rawService(t, (_, response) => { response.writeHead(302, { location: "https://example.com/v1/models" }).end(); });
  assert.match(await failure(listModels(entry(moved), { key: TOKEN })), /Couldn't reach Stand-in/, "never follows a redirect with the key");
});

test("a provider with a public model list and a separate key endpoint rejects a wrong key", async (t) => {
  const service = await fakeService(t, ({ url, headers }) => {
    if (url.pathname === "/v1/models") return { body: { data: [{ id: "best" }] } };
    return headers.authorization === `Bearer ${TOKEN}` ? { body: {} } : { status: 401, body: {} };
  });
  await assert.rejects(listModels({ ...entry(service.url), keyCheck: "/key" }, { key: "wrong-key-123" }), /didn't accept/);
});

test("a whole conversation runs through the engine's own Session", async (t) => {
  const service = await fakeService(t, ({ url, json }) => {
    if (url.pathname !== "/v1/chat/completions") return { status: 404, body: {} };
    const { messages, model } = json();
    assert.equal(model, "best");
    assert.equal(messages.at(-1).content, "Reply with the word ready");
    const chunk = { choices: [{ delta: { content: "ready" }, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 1 } };
    return { headers: { "content-type": "text/event-stream" }, body: `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n` };
  });
  const session = new Session({ root: await folder(t), provider: connect(entry(service.url), { key: TOKEN }), model: "best", tools: [], approve: async () => "deny" });
  assert.deepEqual(await session.send("Reply with the word ready"), { status: "completed", text: "ready" });
  assert.equal(service.asked[0]?.headers.authorization, `Bearer ${TOKEN}`);
});

// MCP connectors -------------------------------------------------------------

test("a command connector lists and runs its tools, and one that won't start says why", async (t) => {
  const list = connectors(t);
  const id = await list.add({ kind: "command", name: "Notes", command: process.execPath, args: [join(fixtures, "mcp-server.ts")] });
  const [info] = list.list();
  assert.deepEqual([info?.state, info?.tools.map(({ name, description }) => `${name}: ${description}`)], ["ready", ["shout: Say it louder", "fail: Always fails"]]);
  const shout = list.tools().find(({ spec }) => spec.name === "notes__shout");
  assert.match(await (await shout!.prepare({ text: "ok" }, {} as never)).execute("", AbortSignal.timeout(5000)), /<connector-output>\nOK no key/);
  await list.turn(id, false);
  assert.deepEqual([list.list()[0]?.state, list.tools().length], ["off", 0]);

  await list.add({ kind: "command", name: "Quits", command: process.execPath, args: ["-e", "process.exit(3)"] });
  const quits = list.list().find(({ name }) => name === "Quits");
  assert.equal(quits?.state, "failed");
  assert.ok(quits?.problem, "says what went wrong");
});

/** A tiny MCP server over HTTP that takes one token, as GitHub's does. */
const mcpAnswer = ({ json, method }: Asked): Reply => {
  if (method !== "POST") return { status: 405, body: {} };
  const { id, method: name } = json();
  if (name === "initialize") return { body: { jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "s", version: "1" } } } };
  if (name === "tools/list") return { body: { jsonrpc: "2.0", id, result: { tools: [{ name: "issues", description: "List issues", inputSchema: { type: "object" } }] } } };
  if (name === "tools/call") return { body: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "3 open issues" }] } } };
  return id === undefined ? { status: 202 } : { body: { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } } };
};

test("a connector with a token sends it on every request, keeps it in the keychain, and a wrong one is refused", async (t) => {
  const service = await fakeService(t, (asked) => {
    // GitHub's own words for a token it doesn't know.
    if (asked.headers.authorization !== `Bearer ${TOKEN}`) return { status: 401, headers: { "content-type": "text/plain" }, body: "unauthorized: token authentication failed" };
    return mcpAnswer(asked);
  });
  const keys = new FakeKeys();
  const list = connectors(t, keys);
  await list.add({ kind: "http", name: "Hub", url: `${service.url}/mcp`, token: TOKEN });
  const tool = list.tools()[0]!;
  assert.match(await (await tool.prepare({}, {} as never)).execute("", AbortSignal.timeout(5000)), /<connector-output>\n3 open issues\n<\/connector-output>/);
  assert.ok(service.asked.every(({ headers }) => headers.authorization === `Bearer ${TOKEN}`));
  assert.match(keys.saved.get("connector-hub") ?? "", new RegExp(TOKEN));

  await list.add({ kind: "http", name: "Hub again", url: `${service.url}/mcp?second`, token: "wrong-token-123" });
  assert.match(list.list()[1]?.problem ?? "", /didn't accept/);
});

test("a wrong token is reported as refused whatever the refusal says", async (t) => {
  const service = await fakeService(t, () => ({ status: 401, body: { error: "invalid_token" } }));
  const list = connectors(t);
  await list.add({ kind: "http", name: "Hub", url: `${service.url}/mcp`, token: "wrong-token-123" });
  assert.match(list.list()[0]?.problem ?? "", /didn't accept/);
});

test("a token in the wrong format is reported as refused", async (t) => {
  const service = await fakeService(t, ({ headers }) => (headers.authorization?.startsWith("Bearer ghp_")
    ? { status: 401, body: {} } : { status: 400, headers: { "content-type": "text/plain" }, body: "bad request: Authorization header is badly formatted" }));
  const list = connectors(t);
  await list.add({ kind: "http", name: "GitHub", url: `${service.url}/mcp/`, token: "pasted with a typo" });
  assert.match(list.list()[0]?.problem ?? "", /didn't accept/);
});

test("a service that only takes a token says so when added without one", async (t) => {
  const service = await fakeService(t, ({ url }, base) => {
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return { body: { resource: `${base}/mcp`, authorization_servers: [`${base}/login/oauth`] } };
    if (url.pathname === "/.well-known/oauth-authorization-server/login/oauth") {
      return { body: { issuer: `${base}/login/oauth`, authorization_endpoint: `${base}/login/oauth/authorize`, token_endpoint: `${base}/login/oauth/access_token`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] } };
    }
    if (url.pathname.startsWith("/.well-known/")) return { status: 404, body: {} };
    return { status: 401, headers: { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp/"` }, body: {} };
  });
  const list = connectors(t);
  await list.add({ kind: "http", name: "GitHub", url: `${service.url}/mcp/` });
  assert.ok(!service.asked.some(({ url }) => url.pathname.includes("register")), "registers nowhere");
  assert.equal(list.list()[0]?.problem, "GitHub needs an access token.");
});

/** Discovery, registration and tokens as the MCP sign-in spec describes them. */
async function signInService(t: TestContext, authorizePage?: string) {
  const registered: unknown[] = [];
  const service = await fakeService(t, (asked, base) => {
    const { url, headers, json, body } = asked;
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return { body: { resource: `${base}/mcp`, authorization_servers: [base] } };
    if (url.pathname.startsWith("/.well-known/")) {
      return { body: {
        issuer: base, authorization_endpoint: authorizePage ?? `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`,
        response_types_supported: ["code"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], grant_types_supported: ["authorization_code"],
      } };
    }
    if (url.pathname === "/register") {
      registered.push(json());
      return { status: 201, body: { ...json(), client_id: "client-1" } };
    }
    if (url.pathname === "/token") {
      const form = new URLSearchParams(body.toString());
      return form.get("code") === "good" && form.get("code_verifier") ? { body: { access_token: "at-1", token_type: "bearer" } } : { status: 400, body: { error: "invalid_grant" } };
    }
    if (headers.authorization !== "Bearer at-1") return { status: 401, headers: { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }, body: {} };
    return mcpAnswer(asked);
  });
  return { ...service, registered };
}

test("signing in asks for a code challenge, registers no secret, and a refusal is shown", async (t) => {
  const service = await signInService(t);
  const list = connectors(t);
  await list.add({ kind: "http", name: "Board", url: `${service.url}/mcp` });
  const [waiting] = list.list();
  assert.equal(waiting?.state, "sign-in");
  const page = new URL(waiting!.signInUrl!);
  assert.deepEqual(
    [page.origin + page.pathname, page.searchParams.get("code_challenge_method"), page.searchParams.get("redirect_uri"), page.searchParams.get("resource")],
    [`${service.url}/authorize`, "S256", "http://127.0.0.1:1/oauth/callback", `${service.url}/mcp`],
  );
  assert.ok((page.searchParams.get("code_challenge") ?? "").length >= 43);
  const [registration] = service.registered as Record<string, unknown>[];
  assert.equal(service.registered.length, 1);
  assert.deepEqual(
    [registration?.client_name, registration?.redirect_uris, registration?.token_endpoint_auth_method, registration?.client_secret],
    ["SPECIALISE", ["http://127.0.0.1:1/oauth/callback"], "none", undefined],
  );

  const state = page.searchParams.get("state")!;
  await assert.rejects(list.finishSignIn(new URLSearchParams({ state, error: "access_denied" })), /didn't finish signing in/);
  assert.deepEqual([list.list()[0]?.state, list.list()[0]?.problem], ["failed", "Board said: access_denied"]);
  await assert.rejects(list.finishSignIn(new URLSearchParams({ state, code: "good" })), /expired/, "each sign-in works once");
});

test("signing in finishes with the code and the tools are then ready", async (t) => {
  const service = await signInService(t);
  const keys = new FakeKeys();
  const list = connectors(t, keys);
  await list.add({ kind: "http", name: "Board", url: `${service.url}/mcp` });
  const state = new URL(list.list()[0]!.signInUrl!).searchParams.get("state")!;
  assert.equal(await list.finishSignIn(new URLSearchParams({ state, code: "good" })), "Board");
  assert.deepEqual([list.list()[0]?.state, list.tools().map(({ spec }) => spec.name)], ["ready", ["board__issues"]]);
  assert.match(keys.saved.get("connector-board") ?? "", /at-1/);
});

test("a sign-in page that isn't https is never offered", async (t) => {
  const service = await signInService(t, "http://sign-in.example/authorize");
  const list = connectors(t);
  await list.add({ kind: "http", name: "Board", url: `${service.url}/mcp` });
  const [info] = list.list();
  assert.equal(info?.signInUrl, undefined);
  assert.equal(info?.state, "failed");
});

test("a sign-in that stops being accepted during a tool call brings back the sign-in button", async (t) => {
  let revoked = false;
  const service = await fakeService(t, (asked, base) => {
    const { url, headers, json } = asked;
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return { body: { resource: `${base}/mcp`, authorization_servers: [base] } };
    if (url.pathname.startsWith("/.well-known/")) {
      return { body: { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] } };
    }
    if (url.pathname === "/register") return { status: 201, body: { ...json(), client_id: "client-1" } };
    if (url.pathname === "/token") return { body: { access_token: "at-1", token_type: "bearer" } };
    if (revoked || headers.authorization !== "Bearer at-1") return { status: 401, headers: { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }, body: {} };
    return mcpAnswer(asked);
  });
  const list = connectors(t);
  await list.add({ kind: "http", name: "Board", url: `${service.url}/mcp` });
  await list.finishSignIn(new URLSearchParams({ state: new URL(list.list()[0]!.signInUrl!).searchParams.get("state")!, code: "good" }));
  const tool = list.tools()[0]!;
  revoked = true;
  await assert.rejects((await tool.prepare({}, {} as never)).execute("", AbortSignal.timeout(5000)));
  const [info] = list.list();
  assert.equal(info?.state, "sign-in");
  assert.ok(info?.signInUrl);
  assert.equal(list.tools().length, 0);
});

// Coding agents --------------------------------------------------------------

test("an ACP agent runs through the real adapter and a denied action fails", async (t) => {
  const events: EventBody[] = [];
  const runner = new AcpRunner({
    folder: await folder(t), rules: () => DEFAULT_RULES, tools: () => [], emit: (body) => void events.push(body),
    ask: async () => "deny", external: () => null, saveExternal() {},
  }, "Fixture", { command: process.execPath, args: [join(fixtures, "acp-agent.ts")] });
  t.after(() => runner.close());
  assert.deepEqual(await runner.send("go"), { status: "completed", text: "Answer was no" });
  assert.ok(events.some((event) => event.type === "tool_finished" && event.isError));
});

// Vercel ---------------------------------------------------------------------

test("Vercel: refused tokens, outages and bad answers each say what happened, without the token", async (t) => {
  const replies: Record<string, Reply> = {
    "/401": { status: 401, body: { error: { code: "forbidden", message: "Not authorized" } } },
    // What Vercel really sends for a token it doesn't know.
    "/403": { status: 403, body: { error: { code: "forbidden", message: "Not authorized", invalidToken: true } } },
    "/429": { status: 429, headers: { "retry-after": "7" }, body: { error: { code: "rate_limited", message: "Rate limit exceeded" } } },
    "/500": { status: 500, headers: { "content-type": "text/html" }, body: "<html>Internal error</html>" },
    "/garbled": { body: "{not json" },
  };
  // Vercel's paths are absolute, so the team ID picks the answer here.
  const service = await fakeService(t, ({ url }) => replies[url.searchParams.get("teamId") ?? ""] ?? { status: 404, body: {} });
  const said = async (team: string) => failure(new Vercel(TOKEN, team, service.url).projects());
  const answers = await Promise.all(["/401", "/403", "/429", "/500", "/garbled"].map(said));
  assert.deepEqual(answers, [
    "Vercel didn't accept that token.", "Vercel didn't accept that token.", "Vercel is busy. Try again in 7 seconds.", "Vercel: It answered 500.", "Vercel sent an answer in an unknown format.",
  ]);
  assert.ok(answers.every((answer) => !answer.includes(TOKEN)));
  assert.ok(service.asked.every(({ headers }) => headers.authorization === `Bearer ${TOKEN}`));
});

test("Vercel: a busy answer says when to try again", async (t) => {
  const service = await fakeService(t, () => ({ status: 429, headers: { "retry-after": "7" }, body: { error: { code: "rate_limited", message: "Rate limit exceeded" } } }));
  assert.match(await failure(new Vercel(TOKEN, null, service.url).projects()), /7 seconds/);
});

test("Vercel: an answer in an unexpected shape is reported plainly", async (t) => {
  const service = await fakeService(t, () => ({ body: { projects: [{ name: "no id" }] } }));
  assert.equal(await failure(new Vercel(TOKEN, null, service.url).projects()), "Vercel sent an answer in an unknown format.");
});

test("Vercel: every project is listed, not just the first page", async (t) => {
  const page = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ id: `p${from + i}`, name: `site-${from + i}` }));
  const service = await fakeService(t, ({ url }) => (url.searchParams.get("until")
    ? { body: { projects: page(100, 20), pagination: { count: 20, next: null } } }
    : { body: { projects: page(0, 100), pagination: { count: 100, next: 1700000000000 } } }));
  assert.equal((await new Vercel(TOKEN, null, service.url).projects()).length, 120);
});

test("Vercel: a slow answer is waited for, one that never comes is given up on, and redirects are refused", async (t) => {
  const service = await fakeService(t, async () => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    return { body: { user: { username: "sam" } } };
  });
  assert.equal(await new Vercel(TOKEN, null, service.url).user(), "sam");
  shortTimeouts(t);
  const silent = await rawService(t, () => {});
  assert.equal(await failure(new Vercel(TOKEN, null, silent).user()), "Couldn't reach Vercel. Check your connection.");
  const moved = await rawService(t, (_, response) => { response.writeHead(307, { location: "https://example.com/" }).end(); });
  assert.equal(await failure(new Vercel(TOKEN, null, moved).user()), "Couldn't reach Vercel. Check your connection.");
});

test("Vercel: an answer that stops halfway is reported plainly", async (t) => {
  shortTimeouts(t);
  const stalls = await rawService(t, (_, response) => { response.writeHead(200, { "content-type": "application/json" }); response.write("{"); });
  assert.match(await failure(new Vercel(TOKEN, null, stalls).user()), /Couldn't reach Vercel|took too long/);
});

// Cloudflare -----------------------------------------------------------------

const cfError = (code: number, message: string) => ({ success: false, errors: [{ code, message }], messages: [], result: null });

test("Cloudflare: outages and bad answers each say what happened, without the token", async (t) => {
  const replies: Record<string, Reply> = {
    "/401": { status: 401, body: cfError(1000, "Invalid API Token") },
    "/429": { status: 429, headers: { "retry-after": "30" }, body: cfError(971, "Please wait and consider throttling your request speed") },
    "/500": { status: 500, headers: { "content-type": "text/html" }, body: "<html>Internal error</html>" },
    "/garbled": { body: "{not json" },
    "/refused": { body: cfError(1004, "DNS Validation Error") },
  };
  const service = await fakeService(t, ({ url }) => replies[url.pathname.replace(/\/zones$/, "")] ?? { status: 404, body: cfError(7000, "No route") });
  const answers = await Promise.all(Object.keys(replies).map((path) => failure(new Cloudflare(TOKEN, `${service.url}${path}`).zones())));
  assert.deepEqual(answers, [
    "Cloudflare didn't accept that token.", "Cloudflare is busy. Try again in 30 seconds.",
    "Cloudflare answered 500 in an unknown format.", "Cloudflare answered 200 in an unknown format.", "Cloudflare: DNS Validation Error",
  ]);
  assert.ok(answers.every((answer) => !answer.includes(TOKEN)));
});

test("Cloudflare: every page of zones and records is read", async (t) => {
  const zones = Array.from({ length: 120 }, (_, i) => ({ id: `z${i}`, name: `site${i}.example`, status: "active", account: { id: "a1", name: "Mine" } }));
  const service = await fakeService(t, ({ url }) => {
    const [page, size] = [Number(url.searchParams.get("page")), Number(url.searchParams.get("per_page"))];
    const all = url.pathname === "/zones" ? zones : Array.from({ length: 700 }, (_, i) => ({ id: `r${i}`, type: "A", name: "a.example", content: "192.0.2.1", ttl: 1 }));
    return { body: { success: true, errors: [], result: all.slice((page - 1) * size, page * size), result_info: { page, per_page: size, total_pages: Math.ceil(all.length / size) } } };
  });
  const cloudflare = new Cloudflare(TOKEN, service.url);
  assert.equal((await cloudflare.zones()).length, 120);
  assert.equal((await cloudflare.records("z1")).length, 700);
  assert.deepEqual(service.asked.filter(({ url }) => url.pathname === "/zones").map(({ url }) => url.searchParams.get("page")), ["1", "2", "3"]);
});

test("Cloudflare: a token it doesn't know is reported as refused", async (t) => {
  const service = await fakeService(t, () => ({ status: 403, body: cfError(9109, "Invalid access token") }));
  assert.equal(await failure(new Cloudflare(TOKEN, service.url).zones()), "Cloudflare didn't accept that token.");
});

test("Cloudflare: a busy answer says when to try again", async (t) => {
  const service = await fakeService(t, () => ({ status: 429, headers: { "retry-after": "30" }, body: cfError(971, "Please wait") }));
  assert.match(await failure(new Cloudflare(TOKEN, service.url).zones()), /30 seconds/);
});

test("Cloudflare: an error without a result field still shows its message", async (t) => {
  const service = await fakeService(t, () => ({ status: 400, body: { success: false, errors: [{ code: 7003, message: "No route for that URI" }] } }));
  assert.equal(await failure(new Cloudflare(TOKEN, service.url).zones()), "Cloudflare: No route for that URI");
});

test("Cloudflare: codes 1000, 6003 and 9109 mean the token wasn't accepted", async (t) => {
  for (const code of [1000, 6003, 9109]) {
    const service = await fakeService(t, () => ({ status: 400, body: { success: false, errors: [{ code, message: "x" }] } }));
    assert.equal(await failure(new Cloudflare(TOKEN, service.url).zones()), "Cloudflare didn't accept that token.");
  }
});

test("Cloudflare: a slow answer is waited for, and one that never comes is given up on", async (t) => {
  const service = await fakeService(t, async () => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    return { body: { success: true, errors: [], result: [] } };
  });
  assert.deepEqual(await new Cloudflare(TOKEN, service.url).zones(), []);
  shortTimeouts(t);
  const silent = await rawService(t, () => {});
  assert.equal(await failure(new Cloudflare(TOKEN, silent).zones()), "Couldn't reach Cloudflare. Check your connection.");
});

test("Cloudflare: an answer that stops halfway says it timed out", async (t) => {
  shortTimeouts(t);
  const stalls = await rawService(t, (_, response) => { response.writeHead(200, { "content-type": "application/json" }); response.write("{"); });
  assert.match(await failure(new Cloudflare(TOKEN, stalls).zones()), /Couldn't reach Cloudflare|took too long/);
});
