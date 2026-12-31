import type {
  KnownKind,
  KnownService,
  KnownTask,
  ModulePeople,
  NamedKind,
  PeoplePart,
} from "../module-installer-protocol.js";

/**
 * How a module's window words what the module says about people (ADR 0156 §8): short, and with nothing new
 * left out. Before an update, what is new comes first and the rest is folded away. The names, the purposes
 * and the places are the module's own words.
 */

export interface PeopleLine {
  readonly id: string;
  readonly title: string;
  readonly notes: readonly string[];
  readonly badge?: "New" | "Changed" | "No longer";
}

export interface PeopleSection {
  readonly heading: string;
  readonly lines: readonly PeopleLine[];
}

export interface PeopleCopy {
  /** What there is to say before the lists, or in place of them. */
  readonly summary: string | undefined;
  readonly sections: readonly PeopleSection[];
  /** Folded away. */
  readonly more: readonly PeopleSection[];
  /** Whose word this is. */
  readonly word: string | undefined;
  readonly notice: string | undefined;
}

export const PEOPLE_COPY = Object.freeze({
  none: "It says that it keeps no records about people.",
  nothingNew: "Nothing new about people.",
  notSaidBefore: "The version you have doesn’t say what it knows about people. This one does:",
  unsaid: "It doesn’t say whether it knows anything about people.",
  word: "The module says this itself. Not all of it can be checked.",
  wordAndChildren:
    "The module says this itself, and that none of it is about children. Not all of it can be checked.",
});

const list = (words: readonly string[]) =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** Short facts on one line. */
const facts = (...said: readonly (string | undefined)[]) =>
  said.filter((fact) => fact !== undefined).join(" · ");

/** "Contact details", or "Name (People)" when it is another module's. */
const kindName = ({ module, name }: NamedKind) => (module === null ? name : `${name} (${module})`);

function forDays(days: number): string {
  if (days % 365 !== 0) return days === 1 ? "one day" : `${days} days`;
  return days === 365 ? "one year" : `${days / 365} years`;
}

/** Who can see it from now on, before an update that gives somebody more to see. */
function whoSees(readBy: KnownKind["readBy"]): string {
  if (readBy === null) return "Nobody can see it until you give someone access.";
  if (readBy.everyone) return "Everyone who signs in can see it.";
  if (readBy.people === 0) return "Only owners can see it now.";
  return readBy.people === 1
    ? "One person can see it now."
    : `${readBy.people} people can see it now.`;
}

function line(
  said: { readonly changes: readonly string[]; readonly id: string },
  title: string,
  ...notes: readonly (string | undefined)[]
): PeopleLine {
  const { changes, id } = said;
  return {
    ...(changes.length === 0
      ? {}
      : {
          badge: changes.includes("new")
            ? "New"
            : changes.includes("ended")
              ? "No longer"
              : "Changed",
        }),
    id,
    notes: notes.filter((note): note is string => note !== undefined && note !== ""),
    title,
  };
}

const CLASSES = Object.freeze({
  personal: "ordinary",
  safeguarding: "safeguarding",
  sensitive: "sensitive",
});

function kindLine(kind: KnownKind, updates: boolean): PeopleLine {
  const { changes, copyOf, dataClass, days, purpose, recordedLike } = kind;
  const now = (change: string) => changes.includes(change);
  const kept =
    days === null
      ? "until someone deletes it"
      : days === 0
        ? "only while needed"
        : `for ${forDays(days)}`;
  const from = copyOf && `opied from ${copyOf.module ?? kindName(copyOf)}`;
  return line(
    kind,
    kind.name,
    now("purpose") ? `New purpose: ${purpose}` : purpose,
    facts(
      now("class")
        ? `Now ${CLASSES[dataClass]}`
        : { personal: undefined, safeguarding: "Safeguarding", sensitive: "Sensitive" }[dataClass],
      `${now("period") ? "Now kept" : "Kept"} ${kept}`,
      from === null ? undefined : now("copy") ? `Now c${from}` : `C${from}`,
    ),
    recordedLike === null
      ? now("history")
        ? "Now shorter: how long who opens it stays on record."
        : undefined
      : `${now("history") ? "New: who" : "Who"} opens it stays on record longer.`,
    now("required") ? "People can’t leave it out any more." : undefined,
    updates && (now("new") || now("permission")) ? whoSees(kind.readBy) : undefined,
  );
}

function countries(codes: readonly string[] | null): string {
  if (codes === null) return "Country unknown";
  const names = new Intl.DisplayNames(undefined, { type: "region" });
  return `In ${list(codes.map((code) => names.of(code) ?? code))}`;
}

function serviceLine(service: KnownService): PeopleLine {
  const { alsoLearns, changes, keeps, purpose, receives } = service;
  const gets = `${changes.includes("receives") ? "Now gets" : "Gets"}: ${list(receives.map(kindName))}`;
  return line(
    service,
    service.name,
    purpose,
    ...(receives.length === 0
      ? ["Gets nothing about people."]
      : [
          gets,
          facts(
            countries(service.countries),
            keeps === null || keeps === "unknown"
              ? "How long it keeps it is unknown"
              : `Keeps it: ${keeps}`,
          ),
        ]),
    alsoLearns === null ? undefined : `Also learns: ${alsoLearns}`,
    changes.includes("required") ? "The module no longer works without it." : undefined,
  );
}

const EFFECTS: Readonly<Record<string, string>> = Object.freeze({
  device: "Kept on a device",
  export: "Saved as a file",
  module: "Given to another module",
  print: "Printed",
  show: "Shown",
  use: "Used, not shown",
});

function taskLine(task: KnownTask): PeopleLine {
  const effect =
    task.service === null ? (EFFECTS[task.effect] ?? task.effect) : `Sent to ${task.service}`;
  return line(
    task,
    task.name,
    list(task.kinds.map(kindName)),
    task.changes.includes("effect") ? `New: ${effect}` : effect,
  );
}

type Part = PeopleSection & {
  /** Read before an install without unfolding anything. */ readonly first?: true;
};

/** Every part, with what is no longer in it below what is. */
function partsOf(people: ModulePeople, updates: boolean): readonly Part[] {
  const part = (
    of: PeoplePart,
    heading: string,
    said: readonly PeopleLine[],
    more: Pick<Part, "first"> = {},
  ): Part => ({
    ...more,
    heading,
    lines: [
      ...said,
      ...people.ended.filter((gone) => gone.part === of).map((gone) => line(gone, kindName(gone))),
    ],
  });
  const first = { first: true } as const;
  return [
    part(
      "kinds",
      "It knows about people",
      people.kinds.map((kind) => kindLine(kind, updates)),
      first,
    ),
    part("services", "It connects to", people.services.map(serviceLine), first),
    part(
      "content",
      "People can appear in",
      people.content.map((place) =>
        line(
          place,
          place.name,
          place.changes.includes("where") ? `Now: ${place.where}` : place.where,
        ),
      ),
      first,
    ),
    part("tasks", "What it does with it", people.tasks.map(taskLine)),
    part(
      "passesOn",
      "It also shows, from other modules",
      people.passesOn.map((kind) => line(kind, kindName(kind))),
    ),
    part(
      "searched",
      "Used to find people",
      people.searched.map((field) =>
        line(field, field.name, `A match shows: ${list(field.kinds.map(kindName))}`),
      ),
    ),
    part(
      "readable",
      "Stored without encryption",
      people.readable.map((stored) =>
        line(stored, stored.name, stored.asks ? "Only if you allow it." : undefined),
      ),
    ),
    part(
      "aboutNobody",
      "Tables that it says are about nobody",
      people.aboutNobody.map((table) => line(table, table.name)),
    ),
  ];
}

/** The parts with the lines that `keep` says; a part without any isn't there. */
const sectionsOf = (
  parts: readonly Part[],
  keep: (line: PeopleLine, part: Part) => boolean,
): readonly PeopleSection[] =>
  parts.flatMap((part) => {
    const lines = part.lines.filter((line) => keep(line, part));
    return lines.length === 0 ? [] : [{ heading: part.heading, lines }];
  });

/** `updates`: a version is here already, which this one replaces. */
export function peopleCopy(people: ModulePeople | null, updates: boolean): PeopleCopy {
  if (people === null) {
    const nothing = { more: [], notice: undefined, sections: [], word: undefined };
    return { ...nothing, summary: PEOPLE_COPY.unsaid };
  }
  const parts = partsOf(people, updates);
  const isNew = ({ badge }: PeopleLine) => badge !== undefined;
  // Beside nothing to compare it with, that everything is new says nothing.
  const [sections, more] = people.compared
    ? [sectionsOf(parts, isNew), sectionsOf(parts, (line) => !isNew(line))]
    : [true, false].map((first) =>
        sectionsOf(
          parts.map((part) => ({
            ...part,
            lines: part.lines.map(({ badge: _, ...rest }) => rest),
          })),
          (_, part) => (part.first ?? false) === first,
        ),
      );
  const knows = people.kinds.length > 0;
  return {
    more: more ?? [],
    notice: people.noticeChanges
      ? `Say this in your privacy notice before you ${updates ? "update" : "use it"}, so that people know first.`
      : undefined,
    sections: sections ?? [],
    summary: !knows
      ? PEOPLE_COPY.none
      : updates && !people.compared
        ? PEOPLE_COPY.notSaidBefore
        : people.compared && sections?.length === 0
          ? PEOPLE_COPY.nothingNew
          : undefined,
    word: !knows ? undefined : people.children ? PEOPLE_COPY.word : PEOPLE_COPY.wordAndChildren,
  };
}
