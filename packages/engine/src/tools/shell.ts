import { shellLaunch, type ShellMode } from "../isolation.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { z } from "zod";
import { clip, defineTool } from "./tool.ts";

/** Everything else is withheld, so provider, deploy and DNS keys never reach a command. */
const PASSED_ON = ["PATH", "XDG_DATA_HOME", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TMPDIR", "TZ"];
const GRACE_MS = 2000;
const KEEP_CHARS = 200_000;

export function commandEnvironment(): Record<string, string> {
  const env: Record<string, string> = { CI: "1", NO_COLOR: "1" };
  for (const name of PASSED_ON) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** Signals the command and everything it started. */
function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    // macOS reports EPERM for a group whose only members have already exited.
    if (error instanceof Error && "code" in error && error.code === "EPERM") return false;
    throw error;
  }
}

/** Commands still running. They're in their own groups, so they would outlive this process. */
const running = new Set<number>();
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

function killRunning(): void {
  for (const pid of running) signalGroup(pid, "SIGKILL");
}

function onStopSignal(signal: NodeJS.Signals): void {
  killRunning();
  unhook();
  // Listening replaced the default of exiting, so do that unless something else is listening.
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
}

function unhook(): void {
  process.off("exit", killRunning);
  for (const signal of STOP_SIGNALS) process.off(signal, onStopSignal);
}

function track(pid: number): void {
  if (running.size === 0) {
    unhook();
    process.on("exit", killRunning);
    // First in line, so listeners that remove themselves are still counted.
    for (const signal of STOP_SIGNALS) process.prependListener(signal, onStopSignal);
  }
  running.add(pid);
}

function untrack(pid: number): void {
  running.delete(pid);
  if (running.size === 0) unhook();
}

async function endGroup(pid: number): Promise<void> {
  if (!signalGroup(pid, "SIGTERM")) return;
  const deadline = Date.now() + GRACE_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    if (!signalGroup(pid, 0)) return;
  }
  signalGroup(pid, "SIGKILL");
}

async function run(command: string, cwd: string, timeoutMs: number, signal: AbortSignal, mode: ShellMode): Promise<string> {
  signal.throwIfAborted();
  const { executable, args } = shellLaunch(command, cwd, mode);
  const child = spawn(executable, args, {
    cwd,
    env: commandEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
    detached: true, // Gives the command its own process group, so all of it can be stopped.
  });
  let output = "";
  let dropped = 0;
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8").on("data", (text: string) => {
      output += text;
      if (output.length > KEEP_CHARS * 2) {
        dropped += output.length - KEEP_CHARS;
        output = output.slice(-KEEP_CHARS);
      }
    });
  }
  const closed = once(child, "close");
  closed.catch(() => {});
  await once(child, "spawn");
  const pid = child.pid as number;
  track(pid);

  let timedOut = false;
  const stop = () => void endGroup(pid);
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, timeoutMs);
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  try {
    if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
    // Background processes left by the command would otherwise outlive it.
    await endGroup(pid);
    await closed;
  } finally {
    untrack(pid);
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
  signal.throwIfAborted();

  const start = dropped > 0 ? `[first ${dropped} characters left out]\n` : "";
  const text = clip(start + output.trimEnd()) || "(no output)";
  if (timedOut) throw new Error(`${text}\n\nStopped after ${timeoutMs / 1000} seconds.`);
  if (child.exitCode !== 0) throw new Error(`${text}\n\nExit code ${child.exitCode ?? child.signalCode}.`);
  return text;
}

export const makeShell = (mode: () => ShellMode) => defineTool({
  name: "run_command",
  description: "Run a shell command in the project folder and return its output. It gets no keyboard input, and anything left running in the background is stopped when it ends.",
  input: z.object({
    command: z.string().min(1),
    timeout_seconds: z.int().min(1).max(600).optional().describe("Defaults to 120"),
  }),
  async prepare({ command, timeout_seconds = 120 }, { workspace }) {
    return {
      proposal: { action: "shell", target: command, preview: command, reversible: false },
      execute: (_runId, signal) => run(command, workspace.root, timeout_seconds * 1000, signal, mode()),
    };
  },
});

export const shellTool = makeShell(() => "standard");
