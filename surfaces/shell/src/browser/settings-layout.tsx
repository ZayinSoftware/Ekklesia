import { Button } from "@ekklesia/ui";
import type { ReactElement, ReactNode } from "react";
import type { AutosaveStatus } from "./autosave-field.js";
import { ShellIcon } from "./shell-icons.js";

/**
 * The shell's own page framing (DESIGN.md §4.1): how wide a page's content runs, and the parts a
 * Settings page is made of. Settings → Branding is the first page built from them; the others adopt
 * them as they are next changed.
 *
 * A page is aligned to the start of the page region, whatever its width, so its title never moves
 * when someone goes from one Settings page to another: only how far the content reaches changes.
 */

/**
 * How far a page's content reaches.
 *
 * - `form`: a page of settings, fields and choices. Wide enough for two fields side by side, never so
 *   wide that a field or a card stretches past what it holds.
 * - `wide`: a page of settings whose choices are pictures side by side, such as Branding's five
 *   sidebar choices: as wide as five can be read in one row, where the window has the room. Its
 *   fields keep a form's width of their own.
 * - `full`: the whole page region, for lists, tables and anything laid out by its own content.
 */
export type ShellPageWidth = "form" | "wide" | "full";

export function ShellPage(props: {
  readonly width?: ShellPageWidth;
  readonly testId?: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div
      className="ek-shell-page"
      data-page-width={props.width ?? "full"}
      data-testid={props.testId}
    >
      {props.children}
    </div>
  );
}

/**
 * One group of related settings on a page: a heading the page's title outranks, an optional sentence
 * that says what the heading can't, and the settings. A divider sets it off from what is above it; it
 * is not a card, so a group of two fields isn't drawn as a box of its own.
 */
export function SettingsSection(props: {
  /** The heading's id, for a control the section's words should describe. */
  readonly id: string;
  readonly title: string;
  /** One short sentence, or nothing (DESIGN.md §2.9). Its id is the section's id + `-description`. */
  readonly description?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <section
      aria-labelledby={props.id}
      className="ek-shell-settings-section"
      data-testid={props.testId}
    >
      <div className="ek-shell-settings-section__header">
        <h2 className="ek-shell-settings-section__title" id={props.id}>
          {props.title}
        </h2>
        {props.description === undefined ? undefined : (
          <p className="ek-shell-settings-section__description" id={`${props.id}-description`}>
            {props.description}
          </p>
        )}
      </div>
      {props.children}
    </section>
  );
}

/**
 * Where a setting that saves itself says how that went, right beneath it (DESIGN.md §7.6): Saving…,
 * then Saved with Undo, or Failed to save with the reason and Retry. Its line keeps its height when
 * it is empty, so nothing below it moves as the words come and go. Saved never shows before the
 * server has stored the change: it is the status `useAutosavedField` gives once it has.
 *
 * The words are announced as they change (`role="status"`); the buttons are not part of them.
 */
export function SaveStatus<Value>(props: {
  readonly status: AutosaveStatus<Value>;
  /** The test ids' stem: `<stem>-status`, `-saving`, `-saved`, `-failed`, `-undo`, `-retry`. */
  readonly testId: string;
  readonly onUndo: (value: Value) => void;
  readonly onRetry: () => void;
  /** What the line says while this setting has nothing to report, such as how a setting that shares
   * the line went. */
  readonly idle?: ReactNode;
}): ReactElement {
  const { status, testId } = props;
  return (
    <div className="ek-shell-save-status" data-testid={`${testId}-status`}>
      <span aria-live="polite" className="ek-shell-save-status__words" role="status">
        {status.kind === "saving" ? (
          <span data-testid={`${testId}-saving`}>Saving…</span>
        ) : status.kind === "saved" ? (
          <span className="ek-shell-save-status__saved" data-testid={`${testId}-saved`}>
            <ShellIcon name="saved" size={16} />
            Saved
          </span>
        ) : status.kind === "failed" ? (
          <span className="ek-shell-save-status__failed">
            <strong>Failed to save.</strong>{" "}
            <span data-testid={`${testId}-failed`}>{status.copy.text}</span>
          </span>
        ) : status.kind === "idle" ? (
          props.idle
        ) : undefined}
      </span>
      {status.kind === "saved" && status.undo !== undefined ? (
        <Button
          data-testid={`${testId}-undo`}
          onClick={() => {
            if (status.undo !== undefined) {
              props.onUndo(status.undo);
            }
          }}
          size="sm"
          variant="quiet"
        >
          Undo
        </Button>
      ) : status.kind === "failed" ? (
        <Button data-testid={`${testId}-retry`} onClick={props.onRetry} size="sm">
          Retry
        </Button>
      ) : undefined}
    </div>
  );
}
