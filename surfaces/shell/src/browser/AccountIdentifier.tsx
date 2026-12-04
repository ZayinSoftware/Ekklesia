import { Button, CopyField } from "@ekklesia/ui";
import { type ReactElement, useId, useState } from "react";
import { hasHiddenCharacters, visibleIdentifierParts } from "../visible-identifier.js";

/**
 * An Account identifier shown safely (ADR 0099 decision 7): every character that prints nothing,
 * or controls layout, as its code point in a marked box, never raw, so nothing misleads the eye.
 * Always left to right and isolated, so the text around it can't reorder it. The display is never
 * the identifier: nothing reads it back.
 */
export function VisibleAccountId(props: {
  readonly value: string;
  readonly "data-testid"?: string;
}): ReactElement {
  return (
    <span className="ek-shell-visible-id" data-testid={props["data-testid"]} dir="ltr">
      {visibleIdentifierParts(props.value).map((part, index) =>
        part.kind === "text" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts are a fixed rendering of one value.
          <span key={index}>{part.text}</span>
        ) : (
          <span
            className="ek-shell-hidden-character"
            data-code-point={part.codePoint}
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts are a fixed rendering of one value.
            key={index}
          >
            {part.codePoint}
          </span>
        ),
      )}
    </span>
  );
}

type CopyState = "idle" | "copied" | "failed";

/**
 * An Account ID with a copy button (ADR 0097 design §12, ADR 0099 decision 7). An identifier
 * holding nothing hidden is `CopyField` itself, shown and copied exactly. One that does is shown
 * safely, and the button still copies the exact identifier, which the field says: what is shown is
 * then not what is copied, so the shown text can't be selected by hand either.
 */
export function AccountIdField(props: {
  readonly label: string;
  readonly value: string;
  readonly "data-testid"?: string;
}): ReactElement {
  const labelId = useId();
  const noteId = useId();
  const [state, setState] = useState<CopyState>("idle");
  if (!hasHiddenCharacters(props.value)) {
    return (
      <CopyField
        {...(props["data-testid"] === undefined ? {} : { "data-testid": props["data-testid"] })}
        label={props.label}
        value={props.value}
      />
    );
  }
  return (
    <fieldset
      aria-describedby={noteId}
      aria-labelledby={labelId}
      className="ek-copy-field ek-shell-account-id-field"
      data-testid={props["data-testid"]}
    >
      <span className="ek-copy-field__label" id={labelId}>
        {props.label}
      </span>
      <div className="ek-copy-field__row">
        <code className="ek-copy-field__value ek-shell-account-id-value">
          <VisibleAccountId value={props.value} />
        </code>
        <Button
          aria-label={`Copy ${props.label}`}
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
          Copy
        </Button>
      </div>
      <span className="ek-shell-access-note" id={noteId}>
        Characters that don't print are shown as codes. Copy copies the exact ID.
      </span>
      <span aria-live="polite" className="ek-copy-field__status">
        {state === "copied"
          ? "Copied the exact ID."
          : state === "failed"
            ? "This browser couldn't copy it."
            : ""}
      </span>
    </fieldset>
  );
}
