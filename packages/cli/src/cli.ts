#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { CATALOG, keyStore, loadSettings, OpenAICompatibleProvider, settingsPath } from "@specialise/engine";
import { App } from "./app.ts";
import { Screen } from "./screen.ts";

const HELP = `Usage: npm run engine -- [options]

  --theme dark|light  Choose a palette (default: dark eucalyptus)
  --cwd <folder>      Project to work in (default: where you ran this)
  --provider <name>   Go straight to a provider, such as ollama or groq
  --base-url <url>    Use any other OpenAI-compatible address, with --model
  --model <name>      The model to use with --base-url
  --list              List every provider, then exit
  --help              Show this

It remembers your last model. --base-url reads its key from SPECIALISE_API_KEY.`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const { values } = (() => {
  try {
    return parseArgs({
      options: {
        theme: { type: "string" },
        cwd: { type: "string", default: process.env.INIT_CWD ?? process.cwd() },
        provider: { type: "string" },
        model: { type: "string" },
        "base-url": { type: "string" },
        list: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    return fail(`${(error as Error).message}\n\n${HELP}`);
  }
})();

if (values.help) {
  console.log(HELP);
  process.exit(0);
}
if (values.list) {
  for (const { id, name, access, note } of CATALOG) {
    console.log(`${id.padEnd(22)} ${access.padEnd(6)} ${name}${note ? `. ${note}` : ""}`);
  }
  process.exit(0);
}
if (values.provider !== undefined && values.provider !== "anthropic" && !CATALOG.some(({ id }) => id === values.provider)) {
  fail(`There's no provider called ${values.provider}. Use --list to see them.`);
}
if (values["base-url"] !== undefined && values.model === undefined) fail("--base-url needs --model too.");
if (!process.stdin.isTTY || !process.stdout.isTTY) fail("SPECIALISE needs a terminal window to run in.");

let folder: string;
try {
  folder = realpathSync(values.cwd);
} catch {
  fail(`There's no folder at ${values.cwd}.`);
}

const path = settingsPath();
const theme = values.theme ?? process.env.SPECIALISE_THEME ?? "dark";
if (theme !== "dark" && theme !== "light") fail("Use --theme dark or --theme light.");
const screen = new Screen(process.stdin, process.stdout, { theme });
const app = new App({
  folder, display: screen, keys: keyStore(), settings: await loadSettings(path), settingsPath: path,
  quit() {
    screen.close();
    process.exit(0);
  },
});

// Leave the terminal usable whatever happens.
for (const name of ["uncaughtException", "unhandledRejection"] as const) {
  process.on(name, (error: unknown) => {
    screen.close();
    console.error(error);
    process.exit(1);
  });
}
for (const name of ["SIGTERM", "SIGHUP"] as const) process.on(name, () => void app.quit());

screen.open({
  key: (key) => app.press(key),
  paste: (text) => app.paste(text),
  resize: () => app.draw(),
  hangUp: () => void app.quit(),
});
app.drawNow();

if (values["base-url"] !== undefined) {
  const key = process.env.SPECIALISE_API_KEY;
  const provider = new OpenAICompatibleProvider({ baseURL: values["base-url"], ...(key ? { apiKey: key } : {}) });
  app.useDirect(provider, provider.id, values.model as string);
} else if (values.provider !== undefined) app.openProvider(values.provider);
else await app.restore();
