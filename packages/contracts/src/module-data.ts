import { z } from "zod";
import type { ProtectionLevel } from "./authorization.js";
import { moduleIdSchema, permissionIdSchema } from "./identifiers.js";
import {
  physicalModuleTableNameSchema,
  POSTGRES_IDENTIFIER_MAX_LENGTH,
} from "./module-schema-names.js";
import { visibleTextSchema } from "./visible-text.js";

/**
 * What a module knows about people, and what it does with it (ADR 0156), in manifest version 12: its
 * kinds of information, the tasks they are opened for, the tables they stand in, and the fields Ekklesia
 * encrypts (ADR 0081 §5, §7 and §8). A module that knows nothing about people leaves `data` out.
 *
 * **A declaration turns nothing on**, and grants nothing. What Core can check, it refuses
 * (`module-data-rules.ts`). What it can't, the Dashboard shows as the module's own word.
 */

/** The classes of information about people (ADR 0081 §1), from the least to the most protected. What is
 * `public` or `operational` has no kind, isn't encrypted, and isn't recorded. */
export const INFORMATION_CLASSES = Object.freeze([
  "personal",
  "sensitive",
  "safeguarding",
] as const);
export const informationClassSchema = z.enum(INFORMATION_CLASSES);
export type InformationClass = z.output<typeof informationClassSchema>;

export function informationClassRank(informationClass: InformationClass): number {
  return INFORMATION_CLASSES.indexOf(informationClass);
}

/** The least protection a permission needs before it may read information of a class (ADR 0081 §1). */
export const INFORMATION_CLASS_MINIMUM_PROTECTION: Readonly<
  Record<InformationClass, ProtectionLevel>
> = Object.freeze({
  personal: "internal",
  safeguarding: "safeguarding",
  sensitive: "sensitive",
});

const localIdPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)*$/u;
const localId = (what: string, example: string, maximum = 64) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .regex(localIdPattern, `Must be a lowercase ${what} id, such as ${example}.`);

/** A kind of information, or a task. **An id stays for good**: entries hold it for years. */
export const informationKindIdSchema = localId("kind", "contact-details");
export const informationTaskIdSchema = localId("task", "see-contact-details");

const kindOwnerSeparator = ":";

/** A kind of another module, written with its owner: `people:name`. */
export const foreignKindReferenceSchema = z
  .string()
  .max(129)
  .refine((value) => {
    const { kindId, moduleId } = parseKindReference(value);
    return (
      moduleId !== undefined &&
      moduleIdSchema.safeParse(moduleId).success &&
      informationKindIdSchema.safeParse(kindId).success
    );
  }, "Must name another module's kind with its owner, such as people:name.");

/** A module's own kind by its id, or another module's as `people:name`. */
export const kindReferenceSchema = z.union([informationKindIdSchema, foreignKindReferenceSchema]);

/** The owner of a kind as a module names it: `undefined` for one of its own. */
export function parseKindReference(reference: string): {
  readonly moduleId: string | undefined;
  readonly kindId: string;
} {
  const at = reference.indexOf(kindOwnerSeparator);
  return at === -1
    ? { kindId: reference, moduleId: undefined }
    : { kindId: reference.slice(at + 1), moduleId: reference.slice(0, at) };
}

export const KIND_NAME_MAX_LENGTH = 40;
export const TASK_NAME_MAX_LENGTH = 60;
const PURPOSE_MAX_LENGTH = 120;

/** Words no part of a record class's id may start with: they name end-to-end key material, which
 * platform encryption never holds (ADR 0081 §11). The id names the class's key domain. */
const END_TO_END_NAMES = Object.freeze(["chat", "e2e", "e2ee", "end-to-end", "mls"] as const);

export const recordClassIdSchema = localId("record class", "team-membership", 100).refine(
  (id) =>
    !id
      .split(".")
      .some((part) =>
        END_TO_END_NAMES.some((name) => part === name || part.startsWith(`${name}-`)),
      ),
  "Must not name end-to-end encrypted content, which platform encryption never holds.",
);

/**
 * One kind of information about people (ADR 0156 §1): the unit of permission, of tasks, of entries, and of
 * what an answer may hold. It needn't be a field: who is on a team is a kind like a phone number.
 */
export const moduleInformationKindSchema = z
  .object({
    id: informationKindIdSchema,
    /** What the person reads. */
    name: visibleTextSchema(KIND_NAME_MAX_LENGTH),
    dataClass: informationClassSchema,
    /**
     * The history of who opened it is kept as long, and shown to as few, as for `sensitive` information (ADR
     * 0162 §3). The information itself stays what its class says. For what would otherwise lose years of
     * history by being `personal`, such as contact details.
     */
    recordedLike: z.literal("sensitive").optional(),
    /** Why the church keeps it, as the person reads it. */
    purpose: visibleTextSchema(PURPOSE_MAX_LENGTH),
    /** Whether the person may leave it out. */
    optional: z.boolean(),
    /** One of the module's own permissions, for reading. */
    readPermission: permissionIdSchema,
    /** Whose period and end it has. */
    recordClass: recordClassIdSchema,
    /** Another module's kind that this one is a stored copy of. */
    copyOf: foreignKindReferenceSchema.optional(),
  })
  .strict();

/** The class by which the history of a kind is kept and shown: its own, or the higher one it names. */
export const recordedClassOf = ({
  dataClass,
  recordedLike,
}: {
  readonly dataClass: InformationClass;
  readonly recordedLike?: InformationClass | undefined;
}): InformationClass => recordedLike ?? dataClass;

/** What a task does with what it opens (ADR 0156 §2). A service is an entry of `externalConnections`. */
export const INFORMATION_EFFECTS = Object.freeze([
  "show",
  "device",
  "use",
  "module",
  "export",
  "print",
] as const);

export const informationEffectSchema = z.union([
  z.enum(INFORMATION_EFFECTS),
  z.object({ service: z.string().min(1).max(64) }).strict(),
]);
export type InformationEffect = z.output<typeof informationEffectSchema>;

/** What information is opened for. A task gives no permission: each kind's own is asked for every time. */
export const moduleInformationTaskSchema = z
  .object({
    id: informationTaskIdSchema,
    /** What the person reads in their history. */
    name: visibleTextSchema(TASK_NAME_MAX_LENGTH),
    kinds: z.array(kindReferenceSchema).min(1),
    effect: informationEffectSchema,
  })
  .strict();

const subjectTypePattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const subjectTypeSchema = z
  .string()
  .max(50)
  .regex(subjectTypePattern, "Must be a lowercase subject type, such as person.");

/** What a subject of this module is (ADR 0156 §3): a person People knows, one only this module knows, or a
 * group, which is never a person by itself: a call names the members it concerned. */
export const INFORMATION_SUBJECTS = Object.freeze([
  "person-in-people",
  "own-person",
  "group",
] as const);

/** A field's stable logical id, within its module. **Every encrypted value is bound to it**, never to a
 * table or column, so renaming a column changes nothing, and changing this id is an upgrade step. */
export const protectedFieldIdSchema = localId("field", "person.phone", 100);

export const moduleInformationSubjectSchema = z
  .object({
    type: subjectTypeSchema,
    is: z.enum(INFORMATION_SUBJECTS),
    /** For a group: the field in which a person's record says which one they belong to. */
    memberField: protectedFieldIdSchema.optional(),
  })
  .strict();

const columnNameSchema = z
  .string()
  .min(1)
  .max(POSTGRES_IDENTIFIER_MAX_LENGTH)
  .regex(/^[a-z_][a-z0-9_]*$/u, "Must be a lowercase snake-case column name.");

/**
 * Whom a row is about, and which kind says that the row exists at all. A readable `column` holds the
 * subject's id. **A link that says something `sensitive` by itself never stands readable:** it names a
 * sealed `field` instead, and the module finds its rows by that field's lookup token.
 */
export const recordAboutSchema = z
  .object({
    subject: subjectTypeSchema,
    column: columnNameSchema.optional(),
    field: protectedFieldIdSchema.optional(),
    kind: informationKindIdSchema,
  })
  .strict();

export const recordTableSchema = z
  .object({
    table: physicalModuleTableNameSchema,
    /** The column with a record's own id. Needed where a field stands in the table or another table is part
     * of it. Elsewhere a row is found by whom it is about. */
    recordIdColumn: columnNameSchema.optional(),
    about: z.array(recordAboutSchema).min(1).max(4).optional(),
    /** For a table that says nothing about whom: the record above that its rows belong to. */
    partOf: z
      .object({ table: physicalModuleTableNameSchema, column: columnNameSchema })
      .strict()
      .optional(),
    /** What stands readable and says something about the person: ids, links, times, states and numbers that
     * queries need (ADR 0081 §1). A name, a text or an address is a field with an exception. */
    columns: z
      .array(
        z
          .object({
            column: columnNameSchema,
            kind: informationKindIdSchema,
            name: visibleTextSchema(KIND_NAME_MAX_LENGTH),
          })
          .strict(),
      )
      .default(() => []),
    /** The rows that stored files belong to. Refused until encrypted buckets are built. */
    files: z
      .array(
        z
          .object({
            bucket: z.string().min(1).max(48),
            column: columnNameSchema,
            kind: informationKindIdSchema,
          })
          .strict(),
      )
      .default(() => []),
  })
  .strict();

/** Why a church keeps this information, which decides whether a deletion request may end it. */
export const RETENTION_BASES = Object.freeze([
  "operational",
  "consent",
  "legal",
  "safeguarding",
] as const);

/** What happens to a record at its end. `shred` destroys the keys of its encrypted fields. */
export const DELETION_MODES = Object.freeze([
  "delete",
  "shred",
  "pseudonymize",
  "archive",
] as const);

/** 200 years, the longest period that can be declared. */
const RETENTION_MAX_DAYS = 73_000;
const RECOVERY_WINDOW_MAX_HOURS = 8_760;
export const DEFAULT_RECOVERY_WINDOW_HOURS = 720;

const retentionDaysSchema = z.number().int().min(0).max(RETENTION_MAX_DAYS);

/**
 * One class of record a module keeps: its period and its end (ADR 0081 §8), and the map of where its
 * records stand and whom they are about (ADR 0156 §3), by which Core finds them when the module is gone.
 * Its class is the highest of its kinds. Its id also names the key domain its fields share.
 */
export const moduleRecordClassDeclarationSchema = z
  .object({
    id: recordClassIdSchema,
    description: z.string().trim().min(1).max(240),
    basis: z.enum(RETENTION_BASES),
    /** `multiple` when one record can be about more than one person, as a note about a family is. */
    subjects: z.enum(["single", "multiple"]),
    /** Whether records can be about children. `true` is refused until that design is accepted (#202). */
    children: z.boolean(),
    retention: z
      .object({
        /**
         * `null`: kept until someone deletes it. Not for a record class whose basis is `legal` or
         * `safeguarding`, nor for one that holds safeguarding information: those name a period.
         */
        defaultDays: retentionDaysSchema.nullable().default(null),
        minimumDays: retentionDaysSchema.default(0),
        /** `null`: the church may keep it for as long as it wants. */
        maximumDays: retentionDaysSchema.nullable().default(null),
      })
      .strict()
      .default(() => ({ defaultDays: null, maximumDays: null, minimumDays: 0 })),
    /** How long a deleted record can still be restored. */
    recoveryWindowHours: z
      .number()
      .int()
      .min(0)
      .max(RECOVERY_WINDOW_MAX_HOURS)
      .default(DEFAULT_RECOVERY_WINDOW_HOURS),
    deletionMode: z.enum(DELETION_MODES),
    tables: z.array(recordTableSchema).min(1),
  })
  .strict();

const subjectScopePattern = /^subject:([a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/u;

/**
 * Which key a field's values are under, and so what makes them unreadable (ADR 0081 §3 and §8):
 *
 * - `domain`: a key the whole record class shares. Deleting a record deletes its row and nothing else.
 *   For what must outlive a person's deletion.
 * - `record`: a key for each record. For a record about several people.
 * - `subject:<type>`: a key for each person, household, or other subject. **Only for information about
 *   exactly one of them**: destroying it erases everything under it, in every backup too.
 */
export const fieldKeyScopeSchema = z.union([
  z.literal("domain"),
  z.literal("record"),
  z
    .string()
    .max(58)
    .regex(
      subjectScopePattern,
      "Must be domain, record, or subject:<type>, such as subject:person.",
    ),
]);

/** The subject type of a `subject:<type>` key scope, or `undefined` for the other two. */
export function keyScopeSubjectType(keyScope: string): string | undefined {
  return subjectScopePattern.exec(keyScope)?.[1];
}

/**
 * A column a field's values are kept in. **The module still writes it itself, through its own SQL.** Core
 * reads it to check that it holds nothing but encrypted values, that none is left behind when a declaration
 * is removed, and to encrypt values again after a key is replaced.
 */
export const fieldStorageSchema = z
  .object({
    /** A table of the map, which says the record's id and whom it is about. */
    table: physicalModuleTableNameSchema,
    /** A `text` column, which holds this field's encrypted values and nothing else. */
    column: columnNameSchema,
    /** For a field with exact lookup: the column with the value's token. */
    tokenColumn: columnNameSchema.optional(),
    /** Only where the row names two subjects of the key's type: the `about` column or field of the one
     * whose key the value is under. */
    keyOf: z.string().min(1).max(100).optional(),
  })
  .strict();

/** A field Ekklesia encrypts. Its kind says its class, its permission, and its record class. */
export const moduleProtectedFieldDeclarationSchema = z
  .object({
    id: protectedFieldIdSchema,
    /** What stands in it: "Phone number". */
    name: visibleTextSchema(KIND_NAME_MAX_LENGTH),
    kind: informationKindIdSchema,
    keyScope: fieldKeyScopeSchema,
    /** Whether the module finds records by this field's exact value, through a lookup token. */
    equalityLookup: z.boolean().default(false),
    /** Whether Core's own search may open it in memory (ADR 0156 §4). */
    search: z.boolean().default(false),
    storedIn: z.array(fieldStorageSchema).min(1).max(8),
  })
  .strict();

const statementSchema = z.string().trim().min(20).max(600);

/**
 * An exception to encryption for one `personal` or `sensitive` field (ADR 0081 §5). A declaration only
 * asks: it takes effect once an administrator has read it and authorized it.
 *
 * With `required`, the module cannot work without it, and does not run until it is authorized. Otherwise the
 * church may choose it, and until it does, the values stay encrypted.
 *
 * Changing the reason, the risk, or the controls asks again.
 */
export const moduleEncryptionExceptionDeclarationSchema = z
  .object({
    field: protectedFieldIdSchema,
    required: z.boolean(),
    /** Why the values have to be readable: sorting names, for example. */
    reason: statementSchema,
    /** In plain words: what a stolen backup would then show. */
    risk: statementSchema,
    /** What limits that risk. */
    controls: statementSchema,
  })
  .strict();

/**
 * Module code that Core runs after the module's migrations, where stored values have to be opened and
 * sealed again (ADR 0081 §7): a field's id changes, two fields become one, or readable values become
 * encrypted. The module does not run until the step has finished. It needs no task: an entry names the step.
 */
export const moduleDataUpgradeStepDeclarationSchema = z
  .object({
    id: localId("step", "split-phone-numbers"),
    /** Shown while it runs, and in a person's history: "Splitting phone numbers". */
    description: visibleTextSchema(PURPOSE_MAX_LENGTH),
    /** The fields it opens. */
    reads: z.array(protectedFieldIdSchema).default(() => []),
    /** The fields it seals. */
    writes: z.array(protectedFieldIdSchema).default(() => []),
  })
  .strict();

const moduleDataFieldsSchema = z
  .object({
    kinds: z.array(moduleInformationKindSchema).default(() => []),
    /** Kinds of other modules that this module's answers can hold. */
    passesOn: z.array(foreignKindReferenceSchema).default(() => []),
    tasks: z.array(moduleInformationTaskSchema).default(() => []),
    subjects: z.array(moduleInformationSubjectSchema).default(() => []),
    recordClasses: z.array(moduleRecordClassDeclarationSchema).default(() => []),
    /** Every other table of a module with kinds: it says that these are about nobody. */
    aboutNobody: z.array(physicalModuleTableNameSchema).default(() => []),
    fields: z.array(moduleProtectedFieldDeclarationSchema).default(() => []),
    encryptionExceptions: z.array(moduleEncryptionExceptionDeclarationSchema).default(() => []),
    upgradeSteps: z.array(moduleDataUpgradeStepDeclarationSchema).default(() => []),
  })
  .strict();

export const moduleDataDeclarationSchema = moduleDataFieldsSchema.default(() =>
  moduleDataFieldsSchema.parse({}),
);

const CONTENT_WHERE_MAX_LENGTH = 80;
const CONTENT_NOT_FOR_MAX_LENGTH = 200;

/**
 * Where people can appear in what users write or upload (ADR 0156 §7), though the module has no field for a
 * person. Every module of manifest version 12 answers this, with an empty list when they can't.
 */
export const moduleContentDeclarationSchema = z
  .object({
    id: localId("content", "slides"),
    name: visibleTextSchema(TASK_NAME_MAX_LENGTH),
    /** Where in the Dashboard: "Signage → Library". A person's request lists it, and somebody looks. */
    where: visibleTextSchema(CONTENT_WHERE_MAX_LENGTH),
    /** What it isn't for, shown to whoever writes there. */
    notFor: visibleTextSchema(CONTENT_NOT_FOR_MAX_LENGTH),
  })
  .strict();

export const UNKNOWN_TO_THE_MODULE = "unknown";

/** What an outside service gets to know (ADR 0156 §6), beside its name and purpose. */
export const externalRecipientFields = {
  /** The kinds it receives, the module's own or passed on. Empty: nothing about a person. */
  receives: z.array(kindReferenceSchema).default(() => []),
  /** What it learns besides: "When somebody opens the message". */
  alsoLearns: visibleTextSchema(PURPOSE_MAX_LENGTH).optional(),
  /** Two-letter country codes. "Unknown" is allowed and shown as such. A guess isn't. */
  countries: z
    .union([
      z.literal(UNKNOWN_TO_THE_MODULE),
      z
        .array(z.string().regex(/^[A-Z]{2}$/u, "Must be a two-letter country code, such as CH."))
        .min(1),
    ])
    .optional(),
  /** How long it keeps what it got: "30 days", or "unknown". */
  keeps: visibleTextSchema(KIND_NAME_MAX_LENGTH).optional(),
  /** Whether the module works without it. */
  optional: z.boolean().default(false),
};

export type ModuleInformationKind = z.output<typeof moduleInformationKindSchema>;
export type ModuleInformationTask = z.output<typeof moduleInformationTaskSchema>;
export type ModuleInformationSubject = z.output<typeof moduleInformationSubjectSchema>;
export type ModuleRecordAbout = z.output<typeof recordAboutSchema>;
export type ModuleRecordTable = z.output<typeof recordTableSchema>;
export type ModuleRecordClassDeclaration = z.output<typeof moduleRecordClassDeclarationSchema>;
export type ModuleProtectedFieldDeclaration = z.output<
  typeof moduleProtectedFieldDeclarationSchema
>;
export type ModuleFieldStorageDeclaration = z.output<typeof fieldStorageSchema>;
export type ModuleEncryptionExceptionDeclaration = z.output<
  typeof moduleEncryptionExceptionDeclarationSchema
>;
export type ModuleDataUpgradeStepDeclaration = z.output<
  typeof moduleDataUpgradeStepDeclarationSchema
>;
export type ModuleDataDeclaration = z.output<typeof moduleDataFieldsSchema>;
export type ModuleContentDeclaration = z.output<typeof moduleContentDeclarationSchema>;
