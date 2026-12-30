import { useCallback, useEffect, useMemo, useState } from "react";

const shown = (): unknown => (window.history.state as { setup?: unknown } | null)?.setup;

/**
 * The screens that this browser goes through by itself, while the server waits. Each is a page of its
 * history, so Back works. There is none when it has just come to a setup that others began.
 */
export function useScreen<Name extends string>(screens: readonly Name[]) {
  const [at, setAt] = useState(shown);
  useEffect(() => {
    const back = (): void => setAt(shown());
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  const open = useCallback((next: Name): void => {
    window.history.pushState({ setup: next }, "");
    setAt(next);
  }, []);
  /**
   * Has the server's work come between this screen and that one: Back passes over this one. Not shown at
   * once: this screen stays until the server's news of the work has come.
   */
  const replace = useCallback((next: Name | undefined): void => {
    window.history.replaceState(next === undefined ? null : { setup: next }, "");
  }, []);
  const screen = screens.find((name) => name === at);
  return useMemo(() => ({ open, replace, screen }), [open, replace, screen]);
}
