import { isStorageFolder, isStorageServer, type StorageServer } from "@ekklesia/setup-link";
import { Button, Field, TextInput } from "@ekklesia/ui";
import { type FormEvent, type ReactElement, useEffect, useState } from "react";
import { type Ask, Refused, useAsk } from "./asking.js";
import { PLACE_FIELD, PLACE_PROBLEM } from "./copy.js";
import { Icon } from "./icons.js";
import { Actions, type Choice, Choices, Problem, Step } from "./layout.js";
import { PasswordField } from "./PasswordField.js";
import { stepsOf } from "./steps.js";
import { DEFAULT_FOLDER, readFolder, readStorage } from "./storage-place.js";

const ELSEWHERE = "elsewhere";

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

/** Where backups go (ADR 0135 §9): storage on the church's network, tried before anything is kept. */
export function BackupsScreen(props: { readonly ask: Ask }): ReactElement {
  const { ask } = props;
  const [found, setFound] = useState<readonly StorageServer[]>();
  const [place, setPlace] = useState<string>();
  const [storage, setStorage] = useState("");
  const [folder, setFolder] = useState(DEFAULT_FOLDER);
  const [askFolder, setAskFolder] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [tried, setTried] = useState(false);
  const { asking, forget, refused, send } = useAsk(ask);

  useEffect(() => {
    let here = true;
    void ask({ ask: "storage" }).then((answer) => {
      if (!here) {
        return;
      }
      const servers = (answer?.ok && answer.storage) || [];
      setFound(servers);
      // The only one there is, unless something else was chosen meanwhile.
      const [first, ...others] = servers;
      setPlace((now) => now ?? (others.length > 0 ? undefined : (first?.address ?? ELSEWHERE)));
    });
    return () => {
      here = false;
    };
  }, [ask]);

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
    const answer = await send({
      ask: "backups",
      folder: shared,
      label,
      password,
      server,
      username,
    });
    if (answer?.ok === false && answer.problem === "folder") {
      setAskFolder(true);
    }
  }

  return (
    <Step current="Backups" steps={stepsOf({ stage: "backups" })} title="Where should backups go?">
      <form className="setup-form" noValidate onSubmit={(event) => void submit(event)}>
        {found?.length === 0 ? undefined : (
          <Choices
            choices={choices(found ?? [])}
            choose={change((value: string) => {
              setPlace(value);
              setAskFolder(false);
              setFolder(DEFAULT_FOLDER);
            })}
            label="Where backups go"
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
                    ? PLACE_FIELD.login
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
          <Button
            disabled={asking}
            onClick={() => void send({ ask: "no-backups" })}
            size="lg"
            type="button"
            variant="quiet"
          >
            Skip for now
          </Button>
        </Actions>
      </form>
    </Step>
  );
}
