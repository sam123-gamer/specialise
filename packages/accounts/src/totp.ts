/** Codes from an authenticator app (RFC 6238): six digits that change every 30 seconds. */
import { createHmac, randomBytes } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP = 30;

export function base32(bytes: Buffer): string {
  let bits = "";
  for (const byte of bytes) bits += byte.toString(2).padStart(8, "0");
  return (bits.match(/.{1,5}/g) ?? []).map((chunk) => ALPHABET[parseInt(chunk.padEnd(5, "0"), 2)]).join("");
}

export function fromBase32(text: string): Buffer {
  const bits = [...text.replace(/[\s=-]/g, "").toUpperCase()].map((letter) => {
    const value = ALPHABET.indexOf(letter);
    if (value === -1) throw new Error("That isn't a valid setup key.");
    return value.toString(2).padStart(5, "0");
  }).join("");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
}

export const newSecret = (): string => base32(randomBytes(20));

export function codeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac("sha1", fromBase32(secret)).update(counter).digest();
  const offset = (hash[hash.length - 1] as number) & 0xf;
  const value = (hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(value).padStart(6, "0");
}

export const stepAt = (time = Date.now()): number => Math.floor(time / 1000 / STEP);

/**
 * The step the code belongs to, allowing for a clock 30 seconds out either way,
 * or null. Callers refuse a step they've seen, so a code works only once.
 */
export function matchStep(secret: string, given: string, time = Date.now()): number | null {
  const now = stepAt(time);
  for (const step of [now, now - 1, now + 1]) if (codeAt(secret, step) === given) return step;
  return null;
}

export const setupLink = (secret: string, account: string, issuer = "SPECIALISE"): string =>
  `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP}`;
