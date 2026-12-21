import { designToken } from "@ekklesia/design-tokens";
import { type ReactElement, type ReactNode, useId } from "react";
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

export interface VisualChoiceOption<Value extends string> extends ChoiceOption<Value> {
  /** A picture of what the option does. Decorative: the label names the option, so the picture is
   * hidden from assistive technology. */
  readonly preview: ReactNode;
  /** A short line under the label, only while something about this option needs saying now. */
  readonly note?: string;
}

/**
 * One choice between options that are easier to see than to describe, such as what the sidebar
 * shows: the same native radio group as {@link ChoiceGroup}, with each option a card holding a
 * picture of it, inset on a surface of its own, and its label beneath. The arrow keys move between
 * them as in any radio group; the radio itself is not drawn, and the whole card is the target. The
 * chosen card is marked by an accent edge and a check beside its label, so never by colour alone.
 *
 * Its cards sit all in one row where there is room for each to be read, and otherwise in even rows
 * (four as two and two, five as three and two, then two to a row), and one under another where even
 * two would squeeze the pictures: the group measures its own width, not the window's, so it fits a
 * page beside an open or collapsed sidebar alike.
 */
export function VisualChoiceGroup<Value extends string>(props: {
  readonly name: string;
  readonly legend: string;
  /** The ids of words already on screen that describe the group, such as its section's sentence. */
  readonly describedBy?: string;
  readonly options: readonly VisualChoiceOption<Value>[];
  readonly value: Value;
  readonly onChange: (value: Value) => void;
  /** The group's test id; each option's is this, a hyphen, and its value. */
  readonly testId: string;
  readonly disabled?: boolean;
}): ReactElement {
  return (
    <fieldset
      aria-describedby={props.describedBy}
      className="ek-shell-choice-group ek-shell-visual-choices"
      data-testid={props.testId}
      disabled={props.disabled}
    >
      <legend className="ek-shell-choice-group__legend ek-shell-visually-hidden">
        {props.legend}
      </legend>
      <div className="ek-shell-visual-choices__options" data-count={props.options.length}>
        {props.options.map((option) => {
          const checked = option.value === props.value;
          return (
            <label
              className="ek-shell-visual-choice"
              data-checked={checked ? "true" : undefined}
              data-testid={`${props.testId}-${option.value}`}
              key={option.value}
            >
              <input
                checked={checked}
                className="ek-shell-visual-choice__input ek-shell-visually-hidden"
                name={props.name}
                onChange={() => props.onChange(option.value)}
                type="radio"
                value={option.value}
              />
              <span aria-hidden="true" className="ek-shell-visual-choice__preview">
                {option.preview}
              </span>
              <span className="ek-shell-visual-choice__caption">
                <span className="ek-shell-visual-choice__label">{option.label}</span>
                {checked ? (
                  <span className="ek-shell-visual-choice__check">
                    <ShellIcon name="selectedChoice" size={18} />
                  </span>
                ) : undefined}
                {option.note === undefined ? undefined : (
                  <span className="ek-shell-visual-choice__note">{option.note}</span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
