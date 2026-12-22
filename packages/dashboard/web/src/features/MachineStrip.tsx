import { useSyncExternalStore } from "react";
import { useMachine } from "../machine/MachineLive.tsx";
import { Link } from "../parts.tsx";

const wide = matchMedia("(min-width: 901px)");
const useWide = () => useSyncExternalStore(
  (listener) => { wide.addEventListener("change", listener); return () => wide.removeEventListener("change", listener); }, () => wide.matches,
);

/** How busy this computer is, in the top bar. Only read while the bar is on screen and the tab is visible. */
export function MachineStrip() {
  return useWide() ? <Meters /> : null;
}

function Meters() {
  const { sample } = useMachine();
  if (!sample) return null;
  const memory = sample.memory.total ? (sample.memory.used / sample.memory.total) * 100 : 0;
  const meter = (label: string, name: string, value: number) => (
    <span className="mini" role="meter" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value)}>
      <span aria-hidden="true">{label}</span>
      <span className="mini-track" aria-hidden="true"><i data-warm={value > 85 || undefined} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} /></span>
      <b aria-hidden="true">{Math.round(value)}%</b>
    </span>
  );
  return (
    <Link to="/device" className="strip" title="This computer. Open Device for more.">
      {meter("CPU", "Processor use", sample.cpu)}
      {meter("Mem", "Memory use", memory)}
    </Link>
  );
}
