import {
  isNetworkName,
  isStorageFolder,
  isStorageServer,
  type SetupStage,
  type SetupState,
} from "@ekklesia/setup-link";
import { Button, Field, TextInput } from "@ekklesia/ui";
import { type FormEvent, type ReactElement, useCallback, useEffect, useState } from "react";
import { type Ask, type Refusal, Refused, useAsk } from "./asking.js";
import { BackupsScreen } from "./BackupsScreen.js";
import {
  type CloudflareChoice,
  CloudflareScreen,
  NO_KEY,
  RestoreKeyScreen,
} from "./CloudflareScreen.js";
import { NAME_PROBLEM, PLACE_PROBLEM, TRIAL_LIMITS } from "./copy.js";
import { Icon } from "./icons.js";
import { type GivenKit, KitFileScreen, KitPaperScreen, NO_GROUPS } from "./KitGiven.js";
import { Actions, Card, type Choice, Choices, Doors, Step } from "./layout.js";
import { OwnServerScreen, OwnTunnelScreen, TokenScreen } from "./OwnScreens.js";
import { PlaceScreen } from "./PlaceScreen.js";
import { FoundScreen, NotFoundScreen, OlderScreen } from "./RestoreScreens.js";
import { RouterScreen } from "./RouterScreen.js";
import { asksAddress, restoreSteps, STEPS, stepsOf } from "./steps.js";

/** The screens before anything has begun. Each is a page of this browser's history, so Back works. */
const SCREENS = [
  "first",
  // A new installation.
  "who",
  "church",
  "cloudflare",
  "ways",
  "router",
  "trial",
  // What the church already has, for either.
  "church-own",
  "church-server",
  "network",
  "anywhere-own",
  "anywhere-server",
  "tunnel",
  "backups",
  // One that is brought back. `found` is also why none was.
  "kit",
  "paper",
  "place",
  "found",
  "older",
  "address",
] as const;
type Before = (typeof SCREENS)[number];
const isBefore = (value: unknown): value is Before =>
  (SCREENS as readonly unknown[]).includes(value);
const shown = (): Before | undefined => {
  const screen = (window.history.state as { setup?: unknown } | null)?.setup;
  return isBefore(screen) ? screen : undefined;
};

/** The screen this browser went to, which is none when it has just come to a setup that others began. */
function useBefore(): {
  readonly open: (screen: Before) => void;
  /** Has the server's work come between this screen and that one: Back passes over this one. */
  readonly replace: (screen: Before) => void;
  readonly screen: Before | undefined;
} {
  const [screen, setScreen] = useState(shown);
  useEffect(() => {
    const back = (): void => setScreen(shown());
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  const open = useCallback((next: Before): void => {
    window.history.pushState({ setup: next }, "");
    setScreen(next);
  }, []);
  // Not shown at once: this screen stays until the server's news of the work has come.
  const replace = useCallback((next: Before): void => {
    window.history.replaceState({ setup: next }, "");
  }, []);
  return { open, replace, screen };
}

const FIRST: readonly Choice<Before>[] = [
  { icon: "new", title: "Start new", value: "who" },
  { hint: "For a move, or a lost server", icon: "backup", title: "Restore a backup", value: "kit" },
];

/** Who can open it, and the screen that asks the rest. Through Cloudflare is the least to do. */
const reaches = (anywhere: boolean): readonly Choice<Before>[] => [
  {
    hint: "The church's network or VPN",
    icon: "atChurch",
    title: "Only at church",
    value: "church",
  },
  {
    hint: anywhere ? "At home and on phones too" : "Comes later",
    icon: "anywhere",
    later: !anywhere,
    title: "Anywhere",
    value: "cloudflare",
  },
  {
    hint: "A quick look, not for real data",
    icon: "trial",
    title: "Just trying it out",
    value: "trial",
  },
];

const WAYS: readonly Choice<Before>[] = [
  {
    hint: "Nothing to change on your router",
    icon: "cloudflare",
    title: "Through Cloudflare",
    value: "cloudflare",
  },
  {
    hint: "Two names and two ports to add",
    icon: "router",
    title: "Through your router",
    value: "router",
  },
  {
    hint: "Your own web server or tunnel",
    icon: "server",
    title: "We already have something",
    value: "anywhere-own",
  },
];

const SERVER = { hint: "Caddy, nginx or another", icon: "server", title: "A web server" } as const;
/** Each keeps to who can open it: a tunnel is for everybody, and names on a network for that network. */
const OWN_AT_CHURCH: readonly Choice<Before>[] = [
  { ...SERVER, value: "church-server" },
  { icon: "elsewhere", title: "Names on our network or VPN", value: "network" },
];
const OWN_ANYWHERE: readonly Choice<Before>[] = [
  { ...SERVER, value: "anywhere-server" },
  { icon: "cloudflare", title: "A Cloudflare tunnel", value: "tunnel" },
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

/** The one word people type to open it, on the church's own network. */
function ChurchScreen(props: {
  readonly address: string | undefined;
  readonly ask: Ask;
  readonly named: () => void;
  readonly own: () => void;
}): ReactElement {
  // The one that was chosen, when this is a way back.
  const chosen = /^https:\/\/([a-z0-9-]+)\.local$/.exec(props.address ?? "")?.[1];
  const [name, setName] = useState(chosen ?? "church");
  const [tried, setTried] = useState(false);
  const { asking, refused, send } = useAsk(props.ask);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setTried(true);
    if (isNetworkName(name) && (await send({ ask: "reach", name, reach: "church" }))?.ok) {
      props.named();
    }
  }
  // About the name as it was sent: gone once another is typed.
  const error = !tried
    ? undefined
    : !isNetworkName(name)
      ? NAME_PROBLEM.wrong
      : refused?.problem === "name"
        ? NAME_PROBLEM.taken
        : undefined;
  return (
    <Step current="Address" steps={STEPS} title="Name at church">
      <form className="setup-form" noValidate onSubmit={(event) => void submit(event)}>
        <Field error={error} label="Name">
          {(control) => (
            <span className="setup-name">
              <TextInput
                {...control}
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                onChange={({ target }) => {
                  setName(target.value.trim().toLowerCase());
                  setTried(false);
                }}
                spellCheck={false}
                value={name}
              />
              .local
            </span>
          )}
        </Field>
        <p>
          It opens only on the church's network. Each phone and computer has to trust it once. We'll
          show you how at the end.
        </p>
        <Refused refusal={refused?.problem === "name" ? undefined : refused} />
        <Actions>
          <Button disabled={asking} size="lg" type="submit" variant="primary">
            Continue
          </Button>
          <Button disabled={asking} onClick={props.own} size="lg" type="button" variant="quiet">
            We already have something for this
          </Button>
        </Actions>
      </form>
    </Step>
  );
}

function ChooseScreen(props: {
  readonly choices: readonly Choice<Before>[];
  readonly label: string;
  readonly note?: string;
  readonly open: (screen: Before) => void;
  readonly title: string;
}): ReactElement {
  const [chosen, choose] = useState<Before>();
  return (
    <Step current="Address" steps={STEPS} title={props.title}>
      <Choices choices={props.choices} choose={choose} label={props.label} value={chosen} />
      {props.note === undefined ? undefined : <p>{props.note}</p>}
      <Actions>
        <Button
          disabled={chosen === undefined}
          onClick={() => chosen && props.open(chosen)}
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
}): ReactElement {
  const { ask, at, open, replace, state } = props;
  const [kit, setKit] = useState<GivenKit>();
  const [groups, setGroups] = useState(NO_GROUPS);
  const [refusal, setRefusal] = useState<Refusal>();
  const { asking, forget, refused, send } = useAsk(ask);
  const steps = restoreSteps(state.stage === "found" ? state.reach : undefined);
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
      if (state.stage === "found") {
        const its = {
          address: (state.address ?? "").replace("https://", ""),
          ask,
          current: "Web address",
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
  if (at !== "kit" && state.stage === "found") {
    return (
      <FoundScreen
        ask={ask}
        next={asksAddress(state.reach) ? () => open("address") : undefined}
        older={() => open("older")}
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
  const { open, replace, screen } = useBefore();
  // Kept here, so that the way back has what was typed.
  const [cloudflare, setCloudflare] = useState<CloudflareChoice>(NO_KEY);
  const [router, setRouter] = useState("");
  const [network, setNetwork] = useState("");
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
  if (RESTORES.includes(at)) {
    return <RestoreStart ask={ask} at={at} open={open} replace={replace} state={state} />;
  }
  switch (at) {
    case "church":
      return (
        <ChurchScreen
          address={state.address}
          ask={ask}
          named={isNamed}
          own={() => open("church-own")}
        />
      );
    case "church-own":
    case "anywhere-own":
      return (
        <ChooseScreen
          choices={at === "church-own" ? OWN_AT_CHURCH : OWN_ANYWHERE}
          key={at}
          label="What you have"
          note="We show you what to add. We never change yours."
          open={open}
          title="What do you have?"
        />
      );
    case "church-server":
    case "anywhere-server":
      return (
        <OwnServerScreen
          ask={ask}
          current="Address"
          key={at}
          named={isNamed}
          open={at === "church-server" ? "church" : "anywhere"}
          steps={STEPS}
        />
      );
    case "network":
      return (
        <RouterScreen
          address={network}
          ask={ask}
          change={setNetwork}
          current="Address"
          go={(address) => ({ address, ask: "reach", reach: "network" })}
          label="Continue"
          steps={STEPS}
          taken={isNamed}
          way="network"
        />
      );
    case "tunnel":
      return <OwnTunnelScreen ask={ask} named={isNamed} steps={STEPS} />;
    case "cloudflare":
      return (
        <CloudflareScreen
          ask={ask}
          change={setCloudflare}
          chosen={cloudflare}
          named={isNamed}
          without={() => open("ways")}
        />
      );
    case "router":
      return (
        <RouterScreen
          address={router}
          ask={ask}
          change={setRouter}
          current="Address"
          go={(address) => ({ address, ask: "reach", reach: "router" })}
          label="Continue"
          steps={STEPS}
          taken={isNamed}
        />
      );
    case "trial":
      return <TrialScreen ask={ask} />;
    case "ways":
      return (
        <ChooseScreen
          choices={WAYS}
          label="How people get in"
          open={open}
          title="How do people get in?"
        />
      );
    case "who":
      return (
        <ChooseScreen
          choices={reaches(state.anywhere === true)}
          label="Who can open it"
          open={open}
          title="Who can open it?"
        />
      );
    case "backups":
      if (state.stage === "backups") {
        return <BackupsScreen ask={ask} />;
      }
  }
  return (
    <Card title="Set up this server">
      <Doors doors={FIRST} open={open} />
    </Card>
  );
}
