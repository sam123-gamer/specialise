/** Passwords, one-time codes and tokens. Nothing here is ever stored as it was typed. */
import { createHash, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt) as (password: string, salt: Buffer, length: number, options: object) => Promise<Buffer>;
// About 64 MB and a tenth of a second per guess on a laptop.
const COST = { N: 2 ** 16, r: 8, p: 1, maxmem: 160 * 1024 * 1024 };
const LENGTH = 32;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password.normalize("NFKC"), salt, LENGTH, COST);
  return `scrypt$${COST.N}$${COST.r}$${COST.p}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const actual = await derive(password.normalize("NFKC"), Buffer.from(salt, "base64url"), expected.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: COST.maxmem,
  });
  return timingSafeEqual(actual, expected);
}

/** Used when an email address has no account, so both cases take as long. */
export const DECOY = "scrypt$65536$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export const token = (bytes = 32): string => randomBytes(bytes).toString("base64url");
export const digest = (value: string): string => createHash("sha256").update(value).digest("base64url");

/** Six digits, every one equally likely. */
export const code = (): string => String(randomInt(0, 1_000_000)).padStart(6, "0");

/** Codes are short, so they're keyed with a secret before being stored. That only holds when the secret is kept outside the database file (see the pepper option). */
export const sealCode = (pepper: string, purpose: string, value: string): string =>
  createHmac("sha256", pepper).update(`${purpose}:${value}`).digest("base64url");

export function same(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Recovery codes: ten characters in two groups, without letters that look alike. */
export function recoveryCode(): string {
  const letters = "abcdefghjkmnpqrstuvwxyz23456789";
  const pick = () => Array.from({ length: 5 }, () => letters[randomInt(letters.length)]).join("");
  return `${pick()}-${pick()}`;
}
