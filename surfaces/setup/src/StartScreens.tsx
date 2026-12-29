import {
  isStorageFolder,
  isStorageServer,
  type SetupStage,
  type SetupState,
} from "@ekklesia/setup-link";
import { Button } from "@ekklesia/ui";
import { type ReactElement, useCallback, useEffect, useState } from "react";
import { ADDRESS_SCREENS, type AddressScreen, AddressScreens, useTyped } from "./AddressScreens.js";
import { type Ask, type Refusal, Refused, useAsk } from "./asking.js";
import { BackupsScreen } from "./BackupsScreen.js";
import { RestoreKeyScreen } from "./CloudflareScreen.js";
import { PLACE_PROBLEM, TRIAL_LIMITS } from "./copy.js";
import { useScreen } from "./history.js";
import { Icon } from "./icons.js";
import { type GivenKit, KitFileScreen, KitPaperScreen, NO_GROUPS } from "./KitGiven.js";
import { Actions, Card, type Choice, Doors, Step } from "./layout.js";
import { TokenScreen } from "./OwnScreens.js";
import { PlaceScreen } from "./PlaceScreen.js";
import { FoundScreen, NotFoundScreen, OlderScreen } from "./RestoreScreens.js";
import { RouterScreen } from "./RouterScreen.js";
import { ReplacedScreen } from "./ServerScreens.js";
import { asksAddress, restoreSteps, STEPS, stepsOf } from "./steps.js";

/** The screens before anything has begun. Each is a page of this browser's history, so Back works. */
const SCREENS = [
  "first",
  // A new installation.
  ...ADDRESS_SCREENS,
  "trial",
  "backups",
  // One that is brought back. `found` is also why none was.
  "kit",
  "paper",
  "place",
  "found",
  "older",
  "address",
  // The address it gets instead of the one it had.
  ...ADDRESS_SCREENS.map((screen) => `new-${screen}` as const),
] as const;
type Before = (typeof SCREENS)[number];
const isAddressScreen = (screen: string): screen is AddressScreen =>
  (ADDRESS_SCREENS as readonly string[]).includes(screen);

const FIRST: readonly Choice<Before>[] = [
  { icon: "new", title: "Start new", value: "who" },
  { hint: "For a move, or a lost server", icon: "backup", title: "Restore a backup", value: "kit" },
];

const TRIAL_STEPS = stepsOf({ reach: "trial", stage: "start" });

function TrialScreen(props: { readonly ask: Ask }): ReactElement {
  const { asking, refused, send } = useAsk(props.ask);
  return (
    <Step current="Address" steps={TRIAL_STEPS} title="Just trying it out">
      <ul className="setup-panel setup-notes">
        {TRIAL_LIMITS.map((limit) => (
          <li key={limit}>
            <Icon name="note" size={19} />
            {limit}
          </li>
        ))}
      </ul>
      <Refused refusal={refused} />
      <Actions>
        <Button
          disabled={asking}
          onClick={() => void send({ ask: "reach", reach: "trial" })}
          size="lg"
          variant="primary"
        >
          Continue
        </Button>
      </Actions>
    </Step>
  );
}

/** What was wrong with a kit's place, or with the kit for it: all of it can be put right on one screen. */
const isOfPlace = ({ problem }: Refusal): boolean =>
  problem === "login" || problem === "folder" || problem in PLACE_PROBLEM;

/**
 * Bringing an installation back (ADR 0135 §10), up to the moment it begins. The kit stays in this page's
 * memory, and only while it is needed: the browser's history has the names of the screens alone.
 */
function RestoreStart(props: {
  readonly ask: Ask;
  readonly at: Before;
  readonly open: (screen: Before) => void;
  readonly replace: (screen: Before) => void;
  readonly state: SetupState;
  readonly typed: ReturnType<typeof useTyped>;
}): ReactElement {
  const { ask, at, open, replace, state } = props;
  const [kit, setKit] = useState<GivenKit>();
  const [groups, setGroups] = useState(NO_GROUPS);
  const [refusal, setRefusal] = useState<Refusal>();
  const { asking, forget, refused, send } = useAsk(ask);
  const steps = restoreSteps(state.stage === "found" ? state : undefined);
  const taken = useCallback(() => replace("found"), [replace]);
  const give = useCallback(
    async (given: GivenKit): Promise<void> => {
      setKit(given);
      setRefusal(undefined);
      const { place } = given;
      if (place === undefined || !isStorageServer(place.server) || !isStorageFolder(place.folder)) {
        open("place");
        return;
      }
      const answer = await send({
        ask: "find",
        code: given.code,
        label: place.server,
        ...place,
      });
      if (answer?.ok) {
        taken();
      } else if (answer && isOfPlace(answer)) {
        forget();
        setRefusal(answer);
        open("place");
      }
    },
    [forget, open, send, taken],
  );
  const paper = useCallback(() => {
    forget();
    open("paper");
  }, [forget, open]);
  /** Once another address is chosen, all is known, and it begins. */
  const elsewhere = useCallback<Ask>(
    async (request) => {
      if (request.ask !== "reach" || request.reach === "trial") {
        return await ask(request);
      }
      const chosen = await ask({ ...request, ask: "address" });
      return chosen?.ok ? await ask({ ask: "restore" }) : chosen;
    },
    [ask],
  );
  const found = state.stage === "found";
  const other = () => open("new-who");
  // The old server is looked at first, wherever this browser was.
  const free = found && ["agreed", "off", "switched-off"].includes(state.old ?? "");
  const chosen = at.replace("new-", "");
  if (free && chosen !== at && isAddressScreen(chosen)) {
    return (
      <AddressScreens
        address={state.was && state.address}
        anywhere={state.anywhere === true}
        ask={elsewhere}
        at={chosen}
        named={() => undefined}
        open={(screen) => screen !== "trial" && open(`new-${screen}`)}
        step={{
          current: "Web address",
          label: "Restore",
          steps: restoreSteps({ was: "" }),
          was: (state.was ?? state.address ?? "").replace("https://", ""),
        }}
        trial={false}
        typed={props.typed}
      />
    );
  }

  switch (at) {
    case "paper":
      return (
        <KitPaperScreen
          change={setGroups}
          current="Recovery kit"
          give={(given) => void give(given)}
          groups={groups}
          steps={steps}
        />
      );
    case "place":
      if (kit !== undefined) {
        return (
          <PlaceScreen
            ask={ask}
            current="Backup"
            known={kit.place}
            otherKit={() => open("kit")}
            refused={refusal}
            request={(place) => ({ ask: "find", code: kit.code, ...place })}
            steps={steps}
            taken={taken}
            title="Where are the backups?"
          />
        );
      }
      break;
    case "older":
      if (state.backup !== undefined) {
        return (
          <OlderScreen ask={ask} back={() => window.history.back()} state={state} taken={taken} />
        );
      }
      break;
    case "address":
      if (found && state.reach !== undefined && state.was === undefined) {
        const its = {
          address: (state.address ?? "").replace("https://", ""),
          ask,
          current: "Web address",
          other,
          steps,
        };
        if (state.reach === "cloudflare") {
          return <RestoreKeyScreen {...its} />;
        }
        if (state.reach === "tunnel") {
          return (
            <TokenScreen
              {...its}
              label="Restore"
              taken={() => send({ ask: "restore" })}
              title="Your tunnel"
            />
          );
        }
        return (
          <RouterScreen
            {...its}
            go={() => ({ ask: "restore" })}
            label="Restore"
            way={state.reach === "network" ? "network" : "router"}
          />
        );
      }
      break;
  }
  if (at !== "kit" && found) {
    return (
      <FoundScreen
        ask={ask}
        next={
          state.was === undefined && asksAddress(state.reach) ? () => open("address") : undefined
        }
        older={() => open("older")}
        other={other}
        restart={() => open("kit")}
        state={state}
      />
    );
  }
  if (at !== "kit" && state.stage === "stopped") {
    return (
      <NotFoundScreen
        ask={ask}
        older={() => open("older")}
        restart={() => open("kit")}
        state={state}
      />
    );
  }
  return (
    <KitFileScreen
      current="Recovery kit"
      doing={asking ? "Looking for your backup" : undefined}
      give={(given) => void give(given)}
      paper={paper}
      steps={steps}
    >
      <Refused refusal={refused} />
    </KitFileScreen>
  );
}

const RESTORES: readonly Before[] = ["kit", "paper", "place", "found", "older", "address"];
const isRestoring = (screen: Before): boolean =>
  RESTORES.includes(screen) || screen.startsWith("new-");

/** Where setup is, for a browser that has just come. */
const DEFAULT: Readonly<Partial<Record<SetupStage, Before>>> = {
  backups: "backups",
  found: "found",
  stopped: "found",
};

/** All that is asked before anything is installed, or brought back. */
export function StartScreens(props: {
  readonly ask: Ask;
  readonly state: SetupState;
}): ReactElement {
  const { ask, state } = props;
  const { open, replace, screen } = useScreen(SCREENS);
  // Kept here, so that the way back has what was typed.
  const typed = useTyped();
  // Backups come once the server has the rest, and from then on that is where setup is. Its news comes
  // a moment after its answer, and what was asked stays until then.
  const [named, setNamed] = useState(false);
  const isNamed = useCallback(() => setNamed(true), []);
  useEffect(() => {
    if (named && state.stage === "backups") {
      setNamed(false);
      open("backups");
    }
  }, [named, open, state.stage]);
  const at = screen ?? DEFAULT[state.stage] ?? "first";
  if (isRestoring(at)) {
    return (
      <RestoreStart ask={ask} at={at} open={open} replace={replace} state={state} typed={typed} />
    );
  }
  if (isAddressScreen(at)) {
    return (
      <AddressScreens
        address={state.address}
        anywhere={state.anywhere === true}
        ask={ask}
        at={at}
        named={isNamed}
        open={open}
        step={{ current: "Address", label: "Continue", steps: STEPS }}
        trial
        typed={typed}
      />
    );
  }
  if (at === "trial") {
    return <TrialScreen ask={ask} />;
  }
  if (at === "backups" && state.stage === "backups") {
    return <BackupsScreen ask={ask} />;
  }
  if (state.stage === "replaced") {
    return <ReplacedScreen back={() => open("kit")} state={state} />;
  }
  return (
    <Card title="Set up this server">
      <Doors doors={FIRST} open={open} />
    </Card>
  );
}
