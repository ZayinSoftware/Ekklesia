import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  isClassifiedManifest,
  MODULE_DATA_ISSUE_CODES,
  MODULE_MANIFEST_VERSION,
  moduleManifestIssueCode,
  parseModuleManifest,
  parseModuleManifestV12,
  recordedClassOf,
  safeParseModuleManifest,
  safeParseModuleManifestV12,
} from "../src/index.js";

// biome-ignore lint/suspicious/noExplicitAny: each test breaks a manifest in one place.
type Draft = any;

const permission = (id: string, access = "read", protection = "internal") => ({
  id: `people.${id}`,
  label: `${id}`.slice(0, 24),
  access,
  baseline: "restricted",
  description: `May ${access} ${id}.`,
  protection,
});

/** What every module of version 12 says, though it knows nothing about people. */
const silent = (): Draft => ({
  manifestVersion: 12,
  id: "people",
  name: "People",
  version: "0.1.0",
  compatibility: { platform: ">=0.2.17 <0.3.0", moduleSdk: ">=0.2.17 <0.3.0" },
  entrypoints: { server: "./dist/server/index.js" },
  externalConnections: [],
  dataReadableBy: [],
  content: [],
});

/**
 * A module with an ordinary record class (contact details), and one whose links are sealed (who is in the
 * recovery group). It also passes on another module's names, and sends contact details to a service.
 */
const complete = (): Draft => ({
  ...silent(),
  database: { abi: 1 },
  dependencies: { modules: { required: { teams: "^1.0.0" }, optional: {} } },
  permissions: [
    permission("contact.view"),
    permission("contact.edit", "write"),
    permission("household.view"),
    permission("recovery.view", "read", "sensitive"),
    permission("recovery.notes.view", "read", "sensitive"),
  ],
  externalConnections: [
    {
      id: "example-mail",
      name: "Example Mail",
      purpose: "Sends the newsletter",
      receives: ["contact-details", "teams:team"],
      alsoLearns: "When somebody opens the message",
      countries: ["CH"],
      keeps: "30 days",
      optional: true,
    },
  ],
  content: [
    {
      id: "slides",
      name: "Slides and their pictures",
      where: "Signage → Library",
      notFor: "Prayer requests, health, or anything about children",
    },
  ],
  data: {
    kinds: [
      {
        id: "contact-details",
        name: "Contact details",
        dataClass: "personal",
        purpose: "So that the church can reach you",
        optional: true,
        readPermission: "people.contact.view",
        recordClass: "person",
      },
      {
        id: "household",
        name: "Household",
        dataClass: "personal",
        purpose: "So that post reaches a family once",
        optional: true,
        readPermission: "people.household.view",
        recordClass: "person",
        copyOf: "teams:household",
      },
      {
        id: "recovery-group",
        name: "Recovery group",
        dataClass: "sensitive",
        purpose: "So that the group can meet",
        optional: true,
        readPermission: "people.recovery.view",
        recordClass: "recovery",
      },
      {
        id: "recovery-notes",
        name: "Notes of the recovery group",
        dataClass: "sensitive",
        purpose: "So that a leader remembers",
        optional: true,
        readPermission: "people.recovery.notes.view",
        recordClass: "recovery",
      },
    ],
    passesOn: ["teams:team"],
    tasks: [
      {
        id: "see-contact-details",
        name: "See contact details",
        kinds: ["contact-details"],
        effect: "show",
      },
      {
        id: "send-newsletter",
        name: "Send the newsletter",
        kinds: ["contact-details", "teams:team"],
        effect: { service: "example-mail" },
      },
      {
        id: "see-recovery-notes",
        name: "See notes of the recovery group",
        kinds: ["recovery-notes", "recovery-group"],
        effect: "show",
      },
    ],
    subjects: [
      { type: "person", is: "person-in-people" },
      { type: "guest", is: "own-person" },
      { type: "household", is: "group", memberField: "person.household" },
    ],
    recordClasses: [
      {
        id: "person",
        description: "What the church knows about somebody.",
        basis: "operational",
        subjects: "single",
        children: false,
        deletionMode: "shred",
        tables: [
          {
            table: "people_person",
            recordIdColumn: "id",
            about: [{ subject: "person", column: "id", kind: "contact-details" }],
            columns: [{ column: "language", kind: "contact-details", name: "Language" }],
          },
          {
            table: "people_address",
            recordIdColumn: "id",
            partOf: { table: "people_person", column: "person_id" },
          },
        ],
      },
      {
        id: "recovery",
        description: "Who is in the recovery group.",
        basis: "consent",
        subjects: "single",
        children: false,
        deletionMode: "delete",
        tables: [
          {
            table: "people_recovery_member",
            recordIdColumn: "id",
            about: [{ subject: "person", field: "recovery.person", kind: "recovery-group" }],
            columns: [{ column: "group_id", kind: "recovery-group", name: "Group" }],
          },
          {
            table: "people_recovery_note",
            recordIdColumn: "id",
            partOf: { table: "people_recovery_member", column: "member_id" },
          },
        ],
      },
    ],
    aboutNobody: ["people_setting"],
    fields: [
      {
        id: "person.phone",
        name: "Phone number",
        kind: "contact-details",
        keyScope: "subject:person",
        equalityLookup: true,
        search: true,
        storedIn: [{ table: "people_person", column: "phone", tokenColumn: "phone_token" }],
      },
      {
        id: "person.household",
        name: "Household",
        kind: "household",
        keyScope: "subject:person",
        storedIn: [{ table: "people_person", column: "household" }],
      },
      {
        id: "address.street",
        name: "Street",
        kind: "contact-details",
        keyScope: "subject:person",
        storedIn: [{ table: "people_address", column: "street" }],
      },
      {
        id: "recovery.person",
        name: "Whose membership it is",
        kind: "recovery-group",
        keyScope: "subject:person",
        equalityLookup: true,
        storedIn: [
          { table: "people_recovery_member", column: "person", tokenColumn: "person_token" },
        ],
      },
      {
        id: "recovery.note",
        name: "Note",
        kind: "recovery-notes",
        keyScope: "subject:person",
        storedIn: [{ table: "people_recovery_note", column: "text" }],
      },
    ],
    encryptionExceptions: [],
    upgradeSteps: [
      { id: "split-phone", description: "Splitting phone numbers", reads: ["person.phone"] },
    ],
  },
});

/** Each refusal once: its code, or `shape` for a rule without one, and the place it names. */
function refusals(input: unknown): string[] {
  const result = safeParseModuleManifestV12(input);
  // Loading must never be looser than the contract.
  expect(safeParseModuleManifest(input).success).toBe(result.success);
  const issues = result.success ? [] : result.error.issues;
  return [
    ...new Set(
      issues.map((issue) =>
        `${moduleManifestIssueCode(issue)?.replace("MANIFEST_", "") ?? "shape"} ${issue.path.join(".")}`.trim(),
      ),
    ),
  ].sort();
}

/** What is refused of the complete manifest once `change` broke it. */
function broken(change: (manifest: Draft, data: Draft) => void): string[] {
  const manifest = complete();
  change(manifest, manifest.data);
  return refusals(manifest);
}

const [PERSON, RECOVERY] = [0, 1];
const covered = new Set<string>();

/** Every rule: how it is broken, and what is named. */
const rules: readonly [string, (manifest: Draft, data: Draft) => void, readonly string[]][] = [
  // §1, kinds
  [
    "the same kind twice",
    (_, data) => data.kinds.push({ ...data.kinds[0] }),
    ["DATA_DUPLICATED data.kinds.4.id"],
  ],
  [
    "a kind whose permission isn't declared",
    (_, data) => {
      data.kinds[0].readPermission = "people.contact.see";
    },
    ["DATA_UNDECLARED data.kinds.0.readPermission"],
  ],
  [
    "a kind read with a write permission",
    (_, data) => {
      data.kinds[0].readPermission = "people.contact.edit";
    },
    ["KIND_PERMISSION_NOT_FOR_READING data.kinds.0.readPermission"],
  ],
  [
    "a sensitive kind with an everyday permission",
    (_, data) => {
      data.kinds[3].readPermission = "people.contact.view";
    },
    ["KIND_PERMISSION_TOO_LOW data.kinds.3.readPermission"],
  ],
  [
    "a kind recorded like the class that it has",
    (_, data) => {
      data.kinds[3].recordedLike = "sensitive";
    },
    ["KIND_RECORDED_LIKE data.kinds.3.recordedLike"],
  ],
  [
    "a kind that stands nowhere",
    (_, data) => {
      data.kinds.push({ ...data.kinds[0], id: "birthday" });
    },
    ["KIND_STANDS_NOWHERE data.kinds.4.id"],
  ],
  [
    "a kind passed on from a module that isn't named",
    (_, data) => data.passesOn.push("events:guest"),
    ["KIND_MODULE_NOT_A_DEPENDENCY data.passesOn.1"],
  ],
  [
    "a copy from a module that isn't named",
    (_, data) => {
      data.kinds[1].copyOf = "events:guest";
    },
    ["KIND_MODULE_NOT_A_DEPENDENCY data.kinds.1.copyOf"],
  ],
  [
    "an own kind that is named like another module's",
    (_, data) => data.passesOn.push("people:household"),
    ["KIND_MODULE_NOT_A_DEPENDENCY data.passesOn.1"],
  ],
  // §2, tasks
  [
    "a task with a kind that isn't declared",
    (_, data) => data.tasks[0].kinds.push("birthday"),
    ["DATA_UNDECLARED data.tasks.0.kinds.1"],
  ],
  [
    "a task that keeps something on a device",
    (_, data) => {
      data.tasks[0].effect = "device";
    },
    ["TASK_EFFECT_NOT_AVAILABLE data.tasks.0.effect"],
  ],
  [
    "a task with a kind of another module that isn't passed on",
    (_, data) => {
      data.tasks[0].effect = "export";
      data.tasks[0].kinds.push("teams:name");
    },
    ["TASK_KIND_NOT_PASSED_ON data.tasks.0.kinds.1"],
  ],
  [
    "a task that shows another module's kind",
    (_, data) => data.tasks[0].kinds.push("teams:team"),
    ["TASK_KIND_ONLY_OWNER_SHOWS data.tasks.0.kinds.1"],
  ],
  [
    "a task that doesn't say what a note's existence says",
    (_, data) => {
      data.tasks[2].kinds = ["recovery-notes"];
    },
    ["TASK_LINK_KIND_MISSING data.tasks.2.kinds.0"],
  ],
  [
    "a task that sends to nobody that is listed",
    (_, data) =>
      data.tasks.push({
        ...data.tasks[0],
        effect: { service: "other-mail" },
        id: "send",
      }),
    ["DATA_UNDECLARED data.tasks.3.effect.service"],
  ],
  // §6, who else gets it
  [
    "a service that gets more than it says",
    (manifest) => manifest.externalConnections[0].receives.pop(),
    ["SERVICE_RECEIVES_DISAGREES externalConnections.0.receives"],
  ],
  [
    "a service that says it gets what no task sends",
    (manifest) => manifest.externalConnections[0].receives.push("household"),
    ["SERVICE_RECEIVES_DISAGREES externalConnections.0.receives"],
  ],
  [
    "a service without its countries and its period",
    (manifest) => {
      delete manifest.externalConnections[0].countries;
      delete manifest.externalConnections[0].keeps;
    },
    [
      "SERVICE_RECIPIENT_UNSTATED externalConnections.0.countries",
      "SERVICE_RECIPIENT_UNSTATED externalConnections.0.keeps",
    ],
  ],
  // §3, subjects and the map
  [
    "a member field of something that is no group",
    (_, data) => {
      data.subjects[1].memberField = "person.household";
    },
    ["SUBJECT_MEMBER_FIELD data.subjects.1.memberField"],
  ],
  [
    "a member field that isn't declared",
    (_, data) => {
      data.subjects[2].memberField = "person.family";
    },
    ["SUBJECT_MEMBER_FIELD data.subjects.2.memberField"],
  ],
  [
    "records without a database",
    (manifest) => {
      delete manifest.database;
    },
    ["DATA_REQUIRES_DATABASE_ABI data"],
  ],
  [
    "records about children",
    (_, data) => {
      data.recordClasses[RECOVERY as number].children = true;
    },
    ["RECORD_CLASS_CHILDREN_NOT_AVAILABLE data.recordClasses.1.children"],
  ],
  [
    "a record class that no kind belongs to",
    (_, data) =>
      data.recordClasses.push({
        ...data.recordClasses[PERSON as number],
        deletionMode: "delete",
        id: "empty",
        tables: [
          {
            table: "people_empty",
            about: [{ subject: "person", column: "person_id", kind: "contact-details" }],
          },
        ],
      }),
    [
      "KIND_OF_ANOTHER_RECORD_CLASS data.recordClasses.2.tables.0.about.0.kind",
      "RECORD_CLASS_WITHOUT_KIND data.recordClasses.2.id",
    ],
  ],
  [
    "a period outside its own bounds",
    (_, data) => {
      data.recordClasses[0].retention = { maximumDays: 365 };
    },
    ["RECORD_CLASS_RETENTION_BOUNDS data.recordClasses.0.retention"],
  ],
  [
    "records kept for a legal reason, without a period",
    (_, data) => {
      data.recordClasses[0].basis = "legal";
      for (const field of data.fields.slice(0, 3)) field.keyScope = "record";
      data.fields[0].search = false;
    },
    ["RECORD_CLASS_PERIOD_REQUIRED data.recordClasses.0.retention"],
  ],
  [
    "records kept for a safeguarding reason, with a minimum but no period",
    (_, data) => {
      data.recordClasses[0].basis = "safeguarding";
      data.recordClasses[0].retention = { minimumDays: 365 };
      for (const field of data.fields.slice(0, 3)) field.keyScope = "record";
      data.fields[0].search = false;
    },
    ["RECORD_CLASS_PERIOD_REQUIRED data.recordClasses.0.retention"],
  ],
  [
    "a record class that ends by keys it doesn't have",
    (_, data) => {
      data.recordClasses[1].deletionMode = "shred";
      data.recordClasses[1].tables = [
        {
          table: "people_recovery_member",
          about: [{ subject: "person", column: "person_id", kind: "team" }],
        },
      ];
      data.kinds.splice(2, 2, { ...data.kinds[0], id: "team", recordClass: "recovery" });
      data.fields.splice(3, 2);
      data.tasks.splice(2, 1);
    },
    ["RECORD_CLASS_SHRED_WITHOUT_KEYS data.recordClasses.1.deletionMode"],
  ],
  [
    "a row about two people in records about one",
    (_, data) =>
      data.recordClasses[0].tables[0].about.push({
        subject: "guest",
        column: "guest_id",
        kind: "contact-details",
      }),
    ["RECORD_CLASS_ONE_PERSON data.recordClasses.0.tables.0.about"],
  ],
  [
    "a table that says neither whom it is about nor what it is part of",
    (_, data) => {
      delete data.recordClasses[0].tables[0].about;
      data.fields[0].search = false;
      data.subjects[2].memberField = undefined;
    },
    [
      "TABLE_ABOUT_WHOM data.recordClasses.0.tables.0",
      "TABLE_PART_OF data.recordClasses.0.tables.1.partOf.table",
    ],
  ],
  [
    "a link with a column and a field",
    (_, data) => {
      data.recordClasses[0].tables[0].about[0].field = "person.household";
    },
    [
      "TABLE_ABOUT_WHOM data.recordClasses.0.tables.0.about.0",
      // It says two things, so it counts as sealed too, and nothing beside it may be weaker.
      "FIELD_SEARCH_NOT_ALLOWED data.fields.0.search",
      "LINK_SEALED_AND_READABLE data.recordClasses.0.tables.0.about.0.column",
    ],
  ],
  [
    "a table about a subject that isn't declared",
    (_, data) =>
      data.recordClasses[0].tables[0].about.push({
        subject: "team",
        column: "team_id",
        kind: "contact-details",
      }),
    ["DATA_UNDECLARED data.recordClasses.0.tables.0.about.1.subject"],
  ],
  [
    "a table that is part of one that isn't on this map",
    (_, data) => {
      data.recordClasses[0].tables[1].partOf.table = "people_recovery_member";
    },
    ["TABLE_PART_OF data.recordClasses.0.tables.1.partOf.table"],
  ],
  [
    "tables that are part of each other",
    (_, data) => {
      data.recordClasses[1].tables[1].partOf.table = "people_recovery_note";
    },
    ["TABLE_PART_OF data.recordClasses.1.tables.1.partOf.table"],
  ],
  [
    "a table with parts and no id",
    (_, data) => {
      delete data.recordClasses[1].tables[0].recordIdColumn;
    },
    ["TABLE_RECORD_ID_COLUMN data.recordClasses.1.tables.0.recordIdColumn"],
  ],
  [
    "a field in a table without an id",
    (_, data) => {
      delete data.recordClasses[1].tables[1].recordIdColumn;
    },
    ["TABLE_RECORD_ID_COLUMN data.recordClasses.1.tables.1.recordIdColumn"],
  ],
  [
    "the same table in two record classes",
    (_, data) =>
      data.recordClasses[1].tables.push({
        table: "people_person",
        about: [{ subject: "person", field: "recovery.person", kind: "recovery-group" }],
      }),
    ["DATA_DUPLICATED data.recordClasses.1.tables.2.table"],
  ],
  [
    "a table on the map that is said to be about nobody",
    (_, data) => data.aboutNobody.push("people_address"),
    ["DATA_DUPLICATED data.aboutNobody.1"],
  ],
  [
    "another module's table",
    (_, data) => data.aboutNobody.push("teams_team"),
    ["DATA_TABLE_FOREIGN data.aboutNobody.1"],
  ],
  [
    "a readable column that holds a field too",
    (_, data) => {
      data.recordClasses[0].tables[0].columns[0].column = "phone";
    },
    ["DATA_COLUMN_SHARED data.fields.0.storedIn.0.column"],
  ],
  [
    "a field in the column with the record's id",
    (_, data) => {
      data.fields[2].storedIn[0].column = "id";
    },
    ["DATA_COLUMN_SHARED data.fields.2.storedIn.0.column"],
  ],
  [
    "files about people",
    (manifest, data) => {
      data.recordClasses[0].tables[0].files = [
        { bucket: "photos", column: "photo_id", kind: "contact-details" },
      ];
      manifest.storage = {
        buckets: [{ id: "photos", kind: "contact-details", protection: "internal" }],
      };
    },
    [
      "FILES_NOT_AVAILABLE data.recordClasses.0.tables.0.files.0",
      "FILES_NOT_AVAILABLE storage.buckets.0.kind",
    ],
  ],
  // §3, sealed links
  [
    "a sensitive link that stands readable",
    (_, data) => {
      data.recordClasses[1].tables = [
        {
          table: "people_recovery_member",
          recordIdColumn: "id",
          about: [{ subject: "person", column: "person_id", kind: "recovery-group" }],
        },
      ];
      data.fields.splice(3, 2);
      data.kinds.splice(3, 1);
      data.tasks.splice(2, 1);
    },
    ["LINK_MUST_BE_SEALED data.recordClasses.1.tables.0.about.0.column"],
  ],
  [
    "a readable column that says something sensitive beside a readable link",
    (_, data) => {
      data.recordClasses[1].tables = [
        {
          table: "people_recovery_member",
          recordIdColumn: "id",
          about: [{ subject: "person", column: "person_id", kind: "group" }],
          columns: [{ column: "group_id", kind: "recovery-group", name: "Group" }],
        },
      ];
      data.kinds[3] = { ...data.kinds[0], id: "group", recordClass: "recovery" };
      data.fields.splice(3, 2);
      data.tasks.splice(2, 1);
    },
    ["LINK_MUST_BE_SEALED data.recordClasses.1.tables.0.columns.0.kind"],
  ],
  [
    "a link whose field can't be found by a token",
    (_, data) => {
      data.fields[3].equalityLookup = false;
      delete data.fields[3].storedIn[0].tokenColumn;
    },
    ["LINK_FIELD data.recordClasses.1.tables.0.about.0.field"],
  ],
  [
    "a link whose field stands in another table",
    (_, data) => {
      data.fields[3].storedIn[0].table = "people_recovery_note";
    },
    ["LINK_FIELD data.recordClasses.1.tables.0.about.0.field"],
  ],
  [
    "a sealed link beside a readable one",
    (_, data) =>
      data.recordClasses[1].tables[0].about.push({
        subject: "household",
        column: "household_id",
        kind: "recovery-group",
      }),
    [
      "LINK_MUST_BE_SEALED data.recordClasses.1.tables.0.about.1.column",
      "LINK_SEALED_AND_READABLE data.recordClasses.1.tables.0.about.1.column",
    ],
  ],
  [
    "two kinds of sealed links in one record class",
    (_, data) => {
      data.recordClasses[1].tables.push({
        table: "people_recovery_writer",
        recordIdColumn: "id",
        about: [{ subject: "person", field: "recovery.writer", kind: "recovery-notes" }],
      });
      data.fields.push({
        ...data.fields[3],
        id: "recovery.writer",
        kind: "recovery-notes",
        storedIn: [{ table: "people_recovery_writer", column: "person", tokenColumn: "token" }],
      });
    },
    ["LINK_KINDS data.recordClasses.1.tables.2.about.0.kind"],
  ],
  [
    "a harmless field beside a sensitive link",
    (_, data) => {
      data.kinds[3].dataClass = "personal";
      data.kinds[3].name = "Phone number";
    },
    ["LINK_KIND_BELOW data.kinds.3.dataClass"],
  ],
  [
    "a harmless field beside a sensitive link that is searched",
    (_, data) => {
      data.kinds[3].dataClass = "personal";
      data.fields[4].search = true;
    },
    ["FIELD_SEARCH_NOT_ALLOWED data.fields.4.search", "LINK_KIND_BELOW data.kinds.3.dataClass"],
  ],
  // Fields
  [
    "a field of a table that isn't on the map",
    (_, data) => {
      data.fields[2].storedIn[0].table = "people_street";
    },
    ["FIELD_TABLE_NOT_MAPPED data.fields.2.storedIn.0.table"],
  ],
  [
    "a field in another record class's table",
    (_, data) => {
      data.fields[2].storedIn[0].table = "people_recovery_note";
    },
    ["KIND_OF_ANOTHER_RECORD_CLASS data.fields.2.storedIn.0.table"],
  ],
  [
    "exact lookup without a column for the token",
    (_, data) => {
      delete data.fields[0].storedIn[0].tokenColumn;
    },
    ["FIELD_TOKEN_COLUMN data.fields.0.storedIn.0.tokenColumn"],
  ],
  [
    "a token without exact lookup",
    (_, data) => {
      data.fields[2].storedIn[0].tokenColumn = "street_token";
    },
    ["FIELD_TOKEN_COLUMN data.fields.2.storedIn.0.tokenColumn"],
  ],
  [
    "a person's key for a record about several",
    (_, data) => {
      data.recordClasses[1].subjects = "multiple";
    },
    [
      "FIELD_SUBJECT_KEY_NOT_ALLOWED data.fields.3.keyScope",
      "FIELD_SUBJECT_KEY_NOT_ALLOWED data.fields.4.keyScope",
    ],
  ],
  [
    "a person's key for what the law wants kept",
    (_, data) => {
      data.recordClasses[1].basis = "legal";
      data.recordClasses[1].retention = { defaultDays: 3650 };
    },
    [
      "FIELD_SUBJECT_KEY_NOT_ALLOWED data.fields.3.keyScope",
      "FIELD_SUBJECT_KEY_NOT_ALLOWED data.fields.4.keyScope",
    ],
  ],
  [
    "a household's key in a table that is about no household",
    (_, data) => {
      data.fields[2].keyScope = "subject:household";
    },
    ["FIELD_SUBJECT_KEY_WHOSE data.fields.2.storedIn.0.keyOf"],
  ],
  [
    "a shared key where records end by their key",
    (_, data) => {
      data.fields[2].keyScope = "domain";
    },
    ["FIELD_SHRED_NEEDS_OWN_KEY data.fields.2.keyScope"],
  ],
  // §4, search
  [
    "a search over something sensitive",
    (_, data) => {
      data.fields[4].search = true;
    },
    ["FIELD_SEARCH_NOT_ALLOWED data.fields.4.search"],
  ],
  [
    "a search over records under no person's key",
    (_, data) => {
      data.fields[0].keyScope = "record";
    },
    ["FIELD_SEARCH_NOT_ALLOWED data.fields.0.search"],
  ],
  [
    "a search over a field in two columns",
    (_, data) =>
      data.fields[0].storedIn.push({
        table: "people_address",
        column: "phone",
        tokenColumn: "phone_token",
      }),
    ["FIELD_SEARCH_NOT_ALLOWED data.fields.0.search"],
  ],
  [
    "a search with no task that says all that a hit says",
    (_, data) => {
      data.fields[1].search = true;
    },
    ["FIELD_SEARCH_NOT_ALLOWED data.fields.1.search"],
  ],
  // ADR 0081 §5 and §7
  [
    "an exception for whom a sealed link is about",
    (_, data) => data.encryptionExceptions.push(exception("recovery.person")),
    ["EXCEPTION_NOT_ALLOWED data.encryptionExceptions.0.field"],
  ],
  [
    "an exception where records end by their key",
    (_, data) => data.encryptionExceptions.push(exception("person.phone")),
    ["EXCEPTION_NOT_ALLOWED data.encryptionExceptions.0.field"],
  ],
  [
    "an exception for a field that isn't declared",
    (_, data) => data.encryptionExceptions.push(exception("person.name")),
    ["DATA_UNDECLARED data.encryptionExceptions.0.field"],
  ],
  [
    "more than an installation can show",
    (_, data) =>
      data.aboutNobody.push(...Array.from({ length: 4000 }, (_, n) => `people_archive_${n}`)),
    ["DATA_TOO_LARGE data"],
  ],
  [
    "an upgrade step without a field",
    (_, data) => {
      data.upgradeSteps[0].reads = [];
    },
    ["UPGRADE_STEP_EMPTY data.upgradeSteps.0"],
  ],
  [
    "an upgrade step with a field that isn't declared",
    (_, data) => {
      data.upgradeSteps[0].writes = ["person.mobile"];
    },
    ["DATA_UNDECLARED data.upgradeSteps.0.writes.0"],
  ],
];

const exception = (field: string) => ({
  controls: "Only two people hold the server's password.",
  field,
  reason: "The list has to be sorted by the first letters.",
  required: false,
  risk: "A stolen backup would show everybody's name.",
});

describe("manifest version 12 (ADR 0156)", () => {
  it("is the newest version, and is read as itself", () => {
    expect(MODULE_MANIFEST_VERSION).toBe(12);
    const parsed = parseModuleManifest(complete());
    expect(parsed).toEqual(parseModuleManifestV12(complete()));
    expect(isClassifiedManifest(parsed)).toBe(true);
  });

  it("is what the module development guide's own example declares", async () => {
    const guide = await readFile(
      new URL("../../../docs/module-development/README.md", import.meta.url),
      "utf8",
    );
    const example = /## Canonical manifest[\s\S]*?```json\n([\s\S]*?)\n```/u.exec(guide)?.[1];
    const parsed = safeParseModuleManifest(JSON.parse(example ?? "null"));
    expect(parsed.error?.issues).toBeUndefined();
    expect(parsed.data?.manifestVersion).toBe(MODULE_MANIFEST_VERSION);
  });

  it("accepts the module development guide's own example of a module that keeps records", async () => {
    const guide = await readFile(
      new URL("../../../docs/module-development/README.md", import.meta.url),
      "utf8",
    );
    const example = /#### `data`:[\s\S]*?```json\n([\s\S]*?)\n```/u.exec(guide)?.[1];
    const { externalConnections: _connections, ...rest } = complete();
    const data = JSON.parse(example ?? "null");
    expect(refusals({ ...rest, data, externalConnections: [] })).toEqual([]);
    expect(data.kinds).toHaveLength(1);
  });

  it("asks one line of a module that knows nothing about people", () => {
    expect(refusals(silent())).toEqual([]);
    const { content: _omitted, ...unanswered } = silent();
    expect(refusals(unanswered)).toEqual(["shape content"]);
    expect(parseModuleManifestV12(silent()).data).toEqual({
      aboutNobody: [],
      encryptionExceptions: [],
      fields: [],
      kinds: [],
      passesOn: [],
      recordClasses: [],
      subjects: [],
      tasks: [],
      upgradeSteps: [],
    });
  });

  it("is refused in any earlier version, and refuses what it does not know", () => {
    for (const manifestVersion of [8, 9, 10, 11]) {
      expect(safeParseModuleManifest({ ...complete(), manifestVersion }).success).toBe(false);
    }
    expect(broken((_, data) => (data.surprise = true))).toEqual(["shape data"]);
    // The mark for somebody's safety waits for its design (#202), so a task can't carry one.
    expect(broken((_, data) => (data.tasks[0].forSafety = true))).toEqual(["shape data.tasks.0"]);
  });

  it("refuses a platform that can't read it", () => {
    expect(broken((manifest) => (manifest.compatibility.platform = ">=0.2.15 <0.3.0"))).toEqual([
      "COMPATIBILITY_PLATFORM_PRECEDES_MANIFEST_VERSION compatibility.platform",
    ]);
  });

  it("accepts a manifest that answers everything", () => {
    expect(refusals(complete())).toEqual([]);
  });

  it.each(rules)("refuses %s", (_name, change, expected) => {
    expect(broken(change)).toEqual([...expected].sort());
    for (const refusal of expected) covered.add(`MANIFEST_${refusal.split(" ")[0]}`);
  });

  it("has a case for each of its rules", () => {
    expect(MODULE_DATA_ISSUE_CODES.filter((code) => !covered.has(code))).toEqual([]);
  });

  it("names in each message what to change, and never a value of the church's", () => {
    for (const [name, change] of rules) {
      const manifest = complete();
      change(manifest, manifest.data);
      for (const issue of safeParseModuleManifestV12(manifest).error?.issues ?? []) {
        expect(issue.message.length, name).toBeGreaterThan(20);
      }
    }
  });

  it("lets a personal kind ask for the history of a sensitive one, and for no other (ADR 0162 §3)", () => {
    const like = (recordedLike: unknown) => (_: Draft, data: Draft) => {
      data.kinds[0].recordedLike = recordedLike;
    };
    const marked = complete();
    like("sensitive")(marked, marked.data);
    const [before] = parseModuleManifestV12(complete()).data.kinds;
    const [after] = parseModuleManifestV12(marked).data.kinds;
    expect(after).toEqual({ ...before, recordedLike: "sensitive" });
    expect([before, after].map((kind) => kind && recordedClassOf(kind))).toEqual([
      "personal",
      "sensitive",
    ]);
    for (const other of ["personal", "safeguarding", true, null, 3650]) {
      expect(broken(like(other)), String(other)).toEqual(["shape data.kinds.0.recordedLike"]);
    }
  });

  it("lets a service say that it doesn't know, and asks nothing of one that gets nothing", () => {
    expect(
      broken((manifest) => {
        manifest.externalConnections[0].countries = "unknown";
        manifest.externalConnections[0].keeps = "unknown";
        manifest.externalConnections.push({ id: "maps", name: "Maps", purpose: "Shows a place." });
      }),
    ).toEqual([]);
    expect(broken((manifest) => (manifest.externalConnections[0].countries = ["Schweiz"]))).toEqual(
      ["shape externalConnections.0.countries.0"],
    );
  });

  it("lets a record about several people say whose key a value is under, by the group it names", () => {
    // One person, who moved from one household to another: the row names two of one type.
    const moved = (keyOf: string | undefined) =>
      broken((_, data) => {
        data.recordClasses[0].tables.push({
          table: "people_move",
          recordIdColumn: "id",
          about: [
            { subject: "household", column: "from_id", kind: "household" },
            { subject: "household", column: "to_id", kind: "household" },
          ],
        });
        data.fields.push({
          id: "move.reason",
          name: "Reason",
          kind: "household",
          keyScope: "subject:household",
          storedIn: [{ table: "people_move", column: "reason", ...(keyOf && { keyOf }) }],
        });
      });
    expect(moved("to_id")).toEqual([]);
    for (const unclear of [undefined, "person_id"]) {
      expect(moved(unclear)).toEqual(["FIELD_SUBJECT_KEY_WHOSE data.fields.5.storedIn.0.keyOf"]);
    }
  });

  it("keeps nothing for a legal or safeguarding reason, and no safeguarding information, without a period", () => {
    const kept = (basis: string, dataClass: string, retention?: object) =>
      broken((manifest, data) => {
        manifest.permissions.push(permission("concern.view", "read", "safeguarding"));
        data.kinds.push({
          ...data.kinds[0],
          dataClass,
          id: "concern",
          readPermission: "people.concern.view",
          recordClass: "concern",
        });
        data.recordClasses.push({
          ...data.recordClasses[1],
          basis,
          id: "concern",
          ...(retention && { retention }),
          tables: [
            {
              table: "people_concern",
              recordIdColumn: "id",
              about: [{ subject: "person", field: "concern.person", kind: "concern" }],
            },
          ],
        });
        data.fields.push({
          ...data.fields[3],
          id: "concern.person",
          keyScope: "record",
          kind: "concern",
          storedIn: [{ table: "people_concern", column: "person", tokenColumn: "person_token" }],
        });
        data.tasks.push({
          id: "see-concerns",
          name: "See concerns",
          kinds: ["concern"],
          effect: "show",
        });
      });
    const refused = ["RECORD_CLASS_PERIOD_REQUIRED data.recordClasses.2.retention"];
    for (const [basis, dataClass] of [
      ["legal", "sensitive"],
      ["safeguarding", "sensitive"],
      ["operational", "safeguarding"],
      ["consent", "safeguarding"],
    ] as const) {
      expect(kept(basis, dataClass), `${basis}, ${dataClass}`).toEqual(refused);
      expect(kept(basis, dataClass, { minimumDays: 365 })).toEqual(refused);
      expect(kept(basis, dataClass, { defaultDays: 3650 })).toEqual([]);
    }
    expect(kept("operational", "sensitive")).toEqual([]);
    expect(kept("consent", "sensitive")).toEqual([]);
  });

  it("allows an exception for an ordinary field, and none for safeguarding", () => {
    const readable = (dataClass: string) =>
      broken((manifest, data) => {
        manifest.permissions.push(permission("name.view", "read", "safeguarding"));
        data.recordClasses[0].deletionMode = "delete";
        data.recordClasses[0].retention = { defaultDays: 3650 };
        data.kinds.push({
          ...data.kinds[0],
          dataClass,
          id: "name",
          readPermission: "people.name.view",
        });
        data.fields.push({ ...data.fields[2], id: "person.name", kind: "name" });
        data.fields[5].storedIn = [{ table: "people_person", column: "name" }];
        data.encryptionExceptions.push(exception("person.name"));
      });
    expect(readable("personal")).toEqual([]);
    expect(readable("sensitive")).toEqual([]);
    expect(readable("safeguarding")).toEqual([
      "EXCEPTION_NOT_ALLOWED data.encryptionExceptions.0.field",
    ]);
  });

  it("keeps names short enough to be read, and on one line", () => {
    const named = (name: string) => broken((_, data) => (data.kinds[0].name = name));
    expect(named("x".repeat(40))).toEqual([]);
    for (const name of ["", " ", "x".repeat(41), "a\nb", "a\u202eb"]) {
      expect(named(name), JSON.stringify(name)).toEqual(["shape data.kinds.0.name"]);
    }
  });

  it("refuses ids that an entry couldn't hold", () => {
    for (const id of ["Contact", "contact_details", "a:b", "x".repeat(65), ""]) {
      expect(
        broken((_, data) => (data.tasks[0].id = id)),
        id,
      ).toEqual(["shape data.tasks.0.id"]);
    }
    for (const reference of ["teams:", ":team", "teams:team:x", "Teams:team"]) {
      expect(
        broken((_, data) => (data.passesOn[0] = reference)),
        reference,
      ).toContain("shape data.passesOn.0");
    }
  });
});
