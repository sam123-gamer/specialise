import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { test } from "node:test";
import { AnthropicProvider } from "../src/providers/anthropic.ts";
import { OpenAICompatibleProvider, serverSentEvents } from "../src/providers/openai-compatible.ts";
import { ProviderError, type ModelRequest } from "../src/provider.ts";
import { Session } from "../src/session.ts";
import { collect, project, server } from "./helpers.ts";

const request: ModelRequest = {
  model: "claude-opus-5-5",
  system: "s",
  tools: [{ name: "read_file", description: "d", inputSchema: { type: "object", properties: {} } }],
  messages: [{ role: "user", text: "hi" }],
};
const quiet = () => new AbortController().signal;
const kind = (expected: string) => (error: unknown) => error instanceof ProviderError && error.kind === expected;
const open = (response: ServerResponse) => response.writeHead(200, { "content-type": "text/event-stream" });

const chat = (response: ServerResponse, chunks: unknown[], end = "data: [DONE]\n\n") => {
  open(response);
  for (const chunk of chunks) response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  response.end(end);
};
const delta = (value: object, finish_reason: string | null = null) => ({ choices: [{ delta: value, finish_reason }] });

const claude = (response: ServerResponse, blocks: { start: object; deltas: object[] }[], stop_reason: string, finish = true) => {
  open(response);
  const send = (data: { type: string } & Record<string, unknown>) =>
    response.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
  send({ type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 7, cache_creation_input_tokens: 2 } } });
  for (const [index, block] of blocks.entries()) {
    send({ type: "content_block_start", index, content_block: block.start });
    for (const d of block.deltas) send({ type: "content_block_delta", index, delta: d });
    send({ type: "content_block_stop", index });
  }
  if (!finish) return void response.destroy();
  send({ type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 9 } });
  send({ type: "message_stop" });
  response.end();
};
const tool = (...json: string[]) => ({
  start: { type: "tool_use", id: "t1", name: "read_file", input: {} },
  deltas: json.map((partial_json) => ({ type: "input_json_delta", partial_json })),
});

test("server-sent events survive being split anywhere", async () => {
  const bytes = new TextEncoder().encode("data: é1\r\n\r\n: note\r\ndata: two\ndata: lines\n\ndata:last");
  async function* oneByOne() { for (const byte of bytes) yield new Uint8Array([byte]); }
  assert.deepEqual(await Array.fromAsync(serverSentEvents(oneByOne())), ["é1", "two\nlines", "last"]);
});

test("openai: text, several tool calls in pieces, and usage", async (t) => {
  let sent: any;
  let auth: string | undefined;
  const url = await server(t, (req, response, body) => {
    sent = body;
    auth = req.headers.authorization;
    chat(response, [
      { model: "real-model", ...delta({ role: "assistant", content: "Hel" }) },
      delta({ content: "lo" }),
      delta({ tool_calls: [{ index: 0, id: "a", function: { name: "read_file", arguments: "{\"pa" } }] }),
      delta({ tool_calls: [{ index: 1, id: "b", function: { name: "read_file", arguments: "{}" } }] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: "th\":\"x\"}" } }] }),
      delta({}, "tool_calls"),
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 4 } } },
    ]);
  });
  const provider = new OpenAICompatibleProvider({ baseURL: `${url}/v1/`, apiKey: "k" });
  const { text, done } = await collect(provider.stream(request, quiet()));
  assert.equal(text, "Hello");
  assert.equal(done.stop, "tools");
  assert.equal(done.model, "real-model");
  assert.deepEqual(done.message.calls, [{ id: "a", name: "read_file", input: { path: "x" } }, { id: "b", name: "read_file", input: {} }]);
  assert.deepEqual(done.usage, { input: 6, cacheRead: 4, cacheWrite: 0, output: 3 });
  assert.equal(auth, "Bearer k");
  assert.equal(sent.tools[0].function.name, "read_file");
});

test("openai: servers without an index, usage or the right stop reason", async (t) => {
  const url = await server(t, (_req, response) => chat(response, [
    delta({ tool_calls: [{ id: "a", function: { name: "one", arguments: "{}" } }] }),
    delta({ tool_calls: [{ id: "b", function: { name: "two", arguments: "{\"x\":" } }] }),
    delta({ tool_calls: [{ function: { arguments: "1}" } }] }, "stop"),
  ]));
  const { done } = await collect(new OpenAICompatibleProvider({ baseURL: url }).stream(request, quiet()));
  assert.equal(done.stop, "tools");
  assert.deepEqual(done.message.calls.map((c) => [c.name, c.input]), [["one", {}], ["two", { x: 1 }]]);
  assert.equal(done.usage, null);
});

test("openai: broken streams, bad JSON arguments and errors", async (t) => {
  let reply: (response: ServerResponse) => void = () => {};
  const url = await server(t, (_req, response) => reply(response));
  const ask = () => collect(new OpenAICompatibleProvider({ baseURL: url }).stream(request, quiet()));
  const partial = delta({ tool_calls: [{ index: 0, id: "a", function: { name: "read_file", arguments: "{\"path\":\"x\"}" } }] });

  reply = (r) => chat(r, [partial], "");
  await assert.rejects(ask(), kind("network"), "a call without an ending is never returned");
  reply = (r) => { open(r); r.write(`data: ${JSON.stringify(partial)}\n\n`, () => r.destroy()); };
  await assert.rejects(ask(), kind("network"));
  reply = (r) => chat(r, [delta({ tool_calls: [{ index: 0, id: "a", function: { name: "w", arguments: "{\"a\": \"b" } }] }, "tool_calls")]);
  assert.equal((await ask()).done.message.calls[0]?.malformed, "{\"a\": \"b");
  reply = (r) => chat(r, [{ error: { message: "boom" } }]);
  await assert.rejects(ask(), kind("overloaded"));
  for (const [status, expected] of [[401, "auth"], [404, "bad_request"], [500, "overloaded"]] as const) {
    reply = (r) => r.writeHead(status).end("{\"error\":{\"message\":\"why\"}}");
    await assert.rejects(ask(), kind(expected));
  }
  reply = (r) => r.writeHead(429, { "retry-after": "2" }).end("{}");
  await assert.rejects(ask(), (e) => e instanceof ProviderError && e.kind === "rate_limit" && e.retryAfterMs === 2000);
});

test("openai: a key is never sent unprotected to a remote server", () => {
  assert.throws(() => new OpenAICompatibleProvider({ baseURL: "http://example.com/v1", apiKey: "k" }), /https/);
});

test("anthropic: reasoning is sent back exactly as it came", async (t) => {
  const bodies: any[] = [];
  const url = await server(t, (_req, response, body) => {
    bodies.push(body);
    if (bodies.length > 1) return claude(response, [{ start: { type: "text", text: "" }, deltas: [{ type: "text_delta", text: "Done" }] }], "end_turn");
    claude(response, [
      { start: { type: "thinking", thinking: "", signature: "" }, deltas: [{ type: "signature_delta", signature: "sig==" }] },
      tool("{\"pa", "th\":\"a.txt\"}"),
    ], "tool_use");
  });
  const root = await project(t, { "a.txt": "hello" });
  const session = new Session({
    root, model: "claude-opus-5-5", approve: async () => "deny",
    provider: new AnthropicProvider({ apiKey: "k", baseURL: url }),
  });
  assert.deepEqual(await session.send("read it"), { status: "completed", text: "Done" });
  const [first, second] = bodies;
  assert.deepEqual(first.thinking, { type: "adaptive", display: "summarized" });
  assert.deepEqual(second.system, first.system);
  assert.deepEqual(second.tools, first.tools);
  assert.deepEqual(second.messages[0], first.messages[0]);
  const [thinking, call] = second.messages[1].content;
  assert.deepEqual(thinking, { type: "thinking", thinking: "", signature: "sig==" });
  assert.deepEqual([call.type, call.id, call.input], ["tool_use", "t1", { path: "a.txt" }]);
  assert.deepEqual(second.messages[2].content[0], { type: "tool_result", tool_use_id: "t1", content: "1\thello", is_error: false });
});

test("anthropic: usage, damaged arguments, refusal, broken streams and errors", async (t) => {
  let reply: (response: ServerResponse) => void = () => {};
  const url = await server(t, (_req, response) => reply(response));
  const ask = () => collect(new AnthropicProvider({ apiKey: "k", baseURL: url }).stream(request, quiet()));

  reply = (r) => claude(r, [tool("{\"path\": \"a\"}")], "tool_use");
  const good = (await ask()).done;
  assert.deepEqual(good.usage, { input: 5, cacheRead: 7, cacheWrite: 2, output: 9 });
  assert.equal(good.message.calls[0]?.malformed, undefined);

  reply = (r) => claude(r, [tool("{\"path\": \"half a fi")], "tool_use");
  const damaged = await ask().then(({ done }) => done.message.calls[0]?.malformed !== undefined, kind("bad_output"));
  assert.ok(damaged, "damaged arguments are marked or rejected, never passed on as valid");

  reply = (r) => claude(r, [], "refusal");
  assert.equal((await ask()).done.stop, "refusal");
  reply = (r) => claude(r, [tool("{\"path\":\"a\"}")], "tool_use", false);
  await assert.rejects(ask(), kind("network"));
  reply = (r) => r.writeHead(401, { "content-type": "application/json" }).end("{\"type\":\"error\",\"error\":{\"type\":\"authentication_error\",\"message\":\"no\"}}");
  await assert.rejects(ask(), kind("auth"));
  reply = (r) => r.writeHead(529, { "content-type": "application/json" }).end("{\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"busy\"}}");
  await assert.rejects(ask(), kind("overloaded"));
  reply = (r) => { open(r); r.end("event: error\ndata: {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"busy\"}}\n\n"); };
  await assert.rejects(ask(), kind("overloaded"));
});

test("a conversation can move from one provider to the other", async (t) => {
  let sent: any;
  const url = await server(t, (_req, response, body) => {
    sent = body;
    claude(response, [{ start: { type: "text", text: "" }, deltas: [{ type: "text_delta", text: "ok" }] }], "end_turn");
  });
  await collect(new AnthropicProvider({ apiKey: "k", baseURL: url }).stream({ ...request, messages: [
    { role: "user", text: "hi" },
    { role: "assistant", text: "", calls: [{ id: "call:1.x", name: "read_file", input: { path: "a" } }] },
    { role: "tool", results: [{ callId: "call:1.x", output: "", isError: false }] },
  ] }, quiet()));
  assert.deepEqual(sent.messages[1].content, [{ type: "tool_use", id: "call_1_x", name: "read_file", input: { path: "a" } }]);
  assert.equal(sent.messages[2].content[0].tool_use_id, "call_1_x");
});
