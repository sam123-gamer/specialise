/**
 * Serves the website, and sends SPECIALISE's sign-in emails so nobody needs a
 * key of their own. It isn't an open relay: callers pick a template and fill its
 * fields, and the words come from the accounts package.
 */
import { z } from "zod";
import type { Email } from "../packages/accounts/src/mail.ts";
import { alreadyRegistered, NOTICES, resetCode, securityNotice, signInCode, testEmail, verifyEmail } from "../packages/accounts/src/templates.ts";

interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  PER_RECIPIENT: RateLimiter;
  PER_IP: RateLimiter;
  /** A secret. Never in the config file. */
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
}

const MOST_BYTES = 4096;
const SENDER = "SPECIALISE <onboarding@resend.dev>";

const to = z.string().max(254).regex(/^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\.]{2,}$/);
const code = z.string().regex(/^\d{6}$/);
// No dots, slashes, colons or @, so a device name can't carry a link or an address into the email.
const device = z.string().min(1).max(60).regex(/^[\p{L}\p{N} ()'_-]+$/u);

const Request_ = z.discriminatedUnion("template", [
  z.strictObject({ template: z.literal("verify"), to, code }),
  z.strictObject({ template: z.literal("signin"), to, code, device }),
  z.strictObject({ template: z.literal("reset"), to, code }),
  z.strictObject({ template: z.literal("already"), to }),
  z.strictObject({ template: z.literal("notice"), to, what: z.enum(NOTICES) }),
  z.strictObject({ template: z.literal("test"), to }),
]);

function write(input: z.infer<typeof Request_>): Email {
  switch (input.template) {
    case "verify": return verifyEmail(input.to, input.code);
    case "signin": return signInCode(input.to, input.code, input.device);
    case "reset": return resetCode(input.to, input.code);
    case "already": return alreadyRegistered(input.to);
    case "notice": return securityNotice(input.to, input.what);
    case "test": return testEmail(input.to);
  }
}

const answer = (status: number, body: { message: string } | { sent: true }, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
const busy = (): Response => answer(429, { message: "Too many emails. Wait a minute and try again." }, { "retry-after": "60" });

/** The body as text, or null once it's bigger than allowed, without reading the rest. */
async function readBody(request: Request): Promise<string | null> {
  if (!request.body) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > MOST_BYTES) return null;
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

async function sendMail(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return answer(405, { message: "Use POST." }, { allow: "POST" });
  if (!(await env.PER_IP.limit({ key: request.headers.get("cf-connecting-ip") ?? "unknown" })).success) return busy();
  // Another website can't send this type without a preflight, which is never granted.
  if (!request.headers.get("content-type")?.startsWith("application/json")) return answer(415, { message: "Send JSON." });
  const raw = await readBody(request);
  if (raw === null) return answer(413, { message: "That request is too big." });
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return answer(400, { message: "Send JSON." });
  }
  const input = Request_.safeParse(json);
  if (!input.success) return answer(400, { message: "That isn't an email SPECIALISE sends." });
  if (!(await env.PER_RECIPIENT.limit({ key: input.data.to.toLowerCase() })).success) return busy();
  if (!env.RESEND_API_KEY) return answer(503, { message: "SPECIALISE email isn't switched on yet." });

  const { subject, text, html } = write(input.data);
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({ from: env.MAIL_FROM || SENDER, to: [input.data.to], subject, text, html }),
  }).catch(() => null);
  if (!response) return answer(504, { message: "The email service didn't answer. Try again." });
  if (response.ok) return answer(200, { sent: true });
  // Resend's own words can name the account owner's address, so they're never passed on or logged.
  console.error(`Resend answered ${response.status} to a ${input.data.template} email.`);
  if (response.status === 429) return busy();
  if (response.status === 401 || response.status === 403) return answer(502, { message: "SPECIALISE can't email this address yet." });
  return answer(502, { message: "The email service couldn't send it. Try again." });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    if (pathname !== "/api/mail") return answer(404, { message: "Not found." });
    return sendMail(request, env);
  },
};
