import { useCallback, useEffect, useRef, useState } from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import {
  HostInstallationError,
  type InstallationFailure,
  type InstallationSettings,
  readInstallationSettings,
} from "../installation-protocol.js";

/**
 * What Settings → General and Branding share (ADR 0102 §9): reading the settings, adopting the
 * settings an answer carries, and how a failed change reads.
 *
 * The rule both follow (the maintainer's, from Settings → Email's review): only the server's own
 * refusal, with a status and code it is known to send before writing anything, says that nothing
 * changed. No answer, an answer that can't be read, a server error, a page a proxy made up, or a code
 * this shell doesn't know can follow a change the server already committed, so the page says it
 * isn't known, shows nothing that could change anything, and reads the settings again before
 * offering another change. If that read fails, it offers only Retry.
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

/**
 * Every refusal that S4b's routes make before anything is written, as `status code`, for every change
 * (`apps/api/src/installation-settings-routes.ts` and the middleware in front of it): the cross-site
 * refusal, an untrusted `Origin`, the owner gate, the body limit, a body of the wrong shape, a
 * malformed revision, and a stale one.
 */
const REFUSED_BEFORE_ANY_CHANGE: readonly string[] = [
  "403 CROSS_SITE_REQUEST_REFUSED",
  "403 UNTRUSTED_ORIGIN",
  "403 AUTHORIZATION_DENIED",
  "413 REQUEST_BODY_TOO_LARGE",
  "400 INVALID_REQUEST",
  "400 INSTALLATION_REVISION_INVALID",
  "409 INSTALLATION_CHANGED",
];

/** Each change's own refusals of the value it was given, also made before anything is written. */
const REFUSED_VALUE: Readonly<Record<IdentityAction, readonly string[]>> = Object.freeze({
  name: ["400 INSTALLATION_NAME_INVALID"],
  "remove-logo": [],
  sidebar: ["400 INSTALLATION_SIDEBAR_INVALID"],
  upload: ["400 INSTALLATION_LOGO_INVALID", "415 INSTALLATION_LOGO_INVALID"],
});

/**
 * Whether this answer is one the server is known to give, for this change, only before it has written
 * anything. An explicit list, not a range of statuses: any other answer, a `4xx` with a code this list
 * doesn't name included, may follow a change, and so is an unknown outcome.
 */
export function isServerRefusal(failure: InstallationFailure, action: IdentityAction): boolean {
  const answer = `${failure.status} ${failure.code}`;
  return REFUSED_BEFORE_ANY_CHANGE.includes(answer) || REFUSED_VALUE[action].includes(answer);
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
  if (!isServerRefusal(failure, action)) {
    return {
      reload: true,
      text: "The server didn't confirm whether it worked, so the change may have been made. This page reads the settings again and shows them as they are now. Check them before you change anything.",
      title: UNKNOWN_TITLE[action],
      uncertain: true,
    };
  }
  if (failure.code === "INSTALLATION_CHANGED") {
    return {
      reload: true,
      text: "Someone changed this since you opened the page, so your change wasn't saved. The page now shows the current settings: check them and try again.",
      title: "The settings changed",
      uncertain: false,
    };
  }
  if (failure.code === "AUTHORIZATION_DENIED") {
    return {
      reload: false,
      text: "These settings aren't available to you, or you've been signed out.",
      title: "Nothing was changed",
      uncertain: false,
    };
  }
  return {
    reload: false,
    text: NOT_DONE[action],
    title: "Nothing was changed",
    uncertain: false,
  };
}

export interface IdentitySettings {
  readonly state: IdentitySettingsState;
  /** Shows the settings an answer carried, and passes them to the shell, which shows what is newer.
   * Once the page is gone, only the shell is told: it never takes an older field. */
  readonly adopt: (view: InstallationSettings) => void;
  /** Shows nothing that could change anything, and reads the settings again. */
  readonly reload: () => void;
}

/**
 * The settings, read once on opening and again whenever the page asks. Each read, and each answer
 * that carries the settings, is newer than every read still on its way: only the newest is shown, so
 * a late answer never replaces a newer one. Every view also goes to the shell, which reconciles it
 * field by field by revision (`reconcileIdentity`), so the sidebar and the tab title match the
 * newest settings any page has seen, and a page left mid-change can't put back older ones. Once the
 * page is gone, it starts no read of its own.
 */
export function useIdentitySettings(
  config: EkklesiaHostConfig,
  onSettingsSeen: (settings: InstallationSettings) => void,
): IdentitySettings {
  const [state, setState] = useState<IdentitySettingsState>({ kind: "loading" });
  const generation = useRef(0);
  const reads = useRef(new Set<AbortController>());
  const alive = useRef(true);

  const refresh = useCallback(async (): Promise<void> => {
    if (!alive.current) {
      return;
    }
    const mine = ++generation.current;
    const controller = new AbortController();
    reads.current.add(controller);
    try {
      const view = await readInstallationSettings(config, controller.signal);
      if (mine === generation.current) {
        setState({ kind: "ready", view });
        onSettingsSeen(view);
      }
    } catch (error) {
      if (mine === generation.current && !controller.signal.aborted) {
        const failure = failureOf(error);
        setState({
          kind:
            failure.status === 403 && failure.code === "AUTHORIZATION_DENIED" ? "denied" : "failed",
        });
      }
    } finally {
      reads.current.delete(controller);
    }
  }, [config, onSettingsSeen]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const pending = reads.current;
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current += 1;
      for (const controller of pending) {
        controller.abort();
      }
    };
  }, []);

  const adopt = useCallback(
    (view: InstallationSettings): void => {
      onSettingsSeen(view);
      if (alive.current) {
        generation.current += 1;
        setState({ kind: "ready", view });
      }
    },
    [onSettingsSeen],
  );

  const reload = useCallback((): void => {
    if (!alive.current) {
      return;
    }
    generation.current += 1;
    setState({ kind: "loading" });
    void refresh();
  }, [refresh]);

  return { adopt, reload, state };
}
