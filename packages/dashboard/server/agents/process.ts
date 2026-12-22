import type { ChildProcess } from "node:child_process";

const KILL_AFTER_MS = 3000;
const groups = new Set<number>();
// A group of its own no longer gets the terminal's signals, so don't leave one behind when we exit.
process.on("exit", () => { for (const pid of groups) signal(-pid, "SIGKILL"); });

function signal(pid: number, name: NodeJS.Signals): void {
  try { process.kill(pid, name); } catch { /* already gone */ }
}

/** Asks a program to end, and ends it if it hasn't after a few seconds. With `group`, everything it started goes too; it must have been spawned detached. */
export function terminate(child: ChildProcess, { group = false, afterMs = KILL_AFTER_MS } = {}): void {
  const { pid } = child;
  if (pid === undefined) return;
  if (group && process.platform !== "win32") {
    signal(-pid, "SIGTERM");
    groups.add(pid);
    // Not tied to the child exiting: what it started may ignore the first signal and outlive it.
    setTimeout(() => { signal(-pid, "SIGKILL"); groups.delete(pid); }, afterMs);
    return;
  }
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), afterMs);
  child.once("exit", () => clearTimeout(timer));
}

/** Remembers a detached child so its group can't outlive this process. */
export function track(child: ChildProcess): void {
  if (child.pid !== undefined && process.platform !== "win32") groups.add(child.pid);
}
