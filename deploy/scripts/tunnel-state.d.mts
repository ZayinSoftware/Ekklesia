// Types for tunnel-state.mjs, which runs in the installation's image as plain JavaScript.

export declare const READ_LIMIT: number;
export declare const EVALUATION_BOUND_MS: number;
export declare const LEASE_EXPIRY_MS: number;

export interface RecordFormat {
  readonly name: string;
  readonly version: string;
  readonly keys: readonly string[];
}

export declare const FORMATS: Readonly<{
  clearance: RecordFormat;
  gate: RecordFormat;
  lease: RecordFormat;
  journal: RecordFormat;
}>;

export type RecordValues = Record<string, string>;

/** The subset of node:fs/promises the evaluation uses, so tests can give their own. */
export interface StateFileSystem {
  readdir(path: string): Promise<unknown>;
  lstat(path: string): Promise<unknown>;
  open(
    path: string,
    flags: number | string,
  ): Promise<{
    stat(): Promise<{ isFile(): boolean; size: number | bigint }>;
    read(
      buffer: Buffer,
      offset: number,
      length: number,
      position: number,
    ): Promise<{ bytesRead: number }>;
    close(): Promise<void>;
  }>;
  stat?(path: string, options?: { bigint: boolean }): Promise<unknown>;
}

export declare function parseRecord(format: RecordFormat, text: unknown): RecordValues | null;
export declare function formatRecord(format: RecordFormat, values: RecordValues): string;
export declare function readSmall(fs: StateFileSystem, file: string): Promise<string>;
export declare function readRecord(
  fs: StateFileSystem,
  file: string,
  format: RecordFormat,
): Promise<RecordValues | null>;
export declare function evaluateState(options: {
  directory: string;
  expected: { installation: string; generation: string } | null | undefined;
  fs?: StateFileSystem;
}): Promise<{ open: boolean; reason: string }>;
export declare function code(error: unknown): string;
export declare function withDeadline<T>(
  promise: Promise<T>,
  ms: number,
): Promise<{ completed: false } | { completed: true; value?: T; error?: unknown }>;

export declare class LeaseObserver {
  constructor(expiryMs?: number);
  observe(lease: RecordValues | null, at: number): void;
  current(expected: { installation: string; generation: string } | null, now: number): boolean;
  reset(): void;
}
