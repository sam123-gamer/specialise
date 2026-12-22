import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { DeployCommand, Detected } from "../../shared/deploy.ts";

const Manifest = z.object({
  scripts: z.record(z.string(), z.string()).optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
});

const exists = (path: string) => stat(path).then(() => true, () => false);

/** A guess at how to build a folder, from package.json and index.html. The person can change every part. */
export async function detect(folder: string): Promise<Detected> {
  const text = await readFile(join(folder, "package.json"), "utf8").catch(() => null);
  let manifest: z.infer<typeof Manifest> | null = null;
  let note: string | undefined;
  if (text !== null) {
    try {
      manifest = Manifest.parse(JSON.parse(text));
    } catch {
      note = "package.json couldn't be read, so this is treated as plain files.";
    }
  }
  const scripts = Object.keys(manifest?.scripts ?? {});
  const uses = { ...manifest?.dependencies, ...manifest?.devDependencies };
  const runner = (await exists(join(folder, "pnpm-lock.yaml"))) ? "pnpm"
    : (await exists(join(folder, "yarn.lock"))) ? "yarn"
    : (await exists(join(folder, "bun.lock"))) || (await exists(join(folder, "bun.lockb"))) ? "bun" : "npm";
  const build = scripts.includes("build") ? `${runner} run build` : "";
  const found = (framework: string, output: string, extra?: string): Detected =>
    ({ framework, scripts, build, output, ...(extra ?? note ? { note: extra ?? note } : {}) });
  if ("next" in uses) return found("Next.js", "out", "Uploading a folder needs a static export (output: \"export\" in next.config). Vercel builds Next.js itself and needs no export.");
  if ("astro" in uses) return found("Astro", "dist");
  if ("vite" in uses) return found("Vite", "dist");
  if (build) return found("Node project", "dist");
  if (await exists(join(folder, "index.html"))) return found("Static site", ".");
  return found(manifest ? "Node project" : "Folder", ".", note ?? "There's no index.html here. Check the output folder before deploying.");
}

/** Only a package script, run by a known package manager. Anything else is for the Terminal. */
export const BUILD = /^(npm|pnpm|yarn|bun) run ([\w:.-]+)$/;

/** Every command a build would run: the one chosen, the script behind it, and the pre and post scripts the manager adds. */
export async function buildCommands(folder: string, build: string): Promise<DeployCommand[]> {
  const [, , script = ""] = BUILD.exec(build) ?? [];
  if (!script) return [{ text: build, source: "the build command above" }];
  const text = await readFile(join(folder, "package.json"), "utf8").catch(() => "{}");
  let scripts: Record<string, string> = {};
  try { scripts = Manifest.parse(JSON.parse(text)).scripts ?? {}; } catch { /* detect() already says it can't be read */ }
  const commands: DeployCommand[] = [{ text: build, source: "the build command above" }];
  for (const name of [`pre${script}`, script, `post${script}`]) {
    const body = scripts[name];
    if (body !== undefined) commands.push({ text: `${name}: ${body}`, source: `package.json, scripts.${name}` });
  }
  return commands;
}
