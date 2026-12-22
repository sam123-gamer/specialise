/** Runs in Electron's utility process: the local service, apart from the window so a busy agent never freezes it. */
import type {} from "electron";
import { join } from "node:path";
import { keyStore, loadSettings, settingsPath } from "@specialise/engine";
import { startApp } from "../../dashboard/server/app.ts";
import { CODE_MINUTES, readToService, type FromService } from "./messages.ts";

type App = Awaited<ReturnType<typeof startApp>>;

const port = process.parentPort;
const say = (message: FromService) => port.postMessage(message);
let app: App | null = null;
let stopping = false;

async function start(secret: string, wanted: number, data: string, web: string): Promise<void> {
  const path = settingsPath();
  const options = { database: join(data, "specialise.db"), keys: keyStore(), settings: await loadSettings(path), settingsPath: path, secret, web,
    // Until email is set up, a sign-in code goes to main as a notification. It is never logged.
    printMail: (_email: unknown, code?: string) => {
      if (code) say({ type: "code", code, minutes: CODE_MINUTES });
    },
  };
  try {
    app = await startApp({ ...options, port: wanted });
  } catch (error) {
    // The port used last time is taken, perhaps by the terminal launcher, so any free one will do.
    if (wanted === 0 || (error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    app = await startApp({ ...options, port: 0 });
  }
  say({ type: "ready", port: app.port });
}

async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await app?.close().catch((error: unknown) => console.error(error));
  say({ type: "stopped" });
  process.exit(0);
}

port.on("message", ({ data }) => {
  const message = readToService(data);
  if (message?.type === "start" && app === null) {
    start(message.secret, message.port, message.data, message.web).catch((error: unknown) => {
      say({ type: "failed", message: error instanceof Error ? error.message : String(error) });
      process.exit(1);
    });
  } else if (message?.type === "stop") void stop();
});
