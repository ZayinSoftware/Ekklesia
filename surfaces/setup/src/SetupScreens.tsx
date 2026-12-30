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
import { BACKUP_FINE, canReturn, PASSWORD_HINT, PROBLEM, WAITS } from "./copy.js";
import { deviceKind, TRUST } from "./device.js";
import { useScreen } from "./history.js";
import { Icon } from "./icons.js";
import { KitAskScreen } from "./KitGiven.js";
import { KitScreen } from "./KitScreen.js";
import { Actions, Card, Problem, Step } from "./layout.js";
import { type Led, LedNote, OwnSideScreen } from "./OwnScreens.js";
import { PasswordField } from "./PasswordField.js";
import { ProgressScreen } from "./ProgressScreen.js";
import { backupsProgressAt, progressAt, restoreProgressAt } from "./progress.js";
import { OlderScreen, SilentServerScreen } from "./RestoreScreens.js";
import {
  Home,
  isServerJob,
  type ServerJob,
  ServerScreens,
  ServerWorkScreen,
} from "./ServerScreens.js";
import { StartScreens } from "./StartScreens.js";
import { type RestoreStep, restoreSteps, type SetupStep, stepsOf } from "./steps.js";
import { when } from "./when.js";

export interface SetupScreensProps {
  readonly state: SetupState;
  readonly ask: Ask;
  readonly leave: () => void;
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
  if (another && job === "restore") {
    return (
      <OlderScreen
        ask={props.ask}
        back={() => setAnother(false)}
        state={props.state}
        taken={() => undefined}
      />
    );
  }
  if (another && problem === "place") {
    return <BackupsScreen ask={props.ask} installed={props.state.installed} />;
  }
  if (another && problem === "cloudflare") {
    return <AnotherKeyScreen ask={props.ask} steps={stepsOf(props.state)} />;
  }
  const other = job === "restore" ? "Choose another backup" : OTHERWISE[problem];
  // A damaged one, or one that didn't pass its check, never comes back.
  const final = job === "restore" && (problem === "backup" || problem === "history");
  const { step, stopped, title: doing } = workOf(job, props.state.installed);
  return (
    <Step current={step} steps={stepsIn(props.state)} title={stopped ?? doing}>
      <Problem
        advice={
          final || problem === "running" || problem === "disk"
            ? advice
            : job === "restore"
              ? `${BACKUP_FINE} ${canReturn(props.state)}`
              : job === "takeover"
                ? BACKUP_FINE
                : advice
        }
        details={details}
        title={title}
      />
      <Refused refusal={refused} />
      <Actions>
        {!final && (
          <Button
            disabled={asking}
            onClick={() => void send({ ask: "again" })}
            size="lg"
            variant="primary"
          >
            {action}
          </Button>
        )}
        {other && (
          <Button
            disabled={asking}
            onClick={() => setAnother(true)}
            size="lg"
            variant={final ? "primary" : "quiet"}
          >
            {other}
          </Button>
        )}
        {problem === "old-place" && (
          <Button
            disabled={asking}
            onClick={() => void send({ ask: "place-gone" })}
            size="lg"
            variant="quiet"
          >
            It's gone for good
          </Button>
        )}
        {props.state.home && <Home ask={props.ask} />}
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
const WORK: Readonly<
  Record<
    Exclude<SetupJob, ServerJob>,
    { readonly step: RestoreStep | SetupStep; readonly stopped?: string; readonly title: string }
  >
> = {
  account: { step: "Account", title: "Creating your account" },
  find: { step: "Backup", title: "Looking for your backup" },
  install: { step: "Setting up", title: "Setting things up" },
  kit: { step: "Recovery kit", title: "Turning on backups" },
  place: { step: "Backups", title: "Changing the backup place" },
  renew: { step: "Recovery kit", title: "Turning on the new kit" },
  restore: { step: "Restoring", stopped: "The restore didn't finish", title: "Restoring" },
  takeover: { step: "Restoring", stopped: "The restore didn't finish", title: "Restoring" },
  tunnel: { step: "Address", title: "Connecting your tunnel" },
};
/** Of a job that ServerScreens.tsx has no screen for. An installation is set up once: later it gets backups. */
function workOf(job: SetupJob = "install", installed?: true) {
  const work = WORK[isServerJob(job) ? "install" : job];
  return installed && job === "install" ? { ...work, title: "Setting up backups" } : work;
}
const AFTER_RESTART = "The server restarted before it was done.";

const isRestore = (job: SetupJob | undefined): boolean =>
  job === "find" || job === "restore" || job === "takeover";
const stepsIn = (state: SetupState): readonly string[] =>
  state.installed
    ? []
    : isRestore(state.job)
      ? restoreSteps(state.job === "find" ? undefined : state)
      : stepsOf(state);

function WorkingScreen(props: SetupScreensProps): ReactElement {
  const { change, installed, job = "install", place, step } = props.state;
  const short = ["account", "find", "kit", "renew", "tunnel"].includes(job);
  if (short || (job === "place" && change === "same")) {
    return <ShortWorkScreen {...props} job={job} />;
  }
  return (
    <ProgressScreen
      current={workOf(job).step}
      progress={
        installed
          ? backupsProgressAt(step)
          : job === "install"
            ? progressAt(step, place !== undefined)
            : restoreProgressAt(step, job === "takeover")
      }
      steps={stepsIn(props.state)}
      title={workOf(job, installed).title}
      waits={props.state.waits}
    />
  );
}

const NONE: readonly "found"[] = [];

function ShortWorkScreen(props: SetupScreensProps & { readonly job: SetupJob }): ReactElement {
  const { step, title } = workOf(props.job);
  const { replace } = useScreen(NONE);
  // What is found is shown next, whichever screen had it looked for.
  useEffect(() => {
    if (props.job === "find") {
      replace("found");
    }
  }, [props.job, replace]);
  return (
    <Step current={step} steps={stepsIn(props.state)} title={title}>
      <p className="setup-waiting">
        <Icon name="busy" />
        {props.state.waits ? WAITS : "About a minute."} You can close this page and come back.
      </p>
    </Step>
  );
}

const nameOf = (address: string): string => address.replace("https://", "");

function Open(props: { readonly address: string; readonly leave: () => void }): ReactElement {
  return (
    <a
      className="ek-button ek-button--lg ek-button--primary ek-focusable"
      href={props.address}
      onClick={props.leave}
      rel="noopener noreferrer"
      target="_blank"
    >
      Open {nameOf(props.address)}
    </a>
  );
}

interface EndScreenProps extends SetupScreensProps {
  /** Looks again whether the church's own web server or tunnel leads here. */
  readonly again: () => void;
  readonly led: Led | undefined;
}

/**
 * The end of a restore. Devices trust it as they did: its certificates came back with it. At another
 * address they don't yet, and nobody is signed in there.
 */
function RestoredScreen(props: EndScreenProps): ReactElement {
  const { address = "", backup = "", reach, was = address } = props.state;
  const [trust, setTrust] = useState(false);
  const known = isPublic(reach) || was === address;
  if (trust) {
    return <TrustScreen {...props} />;
  }
  const { device } = TRUST[deviceKind(navigator.userAgent, navigator.maxTouchPoints)];
  return (
    <Card title="Everything is back">
      <p>As of {when(backup)}. Your recovery kit still works.</p>
      {was !== address && <p>Everyone signs in again, and screens are paired again.</p>}
      <LedNote again={props.again} device={device} led={props.led} name={nameOf(address)} />
      {known && <Open address={address} leave={props.leave} />}
      {!isPublic(reach) && (
        <Button onClick={() => setTrust(true)} size="lg" variant={known ? "quiet" : "primary"}>
          Trust it on this {device}
        </Button>
      )}
    </Card>
  );
}

/** The end, for an address that every device trusts already, as far as the server could find out. */
function PublicReadyScreen(props: EndScreenProps): ReactElement {
  const { address = "", reach } = props.state;
  const { device } = TRUST[deviceKind(navigator.userAgent, navigator.maxTouchPoints)];
  const title = {
    later: "It's installed",
    ready: "It's ready",
    unknown: "Try it now",
    unseen: "Try it now",
  };
  return (
    <Card title={title[props.led ?? "ready"]}>
      <LedNote again={props.again} device={device} led={props.led} name={nameOf(address)} />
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
  const name = nameOf(address);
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
  reach !== "church" && reach !== "network" && reach !== "trial";

/** Everything after the connection. Which screen it is, the server's state says. */
export function SetupScreens(props: SetupScreensProps): ReactElement {
  const { backup, installed, job, reach, stage } = props.state;
  // Kept while the account is being made, so a refused password does not cost the address too.
  const [email, setEmail] = useState("");
  // The church's own web server or tunnel leads here, or is left for later.
  const [led, setLed] = useState<Led>();
  if (isServerJob(job) && (stage === "working" || stage === "stopped")) {
    return <ServerWorkScreen ask={props.ask} job={job} state={props.state} />;
  }
  if (installed && stage === "backups") {
    return <BackupsScreen ask={props.ask} installed />;
  }
  switch (stage) {
    case "start":
    case "backups":
    case "found":
    case "replaced":
      return <StartScreens {...props} />;
    case "working":
      return <WorkingScreen {...props} />;
    case "stopped":
      if (job === "takeover" && props.state.old === "silent") {
        return <SilentServerScreen ask={props.ask} state={props.state} />;
      }
      return job === "find" ? <StartScreens {...props} /> : <StoppedScreen {...props} />;
    case "account":
      return <AccountScreen {...props} email={email} setEmail={setEmail} />;
    case "kit":
      return <KitScreen ask={props.ask} state={props.state} />;
    case "code":
      return (
        <KitAskScreen
          ask={props.ask}
          note={
            job === "renew" || job === "place"
              ? `${AFTER_RESTART} Give it the new kit.`
              : AFTER_RESTART
          }
          request={(code) => ({ ask: "code", code })}
          current={isRestore(job) ? workOf(job).step : "Recovery kit"}
          otherwise={props.state.home && <Home ask={props.ask} />}
          steps={stepsIn(props.state)}
        />
      );
    case "ready":
      if (led === undefined && (reach === "server" || reach === "tunnel")) {
        return <OwnSideScreen ask={props.ask} done={setLed} state={props.state} />;
      }
      if (backup !== undefined) {
        return <RestoredScreen {...props} again={() => setLed(undefined)} led={led} />;
      }
      return isPublic(reach) ? (
        <PublicReadyScreen {...props} again={() => setLed(undefined)} led={led} />
      ) : (
        <TrustScreen {...props} />
      );
    case "server":
    case "plan":
    case "moved":
      return <ServerScreens ask={props.ask} key={stage} state={props.state} />;
  }
}
