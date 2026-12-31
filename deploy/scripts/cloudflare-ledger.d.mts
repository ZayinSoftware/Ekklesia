// Types for cloudflare-ledger.mjs, which runs in the installation's image as plain JavaScript.

import type { IngressRule } from "./cloudflare-api.mjs";

export type AttemptState =
  | "intended"
  | "created"
  | "confirmed"
  | "unresolved"
  | "refused"
  | "removed";

export interface TunnelAttempt {
  nonce: string;
  name: string;
  intended: string;
  state: AttemptState;
  id: string | null;
}
export interface RecordAttempt {
  nonce: string;
  hostname: string;
  comment: string;
  intended: string;
  state: AttemptState;
  id: string | null;
}
export interface Ingress {
  state: "intended" | "confirmed";
  rules: IngressRule[];
  previous: IngressRule[] | null;
  version: number | null;
}
export interface Generation {
  generation: number;
  primary: string | null;
  tunnels: TunnelAttempt[];
  ingress: Ingress | null;
  records: RecordAttempt[];
}
export interface Ledger {
  format: string;
  version: number;
  installation: string;
  account: string;
  zone: string;
  generations: Generation[];
}

export declare const LEDGER_FORMAT: string;
export declare const LEDGER_VERSION: number;
export declare const LEDGER_MAX_BYTES: number;
export declare const STATES: readonly AttemptState[];
export declare function newNonce(random?: (size: number) => Buffer): string;
export declare function tunnelName(installation: string, nonce: string): string;
export declare function recordComment(installation: string, nonce: string): string;
export declare function emptyLedger(ids: {
  installation: string;
  account: string;
  zone: string;
}): Ledger;
export declare function emptyGeneration(generation: number): Generation;
export declare function validateLedger(
  value: unknown,
  expected?: { installation?: string; account?: string; zone?: string },
): Ledger;
export declare function isLedgerError(error: unknown): boolean;
export declare function readLedger(
  file: string,
  expected?: { installation?: string; account?: string; zone?: string },
): Promise<Ledger | null>;
export declare function writeLedger(file: string, ledger: Ledger): Promise<void>;
