import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";
import { z } from "zod";
import { onPath } from "../hosts/kit.ts";
import type { Services } from "../services.ts";
import { exec, type Ran } from "./exec.ts";
import { inside, stageOutput, stageSource, type Stage } from "./stage.ts";
import { deployFiles } from "../vercel.ts";

/** The version verified to work, fetched when wrangler isn't installed. */
export const WRANGLER = "wrangler@4.176.2";
const DEPLOY_MS = 15 * 60_000;

export interface Job {
  folder: string;
  name: string;
  production: boolean;
  /** The built files, relative to the project. */
  output: string;
  /** A token the person pasted, for CLIs that accept one. */
  token?: string | undefined;
  signal: AbortSignal;
  log(line: string): void;
  services: Services;
}

export interface Runner {
  name: string;
  /** How it signs in and who pays, in words for the page. */
  signIn: string;
  pays: string;
  preview: boolean;
  /** The command it needs, or nothing when it uses the provider's API. */
  cli?: { command: string; install: string; tokenEnv?: string };
  deploy(job: Job): Promise<{ url: string | null }>;
}

export const wrangler = (): { command: string; before: string[] } =>
  onPath("wrangler") ? { command: "wrangler", before: [] } : { command: "npx", before: ["--yes", WRANGLER] };

async function tool(job: Job, command: string, args: string[], cwd: string, env: Record<string, string> = {}, quiet = false): Promise<Ran> {
  job.log(`$ ${[command, ...args].join(" ").replaceAll(cwd, ".")}`);
  return exec(command, args, { cwd, env, signal: job.signal, timeoutMs: DEPLOY_MS, ...(quiet ? {} : { line: job.log }) });
}

/** The last lines a tool printed, which is where it says what went wrong. */
const said = (ran: Ran): string => ran.output.trim().split("\n").map((one) => one.trim()).filter(Boolean).slice(-4).join(" ").slice(0, 600);
function check(ran: Ran, who: string): Ran {
  if (ran.code !== 0) throw new Error(`${who} didn't deploy. ${said(ran) || `It ended with code ${ran.code}.`}`);
  return ran;
}
const lastUrl = (output: string, pattern: RegExp): string | null => [...output.matchAll(pattern)].at(-1)?.[0].replace(/[).,]+$/, "") ?? null;

async function withStage<T>(job: Job, stage: Promise<Stage>, work: (stage: Stage) => Promise<T>): Promise<T> {
  const made = await stage;
  try {
    if (made.left.length) job.log(`Left out ${made.left.length} file(s) that look like secrets: ${made.left.slice(0, 5).join(", ")}`);
    return await work(made);
  } finally {
    await made.remove();
  }
}
/** An empty folder to run a host's tool in, so it can't pick up settings (and build commands) from the project. */
async function apart<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "specialise-run-"));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const built = async (job: Job) => stageOutput(await inside(job.folder, job.output));
const tokenEnv = (job: Job, name: string): Record<string, string> => (job.token ? { [name]: job.token } : {});

const cloudflare: Runner = {
  name: "Cloudflare",
  signIn: "Wrangler's own browser sign-in (wrangler login).",
  pays: "Your Cloudflare account. Static files are free on Workers; usage past the free plan is billed by Cloudflare.",
  preview: false,
  deploy: (job) => withStage(job, built(job), (stage) => apart(async (cwd) => {
    const { command, before } = wrangler();
    const date = new Date().toISOString().slice(0, 10);
    // Our own settings, with no build command. Naming them stops wrangler looking for others.
    const config = join(cwd, "wrangler.json");
    await writeFile(config, JSON.stringify({ name: job.name, compatibility_date: date }));
    const ran = check(await tool(job, command, [...before, "deploy", "--name", job.name, "--assets", stage.dir, "--compatibility-date", date, "--config", config], cwd), "Cloudflare");
    return { url: lastUrl(ran.output, /https:\/\/[a-z0-9.-]+\.workers\.dev[^\s]*/gi) };
  })),
};

const vercel: Runner = {
  name: "Vercel",
  signIn: "A token you create on Vercel's website.",
  pays: "Your Vercel account, on your plan.",
  preview: true,
  async deploy(job) {
    job.log("Uploading the source. Vercel builds it on its own servers.");
    const { deployment, left, logs } = await job.services.deploy({ folder: job.folder, project: job.name, production: job.production, wait: job.signal, onStep: job.log });
    if (left.length) job.log(`Left out ${left.length} file(s) that look like secrets.`);
    for (const line of logs.slice(-40)) job.log(line);
    if (deployment.state !== "READY") throw new Error(`Vercel's build ended as ${deployment.state.toLowerCase()}. ${deployment.problem ?? "Read the log above."}`);
    return { url: deployment.url };
  },
};

const NetlifyResult = z.object({ deploy_url: z.string().nullish(), url: z.string().nullish() });

const netlify: Runner = {
  name: "Netlify",
  signIn: "A personal access token, or netlify login.",
  pays: "Your Netlify account, on your plan.",
  preview: true,
  cli: { command: "netlify", install: "npm install -g netlify-cli", tokenEnv: "NETLIFY_AUTH_TOKEN" },
  deploy: (job) => withStage(job, built(job), (stage) => apart(async (cwd) => {
    const env = tokenEnv(job, "NETLIFY_AUTH_TOKEN");
    const args = ["deploy", "--dir", stage.dir, "--json", "--no-build", "--site", job.name, ...(job.production ? ["--prod"] : [])];
    let ran = await tool(job, "netlify", args, cwd, env, true);
    if (ran.code !== 0 && /not found|no project|no site/i.test(ran.output)) {
      job.log(`There's no site called ${job.name} yet. Creating it.`);
      check(await tool(job, "netlify", ["sites:create", "--name", job.name], cwd, env), "Netlify");
      ran = await tool(job, "netlify", args, cwd, env, true);
    }
    check(ran, "Netlify");
    let found: z.infer<typeof NetlifyResult>;
    try {
      found = NetlifyResult.parse(JSON.parse(ran.output.slice(ran.output.indexOf("{"), ran.output.lastIndexOf("}") + 1)));
    } catch {
      throw new Error("Netlify finished but its answer couldn't be read. Check the site in Netlify.");
    }
    return { url: (job.production ? found.url : found.deploy_url) ?? found.deploy_url ?? found.url ?? null };
  })),
};

const surge: Runner = {
  name: "Surge",
  signIn: "Surge's own login (surge login).",
  pays: "Free for surge.sh addresses; paid plans are billed by Surge.",
  preview: false,
  cli: { command: "surge", install: "npm install -g surge" },
  deploy: (job) => withStage(job, built(job), async (stage) => {
    const host = `${job.name}.surge.sh`;
    check(await tool(job, "surge", [stage.dir, host], stage.dir), "Surge");
    return { url: `https://${host}` };
  }),
};

/** Firebase runs predeploy and postdeploy hooks as shell commands. They stay behind. */
export function withoutHooks(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutHooks);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "predeploy" && key !== "postdeploy").map(([key, inner]) => [key, withoutHooks(inner)]));
}

const FirebaseConfig = z.object({ hosting: z.object({ public: z.string().optional(), source: z.string().optional() }) });

const firebase: Runner = {
  name: "Firebase Hosting",
  signIn: "The Firebase CLI's Google sign-in (firebase login).",
  pays: "Your Firebase project's plan, billed by Google.",
  preview: false,
  cli: { command: "firebase", install: "npm install -g firebase-tools" },
  async deploy(job) {
    const config = await readFile(join(job.folder, "firebase.json"), "utf8").then((text) => FirebaseConfig.parse(JSON.parse(text))).catch(() => null);
    const out = config?.hosting.public;
    if (!out) throw new Error("This needs a firebase.json with one hosting.public folder, and a .firebaserc naming the project. Run `firebase init hosting` in the project.");
    if (isAbsolute(out) || normalize(out).startsWith("..")) throw new Error("hosting.public must be inside the project.");
    const from = await inside(job.folder, out);
    if (from === await inside(job.folder, ".")) throw new Error("hosting.public is the whole project. Point it at the folder of built files.");
    // Only the settings and the public folder, so nothing else in the project can go up.
    const root = await mkdtemp(join(tmpdir(), "specialise-deploy-"));
    try {
      await withStage(job, stageOutput(from, { dir: root, under: out }), async (stage) => job.log(`Uploading ${stage.files} files.`));
      await copyFile(join(job.folder, ".firebaserc"), join(root, ".firebaserc")).catch(() => {});
      await writeFile(join(root, "firebase.json"), JSON.stringify(withoutHooks(JSON.parse(await readFile(join(job.folder, "firebase.json"), "utf8")))));
      const ran = check(await tool(job, "firebase", ["deploy", "--only", "hosting"], root), "Firebase");
      return { url: lastUrl(ran.output, /https:\/\/[a-z0-9.-]+\.web\.app[^\s]*/gi) };
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
};

const fly: Runner = {
  name: "Fly.io",
  signIn: "The fly CLI's own sign-in (fly auth login).",
  pays: "Your Fly.io organisation, billed by use.",
  preview: false,
  cli: { command: "fly", install: "brew install flyctl", tokenEnv: "FLY_API_TOKEN" },
  async deploy(job) {
    await readFile(join(job.folder, "fly.toml")).catch(() => { throw new Error("This needs a fly.toml. Run `fly launch --no-deploy` in the project first."); });
    return withStage(job, stageSource(job.folder), async (stage) => {
      const ran = check(await tool(job, "fly", ["deploy"], stage.dir, tokenEnv(job, "FLY_API_TOKEN")), "Fly.io");
      return { url: lastUrl(ran.output, /https:\/\/[a-z0-9.-]+\.fly\.dev[^\s]*/gi) };
    });
  },
};

const railway: Runner = {
  name: "Railway",
  signIn: "An account token, or railway login.",
  pays: "Your Railway plan, billed by use.",
  preview: false,
  cli: { command: "railway", install: "npm install -g @railway/cli", tokenEnv: "RAILWAY_API_TOKEN" },
  async deploy(job) {
    // Railway remembers its project link by folder, so it has to run in place. It follows .gitignore.
    const { left } = await deployFiles(job.folder);
    if (left.length) throw new Error(`These look like secrets and could be uploaded: ${left.slice(0, 5).join(", ")}. Add them to .gitignore, then deploy again.`);
    const ran = check(await tool(job, "railway", ["up", "--ci"], job.folder, tokenEnv(job, "RAILWAY_API_TOKEN")), "Railway");
    return { url: lastUrl(ran.output, /https:\/\/[a-z0-9.-]+\.up\.railway\.app[^\s]*/gi) };
  },
};

export const RUNNERS: Record<string, Runner> = { cloudflare, vercel, netlify, surge, firebase, fly, railway };
