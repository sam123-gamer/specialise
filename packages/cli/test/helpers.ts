/** Opens the app on a pretend display, with keys and settings kept apart for each test. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { loadSettings, type KeyStore, type Provider } from "@specialise/engine";
import { project, ScriptedProvider, type Turn } from "../../engine/test/helpers.ts";
import { App } from "../src/app.ts";
import type { Frame } from "../src/screen.ts";

export async function open(t: TestContext, files: Record<string, string> = {}, env: NodeJS.ProcessEnv = {}) {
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
  // A failed check can leave a question open. Stopping lets the test end.
  t.after(() => app.quit());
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

export async function start(t: TestContext, turns: Turn[] | Provider, files: Record<string, string>) {
  const ui = await open(t, files);
  ui.app.useDirect(Array.isArray(turns) ? new ScriptedProvider(turns) : turns, "Test", "test-model");
  return ui;
}

