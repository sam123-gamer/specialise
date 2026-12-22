import { existsSync, lstatSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/** Links ~/.local/bin/spc to this source folder. Says what it did. */
export function linkSpc(home = homedir()): string[] {
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  const link = join(bin, "spc");
  const src = join(import.meta.dirname, "src", "spc.ts");
  // lstat also sees a link whose target has gone, which existsSync would miss.
  const taken = lstatSync(link, { throwIfNoEntry: false }) !== undefined;
  if (!taken) symlinkSync(src, link);
  if (!existsSync(link) || realpathSync(link) !== realpathSync(src)) throw new Error("Another spc is already installed at " + link);
  const said = [`${taken ? "Already linked" : "Linked"} ${link}. Keep this source folder in place.`];
  if (!process.env.PATH?.split(delimiter).includes(bin)) said.push('Add this to your shell profile: export PATH="$HOME/.local/bin:$PATH"');
  return said;
}

if (import.meta.main) for (const line of linkSpc()) console.log(line);
