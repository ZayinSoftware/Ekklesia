/**
 * Changes this page sent and got no answer to, because the server went away meanwhile (ADR 0152 §10). The server may
 * have kept such a change and only the answer was lost, so it is **not known to be saved**, and the page says so.
 *
 * Each is one of its own, kept by method and address and never with anything that was sent. So another request to the
 * same address that is answered later says nothing of it: only the page that made it can, once it has read what is
 * there. Otherwise it is open until the person has checked, or leaves that page. Nothing here sends anything.
 */

/**
 * - `none`: nothing is open.
 * - `unsaved`: the page still has a change that isn't known to be saved, and nothing is being done about it.
 * - `trying`: the page that made it finds out what became of it, or sends it again.
 * - `saved`: everything that was open is known to be saved now, each of them. Until `seen`.
 */
export type UnansweredState = "none" | "saved" | "trying" | "unsaved";

/** One change, in the hands of the page that made it. */
export interface ClaimedChange {
  /** The page knows whether that one is saved, and says so itself when it isn't. */
  readonly settle: (saved: boolean) => void;
}

export interface UnansweredChanges {
  readonly state: () => UnansweredState;
  /** `request` as `changeRequest` names it. */
  readonly unanswered: (request: string) => void;
  /** The page that made it takes care of it from here: the newest that nobody does. Nothing when there is none. */
  readonly claim: (request: string) => ClaimedChange | undefined;
  /** The person was told that everything is saved. */
  readonly seen: () => void;
  /** The page was left, or the person was told: whatever nobody takes care of is given up. */
  readonly forget: () => void;
  readonly subscribe: (listener: () => void) => () => void;
}

/** Requests that keep nothing a person typed: signing in and out, asking the installer, looking people up, and trying
 * the mail. Everything else that isn't a read counts, a module's requests included. */
const KEEPS_NOTHING: readonly string[] = [
  "/api/auth/",
  "/api/v1/accounts/directory",
  "/api/v1/accounts/display-names",
  "/api/v1/accounts/lookup",
  "/api/v1/installation/mail/test",
  "/api/v1/installation/setup",
  "/api/v1/module-installer/",
  "/api/v1/platform-update/",
];

/** "PUT /api/v1/…", or nothing for a request that changes nothing a person would miss. */
export function changeRequest(method: string | undefined, url: string): string | undefined {
  const verb = (method ?? "GET").toUpperCase();
  if (["GET", "HEAD", "OPTIONS"].includes(verb)) {
    return undefined;
  }
  const { pathname } = new URL(url);
  return KEEPS_NOTHING.some((path) => pathname.startsWith(path))
    ? undefined
    : `${verb} ${pathname}`;
}

export function createUnansweredChanges(): UnansweredChanges {
  const open = new Set<{ readonly request: string; claimed: boolean }>();
  const listeners = new Set<() => void>();
  /** Whether each one since nothing was open turned out to be saved. */
  let each = true;
  let saved = false;
  const state = (): UnansweredState =>
    open.size > 0
      ? [...open].every(({ claimed }) => claimed)
        ? "trying"
        : "unsaved"
      : saved
        ? "saved"
        : "none";
  const changing = (change: () => void): void => {
    const before = state();
    change();
    if (state() !== before) {
      for (const listener of [...listeners]) {
        listener();
      }
    }
  };
  const settle = (one: { readonly request: string; claimed: boolean }, isSaved: boolean): void => {
    if (!open.delete(one)) {
      return;
    }
    each &&= isSaved;
    if (open.size === 0) {
      saved = each;
      each = true;
    }
  };
  return {
    claim: (request) => {
      const one = [...open].findLast((other) => other.request === request && !other.claimed);
      if (one === undefined) {
        return undefined;
      }
      changing(() => {
        one.claimed = true;
      });
      return { settle: (isSaved) => changing(() => settle(one, isSaved)) };
    },
    forget: () =>
      changing(() => {
        for (const one of [...open]) {
          if (!one.claimed) {
            settle(one, false);
          }
        }
      }),
    seen: () =>
      changing(() => {
        saved = false;
      }),
    state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    unanswered: (request) =>
      changing(() => {
        saved = false;
        open.add({ claimed: false, request });
      }),
  };
}
