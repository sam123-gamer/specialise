import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { KeyStore } from "@specialise/engine";
import type { Live } from "../shared/types.ts";

export class FakeKeys implements KeyStore {
  readonly permanent = false;
  readonly saved = new Map<string, string>();
  async get(id: string) { return this.saved.get(id); }
  async set(id: string, key: string) { this.saved.set(id, key); }
  async remove(id: string) { this.saved.delete(id); }
}

export async function folder(t: TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "specialise-app-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

export interface Asked { method: string; url: URL; headers: IncomingMessage["headers"]; body: Buffer; json(): any }
export interface Reply { status?: number; headers?: Record<string, string>; body?: unknown }

/** A stand-in for an outside service. Records what it was asked. */
export async function fakeService(t: TestContext, answer: (asked: Asked, base: string) => Reply | Promise<Reply>): Promise<{ url: string; asked: Asked[] }> {
  const asked: Asked[] = [];
  let url = "";
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const one: Asked = { method: request.method ?? "", url: new URL(request.url ?? "/", url), headers: request.headers, body, json: () => JSON.parse(body.toString()) };
    asked.push(one);
    const { status = 200, headers = {}, body: reply } = await answer(one, url);
    response.writeHead(status, { "content-type": "application/json", ...headers });
    response.end(reply === undefined ? undefined : typeof reply === "string" ? reply : JSON.stringify(reply));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url, asked };
}

export async function until<T>(check: () => T | undefined | false | null | Promise<T | undefined | false | null>, ms = 8000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("It didn't happen in time.");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

/** Makes an account and signs it in, the way the page does. Returns the session for the header. */
export async function signUp(url: string, secret: string, mail: { text: string }[]): Promise<string> {
  const post = async (name: string, input: unknown) => {
    const response = await fetch(`${url}/api/${name}`, { method: "POST", headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(input) });
    const body = await response.json() as any;
    if (!response.ok) throw new Error(body.error);
    return body;
  };
  const { challenge } = await post("signUp", { email: "tester@example.com", name: "Tester", password: "a long test passphrase" });
  const code = /\b(\d{6})\b/.exec(mail.at(-1)?.text ?? "")?.[1];
  return (await post("verifyCode", { challenge, code })).session;
}

export const collector = () => {
  const messages: Live[] = [];
  return { messages, broadcast: (message: Live) => void messages.push(structuredClone(message)) };
};
