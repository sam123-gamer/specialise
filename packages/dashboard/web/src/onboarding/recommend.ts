import type { MachineScan } from "../../../shared/machine.ts";
import type { SignIn } from "../../../shared/signins.ts";
import type { ProviderInfo } from "../../../shared/types.ts";

export interface Recommendation {
  /** What kind of default this is. An agent can't be set as the model default, so it's only noted. */
  kind: "local" | "agent" | "connected" | "free";
  label: string;
  provider?: string;
  model?: string;
  /** Why this one was chosen, in plain words. */
  reason: string;
  /** Who pays. */
  cost: string;
}

const GB = 1e9;

/** Picks a default from what's on this computer. Local first when the memory allows, then a signed-in agent or provider, then a free one. */
export function recommend(scan: MachineScan | null, signIns: SignIn[] | null, providers: ProviderInfo[] | null, wantsLocal = false): Recommendation {
  const memory = scan?.hardware.memory ?? 0;
  const models = scan?.ollama.models ?? [];
  if (scan && models.length > 0 && (memory >= 16 * GB || wantsLocal)) {
    // The biggest model that leaves room for everything else.
    const fits = models.filter(({ size }) => size <= memory * 0.5).sort((a, b) => b.size - a.size)[0] ?? [...models].sort((a, b) => a.size - b.size)[0]!;
    return {
      kind: "local", label: `${fits.name} on this Mac`, provider: "ollama", model: fits.name,
      reason: `Ollama is installed with ${models.length === 1 ? "this model" : `${models.length} models`}, and this Mac has ${Math.round(memory / GB)} GB of memory. It runs here, so nothing leaves the computer.`,
      cost: "Free. It uses your Mac's power.",
    };
  }
  const agent = signIns?.find(({ kind, signedIn }) => kind === "agent" && signedIn);
  if (agent) {
    return {
      kind: "agent", label: agent.name,
      reason: `You're already signed in to ${agent.name}${agent.account ? ` as ${agent.account}` : ""}, so it can start with no setup.`,
      cost: agent.billing,
    };
  }
  const ready = providers?.find(({ connected, id }) => connected !== null && id !== "ollama");
  if (ready) return { kind: "connected", label: ready.name, provider: ready.id, reason: `${ready.name} is already connected on this computer.`, cost: "Billed by " + ready.name + " to the key you gave it." };
  return {
    kind: "free", label: "Kilo free models", provider: "kilo", model: "kilo-auto/free",
    reason: "Nothing here is signed in yet, and Kilo works with no account. It has a shared limit, and free models may log prompts, so switch when you sign in somewhere.",
    cost: "Free, with a shared limit.",
  };
}
