// Types for public-names.mjs, which runs in a container as plain JavaScript.

import type { Resolver } from "node:dns/promises";

export type Dns = Pick<Resolver, "resolve4" | "resolve6" | "resolveNs" | "resolveTxt">;
export type DnsAt = (servers: readonly string[]) => Dns;

/** A name whose answer is the address the question came from, at the server that says so. */
export interface WhoAsks {
  type: "A" | "TXT";
  name: string;
  server: string;
}

export interface NameState {
  name: string;
  state: "ready" | "missing" | "elsewhere" | "unknown";
  at?: string;
}

export declare const dnsAt: DnsAt;
export declare function isPublicAddress(address: string): boolean;
export declare function publicAddress(
  whoAsks: readonly WhoAsks[],
  at?: DnsAt,
): Promise<string | undefined>;
export declare function zoneOf(
  host: string,
  dns: Dns,
): Promise<{ servers: string[]; zone: string } | undefined>;
export declare function look(
  asked: { hosts: readonly string[]; resolvers: readonly string[]; whoAsks: readonly WhoAsks[] },
  at?: DnsAt,
): Promise<{
  address: string | undefined;
  doubts: string[];
  leads: Record<string, string[]>;
  names: NameState[];
  zone: string | undefined;
}>;
export declare function readWhoAsks(text: string): WhoAsks[] | undefined;
