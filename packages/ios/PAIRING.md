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
  (macOS only). Phones use it only to find a paired Mac's new address; it is never a way to pair.

## Pairing

Pairing is by QR code or link only. There is no pairing by typing a code for a Mac found with
Bonjour: anything on the network can advertise its own certificate fingerprint and then guess the
code offline from the proof. Tapping a nearby Mac in the app only says how to get its QR code.

1. On the Mac (signed in), `startPairing` returns a 6-digit code valid for 5 minutes, plus a link
   and a QR code of it: `specialise://pair?h=<lan ip>&p=<port>&c=<code>&f=<fingerprint>&n=<computer name>`.
2. The phone refuses `h` unless it is a local network address (10/8, 172.16/12, 192.168/16,
   169.254/16, 100.64/10, fe80::/10, fc00::/7 or a `.local` name), and asks the person to confirm
   "Pair with <n> at <h>?". It then connects to `https://h:p`, checks the certificate fingerprint
   equals `f` (from the link, never from Bonjour), and sends
   `POST /phone/pair {"proof": hex(HMAC-SHA256(key: code, message: fingerprint)), "device": "<phone name>"}`.
   The code itself never crosses the network, and a proof made for another certificate fails.
3. The server checks the proof against its own fingerprint. Right: the code is used up and it
   answers `{"token": "<device token>", "name": "<computer name>"}`. Wrong: 400 `{error}`; five wrong
   proofs burn the code.
4. The phone keeps host, port, fingerprint and token in its keychain. A Mac it was paired with
   before is only forgotten once the new pairing has succeeded. If the paired Mac stops answering
   (its address or port changed), the phone browses `_specialise._tcp` for an advert whose `fp`
   equals the pinned fingerprint, checks `/phone/hello` there over the pinned connection, and saves
   the new address. The advert only suggests where to look; the pinned certificate decides trust.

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
