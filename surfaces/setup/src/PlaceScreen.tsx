import {
  type BackupPlace,
  isStorageFolder,
  isStorageServer,
  type SetupRequest,
  type StorageServer,
} from "@ekklesia/setup-link";
import { Button, Field, TextInput } from "@ekklesia/ui";
import { type FormEvent, type ReactElement, useEffect, useState } from "react";
import { type Ask, type Refusal, Refused, useAsk } from "./asking.js";
import { PLACE_FIELD, PLACE_PROBLEM } from "./copy.js";
import { Icon } from "./icons.js";
import { Actions, type Choice, Choices, Problem, Step } from "./layout.js";
import { PasswordField } from "./PasswordField.js";
import { DEFAULT_FOLDER, readFolder, readStorage } from "./storage-place.js";

const ELSEWHERE = "elsewhere";
const OTHERWISE = {
  later: { ask: "home", label: "Cancel" },
  without: { ask: "no-backups", label: "Skip for now" },
} as const;

/** What the network has, by address. Two that share a name are told apart by it. */
const choices = (found: readonly StorageServer[]): readonly Choice<string>[] => [
  ...found.map(({ address, name }) => ({
    hint:
      found.filter((other) => other.name === name).length > 1
        ? `Found on your network at ${address}`
        : "Found on your network",
    icon: "storage" as const,
    title: name,
    value: address,
  })),
  { icon: "elsewhere", title: "Somewhere else", value: ELSEWHERE },
];

/** Storage on the church's network (ADR 0135 §9), tried before anything is kept. */
export function PlaceScreen(props: {
  readonly ask: Ask;
  readonly current: string;
  /** What is known of it already, and what is wrong with that. */
  readonly known?: Omit<BackupPlace, "label"> | undefined;
  readonly refused?: Refusal | undefined;
  readonly request: (place: BackupPlace) => SetupRequest;
  /** What else there is than a place: to go on without one, or to leave it for later. */
  readonly otherwise?: keyof typeof OTHERWISE;
  /** To another recovery kit, when the one given opens nothing there. */
  readonly otherKit?: () => void;
  readonly steps: readonly string[];
  readonly taken?: () => void;
  readonly title: string;
}): ReactElement {
  const { ask, known } = props;
  const [found, setFound] = useState<readonly StorageServer[]>();
  const [place, setPlace] = useState<string>();
  const [storage, setStorage] = useState(known?.server ?? "");
  const [folder, setFolder] = useState(known?.folder ?? DEFAULT_FOLDER);
  const [askFolder, setAskFolder] = useState(known !== undefined);
  const [username, setUsername] = useState(known?.username ?? "");
  const [password, setPassword] = useState(known?.password ?? "");
  const [tried, setTried] = useState(false);
  const { asking, forget, refused, send } = useAsk(ask, props.refused);
  const otherwise = props.otherwise && OTHERWISE[props.otherwise];

  useEffect(() => {
    let here = true;
    void ask({ ask: "storage" }).then((answer) => {
      if (!here) {
        return;
      }
      const servers = (answer?.ok && answer.storage) || [];
      setFound(servers);
      // The one that is known, or the only one there is, unless something else was chosen meanwhile.
      const [first, ...others] = known
        ? servers.filter(({ address }) => address === known.server)
        : servers;
      setPlace((now) => now ?? (others.length > 0 ? undefined : (first?.address ?? ELSEWHERE)));
    });
    return () => {
      here = false;
    };
  }, [ask, known]);

  const elsewhere = place === ELSEWHERE;
  const typed = readStorage(storage);
  const server = elsewhere ? typed.server : (place ?? "");
  const label = found?.find(({ address }) => address === place)?.name ?? typed.server;
  const shared = readFolder(folder);
  const problem = refused?.problem;
  const other =
    problem && !(problem === "unreachable" && elsewhere)
      ? PLACE_PROBLEM[problem]?.(label, refused)
      : undefined;
  const inField = ["folder", "login", "several", "unreachable"].includes(problem ?? "");

  /** Something else than what was tried: what was said about that is over. */
  function change<Value>(set: (value: Value) => void): (value: Value) => void {
    return (value) => {
      set(value);
      forget();
      setTried(false);
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setTried(true);
    if (!isStorageServer(server) || !isStorageFolder(shared) || !username || !password) {
      return;
    }
    const answer = await send(props.request({ folder: shared, label, password, server, username }));
    if (answer?.ok) {
      props.taken?.();
    } else if (answer?.problem === "folder" || answer?.problem === "empty") {
      setAskFolder(true);
    }
  }

  return (
    <Step current={props.current} steps={props.steps} title={props.title}>
      <form className="setup-form" noValidate onSubmit={(event) => void submit(event)}>
        {found?.length === 0 ? undefined : (
          <Choices
            choices={choices(found ?? [])}
            choose={change((value: string) => {
              setPlace(value);
              setAskFolder(false);
              setFolder(DEFAULT_FOLDER);
            })}
            label={props.title}
            value={place}
          />
        )}
        {found === undefined && (
          <p className="setup-waiting">
            <Icon name="busy" />
            Looking on your network
          </p>
        )}
        {elsewhere && (
          <Field
            error={
              tried && !isStorageServer(server)
                ? PLACE_FIELD.server
                : problem === "unreachable"
                  ? PLACE_FIELD.noServer
                  : problem === "several"
                    ? PLACE_FIELD.several
                    : undefined
            }
            label="Storage"
          >
            {(control) => (
              <TextInput
                {...control}
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                onBlur={() => {
                  if (typed.folder !== undefined) {
                    setStorage(typed.server);
                    setFolder(typed.folder);
                  }
                }}
                onChange={({ target }) => change(setStorage)(target.value)}
                spellCheck={false}
                value={storage}
              />
            )}
          </Field>
        )}
        {(elsewhere || askFolder) && (
          <Field
            error={
              tried && !isStorageFolder(shared)
                ? PLACE_FIELD.folder
                : problem === "folder"
                  ? PLACE_FIELD.noFolder(label, shared)
                  : undefined
            }
            label="Folder"
          >
            {(control) => (
              <TextInput
                {...control}
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                onChange={({ target }) => change(setFolder)(target.value)}
                spellCheck={false}
                value={folder}
              />
            )}
          </Field>
        )}
        {place !== undefined && (
          <div className="setup-pair">
            <Field error={tried && !username ? PLACE_FIELD.username : undefined} label="User name">
              {(control) => (
                <TextInput
                  {...control}
                  autoCapitalize="none"
                  autoComplete="off"
                  autoCorrect="off"
                  onChange={({ target }) => change(setUsername)(target.value.trim())}
                  spellCheck={false}
                  value={username}
                />
              )}
            </Field>
            <PasswordField
              autoComplete="off"
              change={change(setPassword)}
              error={
                tried && !password
                  ? PLACE_FIELD.password
                  : problem === "login"
                    ? password === known?.password
                      ? PLACE_FIELD.loginOfKit
                      : PLACE_FIELD.login
                    : undefined
              }
              value={password}
            />
          </div>
        )}
        {other && <Problem advice={other.advice} title={other.title} />}
        <Refused refusal={other || inField ? undefined : refused} />
        {asking && (
          <p aria-live="polite" className="setup-waiting">
            <Icon name="busy" />
            Checking {label}
          </p>
        )}
        <Actions>
          <Button
            disabled={asking || place === undefined}
            size="lg"
            type="submit"
            variant="primary"
          >
            {other ? "Try again" : "Continue"}
          </Button>
          {props.otherKit && problem === "kit" && (
            <Button
              disabled={asking}
              onClick={props.otherKit}
              size="lg"
              type="button"
              variant="quiet"
            >
              Use another kit
            </Button>
          )}
          {otherwise && (
            <Button
              disabled={asking}
              onClick={() => void send({ ask: otherwise.ask })}
              size="lg"
              type="button"
              variant="quiet"
            >
              {otherwise.label}
            </Button>
          )}
        </Actions>
      </form>
    </Step>
  );
}
