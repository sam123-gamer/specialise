# Mail relay

`index.ts` serves the site and, at `POST /api/mail`, sends SPECIALISE's sign-in emails through Resend, so users need no key. Set the key once as a Worker secret with `npx wrangler secret put RESEND_API_KEY` (never in `wrangler.jsonc`). The sender is the `MAIL_FROM` var in `wrangler.jsonc`: the default, `onboarding@resend.dev`, only delivers to the address that owns the Resend account, so to email anyone else, verify a domain in Resend, set `MAIL_FROM` to an address on it, and deploy again.
