import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, appendFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseVmStat, parseNetstat, parsePmset, parseIoreg, parseDisplays, parseSystem, parseMeminfo, parseNetDev } from "../server/machine.ts";
import { AgentUsageReader, sources } from "../server/agent-usage.ts";

test("macOS readings parse from real output", () => {
  const vm = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:        23851.\nPages active:      582951.\nPages wired down:  100.\nPages occupied by compressor: 50.\n";
  assert.deepEqual(parseVmStat(vm), { used: (582951 + 100 + 50) * 16384 });
  assert.equal(parseVmStat("nothing"), null);
  const net = [
    "Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll",
    "lo0        16384 <Link#1>                        204119     0  326379576   204119     0  326379576     0",
    "en0        1500  <Link#6>    aa:bb:cc:dd:ee:ff  1000     0  5000    900     0  4000     0",
    "en0        1500  192.168.1     192.168.1.5      1000     -  5000    900     -  4000     -",
    "utun0      1380  <Link#9>                        10     0  70    20     0  80     0",
  ].join("\n");
  assert.deepEqual(parseNetstat(net), { down: 5070, up: 4080 });
  assert.deepEqual(parsePmset("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=24051811)\t51%; discharging; 6:02 remaining present: true"), { percent: 51, charging: false });
  assert.deepEqual(parsePmset(" -InternalBattery-0 (id=1)\t80%; charging; 1:00 remaining present: true"), { percent: 80, charging: true });
  assert.equal(parsePmset("Now drawing from 'AC Power'"), null);
  assert.equal(parseIoreg('"PerformanceStatistics" = {"Device Utilization %"=10,"x"=1}'), 10);
  assert.equal(parseIoreg("none"), null);
  const shown = parseDisplays(JSON.stringify({ SPDisplaysDataType: [{ sppci_cores: "16", spdisplays_ndrvs: [{ _name: "Built-in", _spdisplays_pixels: "3024 x 1986", _spdisplays_resolution: "1512 x 982 @ 120.00Hz" }] }] }));
  assert.deepEqual(shown, { gpuCores: 16, displays: ["Built-in, 3024 × 1986, 120 Hz"] });
  assert.deepEqual(parseDisplays("oops"), { gpuCores: null, displays: [] });
  assert.deepEqual(parseSystem("ProductName:\t\tmacOS\nProductVersion:\t\t27.3\nBuildVersion: 1"), { name: "macOS", version: "27.3" });
});

test("Linux readings parse", () => {
  assert.deepEqual(parseMeminfo("MemTotal:       1000 kB\nMemAvailable:    400 kB\n"), { used: 600 * 1024, total: 1000 * 1024 });
  const dev = "Inter-|   Receive\n face |bytes\n  lo: 5 0 0 0 0 0 0 0 5 0 0 0 0 0 0 0\neth0: 100 1 0 0 0 0 0 0 200 1 0 0 0 0 0 0\n";
  assert.deepEqual(parseNetDev(dev), { down: 100, up: 200 });
});

test("agent usage counts streamed Claude lines once and reads only new lines", async () => {
  const home = await mkdtemp(join(tmpdir(), "usage-"));
  try {
    const dir = join(home, ".claude", "projects", "p");
    await mkdir(dir, { recursive: true });
    const file = join(dir, "s.jsonl");
    const at = new Date().toISOString();
    const line = (id: string, out: number) => JSON.stringify({ type: "assistant", timestamp: at, sessionId: "s1", requestId: "r" + id, message: { id: "m" + id, model: "claude-x", content: [{ type: "text", text: "SECRET" }], usage: { input_tokens: 10, output_tokens: out, cache_creation_input_tokens: 5, cache_read_input_tokens: 100 } } });
    await writeFile(file, [line("1", 1), line("1", 7), line("2", 3)].join("\n") + "\n");
    const reader = new AgentUsageReader({ sources: sources(home, {}).filter((s) => s.id === "claude-code"), debounce: 20 });
    const [first] = await reader.read();
    assert.equal(first!.found, true);
    assert.deepEqual(first!.today, { input: 30, output: 4, cached: 200, requests: 2 });
    assert.equal(first!.sessions, 1);
    assert.ok(!JSON.stringify(first).includes("SECRET"));
    await appendFile(file, line("3", 2) + "\n" + line("2", 3) + "\n");
    const [second] = await reader.read();
    assert.deepEqual(second!.today, { input: 45, output: 6, cached: 300, requests: 3 });
    reader.close();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("Codex token counts use last_token_usage and skip repeats; missing agents are not found", async () => {
  const home = await mkdtemp(join(tmpdir(), "usage-"));
  try {
    const dir = join(home, ".codex", "sessions", "2026", "12", "21");
    await mkdir(dir, { recursive: true });
    const at = new Date().toISOString();
    const count = (total: number) => JSON.stringify({ type: "event_msg", timestamp: at, payload: { type: "token_count", info: { total_token_usage: { total }, last_token_usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 5 } } } });
    await writeFile(join(dir, "rollout-1.jsonl"), [JSON.stringify({ type: "turn_context", payload: { model: "gpt-x" } }), count(1), count(1), count(2)].join("\n") + "\n");
    const reader = new AgentUsageReader({ sources: sources(home, {}) });
    const all = await reader.read();
    reader.close();
    const codex = all.find((a) => a.id === "codex")!;
    assert.deepEqual(codex.today, { input: 80, output: 10, cached: 120, requests: 2 });
    assert.equal(all.find((a) => a.id === "claude-code")!.found, false);
    assert.equal(all.find((a) => a.id === "opencode")!.found, false);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
