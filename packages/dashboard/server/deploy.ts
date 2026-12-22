import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import type { DeployCommands, DeployProvider, DeployRecord, DeployRun, DeploySession, Detected } from "../shared/deploy.ts";
import type { HostConnect } from "../shared/hosts.ts";
import type { App } from "./api.ts";
import { BUILD, buildCommands, detect } from "./deploy/detect.ts";
import { exec } from "./deploy/exec.ts";
import { RUNNERS, WRANGLER, wrangler, type Runner } from "./deploy/runners.ts";
import { hostsOf } from "./hosts.ts";
import { CATALOG } from "./hosts/catalog.ts";
import { onPath } from "./hosts/kit.ts";
import { openFolder } from "./projects.ts";
import { projectName } from "./vercel.ts";

const SESSION_MS = 60 * 60_000;
const BUILD_MS = 10 * 60_000;
const KEPT_LINES = 500;
const KEPT_RECORDS = 100;

interface Session {
  id: string;
  folder: string;
  made: number;
  detected: Detected;
  run: DeployRun | null;
  stop: AbortController | null;
}

const method = <S extends z.ZodType, R>(input: S, run: (input: z.infer<S>) => R | Promise<R>) => ({ input, run });
const Provider = z.enum(["cloudflare", "vercel", "netlify", "surge", "firebase", "fly", "railway"]);
const Name = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, "Use small letters, numbers and dashes, such as my-site");

/** Deploys still running, by app database, so closing the app can end them. */
const active = new WeakMap<object, Map<AbortController, Promise<unknown>>>();

/** Stops every running deploy and waits (briefly) for its processes to end. */
export async function stopDeploys(store: object, ms = 5000): Promise<void> {
  const running = [...(active.get(store) ?? [])];
  for (const [stop] of running) stop.abort();
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.all(running.map(([, ended]) => ended)), new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
  clearTimeout(timer);
}

const runnerOf = (id: string): Runner => {
  const found = RUNNERS[id];
  if (!found) throw new Error("That provider can't deploy from here.");
  return found;
};

export function deployMethods(app: App, now: () => number = Date.now) {
  const sessions = new Map<string, Session>();
  /** Folders with a deploy running, so two can't build over each other. */
  const busy = new Set<string>();

  const find = (id: string): Session => {
    for (const [key, one] of sessions) if (now() - one.made > SESSION_MS && !one.stop) sessions.delete(key);
    const found = sessions.get(id);
    if (!found) throw new Error("This deploy link has expired. Run `spc deploy` in the project again.");
    return found;
  };

  /** Whether wrangler's own sign-in works. It answers 0 either way, so its words are read. */
  const cloudflareSignedIn = async (): Promise<boolean> => {
    const { command, before } = wrangler();
    const ran = await exec(command, [...before, "whoami"], { cwd: process.cwd(), timeoutMs: 60_000 }).catch(() => null);
    return ran !== null && ran.code === 0 && !/not authenticated|not logged in/i.test(ran.output);
  };

  const providers = async (): Promise<DeployProvider[]> => {
    const listed = await hostsOf(app).list();
    const all = await Promise.all(Object.entries(RUNNERS).map(async ([id, runner]): Promise<DeployProvider> => {
      const host = listed.find((one) => one.id === id);
      const missing = runner.cli && onPath(runner.cli.command) === null ? runner.cli.install : undefined;
      // Cloudflare deploys with wrangler's sign-in, which a DNS token can't stand in for.
      const signedIn = id === "cloudflare" ? host?.via === "cli" || await cloudflareSignedIn() : Boolean(host?.connected);
      return {
        id, name: runner.name, ready: signedIn && !missing, signIn: runner.signIn, pays: runner.pays, preview: runner.preview,
        docs: CATALOG.find((one) => one.id === id)?.docs ?? "",
        ...(host?.account ? { account: host.account } : {}), ...(host?.problem && id !== "cloudflare" ? { problem: host.problem } : {}),
        ...(missing ? { install: missing } : {}),
      };
    }));
    return all.sort((a, b) => Number(b.ready) - Number(a.ready));
  };

  const view = async ({ id, folder, detected, run }: Session): Promise<DeploySession> =>
    ({ id, folder, name: projectName(folder).replace(/[._]+/g, "-").slice(0, 63).replace(/^-+|-+$/g, "") || "site", detected, providers: await providers(), run });

  /** What a build would run, and whether the person already approved exactly that for this project. */
  const commandsOf = async (session: Session, build: string): Promise<DeployCommands> => {
    const script = BUILD.exec(build)?.[2];
    if (script !== undefined && !session.detected.scripts.includes(script)) throw new Error(`package.json has no script called ${script}. Check the build command.`);
    const commands = await buildCommands(session.folder, build);
    const known = app.store.setting<Record<string, string[]>>("deploy-approved", {})[session.folder] ?? [];
    return { commands, approved: commands.every((one) => known.includes(one.text)) };
  };

  const history = (): DeployRecord[] => app.store.setting<DeployRecord[]>("deploy-history", []);

  const perform = async (session: Session, run: DeployRun, build: string | undefined, output: string, stop: AbortController) => {
    const runner = runnerOf(run.provider);
    const token = runner.cli?.tokenEnv && app.store.setting<string | false>(`host:${run.provider}`, false) === "token"
      ? await app.services.keys.get(`host-${run.provider}`) : undefined;
    const log = (text: string) => {
      const line = token ? text.replaceAll(token, "***") : text;
      run.lines.push(line);
      if (run.lines.length > KEPT_LINES) run.lines.shift();
      app.broadcast({ type: "deploy", session: session.id, line, state: "running" });
    };
    let problem: string | undefined;
    try {
      // Vercel builds on its own servers, so a build here would only be thrown away.
      if (build && run.provider !== "vercel") {
        const [, manager = "", script = ""] = BUILD.exec(build) ?? [];
        log(`$ ${build}`);
        // A typed command runs as typed, in a shell, after the person approved it.
        const [file, args] = script ? [manager, ["run", script]] : process.platform === "win32" ? ["cmd", ["/c", build]] : ["sh", ["-c", build]];
        const built = await exec(file, args, { cwd: session.folder, signal: stop.signal, timeoutMs: BUILD_MS, line: log });
        if (built.code !== 0) throw new Error(`The build failed with code ${built.code}. Read the log above, fix it, then deploy again.`);
      }
      const { url } = await runner.deploy({
        folder: session.folder, name: run.name, production: run.production, output, token, signal: stop.signal, log, services: app.services,
      });
      if (url) run.url = url;
      run.state = "done";
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
      if (token) problem = problem.replaceAll(token, "***");
      run.lines.push(problem);
      run.state = "failed";
    }
    busy.delete(session.folder);
    session.stop = null;
    const record: DeployRecord = {
      id: randomUUID(), provider: run.provider, providerName: runner.name, project: run.name, url: run.url ?? null,
      state: run.state === "done" ? "done" : "failed", production: run.production, time: new Date().toISOString(), folder: session.folder,
      ...(problem ? { problem } : {}),
    };
    app.store.saveSetting("deploy-history", [record, ...history()].slice(0, KEPT_RECORDS));
    app.store.log("deploy", `${record.state === "done" ? "Deployed" : "Couldn't deploy"} ${run.name} on ${runner.name}`, record.url ?? problem ?? "");
    app.broadcast({ type: "deploy", session: session.id, state: run.state, ...(problem ? { line: problem } : {}), ...(run.url ? { url: run.url } : {}) });
    app.broadcast({ type: "changed", what: "deploys" });
    app.broadcast({ type: "changed", what: "hosts" });
  };

  return {
    startDeploySession: method(z.object({ folder: z.string().min(1) }), async ({ folder }) => {
      const info = await stat(folder).catch(() => null);
      if (!info?.isDirectory()) throw new Error("That folder doesn't exist.");
      const project = await openFolder(resolve(folder));
      app.store.useProject(project);
      app.broadcast({ type: "changed", what: "projects" });
      const id = randomUUID();
      sessions.set(id, { id, folder: project.path, made: now(), detected: await detect(project.path), run: null, stop: null });
      return { id, path: `/deploy/${id}` };
    }),
    deploySession: method(z.object({ id: z.string() }), ({ id }) => view(find(id))),
    /** Checks, or starts, the sign-in a deploy needs. */
    deploySignIn: method(z.object({ provider: Provider, token: z.string().trim().optional() }), async ({ provider, token }): Promise<HostConnect | { state: "ready" }> => {
      const runner = runnerOf(provider);
      if (provider === "cloudflare") {
        if (await cloudflareSignedIn()) return { state: "ready" };
        const command = onPath("wrangler") ? "wrangler login" : `npx --yes ${WRANGLER} login`;
        return { state: "run-yourself", command, why: "Run this in Terminal. It opens Cloudflare in your browser to approve. This page notices when you're done." };
      }
      if (runner.cli && onPath(runner.cli.command) === null) return { state: "install", command: runner.cli.install, docs: CATALOG.find((one) => one.id === provider)?.docs ?? "" };
      const result = await hostsOf(app).connect(provider, token);
      return result.state === "connected" ? { state: "ready" } : result;
    }),
    /** The exact commands a build would run, for the person to read before approving. */
    deployCommands: method(z.object({ id: z.string(), build: z.string().trim().max(200) }), ({ id, build }) => commandsOf(find(id), build)),
    approveDeployCommands: method(z.object({ id: z.string(), build: z.string().trim().max(200) }), async ({ id, build }) => {
      const session = find(id);
      const { commands } = await commandsOf(session, build);
      const all = app.store.setting<Record<string, string[]>>("deploy-approved", {});
      app.store.saveSetting("deploy-approved", { ...all, [session.folder]: [...new Set([...(all[session.folder] ?? []), ...commands.map((one) => one.text)])] });
      return commandsOf(session, build);
    }),
    runDeploy: method(z.object({
      id: z.string(), provider: Provider, name: Name, production: z.boolean(),
      build: z.string().trim().max(200).optional(), output: z.string().trim().min(1).max(500).optional(),
    }), async ({ id, provider, name, production, build, output }) => {
      const session = find(id);
      const runner = runnerOf(provider);
      if (!production && !runner.preview) throw new Error(`${runner.name} has no separate preview here. Choose production.`);
      // Vercel builds on its own servers, so nothing from the repo runs here.
      if (build && provider !== "vercel" && !(await commandsOf(session, build)).approved) throw new Error("Read the commands this build will run, then approve them.");
      if (busy.has(session.folder)) throw new Error("A deploy of this folder is already running.");
      busy.add(session.folder);
      const stop = session.stop = new AbortController();
      const run: DeployRun = session.run = { provider, name, production, state: "running", lines: [] };
      const running = active.get(app.store) ?? new Map<AbortController, Promise<unknown>>();
      active.set(app.store, running);
      const ended = perform(session, run, build || undefined, output ?? session.detected.output, stop).catch((error: unknown) => {
        busy.delete(session.folder);
        session.stop = null;
        run.state = "failed";
        app.broadcast({ type: "deploy", session: id, state: "failed", line: error instanceof Error ? error.message : String(error) });
      }).finally(() => running.delete(stop));
      running.set(stop, ended);
      return { state: "running" as const };
    }),
    cancelDeploy: method(z.object({ id: z.string() }), ({ id }) => find(id).stop?.abort()),
    deployHistory: method(z.object({}), () => history()),
  };
}
