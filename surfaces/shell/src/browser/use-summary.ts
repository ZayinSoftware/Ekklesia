import { useEffect, useState } from "react";

export type Loaded<T> =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly value: T }
  | { readonly kind: "failed" };

/** Reads one summary's data once, only when `enabled`; a refusal or failure is just "failed". */
export function useSummary<T>(
  enabled: boolean,
  load: (signal: AbortSignal) => Promise<T>,
): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ kind: "loading" });
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const controller = new AbortController();
    load(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) {
          setState({ kind: "ready", value });
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setState({ kind: "failed" });
        }
      },
    );
    return () => controller.abort();
  }, [enabled, load]);
  return state;
}
