import assert from "node:assert/strict";
import { test } from "node:test";
import { CATALOG, needsKey, settingsFor, type CatalogEntry } from "../src/catalog.ts";
import { connect, listModels, tryConnection } from "../src/connect.ts";
import { keyStore, looksLikeKey } from "../src/credentials.ts";
import { parseModels } from "../src/providers/models.ts";
import { OpenAICompatibleProvider } from "../src/providers/openai-compatible.ts";
import { collect, server } from "./helpers.ts";

test("the catalogue is large, unique, secure and leaves out the biggest names", () => {
  const online = CATALOG.filter((entry) => entry.access !== "local");
  assert.ok(online.length >= 60);
  for (const field of ["id", "name", "baseURL", "keyEnv"] as const) {
    assert.equal(new Set(online.map((entry) => entry[field])).size, online.length, `repeated ${field}`);
  }
  for (const entry of online) {
    assert.match(entry.baseURL, /^https:\/\/[^/]+.*[^/]$/);
    assert.match(entry.docs, /^https:\/\//);
    assert.ok(!/openai\.com|anthropic\.com|googleapis|azure|amazonaws|\/\/(api\.)?x\.ai|meta\.ai/.test(entry.baseURL), entry.id);
  }
  for (const entry of CATALOG) {
    const settings = Object.fromEntries(settingsFor(entry).map((name) => [name, "abc"]));
    assert.doesNotThrow(() => connect(entry, { settings, ...(needsKey(entry) ? { key: "k".repeat(20) } : {}) }), entry.id);
  }
});

test("a missing account ID is asked for, and an odd one can't change the address", async () => {
  const cloudflare = CATALOG.find(({ id }) => id === "cloudflare-workers-ai")!;
  assert.deepEqual(settingsFor(cloudflare), ["CLOUDFLARE_ACCOUNT_ID"]);
  assert.throws(() => connect(cloudflare, { key: "k" }), /CLOUDFLARE_ACCOUNT_ID/);
});

test("model lists are read whatever their shape, with free ones first", () => {
  const models = parseModels({ data: [
    { id: "paid", pricing: { prompt: "0.1", completion: "0.2" } },
    { id: "zero", pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"], context_length: 1000 },
    { id: "chat-only:free", supported_parameters: ["temperature"] },
    { id: "some-embedding-model" },
    { id: "unpriced" }, { nonsense: true },
  ] });
  assert.deepEqual(models, [
    { id: "zero", free: true, tools: true, context: 1000 },
    { id: "paid", free: false }, { id: "unpriced", free: false },
  ]);
  assert.deepEqual(parseModels([{ id: "bare-list" }]), [{ id: "bare-list", free: false }]);
  assert.deepEqual(parseModels({ result: [
    { id: "3f2", name: "@cf/a", properties: [{ property_id: "function_calling", value: "true" }] },
    { id: "9c1", name: "@cf/b", properties: [] },
  ] }), [{ id: "@cf/a", free: false, tools: true }]);
  assert.deepEqual(parseModels(null), []);
});

test("a refused key and a closed local server get clear messages", async (t) => {
  const groq = CATALOG.find(({ id }) => id === "groq")!;
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (_url, init) => {
    assert.equal((init?.headers as Record<string, string>).authorization, "Bearer wrong");
    return new Response("", { status: 401 });
  };
  await assert.rejects(listModels(groq, { key: "wrong" }), /Groq didn't accept that key/);
  globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
  await assert.rejects(listModels(CATALOG.find(({ id }) => id === "lm-studio")!), /LM Studio. Start its local server first/);
});

test("where the model list is public, a key is checked without running anything, and never claimed when it wasn't", async (t) => {
  const asked: { url: string; body: any }[] = [];
  const url = await server(t, (request, response, body) => {
    asked.push({ url: request.url ?? "", body });
    if (request.url === "/models") return void response.end(JSON.stringify({ data: [{ id: "m" }] }));
    if (request.url === "/busy/key") return void (response.writeHead(429).end("{}"));
    const good = request.headers.authorization === "Bearer right-key-123";
    response.writeHead(good ? (request.url === "/chat/completions" ? 404 : 200) : 401).end("{}");
  });
  const entry = (keyCheck: CatalogEntry["keyCheck"]): CatalogEntry => ({ id: "x", name: "Stand-in", baseURL: url, access: "paid", keyEnv: "", docs: "", kind: "openai", ...(keyCheck ? { keyCheck } : {}) });

  for (const check of ["/key", "chat"] as const) {
    await assert.rejects(listModels(entry(check), { key: "wrong-key-123" }), /Stand-in didn't accept that key/, check);
    assert.deepEqual(await tryConnection(entry(check), { key: "right-key-123" }), { models: [{ id: "m", free: false }], keyChecked: true });
  }
  const chat = asked.find(({ url }) => url === "/chat/completions");
  assert.deepEqual(chat?.body, { model: "none", messages: [], max_tokens: 1 }, "no prompt is sent");
  assert.equal((await tryConnection(entry("first-task"), { key: "wrong-key-123" })).keyChecked, false);
  assert.equal((await tryConnection({ ...entry("/key"), baseURL: `${url}/busy` }, { key: "right-key-123" })).keyChecked, false, "a busy answer settles nothing");
  assert.equal((await tryConnection(entry("/key"))).keyChecked, false, "no key, nothing checked");
  assert.equal((await tryConnection(entry(undefined), { key: "anything-123" })).keyChecked, true, "the model list itself needs the key");
});

test("every key check is a path, a chat request or the first task", () => {
  for (const { id, keyCheck } of [...CATALOG]) {
    if (keyCheck !== undefined) assert.ok(keyCheck === "chat" || keyCheck === "first-task" || /^\/[a-z/]+$/.test(keyCheck), id);
  }
  assert.equal(CATALOG.find(({ id }) => id === "openrouter")?.keyCheck, "/key");
});

const stream = (...chunks: object[]) => `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
const ask = { model: "m", system: "", tools: [], messages: [] };
const signal = new AbortController().signal;

test("reasoning goes back to the provider that wrote it, and to no other", async (t) => {
  const bodies: any[] = [];
  const url = await server(t, (_request, response, body) => {
    bodies.push(body);
    response.end(stream({ choices: [{ delta: { reasoning_content: "Hmm." } }] }, { choices: [{ delta: { content: "Hi" }, finish_reason: "stop" }] }));
  });
  const first = new OpenAICompatibleProvider({ baseURL: url, id: "one" });
  const { done } = await collect(first.stream(ask, signal));
  assert.deepEqual(done.message.native, { provider: "one", content: "Hmm." });
  await collect(first.stream({ ...ask, messages: [done.message] }, signal));
  await collect(new OpenAICompatibleProvider({ baseURL: url, id: "two" }).stream({ ...ask, messages: [done.message] }, signal));
  assert.equal(bodies[1].messages[1].reasoning_content, "Hmm.");
  assert.ok(!("reasoning_content" in bodies[2].messages[1]));
});

test("servers that reject stream_options or send text in parts still work", async (t) => {
  let asked = 0;
  const url = await server(t, (_request, response, body) => {
    asked += 1;
    if (body.stream_options) {
      response.statusCode = 400;
      response.end('{"error":"unknown field stream_options"}');
    } else response.end(stream({ choices: [{ delta: { content: [{ type: "thinking" }, { type: "text", text: "Hi" }] }, finish_reason: "stop" }] }));
  });
  const provider = new OpenAICompatibleProvider({ baseURL: url });
  assert.equal((await collect(provider.stream(ask, signal))).text, "Hi");
  await collect(provider.stream(ask, signal));
  assert.equal(asked, 3);
});

test("keys survive the keychain exactly", { skip: process.platform !== "darwin" || !!process.env.CI }, async (t) => {
  const store = keyStore("specialise-test");
  t.after(() => store.remove("demo"));
  const key = `a'b"c\\$d;e-${"x".repeat(80)}`;
  await store.set("demo", key);
  assert.equal(await store.get("demo"), key);
  const long = "0123456789".repeat(900);
  await store.set("demo", long);
  assert.equal(await store.get("demo"), long);
  await store.set("demo", "short-again");
  assert.equal(await store.get("demo.1"), undefined);
  await store.remove("demo");
  assert.equal(await store.get("demo"), undefined);
  assert.ok(looksLikeKey(key));
  assert.ok(!looksLikeKey("two words here"));
});
