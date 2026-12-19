/**
 * Checks that every provider's address still answers like a chat API. It sends
 * no key and no real prompt, so a refusal such as 401 is the expected answer.
 */
import { CATALOG, settingsFor, type CatalogEntry } from "../src/index.ts";

async function check(entry: CatalogEntry): Promise<string | null> {
  const url = settingsFor(entry).reduce((base, name) => base.replace(`{${name}}`, "0".repeat(32)), entry.baseURL);
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(`${url}/chat/completions`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
        headers: { "content-type": "application/json", authorization: "Bearer not-a-real-key" },
        body: JSON.stringify({ model: "none", messages: [] }),
      });
      const body = await response.text();
      const refused = [400, 401, 402, 403, 422, 429].includes(response.status);
      // Some look for the model before the key, so a missing page may only mean a missing model.
      const listed = response.status === 404 && (await fetch(`${url}/models`, { signal: AbortSignal.timeout(20_000) })).status;
      return refused || listed === 200 || listed === 401 ? null : `${response.status} ${body.slice(0, 100).replace(/\s+/g, " ")}`;
    } catch (error) {
      if (attempt === 2) return String((error as Error).cause ?? error);
    }
  }
}

const queue = CATALOG.filter((entry) => entry.access !== "local");
const total = queue.length;
const problems: string[] = [];
await Promise.all(Array.from({ length: 10 }, async () => {
  for (let entry = queue.shift(); entry; entry = queue.shift()) {
    const problem = await check(entry);
    if (problem !== null) problems.push(`${entry.name}: ${problem}`);
  }
}));
console.log(`${total - problems.length} of ${total} providers answered.`);
for (const problem of problems) console.log(`- ${problem}`);
process.exitCode = problems.length > 0 ? 1 : 0;
