import { realpathSync } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isSensitive } from "./permissions.ts";

const SKIPPED = new Set([".git", "node_modules", ".next", "dist", "build", "coverage"]);
const MAX_FILES = 20_000;

export interface Located {
  absolute: string;
  /** Relative to the workspace, with forward slashes. Used in rules and shown to the user. */
  shown: string;
}

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

export class Workspace {
  readonly root: string;

  constructor(root: string) {
    this.root = realpathSync(root);
  }

  /**
   * Resolves a path through every symbolic link and refuses anything that ends
   * up outside the workspace, including files that don't exist yet.
   */
  async locate(path: string): Promise<Located> {
    if (path.includes("\0")) throw new Error("That path isn't valid.");
    let existing = resolve(this.root, path);
    const missing: string[] = [];
    for (;;) {
      try {
        existing = await realpath(existing);
        break;
      } catch (error) {
        if (!hasCode(error, "ENOENT")) throw error;
        // A link to nowhere would otherwise be followed when the file is created.
        const dangling = await lstat(existing).then(() => true, () => false);
        if (dangling) throw new Error(`${path} is a broken symbolic link.`);
        missing.unshift(basename(existing));
        existing = dirname(existing);
      }
    }
    const absolute = join(existing, ...missing);
    const rel = relative(this.root, absolute);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error(`${path} is outside the project folder.`);
    }
    return { absolute, shown: rel.split(sep).join("/") || "." };
  }

  /** Lists files below a folder. Doesn't follow links or enter generated folders. */
  async files(from: Located, signal: AbortSignal): Promise<{ paths: string[]; truncated: boolean }> {
    const paths: string[] = [];
    const folders = [from.absolute];
    for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
      signal.throwIfAborted();
      const entries = await readdir(folder, { withFileTypes: true });
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const absolute = join(folder, entry.name);
        if (entry.isDirectory()) {
          if (!SKIPPED.has(entry.name)) folders.push(absolute);
        } else if (entry.isFile()) {
          const shown = relative(this.root, absolute).split(sep).join("/");
          if (isSensitive(shown)) continue;
          if (paths.length === MAX_FILES) return { paths, truncated: true };
          paths.push(shown);
        }
      }
    }
    return { paths: paths.sort(), truncated: false };
  }
}
