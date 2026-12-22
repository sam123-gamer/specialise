/** The words in each email. Plain text first; the HTML version says the same. */
import type { Email, EmailTemplate } from "./mail.ts";

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function render(to: string, subject: string, lines: string[], template: EmailTemplate): Email {
  const { code } = template;
  const text = [...lines.slice(0, 1), ...(code ? ["", code, ""] : []), ...lines.slice(1)].join("\n");
  const html = `<!doctype html><html><body style="margin:0;padding:32px 16px;background:#f5f5f7;font:15px/1.5 -apple-system,system-ui,sans-serif;color:#1d1d1f">
<div style="max-width:440px;margin:0 auto;background:#fff;border-radius:14px;padding:32px">
<p style="margin:0 0 24px;font-weight:700;letter-spacing:.02em">SPECIALISE</p>
<p style="margin:0 0 16px">${escape(lines[0] ?? "")}</p>
${code ? `<p style="margin:0 0 16px;font:600 32px/1.2 ui-monospace,Menlo,monospace;letter-spacing:.18em">${escape(code)}</p>` : ""}
${lines.slice(1).filter(Boolean).map((line) => `<p style="margin:0 0 12px;color:#6e6e73;font-size:13px">${escape(line)}</p>`).join("\n")}
</div></body></html>`;
  return { to, subject, text, html, template };
}

const IGNORE = "If this wasn't you, you can ignore this email. Nobody can sign in without the code.";

export const verifyEmail = (to: string, code: string): Email =>
  render(to, `${code} is your SPECIALISE code`, ["Enter this code to confirm your email address:", "It works for 10 minutes.", IGNORE], { name: "verify", code });

export const signInCode = (to: string, code: string, device: string): Email =>
  render(to, `${code} is your SPECIALISE sign-in code`, [`Enter this code to finish signing in on ${device}:`, "It works for 10 minutes.", "If you didn't try to sign in, change your password: someone knows it."], { name: "signin", code, device });

export const resetCode = (to: string, code: string): Email =>
  render(to, `${code} is your SPECIALISE reset code`, ["Enter this code to choose a new password:", "It works for 10 minutes. Changing your password signs you out everywhere else.", IGNORE], { name: "reset", code });

/** Sent instead of a code when someone signs up with an address that already has an account. */
export const alreadyRegistered = (to: string): Email =>
  render(to, "Someone tried to sign up with your email", ["Someone tried to make a new SPECIALISE account with this email address, but you already have one.", "To get back in, use \"Forgot password\" on the sign-in screen.", "If this wasn't you, nothing has changed."], { name: "already" });

/** Every notice there is. The relay refuses any other wording. */
export const NOTICES = ["Your password was changed", "Your authenticator app was turned off", "Your account was deleted"] as const;

export const securityNotice = (to: string, what: string): Email =>
  render(to, `SPECIALISE: ${what}`, [`${what}.`, "If this wasn't you, reset your password straight away from the sign-in screen."], { name: "notice", what });

export const testEmail = (to: string): Email =>
  render(to, "SPECIALISE email works", ["Sign-in codes will arrive like this one."], { name: "test" });
