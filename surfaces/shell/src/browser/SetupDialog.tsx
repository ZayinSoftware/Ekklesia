import { Button, Dialog, Field, LoadingState, TextInput } from "@ekklesia/ui";
import { type FormEvent, type ReactElement, useEffect, useId, useRef, useState } from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import {
  HostInstallationError,
  readSetupRequest,
  requestSetup,
  type SetupRequestState,
} from "../installation-protocol.js";

/** What opens the guided setup on the server itself, for when it doesn't from here. */
const SETUP_LINE =
  "curl -fsSL https://raw.githubusercontent.com/ZayinSoftware/Ekklesia/main/setup | sudo bash";
const ASK_AGAIN_MS = 1_500;
/** A server that is slow, or has to fetch its own version's setup first, takes minutes. */
const GIVE_UP_MS = 15 * 60_000;

const REFUSED: Readonly<Record<string, string>> = {
  PASSWORD_WRONG: "That password isn't right.",
  TOO_MANY_TRIES: "Too many tries. Wait 15 minutes.",
};

type Opening =
  | { readonly kind: "asking"; readonly error?: string }
  | { readonly kind: "sending" }
  | { readonly kind: "waiting"; readonly id: string }
  | { readonly kind: "opened"; readonly link: string }
  | { readonly kind: "failed" };

/**
 * Has the server open the guided setup (ADR 0135 §8), for an owner who gives the password again, and
 * leads to it. What is done there is done there: this only opens the door.
 */
export function SetupDialog(props: {
  readonly config: EkklesiaHostConfig;
  readonly onDismiss: () => void;
  readonly title: string;
}): ReactElement {
  const { config } = props;
  const formId = useId();
  const [opening, setOpening] = useState<Opening>({ kind: "asking" });
  const [password, setPassword] = useState("");
  const passwordRef = useRef<HTMLInputElement>(null);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const waitingFor = opening.kind === "waiting" ? opening.id : undefined;

  useEffect(() => {
    if (waitingFor === undefined) {
      return;
    }
    const controller = new AbortController();
    const until = Date.now() + GIVE_UP_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async (): Promise<void> => {
      const told: SetupRequestState = await readSetupRequest(
        config,
        waitingFor,
        controller.signal,
      ).catch((error: unknown) =>
        // The server may be busy for a moment. A request that it doesn't know is another one's by now.
        error instanceof HostInstallationError && error.failure.status === 404
          ? { state: "failed" }
          : { state: "waiting" },
      );
      if (controller.signal.aborted) {
        return;
      }
      if (told.state === "opened") {
        setOpening({ kind: "opened", link: told.link });
      } else if (told.state === "failed" || Date.now() > until) {
        setOpening({ kind: "failed" });
      } else {
        timer = setTimeout(() => void look(), ASK_AGAIN_MS);
      }
    };
    void look();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [config, waitingFor]);

  useEffect(() => {
    if (opening.kind === "opened") {
      linkRef.current?.focus();
    }
  }, [opening.kind]);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (password === "") {
      setOpening({ error: "Enter your password.", kind: "asking" });
      passwordRef.current?.focus();
      return;
    }
    setOpening({ kind: "sending" });
    try {
      const id = await requestSetup(config, password);
      setPassword("");
      setOpening({ id, kind: "waiting" });
    } catch (error) {
      const refused =
        error instanceof HostInstallationError ? REFUSED[error.failure.code] : undefined;
      setOpening(refused === undefined ? { kind: "failed" } : { error: refused, kind: "asking" });
    }
  }

  const asks = opening.kind === "asking" || opening.kind === "sending";
  return (
    <Dialog
      actions={
        <>
          <Button onClick={props.onDismiss} variant="secondary">
            {asks || opening.kind === "waiting" ? "Cancel" : "Close"}
          </Button>
          {asks && (
            <Button
              data-testid="setup-continue"
              disabled={opening.kind === "sending"}
              form={formId}
              type="submit"
              variant="primary"
            >
              {opening.kind === "sending" ? "Checking…" : "Continue"}
            </Button>
          )}
          {opening.kind === "opened" && (
            <a
              className="ek-button ek-focusable ek-button--primary ek-shell-setup__open"
              data-testid="setup-open"
              href={opening.link}
              onClick={props.onDismiss}
              ref={linkRef}
              rel="noopener noreferrer"
              target="_blank"
            >
              Open setup
            </a>
          )}
        </>
      }
      data-testid="setup-dialog"
      initialFocusRef={passwordRef}
      onDismiss={props.onDismiss}
      open
      title={props.title}
    >
      {asks && (
        <form id={formId} noValidate onSubmit={(event) => void submit(event)}>
          <Field
            error={opening.kind === "asking" ? opening.error : undefined}
            label="Your password"
          >
            {(control) => (
              <TextInput
                {...control}
                autoComplete="current-password"
                data-testid="setup-password"
                disabled={opening.kind === "sending"}
                onChange={({ target }) => {
                  setPassword(target.value);
                  setOpening({ kind: "asking" });
                }}
                ref={passwordRef}
                type="password"
                value={password}
              />
            )}
          </Field>
        </form>
      )}
      {opening.kind === "waiting" && <LoadingState label="Opening setup…" />}
      {opening.kind === "opened" && (
        <p className="ek-shell-setup__text">
          Setup is open. It works on the church's network, for the next hour.
        </p>
      )}
      {opening.kind === "failed" && (
        <div data-testid="setup-failed">
          <p className="ek-shell-setup__text">
            This server couldn't open setup from here. Run this on it instead:
          </p>
          <code className="ek-shell-setup__line">{SETUP_LINE}</code>
        </div>
      )}
    </Dialog>
  );
}
