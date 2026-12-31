import { designToken } from "@ekklesia/design-tokens";
import { loadModuleUi, type ModuleUiImporter } from "@ekklesia/module-ui-host";
import type { ModuleUiNavigation, ModuleUiPrincipal } from "@ekklesia/module-ui-sdk";
import { type ReactElement, useEffect, useRef, useState } from "react";
import type { EkklesiaHostConfig, HostModuleUiDescriptor } from "../host-protocol.js";
import { createModuleUiContext, moduleUiSourceUrl } from "../module-context.js";

type FrameStatus = "loading" | "ready" | "failed";

export interface ModuleUiFrameProps {
  readonly config: EkklesiaHostConfig;
  readonly descriptor: HostModuleUiDescriptor;
  readonly principal: ModuleUiPrincipal;
  /** The church's time zone (ADR 0142). A different one mounts the module again. */
  readonly timeZone?: string | null | undefined;
  /** The module's navigation capability (ADR 0063). Must be stable for the module's life: a new one
   * remounts the module. */
  readonly navigation?: ModuleUiNavigation;
  /** Host-internal session signal. It never enters the module-facing context. */
  readonly onAuthorizationResponse?: (status: 401 | 403) => void;
  /** Test-only seam, forwarded to the generic loader so a test can hold an import pending and prove
   * the stale-load rule. Production composition leaves it unset and the loader's own
   * `(url) => import(url)` runs. */
  readonly importModule?: ModuleUiImporter;
}

/**
 * Mounts exactly one module UI into a container this component owns, and tears it down again.
 *
 * ## Host-owned container, module-owned contents
 *
 * The `<div>` below belongs to the shell. The module fills it and must return an unmount that
 * empties it; it never receives the shell's header, the module list, the page root, or the document.
 * The loading and error states are rendered as siblings, so a module can never own the shell's
 * pre-mount or failure state — which is the point of the host owning them.
 *
 * ## One frame per selection, which is what defeats the stale-load race
 *
 * The parent renders this with a `key` of the module's identity, so selecting a different module
 * unmounts this component entirely and creates a fresh one with a **fresh container element**. A
 * slow import that resolves after the selection changed therefore mounts into a node that is already
 * detached from the document and is immediately unmounted by this component's own cleanup — it can
 * never render over, or into, the newer selection's container. The `cancelled` flag makes that
 * explicit rather than incidental: a load that finishes after cleanup ran is torn down at once and
 * never reaches `setStatus`, so it also cannot resurrect a stale status on a component React has
 * already discarded.
 *
 * ## Failure is the host's to render
 *
 * Every way this can fail — the artifact will not fetch, the bundle is not a module, its declared
 * identity does not match the manifest, or `mount` throws — is caught here and turned into a fixed,
 * host-owned message. Nothing from the caught error reaches the DOM: not a URL, not a path, not a
 * stack. The error object goes to the browser console, which is where a developer's diagnostics
 * belong and where ADR 0024 intends the loader's `cause` to be read. The rest of the shell keeps
 * rendering, so a broken module costs its own panel and nothing else.
 */
export function ModuleUiFrame(props: ModuleUiFrameProps): ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<FrameStatus>("loading");
  const {
    config,
    descriptor,
    importModule,
    navigation,
    onAuthorizationResponse,
    principal,
    timeZone,
  } = props;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    let cancelled = false;
    let mounted: Awaited<ReturnType<typeof loadModuleUi>> | undefined;
    setStatus("loading");

    const reportAuthorizationResponse = (status: 401 | 403): void => {
      // A module may retain an in-flight request while logout or another auth transition unmounts
      // this frame. Its eventual response still belongs to that module call, but must not be allowed
      // to cancel or overwrite the newer host transition.
      if (!cancelled) {
        onAuthorizationResponse?.(status);
      }
    };

    void (async () => {
      try {
        const instance = await loadModuleUi({
          container,
          context: createModuleUiContext({
            config,
            descriptor,
            principal,
            timeZone,
            ...(importModule ? { importModule } : {}),
            ...(navigation ? { navigation } : {}),
            ...(onAuthorizationResponse
              ? { onAuthorizationResponse: reportAuthorizationResponse }
              : {}),
          }),
          ...(importModule ? { importModule } : {}),
          source: {
            moduleId: descriptor.id,
            url: moduleUiSourceUrl(config, descriptor),
            version: descriptor.version,
          },
        });
        if (cancelled) {
          // Selection already moved on. Release it immediately rather than leaving a module running
          // in a detached container with no handle to stop it.
          await instance.unmount().catch(() => undefined);
          return;
        }
        mounted = instance;
        setStatus("ready");
      } catch (error) {
        console.error("[ekklesia] a module UI failed to load", error);
        if (!cancelled) {
          setStatus("failed");
        }
      }
    })();

    return () => {
      cancelled = true;
      // Idempotent by contract (ADR 0024), and a throwing cleanup is swallowed here: teardown is
      // already in progress, and a module that fails to clean up must not take the shell with it.
      void mounted?.unmount().catch(() => undefined);
    };
  }, [config, descriptor, importModule, navigation, onAuthorizationResponse, principal, timeZone]);

  return (
    <section
      aria-live="polite"
      style={{ display: "grid", gap: "0.75rem", minWidth: 0, width: "100%" }}
    >
      {status === "loading" ? (
        <p data-testid="module-loading" style={{ color: designToken("text.secondary"), margin: 0 }}>
          Loading module…
        </p>
      ) : undefined}
      {status === "failed" ? (
        <p data-testid="module-error" style={{ color: designToken("text.danger"), margin: 0 }}>
          This module couldn’t be loaded. Try again later, or ask an administrator.
        </p>
      ) : undefined}
      <div
        data-testid="module-container"
        ref={containerRef}
        style={{ minWidth: 0, width: "100%" }}
      />
    </section>
  );
}
