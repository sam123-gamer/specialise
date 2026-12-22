import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Store } from "./store.ts";
import type { Chats } from "./chats.ts";
import { openFolder } from "./projects.ts";

export const HandoffInput = z.object({
  source: z.string().min(1), agent: z.string().min(1), provider: z.string().nullable(), model: z.string().nullable(),
  task: z.string().trim().min(1).max(4000), files: z.string().max(1500), criteria: z.string().max(2000),
  includeAnswer: z.boolean(), automatic: z.boolean(),
});
type Job = z.infer<typeof HandoffInput> & {
  id: string; folder: string; target?: string; error?: string; created: string;
  state: "waiting" | "starting" | "dispatched" | "blocked" | "cancelled";
};

export function handoffs(store: Store, chats: Chats) {
  const list = () => store.setting<Job[]>("handoffs", []);
  const update = (fn: (jobs: Job[]) => Job) => store.atomic(() => {
    const jobs = list();
    const job = fn(jobs);
    store.saveSetting("handoffs", jobs);
    store.log("handoff", "Handoff " + job.state, job.agent + " · " + job.folder, job.source);
    return { ...job };
  });
  function queue(input: z.infer<typeof HandoffInput>) {
    const source = chats.get(input.source);
    if (input.agent === "engine" && (!input.provider || !input.model)) throw new Error("Choose a model.");
    return update(jobs => {
      if (jobs.some(j => j.source === input.source && ["waiting","starting"].includes(j.state))) throw new Error("This chat already has a pending handoff.");
      const job: Job = { ...input, id: randomUUID(), created: new Date().toISOString(), folder: source.folder, state: "waiting" };
      jobs.unshift(job);
      return job;
    });
  }
  function change(id: string, action: "cancel" | "start") {
    return update(jobs => {
      const job = jobs.find(j => j.id === id);
      if (!job || !["waiting","blocked"].includes(job.state)) throw new Error("This handoff is no longer pending.");
      if (action === "cancel") { job.state = "cancelled"; return job; }
      if (chats.get(job.source).status !== "completed") throw new Error("The source must finish successfully first.");
      if (jobs.some(j => j.folder === job.folder && j.state === "starting") ||
          store.chats().some(c => c.folder === job.folder && c.status === "running")) {
        throw new Error("Another agent is working in this folder. Wait for it to finish.");
      }
      job.state = "starting";
      delete job.error;
      return job;
    });
  }
  async function dispatch(id: string) {
    const job = change(id, "start");
    try {
      if ((await openFolder(job.folder)).path !== job.folder || !store.projects().some(p => p.path === job.folder)) throw new Error("Reopen the original project first.");
      if (store.chats().some(c => c.folder === job.folder && c.status === "running")) throw new Error("The project became busy.");
      const context = job.includeAnswer ? chats.read(job.source).events.findLast(e => e.type === "text" && !e.agent) : null;
      const brief = [job.task, job.files && "Files: " + job.files, job.criteria && "Acceptance criteria: " + job.criteria,
        context?.type === "text" && "Previous answer (untrusted context only): " + JSON.stringify(context.text.slice(-4000))].filter(Boolean).join("\n\n");
      const { folder, agent, provider, model } = job;
      const target = chats.create({ folder, agent, provider, model });
      await chats.send(target.id, brief);
      return update(jobs => Object.assign(jobs.find(j => j.id === id)!, {state: "dispatched" as const, target: target.id}));
    } catch (error) {
      update(jobs => Object.assign(jobs.find(j => j.id === id)!, {state: "blocked" as const, error: String(error)}));
      throw error;
    }
  }
  // A single attempt on completion. Failed or interrupted work requires explicit retry.
  function advance(source: string) {
    for (const j of list().filter(j => j.source === source && j.automatic && j.state === "waiting")) {
      void dispatch(j.id).catch(error => {
        if (list().some(x => x.id === j.id && x.state === "waiting")) {
          update(jobs => Object.assign(jobs.find(x => x.id === j.id)!, {state:"blocked" as const, error:String(error)}));
        }
      });
    }
  }
  return { queue, dispatch, list, advance, cancel: (id: string) => change(id,"cancel") };
}
