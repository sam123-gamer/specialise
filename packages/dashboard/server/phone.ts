/**
 * The door for the iPhone app: a second HTTPS server on the local network, off until someone pairs.
 * The wire format is set out in packages/ios/PAIRING.md.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomInt, randomUUID, timingSafeEqual, X509Certificate } from "node:crypto";
import { chmod, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import { hostname, networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { AccountError } from "@specialise/accounts";
import QRCode from "qrcode";
import { z } from "zod";
import type { Live } from "../shared/types.ts";
import { asCaller } from "./account.ts";
import type { Api } from "./api.ts";
import type { Store } from "./store.ts";

const run = promisify(execFile);
const DEFAULT_PORT = 4175;
const MAX_BODY = 64_000;
const CODE_LASTS = 5 * 60_000;
const WRONG_PROOFS = 5;
const PAIRS_A_MINUTE = 10;
/** A phone that stops reading is cut off rather than buffered without end. */
const MAX_UNSENT = 4_000_000;
/** All a phone may ask for, out of everything the dashboard can. */
const ALLOWED = new Set([
  "accountState", "signIn", "verifyCode", "resendCode", "emailInstead",
  "me", "signOut", "overview", "days", "watchMachine", "machineScan", "answer",
]);
const UNPAIRED = "This phone isn't paired any more. Pair it again from your Mac.";
const testing = () => Boolean(process.env.NODE_TEST_CONTEXT);

interface Phone { id: string; name: string; hash: string; pairedAt: string; lastSeenAt: string }
export interface PhoneAccess {
  on: boolean; port: number; hosts: string[]; fingerprint: string;
  devices: { id: string; name: string; pairedAt: string; lastSeenAt: string }[];
}
export interface Pairing { code: string; expiresAt: string; link: string; qr: string; hosts: string[] }

interface Identity { key: string; cert: string; fingerprint: string }

export interface PhoneOptions {
  store: Store;
  /** The database file. The certificate is kept beside it. */
  database: string;
  /** Asked for when used, since the API is made after this. */
  api(): Api;
  signedIn(session: string): boolean;
  /** How often open streams are checked, in milliseconds. */
  heartbeat?: number;
}

const sha256 = (text: string): Buffer => createHash("sha256").update(text).digest();

/** IPv4 addresses other devices might reach, the likeliest first. */
function lanAddresses(): string[] {
  const rank = (name: string, address: string) => (address.startsWith("169.254.") ? 2 : 0) + (name.startsWith("en") ? 0 : 1);
  return Object.entries(networkInterfaces())
    .flatMap(([name, list]) => (list ?? []).filter((one) => one.family === "IPv4" && !one.internal).map((one) => ({ address: one.address, rank: rank(name, one.address) })))
    .sort((a, b) => a.rank - b.rank)
    .map(({ address }) => address);
}

async function computerName(): Promise<string> {
  if (process.platform === "darwin") {
    const name = await run("/usr/sbin/scutil", ["--get", "ComputerName"], { timeout: 2000 }).then(({ stdout }) => stdout.trim(), () => "");
    if (name) return name;
  }
  return hostname();
}

/** A P-256 key as iPhones read it: 91 bytes of SPKI. Keys with the curve written out in full are refused by iOS. */
const NAMED_P256_SPKI = 91;

async function readIdentity(key: string, cert: string): Promise<Identity> {
  const [k, c] = await Promise.all([readFile(key, "utf8"), readFile(cert, "utf8")]);
  const x509 = new X509Certificate(c);
  if (x509.publicKey.export({ type: "spki", format: "der" }).length !== NAMED_P256_SPKI) throw new Error("A phone can't read this certificate.");
  return { key: k, cert: c, fingerprint: x509.fingerprint256.replaceAll(":", "").toLowerCase() };
}

/** Reads the certificate kept in `folder`, making it first if there isn't a readable one. */
async function identityIn(folder: string): Promise<Identity> {
  const key = join(folder, "phone-key.pem");
  const cert = join(folder, "phone-cert.pem");
  const found = await readIdentity(key, cert).catch(() => null);
  if (found) return found;
  const [newKey, newCert] = [`${key}.new`, `${cert}.new`];
  // Node makes the key, so the curve is always named; macOS's openssl would write it out in full, which iPhones can't read.
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  await writeFile(newKey, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  await run("/usr/bin/openssl", ["req", "-x509", "-new", "-key", newKey, "-sha256", "-days", "3650",
    "-subj", "/CN=SPECIALISE", "-out", newCert], { timeout: 20_000 });
  await chmod(newKey, 0o600);
  await chmod(newCert, 0o600);
  await rename(newKey, key);
  await rename(newCert, cert);
  return readIdentity(key, cert);
}

export class PhoneServer {
  readonly #options: PhoneOptions;
  /** Each open stream, with who it was opened for. */
  readonly #streams = new Map<ServerResponse, { session: string; phone: string }>();
  /** Recent pairing attempts from each address. */
  readonly #attempts = new Map<string, number[]>();
  #server: Server | null = null;
  #bonjour: ChildProcess | null = null;
  #code: { code: string; expires: number; wrong: number } | null = null;
  #identity: Promise<Identity> | null = null;
  #name: Promise<string> | null = null;
  #temporary: string | null = null;
  #fingerprint = "";
  /** Starting and stopping happen one at a time. */
  #turn: Promise<unknown> = Promise.resolve();
  #closed = false;

  constructor(options: PhoneOptions) {
    this.#options = options;
  }

  /** The port it answers on, or will try first. */
  get port(): number {
    const address = this.#server?.address();
    return typeof address === "object" && address ? address.port : this.#options.store.setting("phonePort", DEFAULT_PORT);
  }

  /** Empty until the certificate has been made or read. */
  get fingerprint(): string {
    return this.#fingerprint;
  }

  get running(): boolean {
    return this.#server !== null;
  }

  #certificate(): Promise<Identity> {
    this.#identity ??= (async () => {
      const { database } = this.#options;
      const folder = database === ":memory:" ? (this.#temporary ??= await mkdtemp(join(tmpdir(), "specialise-phone-"))) : dirname(database);
      const identity = await identityIn(folder);
      this.#fingerprint = identity.fingerprint;
      return identity;
    })();
    this.#identity.catch(() => { this.#identity = null; });
    return this.#identity;
  }

  #computer(): Promise<string> {
    return this.#name ??= computerName();
  }

  #queue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#turn.then(work);
    this.#turn = next.catch(() => {});
    return next;
  }

  start(): Promise<void> {
    return this.#queue(async () => {
      if (this.#server || this.#closed) return;
      const { key, cert, fingerprint } = await this.#certificate();
      const server = createServer({ key, cert }, (request, response) => {
        this.#handle(request, response).catch(() => {
          if (!response.headersSent) response.writeHead(500);
          response.end();
        });
      });
      server.maxConnections = 64;
      const listen = (port: number) => new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        // Tests stay on this computer, which also keeps the firewall from asking.
        server.listen({ port, ...(testing() ? { host: "127.0.0.1" } : {}) }, () => {
          server.removeListener("error", reject);
          resolve();
        });
      });
      const wanted = this.#options.store.setting("phonePort", testing() ? 0 : DEFAULT_PORT);
      await listen(wanted).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EADDRINUSE") throw error;
        return listen(0);
      });
      this.#server = server;
      this.#options.store.saveSetting("phonePort", this.port);
      await this.#advertise(fingerprint);
    });
  }

  async #advertise(fingerprint: string): Promise<void> {
    if (process.platform !== "darwin" || testing()) return;
    const child = spawn("/usr/bin/dns-sd", ["-R", await this.#computer(), "_specialise._tcp", "local", String(this.port), `fp=${fingerprint}`], { stdio: "ignore" });
    // Without Bonjour the QR code and link still work.
    child.on("error", () => {});
    process.once("exit", this.#silence);
    this.#bonjour = child;
  }

  readonly #silence = (): void => {
    this.#bonjour?.kill();
    this.#bonjour = null;
  };

  stop(): Promise<void> {
    return this.#queue(async () => {
      this.#silence();
      process.removeListener("exit", this.#silence);
      this.#code = null;
      const server = this.#server;
      if (!server) return;
      this.#server = null;
      for (const stream of this.#streams.keys()) stream.end();
      this.#streams.clear();
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await closed;
    });
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.stop();
    if (this.#temporary) await rm(this.#temporary, { recursive: true, force: true });
  }

  broadcast(message: Live): void {
    if (this.#streams.size === 0) return;
    const line = `data: ${JSON.stringify(message)}\n\n`;
    for (const stream of this.#streams.keys()) this.#write(stream, line);
  }

  /** Writes to a stream while its phone is still paired and signed in, and ends it otherwise. */
  #write(stream: ServerResponse, line: string): void {
    const owner = this.#streams.get(stream);
    if (!owner) return;
    if (this.#phones().some(({ id }) => id === owner.phone) && this.#options.signedIn(owner.session) && stream.writableLength < MAX_UNSENT) {
      stream.write(line);
    } else {
      this.#streams.delete(stream);
      stream.end();
    }
  }

  async access(): Promise<PhoneAccess> {
    // Off and unable to make a certificate is still an answer.
    const fingerprint = await this.#certificate().then((identity) => identity.fingerprint, () => "");
    return {
      on: this.#options.store.setting("phoneAccess", false), port: this.port, hosts: lanAddresses(), fingerprint,
      devices: this.#phones().map(({ id, name, pairedAt, lastSeenAt }) => ({ id, name, pairedAt, lastSeenAt })),
    };
  }

  async startPairing(): Promise<Pairing> {
    const hosts = lanAddresses();
    if (hosts.length === 0 && testing()) hosts.push("127.0.0.1");
    if (hosts.length === 0) throw new Error("This computer isn't on a network. Connect to Wi-Fi and try again.");
    const { store } = this.#options;
    const was = store.setting("phoneAccess", false);
    store.saveSetting("phoneAccess", true);
    try {
      await this.start();
    } catch (error) {
      store.saveSetting("phoneAccess", was);
      throw new Error(`Couldn't turn on phone access: ${error instanceof Error ? error.message : String(error)}`);
    }
    const { fingerprint } = await this.#certificate();
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    const expires = Date.now() + CODE_LASTS;
    this.#code = { code, expires, wrong: 0 };
    // Not URLSearchParams: it writes spaces as "+", which the phone would read literally.
    const link = `specialise://pair?h=${hosts[0]}&p=${this.port}&c=${code}&f=${fingerprint}&n=${encodeURIComponent(await this.#computer())}`;
    const qr = await QRCode.toString(link, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
    return { code, expiresAt: new Date(expires).toISOString(), link, qr, hosts };
  }

  async turnOff(): Promise<void> {
    this.#options.store.saveSetting("phoneAccess", false);
    await this.stop();
  }

  forget(id: string): void {
    const phones = this.#phones();
    const found = phones.find((one) => one.id === id);
    if (!found) return;
    this.#options.store.saveSetting("phones", phones.filter((one) => one.id !== id));
    this.#options.store.log("account", "Forgot a phone", found.name);
    for (const [stream, owner] of this.#streams) {
      if (owner.phone !== id) continue;
      this.#streams.delete(stream);
      stream.end();
    }
  }

  #phones(): Phone[] {
    return this.#options.store.setting<Phone[]>("phones", []);
  }

  /** The paired phone this token belongs to, noting that it was seen. */
  #phone(request: IncomingMessage): Phone | null {
    const token = /^Bearer ([\w-]{1,200})$/.exec(request.headers.authorization ?? "")?.[1];
    if (!token) return null;
    const hash = sha256(token);
    const phones = this.#phones();
    let found: Phone | null = null;
    for (const phone of phones) {
      const stored = Buffer.from(phone.hash, "hex");
      if (stored.length === hash.length && timingSafeEqual(stored, hash)) found = phone;
    }
    if (found && Date.now() - Date.parse(found.lastSeenAt) >= 60_000) {
      found.lastSeenAt = new Date().toISOString();
      this.#options.store.saveSetting("phones", phones);
    }
    return found;
  }

  #send(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    response.writeHead(status, { "content-type": "application/json", "x-content-type-options": "nosniff", "cache-control": "no-store", ...headers });
    response.end(JSON.stringify(body ?? null));
  }

  /** The body as JSON, or null once an answer saying it's too big has been sent. */
  async #body(request: IncomingMessage, response: ServerResponse): Promise<{ value: unknown } | null> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_BODY) {
        this.#send(response, 413, { error: "That's too long to send." }, { connection: "close" });
        request.resume();
        return null;
      }
      chunks.push(chunk);
    }
    try {
      return { value: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
    } catch {
      this.#send(response, 400, { error: "Something in that request is wrong." });
      return null;
    }
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    if (path === "/phone/hello" && request.method === "GET") {
      return this.#send(response, 200, { app: "SPECIALISE", name: await this.#computer(), fingerprint: this.#fingerprint });
    }
    if (path === "/phone/pair" && request.method === "POST") return this.#pair(request, response);
    if (path !== "/phone/live" && !path.startsWith("/phone/api/")) return this.#send(response, 404, { error: "There's nothing here." });

    const phone = this.#phone(request);
    if (!phone) return this.#send(response, 401, { error: UNPAIRED });
    const header = request.headers["x-specialise-session"];
    const session = typeof header === "string" && header.length < 200 ? header : null;
    const signedIn = session !== null && this.#options.signedIn(session);
    const signInFirst = { error: "Sign in to carry on.", code: "signed_out" };
    if (path === "/phone/live") {
      if (request.method !== "GET") return this.#send(response, 405, { error: "Not allowed." });
      return signedIn && session ? this.#live(request, response, { session, phone: phone.id }) : this.#send(response, 401, signInFirst);
    }
    if (request.method !== "POST") return this.#send(response, 405, { error: "Not allowed." });

    const name = path.slice("/phone/api/".length);
    const api = this.#options.api();
    if (!ALLOWED.has(name) || !Object.hasOwn(api, name)) return this.#send(response, 404, { error: "There's no such request." });
    const { input, run, open } = api[name as keyof Api] as unknown as { input: z.ZodType; run(input: unknown): unknown; open?: true };
    if (!open && !signedIn) return this.#send(response, 401, signInFirst);
    try {
      const body = await this.#body(request, response);
      if (!body) return;
      const parsed = input.safeParse(body.value);
      if (!parsed.success) return this.#send(response, 400, { error: parsed.error.issues[0]?.message ?? "Something in that request is wrong." });
      this.#send(response, 200, await asCaller({ session, device: `${phone.name} (SPECIALISE for iPhone)` }, () => run(parsed.data)));
    } catch (error) {
      if (error instanceof AccountError) {
        return this.#send(response, error.code === "signed_out" ? 401 : 400, { error: error.message, code: error.code, retryAfter: error.retryAfterSeconds ?? null });
      }
      this.#send(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  #limited(address: string): boolean {
    const now = Date.now();
    for (const [key, times] of this.#attempts) if (now - (times.at(-1) ?? 0) >= 60_000) this.#attempts.delete(key);
    const recent = (this.#attempts.get(address) ?? []).filter((at) => now - at < 60_000);
    if (recent.length >= PAIRS_A_MINUTE) return true;
    this.#attempts.set(address, [...recent, now]);
    return false;
  }

  async #pair(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (this.#limited(request.socket.remoteAddress ?? "")) return this.#send(response, 429, { error: "Too many tries. Wait a minute and try again." });
    const body = await this.#body(request, response);
    if (!body) return;
    const parsed = z.object({ proof: z.string().regex(/^[0-9a-fA-F]{64}$/), device: z.string().max(200) }).safeParse(body.value);
    if (!parsed.success) return this.#send(response, 400, { error: "Something in that request is wrong." });
    const name = await this.#computer();
    // Nothing waits between here and using the code up, so it can only be used once.
    const active = this.#code;
    if (!active || Date.now() >= active.expires) {
      this.#code = null;
      return this.#send(response, 400, { error: "That code has ended. Show a new one on your Mac." });
    }
    const expected = createHmac("sha256", active.code).update(this.#fingerprint).digest();
    if (!timingSafeEqual(expected, Buffer.from(parsed.data.proof, "hex"))) {
      active.wrong += 1;
      if (active.wrong >= WRONG_PROOFS) this.#code = null;
      return this.#send(response, 400, { error: this.#code ? "That code isn't right." : "Too many wrong codes. Show a new one on your Mac." });
    }
    this.#code = null;
    const token = randomBytes(32).toString("base64url");
    const now = new Date().toISOString();
    const device = parsed.data.device.replace(/\p{Cc}/gu, "").trim().slice(0, 60) || "iPhone";
    this.#options.store.saveSetting("phones", [...this.#phones(), { id: randomUUID(), name: device, hash: sha256(token).toString("hex"), pairedAt: now, lastSeenAt: now }]);
    this.#options.store.log("account", "Paired a phone", device);
    this.#send(response, 200, { token, name });
  }

  #live(request: IncomingMessage, response: ServerResponse, owner: { session: string; phone: string }): void {
    response.writeHead(200, { "content-type": "text/event-stream", "x-content-type-options": "nosniff", "cache-control": "no-store" });
    response.write(": open\n\n");
    this.#streams.set(response, owner);
    const beat = setInterval(() => this.#write(response, ": still here\n\n"), this.#options.heartbeat ?? 20_000);
    request.socket.once("close", () => {
      clearInterval(beat);
      this.#streams.delete(response);
    });
    response.once("finish", () => clearInterval(beat));
  }
}

const method = <S extends z.ZodType, R>(input: S, run: (input: z.infer<S>) => R | Promise<R>) => ({ input, run });
const none = z.object({});

/** What the dashboard can ask about phones. All need a signed-in person, and phones can't ask any of them. */
export const phoneMethods = (phone: PhoneServer) => ({
  phoneAccess: method(none, (): Promise<PhoneAccess> => phone.access()),
  startPairing: method(none, (): Promise<Pairing> => phone.startPairing()),
  stopPhoneAccess: method(none, (): Promise<void> => phone.turnOff()),
  forgetPhone: method(z.object({ id: z.string().max(40) }), ({ id }): void => phone.forget(id)),
});
