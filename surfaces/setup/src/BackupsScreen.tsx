import type { ReactElement } from "react";
import type { Ask } from "./asking.js";
import { PlaceScreen } from "./PlaceScreen.js";
import { stepsOf } from "./steps.js";

/** Where backups go. Setup goes on without them too, and they can be set up later. */
export const BackupsScreen = (props: {
  readonly ask: Ask;
  readonly installed?: true | undefined;
}): ReactElement => (
  <PlaceScreen
    ask={props.ask}
    current="Backups"
    request={(place) => ({ ask: "backups", ...place })}
    otherwise={props.installed ? "later" : "without"}
    steps={props.installed ? [] : stepsOf({ stage: "backups" })}
    title="Where should backups go?"
  />
);
