import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ModelEvent, ModelRequest, Provider, Usage } from "@specialise/engine";
import { ScriptedProvider, type Turn } from "../../engine/test/helpers.ts";
import { lineWidth } from "../src/text.ts";
import { render } from "../src/view.ts";
import { start } from "./helpers.ts";

const delegate = (title: string): Turn => ({ calls: [["delegate", { title, task: `Do this: ${title}` }]] });
const plan = (...steps: [string, "pending" | "active" | "done"][]): Turn =>
  ({ calls: [["update_plan", { steps: steps.map(([text, status]) => ({ text, status })) }]] });
const waitForStop: Turn = { before: (signal) => sleep(60_000, undefined, { signal }) };

function fits(state: Parameters<typeof render>[0]): void {
  for (const columns of [20, 50, 90, 160]) {
    for (const rows of [8, 20, 40]) {
      const { frame } = render(state, columns, rows);
      assert.equal(frame.lines.length, rows, `${columns}x${rows}`);
      for (const line of frame.lines) assert.equal(lineWidth(line), columns, `${columns}x${rows}`);
    }
  }
}

test("a sub-agent works in a group under its step, and its questions say who is asking", async (t) => {
  const ui = await start(t, [
    delegate("Fix the tests"),
    plan(["Look at the tests", "done"], ["Change the code", "active"]),
    { calls: [["edit_file", { path: "a.txt", old_text: "old", new_text: "new" }]] },
    { text: "Fixed it." },
    { text: "All done." },
  ], { "a.txt": "old\n" });
  ui.say("Fix it");
  await ui.until(/The sub-agent Fix the tests is asking/);
  const asking = ui.screen();
  assert.match(asking, /Let it change a\.txt\?/);
  assert.match(asking, /Sub-agent Fix the tests .*1 of 2/);
  assert.match(asking, /│ • Edit a\.txt/);
  assert.doesNotMatch(asking, /project folder/, "plan updates get no line of their own");
  fits(ui.app.state);
  await sleep(700);
  ui.press("left");
  ui.press("left");
  ui.press("return");
  await ui.until(/All done\./);
  assert.equal(await readFile(join(ui.folder, "a.txt"), "utf8"), "new\n");
  const done = ui.screen();
  assert.match(done, /✓ Sub-agent Fix the tests .*1 of 2 +done/);
  assert.doesNotMatch(done, /│/, "a finished sub-agent folds away");
  ui.press("e", { ctrl: true });
  assert.match(ui.screen(), /│ ✓ Edit a\.txt/);
  assert.match(ui.screen(), /│ +\+new/);
});

test("the plan is a checklist that updates in place, and the menu shows it", async (t) => {
  const ui = await start(t, [
    plan(["Read the code", "active"], ["Fix the bug", "pending"], ["Run the tests", "pending"]),
    plan(["Read the code", "done"], ["Fix the bug", "active"], ["Run the tests", "pending"]),
    waitForStop,
  ], {});
  ui.say("Go");
  await ui.until(/1 of 3/);
  const screen = ui.screen();
  assert.equal(screen.match(/Plan/g)?.length, 1);
  assert.match(screen, /✓ Read the code/);
  assert.match(screen, /● Fix the bug/);
  assert.match(screen, /○ Run the tests/);
  assert.match(screen, /━+─+ {2}1 of 3/);
  fits(ui.app.state);
  ui.press("p", { ctrl: true });
  ui.app.paste("plan");
  ui.press("return");
  await sleep(20);
  assert.match(ui.screen(), /updates as the work goes on/);
  ui.press("escape");
  ui.press("escape");
  await ui.until(/Stopped\./);
  assert.doesNotMatch(ui.screen(), /○ Run the tests/, "the plan leaves the screen when the work stops");
});

test("one sub-agent can be guided or stopped from the menu while the rest carries on", async (t) => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const provider = new ScriptedProvider([
    delegate("Tidy the readme"),
    { before: () => gate, calls: [["read_file", { path: "a.txt" }]] },
    waitForStop,
    { text: "Carried on without it." },
  ]);
  const ui = await start(t, provider, { "a.txt": "hello\n" });
  ui.say("Go");
  await ui.until(/Sub-agent Tidy the readme/);

  ui.press("p", { ctrl: true });
  ui.app.paste("guide");
  ui.press("return");
  await ui.until(/Guide which sub-agent/);
  ui.press("return");
  await ui.until(/Guidance for Tidy the readme/);
  assert.match(ui.screen(), /Enter to send/);
  ui.app.paste("Keep it short");
  ui.press("return");
  await ui.until(/It will see that before its next step/);
  release();
  await ui.until(/Your guidance: Keep it short/);
  await ui.until(/✓ Read a\.txt/);
  assert.ok(provider.seen[2]?.some((message) => message.role === "user" && message.text === "Keep it short"));

  ui.press("p", { ctrl: true });
  ui.app.paste("stop a sub");
  ui.press("return");
  await ui.until(/Stop which sub-agent/);
  ui.press("return");
  await ui.until(/Carried on without it\./);
  assert.match(ui.screen(), /Sub-agent Tidy the readme .*stopped/);
  assert.match(ui.screen(), /You stopped this sub-agent\./);
});

test("keys pressed in a window never answer the question behind it", async (t) => {
  const ui = await start(t, [{ calls: [["edit_file", { path: "a.txt", old_text: "old", new_text: "new" }]] }, { text: "Fine." }], { "a.txt": "old\n" });
  ui.say("Change it");
  await ui.until(/Let it change/);
  await sleep(700);
  ui.press("p", { ctrl: true });
  ui.press("escape");
  ui.press("return");
  await sleep(50);
  assert.match(ui.screen(), /Let it change/);
  ui.press("escape");
  await ui.until(/Fine\./);
  assert.equal(await readFile(join(ui.folder, "a.txt"), "utf8"), "old\n");
});

/** A model that reasons before it answers and reports what it used. */
class Thinker implements Provider {
  readonly id = "thinker";
  readonly hold: Promise<void>;
  readonly usage: Usage;
  constructor(hold: Promise<void>, usage: Usage) {
    this.hold = hold;
    this.usage = usage;
  }

  async *stream(request: ModelRequest): AsyncGenerator<ModelEvent> {
    yield { type: "thinking", text: "The user wants\nthe \x1b[31mlogin\x1b[0m page fixed, so first" };
    await this.hold;
    yield { type: "text", text: "Done." };
    yield { type: "done", stop: "end", model: request.model, usage: this.usage, message: { role: "assistant", text: "Done.", calls: [] } };
  }
}

test("reasoning shows as one quiet line, and each task says what it used", async (t) => {
  let release = () => {};
  const hold = new Promise<void>((resolve) => { release = resolve; });
  t.after(() => release());
  const ui = await start(t, new Thinker(hold, { input: 1000, cacheRead: 200, cacheWrite: 0, output: 50 }), {});
  ui.say("Fix the login");
  await ui.until(/Thinking \d+s .*the login page fixed, so first/);
  const { frame } = render(ui.app.state, 90, 30);
  const thoughts = frame.lines.at(-1)?.find((part) => part.text.includes("login"));
  assert.equal(thoughts?.dim, true);
  assert.doesNotMatch(frame.lines.at(-1)?.map(({ text }) => text).join("") ?? "", /\x1b/);
  release();
  await ui.until(/Took \d+s and 1\.3K tokens: 1\.2K in, 50 out\./);
  assert.doesNotMatch(ui.screen(), /login page fixed/);
});
