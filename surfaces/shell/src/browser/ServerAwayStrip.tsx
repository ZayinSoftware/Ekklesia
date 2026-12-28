import { type ReactElement, useSyncExternalStore } from "react";
import type { ServerPresence } from "../server-presence.js";
import { ShellIcon } from "./shell-icons.js";

/**
 * At the foot of the Dashboard while the server is starting again (ADR 0143 §5), for everyone who has
 * it open. It goes away by itself.
 */
export function ServerAwayStrip(props: { readonly presence: ServerPresence }): ReactElement {
  const { presence } = props;
  const state = useSyncExternalStore(presence.subscribe, presence.state, presence.state);
  return (
    // Always there, so that what appears in it is announced.
    <div aria-live="polite" className="ek-shell-away">
      {state === "here" ? undefined : (
        <p data-testid="server-away">
          <ShellIcon name="busy" />
          {state === "away" ? "Back in a moment" : "Can’t reach the server. Still trying."}
        </p>
      )}
    </div>
  );
}
