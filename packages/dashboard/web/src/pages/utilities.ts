// These utilities are deliberately pure browser operations. Never persist the editor contents.
export interface Utility {
  group: string;
  name: string;
  example: string;
  run(text: string): string | Promise<string>;
}
const catalog: Utility[] = [];
function category(group: string, defaultExample: string) {
  return (name: string, run: Utility["run"], example = defaultExample) => catalog.push({ group, name, example, run });
}
const check = (condition: unknown, error: string) => { if (!condition) throw new Error(error); };
const pretty = (value: unknown) => JSON.stringify(value, null, 2);
const lines = (s: string) => s.split(/\r\n?|\n/);
const bytes = (s: string) => new TextEncoder().encode(s);
function object(s: string): Record<string, unknown> {
  const value = JSON.parse(s);
  check(value && typeof value === "object" && !Array.isArray(value), "Use a JSON object.");
  return value;
}
const json = category("Data", '{"project":"Atlas","active":true,"stages":["build","test"]}');
json("Format JSON", s => pretty(JSON.parse(s)));
json("Minify JSON", s => JSON.stringify(JSON.parse(s)));
json("Sort JSON keys", s => JSON.stringify(JSON.parse(s), (_, v) => v && typeof v === "object" && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v, 2));
json("List JSON keys", s => Object.keys(object(s)).join("\n"));
json("JSON to query string", s => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(object(s))) {
    for (const v of Array.isArray(value) ? value : [value]) {
      check(!v || typeof v !== "object", "Use simple values or arrays of simple values.");
      params.append(key, String(v));
    }
  }
  return params.toString();
});
json("JSON array to NDJSON", s => {
  const array = JSON.parse(s);
  check(Array.isArray(array), "Use a JSON array.");
  return array.map((v: unknown) => JSON.stringify(v)).join("\n");
}, '[{"port":80},{"port":443}]');
json("NDJSON to JSON", s => pretty(lines(s).filter(line => line.trim()).map(line => JSON.parse(line))), '{"port":80}\n{"port":443}');
json("Lines to JSON array", s => pretty(lines(s)), "build\ntest\ndeploy");
json("TSV to JSON", s => {
  const [first, ...rows] = lines(s);
  const keys = first!.split("\t");
  check(keys.every(Boolean) && new Set(keys).size === keys.length, "Provide distinct column headings.");
  return pretty(rows.filter(Boolean).map((row, index) => {
    const values = row.split("\t");
    check(keys.length === values.length, "Check the column count in row " + (index + 2));
    return Object.fromEntries(keys.map((k, i) => [k, values[i]]));
  }));
}, "app\tport\napi\t3000\nweb\t4174");
json("JSON rows to CSV", s => {
  const rows: Record<string, unknown>[] = JSON.parse(s);
  check(Array.isArray(rows) && rows.every(row => row && typeof row === "object" && !Array.isArray(row)), "Use an array of JSON objects.");
  const fields = [...new Set(rows.flatMap(row => Object.keys(row)))];
  check(fields.length * rows.length <= 100_000, "Use fewer rows or columns.");
  const csv = (row: unknown[]) => row.map(v => {
    const raw = typeof v === "string" ? v : JSON.stringify(v) ?? "";
    const cell = typeof v === "string" && /^[\s]*[=+\-@]/.test(raw) ? "'" + raw : raw;
    return '"' + cell.replaceAll('"', '""') + '"';
  }).join(",");
  return [csv(fields), ...rows.map(row => csv(fields.map(k => Object.hasOwn(row, k) ? row[k] : "")))].join("\r\n");
}, '[{"app":"web","port":4174},{"app":"api","port":3000}]');

const web = category("Web", "https://example.com/demo?q=hello+world&utm_source=docs#start");
web("Inspect URL", s => {
  const { protocol, hostname, port, pathname, searchParams, hash } = new URL(s);
  return pretty({ protocol, hostname, port, pathname, parameters: [...searchParams], hash });
});
web("Remove tracking parameters", s => {
  const url = new URL(s);
  for (const k of new Set(url.searchParams.keys())) if (/^(utm_.*|fbclid|gclid|msclkid)$/i.test(k)) url.searchParams.delete(k);
  return url.href;
});
web("Query string to JSON", s => {
  const output: Record<string, string[]> = Object.create(null);
  for (const [k, v] of new URLSearchParams(s)) (output[k] ??= []).push(v);
  return pretty(output);
}, "?tag=test&tag=tools&q=local");
web("Sort query parameters", s => {
  const params = new URLSearchParams(s);
  params.sort();
  return params.toString();
}, "z=zip&a=atlas");
web("Extract web links", s => s.match(/https?:\/\/[^\s<>"']+/gi)?.join("\n") ?? "", "See https://example.org or https://example.com");
web("Extract email addresses", s => s.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi)?.join("\n") ?? "", "Support <team@example.org>");
web("Escape HTML", s => s.replaceAll("&", "&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;"), '<div title="Atlas">R&D</div>');
web("Escape regex literals", s => s.replace(/[.*+?^$()|[\]\\]/g, "\\$&"), "index.ts (v2)");
web("Quote shell argument", s => "'" + s.replaceAll("'", "'\\''") + "'", "It's a file.txt");
web("Parse HTTP headers", s => pretty(lines(s).filter(Boolean).map(line => {
  const i = line.indexOf(":");
  check(i > 0, "Enter one HTTP header per line.");
  return [line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim()];
})), "Accept: application/json\nCache-Control: no-cache");

const encoding = category("Encoding", "Café & tea");
const fromBytes = (data: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(data);
const hex = (data: Uint8Array) => Array.from(data, n => n.toString(16).padStart(2,"0")).join("");
encoding("URL encode component", encodeURIComponent);
encoding("URL decode component", decodeURIComponent, "Caf%C3%A9%20%26%20tea");
encoding("Base64 encode", s => btoa(Array.from(bytes(s), c => String.fromCharCode(c)).join("")));
encoding("Base64 decode", s => fromBytes(Uint8Array.from(atob(s), c => c.charCodeAt(0))), "Q2Fmw6k=");
encoding("Text to hex", s => hex(bytes(s)));
encoding("Hex to text", s => {
  const clean = s.replace(/\s/g, "");
  check(/^(?:[a-f0-9]{2})+$/i.test(clean), "Use pairs of hexadecimal digits.");
  return fromBytes(Uint8Array.from(clean.match(/../g)!, n => parseInt(n,16)));
}, "43 61 66 c3 a9");
encoding("Unicode code points", s => Array.from(s, c => "U+" + c.codePointAt(0)!.toString(16).padStart(4, "0").toUpperCase()).join(" "));
encoding("JSON string escape", s => JSON.stringify(s));
encoding("JSON string unescape", s => {
  const result = JSON.parse(s);
  check(typeof result === "string", "Use a quoted JSON string.");
  return result;
}, '"line 1\\nline 2"');
encoding("Normalize Unicode NFC", s => s.normalize("NFC"), "Cafe\u0301");
for (const algorithm of ["SHA-256", "SHA-384", "SHA-512"]) {
  encoding(algorithm + " checksum", async s => hex(new Uint8Array(await crypto.subtle.digest(algorithm, bytes(s)))));
}

const text = category("Text", "Green River project");
const words = (s: string) => s.replace(/([\p{Ll}])(\p{Lu})/gu, "$1 $2").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
const initial = (s: string) => s.replace(/^./u, c => c.toUpperCase());
text("Text statistics", s => pretty({ words: s.match(/\S+/g)?.length ?? 0, codePoints: [...s].length, bytes: bytes(s).length, lines: s ? lines(s).length : 0 }));
text("Word frequency", s => {
  const counts = new Map<string, number>();
  for (const w of words(s)) counts.set(w, (counts.get(w) ?? 0) + 1);
  return [...counts].sort((a,b) => b[1] - a[1]).map(([w,n]) => n + "\t" + w).join("\n");
}, "test deploy test build test");
text("Uppercase", s => s.toUpperCase());
text("Lowercase", s => s.toLowerCase());
text("Title case", s => words(s).map(initial).join(" "));
text("Slug / kebab-case", s => words(s).join("-"));
text("snake_case", s => words(s).join("_"));
text("camelCase", s => words(s).map((w,i) => i ? initial(w) : w).join(""));
text("PascalCase", s => words(s).map(initial).join(""));
text("Collapse whitespace", s => s.trim().replace(/\s+/g, " "), "Green    River\n project");
text("Strip diacritics", s => s.normalize("NFD").replace(/\p{M}/gu, ""), "Café déjà vu");

const rows = category("Lines", "web\n api \n\nedge\nweb");
rows("Sort lines", s => lines(s).sort().join("\n"));
rows("Natural sort", s => lines(s).sort(new Intl.Collator("en", { numeric: true }).compare).join("\n"), "test10\ntest2\ntest1");
rows("Reverse lines", s => lines(s).reverse().join("\n"));
rows("Remove duplicate lines", s => [...new Set(lines(s))].join("\n"));
rows("Find duplicate lines", s => {
  const seen = new Set<string>(), duplicates = new Set<string>();
  for (const line of lines(s)) (seen.has(line) ? duplicates : seen).add(line);
  return [...duplicates].join("\n");
});
rows("Trim lines", s => lines(s).map(row => row.trim()).join("\n"));
rows("Remove blank lines", s => lines(s).filter(line => line.trim()).join("\n"));
rows("Number lines", s => lines(s).map((line,i) => (i+1) + ". " + line).join("\n"));
rows("Markdown checklist", s => lines(s).filter(line => line.trim()).map(line => "- [ ] " + line.trim()).join("\n"));

const convert = category("Numbers & time", "255");
convert("Decimal to binary", s => BigInt(s).toString(2));
convert("Decimal to hexadecimal", s => BigInt(s).toString(16));
convert("Hexadecimal to decimal", s => BigInt("0x" + s.trim().replace(/^0x/i, "")).toString(), "ff");
convert("Binary to decimal", s => BigInt("0b" + s.trim().replace(/^0b/i, "")).toString(), "11111111");
convert("Number summary", s => {
  const nums = s.trim().split(/[\s,]+/).map(Number).sort((a,b) => a-b);
  check(s.trim() && nums.every(Number.isFinite), "Enter numbers separated by spaces or commas.");
  const n = nums.length, sum = nums.reduce((a,b) => a+b,0);
  return pretty({ count: n, min: nums[0], max: nums[n-1], sum, mean: sum/n, median: (nums[Math.floor((n-1)/2)]! + nums[Math.floor(n/2)]!)/2 });
}, "12, 45, 32, 16");
convert("Bytes to IEC units", s => {
  const n = Number(s);
  check(Number.isFinite(n) && n >= 0, "Use a nonnegative number of bytes.");
  return ["KiB","MiB","GiB","TiB"].map((unit,i) => (n/1024**(i+1)) + " " + unit).join("\n");
}, "134217728");
convert("Unix seconds to UTC", s => new Date(Number(s)*1000).toISOString(), "1700000000");
convert("ISO date to Unix seconds", s => {
  const ms = Date.parse(s);
  check(Number.isFinite(ms), "Use an ISO date and time.");
  return String(Math.floor(ms/1000));
}, "2026-01-01T00:00:00Z");
convert("Time zones", s => {
  const date = new Date(s);
  return ["UTC","America/Los_Angeles","America/New_York","Europe/London","Asia/Kolkata","Asia/Tokyo"].map(timeZone =>
    timeZone + "  " + date.toLocaleString("en-GB", { timeZone })).join("\n");
}, "2026-01-01T00:00:00Z");
convert("Hex colour to RGB", s => {
  const clean = s.trim().replace(/^#/,"");
  check(/^(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(clean), "Use a three or six digit hex colour.");
  return "rgb(" + (clean.length === 3 ? clean.replace(/./g, "$&$&") : clean).match(/../g)!.map(n => parseInt(n,16)).join(", ") + ")";
}, "#5b9085");
convert("RGB to hex colour", s => {
  const rgb = s.replace(/^rgb\((.+)\)$/i, "$1").split(/,\s*|\s+/).map(Number);
  check(rgb.length === 3 && rgb.every(n => Number.isInteger(n) && n >= 0 && n < 256), "Use three numbers from 0 to 255.");
  return "#" + hex(Uint8Array.from(rgb));
}, "91, 144, 133");

const generate = category("Generate", "");
generate("UUID v4", () => crypto.randomUUID());
generate("Current ISO timestamp", () => new Date().toISOString());
generate("Current Unix seconds", () => String(Math.floor(Date.now()/1000)));
generate("Random 32-byte hex", () => hex(crypto.getRandomValues(new Uint8Array(32))));
export const utilities: readonly Utility[] = catalog;
