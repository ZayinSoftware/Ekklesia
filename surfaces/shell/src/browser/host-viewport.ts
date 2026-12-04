/**
 * Whether the Dashboard is laid out for a phone (ADR 0058).
 *
 * Below the breakpoint the sidebar becomes a drawer with the same navigation; at and above it the
 * collapsible sidebar is shown, tablets included (DESIGN.md §4.6–4.7). The shell reads the answer
 * through this interface rather than from `window.matchMedia`, so the entry point stays the only
 * file that touches a browser global and every responsive behaviour is testable by resizing an
 * in-memory viewport.
 */
export interface HostViewport {
  isCompact(): boolean;
  subscribe(listener: () => void): () => void;
}

/** `em` in a media query is the browser's initial font size, so the breakpoint follows a person's
 * own text-size setting: 48em is 768px at the default 16px. */
export const HOST_COMPACT_MEDIA_QUERY = "(max-width: 47.999em)";

type MediaQueryListLike = Pick<MediaQueryList, "matches"> & {
  addEventListener(type: "change", listener: () => void): void;
  removeEventListener(type: "change", listener: () => void): void;
};

/** The browser's media query, handed in by the entry point. Without one, the wide layout. */
export function createBrowserHostViewport(
  matchMedia: ((query: string) => MediaQueryListLike) | undefined,
): HostViewport {
  const mediaQuery = matchMedia?.(HOST_COMPACT_MEDIA_QUERY);
  return {
    isCompact: () => mediaQuery?.matches ?? false,
    subscribe(listener) {
      mediaQuery?.addEventListener("change", listener);
      return () => mediaQuery?.removeEventListener("change", listener);
    },
  };
}

export interface MemoryHostViewport extends HostViewport {
  setCompact(compact: boolean): void;
}

export function createMemoryHostViewport(compact = false): MemoryHostViewport {
  let current = compact;
  const listeners = new Set<() => void>();
  return {
    isCompact: () => current,
    setCompact(next) {
      if (next === current) {
        return;
      }
      current = next;
      for (const listener of [...listeners]) {
        listener();
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
