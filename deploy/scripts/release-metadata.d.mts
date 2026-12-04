// Types for release-metadata.mjs, which runs in a plain Node container and so stays JavaScript.

export declare const MANIFEST_NAME: "ekklesia-package-train.json";
export declare const LIMITS: Readonly<{
  releaseBytes: number;
  manifestBytes: number;
  redirects: number;
  timeoutMs: number;
  deadlineMs: number;
}>;

export declare class ReleaseMetadataError extends Error {
  readonly code: string;
  constructor(code: string);
}

export declare function parseRepository(
  value: string,
): Readonly<{ origin: string; owner: string; name: string }>;

export declare function validateRelease(
  body: string,
  tag: string,
): Readonly<{ prerelease: boolean }>;

export declare function validateManifest(bytes: Uint8Array): Readonly<{
  modified: boolean;
  packages: number;
  revision: string;
  sha256: string;
  version: string;
}>;

export declare function readReleaseMetadata(
  repositoryUrl: string,
  tag: string,
  caFile?: string,
  options?: Readonly<{ deadlineMs?: number }>,
): Promise<
  Readonly<{
    release: Readonly<{ prerelease: boolean }>;
    manifest: ReturnType<typeof validateManifest>;
  }>
>;
