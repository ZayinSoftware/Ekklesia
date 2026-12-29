import { isNetworkName } from "@ekklesia/setup-link";
import { Button, Field, TextInput } from "@ekklesia/ui";
import { type FormEvent, type ReactElement, useState } from "react";
import { type Ask, Refused, useAsk } from "./asking.js";
import { type CloudflareChoice, CloudflareScreen, NO_KEY } from "./CloudflareScreen.js";
import { NAME_PROBLEM } from "./copy.js";
import { Actions, type Choice, Choices, Step } from "./layout.js";
import { type AddressStep, NewAddress } from "./NewAddress.js";
import { OwnServerScreen, OwnTunnelScreen } from "./OwnScreens.js";
import { RouterScreen } from "./RouterScreen.js";

/** How the installation is reached, for a new one and for one that gets another web address. */
export const ADDRESS_SCREENS = [
  "who",
  "church",
  "cloudflare",
  "ways",
  "router",
  // What the church already has, for either.
  "church-own",
  "church-server",
  "network",
  "anywhere-own",
  "anywhere-server",
  "tunnel",
] as const;
export type AddressScreen = (typeof ADDRESS_SCREENS)[number];

/** Who can open it, and the screen that asks the rest. Through Cloudflare is the least to do. */
const reaches = (anywhere: boolean): readonly Choice<AddressScreen | "trial">[] => [
  {
    hint: "The church's network or VPN",
    icon: "atChurch",
    title: "Only at church",
    value: "church",
  },
  {
    hint: anywhere ? "At home and on phones too" : "Comes later",
    icon: "anywhere",
    later: !anywhere,
    title: "Anywhere",
    value: "cloudflare",
  },
  {
    hint: "A quick look, not for real data",
    icon: "trial",
    title: "Just trying it out",
    value: "trial",
  },
];

const WAYS: readonly Choice<AddressScreen>[] = [
  {
    hint: "Nothing to change on your router",
    icon: "cloudflare",
    title: "Through Cloudflare",
    value: "cloudflare",
  },
  {
    hint: "Two names and two ports to add",
    icon: "router",
    title: "Through your router",
    value: "router",
  },
  {
    hint: "Your own web server or tunnel",
    icon: "server",
    title: "We already have something",
    value: "anywhere-own",
  },
];

const SERVER = { hint: "Caddy, nginx or another", icon: "server", title: "A web server" } as const;
/** Each keeps to who can open it: a tunnel is for everybody, and names on a network for that network. */
const OWN_AT_CHURCH: readonly Choice<AddressScreen>[] = [
  { ...SERVER, value: "church-server" },
  { icon: "elsewhere", title: "Names on our network or VPN", value: "network" },
];
const OWN_ANYWHERE: readonly Choice<AddressScreen>[] = [
  { ...SERVER, value: "anywhere-server" },
  { icon: "cloudflare", title: "A Cloudflare tunnel", value: "tunnel" },
];

/** The one word people type to open it, on the church's own network. */
function ChurchScreen(
  props: AddressStep & {
    readonly address: string | undefined;
    readonly ask: Ask;
    readonly named: () => void;
    readonly own: () => void;
  },
): ReactElement {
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
    <Step current={props.current} steps={props.steps} title="Name at church">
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
        <NewAddress address={isNetworkName(name) ? `${name}.local` : ""} was={props.was} />
        <Refused refusal={refused?.problem === "name" ? undefined : refused} />
        <Actions>
          <Button disabled={asking} size="lg" type="submit" variant="primary">
            {props.label}
          </Button>
          <Button disabled={asking} onClick={props.own} size="lg" type="button" variant="quiet">
            We already have something for this
          </Button>
        </Actions>
      </form>
    </Step>
  );
}

function ChooseScreen(
  props: Pick<AddressStep, "current" | "steps"> & {
    readonly choices: readonly Choice<AddressScreen | "trial">[];
    readonly about: string;
    readonly note?: string;
    readonly open: (screen: AddressScreen | "trial") => void;
    readonly title: string;
  },
): ReactElement {
  const [chosen, choose] = useState<AddressScreen | "trial">();
  return (
    <Step current={props.current} steps={props.steps} title={props.title}>
      <Choices choices={props.choices} choose={choose} label={props.about} value={chosen} />
      {props.note === undefined ? undefined : <p>{props.note}</p>}
      <Actions>
        <Button
          disabled={chosen === undefined}
          onClick={() => chosen && props.open(chosen)}
          size="lg"
          variant="primary"
        >
          Continue
        </Button>
      </Actions>
    </Step>
  );
}

/** What was typed, kept while these screens are left and come back to. */
export function useTyped() {
  const [cloudflare, setCloudflare] = useState<CloudflareChoice>(NO_KEY);
  const [router, setRouter] = useState("");
  const [network, setNetwork] = useState("");
  return { cloudflare, network, router, setCloudflare, setNetwork, setRouter };
}

export function AddressScreens(props: {
  /** The one that was chosen already. */
  readonly address: string | undefined;
  /** Whether one that opens from anywhere can be chosen. */
  readonly anywhere: boolean;
  readonly ask: Ask;
  readonly at: AddressScreen;
  /** It is chosen, and free. */
  readonly named: () => void;
  readonly open: (screen: AddressScreen | "trial") => void;
  readonly step: AddressStep;
  readonly trial: boolean;
  readonly typed: ReturnType<typeof useTyped>;
}): ReactElement {
  const { ask, at, named, open, step, typed } = props;
  switch (at) {
    case "who":
      return (
        <ChooseScreen
          {...step}
          about="Who can open it"
          choices={reaches(props.anywhere).filter(({ value }) => props.trial || value !== "trial")}
          key={at}
          open={open}
          title="Who can open it?"
        />
      );
    case "church":
      return (
        <ChurchScreen
          {...step}
          address={props.address}
          ask={ask}
          named={named}
          own={() => open("church-own")}
        />
      );
    case "church-own":
    case "anywhere-own":
      return (
        <ChooseScreen
          {...step}
          about="What you have"
          choices={at === "church-own" ? OWN_AT_CHURCH : OWN_ANYWHERE}
          key={at}
          note="We show you what to add. We never change yours."
          open={open}
          title="What do you have?"
        />
      );
    case "church-server":
    case "anywhere-server":
      return (
        <OwnServerScreen
          {...step}
          ask={ask}
          key={at}
          named={named}
          open={at === "church-server" ? "church" : "anywhere"}
        />
      );
    case "network":
      return (
        <RouterScreen
          {...step}
          address={typed.network}
          ask={ask}
          change={typed.setNetwork}
          go={(address) => ({ address, ask: "reach", reach: "network" })}
          taken={named}
          way="network"
        />
      );
    case "tunnel":
      return <OwnTunnelScreen {...step} ask={ask} named={named} />;
    case "cloudflare":
      return (
        <CloudflareScreen
          {...step}
          ask={ask}
          change={typed.setCloudflare}
          chosen={typed.cloudflare}
          named={named}
          without={() => open("ways")}
        />
      );
    case "router":
      return (
        <RouterScreen
          {...step}
          address={typed.router}
          ask={ask}
          change={typed.setRouter}
          go={(address) => ({ address, ask: "reach", reach: "router" })}
          taken={named}
        />
      );
    case "ways":
      return (
        <ChooseScreen
          {...step}
          about="How people get in"
          choices={WAYS}
          key={at}
          open={open}
          title="How do people get in?"
        />
      );
  }
}
