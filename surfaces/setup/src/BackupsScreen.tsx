import type { ReactElement } from "react";
import type { Ask } from "./asking.js";
import { PlaceScreen } from "./PlaceScreen.js";
import { stepsOf } from "./steps.js";

/** Where backups go. Setup goes on without them too. */
export const BackupsScreen = (props: { readonly ask: Ask }): ReactElement => (
  <PlaceScreen
    ask={props.ask}
    current="Backups"
    request={(place) => ({ ask: "backups", ...place })}
    skip
    steps={stepsOf({ stage: "backups" })}
    title="Where should backups go?"
  />
);
