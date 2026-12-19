import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Located } from "./workspace.ts";

interface Change {
  file: Located;
  before: Buffer | null;
  /** Hash of what the engine last wrote. A different hash means someone edited it since. */
  after: string;
}

export const hash = (data: Buffer | null): string =>
  data === null ? "missing" : createHash("sha256").update(data).digest("hex");

export async function readIfPresent(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

/** Writes beside the target, then swaps it in, so a crash can't leave half a file. */
async function replaceFile(path: string, data: Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const mode = await stat(path).then((s) => s.mode, () => undefined);
  const temporary = join(dirname(path), `.specialise-${randomUUID()}`);
  try {
    await writeFile(temporary, data, { flag: "wx" });
    if (mode !== undefined) await chmod(temporary, mode);
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * Remembers each file as it was before a run first changed it. Covers the
 * engine's own file tools, not files changed by shell commands.
 */
export class Checkpoints {
  readonly #runs = new Map<string, Map<string, Change>>();

  async write(runId: string, file: Located, expected: string, data: Buffer): Promise<void> {
    const current = await readIfPresent(file.absolute);
    if (hash(current) !== expected) {
      throw new Error(`${file.shown} changed since it was read. Read it again before editing.`);
    }
    await replaceFile(file.absolute, data);

    const run = this.#runs.get(runId) ?? new Map<string, Change>();
    this.#runs.set(runId, run);
    const earlier = run.get(file.absolute);
    // If someone else edited it between our writes, undo goes back to their version.
    const before = earlier?.after === expected ? earlier.before : current;
    run.set(file.absolute, { file, before, after: hash(data) });
  }

  /** Undoes the latest run that changed files. Files edited since are left alone. */
  async undoLast(): Promise<{ runId: string; restored: string[]; skipped: string[] } | null> {
    const runId = [...this.#runs.keys()].at(-1);
    const run = runId === undefined ? undefined : this.#runs.get(runId);
    if (runId === undefined || run === undefined) return null;

    const restored: string[] = [];
    const skipped: string[] = [];
    for (const [path, change] of run) {
      if (hash(await readIfPresent(path)) !== change.after) {
        skipped.push(change.file.shown);
        continue;
      }
      if (change.before === null) await rm(path);
      else await replaceFile(path, change.before);
      restored.push(change.file.shown);
    }
    this.#runs.delete(runId);
    return { runId, restored, skipped };
  }
}
