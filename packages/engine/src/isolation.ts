import { existsSync } from "node:fs";
import { homedir } from "node:os";

export type ShellMode = "standard" | "readonly" | "blocked";
export const supportsIsolation = () => process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");

// Parameter substitution keeps paths out of the policy syntax. A denied launch is never retried unrestricted.
const profile = [
  "(version 1)", "(allow default)",
  "(deny network* file-write* appleevent-send signal)",
  '(deny file-read-data (subpath "/Users") (subpath (param "HOME")))',
  '(allow file-read-data (subpath (param "PROJECT")))',
  '(allow file-write-data (literal "/dev/null"))',
  // The keychain answers over Mach, so blocking file reads alone doesn't protect it.
  '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc"))',
].join("\n");

export function shellLaunch(command: string, folder: string, mode: ShellMode) {
  if (mode === "blocked") throw new Error("Shell commands are disabled in Rules.");
  if (mode === "readonly") {
    if (!supportsIsolation()) throw new Error("The read-only shell requires macOS sandbox-exec.");
    return { executable: "/usr/bin/sandbox-exec", args: ["-D", "PROJECT="+folder, "-D", "HOME="+homedir(), "-p", profile, "/bin/sh", "-c", command] };
  }
  if (process.platform === "win32") return { executable: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", command] };
  return { executable: "/bin/sh", args: ["-c", command] };
}
