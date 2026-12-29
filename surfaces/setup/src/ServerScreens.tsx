import type { OwnersWork, SetupJob, SetupStage, SetupState } from "@ekklesia/setup-link";
import { Button, Field, TextInput } from "@ekklesia/ui";
import { type FormEvent, type ReactElement, useState } from "react";
import { isEmail } from "./account.js";
import { type Ask, Refused, useAsk } from "./asking.js";
import { PROBLEM, REFUSED, SETUP_LINE, WAITS } from "./copy.js";
import { useScreen } from "./history.js";
import { Icon } from "./icons.js";
import { KitAskScreen } from "./KitGiven.js";
import { Card, type Choice, Copy, Doors, Problem } from "./layout.js";
import { PasswordField } from "./PasswordField.js";
import { ProgressScreen } from "./ProgressScreen.js";
import { cancelProgressAt, moveProgressAt } from "./progress.js";
import { day, when } from "./when.js";

/** What a server does once it has its installation (ADR 0135 §8), and how far that is. */
interface ServerProps {
  readonly ask: Ask;
  readonly state: SetupState;
}

const BACK: readonly Choice<"back">[] = [
  { icon: "backup", title: "Bring it back here", value: "back" },
];
/** Without backups there is nothing that a kit opens, or that another server could have. */
const DOORS = {
  backups: [
    { icon: "moves", title: "Move to a new server", value: "move" },
    { icon: "kit", title: "Make a new recovery kit", value: "kit" },
    {
      hint: "Or its user name and password",
      icon: "storage",
      title: "Change the backup place",
      value: "place",
    },
  ],
  none: [{ icon: "backup", title: "Set up backups", value: "backups" }],
} as const satisfies Record<string, readonly Choice<OwnersWork>[]>;
const DONE: Readonly<Partial<Record<SetupJob, string>>> = {
  cancel: "The move was cancelled",
  kit: "Backups are set up",
  renew: "The new kit works. Destroy the old one.",
};

function ThisServerScreen(
  props: ServerProps & { readonly open: (what: OwnersWork) => void },
): ReactElement {
  const { backups, change, earlier = [], job } = props.state;
  const done =
    job === "place"
      ? change === "same"
        ? DONE.renew
        : "Backups go to the new place"
      : job && DONE[job];
  return (
    <Card title="This server">
      {done && (
        <span className="setup-good">
          <Icon name="done" size={18} />
          {done}
        </span>
      )}
      <AskedAgain state={props.state} />
      <Doors doors={DOORS[backups ? "backups" : "none"]} open={props.open} />
      {earlier.map(({ kit, place, until }) => (
        <p key={until}>
          {kit === undefined ? "Your two recovery records open" : `Kit ${kit} opens`} the backups on{" "}
          {place}, made until {day(until)}.
        </p>
      ))}
    </Card>
  );
}

/** Not now: back to what this server can do. */
export function Home(props: { readonly ask: Ask }): ReactElement {
  const { asking, send } = useAsk(props.ask);
  return (
    <Button
      disabled={asking}
      onClick={() => void send({ ask: "home" })}
      size="lg"
      type="button"
      variant="quiet"
    >
      Cancel
    </Button>
  );
}

/** What was planned waited too long, or the server restarted: nobody is known to have asked for it. */
const AskedAgain = (props: { readonly state: SetupState }): ReactElement | undefined =>
  props.state.problem === "owner" ? (
    <Refused refusal={{ ok: false, problem: "owner" }} />
  ) : undefined;

/** Whoever has this page is not yet whoever may do that: an owner says who they are, each time. */
function ConfirmScreen(props: {
  readonly ask: Ask;
  readonly kit: () => void;
  readonly taken: () => void;
  readonly what: OwnersWork;
}): ReactElement {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [tried, setTried] = useState(false);
  const { asking, forget, refused, send } = useAsk(props.ask);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setTried(true);
    if (isEmail(email) && password !== "") {
      const answer = await send({ ask: "owner", email, password, what: props.what });
      if (answer?.ok) {
        props.taken();
      }
    }
  }
  return (
    <Card title="Confirm it's you">
      <form className="setup-form" noValidate onSubmit={(event) => void submit(event)}>
        <Field
          error={tried && !isEmail(email) ? "Check the email address." : undefined}
          label="Email"
        >
          {(control) => (
            <TextInput
              {...control}
              autoCapitalize="none"
              autoComplete="email"
              inputMode="email"
              onChange={({ target }) => {
                setEmail(target.value.trim());
                forget();
              }}
              spellCheck={false}
              type="email"
              value={email}
            />
          )}
        </Field>
        <PasswordField
          autoComplete="current-password"
          change={(typed) => {
            setPassword(typed);
            forget();
          }}
          error={
            refused?.problem === "login"
              ? REFUSED.login
              : tried && password === ""
                ? "Enter the password."
                : undefined
          }
          value={password}
        />
        <Refused refusal={refused?.problem === "login" ? undefined : refused} />
        <Button disabled={asking} size="lg" type="submit" variant="primary">
          {asking ? "Checking" : "Continue"}
        </Button>
        {props.what !== "backups" && (
          <Button disabled={asking} onClick={props.kit} size="lg" variant="quiet">
            Use the recovery kit
          </Button>
        )}
      </form>
    </Card>
  );
}

/** What a move means, before anything stops. */
function PlanScreen(props: ServerProps): ReactElement {
  const { asking, refused, send } = useAsk(props.ask);
  return (
    <Card title="Move to a new server">
      <p>
        One last backup, then this server goes offline, for about {props.state.minutes ?? 20}{" "}
        minutes in all. Nothing on it is deleted, and you can cancel.
      </p>
      <Refused refusal={refused} />
      <Button
        disabled={asking}
        onClick={() => void send({ ask: "move" })}
        size="lg"
        variant="primary"
      >
        Back up and take offline
      </Button>
      <Button
        disabled={asking}
        onClick={() => void send({ ask: "home" })}
        size="lg"
        variant="quiet"
      >
        Cancel
      </Button>
    </Card>
  );
}

/** This server let go: the new one takes over, or this one takes it back. */
function MovedScreen(props: {
  readonly cancel: () => void;
  readonly state: SetupState;
}): ReactElement {
  return (
    <Card done title="Ready to move">
      <AskedAgain state={props.state} />
      <p>
        Run this on the new server, then choose <strong>Restore a backup</strong>.
      </p>
      <p className="setup-line">{SETUP_LINE}</p>
      <Copy big label="the line for the new server" text={SETUP_LINE} />
      <Button onClick={props.cancel} size="lg" variant="quiet">
        Cancel the move
      </Button>
    </Card>
  );
}

/** It can come back, as it is by then on the other server: from that one's backups. */
export function ReplacedScreen(props: {
  readonly back: () => void;
  readonly state: SetupState;
}): ReactElement {
  const { address = "", since } = props.state;
  return (
    <Card title="Another server took over">
      <p>
        It has run <strong>{address.replace("https://", "")}</strong>
        {since !== undefined && ` since ${when(since)}`}. This one stays off.
      </p>
      <Doors doors={BACK} open={props.back} />
    </Card>
  );
}

const DOING = {
  cancel: "Starting this server again",
  move: "Moving to a new server",
  plan: "Move to a new server",
} as const;
export type ServerJob = keyof typeof DOING;
export const isServerJob = (job: SetupState["job"]): job is ServerJob =>
  job !== undefined && Object.hasOwn(DOING, job);

/** That work, under way or stopped. */
export function ServerWorkScreen(props: ServerProps & { readonly job: ServerJob }): ReactElement {
  const { job, state } = props;
  const { asking, refused, send } = useAsk(props.ask);
  if (state.stage === "working") {
    return job === "plan" ? (
      <Card title={DOING.plan}>
        <p className="setup-waiting">
          <Icon name="busy" />
          {state.waits ? WAITS : "Checking this server"}
        </p>
      </Card>
    ) : (
      <ProgressScreen
        current=""
        progress={
          job === "move" ? moveProgressAt(state.step, state.minutes) : cancelProgressAt(state.step)
        }
        steps={[]}
        title={DOING[job]}
        waits={state.waits}
      />
    );
  }
  const {
    action = "Try again",
    advice,
    title,
  } = PROBLEM[state.problem ?? "server"] ?? PROBLEM.server;
  // Once this server has begun to let go, or to come back, that is finished.
  const begun = job === "move" ? state.step === "move-offline" : state.step !== undefined;
  return (
    <Card title={DOING[job]}>
      <Problem advice={advice} details={state.details} title={title} />
      {job === "move" && !begun && <p>This server runs as before.</p>}
      <Refused refusal={refused} />
      <Button
        disabled={asking}
        onClick={() => void send({ ask: "again" })}
        size="lg"
        variant="primary"
      >
        {action}
      </Button>
      {(job === "plan" || !begun) && (
        <Button
          disabled={asking}
          onClick={() => void send({ ask: "home" })}
          size="lg"
          variant="quiet"
        >
          Back
        </Button>
      )}
    </Card>
  );
}

/** A new kit without the old one, for the same backup place or another, takes more than an account: the server's own screen. */
function WithoutKit(): ReactElement {
  return (
    <>
      <p>Lost it? Run this on the server instead.</p>
      <p className="setup-line">{SETUP_LINE}</p>
    </>
  );
}

/** What an owner can begin, by where the installation is. */
const WORK: Readonly<Partial<Record<SetupStage, readonly OwnersWork[]>>> = {
  moved: ["cancel"],
  server: ["backups", "kit", "move", "place"],
};
const everyWork = Object.values(WORK).flat();
const confirming = [
  ...everyWork.map((what) => `owner-${what}` as const),
  ...everyWork.map((what) => `owner-kit-${what}` as const),
];

/** Where the installation is, and what can be done about that. */
export function ServerScreens(props: ServerProps): ReactElement {
  const { ask, state } = props;
  const { open, replace, screen } = useScreen(confirming);
  const taken = (): void => replace(undefined);
  const kitAlone = (what: OwnersWork): boolean =>
    (what === "kit" || what === "place") && state.dashboard === true;
  const confirm = (what: OwnersWork): void =>
    open(kitAlone(what) ? `owner-kit-${what}` : `owner-${what}`);
  const what = WORK[state.stage]?.find((one) => screen?.endsWith(`-${one}`));
  if (what !== undefined) {
    return screen === `owner-kit-${what}` ? (
      <KitAskScreen
        ask={ask}
        current=""
        otherwise={kitAlone(what) && <WithoutKit />}
        request={(code) => ({ ask: "owner-kit", code, what })}
        steps={[]}
        taken={taken}
      />
    ) : (
      <ConfirmScreen ask={ask} kit={() => open(`owner-kit-${what}`)} taken={taken} what={what} />
    );
  }
  switch (state.stage) {
    case "plan":
      return <PlanScreen {...props} />;
    case "moved":
      return <MovedScreen cancel={() => confirm("cancel")} state={state} />;
    default:
      return <ThisServerScreen {...props} open={confirm} />;
  }
}
