// Types for github-release.mjs, which runs in a plain Node container and so stays JavaScript.

export declare const API_ORIGIN: "https://api.github.com";
export declare const GITHUB_ORIGIN: "https://github.com";
export declare const ASSET_HOSTS: readonly string[];
export declare const LIMITS: Readonly<{ releaseBytes: number; idleMs: number; deadlineMs: number }>;

export declare class GitHubReleaseError extends Error {
  readonly code: string;
  readonly asset: string | undefined;
  constructor(code: string, asset?: string);
}

export interface WantedAsset {
  readonly name: string;
  readonly limit: number;
}

export interface ListedAsset {
  readonly sha256: string;
  readonly size: number;
}

export interface DownloadOptions {
  readonly repository: string;
  readonly tag: string;
  readonly file: string;
  readonly limit: number;
  readonly ca?: string | Buffer;
  readonly deadlineMs?: number;
}

export declare function parseRepository(value: string): Readonly<{ owner: string; name: string }>;
export declare function releaseApiUrl(repository: string, tag: string): string;
export declare function releaseDownloadUrl(repository: string, tag: string, file: string): string;
export declare function assetRedirect(location: string, from: string): URL;
export declare function validateRelease(
  body: string,
  tag: string,
  wanted: readonly WantedAsset[],
): Map<string, ListedAsset>;
export declare function readRelease(
  options: Readonly<{
    repository: string;
    tag: string;
    wanted: readonly WantedAsset[];
    ca?: string | Buffer;
    deadlineMs?: number;
  }>,
): Promise<Map<string, ListedAsset>>;
export declare function downloadReleaseAsset(options: DownloadOptions): Promise<Buffer>;
export declare function saveReleaseAsset(
  options: DownloadOptions & Readonly<{ path: string }>,
): Promise<ListedAsset>;
