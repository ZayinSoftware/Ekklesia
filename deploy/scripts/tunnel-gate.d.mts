// Types for tunnel-gate.mjs, which runs in the installation's image as plain JavaScript.
import type { AddressInfo } from "node:net";
import type { StateFileSystem } from "./tunnel-state.mjs";

export declare const EVALUATION_INTERVAL_MS: number;
export declare const VERDICT_MAX_AGE_MS: number;
export declare const ENFORCE_INTERVAL_MS: number;
export declare const HEARTBEAT_INTERVAL_MS: number;
export declare const MAX_CONNECTIONS: number;
export declare const MAX_PENDING: number;
export declare const BACKLOG: number;
export declare const CONNECT_TIMEOUT_MS: number;
export declare const DRAIN_TIMEOUT_MS: number;
export declare const DEFAULT_PATHS: Readonly<{
  state: string;
  config: string;
  lease: string;
  heartbeat: string;
}>;

export declare function procUptime(): string;
/** Ends a connection at once with a reset, discarding what is queued either way. */
export declare function reset(socket: import("node:net").Socket): void;

export interface Gate {
  start(): Promise<void>;
  address(): AddressInfo | string | null;
  open(): boolean;
  status(): {
    open: boolean;
    connections: number;
    pending: number;
    admitted: number;
    refused: number;
    ended: number;
  };
  close(): Promise<void>;
}

export declare function createGate(options: {
  listenHost: string;
  listenPort: number;
  upstreamHost: string;
  upstreamPort: number;
  paths?: { state: string; config: string; lease: string; heartbeat: string };
  fs?: StateFileSystem;
  now?: () => number;
  uptime?: () => string;
  log?: (line: string) => void;
  evaluationIntervalMs?: number;
  evaluationBoundMs?: number;
  verdictMaxAgeMs?: number;
  leaseExpiryMs?: number;
  enforceIntervalMs?: number;
  heartbeatIntervalMs?: number;
  maxConnections?: number;
  maxPending?: number;
  backlog?: number;
  connectTimeoutMs?: number;
  drainTimeoutMs?: number;
}): Gate;
