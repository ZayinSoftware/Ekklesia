import {
  Button,
  EmptyState,
  ErrorState,
  Field,
  InlineNotice,
  LoadingState,
  PageHeader,
  type PageHeaderBack,
  Panel,
  TextInput,
} from "@ekklesia/ui";
import { type FormEvent, type ReactElement, useEffect, useRef, useState } from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import { type InstallationSettings, saveInstallationName } from "../installation-protocol.js";
import {
  type ActionFailure,
  actionFailure,
  type FailureCopy,
  failureOf,
  type SharedIdentity,
  useIdentitySettings,
} from "./identity-settings.js";
import { SETTINGS_SECTION_COPY } from "./settings-catalog.js";

/**
 * Settings → General (ADR 0102 §9, slice S4c): the church's name. The platform owner's alone:
 * Settings lists it for nobody else, and every route behind it refuses anyone else.
 *
 * The name shows when people sign in, at the top of the sidebar (as Branding chooses), in the browser
 * tab, on a display being set up, and in emails. Without one, every screen uses neutral wording, and
 * the product's own name never takes its place (ADR 0046). A save names the revision the page read,
 * so two people can't overwrite each other unseen, and the tab that saved it shows it at once.
 */

/** Core keeps names to 120 characters (`INSTALLATION_NAME_MAX_CODE_POINTS`). */
const NAME_MAX_CHARACTERS = 120;

/** Why the server refused a name, in words. The server sends the code; the shell owns the words. */
const NAME_REFUSAL: Readonly<Record<string, string>> = Object.freeze({
  INSTALLATION_NAME_EMPTY: "Enter a name, or leave the field empty to show no name.",
  INSTALLATION_NAME_INVALID_CHARACTER:
    "The name contains a character that can't be shown, such as a line break or a hidden text-direction control.",
  INSTALLATION_NAME_TOO_LONG: `The name can be at most ${NAME_MAX_CHARACTERS} characters.`,
});

export interface GeneralSettingsPageProps {
  readonly config: EkklesiaHostConfig;
  readonly back: PageHeaderBack;
  /** The shell's identity: every settings the page reads or saves goes to it, so it shows the newer
   * name at once, and it reads the settings after a save whose outcome isn't known, even once the
   * owner has left this page. */
  readonly identity: SharedIdentity;
}

/** What the page last told the owner, after an action of theirs. A saved name is shown only while the
 * page still shows the revision it was saved at. */
type Outcome =
  | { readonly kind: "saved"; readonly revision: number; readonly cleared: boolean }
  | { readonly kind: "failed"; readonly copy: FailureCopy }
  | { readonly kind: "uncertain"; readonly copy: FailureCopy };

/** The name as the server will store it: trimmed, or `null` for none. */
function intended(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * The name's form. Mounted afresh for each revision of the name it shows (its `key`), so a save or
 * someone else's change replaces what it holds.
 */
function NameForm(props: {
  readonly config: EkklesiaHostConfig;
  readonly view: InstallationSettings;
  readonly onSaved: (view: InstallationSettings) => void;
  readonly onFailed: (failure: ActionFailure) => void;
  readonly onStart: () => void;
}): ReactElement {
  const { view } = props;
  const [value, setValue] = useState(view.name ?? "");
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const next = intended(value);
  const unchanged = next === view.name;

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy || unchanged) {
      return;
    }
    if (next !== null && [...next].length > NAME_MAX_CHARACTERS) {
      setError(NAME_REFUSAL.INSTALLATION_NAME_TOO_LONG);
      return;
    }
    setError(undefined);
    setBusy(true);
    props.onStart();
    try {
      const saved = await saveInstallationName(props.config, view.nameRevision, next);
      // A save the server found already made keeps its revision, and so this form.
      if (mounted.current) {
        setBusy(false);
      }
      props.onSaved(saved);
    } catch (caught) {
      if (mounted.current) {
        setBusy(false);
      }
      const failure = failureOf(caught);
      const refusal =
        failure.status === 400 && failure.code === "INSTALLATION_NAME_INVALID"
          ? (NAME_REFUSAL[failure.refusal ?? ""] ??
            NAME_REFUSAL.INSTALLATION_NAME_INVALID_CHARACTER)
          : undefined;
      if (refusal !== undefined) {
        setError(refusal);
        return;
      }
      props.onFailed(actionFailure(failure, "name"));
    }
  };

  return (
    <form
      className="ek-shell-identity-form"
      data-testid="general-name-form"
      noValidate
      onSubmit={submit}
    >
      <Field
        error={error}
        hint="Shown when people sign in, in the sidebar and the browser tab, on a display being set up, and in emails. Leave it empty to show no name."
        label="Church name"
      >
        {(control) => (
          <TextInput
            {...control}
            autoComplete="organization"
            data-testid="general-name"
            disabled={busy}
            onChange={(event) => {
              setValue(event.target.value);
              setError(undefined);
            }}
            value={value}
          />
        )}
      </Field>
      <div className="ek-shell-identity-actions">
        <Button
          data-testid="general-name-save"
          disabled={busy || unchanged}
          type="submit"
          variant="primary"
        >
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}

export function GeneralSettingsPage(props: GeneralSettingsPageProps): ReactElement {
  const { config } = props;
  const { adopt, recover, retry, state } = useIdentitySettings(config, props.identity);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const focusOutcome = useRef(false);

  // The control that started an action may be gone with it, so focus lands on what happened.
  useEffect(() => {
    if (outcome !== undefined && focusOutcome.current) {
      focusOutcome.current = false;
      outcomeRef.current?.focus({ preventScroll: true });
    }
  }, [outcome]);
  const show = (next: Outcome): void => {
    focusOutcome.current = true;
    setOutcome(next);
  };

  // Also called once the page is gone, for a save answered after the owner left: nothing shows
  // here then, but an outcome that isn't known is still read for, by the shell.
  const failed = (copy: ActionFailure): void => {
    show(copy.uncertain ? { copy, kind: "uncertain" } : { copy, kind: "failed" });
    recover(copy);
  };

  const view = state.kind === "ready" ? state.view : undefined;
  const shown =
    outcome?.kind === "saved" && view?.nameRevision !== outcome.revision ? undefined : outcome;

  return (
    <div className="ek-shell-identity-page" data-testid="settings-section-general">
      <PageHeader
        back={props.back}
        description={SETTINGS_SECTION_COPY.general.description}
        title={SETTINGS_SECTION_COPY.general.label}
      />

      {shown === undefined ? undefined : (
        <div data-testid="general-outcome" ref={outcomeRef} tabIndex={-1}>
          {shown.kind === "saved" ? (
            shown.cleared ? (
              <InlineNotice title="Name removed" tone="info">
                <span data-testid="general-name-cleared">
                  Screens use neutral wording, such as “Sign in”, until a name is set again.
                </span>
              </InlineNotice>
            ) : (
              <InlineNotice title="Name saved" tone="success">
                <span data-testid="general-name-saved">
                  It shows here now. Other open tabs and displays show it when they next load.
                </span>
              </InlineNotice>
            )
          ) : shown.kind === "uncertain" ? (
            <InlineNotice title={shown.copy.title} tone="warning">
              <span data-testid="general-action-uncertain">{shown.copy.text}</span>
            </InlineNotice>
          ) : (
            <InlineNotice title={shown.copy.title} tone="danger">
              <span data-testid="general-action-failure">{shown.copy.text}</span>
            </InlineNotice>
          )}
        </div>
      )}

      {state.kind === "loading" ? <LoadingState label="Loading the church's name…" /> : undefined}
      {state.kind === "denied" ? (
        <EmptyState
          description="If the church's name needs to change, ask whoever owns this installation."
          title="These settings aren't available to you"
        />
      ) : undefined}
      {state.kind === "failed" ? (
        <ErrorState
          actions={
            <Button data-testid="general-retry" onClick={retry}>
              Retry
            </Button>
          }
          description="Try again in a moment."
          title="The church's name could not be loaded"
        />
      ) : undefined}

      {view === undefined ? undefined : (
        <Panel title="Name">
          <NameForm
            config={config}
            key={view.nameRevision}
            onFailed={failed}
            onSaved={(next) => {
              adopt(next);
              show({ cleared: next.name === null, kind: "saved", revision: next.nameRevision });
            }}
            onStart={() => setOutcome(undefined)}
            view={view}
          />
        </Panel>
      )}
    </div>
  );
}
