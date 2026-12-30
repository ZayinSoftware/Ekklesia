// Types for released-modules.mjs, plain JavaScript so that scripts/smoke-deploy.sh can run it with the
// image's own Node.js.

export interface ReleasedModule {
  readonly module: string;
  readonly package: string;
  readonly repository: string;
  readonly sha256: string;
  /** What the browser asks the module to store, so that "its data is still there" means something. */
  readonly stores: { readonly body: object; readonly path: string };
  readonly version: string;
}

export function parseReleasedModules(text: string): readonly ReleasedModule[];
export function packageUrl(
  entry: Pick<ReleasedModule, "package" | "repository" | "version">,
): string;
