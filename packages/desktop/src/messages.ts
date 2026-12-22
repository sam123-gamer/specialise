/** What the window's process and the service's process say to each other. */
export type ToService =
  | { type: "start"; secret: string; port: number; data: string; web: string }
  | { type: "stop" };

export type FromService =
  | { type: "ready"; port: number }
  | { type: "failed"; message: string }
  | { type: "stopped" }
  /** A sign-in code for the person at this Mac, shown as a notification. Nothing else may go in it. */
  | { type: "code"; code: string; minutes: number };

/** How long an emailed code works. */
export const CODE_MINUTES = 10;

const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export function readToService(value: unknown): ToService | null {
  if (!object(value)) return null;
  if (value.type === "stop") return { type: "stop" };
  const { secret, port, data, web } = value;
  if (value.type !== "start" || typeof secret !== "string" || typeof data !== "string" || typeof web !== "string") return null;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65_535) return null;
  return { type: "start", secret, port, data, web };
}

export function readFromService(value: unknown): FromService | null {
  if (!object(value)) return null;
  if (value.type === "stopped") return { type: "stopped" };
  if (value.type === "code") {
    const { code, minutes } = value;
    if (typeof code !== "string" || !/^\d{6}$/.test(code)) return null;
    if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > 60) return null;
    return { type: "code", code, minutes };
  }
  if (value.type === "failed") return { type: "failed", message: typeof value.message === "string" ? value.message : "Unknown problem." };
  const { port } = value;
  if (value.type === "ready" && typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65_535) return { type: "ready", port };
  return null;
}
