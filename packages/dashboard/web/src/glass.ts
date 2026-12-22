/**
 * The script half of the glass material (the rest is styles/glass.css): the drifting colour behind the page,
 * the highlight that follows the pointer, and the refracting lens for Chromium. Wired once, in main.tsx.
 */

/** Glass that catches the light. Keep in step with the highlight rules in glass.css. */
const LIT = ".button, .send, .card, .glass, .glass-pill";
const SVG = "http://www.w3.org/2000/svg";

export function startGlass(): void {
  const ambient = document.createElement("div");
  ambient.className = "ambient";
  ambient.setAttribute("aria-hidden", "true");
  ambient.append(...Array.from({ length: 3 }, () => document.createElement("i")));
  document.body.prepend(ambient);
  addLens();
  follow();
}

/** One write a frame, however fast the pointer reports. Custom properties are set through the CSSOM, which the page's protection allows. */
function follow(): void {
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let latest: PointerEvent | undefined;
  let frame = 0;
  const paint = () => {
    frame = 0;
    if (!latest || !(latest.target instanceof Element)) return;
    // The button under the pointer and the card holding it are both lit.
    for (let lit = latest.target.closest<HTMLElement>(LIT); lit; lit = lit.parentElement?.closest<HTMLElement>(LIT) ?? null) {
      const box = lit.getBoundingClientRect();
      lit.style.setProperty("--mx", `${Math.round(latest.clientX - box.left)}px`);
      lit.style.setProperty("--my", `${Math.round(latest.clientY - box.top)}px`);
    }
  };
  document.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch" || still.matches) return;
    latest = event;
    frame ||= requestAnimationFrame(paint);
  }, { passive: true });
}

/**
 * Bends what's behind thick glass. Only Chromium draws an SVG filter in backdrop-filter, while others accept
 * the syntax and then draw nothing, so @supports alone can't tell: userAgentData is there only in Chromium.
 */
function addLens(): void {
  if (!("userAgentData" in navigator) || !CSS.supports("backdrop-filter", "url(#glass-lens)")) return;
  const make = (name: string, attributes: Record<string, string>) => {
    const element = document.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
    return element;
  };
  const svg = make("svg", { class: "glass-defs", "aria-hidden": "true", width: "0", height: "0" });
  const filter = make("filter", { id: "glass-lens", x: "0", y: "0", width: "100%", height: "100%", "color-interpolation-filters": "sRGB" });
  filter.append(
    make("feTurbulence", { type: "fractalNoise", baseFrequency: "0.008 0.012", numOctaves: "2", seed: "7", result: "noise" }),
    make("feDisplacementMap", { in: "SourceGraphic", in2: "noise", scale: "28", xChannelSelector: "R", yChannelSelector: "G" }),
  );
  svg.append(filter);
  document.body.append(svg);
  document.documentElement.dataset.lens = "";
}
