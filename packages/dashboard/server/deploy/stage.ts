import { copyFile, mkdir, mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { isSensitive } from "@specialise/engine";
import { deployFiles } from "../vercel.ts";

const MAX_FILES = 20_000;
const MAX_BYTES = 500 * 1024 * 1024;
/** Never uploaded. Dot files are skipped too, except `.well-known`. */
const SKIPPED = new Set(["node_modules"]);

/** Host settings files. Some name commands the host's tool runs, so none are copied next to built files. */
const HOST_CONFIG = /^(wrangler\.(toml|jsonc?)|netlify\.toml|vercel\.json)$/i;
/** Files that hold secrets, checked here as well as by the engine. Matters most when the whole project is the output. */
const SECRET_NAME = /^(secrets\..*|.*secret.*\.json|.*-adminsdk-.*\.json|env\..*|\.env.*|.*\.(pem|key|p12|sql|db)|.*\.sqlite.*|id_rsa.*|credentials.*\.json|\.npmrc|\.netrc)$/i;
const secretFile = (path: string): boolean => SECRET_NAME.test(path.slice(path.lastIndexOf("/") + 1)) || /(^|\/)config\/secrets\.yml$/i.test(path);

/** The real path of a folder inside the project. Refuses anything that leads outside it. */
export async function inside(folder: string, output: string): Promise<string> {
  const root = await realpath(folder);
  const path = await realpath(join(root, output)).catch(() => {
    throw new Error(`There's no "${output}" folder. Turn on the build, or change the output folder.`);
  });
  const from = relative(root, path);
  if (from === ".." || from.startsWith(`..${sep}`)) throw new Error("The output folder must be inside the project.");
  if (!(await stat(path)).isDirectory()) throw new Error(`"${output}" isn't a folder.`);
  return path;
}

export interface Stage { dir: string; left: string[]; files: number; remove(): Promise<void> }

async function empty(): Promise<Pick<Stage, "dir" | "remove">> {
  const dir = await mkdtemp(join(tmpdir(), "specialise-deploy-"));
  return { dir, remove: () => rm(dir, { recursive: true, force: true }) };
}

/** Copies a folder of built files somewhere private, leaving out secrets and links, so a CLI can only upload that. */
export async function stageOutput(from: string, into?: { dir: string; under: string }): Promise<Stage> {
  const made = into ? { dir: join(into.dir, into.under), remove: async () => {} } : await empty();
  const left: string[] = [];
  let files = 0;
  let bytes = 0;
  const walk = async (at: string): Promise<void> => {
    for (const entry of await readdir(join(from, at), { withFileTypes: true })) {
      const path = at ? `${at}/${entry.name}` : entry.name;
      if (SKIPPED.has(entry.name)) continue;
      if (isSensitive(path) || (!entry.isDirectory() && secretFile(path))) { left.push(path); continue; }
      if (HOST_CONFIG.test(entry.name)) continue;
      if (entry.name.startsWith(".") && entry.name !== ".well-known") continue;
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        files += 1;
        bytes += (await stat(join(from, path))).size;
        if (files > MAX_FILES || bytes > MAX_BYTES) throw new Error("This folder is too big to deploy. Check that the output folder is the built site.");
        await mkdir(dirname(join(made.dir, path)), { recursive: true });
        await copyFile(join(from, path), join(made.dir, path));
      }
    }
  };
  try {
    await mkdir(made.dir, { recursive: true });
    await walk("");
    if (files === 0) throw new Error("There are no files to deploy in the output folder.");
  } catch (error) {
    await made.remove();
    throw error;
  }
  return { ...made, left, files };
}

/** Copies the project's source (what Git would track, without secrets), for tools that upload the whole project. */
export async function stageSource(folder: string): Promise<Stage> {
  const { paths, left } = await deployFiles(folder);
  const made = await empty();
  try {
    for (const path of paths) {
      await mkdir(dirname(join(made.dir, path)), { recursive: true });
      await copyFile(join(folder, path), join(made.dir, path));
    }
  } catch (error) {
    await made.remove();
    throw error;
  }
  return { ...made, left, files: paths.length };
}
