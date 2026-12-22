#!/usr/bin/env node
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { keyStore, loadSettings, settingsPath } from "@specialise/engine";
import { startApp } from "./app.ts";
import { secureFolder } from "./cli-bridge.ts";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "10467" },
    data: { type: "string", default: join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "specialise") },
    "no-open": { type: "boolean" },
  },
});

const web = join(import.meta.dirname, "..", "web", "dist");
if (!existsSync(join(web, "index.html"))) {
  console.error("The browser dashboard has not been built yet. Open the SPECIALISE Mac app, or run npm run build -w @specialise/dashboard");
  process.exit(1);
}
const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65_535) {
  console.error("--port needs a number from 0 to 65535.");
  process.exit(1);
}

// The first start sets up a database and keys, which takes a few seconds; say so straight away.
if (!process.env.SPECIALISE_SERVICE) console.log("Starting SPECIALISE…");
await secureFolder(values.data);
const secret = randomBytes(32).toString("base64url");
const path = settingsPath();
const app = await startApp({
  database: join(values.data, "specialise.db"), keys: keyStore(), settings: await loadSettings(path), settingsPath: path,
  port, secret, web,
}).catch((error: NodeJS.ErrnoException) => {
  console.error(error.code === "EADDRINUSE" ? `Port ${port} is in use, perhaps by another copy of SPECIALISE. Close it, or add --port 10468.` : error);
  process.exit(1);
});

// The part after # is never sent over the network or written to logs.
const link = `http://127.0.0.1:${app.port}/#key=${secret}`;
// In the background, output goes to a log file, so the link stays out of it.
console.log(process.env.SPECIALISE_SERVICE ? `SPECIALISE is running on port ${app.port}.`
  : `SPECIALISE is running. Open this link, and don't share it:\n\n  ${link}\n\nPress Ctrl+C to stop.`);

/** The system's own way to open a file in the default browser. */
const OPENER: Partial<Record<NodeJS.Platform, [string, string[]]>> = {
  darwin: ["/usr/bin/open", []],
  linux: ["xdg-open", []],
  win32: ["cmd", ["/c", "start", '""']],
};
const opener = OPENER[process.platform];

if (!values["no-open"] && opener) {
  // Other users of this computer can see a command's arguments, so the link goes through a private file.
  const page = join(values.data, "open.html");
  await mkdir(values.data, { recursive: true, mode: 0o700 });
  await writeFile(page, `<!doctype html><meta charset="utf-8"><title>SPECIALISE</title><script>location.replace(${JSON.stringify(link)})</script>`, { mode: 0o600 });
  execFile(opener[0], [...opener[1], page], { windowsHide: true }, () => {});
  // Commands that agents run could read it, so it doesn't stay.
  setTimeout(() => void rm(page, { force: true }), 10_000).unref();
}

let closing = false;
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(name, () => {
    if (closing) process.exit(1);
    closing = true;
    void app.close().finally(() => process.exit(0));
  });
}
