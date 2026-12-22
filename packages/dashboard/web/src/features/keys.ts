/** The keyboard shortcuts, in one place so the "?" list can't drift from what the keys do. */

export const JUMPS: readonly (readonly [key: string, path: string, name: string])[] = [
  ["d", "", "Dashboard"], ["n", "needs-you", "Needs you"], ["w", "workbench", "Workbench"], ["m", "memory", "Shared memory"],
  ["t", "tools", "Tools"], ["p", "deploys", "Deploys"], ["o", "domains", "Domains"], ["c", "connections", "Connections"],
  ["f", "handoffs", "Handoffs"], ["v", "device", "Device"], ["a", "account", "Account"], ["r", "rules", "Rules"], ["h", "history", "History"],
];

export type Command = { run: "go"; path: string } | { run: "task" } | { run: "search" } | { run: "help" };

/** What one key does. `after` says whether "g" was pressed just before. */
export function press(after: boolean, key: string): { after: boolean; command?: Command } {
  if (after) {
    const jump = JUMPS.find(([letter]) => letter === key.toLowerCase());
    if (jump) return { after: false, command: { run: "go", path: `/${jump[1]}` } };
  }
  if (key === "g") return { after: true };
  if (key === "n") return { after: false, command: { run: "task" } };
  if (key === "/") return { after: false, command: { run: "search" } };
  if (key === "?") return { after: false, command: { run: "help" } };
  return { after: false };
}
