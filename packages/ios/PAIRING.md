# Phone pairing

How the SPECIALISE iPhone app reaches the Mac over the local network. The dashboard's own
server stays on 127.0.0.1; phones use a second, separate server that is off until someone pairs.

## The phone server

- HTTPS on all interfaces, port from the setting `phonePort` (default 4175; if taken, any free port,
  saved for next time). Only runs while phone access is on (setting `phoneAccess`, turned on by
  `startPairing`, off by `stopPhoneAccess`).
- Certificate: a self-signed P-256 certificate made once with `openssl` and kept next to the
  database as `phone-cert.pem` / `phone-key.pem` (0600). Its fingerprint is the lowercase hex
  SHA-256 of the DER certificate (no colons). Phones pin it, so no certificate authority is involved.
- Advertised with Bonjour while on: `dns-sd -R "<computer name>" _specialise._tcp local <port> fp=<fingerprint>`
  (macOS only; elsewhere phones use the QR code or link).

## Pairing

1. On the Mac (signed in), `startPairing` returns a 6-digit code valid for 5 minutes, plus a link
   and a QR code of it: `specialise://pair?h=<lan ip>&p=<port>&c=<code>&f=<fingerprint>&n=<computer name>`.
2. The phone connects to `https://h:p`, checks the certificate fingerprint equals `f` (from the
   link) or the Bonjour `fp` (trust on first use), then sends
   `POST /phone/pair {"proof": hex(HMAC-SHA256(key: code, message: fingerprint)), "device": "<phone name>"}`.
   The code itself never crosses the network, and a proof made for another certificate fails.
3. The server checks the proof against its own fingerprint. Right: the code is used up and it
   answers `{"token": "<device token>", "name": "<computer name>"}`. Wrong: 400 `{error}`; five wrong
   proofs burn the code.
4. The phone keeps host, port, fingerprint and token in its keychain.

Device tokens are 32 random bytes (base64url). The Mac keeps only their SHA-256, in the setting
`phones`: `[{ id, name, hash, pairedAt, lastSeenAt }]`. `forgetPhone {id}` revokes one at once.

## After pairing

Every request carries `authorization: Bearer <device token>`. The phone still signs in with the
SPECIALISE account, exactly like the dashboard, and sends `x-specialise-session` after that.

- `GET  /phone/hello` (no token): `{"app": "SPECIALISE", "name": "<computer name>", "fingerprint": "…"}`
- `POST /phone/api/<method>`: the dashboard's own API, limited to: `accountState`, `signIn`,
  `verifyCode`, `resendCode`, `emailInstead`, `me`, `signOut`, `overview`, `days`, `watchMachine`,
  `machineScan`, `answer`. Same bodies, same answers, same errors as `/api/<method>`.
- `GET  /phone/live`: the same event stream as `/api/live`.

Sessions made from a phone are labelled `<device name> (SPECIALISE for iPhone)` in the account's
session list.

## Dashboard methods (signed in)

- `phoneAccess` → `{ on, port, hosts: string[], fingerprint, devices: [{ id, name, pairedAt, lastSeenAt }] }`
- `startPairing` → `{ code, expiresAt, link, qr (svg), hosts }`
- `stopPhoneAccess` → turns the phone server and Bonjour off; paired phones keep their tokens.
- `forgetPhone { id }`
