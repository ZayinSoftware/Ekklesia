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
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import {
  INSTALLATION_LOGO_MAX_BYTES,
  type InstallationLogo,
  type InstallationLogoMediaType,
  type InstallationLogoSlot,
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
  type IdentityAction,
  type SharedIdentity,
  useIdentitySettings,
} from "./identity-settings.js";
import { SETTINGS_SECTION_COPY } from "./settings-catalog.js";
import { SaveStatus, SettingsSection, ShellPage } from "./settings-layout.js";
import { ShellIcon } from "./shell-icons.js";
import { SidebarPreview, sidebarChoiceNote } from "./sidebar-preview.js";

/**
 * Settings → Branding (ADR 0102 §9, slice S4c; ADR 0129; ADR 0133): the church's name, its two logos,
 * and what the top of the sidebar shows. The platform owner's alone: Settings lists it for nobody else, and every
 * route behind it refuses anyone else. `/settings/general`, where the name had a page of its own,
 * opens this page.
 *
 * Two groups, at a settings form's width (`ShellPage`): **Church identity**, the compact logo's
 * square box beside the name and the primary logo's wide box beneath them, and **Sidebar**, the four
 * choices as pictures of the sidebar.
 *
 * - **The name** shows when people sign in, in the sidebar and the browser tab, on a display being
 *   set up, and in emails. Without one, every screen uses neutral wording, and the product's own
 *   name never takes its place (ADR 0046). It saves for everyone once it is complete: when the owner
 *   leaves the field or presses Enter, never while they type, since autosave never applies part of a
 *   church-wide change (DESIGN.md §2.8). Escape puts back what is stored. Saving, then Saved with
 *   Undo, show beneath it; a name the server refuses stays in the field with the reason.
 * - **The logos** (ADR 0133): the primary logo, the church's full logo or wordmark, and the compact
 *   logo, an optional square or icon-like mark. Each is one PNG or SVG file of at most 256 KB, dropped
 *   on its own box or chosen through it, and uploaded, replaced and removed on its own; its line says
 *   so. A box shows its logo as it is, never cropped or stretched. The server checks every file, and
 *   refuses an SVG that could run a script, load another file, or animate; the page says so only when
 *   that happens. A logo is only ever shown as an image, never placed in the page. Removing one asks
 *   first, and says what shows in its place. Either may be left unset: each place that shows a logo
 *   uses the other one then (`sidebarBrand`, `identityLogoUrl`).
 * - **The sidebar** shows the name only (the default), the logo only, the name and the logo, or
 *   nothing at all (DESIGN.md §4.2). Each choice is a picture of the sidebar drawn by the sidebar's
 *   own parts (`SidebarPreview`), with this church's name and logos, so it shows what the choice will
 *   really do: which logo it uses, and a missing logo included. The choice is the sidebar's alone:
 *   sign-in still shows the name and a logo. It saves for everyone as soon as it is picked, with no
 *   Save button, and shows Saving, then Saved with Undo, beneath it (`useAutosavedField`, issue
 *   #296).
 *
 * Each change names the revision of its own field that the page read, so two people can't overwrite
 * each other unseen, and the tab that saved it shows it at once. Whatever a change says about itself
 * is said beneath that change, on a line that keeps its height, so nothing moves as it saves: the
 * name and the compact logo beside it share one line, and the primary logo has its own.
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

/** Whether a drag carries files, the only thing a logo box takes. */
function carriesFiles(event: DragEvent<HTMLElement>): boolean {
  return [...event.dataTransfer.types].includes("Files");
}

export interface BrandingSettingsPageProps {
  readonly config: EkklesiaHostConfig;
  readonly back: PageHeaderBack;
  /** The shell's identity: every settings the page reads or saves goes to it, so it shows the newer
   * name, logos and sidebar choice at once, and it reads the settings after a change whose outcome
   * isn't known, even once the owner has left this page. */
  readonly identity: SharedIdentity;
}

/** The logo change on its way, and which logo it is for. */
interface Busy {
  readonly action: "upload" | "remove";
  readonly slot: InstallationLogoSlot;
}

/** What the page last told the owner, after an action of theirs. A saved change is shown only while
 * the page still shows the revision it was made at. */
type Outcome =
  | {
      readonly kind: "logo-saved";
      readonly slot: InstallationLogoSlot;
      readonly revision: number;
    }
  | {
      readonly kind: "logo-removed";
      readonly slot: InstallationLogoSlot;
      readonly revision: number;
    }
  | { readonly kind: "failed"; readonly copy: FailureCopy }
  | { readonly kind: "uncertain"; readonly copy: FailureCopy };

/** Each logo's own words and parts on the page (ADR 0133). */
const LOGO_SLOT = Object.freeze({
  compactLogo: {
    actions: { remove: "remove-compact-logo", upload: "upload-compact-logo" },
    /** Read by a screen reader on the box. */
    name: "compact logo",
    testId: "branding-compact-logo",
    title: "Compact logo",
  },
  logo: {
    actions: { remove: "remove-logo", upload: "upload" },
    name: "primary logo",
    testId: "branding-logo",
    title: "Primary logo",
  },
} as const satisfies Readonly<
  Record<
    InstallationLogoSlot,
    {
      readonly actions: Readonly<Record<Busy["action"], IdentityAction>>;
      readonly name: string;
      readonly testId: string;
      readonly title: string;
    }
  >
>);

/** A logo's own revision in the settings. */
function logoRevision(settings: InstallationSettings, slot: InstallationLogoSlot): number {
  return slot === "logo" ? settings.logoRevision : settings.compactLogoRevision;
}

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

/** A refusal the page names on the logo's box: the server's own, about the file. */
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
      return logoRevision(view, outcome.slot) === outcome.revision;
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
  /** The status line the name shares with the compact logo beside it is the logo's for now: it was
   * changed last. A name that is on its way or failed still says so. */
  readonly logoLast: boolean;
  /** What the status line says when the name has nothing to report: the compact logo's news. */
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
  // identity's grid, beside the compact logo and beneath its line.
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

/**
 * One logo's box, its line and its refusal (ADR 0133). The box shows the logo, and takes a new one
 * dropped on it or chosen through it; it is never `disabled`, so a file dropped while the logo waits
 * is still caught here, and not opened in place of the Dashboard. The compact logo's box is a square;
 * the primary logo's is as wide as the identity, so a wordmark shows at a size that can be read.
 *
 * Its parts lay nothing out themselves beyond the box's shape: they take their places in the
 * identity's grid (`.ek-shell-identity`, by `data-slot`).
 */
function LogoBox(props: {
  readonly slot: InstallationLogoSlot;
  readonly logo: InstallationLogo | null;
  /** Another change is on its way: the box waits. */
  readonly locked: boolean;
  /** This logo's change on its way. */
  readonly busy: Busy["action"] | undefined;
  readonly error: string | undefined;
  /** What the logo's line says, after its name: what kind of image it takes. */
  readonly hint: string;
  readonly boxRef: RefObject<HTMLButtonElement | null>;
  readonly onTake: (file: File | undefined) => void;
  readonly onRemove: () => void;
  /** What the primary logo's own status line says; the compact logo shares the name's line. */
  readonly status: ReactNode;
}): ReactElement {
  const { logo, locked, slot } = props;
  const words = LOGO_SLOT[slot];
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const hintId = useId();

  const choose = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    // Cleared at once, so choosing the same file again is a new choice.
    event.target.value = "";
    props.onTake(file);
  };
  /** A file dropped on the box. Always taken from the browser, so a drop while the logo waits never
   * opens the file in place of the Dashboard; then ignored. */
  const drop = (event: DragEvent<HTMLButtonElement>): void => {
    event.preventDefault();
    setDragging(false);
    if (!locked) {
      props.onTake(event.dataTransfer.files[0]);
    }
  };
  const dragOver = (event: DragEvent<HTMLButtonElement>): void => {
    if (!carriesFiles(event)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = locked ? "none" : "copy";
    setDragging(!locked);
  };

  return (
    <div className="ek-shell-identity__logo" data-slot={slot} data-testid={words.testId}>
      {slot === "logo" ? (
        <span aria-hidden="true" className="ek-shell-identity__logo-title">
          {words.title}
        </span>
      ) : undefined}
      <input
        accept="image/png,image/svg+xml,.png,.svg"
        aria-describedby={hintId}
        className="ek-shell-visually-hidden"
        data-testid={`${words.testId}-file`}
        disabled={locked}
        onChange={choose}
        ref={fileInput}
        tabIndex={-1}
        type="file"
      />
      <button
        aria-describedby={hintId}
        aria-disabled={locked ? "true" : undefined}
        className="ek-shell-logo-drop ek-focusable"
        data-busy={props.busy === "upload" ? "true" : undefined}
        data-dragging={dragging ? "true" : undefined}
        data-has-logo={logo === null ? undefined : "true"}
        data-shape={slot === "logo" ? "wide" : "square"}
        data-testid={`${words.testId}-choose`}
        onClick={() => {
          if (!locked) {
            fileInput.current?.click();
          }
        }}
        onDragEnter={dragOver}
        onDragLeave={() => setDragging(false)}
        onDragOver={dragOver}
        onDrop={drop}
        ref={props.boxRef}
        type="button"
      >
        {logo === null ? (
          <ShellIcon name="logoUpload" size={32} />
        ) : (
          <img
            alt={`Your church's ${words.name}`}
            className="ek-shell-logo-drop__preview"
            data-testid={`${words.testId}-preview`}
            decoding="async"
            src={logo.url}
          />
        )}
        <span className="ek-shell-visually-hidden" data-testid={`${words.testId}-choose-label`}>
          {props.busy === "upload"
            ? "Uploading…"
            : dragging
              ? "Drop to upload"
              : logo === null
                ? `Drop your ${words.name} here or choose a file`
                : `Drop a new ${words.name} here or choose a file`}
        </span>
      </button>
      <p className="ek-shell-identity__meta">
        <span id={hintId}>{slot === "logo" ? props.hint : `${words.title} · ${props.hint}`}</span>
        {logo === null ? undefined : (
          <>
            <span aria-hidden="true" className="ek-shell-identity__separator">
              ·
            </span>
            <Button
              aria-label={`Remove ${words.name}`}
              className="ek-shell-identity__remove"
              data-testid={`${words.testId}-remove`}
              disabled={locked}
              onClick={props.onRemove}
              size="sm"
              variant="quiet"
            >
              Remove
            </Button>
          </>
        )}
      </p>
      {slot === "compactLogo" ? undefined : (
        // A line that keeps its height, so nothing moves as the logo saves.
        <div className="ek-shell-save-status" data-testid={`${words.testId}-status`}>
          <span aria-live="polite" className="ek-shell-save-status__words" role="status">
            {props.status}
          </span>
        </div>
      )}
      {props.error === undefined ? undefined : (
        <div className="ek-shell-identity__error">
          <InlineNotice title="This file can't be used" tone="danger">
            <span data-testid={`${words.testId}-error`}>{props.error}</span>
          </InlineNotice>
        </div>
      )}
    </div>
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
  const [logoError, setLogoError] = useState<
    { readonly slot: InstallationLogoSlot; readonly text: string } | undefined
  >(undefined);
  const [removing, setRemoving] = useState<InstallationLogoSlot | undefined>(undefined);
  /** Whether the compact logo was changed after the name: the line they share then speaks for it. */
  const [logoLast, setLogoLast] = useState(false);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const primaryBox = useRef<HTMLButtonElement>(null);
  const compactBox = useRef<HTMLButtonElement>(null);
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
      (outcome.slot === "logo" ? primaryBox : compactBox).current?.focus({ preventScroll: true });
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
      // A refusal of the file is named on its box, while the page shows it.
      if (mounted.current && refused(failure)) {
        return;
      }
      const copy: ActionFailure = actionFailure(
        failure,
        LOGO_SLOT[action.slot].actions[action.action],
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
        setRemoving(undefined);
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

  // The logos wait while any change is on its way, the name's and the sidebar choice's included.
  const logoLocked = busy !== undefined || sidebarSaving || nameSaving;

  const take = (slot: InstallationLogoSlot, file: File | undefined): void => {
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
    if (slot === "compactLogo") {
      setLogoLast(true);
    }
    if (problem !== undefined || mediaType === undefined) {
      setLogoError(problem === undefined ? undefined : { slot, text: problem });
      return;
    }
    void run(
      { action: "upload", slot },
      () => uploadInstallationLogo(config, slot, logoRevision(view, slot), file, mediaType),
      (next) => ({ kind: "logo-saved", revision: logoRevision(next, slot), slot }),
      (failure) => {
        const words = logoRefusal(failure.code, failure.status, failure.refusal);
        if (words !== undefined) {
          setLogoError({ slot, text: words });
          return true;
        }
        return false;
      },
    );
  };

  const remove = (): void => {
    const slot = removing;
    if (slot === undefined || view === undefined || view[slot] === null) {
      return;
    }
    if (slot === "compactLogo") {
      setLogoLast(true);
    }
    void run(
      { action: "remove", slot },
      () => removeInstallationLogo(config, slot, logoRevision(view, slot)),
      (next) => ({ kind: "logo-removed", revision: logoRevision(next, slot), slot }),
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
  // What a logo change says about itself, beneath that logo; anything else is said at the top.
  const logoShown =
    shown?.kind === "logo-saved" || shown?.kind === "logo-removed" ? shown : undefined;
  const pageShown = logoShown === undefined ? shown : undefined;
  /** One logo's news: on its way, then Saved or Removed. */
  const logoStatus = (slot: InstallationLogoSlot): ReactNode => {
    const testId = LOGO_SLOT[slot].testId;
    return busy?.slot === slot && busy.action === "upload" ? (
      <span>Uploading…</span>
    ) : busy?.slot === slot && busy.action === "remove" ? (
      <span>Removing…</span>
    ) : logoShown?.slot === slot && logoShown.kind === "logo-saved" ? (
      <span className="ek-shell-save-status__saved" data-testid={`${testId}-saved`}>
        <ShellIcon name="saved" size={16} />
        Saved
      </span>
    ) : logoShown?.slot === slot && logoShown.kind === "logo-removed" ? (
      <span className="ek-shell-save-status__saved" data-testid={`${testId}-removed`}>
        <ShellIcon name="saved" size={16} />
        Removed
      </span>
    ) : undefined;
  };
  const logoBox = (
    current: InstallationSettings,
    slot: InstallationLogoSlot,
    hint: string,
    status: ReactNode = undefined,
  ): ReactElement => (
    <LogoBox
      boxRef={slot === "logo" ? primaryBox : compactBox}
      busy={busy?.slot === slot ? busy.action : undefined}
      error={logoError?.slot === slot ? logoError.text : undefined}
      hint={hint}
      locked={logoLocked}
      logo={current[slot]}
      onRemove={() => setRemoving(slot)}
      onTake={(file) => take(slot, file)}
      slot={slot}
      status={status}
    />
  );
  // What stands in for a logo once it is removed, as the sidebar and sign-in will show it.
  const removal: { readonly title: string; readonly description: string } | undefined =
    removing === undefined || view === undefined
      ? undefined
      : removing === "logo"
        ? {
            description:
              view.compactLogo === null
                ? "The logo comes off the sign-in page, the sidebar, and everywhere else it shows. To use it again, upload the file again."
                : "The compact logo shows in its place on the sign-in page and in the sidebar. To use it again, upload the file again.",
            title: "Remove the primary logo?",
          }
        : {
            description:
              view.logo === null
                ? "The logo comes off the sidebar, the sign-in page, and everywhere else it shows. To use it again, upload the file again."
                : "The primary logo shows in its place in the sidebar. To use it again, upload the file again.",
            title: "Remove the compact logo?",
          };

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
            {/* One identity: the compact logo, a square at the start, beside the name, with its
                  line beneath the name and one status line the two share; the primary logo, as
                  wide as the identity, beneath them with its own line and status. */}
            <div className="ek-shell-identity">
              <NameForm
                disabled={busy !== undefined}
                logoLast={logoLast}
                logoStatus={logoStatus("compactLogo")}
                name={name}
                onChoose={chooseName}
                stored={view.name ?? ""}
              />
              {logoBox(view, "compactLogo", "PNG or SVG")}
              {logoBox(
                view,
                "logo",
                "Full logo or wordmark · PNG or SVG, up to 256 KB",
                logoStatus("logo"),
              )}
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
              presentation={{
                compactLogo: view.compactLogo,
                logo: view.logo,
                name: view.name,
                sidebar: view.sidebar,
              }}
              status={sidebar.status}
              value={sidebar.value ?? view.sidebar}
            />
          </SettingsSection>
        </Panel>
      )}

      <ConfirmationDialog
        busy={busy?.action === "remove"}
        confirmLabel="Remove logo"
        data-testid="branding-remove-dialog"
        description={removal?.description ?? ""}
        onCancel={() => setRemoving(undefined)}
        onConfirm={remove}
        open={removal !== undefined}
        title={removal?.title ?? ""}
        tone="destructive"
      />
    </ShellPage>
  );
}
