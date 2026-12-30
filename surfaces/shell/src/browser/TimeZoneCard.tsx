import { designToken } from "@ekklesia/design-tokens";
import { Badge, Button, Dialog, InlineNotice, TextInput } from "@ekklesia/ui";
import { type ReactElement, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import {
  INSTALLATION_SETTINGS_PATHS,
  readTimeZoneSettings,
  saveTimeZone,
  type TimeZoneSettings,
} from "../installation-protocol.js";
import { useAutosavedField } from "./autosave-field.js";
import { type ActionFailure, type FailureCopy, failureOf } from "./identity-settings.js";
import { SaveStatus } from "./settings-layout.js";
import { ShellIcon } from "./shell-icons.js";
import {
  describeTimeZone,
  deviceTimeZone,
  matchingTimeZones,
  type TimeZoneChoice,
  timeZoneChoices,
} from "./time-zones.js";

type TimeZoneState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly view: TimeZoneSettings }
  /** Not this person's to see: the page shows no card. */
  | { readonly kind: "denied" }
  | { readonly kind: "failed" };

type Outcome = { readonly uncertain: boolean; readonly copy: FailureCopy };

/** One time zone in the dialog: the place, what its time is called, and what a clock there says,
 * which is how a person checks that it is the right one. */
function TimeZoneRow(props: {
  readonly choice: TimeZoneChoice;
  readonly chosen: boolean;
  readonly device: boolean;
  readonly onChoose: () => void;
}): ReactElement {
  const { choice } = props;
  return (
    <li>
      <button
        aria-current={props.chosen ? "true" : undefined}
        className="ek-shell-time-zones__choice ek-focusable"
        data-testid="time-zone-choice"
        data-value={choice.id}
        onClick={props.onChoose}
        type="button"
      >
        <span className="ek-shell-time-zones__place">
          {choice.place}
          {props.device ? <Badge tone="info">This device</Badge> : undefined}
        </span>
        <span className="ek-shell-time-zones__name">{choice.name}</span>
        <span className="ek-shell-time-zones__time">{choice.time}</span>
      </button>
    </li>
  );
}

/** Finding a time zone: a search field over every place, with this device's first until something is
 * typed. Pressing one chooses it and closes. */
export function TimeZoneDialog(props: {
  readonly value: string | null;
  readonly now: Date;
  readonly onChoose: (id: string) => void;
  readonly onDismiss: () => void;
}): ReactElement {
  const [typed, setTyped] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const { now, value } = props;
  const device = useMemo(deviceTimeZone, []);
  const choices = useMemo(() => {
    const all = timeZoneChoices([value, device], now);
    return [
      ...all.filter((choice) => choice.id === device),
      ...all.filter((choice) => choice.id !== device),
    ];
  }, [device, now, value]);
  const shown = matchingTimeZones(choices, typed);
  return (
    <Dialog
      actions={
        <Button data-testid="time-zone-cancel" onClick={props.onDismiss}>
          Cancel
        </Button>
      }
      className="ek-shell-time-zones"
      data-testid="time-zone-dialog"
      initialFocusRef={search}
      onDismiss={props.onDismiss}
      open
      title="Time zone"
    >
      <TextInput
        aria-label="Search"
        autoComplete="off"
        data-testid="time-zone-search"
        onChange={(event) => setTyped(event.target.value)}
        placeholder="City or time zone"
        ref={search}
        type="search"
        value={typed}
      />
      {shown.length === 0 ? (
        <p className="ek-shell-time-zones__none" data-testid="time-zone-none" role="status">
          No match. Try a larger city nearby.
        </p>
      ) : (
        <ul className="ek-shell-time-zones__list" data-testid="time-zone-list">
          {shown.map((choice) => (
            <TimeZoneRow
              choice={choice}
              chosen={choice.id === value}
              device={choice.id === device}
              key={choice.id}
              onChoose={() => props.onChoose(choice.id)}
            />
          ))}
        </ul>
      )}
    </Dialog>
  );
}

/**
 * The church's time zone on Settings → System (ADR 0142): what it is, and a button to choose it. It is
 * the one thing on that page that can be changed, and the platform owner's alone, like the rest.
 *
 * Nothing is chosen for the owner. Until they do, the card says it isn't set, and choosing starts
 * with this device's own time zone at the top of the list, marked as that. A choice saves for every
 * module at once, with no Save button, then Saved with Undo (`useAutosavedField`): Undo can put back
 * "not set". Every read and save is also handed to the shell (`onTimeZone`), so a module opened next
 * is given the time zone as it is now; a change whose outcome isn't known is read again even once the
 * page is gone.
 */
export function TimeZoneCard(props: {
  readonly config: EkklesiaHostConfig;
  readonly onTimeZone?: ((timeZone: string | null) => void) | undefined;
  /** For tests: the clock the times in the list are read from. */
  readonly now?: (() => Date) | undefined;
}): ReactElement | null {
  const { config, onTimeZone } = props;
  const headingId = useId();
  const [state, setState] = useState<TimeZoneState>({ kind: "loading" });
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  /** When the dialog was opened, so its times are read once. */
  const [choosing, setChoosing] = useState<Date | undefined>(undefined);
  const generation = useRef(0);
  const change = useRef<HTMLButtonElement>(null);

  const read = useCallback(async (): Promise<void> => {
    const mine = ++generation.current;
    setState({ kind: "loading" });
    try {
      const view = await readTimeZoneSettings(config);
      if (mine === generation.current) {
        onTimeZone?.(view.timeZone);
        setState({ kind: "ready", view });
      }
    } catch (error) {
      if (mine === generation.current) {
        setState({ kind: failureOf(error).status === 403 ? "denied" : "failed" });
      }
    }
  }, [config, onTimeZone]);

  useEffect(() => {
    void read();
  }, [read]);

  const field = useAutosavedField<string | null, TimeZoneSettings>({
    action: "time-zone",
    adopt: (view) => {
      onTimeZone?.(view.timeZone);
      setState({ kind: "ready", view });
    },
    field: (view) => ({ revision: view.revision, value: view.timeZone }),
    notify: (failure: ActionFailure) => setOutcome({ copy: failure, uncertain: failure.uncertain }),
    read: () => readTimeZoneSettings(config),
    recover: () => void read(),
    refusal: (failure) =>
      failure.code === "INSTALLATION_TIME_ZONE_INVALID"
        ? "The server doesn't know this place yet. Choose another with the same time."
        : undefined,
    request: `PUT ${INSTALLATION_SETTINGS_PATHS.timeZone}`,
    save: (revision, timeZone) => saveTimeZone(config, revision, timeZone),
    view: state.kind === "ready" ? state.view : undefined,
  });

  if (state.kind === "denied") {
    return null;
  }

  const choose = (timeZone: string | null): void => {
    setOutcome(undefined);
    setChoosing(undefined);
    field.choose(timeZone);
    // Undo and Retry go away once pressed, so focus goes to the button that stays.
    change.current?.focus();
  };
  const value = field.value;
  const shown =
    typeof value === "string" ? describeTimeZone(value, props.now?.() ?? new Date()) : undefined;

  return (
    <section
      aria-labelledby={headingId}
      className="ek-shell-summary ek-shell-summary--compact"
      data-testid="system-time-zone"
    >
      <h2 className="ek-shell-summary__heading" id={headingId}>
        <ShellIcon name="systemTimeZone" />
        Time zone
      </h2>
      <div style={{ alignContent: "start", display: "grid", gap: designToken("spacing.2xs") }}>
        <p className="ek-shell-summary__status" data-testid="system-time-zone-status">
          {state.kind === "loading" ? (
            "Loading…"
          ) : state.kind === "failed" ? (
            "Couldn't be loaded"
          ) : shown === undefined ? (
            <Badge tone="neutral">Not set</Badge>
          ) : (
            shown.name || shown.place
          )}
        </p>
        {shown === undefined || shown.name === "" ? undefined : (
          <p className="ek-shell-summary__detail" data-testid="system-time-zone-detail">
            {shown.place}
          </p>
        )}
        {outcome === undefined ? undefined : (
          <InlineNotice title={outcome.copy.title} tone={outcome.uncertain ? "warning" : "danger"}>
            <span data-testid="system-time-zone-outcome">{outcome.copy.text}</span>
          </InlineNotice>
        )}
        {field.status.kind === "refused" ? (
          <p className="ek-field__error" data-testid="system-time-zone-refused" role="alert">
            {field.status.reason}
          </p>
        ) : undefined}
        <SaveStatus
          onRetry={() => {
            field.retry();
            change.current?.focus();
          }}
          onUndo={choose}
          status={field.status}
          testId="system-time-zone"
        />
      </div>
      <div>
        {state.kind === "failed" ? (
          <Button data-testid="system-time-zone-read" onClick={() => void read()} size="sm">
            Retry
          </Button>
        ) : (
          <Button
            data-testid="system-time-zone-change"
            disabled={state.kind !== "ready"}
            onClick={() => setChoosing(props.now?.() ?? new Date())}
            ref={change}
            size="sm"
          >
            {shown === undefined ? "Choose" : "Change"}
          </Button>
        )}
      </div>
      {choosing === undefined ? undefined : (
        <TimeZoneDialog
          now={choosing}
          onChoose={choose}
          onDismiss={() => setChoosing(undefined)}
          value={value ?? null}
        />
      )}
    </section>
  );
}
