import {
  Button,
  ConfirmationDialog,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  InlineNotice,
  LoadingState,
  PageHeader,
  type PageHeaderBack,
  Panel,
  TextInput,
} from "@ekklesia/ui";
import {
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import {
  INSTALLATION_LOGO_MAX_BYTES,
  type InstallationLogo,
  type InstallationLogoMediaType,
  type InstallationLogoSlot,
  type InstallationSettings,
  removeInstallationLogo,
  saveInstallationName,
  uploadInstallationLogo,
} from "../installation-protocol.js";
import { type AutosavedField, useAutosavedField } from "./autosave-field.js";
import { shownName, showsProductIcon } from "./branding.js";
import {
  type ActionFailure,
  actionFailure,
  type FailureCopy,
  failureOf,
  type IdentityAction,
  type SharedIdentity,
  useIdentitySettings,
} from "./identity-settings.js";
import { ProductIcon } from "./product-identity.js";
import { SETTINGS_SECTION_COPY } from "./settings-catalog.js";
import { SaveStatus, ShellPage } from "./settings-layout.js";
import { ShellIcon, type ShellIconName } from "./shell-icons.js";
import { carriesFiles, UploadDialog } from "./upload-dialog.js";

/**
 * Settings → Branding (ADR 0102 §9, slice S4c; ADR 0129, ADR 0133, ADR 0134): the church's name and
 * its two logos, and later its colour (#297). What the top of the sidebar shows is set in Settings → Navigation
 * (ADR 0134). The platform owner's alone: Settings lists it for nobody else, and every route behind
 * it refuses anyone else. `/settings/general`, where the name had a page of its own, opens this page.
 *
 * At a settings form's width (`ShellPage`), two panels:
 *
 * - **The name**, in a panel of its own with no heading: the church's name in large type, edited
 *   where it is shown, with a pencil beside it. It shows when people sign in, in the sidebar and the
 *   browser tab, on a display being set up, and in emails. Until the church sets a name or a logo, the
 *   field shows the product's name, greyed, as the Dashboard does (ADR 0144); a display and an email
 *   use neutral wording. It saves for everyone once it is complete: when the owner leaves the field
 *   or presses Enter, never while they type, since autosave never applies part of a church-wide
 *   change (DESIGN.md §2.8). Escape puts back what is stored. Saving, then Saved with Undo, show
 *   beside it; a name the server refuses stays in the field with the reason. None of that is spelled
 *   out on the page: Enter, Escape and leaving a field are what people already do.
 * - **The logos** (ADR 0133), side by side, neither ranked above the other and either left unset: the
 *   **Logo**, the church's full logo or wordmark, in a tile twice as wide as it is tall, and the
 *   **Icon**, a smaller emblem, in a square tile as tall, each named beneath its tile. Wherever a
 *   logo shows, the other stands in while it is the only one (`sidebarBrand`, `identityLogoUrl`).
 *   Each is one PNG or SVG file of at most 256 KB, shown whole, centred in its tile, never cropped
 *   or stretched. Two round buttons float in a tile's corner, over the logo and never moving it:
 *   upload and remove. With a mouse they show while the pointer is on the tile or focus
 *   is in it; on a touch screen, always. Upload opens the shell's upload dialog, which is the only
 *   place that says which files it takes; a file can also be dropped straight on a tile. An empty
 *   tile is one button that opens the dialog. Until there is a logo of either kind, the Icon's tile
 *   shows the product's icon, which stands in for it (ADR 0144): there is nothing to remove. The
 *   server checks every file, and refuses an SVG that could run a script, load another file, or
 *   animate; the page says so only when that happens. The church's logo is only ever shown as an
 *   image, never placed in the page. Removing one asks first, and says what shows in its place.
 *
 * Each change names the revision of its own field that the page read, so two people can't overwrite
 * each other unseen, and the tab that saved it shows it at once. Whatever a change says about itself
 * is said beside or beneath that change, on a line that keeps its height, so nothing moves as it
 * saves.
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

export interface BrandingSettingsPageProps {
  readonly config: EkklesiaHostConfig;
  readonly back: PageHeaderBack;
  /** The shell's identity: every settings the page reads or saves goes to it, so it shows the newer
   * name and logo at once, and it reads the settings after a change whose outcome isn't known, even
   * once the owner has left this page. */
  readonly identity: SharedIdentity;
}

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

/** Each logo's own words and parts on the page (ADR 0133), in the order the page shows them. */
const LOGO_SLOT = Object.freeze({
  compactLogo: {
    actions: { remove: "remove-compact-logo", upload: "upload-compact-logo" },
    alt: "Your church's icon",
    /** The logo's name, as its caption and its buttons say it. */
    label: "Icon",
    word: "icon",
    testId: "branding-compact-logo",
  },
  logo: {
    actions: { remove: "remove-logo", upload: "upload" },
    alt: "Your church's logo",
    label: "Logo",
    word: "logo",
    testId: "branding-logo",
  },
} as const satisfies Readonly<
  Record<
    InstallationLogoSlot,
    {
      readonly actions: Readonly<Record<Busy["action"], IdentityAction>>;
      readonly alt: string;
      readonly label: string;
      readonly word: string;
      readonly testId: string;
    }
  >
>);

/** The Logo first, in the wider tile; the Icon beside it. */
const LOGO_SLOTS: readonly InstallationLogoSlot[] = Object.freeze(["logo", "compactLogo"]);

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
      return logoRevision(view, outcome.slot) === outcome.revision;
    default:
      return true;
  }
}

/** The name, edited where it is shown. What it holds is the owner's own until it is complete (see
 * above); the field then shows what is saved, or on its way. */
function NameForm(props: {
  readonly name: AutosavedField<string>;
  /** What is stored, which Escape puts back. */
  readonly stored: string;
  /** What the empty field says: the name that stands in for the church's, or what to type. */
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly onChoose: (name: string) => void;
}): ReactElement {
  const { name } = props;
  const { status } = name;
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const field = useRef<HTMLInputElement>(null);
  const tooLong = draft !== undefined && [...normalizedName(draft)].length > NAME_MAX_CHARACTERS;
  const error = tooLong
    ? NAME_REFUSAL.INSTALLATION_NAME_TOO_LONG
    : draft === undefined && status.kind === "refused"
      ? status.reason
      : undefined;
  const shown = draft ?? name.value ?? "";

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

  return (
    <form
      className="ek-shell-name-form"
      data-testid="branding-name-form"
      noValidate
      onSubmit={submit}
    >
      <Field className="ek-shell-name-field" error={error} label="Church name">
        {(control) => (
          // Shown, the field is as wide as what it holds (the sizer repeats it, unseen), so the
          // pencil sits right after the name; edited, it keeps one width (see the styles). Pressing
          // the pencil is pressing the name. The browser offers no earlier entries: this is the
          // church's name, not the owner's own details, and its list would cover the page.
          <span
            className="ek-shell-name-edit"
            data-value={shown === "" ? props.placeholder : shown}
          >
            <TextInput
              {...control}
              autoComplete="off"
              className="ek-shell-name-edit__input"
              data-testid="branding-name"
              disabled={props.disabled}
              onBlur={(event) => {
                // Shown again at its own width, the name starts at its start.
                event.currentTarget.scrollLeft = 0;
                commit();
              }}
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
              placeholder={props.placeholder}
              ref={field}
              size={1}
              value={shown}
            />
            <span
              aria-hidden="true"
              className="ek-shell-name-edit__pencil"
              onPointerDown={(event) => {
                event.preventDefault();
                field.current?.focus();
              }}
            >
              <ShellIcon name="nameEdit" />
            </span>
          </span>
        )}
      </Field>
      <SaveStatus
        onRetry={() => {
          name.retry();
          field.current?.focus();
        }}
        onUndo={(previous) => {
          setDraft(undefined);
          props.onChoose(previous);
          field.current?.focus();
        }}
        status={status}
        testId="branding-name"
      />
    </form>
  );
}

/** What the empty name's field says when no other name stands in for it. */
const NAME_PLACEHOLDER = "Your church's name";

/** One of the round buttons in a logo tile's corner: an icon, and its name for assistive technology
 * only. No tag beside it: the icon says enough, and a tag beside one button would cover the other. */
function TileAction(props: {
  readonly label: string;
  readonly icon: ShellIconName;
  readonly tone?: "danger";
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly testId: string;
  readonly buttonRef?: Ref<HTMLButtonElement>;
}): ReactElement {
  return (
    <IconButton
      aria-disabled={props.disabled ? "true" : undefined}
      className="ek-shell-logo-tile__action"
      data-testid={props.testId}
      data-tone={props.tone}
      label={props.label}
      onClick={() => {
        if (!props.disabled) {
          props.onClick();
        }
      }}
      {...(props.buttonRef === undefined ? {} : { ref: props.buttonRef })}
      size="sm"
    >
      <ShellIcon name={props.icon} size={16} />
    </IconButton>
  );
}

/**
 * One logo's tile (ADR 0133), named beneath it with how its latest change went: the logo, centred,
 * and a file dropped anywhere on it. Its buttons float over the logo and never move it. A file it
 * can't use is named beneath both logos, where there is room for the words.
 */
function LogoTile(props: {
  readonly slot: InstallationLogoSlot;
  readonly logo: InstallationLogo | null;
  /** The product's icon stands in for this one (ADR 0144). */
  readonly productIcon: boolean;
  /** Another change is on its way: the logo waits. */
  readonly locked: boolean;
  /** This logo's change on its way. */
  readonly busy: Busy["action"] | undefined;
  readonly chooseRef: RefObject<HTMLButtonElement | null>;
  readonly status: ReactNode;
  readonly onTake: (file: File | undefined) => void;
  readonly onUpload: () => void;
  readonly onRemove: () => void;
}): ReactElement {
  const { locked, logo, productIcon, slot } = props;
  const words = LOGO_SLOT[slot];
  const [dragging, setDragging] = useState(false);

  /** A file dropped on the tile. Always taken from the browser, so a drop while the logo waits never
   * opens the file in place of the Dashboard; then ignored. */
  const drop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setDragging(false);
    if (!locked) {
      props.onTake(event.dataTransfer.files[0]);
    }
  };
  const dragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (!carriesFiles(event)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = locked ? "none" : "copy";
    setDragging(!locked);
  };

  return (
    <div className="ek-shell-logo-slot" data-slot={slot} data-testid={words.testId}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: only a drop target; everything done on it with a keyboard or a pointer is a button inside it. */}
      <div
        className="ek-shell-logo-tile"
        data-busy={props.busy === "upload" ? "true" : undefined}
        data-dragging={dragging ? "true" : undefined}
        data-has-logo={logo === null && !productIcon ? undefined : "true"}
        data-shape={slot === "logo" ? "full" : "compact"}
        data-testid={`${words.testId}-tile`}
        onDragEnter={dragOver}
        onDragLeave={() => setDragging(false)}
        onDragOver={dragOver}
        onDrop={drop}
      >
        {logo === null && !productIcon ? (
          // Never `disabled`, so a file dropped while the logo waits is still caught by the tile
          // (see `drop`).
          <button
            aria-disabled={locked ? "true" : undefined}
            className="ek-shell-logo-tile__empty ek-focusable"
            data-testid={`${words.testId}-choose`}
            onClick={() => {
              if (!locked) {
                props.onUpload();
              }
            }}
            ref={props.chooseRef}
            type="button"
          >
            <ShellIcon name="logoUpload" size={32} />
            <span className="ek-shell-visually-hidden" data-testid={`${words.testId}-choose-label`}>
              {props.busy === "upload" ? "Uploading…" : `Upload ${words.word}`}
            </span>
          </button>
        ) : (
          <>
            {logo === null ? (
              <ProductIcon
                className="ek-shell-logo-tile__product-icon"
                testId={`${words.testId}-product-icon`}
              />
            ) : (
              <img
                alt={words.alt}
                className="ek-shell-logo-tile__image"
                data-testid={`${words.testId}-preview`}
                decoding="async"
                src={logo.url}
              />
            )}
            <span className="ek-shell-logo-tile__actions">
              <TileAction
                buttonRef={props.chooseRef}
                disabled={locked}
                icon="logoChoose"
                label={`Upload ${words.word}`}
                onClick={props.onUpload}
                testId={`${words.testId}-choose`}
              />
              {logo === null ? undefined : (
                <TileAction
                  disabled={locked}
                  icon="logoRemove"
                  label={`Remove ${words.word}`}
                  onClick={props.onRemove}
                  testId={`${words.testId}-remove`}
                  tone="danger"
                />
              )}
            </span>
          </>
        )}
      </div>
      <div className="ek-shell-logo-slot__caption">
        <span className="ek-shell-logo-slot__label">{words.label}</span>
        <span className="ek-shell-save-status" data-testid={`${words.testId}-status`}>
          <span aria-live="polite" className="ek-shell-save-status__words" role="status">
            {props.status}
          </span>
        </span>
      </div>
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
  /** The logo whose upload dialog is open. */
  const [uploading, setUploading] = useState<InstallationLogoSlot | undefined>(undefined);
  const fullInput = useRef<HTMLInputElement>(null);
  const compactInput = useRef<HTMLInputElement>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const fullChoose = useRef<HTMLButtonElement>(null);
  const compactChoose = useRef<HTMLButtonElement>(null);
  const focusOutcome = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const fileInput = (slot: InstallationLogoSlot) => (slot === "logo" ? fullInput : compactInput);
  const chooseButton = (slot: InstallationLogoSlot) =>
    slot === "logo" ? fullChoose : compactChoose;

  // The control that started an action may be gone with it, so focus lands on what happened: a
  // failure at the top of the page, and a saved or removed logo on its tile's upload button, which
  // takes the next one.
  useEffect(() => {
    if (outcome === undefined || !focusOutcome.current) {
      return;
    }
    focusOutcome.current = false;
    if (outcome.kind === "logo-saved" || outcome.kind === "logo-removed") {
      (outcome.slot === "logo" ? fullChoose : compactChoose).current?.focus({
        preventScroll: true,
      });
    } else {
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
        setUploading(undefined);
        show(done(next));
      }
    } catch (caught) {
      const failure = failureOf(caught);
      // A refusal of the file is named on the file, while the page shows it: in the upload dialog
      // while it is open.
      if (mounted.current && refused(failure)) {
        return;
      }
      const copy: ActionFailure = actionFailure(
        failure,
        LOGO_SLOT[action.slot].actions[action.action],
      );
      if (mounted.current) {
        setUploading(undefined);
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

  // The logos wait while any change is on its way, the name's included.
  const logoLocked = busy !== undefined || nameSaving;

  const upload = (slot: InstallationLogoSlot, event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    // Cleared at once, so choosing the same file again is a new choice.
    event.target.value = "";
    take(slot, file);
  };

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
    void run(
      { action: "remove", slot },
      () => removeInstallationLogo(config, slot, logoRevision(view, slot)),
      (next) => ({ kind: "logo-removed", revision: logoRevision(next, slot), slot }),
    );
  };

  const openUpload = (slot: InstallationLogoSlot): void => {
    setLogoError(undefined);
    setUploading(slot);
  };

  const chooseName = (next: string): void => {
    setOutcome(undefined);
    setLogoError(undefined);
    name.choose(next);
  };

  const shown = saved(outcome, view) ? outcome : undefined;
  // What a logo change says about itself, beneath that logo; anything else is said at the top.
  const logoShown =
    shown?.kind === "logo-saved" || shown?.kind === "logo-removed" ? shown : undefined;
  const pageShown = logoShown === undefined ? shown : undefined;
  /** How a logo's latest change went, beside its name beneath its tile. */
  const logoStatus = (slot: InstallationLogoSlot): ReactNode => {
    const { testId } = LOGO_SLOT[slot];
    if (busy?.slot === slot) {
      return <span>{busy.action === "upload" ? "Uploading…" : "Removing…"}</span>;
    }
    if (logoShown?.slot !== slot) {
      return undefined;
    }
    const removed = logoShown.kind === "logo-removed";
    return (
      <span
        className="ek-shell-save-status__saved"
        data-testid={`${testId}-${removed ? "removed" : "saved"}`}
      >
        <ShellIcon name="saved" size={16} />
        {removed ? "Removed" : "Saved"}
      </span>
    );
  };
  // What stands in for a logo once it is removed, as the sidebar and sign-in will show it.
  const removal: { readonly title: string; readonly description: string } | undefined =
    removing === undefined || view === undefined
      ? undefined
      : removing === "logo"
        ? {
            description:
              view.compactLogo === null
                ? "The logo comes off the sign-in page, the sidebar, and everywhere else it shows. To use it again, upload the file again."
                : "The icon shows in its place, on the sign-in page and wherever the sidebar showed the logo. To use it again, upload the file again.",
            title: "Remove the logo?",
          }
        : {
            description:
              view.logo === null
                ? "The icon comes off the sidebar, the sign-in page, and everywhere else it shows. To use it again, upload the file again."
                : "The logo shows in its place, wherever the sidebar showed the icon. To use it again, upload the file again.",
            title: "Remove the icon?",
          };
  const dialogError =
    logoError !== undefined && logoError.slot === uploading ? logoError.text : undefined;

  return (
    <ShellPage testId="settings-section-branding" width="form">
      <PageHeader back={props.back} title={SETTINGS_SECTION_COPY.branding.label} />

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
          description="If the church's name or logos need to change, ask whoever owns this installation."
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
          {/* The name heads the page's settings: a panel of its own, with no heading. */}
          <Panel className="ek-shell-branding-panel ek-shell-branding-name">
            <NameForm
              disabled={busy !== undefined}
              name={name}
              onChoose={chooseName}
              placeholder={shownName(view) ?? NAME_PLACEHOLDER}
              stored={view.name ?? ""}
            />
          </Panel>

          <Panel className="ek-shell-branding-panel" title="Logos">
            <div className="ek-shell-logos" data-testid="branding-logos">
              {LOGO_SLOTS.map((slot) => (
                <input
                  accept="image/png,image/svg+xml,.png,.svg"
                  aria-label={`Upload ${LOGO_SLOT[slot].word}`}
                  className="ek-shell-visually-hidden"
                  data-testid={`${LOGO_SLOT[slot].testId}-file`}
                  disabled={logoLocked}
                  key={slot}
                  onChange={(event) => upload(slot, event)}
                  ref={fileInput(slot)}
                  tabIndex={-1}
                  type="file"
                />
              ))}
              <div className="ek-shell-logos__row">
                {LOGO_SLOTS.map((slot) => (
                  <LogoTile
                    busy={busy?.slot === slot ? busy.action : undefined}
                    chooseRef={chooseButton(slot)}
                    key={slot}
                    locked={logoLocked}
                    logo={view[slot]}
                    onRemove={() => setRemoving(slot)}
                    onTake={(file) => take(slot, file)}
                    onUpload={() => openUpload(slot)}
                    productIcon={slot === "compactLogo" && showsProductIcon(view)}
                    slot={slot}
                    status={logoStatus(slot)}
                  />
                ))}
              </div>
              {logoError === undefined || uploading !== undefined ? undefined : (
                <InlineNotice title="This file can't be used" tone="danger">
                  <span data-testid={`${LOGO_SLOT[logoError.slot].testId}-error`}>
                    {logoError.text}
                  </span>
                </InlineNotice>
              )}
            </div>
          </Panel>
        </>
      )}

      <UploadDialog
        busy={busy?.action === "upload" && busy.slot === uploading}
        {...(dialogError === undefined ? {} : { error: dialogError })}
        onChoose={() => {
          if (uploading !== undefined) {
            fileInput(uploading).current?.click();
          }
        }}
        onDismiss={() => {
          setUploading(undefined);
          setLogoError(undefined);
        }}
        onDrop={(file) => {
          if (uploading !== undefined) {
            take(uploading, file);
          }
        }}
        open={uploading !== undefined && view !== undefined}
        rules="PNG or SVG, up to 256 KB"
        testId="branding-upload"
        title={uploading === "compactLogo" ? "Upload icon" : "Upload logo"}
      />

      <ConfirmationDialog
        busy={busy?.action === "remove"}
        confirmLabel={removing === "compactLogo" ? "Remove icon" : "Remove logo"}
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
