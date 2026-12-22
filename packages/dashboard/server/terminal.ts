import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { commandEnvironment, shellLaunch, type ShellMode } from "@specialise/engine";
import type { Live, TerminalEnd, TerminalRun } from "../shared/types.ts";

/** The user's own commands, typed in a chat's Terminal tab. Never reachable by an agent. */
export interface TerminalOptions {
  log(kind: string, title: string, detail: string, chatId: string): void;
  broadcast(message: Live): void;
  mode?: () => ShellMode;
  timeoutMs?: number;
  /** Output past this stops the command, so a runaway one can't fill memory. */
  maxChars?: number;
}

const TIMEOUT_MS = 10 * 60_000;
const MAX_CHARS = 400_000;
const GRACE_MS = 2000;
const FLUSH_MS = 60;
/** How much of the output History keeps. */
const LOGGED_CHARS = 4000;

interface Running {
  run: TerminalRun;
  child: ChildProcess;
  pending: string;
  flushTimer: NodeJS.Timeout | null;
  reason: TerminalEnd["reason"] | null;
  started: number;
}

/** Process groups still running, so they can be stopped if the app quits with them. */
const live = new Set<number>();
let hooked = false;
function stopLeftovers(): void {
  for (const pid of live) signalGroup(pid, "SIGKILL");
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    // ESRCH, or EPERM on macOS for a group whose members have all exited.
    return false;
  }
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

export class Terminals {
  readonly #options: TerminalOptions;
  readonly #running = new Map<string, Running>();
  /** Each chat's latest command, finished or not, so a page opened later can show it. */
  readonly #last = new Map<string, TerminalRun>();

  constructor(options: TerminalOptions) {
    this.#options = options;
    if (!hooked) {
      hooked = true;
      process.once("exit", stopLeftovers);
    }
  }

  latest(chatId: string): TerminalRun | null {
    return this.#last.get(chatId) ?? null;
  }

  /** Runs a command in the chat's project folder with the same limited environment agents' commands get. */
  run(chatId: string, folder: string, command: string): TerminalRun {
    if (this.#running.has(chatId)) throw new Error("A command is already running in this chat. Stop it first.");
    const timeoutMs = this.#options.timeoutMs ?? TIMEOUT_MS;
    const { executable, args } = shellLaunch(command, folder, this.#options.mode?.() ?? "standard");
    const child = spawn(executable, args, {
      cwd: folder,
      env: commandEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
      detached: true, // Its own process group, so Stop ends everything it started.
    });
    const run: TerminalRun = { id: randomUUID(), command, folder, startedAt: new Date().toISOString(), output: "", ended: null };
    const state: Running = { run, child, pending: "", flushTimer: null, reason: null, started: Date.now() };
    this.#running.set(chatId, state);
    this.#last.set(chatId, run);
    this.#options.log("terminal", `Ran ${command}`.slice(0, 300), `In ${folder}`, chatId);

    const maxChars = this.#options.maxChars ?? MAX_CHARS;
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding("utf8").on("data", (text: string) => {
        const room = maxChars - run.output.length;
        if (room <= 0) return;
        const kept = text.slice(0, room);
        run.output += kept;
        state.pending += kept;
        this.#schedule(chatId, state);
        if (kept.length < text.length) this.#stop(state, "limit");
      });
    }
    const timer = setTimeout(() => this.#stop(state, "timeout"), timeoutMs);
    child.once("spawn", () => { if (child.pid !== undefined) live.add(child.pid); });
    child.once("error", (error) => {
      clearTimeout(timer);
      this.#finish(chatId, state, null, error.message);
    });
    let code: number | null = null;
    // Anything it left running in the background goes too, which also lets its output close.
    child.once("exit", (exitCode) => {
      code = exitCode;
      if (child.pid !== undefined) void endGroup(child.pid);
    });
    child.once("close", () => {
      clearTimeout(timer);
      this.#finish(chatId, state, code, null);
    });
    return { ...run };
  }

  stop(chatId: string): void {
    const state = this.#running.get(chatId);
    if (state) this.#stop(state, "stopped");
  }

  stopAll(): void {
    for (const state of this.#running.values()) this.#stop(state, "stopped");
  }

  #stop(state: Running, reason: TerminalEnd["reason"]): void {
    state.reason ??= reason;
    const { pid } = state.child;
    if (pid !== undefined) void endGroup(pid);
  }

  #schedule(chatId: string, state: Running): void {
    state.flushTimer ??= setTimeout(() => {
      state.flushTimer = null;
      this.#flush(chatId, state);
    }, FLUSH_MS);
  }

  #flush(chatId: string, state: Running, ended?: TerminalEnd): void {
    if (state.pending === "" && !ended) return;
    const text = state.pending;
    state.pending = "";
    this.#options.broadcast({ type: "terminal", chatId, run: state.run.id, at: state.run.output.length - text.length, text, ...(ended ? { ended } : {}) });
  }

  #finish(chatId: string, state: Running, code: number | null, problem: string | null): void {
    if (state.run.ended) return;
    if (state.child.pid !== undefined) live.delete(state.child.pid);
    if (state.flushTimer) clearTimeout(state.flushTimer);
    state.flushTimer = null;
    const ended: TerminalEnd = {
      code, reason: problem !== null ? "failed" : state.reason ?? "exited", seconds: Math.round((Date.now() - state.started) / 100) / 10,
      ...(problem !== null ? { problem } : {}),
    };
    state.run.ended = ended;
    this.#running.delete(chatId);
    this.#flush(chatId, state, ended);
    const outcome = problem ?? (ended.reason === "exited" ? `Exit code ${code ?? "none"}` : { stopped: "Stopped", timeout: "Stopped at the time limit", limit: "Stopped at the output limit", failed: "Failed", exited: "" }[ended.reason]);
    const tail = state.run.output.length > LOGGED_CHARS ? `[last ${LOGGED_CHARS} characters]\n${state.run.output.slice(-LOGGED_CHARS)}` : state.run.output;
    this.#options.log("terminal", `${outcome}: ${state.run.command}`.slice(0, 300), tail.trimEnd(), chatId);
  }
}
