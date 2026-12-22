import { useEffect, useState } from "react";
import type { MachineSample } from "../../../shared/machine.ts";
import { call } from "../api.ts";
import { hear } from "../state.ts";
import { gib, percent, rate } from "./format.ts";
import "./machine.css";

const ASK_EVERY = 10_000, KEEP = 30;

/** Asks the server to keep sampling while this is on screen and the tab is visible, and keeps the last readings. */
export function useMachine(): { sample: MachineSample | null; cpu: number[] } {
  const [sample, setSample] = useState<MachineSample | null>(null);
  const [cpu, setCpu] = useState<number[]>([]);
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const ask = () => void call("watchMachine", {}).then((watch) => {
      if (watch.sample) setSample((old) => old ?? watch.sample);
    }, () => {});
    const begin = () => { if (!timer) { ask(); timer = setInterval(ask, ASK_EVERY); } };
    const end = () => { if (timer) clearInterval(timer); timer = null; };
    const visibility = () => (document.hidden ? end() : begin());
    const stop = hear((message) => {
      if (message.type !== "machine") return;
      setSample(message.sample);
      setCpu((old) => [...old, message.sample.cpu].slice(-KEEP));
    });
    document.addEventListener("visibilitychange", visibility);
    if (!document.hidden) begin();
    return () => { stop(); end(); document.removeEventListener("visibilitychange", visibility); };
  }, []);
  return { sample, cpu };
}

function Meter({ label, value, text, tone }: { label: string; value: number | null; text: string; tone?: "warm" }) {
  return <div className="meter-row">
    <span className="meter-label">{label}</span>
    <div className="meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value === null ? undefined : Math.round(value)} aria-valuetext={text}>
      <i className={tone} style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%` }} />
    </div>
    <b className="meter-text">{text}</b>
  </div>;
}

function Spark({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const step = 100 / (KEEP - 1), offset = (KEEP - points.length) * step;
  const d = points.map((v, i) => `${i ? "L" : "M"}${(offset + i * step).toFixed(1)} ${(28 - Math.min(100, v) * 0.26).toFixed(1)}`).join("");
  return <svg className="spark" viewBox="0 0 100 30" preserveAspectRatio="none" role="img" aria-label={`Processor use over the last ${points.length * 2} seconds`}><path d={d} /></svg>;
}

/** Live meters for processor, graphics, memory, network, disk and battery. */
export function MachineLive() {
  const { sample, cpu } = useMachine();
  if (!sample) return <div className="machine-live" aria-busy="true"><p className="machine-quiet">Reading this computer…</p></div>;
  const used = sample.memory.total ? (sample.memory.used / sample.memory.total) * 100 : 0;
  const diskUsed = sample.disk.total ? ((sample.disk.total - sample.disk.free) / sample.disk.total) * 100 : 0;
  return <div className="machine-live">
    <Meter label="Processor" value={sample.cpu} text={percent(sample.cpu)} tone={sample.cpu > 85 ? "warm" : undefined} />
    <Spark points={cpu} />
    <Meter label="Graphics" value={sample.gpu} text={sample.gpu === null ? "Not available" : percent(sample.gpu)} />
    <Meter label="Memory" value={used} text={`${gib(sample.memory.used)} of ${gib(sample.memory.total)}`} tone={used > 90 ? "warm" : undefined} />
    <Meter label="Disk" value={diskUsed} text={`${gib(sample.disk.free)} free`} tone={diskUsed > 90 ? "warm" : undefined} />
    {sample.battery && <Meter label="Battery" value={sample.battery.percent} text={`${sample.battery.percent}%${sample.battery.charging ? ", charging" : ""}`} />}
    <div className="meter-row net"><span className="meter-label">Network</span><b>Down {rate(sample.network.down)}</b><b>Up {rate(sample.network.up)}</b></div>
    <p className="machine-quiet">Load {sample.load.map((n) => n.toFixed(2)).join(", ")}. Updates while this page is open.</p>
  </div>;
}
