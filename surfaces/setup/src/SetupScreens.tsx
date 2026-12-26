import {
  isNetworkName,
  type SetupAnswer,
  type SetupProblem,
  type SetupReach,
  type SetupRequest,
  type SetupState,
} from "@ekklesia/setup-link";
import { Button, Field, IconButton, TextInput } from "@ekklesia/ui";
import {
  type FormEvent,
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { isEmail, passwordLength } from "./account.js";
import { NAME_PROBLEM, PASSWORD_HINT, PROBLEM, REFUSED, TRIAL_LIMITS } from "./copy.js";
import { deviceKind, TRUST } from "./device.js";
import { Icon } from "./icons.js";
import { Actions, Card, type Choice, Choices, Problem, Step } from "./layout.js";
import { progressAt } from "./progress.js";

export interface SetupScreensProps {
  readonly state: SetupState;
  readonly ask: (request: SetupRequest) => Promise<SetupAnswer | undefined>;
  readonly leave: () => void;
}

const STEPS = ["Address", "Setting up", "Account"];

/** Asks, and holds the button until there is an answer. What was refused is said beside it. */
function useAsk(ask: SetupScreensProps["ask"]) {
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState<SetupProblem>();
  const send = useCallback(
    async (request: SetupRequest): Promise<void> => {
      setAsking(true);
      setRefused(undefined);
      const answer = await ask(request);
      setAsking(false);
      // `stage` means that setup has moved on, and the screen with it.
      if (answer?.ok === false && answer.problem !== "stage") {
        setRefused(answer.problem);
      }
    },
    [ask],
  );
  return { asking, refused, send };
}

function Refused(props: { readonly problem: SetupProblem | undefined }): ReactElement {
  return (
    <p className="setup-refused" role="alert">
      {props.problem && (REFUSED[props.problem] ?? REFUSED.server)}
    </p>
  );
}

/** The screens before anything has begun. Each is a page of this browser's history, so Back works. */
type Before = SetupReach | "who";
const isBefore = (value: unknown): value is Before =>
  value === "who" || REACHES.some((reach) => reach.value === value);
const shown = (): Before => {
  const screen = (window.history.state as { setup?: unknown } | null)?.setup;
  return isBefore(screen) ? screen : "who";
};

function useBefore(): readonly [Before, (screen: Before) => void] {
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

function TrialScreen(props: Pick<SetupScreensProps, "ask">): ReactElement {
  const { asking, refused, send } = useAsk(props.ask);
  return (
    <Step current="Address" steps={STEPS} title="Just trying it out">
      <ul className="setup-panel setup-notes">
        {TRIAL_LIMITS.map((limit) => (
          <li key={limit}>
            <Icon name="note" size={19} />
            {limit}
          </li>
        ))}
      </ul>
      <Refused problem={refused} />
      <Actions>
        <Button
          disabled={asking}
          onClick={() => void send({ ask: "install", reach: "trial" })}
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
function ChurchScreen(props: Pick<SetupScreensProps, "ask">): ReactElement {
  const [name, setName] = useState("church");
  const [tried, setTried] = useState(false);
  const { asking, refused, send } = useAsk(props.ask);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setTried(true);
    if (isNetworkName(name)) {
      void send({ ask: "install", name, reach: "church" });
    }
  }
  // About the name as it was sent: gone once another is typed.
  const error = !tried
    ? undefined
    : !isNetworkName(name)
      ? NAME_PROBLEM.wrong
      : refused === "name"
        ? NAME_PROBLEM.taken
        : undefined;
  return (
    <Step current="Address" steps={STEPS} title="Name at church">
      <form className="setup-form" noValidate onSubmit={submit}>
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
        <Refused problem={refused === "name" ? undefined : refused} />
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
  const [screen, open] = useBefore();
  const [reach, setReach] = useState<SetupReach>();
  switch (screen) {
    case "church":
      return <ChurchScreen ask={props.ask} />;
    case "trial":
      return <TrialScreen ask={props.ask} />;
    case "who":
      break;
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

function WorkingScreen(props: { readonly step: string | undefined }): ReactElement {
  const { at, left, parts, percent } = progressAt(props.step);
  return (
    <Step current="Setting up" steps={STEPS} title="Setting things up">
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
  const { details, problem = "server" } = props.state;
  const { action = "Try again", advice, title } = PROBLEM[problem] ?? PROBLEM.server;
  return (
    <Step current="Setting up" steps={STEPS} title="Setting things up">
      <Problem advice={advice} details={details} title={title} />
      <Refused problem={refused} />
      <Actions>
        <Button
          disabled={asking}
          onClick={() => void send({ ask: "again" })}
          size="lg"
          variant="primary"
        >
          {action}
        </Button>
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
  const [visible, setVisible] = useState(false);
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
    <Step current="Account" steps={STEPS} title="Create your account">
      {other && <Problem advice={other.advice} details={state.details} title={other.title} />}
      <form className="setup-form" noValidate onSubmit={submit}>
        <Field
          error={
            (tried && !isEmail(email)) || refused === "email"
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
        <Field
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
          label="Password"
        >
          {(control) => (
            <span className="setup-password">
              <TextInput
                {...control}
                autoCapitalize="none"
                autoComplete="new-password"
                autoCorrect="off"
                onChange={({ target }) => {
                  setPassword(target.value);
                  setChanged(true);
                }}
                spellCheck={false}
                type={visible ? "text" : "password"}
                value={password}
              />
              <IconButton
                aria-pressed={visible}
                label="Show the password"
                onClick={() => setVisible(!visible)}
                type="button"
                variant="quiet"
              >
                <Icon name={visible ? "hide" : "show"} />
              </IconButton>
            </span>
          )}
        </Field>
        <Refused problem={refused === "email" ? undefined : refused} />
        <Actions>
          <Button disabled={asking} size="lg" type="submit" variant="primary">
            Create account
          </Button>
        </Actions>
      </form>
    </Step>
  );
}

function CreatingScreen(): ReactElement {
  return (
    <Step current="Account" steps={STEPS} title="Creating your account">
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
      <Refused problem={asking || file ? undefined : "server"} />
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
  const { job, stage, step } = props.state;
  // Kept while the account is being made, so a refused password does not cost the address too.
  const [email, setEmail] = useState("");
  switch (stage) {
    case "start":
      return <StartScreens {...props} />;
    case "working":
      return job === "account" ? <CreatingScreen /> : <WorkingScreen step={step} />;
    case "stopped":
      return <StoppedScreen {...props} />;
    case "account":
      return <AccountScreen {...props} email={email} setEmail={setEmail} />;
    case "ready":
      return <ReadyScreen {...props} />;
  }
}
