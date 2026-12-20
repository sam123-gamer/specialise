import { ACTIONS, DEFAULT_RULES, Ollama, OLLAMA_DOWNLOADS, type Rule } from "@specialise/engine";
import { z } from "zod";
import type { Live, Overview } from "../shared/types.ts";
import { findAgents } from "./agents/known.ts";
import type { Chats } from "./chats.ts";
import type { Connectors } from "./connectors.ts";
import { ChangeInput, type Dns } from "./dns.ts";
import type { Models } from "./models.ts";
import { chooseFolder, gitChanges, listFiles, openFolder, viewFile } from "./projects.ts";
import type { Services } from "./services.ts";
import type { Store } from "./store.ts";
import { projectName } from "./vercel.ts";

export interface App {
  store: Store;
  chats: Chats;
  models: Models;
  connectors: Connectors;
  services: Services;
  dns: Dns;
  rules(): readonly Rule[];
  keysSaved: boolean;
  broadcast(message: Live): void;
}

const RuleInput = z.object({ effect: z.enum(["allow", "ask", "deny"]), action: z.enum(ACTIONS), pattern: z.string().trim().min(1).max(500) });
const Env = z.record(z.string().regex(/^[A-Za-z_]\w*$/), z.string().max(10_000));
const Target = z.enum(["production", "preview", "development"]);

const method = <S extends z.ZodType, R>(input: S, run: (input: z.infer<S>) => R | Promise<R>) => ({ input, run });
const none = z.object({});
const id = z.object({ id: z.string() });

/** Everything the page can ask for. The page imports this type, so both sides always agree. */
export function createApi(app: App) {
  const { store, chats, models, connectors, services, dns, broadcast } = app;
  const changed = (what: Extract<Live, { type: "changed" }>["what"]) => broadcast({ type: "changed", what });
  const downloads = new Map<string, AbortController>();
  /** Only folders the user opened can be read or worked in. */
  const known = (folder: string): string => {
    if (!store.projects().some(({ path }) => path === folder) && !chats.list().some((chat) => chat.folder === folder)) {
      throw new Error("Open this folder as a project first.");
    }
    return folder;
  };

  return {
    overview: method(none, (): Overview => ({
      chats: chats.list(), approvals: chats.approvals(), projects: store.projects(), keysSaved: app.keysSaved,
      defaults: { provider: models.settings.provider ?? null, model: models.settings.model ?? null, folder: store.projects()[0]?.path ?? null },
    })),

    addProject: method(z.object({ path: z.string().min(1) }), async ({ path }) => {
      const project = await openFolder(path);
      store.useProject(project);
      changed("projects");
      return project;
    }),
    chooseProject: method(none, async () => {
      const path = await chooseFolder();
      if (path === null) return null;
      const project = await openFolder(path);
      store.useProject(project);
      changed("projects");
      return project;
    }),
    removeProject: method(z.object({ path: z.string() }), ({ path }) => {
      store.removeProject(path);
      changed("projects");
    }),
    files: method(z.object({ folder: z.string() }), ({ folder }) => listFiles(known(folder))),
    file: method(z.object({ folder: z.string(), path: z.string() }), ({ folder, path }) => viewFile(known(folder), path)),
    changes: method(z.object({ folder: z.string() }), ({ folder }) => gitChanges(known(folder))),

    startChat: method(z.object({
      folder: z.string(), agent: z.string(), provider: z.string().nullable(), model: z.string().nullable(), text: z.string().trim().min(1),
    }), async ({ text, ...input }) => {
      const project = await openFolder(known(input.folder));
      store.useProject(project);
      const chat = chats.create({ ...input, folder: project.path });
      try {
        await chats.send(chat.id, text);
      } catch (error) {
        chats.remove(chat.id);
        throw error;
      }
      return chat;
    }),
    readChat: method(id, ({ id }) => chats.read(id)),
    send: method(z.object({ id: z.string(), text: z.string().trim().min(1), agent: z.string().optional() }), ({ id, text, agent }) => chats.send(id, text, agent)),
    stop: method(z.object({ id: z.string(), agent: z.string().optional() }), ({ id, agent }) => chats.stop(id, agent)),
    stopAll: method(none, () => chats.stopAll()),
    pause: method(id, ({ id }) => chats.pause(id)),
    resume: method(id, ({ id }) => chats.resume(id)),
    undo: method(id, ({ id }) => chats.undo(id)),
    setModel: method(z.object({ id: z.string(), provider: z.string(), model: z.string() }), ({ id, provider, model }) => chats.setModel(id, provider, model)),
    deleteChat: method(id, ({ id }) => chats.remove(id)),
    answer: method(z.object({ id: z.string(), decision: z.enum(["once", "session", "deny"]) }), ({ id, decision }) => chats.answer(id, decision)),

    providers: method(none, () => models.list()),
    models: method(id, ({ id }) => models.models(id)),
    connectProvider: method(z.object({ id: z.string(), key: z.string().trim().optional(), settings: z.record(z.string(), z.string()).optional() }), async ({ id, key, settings }) => {
      const found = await models.connect(id, { ...(key ? { key } : {}), ...(settings ? { settings } : {}) });
      changed("connections");
      return found;
    }),
    addProvider: method(z.object({ name: z.string().trim().min(1).max(40), url: z.url(), key: z.string().trim().optional() }), async ({ name, url, key }) => {
      const added = await models.addCustom(name, url, key || undefined);
      changed("connections");
      return added;
    }),
    disconnectProvider: method(id, async ({ id }) => {
      await models.disconnect(id);
      changed("connections");
    }),
    ollama: method(none, async () => ({ running: (await new Ollama().version()) !== null, suggested: OLLAMA_DOWNLOADS, downloading: [...downloads.keys()] })),
    download: method(z.object({ model: z.string().trim().regex(/^[\w./:-]+$/).max(200) }), async ({ model }) => {
      if (downloads.has(model)) return;
      const controller = new AbortController();
      downloads.set(model, controller);
      let shown = 0;
      void new Ollama().pull(model, ({ status, completed, total }) => {
        if (Date.now() - shown < 250) return;
        shown = Date.now();
        broadcast({ type: "download", model, status, completed, total });
      }, controller.signal).then(
        () => broadcast({ type: "download", model, status: "done", completed: 1, total: 1 }),
        (error: Error) => broadcast({ type: "download", model, status: "failed", completed: 0, total: 0, error: controller.signal.aborted ? "Stopped." : error.message }),
      ).finally(() => {
        downloads.delete(model);
        models.forgetList("ollama");
        changed("connections");
      });
    }),
    cancelDownload: method(z.object({ model: z.string() }), ({ model }) => downloads.get(model)?.abort()),

    agents: method(none, () => findAgents()),

    connectors: method(none, () => connectors.list()),
    addConnector: method(z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("http"), name: z.string().trim().min(1).max(40), url: z.url(), token: z.string().trim().optional() }),
      z.object({ kind: z.literal("command"), name: z.string().trim().min(1).max(40), command: z.string().trim().min(1), args: z.array(z.string()), env: Env.optional() }),
    ]), (input) => {
      if (input.kind === "http") return connectors.add({ kind: input.kind, name: input.name, url: input.url, ...(input.token ? { token: input.token } : {}) });
      return connectors.add({ kind: input.kind, name: input.name, command: input.command, args: input.args, ...(input.env ? { env: input.env } : {}) });
    }),
    removeConnector: method(id, ({ id }) => connectors.remove(id)),
    reconnect: method(id, ({ id }) => connectors.connect(id)),
    turnConnector: method(z.object({ id: z.string(), on: z.boolean() }), ({ id, on }) => connectors.turn(id, on)),
    turnTool: method(z.object({ id: z.string(), tool: z.string(), on: z.boolean() }), ({ id, tool, on }) => connectors.turnTool(id, tool, on)),

    services: method(none, () => services.list()),
    connectService: method(z.object({ id: z.enum(["vercel", "cloudflare"]), token: z.string().trim() }), ({ id, token }) => services.connect(id, token)),
    disconnectService: method(z.object({ id: z.enum(["vercel", "cloudflare"]) }), ({ id }) => services.disconnect(id)),

    zones: method(z.object({ fresh: z.boolean().optional() }), async ({ fresh = false }) =>
      (await services.zones(fresh)).map((zone) => ({ ...zone, draft: dns.draft(zone.id).length }))),
    records: method(z.object({ zoneId: z.string() }), async ({ zoneId }) => ({
      records: await services.cloudflare().records(zoneId), draft: dns.draft(zoneId),
      applied: dns.applied().filter((applied) => applied.zoneId === zoneId).slice(0, 20),
    })),
    draftDns: method(z.object({ zoneId: z.string(), changes: z.array(ChangeInput).min(1) }), async ({ zoneId, changes }) => dns.add(await zone(zoneId), changes, null)),
    discardDns: method(z.object({ zoneId: z.string(), changeId: z.string().optional() }), ({ zoneId, changeId }) => dns.discard(zoneId, changeId)),
    applyDns: method(z.object({ zoneId: z.string(), reviewed: z.array(z.string()).min(1) }), async ({ zoneId, reviewed }) => dns.apply(await zone(zoneId), reviewed)),
    undoDns: method(z.object({ appliedId: z.string() }), ({ appliedId }) => dns.draftUndo(appliedId)),
    cloudflareApps: method(none, async () => {
      const accounts = new Set((await services.zones()).map(({ accountId }) => accountId));
      return (await Promise.all([...accounts].map((accountId) => services.cloudflare().apps(accountId)))).flat();
    }),

    vercel: method(none, async () => {
      const api = services.vercel();
      const [teams, projects, deployments] = await Promise.all([api.teams(), api.projects(), api.deployments()]);
      return { team: services.team(), teams, projects, deployments };
    }),
    setVercelTeam: method(z.object({ team: z.string().nullable() }), ({ team }) => {
      store.saveSetting("vercel-team", team);
      changed("deploys");
    }),
    vercelProject: method(z.object({ project: z.string() }), async ({ project }) => {
      const api = services.vercel();
      const [deployments, domains, variables] = await Promise.all([api.deployments(project), api.domains(project), api.variables(project)]);
      return { deployments, domains, variables };
    }),
    suggestProjectName: method(z.object({ folder: z.string() }), ({ folder }) => projectName(folder)),
    deploy: method(z.object({ folder: z.string(), project: z.string().regex(/^[a-z0-9._-]{1,100}$/, "Use small letters, numbers, dots and dashes"), production: z.boolean() }),
      ({ folder, project, production }) => services.deploy({ folder: known(folder), project, production })),
    deployLogs: method(id, ({ id }) => services.vercel().logs(id)),
    promote: method(z.object({ project: z.string(), id: z.string(), back: z.boolean() }), async ({ project, id, back }) => {
      await (back ? services.vercel().rollBack(project, id) : services.vercel().promote(project, id));
      store.log("deploy", back ? "Rolled back production" : "Promoted a deployment to production", id);
      changed("deploys");
    }),
    setUpDomain: method(z.object({ project: z.string(), domain: z.string().trim().min(3) }), ({ project, domain }) => services.setUpDomain(project, domain, dns)),
    checkDomain: method(z.object({ project: z.string(), domain: z.string() }), async ({ project, domain }) => {
      const api = services.vercel();
      const verified = (await api.domains(project)).find(({ name }) => name === domain)?.verified
        || (await api.verifyDomain(project, domain).catch(() => null))?.verified || false;
      return { verified, working: verified && !(await api.domainConfig(domain)).misconfigured };
    }),
    setVariable: method(z.object({ project: z.string(), key: z.string().regex(/^[A-Za-z_]\w*$/, "Use letters, numbers and underscores"), value: z.string(), targets: z.array(Target).min(1) }), async ({ project, key, value, targets }) => {
      await services.vercel().setVariable(project, key, value, targets);
      store.log("deploy", `Set ${key} for ${targets.join(", ")}`);
    }),
    removeVariable: method(z.object({ project: z.string(), id: z.string() }), ({ project, id }) => services.vercel().removeVariable(project, id)),

    rules: method(none, () => ({ builtIn: DEFAULT_RULES, yours: store.setting<Rule[]>("rules", []) })),
    saveRules: method(z.object({ rules: z.array(RuleInput).max(200) }), ({ rules }) => {
      store.saveSetting("rules", rules);
      store.log("rules", "Changed the rules", rules.map(({ effect, action, pattern }) => `${effect} ${action} ${pattern}`).join("\n"));
      changed("rules");
    }),
    days: method(z.object({ count: z.int().min(1).max(366) }), ({ count }) => store.days(count)),
    history: method(z.object({ query: z.string().max(200), limit: z.int().min(1).max(500) }), ({ query, limit }) => store.activity(query, limit)),
  };

  async function zone(zoneId: string) {
    const found = (await services.zones()).find((candidate) => candidate.id === zoneId);
    if (!found) throw new Error("That domain isn't on the connected Cloudflare account.");
    return found;
  }
}

export type Api = ReturnType<typeof createApi>;
