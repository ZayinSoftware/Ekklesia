// Types for released-modules.mjs, plain JavaScript so that scripts/smoke-deploy.sh can run it with the
// image's own Node.js.

export interface ReleasedModule {
  readonly module: string;
  readonly package: string;
  readonly repository: string;
  readonly sha256: string;
  /** What the browser stores through the module, where it reads it back, and what it has to find there. */
  readonly stores: {
    readonly body: object;
    readonly finds: object;
    readonly path: string;
    readonly readFrom: string;
  };
  readonly version: string;
}

export function parseReleasedModules(text: string): readonly ReleasedModule[];
export function packageUrl(
  entry: Pick<ReleasedModule, "package" | "repository" | "version">,
): string;

/** The parts of a module's manifest that say what a person can open. */
export interface PublishedManifest {
  readonly entrypoints: { readonly display?: unknown; readonly ui?: unknown };
  readonly id: string;
  readonly navigation?: {
    readonly pages?: readonly { readonly id: string; readonly path: string }[];
  };
  readonly version: string;
}
export type ReleasedSurface =
  | { readonly id: string | null; readonly kind: "page"; readonly path: string }
  | { readonly kind: "display"; readonly path: string };
export interface NavigationEntry {
  readonly module: { readonly display: { readonly url: string } | null; readonly id: string };
  readonly navigation?: {
    readonly pages: readonly { readonly id: string; readonly path: string }[];
  };
}

export function declaredSurfaces(manifest: PublishedManifest): {
  readonly display: string | null;
  readonly pages: readonly { readonly id: string | null; readonly path: string }[];
};
export function holds(answer: unknown, expected: object): boolean;
export function checkReleasedModules(core: {
  readonly ask: (
    moduleId: string,
    method: "GET" | "POST",
    path: string,
    body?: object,
  ) => Promise<{ readonly body: unknown; readonly status: number }>;
  readonly check: (condition: boolean, description: string) => void;
  readonly manifests: Readonly<Record<string, PublishedManifest>>;
  readonly modules: readonly ReleasedModule[];
  readonly navigation: {
    readonly groups: readonly { readonly modules: readonly NavigationEntry[] }[];
    readonly ungrouped: readonly NavigationEntry[];
  };
  readonly open: (moduleId: string, surface: ReleasedSurface) => Promise<boolean>;
  readonly store: boolean;
}): Promise<void>;
