/** Types for `pack-hooks.cjs`, the pnpm hooks applied to `pnpm pack` by scripts/package-release.ts. */
type Manifest = Record<string, unknown>;

export declare const hooks: {
  beforePacking(manifest: Manifest, directory: string): Manifest;
};

export declare function inSourceOrder(packed: unknown, source: unknown): unknown;
