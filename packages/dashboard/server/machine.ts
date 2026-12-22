/** What SPECIALISE knows about the computer it runs on: a scan, and live readings while a page watches. */
import { execFile } from "node:child_process";
import { access, readdir, readFile, stat, statfs } from "node:fs/promises";
import { arch, cpus, homedir, loadavg, platform, release, totalmem, type CpuInfo } from "node:os";
import { join } from "node:path";
import { commandEnvironment, Ollama } from "@specialise/engine";
import { z } from "zod";
import type { MachineSample, MachineScan, MachineWatch } from "../shared/machine.ts";
import { findCommand } from "./agents/known.ts";
import { AgentUsageReader, ownUsage } from "./agent-usage.ts";
import type { App } from "./api.ts";

const mac = platform() === "darwin";
const linux = platform() === "linux";

/** Runs a read-only command. Answers null if it's missing, fails or takes too long. */
function run(command: string, args: string[], timeout = 3000, withErrors = false): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout, maxBuffer: 4_000_000, env: commandEnvironment(), windowsHide: true }, (error, stdout, stderr) => {
      resolve(error ? null : withErrors ? `${stdout}\n${stderr}` : stdout);
    });
  });
}
const exists = (path: string) => access(path).then(() => true, () => false);
const readText = (path: string) => readFile(path, "utf8").catch(() => null);

// Parsers. Each takes a command's own output, as printed on a real computer, and returns typed values.

const count = (text: string, label: string): number => {
  const match = new RegExp(`^${label}:\\s+(\\d+)`, "m").exec(text);
  return match ? Number(match[1]) : 0;
};

/** `vm_stat`: memory in use, as Activity Monitor counts it (app, wired and compressed), in bytes. */
export function parseVmStat(text: string): { used: number } | null {
  const size = /page size of (\d+) bytes/.exec(text);
  if (!size) return null;
  const pages = count(text, "Pages active") + count(text, "Pages wired down") + count(text, "Pages occupied by compressor");
  return { used: pages * Number(size[1]) };
}

/** `netstat -ibn` (-n skips slow name lookups): bytes received and sent since start-up, over every interface but loopback, each counted once. */
export function parseNetstat(text: string): { down: number; up: number } | null {
  const [head, ...rows] = text.split("\n");
  const columns = head?.trim().split(/\s+/) ?? [];
  const inAt = columns.indexOf("Ibytes"), outAt = columns.indexOf("Obytes");
  if (inAt < 0 || outAt < 0) return null;
  // Rows without an address have one column fewer, so count from the right.
  const inFromEnd = columns.length - inAt, outFromEnd = columns.length - outAt;
  const seen = new Set<string>();
  let down = 0, up = 0;
  for (const row of rows) {
    const fields = row.trim().split(/\s+/);
    const name = fields[0]?.replace(/\*$/, "");
    if (!name || name.startsWith("lo") || !fields[2]?.startsWith("<Link#") || seen.has(name)) continue;
    seen.add(name);
    const received = Number(fields[fields.length - inFromEnd]), sent = Number(fields[fields.length - outFromEnd]);
    if (Number.isFinite(received)) down += received;
    if (Number.isFinite(sent)) up += sent;
  }
  return { down, up };
}

/** `pmset -g batt`: null on a computer without a battery. */
export function parsePmset(text: string): { percent: number; charging: boolean } | null {
  const match = /InternalBattery[^\n]*?\t(\d+)%;\s*([^;]+);/.exec(text);
  if (!match) return null;
  const state = match[2]!.trim();
  return { percent: Number(match[1]), charging: state === "charging" || state === "finishing charge" };
}

/** `ioreg -r -d 1 -w 0 -c IOAccelerator`: how busy the graphics chip is, 0 to 100. */
export function parseIoreg(text: string): number | null {
  const all = [...text.matchAll(/"Device Utilization %"=(\d+)/g)].map((match) => Number(match[1]));
  return all.length ? Math.min(100, Math.max(...all)) : null;
}

const Displays = z.object({
  SPDisplaysDataType: z.array(z.object({
    sppci_cores: z.string().optional(),
    spdisplays_ndrvs: z.array(z.object({
      _name: z.string().optional(),
      _spdisplays_pixels: z.string().optional(),
      _spdisplays_resolution: z.string().optional(),
    })).optional(),
  })),
});
/** `system_profiler SPDisplaysDataType -json`: graphics cores and each screen's size. Leaves out serial numbers. */
export function parseDisplays(json: string): { gpuCores: number | null; displays: string[] } {
  let data: z.infer<typeof Displays>;
  try {
    data = Displays.parse(JSON.parse(json));
  } catch {
    return { gpuCores: null, displays: [] };
  }
  const cores = data.SPDisplaysDataType.map(({ sppci_cores }) => Number(sppci_cores)).filter((n) => Number.isFinite(n) && n > 0);
  const displays = data.SPDisplaysDataType.flatMap(({ spdisplays_ndrvs = [] }) => spdisplays_ndrvs.map((screen) => {
    const pixels = /(\d+)\s*x\s*(\d+)/.exec(screen._spdisplays_pixels ?? screen._spdisplays_resolution ?? "");
    const rate = /@\s*([\d.]+)\s*Hz/i.exec(screen._spdisplays_resolution ?? "");
    const parts = [screen._name ?? "Display", pixels ? `${pixels[1]} × ${pixels[2]}` : null, rate ? `${Math.round(Number(rate[1]))} Hz` : null];
    return parts.filter(Boolean).join(", ");
  }));
  return { gpuCores: cores.length ? cores.reduce((a, b) => a + b, 0) : null, displays };
}

/** `sw_vers`, or Linux's /etc/os-release. */
export function parseSystem(text: string): { name: string; version: string } | null {
  const mac = /ProductName:\s*(.+)\n[\s\S]*?ProductVersion:\s*(.+)/.exec(text);
  if (mac) return { name: mac[1]!.trim(), version: mac[2]!.trim() };
  const value = (key: string) => new RegExp(`^${key}="?([^"\\n]*)"?`, "m").exec(text)?.[1]?.trim();
  const name = value("NAME");
  return name ? { name, version: value("VERSION_ID") ?? "" } : null;
}

/** Linux's /proc/meminfo, in bytes. */
export function parseMeminfo(text: string): { used: number; total: number } | null {
  const kb = (key: string) => Number(new RegExp(`^${key}:\\s+(\\d+) kB`, "m").exec(text)?.[1] ?? NaN) * 1024;
  const total = kb("MemTotal"), available = kb("MemAvailable");
  return Number.isFinite(total) && Number.isFinite(available) ? { used: total - available, total } : null;
}

/** Linux's /proc/net/dev: bytes received and sent, leaving out loopback. */
export function parseNetDev(text: string): { down: number; up: number } | null {
  let down = 0, up = 0, any = false;
  for (const line of text.split("\n").slice(2)) {
    const [name, rest] = line.split(":");
    if (!name || rest === undefined || name.trim() === "lo") continue;
    const fields = rest.trim().split(/\s+/).map(Number);
    down += fields[0] ?? 0;
    up += fields[8] ?? 0;
    any = true;
  }
  return any ? { down, up } : null;
}

/** How busy the processor was between two readings of os.cpus(), 0 to 100. */
export function cpuPercent(before: CpuInfo[], after: CpuInfo[]): number {
  let busy = 0, all = 0;
  after.forEach((core, i) => {
    const old = before[i];
    if (!old) return;
    const spent = (times: CpuInfo["times"]) => times.user + times.nice + times.sys + times.irq;
    const total = (times: CpuInfo["times"]) => spent(times) + times.idle;
    busy += spent(core.times) - spent(old.times);
    all += total(core.times) - total(old.times);
  });
  return all > 0 ? Math.min(100, Math.max(0, (busy / all) * 100)) : 0;
}

/** The first version number in a tool's `--version` output. */
export function versionOf(text: string | null): string | null {
  return text ? /(\d+\.\d+(?:\.\d+)?)/.exec(text)?.[1] ?? null : null;
}

// Live readings

async function battery(): Promise<MachineSample["battery"]> {
  if (mac) {
    const text = await run("/usr/bin/pmset", ["-g", "batt"]);
    return text ? parsePmset(text) : null;
  }
  if (!linux) return null;
  const folder = (await readdir("/sys/class/power_supply").catch(() => [])).find((name) => name.startsWith("BAT"));
  if (!folder) return null;
  const [capacity, status] = await Promise.all(["capacity", "status"].map((file) => readText(`/sys/class/power_supply/${folder}/${file}`)));
  const percent = Number(capacity);
  return Number.isFinite(percent) ? { percent, charging: status?.trim() === "Charging" } : null;
}

async function disk(): Promise<{ free: number; total: number }> {
  const info = await statfs(homedir());
  return { free: info.bsize * info.bavail, total: info.bsize * info.blocks };
}

/** Takes readings. Remembers the last one, since processor use and network speed are differences. */
export function machineReader(now = Date.now) {
  let cores = cpus();
  let network: { down: number; up: number; at: number } | null = null;
  let slow: { at: number; battery: MachineSample["battery"]; disk: MachineSample["disk"] } | null = null;

  async function read(): Promise<MachineSample> {
    const [memoryText, networkText, gpuText] = await Promise.all(mac
      ? [run("/usr/bin/vm_stat", []), run("/usr/sbin/netstat", ["-ibn"]), run("/usr/sbin/ioreg", ["-r", "-d", "1", "-w", "0", "-c", "IOAccelerator"])]
      : [readText("/proc/meminfo"), readText("/proc/net/dev"), Promise.resolve(null)]);
    // Battery and disk change slowly: read them every half minute.
    if (!slow || now() - slow.at > 30_000) slow = { at: now(), battery: await battery(), disk: await disk().catch(() => ({ free: 0, total: 0 })) };

    const after = cpus();
    const cpu = cpuPercent(cores, after);
    cores = after;
    const total = totalmem();
    const used = memoryText === null ? null : mac ? parseVmStat(memoryText)?.used : parseMeminfo(memoryText)?.used;
    const counted = networkText === null ? null : mac ? parseNetstat(networkText) : parseNetDev(networkText);
    const at = now();
    let rate = { down: 0, up: 0 };
    if (counted && network && at > network.at) {
      const seconds = (at - network.at) / 1000;
      rate = { down: Math.max(0, (counted.down - network.down) / seconds), up: Math.max(0, (counted.up - network.up) / seconds) };
    }
    network = counted ? { ...counted, at } : null;
    const [one = 0, five = 0, fifteen = 0] = loadavg();
    return {
      at: new Date(at).toISOString(), cpu: Math.round(cpu * 10) / 10, gpu: gpuText === null ? null : parseIoreg(gpuText),
      memory: { used: Math.min(total, used ?? 0), total }, network: { down: Math.round(rate.down), up: Math.round(rate.up) },
      disk: slow.disk, battery: slow.battery, load: [one, five, fifteen],
    };
  }
  /** Forget the last readings, so a later start doesn't average over the gap. */
  function reset(): void {
    cores = cpus();
    network = null;
  }
  return { read, reset };
}

/** Samples only while someone asks. Each `watch()` keeps it going for `keep` milliseconds more. */
export class Sampler {
  #until = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #latest: MachineSample | null = null;
  readonly #options: { read(): Promise<MachineSample>; reset(): void; send(sample: MachineSample): void; every: number; keep: number; first: number; now(): number };

  constructor(options: { read(): Promise<MachineSample>; reset?(): void; send(sample: MachineSample): void; every?: number; keep?: number; first?: number; now?(): number }) {
    this.#options = { reset() {}, every: 2000, keep: 20_000, first: 500, now: Date.now, ...options };
  }

  get running(): boolean { return this.#timer !== null; }

  watch(): MachineWatch {
    const { now, keep, every, first } = this.#options;
    this.#until = now() + keep;
    if (!this.#timer) {
      this.#options.reset();
      this.#schedule(first);
    }
    const fresh = this.#latest && now() - Date.parse(this.#latest.at) < every * 2 ? this.#latest : null;
    return { until: new Date(this.#until).toISOString(), every, sample: fresh };
  }

  stop(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #schedule(delay: number): void {
    this.#timer = setTimeout(() => void this.#tick(), delay);
    this.#timer.unref?.();
  }

  async #tick(): Promise<void> {
    if (this.#options.now() > this.#until) return this.stop();
    try {
      const sample = await this.#options.read();
      this.#latest = sample;
      if (this.#timer) this.#options.send(sample);
    } catch {
      // A missed reading isn't worth stopping for; the next one usually works.
    }
    if (this.#timer) this.#schedule(this.#options.every);
  }
}

// The scan

const RUNTIMES: { name: string; args: string[] }[] = [
  { name: "node", args: ["--version"] }, { name: "npm", args: ["--version"] }, { name: "git", args: ["--version"] },
  { name: "python3", args: ["--version"] }, { name: "bun", args: ["--version"] }, { name: "deno", args: ["--version"] },
  { name: "go", args: ["version"] }, { name: "rustc", args: ["--version"] }, { name: "docker", args: ["--version"] },
];
const EDITORS: { name: string; app: string; command: string }[] = [
  { name: "Visual Studio Code", app: "Visual Studio Code.app", command: "code" }, { name: "Cursor", app: "Cursor.app", command: "cursor" },
  { name: "Zed", app: "Zed.app", command: "zed" }, { name: "Xcode", app: "Xcode.app", command: "" },
  { name: "WebStorm", app: "WebStorm.app", command: "webstorm" }, { name: "Windsurf", app: "Windsurf.app", command: "windsurf" },
  { name: "Sublime Text", app: "Sublime Text.app", command: "subl" },
];
const KINDS: [string, string][] = [["package.json", "Node"], ["Cargo.toml", "Rust"], ["go.mod", "Go"], ["pyproject.toml", "Python"], ["Package.swift", "Swift"]];
export const PROJECT_FOLDERS = ["Projects", "Developer", "code", "src", "dev", "Documents/GitHub"];

/** On a Mac without the developer tools, /usr/bin/git and python3 open an installer instead of answering. */
let developerTools: Promise<boolean> | null = null;
const hasDeveloperTools = () => developerTools ??= run("/usr/bin/xcode-select", ["-p"], 2000).then((path) => !!path && exists(path.trim()));

async function runtimes(): Promise<MachineScan["runtimes"]> {
  const found = await Promise.all(RUNTIMES.map(async ({ name, args }) => {
    const path = await findCommand(name);
    if (!path) return null;
    if (mac && path.startsWith("/usr/bin/") && !await hasDeveloperTools()) return { name, version: null };
    return { name, version: versionOf(await run(path, args, 4000, true)) };
  }));
  return found.filter((one) => one !== null);
}

async function editors(): Promise<MachineScan["editors"]> {
  const found = await Promise.all(EDITORS.map(async ({ name, app, command }) => {
    if (mac) {
      for (const folder of ["/Applications", join(homedir(), "Applications")]) {
        if (await exists(join(folder, app))) return { name, path: join(folder, app) };
      }
      return null;
    }
    const path = command ? await findCommand(command) : null;
    return path ? { name, path } : null;
  }));
  return found.filter((one) => one !== null);
}

/** Git projects in the given folders and one level below, newest first. */
export async function findProjects(roots: string[], limit = 40): Promise<MachineScan["projects"]> {
  const found: MachineScan["projects"] = [];
  const latest = async (path: string) => {
    const times = await Promise.all([join(path, ".git", "index"), join(path, ".git", "logs", "HEAD"), join(path, ".git")]
      .map((file) => stat(file).then((info) => info.mtimeMs, () => 0)));
    return Math.max(...times);
  };
  const visit = async (path: string, depth: number): Promise<void> => {
    if (await exists(join(path, ".git"))) {
      const markers = await Promise.all(KINDS.map(async ([file, kind]) => (await exists(join(path, file)) ? kind : null)));
      found.push({ name: path.split("/").at(-1) ?? path, path, kind: markers.find(Boolean) ?? "Other", updatedAt: new Date(await latest(path)).toISOString() });
      return;
    }
    if (depth >= 2) return;
    const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
    await Promise.all(entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules")
      .slice(0, 300).map((entry) => visit(join(path, entry.name), depth + 1)));
  };
  await Promise.all(roots.map((root) => visit(root, 0)));
  const unique = [...new Map(found.map((project) => [project.path, project])).values()];
  return unique.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
}

const Tags = z.object({ models: z.array(z.object({ name: z.string(), size: z.number().optional() })) });
async function ollama(): Promise<MachineScan["ollama"]> {
  const engine = new Ollama();
  const [path, app, version] = await Promise.all([findCommand("ollama"), mac ? exists("/Applications/Ollama.app") : false, engine.version()]);
  const running = version !== null;
  let models: MachineScan["ollama"]["models"] = [];
  if (running) {
    // The engine's list leaves out sizes, so ask the same address for its tags directly.
    try {
      const response = await fetch(`${engine.url}/api/tags`, { signal: AbortSignal.timeout(3000), redirect: "error" });
      models = Tags.parse(await response.json()).models.map(({ name, size }) => ({ name, size: size ?? 0 }));
    } catch {
      models = (await engine.models(AbortSignal.timeout(5000)).catch(() => [])).map(({ id }) => ({ name: id, size: 0 }));
    }
  }
  return { installed: !!path || app || running, running, models };
}

async function docker(): Promise<MachineScan["docker"]> {
  const path = await findCommand("docker");
  if (!path) return { installed: false, running: false };
  return { installed: true, running: (await run(path, ["info", "--format", "{{.ServerVersion}}"], 3000))?.trim() ? true : false };
}

async function hardware(): Promise<MachineScan["hardware"]> {
  const all = cpus();
  if (mac) {
    // One name each: an Intel Mac doesn't know the performance levels, and sysctl exits with an error on a name it doesn't know.
    const sysctl = (name: string) => run("/usr/sbin/sysctl", ["-n", name], 2000).then((text) => text?.trim() || null);
    const number = (value: string | null) => (value && /^\d+$/.test(value) ? Number(value) : null);
    const [chip, performance, efficiency, model, profile] = await Promise.all([
      sysctl("machdep.cpu.brand_string"), sysctl("hw.perflevel0.physicalcpu"), sysctl("hw.perflevel1.physicalcpu"), sysctl("hw.model"),
      run("/usr/sbin/system_profiler", ["SPDisplaysDataType", "-json"], 10_000),
    ]);
    const { gpuCores, displays } = profile ? parseDisplays(profile) : { gpuCores: null, displays: [] };
    return {
      model: model ?? "Mac", chip: chip ?? all[0]?.model ?? "Unknown",
      cores: { total: all.length, performance: number(performance), efficiency: number(efficiency) },
      gpuCores, memory: totalmem(), displays,
    };
  }
  const model = (await readText("/sys/devices/virtual/dmi/id/product_name"))?.trim();
  return {
    model: model || "Computer", chip: all[0]?.model.trim() ?? "Unknown",
    cores: { total: all.length, performance: null, efficiency: null }, gpuCores: null, memory: totalmem(), displays: [],
  };
}

async function system(): Promise<MachineScan["system"]> {
  const text = mac ? await run("/usr/bin/sw_vers", []) : await readText("/etc/os-release");
  const found = text ? parseSystem(text) : null;
  return { name: found?.name ?? platform(), version: found?.version ?? release(), arch: arch() };
}

export async function scanMachine(home = homedir()): Promise<MachineScan> {
  const [hardwareFound, systemFound, diskFound, batteryFound, runtimesFound, editorsFound, projects, ollamaFound, dockerFound] = await Promise.all([
    hardware(), system(), disk().catch(() => ({ free: 0, total: 0 })), battery(), runtimes(), editors(),
    findProjects(PROJECT_FOLDERS.map((folder) => join(home, folder))), ollama(), docker(),
  ]);
  return {
    at: new Date().toISOString(), hardware: hardwareFound, system: systemFound, disk: diskFound, battery: batteryFound,
    runtimes: runtimesFound, editors: editorsFound, projects, ollama: ollamaFound, docker: dockerFound,
  };
}

// The methods

const method = <S extends z.ZodType, R>(input: S, run: (input: z.infer<S>) => R | Promise<R>) => ({ input, run });

export function machineMethods(app: App) {
  let scan: { at: number; result: Promise<MachineScan> } | null = null;
  const reader = machineReader();
  const sampler = new Sampler({ read: reader.read, reset: reader.reset, send: (sample) => app.broadcast({ type: "machine", sample }) });
  const usage = new AgentUsageReader({
    own: () => ownUsage(app.store.days(14), app.chats.list()),
    changed: () => app.broadcast({ type: "changed", what: "usage" }),
  });

  return {
    machineScan: method(z.object({ fresh: z.boolean().optional() }), ({ fresh = false }) => {
      if (!scan || fresh || Date.now() - scan.at > 60_000) {
        const result = scanMachine();
        scan = { at: Date.now(), result };
        result.catch(() => { if (scan?.result === result) scan = null; });
      }
      return scan.result;
    }),
    watchMachine: method(z.object({}), () => sampler.watch()),
    agentUsage: method(z.object({}), () => usage.read()),
  };
}
