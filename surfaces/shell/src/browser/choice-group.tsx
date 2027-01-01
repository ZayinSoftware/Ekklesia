import { designToken } from "@ekklesia/design-tokens";
import { type ReactElement, useId } from "react";
import { ShellIcon } from "./shell-icons.js";

export interface ChoiceOption<Value extends string> {
  readonly value: Value;
  readonly label: string;
  /** Only where the label doesn't already say it all. */
  readonly description?: string;
}

/**
 * One choice as a native radio group: a `<fieldset>` named by its `<legend>`, each option a real
 * `<input type="radio">` with its label and description. Arrow keys move between options, as the
 * browser already does for a radio group, and the chosen option is marked by the radio itself and by
 * weight, never by colour alone. Each row is a full-width touch target. Used by Appearance.
 */
export function ChoiceGroup<Value extends string>(props: {
  readonly name: string;
  readonly legend: string;
  readonly description: string;
  readonly options: readonly ChoiceOption<Value>[];
  readonly value: Value;
  readonly onChange: (value: Value) => void;
  /** The group's test id; each option's is this, a hyphen, and its value. */
  readonly testId: string;
  readonly disabled?: boolean;
  /** The legend names the group for assistive technology alone, where a heading above already says
   * it on screen. */
  readonly legendHidden?: boolean;
}): ReactElement {
  const descriptionId = useId();
  return (
    <fieldset
      aria-describedby={descriptionId}
      className="ek-shell-choice-group"
      data-testid={props.testId}
      disabled={props.disabled}
    >
      <legend
        className={
          props.legendHidden === true
            ? "ek-shell-choice-group__legend ek-shell-visually-hidden"
            : "ek-shell-choice-group__legend"
        }
      >
        {props.legend}
      </legend>
      <p className="ek-shell-choice-group__description" id={descriptionId}>
        {props.description}
      </p>
      <div className="ek-shell-choice-group__options">
        {props.options.map((option) => {
          const checked = option.value === props.value;
          return (
            <label
              className="ek-shell-choice"
              data-checked={checked ? "true" : undefined}
              data-testid={`${props.testId}-${option.value}`}
              key={option.value}
              style={{ minHeight: designToken("control.height-lg") }}
            >
              <input
                checked={checked}
                className="ek-radio__input ek-shell-choice__input ek-focusable"
                name={props.name}
                onChange={() => props.onChange(option.value)}
                type="radio"
                value={option.value}
              />
              <span className="ek-shell-choice__copy">
                <span className="ek-shell-choice__label">{option.label}</span>
                {option.description === undefined ? undefined : (
                  <span className="ek-shell-choice__description">{option.description}</span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * One choice between a few options with short names, such as what the top of the sidebar shows: the
 * same native radio group as {@link ChoiceGroup}, each option a pill holding its name. The arrow keys
 * move between them as in any radio group; the radio itself is not drawn, and the whole pill is the
 * target. The chosen pill is filled with the accent and has a check before its name, so it is never
 * marked by colour alone.
 *
 * The pills sit two to a row, each as wide as the other, and an odd last one takes the whole row.
 *
 * `look="segments"` draws two of them as one control in a window (DESIGN.md P6): the chosen side has the
 * lighter selected colour and an edge, so that it doesn't compete with the window's main button.
 */
export function PillChoiceGroup<Value extends string>(props: {
  readonly name: string;
  readonly legend: string;
  /** The ids of words already on screen that describe the group. */
  readonly describedBy?: string;
  readonly options: readonly ChoiceOption<Value>[];
  readonly value: Value;
  readonly onChange: (value: Value) => void;
  /** The group's test id; each option's is this, a hyphen, and its value. */
  readonly testId: string;
  readonly disabled?: boolean;
  readonly look?: "pills" | "segments";
}): ReactElement {
  const segments = props.look === "segments";
  return (
    <fieldset
      aria-describedby={props.describedBy}
      className={
        segments
          ? "ek-shell-choice-group ek-shell-pill-choices ek-shell-pill-choices--segments"
          : "ek-shell-choice-group ek-shell-pill-choices"
      }
      data-testid={props.testId}
      disabled={props.disabled}
    >
      <legend className="ek-shell-choice-group__legend ek-shell-visually-hidden">
        {props.legend}
      </legend>
      <div className="ek-shell-pill-choices__options">
        {props.options.map((option) => {
          const checked = option.value === props.value;
          return (
            <label
              className="ek-shell-pill-choice"
              data-checked={checked ? "true" : undefined}
              data-testid={`${props.testId}-${option.value}`}
              key={option.value}
            >
              <input
                checked={checked}
                className="ek-shell-pill-choice__input ek-shell-visually-hidden"
                name={props.name}
                onChange={() => props.onChange(option.value)}
                type="radio"
                value={option.value}
              />
              {checked && !segments ? <ShellIcon name="selectedChoice" size={16} /> : undefined}
              <span className="ek-shell-pill-choice__label">{option.label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
