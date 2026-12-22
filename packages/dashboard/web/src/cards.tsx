import type { ReactNode } from "react";
import { Icon, type IconName } from "./icons.tsx";

/** A white card: title, optional line under it, anything, and an optional footnote. */
export function Card({ title, sub, action, foot, className = "", children }: {
  title?: string; sub?: ReactNode; action?: ReactNode; foot?: ReactNode; className?: string; children: ReactNode;
}) {
  return (
    <section className={`card ${className}`}>
      {title && <header><div><h2>{title}</h2>{sub && <p>{sub}</p>}</div>{action}</header>}
      {children}
      {foot && <footer>{foot}</footer>}
    </section>
  );
}

/** One number with its icon, and a line saying how it compares. */
export function Stat({ label, value, icon, note }: { label: string; value: ReactNode; icon: IconName; note: ReactNode }) {
  return (
    <div className="card stat">
      <div><p>{label}</p><strong className="big-number">{value}</strong></div>
      <span className="tile"><Icon name={icon} /></span>
      <footer>{note}</footer>
    </div>
  );
}
