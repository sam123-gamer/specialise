import type { DnsFields, DnsRecord } from "../../shared/types.ts";
import type { HostSite } from "../../shared/hosts.ts";

export interface ZoneRef { id: string; name: string }

/** What a DNS provider must do. Ids are the provider's own. Names are full, such as www.example.com. */
export interface DnsApi {
  changes: "atomic" | "steps";
  zones(): Promise<(ZoneRef & { status: string; account: string })[]>;
  records(zone: ZoneRef): Promise<DnsRecord[]>;
  add(zone: ZoneRef, fields: DnsFields): Promise<DnsRecord>;
  /** Returns the record as it is now. Its id may differ when the provider has no ids of its own. */
  edit(zone: ZoneRef, record: DnsRecord, fields: DnsFields): Promise<DnsRecord>;
  remove(zone: ZoneRef, record: DnsRecord): Promise<void>;
}

/**
 * A change that took more than one call and didn't finish. It says where things really stand:
 * the old record was put back (as `record`), is gone, or is still there beside the new one (`record`).
 */
export class PartialChange extends Error {
  readonly state: "restored" | "gone" | "both";
  readonly record: DnsRecord | null;
  constructor(state: PartialChange["state"], record: DnsRecord | null, why: unknown) {
    const said = why instanceof Error ? why.message : String(why);
    const now = state === "restored" ? "The old record was deleted and then put back."
      : state === "gone" ? "The old record was deleted and couldn't be put back."
      : "The new record was added, but the old one couldn't be deleted, so both exist.";
    super(`${said} ${now}`);
    this.state = state;
    this.record = record;
  }
}

/** A way to read a provider: `secret` is the token, `base` the API address. */
export interface Credential { secret: string; base?: string | undefined; team?: string | null }

export interface SiteApi {
  /** The account's name, which also proves the sign-in works. */
  account(): Promise<string>;
  sites(): Promise<Omit<HostSite, "provider" | "providerName">[]>;
}
