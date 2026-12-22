/** First-run setup: finding what's on this computer, applying safe defaults, and keeping what the person chose. */
import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Rule } from "@specialise/engine";
import type { MachineScan } from "../shared/machine.ts";
import { recommend } from "../web/src/onboarding/recommend.ts";
import { claudeEnvironment, findAgents, findCommand } from "./agents/known.ts";
import { scanMachine } from "./machine.ts";
import { openFolder } from "./projects.ts";
import { readStatus } from "./signins.ts";
import type { App } from "./api.ts";

export const SAFETY = ["ask-all", "ask-edits", "edit-free"] as const;
export type Safety = (typeof SAFETY)[number];

const Answers = z.record(z.string().max(60), z.unknown()).refine((value) => JSON.stringify(value).length < 20_000, "Too much to save.");
const Saved = z.object({ done: z.boolean(), step: z.string().max(40), answers: Answers });
type Saved = z.infer<typeof Saved>;
const none = z.object({});
const method = <S extends z.ZodType, R>(input: S, run: (input: z.infer<S>) => R | Promise<R>) => ({ input, run });

/** What each safety level changes in the rules. Reading stays allowed except at the strictest; running commands is never allowed alone. */
export const SAFETY_RULES: Record<Safety, Rule[]> = {
  "ask-all": [
    { effect: "ask", action: "read", pattern: "**" },
    { effect: "ask", action: "agent", pattern: "**" },
  ],
  "ask-edits": [],
  "edit-free": [{ effect: "allow", action: "edit", pattern: "**" }],
};

const SAFETY_NAMES: Record<Safety, string> = {
  "ask-all": "Ask for everything", "ask-edits": "Ask before edits and commands", "edit-free": "Edits without asking; commands still ask",
};

/** One part of automatic setup. The page asks for each on its own, so each ticks as it finishes. */
export const AUTO_PARTS = ["computer", "agents", "model", "safety", "project", "email"] as const;
export type AutoPart = (typeof AUTO_PARTS)[number];

export interface AutoResult {
  /** "note" means it couldn't be done or needs a look later. It never stops setup. */
  state: "done" | "note";
  value: string;
  /** Why this was chosen, or what was found. */
  why?: string;
  /** Who pays, when something was chosen that could cost money. */
  cost?: string;
  /** What was applied, so the step-by-step screens can start from it. */
  choice?: { model?: { provider: string; model: string }; safety?: Safety; project?: string; agent?: string };
}

export interface FoundAgent { id: string; name: string; installed: boolean; signedIn?: boolean }

export interface Detect {
  scan(): Promise<MachineScan>;
  agents(): Promise<FoundAgent[]>;
  /** Milliseconds each check gets before setup moves on without it. */
  timeout: number;
}

/** Agents that can be the starting agent, best first, with who pays. Only one confirmed as signed in is chosen. */
const PREFERRED: Record<string, string> = {
  "claude-code": "Billed to your Claude plan",
  codex: "Billed to your ChatGPT plan",
  opencode: "Billed by the provider you chose in OpenCode",
};
const STATUS: Record<string, { binary: string; args: string[] }> = {
  codex: { binary: "codex", args: ["login", "status"] },
  opencode: { binary: "opencode", args: ["auth", "list"] },
};

/** The installed agents, asking each one's own status command whether it's signed in. */
async function lookForAgents(): Promise<FoundAgent[]> {
  return Promise.all((await findAgents()).map(async ({ id, name, installed, signedIn }): Promise<FoundAgent> => {
    const status = installed ? STATUS[id] : undefined;
    const path = status ? await findCommand(status.binary) : null;
    if (!status || !path) return { id, name, installed, ...(signedIn === undefined ? {} : { signedIn }) };
    const result = await new Promise<{ text: string; ok: boolean }>((resolve) => {
      execFile(path, status.args, { env: claudeEnvironment(), timeout: 6000 }, (error, stdout, stderr) => resolve({ text: `${stdout}${stderr}`, ok: !error }));
    });
    return { id, name, installed, signedIn: readStatus(id, result).signedIn };
  }));
}

const DETECT: Detect = { scan: () => scanMachine(), agents: lookForAgents, timeout: 15_000 };

function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("It took too long.")), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export interface StarterTask { title: string; prompt: string }

const Manifest = z.object({
  scripts: z.record(z.string(), z.unknown()).optional(),
  dependencies: z.record(z.string(), z.unknown()).optional(),
  devDependencies: z.record(z.string(), z.unknown()).optional(),
});
const PAGES = ["next", "react", "vue", "svelte", "@sveltejs/kit", "astro", "nuxt", "@angular/core", "solid-js"];
const task = (title: string, prompt = title): StarterTask => ({ title, prompt });

/** Three first tasks that suit the folder. Looks only at its top level and package.json, and runs nothing. */
export async function starterTasks(folder: string): Promise<StarterTask[]> {
  const names = (await readdir(folder).catch((): string[] => [])).filter((name) => !name.startsWith("."));
  if (names.length === 0) {
    return [
      task("Set up a small starter project", "Set up a small starter project in this folder, and explain what each file is for."),
      task("Help me plan what to build", "Ask me a few questions about what I want to build, then write a short plan. Don't write code yet."),
      task("Write a README"),
    ];
  }
  const has = (pattern: RegExp) => names.some((name) => pattern.test(name));
  const file = join(folder, "package.json");
  // A missing, huge or broken package.json only means fewer hints.
  const text = await stat(file).then((info) => (info.isFile() && info.size < 500_000 ? readFile(file, "utf8") : ""), () => "");
  const parsed = Manifest.safeParse((() => { try { return JSON.parse(text); } catch { return null; } })());
  const manifest = parsed.success ? parsed.data : {};
  const script = manifest.scripts?.test;
  const tests = (typeof script === "string" && !script.includes("no test specified")) || has(/^(tests?|__tests__|spec|pytest\.ini|Cargo\.toml|go\.mod)$/i);
  const deps = { ...manifest.dependencies, ...manifest.devDependencies };
  const page = PAGES.some((name) => name in deps) || has(/^index\.html$/i);
  return [
    task("Explain how this project is put together", "Explain how this project is put together: the main parts, how they connect, and where to start reading."),
    ...(tests ? [task("Run the tests and fix the first failure")] : []),
    ...(has(/^readme(\.|$)/i) ? [] : [task("Write a README", "Write a README that says what this project does and how to run it.")]),
    ...(page ? [task("Find and fix accessibility issues on the main page")] : []),
    ...(manifest.scripts?.build ? [task("Run the build and fix any errors")] : []),
    ...(tests ? [] : [task("Add a first test", "Add a first test for the most important code, and show me how to run it.")]),
    task("Find one bug worth fixing", "Look for one likely bug, explain it, and suggest a small fix."),
  ].slice(0, 3);
}

export function onboardingMethods(app: App, detect: Detect = DETECT) {
  const { store, models } = app;
  const key = () => `onboarding:${app.account.me().id}`;
  const empty: Saved = { done: false, step: "welcome", answers: {} };

  const agentKey = () => `default-agent:${app.account.me().id}`;

  // One scan shared by the parts that need it.
  let scanning: { at: number; result: Promise<MachineScan> } | null = null;
  const scan = (): Promise<MachineScan> => {
    if (!scanning || Date.now() - scanning.at > 60_000) {
      const result = within(detect.timeout, detect.scan());
      scanning = { at: Date.now(), result };
      result.catch(() => { if (scanning?.result === result) scanning = null; });
    }
    return scanning.result;
  };

  const agentResult = (found: FoundAgent[]): AutoResult => {
    const installed = found.filter((one) => one.installed);
    const kept = store.setting<string | null>(agentKey(), null);
    const best = Object.keys(PREFERRED).map((id) => installed.find((one) => one.id === id && one.signedIn === true)).find(Boolean);
    const id = kept ?? best?.id ?? "engine";
    if (kept === null) store.saveSetting(agentKey(), id);
    const name = id === "engine" ? "SPECIALISE" : found.find((one) => one.id === id)?.name ?? id;
    const names = installed.map((one) => one.name).join(", ");
    const why = id !== "engine" ? `You're signed in to ${name}. Also found: ${installed.filter((one) => one.id !== id).map((one) => one.name).join(", ") || "no other agents"}.`
      : names ? `Found ${names}, but couldn't confirm a sign-in, so the built-in agent is the start. Sign in any time under Connections.`
      : "No other coding agents found. The built-in one needs nothing installed.";
    const cost = PREFERRED[id];
    return { state: "done", value: name, why, ...(cost ? { cost } : {}), choice: { agent: id } };
  };

  // Every part keeps what's already set, so running setup again changes nothing.
  const parts: Record<AutoPart, () => Promise<AutoResult>> = {
    computer: async () => {
      const { hardware, system, runtimes } = await scan();
      const tools = runtimes.filter(({ version }) => version).map(({ name, version }) => `${name} ${version}`);
      const missing = ["git", "node"].filter((tool) => !runtimes.some(({ name, version }) => name === tool && version));
      return {
        state: missing.length ? "note" : "done",
        value: `${hardware.chip}, ${Math.round(hardware.memory / 1e9)} GB, ${system.name} ${system.version}`,
        why: [tools.join(", "), missing.length ? `${missing.join(" and ")} not found. Agents work better with ${missing.length === 1 ? "it" : "them"} installed.` : ""].filter(Boolean).join(". "),
      };
    },
    agents: async () => agentResult(await within(detect.timeout, detect.agents())),
    model: async () => {
      const keys = models.list().filter(({ connected }) => connected === "environment").map(({ name }) => name);
      const found = keys.length ? ` Also found a key for ${keys.join(", ")}; it isn't used until you pick one of its models.` : "";
      const { provider, model } = models.settings;
      if (provider && model) return { state: "done", value: `${models.name(provider)} · ${model}`, why: `Kept the model you already had.${found}`, choice: { model: { provider, model } } };
      // Only free choices are made for you: a model on this computer, or the free gateway.
      const pick = recommend(await scan().catch(() => null), [], []);
      const chosen = { provider: pick.provider ?? "kilo", model: pick.model ?? "kilo-auto/free" };
      await within(detect.timeout, models.choice(chosen.provider, chosen.model));
      app.broadcast({ type: "changed", what: "connections" });
      return { state: "done", value: pick.label, why: `${pick.reason}${found}`, cost: pick.cost, choice: { model: chosen } };
    },
    safety: async () => {
      const yours = store.setting<Rule[]>("rules", []);
      const level = SAFETY.find((name) => JSON.stringify(SAFETY_RULES[name]) === JSON.stringify(yours));
      if (!level) return { state: "done", value: "Your own rules", why: "You already wrote rules, so they were kept." };
      return {
        state: "done", value: SAFETY_NAMES[level], choice: { safety: level },
        why: level === "ask-edits" ? "Agents read freely, and ask before changing a file or running a command." : "Kept what you chose before.",
      };
    },
    project: async () => {
      const open = store.projects()[0];
      if (open) return { state: "done", value: open.name, why: "Already open.", choice: { project: open.path } };
      const { projects } = await scan();
      for (const { path } of projects.slice(0, 3)) {
        const project = await openFolder(path).catch(() => null);
        if (!project) continue;
        store.useProject(project);
        app.broadcast({ type: "changed", what: "projects" });
        return { state: "done", value: project.name, why: `The Git project you worked on most recently, of ${projects.length} found.`, choice: { project: project.path } };
      }
      return { state: "note", value: "No project found", why: "Nothing in the usual folders. Open one from the dashboard when you like." };
    },
    email: async () => {
      const mail: string = (await app.account.methods.accountState.run({})).mail;
      if (mail === "relay") return { state: "done", value: "Sign-in codes are emailed by SPECIALISE", why: "Nothing to set up." };
      if (mail === "resend") return { state: "done", value: "Sent with your own Resend key" };
      return { state: "done", value: "Codes show on this computer", why: "You can set up email later under Account." };
    },
  };

  return {
    autoSetup: method(z.object({ part: z.enum(AUTO_PARTS) }), async ({ part }): Promise<AutoResult> => {
      app.account.me();
      try {
        return await parts[part]();
      } catch (error) {
        return { state: "note", value: "Skipped for now", why: `Couldn't check. ${error instanceof Error ? error.message : String(error)} You can set this later.` };
      }
    }),
    /** After a sign-in started from setup: once the agent confirms it, it replaces the built-in stand-in. Null while still waiting. */
    useSignedInAgent: method(z.object({ id: z.enum(["claude-code", "codex", "opencode"]) }), async ({ id }): Promise<AutoResult | null> => {
      app.account.me();
      const found = await within(detect.timeout, detect.agents());
      if (!found.some((one) => one.id === id && one.installed && one.signedIn === true)) return null;
      // An agent already chosen is kept; only the built-in start gives way.
      if (store.setting<string>(agentKey(), "engine") === "engine") store.saveSetting(agentKey(), id);
      return agentResult(found);
    }),
    /** First tasks suited to the project setup opened. */
    starterTasks: method(none, async () => {
      app.account.me();
      const project = store.projects()[0];
      return project ? { folder: project.path, name: project.name, tasks: await starterTasks(project.path) } : null;
    }),
    /** What setup chose that the dashboard should start from. */
    setupDefaults: method(none, () => ({ agent: store.setting<string>(agentKey(), "engine") })),
    onboardingState: method(none, (): Saved => store.setting<Saved>(key(), empty)),
    saveOnboarding: method(Saved, (input) => {
      store.saveSetting(key(), input);
      return input;
    }),
    /** Applies the chosen defaults and says what it set, and what it left alone and why. */
    applySetup: method(z.object({
      model: z.object({ provider: z.string().max(100), model: z.string().max(200) }).nullable().optional(),
      safety: z.enum(SAFETY).optional(),
      projects: z.array(z.string().min(1).max(1000)).max(20).optional(),
    }), async ({ model, safety, projects = [] }) => {
      const set: { what: string; value: string }[] = [];
      const left: { what: string; why: string }[] = [];
      if (model) {
        try {
          await models.choice(model.provider, model.model);
          set.push({ what: "Default model", value: `${models.name(model.provider)} · ${model.model}` });
        } catch (error) {
          left.push({ what: "Default model", why: error instanceof Error ? error.message : String(error) });
        }
      }
      if (safety) {
        const yours = store.setting<Rule[]>("rules", []);
        const mine = Object.values(SAFETY_RULES).map((rules) => JSON.stringify(rules));
        if (yours.length > 0 && !mine.includes(JSON.stringify(yours))) left.push({ what: "Safety", why: "You already have your own rules, so they were kept. Change them on the Rules page." });
        else {
          store.saveSetting("rules", SAFETY_RULES[safety]);
          store.log("rules", "Set safety during setup", safety);
          app.broadcast({ type: "changed", what: "rules" });
          set.push({ what: "Safety", value: SAFETY_NAMES[safety] });
        }
      }
      const added: string[] = [];
      for (const path of projects) {
        try {
          store.useProject(await openFolder(path));
          added.push(path.split("/").filter(Boolean).at(-1) ?? path);
        } catch (error) {
          left.push({ what: path, why: error instanceof Error ? error.message : "Couldn't open it." });
        }
      }
      if (added.length > 0) {
        app.broadcast({ type: "changed", what: "projects" });
        set.push({ what: added.length === 1 ? "Project" : "Projects", value: added.join(", ") });
      }
      return { set, left };
    }),
    /** What the first-task checklist needs from the server, read from real data. */
    checklist: method(none, async () => {
      const user = app.account.me();
      const state = store.setting<Saved>(key(), empty);
      return {
        agent: Boolean(models.settings.model) || store.setting<string>(agentKey(), "engine") !== "engine",
        firstTask: app.chats.list().length > 0,
        project: store.projects().length > 0,
        authenticator: user.secondStep === "app",
        onboarded: state.done,
        dismissed: store.setting<boolean>(`checklist-hidden:${user.id}`, false),
      };
    }),
    hideChecklist: method(none, () => store.saveSetting(`checklist-hidden:${app.account.me().id}`, true)),
  };
}
