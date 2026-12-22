import test from "node:test";
import assert from "node:assert/strict";
import { utilities } from "../web/src/pages/utilities.ts";

test("each tool has a unique name and working example", async () => {
  assert.ok(utilities.length >= 50);
  assert.equal(new Set(utilities.map(tool => tool.name)).size, utilities.length);
  for (const tool of utilities) {
    const result = await tool.run(tool.example);
    assert.equal(typeof result, "string", tool.name);
    assert.ok(result.length, tool.name);
  }
});

const run = (name: string, input: string) => utilities.find(tool => tool.name === name)!.run(input);

test("tools preserve Unicode, duplicate parameters and special keys", async () => {
  const text = "Café 🌿";
  for (const [encode, decode] of [["Text to hex","Hex to text"],["Base64 encode","Base64 decode"]] as const) {
    assert.equal(await run(decode, await run(encode,text)),text);
  }
  assert.equal(await run("Query string to JSON", "q=1&q=2&__proto__=3"), '{\n  "q": [\n    "1",\n    "2"\n  ],\n  "__proto__": [\n    "3"\n  ]\n}');
  assert.equal(await run("JSON rows to CSV", '[{"name":"=2+3"}]'), '"name"\r\n"\'=2+3"');
  assert.throws(() => run("Format JSON", "{"));
  assert.throws(() => run("Hex to text", "ff"));
});

