import { useSyncExternalStore } from "react";

/** How the page looks. Kept in this browser. */
export interface Prefs {
  theme: "light" | "dark" | "system";
  /** Whether the pointer shapes itself to what's under it. */
  pointer: boolean;
  /** Whether the sidebar is folded down to its icons. */
  narrow: boolean;
  /** Whether single keys, such as "g" and "?", are shortcuts. */
  keys: boolean;
}

const SLOT = "specialise-look";
const dark = matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

function read(): Prefs {
  const prefs: Prefs = { theme: "system", pointer: true, narrow: false, keys: true };
  try {
    const saved = JSON.parse(localStorage.getItem(SLOT) ?? "{}") as Record<string, unknown>;
    if (saved.theme === "dark" || saved.theme === "light") prefs.theme = saved.theme;
    if (saved.pointer === false) prefs.pointer = false;
    if (saved.narrow === true) prefs.narrow = true;
    if (saved.keys === false) prefs.keys = false;
  } catch {
    // Nothing saved, or storage is off. The defaults are fine.
  }
  return prefs;
}

let prefs = read();

function apply(): void {
  document.documentElement.dataset.theme = prefs.theme === "dark" || (prefs.theme === "system" && dark.matches) ? "dark" : "light";
  for (const listener of listeners) listener();
}
apply();
dark.addEventListener("change", apply);

export function setPrefs(change: Partial<Prefs>): void {
  prefs = { ...prefs, ...change };
  try {
    localStorage.setItem(SLOT, JSON.stringify(prefs));
  } catch {
    // It still applies until the page closes.
  }
  apply();
}

export const usePrefs = (): Prefs => useSyncExternalStore(
  (listener) => { listeners.add(listener); return () => void listeners.delete(listener); }, () => prefs,
);
