import { type ReactElement, useEffect, useRef, useState } from "react";
import {
  type EkklesiaHostConfig,
  HostProtocolError,
  pollDevicePairing,
  requestDevicePairing,
} from "../host-protocol.js";
import { readInstallationPresentation } from "../installation-protocol.js";

/**
 * What an unpaired screen shows: a short code, and nothing else of consequence.
 *
 * This page is looked at by whoever walks past a television, so it deliberately carries no request
 * id, no claim secret, no permission id, no module internals, and no server URL beyond the one the
 * browser is already on. The code is the only thing on it that means anything, and the code is
 * useless on its own — approving it requires an administrator, and collecting the credential
 * requires the HttpOnly cookie this browser holds and nobody watching can see (ADR 0036).
 */
const pairingStyles = {
  code: {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: "clamp(3rem, 14vw, 9rem)",
    fontWeight: 600,
    letterSpacing: "0.15em",
    lineHeight: 1.1,
    margin: 0,
  },
  hint: {
    color: "#78716c",
    fontFamily: "system-ui, sans-serif",
    margin: 0,
    maxWidth: "40ch",
  },
  name: {
    fontFamily: "system-ui, sans-serif",
    fontSize: "clamp(1.5rem, 4vw, 2.5rem)",
    fontWeight: 600,
    margin: 0,
    maxWidth: "40ch",
    overflowWrap: "anywhere",
  },
  root: {
    alignItems: "center",
    background: "#0c0a09",
    color: "#fafaf9",
    display: "flex",
    flexDirection: "column",
    gap: "1.5rem",
    height: "100%",
    justifyContent: "center",
    minHeight: "100dvh",
    padding: "2rem",
    textAlign: "center",
  },
  title: { fontFamily: "system-ui, sans-serif", fontSize: "1.25rem", fontWeight: 500, margin: 0 },
} as const;

type PairingState =
  | { readonly status: "requesting" }
  | { readonly status: "waiting"; readonly code: string }
  | { readonly status: "unavailable" };

export interface PairingScreenProps {
  readonly config: EkklesiaHostConfig;
  /** The module display this screen is on, or `undefined` on the platform's own `/display/setup`,
   * which pairs a platform display with no module yet (ADR 0065). */
  readonly moduleId: string | undefined;
  /** What the screen tells whoever is setting it up. */
  readonly hint?: string;
  /** Called once the host has issued this device its session, so the display mounts itself without
   * anyone touching the television. */
  readonly onRetry: () => void;
}

/**
 * A calm full-screen message in the pairing screen's own style: a title, an optional large line,
 * and a hint. For the platform setup page's "paired, nothing to show yet" (ADR 0065).
 */
export function DisplayNotice(props: {
  readonly title: string;
  readonly headline?: string;
  readonly hint?: string;
  readonly testId: string;
}): ReactElement {
  return (
    <div data-testid={props.testId} style={pairingStyles.root}>
      <p style={pairingStyles.title}>{props.title}</p>
      {props.headline === undefined ? undefined : (
        <p
          data-testid={`${props.testId}-headline`}
          style={{ ...pairingStyles.code, fontSize: "clamp(2rem, 8vw, 5rem)", letterSpacing: 0 }}
        >
          {props.headline}
        </p>
      )}
      {props.hint === undefined ? undefined : <p style={pairingStyles.hint}>{props.hint}</p>}
    </div>
  );
}

/**
 * The church's name, as a heading above the code, when one is set (ADR 0102 §9): read from the
 * public presentation, so whoever is setting the screen up can see whose it is. Nothing is shown
 * until it arrives, and nothing at all when it can't be read: the screen is neutral, never the
 * product's name (ADR 0046).
 */
function useInstallationName(config: EkklesiaHostConfig): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    readInstallationPresentation(config, abort.signal).then(
      (presentation) => {
        if (!abort.signal.aborted) {
          setName(presentation.name);
        }
      },
      () => undefined,
    );
    return () => abort.abort();
  }, [config]);
  return name;
}

export function PairingScreen(props: PairingScreenProps): ReactElement {
  const { config, moduleId, onRetry } = props;
  const [state, setState] = useState<PairingState>({ status: "requesting" });
  const name = useInstallationName(config);
  const pairedRef = useRef(onRetry);
  pairedRef.current = onRetry;

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const stop = (): void => {
      stopped = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    };

    const begin = async (): Promise<void> => {
      let requested: { code: string; pollIntervalMs: number };
      try {
        requested = await requestDevicePairing(config, moduleId, abort.signal);
      } catch (error) {
        if (!abort.signal.aborted) {
          // Never surfaces the underlying reason on a public screen.
          if (!(error instanceof HostProtocolError)) {
            console.error("[ekklesia] pairing request failed");
          }
          setState({ status: "unavailable" });
        }
        return;
      }
      if (stopped || abort.signal.aborted) {
        return;
      }
      setState({ code: requested.code, status: "waiting" });

      const poll = async (): Promise<void> => {
        if (stopped || abort.signal.aborted) {
          return;
        }
        let status: string;
        try {
          status = await pollDevicePairing(config, abort.signal);
        } catch {
          // A transient failure is not a reason to abandon a screen that may be on a wall; it asks
          // again on the next tick.
          timer = setTimeout(() => void poll(), requested.pollIntervalMs);
          return;
        }
        if (status === "paired") {
          stop();
          pairedRef.current();
          return;
        }
        if (status === "expired" || status === "unknown") {
          // The code aged out before anyone approved it. Draw a fresh one rather than leaving a
          // dead number on the screen.
          stop();
          void begin();
          return;
        }
        timer = setTimeout(() => void poll(), requested.pollIntervalMs);
      };
      timer = setTimeout(() => void poll(), requested.pollIntervalMs);
    };

    void begin();
    return () => {
      stop();
      abort.abort();
    };
  }, [config, moduleId]);

  return (
    <div data-testid="display-pairing" style={pairingStyles.root}>
      {name === null ? undefined : (
        <h1 data-testid="display-pairing-name" style={pairingStyles.name}>
          {name}
        </h1>
      )}
      {state.status === "waiting" ? (
        <>
          <p style={pairingStyles.title}>Pair this display</p>
          <p data-testid="display-pairing-code" style={pairingStyles.code}>
            {state.code}
          </p>
          <p style={pairingStyles.hint}>
            {props.hint ??
              "Enter this code in Settings → Displays → Add display. Waiting for approval…"}
          </p>
        </>
      ) : undefined}
      {state.status === "requesting" ? (
        <p style={pairingStyles.title}>Preparing this display…</p>
      ) : undefined}
      {state.status === "unavailable" ? (
        <p data-testid="display-pairing-unavailable" style={pairingStyles.title}>
          This display is not available.
        </p>
      ) : undefined}
    </div>
  );
}
