import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { promisify } from "node:util";

/** Keeps provider keys in the macOS keychain. Elsewhere they last until the app closes. */
export interface KeyStore {
  readonly permanent: boolean;
  get(providerId: string): Promise<string | undefined>;
  set(providerId: string, key: string): Promise<void>;
  remove(providerId: string): Promise<void>;
}

const SERVICE = "specialise";
const SECURITY = "/usr/bin/security";
/** The keychain tool quietly drops secrets much longer than this, so longer ones are saved in parts. */
const PART_CHARS = 1500;
const IN_PARTS = /^specialise-parts:(\d+)$/;

class Keychain implements KeyStore {
  readonly permanent = true;
  readonly #service: string;

  constructor(service: string) {
    this.#service = service;
  }

  async get(providerId: string): Promise<string | undefined> {
    const value = await this.#read(providerId);
    const count = Number(IN_PARTS.exec(value ?? "")?.[1] ?? 0);
    if (count === 0) return value;
    const parts = await Promise.all(Array.from({ length: count }, (_, i) => this.#read(`${providerId}.${i + 1}`)));
    return parts.includes(undefined) ? undefined : parts.join("");
  }

  async set(providerId: string, key: string): Promise<void> {
    await this.remove(providerId);
    const parts = key.match(new RegExp(`[\\s\\S]{1,${PART_CHARS}}`, "g")) ?? [];
    if (parts.length > 1) {
      for (const [i, part] of parts.entries()) await this.#write(`${providerId}.${i + 1}`, part);
      await this.#write(providerId, `specialise-parts:${parts.length}`);
    } else await this.#write(providerId, key);
    if ((await this.get(providerId)) !== key) throw new Error("The keychain didn't save the key.");
  }

  async remove(providerId: string): Promise<void> {
    const count = Number(IN_PARTS.exec(await this.#read(providerId) ?? "")?.[1] ?? 0);
    for (let i = 0; i <= count; i += 1) {
      const account = i === 0 ? providerId : `${providerId}.${i}`;
      await promisify(execFile)(SECURITY, ["delete-generic-password", "-s", this.#service, "-a", account]).catch(() => {});
    }
  }

  async #read(account: string): Promise<string | undefined> {
    try {
      const { stdout } = await promisify(execFile)(SECURITY, ["find-generic-password", "-s", this.#service, "-a", account, "-w"]);
      return stdout.trim() || undefined;
    } catch {
      return undefined; // Not saved, or the user said no.
    }
  }

  async #write(account: string, key: string): Promise<void> {
    // Sent as input, because other programs can see a command's arguments.
    const child = spawn(SECURITY, ["-i"], { stdio: ["pipe", "ignore", "ignore"] });
    const closed = once(child, "close");
    // A keychain dialog nobody answers must not hold the app up forever.
    const timer = setTimeout(() => child.kill(), 15_000);
    child.stdin.end(`add-generic-password -U -s ${this.#service} -a ${account} -X ${Buffer.from(key).toString("hex")}\n`);
    await closed.finally(() => clearTimeout(timer));
  }
}

class Memory implements KeyStore {
  readonly permanent = false;
  readonly #keys = new Map<string, string>();
  async get(providerId: string) { return this.#keys.get(providerId); }
  async set(providerId: string, key: string) { this.#keys.set(providerId, key); }
  async remove(providerId: string) { this.#keys.delete(providerId); }
}

/**
 * Asks, without any dialog, whether this user has a keychain to save into. Without one (a fresh account, a
 * service account, a sandbox with its own HOME) writing would make macOS ask "Keychain Not Found" on screen.
 */
async function hasKeychain(): Promise<boolean> {
  try {
    const { stdout } = await promisify(execFile)(SECURITY, ["default-keychain", "-d", "user"], { timeout: 5000 });
    const path = stdout.trim().replace(/^"|"$/g, "");
    return path !== "" && existsSync(path);
  } catch {
    return false;
  }
}

/** The keychain when there is one; otherwise keys last until the app closes, and nothing pops up. */
class Chosen implements KeyStore {
  readonly #store: Promise<KeyStore>;
  #permanent = true;

  constructor(service: string) {
    this.#store = hasKeychain().then((found) => {
      this.#permanent = found;
      return found ? new Keychain(service) : new Memory();
    });
  }

  get permanent(): boolean { return this.#permanent; }
  async get(providerId: string) { return (await this.#store).get(providerId); }
  async set(providerId: string, key: string) { return (await this.#store).set(providerId, key); }
  async remove(providerId: string) { return (await this.#store).remove(providerId); }
}

export const keyStore = (service = SERVICE): KeyStore =>
  process.platform === "darwin" ? new Chosen(service) : new Memory();

/** Keys are plain visible characters. Anything else is usually a copying mistake. */
export const looksLikeKey = (text: string): boolean => /^[\x21-\x7e]{8,4096}$/.test(text);
