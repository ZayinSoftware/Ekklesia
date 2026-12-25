import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import {
  HostInstallationError,
  type InstallationFailure,
  type InstallationSettings,
  readInstallationSettings,
} from "../installation-protocol.js";

/**
 * What Settings → Branding uses for the church's name, logos and sidebar (ADR 0102 §9, ADR 0129,
 * ADR 0133):
 * reading the settings, adopting the settings an answer carries, and how a failed change reads.
 *
 * The rule every change follows (the maintainer's, from Settings → Email's review): only the server's own
 * refusal, with a status and code it is known to send before writing anything, says that nothing
 * changed. No answer, an answer that can't be read, a server error, a page a proxy made up, or a code
 * this shell doesn't know can follow a change the server already committed, so the page says it
 * isn't known, shows nothing that could change anything, and reads the settings again before
 * offering another change. If that read fails, it offers only Retry.
 *
 * That read is the shell's (`useSharedIdentity`), not the page's: the owner may have left the page
 * before the answer was lost, and the page, when it shows again, waits for it before offering a
 * change.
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

export type IdentityAction =
  | "name"
  | "sidebar"
  | "upload"
  | "remove-logo"
  | "upload-compact-logo"
  | "remove-compact-logo";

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
  "remove-compact-logo": [],
  "remove-logo": [],
  sidebar: ["400 INSTALLATION_SIDEBAR_INVALID"],
  upload: ["400 INSTALLATION_LOGO_INVALID", "415 INSTALLATION_LOGO_INVALID"],
  "upload-compact-logo": ["400 INSTALLATION_LOGO_INVALID", "415 INSTALLATION_LOGO_INVALID"],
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
  "remove-compact-logo": "It isn't known whether the icon was removed",
  "remove-logo": "It isn't known whether the logo was removed",
  sidebar: "It isn't known whether the sidebar choice was saved",
  upload: "It isn't known whether the logo was saved",
  "upload-compact-logo": "It isn't known whether the icon was saved",
});

const NOT_DONE: Readonly<Record<IdentityAction, string>> = Object.freeze({
  name: "The name couldn't be saved, so nothing changed. Try again in a moment.",
  "remove-compact-logo": "The icon couldn't be removed, so nothing changed. Try again in a moment.",
  "remove-logo": "The logo couldn't be removed, so nothing changed. Try again in a moment.",
  sidebar: "The sidebar choice couldn't be saved, so nothing changed. Try again in a moment.",
  upload: "The logo couldn't be saved, so nothing changed. Try again in a moment.",
  "upload-compact-logo": "The icon couldn't be saved, so nothing changed. Try again in a moment.",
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

/** Why the settings couldn't be read: not this person's to read, or anything else. */
function unreadable(error: unknown): IdentitySettingsState {
  const failure = failureOf(error);
  return failure.status === 403 && failure.code === "AUTHORIZATION_DENIED"
    ? { kind: "denied" }
    : { kind: "failed" };
}

/**
 * The newer of each field of two settings, by its revision. Each field keeps its own revision, so a
 * change made from what this shows still names the revision of the value it shows, and an older
 * answer never puts back an older value.
 */
export function newestSettings(
  mine: InstallationSettings,
  theirs: InstallationSettings,
): InstallationSettings {
  const name = theirs.nameRevision >= mine.nameRevision ? theirs : mine;
  const logo = theirs.logoRevision >= mine.logoRevision ? theirs : mine;
  const compactLogo = theirs.compactLogoRevision >= mine.compactLogoRevision ? theirs : mine;
  const sidebar = theirs.sidebarRevision >= mine.sidebarRevision ? theirs : mine;
  return {
    compactLogo: compactLogo.compactLogo,
    compactLogoRevision: compactLogo.compactLogoRevision,
    logo: logo.logo,
    logoRevision: logo.logoRevision,
    name: name.name,
    nameRevision: name.nameRevision,
    sidebar: sidebar.sidebar,
    sidebarRevision: sidebar.sidebarRevision,
  };
}

/**
 * The shell's own read of the settings after a change whose outcome isn't known. `state` is
 * `undefined` until there has been one, and while it is under way or has failed, neither page offers
 * a change.
 */
export interface IdentityCheck {
  /** Counts the reads; each is newer than the last. */
  readonly id: number;
  readonly state: IdentitySettingsState | undefined;
}

/** What the shell shares with the pages that change the church's identity (Settings → Branding,
 * and the sidebar choice on Settings → Navigation), whenever one shows. */
export interface SharedIdentity {
  /** Every settings a page read or a change answered with: the shell shows what is newer, field by
   * field (`reconcileIdentity`), and so does whichever page shows (`latest`). */
  readonly seen: (settings: InstallationSettings) => void;
  /**
   * The newest of each field of every settings seen so far, by its revision, or `undefined` before
   * any. A page that shows takes from it what is newer than its own, so a change answered after the
   * owner left the page that made it (a name saved on Branding while Navigation is open) shows on
   * the page open now, as it does in the sidebar, without another read.
   */
  readonly latest: InstallationSettings | undefined;
  readonly check: IdentityCheck;
  /** Reads the settings for the shell, replacing any such read still on its way: after a change
   * whose outcome isn't known, and for Retry once that read failed. */
  readonly reconcile: () => void;
}

/**
 * The shell's side of `SharedIdentity`. It lives as long as the signed-in shell, not as long as a
 * page, so a change answered after its page was left is still read for, and its settings still reach
 * the sidebar, the tab title, and whichever page shows. `clear` ends it, on signing out.
 */
export function useSharedIdentity(
  config: EkklesiaHostConfig,
  show: (settings: InstallationSettings) => void,
): SharedIdentity & { readonly clear: () => void } {
  const [check, setCheck] = useState<IdentityCheck>({ id: 0, state: undefined });
  const [latest, setLatest] = useState<InstallationSettings | undefined>(undefined);
  const reads = useRef(0);
  const current = useRef<AbortController | undefined>(undefined);

  const seen = useCallback(
    (settings: InstallationSettings): void => {
      show(settings);
      setLatest((shown) => (shown === undefined ? settings : newestSettings(shown, settings)));
    },
    [show],
  );

  const reconcile = useCallback((): void => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    const id = ++reads.current;
    setCheck({ id, state: { kind: "loading" } });
    const settled = (): boolean => {
      if (controller.signal.aborted || current.current !== controller) {
        return false;
      }
      current.current = undefined;
      return true;
    };
    readInstallationSettings(config, controller.signal).then(
      (view) => {
        if (settled()) {
          seen(view);
          setCheck({ id, state: { kind: "ready", view } });
        }
      },
      (error: unknown) => {
        if (settled()) {
          setCheck({ id, state: unreadable(error) });
        }
      },
    );
  }, [config, seen]);

  const clear = useCallback((): void => {
    current.current?.abort();
    current.current = undefined;
    setCheck({ id: reads.current, state: undefined });
    setLatest(undefined);
  }, []);

  useEffect(() => () => current.current?.abort(), []);

  return useMemo(
    () => ({ check, clear, latest, reconcile, seen }),
    [check, clear, latest, reconcile, seen],
  );
}

/** Whether the shell's read after an unknown outcome hasn't yet given the settings. */
function unresolved(check: IdentityCheck): boolean {
  return check.state !== undefined && check.state.kind !== "ready";
}

export interface IdentitySettings {
  /** What the page shows: its own settings, with the newer of each field of every settings the
   * shell has seen since (`SharedIdentity.latest`, its own read after an unknown outcome included),
   * and nothing that could change anything while that read is under way or has failed. */
  readonly state: IdentitySettingsState;
  /** Shows the settings an answer carried, and passes them to the shell, which shows what is newer.
   * Once the page is gone, only the shell is told: it never takes an older field. */
  readonly adopt: (view: InstallationSettings) => void;
  /** Retry, after a read failed: the shell's, when that is the read the page waits for. */
  readonly retry: () => void;
  /**
   * What a failed change leads to. When its outcome isn't known, the shell reads the settings, and
   * every page waits for that read; when someone else changed them, this page reads them again. Safe
   * once the page is gone: the shell's read still happens, for whichever page shows then.
   */
  readonly recover: (failure: ActionFailure) => void;
}

/**
 * The settings, read once on opening and again whenever the page asks. Each read is newer than every
 * read still on its way: only the newest is shown, so a late read never replaces a newer one. An
 * answer that carries the settings adds the newer of its fields to what the page shows, and, while
 * the page waits for a read, to what that read gives. Every view also goes to the shell, which
 * reconciles it field by field by revision (`reconcileIdentity`), so the sidebar and the tab title
 * match the newest settings any page has seen, and a page left mid-change can't put back older ones.
 * Once the page is gone, it starts no read of its own.
 *
 * After a change whose outcome isn't known, from this page or one the owner has since left, the page
 * waits for the shell's read (`SharedIdentity.check`), and offers only Retry if it fails. Opening a
 * page while that read has failed tries it again.
 *
 * A change another page made, answered while this page shows, reaches it too (`SharedIdentity.latest`),
 * field by field by revision, so the two pages never disagree with each other or with the sidebar.
 * It is added only to settings this page has read: never while the page waits to read them again
 * after someone else changed them, and never instead of the shell's read after an unknown outcome.
 */
export function useIdentitySettings(
  config: EkklesiaHostConfig,
  identity: SharedIdentity,
): IdentitySettings {
  const { check, latest, reconcile, seen } = identity;
  const [state, setState] = useState<IdentitySettingsState>({ kind: "loading" });
  const generation = useRef(0);
  const reads = useRef(new Set<AbortController>());
  const alive = useRef(true);
  const opening = useRef(check.state?.kind);
  // Whether the page shows settings it has read: false from opening, and from asking to read them
  // again, until such a read gives them.
  const settled = useRef(false);
  // Answers that arrived while the page waited for a read, or after its read failed: the newer of
  // each of their fields goes with what the read gives, and never instead of it.
  const meanwhile = useRef<InstallationSettings | undefined>(undefined);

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
        const answered = meanwhile.current;
        meanwhile.current = undefined;
        settled.current = true;
        setState({
          kind: "ready",
          view: answered === undefined ? view : newestSettings(answered, view),
        });
        seen(view);
      }
    } catch (error) {
      if (mine === generation.current && !controller.signal.aborted) {
        setState(unreadable(error));
      }
    } finally {
      reads.current.delete(controller);
    }
  }, [config, seen]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Opened while the shell's read after an unknown outcome has failed: opening tries it again.
  useEffect(() => {
    if (opening.current === "failed" || opening.current === "denied") {
      reconcile();
    }
  }, [reconcile]);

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

  // Field by field: the name and the sidebar choice can each be on their way at once, and an older
  // answer about one never puts back an older value of the other. While the page waits to read the
  // settings again (after someone else changed them), or that read has failed, an answer neither
  // ends that wait nor stands in for the read: it may have been made before the change that made
  // the page read again. It only adds the newer of its fields to what the read gives.
  const adopt = useCallback(
    (view: InstallationSettings): void => {
      seen(view);
      if (!alive.current) {
        return;
      }
      if (!settled.current) {
        meanwhile.current =
          meanwhile.current === undefined ? view : newestSettings(meanwhile.current, view);
        return;
      }
      setState((current) =>
        current.kind === "ready"
          ? { kind: "ready", view: newestSettings(current.view, view) }
          : current,
      );
    },
    [seen],
  );

  const reload = useCallback((): void => {
    if (!alive.current) {
      return;
    }
    settled.current = false;
    generation.current += 1;
    setState({ kind: "loading" });
    void refresh();
  }, [refresh]);

  const recover = useCallback(
    (failure: ActionFailure): void => {
      if (failure.uncertain) {
        reconcile();
      } else if (failure.reload) {
        reload();
      }
    },
    [reconcile, reload],
  );

  const theirs = check.state;
  const read: IdentitySettingsState =
    theirs === undefined
      ? state
      : theirs.kind !== "ready"
        ? theirs
        : state.kind === "ready"
          ? { kind: "ready", view: newestSettings(state.view, theirs.view) }
          : state;
  // What every page and change has given since, newer field by field, only once the page shows
  // settings it has read (and the shell's read, when there is one, has given them).
  const shown: IdentitySettingsState =
    read.kind === "ready" && latest !== undefined
      ? { kind: "ready", view: newestSettings(read.view, latest) }
      : read;

  return { adopt, recover, retry: unresolved(check) ? reconcile : reload, state: shown };
}
