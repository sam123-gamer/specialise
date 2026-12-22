import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";

/**
 * Apps opened from the Finder or the Dock get a bare PATH, so agents couldn't find git, node,
 * claude or the other command line tools. Like Terminal, ask the user's login shell for its settings.
 */
export async function shellEnvironment(base: NodeJS.ProcessEnv): Promise<Record<string, string>> {
  const fallback = withCommonFolders(clean(base));
  const shell = await trustedShell(base.SHELL);
  const marker = randomBytes(8).toString("hex");
  const output = await new Promise<string | null>((resolve) => {
    execFile(
      shell, ["-l", "-i", "-c", `printf '%s' '${marker}'; command env -0; printf '%s' '${marker}'`],
      { env: { ...fallback, DISABLE_AUTO_UPDATE: "true" }, timeout: 5000, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" },
      (error, stdout) => resolve(error === null ? stdout : null),
    );
  });
  const found = output === null ? null : parseEnv(output, marker);
  return found === null ? fallback : withCommonFolders(clean({ ...base, ...found }));
}

/** Reads `env -0` output between two markers, ignoring whatever the shell's startup files print. */
export function parseEnv(output: string, marker: string): Record<string, string> | null {
  const start = output.indexOf(marker);
  const end = output.lastIndexOf(marker);
  if (start === -1 || end <= start) return null;
  const env: Record<string, string> = {};
  for (const entry of output.slice(start + marker.length, end).split("\0")) {
    const at = entry.indexOf("=");
    if (at > 0) env[entry.slice(0, at)] = entry.slice(at + 1);
  }
  return typeof env.PATH === "string" && env.PATH !== "" ? env : null;
}

/** Leaves out settings that would change how Electron or the shell itself behaves. */
function clean(env: NodeJS.ProcessEnv): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || name.startsWith("ELECTRON_") || name === "NODE_OPTIONS" || name === "_" || name === "SHLVL" || name === "PWD" || name === "OLDPWD") continue;
    kept[name] = value;
  }
  return kept;
}

const COMMON = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];

function withCommonFolders(env: Record<string, string>): Record<string, string> {
  const folders = (env.PATH ?? "").split(":").filter(Boolean);
  if (env.HOME && !folders.includes(env.HOME + "/.local/bin")) folders.push(env.HOME + "/.local/bin");
  for (const folder of COMMON) if (!folders.includes(folder)) folders.push(folder);
  return { ...env, PATH: folders.join(":") };
}

/** Only a shell listed in /etc/shells is run; anything else falls back to the system's zsh. */
async function trustedShell(shell: string | undefined): Promise<string> {
  if (shell === undefined || !shell.startsWith("/")) return "/bin/zsh";
  const listed = await readFile("/etc/shells", "utf8").catch(() => "");
  return listed.split("\n").map((line) => line.trim()).includes(shell) ? shell : "/bin/zsh";
}
