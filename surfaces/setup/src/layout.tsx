import { Button } from "@ekklesia/ui";
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "./icons.js";

/** A screen's title. Screens replace each other without loading a page, so it says so to a screen reader. */
export function Title(props: { readonly children: string }): ReactElement {
  const heading = useRef<HTMLHeadingElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new title is a new screen
  useEffect(() => {
    window.scrollTo(0, 0);
    if (!heading.current?.closest("main")?.contains(document.activeElement)) {
      heading.current?.focus();
    }
  }, [props.children]);
  return (
    <h1 ref={heading} tabIndex={-1}>
      {props.children}
    </h1>
  );
}

/** A screen of its own: a card in the middle, or the whole page on a phone. */
export function Card(props: {
  readonly title: string;
  /** Something that took a while, and is done. */
  readonly done?: boolean;
  readonly children?: ReactNode;
}): ReactElement {
  return (
    <main className="setup-page">
      <section className="setup-card">
        {props.done && (
          <span className="setup-seal">
            <Icon name="done" size={28} />
          </span>
        )}
        <Title>{props.title}</Title>
        {props.children}
      </section>
    </main>
  );
}

/** One of the numbered steps: beside them on a computer, under a bar on a phone. A card without any. */
export function Step(props: {
  readonly steps: readonly string[];
  readonly current: string;
  readonly title: string;
  readonly children?: ReactNode;
}): ReactElement {
  const { steps } = props;
  if (steps.length === 0) {
    return <Card title={props.title}>{props.children}</Card>;
  }
  const at = steps.indexOf(props.current);
  return (
    <div className="setup-steps">
      <nav aria-label="Steps">
        <ol className="setup-rail">
          {steps.map((step, index) => (
            <li
              aria-current={index === at ? "step" : undefined}
              data-done={index < at || undefined}
              key={step}
            >
              <span className="setup-rail__number">
                {index < at ? <Icon name="done" size={15} /> : index + 1}
              </span>
              <span className="setup-rail__name">{step}</span>
            </li>
          ))}
        </ol>
        <p className="setup-count">
          {at + 1} of {steps.length}
        </p>
      </nav>
      <main className="setup-main">
        <div className="setup-column">
          <Title>{props.title}</Title>
          {props.children}
        </div>
      </main>
    </div>
  );
}

/** What goes on, at the bottom of a phone's screen. */
export function Actions(props: { readonly children: ReactNode }): ReactElement {
  return <div className="setup-actions">{props.children}</div>;
}

export interface Choice<Value extends string> {
  readonly value: Value;
  readonly icon: IconName;
  readonly title: string;
  readonly hint?: string;
  /** One that is not there yet: its hint says so. */
  readonly later?: boolean;
}

/** One of a few, each a card. */
export function Choices<Value extends string>(props: {
  readonly label: string;
  readonly choices: readonly Choice<Value>[];
  readonly value: Value | undefined;
  readonly choose: (value: Value) => void;
}): ReactElement {
  return (
    <fieldset className="setup-choices">
      <legend className="ek-visually-hidden">{props.label}</legend>
      {props.choices.map(({ hint, icon, later, title, value }) => (
        <label className="setup-choice" key={value}>
          <Icon name={icon} size={24} />
          <Words hint={hint} title={title} />
          <input
            checked={props.value === value}
            className="ek-radio__input ek-focusable"
            disabled={later}
            name="choice"
            onChange={() => props.choose(value)}
            type="radio"
            value={value}
          />
        </label>
      ))}
    </fieldset>
  );
}

/** Where somebody can go, each a card. */
export function Doors<Value extends string>(props: {
  readonly doors: readonly Choice<Value>[];
  readonly open: (value: Value) => void;
}): ReactElement {
  return (
    <div className="setup-choices">
      {props.doors.map(({ hint, icon, title, value }) => (
        <button
          className="setup-choice setup-choice--door ek-focusable"
          key={value}
          onClick={() => props.open(value)}
          type="button"
        >
          <Icon name={icon} size={24} />
          <Words hint={hint} title={title} />
          <Icon name="goes" />
        </button>
      ))}
    </div>
  );
}

function Words(props: {
  readonly hint?: string | undefined;
  readonly title: string;
}): ReactElement {
  return (
    <span className="setup-choice__words">
      <span className="setup-choice__title">{props.title}</span>
      {props.hint === undefined ? undefined : (
        <span className="setup-choice__hint">{props.hint}</span>
      )}
    </span>
  );
}

/** One thing there is: a backup, a server, an address. */
export function Panel(props: {
  readonly children?: ReactNode;
  readonly hint?: string | undefined;
  readonly icon: IconName;
  readonly title: string;
}): ReactElement {
  return (
    <div className="setup-panel setup-thing">
      <Icon name={props.icon} size={24} />
      <Words hint={props.hint} title={props.title} />
      {props.children}
    </div>
  );
}

/** Lines to copy: into a file of the church's, or a server's terminal. */
export function Copy(props: {
  readonly label: string;
  readonly text: string;
  readonly big?: boolean;
}): ReactElement {
  const { big, label, text } = props;
  const [copied, setCopied] = useState(false);
  return (
    <Button
      aria-label={`${copied ? "Copied" : "Copy"}: ${label}`}
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => setCopied(true),
          () => setCopied(false),
        )
      }
      {...(big ? { size: "lg" } : {})}
      variant={big ? "secondary" : "quiet"}
    >
      {big && <Icon name={copied ? "done" : "copy"} size={18} />}
      {copied ? "Copied" : "Copy"}
    </Button>
  );
}

/** Something that went wrong: what, what now, and the installer's own words for whoever helps. */
export function Problem(props: {
  readonly title: string;
  readonly advice: ReactNode;
  readonly details?: string | undefined;
}): ReactElement {
  return (
    <div className="setup-panel setup-problem" role="alert">
      <p className="setup-problem__title">
        <Icon name="trouble" />
        {props.title}
      </p>
      <p>{props.advice}</p>
      {props.details === undefined ? undefined : (
        <details>
          <summary className="ek-focusable">Details</summary>
          <p className="setup-problem__details">{props.details}</p>
        </details>
      )}
    </div>
  );
}
