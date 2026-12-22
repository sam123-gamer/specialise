/** Small day-by-day charts. One series, drawn to the width they're given. */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

export interface DayPoint { day: string; value: number }

const HEIGHT = 168, TOP = 10, BOTTOM = 26, RIGHT = 20;
/** Room a label needs: a weekday, and a date. */
const LABEL = { bars: 36, line: 46 };

const dateOf = (day: string) => new Date(`${day}T12:00`);
const weekday = new Intl.DateTimeFormat("en", { weekday: "short" });
const short = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
const long = new Intl.DateTimeFormat("en", { weekday: "short", month: "short", day: "numeric" });
const full = new Intl.NumberFormat("en");
const compact = new Intl.NumberFormat("en", { notation: "compact" });

/** Whole, round steps from zero to just above the largest value. */
export function ticksFor(max: number): number[] {
  const rough = Math.max(1, max / 4);
  const size = 10 ** Math.floor(Math.log10(rough));
  const step = size * ([1, 2, 5, 10].find((times) => times * size >= rough) ?? 10);
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const watch = new ResizeObserver(([entry]) => { if (entry) setWidth(Math.floor(entry.contentRect.width)); });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, []);
  return [ref, width] as const;
}

interface Series {
  kind: "bars" | "line";
  name: string;
  /** One and many, such as ["task", "tasks"]. */
  unit: readonly [string, string];
  /** Oldest first. The last one is today. */
  points: DayPoint[];
}

export function DayChart({ empty, ...series }: Series & { empty: string }) {
  return series.points.some(({ value }) => value > 0) ? <Plot {...series} /> : <div className="chart nothing"><p>{empty}</p></div>;
}

function Plot({ kind, name, unit, points }: Series) {
  const [ref, width] = useWidth();
  const [picked, setPicked] = useState<number | null>(null);
  const fade = `fade${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const last = points.length - 1;
  const say = (value: number) => `${full.format(value)} ${value === 1 ? unit[0] : unit[1]}`;
  const dayName = (i: number) => (i === last ? "Today" : long.format(dateOf(points[i]?.day ?? "")));

  const ticks = ticksFor(Math.max(...points.map(({ value }) => value)));
  const top = ticks.at(-1) ?? 1;
  const scale = top < 10_000 ? full : compact;
  const left = Math.max(...ticks.map((tick) => scale.format(tick).length)) * 7 + 12;
  const inner = Math.max(0, width - left - RIGHT), floor = HEIGHT - BOTTOM;
  const gap = kind === "bars" ? inner / points.length : inner / Math.max(1, last);
  const x = (i: number) => left + (kind === "bars" ? gap * (i + 0.5) : gap * i);
  const y = (value: number) => floor - (value / top) * (floor - TOP);
  const every = [1, 2, 3, 4, 7, 14].find((days) => days * gap >= LABEL[kind]) ?? 28;

  const pick = (event: PointerEvent) => {
    const at = event.clientX - event.currentTarget.getBoundingClientRect().left - left;
    setPicked(Math.min(last, Math.max(0, kind === "bars" ? Math.floor(at / gap) : Math.round(at / gap))));
  };
  const move = (event: KeyboardEvent) => {
    const from = picked ?? last;
    const keys: Record<string, number> = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: last };
    const to = keys[event.key];
    if (event.key === "Escape") setPicked(null);
    if (to === undefined) return;
    event.preventDefault();
    setPicked(Math.min(last, Math.max(0, to)));
  };
  const shown = picked === null ? undefined : points[picked];
  const spoken = picked ?? last;
  const line = points.map(({ value }, i) => `${i === 0 ? "M" : "L"}${x(i)} ${y(value)}`).join("");

  return (
    <div className="chart">
      <div ref={ref} className="plot" tabIndex={0} role="slider" aria-label={`${name}, day by day`} aria-valuemin={0} aria-valuemax={last} aria-valuenow={spoken}
        aria-valuetext={`${dayName(spoken)}, ${say(points[spoken]?.value ?? 0)}`}
        onKeyDown={move} onPointerMove={pick} onPointerDown={pick} onBlur={() => setPicked(null)}
        onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) setPicked((now) => now ?? last); }}
        onPointerLeave={({ pointerType }) => { if (pointerType === "mouse") setPicked(null); }}>
        {width > 0 && (
          <svg width={width} height={HEIGHT} aria-hidden="true">
            {ticks.map((tick) => (
              <g key={tick}>
                <line className={tick === 0 ? "grid base" : "grid"} x1={left} x2={width} y1={Math.round(y(tick)) + 0.5} y2={Math.round(y(tick)) + 0.5} />
                <text x={left - 10} y={y(tick)} dy=".35em" textAnchor="end">{scale.format(tick)}</text>
              </g>
            ))}
            {points.map(({ day }, i) => (last - i) % every === 0 && (
              <text key={day} x={x(i)} y={HEIGHT - 5} textAnchor="middle">{i === last ? "Today" : (kind === "bars" ? weekday : short).format(dateOf(day))}</text>
            ))}
            {kind === "bars" ? points.map(({ day, value }, i) => value > 0 && <path key={day} className={i === picked ? "column on" : "column"} d={column(x(i), y(value), floor, Math.min(24, gap * 0.56))} />) : (
              <>
                {/* A faint blue fade under the line: it shows the shape without competing with it. */}
                <defs><linearGradient id={fade} x1="0" x2="0" y1="0" y2="1"><stop offset="0" className="fade-top" /><stop offset="1" className="fade-bottom" /></linearGradient></defs>
                <path className="wash" fill={`url(#${fade})`} d={`${line}L${x(last)} ${floor}L${x(0)} ${floor}Z`} />
                {picked !== null && <line className="cross" x1={x(picked)} x2={x(picked)} y1={TOP} y2={floor} />}
                <path className="line" d={line} />
                <circle className="dot" cx={x(spoken)} cy={y(points[spoken]?.value ?? 0)} r="5" />
              </>
            )}
          </svg>
        )}
        {shown && picked !== null && (
          <div className="tip" style={{ left: Math.min(width - 62, Math.max(62, x(picked))), top: y(shown.value) - 14 }}><b>{say(shown.value)}</b><span>{dayName(picked)}</span></div>
        )}
      </div>
      <div className="unseen">
        <table>
          <caption>{name}, day by day</caption>
          <thead><tr><th scope="col">Day</th><th scope="col">{name}</th></tr></thead>
          <tbody>{points.map(({ day, value }, i) => <tr key={day}><th scope="row">{dayName(i)}</th><td>{full.format(value)}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

/** A bar with rounded top corners and a square foot. */
function column(middle: number, top: number, floor: number, width: number): string {
  const r = Math.min(4, floor - top, width / 2), from = middle - width / 2, to = middle + width / 2;
  return `M${from} ${floor}V${top + r}Q${from} ${top} ${from + r} ${top}H${to - r}Q${to} ${top} ${to} ${top + r}V${floor}Z`;
}
