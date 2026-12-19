import type { z } from "zod";
import type { Api } from "../../server/api.ts";
import type { Live } from "../../shared/types.ts";

const SLOT = "specialise-key";

/** The key arrives after # in the link. Keep it for this tab only, and take it out of the address bar. */
const given = new URLSearchParams(location.hash.slice(1)).get("key");
if (given) {
  sessionStorage.setItem(SLOT, given);
  history.replaceState(null, "", location.pathname + location.search);
}
const key = sessionStorage.getItem(SLOT) ?? "";
const headers = { authorization: `Bearer ${key}` };

type Name = keyof Api;
export type Input<N extends Name> = z.input<Api[N]["input"]>;
export type Output<N extends Name> = Awaited<ReturnType<Api[N]["run"]>>;

export class SignedOut extends Error {}

export async function call<N extends Name>(name: N, ...[input]: Record<string, never> extends Input<N> ? [Input<N>?] : [Input<N>]): Promise<Output<N>> {
  let response: Response;
  try {
    response = await fetch(`/api/${name}`, { method: "POST", headers, body: JSON.stringify(input ?? {}) });
  } catch {
    throw new Error("SPECIALISE isn't running. Start it again from the terminal.");
  }
  const body = await response.json();
  if (response.status === 401) throw new SignedOut("This page needs a new link. Open the one shown in the terminal.");
  if (!response.ok) throw new Error((body as { error: string }).error);
  return body as Output<N>;
}

/** Follows what happens, for as long as the service runs. Settles when the connection ends. */
export async function follow(onOpen: () => void, onMessage: (message: Live) => void): Promise<void> {
  const response = await fetch("/api/live", { headers });
  if (response.status === 401) throw new SignedOut();
  if (!response.ok || !response.body) throw new Error("No connection");
  onOpen();
  let buffer = "";
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += value;
    for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (block.startsWith("data: ")) onMessage(JSON.parse(block.slice(6)) as Live);
    }
  }
}
