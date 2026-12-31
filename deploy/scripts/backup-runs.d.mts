// Types for backup-runs.mjs, which runs in the installation's image as plain JavaScript.

export declare const RUN: RegExp;
export declare const KINDS: readonly ("online" | "quiesced" | "upgrade")[];
export declare const PARTS: readonly ("database" | "files" | "manifest")[];
export declare class BackupRunsError extends Error {}

export interface ListedSnapshot {
  readonly id: string;
  readonly run?: string;
  readonly kind?: string;
  readonly part?: "database" | "files" | "manifest";
}

export interface RunParts {
  readonly database: string[];
  readonly files: string[];
  readonly manifest: string[];
  /** The kinds its snapshots are tagged with, `-` for one tagged before #143 (none). */
  readonly kinds?: Set<string>;
}

export declare function readListing(text: string, computer: string): ListedSnapshot[];
export declare function runsOf(snapshots: readonly ListedSnapshot[]): Map<string, RunParts>;
export declare function unreadReason(parts: RunParts): string | undefined;
export declare function judgeManifest(
  bytes: string,
  run: string,
  parts: RunParts,
): { kind: string; why?: undefined } | { kind?: undefined; why: string };
export declare function readInput(text: string): {
  listing: string;
  /** Each run's manifest; null for one given as `unreadable`. */
  manifests: Map<string, string | null>;
};
export declare function snapshotLines(input: string, computer: string): string[];
export declare function judgeLines(input: string, computer: string): string[];
export declare function newestLines(input: string, computer: string): string[];
export declare function describeLines(input: string, computer: string): string[];
export declare function anchorsLines(input: string, computer: string): string[];
export declare function keysLines(input: string, computer: string): string[];
export declare function keyListLines(input: string): string[];
export declare function filesLines(input: string, snapshot: string): string[];
