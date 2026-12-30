// Types for announce-names.mjs, which runs in the installation's image as plain JavaScript.

import type { NetworkInterfaceInfo } from "node:os";

export interface HeardQuestion {
  /** Whether the asker wants the answer for itself alone. */
  readonly alone: boolean;
  readonly kind: number;
  readonly name: string;
  readonly type: number;
}
export interface HeardRecord {
  /** An IPv4 address record's address. */
  readonly address: string | undefined;
  /** An IPv6 address record's, in its short form. */
  readonly address6: string | undefined;
  readonly name: string;
  /** What a pointer or a service names, one byte a character. */
  readonly target?: string[] | undefined;
  readonly ttl: number;
  readonly type: number;
}
export interface HeardMessage {
  readonly additional: HeardRecord[];
  readonly answers: HeardRecord[];
  readonly authority: HeardRecord[];
  readonly flags: number;
  readonly id: number;
  readonly questions: HeardQuestion[];
  readonly response: boolean;
}
export interface Asker {
  readonly address: string;
  readonly port: number;
}
export declare function readMessage(bytes: Buffer): HeardMessage | undefined;
export declare class AnnouncedName {
  constructor(options: {
    readonly address: string;
    readonly name: string;
    readonly now?: () => number;
    /** Whether an IPv6 address is this host's own on that network. */
    readonly own6?: (address6: string) => boolean;
    readonly random?: () => number;
    readonly say: (line: string) => void;
    readonly send: (bytes: Buffer, asker?: Asker) => void;
    /** Runs a function later; what it returns calls that off. */
    readonly wait?: (ms: number, then: () => void) => () => void;
  });
  readonly state: "asking" | "off" | "ours" | "taken";
  start(): void;
  stop(): void;
  hear(heard: HeardMessage, asker: Asker): void;
}
/** The interface that this host's own address is on, and the IPv6 addresses it has there. */
export declare function interfaceOf(
  address: string,
  interfaces?: NodeJS.Dict<Pick<NetworkInterfaceInfo, "address" | "family">[]>,
): { readonly addresses6: string[]; readonly name: string | undefined };
export declare function onNetwork(address: string, netmask: string, other: string): boolean;
export declare class StorageFound {
  constructor(address: string, netmask: string);
  hear(heard: HeardMessage): { readonly labels: string[]; readonly type: number }[];
  readonly servers: { readonly address: string; readonly name: string }[];
}
export declare function findStorage(
  address: string,
  ms?: number,
): Promise<{ readonly address: string; readonly name: string }[]>;
export declare function askNetwork(
  address: string,
  names: readonly string[],
  ms?: number,
): Promise<Map<string, Set<string>>>;
