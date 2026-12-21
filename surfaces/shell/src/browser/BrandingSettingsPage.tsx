import {
  Button,
  ConfirmationDialog,
  EmptyState,
  ErrorState,
  Field,
  InlineNotice,
  LoadingState,
  PageHeader,
  Panel,
  type PageHeaderBack,
  TextInput,
} from "@ekklesia/ui";
import {
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import {
  INSTALLATION_LOGO_MAX_BYTES,
  type InstallationLogoMediaType,
  type InstallationPresentation,
  type InstallationSettings,
  removeInstallationLogo,
  SIDEBAR_CHOICES,
  type SidebarChoice,
  saveInstallationName,
  saveInstallationSidebar,
  uploadInstallationLogo,
} from "../installation-protocol.js";
import { type AutosavedField, type AutosaveStatus, useAutosavedField } from "./autosave-field.js";
import { SIDEBAR_CHOICE_LABEL } from "./branding.js";
import { VisualChoiceGroup, type VisualChoiceOption } from "./choice-group.js";
import {
  type ActionFailure,
  actionFailure,
  type FailureCopy,
  failureOf,
  type SharedIdentity,
  useIdentitySettings,
} from "./identity-settings.js";
import { SETTINGS_SECTION_COPY } from "./settings-catalog.js";
import { SaveStatus, SettingsSection, ShellPage } from "./settings-layout.js";
import { ShellIcon } from "./shell-icons.js";
import { SidebarPreview, sidebarChoiceNote } from "./sidebar-preview.js";

/**
 * Settings → Branding (ADR 0102 §9, slice S4c; ADR 0129): the church's name, its logo, and what the
 * top of the sidebar shows. The platform owner's alone: Settings lists it for nobody else, and every
 * route behind it refuses anyone else. `/settings/general`, where the name had a page of its own,
 * opens this page.
 *
 * Two groups, at a settings form's width (`ShellPage`): **Church identity**, the name and the logo
 * side by side where there is room, and **Sidebar**, the four choices as pictures of the sidebar.
 *
 * - **The name** shows when people sign in, in the sidebar and the browser tab, on a display being
 *   set up, and in emails. Without one, every screen uses neutral wording, and the product's own
 *   name never takes its place (ADR 0046). It saves for everyone once it is complete: when the owner
 *   leaves the field or presses Enter, never while they type, since autosave never applies part of a
 *   church-wide change (DESIGN.md §2.8). Escape puts back what is stored. Saving, then Saved with
 *   Undo, show beneath it; a name the server refuses stays in the field with the reason.
 * - **The logo** is one PNG or SVG file of at most 256 KB, dropped on the logo box or chosen through
 *   it; the box says so in one line. It shows the logo as it is, never cropped or stretched. The
 *   server checks every file, and refuses an SVG that could run a script, load another file, or
 *   animate; the page says so only when that happens. It is only ever shown as an image, never placed
 *   in the page. Removing it asks first.
 * - **The sidebar** shows the name only (the default), the logo only, the name and the logo, or
 *   nothing at all (DESIGN.md §4.2). Each choice is a picture of the sidebar drawn by the sidebar's
 *   own parts (`SidebarPreview`), with this church's name and logo, so it shows what the choice will
 *   really do, a missing logo included. The choice is the sidebar's alone: sign-in still shows the
 *   name and the logo. It saves for everyone as soon as it is picked, with no Save button, and shows
 *   Saving, then Saved with Undo, beneath it (`useAutosavedField`, issue #296).
 *
 * Each change names the revision of its own field that the page read, so two people can't overwrite
 * each other unseen, and the tab that saved it shows it at once. Whatever a change says about itself
 * is said beneath that change, on a line that keeps its height, so nothing moves as it saves.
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

/** The name as Core stores it: normalized and trimmed (`parseInstallationName`). Empty is none. */
function normalizedName(value: string): string {
  return value.normalize("NFC").trim();
}

/** Why the server refused a logo, in words. The server sends the code; the shell owns the words. */
const LOGO_REFUSAL = Object.freeze({
  INSTALLATION_LOGO_INVALID: "This file couldn't be read as a PNG or SVG image.",
  INSTALLATION_LOGO_TOO_COMPLEX:
    "This image is too large or too detailed to use as a logo. Try a smaller image.",
  INSTALLATION_LOGO_TOO_LARGE: "The logo must be a file of at most 256 KB.",
  INSTALLATION_LOGO_UNSAFE:
    "This SVG can't be used as a logo. Save it again as a plain SVG, or use a PNG.",
  INSTALLATION_LOGO_UNSUPPORTED_TYPE: "The logo must be a PNG or SVG image.",
} as const satisfies Readonly<Record<string, string>>);

/** Whether a drag carries files, the only thing the logo box takes. */
function carriesFiles(event: DragEvent<HTMLElement>): boolean {
  return [...event.dataTransfer.types].includes("Files");
}

export interface BrandingSettingsPageProps {
  readonly config: EkklesiaHostConfig;
  readonly back: PageHeaderBack;
  /** The shell's identity: every settings the page reads or saves goes to it, so it shows the newer
   * name, logo and sidebar choice at once, and it reads the settings after a change whose outcome
   * isn't known, even once the owner has left this page. */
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

/** The name's field. What it holds is the owner's own until it is complete (see above); the
 * field then shows what is saved, or on its way. */
function NameForm(props: {
  readonly name: AutosavedField<string>;
  /** What is stored, which Escape puts back. */
  readonly stored: string;
  readonly disabled: boolean;
  readonly onChoose: (name: string) => void;
  /** The identity's one status line is the logo's for now: it was changed last. A name that is on
   * its way or failed still says so. */
  readonly logoLast: boolean;
  /** What the status line says when the name has nothing to report: the logo's news. */
  readonly logoStatus: ReactNode;
}): ReactElement {
  const { name } = props;
  const { status } = name;
  const lineStatus: AutosaveStatus<string> =
    props.logoLast && status.kind !== "saving" && status.kind !== "failed"
      ? { kind: "idle" }
      : status;
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const field = useRef<HTMLInputElement>(null);
  const tooLong = draft !== undefined && [...normalizedName(draft)].length > NAME_MAX_CHARACTERS;
  const error = tooLong
    ? NAME_REFUSAL.INSTALLATION_NAME_TOO_LONG
    : draft === undefined && status.kind === "refused"
      ? status.reason
      : undefined;

  const commit = (): void => {
    if (draft === undefined || tooLong) {
      return;
    }
    setDraft(undefined);
    const next = normalizedName(draft);
    if (next !== name.value) {
      props.onChoose(next);
    }
  };
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    commit();
  };

  // The form lays out nothing itself: its field and its status line take their places in the
  // identity's grid, beside the logo and beneath its hint.
  return (
    <form
      className="ek-shell-identity__form"
      data-testid="branding-name-form"
      noValidate
      onSubmit={submit}
    >
      <Field className="ek-shell-identity__name" error={error} label="Church name">
        {(control) => (
          <TextInput
            {...control}
            autoComplete="organization"
            data-testid="branding-name"
            disabled={props.disabled}
            onBlur={commit}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && (draft !== undefined || status.kind === "refused")) {
                event.preventDefault();
                setDraft(undefined);
                if (status.kind === "refused") {
                  props.onChoose(props.stored);
                }
              }
            }}
            placeholder="Your church's name"
            ref={field}
            value={draft ?? name.value ?? ""}
          />
        )}
      </Field>
      <SaveStatus
        idle={props.logoStatus}
        onRetry={() => {
          name.retry();
          field.current?.focus();
        }}
        onUndo={(previous) => {
          setDraft(undefined);
          props.onChoose(previous);
          field.current?.focus();
        }}
        status={lineStatus}
        testId="branding-name"
      />
    </form>
  );
}

/** The sidebar's choice: each pick saves at once, and its state shows beneath it. */
function SidebarForm(props: {
  readonly value: SidebarChoice;
  /** The church's name and logo as the page shows them, for the pictures. */
  readonly presentation: InstallationPresentation;
  readonly describedBy: string;
  /** The id of the line beneath the choices that says who sees them. */
  readonly noteId: string;
  readonly disabled: boolean;
  readonly status: AutosaveStatus<SidebarChoice>;
  readonly onChoose: (choice: SidebarChoice) => void;
  readonly onRetry: () => void;
}): ReactElement {
  const form = useRef<HTMLDivElement>(null);
  // Undo and Retry go away once pressed: focus moves to the choice they save.
  const focusChoice = (choice: SidebarChoice): void => {
    form.current?.querySelector<HTMLInputElement>(`input[value="${choice}"]`)?.focus();
  };
  const options: readonly VisualChoiceOption<SidebarChoice>[] = SIDEBAR_CHOICES.map((choice) => {
    const note = sidebarChoiceNote(props.presentation, choice);
    return {
      label: SIDEBAR_CHOICE_LABEL[choice],
      ...(note === undefined ? {} : { note }),
      preview: <SidebarPreview choice={choice} presentation={props.presentation} />,
      value: choice,
    };
  });
  return (
    <div className="ek-shell-identity__choices" ref={form}>
      <VisualChoiceGroup
        describedBy={props.describedBy}
        disabled={props.disabled}
        legend="What the sidebar shows"
        name="branding-sidebar"
        onChange={props.onChoose}
        options={options}
        testId="branding-sidebar"
        value={props.value}
      />
      <SaveStatus
        onRetry={() => {
          props.onRetry();
          focusChoice(props.value);
        }}
        onUndo={(previous) => {
          props.onChoose(previous);
          focusChoice(previous);
        }}
        status={props.status}
        testId="branding-sidebar"
      />
      {/* The choice is the sidebar's alone (ADR 0102 §9): sign-in shows both whatever it is. */}
      <p className="ek-shell-identity__footnote" id={props.noteId}>
        Applies to everyone. Sign-in always shows the name and logo.
      </p>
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
  const [dragging, setDragging] = useState(false);
  /** Whether the logo was changed after the name: the identity's status line then speaks for it. */
  const [logoLast, setLogoLast] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const fileHintId = useId();
  const outcomeRef = useRef<HTMLDivElement>(null);
  const logoBox = useRef<HTMLButtonElement>(null);
  const identityId = useId();
  const sidebarId = useId();
  const focusOutcome = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The control that started an action may be gone with it, so focus lands on what happened: a
  // failure at the top of the page, a removed logo on the box that takes a new one. A saved logo
  // leaves focus where it is, on the box that took it, and its Saved is announced.
  useEffect(() => {
    if (outcome === undefined || !focusOutcome.current) {
      return;
    }
    focusOutcome.current = false;
    if (outcome.kind === "logo-removed") {
      logoBox.current?.focus({ preventScroll: true });
    } else if (outcome.kind !== "logo-saved") {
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

  const name = useAutosavedField<string>({
    action: "name",
    adopt,
    // No name is an empty field.
    field: (settings) => ({ revision: settings.nameRevision, value: settings.name ?? "" }),
    notify: (failure) =>
      show(
        failure.uncertain
          ? { copy: failure, kind: "uncertain" }
          : { copy: failure, kind: "failed" },
      ),
    recover,
    refusal: (failure) =>
      failure.status === 400 && failure.code === "INSTALLATION_NAME_INVALID"
        ? (NAME_REFUSAL[failure.refusal ?? ""] ?? NAME_REFUSAL.INSTALLATION_NAME_INVALID_CHARACTER)
        : undefined,
    save: (revision, value) => saveInstallationName(config, revision, value === "" ? null : value),
    view,
  });
  const nameSaving = name.status.kind === "saving";

  // The logo waits while any change is on its way, the name's and the sidebar choice's included.
  const logoLocked = busy !== undefined || sidebarSaving || nameSaving;

  const upload = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    // Cleared at once, so choosing the same file again is a new choice.
    event.target.value = "";
    take(file);
  };

  /** A file dropped on the logo box. Always taken from the browser, so a drop while the logo waits
   * never opens the file in place of the Dashboard; then ignored. */
  const drop = (event: DragEvent<HTMLButtonElement>): void => {
    event.preventDefault();
    setDragging(false);
    if (!logoLocked) {
      take(event.dataTransfer.files[0]);
    }
  };
  const dragOver = (event: DragEvent<HTMLButtonElement>): void => {
    if (!carriesFiles(event)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = logoLocked ? "none" : "copy";
    setDragging(!logoLocked);
  };

  const take = (file: File | undefined): void => {
    if (file === undefined || view === undefined || logoLocked) {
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
    setLogoLast(true);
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
    setLogoLast(true);
    void run(
      "remove",
      () => removeInstallationLogo(config, view.logoRevision),
      (next) => ({ kind: "logo-removed", revision: next.logoRevision }),
    );
  };

  const chooseName = (next: string): void => {
    setOutcome(undefined);
    setLogoError(undefined);
    setLogoLast(false);
    name.choose(next);
  };

  const chooseSidebar = (choice: SidebarChoice): void => {
    setOutcome(undefined);
    setLogoError(undefined);
    sidebar.choose(choice);
  };

  const shown = saved(outcome, view) ? outcome : undefined;
  // What a logo change says about itself, beneath the logo; anything else is said at the top.
  const logoShown =
    shown?.kind === "logo-saved" || shown?.kind === "logo-removed" ? shown : undefined;
  const pageShown = logoShown === undefined ? shown : undefined;
  // The logo's news, on the identity's status line while the logo was changed last.
  const logoStatus: ReactNode =
    busy === "upload" ? (
      <span>Uploading…</span>
    ) : busy === "remove" ? (
      <span>Removing…</span>
    ) : logoShown?.kind === "logo-saved" ? (
      <span className="ek-shell-save-status__saved" data-testid="branding-logo-saved">
        <ShellIcon name="saved" size={16} />
        Saved
      </span>
    ) : logoShown?.kind === "logo-removed" ? (
      <span className="ek-shell-save-status__saved" data-testid="branding-logo-removed">
        <ShellIcon name="saved" size={16} />
        Removed
      </span>
    ) : undefined;

  return (
    <ShellPage testId="settings-section-branding" width="form">
      <PageHeader
        back={props.back}
        description={SETTINGS_SECTION_COPY.branding.description}
        title={SETTINGS_SECTION_COPY.branding.label}
      />

      {pageShown === undefined ? undefined : (
        <div data-testid="branding-outcome" ref={outcomeRef} tabIndex={-1}>
          {pageShown.kind === "uncertain" ? (
            <InlineNotice title={pageShown.copy.title} tone="warning">
              <span data-testid="branding-action-uncertain">{pageShown.copy.text}</span>
            </InlineNotice>
          ) : pageShown.kind === "failed" ? (
            <InlineNotice title={pageShown.copy.title} tone="danger">
              <span data-testid="branding-action-failure">{pageShown.copy.text}</span>
            </InlineNotice>
          ) : undefined}
        </div>
      )}

      {state.kind === "loading" ? <LoadingState label="Loading branding…" /> : undefined}
      {state.kind === "denied" ? (
        <EmptyState
          description="If the church's name or logo needs to change, ask whoever owns this installation."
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
        <Panel className="ek-shell-settings-panel">
          <SettingsSection id={identityId} testId="branding-identity" title="Church identity">
            {/* One identity: the logo, a square at the start, beside the name and the logo's own
                  line beneath the name. The two share one status line. */}
            <div className="ek-shell-identity">
              <NameForm
                disabled={busy !== undefined}
                logoLast={logoLast}
                logoStatus={logoStatus}
                name={name}
                onChoose={chooseName}
                stored={view.name ?? ""}
              />
              <div className="ek-shell-identity__logo" data-testid="branding-logo">
                <input
                  accept="image/png,image/svg+xml,.png,.svg"
                  aria-describedby={fileHintId}
                  className="ek-shell-visually-hidden"
                  data-testid="branding-logo-file"
                  disabled={logoLocked}
                  onChange={upload}
                  ref={fileInput}
                  tabIndex={-1}
                  type="file"
                />
                {/* One box: it shows the logo, and takes a new one dropped on it or chosen through
                      it. Never `disabled`, so a file dropped while the logo waits is still caught
                      here (see `drop`). */}
                <button
                  aria-describedby={fileHintId}
                  aria-disabled={logoLocked ? "true" : undefined}
                  className="ek-shell-logo-drop ek-focusable"
                  data-busy={busy === "upload" ? "true" : undefined}
                  data-dragging={dragging ? "true" : undefined}
                  data-has-logo={view.logo === null ? undefined : "true"}
                  data-testid="branding-logo-choose"
                  onClick={() => {
                    if (!logoLocked) {
                      fileInput.current?.click();
                    }
                  }}
                  onDragEnter={dragOver}
                  onDragLeave={() => setDragging(false)}
                  onDragOver={dragOver}
                  onDrop={drop}
                  ref={logoBox}
                  type="button"
                >
                  {view.logo === null ? (
                    <ShellIcon name="logoUpload" size={32} />
                  ) : (
                    <img
                      alt="Your church's logo"
                      className="ek-shell-logo-drop__preview"
                      data-testid="branding-logo-preview"
                      decoding="async"
                      src={view.logo.url}
                    />
                  )}
                  <span
                    className="ek-shell-visually-hidden"
                    data-testid="branding-logo-choose-label"
                  >
                    {busy === "upload"
                      ? "Uploading…"
                      : dragging
                        ? "Drop to upload"
                        : view.logo === null
                          ? "Drop your logo here or choose a file"
                          : "Drop a new logo here or choose a file"}
                  </span>
                </button>
                <p className="ek-shell-identity__meta">
                  <span id={fileHintId}>Logo · PNG or SVG, up to 256 KB</span>
                  {view.logo === null ? undefined : (
                    <>
                      <span aria-hidden="true" className="ek-shell-identity__separator">
                        ·
                      </span>
                      <Button
                        className="ek-shell-identity__remove"
                        data-testid="branding-logo-remove"
                        disabled={logoLocked}
                        onClick={() => setRemoving(true)}
                        size="sm"
                        variant="quiet"
                      >
                        Remove logo
                      </Button>
                    </>
                  )}
                </p>
                {logoError === undefined ? undefined : (
                  <div className="ek-shell-identity__error">
                    <InlineNotice title="This file can't be used" tone="danger">
                      <span data-testid="branding-logo-error">{logoError}</span>
                    </InlineNotice>
                  </div>
                )}
              </div>
            </div>
          </SettingsSection>

          <SettingsSection
            description="Choose how your church appears in the navigation."
            id={sidebarId}
            testId="branding-sidebar-section"
            title="Sidebar appearance"
          >
            <SidebarForm
              describedBy={`${sidebarId}-description ${sidebarId}-note`}
              disabled={busy !== undefined}
              noteId={`${sidebarId}-note`}
              onChoose={chooseSidebar}
              onRetry={sidebar.retry}
              presentation={{ logo: view.logo, name: view.name, sidebar: view.sidebar }}
              status={sidebar.status}
              value={sidebar.value ?? view.sidebar}
            />
          </SettingsSection>
        </Panel>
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
    </ShellPage>
  );
}
