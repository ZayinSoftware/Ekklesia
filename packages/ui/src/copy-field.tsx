import { type ReactElement, useId, useState } from "react";
import { classNames } from "./class-names.js";
import { Button } from "./controls.js";

export interface CopyFieldProps {
  /** What the value is ("Account ID"), shown above it and naming the button. */
  readonly label: string;
  /** The exact text to show and copy. Rendered as text, never markup. */
  readonly value: string;
  /** The button's visible text. "Copy" by default. */
  readonly copyLabel?: string;
  readonly className?: string;
  readonly "data-testid"?: string;
}

type CopyState = "idle" | "copied" | "failed";

/**
 * A value shown exactly, with a button that copies it (ADR 0097 design §12): an identifier under
 * Technical details, and later a host command. It only copies text: nothing is executed.
 *
 * - **The clipboard is the clicked button's own window's** (`ownerDocument.defaultView`), never a
 *   browser global, so it works inside a module's isolated root (ADR 0040) and touches nothing at
 *   import.
 * - **Where the clipboard is missing** (a page not served over HTTPS, or a browser that refuses), it
 *   says so and the value stays selectable, so it can be copied by hand.
 * - **The value is text**, in the monospace token on the sunken surface with a visible border in
 *   both schemes and in forced colours, wrapping anywhere so a long value never pushes a phone
 *   sideways. A polite live region says whether it was copied.
 */
export function CopyField(props: CopyFieldProps): ReactElement {
  const labelId = useId();
  const [state, setState] = useState<CopyState>("idle");
  const copyLabel = props.copyLabel ?? "Copy";
  return (
    // A fieldset is the element for a named group: the label names the value and its button together.
    <fieldset
      aria-labelledby={labelId}
      className={classNames("ek-copy-field", props.className)}
      data-testid={props["data-testid"]}
    >
      <span className="ek-copy-field__label" id={labelId}>
        {props.label}
      </span>
      <div className="ek-copy-field__row">
        <code className="ek-copy-field__value">{props.value}</code>
        <Button
          aria-label={`${copyLabel} ${props.label}`}
          onClick={(event) => {
            const clipboard = event.currentTarget.ownerDocument.defaultView?.navigator.clipboard;
            if (clipboard === undefined || typeof clipboard.writeText !== "function") {
              setState("failed");
              return;
            }
            clipboard.writeText(props.value).then(
              () => setState("copied"),
              () => setState("failed"),
            );
          }}
          size="sm"
          type="button"
          variant="secondary"
        >
          {copyLabel}
        </Button>
      </div>
      <span aria-live="polite" className="ek-copy-field__status">
        {state === "copied"
          ? "Copied."
          : state === "failed"
            ? "This browser couldn't copy it. Select the text and copy it instead."
            : ""}
      </span>
    </fieldset>
  );
}
