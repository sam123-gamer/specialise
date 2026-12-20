/** How far below the fold a block is made ready, as a share of the view. Nothing is hidden outside this band. */
const BAND = 0.5;
const EASE = "cubic-bezier(.25,.1,.25,1)";
/** These ask for an answer or change as you watch, so they're never faded. */
const LIVE = ".approval, .chat, [aria-live]";

/** Blocks already shown. React reuses elements, so this outlives any one page. */
const shown = new WeakSet<Element>();
/** Pages already opened since the app loaded. Motion greets you once, then keeps out of the way. */
const visited = new Set<string>();
const still = matchMedia("(prefers-reduced-motion: reduce)");

/** A page's sections and cards. A wrapper that only lays cards out counts as its cards. */
function blocks(scroller: HTMLElement): HTMLElement[] {
  return [...scroller.querySelectorAll<HTMLElement>(":scope > .page > *")].flatMap((part) => {
    const cards = part.matches(".card") ? [] : [...part.querySelectorAll<HTMLElement>(":scope > .card")];
    return cards.length > 1 ? cards : part.matches("dialog, [popover]") ? [] : [part];
  });
}

/** Reveals a page's parts gently as they first scroll into view, on the first visit only. Returns a way to stop. */
export function startReveal(scroller: HTMLElement): () => void {
  const first = !visited.has(location.pathname);
  visited.add(location.pathname);
  const stops = [edge(scroller), ...(first ? [reveal(scroller)] : [])];
  return () => stops.forEach((stop) => stop());
}

/** The bar above gains an edge once the page has scrolled under it. */
function edge(scroller: HTMLElement): () => void {
  const bar = scroller.parentElement?.querySelector<HTMLElement>(":scope > .bar");
  const scrolled = () => void bar?.toggleAttribute("data-scrolled", scroller.scrollTop > 2);
  scroller.addEventListener("scroll", scrolled, { passive: true });
  scrolled();
  return () => {
    scroller.removeEventListener("scroll", scrolled);
    bar?.removeAttribute("data-scrolled");
  };
}

function reveal(scroller: HTMLElement): () => void {
  const opened = performance.now();
  // Blocks waiting just below the fold, each held at the first frame of its entrance.
  const held = new Map<Element, Animation>();

  const release = (block: Element) => {
    held.get(block)?.cancel();
    held.delete(block);
  };
  const finish = (block: Element) => {
    release(block);
    shown.add(block);
    near.unobserve(block);
    seen.unobserve(block);
  };

  // Scrolling faster than this notices only means a block is simply there, never that it's missing.
  const near = new IntersectionObserver((entries) => {
    const fold = scroller.getBoundingClientRect().bottom;
    for (const { target, isIntersecting, boundingClientRect } of entries) {
      if (shown.has(target)) continue;
      if (!isIntersecting) release(target);
      else if (boundingClientRect.top < fold || still.matches || target.querySelector(LIVE) || target.matches(LIVE)) finish(target);
      else if (!held.has(target)) {
        const entrance = target.animate([{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }], { duration: 500, easing: EASE, fill: "backwards" });
        entrance.pause();
        held.set(target, entrance);
        seen.observe(target);
      }
    }
  }, { root: scroller, rootMargin: `0px 0px ${BAND * 100}% 0px` });

  const seen = new IntersectionObserver((entries) => {
    const view = scroller.getBoundingClientRect();
    const rows = new Map<number, number>();
    for (const { target, isIntersecting, boundingClientRect: { top } } of entries) {
      const entrance = held.get(target);
      if (!isIntersecting || !entrance) continue;
      held.delete(target); // So finishing leaves the entrance to play out.
      finish(target);
      // Already well into view means a jump, and a jump should land on something to read.
      if (top < view.top + view.height * 0.5) { entrance.cancel(); continue; }
      const place = rows.get(Math.round(top)) ?? 0;
      rows.set(Math.round(top), place + 1);
      entrance.effect?.updateTiming({ delay: Math.min(place, 3) * 45 });
      entrance.play();
    }
  }, { root: scroller, rootMargin: "0px 0px -20px 0px" });

  const look = () => {
    const fresh = blocks(scroller).filter((block) => !shown.has(block) && !held.has(block));
    if (fresh.length === 0) return;
    const { bottom } = scroller.getBoundingClientRect();
    const opening = performance.now() - opened < 1500 && !still.matches;
    for (const block of fresh) {
      if (block.getBoundingClientRect().top >= bottom) near.observe(block);
      else {
        finish(block);
        if (opening && !block.querySelector(LIVE) && !block.matches(LIVE)) block.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
      }
    }
  };
  // Data often arrives after the page opens.
  const changes = new MutationObserver(look);
  changes.observe(scroller, { childList: true, subtree: true });

  const showAll = () => [...held.keys()].forEach(finish);
  const focused = ({ target }: FocusEvent) => {
    for (const block of held.keys()) if (block.contains(target as Node)) finish(block);
  };
  let place = scroller.scrollTop;
  const scrolled = () => {
    if (Math.abs(scroller.scrollTop - place) > scroller.clientHeight / 3) showAll(); // A jump, as with the End key.
    place = scroller.scrollTop;
  };

  scroller.addEventListener("scroll", scrolled, { passive: true });
  scroller.addEventListener("focusin", focused);
  addEventListener("beforeprint", showAll);
  look();

  return () => {
    changes.disconnect();
    near.disconnect();
    seen.disconnect();
    [...held.keys()].forEach(release);
    scroller.removeEventListener("scroll", scrolled);
    scroller.removeEventListener("focusin", focused);
    removeEventListener("beforeprint", showAll);
  };
}
