/** The `spc` command's way in: routes under /cli/, and the private file that tells it where the service is. */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import pkg from "../package.json" with { type: "json" };
import { asCaller } from "./account.ts";

/** The only things `spc` may ask for. Nothing here applies a DNS change, runs a command or touches a key. */
export const CLI_METHODS: readonly string[] = [
  "addProject", "startDeploySession", "hosts", "hostSites", "hostZones", "hostRecords",
  "agents", "signIns", "overview", "recall", "remember", "machineScan",
];

export const serviceFolder = (): string => join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "specialise");

export interface CliReply { status: number; body: unknown }
interface Method { input: z.ZodType; run(input: unknown): unknown }

export function createCliBridge(options: {
  api: object;
  log(title: string): void;
  /** This launch's page secret, for links. */
  secret: string;
  port(): number;
}) {
  const key = randomBytes(32).toString("base64url");
  const allowed = (given: string): boolean => {
    const [a, b] = [Buffer.from(given), Buffer.from(`Bearer ${key}`)];
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const fail = (status: number, error: string): CliReply => ({ status, body: { error } });
  /** One-time tickets for links: the page swaps one for the launch secret, once, within a minute. */
  const tickets = new Map<string, number>();
  const redeem = async (body: () => Promise<unknown>): Promise<CliReply> => {
    const given = z.object({ ticket: z.string().max(100) }).safeParse(await body().catch(() => null));
    const expires = given.success ? tickets.get(given.data.ticket) : undefined;
    if (given.success) tickets.delete(given.data.ticket);
    if (expires === undefined || expires < Date.now()) return fail(403, "That link has expired. Ask spc for a new one.");
    return { status: 200, body: { key: options.secret } };
  };

  async function handle(request: IncomingMessage, url: URL, body: () => Promise<unknown>): Promise<CliReply> {
    // The page has no cli key. The ticket is what proves the link came from spc; Host and Origin are checked before this runs.
    if (url.pathname === "/cli/redeem" && request.method === "POST") return redeem(body);
    if (!allowed(request.headers.authorization ?? "")) return fail(401, "That key is out of date.");
    if (url.pathname === "/cli/status" && request.method === "GET") return { status: 200, body: { version: pkg.version, pid: process.pid } };
    if (url.pathname === "/cli/link" && request.method === "GET") {
      const path = url.searchParams.get("path") ?? "";
      if (!/^\/deploy\/[\w-]{1,100}$/.test(path)) return fail(400, "That isn't a page spc can open.");
      options.log("spc opened a deploy page");
      for (const [ticket, expires] of tickets) if (expires < Date.now()) tickets.delete(ticket);
      const ticket = randomBytes(24).toString("base64url");
      tickets.set(ticket, Date.now() + 60_000);
      return { status: 200, body: { url: `http://127.0.0.1:${options.port()}${path}#ticket=${ticket}` } };
    }
    if (!url.pathname.startsWith("/cli/call/") || request.method !== "POST") return fail(404, "There's no such request.");
    const name = url.pathname.slice("/cli/call/".length);
    if (!CLI_METHODS.includes(name)) return fail(403, "spc isn't allowed to ask for that.");
    if (!Object.hasOwn(options.api, name)) return fail(404, `${name} is not available yet in this version of the service.`);
    // Every entry of the API is made by `method(input, run)`.
    const { input, run } = (options.api as Record<string, Method>)[name]!;
    try {
      const parsed = input.safeParse(await body());
      if (!parsed.success) return fail(400, parsed.error.issues[0]?.message ?? "Something in that request is wrong.");
      options.log(`spc asked for ${name}`);
      return { status: 200, body: await asCaller({ session: null, device: "spc" }, () => run(parsed.data)) };
    } catch (error) {
      return fail(400, error instanceof Error ? error.message : String(error));
    }
  }

  return { key, handle };
}

/** Makes the data folder private, even if it already existed with looser rights. */
export async function secureFolder(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await chmod(folder, 0o700);
}

/** Writes service.json so only this user can read it. */
export async function writeServiceFile(folder: string, port: number, cliKey: string): Promise<void> {
  await secureFolder(folder);
  const draft = join(folder, `service.json.${process.pid}.${randomBytes(4).toString("hex")}`);
  await writeFile(draft, JSON.stringify({ port, pid: process.pid, version: pkg.version, cliKey }), { mode: 0o600, flag: "wx" });
  await rename(draft, join(folder, "service.json"));
}

/** Removes service.json, unless another copy of the service has since written its own. */
export async function removeServiceFile(folder: string, cliKey: string): Promise<void> {
  const file = join(folder, "service.json");
  const text = await readFile(file, "utf8").catch(() => null);
  if (text?.includes(JSON.stringify(cliKey))) await rm(file, { force: true });
}
