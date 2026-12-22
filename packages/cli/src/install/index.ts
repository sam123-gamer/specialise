/** `spc install` and `spc uninstall`: keeps the service running in the background. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { linkSpc } from "../../install.ts";
import { findService } from "../service.ts";

export const LABEL = "com.specialise.service";
const repo = join(import.meta.dirname, "..", "..", "..", "..");
const main = join(repo, "packages", "dashboard", "server", "main.ts");

export interface PlistOptions { node: string; main: string; logs: string; env: Record<string, string> }

const xml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const string = (text: string) => `<string>${xml(text)}</string>`;

export function plist({ node, main, logs, env }: PlistOptions): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${string(LABEL)}
  <key>ProgramArguments</key>
  <array>${[node, main, "--no-open"].map(string).join("")}</array>
  <key>EnvironmentVariables</key>
  <dict>${Object.entries({ ...env, SPECIALISE_SERVICE: "1" }).map(([name, value]) => `<key>${xml(name)}</key>${string(value)}`).join("")}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict><key>Crashed</key><true/></dict>
  <key>StandardOutPath</key>${string(join(logs, "service.log"))}
  <key>StandardErrorPath</key>${string(join(logs, "service.error.log"))}
</dict>
</plist>
`;
}

export function systemdUnit(node: string, main: string): string {
  return `[Unit]
Description=SPECIALISE service

[Service]
Environment=SPECIALISE_SERVICE=1
ExecStart="${node}" "${main}" --no-open
Restart=on-abnormal

[Install]
WantedBy=default.target
`;
}

/** The node on PATH when it's this same one, since that path outlasts upgrades. */
function nodePath(): string {
  for (const folder of process.env.PATH?.split(delimiter) ?? []) {
    const candidate = join(folder, "node");
    if (folder.startsWith("/") && existsSync(candidate) && realpathSync(candidate) === process.execPath) return candidate;
  }
  return process.execPath;
}

export async function confirm(question: string, yes: boolean): Promise<boolean> {
  if (yes) return true;
  if (!process.stdin.isTTY) return false;
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await reader.question(`${question} [y/N] `)).trim());
  } finally {
    reader.close();
  }
}

const agentFile = () => join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const domain = () => `gui/${process.getuid?.() ?? 0}`;
const launchctl = (...args: string[]) => spawnSync("/bin/launchctl", args, { encoding: "utf8" });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function install(yes: boolean): Promise<void> {
  for (const line of linkSpc()) console.log(line);
  console.log("Building the page: npm run build -w @specialise/dashboard");
  const built = spawnSync("npm", ["run", "build", "-w", "@specialise/dashboard"], { cwd: repo, stdio: "inherit", timeout: 5 * 60_000 });
  if (built.status !== 0) throw new Error("The page didn't build, so nothing else was changed.");

  if (process.platform !== "darwin") {
    console.log(`\nTo keep the service running, save this as ~/.config/systemd/user/specialise.service:\n\n${systemdUnit(nodePath(), main)}\nThen run: systemctl --user enable --now specialise`);
    return;
  }
  const file = agentFile();
  if (!(await confirm(`Write ${file} and start the service now and at every login?`, yes))) {
    console.log("Left the background service alone. Add --yes to set it up without being asked.");
    return;
  }
  const logs = join(homedir(), "Library", "Logs", "specialise");
  mkdirSync(logs, { recursive: true, mode: 0o700 });
  mkdirSync(dirname(file), { recursive: true });
  // launchd starts with a bare PATH, which would hide installed agents.
  const env = Object.fromEntries(["PATH", "XDG_DATA_HOME", "XDG_CONFIG_HOME"].flatMap((name) => process.env[name] ? [[name, process.env[name]]] : []));
  writeFileSync(file, plist({ node: nodePath(), main, logs, env }), { mode: 0o600 });
  console.log(`Wrote ${file}`);

  launchctl("bootout", `${domain()}/${LABEL}`); // Fails when it wasn't loaded, which is fine.
  const before = (await findService())?.pid;
  let loaded = launchctl("bootstrap", domain(), file);
  // Just after a bootout, launchd can still be letting go.
  for (let tries = 0; loaded.status !== 0 && tries < 5; tries++) {
    await pause(500);
    loaded = launchctl("bootstrap", domain(), file);
  }
  if (loaded.status !== 0) throw new Error(`launchctl couldn't load it: ${loaded.stderr.trim()}`);
  console.log(`Ran launchctl bootstrap ${domain()} ${file}`);
  for (let tries = 0; tries < 60; tries++) {
    const service = await findService();
    if (service && service.pid !== before) {
      console.log(`The service is running on port ${service.port}. Logs are in ${logs}`);
      return;
    }
    await pause(250);
  }
  throw new Error(`The service didn't start. If the SPECIALISE app is open, close it and run spc install again. Otherwise see ${join(logs, "service.error.log")}`);
}

export function uninstall(): void {
  if (process.platform !== "darwin") {
    console.log("Run: systemctl --user disable --now specialise\nThen delete ~/.config/systemd/user/specialise.service. Your data stays.");
    return;
  }
  const file = agentFile();
  if (launchctl("bootout", `${domain()}/${LABEL}`).status === 0) console.log(`Ran launchctl bootout ${domain()}/${LABEL}`);
  if (existsSync(file)) {
    rmSync(file);
    console.log(`Deleted ${file}`);
  } else console.log("No background service was set up.");
  console.log("Your data, logs and the spc link stay.");
}
