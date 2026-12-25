import {
  describeSetupServer,
  formatPairingCode,
  isPairingCode,
  readPairingCode,
} from "@ekklesia/setup-link";
import { Button, Field, TextInput } from "@ekklesia/ui";
import {
  type FormEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { CODE_PROBLEM, TROUBLE } from "./copy.js";
import type { SetupSession, SetupView } from "./setup-session.js";

/** When a connection takes this long, the browser is probably asking for permission. */
const PERMISSION_HINT_MS = 4000;

function Screen(props: { readonly title: string; readonly children?: ReactNode }): ReactElement {
  const heading = useRef<HTMLHeadingElement>(null);
  // Each screen replaces the last without loading a page, so its heading says so to a screen reader.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new title is a new screen
  useEffect(() => {
    if (!heading.current?.parentElement?.contains(document.activeElement)) {
      heading.current?.focus();
    }
  }, [props.title]);
  return (
    <main className="setup-page">
      <section className="setup-card">
        <h1 ref={heading} tabIndex={-1}>
          {props.title}
        </h1>
        {props.children}
      </section>
    </main>
  );
}

function CodeScreen(props: {
  readonly problem: "ended" | "mismatch" | undefined;
  readonly enter: (code: string) => void;
}): ReactElement {
  const [typed, setTyped] = useState("");
  const [incomplete, setIncomplete] = useState(false);
  const [changed, setChanged] = useState(false);
  const problem = incomplete ? "incomplete" : changed ? undefined : props.problem;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const code = readPairingCode(typed);
    if (isPairingCode(code)) {
      props.enter(code);
    } else {
      setIncomplete(true);
    }
  }

  return (
    <Screen title="Enter the code">
      <p>It's on the server's screen.</p>
      <form className="setup-form" noValidate onSubmit={submit}>
        <Field error={problem && CODE_PROBLEM[problem]} label="Code">
          {(control) => (
            <TextInput
              {...control}
              autoCapitalize="characters"
              autoComplete="off"
              autoCorrect="off"
              autoFocus
              className="setup-code"
              enterKeyHint="go"
              onChange={({ target }) => {
                // Grouped as it is typed. A correction in the middle is left as it is, so the caret stays.
                const atEnd = target.selectionStart === target.value.length;
                const text = target.value.toUpperCase();
                setTyped(atEnd ? formatPairingCode(readPairingCode(text)) : text);
                setIncomplete(false);
                setChanged(true);
              }}
              spellCheck={false}
              value={typed}
            />
          )}
        </Field>
        <Button size="lg" type="submit" variant="primary">
          Continue
        </Button>
      </form>
    </Screen>
  );
}

function ConnectingScreen(props: { readonly at: string; readonly again: boolean }): ReactElement {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), PERMISSION_HINT_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Screen title={props.again ? "Reconnecting" : "Connecting"}>
      <div className="setup-connecting">
        <span aria-hidden="true" className="ek-spinner" />
        <span>{props.at}</span>
      </div>
      <p aria-live="polite">
        {slow ? "If your browser asks, let this page reach devices on your network." : ""}
      </p>
    </Screen>
  );
}

function View(props: { readonly session: SetupSession; readonly view: SetupView }): ReactElement {
  const { session, view } = props;
  switch (view.kind) {
    case "no-server":
      return (
        <Screen title="Set up a server">
          <p>Open the link on the server's screen, or scan the code beside it.</p>
        </Screen>
      );
    case "confirm":
      return (
        <Screen title="Is this your server?">
          <p className="setup-address">{describeSetupServer(view.server)}</p>
          <p>This address is on the internet. Continue only if your server's screen shows it.</p>
          <Button onClick={() => session.confirm()} size="lg" variant="primary">
            Continue
          </Button>
        </Screen>
      );
    case "code":
      return <CodeScreen enter={(code) => session.enter(code)} problem={view.problem} />;
    case "connecting":
      return <ConnectingScreen again={view.again} at={describeSetupServer(view.server)} />;
    case "trouble": {
      const { action = "Try again", advice, title } = TROUBLE[view.problem];
      return (
        <Screen title={title}>
          <p>{advice(view.server.address)}</p>
          <Button onClick={() => session.retry()} size="lg" variant="primary">
            {action}
          </Button>
        </Screen>
      );
    }
    case "paired":
      return (
        <Screen title="Connected">
          <p className="setup-address">{describeSetupServer(view.server)}</p>
        </Screen>
      );
  }
}

export function App(props: { readonly session: SetupSession }): ReactElement {
  const view = useSyncExternalStore(props.session.subscribe, props.session.view);
  return <View session={props.session} view={view} />;
}
