// Types for cloudflare-tunnel.mjs, which runs in the installation's image as plain JavaScript.

import type { Client, IngressRule } from "./cloudflare-api.mjs";
import type { Generation, Ledger, TunnelAttempt } from "./cloudflare-ledger.mjs";

export declare const ATTEMPTS_PER_RUN: number;
export declare const LOOKUP_ROUNDS: number;
export declare const LOOKUP_INTERVAL_MS: number;
export declare const CLOCK_SKEW_MS: number;
export declare const CLOSED_RULES: readonly IngressRule[];
export declare const PHASES: readonly string[];
export declare const GATE_SERVICE: string;
export declare const CA_POOL: string;
export declare const CONNECTORS_GONE_WAIT_MS: number;
export declare const CONNECTORS_POLL_MS: number;

export declare class Stop extends Error {
  readonly kind: string;
}

export interface Store {
  ledger: Ledger;
  save(): Promise<void>;
}
export interface Hooks {
  random?: (size: number) => Buffer;
  wallClock?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  fault?: (point: string) => void;
  now?: () => number;
}
export interface PhaseOptions {
  phase: string;
  installation: string;
  account: string;
  zone: string;
  generation: number;
  ledger: string;
  staging: string | null;
  fresh: boolean;
  fault: string | null;
  connector: string | null;
  hostnames: string[];
}

export declare function inZone(hostname: string, zoneName: string): boolean;
export declare function checkZone(
  client: Client,
  options: { account: string; zone: string; hostnames: string[] },
): Promise<{ name: string }>;
export declare function ledgerStore(file: string, ledger: Ledger): Store;
export declare function ensurePrimary(
  client: Client,
  store: Store,
  options: { installation: string; account: string; generation: number } & Hooks,
): Promise<{
  primary: TunnelAttempt;
  spares: TunnelAttempt[];
  unresolved: string[];
  foreign: string[];
}>;
export declare function writeIngress(
  client: Client,
  store: Store,
  options: {
    account: string;
    generation: Generation;
    target: readonly IngressRule[];
    fault?: (point: string) => void;
  },
): Promise<{ changed: boolean; version: number | null }>;
export declare function storeConnectorToken(
  client: Client,
  options: { account: string; tunnel: string; staging: string },
): Promise<void>;
export declare function parseArguments(argv: string[]): PhaseOptions | null;
export declare function loadLedger(options: PhaseOptions): Promise<Store>;
export declare function runPhase(
  options: PhaseOptions,
  client: Client,
  hooks: { say: (line: string) => void } & Hooks,
): Promise<void>;
export declare function openRules(hostnames: readonly string[]): IngressRule[];
export declare function recordTarget(tunnel: string): string;
export declare function checkConnectors(
  client: Client,
  options: { account: string; tunnel: string; connector: string },
): Promise<void>;
export declare function publish(
  client: Client,
  store: Store,
  options: PhaseOptions & { zoneName: string },
  hooks: { say: (line: string) => void } & Hooks,
): Promise<void>;
/** Throws Stop (ledger) when the ledger is missing or its latest generation is not `generation`. */
export declare function ledgerStatus(
  ledger: Ledger | null,
  options: { generation: number; hostnames: readonly string[] },
): string[];
export interface RemovalReport {
  removed: string[];
  remains: string[];
  unresolved: string[];
}
export declare function unpublish(
  client: Client,
  store: Store,
  options: PhaseOptions,
  hooks: { say: (line: string) => void } & Hooks,
): Promise<RemovalReport>;
export declare function removeTunnels(
  client: Client,
  store: Store,
  options: PhaseOptions,
  hooks: { say: (line: string) => void } & Hooks,
): Promise<RemovalReport>;
export declare function inventory(ledger: Ledger | null): string[];
/** Throws Stop (ledger) unless the ledger exists and records `generation`, or the one before it, last. */
export declare function verifyLedger(
  ledger: Ledger | null,
  options: { generation: number },
): string[];
