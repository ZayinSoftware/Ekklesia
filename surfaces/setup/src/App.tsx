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
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { CODE_PROBLEM, TROUBLE } from "./copy.js";
import { Card } from "./layout.js";
import { SetupScreens } from "./SetupScreens.js";
import type { SetupSession, SetupView } from "./setup-session.js";

/** When a connection takes this long, the browser is probably asking for permission. */
const SLOW_MS = 4000;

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
    <Card title="Enter the code">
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
    </Card>
  );
}

function ConnectingScreen(props: { readonly at: string; readonly again: boolean }): ReactElement {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Card title={props.again ? "Reconnecting" : "Connecting"}>
      <div className="setup-connecting">
        <span aria-hidden="true" className="ek-spinner" />
        <span>{props.at}</span>
      </div>
      <p aria-live="polite">
        {slow
          ? props.again
            ? "If the server was restarted, this takes a few minutes."
            : "If your browser asks, let this page reach devices on your network."
          : ""}
      </p>
    </Card>
  );
}

/** Every screen but the setup's own: how the connection is. */
function Connection(props: {
  readonly session: SetupSession;
  readonly view: Exclude<SetupView, { kind: "paired" }>;
}): ReactElement {
  const { session, view } = props;
  switch (view.kind) {
    case "no-server":
      return (
        <Card title="Set up a server">
          <p>Open the link on the server's screen, or scan the code beside it.</p>
        </Card>
      );
    case "confirm":
      return (
        <Card title="Is this your server?">
          <p className="setup-address">{describeSetupServer(view.server)}</p>
          <p>This address is on the internet. Continue only if your server's screen shows it.</p>
          <Button onClick={() => session.confirm()} size="lg" variant="primary">
            Continue
          </Button>
        </Card>
      );
    case "code":
      return <CodeScreen enter={(code) => session.enter(code)} problem={view.problem} />;
    case "connecting":
      return <ConnectingScreen again={view.again} at={describeSetupServer(view.server)} />;
    case "trouble": {
      const { action = "Try again", advice, title } = TROUBLE[view.problem];
      return (
        <Card title={title}>
          <p>{advice(view.server.address)}</p>
          <Button onClick={() => session.retry()} size="lg" variant="primary">
            {action}
          </Button>
        </Card>
      );
    }
  }
}

export function App(props: { readonly session: SetupSession }): ReactElement {
  const { session } = props;
  const view = useSyncExternalStore(session.subscribe, session.view);
  const state = session.state();
  return (
    <>
      {state && (
        <div hidden={view.kind !== "paired"}>
          <SetupScreens ask={session.ask} leave={session.leave} state={state} />
        </div>
      )}
      {view.kind !== "paired" && <Connection session={session} view={view} />}
    </>
  );
}
