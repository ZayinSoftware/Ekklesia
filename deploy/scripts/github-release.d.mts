// Types for github-release.mjs, which runs in a plain Node container and so stays JavaScript.

export declare const GITHUB_ORIGIN: "https://github.com";
export declare const ASSET_HOSTS: readonly string[];
export declare const LIMITS: Readonly<{ idleMs: number; deadlineMs: number }>;

export declare class GitHubReleaseError extends Error {
  readonly code: string;
  constructor(code: string);
}

export declare function parseRepository(value: string): Readonly<{ owner: string; name: string }>;
export declare function releaseDownloadUrl(repository: string, tag: string, file: string): string;
export declare function assetRedirect(location: string, from: string): URL;
export declare function downloadReleaseAsset(
  options: Readonly<{
    repository: string;
    tag: string;
    file: string;
    limit: number;
    ca?: string | Buffer;
    deadlineMs?: number;
  }>,
): Promise<Buffer>;
