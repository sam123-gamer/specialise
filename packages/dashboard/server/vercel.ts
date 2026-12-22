import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { commandEnvironment, isSensitive, Workspace } from "@specialise/engine";
import { plainShapeErrors, sendLimited } from "./rate-limit.ts";
import { z } from "zod";
import type { Deployment, VercelProject } from "../shared/types.ts";

const MAX_FILES = 5000;
const MAX_BYTES = 100 * 1024 * 1024;
const UPLOADS = 8;

const DeploymentShape = z.object({
  uid: z.string().optional(), id: z.string().optional(), name: z.string(), projectId: z.string().nullish(), url: z.string().nullish(),
  state: z.string().nullish(), readyState: z.string().nullish(), target: z.string().nullish(),
  created: z.number().nullish(), createdAt: z.number().nullish(), isRollbackCandidate: z.boolean().nullish(), errorMessage: z.string().nullish(),
});
const ProjectShape = z.object({
  id: z.string(), name: z.string(), framework: z.string().nullish(), updatedAt: z.number().nullish(),
  targets: z.object({ production: z.object({ url: z.string().nullish(), alias: z.array(z.string()).nullish() }).nullish() }).nullish().catch(null),
});
const DomainShape = z.object({
  name: z.string(), verified: z.boolean().nullish(),
  verification: z.array(z.object({ type: z.string(), domain: z.string(), value: z.string() })).nullish(),
});
const ConfigShape = z.object({
  misconfigured: z.boolean(),
  recommendedCNAME: z.array(z.object({ rank: z.number(), value: z.string() })).nullish(),
  recommendedIPv4: z.array(z.object({ rank: z.number(), value: z.array(z.string()) })).nullish(),
});
const EnvShape = z.object({ id: z.string(), key: z.string(), type: z.string(), target: z.union([z.string(), z.array(z.string())]).nullish() });

export type ProjectDomain = z.infer<typeof DomainShape>;

function toDeployment(value: unknown): Deployment {
  const d = DeploymentShape.parse(value);
  return {
    id: d.uid ?? d.id ?? "", name: d.name, projectId: d.projectId ?? null, url: d.url ? `https://${d.url}` : null,
    state: d.readyState ?? d.state ?? "UNKNOWN", production: d.target === "production",
    createdAt: d.createdAt ?? d.created ?? 0, canRollBack: d.isRollbackCandidate ?? false,
    ...(d.errorMessage ? { problem: d.errorMessage } : {}),
  };
}

/** What would be uploaded: what Git tracks or would track, without anything that looks like a secret. */
export async function deployFiles(folder: string): Promise<{ paths: string[]; left: string[] }> {
  let listed: string[];
  try {
    const { stdout } = await promisify(execFile)(
      "git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: folder, maxBuffer: 50_000_000, env: commandEnvironment() },
    );
    listed = [...new Set(stdout.split("\0").filter(Boolean))];
  } catch {
    const workspace = new Workspace(folder);
    listed = (await workspace.files(await workspace.locate("."), AbortSignal.timeout(30_000))).paths;
  }
  const paths: string[] = [];
  const left: string[] = [];
  for (const path of listed) {
    // Dot folders (.aws, .ssh, .git, .vercel...) never go up, except .well-known.
    if (/(^|\/)node_modules\//.test(path) || path.split("/").slice(0, -1).some((part) => part.startsWith(".") && part !== ".well-known")) continue;
    if (isSensitive(path)) {
      left.push(path);
      continue;
    }
    // Links could point at files outside the project, and deleted files are still listed until committed.
    const info = await lstat(join(folder, path)).catch(() => null);
    if (info?.isFile()) paths.push(path);
  }
  return { paths, left };
}

export const projectName = (folder: string): string =>
  basename(folder).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "").slice(0, 100) || "project";

export class Vercel {
  readonly #token: string;
  readonly #team: string | null;
  readonly #base: string;

  constructor(token: string, team: string | null, base = "https://api.vercel.com") {
    this.#token = token;
    this.#team = team;
    this.#base = base;
  }

  async #call(method: string, path: string, options: { json?: unknown; raw?: Buffer; headers?: Record<string, string>; team?: boolean } = {}): Promise<unknown> {
    const url = new URL(path, this.#base);
    if (this.#team && options.team !== false) url.searchParams.set("teamId", this.#team);
    const body = options.raw ? new Uint8Array(options.raw) : options.json === undefined ? undefined : JSON.stringify(options.json);
    const response = await sendLimited("Vercel", () => fetch(url, {
      method, redirect: "error", signal: AbortSignal.timeout(60_000),
      headers: {
        authorization: `Bearer ${this.#token}`,
        ...(options.json === undefined ? {} : { "content-type": "application/json" }),
        ...options.headers,
      },
      ...(body === undefined ? {} : { body }),
    }).catch((cause: unknown) => {
      throw new Error("Couldn't reach Vercel. Check your connection.", { cause });
    }));
    const text = await response.text().catch((cause: unknown) => {
      throw new Error("Couldn't reach Vercel. Check your connection.", { cause });
    });
    let parsed: unknown = null;
    try {
      parsed = text === "" ? null : JSON.parse(text);
    } catch {
      if (response.ok) throw new Error("Vercel sent an answer in an unknown format.");
    }
    if (response.ok) return parsed;
    if (response.status === 401) throw new Error("Vercel didn't accept that token.");
    const { error } = z.object({ error: z.object({ message: z.string().optional(), invalidToken: z.boolean().optional() }).optional() }).catch({}).parse(parsed ?? {});
    if (error?.invalidToken) throw new Error("Vercel didn't accept that token.");
    const said = error?.message?.trim();
    const hint = response.status === 404 ? "Vercel couldn't find what was asked for. Check the project name and that the token's team is the right one."
      : response.status === 403 ? "That token isn't allowed to do this. Create one with access to the team and project."
      : null;
    // Short one-word answers say nothing, so the plain explanation leads.
    if (hint === null) throw new Error(`Vercel: ${said ?? `It answered ${response.status}.`}`);
    throw new Error(said && said.length > 12 ? `${hint} Vercel said: ${said}` : hint);
  }

  async user(): Promise<string> {
    const { user } = z.object({ user: z.object({ username: z.string().nullish(), name: z.string().nullish() }) }).parse(await this.#call("GET", "/v2/user", { team: false }));
    return user.username ?? user.name ?? "your account";
  }

  async #pages(path: string, field: "projects" | "teams") {
    const items: unknown[] = [];
    const seen = new Set<number>();
    let cursor = "";
    for (;;) {
      const answer = await this.#call("GET", path + cursor, { team: field === "projects" });
      if (Array.isArray(answer)) return items.concat(answer);
      const data = z.object({
        projects: z.array(z.unknown()).optional(), teams: z.array(z.unknown()).optional(),
        pagination: z.object({ next: z.number().nullish() }).nullish(),
      }).safeParse(answer).data;
      const rows = data?.[field];
      if (!rows) throw new Error("Vercel sent an answer in an unknown format.");
      items.push(...rows);
      const next = data?.pagination?.next;
      if (next == null) return items;
      if (seen.has(next)) throw new Error("Vercel returned a repeated page.");
      seen.add(next);
      cursor = "&until=" + next;
    }
  }

  async teams(): Promise<{ id: string; name: string }[]> {
    const teams = z.array(z.object({ id: z.string(), name: z.string().nullish(), slug: z.string() })).parse(await this.#pages("/v2/teams?limit=50", "teams"));
    return teams.map(({ id, name, slug }) => ({ id, name: name ?? slug }));
  }

  async projects(): Promise<VercelProject[]> {
    const list = await this.#pages("/v10/projects?limit=100", "projects");
    return list.map((item) => {
      const parsed = ProjectShape.safeParse(item);
      if (!parsed.success) throw new Error("Vercel sent an answer in an unknown format.");
      const { id, name, framework, updatedAt, targets } = parsed.data;
      const live = targets?.production?.alias?.[0] ?? targets?.production?.url ?? null;
      return { id, name, framework: framework ?? null, updatedAt: updatedAt ?? 0, live: live && `https://${live}` };
    });
  }

  async deployments(projectId?: string): Promise<Deployment[]> {
    const query = projectId ? `&projectId=${encodeURIComponent(projectId)}` : "";
    const { deployments } = z.object({ deployments: z.array(z.unknown()) }).parse(await this.#call("GET", `/v7/deployments?limit=30${query}`));
    return deployments.map(toDeployment);
  }

  async deployment(id: string): Promise<Deployment> {
    return toDeployment(await this.#call("GET", `/v13/deployments/${encodeURIComponent(id)}`));
  }

  async logs(id: string): Promise<string[]> {
    const events = z.array(z.object({
      text: z.string().nullish(), payload: z.object({ text: z.string().nullish() }).nullish(),
    })).nullable().parse(await this.#call("GET", `/v3/deployments/${encodeURIComponent(id)}/events?builds=1&limit=1000&direction=forward`));
    return (events ?? []).map(({ text, payload }) => text ?? payload?.text ?? "").filter((line) => line !== "");
  }

  /** Uploads the folder and starts a deployment. Vercel builds it afterwards. */
  async deploy({ folder, project, production, onStep }: {
    folder: string; project: string; production: boolean; onStep?(text: string): void;
  }): Promise<Deployment & { left: string[] }> {
    const { paths, left } = await deployFiles(folder);
    if (paths.length === 0) throw new Error("There are no files to deploy in this folder.");
    if (paths.length > MAX_FILES) throw new Error(`This folder has ${paths.length} files. The limit is ${MAX_FILES}. Add what isn't needed to .gitignore.`);
    const files: { file: string; sha: string; size: number }[] = [];
    const queue = [...paths];
    let total = 0;
    await Promise.all(Array.from({ length: UPLOADS }, async () => {
      for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
        const data = await readFile(join(folder, path));
        total += data.length;
        if (total > MAX_BYTES) {
          queue.length = 0;
          throw new Error("This folder is over 100 MB. Add large files to .gitignore.");
        }
        const sha = createHash("sha1").update(data).digest("hex");
        await this.#call("POST", "/v2/files", { raw: data, headers: { "content-type": "application/octet-stream", "x-vercel-digest": sha } });
        files.push({ file: path, sha, size: data.length });
        onStep?.(`Uploaded ${files.length} of ${paths.length} files`);
      }
    }));
    files.sort((a, b) => (a.file < b.file ? -1 : 1));
    // Vercel uses the project with this name, or creates it.
    const started = await this.#call("POST", "/v13/deployments?skipAutoDetectionConfirmation=1", {
      json: { name: project, files, ...(production ? { target: "production" } : {}), meta: { from: "specialise" } },
    });
    return { ...toDeployment(started), left };
  }

  async promote(projectId: string, deploymentId: string): Promise<void> {
    await this.#call("POST", `/v10/projects/${encodeURIComponent(projectId)}/promote/${encodeURIComponent(deploymentId)}`, { json: {} });
  }

  async rollBack(projectId: string, deploymentId: string): Promise<void> {
    await this.#call("POST", `/v1/projects/${encodeURIComponent(projectId)}/rollback/${encodeURIComponent(deploymentId)}`, { json: {} });
  }

  async domains(project: string): Promise<ProjectDomain[]> {
    const { domains } = z.object({ domains: z.array(DomainShape) }).parse(await this.#call("GET", `/v9/projects/${encodeURIComponent(project)}/domains?limit=100`));
    return domains;
  }

  async addDomain(project: string, name: string): Promise<ProjectDomain> {
    const already = (await this.domains(project)).find((domain) => domain.name === name);
    return already ?? DomainShape.parse(await this.#call("POST", `/v10/projects/${encodeURIComponent(project)}/domains`, { json: { name } }));
  }

  async domainConfig(name: string): Promise<z.infer<typeof ConfigShape>> {
    return ConfigShape.parse(await this.#call("GET", `/v6/domains/${encodeURIComponent(name)}/config`));
  }

  async verifyDomain(project: string, name: string): Promise<ProjectDomain> {
    return DomainShape.parse(await this.#call("POST", `/v9/projects/${encodeURIComponent(project)}/domains/${encodeURIComponent(name)}/verify`));
  }

  /** Names and places only. The values stay at Vercel. */
  async variables(project: string): Promise<{ id: string; key: string; targets: string[] }[]> {
    const answer = await this.#call("GET", `/v10/projects/${encodeURIComponent(project)}/env`);
    const { envs } = z.object({ envs: z.array(EnvShape) }).parse(answer);
    return envs.map(({ id, key, target }) => ({ id, key, targets: typeof target === "string" ? [target] : target ?? [] }));
  }

  async setVariable(project: string, key: string, value: string, targets: string[]): Promise<void> {
    await this.#call("POST", `/v10/projects/${encodeURIComponent(project)}/env?upsert=true`, { json: { key, value, type: "encrypted", target: targets } });
  }

  async removeVariable(project: string, id: string): Promise<void> {
    await this.#call("DELETE", `/v9/projects/${encodeURIComponent(project)}/env/${encodeURIComponent(id)}`);
  }
}

plainShapeErrors("Vercel", Vercel);
