import {
  Button,
  ConfirmationDialog,
  EmptyState,
  ErrorState,
  InlineNotice,
  LoadingState,
  PageHeader,
  type PageHeaderBack,
  Panel,
} from "@ekklesia/ui";
import { type ChangeEvent, type ReactElement, useEffect, useId, useRef, useState } from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import {
  INSTALLATION_LOGO_MAX_BYTES,
  type InstallationLogoMediaType,
  type InstallationSettings,
  removeInstallationLogo,
  type SidebarChoice,
  saveInstallationSidebar,
  uploadInstallationLogo,
} from "../installation-protocol.js";
import { type AutosaveStatus, useAutosavedField } from "./autosave-field.js";
import { SIDEBAR_CHOICE_LABEL } from "./branding.js";
import { ChoiceGroup, type ChoiceOption } from "./choice-group.js";
import { DashboardLink } from "./DashboardLink.js";
import type { HostHistory } from "./host-history.js";
import {
  type ActionFailure,
  actionFailure,
  type FailureCopy,
  failureOf,
  type SharedIdentity,
  useIdentitySettings,
} from "./identity-settings.js";
import { SETTINGS_SECTION_COPY, settingsSectionDestination } from "./settings-catalog.js";

/**
 * Settings → Branding (ADR 0102 §9, slice S4c): the church's logo, and what the top of the sidebar
 * shows. The platform owner's alone: Settings lists it for nobody else, and every route behind it
 * refuses anyone else.
 *
 * - **The logo** is one PNG or SVG file of at most 256 KB. The server checks every file, and refuses
 *   an SVG that could run a script, load another file, or animate; the page names why in words. It
 *   is only ever shown as an image, never placed in the page. Removing it asks first.
 * - **The sidebar** shows the name only (the default), the logo only, the name and the logo, or
 *   nothing at all (DESIGN.md §4.2). The choice is the sidebar's alone: sign-in still shows the name
 *   and the logo. It saves for everyone as soon as it is picked, with no Save button, and shows
 *   Saving, then Saved with Undo, beside it (`useAutosavedField`, issue #296).
 *
 * Each change names the revision of its own field that the page read, so two people can't overwrite
 * each other unseen, and the tab that saved it shows it at once.
 */

/** Why the server refused a logo, in words. The server sends the code; the shell owns the words. */
const LOGO_REFUSAL = Object.freeze({
  INSTALLATION_LOGO_INVALID: "This file couldn't be read as a PNG or SVG image.",
  INSTALLATION_LOGO_TOO_COMPLEX:
    "This image is too large or too detailed to use as a logo. Try a smaller image.",
  INSTALLATION_LOGO_TOO_LARGE: "The logo must be a file of at most 256 KB.",
  INSTALLATION_LOGO_UNSAFE:
    "This SVG contains something a logo can't include, such as a script, a link to another file, or animation. Export it as a plain SVG, or use a PNG.",
  INSTALLATION_LOGO_UNSUPPORTED_TYPE: "The logo must be a PNG or SVG image.",
} as const satisfies Readonly<Record<string, string>>);

const SIDEBAR_OPTIONS: readonly ChoiceOption<SidebarChoice>[] = [
  {
    description: "Your church's name at the top of the sidebar.",
    label: SIDEBAR_CHOICE_LABEL.name,
    value: "name",
  },
  {
    description: "Your logo at the top of the sidebar. Until there is a logo, the name shows.",
    label: SIDEBAR_CHOICE_LABEL.logo,
    value: "logo",
  },
  {
    description: "Your logo with the name beside it. On the narrow sidebar, the logo alone.",
    label: SIDEBAR_CHOICE_LABEL.both,
    value: "both",
  },
  {
    description: "Nothing at the top of the sidebar. Sign-in still shows the name and the logo.",
    label: SIDEBAR_CHOICE_LABEL.hidden,
    value: "hidden",
  },
];

export interface BrandingSettingsPageProps {
  readonly config: EkklesiaHostConfig;
  readonly back: PageHeaderBack;
  readonly history: HostHistory;
  /** The shell's identity: every settings the page reads or saves goes to it, so it shows the newer
   * logo and sidebar choice at once, and it reads the settings after a change whose outcome isn't
   * known, even once the owner has left this page. */
  readonly identity: SharedIdentity;
}

type Busy = "upload" | "remove";

/** What the page last told the owner, after an action of theirs. A saved change is shown only while
 * the page still shows the revision it was made at. */
type Outcome =
  | { readonly kind: "logo-saved"; readonly revision: number }
  | { readonly kind: "logo-removed"; readonly revision: number }
  | { readonly kind: "failed"; readonly copy: FailureCopy }
  | { readonly kind: "uncertain"; readonly copy: FailureCopy };

/** The type to send a file as: its own, or, when the browser gives none, its name's extension. The
 * server checks the bytes either way. */
function logoMediaType(file: File): InstallationLogoMediaType | undefined {
  const type = file.type.toLowerCase();
  if (type === "image/png" || type === "image/svg+xml") {
    return type;
  }
  if (type === "") {
    const name = file.name.toLowerCase();
    return name.endsWith(".png")
      ? "image/png"
      : name.endsWith(".svg")
        ? "image/svg+xml"
        : undefined;
  }
  return undefined;
}

/** A refusal the page names on the logo itself: the server's own, about the file. */
function logoRefusal(
  code: string,
  status: number,
  refusal: string | undefined,
): string | undefined {
  if (status === 413 && code === "REQUEST_BODY_TOO_LARGE") {
    return LOGO_REFUSAL.INSTALLATION_LOGO_TOO_LARGE;
  }
  if ((status === 400 || status === 415) && code === "INSTALLATION_LOGO_INVALID") {
    return (
      (LOGO_REFUSAL as Readonly<Record<string, string>>)[refusal ?? ""] ??
      LOGO_REFUSAL.INSTALLATION_LOGO_INVALID
    );
  }
  return undefined;
}

function saved(outcome: Outcome | undefined, view: InstallationSettings | undefined): boolean {
  if (outcome === undefined || view === undefined) {
    return false;
  }
  switch (outcome.kind) {
    case "logo-saved":
    case "logo-removed":
      return view.logoRevision === outcome.revision;
    default:
      return true;
  }
}

/** The sidebar's choice: each pick saves at once, and its state shows beside it. */
function SidebarForm(props: {
  readonly value: SidebarChoice;
  readonly disabled: boolean;
  readonly status: AutosaveStatus<SidebarChoice>;
  readonly onChoose: (choice: SidebarChoice) => void;
  readonly onRetry: () => void;
}): ReactElement {
  const { status } = props;
  const form = useRef<HTMLDivElement>(null);
  // Undo and Retry go away once pressed: focus moves to the choice they save.
  const focusChoice = (choice: SidebarChoice): void => {
    form.current?.querySelector<HTMLInputElement>(`input[value="${choice}"]`)?.focus();
  };
  return (
    <div className="ek-shell-identity-form" ref={form}>
      <ChoiceGroup
        description="What the top of the sidebar shows, for everyone."
        disabled={props.disabled}
        legend="What the sidebar shows"
        legendHidden
        name="branding-sidebar"
        onChange={props.onChoose}
        options={SIDEBAR_OPTIONS}
        testId="branding-sidebar"
        value={props.value}
      />
      {status.kind === "failed" ? (
        <InlineNotice title="Failed to save" tone="danger">
          <span data-testid="branding-sidebar-failed">{status.copy.text}</span>
        </InlineNotice>
      ) : undefined}
      <div className="ek-shell-identity-status" data-testid="branding-sidebar-status">
        <span aria-live="polite" role="status">
          {status.kind === "saving" ? (
            <span data-testid="branding-sidebar-saving">Saving…</span>
          ) : status.kind === "saved" ? (
            <span data-testid="branding-sidebar-saved">Saved</span>
          ) : undefined}
        </span>
        {status.kind === "saved" && status.undo !== undefined ? (
          <Button
            data-testid="branding-sidebar-undo"
            onClick={() => {
              if (status.undo !== undefined) {
                props.onChoose(status.undo);
                focusChoice(status.undo);
              }
            }}
            size="sm"
            variant="quiet"
          >
            Undo
          </Button>
        ) : status.kind === "failed" ? (
          <Button
            data-testid="branding-sidebar-retry"
            onClick={() => {
              props.onRetry();
              focusChoice(props.value);
            }}
            size="sm"
          >
            Retry
          </Button>
        ) : undefined}
      </div>
    </div>
  );
}

export function BrandingSettingsPage(props: BrandingSettingsPageProps): ReactElement {
  const { config } = props;
  const { adopt, recover, retry, state } = useIdentitySettings(config, props.identity);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [busy, setBusy] = useState<Busy | undefined>(undefined);
  const [logoError, setLogoError] = useState<string | undefined>(undefined);
  const [removing, setRemoving] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const fileHintId = useId();
  const outcomeRef = useRef<HTMLDivElement>(null);
  const focusOutcome = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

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

  const view = state.kind === "ready" ? state.view : undefined;

  /** One change at a time: every control waits while one is on its way. */
  const run = async (
    action: Busy,
    change: () => Promise<InstallationSettings>,
    done: (next: InstallationSettings) => Outcome,
    refused: (failure: ReturnType<typeof failureOf>) => boolean = () => false,
  ): Promise<void> => {
    setBusy(action);
    setOutcome(undefined);
    setLogoError(undefined);
    try {
      const next = await change();
      adopt(next);
      if (mounted.current) {
        show(done(next));
      }
    } catch (caught) {
      const failure = failureOf(caught);
      // A refusal of the file is named on the file, while the page shows it.
      if (mounted.current && refused(failure)) {
        return;
      }
      const copy: ActionFailure = actionFailure(
        failure,
        action === "remove" ? "remove-logo" : action,
      );
      if (mounted.current) {
        show(copy.uncertain ? { copy, kind: "uncertain" } : { copy, kind: "failed" });
      }
      // Even once the page is gone: an outcome that isn't known is read for by the shell, and
      // whichever page shows by then waits for that read.
      recover(copy);
    } finally {
      if (mounted.current) {
        setBusy(undefined);
        setRemoving(false);
      }
    }
  };

  const upload = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    // Cleared at once, so choosing the same file again is a new choice.
    event.target.value = "";
    if (file === undefined || view === undefined || busy !== undefined) {
      return;
    }
    const mediaType = logoMediaType(file);
    const problem =
      mediaType === undefined
        ? LOGO_REFUSAL.INSTALLATION_LOGO_UNSUPPORTED_TYPE
        : file.size > INSTALLATION_LOGO_MAX_BYTES
          ? LOGO_REFUSAL.INSTALLATION_LOGO_TOO_LARGE
          : file.size === 0
            ? LOGO_REFUSAL.INSTALLATION_LOGO_INVALID
            : undefined;
    setOutcome(undefined);
    if (problem !== undefined || mediaType === undefined) {
      setLogoError(problem);
      return;
    }
    void run(
      "upload",
      () => uploadInstallationLogo(config, view.logoRevision, file, mediaType),
      (next) => ({ kind: "logo-saved", revision: next.logoRevision }),
      (failure) => {
        const words = logoRefusal(failure.code, failure.status, failure.refusal);
        if (words !== undefined) {
          setLogoError(words);
          return true;
        }
        return false;
      },
    );
  };

  const remove = (): void => {
    if (view === undefined || view.logo === null) {
      return;
    }
    void run(
      "remove",
      () => removeInstallationLogo(config, view.logoRevision),
      (next) => ({ kind: "logo-removed", revision: next.logoRevision }),
    );
  };

  const sidebar = useAutosavedField<SidebarChoice>({
    action: "sidebar",
    adopt,
    field: (settings) => ({ revision: settings.sidebarRevision, value: settings.sidebar }),
    notify: (failure) =>
      show(
        failure.uncertain
          ? { copy: failure, kind: "uncertain" }
          : { copy: failure, kind: "failed" },
      ),
    recover,
    save: (revision, choice) => saveInstallationSidebar(config, revision, choice),
    view,
  });
  const sidebarSaving = sidebar.status.kind === "saving";

  const chooseSidebar = (choice: SidebarChoice): void => {
    setOutcome(undefined);
    setLogoError(undefined);
    sidebar.choose(choice);
  };

  const shown = saved(outcome, view) ? outcome : undefined;

  return (
    <div className="ek-shell-identity-page" data-testid="settings-section-branding">
      <PageHeader
        back={props.back}
        description={SETTINGS_SECTION_COPY.branding.description}
        title={SETTINGS_SECTION_COPY.branding.label}
      />

      {shown === undefined ? undefined : (
        <div data-testid="branding-outcome" ref={outcomeRef} tabIndex={-1}>
          {shown.kind === "logo-saved" ? (
            <InlineNotice title="Logo saved" tone="success">
              <span data-testid="branding-logo-saved">
                It shows here now. Other open tabs and displays show it when they next load.
              </span>
            </InlineNotice>
          ) : shown.kind === "logo-removed" ? (
            <InlineNotice title="Logo removed" tone="info">
              <span data-testid="branding-logo-removed">
                Screens that showed it show the name instead, or nothing when there is no name.
              </span>
            </InlineNotice>
          ) : shown.kind === "uncertain" ? (
            <InlineNotice title={shown.copy.title} tone="warning">
              <span data-testid="branding-action-uncertain">{shown.copy.text}</span>
            </InlineNotice>
          ) : shown.kind === "failed" ? (
            <InlineNotice title={shown.copy.title} tone="danger">
              <span data-testid="branding-action-failure">{shown.copy.text}</span>
            </InlineNotice>
          ) : undefined}
        </div>
      )}

      {state.kind === "loading" ? <LoadingState label="Loading branding…" /> : undefined}
      {state.kind === "denied" ? (
        <EmptyState
          description="If the logo or the sidebar needs to change, ask whoever owns this installation."
          title="These settings aren't available to you"
        />
      ) : undefined}
      {state.kind === "failed" ? (
        <ErrorState
          actions={
            <Button data-testid="branding-retry" onClick={retry}>
              Retry
            </Button>
          }
          description="Try again in a moment."
          title="Branding could not be loaded"
        />
      ) : undefined}

      {view === undefined ? undefined : (
        <>
          <Panel title="Logo">
            <div className="ek-shell-identity-section" data-testid="branding-logo">
              {view.logo === null ? (
                <p data-testid="branding-logo-none">No logo yet.</p>
              ) : (
                <div className="ek-shell-identity-logo">
                  <img
                    alt="Your church's logo"
                    data-testid="branding-logo-preview"
                    decoding="async"
                    src={view.logo.url}
                  />
                </div>
              )}
              <p className="ek-shell-identity-hint" id={fileHintId}>
                A PNG or SVG file of at most 256 KB. An SVG can't contain scripts, links to other
                files, or animation.
              </p>
              {logoError === undefined ? undefined : (
                <InlineNotice title="This file can't be used" tone="danger">
                  <span data-testid="branding-logo-error">{logoError}</span>
                </InlineNotice>
              )}
              <input
                accept="image/png,image/svg+xml,.png,.svg"
                aria-describedby={fileHintId}
                className="ek-shell-visually-hidden"
                data-testid="branding-logo-file"
                disabled={busy !== undefined || sidebarSaving}
                onChange={upload}
                ref={fileInput}
                tabIndex={-1}
                type="file"
              />
              <div className="ek-shell-identity-actions">
                <Button
                  aria-describedby={fileHintId}
                  data-testid="branding-logo-choose"
                  disabled={busy !== undefined || sidebarSaving}
                  onClick={() => fileInput.current?.click()}
                  variant={view.logo === null ? "primary" : "secondary"}
                >
                  {busy === "upload"
                    ? "Uploading…"
                    : view.logo === null
                      ? "Upload a logo"
                      : "Replace logo"}
                </Button>
                {view.logo === null ? undefined : (
                  <Button
                    data-testid="branding-logo-remove"
                    disabled={busy !== undefined || sidebarSaving}
                    onClick={() => setRemoving(true)}
                    variant="danger"
                  >
                    Remove logo
                  </Button>
                )}
              </div>
            </div>
          </Panel>

          <Panel title="Sidebar">
            <div className="ek-shell-identity-section">
              {view.name === null ? (
                <p className="ek-shell-identity-hint" data-testid="branding-no-name">
                  There's no church name yet, so only a logo can show.{" "}
                  <DashboardLink
                    data-testid="branding-set-name"
                    history={props.history}
                    to={settingsSectionDestination("general")}
                    variant="text"
                  >
                    Set the name in General
                  </DashboardLink>
                </p>
              ) : undefined}
              <SidebarForm
                disabled={busy !== undefined}
                onChoose={chooseSidebar}
                onRetry={sidebar.retry}
                status={sidebar.status}
                value={sidebar.value ?? view.sidebar}
              />
            </div>
          </Panel>
        </>
      )}

      <ConfirmationDialog
        busy={busy === "remove"}
        confirmLabel="Remove logo"
        data-testid="branding-remove-dialog"
        description="The logo comes off the sign-in page, the sidebar, and everywhere else it shows. To use it again, upload the file again."
        onCancel={() => setRemoving(false)}
        onConfirm={remove}
        open={removing}
        title="Remove the logo?"
        tone="destructive"
      />
    </div>
  );
}
