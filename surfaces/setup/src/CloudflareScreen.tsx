import { isCloudflareKey, isNetworkName, type SetupProblem } from "@ekklesia/setup-link";
import { Button, Field, SelectMenu, TextInput } from "@ekklesia/ui";
import { type FormEvent, type ReactElement, useRef, useState } from "react";
import { type Ask, Refused, useAsk } from "./asking.js";
import { KEY_FOR_ONE, KEY_PROBLEM, NAME_PROBLEM } from "./copy.js";
import { Icon } from "./icons.js";
import { Actions, Panel, Step } from "./layout.js";
import { type AddressStep, NewAddress, OtherAddress } from "./NewAddress.js";
import type { SetupStep } from "./steps.js";

/**
 * Where Cloudflare keeps the keys of one account. It asks which one where a person has several, so a key
 * made there opens nothing in another. `:account` is Cloudflare's own word for that.
 */
export const KEYS_AT_CLOUDFLARE = "https://dash.cloudflare.com/?to=/:account/api-tokens";

/**
 * What a key may do, and no more (ADR 0109 §3), by Cloudflare's own numbers: its words for these forms
 * have none for a tunnel, and it leaves out a word it doesn't know.
 */
const KEY_MAY = [
  // Cloudflare Tunnel, Edit: of the account.
  { key: "c07321b023e944ff818fec44d8203567", type: "edit" },
  // DNS, Edit, and Zone, Read: of the web addresses that are chosen there.
  { key: "4755a26eedb94da69e1066d98aa820be", type: "edit" },
  { key: "c8fed203ed3043cba015a93ad1616f1f", type: "read" },
];

/** Cloudflare's own form for a new key. Which web address it is for can only be chosen there. */
export const NEW_KEY = `${KEYS_AT_CLOUDFLARE}&${new URLSearchParams({
  name: "Church setup",
  permissionGroupKeys: JSON.stringify(KEY_MAY),
})}`;

export interface CloudflareChoice {
  readonly key: string;
  readonly name: string;
  /** The web addresses the key opens, once it was tried. */
  readonly zones: readonly string[];
  readonly zone: string;
}
export const NO_KEY: CloudflareChoice = { key: "", name: "app", zone: "", zones: [] };

function KeyField(props: {
  readonly change: (key: string) => void;
  readonly checking: boolean;
  readonly problem: SetupProblem | undefined;
  readonly tried: boolean;
  readonly value: string;
  readonly works?: string | undefined;
}): ReactElement {
  const { checking, problem, tried, value, works } = props;
  const error =
    (problem && KEY_PROBLEM[problem]) ??
    (tried && !isCloudflareKey(value) ? NAME_PROBLEM.key : undefined);
  return (
    <Field
      error={error}
      hint={
        checking ? (
          <span className="setup-checking">
            <Icon name="busy" size={17} />
            Checking
          </span>
        ) : works === undefined || error !== undefined ? (
          KEY_FOR_ONE
        ) : (
          <span className="setup-good">
            <Icon name="done" size={17} />
            {works}
          </span>
        )
      }
      label="Key from Cloudflare"
    >
      {(control) => (
        <span className="setup-key">
          <TextInput
            {...control}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            onChange={({ target }) => props.change(target.value.trim())}
            spellCheck={false}
            type="password"
            value={value}
          />
          <a
            className="ek-button ek-button--lg ek-button--secondary ek-focusable"
            href={NEW_KEY}
            rel="noreferrer"
            target="_blank"
          >
            Get a key
            <Icon name="opens" size={17} />
          </a>
        </span>
      )}
    </Field>
  );
}

/** A web address at Cloudflare, which brings visitors here: nothing changes on the church's router. */
export function CloudflareScreen(
  props: AddressStep & {
    readonly ask: Ask;
    readonly chosen: CloudflareChoice;
    readonly change: (chosen: CloudflareChoice) => void;
    readonly named: () => void;
    readonly without: () => void;
  },
): ReactElement {
  const { change, chosen } = props;
  const { key, name, zone, zones } = chosen;
  const [tried, setTried] = useState(false);
  const { asking, forget, refused, send } = useAsk(props.ask);
  const latest = useRef(key);
  const works = zones.length > 0;
  const problem = refused?.problem;
  const wrongName =
    problem === "name" ? NAME_PROBLEM.used : tried && !isNetworkName(name) && NAME_PROBLEM.wrong;

  /** A pasted key is tried at once, and what it opens is what can be chosen. */
  async function tryKey(typed: string): Promise<void> {
    latest.current = typed;
    change({ ...NO_KEY, key: typed, name });
    forget();
    setTried(false);
    if (!isCloudflareKey(typed)) {
      return;
    }
    const answer = await send({ ask: "cloudflare", key: typed });
    if (latest.current !== typed) {
      return;
    }
    const [first = "", ...others] = (answer?.ok && answer.zones) || [];
    change({ key: typed, name, zone: first, zones: first ? [first, ...others] : [] });
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setTried(true);
    if (!works) {
      await tryKey(key);
      setTried(true);
      return;
    }
    const reach = { ask: "reach", name, reach: "cloudflare", zone } as const;
    if (isNetworkName(name) && (await send(reach))?.ok) {
      props.named();
    }
  }

  return (
    <Step current={props.current} steps={props.steps} title="Web address">
      <form className="setup-form" noValidate onSubmit={(event) => void submit(event)}>
        <KeyField
          change={(typed) => void tryKey(typed)}
          checking={asking && !works}
          problem={problem}
          tried={tried}
          value={key}
          works={works ? (zones.length > 1 ? `${zones.length} web addresses` : zone) : undefined}
        />
        {works && (
          <Field error={wrongName || undefined} label="Address">
            {(control) => (
              <span className="setup-name setup-name--short">
                <TextInput
                  {...control}
                  autoCapitalize="none"
                  autoComplete="off"
                  autoCorrect="off"
                  onChange={({ target }) => {
                    change({ ...chosen, name: target.value.trim().toLowerCase() });
                    forget();
                    setTried(false);
                  }}
                  spellCheck={false}
                  value={name}
                />
                {zones.length > 1 ? (
                  <SelectMenu
                    onChange={(next) => {
                      change({ ...chosen, zone: next });
                      forget();
                    }}
                    options={zones.map((one) => ({ label: `.${one}`, value: one }))}
                    value={zone}
                  />
                ) : (
                  `.${zone}`
                )}
              </span>
            )}
          </Field>
        )}
        <NewAddress
          address={works && isNetworkName(name) ? `${name}.${zone}` : ""}
          was={props.was}
        />
        <Refused
          refusal={problem === "name" || (problem && problem in KEY_PROBLEM) ? undefined : refused}
        />
        <Actions>
          <Button disabled={asking} size="lg" type="submit" variant="primary">
            {props.label}
          </Button>
          <Button disabled={asking} onClick={props.without} size="lg" type="button" variant="quiet">
            I don't use Cloudflare
          </Button>
        </Actions>
      </form>
    </Step>
  );
}

/** Another key for the same address: the first one was not enough, or no longer works. */
export function AnotherKeyScreen(props: {
  readonly ask: Ask;
  readonly steps: readonly SetupStep[];
}): ReactElement {
  const [key, setKey] = useState("");
  const [tried, setTried] = useState(false);
  const { asking, forget, refused, send } = useAsk(props.ask);
  const problem = refused?.problem;
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setTried(true);
    if (isCloudflareKey(key)) {
      void send({ ask: "cloudflare", key });
    }
  }
  return (
    <Step current="Setting up" steps={props.steps} title="Another key">
      <form className="setup-form" noValidate onSubmit={submit}>
        <KeyField
          change={(typed) => {
            setKey(typed);
            setTried(false);
            forget();
          }}
          checking={asking}
          problem={problem}
          tried={tried}
          value={key}
        />
        <Refused refusal={problem && problem in KEY_PROBLEM ? undefined : refused} />
        <Actions>
          <Button disabled={asking} size="lg" type="submit" variant="primary">
            Continue
          </Button>
        </Actions>
      </form>
    </Step>
  );
}

/** A key for the address of an installation that is brought back, which stays the one it had. */
export function RestoreKeyScreen(props: {
  readonly address: string;
  readonly ask: Ask;
  readonly current: string;
  /** To another address instead. */
  readonly other: () => void;
  readonly steps: readonly string[];
}): ReactElement {
  const [key, setKey] = useState("");
  const [zone, setZone] = useState<string>();
  const [others, setOthers] = useState(false);
  const [tried, setTried] = useState(false);
  const { asking, forget, refused, send } = useAsk(props.ask);
  const latest = useRef(key);
  const problem = others ? "permission" : refused?.problem;

  async function tryKey(typed: string): Promise<void> {
    latest.current = typed;
    setKey(typed);
    setZone(undefined);
    setOthers(false);
    setTried(false);
    forget();
    if (isCloudflareKey(typed)) {
      const answer = await send({ ask: "cloudflare", key: typed });
      if (latest.current === typed && answer?.ok) {
        const its = answer.zones?.find((one) => props.address.endsWith(`.${one}`));
        setZone(its);
        setOthers(its === undefined);
      }
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (zone === undefined) {
      await tryKey(key);
      setTried(true);
    } else {
      await send({ ask: "restore" });
    }
  }
  return (
    <Step current={props.current} steps={props.steps} title="Web address">
      <Panel icon="anywhere" title={props.address} />
      <form className="setup-form" noValidate onSubmit={(event) => void submit(event)}>
        <KeyField
          change={(typed) => void tryKey(typed)}
          checking={asking && zone === undefined}
          problem={problem}
          tried={tried}
          value={key}
          works={zone}
        />
        <Refused refusal={problem && problem in KEY_PROBLEM ? undefined : refused} />
        <Actions>
          <Button disabled={asking} size="lg" type="submit" variant="primary">
            Restore
          </Button>
          <OtherAddress disabled={asking} open={props.other} />
        </Actions>
      </form>
    </Step>
  );
}
