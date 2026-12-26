import {
  isNetworkName,
  type SetupJob,
  type SetupReach,
  type SetupState,
} from "@ekklesia/setup-link";
import { Button, Field, TextInput } from "@ekklesia/ui";
import {
  type FormEvent,
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { isEmail, passwordLength } from "./account.js";
import { type Ask, Refused, useAsk } from "./asking.js";
import { BackupsScreen } from "./BackupsScreen.js";
import { NAME_PROBLEM, PASSWORD_HINT, PROBLEM, TRIAL_LIMITS } from "./copy.js";
import { deviceKind, TRUST } from "./device.js";
import { Icon } from "./icons.js";
import { KitCodeScreen, KitScreen } from "./KitScreen.js";
import { Actions, Card, type Choice, Choices, Problem, Step } from "./layout.js";
import { PasswordField } from "./PasswordField.js";
import { progressAt } from "./progress.js";
import { type SetupStep, STEPS, stepsOf } from "./steps.js";

export interface SetupScreensProps {
  readonly state: SetupState;
  readonly ask: Ask;
  readonly leave: () => void;
}

/** The screens before anything has begun. Each is a page of this browser's history, so Back works. */
type Before = SetupReach | "backups" | "who";
const isBefore = (value: unknown): value is Before =>
  value === "backups" || value === "who" || REACHES.some((reach) => reach.value === value);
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

const REACHES: readonly Choice<SetupReach>[] = [
  {
    hint: "The church's network or VPN",
    icon: "atChurch",
    title: "Only at church",
    value: "church",
  },
  {
    hint: "A quick look, not for real data",
    icon: "trial",
    title: "Just trying it out",
    value: "trial",
  },
];

const TRIAL_STEPS = stepsOf({ reach: "trial", stage: "start" });

function TrialScreen(props: Pick<SetupScreensProps, "ask">): ReactElement {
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

function StartScreens(props: SetupScreensProps): ReactElement {
  const { ask, state } = props;
  const [screen, open] = useBefore();
  const [reach, setReach] = useState<SetupReach>();
  // Backups come once the server has the rest, and from then on that is where setup is.
  const at = state.stage === "backups" ? (screen ?? "backups") : screen;
  if (at === "church") {
    return <ChurchScreen address={state.address} ask={ask} named={() => open("backups")} />;
  }
  if (at === "trial") {
    return <TrialScreen ask={ask} />;
  }
  if (at === "backups" && state.stage === "backups") {
    return <BackupsScreen ask={ask} />;
  }
  return (
    <Step current="Address" steps={STEPS} title="Who can open it?">
      <Choices choices={REACHES} choose={setReach} label="Who can open it" value={reach} />
      <Actions>
        <Button
          disabled={reach === undefined}
          onClick={() => reach && open(reach)}
          size="lg"
          variant="primary"
        >
          Continue
        </Button>
      </Actions>
    </Step>
  );
}

function WorkingScreen(props: { readonly state: SetupState }): ReactElement {
  const { place, step } = props.state;
  const { at, left, parts, percent } = progressAt(step, place !== undefined);
  return (
    <Step current="Setting up" steps={stepsOf(props.state)} title="Setting things up">
      <div
        aria-label="Progress"
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={percent}
        className="setup-track"
        role="progressbar"
      >
        <svg aria-hidden="true" preserveAspectRatio="none" viewBox="0 0 100 1">
          <rect height="1" width={Math.max(percent, 2)} />
        </svg>
      </div>
      <ol className="setup-panel setup-parts">
        {parts.map((part, index) => (
          <li
            aria-current={index === at ? "step" : undefined}
            data-later={index > at || undefined}
            key={part}
          >
            {index > at ? (
              <span className="setup-parts__later" />
            ) : (
              <Icon name={index < at ? "done" : "busy"} />
            )}
            {part}
          </li>
        ))}
      </ol>
      <p aria-live="polite" className="ek-visually-hidden">
        {parts[at]}
      </p>
      <p>{left} You can close this page and come back.</p>
    </Step>
  );
}

function StoppedScreen(props: SetupScreensProps): ReactElement {
  const { asking, refused, send } = useAsk(props.ask);
  const [another, setAnother] = useState(false);
  const { details, job, problem = "server" } = props.state;
  const { action = "Try again", advice, title } = PROBLEM[problem] ?? PROBLEM.server;
  if (another && problem === "place") {
    return <BackupsScreen ask={props.ask} />;
  }
  const { step, title: doing } = WORK[job ?? "install"];
  return (
    <Step current={step} steps={stepsOf(props.state)} title={doing}>
      <Problem advice={advice} details={details} title={title} />
      <Refused refusal={refused} />
      <Actions>
        <Button
          disabled={asking}
          onClick={() => void send({ ask: "again" })}
          size="lg"
          variant="primary"
        >
          {action}
        </Button>
        {problem === "place" && (
          <Button disabled={asking} onClick={() => setAnother(true)} size="lg" variant="quiet">
            Choose another place
          </Button>
        )}
      </Actions>
    </Step>
  );
}

function AccountScreen(
  props: SetupScreensProps & {
    readonly email: string;
    readonly setEmail: (email: string) => void;
  },
): ReactElement {
  const { email, setEmail, state } = props;
  const [password, setPassword] = useState("");
  const [tried, setTried] = useState(false);
  const [changed, setChanged] = useState(false);
  const { asking, refused, send } = useAsk(props.ask);
  const length = passwordLength(password);
  const problem = state.problem;
  const other = problem !== undefined && problem !== "password" ? PROBLEM[problem] : undefined;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setTried(true);
    if (isEmail(email) && length === "good") {
      void send({ ask: "account", email, password });
    }
  }

  const passwordError =
    problem === "password" && !changed
      ? "Choose another password. This one is too easy to guess."
      : tried && length !== "good"
        ? PASSWORD_HINT[length]
        : undefined;
  return (
    <Step current="Account" steps={stepsOf(state)} title="Create your account">
      {other && <Problem advice={other.advice} details={state.details} title={other.title} />}
      <form className="setup-form" noValidate onSubmit={submit}>
        <Field
          error={
            (tried && !isEmail(email)) || refused?.problem === "email"
              ? "Check the email address."
              : undefined
          }
          label="Email"
        >
          {(control) => (
            <TextInput
              {...control}
              autoCapitalize="none"
              autoComplete="email"
              inputMode="email"
              onChange={({ target }) => setEmail(target.value.trim())}
              spellCheck={false}
              type="email"
              value={email}
            />
          )}
        </Field>
        <PasswordField
          autoComplete="new-password"
          change={(typed) => {
            setPassword(typed);
            setChanged(true);
          }}
          error={passwordError}
          hint={
            passwordError !== undefined ? undefined : length === "good" ? (
              <span className="setup-good">
                <Icon name="done" size={17} />
                {PASSWORD_HINT.good}
              </span>
            ) : (
              PASSWORD_HINT[length]
            )
          }
          value={password}
        />
        <Refused refusal={refused?.problem === "email" ? undefined : refused} />
        <Actions>
          <Button disabled={asking} size="lg" type="submit" variant="primary">
            Create account
          </Button>
        </Actions>
      </form>
    </Step>
  );
}

/** What each work is called: where it is among the steps, and while it goes on. */
const WORK: Readonly<Record<SetupJob, { readonly step: SetupStep; readonly title: string }>> = {
  account: { step: "Account", title: "Creating your account" },
  install: { step: "Setting up", title: "Setting things up" },
  kit: { step: "Recovery kit", title: "Turning on backups" },
};

function ShortWorkScreen(props: SetupScreensProps & { readonly job: SetupJob }): ReactElement {
  const { step, title } = WORK[props.job];
  return (
    <Step current={step} steps={stepsOf(props.state)} title={title}>
      <p className="setup-waiting">
        <Icon name="busy" />
        About a minute. You can close this page and come back.
      </p>
    </Step>
  );
}

/** The end: where it is, and what this device has to trust before it can open it. */
function ReadyScreen(props: SetupScreensProps): ReactElement {
  const { ask, leave, state } = props;
  const [certificate, setCertificate] = useState<string>();
  const [asking, setAsking] = useState(true);
  const address = state.address ?? "";
  const name = address.replace("https://", "");
  const trust = TRUST[deviceKind(navigator.userAgent, navigator.maxTouchPoints)];
  const fetch = useCallback(async (): Promise<void> => {
    setAsking(true);
    const answer = await ask({ ask: "certificate" });
    setCertificate(answer?.ok ? answer.certificate : undefined);
    setAsking(false);
  }, [ask]);
  useEffect(() => void fetch(), [fetch]);
  const file = useMemo(
    () =>
      certificate === undefined
        ? undefined
        : URL.createObjectURL(new Blob([certificate], { type: "application/x-x509-ca-cert" })),
    [certificate],
  );
  return (
    <Card title={`Trust it on this ${trust.device}`}>
      <ol className="setup-panel setup-trust">
        {trust.steps.map((step) => (
          <li key={step.title}>
            <span className="setup-trust__title">{step.title}</span>
            {step.how === undefined ? undefined : <span>{step.how}</span>}
          </li>
        ))}
      </ol>
      {file === undefined ? (
        <Button disabled={asking} onClick={() => void fetch()} size="lg" variant="secondary">
          <Icon name="download" size={18} />
          Download
        </Button>
      ) : (
        <a
          className="ek-button ek-button--lg ek-button--secondary ek-focusable"
          download={`${name}.crt`}
          href={file}
        >
          <Icon name="download" size={18} />
          Download
        </a>
      )}
      <Refused refusal={asking || file ? undefined : { ok: false, problem: "server" }} />
      <p>Send the file to everyone else who will use it. It only vouches for {name}.</p>
      <a
        className="ek-button ek-button--lg ek-button--primary ek-focusable"
        href={address}
        onClick={leave}
        rel="noopener noreferrer"
        target="_blank"
      >
        Open {name}
      </a>
    </Card>
  );
}

/** Everything after the connection. Which screen it is, the server's state says. */
export function SetupScreens(props: SetupScreensProps): ReactElement {
  const { job = "install", stage } = props.state;
  // Kept while the account is being made, so a refused password does not cost the address too.
  const [email, setEmail] = useState("");
  switch (stage) {
    case "start":
    case "backups":
      return <StartScreens {...props} />;
    case "working":
      return job === "install" ? (
        <WorkingScreen state={props.state} />
      ) : (
        <ShortWorkScreen {...props} job={job} />
      );
    case "stopped":
      return <StoppedScreen {...props} />;
    case "account":
      return <AccountScreen {...props} email={email} setEmail={setEmail} />;
    case "kit":
      return <KitScreen ask={props.ask} state={props.state} />;
    case "code":
      return <KitCodeScreen ask={props.ask} state={props.state} />;
    case "ready":
      return <ReadyScreen {...props} />;
  }
}
