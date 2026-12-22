import { useEffect, useState } from "react";
import { Switch } from "../parts.tsx";

/** Flips at once, and flips back if the change didn't work. Only for switches that are safe to undo. */
export function OptimisticSwitch({ on, label, change }: { on: boolean; label: string; change(on: boolean): Promise<boolean | void> }) {
  const [wanted, setWanted] = useState<boolean | null>(null);
  // Once the service says the same, its word is the one shown again.
  useEffect(() => { if (wanted === on) setWanted(null); }, [on, wanted]);
  const flip = async (next: boolean) => {
    setWanted(next);
    if (await change(next).catch(() => false) === false) setWanted(null);
  };
  return <Switch label={label} on={wanted ?? on} onChange={(next) => void flip(next)} />;
}
