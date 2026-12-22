import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { MachineScan } from "../shared/machine.ts";
import { startApp } from "../server/app.ts";
import type { App } from "../server/api.ts";
import { AUTO_PARTS, onboardingMethods, starterTasks, type AutoPart, type AutoResult, type Detect, type FoundAgent } from "../server/onboarding.ts";
import { Store } from "../server/store.ts";
import { FakeKeys, folder, signUp } from "./helpers.ts";

const secret = "test-secret";

async function launch(t: TestContext) {
  const home = await folder(t);
  await mkdir(join(home, "web"), { recursive: true });
  await writeFile(join(home, "web/index.html"), "<title>page</title>");
  const mail: { text: string }[] = [];
  const app = await startApp({
    database: join(home, "app.db"), keys: new FakeKeys(), settings: { connected: [], values: {} }, settingsPath: join(home, "settings.json"), port: 0, secret, web: join(home, "web"),
    printMail: (email) => void mail.push(email),
  });
  t.after(() => app.close());
  const url = `http://127.0.0.1:${app.port}`;
  const session = await signUp(url, secret, mail);
  const call = async (name: string, input: unknown = {}): Promise<any> => {
    const response = await fetch(`${url}/api/${name}`, { method: "POST", headers: { authorization: `Bearer ${secret}`, "x-specialise-session": session }, body: JSON.stringify(input) });
    const body = await response.json();
    if (!response.ok) throw new Error((body as { error: string }).error);
    return body;
  };
  return { call, home };
}

test("a new account starts at the welcome step and keeps its answers", async (t) => {
  const { call } = await launch(t);
  assert.deepEqual(await call("onboardingState"), { done: false, step: "welcome", answers: {} });
  await call("saveOnboarding", { done: false, step: "safety", answers: { uses: ["web"] } });
  assert.deepEqual(await call("onboardingState"), { done: false, step: "safety", answers: { uses: ["web"] } });
  await call("saveOnboarding", { done: true, step: "done", answers: {} });
  assert.equal((await call("onboardingState")).done, true);
});

test("setup applies safety and projects, and says what it set", async (t) => {
  const { call, home } = await launch(t);
  const project = join(home, "site");
  await mkdir(project);
  const result = await call("applySetup", { safety: "edit-free", projects: [project, join(home, "missing")] });
  assert.deepEqual(result.set.map((one: { what: string }) => one.what), ["Safety", "Project"]);
  assert.equal(result.left.length, 1);
  assert.deepEqual((await call("rules")).yours, [{ effect: "allow", action: "edit", pattern: "**" }]);
  assert.equal((await call("overview")).projects.length, 1);
  // Going stricter replaces what setup wrote before.
  await call("applySetup", { safety: "ask-all" });
  assert.equal((await call("rules")).yours[0].effect, "ask");
});

test("setup keeps rules the person wrote, and says why when it can't set something", async (t) => {
  const { call } = await launch(t);
  await call("saveRules", { rules: [{ effect: "deny", action: "shell", pattern: "rm *" }] });
  const result = await call("applySetup", { safety: "edit-free", model: { provider: "kilo", model: "kilo-auto/free" } });
  assert.equal((await call("rules")).yours.length, 1);
  assert.ok(result.left.some((one: { what: string }) => one.what === "Safety"));
});

test("the checklist reads real data", async (t) => {
  const { call } = await launch(t);
  const list = await call("checklist");
  assert.equal(list.firstTask, false);
  assert.equal(list.authenticator, false);
  await call("hideChecklist");
  assert.equal((await call("checklist")).dismissed, true);
});

const scanOf = (change: Partial<MachineScan> = {}): MachineScan => ({
  at: new Date().toISOString(),
  hardware: { model: "Mac", chip: "Test chip", cores: { total: 8, performance: 4, efficiency: 4 }, gpuCores: null, memory: 32e9, displays: [] },
  system: { name: "macOS", version: "27.0", arch: "arm64" }, disk: { total: 1e12, free: 5e11 }, battery: null,
  runtimes: [], editors: [], projects: [], ollama: { installed: false, running: false, models: [] }, docker: { installed: false, running: false },
  ...change,
});

/** Automatic setup on a made-up computer, with a real store behind it. */
async function computer(t: TestContext, options: { scan?: Partial<MachineScan>; agents?: FoundAgent[]; detect?: Partial<Detect>; mail?: string } = {}) {
  const home = await folder(t);
  const store = new Store(join(home, "app.db"));
  t.after(() => store.close());
  const settings: { connected: string[]; values: Record<string, string>; provider?: string; model?: string } = { connected: [], values: {} };
  let chosen = 0;
  // Only what automatic setup touches is filled in, so this stands in for the whole app.
  const app = {
    store, broadcast: () => {}, chats: { list: () => [] },
    account: { me: () => ({ id: "u1", secondStep: "email" }), methods: { accountState: { run: () => ({ mail: options.mail ?? "outbox" }) } } },
    models: {
      settings, list: () => [], name: (id: string) => id,
      choice: async (provider: string, model: string) => { chosen += 1; Object.assign(settings, { provider, model }); },
    },
  } as unknown as App;
  const methods = onboardingMethods(app, { scan: async () => scanOf(options.scan), agents: async () => options.agents ?? [], timeout: 1000, ...options.detect });
  const run = async () => {
    const results = {} as Record<AutoPart, AutoResult>;
    for (const part of AUTO_PARTS) results[part] = await methods.autoSetup.run({ part });
    return results;
  };
  return { home, store, settings, methods, run, choices: () => chosen };
}

test("automatic setup applies the recommended defaults, and running it twice changes nothing", async (t) => {
  const home = await folder(t);
  const newest = join(home, "newest");
  await mkdir(newest);
  const { store, settings, methods, run, choices } = await computer(t, {
    mail: "relay",
    agents: [{ id: "claude-code", name: "Claude Code", installed: true, signedIn: true }],
    scan: {
      projects: [{ name: "newest", path: newest, kind: "Node", updatedAt: new Date().toISOString() }],
      ollama: { installed: true, running: true, models: [{ name: "qwen:7b", size: 5e9 }] },
    },
  });
  const first = await run();
  assert.deepEqual(await methods.setupDefaults.run({}), { agent: "claude-code" });
  assert.deepEqual([settings.provider, settings.model], ["ollama", "qwen:7b"]);
  assert.equal(first.safety.choice?.safety, "ask-edits");
  assert.deepEqual(store.setting("rules", []), []);
  assert.deepEqual(store.projects().map(({ name }) => name), ["newest"]);
  assert.deepEqual([first.email.value, first.email.why], ["Sign-in codes are emailed by SPECIALISE", "Nothing to set up."]);

  const second = await run();
  assert.equal(choices(), 1);
  assert.equal(store.projects().length, 1);
  assert.deepEqual([second.model.value, second.agents.value], ["ollama · qwen:7b", "Claude Code"]);
  const list = await methods.checklist.run({});
  assert.deepEqual([list.agent, list.project, list.firstTask], [true, true, false]);
});

test("automatic setup works on a computer with nothing installed", async (t) => {
  const { settings, methods, run } = await computer(t);
  const result = await run();
  assert.deepEqual(await methods.setupDefaults.run({}), { agent: "engine" });
  assert.deepEqual([settings.provider, settings.model], ["kilo", "kilo-auto/free"]);
  assert.equal(result.project.state, "note");
  assert.deepEqual([result.email.state, result.email.value], ["done", "Codes show on this computer"]);
});

test("automatic setup keeps rules the person wrote, and only picks an agent it knows is signed in", async (t) => {
  const { store, run } = await computer(t, { agents: [{ id: "codex", name: "Codex", installed: true }] });
  store.saveSetting("rules", [{ effect: "deny", action: "shell", pattern: "rm *" }]);
  const result = await run();
  assert.equal(result.safety.value, "Your own rules");
  assert.equal(store.setting<unknown[]>("rules", []).length, 1);
  assert.equal(result.agents.value, "SPECIALISE");
});

test("a check that hangs or fails leaves a note and doesn't stop the others", async (t) => {
  const never = new Promise<never>(() => {});
  const { run } = await computer(t, { detect: { scan: () => never, agents: async () => { throw new Error("Broken."); }, timeout: 20 } });
  const result = await run();
  assert.deepEqual([result.computer.state, result.agents.state, result.project.state], ["note", "note", "note"]);
  assert.deepEqual([result.model.state, result.safety.state], ["done", "done"]);
});

test("automatic setup needs a signed-in account and a known part", async (t) => {
  const { call } = await launch(t);
  assert.equal((await call("autoSetup", { part: "safety" })).choice.safety, "ask-edits");
  await assert.rejects(call("autoSetup", { part: "everything" }));
});

const titles = async (path: string) => (await starterTasks(path)).map((one) => one.title);

test("starter tasks follow what's in the project", async (t) => {
  const project = await folder(t);
  await writeFile(join(project, "package.json"), JSON.stringify({ scripts: { test: "node --test" }, dependencies: { react: "19" } }));
  assert.deepEqual(await titles(project), ["Explain how this project is put together", "Run the tests and fix the first failure", "Write a README"]);
  await writeFile(join(project, "README.md"), "# Site");
  assert.ok((await titles(project)).includes("Find and fix accessibility issues on the main page"));
});

test("starter tasks are generic for an empty folder, and survive a broken package.json", async (t) => {
  const empty = await folder(t);
  assert.deepEqual(await titles(empty), ["Set up a small starter project", "Help me plan what to build", "Write a README"]);
  await writeFile(join(empty, "package.json"), "{ nope");
  const found = await titles(empty);
  assert.equal(found.length, 3);
  assert.ok(!found.includes("Run the tests and fix the first failure"));
});

test("starter tasks come from the open project, and there are none without one", async (t) => {
  const { call, home } = await launch(t);
  assert.equal(await call("starterTasks"), null);
  const project = join(home, "site");
  await mkdir(project);
  await call("applySetup", { projects: [project] });
  assert.equal((await call("starterTasks")).tasks.length, 3);
});

test("a sign-in from setup replaces only the built-in starting agent, once confirmed", async (t) => {
  const codex: FoundAgent = { id: "codex", name: "Codex", installed: true, signedIn: false };
  const { methods, run } = await computer(t, { agents: [codex] });
  await run();
  assert.equal(await methods.useSignedInAgent.run({ id: "codex" }), null);
  codex.signedIn = true;
  assert.equal((await methods.useSignedInAgent.run({ id: "codex" }))?.value, "Codex");
  assert.deepEqual(await methods.setupDefaults.run({}), { agent: "codex" });
});
