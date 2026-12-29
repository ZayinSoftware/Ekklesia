import type { SetupJob, SetupProblem, SetupState } from "@ekklesia/setup-link";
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
import { AnotherKeyScreen, KEYS_AT_CLOUDFLARE } from "./CloudflareScreen.js";
import { PASSWORD_HINT, PROBLEM } from "./copy.js";
import { deviceKind, TRUST } from "./device.js";
import { Icon } from "./icons.js";
import { KitCodeScreen, KitScreen } from "./KitScreen.js";
import { Actions, Card, Problem, Step } from "./layout.js";
import { PasswordField } from "./PasswordField.js";
import { progressAt } from "./progress.js";
import { StartScreens } from "./StartScreens.js";
import { type SetupStep, stepsOf } from "./steps.js";

export interface SetupScreensProps {
  readonly state: SetupState;
  readonly ask: Ask;
  readonly leave: () => void;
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

/** What else there is to do about a problem than to try again. */
const OTHERWISE: Readonly<Partial<Record<SetupProblem, string>>> = {
  cloudflare: "Use another key",
  place: "Choose another place",
};

function StoppedScreen(props: SetupScreensProps): ReactElement {
  const { asking, refused, send } = useAsk(props.ask);
  const [another, setAnother] = useState(false);
  const { details, job, problem = "server" } = props.state;
  const { action = "Try again", advice, title } = PROBLEM[problem] ?? PROBLEM.server;
  if (another && problem === "place") {
    return <BackupsScreen ask={props.ask} />;
  }
  if (another && problem === "cloudflare") {
    return <AnotherKeyScreen ask={props.ask} steps={stepsOf(props.state)} />;
  }
  const other = OTHERWISE[problem];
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
        {other && (
          <Button disabled={asking} onClick={() => setAnother(true)} size="lg" variant="quiet">
            {other}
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

function Open(props: { readonly address: string; readonly leave: () => void }): ReactElement {
  return (
    <a
      className="ek-button ek-button--lg ek-button--primary ek-focusable"
      href={props.address}
      onClick={props.leave}
      rel="noopener noreferrer"
      target="_blank"
    >
      Open {props.address.replace("https://", "")}
    </a>
  );
}

/** The end, for an address that every device trusts already. */
function PublicReadyScreen(props: SetupScreensProps): ReactElement {
  const { address = "", reach } = props.state;
  return (
    <Card title="It's ready">
      {reach === "cloudflare" && (
        <p>
          The key from Cloudflare isn't needed any more.{" "}
          <a
            className="setup-link ek-focusable"
            href={KEYS_AT_CLOUDFLARE}
            rel="noreferrer"
            target="_blank"
          >
            Delete it there
          </a>
        </p>
      )}
      <Open address={address} leave={props.leave} />
    </Card>
  );
}

/** The end: where it is, and what this device has to trust before it can open it. */
function TrustScreen(props: SetupScreensProps): ReactElement {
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
      <Open address={address} leave={leave} />
    </Card>
  );
}

/** Whether its certificate is one that everybody's devices trust. */
const isPublic = (reach: SetupState["reach"]): boolean =>
  reach === "cloudflare" || reach === "router";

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
      return isPublic(props.state.reach) ? (
        <PublicReadyScreen {...props} />
      ) : (
        <TrustScreen {...props} />
      );
  }
}
