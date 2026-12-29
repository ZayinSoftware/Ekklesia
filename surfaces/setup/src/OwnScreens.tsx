import {
  isTunnelToken,
  isWebAddress,
  type OwnPart,
  type OwnSide,
  type SetupState,
} from "@ekklesia/setup-link";
import { Button, Field, TextInput } from "@ekklesia/ui";
import { type FormEvent, type ReactElement, useEffect, useState } from "react";
import { type Ask, Refused, useAsk } from "./asking.js";
import { NAME_PROBLEM, OWN_PART, OWN_WAITS } from "./copy.js";
import { Icon } from "./icons.js";
import { Actions, Card, Step } from "./layout.js";
import { readAddress } from "./RouterScreen.js";

/** What a church runs already, and setup never changes (ADR 0135 §6). */
const TUNNELS = "https://one.dash.cloudflare.com/";
const GUIDE = "https://github.com/ZayinSoftware/Ekklesia/blob/main/deploy/README.md";
const LOOK_AGAIN_MS = 5000;

function Guide(props: { readonly about: string; readonly children: string }): ReactElement {
  return (
    <a
      className="setup-link ek-focusable"
      href={`${GUIDE}#${props.about}`}
      rel="noreferrer"
      target="_blank"
    >
      {props.children}
    </a>
  );
}

function AddressField(props: {
  readonly change: (address: string) => void;
  readonly tried: boolean;
  readonly value: string;
}): ReactElement {
  const { change, tried, value } = props;
  return (
    <Field
      error={tried && !isWebAddress(readAddress(value)) ? NAME_PROBLEM.address : undefined}
      label="Address"
    >
      {(control) => (
        <TextInput
          {...control}
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          inputMode="url"
          onBlur={() => change(readAddress(value))}
          onChange={({ target }) => change(target.value)}
          placeholder="app.yourchurch.org"
          spellCheck={false}
          value={value}
        />
      )}
    </Field>
  );
}

/** The church's own web server on this server, which keeps its certificates. */
export function OwnServerScreen(props: {
  readonly ask: Ask;
  readonly current: string;
  readonly named: () => void;
  readonly open: "anywhere" | "church";
  readonly steps: readonly string[];
}): ReactElement {
  const [typed, setTyped] = useState("");
  const [tried, setTried] = useState(false);
  const { asking, forget, refused, send } = useAsk(props.ask);
  const address = readAddress(typed);
  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setTried(true);
    const reach = { address, ask: "reach", open: props.open, reach: "server" } as const;
    if (isWebAddress(address) && (await send(reach))?.ok) {
      props.named();
    }
  }
  return (
    <Step current={props.current} steps={props.steps} title="Your web server">
      <form className="setup-form" noValidate onSubmit={(event) => void submit(event)}>
        <AddressField
          change={(next) => {
            setTyped(next);
            if (readAddress(next) !== address) {
              setTried(false);
              forget();
            }
          }}
          tried={tried}
          value={typed}
        />
        <p>Your web server stays in charge of its certificates. We'll show you what to add.</p>
        {refused?.problem === "web" ? (
          <p className="setup-refused" role="alert">
            Neither Caddy nor nginx was found on this server.{" "}
            <Guide about="behind-an-existing-reverse-proxy">The guide has the other ways.</Guide>
          </p>
        ) : (
          <Refused refusal={refused} />
        )}
        <Actions>
          <Button disabled={asking} size="lg" type="submit" variant="primary">
            Continue
          </Button>
        </Actions>
      </form>
    </Step>
  );
}

/** What was pasted, as the token alone: Cloudflare shows it at the end of a command. */
export const readToken = (typed: string): string => /eyJ[^\s'"]*/.exec(typed)?.[0] ?? typed.trim();

function TokenField(props: {
  readonly change: (token: string) => void;
  readonly tried: boolean;
  readonly value: string;
}): ReactElement {
  return (
    <Field
      error={props.tried && !isTunnelToken(props.value) ? NAME_PROBLEM.token : undefined}
      hint="Networks, Tunnels, then your tunnel. Copy the whole install command."
      label="Tunnel token"
    >
      {(control) => (
        <span className="setup-key">
          <TextInput
            {...control}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            onChange={({ target }) => props.change(readToken(target.value))}
            spellCheck={false}
            type="password"
            value={props.value}
          />
          <a
            className="ek-button ek-button--lg ek-button--secondary ek-focusable"
            href={TUNNELS}
            rel="noreferrer"
            target="_blank"
          >
            Open Cloudflare
            <Icon name="opens" size={17} />
          </a>
        </span>
      )}
    </Field>
  );
}

/** A tunnel the church made at Cloudflare. Its token lets this server in, and can't change anything there. */
export function OwnTunnelScreen(props: {
  readonly ask: Ask;
  readonly named: () => void;
  readonly steps: readonly string[];
}): ReactElement {
  const [typed, setTyped] = useState("");
  const [token, setToken] = useState("");
  const [tried, setTried] = useState(false);
  const { asking, forget, refused, send } = useAsk(props.ask);
  const address = readAddress(typed);
  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setTried(true);
    const reach = { address, ask: "reach", reach: "tunnel", token } as const;
    if (isWebAddress(address) && isTunnelToken(token) && (await send(reach))?.ok) {
      props.named();
    }
  }
  return (
    <Step current="Address" steps={props.steps} title="Your tunnel">
      <form className="setup-form" noValidate onSubmit={(event) => void submit(event)}>
        <AddressField
          change={(next) => {
            setTyped(next);
            forget();
          }}
          tried={tried}
          value={typed}
        />
        <TokenField
          change={(next) => {
            setToken(next);
            forget();
          }}
          tried={tried}
          value={token}
        />
        <Refused refusal={refused} />
        <Actions>
          <Button disabled={asking} size="lg" type="submit" variant="primary">
            Continue
          </Button>
        </Actions>
      </form>
    </Step>
  );
}

/** The token alone: another one, or one for the tunnel of an installation that is brought back. */
export function TokenScreen(props: {
  readonly ask: Ask;
  readonly current: string;
  readonly label: string;
  readonly steps: readonly string[];
  readonly taken: () => Promise<unknown> | undefined;
  readonly title: string;
}): ReactElement {
  const [token, setToken] = useState("");
  const [tried, setTried] = useState(false);
  const { asking, forget, refused, send } = useAsk(props.ask);
  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setTried(true);
    if (isTunnelToken(token) && (await send({ ask: "token", token }))?.ok) {
      await props.taken();
    }
  }
  return (
    <Step current={props.current} steps={props.steps} title={props.title}>
      <form className="setup-form" noValidate onSubmit={(event) => void submit(event)}>
        <TokenField
          change={(next) => {
            setToken(next);
            setTried(false);
            forget();
          }}
          tried={tried}
          value={token}
        />
        <Refused refusal={refused} />
        <Actions>
          <Button disabled={asking} size="lg" type="submit" variant="primary">
            {props.label}
          </Button>
        </Actions>
      </form>
    </Step>
  );
}

/** Lines to copy: into a file of the church's, or its terminal. */
function Part(props: { readonly part: OwnPart }): ReactElement {
  const { lines, what } = props.part;
  const [copied, setCopied] = useState(false);
  const text = lines.join("\n");
  return (
    <section className="setup-panel setup-part">
      <h2>{OWN_PART[what]}</h2>
      <Button
        aria-label={`${copied ? "Copied" : "Copy"}: ${OWN_PART[what]}`}
        onClick={() =>
          void navigator.clipboard.writeText(text).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
        variant="quiet"
      >
        {copied ? "Copied" : "Copy"}
      </Button>
      <pre>{text}</pre>
    </section>
  );
}

function TunnelParts(props: { readonly add: readonly OwnPart[] }): ReactElement {
  const { add } = props;
  const of = (what: OwnPart["what"]): string =>
    add.find((part) => part.what === what)?.lines[0] ?? "";
  const names = add.flatMap(({ lines, what }) => (what === "name" ? lines : []));
  return (
    <>
      {names.map((name) => (
        <div className="setup-panel setup-add" key={name}>
          <h2>{name}</h2>
          <ul>
            <li>
              <span className="setup-add__label">Service</span>
              <span className="setup-add__name">{of("service")}</span>
            </li>
            <li>
              <span className="setup-add__label">Origin Server Name</span>
              <span className="setup-add__name">{name}</span>
            </li>
            <li>
              <span className="setup-add__label">Certificate Authority Pool</span>
              <span className="setup-add__name">{of("ca")}</span>
            </li>
          </ul>
        </div>
      ))}
    </>
  );
}

/**
 * Whether both names lead here: found so, but for a certificate the server can't judge, but for the way from
 * the internet, or not looked for any more.
 */
export type Led = "ready" | "unknown" | "unseen" | "later";
const LEADS: readonly unknown[] = ["ready", "unknown", "unseen"] satisfies readonly Led[];

/** What a person has to know at the end, when not all of it was found to be right. */
export function LedNote(props: {
  readonly again: () => void;
  readonly device: string;
  readonly led: Led | undefined;
  readonly name: string;
}): ReactElement | undefined {
  if (props.led === "unknown") {
    return (
      <p>
        This server can't check the certificate of {props.name}. Open it to see whether this{" "}
        {props.device} trusts it.
      </p>
    );
  }
  if (props.led === "unseen") {
    return (
      <p>
        This server can't check {props.name} from the internet. Open it on a phone with Wi-Fi off.
      </p>
    );
  }
  return props.led === "later" ? (
    <p>
      {props.name} doesn't lead here yet.{" "}
      <Button onClick={props.again} variant="quiet">
        Look again
      </Button>
    </p>
  ) : undefined;
}

/**
 * The last thing for a church with its own web server or tunnel: what to add there. It goes on by itself
 * once both names lead here.
 */
export function OwnSideScreen(props: {
  readonly ask: Ask;
  readonly done: (led: Led) => void;
  readonly state: SetupState;
}): ReactElement {
  const { ask, done, state } = props;
  const [side, setSide] = useState<OwnSide>();
  const [looks, setLooks] = useState(0);
  const [another, setAnother] = useState(false);
  const tunnel = state.reach === "tunnel";
  useEffect(() => {
    let here = true;
    let later: ReturnType<typeof setTimeout>;
    async function look(): Promise<void> {
      const answer = await ask({ ask: "own" });
      if (!here) {
        return;
      }
      if (answer?.ok && answer.own) {
        const states = answer.own.names.map(({ state: found }) => found);
        if (states.every((found) => LEADS.includes(found))) {
          done((["unseen", "unknown"] as const).find((found) => states.includes(found)) ?? "ready");
          return;
        }
        setSide(answer.own);
      }
      setLooks((before) => before + 1);
      later = setTimeout(() => void look(), LOOK_AGAIN_MS);
    }
    void look();
    return () => {
      here = false;
      clearTimeout(later);
    };
  }, [ask, done]);
  if (another) {
    return (
      <TokenScreen
        ask={ask}
        current="Address"
        label="Continue"
        steps={["Address"]}
        taken={() => undefined}
        title="Another token"
      />
    );
  }
  const waits = side?.names.flatMap(({ name, state: found }) =>
    found === "ready" || found === "unknown" || found === "unseen" ? [] : [OWN_WAITS[found](name)],
  );
  return (
    <Card title={tunnel ? "Add this to your tunnel" : "Add this to your web server"}>
      {side &&
        (tunnel ? (
          <TunnelParts add={side.add} />
        ) : (
          side.add.map((part) => <Part key={part.what} part={part} />)
        ))}
      {tunnel && side?.connected === false && looks > 2 && (
        <p className="setup-refused" role="alert">
          Your tunnel isn't connected yet. Is this its token?{" "}
          <Button onClick={() => setAnother(true)} variant="quiet">
            Use another token
          </Button>
        </p>
      )}
      <p aria-live="polite" className="setup-waiting">
        <Icon name="busy" />
        {waits?.[0] ?? "Looking"}
      </p>
      {side !== undefined && (
        <Button onClick={() => done("later")} size="lg" variant="quiet">
          Skip
        </Button>
      )}
    </Card>
  );
}
