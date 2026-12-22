import { ZodError } from "zod";
export function checkLimit(service: string, response: Response): void {
  if (response.status !== 429) return;
  void response.body?.cancel().catch(() => {});
  const value = response.headers.get("retry-after") ?? "";
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  throw new Error(service + " is busy. Try again " + (seconds > 0 ? "in " + seconds + " seconds." : "later."));
}

const MAX_WAIT_S = 10;

/** Sends the request; on a 429 waits and retries once if the service asks for 10 seconds or less. */
export async function sendLimited(service: string, send: () => Promise<Response>): Promise<Response> {
  const first = await send();
  if (first.status !== 429) return first;
  const value = first.headers.get("retry-after") ?? "";
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  if (!(seconds > 0 && seconds <= MAX_WAIT_S)) {
    checkLimit(service, first);
    return first;
  }
  void first.body?.cancel().catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  const second = await send();
  checkLimit(service, second);
  return second;
}

/** A schema failure would otherwise show its JSON on screen: every public method says it plainly instead. */
export function plainShapeErrors(service: string, cls: { prototype: object }): void {
  const proto = cls.prototype as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(proto)) {
    const original = proto[name];
    if (name === "constructor" || typeof original !== "function") continue;
    proto[name] = async function (this: unknown, ...args: unknown[]) {
      try {
        return await (original as (...a: unknown[]) => unknown).apply(this, args);
      } catch (error) {
        if (error instanceof ZodError) throw new Error(`${service} sent an answer in an unknown format.`, { cause: error });
        throw error;
      }
    };
  }
}
