/** A readable summary of what the saver has saved. */
import { optimizationHistory, optimizationStats, type CommandUsage } from "@specialise/engine";

const size = (n: number) => (n < 1000 ? `${n} B` : n < 1e6 ? `${(n / 1000).toFixed(1)} kB` : `${(n / 1e6).toFixed(1)} MB`);
const row = (name: string, u: Omit<CommandUsage, "name">) => {
  const saved = Math.max(0, u.inputBytes - u.outputBytes);
  const share = u.inputBytes ? Math.round((saved / u.inputBytes) * 100) : 0;
  return `  ${name.padEnd(16)} ${String(u.runs).padStart(5)} ${size(u.inputBytes).padStart(10)} ${size(u.outputBytes).padStart(10)} ${size(saved).padStart(10)} ${String(share).padStart(4)}%`;
};
const table = (title: string, rows: CommandUsage[]) =>
  rows.length ? `\n${title}\n  ${"".padEnd(16)} ${"runs".padStart(5)} ${"in".padStart(10)} ${"out".padStart(10)} ${"saved".padStart(10)}\n${rows.map(u => row(u.name, u)).join("\n")}\n` : "";

export function summary(): string {
  const stats = optimizationStats();
  if (!stats.runs) return "No savings recorded yet. Try `spc git log`.\n";
  const { top, days } = optimizationHistory();
  const kinds = stats.byKind.map(k => ({ ...k, name: k.kind }));
  return `Token saver: ${stats.runs} runs
  Output read      ${size(stats.inputBytes)}
  Output passed on ${size(stats.outputBytes)}
  Saved            ${size(stats.savedBytes)} (${stats.inputBytes ? Math.round((stats.savedBytes / stats.inputBytes) * 100) : 0}%), about ${stats.estimatedTokensSaved.toLocaleString("en-US")} tokens at 4 bytes each
` + table("By kind", kinds) + table("Top 5 commands (last 90 days)", top) + table("Last 7 days (UTC)", days);
}

export async function gain(): Promise<void> {
  process.stdout.write(summary());
}
