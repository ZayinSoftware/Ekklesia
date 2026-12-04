/**
 * Which navigation groups are folded shut in this browser (ADR 0067).
 *
 * A **personal, per-browser** state, exactly like the sidebar's expanded or collapsed mode
 * (ADR 0058): folding a group away on one laptop changes nothing for anyone else, and nothing on the
 * server. The groups themselves — their names, icons, members, and order — are the installation's,
 * set in Settings → Navigation; only whether each is open here lives in this browser.
 *
 * Remembered as the set of *collapsed* group ids, so a group nobody has touched — including one an
 * administrator just created — starts open. A group that no longer exists is simply never looked
 * up again; the set is bounded, so it cannot grow without limit as groups come and go.
 */
export interface NavigationExpansionPreference {
  /** The ids of the groups folded shut in this browser. */
  readCollapsed(): ReadonlySet<string>;
  writeCollapsed(collapsed: ReadonlySet<string>): void;
}

/** One namespaced key. Holds opaque group ids and nothing else — no name, no person. */
export const NAVIGATION_EXPANSION_KEY = "ekklesia.dashboard.navigation-groups";

/** More than an installation may have groups (ADR 0067), so a full set always fits. */
const MAX_REMEMBERED = 64;
const GROUP_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

/** A stored value, trusted for nothing: only a JSON array of well-formed group ids is read, and
 * anything else reads as "nothing collapsed". */
export function parseCollapsedGroups(stored: string | null | undefined): ReadonlySet<string> {
  if (typeof stored !== "string" || stored.length > 8_192) {
    return new Set();
  }
  try {
    const value: unknown = JSON.parse(stored);
    if (!Array.isArray(value)) {
      return new Set();
    }
    return new Set(
      value
        .filter(
          (entry): entry is string =>
            typeof entry === "string" && entry.length <= 64 && GROUP_ID_PATTERN.test(entry),
        )
        .slice(0, MAX_REMEMBERED),
    );
  } catch {
    return new Set();
  }
}

/**
 * This browser's `localStorage`, handed in by the entry point (the only file that touches `window`).
 * Storage can be missing, blocked, full, or throw; then the choice holds for this page only and
 * nothing breaks.
 */
export function createLocalNavigationExpansion(
  storage: Pick<Storage, "getItem" | "setItem"> | undefined,
): NavigationExpansionPreference {
  let remembered: ReadonlySet<string> | undefined;
  return {
    readCollapsed() {
      if (remembered !== undefined) {
        return remembered;
      }
      try {
        return parseCollapsedGroups(storage?.getItem(NAVIGATION_EXPANSION_KEY));
      } catch {
        return new Set();
      }
    },
    writeCollapsed(collapsed) {
      remembered = new Set([...collapsed].slice(0, MAX_REMEMBERED));
      try {
        storage?.setItem(NAVIGATION_EXPANSION_KEY, JSON.stringify([...remembered]));
      } catch {
        // Persistence is a convenience; the in-memory choice above still holds for this page.
      }
    },
  };
}

/** Nothing persisted: for tests, and for a host composed without browser storage. */
export function createMemoryNavigationExpansion(
  initial: Iterable<string> = [],
): NavigationExpansionPreference {
  let collapsed: ReadonlySet<string> = new Set(initial);
  return {
    readCollapsed: () => collapsed,
    writeCollapsed(next) {
      collapsed = new Set(next);
    },
  };
}
