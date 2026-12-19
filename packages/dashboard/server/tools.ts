import { defineTool, type Tool } from "@specialise/engine";
import { z } from "zod";
import type { Chat } from "../shared/types.ts";
import { ChangeInput, describe, type Dns } from "./dns.ts";
import type { Services } from "./services.ts";
import { projectName } from "./vercel.ts";

/** What agents can do with the services you've connected. Keys stay here; agents only see results. */
export function serviceTools(services: Services, dns: Dns, chat: Chat): Tool[] {
  const tools: Tool[] = [];
  if (services.connected("cloudflare")) {
    tools.push(
      defineTool({
        name: "list_dns_records",
        description: "List the DNS records of a domain the user has on Cloudflare, with the ids needed to draft changes.",
        input: z.object({ domain: z.string().min(1).describe("The domain, such as example.com") }),
        async prepare({ domain }) {
          return {
            proposal: { action: "dns", target: domain, preview: `List DNS records for ${domain}`, reversible: true },
            async execute() {
              const zone = await services.zoneFor(domain);
              const records = await services.cloudflare().records(zone.id);
              return records.map(({ id, type, name, content, ttl, proxied, priority }) =>
                `${id} ${type} ${name} ${priority === undefined ? "" : `${priority} `}${content} ttl=${ttl === 1 ? "auto" : ttl}${proxied ? " proxied" : ""}`).join("\n") || "There are no records.";
            },
          };
        },
      }),
      defineTool({
        name: "draft_dns_changes",
        description: "Draft DNS changes for the user to review in SPECIALISE. This doesn't change anything live: only the user can apply a draft. Say so when you report back.",
        input: z.object({ domain: z.string().min(1), changes: z.array(ChangeInput).min(1).max(50) }),
        async prepare({ domain, changes }) {
          return {
            proposal: { action: "dns", target: domain, preview: JSON.stringify(changes, null, 2), reversible: true },
            async execute() {
              const zone = await services.zoneFor(domain);
              const draft = await dns.add(zone, changes, chat.title);
              return `Drafted. Nothing is live until the user applies it on the Domains page. The draft for ${zone.name} now has:\n${draft.map(describe).join("\n")}`;
            },
          };
        },
      }),
    );
  }
  if (services.connected("vercel")) {
    tools.push(defineTool({
      name: "deploy_to_vercel",
      description: "Upload this project to Vercel and wait for the build. Makes a private preview unless production is true. Files Git ignores and files that may hold secrets aren't uploaded.",
      input: z.object({
        production: z.boolean().optional().describe("Put it live on the project's real domain"),
        project: z.string().min(1).max(100).regex(/^[a-z0-9._-]+$/).optional().describe("Vercel project name. Defaults to the folder's name"),
      }),
      async prepare({ production = false, project = projectName(chat.folder) }) {
        return {
          proposal: {
            action: "deploy", target: `${project} to ${production ? "production" : "a preview"}`, onceOnly: true, reversible: true,
            preview: production
              ? `Upload ${chat.folder} to Vercel and put it live as ${project}.`
              : `Upload ${chat.folder} to Vercel as a preview of ${project}. The live site doesn't change.`,
          },
          async execute(_runId, signal) {
            const { deployment, logs } = await services.deploy({ folder: chat.folder, project, production, wait: signal, chatId: chat.id });
            if (deployment.state === "READY") return `${production ? "Live" : "Preview ready"}: ${deployment.url}`;
            throw new Error(`The deployment ended as ${deployment.state}. ${deployment.problem ?? ""}\n\n${logs.slice(-60).join("\n")}`);
          },
        };
      },
    }));
  }
  return tools;
}
