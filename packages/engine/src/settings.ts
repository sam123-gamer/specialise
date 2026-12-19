import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** What the app remembers between runs. Never keys: those go in the keychain. */
export interface Settings {
  provider?: string;
  model?: string;
  /** Providers the user has connected, to show them first. */
  connected: string[];
  /** Values that provider addresses need, such as an account ID. */
  values: Record<string, string>;
}

export const settingsPath = (): string =>
  join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "specialise", "settings.json");

export async function loadSettings(path: string): Promise<Settings> {
  const settings: Settings = { connected: [], values: {} };
  let saved: Record<string, unknown>;
  try {
    saved = JSON.parse(await readFile(path, "utf8")) ?? {};
  } catch {
    return settings; // First run, or a damaged file. Either way, start fresh.
  }
  const { provider, model, connected, values } = saved;
  if (typeof provider === "string" && typeof model === "string") Object.assign(settings, { provider, model });
  if (Array.isArray(connected)) settings.connected = connected.filter((id) => typeof id === "string");
  if (values && typeof values === "object") {
    for (const [name, value] of Object.entries(values)) if (typeof value === "string") settings.values[name] = value;
  }
  return settings;
}

export async function saveSettings(path: string, settings: Settings): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.new`, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  await rename(`${path}.new`, path);
}
