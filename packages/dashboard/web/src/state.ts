import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ChatEvent, Live, Overview } from "../../shared/types.ts";
import { call, follow, NeedsAccount, onLost, SignedOut, type Input, type Output } from "./api.ts";
import { clearNotices, notify } from "./features/notices.ts";
import { Transcript } from "./transcript.ts";

type Topic = Extract<Live, { type: "changed" }>["what"];
type Download = Extract<Live, { type: "download" }>;

export interface AppState extends Overview {
  connection: "starting" | "open" | "lost" | "signed-out" | "needs-account";
  downloads: Record<string, Download>;
  toast: { text: string; bad: boolean } | null;
}

const EMPTY: AppState = {
  connection: "starting", chats: [], approvals: [], projects: [], keysSaved: true, defaults: { provider: null, model: null, folder: null }, downloads: {}, toast: null,
};
let state: AppState = EMPTY;
const listeners = new Set<() => void>();
const topics = new Map<Topic | "reconnected", Set<() => void>>();
const watchers = new Map<string, Set<(event: ChatEvent) => void>>();

function set(change: Partial<AppState>): void {
  for (const { id, proposal, askedAt } of change.approvals ?? []) {
    notify({ id: `approval:${id}`, tone: "ask", text: `Approval needed: ${proposal.action} ${proposal.target}`.slice(0, 200), at: Date.parse(askedAt), to: "/needs-you" });
  }
  state = { ...state, ...change };
  for (const listener of listeners) listener();
}
const tell = (topic: Topic | "reconnected") => topics.get(topic)?.forEach((run) => run());
const on = <K, V>(map: Map<K, Set<V>>, key: K, value: V) => {
  const all = map.get(key) ?? new Set<V>();
  map.set(key, all.add(value));
  return () => void all.delete(value);
};

/** Hears every live message. The Terminal tab uses it for its output. */
const hearers = new Set<(message: Live) => void>();
export const hear = (listener: (message: Live) => void): (() => void) => {
  hearers.add(listener);
  return () => void hearers.delete(listener);
};

function receive(message: Live): void {
  for (const listener of hearers) listener(message);
  switch (message.type) {
    case "chat": {
      const { chat } = message;
      const others = state.chats.filter(({ id }) => id !== chat.id);
      // Only a task seen running is news when it ends. Stopping one yourself isn't.
      if (state.chats.some(({ id, status }) => id === chat.id && status === "running") && (chat.status === "completed" || chat.status === "failed" || chat.status === "limit")) {
        const good = chat.status === "completed";
        notify({ id: `chat:${chat.id}:${chat.updatedAt}`, tone: good ? "good" : "bad", text: `${good ? "Finished" : "Couldn't finish"}: ${chat.title}`.slice(0, 200), at: Date.now(), to: `/chats/${chat.id}` });
      }
      set({ chats: [message.chat, ...others].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)) });
      break;
    }
    case "chat_removed": set({ chats: state.chats.filter(({ id }) => id !== message.id) }); break;
    case "approvals": set({ approvals: message.approvals }); break;
    case "event": watchers.get(message.chatId)?.forEach((watch) => watch(message.event)); break;
    case "download": set({ downloads: { ...state.downloads, [message.model]: message } }); break;
    case "changed":
      tell(message.what);
      if (message.what === "projects" || message.what === "connections") void refresh();
      break;
  }
}

export async function refresh(): Promise<void> {
  const overview = await call("overview");
  overview.chats.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  set(overview);
}

// The live connection. Each start() replaces the one before, so it starts again cleanly after signing in.
let run = 0;
let current: AbortController | null = null;

/** Follows the service until the page signs out or loses its key, reconnecting when the connection drops. */
export async function start(): Promise<void> {
  const mine = run += 1;
  current?.abort();
  set({ connection: "starting" });
  let failed = 0;
  while (mine === run) {
    const controller = current = new AbortController();
    try {
      await follow(() => {
        refresh().then(() => {
          if (mine !== run) return;
          failed = 0;
          set({ connection: "open" });
          tell("reconnected");
        }, (error: unknown) => {
          // Signing out ends the run by itself. Anything else drops this connection, so the loop tries again.
          if (mine !== run || controller.signal.aborted) return;
          failed += 1;
          if (failed === 3) toast(messageOf(error), true);
          controller.abort();
        });
      }, receive, controller.signal);
    } catch (error) {
      if (mine !== run) return;
      if (error instanceof SignedOut) return stop("signed-out");
      if (error instanceof NeedsAccount) return stop("needs-account");
    }
    if (mine !== run) return;
    set({ connection: "lost" });
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

/** Ends the live connection and forgets what it showed, so the next person to sign in starts clean. */
export function stop(connection: "signed-out" | "needs-account"): void {
  run += 1;
  current?.abort();
  current = null;
  if (state.connection === connection) return;
  clearTimeout(toastTimer);
  clearNotices();
  state = { ...EMPTY, connection };
  for (const listener of listeners) listener();
}
// Any request that finds the key or session gone ends the connection too.
onLost((why) => { if (state.connection !== why) stop(why); });

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useApp = (): AppState => useSyncExternalStore(subscribe, () => state);

let toastTimer = 0;
export function toast(text: string, bad = false): void {
  clearTimeout(toastTimer);
  set({ toast: { text, bad } });
  notify({ id: `toast:${Date.now()}:${text}`, tone: bad ? "bad" : "info", text: text.slice(0, 200), at: Date.now() });
  toastTimer = window.setTimeout(() => set({ toast: null }), bad ? 9000 : 4000);
}
export const dismissToast = () => set({ toast: null });

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Runs something the user asked for. Says what went wrong if it fails, and returns whether it worked. */
export async function attempt(work: () => Promise<unknown>, done?: string): Promise<boolean> {
  try {
    await work();
    if (done) toast(done);
    return true;
  } catch (error) {
    toast(messageOf(error), true);
    return false;
  }
}

/**
 * A tab for an address that isn't known yet. Call it straight from the click, as a browser blocks one opened
 * after waiting. It can be blocked even so, which is why the address is always shown as a link too.
 */
export function openLater(): { show(url: string): void; close(): void } {
  const tab = window.open("", "_blank");
  if (tab) tab.opener = null; // "noopener" would hand back nothing to steer, so the tie is cut here.
  return { show: (url) => { if (tab) tab.location.replace(url); }, close: () => tab?.close() };
}

/** Loads something, and loads it again whenever it changes. Old results stay on screen meanwhile. */
export function useQuery<N extends Parameters<typeof call>[0]>(name: N | null, input: Input<N>, topic?: Topic) {
  const [result, setResult] = useState<{ data?: Output<N>; error?: string; loading: boolean }>({ loading: name !== null });
  const asked = JSON.stringify([name, input]);
  const latest = useRef(0);
  const load = useCallback(async () => {
    const [wanted, value] = JSON.parse(asked) as [N | null, Input<N>];
    if (wanted === null) return;
    const turn = latest.current += 1;
    setResult((old) => ({ ...old, loading: true }));
    try {
      const data = await (call as (name: N, input: Input<N>) => Promise<Output<N>>)(wanted, value);
      if (turn === latest.current) setResult({ data, loading: false });
    } catch (error) {
      if (turn === latest.current) setResult((old) => ({ ...old, error: messageOf(error), loading: false }));
    }
  }, [asked]);
  useEffect(() => {
    setResult({ loading: JSON.parse(asked)[0] !== null });
    void load();
    const focus = () => { if (name === "agents") void load(); };
    window.addEventListener("focus", focus);
    const stops = [() => window.removeEventListener("focus", focus), on(topics, "reconnected", load), ...(topic ? [on(topics, topic, load)] : [])];
    return () => {
      latest.current += 1;
      for (const stop of stops) stop();
    };
  }, [load, topic, asked]);
  return { ...result, reload: load };
}

/** A chat's conversation, kept up to date. */
export function useTranscript(chatId: string): { transcript: Transcript | null; error: string | null } {
  const [, redraw] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<Transcript | null>(null);
  useEffect(() => {
    let closed = false;
    let timer = 0;
    const draw = () => {
      timer ||= window.setTimeout(() => {
        timer = 0;
        redraw((n) => n + 1);
      }, 40);
    };
    const load = async () => {
      // Listen first, so nothing is missed between reading the past and following the present.
      const early: ChatEvent[] = [];
      let transcript: Transcript | null = null;
      const stop = on(watchers, chatId, (event: ChatEvent) => {
        if (!transcript) return void early.push(event);
        transcript.apply(event);
        draw();
      });
      stops.push(stop);
      try {
        const { events, n } = await call("readChat", { id: chatId });
        if (closed) return;
        const next = new Transcript();
        for (const event of events) next.apply(event);
        for (const event of early) if (event.n > n) next.apply(event);
        transcript = next;
        current.current = next;
        setError(null);
        draw();
      } catch (problem) {
        if (!closed) setError(messageOf(problem));
      }
    };
    const stops: (() => void)[] = [];
    const begin = () => {
      for (const stop of stops.splice(0)) stop();
      void load();
    };
    current.current = null;
    begin();
    const stopTopic = on(topics, "reconnected", begin);
    return () => {
      closed = true;
      clearTimeout(timer);
      stopTopic();
      for (const stop of stops) stop();
    };
  }, [chatId]);
  return { transcript: current.current, error };
}

// The address bar

const pathListeners = new Set<() => void>();
export function go(path: string): void {
  if (path !== location.pathname + location.search) history.pushState(null, "", path);
  arrive();
}
function arrive(): void {
  for (const listener of pathListeners) listener();
  const main = document.querySelector("main");
  main?.focus({ preventScroll: true }); // So the keyboard and screen readers start on the new page.
  main?.scrollTo(0, 0);
  scrollTo(0, 0); // On very short screens the whole window scrolls instead.
}
addEventListener("popstate", arrive);
export const usePath = (): string[] => useSyncExternalStore(
  (listener) => { pathListeners.add(listener); return () => void pathListeners.delete(listener); },
  () => location.pathname + location.search,
).replace(/\?.*/s, "").split("/").filter(Boolean).map(decodeURIComponent);
