import { isNetworkName, type SetupState } from "@ekklesia/setup-link";
import { Button, Field, TextInput } from "@ekklesia/ui";
import { type FormEvent, type ReactElement, useCallback, useEffect, useState } from "react";
import { type Ask, Refused, useAsk } from "./asking.js";
import { BackupsScreen } from "./BackupsScreen.js";
import { type CloudflareChoice, CloudflareScreen, NO_KEY } from "./CloudflareScreen.js";
import { NAME_PROBLEM, TRIAL_LIMITS } from "./copy.js";
import { Icon } from "./icons.js";
import { Actions, type Choice, Choices, Step } from "./layout.js";
import { RouterScreen } from "./RouterScreen.js";
import { STEPS, stepsOf } from "./steps.js";

/** The screens before anything has begun. Each is a page of this browser's history, so Back works. */
const SCREENS = ["who", "church", "cloudflare", "ways", "router", "trial", "backups"] as const;
type Before = (typeof SCREENS)[number];
const isBefore = (value: unknown): value is Before =>
  (SCREENS as readonly unknown[]).includes(value);
const shown = (): Before | undefined => {
  const screen = (window.history.state as { setup?: unknown } | null)?.setup;
  return isBefore(screen) ? screen : undefined;
};

/** The screen this browser went to, which is none when it has just come to a setup that others began. */
function useBefore(): readonly [Before | undefined, (screen: Before) => void] {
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
  return [screen, open];
}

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
        </Actions>
      </form>
    </Step>
  );
}

function ChooseScreen(props: {
  readonly choices: readonly Choice<Before>[];
  readonly label: string;
  readonly open: (screen: Before) => void;
  readonly title: string;
}): ReactElement {
  const [chosen, choose] = useState<Before>();
  return (
    <Step current="Address" steps={STEPS} title={props.title}>
      <Choices choices={props.choices} choose={choose} label={props.label} value={chosen} />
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

/** Who can open it (ADR 0135 §6), and where its backups go: all that is asked before it is installed. */
export function StartScreens(props: {
  readonly ask: Ask;
  readonly state: SetupState;
}): ReactElement {
  const { ask, state } = props;
  const [screen, open] = useBefore();
  // Kept here, so that the way back has what was typed.
  const [cloudflare, setCloudflare] = useState<CloudflareChoice>(NO_KEY);
  const [router, setRouter] = useState("");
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
  const at = state.stage === "backups" ? (screen ?? "backups") : screen;
  switch (at) {
    case "church":
      return <ChurchScreen address={state.address} ask={ask} named={isNamed} />;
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
      return <RouterScreen address={router} ask={ask} change={setRouter} named={isNamed} />;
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
    default:
      return at === "backups" && state.stage === "backups" ? (
        <BackupsScreen ask={ask} />
      ) : (
        <ChooseScreen
          choices={reaches(state.anywhere === true)}
          label="Who can open it"
          open={open}
          title="Who can open it?"
        />
      );
  }
}
