/** First-run setup: what a new account chose, and applying those choices to the real settings. */
import { z } from "zod";
import type { Rule } from "@specialise/engine";
import { openFolder } from "./projects.ts";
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

export function onboardingMethods(app: App) {
  const { store, models } = app;
  const key = () => `onboarding:${app.account.me().id}`;
  const empty: Saved = { done: false, step: "welcome", answers: {} };

  return {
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
          set.push({ what: "Safety", value: { "ask-all": "Ask for everything", "ask-edits": "Ask before edits and commands", "edit-free": "Edits without asking; commands still ask" }[safety] });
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
