import { spawn } from "node:child_process";
import { commandEnvironment } from "@specialise/engine";

const MAX_CHARS = 2_000_000;

/** PATH and HOME so each CLI finds its own login, and none of this app's other variables. */
export function environment(extra: Record<string, string> = {}): Record<string, string> {
  const xdg = process.env.XDG_CONFIG_HOME;
  return { ...commandEnvironment(), ...(xdg ? { XDG_CONFIG_HOME: xdg } : {}), ...extra };
}

export interface Ran { code: number | null; output: string }

export interface ExecOptions {
  cwd: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs: number;
  line?(text: string): void;
}

/** Runs a command without a shell, handing over its output a line at a time. Ends everything it started when stopped. */
export function exec(command: string, args: string[], { cwd, env = {}, signal, timeoutMs, line }: ExecOptions): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const stop = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
    if (stop.aborted) return reject(new Error("Stopped."));
    const child = spawn(command, args, { cwd, env: environment(env), stdio: ["ignore", "pipe", "pipe"], detached: true });
    const end = (how: NodeJS.Signals) => {
      try { if (child.pid !== undefined) process.kill(-child.pid, how); } catch { /* already gone */ }
    };
    let force: NodeJS.Timeout | undefined;
    const abort = () => { end("SIGTERM"); force = setTimeout(() => end("SIGKILL"), 2000); };
    stop.addEventListener("abort", abort, { once: true });
    let output = "";
    const rest = ["", ""];
    [child.stdout, child.stderr].forEach((stream, index) => {
      stream.setEncoding("utf8").on("data", (chunk: string) => {
        // oxlint-disable-next-line no-control-regex -- terminal colour codes
        const text = chunk.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
        if (output.length < MAX_CHARS) output += text;
        const parts = (rest[index] + text).split(/\r?\n|\r/);
        rest[index] = (parts.pop() ?? "").slice(-4000);
        for (const part of parts) if (part.trim()) line?.(part.slice(0, 2000));
      });
    });
    const done = () => { stop.removeEventListener("abort", abort); clearTimeout(force); };
    child.once("error", (cause) => { done(); reject(new Error(`Couldn't run ${command}. Check that it's installed.`, { cause })); });
    child.once("close", (code) => {
      done();
      for (const part of rest) if (part.trim()) line?.(part);
      if (stop.aborted) reject(new Error(signal?.aborted ? "Stopped." : `${command} took too long and was stopped.`));
      else resolve({ code, output });
    });
  });
}
