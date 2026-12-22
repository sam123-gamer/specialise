import { readFromService, type FromService } from "./messages.ts";

/** Lets `max` things through in any `windowMs`, so a busy page or service can't flood the Mac with prompts. */
export function limiter(max: number, windowMs: number, now: () => number = Date.now): () => boolean {
  let times: number[] = [];
  return () => {
    const at = now();
    times = times.filter((time) => at - time < windowMs);
    if (times.length >= max) return false;
    times.push(at);
    return true;
  };
}

/** At most one sign-in notification every 30 seconds, and three links opened every 10. */
export const codeLimit = (now?: () => number) => limiter(1, 30_000, now);
export const linkLimit = (now?: () => number) => limiter(3, 10_000, now);

interface Channel {
  on(event: "message", listener: (raw: unknown) => void): unknown;
}

/**
 * Listens for the service's messages for as long as it lives. "ready" and "failed" settle the start-up;
 * "code" can arrive at any time after, so the listener is never taken off.
 */
export function listenToService(child: Channel, handlers: {
  code(code: string, minutes: number): void;
  ready(port: number): void;
  failed(message: string): void;
}): void {
  child.on("message", (raw) => {
    const reply: FromService | null = readFromService(raw);
    if (reply?.type === "code") handlers.code(reply.code, reply.minutes);
    else if (reply?.type === "ready") handlers.ready(reply.port);
    else if (reply?.type === "failed") handlers.failed(reply.message);
  });
}
