import { type ReactElement, useEffect, useState } from "react";
import {
  type EkklesiaHostConfig,
  type HostDisplaySelf,
  HostProtocolError,
  loadDisplaySelf,
} from "../host-protocol.js";
import { DisplayNotice, PairingScreen } from "./PairingScreen.js";

/**
 * The platform's own display setup page, `/display/setup` (ADR 0065): where any new screen starts,
 * whatever modules are installed.
 *
 * It asks the platform who this screen is (`/api/v1/device-pairing/self`):
 *
 * - **Not paired** (or revoked): it shows a pairing code, asking to be paired as a platform display
 *   with no module. An administrator adds it in Settings → Displays, naming it and, optionally,
 *   choosing which installed module it shows.
 * - **Paired, set to show a module:** it opens that module's display page, which takes over from
 *   there exactly as a screen that had opened it directly.
 * - **Paired, nothing set yet:** it shows its name and waits. It keeps asking, every so often, so it
 *   opens the module as soon as one is set, notices if it is revoked, and keeps its credential
 *   alive while it waits (ADR 0056).
 *
 * The screen never says why something failed: anything other than "not paired" is retried.
 */

/** `/display/<name>` for the platform's setup page: a reserved module id in Core. */
export const DISPLAY_SETUP_ROUTE_NAME = "setup";

/** How often a paired screen with nothing to show asks again. */
export const DISPLAY_SETUP_RECHECK_MS = 30_000;

/** How long to wait before asking again after a failure that was not "not paired". */
export const DISPLAY_SETUP_RETRY_MS = 5_000;

type SetupState =
  | { readonly status: "loading" }
  | { readonly status: "pairing" }
  | { readonly status: "waiting"; readonly name: string }
  | { readonly status: "opening" }
  | { readonly status: "unreachable" };

export interface DisplaySetupAppProps {
  readonly config: EkklesiaHostConfig;
  /** Opens a module display page in place of this one. The entry point supplies
   * `location.replace`, so Back on a kiosk never returns here. */
  readonly openDisplay: (url: string) => void;
  /** For tests: how often to ask again while paired with nothing to show. */
  readonly recheckMs?: number;
  /** For tests: how long to wait after a failure. */
  readonly retryMs?: number;
}

function isNotPaired(error: unknown): boolean {
  return (
    error instanceof HostProtocolError &&
    (error.code === "HOST_ACCESS_DENIED" || error.code === "HOST_UNAUTHENTICATED")
  );
}

export function DisplaySetupApp(props: DisplaySetupAppProps): ReactElement {
  const { config, openDisplay } = props;
  const recheckMs = props.recheckMs ?? DISPLAY_SETUP_RECHECK_MS;
  const retryMs = props.retryMs ?? DISPLAY_SETUP_RETRY_MS;
  const [state, setState] = useState<SetupState>({ status: "loading" });
  /** Bumped to ask again: after pairing, on a recheck, or after a failure. */
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the trigger to ask again.
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = (delay: number): void => {
      timer = setTimeout(() => setAttempt((value) => value + 1), delay);
    };
    loadDisplaySelf(config, abort.signal).then(
      (self: HostDisplaySelf) => {
        if (abort.signal.aborted) {
          return;
        }
        const first = self.displays[0];
        if (first !== undefined) {
          setState({ status: "opening" });
          openDisplay(first.url);
          return;
        }
        setState({ name: self.name, status: "waiting" });
        again(recheckMs);
      },
      (error: unknown) => {
        if (abort.signal.aborted) {
          return;
        }
        if (isNotPaired(error)) {
          setState({ status: "pairing" });
          return;
        }
        setState((current) => (current.status === "waiting" ? current : { status: "unreachable" }));
        again(retryMs);
      },
    );
    return () => {
      abort.abort();
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    };
  }, [attempt, config, openDisplay, recheckMs, retryMs]);

  if (state.status === "pairing") {
    return (
      <PairingScreen
        config={config}
        hint="Enter this code in Settings → Displays → Add display. Waiting for approval…"
        moduleId={undefined}
        onRetry={() => setAttempt((value) => value + 1)}
      />
    );
  }
  if (state.status === "waiting") {
    return (
      <DisplayNotice
        headline={state.name}
        hint="Nothing is set to show here yet."
        testId="display-setup-waiting"
        title="This screen is paired"
      />
    );
  }
  if (state.status === "unreachable") {
    return (
      <DisplayNotice
        hint="Trying again…"
        testId="display-setup-unreachable"
        title="Connecting to the server"
      />
    );
  }
  return <DisplayNotice testId="display-setup-loading" title="Preparing this display…" />;
}
