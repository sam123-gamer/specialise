import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { z } from "zod";
import type { Live } from "../shared/types.ts";
import { AccountError } from "@specialise/accounts";
import type { Api } from "./api.ts";
import { asCaller, deviceLabel } from "./account.ts";
import type { CliReply } from "./cli-bridge.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml",
};
const MAX_BODY = 2_000_000;

/** Only our own files can run, and no other site can show or be reached by the page. */
const PROTECTION = {
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin", "cache-control": "no-store",
};

export interface HttpOptions {
  port: number;
  /** New for each launch. Without it, other programs and web pages can't use the app. */
  secret: string;
  web: string;
  api: Api;
  finishSignIn(params: URLSearchParams): Promise<string>;
  /** Finishes OpenRouter's browser sign-in. */
  finishOpenRouter?(params: URLSearchParams): Promise<string>;
  /** Whether an account session is still signed in. */
  signedIn(session: string): boolean;
  /** How often open streams are checked, in milliseconds. */
  heartbeat?: number;
  /** Answers the `spc` command, which has its own key. */
  cli?(request: IncomingMessage, url: URL, body: () => Promise<unknown>): Promise<CliReply>;
}

const same = (given: string, secret: string): boolean => {
  const [a, b] = [Buffer.from(given), Buffer.from(secret)];
  return a.length === b.length && timingSafeEqual(a, b);
};

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("That's too long to send.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export class LocalServer {
  readonly #options: HttpOptions;
  /** Each open stream, with the session it was opened for. */
  readonly #streams = new Map<ServerResponse, string>();
  readonly #server: Server;

  constructor(options: HttpOptions) {
    this.#options = options;
    this.#server = createServer((request, response) => {
      this.#handle(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(500, PROTECTION);
        response.end();
      });
    });
  }

  get port(): number {
    const address = this.#server.address();
    return typeof address === "object" && address ? address.port : this.#options.port;
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#server.once("error", reject);
      this.#server.listen(this.#options.port, "127.0.0.1", () => resolve());
    });
  }

  async close(): Promise<void> {
    for (const stream of this.#streams.keys()) stream.end();
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  broadcast(message: Live): void {
    const line = `data: ${JSON.stringify(message)}\n\n`;
    for (const [stream, session] of this.#streams) {
      if (this.#options.signedIn(session)) stream.write(line);
      else this.#drop(stream);
    }
  }

  /** Ends a stream whose session is over. */
  #drop(stream: ServerResponse): void {
    this.#streams.delete(stream);
    stream.end();
  }

  #send(response: ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { ...PROTECTION, "content-type": "application/json" });
    response.end(JSON.stringify(body ?? null));
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { host = "", origin } = request.headers;
    // A web page can point its own domain at this computer. Its name would show up here.
    const ours = [`127.0.0.1:${this.port}`, `localhost:${this.port}`];
    if (!ours.includes(host) || (origin !== undefined && !ours.some((name) => origin === `http://${name}`))) {
      return this.#send(response, 403, { error: "Not allowed." });
    }
    const url = new URL(request.url ?? "/", `http://${host}`);
    if (url.pathname === "/oauth/callback" && request.method === "GET") return this.#signedIn(url.searchParams, response);
    if (url.pathname === "/oauth/openrouter" && request.method === "GET" && this.#options.finishOpenRouter) return this.#signedIn(url.searchParams, response, this.#options.finishOpenRouter);
    if (url.pathname.startsWith("/cli/") && this.#options.cli) {
      const reply = await this.#options.cli(request, url, () => readBody(request));
      return this.#send(response, reply.status, reply.body);
    }
    if (!url.pathname.startsWith("/api/")) return this.#file(url.pathname, request, response);

    const given = request.headers.authorization?.replace(/^Bearer /, "") ?? "";
    if (!same(given, this.#options.secret)) return this.#send(response, 401, { error: "Open SPECIALISE again from the terminal." });
    // Past the launch key, everything but signing in needs a signed-in account.
    const session = request.headers["x-specialise-session"];
    const caller = { session: typeof session === "string" && session.length < 200 ? session : null, device: deviceLabel(request.headers["user-agent"]) };
    const signedIn = caller.session !== null && this.#options.signedIn(caller.session);
    const signInFirst = { error: "Sign in to carry on.", code: "signed_out" };
    if (url.pathname === "/api/live" && request.method === "GET") {
      return signedIn && caller.session ? this.#live(request, response, caller.session) : this.#send(response, 401, signInFirst);
    }
    if (request.method !== "POST") return this.#send(response, 405, { error: "Not allowed." });

    const name = url.pathname.slice("/api/".length);
    const { api } = this.#options;
    if (!Object.hasOwn(api, name)) return this.#send(response, 404, { error: "There's no such request." });
    const { input, run, open } = api[name as keyof Api] as unknown as { input: z.ZodType; run(input: unknown): unknown; open?: true };
    if (!open && !signedIn) return this.#send(response, 401, signInFirst);
    try {
      const parsed = input.safeParse(await readBody(request));
      if (!parsed.success) return this.#send(response, 400, { error: parsed.error.issues[0]?.message ?? "Something in that request is wrong." });
      this.#send(response, 200, await asCaller(caller, () => run(parsed.data)));
    } catch (error) {
      if (error instanceof AccountError) {
        return this.#send(response, error.code === "signed_out" ? 401 : 400, { error: error.message, code: error.code, retryAfter: error.retryAfterSeconds ?? null });
      }
      this.#send(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  #live(request: IncomingMessage, response: ServerResponse, session: string): void {
    response.writeHead(200, { ...PROTECTION, "content-type": "text/event-stream" });
    response.write(": open\n\n");
    this.#streams.set(response, session);
    const beat = setInterval(() => {
      if (this.#options.signedIn(session)) response.write(": still here\n\n");
      else {
        clearInterval(beat);
        this.#drop(response);
      }
    }, this.#options.heartbeat ?? 20_000);
    request.once("close", () => {
      clearInterval(beat);
      this.#streams.delete(response);
    });
  }

  async #signedIn(params: URLSearchParams, response: ServerResponse, finish?: (params: URLSearchParams) => Promise<string>): Promise<void> {
    const [title, text] = await (finish ?? ((one: URLSearchParams) => this.#options.finishSignIn(one)))(params).then(
      (name) => [`Signed in to ${name}`, "You can close this tab and go back to SPECIALISE."],
      (error: Error) => ["That didn't work", error.message],
    ) as [string, string];
    response.writeHead(200, { ...PROTECTION, "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title><h1>${escape(title)}</h1><p>${escape(text)}</p></html>`);
  }

  async #file(pathname: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== "GET" && request.method !== "HEAD") return this.#send(response, 405, { error: "Not allowed." });
    const { web } = this.#options;
    let path: string;
    try {
      path = normalize(join(web, decodeURIComponent(pathname)));
    } catch {
      return this.#send(response, 400, { error: "That address isn't valid." });
    }
    const type = TYPES[extname(path)];
    // Addresses without a file type are pages, which the app draws itself.
    const file = type === undefined ? join(web, "index.html") : path;
    const data = file.startsWith(web + sep) && !file.includes("\0") ? await readFile(file).catch(() => null) : null;
    if (data === null) return this.#send(response, 404, { error: "There's nothing here." });
    response.writeHead(200, { ...PROTECTION, "content-type": type ?? TYPES[".html"] });
    response.end(request.method === "HEAD" ? undefined : data);
  }
}
