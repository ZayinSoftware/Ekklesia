import {
  loadModuleUi,
  ModuleUiHostError,
  type ModuleUiHostErrorCode,
  type ModuleUiImporter,
} from "@ekklesia/module-ui-host";
import {
  ModuleUiContractError,
  type ModuleUiContractErrorCode,
  type ModuleUiPrincipal,
} from "@ekklesia/module-ui-sdk";
import { type ReactElement, useEffect, useRef, useState } from "react";
import type { EkklesiaHostConfig, HostModuleUiDescriptor } from "../host-protocol.js";
import { createModuleUiContext, moduleUiSourceUrl } from "../module-context.js";

type FrameStatus = "loading" | "ready" | "failed";

type DisplayUiFailureCode =
  | ModuleUiContractErrorCode
  | ModuleUiHostErrorCode
  | "DISPLAY_UI_LOAD_FAILED"
  | "DISPLAY_UI_RUNTIME_ERROR"
  | "DISPLAY_UI_UNHANDLED_REJECTION";

function loadFailureCode(error: unknown): DisplayUiFailureCode {
  if (error instanceof ModuleUiHostError || error instanceof ModuleUiContractError) {
    return error.code;
  }
  return "DISPLAY_UI_LOAD_FAILED";
}

export interface DisplayUiFrameProps {
  readonly config: EkklesiaHostConfig;
  readonly descriptor: HostModuleUiDescriptor;
  readonly principal: ModuleUiPrincipal;
  /** The church's time zone (ADR 0142). A different one mounts the module again. */
  readonly timeZone?: string | null | undefined;
  /** Test/composition seam only. Production uses the generic loader's native dynamic import. */
  readonly importModule?: ModuleUiImporter;
  /** Host-internal signal that a module request was refused, so the host can find out whether this
   * device was revoked. It never enters the module-facing context. */
  readonly onAuthorizationResponse?: (status: 401 | 403) => void;
}

interface DisplayUiAttemptProps extends DisplayUiFrameProps {
  readonly onRetry: () => void;
}

const frameStyles = {
  container: {
    height: "100%",
    minHeight: 0,
    minWidth: 0,
    overflow: "hidden",
    width: "100%",
  },
  fallback: {
    alignItems: "center",
    color: "#57534e",
    display: "flex",
    flexDirection: "column",
    fontFamily: "system-ui, sans-serif",
    gap: "0.75rem",
    inset: 0,
    justifyContent: "center",
    padding: "1rem",
    position: "absolute",
    textAlign: "center",
  },
  frame: {
    height: "100%",
    minHeight: 0,
    minWidth: 0,
    overflow: "hidden",
    position: "relative",
    width: "100%",
  },
  message: { margin: 0 },
  retry: {
    background: "transparent",
    border: "1px solid currentColor",
    borderRadius: "0.25rem",
    color: "inherit",
    cursor: "pointer",
    font: "inherit",
    padding: "0.375rem 0.75rem",
  },
} as const;

/**
 * One disposable display mount attempt.
 *
 * Its container is never reused by another attempt. A dynamic import cannot be aborted, so this is
 * what makes a late result harmless: cleanup detaches this whole attempt; if the import later
 * resolves, it mounts only into that detached element and is immediately unmounted. A failed mount
 * may have written partial DOM before throwing, and the generic loader intentionally leaves that to
 * its host, so this boundary always clears the container before exposing its fixed failure state.
 */
function DisplayUiAttempt(props: DisplayUiAttemptProps): ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<FrameStatus>("loading");
  const {
    config,
    descriptor,
    importModule,
    onAuthorizationResponse,
    onRetry,
    principal,
    timeZone,
  } = props;
  // Read through a ref so a new callback identity can never remount a running display.
  const authorizationRef = useRef(onAuthorizationResponse);
  authorizationRef.current = onAuthorizationResponse;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    let cancelled = false;
    let failed = false;
    let listening = true;
    let mounted: Awaited<ReturnType<typeof loadModuleUi>> | undefined;
    setStatus("loading");

    const stopListening = (): void => {
      if (!listening) {
        return;
      }
      listening = false;
      window.removeEventListener("error", handlePageError);
      window.removeEventListener("unhandledrejection", handleUnhandledRejection);
    };

    const failSafely = (code: DisplayUiFailureCode): void => {
      if (cancelled || failed) {
        return;
      }
      failed = true;
      stopListening();
      container.replaceChildren();
      console.error(`[ekklesia] display UI failure module=${descriptor.id} code=${code}`);
      setStatus("failed");
      const cleanup = mounted?.unmount();
      if (cleanup) {
        void cleanup.catch(() => undefined).finally(() => container.replaceChildren());
      }
    };

    // A display route is a dedicated, single-module page. Treat any uncaught page exception or
    // rejection as fatal for that display attempt: browser frameworks may report render failures
    // after their mount call has already returned, beyond the generic loader's synchronous/awaited
    // boundary. This is intentionally page-wide rather than error attribution; there is no robust
    // cross-framework way to map a global exception back to a particular component tree.
    function handlePageError(event: ErrorEvent): void {
      // Element-targeted `error` events represent resource/media failures. Those are module state,
      // not a crashed runtime, and must not blank a whole display.
      if (event.target !== event.currentTarget) {
        return;
      }
      event.preventDefault();
      failSafely("DISPLAY_UI_RUNTIME_ERROR");
    }

    function handleUnhandledRejection(event: PromiseRejectionEvent): void {
      event.preventDefault();
      failSafely("DISPLAY_UI_UNHANDLED_REJECTION");
    }

    window.addEventListener("error", handlePageError);
    window.addEventListener("unhandledrejection", handleUnhandledRejection);

    void (async () => {
      try {
        const instance = await loadModuleUi({
          container,
          context: createModuleUiContext({
            config,
            descriptor,
            onAuthorizationResponse: (status) => {
              if (!cancelled) {
                authorizationRef.current?.(status);
              }
            },
            principal,
            timeZone,
            ...(importModule ? { importModule } : {}),
          }),
          ...(importModule ? { importModule } : {}),
          source: {
            moduleId: descriptor.id,
            url: moduleUiSourceUrl(config, descriptor),
            version: descriptor.version,
          },
        });
        if (cancelled || failed) {
          await instance.unmount().catch(() => undefined);
          container.replaceChildren();
          return;
        }
        mounted = instance;
        setStatus("ready");
      } catch (error) {
        failSafely(loadFailureCode(error));
      }
    })();

    return () => {
      cancelled = true;
      stopListening();
      const cleanup = mounted?.unmount();
      if (cleanup) {
        void cleanup.catch(() => undefined).finally(() => container.replaceChildren());
      } else {
        container.replaceChildren();
      }
    };
  }, [config, descriptor, importModule, principal, timeZone]);

  return (
    <section aria-live="polite" data-testid="display-frame" style={frameStyles.frame}>
      <div
        data-testid="display-module-container"
        ref={containerRef}
        style={frameStyles.container}
      />
      {status === "loading" ? (
        <div data-testid="display-loading" style={frameStyles.fallback}>
          <p style={frameStyles.message}>Loading display…</p>
        </div>
      ) : undefined}
      {status === "failed" ? (
        <div data-testid="display-error" style={frameStyles.fallback}>
          <p style={frameStyles.message}>This display could not be loaded.</p>
          <button
            data-testid="display-retry"
            onClick={onRetry}
            style={frameStyles.retry}
            type="button"
          >
            Retry
          </button>
        </div>
      ) : undefined}
    </section>
  );
}

/** Full-viewport module frame with a fresh container for every manual retry. */
export function DisplayUiFrame(props: DisplayUiFrameProps): ReactElement {
  const [attempt, setAttempt] = useState(0);
  return (
    <DisplayUiAttempt
      {...props}
      key={attempt}
      onRetry={() => setAttempt((current) => current + 1)}
    />
  );
}
