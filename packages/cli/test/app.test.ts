import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { KeyStore } from "@specialise/engine";
import { project, ScriptedProvider, type Turn } from "../../engine/test/helpers.ts";
import { App } from "../src/app.ts";
import type { Frame } from "../src/screen.ts";
import { loadSettings } from "@specialise/engine";
import { lineWidth } from "../src/text.ts";
import { render } from "../src/view.ts";

async function open(t: TestContext, files: Record<string, string> = {}, env: NodeJS.ProcessEnv = {}) {
  const folder = await project(t, files);
  const config = await mkdtemp(join(tmpdir(), "specialise-config-"));
  t.after(() => rm(config, { recursive: true, force: true }));
  const path = join(config, "settings.json");
  const saved = new Map<string, string>();
  const keys: KeyStore = {
    permanent: true,
    get: async (id) => saved.get(id),
    set: async (id, key) => void saved.set(id, key),
    remove: async (id) => void saved.delete(id),
  };
  let frame: Frame = { lines: [], cursor: null };
  let left = false;
  const app = new App({
    folder, keys, settings: await loadSettings(path), settingsPath: path, env,
    display: { columns: 90, rows: 30, draw: (next) => { frame = next; } },
    quit: () => { left = true; },
  });
  const screen = () => {
    app.drawNow();
    return frame.lines.map((line) => line.map(({ text }) => text).join("")).join("\n");
  };
  const press = (name: string, extra = {}) => app.press({ name, text: name.length === 1 ? name : "", ...extra });
  const until = async (pattern: RegExp) => {
    for (let tries = 0; tries < 200; tries += 1) {
      if (pattern.test(screen())) return;
      await sleep(20);
    }
    assert.fail(`Never saw ${pattern} in:\n${screen()}`);
  };
  const say = (text: string) => {
    app.paste(text);
    press("return");
  };
  return { app, folder, path, saved, screen, press, until, say, left: () => left };
}

const start = async (t: TestContext, turns: Turn[], files: Record<string, string>) => {
  const ui = await open(t, files);
  ui.app.useDirect(new ScriptedProvider(turns), "Test", "test-model");
  return ui;
};

const EDIT: Turn = { calls: [["edit_file", { path: "a.txt", old_text: "old", new_text: "new" }]] };

test("a change is shown, approved, made and undone", async (t) => {
  const ui = await start(t, [EDIT, { text: "All **done**." }], { "a.txt": "old\n" });
  ui.say("Change it");
  await ui.until(/Let it change a\.txt\?/);
  assert.match(ui.screen(), /-old/);
  assert.match(ui.screen(), /\+new/);
  await sleep(700);
  ui.press("return");
  await ui.until(/All done\./);
  assert.equal(await readFile(join(ui.folder, "a.txt"), "utf8"), "new\n");
  await ui.until(/What should it do/);
  ui.press("/", { text: "/" });
  ui.app.paste("undo");
  ui.press("return");
  await ui.until(/Put back a\.txt/);
  assert.equal(await readFile(join(ui.folder, "a.txt"), "utf8"), "old\n");
});

test("typing, pasting and early keys never approve anything", async (t) => {
  const ui = await start(t, [EDIT, { text: "Understood." }], { "a.txt": "old\n" });
  ui.say("Change it");
  await ui.until(/Let it change/);
  ui.press("y");
  ui.press("return");
  ui.app.paste("y\n");
  await sleep(100);
  assert.match(ui.screen(), /Let it change/);
  ui.press("escape");
  await ui.until(/Understood\./);
  assert.match(ui.screen(), /You didn't allow this/);
  assert.equal(await readFile(join(ui.folder, "a.txt"), "utf8"), "old\n");
});

test("a long change can be read to the end before deciding", async (t) => {
  const content = `${Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join("\n")}\nLAST LINE`;
  const ui = await start(t, [{ calls: [["write_file", { path: "b.txt", content }]] }, { text: "Ok." }], {});
  ui.say("Write it");
  await ui.until(/more below/);
  assert.doesNotMatch(ui.screen(), /LAST LINE/);
  for (let i = 0; i < 80; i += 1) ui.press("down");
  assert.match(ui.screen(), /LAST LINE/);
  ui.press("escape");
  await ui.until(/Ok\./);
});

test("Esc stops a task, and Ctrl+C twice quits", async (t) => {
  const ui = await start(t, [{ before: (signal) => sleep(60_000, undefined, { signal }) }], {});
  ui.say("Wait");
  await ui.until(/Thinking/);
  ui.press("escape");
  await ui.until(/Stopped\./);
  ui.press("c", { ctrl: true });
  await ui.until(/Press Ctrl\+C again/);
  assert.equal(ui.left(), false);
  ui.press("c", { ctrl: true });
  await sleep(20);
  assert.equal(ui.left(), true);
});

test("connecting a provider hides the key, saves it apart, and lists free models first", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const asked: string[] = [];
  globalThis.fetch = async (url, init) => {
    const key = (init?.headers as Record<string, string>).authorization;
    asked.push(`${url} ${key}`);
    if (key === "Bearer wrong-key-1") return new Response("", { status: 401 });
    return Response.json({ data: [{ id: "big" }, { id: "gratis:free" }] });
  };
  const ui = await open(t);
  ui.press("return");
  assert.match(ui.screen(), /Choose a provider/);
  ui.app.paste("groq");
  ui.press("return");
  await ui.until(/Groq key/);
  ui.app.paste("wrong-key-1");
  assert.doesNotMatch(ui.screen(), /wrong-key/);
  ui.press("return");
  await ui.until(/didn't accept that key/);
  ui.app.paste("  right-key-22\n");
  ui.press("return");
  await ui.until(/gratis:free[\s\S]*big/);
  ui.press("return");
  await sleep(50);
  assert.match(ui.screen(), /gratis:free {2}Groq/);
  assert.equal(ui.saved.get("groq"), "right-key-22");
  const settings = await readFile(ui.path, "utf8");
  assert.doesNotMatch(settings, /right-key/);
  assert.deepEqual(await loadSettings(ui.path), { provider: "groq", model: "gratis:free", connected: ["groq"], values: {} });
  assert.ok(asked.every((line) => line.startsWith("https://api.groq.com/openai/v1/models ")));
});

test("a name that isn't listed can still be used, and a closed list stops loading", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let stopped = false;
  globalThis.fetch = (_url, init) => new Promise((resolve, reject) => {
    init?.signal?.addEventListener("abort", () => { stopped = true; reject(init.signal?.reason); });
    setTimeout(() => resolve(Response.json({ data: [] })), 100);
  });
  const ui = await open(t);
  ui.app.openProvider("kilo");
  await ui.until(/Getting the list/);
  ui.press("escape");
  assert.equal(stopped, true);
  ui.app.openProvider("kilo");
  await ui.until(/didn't list any models/);
  ui.app.paste("my/model");
  ui.press("return");
  await sleep(50);
  assert.match(ui.screen(), /my\/model {2}Kilo Gateway/);
});

test("every screen fits every window size", async (t) => {
  const ui = await start(t, [EDIT, { text: "x" }], { "a.txt": "old\n" });
  const check = () => {
    for (const columns of [20, 33, 60, 80, 200]) {
      for (const rows of [8, 15, 24, 70]) {
        const { frame } = render(ui.app.state, columns, rows);
        assert.equal(frame.lines.length, rows, `${columns}x${rows}`);
        for (const line of frame.lines) assert.equal(lineWidth(line), columns, `${columns}x${rows}`);
        if (frame.cursor) assert.ok(frame.cursor.row < rows && frame.cursor.column < columns, `${columns}x${rows} cursor`);
      }
    }
  };
  check();
  for (const openIt of [() => ui.app.openProvider(""), () => ui.press("p", { ctrl: true }), () => ui.app.openProvider("groq")]) {
    openIt();
    await sleep(20);
    check();
    ui.press("escape");
  }
  ui.say("日本語 ".repeat(60));
  await ui.until(/Let it change/);
  check();
  ui.press("escape");
  await ui.until(/didn't allow/);
  check();
});
