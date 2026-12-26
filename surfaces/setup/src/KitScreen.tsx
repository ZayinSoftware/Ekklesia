import {
  isKitGroup,
  type KitPage,
  readKitGroup,
  readKitGroups,
  type SetupState,
  wrongKitGroups,
} from "@ekklesia/setup-link";
import { Button, Field, TextInput } from "@ekklesia/ui";
import {
  type FormEvent,
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { type Ask, Refused, useAsk } from "./asking.js";
import { KIT_PROBLEM, writeByHand } from "./copy.js";
import { Icon } from "./icons.js";
import { Actions, Step } from "./layout.js";
import { stepsOf } from "./steps.js";

interface KitProps {
  readonly ask: Ask;
  readonly state: SetupState;
}

const LINK = "ek-button ek-button--lg ek-button--secondary ek-focusable";

/**
 * The recovery kit (ADR 0135 §7): a file to download or print. Its code is never on the page itself,
 * and the end of it, typed from a copy, says that there is one.
 */
export function KitScreen(props: KitProps): ReactElement {
  const { ask, state } = props;
  const [kit, setKit] = useState<KitPage>();
  const [fetching, setFetching] = useState(true);
  const [last, setLast] = useState("");
  const [tried, setTried] = useState(false);
  const { asking, forget, refused, send } = useAsk(ask);
  const fetch = useCallback(async (): Promise<void> => {
    setFetching(true);
    const answer = await ask({ ask: "kit" });
    setKit(answer?.ok ? answer.kit : undefined);
    setFetching(false);
  }, [ask]);
  useEffect(() => void fetch(), [fetch]);
  const file = useMemo(
    () =>
      kit === undefined
        ? undefined
        : URL.createObjectURL(
            new Blob([Uint8Array.from(atob(kit.pdf), (byte) => byte.charCodeAt(0))], {
              type: "application/pdf",
            }),
          ),
    [kit],
  );
  // The code is in it, so it is not kept a moment longer than its screen.
  useEffect(() => () => (file === undefined ? undefined : URL.revokeObjectURL(file)), [file]);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setTried(true);
    if (isKitGroup(last, 7)) {
      void send({ ask: "kept", last });
    }
  }
  return (
    <Step current="Recovery kit" steps={stepsOf(state)} title="Save your recovery kit">
      <p>
        This kit unlocks your encrypted backups. Keep two copies in secure locations away from this
        server.
      </p>
      <form className="setup-form" noValidate onSubmit={submit}>
        <div className="setup-panel setup-kit">
          <div className="setup-kit__words">
            <span className="setup-kit__page">
              <Icon name="kit" size={26} />
            </span>
            <span className="setup-choice__words">
              <span className="setup-choice__title">Recovery kit</span>
              <span className="setup-choice__hint">
                Kit {kit?.number ?? 1}. Your backups are kept on{" "}
                {state.place?.replaceAll("-", "\u2011")}. A restore needs both.
              </span>
            </span>
          </div>
          <div className="setup-kit__copies">
            {file === undefined ? (
              <Button disabled={fetching} onClick={() => void fetch()} size="lg" type="button">
                <Icon name="download" size={18} />
                Download
              </Button>
            ) : (
              <>
                <a className={LINK} download={`recovery-kit-${kit?.number}.pdf`} href={file}>
                  <Icon name="download" size={18} />
                  Download
                </a>
                <a className={LINK} href={file} rel="noreferrer" target="_blank">
                  <Icon name="print" size={18} />
                  Print
                </a>
              </>
            )}
          </div>
          {kit !== undefined && kit.byHand.length > 0 && <p>{writeByHand(kit.byHand)}</p>}
        </div>
        <Refused refusal={fetching || file ? undefined : { ok: false, problem: "server" }} />
        <Field
          error={
            tried && last.length !== 4
              ? KIT_PROBLEM.short
              : refused?.problem === "kit" || (tried && !isKitGroup(last, 7))
                ? KIT_PROBLEM.last
                : undefined
          }
          label="Last four characters on your copy"
        >
          {(control) => (
            <TextInput
              {...control}
              autoCapitalize="characters"
              autoComplete="off"
              autoCorrect="off"
              className="setup-code setup-kit__last"
              maxLength={4}
              onChange={({ target }) => {
                setLast(readKitGroup(target.value));
                setTried(false);
                forget();
              }}
              spellCheck={false}
              value={last}
            />
          )}
        </Field>
        <Refused refusal={refused?.problem === "kit" ? undefined : refused} />
        <Actions>
          <Button disabled={asking || file === undefined} size="lg" type="submit" variant="primary">
            Finish
          </Button>
        </Actions>
      </form>
    </Step>
  );
}

/** The code of a kit that is already kept: the server restarted before it was done with it. */
export function KitCodeScreen(props: KitProps): ReactElement {
  const [typed, setTyped] = useState("");
  const [tried, setTried] = useState(false);
  const { asking, forget, refused, send } = useAsk(props.ask);
  const groups = readKitGroups(typed);
  const wrong = wrongKitGroups(groups);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setTried(true);
    if (wrong.length === 0) {
      void send({ ask: "code", code: groups.join("") });
    }
  }
  return (
    <Step
      current="Recovery kit"
      steps={stepsOf(props.state)}
      title="Enter the code on your recovery kit"
    >
      <p>The server restarted before it was done.</p>
      <form className="setup-form" noValidate onSubmit={submit}>
        <Field
          error={
            refused?.problem === "kit"
              ? KIT_PROBLEM.code
              : tried && wrong.length > 0
                ? KIT_PROBLEM.groups(wrong)
                : undefined
          }
          label="Code"
        >
          {(control) => (
            <TextInput
              {...control}
              autoCapitalize="characters"
              autoComplete="off"
              autoCorrect="off"
              className="setup-code setup-kit__code"
              onChange={({ target }) => {
                setTyped(target.value.toUpperCase());
                setTried(false);
                forget();
              }}
              spellCheck={false}
              value={typed}
            />
          )}
        </Field>
        <Refused refusal={refused?.problem === "kit" ? undefined : refused} />
        <Actions>
          <Button disabled={asking} size="lg" type="submit" variant="primary">
            Continue
          </Button>
        </Actions>
      </form>
    </Step>
  );
}
