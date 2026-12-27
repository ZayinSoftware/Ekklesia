import type { OlderBackup, SetupState } from "@ekklesia/setup-link";
import { Button } from "@ekklesia/ui";
import { type ReactElement, useEffect, useState } from "react";
import { type Ask, Refused, useAsk } from "./asking.js";
import { PROBLEM, whichServer } from "./copy.js";
import { Icon } from "./icons.js";
import { Actions, Choices, Panel, Problem, Step } from "./layout.js";
import { NewAddress, OtherAddress } from "./NewAddress.js";
import { restoreSteps } from "./steps.js";
import { When, when } from "./when.js";

interface RestoreProps {
  readonly ask: Ask;
  readonly state: SetupState;
}

const nameOf = (address = ""): string => address.replace("https://", "");
/** The one it had, also when it gets another. */
const nameIn = (state: SetupState): string => nameOf(state.was ?? state.address);

/**
 * The old server still answers. Two of them must never be the same church's at once (ADR 0136): it is
 * moved from, so nothing is lost, or it stops by itself once this one takes over. One that can't know
 * about this one has to be turned off.
 */
function OldServerScreen(props: RestoreProps & { readonly go: () => void }): ReactElement {
  const { state } = props;
  const { asking, refused, send } = useAsk(props.ask);
  const [anyway, setAnyway] = useState(false);
  const [checked, setChecked] = useState(false);
  const stops = state.old === "stops";
  const which = whichServer(state);
  if (anyway && stops) {
    return (
      <Step current="Backup" steps={restoreSteps(state)} title="Restore anyway?">
        <p>
          The {which} server will stop. Anything added since{" "}
          <strong>{when(state.backup ?? "")}</strong> will be lost.
        </p>
        <Refused refusal={refused} />
        <Actions>
          <Button
            disabled={asking}
            onClick={() =>
              void send({ ask: "anyway" }).then((answer) => {
                if (answer?.ok) {
                  props.go();
                }
              })
            }
            size="lg"
            variant="danger"
          >
            Stop it and restore
          </Button>
          <Button disabled={asking} onClick={() => setAnyway(false)} size="lg" variant="quiet">
            Back
          </Button>
        </Actions>
      </Step>
    );
  }
  return (
    <Step
      current="Backup"
      steps={restoreSteps(state)}
      title={`The ${which} server is still running`}
    >
      {stops ? (
        <p>
          Choose <strong>Move to a new server</strong> there, so nothing is lost.
        </p>
      ) : (
        <p>Turn it off first, so nothing is lost.</p>
      )}
      <Panel icon="server" title={nameIn(state)} />
      {asking && (
        <p aria-live="polite" className="setup-waiting">
          <Icon name="busy" />
          Checking
        </p>
      )}
      {checked && stops && !asking && <p>If you just turned it off, wait three minutes.</p>}
      <Refused refusal={refused} />
      <Actions>
        <Button
          disabled={asking}
          onClick={() => void send({ ask: "old" }).then(() => setChecked(true))}
          size="lg"
          variant="primary"
        >
          Check again
        </Button>
        {stops && (
          <Button disabled={asking} onClick={() => setAnyway(true)} size="lg" variant="quiet">
            Restore anyway
          </Button>
        )}
      </Actions>
    </Step>
  );
}

/**
 * Nothing is heard of the old server. That it is off, only a person can see (ADR 0136 §8): before a backup
 * is brought back, and again when it was to stop by itself and fell silent instead.
 */
export function SilentServerScreen({ ask, state }: RestoreProps): ReactElement {
  const { asking, refused, send } = useAsk(ask);
  return (
    <Step
      current={state.stage === "found" ? "Backup" : "Restoring"}
      steps={restoreSteps(state)}
      title={`Is the ${whichServer(state)} server switched off?`}
    >
      {state.heard === undefined ? (
        <p>It doesn't answer, but it may still be running.</p>
      ) : (
        <p>
          No sign of it since <strong>{when(state.heard)}</strong>, but it may still be running.
        </p>
      )}
      <p>Switch it off and leave it off, so nothing is lost.</p>
      <Panel icon="server" title={nameIn(state)} />
      <Refused refusal={refused} />
      <Actions>
        <Button
          disabled={asking}
          onClick={() => void send({ ask: "switched-off" })}
          size="lg"
          variant="primary"
        >
          It's switched off
        </Button>
      </Actions>
    </Step>
  );
}

/** What the kit opened: from when it is, and whose. */
export function FoundScreen(
  props: RestoreProps & {
    /** What else is asked before it is brought back, when there is anything. */
    readonly next: (() => void) | undefined;
    readonly older: () => void;
    /** To another web address than the one it had. */
    readonly other: () => void;
    readonly restart: () => void;
  },
): ReactElement {
  const { next, state } = props;
  const { asking, refused, send } = useAsk(props.ask);
  // One that was opened in a way this page doesn't know gets an address it does know.
  const byHand = state.reach === undefined;
  const go = byHand ? props.other : (next ?? (() => void send({ ask: "restore" })));
  if (state.old === "running" || state.old === "stops") {
    return <OldServerScreen ask={props.ask} go={go} state={state} />;
  }
  if (state.old === "silent") {
    return <SilentServerScreen ask={props.ask} state={state} />;
  }
  return (
    <Step current="Backup" steps={restoreSteps(state)} title="Found your backup">
      <Panel hint={nameIn(state)} icon="backup" title={When(state.backup ?? "")}>
        <Button disabled={asking} onClick={props.older} variant="quiet">
          Older
        </Button>
      </Panel>
      <span className="setup-good">
        <Icon name="done" size={18} />
        The {whichServer(state)} server {state.old === "agreed" ? "will stop" : "is off"}
      </span>
      {state.newer !== undefined && (
        <Problem
          advice={`They are ${state.newer === "-" ? "in another place" : `on ${state.newer.replace("//", "")}`}, and open with a newer kit. To use this one, keep the ${whichServer(state)} server off for good.`}
          title="There are newer backups"
        />
      )}
      {byHand && (
        <Problem
          advice="Choose a new one here. To keep it, restore this backup the way it was set up."
          title="Its web address was set up by hand"
        />
      )}
      {state.was !== undefined && (
        <>
          <Panel icon="anywhere" title={nameOf(state.address)}>
            <Button
              disabled={asking}
              onClick={() => void send({ ask: "same-address" })}
              variant="quiet"
            >
              Undo
            </Button>
          </Panel>
          <NewAddress address={nameOf(state.address)} was={nameIn(state)} />
        </>
      )}
      <Refused refusal={refused} />
      <Actions>
        <Button disabled={asking} onClick={go} size="lg" variant="primary">
          {byHand ? "Choose an address" : next ? "Continue" : "Restore"}
        </Button>
        {!byHand && next === undefined && <OtherAddress disabled={asking} open={props.other} />}
        {state.newer !== undefined && (
          <Button disabled={asking} onClick={props.restart} size="lg" variant="quiet">
            Use another kit
          </Button>
        )}
      </Actions>
    </Step>
  );
}

/** Another backup than the newest: from before something went wrong, say. */
export function OlderScreen(
  props: RestoreProps & { readonly back: () => void; readonly taken: () => void },
): ReactElement {
  const { ask, state } = props;
  const found = state.stage === "found";
  const [backups, setBackups] = useState<readonly OlderBackup[]>();
  const [chosen, choose] = useState<string>();
  const { asking, refused, send } = useAsk(ask);
  useEffect(() => {
    void send({ ask: "older" }).then((answer) => setBackups((answer?.ok && answer.older) || []));
  }, [send]);
  const now = found ? backups?.find(({ at }) => at === state.backup)?.run : undefined;
  const run = chosen ?? now;
  const at = backups?.find((backup) => backup.run === run)?.at;

  async function go(): Promise<void> {
    if (run === undefined || run === now) {
      props.back();
    } else if ((await send({ ask: "run", run }))?.ok) {
      props.taken();
    }
  }
  return (
    <Step current="Backup" steps={restoreSteps(state)} title="Choose a backup">
      {backups === undefined ? (
        <p className="setup-waiting">
          <Icon name="busy" />
          Looking for others
        </p>
      ) : (
        <Choices
          choices={backups.map((backup, index) => ({
            icon: "backup",
            title: When(backup.at),
            value: backup.run,
            ...(index === 0 ? { hint: "Newest" } : {}),
          }))}
          choose={choose}
          label="Backups"
          value={run}
        />
      )}
      {at !== undefined && at !== backups?.[0]?.at && (
        <p>Anything added after {when(at)} won't be there.</p>
      )}
      <Refused refusal={refused} />
      <Actions>
        <Button
          disabled={asking || (found ? backups === undefined : run === undefined)}
          onClick={() => void go()}
          size="lg"
          variant="primary"
        >
          Continue
        </Button>
      </Actions>
    </Step>
  );
}

/** Why there is no backup to bring back yet, and what can be done about that. */
export function NotFoundScreen(
  props: RestoreProps & { readonly older: () => void; readonly restart: () => void },
): ReactElement {
  const { state } = props;
  const { asking, refused, send } = useAsk(props.ask);
  const { problem = "server" } = state;
  const { action = "Try again", advice, title } = PROBLEM[problem] ?? PROBLEM.server;
  // One was found, and it is not one for here. Looking at it again would find the same.
  const others = state.backup !== undefined && problem !== "server";
  return (
    <Step current="Backup" steps={restoreSteps()} title="Looking for your backup">
      <Problem advice={advice} details={state.details} title={title} />
      <Refused refusal={refused} />
      <Actions>
        <Button
          disabled={asking}
          onClick={() => (others ? props.older() : void send({ ask: "again" }))}
          size="lg"
          variant="primary"
        >
          {others ? "Choose another" : action}
        </Button>
        <Button disabled={asking} onClick={props.restart} size="lg" variant="quiet">
          Use another kit
        </Button>
      </Actions>
    </Step>
  );
}
