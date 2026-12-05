import { useCallback, useEffect, useRef, useState } from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import {
  HostInstallationError,
  type InstallationFailure,
  type InstallationPresentation,
  type InstallationSettings,
  presentationOf,
  readInstallationSettings,
} from "../installation-protocol.js";

/**
 * What Settings → General and Branding share (ADR 0102 §9): reading the settings, adopting the
 * settings an answer carries, and how a failed change reads.
 *
 * The rule both follow (the maintainer's, from Settings → Email's review): only the server's own
 * refusal, with its code, says that nothing changed. No answer, an answer that can't be read, a
 * server error, or a page a proxy made up can follow a change the server already committed, so the
 * page says it isn't known, shows nothing that could change anything, and reads the settings again
 * before offering another change. If that read fails, it offers only Retry.
 */

export type IdentitySettingsState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly view: InstallationSettings }
  | { readonly kind: "denied" }
  | { readonly kind: "failed" };

export interface FailureCopy {
  readonly title: string;
  readonly text: string;
}

/** How a failed change reads, and what the page must do about it. */
export interface ActionFailure extends FailureCopy {
  /** Read the settings again before anything else can be changed. */
  readonly reload: boolean;
  /** The change may have been made: the server didn't say whether it was. */
  readonly uncertain: boolean;
}

export type IdentityAction = "name" | "sidebar" | "upload" | "remove-logo";

export function failureOf(error: unknown): InstallationFailure {
  return error instanceof HostInstallationError
    ? error.failure
    : { code: "HOST_REQUEST_FAILED", status: 0 };
}

/** The server's own refusal, made before it changed anything. A timeout (408) can come after the
 * request was taken, so it isn't one, and neither is a status a client or proxy made up. */
export function isServerRefusal(failure: InstallationFailure): boolean {
  return (
    failure.status >= 400 &&
    failure.status < 500 &&
    failure.status !== 408 &&
    failure.code !== "HOST_REQUEST_FAILED" &&
    failure.code !== "HOST_RESPONSE_INVALID"
  );
}

const UNKNOWN_TITLE: Readonly<Record<IdentityAction, string>> = Object.freeze({
  name: "It isn't known whether the name was saved",
  "remove-logo": "It isn't known whether the logo was removed",
  sidebar: "It isn't known whether the sidebar choice was saved",
  upload: "It isn't known whether the logo was saved",
});

const NOT_DONE: Readonly<Record<IdentityAction, string>> = Object.freeze({
  name: "The name couldn't be saved, so nothing changed. Try again in a moment.",
  "remove-logo": "The logo couldn't be removed, so nothing changed. Try again in a moment.",
  sidebar: "The sidebar choice couldn't be saved, so nothing changed. Try again in a moment.",
  upload: "The logo couldn't be saved, so nothing changed. Try again in a moment.",
});

/**
 * How a failed change reads, once the page has shown any refusal it names on a field (a name or a
 * file the server refused), and whether the page must read the settings again.
 */
export function actionFailure(failure: InstallationFailure, action: IdentityAction): ActionFailure {
  if (failure.code === "INSTALLATION_CHANGED" && failure.status === 409) {
    return {
      reload: true,
      text: "Someone changed this since you opened the page, so your change wasn't saved. The page now shows the current settings: check them and try again.",
      title: "The settings changed",
      uncertain: false,
    };
  }
  if (failure.status === 401 && isServerRefusal(failure)) {
    return {
      reload: false,
      text: "You've been signed out. Sign in again to change these settings.",
      title: "Nothing was changed",
      uncertain: false,
    };
  }
  if (failure.status === 403 && isServerRefusal(failure)) {
    return {
      reload: false,
      text: "These settings aren't available to you.",
      title: "Nothing was changed",
      uncertain: false,
    };
  }
  if (isServerRefusal(failure)) {
    return {
      reload: false,
      text: NOT_DONE[action],
      title: "Nothing was changed",
      uncertain: false,
    };
  }
  return {
    reload: true,
    text: "The server didn't confirm whether it worked, so the change may have been made. This page reads the settings again and shows them as they are now. Check them before you change anything.",
    title: UNKNOWN_TITLE[action],
    uncertain: true,
  };
}

export interface IdentitySettings {
  readonly state: IdentitySettingsState;
  /** Shows the settings an answer carried, and the shell shows the identity in them at once. */
  readonly adopt: (view: InstallationSettings) => void;
  /** Shows nothing that could change anything, and reads the settings again. */
  readonly reload: () => void;
}

/**
 * The settings, read once on opening and again whenever the page asks. Each read, and each answer
 * that carries the settings, is newer than every read still on its way: only the newest is shown, so
 * a late answer never replaces a newer one. Every view the page shows also goes to the shell, so the
 * sidebar and the tab title match what the page says.
 */
export function useIdentitySettings(
  config: EkklesiaHostConfig,
  onPresentationChanged: (presentation: InstallationPresentation) => void,
): IdentitySettings {
  const [state, setState] = useState<IdentitySettingsState>({ kind: "loading" });
  const generation = useRef(0);
  const reads = useRef(new Set<AbortController>());

  const refresh = useCallback(async (): Promise<void> => {
    const mine = ++generation.current;
    const controller = new AbortController();
    reads.current.add(controller);
    try {
      const view = await readInstallationSettings(config, controller.signal);
      if (mine === generation.current) {
        setState({ kind: "ready", view });
        onPresentationChanged(presentationOf(view));
      }
    } catch (error) {
      if (mine === generation.current && !controller.signal.aborted) {
        setState({ kind: failureOf(error).status === 403 ? "denied" : "failed" });
      }
    } finally {
      reads.current.delete(controller);
    }
  }, [config, onPresentationChanged]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const pending = reads.current;
    return () => {
      generation.current += 1;
      for (const controller of pending) {
        controller.abort();
      }
    };
  }, []);

  const adopt = useCallback(
    (view: InstallationSettings): void => {
      generation.current += 1;
      setState({ kind: "ready", view });
      onPresentationChanged(presentationOf(view));
    },
    [onPresentationChanged],
  );

  const reload = useCallback((): void => {
    generation.current += 1;
    setState({ kind: "loading" });
    void refresh();
  }, [refresh]);

  return { adopt, reload, state };
}
