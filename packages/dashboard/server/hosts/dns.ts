import { z } from "zod";
import type { DnsFields, DnsRecord } from "../../shared/types.ts";
import { absolute, bySets, list, paged, plainValue, relative, request, str, swap, wireValue } from "./kit.ts";
import type { Credential, DnsApi, ZoneRef } from "./types.ts";

const rec = (id: string, type: string, name: string, content: string, ttl: number, priority?: number | null): DnsRecord => ({
  id, type, name, content, ttl, proxiable: false, proxied: false, ...(priority == null || Number.isNaN(priority) ? {} : { priority }),
});
const ttlAtLeast = (ttl: number, least: number) => Math.max(ttl === 1 ? 3600 : ttl, least);
const hostDot = (type: string, content: string) => (["CNAME", "NS", "MX"].includes(type) && !content.endsWith(".") ? `${content}.` : content);
const done = (who: string, answer: unknown) => {
  const status = z.object({ status: z.string(), message: z.string().optional() }).safeParse(answer).data;
  if (status && status.status !== "SUCCESS") throw new Error(`${who}: ${status.message ?? "It refused the change."}`);
  return answer;
};

type Make = (cred: Credential) => DnsApi;

/** Vercel DNS, with the Vercel token that deploys use. The id of a zone is its domain name. */
const vercel: Make = ({ secret, base = "https://api.vercel.com", team }) => {
  const call = (method: string, path: string, json?: unknown) =>
    request("Vercel", base, path, { method, headers: { authorization: `Bearer ${secret}` }, ...(json === undefined ? {} : { json }), ...(team ? { query: { teamId: team } } : {}) });
  const body = (zone: ZoneRef, f: DnsFields) => ({ name: relative(f.name, zone.name, ""), type: f.type, value: f.content, ttl: Math.max(f.ttl === 1 ? 60 : f.ttl, 60), ...(f.type === "MX" ? { mxPriority: f.priority ?? 10 } : {}) });
  const one = (zone: ZoneRef, row: Record<string, unknown>) =>
    rec(str(row.id ?? row.uid), str(row.type), absolute(str(row.name), zone.name), str(row.value), Number(row.ttl ?? 60), typeof row.mxPriority === "number" ? row.mxPriority : null);
  // Vercel pages by time: `pagination.next` is passed back as `until`.
  const every = (path: string, key: string) => {
    let until = "";
    return paged("Vercel", async () => {
      const answer = await call("GET", `${path}?limit=100${until}`);
      const next = z.object({ pagination: z.object({ next: z.number().nullish() }) }).safeParse(answer).data?.pagination.next;
      until = `&until=${next}`;
      return { rows: list("Vercel", answer, key), more: typeof next === "number" };
    });
  };
  return {
    changes: "steps",
    async zones() {
      return (await every("/v5/domains", "domains")).map((d) => ({ id: str(d.name), name: str(d.name), status: "active", account: team ?? "" }));
    },
    async records(zone) {
      return (await every(`/v4/domains/${encodeURIComponent(zone.name)}/records`, "records")).map((row) => one(zone, row));
    },
    async add(zone, f) {
      const { uid } = z.object({ uid: z.string() }).parse(await call("POST", `/v2/domains/${encodeURIComponent(zone.name)}/records`, body(zone, f)));
      return rec(uid, f.type, f.name, f.content, f.ttl, f.priority);
    },
    async edit(zone, record, f) {
      await call("PATCH", `/v1/domains/records/${encodeURIComponent(record.id)}`, body(zone, f));
      return rec(record.id, f.type, f.name, f.content, f.ttl, f.priority);
    },
    async remove(zone, record) {
      await call("DELETE", `/v2/domains/${encodeURIComponent(zone.name)}/records/${encodeURIComponent(record.id)}`);
    },
  };
};

const netlify: Make = ({ secret, base = "https://api.netlify.com/api/v1" }) => {
  const call = (method: string, path: string, json?: unknown) => request("Netlify", base, path, { method, headers: { authorization: `Bearer ${secret}` }, ...(json === undefined ? {} : { json }) });
  const body = (f: DnsFields) => ({ type: f.type, hostname: f.name, value: f.content, ttl: ttlAtLeast(f.ttl, 60), ...(f.type === "MX" ? { priority: f.priority ?? 10 } : {}) });
  const one = (row: Record<string, unknown>) => rec(str(row.id), str(row.type), str(row.hostname), str(row.value), Number(row.ttl ?? 3600), typeof row.priority === "number" ? row.priority : null);
  const api: DnsApi = {
    changes: "steps",
    async zones() {
      return list("Netlify", await call("GET", "/dns_zones")).map((d) => ({ id: str(d.id), name: str(d.name), status: "active", account: str(d.account_name) }));
    },
    async records(zone) {
      return list("Netlify", await call("GET", `/dns_zones/${encodeURIComponent(zone.id)}/dns_records`)).map(one);
    },
    async add(zone, f) {
      return one(z.record(z.string(), z.unknown()).parse(await call("POST", `/dns_zones/${encodeURIComponent(zone.id)}/dns_records`, body(f))));
    },
    // Netlify has no way to change a record, so a change is an add and a delete.
    async edit(zone, record, f) {
      return swap(record, f, { add: (next) => api.add(zone, next), remove: (old) => api.remove(zone, old) });
    },
    async remove(zone, record) {
      await call("DELETE", `/dns_zones/${encodeURIComponent(zone.id)}/dns_records/${encodeURIComponent(record.id)}`);
    },
  };
  return api;
};

const digitalocean: Make = ({ secret, base = "https://api.digitalocean.com/v2" }) => {
  const call = (method: string, path: string, json?: unknown) => request("DigitalOcean", base, path, { method, headers: { authorization: `Bearer ${secret}` }, ...(json === undefined ? {} : { json }) });
  const body = (zone: ZoneRef, f: DnsFields) => ({ type: f.type, name: relative(f.name, zone.name), data: hostDot(f.type, f.content), ttl: ttlAtLeast(f.ttl, 30), ...(f.type === "MX" ? { priority: f.priority ?? 10 } : {}) });
  const one = (zone: ZoneRef, row: Record<string, unknown>) => {
    const type = str(row.type);
    const data = str(row.data);
    const content = ["CNAME", "MX", "NS"].includes(type) ? (data === "@" ? zone.name : data.includes(".") ? data.replace(/\.$/, "") : `${data}.${zone.name}`) : data;
    return rec(str(row.id), type, absolute(str(row.name), zone.name), content, Number(row.ttl ?? 1800), typeof row.priority === "number" ? row.priority : null);
  };
  const every = (path: string, key: string) => paged("DigitalOcean", async (page) => {
    const answer = await call("GET", `${path}?per_page=200&page=${page}`);
    const next = z.object({ links: z.object({ pages: z.object({ next: z.string() }) }) }).safeParse(answer).success;
    return { rows: list("DigitalOcean", answer, key), more: next };
  });
  return {
    changes: "steps",
    async zones() {
      return (await every("/domains", "domains")).map((d) => ({ id: str(d.name), name: str(d.name), status: "active", account: "" }));
    },
    async records(zone) {
      return (await every(`/domains/${encodeURIComponent(zone.name)}/records`, "domain_records")).map((row) => one(zone, row));
    },
    async add(zone, f) {
      const { domain_record } = z.object({ domain_record: z.record(z.string(), z.unknown()) }).parse(await call("POST", `/domains/${encodeURIComponent(zone.name)}/records`, body(zone, f)));
      return one(zone, domain_record);
    },
    async edit(zone, record, f) {
      await call("PUT", `/domains/${encodeURIComponent(zone.name)}/records/${encodeURIComponent(record.id)}`, body(zone, f));
      return rec(record.id, f.type, f.name, f.content, f.ttl, f.priority);
    },
    async remove(zone, record) {
      await call("DELETE", `/domains/${encodeURIComponent(zone.name)}/records/${encodeURIComponent(record.id)}`);
    },
  };
};

/** Porkbun puts the key pair in the body. The secret is "apikey:secretapikey". */
const porkbun: Make = ({ secret, base = "https://api.porkbun.com/api/json/v3" }) => {
  const [apikey = "", secretapikey = ""] = secret.split(":");
  const call = (path: string, json: Record<string, unknown> = {}) =>
    request("Porkbun", base, path, { method: "POST", json: { apikey, secretapikey, ...json } }).then((answer) => done("Porkbun", answer));
  const body = (zone: ZoneRef, f: DnsFields) => ({ name: relative(f.name, zone.name, ""), type: f.type, content: f.content, ttl: String(Math.max(f.ttl === 1 ? 600 : f.ttl, 600)), ...(f.type === "MX" ? { prio: String(f.priority ?? 10) } : {}) });
  const one = (row: Record<string, unknown>) => rec(str(row.id), str(row.type), str(row.name), str(row.content), Number(row.ttl ?? 600), row.prio ? Number(row.prio) : null);
  return {
    changes: "steps",
    async zones() {
      // Porkbun hands over domains 1000 at a time.
      const domains = await paged("Porkbun", async (page) => {
        const rows = list("Porkbun", await call("/domain/listAll", { start: String((page - 1) * 1000) }), "domains");
        return { rows, more: rows.length === 1000 };
      });
      return domains.map((d) => ({ id: str(d.domain), name: str(d.domain), status: str(d.status).toLowerCase() || "active", account: "" }));
    },
    async records(zone) {
      return list("Porkbun", await call(`/dns/retrieve/${encodeURIComponent(zone.name)}`), "records").map(one);
    },
    async add(zone, f) {
      const { id } = z.object({ id: z.union([z.string(), z.number()]) }).parse(await call(`/dns/create/${encodeURIComponent(zone.name)}`, body(zone, f)));
      return rec(String(id), f.type, f.name, f.content, f.ttl, f.priority);
    },
    async edit(zone, record, f) {
      await call(`/dns/edit/${encodeURIComponent(zone.name)}/${encodeURIComponent(record.id)}`, body(zone, f));
      return rec(record.id, f.type, f.name, f.content, f.ttl, f.priority);
    },
    async remove(zone, record) {
      await call(`/dns/delete/${encodeURIComponent(zone.name)}/${encodeURIComponent(record.id)}`);
    },
  };
};

const dnsimple: Make = ({ secret, base = "https://api.dnsimple.com/v2" }) => {
  const call = (method: string, path: string, json?: unknown) => request("DNSimple", base, path, { method, headers: { authorization: `Bearer ${secret}` }, ...(json === undefined ? {} : { json }) });
  let account: string | null = null;
  const acct = async () => account ??= String(z.object({ data: z.object({ account: z.object({ id: z.union([z.number(), z.string()]) }) }) }).parse(await call("GET", "/whoami")).data.account.id);
  const body = (zone: ZoneRef, f: DnsFields) => ({ name: relative(f.name, zone.name, ""), type: f.type, content: f.content, ttl: ttlAtLeast(f.ttl, 60), ...(f.type === "MX" ? { priority: f.priority ?? 10 } : {}) });
  const one = (zone: ZoneRef, row: Record<string, unknown>) => rec(str(row.id), str(row.type), absolute(str(row.name), zone.name), str(row.content), Number(row.ttl ?? 3600), typeof row.priority === "number" ? row.priority : null);
  const records = async (zone: ZoneRef) => `/${await acct()}/zones/${encodeURIComponent(zone.name)}/records`;
  const every = (path: string) => paged("DNSimple", async (page) => {
    const answer = await call("GET", `${path}?per_page=100&page=${page}`);
    const total = z.object({ pagination: z.object({ total_pages: z.number() }) }).safeParse(answer).data?.pagination.total_pages ?? 1;
    return { rows: list("DNSimple", answer, "data"), more: page < total };
  });
  return {
    changes: "steps",
    async zones() {
      return (await every(`/${await acct()}/zones`)).map((d) => ({ id: str(d.name), name: str(d.name), status: "active", account: "" }));
    },
    async records(zone) {
      return (await every(await records(zone))).map((row) => one(zone, row));
    },
    async add(zone, f) {
      return one(zone, z.object({ data: z.record(z.string(), z.unknown()) }).parse(await call("POST", await records(zone), body(zone, f))).data);
    },
    async edit(zone, record, f) {
      await call("PATCH", `${await records(zone)}/${encodeURIComponent(record.id)}`, body(zone, f));
      return rec(record.id, f.type, f.name, f.content, f.ttl, f.priority);
    },
    async remove(zone, record) {
      await call("DELETE", `${await records(zone)}/${encodeURIComponent(record.id)}`);
    },
  };
};

const BUNNY = ["A", "AAAA", "CNAME", "TXT", "MX", "Redirect", "Flatten", "PullZone", "SRV", "CAA", "PTR", "Script", "NS"];
const bunny: Make = ({ secret, base = "https://api.bunny.net" }) => {
  const call = (method: string, path: string, json?: unknown) => request("Bunny", base, path, { method, headers: { accesskey: secret }, ...(json === undefined ? {} : { json }) });
  const body = (zone: ZoneRef, f: DnsFields) => ({ Type: BUNNY.indexOf(f.type), Name: relative(f.name, zone.name, ""), Value: f.content, Ttl: ttlAtLeast(f.ttl, 0), ...(f.type === "MX" ? { Priority: f.priority ?? 10 } : {}) });
  const one = (zone: ZoneRef, row: Record<string, unknown>) =>
    rec(str(row.Id), BUNNY[Number(row.Type)] ?? `TYPE${str(row.Type)}`, absolute(str(row.Name), zone.name), str(row.Value), Number(row.Ttl ?? 3600), typeof row.Priority === "number" && row.Type === 4 ? row.Priority : null);
  return {
    changes: "steps",
    async zones() {
      const zones = await paged("Bunny", async (page) => {
        const answer = await call("GET", `/dnszone?page=${page}&perPage=1000`);
        return { rows: list("Bunny", answer, "Items"), more: z.object({ HasMoreItems: z.literal(true) }).safeParse(answer).success };
      });
      return zones.map((d) => ({ id: str(d.Id), name: str(d.Domain), status: "active", account: "" }));
    },
    async records(zone) {
      return list("Bunny", await call("GET", `/dnszone/${encodeURIComponent(zone.id)}`), "Records").map((row) => one(zone, row));
    },
    async add(zone, f) {
      return one(zone, z.record(z.string(), z.unknown()).parse(await call("PUT", `/dnszone/${encodeURIComponent(zone.id)}/records`, body(zone, f))));
    },
    async edit(zone, record, f) {
      await call("POST", `/dnszone/${encodeURIComponent(zone.id)}/records/${encodeURIComponent(record.id)}`, { Id: Number(record.id), ...body(zone, f) });
      return rec(record.id, f.type, f.name, f.content, f.ttl, f.priority);
    },
    async remove(zone, record) {
      await call("DELETE", `/dnszone/${encodeURIComponent(zone.id)}/records/${encodeURIComponent(record.id)}`);
    },
  };
};

const desec: Make = ({ secret, base = "https://desec.io/api/v1" }) => {
  const call = (method: string, path: string, json?: unknown) => request("deSEC", base, path, { method, headers: { authorization: `Token ${secret}` }, ...(json === undefined ? {} : { json }) });
  const at = (zone: ZoneRef, name: string, type: string) => `/domains/${encodeURIComponent(zone.name)}/rrsets/${encodeURIComponent(relative(name, zone.name))}/${type}/`;
  return {
    changes: "steps",
    async zones() {
      return list("deSEC", await call("GET", "/domains/")).map((d) => ({ id: str(d.name), name: str(d.name), status: "active", account: "" }));
    },
    ...bySets({
      async read(zone) {
        return list("deSEC", await call("GET", `/domains/${encodeURIComponent(zone.name)}/rrsets/`)).map((s) => ({
          name: absolute(str(s.subname), zone.name), type: str(s.type), ttl: Number(s.ttl ?? 3600),
          values: z.array(z.string()).catch([]).parse(s.records).map((v) => plainValue(str(s.type), v)),
        }));
      },
      async write(zone, name, type, ttl, values) {
        const records = values.map((v) => wireValue(type, v));
        const json = { subname: relative(name, zone.name, ""), type, ttl: Math.max(ttl === 1 ? 3600 : ttl, 3600), records };
        // A set that isn't there yet is made by posting it.
        await call("PUT", at(zone, name, type), json).catch(() => call("POST", `/domains/${encodeURIComponent(zone.name)}/rrsets/`, json));
      },
      async remove(zone, name, type) {
        await call("DELETE", at(zone, name, type));
      },
    }),
  };
};

const gandi: Make = ({ secret, base = "https://api.gandi.net/v5/livedns" }) => {
  const call = (method: string, path: string, json?: unknown) => request("Gandi", base, path, { method, headers: { authorization: `Bearer ${secret}` }, ...(json === undefined ? {} : { json }) });
  const at = (zone: ZoneRef, name: string, type: string) => `/domains/${encodeURIComponent(zone.name)}/records/${encodeURIComponent(relative(name, zone.name))}/${type}`;
  return {
    changes: "steps",
    async zones() {
      return list("Gandi", await call("GET", "/domains")).map((d) => ({ id: str(d.fqdn), name: str(d.fqdn), status: "active", account: "" }));
    },
    ...bySets({
      async read(zone) {
        return list("Gandi", await call("GET", `/domains/${encodeURIComponent(zone.name)}/records`)).map((s) => ({
          name: absolute(str(s.rrset_name), zone.name), type: str(s.rrset_type), ttl: Number(s.rrset_ttl ?? 10_800),
          values: z.array(z.string()).catch([]).parse(s.rrset_values).map((v) => plainValue(str(s.rrset_type), v)),
        }));
      },
      async write(zone, name, type, ttl, values) {
        await call("PUT", at(zone, name, type), { rrset_ttl: Math.max(ttl === 1 ? 10_800 : ttl, 300), rrset_values: values.map((v) => wireValue(type, v)) });
      },
      async remove(zone, name, type) {
        await call("DELETE", at(zone, name, type));
      },
    }),
  };
};

/** Hetzner moved DNS into its Cloud API, with the same token as servers. */
const hetzner: Make = ({ secret, base = "https://api.hetzner.cloud/v1" }) => {
  const call = (method: string, path: string, json?: unknown) => request("Hetzner", base, path, { method, headers: { authorization: `Bearer ${secret}` }, ...(json === undefined ? {} : { json }) });
  const at = (zone: ZoneRef, name: string, type: string) => `/zones/${encodeURIComponent(zone.id)}/rrsets/${encodeURIComponent(relative(name, zone.name))}/${type}`;
  const every = (path: string, key: string) => paged("Hetzner", async (page) => {
    const answer = await call("GET", `${path}?per_page=100&page=${page}`);
    const next = z.object({ meta: z.object({ pagination: z.object({ next_page: z.number() }) }) }).safeParse(answer).success;
    return { rows: list("Hetzner", answer, key), more: next };
  });
  return {
    changes: "steps",
    async zones() {
      return (await every("/zones", "zones")).map((d) => ({ id: str(d.id), name: str(d.name), status: str(d.status) || "active", account: "" }));
    },
    ...bySets({
      async read(zone) {
        return (await every(`/zones/${encodeURIComponent(zone.id)}/rrsets`, "rrsets")).map((s) => ({
          name: absolute(str(s.name), zone.name), type: str(s.type), ttl: Number(s.ttl ?? 3600),
          values: z.array(z.object({ value: z.string() })).catch([]).parse(s.records).map(({ value }) => plainValue(str(s.type), value)),
        }));
      },
      async write(zone, name, type, ttl, values) {
        const records = values.map((v) => ({ value: wireValue(type, v) }));
        await call("POST", `${at(zone, name, type)}/actions/set_records`, { records }).catch(() =>
          call("POST", `/zones/${encodeURIComponent(zone.id)}/rrsets`, { name: relative(name, zone.name), type, ttl: ttl === 1 ? 3600 : ttl, records }));
      },
      async remove(zone, name, type) {
        await call("DELETE", at(zone, name, type));
      },
    }),
  };
};

export const DNS: Record<string, Make> = { vercel, netlify, digitalocean, porkbun, dnsimple, bunny, desec, gandi, hetzner };
