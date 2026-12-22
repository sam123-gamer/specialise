import { z } from "zod";
import { list, request, str } from "./kit.ts";
import type { Credential, SiteApi } from "./types.ts";

type Make = (cred: Credential) => SiteApi;
const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });
const when = (value: unknown): string | number | null => (typeof value === "string" || typeof value === "number" ? value : null);

const github: Make = ({ secret, base = "https://api.github.com" }) => {
  const call = (path: string) => request("GitHub", base, path, { headers: { ...bearer(secret), "x-github-api-version": "2022-11-28" } });
  return {
    async account() {
      return str(z.object({ login: z.string() }).parse(await call("/user")).login);
    },
    async sites() {
      const repos = list("GitHub", await call("/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator"));
      return repos.filter((r) => r.has_pages === true && r.archived !== true).map((r) => {
        const owner = str((r.owner as { login?: unknown } | undefined)?.login);
        const name = str(r.name);
        const root = name.toLowerCase() === `${owner.toLowerCase()}.github.io`;
        return { id: str(r.full_name), name: str(r.full_name), url: `https://${owner}.github.io/${root ? "" : name + "/"}`, updatedAt: when(r.pushed_at), kind: "Pages", deploy: null };
      });
    },
  };
};

const netlify: Make = ({ secret, base = "https://api.netlify.com/api/v1" }) => {
  const call = (path: string) => request("Netlify", base, path, { headers: bearer(secret) });
  return {
    async account() {
      const user = z.object({ email: z.string().nullish(), full_name: z.string().nullish() }).parse(await call("/user"));
      return user.email ?? user.full_name ?? "your account";
    },
    async sites() {
      return list("Netlify", await call("/sites?per_page=100")).map((s) => ({
        id: str(s.id), name: str(s.name), url: str(s.ssl_url) || str(s.url) || null, updatedAt: when(s.updated_at), kind: "Site", state: str(s.state) || "ready", deploy: null,
      }));
    },
  };
};

const flyQuery = "{ viewer { email } apps { nodes { id name hostname status } } }";
const fly: Make = ({ secret, base = "https://api.fly.io/graphql" }) => {
  const ask = async () => {
    const answer = z.object({ data: z.object({ viewer: z.object({ email: z.string().nullish() }).nullish(), apps: z.object({ nodes: z.array(z.record(z.string(), z.unknown())) }) }) })
      .safeParse(await request("Fly.io", base, "", { method: "POST", headers: bearer(secret), json: { query: flyQuery } }));
    if (!answer.success) throw new Error("Fly.io sent an answer in an unknown format.");
    return answer.data.data;
  };
  return {
    async account() {
      return (await ask()).viewer?.email ?? "your account";
    },
    async sites() {
      return (await ask()).apps.nodes.map((a) => ({ id: str(a.id), name: str(a.name), url: a.hostname ? `https://${str(a.hostname)}` : null, updatedAt: null, kind: "App", state: str(a.status), deploy: null }));
    },
  };
};

const render: Make = ({ secret, base = "https://api.render.com/v1" }) => {
  const call = (path: string) => request("Render", base, path, { headers: bearer(secret) });
  return {
    async account() {
      const first = list("Render", await call("/owners?limit=1"))[0]?.owner as { name?: unknown; email?: unknown } | undefined;
      return str(first?.email) || str(first?.name) || "your account";
    },
    async sites() {
      return list("Render", await call("/services?limit=100")).map((row) => {
        const s = (row.service ?? row) as Record<string, unknown>;
        const type = str(s.type);
        return {
          id: str(s.id), name: str(s.name), url: str((s.serviceDetails as { url?: unknown } | undefined)?.url) || null, updatedAt: when(s.updatedAt),
          kind: type === "static_site" ? "Static site" : type === "web_service" ? "Web service" : type.replaceAll("_", " "), state: s.suspended === "suspended" ? "suspended" : "active", deploy: null,
        };
      });
    },
  };
};

const railwayQuery = "{ me { name email projects { edges { node { id name updatedAt } } } } }";
const railway: Make = ({ secret, base = "https://backboard.railway.com/graphql/v2" }) => {
  const ask = async () => {
    const answer = z.object({ data: z.object({ me: z.object({
      name: z.string().nullish(), email: z.string().nullish(),
      projects: z.object({ edges: z.array(z.object({ node: z.record(z.string(), z.unknown()) })) }),
    }) }) }).safeParse(await request("Railway", base, "", { method: "POST", headers: bearer(secret), json: { query: railwayQuery } }));
    if (!answer.success) throw new Error("Railway sent an answer in an unknown format. An account token (not a team or project token) is needed.");
    return answer.data.data.me;
  };
  return {
    async account() {
      const me = await ask();
      return me.email ?? me.name ?? "your account";
    },
    async sites() {
      return (await ask()).projects.edges.map(({ node: p }) => ({ id: str(p.id), name: str(p.name), url: null, updatedAt: when(p.updatedAt), kind: "Project", deploy: null }));
    },
  };
};

const digitalocean: Make = ({ secret, base = "https://api.digitalocean.com/v2" }) => {
  const call = (path: string) => request("DigitalOcean", base, path, { headers: bearer(secret) });
  return {
    async account() {
      await call("/apps?per_page=1");
      const email = z.object({ account: z.object({ email: z.string() }) }).safeParse(await call("/account").catch(() => null));
      return email.success ? email.data.account.email : "your account";
    },
    async sites() {
      return list("DigitalOcean", await call("/apps?per_page=100"), "apps").map((a) => ({
        id: str(a.id), name: str((a.spec as { name?: unknown } | undefined)?.name) || str(a.id), url: str(a.live_url) || null, updatedAt: when(a.updated_at), kind: "App", deploy: null,
      }));
    },
  };
};

const heroku: Make = ({ secret, base = "https://api.heroku.com" }) => {
  const call = (path: string) => request("Heroku", base, path, { headers: { ...bearer(secret), accept: "application/vnd.heroku+json; version=3" } });
  return {
    async account() {
      return str(z.object({ email: z.string() }).parse(await call("/account")).email);
    },
    async sites() {
      return list("Heroku", await call("/apps")).map((a) => ({ id: str(a.id), name: str(a.name), url: str(a.web_url) || null, updatedAt: when(a.updated_at), kind: "App", deploy: null }));
    },
  };
};

const supabase: Make = ({ secret, base = "https://api.supabase.com/v1" }) => {
  const call = (path: string) => request("Supabase", base, path, { headers: bearer(secret) });
  return {
    async account() {
      await call("/projects");
      return "your account";
    },
    async sites() {
      return list("Supabase", await call("/projects")).map((p) => ({ id: str(p.id), name: str(p.name), url: `https://${str(p.id)}.supabase.co`, updatedAt: when(p.created_at), kind: "Project", state: str(p.status).toLowerCase(), deploy: null }));
    },
  };
};

export const SITES: Record<string, Make> = { github, netlify, fly, render, railway, digitalocean, heroku, supabase };
