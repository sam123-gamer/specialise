import { readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { isSensitive } from "./permissions.ts";

const NAMES = ["AGENTS.md", "CLAUDE.md"];
const MAX_BYTES = 40_000;

/** The project's own notes for coding agents, if it has any that can be read. */
export function projectNotes(root: string): { name: string; text: string } | null {
  for (const name of NAMES) {
    try {
      const path = realpathSync(join(root, name));
      if (!path.startsWith(root + sep) || statSync(path).size > MAX_BYTES) continue;
      // A link such as AGENTS.md -> .env would send the secret to the model unasked.
      if (isSensitive(relative(root, path).split(sep).join("/"))) continue;
      const text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path)).trim();
      if (text !== "") return { name, text };
    } catch {
      // Missing, unreadable or not text. The agent works without it.
    }
  }
  return null;
}
