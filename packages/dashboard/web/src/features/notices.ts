/** What the notification centre holds. Kept in this browser. */

export interface Notice {
  /** The same thing told twice has the same id, so it's listed once. */
  id: string;
  tone: "ask" | "good" | "bad" | "info";
  text: string;
  /** Milliseconds. */
  at: number;
  /** Where to go for more. */
  to?: string;
  read: boolean;
}

export const KEEP = 50;
const SLOT = "specialise-notices";

export const add = (list: readonly Notice[], notice: Omit<Notice, "read">): readonly Notice[] =>
  list.some(({ id }) => id === notice.id) ? list : [{ ...notice, read: false }, ...list].slice(0, KEEP);

export const readAll = (list: readonly Notice[]): readonly Notice[] =>
  list.some(({ read }) => !read) ? list.map((one) => ({ ...one, read: true })) : list;

export const unread = (list: readonly Notice[]): number => list.filter(({ read }) => !read).length;

/** What was saved, leaving out anything that isn't a notice. */
export function parse(saved: string | null): Notice[] {
  try {
    const list: unknown = JSON.parse(saved ?? "[]");
    if (!Array.isArray(list)) return [];
    return list.filter((one): one is Notice => typeof one?.id === "string" && typeof one.text === "string" && typeof one.at === "number"
      && typeof one.read === "boolean" && ["ask", "good", "bad", "info"].includes(one.tone)
      && (one.to === undefined || (typeof one.to === "string" && one.to.startsWith("/") && !one.to.startsWith("//")))).slice(0, KEEP);
  } catch {
    return [];
  }
}

let list: readonly Notice[] | null = null;
const listeners = new Set<() => void>();

export function notices(): readonly Notice[] {
  if (list === null) {
    try { list = parse(localStorage.getItem(SLOT)); } catch { list = []; }
  }
  return list;
}

function keep(next: readonly Notice[]): void {
  if (next === list) return;
  list = next;
  try { localStorage.setItem(SLOT, JSON.stringify(next)); } catch { /* It still shows until the page closes. */ }
  for (const listener of listeners) listener();
}

export const notify = (notice: Omit<Notice, "read">): void => keep(add(notices(), notice));
export const markRead = (): void => keep(readAll(notices()));
export const clearNotices = (): void => keep([]);
export function watchNotices(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
