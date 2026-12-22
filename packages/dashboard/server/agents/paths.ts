import { isAbsolute, resolve } from "node:path";
import { isSensitive, Workspace } from "@specialise/engine";

export interface Resolved {
  /** Relative to the project when inside it, otherwise the absolute path. This is what rules match. */
  shown: string;
  /** True when it must be asked about whatever the rules say: outside the project, unresolvable, or sensitive. */
  ask: boolean;
}

/** Follows symbolic links and `..` the way our own file tools do, so rules judge where a path really goes. */
export async function resolvePath(folder: string, raw: string): Promise<Resolved> {
  const lexical = isAbsolute(raw) ? resolve(raw) : resolve(folder, raw);
  try {
    const { shown } = await new Workspace(folder).locate(raw === "" ? "." : raw);
    return { shown, ask: isSensitive(shown) };
  } catch {
    return { shown: lexical, ask: true };
  }
}

/** Resolves several paths and keeps the order, dropping repeats. */
export async function resolveAll(folder: string, raws: readonly string[]): Promise<{ targets: string[]; ask: boolean }> {
  const all = await Promise.all(raws.map((raw) => resolvePath(folder, raw)));
  return { targets: [...new Set(all.map(({ shown }) => shown))], ask: all.some(({ ask }) => ask) };
}
