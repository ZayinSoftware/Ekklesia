import { Badge } from "@ekklesia/ui";
import type { ReactElement, ReactNode } from "react";
import type { ModulePeople as People } from "../module-installer-protocol.js";
import { type PeopleSection, peopleCopy } from "./module-people-copy.js";
import { ShellIcon, type ShellIconName } from "./shell-icons.js";

function Sections(props: {
  readonly sections: readonly PeopleSection[];
  readonly testId: string;
  /** Whose word it is, below it. */
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="ek-shell-module-can ek-shell-module-people" data-testid={props.testId}>
      {props.sections.map(({ heading, lines }) => (
        <section key={heading}>
          <h3>{heading}</h3>
          <ul>
            {lines.map(({ badge, id, notes, title }) => (
              <li key={id}>
                <span>
                  {title}
                  {badge === undefined ? undefined : <Badge tone="warning">{badge}</Badge>}
                </span>
                {notes.map((note) => (
                  <small key={note}>{note}</small>
                ))}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {props.children}
    </div>
  );
}

/** What a module says about people, before it is installed or updated (ADR 0156 §8). */
export function ModulePeople(props: {
  readonly people: People | null;
  /** Whether a version is here already, which this one replaces. */
  readonly updates: boolean;
}): ReactElement {
  const { more, notice, sections, summary, word } = peopleCopy(props.people, props.updates);
  const note = (icon: ShellIconName, id: string, text: string | undefined) =>
    text === undefined ? undefined : (
      <p className="ek-shell-module-note" data-testid={`module-change-people-${id}`}>
        <ShellIcon name={icon} size={18} />
        <span>{text}</span>
      </p>
    );
  const whose = word === undefined ? undefined : <small>{word}</small>;
  return (
    <>
      {note("accessNames", "summary", summary)}
      {sections.length === 0 ? undefined : (
        <Sections sections={sections} testId="module-change-people">
          {whose}
        </Sections>
      )}
      {more.length === 0 ? undefined : (
        <details className="ek-shell-module-details" data-testid="module-change-people-more">
          <summary className="ek-focusable">
            <ShellIcon name="disclosure" size={18} />
            More about people
          </summary>
          <Sections sections={more} testId="module-change-people-rest">
            {sections.length === 0 ? whose : undefined}
          </Sections>
        </details>
      )}
      {note("attention", "notice", notice)}
    </>
  );
}
