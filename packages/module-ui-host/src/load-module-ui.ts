import {
  type ModuleUiDefinition,
  type ModuleUiHostContext,
  type ModuleUiUnmount,
  parseModuleUiExport,
} from "@ekklesia/module-ui-sdk";
import { createIsolatedArtifactRoot, type IsolatedArtifactRoot } from "./isolated-root.js";

/**
 * How a host obtains a module's UI artifact.
 *
 * `url` is a **browser-loadable module URL**, not a filesystem path. That distinction is the whole
 * reason this type exists. Core's module discovery resolves each primary or display entrypoint to an
 * absolute path on the server's disk; a browser cannot import that, and a host that passed one here
 * would fail at run time in a way no test on a server would catch. Turning an installed artifact
 * into a URL a browser may fetch is **asset publication**, a separate concern this generic package
 * deliberately does not own. Ekklesia implements that concern for both roles at its API edge (ADR
 * 0025, ADR 0033).
 *
 * `moduleId` and `version` are the identity the host already read from the module's validated
 * manifest. They are checked against the artifact before anything is mounted.
 */
export interface ModuleUiSource {
  readonly moduleId: string;
  readonly version: string;
  readonly url: string;
}

/**
 * How the artifact is actually imported.
 *
 * Injectable because bundlers disagree about dynamic `import()`. The default is a plain
 * `import(url)` with a non-analyzable specifier, which esbuild and Rollup leave as a run-time import
 * rather than trying to resolve at build time — the behaviour a host needs, since installed modules
 * are not known when the host is built. A host whose bundler needs a specific escape hatch (Vite's
 * `/* @vite-ignore *\/`, webpack's `webpackIgnore`) supplies its own one-line importer instead of
 * this package guessing.
 *
 * Deliberately not implemented with `new Function` or `eval`: those defeat static analysis reliably
 * but require `unsafe-eval` in a Content-Security-Policy, and a host should not have to weaken its
 * CSP to load a module.
 */
export type ModuleUiImporter = (url: string) => Promise<unknown>;

const defaultImporter: ModuleUiImporter = (url) => import(url);

export interface LoadModuleUiOptions {
  readonly source: ModuleUiSource;
  /**
   * The element the loader builds this artifact's isolated root inside. The host owns it, the
   * module owns its own root's contents, and the loader adds and removes exactly one child of its
   * own (ADR 0040). The artifact never receives this element.
   */
  readonly container: Element;
  /** Supplied whole by the host. This package forwards it and never adds to it. */
  readonly context: ModuleUiHostContext;
  readonly importModule?: ModuleUiImporter;
}

/** One mounted instance. Each `loadModuleUi` call returns its own; nothing is shared or cached
 * here, so a module may be mounted into several containers at once if its own implementation
 * supports it. */
export interface MountedModuleUi {
  readonly moduleId: string;
  readonly version: string;
  /** Whether cleanup is still pending. Becomes `false` after the first {@link unmount}. */
  readonly mounted: boolean;
  /**
   * This artifact's open shadow root. Exposed so a host's own tests and diagnostics can see what an
   * artifact actually rendered; a host has no reason to write to it, and doing so would be reaching
   * into content the module owns.
   */
  readonly shadowRoot: ShadowRoot;
  /**
   * Runs the module's cleanup, if it returned one, then removes the isolated root the loader
   * created — content and installed styles together. Idempotent: the first call cleans up, later
   * calls do nothing. Safe when the module returned no cleanup function.
   */
  unmount(): Promise<void>;
}

export type ModuleUiHostErrorCode =
  | "MODULE_UI_IMPORT_FAILED"
  | "MODULE_UI_ISOLATION_UNAVAILABLE"
  | "MODULE_UI_MOUNT_FAILED"
  | "MODULE_CONTRIBUTION_UPDATE_FAILED";

const errorMessages: Readonly<Record<ModuleUiHostErrorCode, string>> = Object.freeze({
  MODULE_UI_IMPORT_FAILED: "A module UI artifact could not be imported from its published URL.",
  MODULE_UI_ISOLATION_UNAVAILABLE:
    "A module UI artifact could not be given an isolated root in this environment.",
  MODULE_UI_MOUNT_FAILED: "A module UI artifact failed while mounting.",
  MODULE_CONTRIBUTION_UPDATE_FAILED: "A contributed renderer failed while applying new input.",
});

/**
 * Carries a stable code and a fixed message, never the artifact URL or a caught cause, matching
 * every other Ekklesia error boundary. The originating error is attached as `cause` for a host's
 * own diagnostics, and is never part of the message.
 */
export class ModuleUiHostError extends Error {
  readonly code: ModuleUiHostErrorCode;

  constructor(code: ModuleUiHostErrorCode, options?: { readonly cause?: unknown }) {
    super(errorMessages[code], options);
    this.name = "ModuleUiHostError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
  }
}

/**
 * Imports a published module UI artifact, verifies it is the module the host expected, and mounts
 * it into the host's container.
 *
 * **This executes trusted first-party code in the host's own page.** A module UI artifact is
 * ordinary same-realm JavaScript once imported: it can reach the DOM, globals, and anything else the
 * page can. Nothing here is a sandbox, and publishing an artifact must never be read as evidence
 * that it is safe — only installed, reviewed modules should ever be published or mounted. Server
 * APIs remain the sole authority for authorization; a module UI that is mounted has gained no
 * privilege it did not already have (ADR 0022, ADR 0024).
 *
 * Nothing is mounted until the artifact's declared identity matches the manifest identity the host
 * passed in, so a stale or mismatched bundle fails before it can render or run `mount`.
 *
 * Every artifact is mounted into its own isolated root the loader creates inside `container`
 * (ADR 0040), and the artifact's declared `styles` are installed there. That is what keeps one
 * module's stylesheet out of the Dashboard, out of another module, and out of another contributed
 * renderer — and it applies identically to every role, so there is one mounting path rather than a
 * styled one and an unstyled one.
 */
export async function loadModuleUi(options: LoadModuleUiOptions): Promise<MountedModuleUi> {
  const { container, context, source } = options;
  const importModule = options.importModule ?? defaultImporter;

  let namespace: unknown;
  try {
    namespace = await importModule(source.url);
  } catch (error) {
    throw new ModuleUiHostError("MODULE_UI_IMPORT_FAILED", { cause: error });
  }

  // The one contract parser, reused rather than reimplemented: it validates the default export's
  // shape and that its id/version match what the host expected, and throws `ModuleUiContractError`
  // with a specific code when either fails. That error propagates unwrapped — a malformed artifact
  // is a contract violation, not a host failure.
  const definition: ModuleUiDefinition = parseModuleUiExport(namespace, {
    id: source.moduleId,
    version: source.version,
  });

  // Built before `mount` runs and torn down again if `mount` throws, so a failed artifact leaves
  // neither DOM nor styles behind.
  let isolated: IsolatedArtifactRoot;
  try {
    isolated = createIsolatedArtifactRoot(container, definition.styles);
  } catch (error) {
    throw new ModuleUiHostError("MODULE_UI_ISOLATION_UNAVAILABLE", { cause: error });
  }

  let cleanup: ModuleUiUnmount | undefined;
  try {
    const result = await definition.mount(isolated.mountTarget, context);
    if (typeof result === "function") {
      cleanup = result;
    }
  } catch (error) {
    // No cleanup is registered for a mount that never completed, so the returned handle can never
    // claim a failed module is mounted. The host's own container is deliberately left as it was:
    // the host owns it and decides what a failed mount should look like.
    isolated.dispose();
    throw new ModuleUiHostError("MODULE_UI_MOUNT_FAILED", { cause: error });
  }

  let mounted = true;
  return {
    moduleId: definition.id,
    version: definition.version,
    get mounted() {
      return mounted;
    },
    shadowRoot: isolated.shadowRoot,
    async unmount() {
      if (!mounted) {
        return;
      }
      // Marked unmounted before running cleanup, so a throwing cleanup surfaces to the host once
      // and a second call never re-runs it. The isolated root is removed in a `finally`, so a
      // module whose cleanup throws still has its styles taken out of the page.
      mounted = false;
      try {
        await cleanup?.();
      } finally {
        isolated.dispose();
      }
    },
  };
}
