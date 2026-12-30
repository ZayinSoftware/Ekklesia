/**
 * Changes this page sent and got no answer to, because the server went away meanwhile (ADR 0152 §10). The server may
 * have kept such a change and only the answer was lost, so it is **not known to be saved**, and the page says so.
 *
 * Kept by method and address, never with anything that was sent. It is settled by an answer to the same request, sent
 * again by the person or by the page that made it, or given up when that page is left. Nothing here sends anything.
 */

/**
 * - `none`: nothing is open.
 * - `unsaved`: the page still has a change that isn't known to be saved, and nothing is being done about it.
 * - `trying`: the page that made it finds out what became of it, or sends it again.
 * - `saved`: everything that was open is saved now. Until `seen`.
 */
export type UnansweredState = "none" | "saved" | "trying" | "unsaved";

export interface UnansweredChanges {
  readonly state: () => UnansweredState;
  /** `request` as `changeRequest` names it. */
  readonly unanswered: (request: string) => void;
  /** The same request got an answer: it was done, or refused, which the page then says itself. */
  readonly answered: (request: string, done: boolean) => void;
  /** The page that made it takes care of it from here. False when there is no such change. */
  readonly claim: (request: string) => boolean;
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
  /** Whether its page takes care of it. */
  const open = new Map<string, boolean>();
  const listeners = new Set<() => void>();
  let saved = false;
  const state = (): UnansweredState =>
    open.size > 0
      ? [...open.values()].every((claimed) => claimed)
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
  return {
    answered: (request, done) =>
      changing(() => {
        // Only when nothing else is open does the page say that everything is saved.
        if (open.delete(request) && open.size === 0) {
          saved = done;
        }
      }),
    claim: (request) => {
      if (!open.has(request)) {
        return false;
      }
      changing(() => open.set(request, true));
      return true;
    },
    forget: () =>
      changing(() => {
        for (const [request, claimed] of [...open]) {
          if (!claimed) {
            open.delete(request);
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
        open.set(request, false);
      }),
  };
}
