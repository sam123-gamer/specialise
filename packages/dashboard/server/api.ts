import { randomUUID } from "node:crypto";
import { hosting, registrars } from "../shared/service-catalog.ts";
import { inspectHost, containers, switchContainer, DockerAction, deviceServices, ServiceAction } from "./device.ts";
import { handoffs, HandoffInput } from "./handoffs.ts";
import { workbench } from "./workbench.ts";
import { domainLookup, LookupInput } from "./domain-lookup.ts";
import { optimizationStats, supportsIsolation, decide, configureSharing, sharing, recall, remember, forget, ACTIONS, DEFAULT_RULES, Ollama, OLLAMA_DOWNLOADS, type Rule } from "@specialise/engine";
import { z } from "zod";
import type { Live, Overview } from "../shared/types.ts";
import { arch, cpus, freemem, homedir, loadavg, platform, release, totalmem, uptime } from "node:os";
import { statfs } from "node:fs/promises";
import { findCommand, findAgents } from "./agents/known.ts";
import type { Chats } from "./chats.ts";
import { AccountError } from "@specialise/accounts";
import { LocalAddressError, type Connectors } from "./connectors.ts";
import { ChangeInput, type Dns } from "./dns.ts";
import type { Models } from "./models.ts";
import { chooseFolder, gitChanges, listFiles, openFolder, viewFile } from "./projects.ts";
import type { Services } from "./services.ts";
import type { Store } from "./store.ts";
import type { AccountApi } from "./account.ts";
import { machineMethods } from "./machine.ts";
import { signinsMethods } from "./signins.ts";
import { hostsMethods } from "./hosts.ts";
import { onboardingMethods } from "./onboarding.ts";
import { phoneMethods, type PhoneServer } from "./phone.ts";
import { deployMethods } from "./deploy.ts";
import { Terminals } from "./terminal.ts";
import { deployFiles, projectName } from "./vercel.ts";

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
  account: AccountApi;
  phone: PhoneServer;
}

const RuleInput = z.object({ effect: z.enum(["allow", "ask", "deny"]), action: z.enum(ACTIONS), pattern: z.string().trim().min(1).max(500) });
const Env = z.record(z.string().regex(/^[A-Za-z_]\w*$/), z.string().max(10_000));
const Target = z.enum(["production", "preview", "development"]);

/** Rides the service's existing error path, which only passes a code through for this class, so the page can ask before connecting. */
class LocalAddressRefused extends AccountError {
  constructor(message: string) {
    super("invalid", message);
    Object.defineProperty(this, "code", { value: "local_address" });
  }
}
const askedFirst = async <T>(work: () => Promise<T>): Promise<T> => {
  try { return await work(); } catch (error) {
    throw error instanceof LocalAddressError ? new LocalAddressRefused(error.message) : error;
  }
};

const method = <S extends z.ZodType, R>(input: S, run: (input: z.infer<S>) => R | Promise<R>) => ({ input, run });
const none = z.object({});
const id = z.object({ id: z.string() });

/** Everything the page can ask for. The page imports this type, so both sides always agree. */
export function createApi(app: App) {
  const { store, chats, models, connectors, services, dns, broadcast } = app;
  const changed = (what: Extract<Live, { type: "changed" }>["what"]) => broadcast({ type: "changed", what });
  const downloads = new Map<string, AbortController>();
  const queue = handoffs(store, chats);
  chats.onCompleted = queue.advance;
  const bench = workbench(store, broadcast);
  const managed = deviceServices(store);
  const terminals = new Terminals({ mode: () => store.setting("shellMode", "standard"), log: (kind, title, detail, chatId) => store.log(kind, title, detail, chatId), broadcast });
  /** Only folders the user opened can be read or worked in. */
  const known = (folder: string): string => {
    if (!store.projects().some(({ path }) => path === folder) && !chats.list().some((chat) => chat.folder === folder)) {
      throw new Error("Open this folder as a project first.");
    }
    return folder;
  };

  return {
    ...app.account.methods,
    ...machineMethods(app),
    ...signinsMethods(app),
    ...hostsMethods(app),
    ...onboardingMethods(app),
    ...deployMethods(app),
    ...phoneMethods(app.phone),
    handoffs: method(none, queue.list),
    queueHandoff: method(HandoffInput, input => {
      const job = queue.queue(input);
      if (job.automatic && chats.get(input.source).status === "completed") queue.advance(job.source);
      return job;
    }),
    dispatch: method(id, ({ id }) => queue.dispatch(id)),
    cancelHandoff: method(id, ({ id }) => queue.cancel(id)),
    inspectHost: method(none, inspectHost),
    managed: method(none, managed.list),
    changeService: method(ServiceAction, managed.change),
    containers: method(none, () => containers().catch(() => { throw new Error("Cannot list local containers. Check Docker and /var/run/docker.sock."); })),
    changeContainer: method(DockerAction, async input => {
      const name = await switchContainer(input);
      store.log("device", "Docker " + input.action, name);
    }),
    device: method(none, async () => {
      const disk = await statfs(homedir());
      const commands = ["spc","git","node","npm","python3","docker","codex","claude","gemini","opencode","vercel","wrangler"];
      return { system: [platform(),release(),arch()].join(" · "), cores: cpus().length, load: loadavg(), uptime: uptime(),
        memory: totalmem(), free: freemem(), capacity: disk.bsize * disk.blocks, available: disk.bsize * disk.bavail,
        tools: await Promise.all(commands.map(async name => ({name, found: !!await findCommand(name)}))) };
    }),
    optimizationStats: method(none, optimizationStats),
    sharing: method(none, sharing),
    configureSharing: method(z.object({ agents: z.array(z.string().regex(/^[a-z-]{1,40}$/)).max(30) }), ({ agents }) => configureSharing(agents)),
    recall: method(z.object({ folder: z.string(), query: z.string().max(2000) }), ({ folder, query }) => recall(folder && known(folder), query)),
    remember: method(z.object({ folder: z.string(), body: z.string().max(2000) }), ({ folder, body }) => remember(folder && known(folder), body)),
    forget: method(z.object({ id: z.number().int().positive() }), ({ id }) => forget(id)),
    domainLookup: method(LookupInput, domainLookup),
    serviceCatalog: method(none, () => ({ hosting, registrars })),
    linkedServices: method(none, () => store.setting<{ id: string; kind: "hosting" | "registrar"; name: string; website: string; resource: string; notes: string }[]>("linked-services", [])),
    linkService: method(z.object({
      kind: z.enum(["hosting","registrar"]), name: z.string().trim().min(1).max(80),
      website: z.url().max(500), resource: z.string().trim().max(253), notes: z.string().max(1000),
    }), input => {
      const url = new URL(input.website);
      if (url.protocol !== "https:" || url.username || url.password || ["localhost","127.0.0.1","::1"].includes(url.hostname)) throw new Error("Use the service's public https website.");
      if (input.kind === "registrar" && !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(input.resource)) throw new Error("Enter a domain name.");
      const entries = store.setting<{ id: string; kind: "hosting" | "registrar"; name: string; website: string; resource: string; notes: string }[]>("linked-services", []);
      const record = { ...input, id: randomUUID() };
      store.saveSetting("linked-services", [record, ...entries]);
      store.log("service", "Linked " + input.name, input.resource);
      return record;
    }),
    unlinkService: method(z.object({ id: z.string().uuid() }), ({ id }) => {
      const entries = store.setting<{ id: string }[]>("linked-services", []);
      store.saveSetting("linked-services", entries.filter(one => one.id !== id));
    }),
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
      if (store.projects().some(project => project.path === path)) bench.stop(path);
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

    projectTerminal: method(z.object({ folder: z.string() }), ({ folder }) => bench.latest(folder)),
    runProjectCommand: method(z.object({ folder: z.string(), command: z.string().trim().min(1).max(4000) }), ({ folder, command }) => bench.run(folder, command)),
    stopProjectCommand: method(z.object({ folder: z.string() }), ({ folder }) => bench.stop(folder)),

    // The user's own terminal in a chat. Only the page can reach these, never an agent, and only in the chat's project folder.
    terminal: method(id, ({ id }) => {
      chats.get(id);
      return terminals.latest(id);
    }),
    runCommand: method(z.object({ id: z.string(), command: z.string().trim().min(1).max(4000) }), async ({ id, command }) => {
      const { folder } = chats.get(id);
      const project = await openFolder(known(folder));
      if (project.path !== folder) throw new Error("This chat's folder has moved. Open it as a project again.");
      return terminals.run(id, folder, command);
    }),
    stopCommand: method(id, ({ id }) => terminals.stop(id)),

    providers: method(none, () => models.list()),
    models: method(id, ({ id }) => models.models(id)),
    connectProvider: method(z.object({ id: z.string(), key: z.string().trim().optional(), settings: z.record(z.string(), z.string()).optional() }), async ({ id, key, settings }) => {
      const found = await models.connect(id, { ...(key ? { key } : {}), ...(settings ? { settings } : {}) });
      changed("connections");
      return found;
    }),
    addProvider: method(z.object({ name: z.string().trim().min(1).max(40), url: z.url(), key: z.string().trim().optional(), allowLocal: z.boolean().optional() }), async ({ name, url, key, allowLocal }) => {
      const added = await askedFirst(() => models.addCustom(name, url, key || undefined, allowLocal === true));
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
      z.object({ kind: z.literal("http"), name: z.string().trim().min(1).max(40), url: z.url(), token: z.string().trim().optional(), allowLocal: z.boolean().optional() }),
      z.object({ kind: z.literal("command"), name: z.string().trim().min(1).max(40), command: z.string().trim().min(1), args: z.array(z.string()), env: Env.optional() }),
    ]), (input) => {
      if (input.kind === "http") return askedFirst(() => connectors.add({ kind: input.kind, name: input.name, url: input.url, ...(input.token ? { token: input.token } : {}), ...(input.allowLocal ? { allowLocal: true } : {}) }));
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
    deployPlan: method(z.object({ folder: z.string() }), async ({ folder }) => {
      const project = await openFolder(known(folder));
      if (project.path !== folder) throw new Error("Open this folder again before reviewing its files.");
      const { paths, left } = await deployFiles(folder);
      return { folder, paths, left };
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

    previewRule: method(z.object({ action: z.enum(ACTIONS), target: z.string().min(1).max(500) }), ({ action, target }) => decide(app.rules(), action, target)),
    shellMode: method(none, () => ({ mode: store.setting<string>("shellMode","standard"), isolation: supportsIsolation() })),
    setShellMode: method(z.object({ mode: z.enum(["standard","readonly","blocked"]) }), ({mode}) => {
      if (mode === "readonly" && !supportsIsolation()) throw new Error("Isolation unavailable.");
      store.saveSetting("shellMode", mode);
      store.log("rules","Changed shell access",mode);
      changed("rules");
    }),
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
