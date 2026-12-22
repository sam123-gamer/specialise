/** Rules the window follows, kept apart from Electron so they can be tested on their own. */

/** Pages the app can be sent to from its menus. */
export const PLACES = ["/", "/connections", "/device", "/workbench", "/memory", "/tools", "/domains", "/deploys", "/history", "/rules", "/needs-you"] as const;
export type Place = (typeof PLACES)[number];

export const isPlace = (value: unknown): value is Place => typeof value === "string" && (PLACES as readonly string[]).includes(value);

/** The service's own address, the only one the window may load or talk to. */
export const serviceOrigin = (port: number): string => `http://127.0.0.1:${port}`;

const parse = (address: string): URL | null => {
  try {
    return new URL(address);
  } catch {
    return null;
  }
};

/** True when an address is on the local service: same scheme, host and port. */
export function isOwn(address: string, port: number): boolean {
  const url = parse(address);
  return url !== null && url.origin === serviceOrigin(port) && url.username === "" && url.password === "";
}

/** True for requests the page may make: its own pages, files and live updates. */
export function isOwnRequest(address: string, port: number): boolean {
  const url = parse(address);
  if (url === null || url.username !== "" || url.password !== "") return false;
  if (url.host !== `127.0.0.1:${port}`) return false;
  return url.protocol === "http:" || url.protocol === "ws:";
}

/** The address to hand to the default browser, or null when it shouldn't leave the app at all. */
export function outsideLink(address: string): string | null {
  const url = parse(address);
  if (url === null || (url.protocol !== "https:" && url.protocol !== "http:")) return null;
  if (url.username !== "" || url.password !== "" || url.hostname === "") return null;
  return url.href;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState extends Bounds {
  maximized: boolean;
}

export const MIN_WIDTH = 820;
export const MIN_HEIGHT = 560;
const DEFAULT_WIDTH = 1320;
const DEFAULT_HEIGHT = 860;

const whole = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value);

/** Reads a saved window state, or returns null when it's missing or damaged. */
export function readState(value: unknown): WindowState | null {
  if (typeof value !== "object" || value === null) return null;
  const { x, y, width, height, maximized } = value as Record<string, unknown>;
  if (!whole(x) || !whole(y) || !whole(width) || !whole(height) || typeof maximized !== "boolean") return null;
  if (width < 1 || height < 1) return null;
  return { x, y, width, height, maximized };
}

/**
 * Where to put the window: the saved place if enough of it is still on a screen
 * (a display may have been unplugged), otherwise centred on the main screen.
 */
export function placeWindow(saved: WindowState | null, screens: readonly Bounds[], main: Bounds): WindowState {
  const fit = (bounds: Bounds, area: Bounds): Bounds => {
    const width = Math.max(MIN_WIDTH, Math.min(bounds.width, area.width));
    const height = Math.max(MIN_HEIGHT, Math.min(bounds.height, area.height));
    return { ...bounds, width, height };
  };
  if (saved !== null) {
    const area = screens.find((screen) => overlap(saved, screen) >= 0.5 * Math.min(saved.width * saved.height, screen.width * screen.height));
    if (area !== undefined) {
      const sized = fit(saved, area);
      const x = Math.min(Math.max(sized.x, area.x), area.x + area.width - sized.width);
      const y = Math.min(Math.max(sized.y, area.y), area.y + area.height - sized.height);
      return { ...sized, x, y, maximized: saved.maximized };
    }
  }
  const sized = fit({ x: 0, y: 0, width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT }, main);
  return {
    ...sized,
    x: Math.round(main.x + (main.width - sized.width) / 2),
    y: Math.round(main.y + (main.height - sized.height) / 2),
    maximized: saved?.maximized ?? false,
  };
}

function overlap(a: Bounds, b: Bounds): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}
