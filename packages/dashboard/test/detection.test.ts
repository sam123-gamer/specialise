import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLogin, claudeEnvironment } from "../server/agents/known.ts";

test("Claude sign-in distinguishes installed, unknown and signed in", () => {
  assert.equal(parseLogin('{"loggedIn":true}'), true);
  assert.equal(parseLogin('{"loggedIn":false}'), false);
  assert.equal(parseLogin("{}"), undefined);
  assert.equal(parseLogin(""), undefined);
  assert.equal(claudeEnvironment().CLAUDE_CONFIG_DIR, process.env.CLAUDE_CONFIG_DIR || undefined);
  assert.equal(claudeEnvironment().OPENAI_API_KEY, undefined);
});
