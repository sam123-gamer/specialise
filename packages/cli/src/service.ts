/** How `spc` finds and talks to the SPECIALISE service on this computer. */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const dataFolder = (): string => join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "specialise");

export const NOT_RUNNING = "The SPECIALISE service isn't running. Open the SPECIALISE app, or run `specialise` in a terminal.";

export interface Service {
  port: number;
  pid: number;
  version: string;
  call(name: string, input?: object): Promise<unknown>;
  link(path: string): Promise<string>;
}

export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("The service sent something unexpected.");
  return value as Record<string, unknown>; // Checked just above: a plain object.
}
export function list(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error("The service sent something unexpected.");
  return value.map(record);
}

/** The running service, or null if there isn't one. */
export async function findService(folder = dataFolder()): Promise<Service | null> {
  let found: Record<string, unknown>;
  try {
    found = record(JSON.parse(await readFile(join(folder, "service.json"), "utf8")));
  } catch {
    return null;
  }
  const { port, pid, version, cliKey } = found;
  if (!Number.isInteger(port) || !Number.isInteger(pid) || typeof version !== "string" || typeof cliKey !== "string") return null;

  const ask = async (path: string, body?: object): Promise<unknown> => {
    const response = await fetch(`http://127.0.0.1:${port as number}${path}`, {
      method: body ? "POST" : "GET", headers: { authorization: `Bearer ${cliKey}` },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60_000),
    });
    const reply: unknown = await response.json();
    if (!response.ok) throw new Error(String(record(reply).error));
    return reply;
  };
  try {
    process.kill(pid as number, 0); // A file left by a crash is ignored before its key is sent anywhere.
    await ask("/cli/status");
  } catch {
    return null;
  }
  return {
    port: port as number, pid: pid as number, version,
    call: (name, input = {}) => ask(`/cli/call/${name}`, input),
    link: async (path) => String(record(await ask(`/cli/link?path=${encodeURIComponent(path)}`)).url),
  };
}
