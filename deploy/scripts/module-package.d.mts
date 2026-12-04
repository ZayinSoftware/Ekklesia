// Types for module-package.mjs, which runs in a plain Node container and so stays JavaScript.

export declare const LIMITS: Readonly<{
  releaseBytes: number;
  packageBytes: number;
  redirects: number;
  timeoutMs: number;
  deadlineMs: number;
}>;

export declare function validateModuleRelease(
  body: string,
  tag: string,
  packageFile: string,
): Readonly<{ prerelease: boolean }>;

export declare function readModuleRelease(
  repositoryUrl: string,
  tag: string,
  packageFile: string,
  caFile?: string,
  options?: Readonly<{ deadlineMs?: number }>,
): Promise<Readonly<{ prerelease: boolean }>>;

export declare function downloadModulePackage(
  repositoryUrl: string,
  tag: string,
  packageFile: string,
  caFile: string | undefined,
  out: { write(chunk: Buffer): boolean; once(event: "drain", listener: () => void): unknown },
  options?: Readonly<{ deadlineMs?: number }>,
): Promise<number>;
