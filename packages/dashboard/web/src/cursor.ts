/**
 * A pointer that takes the shape of what it's over, as on iPadOS. Two parts share one layer:
 * the ring is always exactly where the mouse is, and the glow settles on the thing you'd click.
 * Only the glow is ever animated into place, so aim never lags.
 */

export interface Box { x: number; y: number; w: number; h: number }
/** Top left, top right, bottom right, bottom left. */
export type Corners = [number, number, number, number];

/** Small things are wrapped and the ring shrinks to a dot. Big ones get a fainter glow, and the ring stays. */
export const wraps = ({ w, h }: Box): boolean => w <= 280 && h <= 64;

export const holds = ({ x, y, w, h }: Box, px: number, py: number): boolean => px >= x && px <= x + w && py >= y && py <= y + h;

export const grow = ({ x, y, w, h }: Box, by: number): Box => ({ x: x - by, y: y - by, w: w + by * 2, h: h + by * 2 });

export function overlap(a: Box, b: Box): Box {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) };
}

/** A CSS corner radius in pixels, never more than half the shorter side, which is how 999px makes a pill. */
export function radius(css: string, { w, h }: Box): number {
  const size = Number.parseFloat(css) || 0;
  return Math.min(css.trim().split(" ")[0]?.endsWith("%") ? (size / 100) * Math.min(w, h) : size, w / 2, h / 2);
}

/** Corners that follow a rounded container where the two meet, so the first row of a list doesn't poke out of it. */
export function tuck(box: Box, corners: Corners, outer: Box, outerCorners: Corners): Corners {
  const left = box.x - outer.x;
  const top = box.y - outer.y;
  const right = outer.x + outer.w - box.x - box.w;
  const bottom = outer.y + outer.h - box.y - box.h;
  const gaps = [Math.max(left, top), Math.max(right, top), Math.max(right, bottom), Math.max(left, bottom)];
  return corners.map((own, i) => Math.max(own, (outerCorners[i] ?? 0) - Math.max(0, gaps[i] ?? 0))) as Corners;
}

/** How far to move towards a target in `ms`, the same at any frame rate. */
export const step = (ms: number, tau: number): number => 1 - Math.exp(-ms / tau);

const RING = 18;
const DOT = 8;
const CONTROLS = "a[href], tr.opens, button, summary, select, label, [role=button], [role=tab], [role=option], [role=menuitem], [role=switch], input[type=checkbox], input[type=radio], input[type=button], input[type=submit], input[type=file], input[type=range], input[type=color]";
const FIELDS = "input, textarea, [contenteditable]:not([contenteditable=false])";
/** Reading text, where a bar makes selecting easier than a ring. */
const PROSE = "p, pre, code, blockquote";

type Over =
  | { kind: "plain" | "native" }
  | { kind: "text"; height: number }
  | { kind: "control"; on: HTMLElement; shape: HTMLElement; box: Box; corners: Corners; covered: boolean };

/** Shapes the pointer to whatever is under it. Returns a way to stop. */
export function startCursor(): () => void {
  if (!("showPopover" in HTMLElement.prototype)) return () => {};
  const able = matchMedia("(hover: hover) and (pointer: fine)");
  const plainer = [matchMedia("(forced-colors: active)"), matchMedia("(prefers-contrast: more)")];
  let end: (() => void) | undefined;
  const check = () => {
    const wanted = able.matches && !plainer.some(({ matches }) => matches);
    if (wanted && !end) end = run();
    else if (!wanted) { end?.(); end = undefined; }
  };
  const watched = [able, ...plainer];
  for (const media of watched) media.addEventListener("change", check);
  check();
  return () => {
    for (const media of watched) media.removeEventListener("change", check);
    end?.();
  };
}

function run(): () => void {
  const root = document.documentElement;
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const layer = document.createElement("div");
  const glow = document.createElement("i");
  const ring = document.createElement("b");
  layer.className = "pointer";
  layer.setAttribute("aria-hidden", "true");
  layer.popover = "manual"; // The top layer, or a dialog would cover it.
  layer.append(glow, ring);
  document.body.append(layer);

  let x = 0, y = 0;
  let on = false; // Ours is showing and the native one is hidden.
  let resting = false; // Someone is typing, so neither pointer shows until the mouse moves.
  let held = false; // A mouse button is down.
  let over: Over = { kind: "plain" };
  let stale = false; // Something moved, so look again at what's under the mouse.
  let settling = 0; // Keep looking until then, while things slide into place.
  let under: Element | null = null;
  let bars = { x: Infinity, y: Infinity }; // Where the scrollbars under the mouse begin.
  let frame = 0, last = 0;
  const bit = { w: RING, h: RING, press: 1 };
  const spot = { x: 0, y: 0, w: RING, h: RING, r: [RING / 2, RING / 2, RING / 2, RING / 2] as Corners, alpha: 0 };
  const listening = new AbortController();

  /** Nothing here may leave someone without a pointer, so any fault gives the native one back for good. */
  const safely = <T extends unknown[]>(work: (...args: T) => void) => (...args: T) => {
    try { work(...args); } catch (problem) { stop(); console.error(problem); }
  };
  const wake = () => { if (on && !frame) frame = requestAnimationFrame(draw); };
  const raise = () => {
    if (!on) return;
    if (layer.matches(":popover-open")) layer.hidePopover();
    layer.showPopover();
  };
  const hide = () => {
    root.classList.remove("own-pointer");
    resting = false;
    vanish();
  };
  const vanish = () => {
    on = false;
    cancelAnimationFrame(frame);
    frame = last = 0;
    if (layer.matches(":popover-open")) layer.hidePopover();
  };
  const settle = (ms = 500) => { settling = Math.max(settling, performance.now() + ms); stale = true; wake(); };

  const draw = safely((now: number) => {
    frame = 0;
    const gap = last ? Math.min(now - last, 50) : 16; // After a rest there's no last frame to count from.
    last = now;
    if (stale) {
      stale = false;
      look(held ? null : document.elementFromPoint(x, y));
      if (!on) return;
    }
    const instant = still.matches;
    const quick = instant ? 1 : step(gap, 28);
    const ease = instant ? 1 : step(gap, 38);
    const target = over.kind === "control" && !over.covered && (!held || holds(grow(over.box, 8), x, y)) ? over : null;
    const wrap = target !== null && wraps(target.box);

    // The ring. Its place is exact; only its shape is eased.
    const text = over.kind === "text" ? over.height : 0;
    const wide = text ? 3 : wrap ? DOT : RING;
    const high = text || wide;
    bit.w += (wide - bit.w) * ease;
    bit.h += (high - bit.h) * ease;
    ring.className = wide < RING ? "sharp" : "";
    bit.press += ((held ? 0.82 : 1) - bit.press) * quick;
    ring.style.width = `${bit.w.toFixed(2)}px`;
    ring.style.height = `${bit.h.toFixed(2)}px`;
    ring.style.transform = `translate3d(${x - bit.w / 2}px,${y - bit.h / 2}px,0) scale(${bit.press.toFixed(3)})`;

    // The glow. With nothing to settle on, it folds back into the ring.
    const goal = target?.box ?? { x: x - RING / 2, y: y - RING / 2, w: RING, h: RING };
    const corners = target?.corners ?? [RING / 2, RING / 2, RING / 2, RING / 2];
    const alpha = target ? (wrap ? 1 : 0.45) : 0;
    if (spot.alpha < 0.01) {
      // A faint glow fades in where it belongs. A wrapping one grows out of the ring.
      Object.assign(spot, target && !wrap ? goal : { x: x - RING / 2, y: y - RING / 2, w: RING, h: RING });
      spot.r = target && !wrap ? [...corners] as Corners : [RING / 2, RING / 2, RING / 2, RING / 2];
    } else if (!holds(grow(spot, 24), x, y)) {
      // Left behind by a fast move. It starts again from the mouse, never from far away.
      Object.assign(spot, { x: x - RING / 2, y: y - RING / 2, w: RING, h: RING });
    }
    for (const side of ["x", "y", "w", "h"] as const) spot[side] += (goal[side] - spot[side]) * ease;
    spot.r = spot.r.map((r, i) => r + ((corners[i] ?? 0) - r) * ease) as Corners;
    spot.alpha += (alpha - spot.alpha) * quick;
    glow.style.width = `${spot.w.toFixed(2)}px`;
    glow.style.height = `${spot.h.toFixed(2)}px`;
    glow.style.borderRadius = spot.r.map((r) => `${r.toFixed(2)}px`).join(" ");
    glow.style.opacity = spot.alpha.toFixed(3);
    glow.style.transform = `translate3d(${spot.x.toFixed(2)}px,${spot.y.toFixed(2)}px,0) scale(${wrap ? (1 - (1 - bit.press) * 0.2).toFixed(3) : 1})`;

    root.classList.add("own-pointer"); // Only now that ours is drawn.

    const moving = Math.abs(bit.w - wide) + Math.abs(bit.h - high) + Math.abs(bit.press - (held ? 0.82 : 1)) * 10
      + Math.abs(goal.x - spot.x) + Math.abs(goal.y - spot.y) + Math.abs(goal.w - spot.w) + Math.abs(goal.h - spot.h) > 0.2
      || Math.abs(alpha - spot.alpha) > 0.01;
    if (now < settling) stale = true;
    if (moving || stale) wake();
    else last = 0;
  });

  const see = (el: Element) => {
    bars = barsOf(el);
    over = x >= bars.x || y >= bars.y ? { kind: "native" } : read(el, x, y, over.kind === "control" ? over : null);
  };
  /** Looks again at what's under the mouse. Null means the same thing as before, measured again. */
  const look = (found: Element | null) => {
    if (found === null && !held) { hide(); return; }
    const was = over;
    const el = found ?? (over.kind === "control" ? over.on : null);
    if (!el) return;
    see(el);
    if (over.kind === "native") { hide(); return; }
    // When the thing itself moved, as in scrolling, the glow moves with it exactly.
    if (over.kind === "control" && was.kind === "control" && was.on === over.on) {
      spot.x += over.box.x - was.box.x;
      spot.y += over.box.y - was.box.y;
    }
  };

  const move = safely((event: PointerEvent) => {
    if (event.pointerType !== "mouse" || !document.hasFocus()) { hide(); return; }
    // Browsers repeat the last position when the page changes underneath. That isn't the mouse moving.
    if (resting && event.clientX === x && event.clientY === y) return;
    x = event.clientX;
    y = event.clientY;
    held = event.buttons !== 0;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) { hide(); return; } // Dragging past the edge.
    const target = event.target instanceof Element ? event.target : null;
    if (!on) {
      if (!target || (held && !resting)) return;
      see(target);
      if (over.kind === "native") { hide(); return; }
      on = true;
      resting = false;
      spot.alpha = 0;
      bit.w = bit.h = RING;
      bit.press = 1;
      raise();
    } else if (!held && target && (target !== under || x >= bars.x || y >= bars.y || (over.kind === "control" && !holds(over.box, x, y)))) look(target);
    under = target;
    wake();
  });

  const press = safely((event: PointerEvent) => {
    if (event.pointerType !== "mouse") { hide(); return; }
    held = true;
    // The system draws this list and its pointer, and tells the page nothing until it closes.
    if (event.target instanceof Element && event.target.closest("select")) hide();
    wake();
  });
  // As macOS does. The native pointer stays hidden too, so there's none in the way of the words.
  const type = safely(() => { if (on && !held) { vanish(); resting = true; } });
  const lift = safely(() => { held = false; settle(); });
  const changed = safely((records: MutationRecord[]) => {
    if (!on) return;
    const real = records.filter(({ target }) => !layer.contains(target));
    if (real.length === 0) return;
    if (real.some(({ target, attributeName }) => attributeName === "open" && target instanceof HTMLDialogElement && target.open)) { raise(); settle(); }
    stale = true;
    wake();
  });
  const opened = safely((event: Event) => {
    if (!on || event.target === layer) return;
    // This runs just before it opens. The next frame is after it, and before anything is painted.
    requestAnimationFrame(safely(raise));
    settle();
  });

  const { signal } = listening;
  const early = { signal, capture: true, passive: true } as const;
  addEventListener("pointermove", move, early);
  addEventListener("pointerover", move, early);
  addEventListener("pointerdown", press, early);
  addEventListener("pointerup", lift, early);
  addEventListener("beforeinput", type, early);
  addEventListener("pointercancel", hide, early); // Dragging a link hands over to the system.
  addEventListener("dragstart", hide, early);
  addEventListener("contextmenu", (event) => { if (!event.defaultPrevented) hide(); }, { signal });
  addEventListener("blur", (event) => { if (event.target === window) hide(); }, early);
  addEventListener("pagehide", hide, early);
  document.addEventListener("visibilitychange", hide, early);
  root.addEventListener("pointerleave", hide, { signal });
  addEventListener("scroll", () => settle(), early);
  addEventListener("resize", () => settle(), early);
  document.addEventListener("transitionend", ({ target }) => { if (over.kind === "control" && target instanceof Node && target.contains(over.on)) settle(0); }, early);
  document.addEventListener("beforetoggle", opened, early);
  document.addEventListener("toggle", opened, early);
  const changes = new MutationObserver(changed);
  changes.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["open", "class", "disabled", "hidden", "aria-busy"] });

  const stop = () => {
    listening.abort();
    changes.disconnect();
    hide();
    layer.remove();
  };
  return stop;
}

const boxOf = ({ left, top, width, height }: DOMRect): Box => ({ x: left, y: top, w: width, h: height });

function cornersOf(el: Element, box: Box): Corners {
  const css = getComputedStyle(el);
  return [radius(css.borderTopLeftRadius, box), radius(css.borderTopRightRadius, box), radius(css.borderBottomRightRadius, box), radius(css.borderBottomLeftRadius, box)];
}

/** Where an element's classic scrollbars begin. The system always draws its own arrow over them. */
function barsOf(el: Element): { x: number; y: number } {
  const none = { x: Infinity, y: Infinity };
  if (!(el instanceof HTMLElement) || (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth)) return none;
  const { left, top } = el.getBoundingClientRect();
  const thick = el.offsetWidth - el.clientWidth - el.clientLeft * 2 > 2;
  const tall = el.offsetHeight - el.clientHeight - el.clientTop * 2 > 2;
  return { x: thick ? left + el.clientLeft + el.clientWidth : Infinity, y: tall ? top + el.clientTop + el.clientHeight : Infinity };
}

function read(el: Element, x: number, y: number, before: Extract<Over, { kind: "control" }> | null): Over {
  if (el.matches("iframe, embed, object")) return { kind: "native" };
  let on = el.closest<HTMLElement>(CONTROLS);
  // A box with its label is one thing to click. Other labels only point at a field.
  const label = on?.closest("label");
  if (label) on = label.querySelector("input[type=checkbox], input[type=radio]") ? label : on === label ? null : on;
  if (on && !on.matches(":disabled, [aria-disabled=true]") && !on.querySelector(":scope > input:disabled")) {
    return { kind: "control", on, ...measure(on, x, y, before?.on === on ? before.shape : null) };
  }
  if (on) return { kind: "plain" };
  const field = el.closest<HTMLElement>(FIELDS);
  if (field) return field.matches(":disabled") ? { kind: "plain" } : { kind: "text", height: tall(field) };
  const prose = el.closest(PROSE);
  return prose ? { kind: "text", height: tall(prose) } : { kind: "plain" };
}

const tall = (el: Element) => Math.min(30, Math.max(16, Math.round((Number.parseFloat(getComputedStyle(el).fontSize) || 15) * 1.35)));

function measure(on: HTMLElement, x: number, y: number, known: HTMLElement | null): { shape: HTMLElement; box: Box; corners: Corners; covered: boolean } {
  const whole = boxOf(on.getBoundingClientRect());
  const css = getComputedStyle(on);
  // A link that wraps is two pieces. Take the one under the mouse.
  let box = css.display === "inline" ? [...on.getClientRects()].map(boxOf).find((piece) => holds(grow(piece, 1), x, y)) ?? whole : whole;
  // Sometimes the rounded part is a child that fills it, as in a row of choices.
  const shape = known ?? ([on, ...on.querySelectorAll<HTMLElement>(":scope > *")].find((part) => {
    const own = part.getBoundingClientRect();
    return Math.abs(own.width - whole.w) < 3 && Math.abs(own.height - whole.h) < 3 && Number.parseFloat(getComputedStyle(part).borderTopLeftRadius) > 0;
  }) ?? on);
  let corners = cornersOf(shape, box);
  let seen = box;
  if (wraps(box)) {
    const bare = corners[0] === 0;
    if (bare) corners = [6, 6, 6, 6];
    const by = bare ? 4 : 2;
    box = grow(box, by);
    corners = corners.map((r) => r + by) as Corners;
  }
  // Stay inside anything that cuts it off, such as a half-scrolled list.
  for (let outer = on.parentElement; outer && outer !== document.body; outer = outer.parentElement) {
    const { overflowX, overflowY, position } = getComputedStyle(outer);
    if (overflowX !== "visible" || overflowY !== "visible") {
      const edge = boxOf(outer.getBoundingClientRect());
      corners = tuck(box, corners, edge, cornersOf(outer, edge));
      box = overlap(box, edge);
      seen = overlap(seen, edge);
    }
    if (position === "fixed") break;
  }
  return { shape, box, corners, covered: isCovered(on, seen) };
}

/** Whether something else, such as a bar that stays put while the page scrolls, lies over part of this. */
function isCovered(on: HTMLElement, { x, y, w, h }: Box): boolean {
  if (w < 4 || h < 4) return true;
  return [0.08, 0.29, 0.5, 0.71, 0.92].some((across) => [y + 2, y + h - 2].some((down) => {
    const top = document.elementFromPoint(x + w * across, down);
    return top !== null && !on.contains(top) && !top.contains(on);
  }));
}
