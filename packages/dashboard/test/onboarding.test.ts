import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { startApp } from "../server/app.ts";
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
