import {
  type InformationClass,
  type InformationEffect,
  kindsOfHit,
  type ModuleContentDeclaration,
  type ModuleDataDeclaration,
  type ModuleManifestV12,
} from "@ekklesia/contracts";
import type { ReadonlyModuleManifest } from "./discovery.js";

/**
 * What a module knows about people, for whoever decides whether to install or update it (ADR 0156 §8), with
 * what is new beside the version that is there. **An update can't do any of this quietly.** Pure.
 *
 * It says what the manifest says. Whether that is true is the module's word (§9).
 */

/** What a manifest from version 12 on says about people, as it says it. An offer carries it. */
export interface ModulePeopleStatement {
  readonly content: readonly ModuleContentDeclaration[];
  readonly data: ModuleDataDeclaration;
  readonly externalConnections: readonly ModuleManifestV12["externalConnections"][number][];
}

/** `undefined` for an older manifest: it doesn't say whether the module knows anything about people. */
export function modulePeopleStatement(
  manifest: ReadonlyModuleManifest,
): ModulePeopleStatement | undefined {
  if (!("content" in manifest)) return undefined;
  const { content, data, externalConnections } = manifest;
  return { content, data, externalConnections } as ModulePeopleStatement;
}

export const INFORMATION_CHANGES = Object.freeze([
  "new",
  /** Kinds: another class, another purpose, another permission for reading, a longer period, a history kept
   * like another class's, no longer up to the person, and a copy of another module's. */
  "class",
  "purpose",
  "permission",
  "period",
  "history",
  "required",
  "copy",
  /** Tasks: another effect, and more kinds in one, as a search hit can say more too. */
  "effect",
  "kinds",
  /** Services: receives something else, more or less; is called something else, or does something else with
   * it; and `required`, the module no longer works without it. */
  "receives",
  "terms",
  /** Content: people can now appear somewhere else. */
  "where",
  /** Anything: the version before said it, and this one doesn't. */
  "ended",
] as const);
export type InformationChange = (typeof INFORMATION_CHANGES)[number];

interface Reviewed {
  /** What is new about it beside the installed version; empty when nothing is. */
  readonly changes: readonly InformationChange[];
}

export interface ReviewedKind extends Reviewed {
  readonly id: string;
  readonly name: string;
  readonly dataClass: InformationClass;
  readonly purpose: string;
  readonly optional: boolean;
  readonly permission: string;
  /** For how many days it is kept; `null` until somebody deletes it. */
  readonly days: number | null;
  /** Its history is kept, and shown, like that of this higher class (ADR 0162 §3). */
  readonly recordedLike?: InformationClass;
  readonly copyOf?: string;
}

export interface ReviewedTask extends Reviewed {
  readonly id: string;
  readonly name: string;
  readonly kinds: readonly string[];
  readonly effect: InformationEffect;
}

export interface ReviewedService extends Reviewed {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly receives: readonly string[];
  readonly alsoLearns?: string;
  /** Two-letter codes, or that the module doesn't know. */
  readonly countries?: readonly string[] | "unknown";
  readonly keeps?: string;
  readonly optional: boolean;
}

/** Something of the module by its own id and name. */
export interface ReviewedPart extends Reviewed {
  readonly id: string;
  readonly name: string;
}

export interface ModulePeopleReview {
  /** Empty: the module says that it keeps no records about people. */
  readonly kinds: readonly ReviewedKind[];
  /** Kinds of other modules that its answers can hold, as `people:name`. */
  readonly passesOn: readonly ReviewedPart[];
  readonly tasks: readonly ReviewedTask[];
  readonly services: readonly ReviewedService[];
  /** Fields that Core's search may open. `kinds`: all that a hit says about somebody (§4). */
  readonly searched: readonly (ReviewedPart & { readonly kinds: readonly string[] })[];
  /** Stored so that whoever has the database or a backup can read it. `asks`: only once an administrator allows it. */
  readonly readable: readonly (ReviewedPart & { readonly asks: boolean })[];
  readonly content: readonly (ReviewedPart & { readonly where: string })[];
  /** Its tables that it says are about nobody. */
  readonly aboutNobody: readonly ReviewedPart[];
  /** What the installed version says in any of these parts, and this one no longer does. */
  readonly ended: readonly (ReviewedPart & { readonly part: ModulePeoplePart })[];
  /** Whether it says that any of its records can be about children. */
  readonly children: boolean;
  /**
   * Why the church has it, or who gets what, isn't as it was, more or less: its privacy notice has to say so,
   * and people should learn of it first. **A recipient is somebody outside,** so a service. Another module
   * isn't one, whether it gives (`passesOn`) or gets (a task's effect): it is the same church on the same
   * server, and each kind's owner says why the church has it. What a module keeps of another's is a kind of its
   * own, and what it sends on is in `receives`. Both count here.
   */
  readonly noticeChanges: boolean;
}

export const MODULE_PEOPLE_PARTS = Object.freeze([
  "kinds",
  "passesOn",
  "tasks",
  "services",
  "searched",
  "readable",
  "content",
  "aboutNobody",
] as const);
export type ModulePeoplePart = (typeof MODULE_PEOPLE_PARTS)[number];

const NOTHING: ModulePeopleStatement = Object.freeze({
  content: [],
  data: {
    aboutNobody: [],
    encryptionExceptions: [],
    fields: [],
    kinds: [],
    passesOn: [],
    recordClasses: [],
    subjects: [],
    tasks: [],
    upgradeSteps: [],
  },
  externalConnections: [],
});

const byId = <Item extends { readonly id: string }>(items: readonly Item[]) =>
  new Map(items.map((item) => [item.id, item]));

/** Compares an item with the one of the same id before it: `new`, or each change that applies. */
function changesOf<Item>(
  before: Item | undefined,
  changes: Partial<Record<InformationChange, (before: Item) => boolean>>,
): readonly InformationChange[] {
  if (before === undefined) return ["new"];
  return INFORMATION_CHANGES.filter((change) => changes[change]?.(before) === true);
}

const adds = (now: readonly string[], before: readonly string[]): boolean =>
  now.some((item) => !before.includes(item));

const longer = (now: number | null, before: number | null): boolean =>
  before !== null && (now === null || now > before);

const differs = (now: readonly string[], before: readonly string[]): boolean =>
  adds(now, before) || adds(before, now);

const same = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/** Each kind with the period of its record class. */
function kindsOf(data: ModuleDataDeclaration) {
  const classes = byId(data.recordClasses);
  return data.kinds.map((kind) => {
    const { defaultDays = null, minimumDays = 0 } = classes.get(kind.recordClass)?.retention ?? {};
    return { ...kind, days: defaultDays, minimumDays };
  });
}

/** What stands readable about people: columns of the map, and fields that ask for an exception. */
function readableOf(data: ModuleDataDeclaration) {
  const fields = byId(data.fields);
  return [
    ...data.recordClasses.flatMap(({ tables }) =>
      tables.flatMap(({ columns, table }) =>
        columns.map(({ column, kind, name }) => ({
          asks: false,
          id: `${table}.${column}`,
          kind,
          name,
        })),
      ),
    ),
    ...data.encryptionExceptions.map(({ field }) => ({
      asks: true,
      id: field,
      kind: fields.get(field)?.kind ?? "",
      name: fields.get(field)?.name ?? field,
    })),
  ];
}

const named = (ids: readonly string[]) => ids.map((id) => ({ id, name: id }));

const searchedOf = (data: ModuleDataDeclaration) =>
  data.fields
    .filter(({ search }) => search)
    .map((field) => ({ id: field.id, kinds: kindsOfHit(data, field), name: field.name }));

const partsOf = <Item extends { readonly id: string; readonly name: string }>(
  now: readonly Item[],
  before: readonly { readonly id: string }[],
): readonly ReviewedPart[] => {
  const known = byId(before);
  return now.map(({ id, name }) => ({ changes: known.has(id) ? [] : ["new"], id, name }));
};

/** Everything that a version says, by its id and name. */
const saidBy = ({
  content,
  data,
  externalConnections,
}: ModulePeopleStatement): Readonly<
  Record<ModulePeoplePart, readonly { readonly id: string; readonly name: string }[]>
> => ({
  aboutNobody: named(data.aboutNobody),
  content,
  kinds: data.kinds,
  passesOn: named(data.passesOn),
  readable: readableOf(data),
  searched: searchedOf(data),
  services: externalConnections,
  tasks: data.tasks,
});

function endedOf(next: ModulePeopleStatement, installed: ModulePeopleStatement) {
  const [now, before] = [saidBy(next), saidBy(installed)];
  return MODULE_PEOPLE_PARTS.flatMap((part) => {
    const still = byId(now[part]);
    return before[part]
      .filter(({ id }) => !still.has(id))
      .map(({ id, name }) => ({ changes: ["ended"] as const, id, name, part }));
  });
}

/**
 * Reviews what a version says about people. `installed` is what the version that is there says: `undefined` when
 * there is none, or when it doesn't say anything yet, and then everything is new.
 */
export function reviewModulePeople(
  next: ModulePeopleStatement,
  installed: ModulePeopleStatement = NOTHING,
): ModulePeopleReview {
  const kindsBefore = byId(kindsOf(installed.data));
  const tasksBefore = byId(installed.data.tasks);
  const servicesBefore = byId(installed.externalConnections);
  const readableBefore = byId(readableOf(installed.data));
  const contentBefore = byId<ModuleContentDeclaration>(installed.content);
  const searchedBefore = byId(searchedOf(installed.data));

  const kinds = kindsOf(next.data).map((kind): ReviewedKind => {
    const {
      copyOf,
      dataClass,
      days,
      id,
      minimumDays,
      name,
      optional,
      purpose,
      readPermission,
      recordedLike,
    } = kind;
    return {
      changes: changesOf(kindsBefore.get(id), {
        class: (before) => before.dataClass !== dataClass,
        copy: (before) => copyOf !== undefined && before.copyOf !== copyOf,
        history: (before) => before.recordedLike !== recordedLike,
        period: (before) => longer(days, before.days) || minimumDays > before.minimumDays,
        permission: (before) => before.readPermission !== readPermission,
        purpose: (before) => before.purpose !== purpose,
        required: (before) => before.optional && !optional,
      }),
      ...(copyOf === undefined ? {} : { copyOf }),
      dataClass,
      days,
      id,
      name,
      optional,
      permission: readPermission,
      purpose,
      ...(recordedLike === undefined ? {} : { recordedLike }),
    };
  });
  const services = next.externalConnections.map((service): ReviewedService => {
    const { alsoLearns, countries, id, keeps, name, optional, purpose, receives } = service;
    const terms = (of: typeof service) => [
      of.name,
      of.purpose,
      of.alsoLearns,
      of.countries,
      of.keeps,
    ];
    return {
      changes: changesOf(servicesBefore.get(id), {
        receives: (before) => differs(receives, before.receives),
        required: (before) => before.optional && !optional,
        terms: (before) => !same(terms(service), terms(before)),
      }),
      ...(alsoLearns === undefined ? {} : { alsoLearns }),
      ...(countries === undefined ? {} : { countries }),
      id,
      ...(keeps === undefined ? {} : { keeps }),
      name,
      optional,
      purpose,
      receives,
    };
  });
  const ended = endedOf(next, installed);
  const says = (changes: readonly InformationChange[], ...what: readonly InformationChange[]) =>
    what.some((change) => changes.includes(change));
  /** Whether a service gets something about people, or got something from the version before. */
  const isRecipient = (id: string, receives: readonly string[] = []) =>
    receives.length > 0 || (servicesBefore.get(id)?.receives.length ?? 0) > 0;

  return {
    aboutNobody: partsOf(named(next.data.aboutNobody), named(installed.data.aboutNobody)),
    content: next.content.map(({ id, name, where }) => ({
      changes: changesOf(contentBefore.get(id), { where: (before) => before.where !== where }),
      id,
      name,
      where,
    })),
    children: next.data.recordClasses.some(({ children }) => children),
    ended,
    kinds,
    noticeChanges:
      kinds.some(({ changes }) => says(changes, "new", "purpose")) ||
      services.some(
        ({ changes, id, receives }) =>
          isRecipient(id, receives) && says(changes, "new", "receives", "terms"),
      ) ||
      ended.some(({ id, part }) => part === "kinds" || (part === "services" && isRecipient(id))),
    passesOn: partsOf(named(next.data.passesOn), named(installed.data.passesOn)),
    readable: readableOf(next.data).map(({ asks, id, kind, name }) => ({
      asks,
      // A column that now says something else about people is a new one.
      changes: readableBefore.get(id)?.kind === kind ? [] : ["new"],
      id,
      name,
    })),
    searched: searchedOf(next.data).map(({ id, kinds: says, name }) => ({
      changes: changesOf(searchedBefore.get(id), { kinds: (before) => adds(says, before.kinds) }),
      id,
      kinds: says,
      name,
    })),
    services,
    tasks: next.data.tasks.map(({ effect, id, kinds: opens, name }) => ({
      changes: changesOf(tasksBefore.get(id), {
        effect: (before) => !same(effect, before.effect),
        kinds: (before) => adds(opens, before.kinds),
      }),
      effect,
      id,
      kinds: opens,
      name,
    })),
  };
}

/** Everything new or gone in a review, as the record of whoever agreed holds it: what it is, its id, and how
 * it changed. */
export function agreedChanges(
  review: ModulePeopleReview,
): readonly { readonly part: string; readonly id: string; readonly change: InformationChange }[] {
  return MODULE_PEOPLE_PARTS.flatMap((part) => [
    ...review[part].flatMap(({ changes, id }) => changes.map((change) => ({ change, id, part }))),
    ...review.ended
      .filter((gone) => gone.part === part)
      .map(({ id }) => ({ change: "ended" as const, id, part })),
  ]);
}
