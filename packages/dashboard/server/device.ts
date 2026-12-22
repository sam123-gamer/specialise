import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { basename } from "node:path";
import { commandEnvironment } from "@specialise/engine";
import { z } from "zod";
import { openFolder } from "./projects.ts";
import { Terminals } from "./terminal.ts";
import type { Store } from "./store.ts";

const execute = promisify(execFile);
async function output(command: string, args: string[], timeout = 4000) {
  return (await execute(command, args, { timeout, maxBuffer: 2_000_000, env: commandEnvironment() })).stdout;
}
export function processes(raw: string) {
  return raw.split("\n").flatMap(line => {
    const match = line.match(/^\s*(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/);
    if (!match) return [];
    return [{ pid: Number(match[1]), cpu: Number(match[2]), memory: Number(match[3])*1024, name: basename(match[4]!) }];
  }).sort((a,b) => b.cpu-a.cpu || b.memory-a.memory);
}
export function listeners(raw: string) {
  let pid = 0, name = "";
  return raw.split("\n").flatMap(line => {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    if (line.startsWith("c")) name = line.slice(1);
    return line.startsWith("n") && pid ? [{pid,name,address:line.slice(1)}] : [];
  });
}
export async function inspectHost() {
  if (process.platform !== "darwin") throw new Error("Process inspection currently requires macOS.");
  const [tasks, ports] = await Promise.all([
    output("/bin/ps", ["-axo","pid=,pcpu=,rss=,comm="]).then(processes).catch(() => null),
    output("/usr/sbin/lsof", ["-nP","-iTCP","-sTCP:LISTEN","-Fpcn"]).then(listeners).catch(() => null)
  ]);
  return {tasks,ports};
}

const id = z.string().regex(/^[0-9a-f]{64}$/);
const container = z.object({ ID:id, Names:z.string(), Image:z.string(), State:z.string(), Ports:z.string() });
const docker = (args: string[]) => output("docker", ["--host","unix:///var/run/docker.sock",...args], args[0] === "stop" ? 25000 : 5000);
export async function containers(run = docker) {
  const data = await run(["ps","--all","--no-trunc","--format","{{json .}}"]);
  return data.split("\n").filter(Boolean).map(line => container.parse(JSON.parse(line)));
}
export const DockerAction = z.object({id, action:z.enum(["start","stop"]), confirmed:z.literal(true)});
export async function switchContainer(input: z.infer<typeof DockerAction>, run = docker) {
  const current = (await containers(run)).find(row => row.ID === input.id);
  if (!current || !(input.action === "start" ? ["created","exited"].includes(current.State) : current.State === "running")) {
    throw new Error("The container changed. Refresh before trying again.");
  }
  await run([input.action,input.id]);
  return current.Names;
}

export const ServiceAction = z.discriminatedUnion("action", [
  z.object({action:z.literal("start"), folder:z.string(), script:z.enum(["dev","start","preview"]), confirmed:z.literal(true)}),
  z.object({action:z.literal("stop"), id:z.string().uuid(), confirmed:z.literal(true)})
]);

export function deviceServices(store: Store) {
  const jobs = new Terminals({ timeoutMs: 86400000, broadcast() {}, log(kind,title,_detail,key) { store.log(kind,title,key); } });
  const keys = new Set<string>();
  const list = () => [...keys].flatMap(key => {
    const job = jobs.latest(key);
    return job ? [{ ...job, output:job.output.slice(-4000) }] : [];
  });
  async function change(input: z.infer<typeof ServiceAction>) {
    if (input.action === "stop") {
      const key = [...keys].find(k => jobs.latest(k)?.id === input.id);
      if (!key || jobs.latest(key)?.ended !== null) throw new Error("This service is no longer running.");
      jobs.stop(key);
      return;
    }
    const {folder,script} = input;
    if (!store.projects().some(p => p.path === folder) || (await openFolder(folder)).path !== folder) throw new Error("Open the project first.");
    const key = folder + ":" + script;
    jobs.run(key,folder,"npm run " + script);
    keys.add(key);
  }
  return {list,change};
}
