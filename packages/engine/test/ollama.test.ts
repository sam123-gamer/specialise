import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderError, type ModelRequest } from "../src/provider.ts";
import { defaultContext, Ollama, OllamaProvider, ollamaURL } from "../src/providers/ollama.ts";
import { collect, server } from "./helpers.ts";

const request: ModelRequest = {
  model: "small:1b", system: "Be brief.",
  tools: [{ name: "read_file", description: "Read", inputSchema: { type: "object" } }],
  messages: [
    { role: "user", text: "Look" },
    {
      role: "assistant", text: "", calls: [{ id: "c1", name: "read_file", input: { path: "a" } }],
      native: { provider: "ollama", content: "I should look." },
    },
    { role: "tool", results: [{ callId: "c1", output: "hello", isError: false }] },
  ],
};
const signal = new AbortController().signal;
const lines = (...parts: object[]) => parts.map((part) => `${JSON.stringify(part)}\n`).join("");

test("Ollama gets enough memory, its own reasoning back, and tool names", async (t) => {
  let sent: any;
  const url = await server(t, (incoming, response, body) => {
    if (incoming.url === "/api/show") {
      response.end(JSON.stringify({ capabilities: ["tools"], model_info: { "x.context_length": 40_000 } }));
      return;
    }
    sent = body;
    response.end(lines(
      { message: { thinking: "Now " } },
      { message: { thinking: "edit." } },
      { message: { content: "On it." } },
      { message: { tool_calls: [{ function: { name: "read_file", arguments: { path: "b" } } }] } },
      { model: "small:1b", done: true, done_reason: "stop", prompt_eval_count: 12, eval_count: 5 },
    ));
  });
  const { text, done } = await collect(new OllamaProvider({ url, context: 65_536 }).stream(request, signal));
  assert.equal(sent.options.num_ctx, 40_000);
  assert.equal(sent.truncate, false);
  assert.deepEqual(sent.messages.slice(2), [
    { role: "assistant", content: "", thinking: "I should look.", tool_calls: [{ id: "c1", function: { name: "read_file", arguments: { path: "a" } } }] },
    { role: "tool", tool_call_id: "c1", tool_name: "read_file", content: "hello" },
  ]);
  assert.equal(text, "On it.");
  assert.equal(done.stop, "tools");
  assert.deepEqual(done.message.calls.map(({ name, input }) => ({ name, input })), [{ name: "read_file", input: { path: "b" } }]);
  assert.deepEqual(done.message.native, { provider: "ollama", content: "Now edit." });
  assert.equal(done.usage?.output, 5);
});

test("Ollama's failures are told apart", async (t) => {
  const answers: [number, string][] = [
    [500, '{"error":"model requires more system memory"}'],
    [200, lines({ message: { content: "Hal" } })],
    [200, lines({ error: "it broke" })],
    [200, "not json\n"],
  ];
  const url = await server(t, (incoming, response) => {
    if (incoming.url === "/api/show") return response.end("{}");
    const [status, body] = answers.shift() as [number, string];
    response.statusCode = status;
    return response.end(body);
  });
  const provider = new OllamaProvider({ url });
  const fails = (kind: string, message: RegExp) =>
    assert.rejects(collect(provider.stream(request, signal)), (error: ProviderError) => error.kind === kind && message.test(error.message));
  await fails("bad_request", /more system memory/);
  await fails("network", /ended early/);
  await fails("bad_output", /it broke/);
  await fails("bad_output", /unknown format/);
});

test("Ollama lists what can be used and downloads the rest", async (t) => {
  const url = await server(t, (incoming, response, body) => {
    if (incoming.url === "/api/pull") {
      response.end(body.model === "good"
        ? lines({ status: "pulling", total: 10, completed: 4 }, { status: "success" })
        : lines({ error: "no such model" }));
    } else if (incoming.url === "/api/show") response.end(JSON.stringify({ capabilities: ["completion", "tools"] }));
    else response.end(JSON.stringify({ models: [{ name: "mine" }, { name: "big:cloud", remote_host: "https://ollama.com" }] }));
  });
  const ollama = new Ollama(url);
  assert.deepEqual(await ollama.models(), [
    { id: "mine", free: true, tools: true },
    { id: "big:cloud", free: false, tools: true, note: "runs on Ollama's servers" },
  ]);
  const seen: number[] = [];
  await ollama.pull("good", ({ completed }) => seen.push(completed), signal);
  assert.deepEqual(seen, [4, 0]);
  await assert.rejects(ollama.pull("bad", () => {}, signal), /no such model/);
  assert.equal(await new Ollama("http://127.0.0.1:1").version(), null);
});

test("OLLAMA_HOST works however it's written", () => {
  assert.equal(ollamaURL(undefined), "http://127.0.0.1:11434");
  assert.equal(ollamaURL("0.0.0.0"), "http://127.0.0.1:11434");
  assert.equal(ollamaURL("box:9999"), "http://box:9999");
  assert.equal(ollamaURL("https://models.example.com"), "https://models.example.com");
  assert.equal(defaultContext(8 * 1024 ** 3), 32_768);
});
