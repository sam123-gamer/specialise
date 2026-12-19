import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { promisify } from "node:util";
import { Workspace } from "@specialise/engine";

const run = promisify(execFile);
const MAX_VIEW = 500_000;

export async function openFolder(path: string): Promise<{ path: string; name: string }> {
  const full = resolve(path.trim().replace(/^~(?=\/|$)/, homedir()));
  const info = await stat(full).catch(() => null);
  if (!info?.isDirectory()) throw new Error(`There's no folder at ${path}.`);
  const { root } = new Workspace(full);
  if (root === "/" || root === homedir()) throw new Error("Choose a project folder, not your whole home folder or disk.");
  return { path: root, name: basename(root) };
}

/** Shows the Mac's own folder picker. Returns null if the user closes it. */
export async function chooseFolder(): Promise<string | null> {
  if (process.platform !== "darwin") throw new Error("Type the folder's path instead.");
  try {
    const { stdout } = await run("/usr/bin/osascript", [
      "-e", "activate", "-e", 'POSIX path of (choose folder with prompt "Choose a project folder")',
    ], { timeout: 5 * 60_000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export async function listFiles(folder: string): Promise<{ paths: string[]; truncated: boolean }> {
  const workspace = new Workspace(folder);
  return workspace.files(await workspace.locate("."), AbortSignal.timeout(20_000));
}

export async function viewFile(folder: string, path: string): Promise<{ text: string | null; note?: string }> {
  const { absolute, shown } = await new Workspace(folder).locate(path);
  const info = await stat(absolute).catch(() => null);
  if (!info?.isFile()) return { text: null, note: `${shown} doesn't exist any more.` };
  if (info.size > MAX_VIEW) return { text: null, note: "This file is too big to show here." };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(await readFile(absolute)) };
  } catch {
    return { text: null, note: "This isn't a text file." };
  }
}

export interface Change { path: string; state: "new" | "changed" | "deleted"; diff: string }

/** What's different from the last commit. A project can set Git up to run programs, so those settings are turned off. */
export async function gitChanges(folder: string): Promise<{ branch: string | null; changes: Change[] }> {
  const git = async (...args: string[]) =>
    (await run("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: folder, maxBuffer: 20_000_000, timeout: 20_000 })).stdout;
  let status: string;
  try {
    status = await git("status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", ".");
  } catch {
    return { branch: null, changes: [] };
  }
  const prefix = (await git("rev-parse", "--show-prefix")).trim();
  const branch = (await git("branch", "--show-current")).trim() || "no branch";
  const rows = status.split("\0").filter(Boolean).slice(0, 300);
  const changes = await Promise.all(rows.map(async (row): Promise<Change> => {
    const code = row.slice(0, 2);
    const path = row.slice(3).startsWith(prefix) ? row.slice(3 + prefix.length) : row.slice(3);
    if (code === "??") {
      const { text, note } = await viewFile(folder, path).catch(() => ({ text: null, note: "Couldn't read this file." }));
      return { path, state: "new", diff: text === null ? note ?? "" : text.split("\n").map((line) => `+${line}`).join("\n") };
    }
    const diff = await git("diff", "HEAD", "--no-ext-diff", "--no-textconv", "--no-color", "--", path).catch(() => "");
    const start = diff.indexOf("\n@@");
    return { path, state: code.includes("D") ? "deleted" : code.includes("A") ? "new" : "changed", diff: start === -1 ? "" : diff.slice(start + 1) };
  }));
  return { branch, changes };
}
