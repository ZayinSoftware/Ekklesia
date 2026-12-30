import { Button, ErrorState, InlineNotice, LoadingState } from "@ekklesia/ui";
import { type ReactElement, useEffect, useId, useRef, useState } from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import {
  INSTALLATION_SETTINGS_PATHS,
  readInstallationSettings,
  SIDEBAR_CHOICES,
  type SidebarChoice,
  saveInstallationSidebar,
} from "../installation-protocol.js";
import { useAutosavedField } from "./autosave-field.js";
import { SIDEBAR_CHOICE_LABEL } from "./branding.js";
import { PillChoiceGroup } from "./choice-group.js";
import { type FailureCopy, type SharedIdentity, useIdentitySettings } from "./identity-settings.js";
import { SaveStatus } from "./settings-layout.js";
import { SidebarPreview, type SidebarPreviewModule, sidebarChoiceNote } from "./sidebar-preview.js";

/**
 * What the top of the sidebar shows, at the top of Settings → Navigation (ADR 0134): the church's
 * name only (the default), its logo only, both, or nothing at all (ADR 0102 §9, DESIGN.md §4.2).
 *
 * One picture of the sidebar, drawn by the sidebar's own parts with this church's name and logo,
 * shows the choice picked; the choices sit beside it as pills, or beneath it where the page is
 * narrow. Picking one saves it for everyone at once, with no Save button, and shows Saving, then
 * Saved with Undo, beneath the choices (`useAutosavedField`, issue #296). Where the choice picked
 * can't show what it names yet, such as a logo before there is one, one short line beneath the
 * choices says what is missing, and the picture shows what the sidebar really shows instead.
 *
 * The setting is the platform owner's (ADR 0102 §9), where the rest of the page is for whoever
 * organizes the navigation (ADR 0067): the page shows this section only to someone Settings also
 * offers Branding to. It reads and saves the same settings as Branding, through the same rules
 * (`useIdentitySettings`): a change names the revision it was made from, only the server's own
 * refusal says nothing changed, and an outcome that isn't known hides the choice until the settings
 * are read again.
 */

/** What the section last told the owner about a pick that failed. */
type Outcome =
  | { readonly kind: "failed"; readonly copy: FailureCopy }
  | { readonly kind: "uncertain"; readonly copy: FailureCopy };

export function SidebarChoiceSection(props: {
  readonly config: EkklesiaHostConfig;
  readonly identity: SharedIdentity;
  /** The installation's modules, in the sidebar's order, for the picture. */
  readonly modules: readonly SidebarPreviewModule[];
}): ReactElement | null {
  const { config } = props;
  const { adopt, recover, retry, state } = useIdentitySettings(config, props.identity);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const choices = useRef<HTMLDivElement>(null);
  const focusOutcome = useRef(false);
  const noteId = useId();

  // The choice may be gone with a failure whose outcome isn't known, so focus goes to what happened.
  useEffect(() => {
    if (outcome !== undefined && focusOutcome.current) {
      focusOutcome.current = false;
      outcomeRef.current?.focus({ preventScroll: true });
    }
  }, [outcome]);

  const view = state.kind === "ready" ? state.view : undefined;

  const sidebar = useAutosavedField<SidebarChoice>({
    action: "sidebar",
    adopt,
    field: (settings) => ({ revision: settings.sidebarRevision, value: settings.sidebar }),
    notify: (failure) => {
      focusOutcome.current = true;
      setOutcome(
        failure.uncertain
          ? { copy: failure, kind: "uncertain" }
          : { copy: failure, kind: "failed" },
      );
    },
    read: () => readInstallationSettings(config),
    recover,
    request: `PUT ${INSTALLATION_SETTINGS_PATHS.sidebar}`,
    save: (revision, choice) => saveInstallationSidebar(config, revision, choice),
    view,
  });

  // Undo and Retry go away once pressed: focus moves to the choice they save.
  const focusChoice = (choice: SidebarChoice): void => {
    choices.current?.querySelector<HTMLInputElement>(`input[value="${choice}"]`)?.focus();
  };
  const choose = (choice: SidebarChoice): void => {
    setOutcome(undefined);
    sidebar.choose(choice);
  };

  // Not the owner's to read after all (signed out, or no longer the owner): the page shows the rest.
  if (state.kind === "denied") {
    return null;
  }

  const value = sidebar.value ?? view?.sidebar;
  const presentation =
    view === undefined || value === undefined
      ? undefined
      : { logo: view.logo, name: view.name, sidebar: value };
  const note =
    presentation === undefined ? undefined : sidebarChoiceNote(presentation, presentation.sidebar);

  return (
    <section
      aria-label="Sidebar"
      className="ek-shell-sidebar-choice"
      data-testid="sidebar-choice-section"
    >
      {outcome === undefined ? undefined : (
        <div data-testid="sidebar-choice-outcome" ref={outcomeRef} tabIndex={-1}>
          <InlineNotice
            title={outcome.copy.title}
            tone={outcome.kind === "uncertain" ? "warning" : "danger"}
          >
            <span
              data-testid={
                outcome.kind === "uncertain" ? "sidebar-choice-uncertain" : "sidebar-choice-failure"
              }
            >
              {outcome.copy.text}
            </span>
          </InlineNotice>
        </div>
      )}
      {state.kind === "loading" ? <LoadingState label="Loading the sidebar…" /> : undefined}
      {state.kind === "failed" ? (
        <ErrorState
          actions={
            <Button data-testid="sidebar-choice-retry-read" onClick={retry}>
              Retry
            </Button>
          }
          description="Try again in a moment."
          title="The sidebar choice could not be loaded"
        />
      ) : undefined}
      {presentation === undefined || value === undefined ? undefined : (
        <div className="ek-shell-sidebar-stage">
          <span aria-hidden="true" className="ek-shell-sidebar-stage__backdrop" />
          <span
            aria-hidden="true"
            className="ek-shell-sidebar-stage__picture"
            data-testid="sidebar-choice-preview"
          >
            <SidebarPreview
              choice={presentation.sidebar}
              modules={props.modules}
              presentation={presentation}
            />
          </span>
          <div className="ek-shell-sidebar-stage__choices" ref={choices}>
            <PillChoiceGroup
              {...(note === undefined ? {} : { describedBy: noteId })}
              legend="What the sidebar shows"
              name="sidebar-choice"
              onChange={choose}
              options={SIDEBAR_CHOICES.map((choice) => ({
                label: SIDEBAR_CHOICE_LABEL[choice],
                value: choice,
              }))}
              testId="sidebar-choice"
              value={value}
            />
            {note === undefined ? undefined : (
              <p
                className="ek-shell-sidebar-stage__note"
                data-testid="sidebar-choice-note"
                id={noteId}
              >
                {note}
              </p>
            )}
            <SaveStatus
              onRetry={() => {
                sidebar.retry();
                focusChoice(value);
              }}
              onUndo={(previous) => {
                choose(previous);
                focusChoice(previous);
              }}
              status={sidebar.status}
              testId="sidebar-choice"
            />
          </div>
        </div>
      )}
    </section>
  );
}
