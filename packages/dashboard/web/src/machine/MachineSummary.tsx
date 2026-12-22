import type { MachineScan } from "../../../shared/machine.ts";
import { gib } from "./format.ts";
import "./machine.css";

/** What the scan found, as plain facts. */
export function MachineSummary({ scan }: { scan: MachineScan }) {
  const { hardware: h } = scan;
  const cores = h.cores.performance !== null && h.cores.efficiency !== null
    ? `${h.cores.total} (${h.cores.performance} performance, ${h.cores.efficiency} efficiency)` : String(h.cores.total);
  const rows: [string, string][] = [
    ["Computer", h.model],
    ["Chip", h.chip],
    ["Cores", cores],
    ...(h.gpuCores ? [["Graphics cores", String(h.gpuCores)] as [string, string]] : []),
    ["Memory", gib(h.memory)],
    ["Storage", `${gib(scan.disk.free)} free of ${gib(scan.disk.total)}`],
    ["System", `${scan.system.name} ${scan.system.version}`.trim()],
    ...h.displays.map((d, i): [string, string] => [i ? `Display ${i + 1}` : "Display", d]),
    ...(scan.battery ? [["Battery", `${scan.battery.percent}%${scan.battery.charging ? ", charging" : ""}`] as [string, string]] : []),
  ];
  return <dl className="machine-facts">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}
