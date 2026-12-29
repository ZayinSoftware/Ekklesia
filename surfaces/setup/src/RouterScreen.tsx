import {
  isWebAddress,
  type PublicNames,
  type PublicPorts,
  type SetupRequest,
} from "@ekklesia/setup-link";
import { Button, Field, TextInput } from "@ekklesia/ui";
import { type FormEvent, type ReactElement, type ReactNode, useEffect, useState } from "react";
import { type Ask, type Refusal, Refused, useAsk } from "./asking.js";
import { NAME_PROBLEM } from "./copy.js";
import { Icon } from "./icons.js";
import { Actions, Panel, Step } from "./layout.js";
import { type AddressStep, NewAddress, OtherAddress } from "./NewAddress.js";

/** Between two looks, and after the last key: long enough for a person, short for a page that waits. */
const LOOK_AGAIN_MS = 5000;
const TYPED_MS = 700;
/** A certificate authority hears about each try of the ports, and takes 200 failed ones in an hour. */
const TRY_AGAIN_MS = 15_000;

/** What was typed or pasted, as the name alone. */
export const readAddress = (typed: string): string =>
  typed
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[/.]+$/, "");

/** How visitors come: through the church's router, or only on its own network. */
type Way = "network" | "router";

interface Look {
  /** The address it is about. */
  readonly address: string;
  readonly names?: PublicNames;
  readonly ports?: PublicPorts;
  readonly refused?: Refusal;
}

/** What can't be looked at from here is for the installer to find out. */
const settled = (states: readonly string[]): boolean =>
  states.every((state) => state === "ready" || state === "unknown");
const namesReady = ({ names }: Look): boolean =>
  names !== undefined && settled(names.names.map(({ state }) => state));
const portsReady = ({ ports }: Look): boolean =>
  ports !== undefined && settled(Object.values(ports));
const ready = (look: Look, way: Way): boolean =>
  namesReady(look) && (way === "network" || portsReady(look));
const seen = ({ names, ports }: Look): boolean =>
  [...(names?.names.map(({ state }) => state) ?? []), ...Object.values(ports ?? {})].every(
    (state) => state === "ready",
  );

/** Looks at the names, and at the router if visitors come through it, until all is ready or something else is typed. */
function useLook(ask: Ask, address: string, way: Way): Look {
  const [look, setLook] = useState<Look>({ address });
  useEffect(() => {
    let here = isWebAddress(address);
    let later: ReturnType<typeof setTimeout>;
    async function next(): Promise<void> {
      const named = await ask({ address, ask: way });
      if (!here) {
        return;
      }
      let now: Look = {
        address,
        ...(named?.ok && named.names ? { names: named.names } : {}),
        ...(named?.ok === false && named.problem !== "stage" ? { refused: named } : {}),
      };
      // The ports of a name that leads elsewhere are somebody else's.
      if (way === "router" && namesReady(now)) {
        setLook((before) => ({ ...before, ...now }));
        const tried = await ask({ address, ask: "ports" });
        if (!here) {
          return;
        }
        now = {
          ...now,
          ...(tried?.ok && tried.ports ? { ports: tried.ports } : {}),
          // `stage`: this look was ended by a later one.
          ...(tried?.ok === false && tried.problem !== "stage" ? { refused: tried } : {}),
        };
      }
      setLook(now);
      if (!ready(now, way)) {
        later = setTimeout(() => void next(), namesReady(now) ? TRY_AGAIN_MS : LOOK_AGAIN_MS);
      }
    }
    if (here) {
      later = setTimeout(() => void next(), TYPED_MS);
    }
    return () => {
      here = false;
      clearTimeout(later);
    };
  }, [address, ask, way]);
  return look.address === address ? look : { address };
}

function Row(props: {
  readonly children: ReactNode;
  readonly name: string;
  readonly note?: string | undefined;
  readonly ready: boolean;
}): ReactElement {
  return (
    <li>
      <span className="setup-add__name">{props.name}</span>
      <span>{props.children}</span>
      {props.ready && (
        <span className="setup-good">
          <Icon name="done" size={17} />
          <span className="ek-visually-hidden">Ready</span>
        </span>
      )}
      {props.note === undefined ? undefined : <p>{props.note}</p>}
    </li>
  );
}

function ToAdd(props: {
  readonly names: PublicNames;
  readonly ports?: PublicPorts;
  readonly way: Way;
}): ReactElement {
  const { names, public: seenAs, server, zone } = props.names;
  const here = props.way === "network" ? server : seenAs;
  const missing = (["80", "443"] as const).filter((port) => props.ports?.[port] === "waiting");
  return (
    <div className="setup-panel setup-add">
      <h2>
        {props.way === "network" ? "Add on your network" : `Add at ${zone ?? "your web address"}`}
      </h2>
      <ul>
        {names.map(({ at, name, state }) => (
          <Row
            key={name}
            name={zone === undefined ? name : name.slice(0, -zone.length - 1) || "@"}
            note={at && `Leads to ${at} now`}
            ready={state === "ready"}
          >
            {here ?? "Your internet address"}
          </Row>
        ))}
      </ul>
      {props.way === "router" && (
        <>
          <h2>{here === server ? "Open on your firewall" : "Forward on your router"}</h2>
          <ul>
            <Row
              name="80 and 443"
              note={missing.length === 1 ? `Port ${missing[0]} doesn't get here yet` : undefined}
              ready={props.ports?.["80"] === "ready" && props.ports["443"] === "ready"}
            >
              {server}
            </Row>
          </ul>
        </>
      )}
    </div>
  );
}

/** A web address whose visitors the church's own router lets in, or that only its own network knows. */
export function RouterScreen(
  props: AddressStep & {
    readonly address: string;
    readonly ask: Ask;
    /** Without it the address stays: it is the one of the installation that is brought back. */
    readonly change?: (address: string) => void;
    /** What is asked for once visitors reach this server. */
    readonly go: (address: string) => SetupRequest;
    /** To another address instead. */
    readonly other?: () => void;
    readonly taken?: () => void;
    readonly way?: Way;
  },
): ReactElement {
  const { change, way = "router" } = props;
  const address = readAddress(props.address);
  const [tried, setTried] = useState(false);
  const look = useLook(props.ask, address, way);
  const { asking, refused, send } = useAsk(props.ask);
  const good = ready(look, way);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setTried(true);
    if (good && (await send(props.go(address)))?.ok) {
      props.taken?.();
    }
  }
  return (
    <Step current={props.current} steps={props.steps} title="Web address">
      <form className="setup-form" noValidate onSubmit={(event) => void submit(event)}>
        {change === undefined ? (
          <Panel icon="anywhere" title={address} />
        ) : (
          <Field
            error={tried && !isWebAddress(address) ? NAME_PROBLEM.address : undefined}
            label="Address"
          >
            {(control) => (
              <TextInput
                {...control}
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                inputMode="url"
                onBlur={() => {
                  change(address);
                  setTried(address !== "");
                }}
                onChange={({ target }) => {
                  change(target.value);
                  setTried(false);
                }}
                placeholder={way === "network" ? "app.yourchurch.lan" : "app.yourchurch.org"}
                spellCheck={false}
                value={props.address}
              />
            )}
          </Field>
        )}
        {look.names && (
          <ToAdd names={look.names} way={way} {...(look.ports ? { ports: look.ports } : {})} />
        )}
        {isWebAddress(address) && (
          <p aria-live="polite">
            <span className={good && seen(look) ? "setup-good" : "setup-checking"}>
              {good && !seen(look) ? undefined : <Icon name={good ? "done" : "busy"} size={18} />}
              {good
                ? seen(look)
                  ? "Both work"
                  : "This can't be checked from here. You can go on."
                : look.names === undefined
                  ? "Looking"
                  : namesReady(look)
                    ? "Waiting for the ports"
                    : "Waiting for both"}
            </span>
          </p>
        )}
        <NewAddress address={isWebAddress(address) ? address : ""} was={props.was} />
        <Refused refusal={refused ?? look.refused} />
        <Actions>
          <Button disabled={!good || asking} size="lg" type="submit" variant="primary">
            {props.label}
          </Button>
          {props.other && <OtherAddress disabled={asking} open={props.other} />}
        </Actions>
      </form>
    </Step>
  );
}
