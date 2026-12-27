import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactElement,
  ReactNode,
  Ref,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";
import { useId } from "react";
import { classNames } from "./class-names.js";

/**
 * The foundational interactive elements.
 *
 * Each one is a thin, accessible shell over the real HTML element rather than a re-implementation of
 * it: a `Button` is a `<button>`, a `TextInput` is an `<input>`, and every native attribute a caller
 * needs — `type`, `name`, `autoComplete`, `aria-*`, `onChange` — passes straight through. That is
 * deliberate. A component library that reinvents the control is a component library that has to
 * reinvent focus, keyboard behaviour, form association, and assistive-technology semantics too, and
 * it always gets some of them wrong.
 */

export type EkklesiaButtonVariant = "primary" | "secondary" | "quiet" | "danger";
export type EkklesiaControlSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: EkklesiaButtonVariant;
  readonly size?: EkklesiaControlSize;
  readonly ref?: Ref<HTMLButtonElement>;
}

/**
 * `type` defaults to `"button"`, not the HTML default of `"submit"`.
 *
 * A button inside a form that submits it by accident is one of the most common and most confusing
 * UI defects there is. A caller that genuinely wants a submit button says so.
 */
export function Button(props: ButtonProps): ReactElement {
  const { className, size = "md", variant = "secondary", type = "button", ...rest } = props;
  return (
    <button
      {...rest}
      className={classNames(
        "ek-button",
        "ek-focusable",
        `ek-button--${variant}`,
        size === "md" ? undefined : `ek-button--${size}`,
        className,
      )}
      type={type}
    />
  );
}

export interface IconButtonProps extends ButtonProps {
  /** Required: an icon-only control with no accessible name is unusable with a screen reader. */
  readonly label: string;
}

export function IconButton(props: IconButtonProps): ReactElement {
  const { className, label, ...rest } = props;
  return (
    <Button {...rest} aria-label={label} className={classNames("ek-icon-button", className)} />
  );
}

export interface FieldProps {
  readonly label: ReactNode;
  readonly hint?: ReactNode;
  /** When present the field is invalid: the message is rendered with the danger status symbol and
   * announced politely, and the control is wired to it through `aria-describedby`. */
  readonly error?: ReactNode;
  readonly className?: string;
  /**
   * The control. Receives the generated `id`, `aria-describedby`, and `aria-invalid` so a caller
   * never has to invent identifiers or remember to associate the label — the two things hand-rolled
   * form markup gets wrong most often.
   */
  readonly children: (control: {
    readonly id: string;
    readonly "aria-describedby": string | undefined;
    readonly "aria-invalid": boolean | undefined;
  }) => ReactNode;
}

export function Field(props: FieldProps): ReactElement {
  const generatedId = useId();
  const hintId = `${generatedId}-hint`;
  const errorId = `${generatedId}-error`;
  const describedBy =
    [props.error === undefined ? undefined : errorId, props.hint === undefined ? undefined : hintId]
      .filter((value): value is string => value !== undefined)
      .join(" ") || undefined;

  return (
    <div className={classNames("ek-field", props.className)}>
      <label className="ek-field__label" htmlFor={generatedId}>
        {props.label}
      </label>
      {props.children({
        "aria-describedby": describedBy,
        "aria-invalid": props.error === undefined ? undefined : true,
        id: generatedId,
      })}
      {props.hint === undefined ? undefined : (
        <span className="ek-field__hint" id={hintId}>
          {props.hint}
        </span>
      )}
      {props.error === undefined ? undefined : (
        <span className="ek-field__error" id={errorId} role="alert">
          {props.error}
        </span>
      )}
    </div>
  );
}

export interface TextInputProps extends InputHTMLAttributes<HTMLInputElement> {
  readonly ref?: Ref<HTMLInputElement>;
}

export function TextInput(props: TextInputProps): ReactElement {
  const { className, type = "text", ...rest } = props;
  return (
    <input {...rest} className={classNames("ek-control", "ek-focusable", className)} type={type} />
  );
}

export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  readonly ref?: Ref<HTMLTextAreaElement>;
}

/** Text of more than one line, such as a message or a description. It opens `rows` lines tall (four
 * unless the caller says), and a person can drag it taller, never wider than its field. */
export function TextArea(props: TextAreaProps): ReactElement {
  const { className, rows = 4, ...rest } = props;
  return (
    <textarea
      {...rest}
      className={classNames("ek-control", "ek-control--multiline", "ek-focusable", className)}
      rows={rows}
    />
  );
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  readonly ref?: Ref<HTMLSelectElement>;
}

export function Select(props: SelectProps): ReactElement {
  const { className, ...rest } = props;
  return <select {...rest} className={classNames("ek-control", "ek-focusable", className)} />;
}

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  readonly label: ReactNode;
  readonly ref?: Ref<HTMLInputElement>;
}

export function Checkbox(props: CheckboxProps): ReactElement {
  const { className, label, ...rest } = props;
  return (
    <label className={classNames("ek-checkbox", className)}>
      <input {...rest} className="ek-checkbox__input ek-focusable" type="checkbox" />
      <span>{label}</span>
    </label>
  );
}
