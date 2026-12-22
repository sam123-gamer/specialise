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

/** Extensions that no secret-file pattern uses. Anything else in a wildcard could reach one. */
const PLAIN = new Set("ts tsx js jsx mjs cjs css scss html md mdx py rs go swift java kt rb c h cpp hpp cs php sql vue svelte".split(" "));

function expandBraces(glob: string, depth = 0): string[] | null {
  const found = /\{([^{}]*)\}/.exec(glob);
  if (!found) return /[{}]/.test(glob) ? null : [glob];
  const options = (found[1] ?? "").split(",");
  if (depth > 3 || options.length > 20) return null;
  const all = options.map((option) => expandBraces(glob.slice(0, found.index) + option + glob.slice(found.index + found[0].length), depth + 1));
  return all.some((one) => one === null) ? null : all.flatMap((one) => one ?? []);
}

/** True only when a file glob demonstrably can't match a file that often holds secrets. */
export function safeGlob(glob: string): boolean {
  // A list of globs, or a negation, is more than we can check.
  if (/[\s!\\]/.test(glob) || /,(?![^{}]*\})/.test(glob)) return false;
  const all = expandBraces(glob);
  return all !== null && all.every((one) => {
    if (isSensitive(one)) return false;
    const name = one.split("/").at(-1) ?? "";
    if (!/[*?[\]]/.test(name)) return name !== "";
    return PLAIN.has(/\.([A-Za-z0-9]+)$/.exec(name)?.[1] ?? "");
  });
}

/** Resolves several paths and keeps the order, dropping repeats. */
export async function resolveAll(folder: string, raws: readonly string[]): Promise<{ targets: string[]; ask: boolean }> {
  const all = await Promise.all(raws.map((raw) => resolvePath(folder, raw)));
  return { targets: [...new Set(all.map(({ shown }) => shown))], ask: all.some(({ ask }) => ask) };
}
