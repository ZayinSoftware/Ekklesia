// Types for tunnel-guard.mjs, which runs in the installation's image as plain JavaScript.
import type { StateFileSystem } from "./tunnel-state.mjs";

export declare const CYCLE_INTERVAL_MS: number;
export declare const CONNECTOR_UID: number;
export declare const TOKEN_NAME: string;
export declare const LEASE_NAME: string;
export declare const DEFAULT_PATHS: Readonly<{
  tunnel: string;
  token: string;
  lease: string;
  machineId: string;
  hardware: string;
  state: string;
  heartbeat: string;
}>;

export declare function identifierDigest(text: string): string | null;

export interface Guard {
  start(): void;
  cycle(): Promise<void>;
  isOpen(): boolean;
  stop(): void;
}

export declare function createGuard(options: {
  paths?: {
    tunnel: string;
    token: string;
    lease: string;
    machineId: string;
    hardware: string;
    state: string;
    heartbeat: string;
  };
  fs?: StateFileSystem;
  now?: () => number;
  uptime?: () => string;
  log?: (line: string) => void;
  connectorUid?: number;
  chown?: (path: string, uid: number, gid: number) => void;
  cycleIntervalMs?: number;
  evaluationBoundMs?: number;
}): Guard;
