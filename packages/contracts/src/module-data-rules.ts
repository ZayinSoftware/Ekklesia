import { type ProtectionLevel, protectionLevelRank } from "./authorization.js";
import type { ModuleId } from "./identifiers.js";
import {
  INFORMATION_CLASS_MINIMUM_PROTECTION,
  type InformationClass,
  informationClassRank,
  keyScopeSubjectType,
  type ModuleDataDeclaration,
  type ModuleInformationKind,
  type ModuleProtectedFieldDeclaration,
  type ModuleRecordAbout,
  type ModuleRecordClassDeclaration,
  type ModuleRecordTable,
  parseKindReference,
} from "./module-data.js";
import { moduleTablePrefix } from "./module-schema-names.js";

/** The stable codes of manifest version 12's rules (ADR 0156). */
export const MODULE_DATA_ISSUE_CODES = Object.freeze([
  "MANIFEST_DATA_DUPLICATED",
  "MANIFEST_DATA_UNDECLARED",
  "MANIFEST_DATA_REQUIRES_DATABASE_ABI",
  "MANIFEST_DATA_TABLE_FOREIGN",
  "MANIFEST_DATA_COLUMN_SHARED",
  "MANIFEST_KIND_PERMISSION_NOT_FOR_READING",
  "MANIFEST_KIND_PERMISSION_TOO_LOW",
  "MANIFEST_KIND_RECORDED_LIKE",
  "MANIFEST_KIND_STANDS_NOWHERE",
  "MANIFEST_KIND_OF_ANOTHER_RECORD_CLASS",
  "MANIFEST_KIND_MODULE_NOT_A_DEPENDENCY",
  "MANIFEST_TASK_EFFECT_NOT_AVAILABLE",
  "MANIFEST_TASK_KIND_NOT_PASSED_ON",
  "MANIFEST_TASK_KIND_ONLY_OWNER_SHOWS",
  "MANIFEST_TASK_LINK_KIND_MISSING",
  "MANIFEST_SERVICE_RECEIVES_DISAGREES",
  "MANIFEST_SERVICE_RECIPIENT_UNSTATED",
  "MANIFEST_SUBJECT_MEMBER_FIELD",
  "MANIFEST_RECORD_CLASS_CHILDREN_NOT_AVAILABLE",
  "MANIFEST_RECORD_CLASS_WITHOUT_KIND",
  "MANIFEST_RECORD_CLASS_RETENTION_BOUNDS",
  "MANIFEST_RECORD_CLASS_PERIOD_REQUIRED",
  "MANIFEST_RECORD_CLASS_SHRED_WITHOUT_KEYS",
  "MANIFEST_RECORD_CLASS_ONE_PERSON",
  "MANIFEST_TABLE_ABOUT_WHOM",
  "MANIFEST_TABLE_PART_OF",
  "MANIFEST_TABLE_RECORD_ID_COLUMN",
  "MANIFEST_LINK_MUST_BE_SEALED",
  "MANIFEST_LINK_FIELD",
  "MANIFEST_LINK_SEALED_AND_READABLE",
  "MANIFEST_LINK_KINDS",
  "MANIFEST_LINK_KIND_BELOW",
  "MANIFEST_FIELD_TABLE_NOT_MAPPED",
  "MANIFEST_FIELD_TOKEN_COLUMN",
  "MANIFEST_FIELD_SUBJECT_KEY_NOT_ALLOWED",
  "MANIFEST_FIELD_SUBJECT_KEY_WHOSE",
  "MANIFEST_FIELD_SHRED_NEEDS_OWN_KEY",
  "MANIFEST_FIELD_SEARCH_NOT_ALLOWED",
  "MANIFEST_EXCEPTION_NOT_ALLOWED",
  "MANIFEST_UPGRADE_STEP_EMPTY",
  "MANIFEST_FILES_NOT_AVAILABLE",
  "MANIFEST_DATA_TOO_LARGE",
] as const);
export type ModuleDataIssueCode = (typeof MODULE_DATA_ISSUE_CODES)[number];

/** The most that a manifest may say in `content`, `data` and `externalConnections` together, as JSON. An
 * installation shows all of it beside every other module's before it installs one (ADR 0156 §8). */
export const MODULE_DATA_MAX_LENGTH = 64 * 1024;

/** What the rules read of a manifest of version 12. */
export interface ManifestWithData {
  readonly id: string;
  readonly database?: { readonly abi: number } | undefined;
  readonly dependencies: {
    readonly modules: {
      readonly required: Readonly<Record<string, string>>;
      readonly optional: Readonly<Record<string, string>>;
    };
  };
  readonly permissions: readonly {
    readonly id: string;
    readonly access: "read" | "write";
    readonly protection: ProtectionLevel;
  }[];
  readonly storage: { readonly buckets: readonly { readonly kind?: string | undefined }[] };
  readonly externalConnections: readonly {
    readonly id: string;
    readonly receives: readonly string[];
    readonly countries?: unknown;
    readonly keeps?: string | undefined;
  }[];
  readonly content: readonly { readonly id: string }[];
  readonly data: ModuleDataDeclaration;
}

type Path = readonly (string | number)[];
export type ReportDataIssue = (code: ModuleDataIssueCode, message: string, path: Path) => void;

const list = (names: Iterable<string>) => [...names].join(", ");

/** A table of the map with its record class, and the table it leads to, which says whom it is about. */
export interface MappedTable {
  readonly table: ModuleRecordTable;
  readonly recordClass: ModuleRecordClassDeclaration;
  readonly path: Path;
}

/**
 * Whom the rows of a table are about: its own `about`, or that of the table it is part of. `undefined` when
 * the map doesn't lead there, which is an issue of its own.
 */
export function aboutOfTable(
  tables: ReadonlyMap<string, Pick<MappedTable, "table">>,
  name: string,
): readonly ModuleRecordAbout[] | undefined {
  const seen = new Set<string>();
  let current = tables.get(name)?.table;
  while (current?.about === undefined) {
    if (current?.partOf === undefined || seen.has(current.table)) return undefined;
    seen.add(current.table);
    current = tables.get(current.partOf.table)?.table;
  }
  return current.about;
}

/**
 * What a search hit on a field says (ADR 0156 §4): the field's own kind, and those of whom its record is about,
 * because it says that this person has such a record.
 */
export function kindsOfHit(
  data: Pick<ModuleDataDeclaration, "recordClasses">,
  field: Pick<ModuleProtectedFieldDeclaration, "kind" | "storedIn">,
): readonly string[] {
  const tables = new Map<string, Pick<MappedTable, "table">>();
  for (const table of data.recordClasses.flatMap((recordClass) => recordClass.tables)) {
    // A table named twice is refused; until then the first one counts, as in the checks below.
    if (!tables.has(table.table)) tables.set(table.table, { table });
  }
  const about = field.storedIn.flatMap(({ table }) => aboutOfTable(tables, table) ?? []);
  return [...new Set([field.kind, ...about.map(({ kind }) => kind)])];
}

/**
 * The kind of a record class's sealed links, or `undefined` when its links stand readable (ADR 0156 §3).
 * A record class is sealed as a whole or not at all, and then all its links have one kind.
 */
export function sealedLinkKind(
  recordClass: Pick<ModuleRecordClassDeclaration, "tables">,
): string | undefined {
  return recordClass.tables
    .flatMap(({ about }) => about ?? [])
    .find(({ field }) => field !== undefined)?.kind;
}

/** Every rule that ADR 0156 §1 to §4, §6 and §7, and ADR 0081 §5 and §8, let one manifest be checked for. */
export function refineModuleData(manifest: ManifestWithData, report: ReportDataIssue): void {
  const { data } = manifest;
  const kinds = new Map(data.kinds.map((kind) => [kind.id, kind]));
  const recordClasses = new Map(data.recordClasses.map((entry) => [entry.id, entry]));
  const subjects = new Map(data.subjects.map((subject) => [subject.type, subject]));
  const fields = new Map(data.fields.map((field) => [field.id, field]));
  const passedOn = new Set(data.passesOn);
  const connections = new Set(manifest.externalConnections.map(({ id }) => id));

  const refuseRepeated = (names: readonly string[], at: (index: number) => Path) => {
    names.forEach((name, index) => {
      if (names.indexOf(name) !== index) {
        report("MANIFEST_DATA_DUPLICATED", `${name} is declared more than once.`, at(index));
      }
    });
  };
  refuseRepeated([...data.kinds.map(({ id }) => id)], (index) => ["data", "kinds", index, "id"]);
  refuseRepeated(data.passesOn, (index) => ["data", "passesOn", index]);
  for (const key of ["tasks", "recordClasses", "fields", "upgradeSteps"] as const) {
    refuseRepeated(
      data[key].map(({ id }) => id),
      (index) => ["data", key, index, "id"],
    );
  }
  refuseRepeated(
    data.subjects.map(({ type }) => type),
    (index) => ["data", "subjects", index, "type"],
  );
  refuseRepeated(
    manifest.content.map(({ id }) => id),
    (index) => ["content", index, "id"],
  );

  if (
    data.recordClasses.length + data.fields.length + data.upgradeSteps.length > 0 &&
    manifest.database?.abi !== 1
  ) {
    report(
      "MANIFEST_DATA_REQUIRES_DATABASE_ABI",
      "Records about people need Database ABI v1. Declare database: { abi: 1 }.",
      ["data"],
    );
  }

  // --- Kinds (§1) ---------------------------------------------------------------------------------

  const worksWith = (moduleId: string) =>
    Object.hasOwn(manifest.dependencies.modules.required, moduleId) ||
    Object.hasOwn(manifest.dependencies.modules.optional, moduleId);
  const checkOwner = (reference: string, path: Path) => {
    const { moduleId } = parseKindReference(reference);
    if (moduleId === undefined || worksWith(moduleId)) return;
    report(
      "MANIFEST_KIND_MODULE_NOT_A_DEPENDENCY",
      moduleId === manifest.id
        ? `${reference} is this module's own kind. Name it by its id alone.`
        : `${reference} belongs to a module that this one doesn't say it works with. Name ${moduleId} in dependencies.modules.`,
      path,
    );
  };
  data.passesOn.forEach((reference, index) => {
    checkOwner(reference, ["data", "passesOn", index]);
  });

  const permissions = new Map(
    manifest.permissions.map((permission) => [permission.id, permission]),
  );
  data.kinds.forEach((kind, index) => {
    const at = ["data", "kinds", index] as const;
    const permission = permissions.get(kind.readPermission);
    const minimum = INFORMATION_CLASS_MINIMUM_PROTECTION[kind.dataClass];
    if (permission === undefined) {
      report(
        "MANIFEST_DATA_UNDECLARED",
        `${kind.readPermission} is not declared in this manifest's permissions.`,
        [...at, "readPermission"],
      );
    } else if (permission.access !== "read") {
      report(
        "MANIFEST_KIND_PERMISSION_NOT_FOR_READING",
        `${permission.id} is a write permission. Reading ${kind.id} needs one whose access is read.`,
        [...at, "readPermission"],
      );
    } else if (protectionLevelRank(permission.protection) < protectionLevelRank(minimum)) {
      report(
        "MANIFEST_KIND_PERMISSION_TOO_LOW",
        `${kind.dataClass} information needs a reading permission of at least ${minimum} protection, and ${permission.id} is ${permission.protection}.`,
        [...at, "readPermission"],
      );
    }
    if (
      kind.recordedLike !== undefined &&
      informationClassRank(kind.recordedLike) <= informationClassRank(kind.dataClass)
    ) {
      report(
        "MANIFEST_KIND_RECORDED_LIKE",
        `${kind.id} is ${kind.dataClass}, and its history is kept like that already. recordedLike only names a higher class.`,
        [...at, "recordedLike"],
      );
    }
    if (!recordClasses.has(kind.recordClass)) {
      report(
        "MANIFEST_DATA_UNDECLARED",
        `${kind.recordClass} is not declared in data.recordClasses.`,
        [...at, "recordClass"],
      );
    }
    if (kind.copyOf !== undefined) checkOwner(kind.copyOf, [...at, "copyOf"]);
  });

  // --- The map (§3) -------------------------------------------------------------------------------

  /** The kinds that stand somewhere. */
  const placed = new Set(data.fields.map(({ kind }) => kind));
  const place = (
    kindId: string,
    recordClass: ModuleRecordClassDeclaration,
    path: Path,
  ): ModuleInformationKind | undefined => {
    placed.add(kindId);
    const kind = kinds.get(kindId);
    if (kind === undefined) {
      report("MANIFEST_DATA_UNDECLARED", `${kindId} is not declared in data.kinds.`, path);
    } else if (kind.recordClass !== recordClass.id) {
      report(
        "MANIFEST_KIND_OF_ANOTHER_RECORD_CLASS",
        `${kindId} belongs to the record class ${kind.recordClass}, and this table to ${recordClass.id}. A table's rows have one period and one end.`,
        path,
      );
    }
    return kind;
  };

  const tables = new Map<string, MappedTable>();
  data.recordClasses.forEach((recordClass, classIndex) => {
    recordClass.tables.forEach((table, tableIndex) => {
      const path = ["data", "recordClasses", classIndex, "tables", tableIndex] as const;
      if (tables.has(table.table)) {
        report("MANIFEST_DATA_DUPLICATED", `${table.table} is on the map more than once.`, [
          ...path,
          "table",
        ]);
        return;
      }
      tables.set(table.table, { path, recordClass, table });
    });
  });
  const prefix = moduleTablePrefix(manifest.id as ModuleId);
  const checkOwnTable = (name: string, path: Path) => {
    if (!name.startsWith(prefix)) {
      report(
        "MANIFEST_DATA_TABLE_FOREIGN",
        `Tables owned by this module begin with ${prefix}`,
        path,
      );
    }
  };
  refuseRepeated(data.aboutNobody, (index) => ["data", "aboutNobody", index]);
  data.aboutNobody.forEach((name, index) => {
    const path = ["data", "aboutNobody", index];
    checkOwnTable(name, path);
    if (tables.has(name)) {
      report(
        "MANIFEST_DATA_DUPLICATED",
        `${name} is on the map, so it can't be about nobody.`,
        path,
      );
    }
  });

  /** What each table's columns are used for. An id may also be whom the row is about. */
  const columns = new Map<string, "id" | "link" | "used">();
  const useColumn = (table: string, column: string, use: "id" | "link" | "used", path: Path) => {
    const key = `${table}.${column}`;
    const taken = columns.get(key);
    if (taken !== undefined && !(taken === "id" && use === "link")) {
      report(
        "MANIFEST_DATA_COLUMN_SHARED",
        `${key} is named for two things. A column holds one, and a field's holds nothing else.`,
        path,
      );
    }
    columns.set(key, use);
  };

  const isPerson = (type: string) => {
    const subject = subjects.get(type);
    return subject !== undefined && subject.is !== "group";
  };

  for (const { path, recordClass, table } of tables.values()) {
    checkOwnTable(table.table, [...path, "table"]);
    if (table.recordIdColumn !== undefined) {
      useColumn(table.table, table.recordIdColumn, "id", [...path, "recordIdColumn"]);
    }
    if ((table.about === undefined) === (table.partOf === undefined)) {
      report(
        "MANIFEST_TABLE_ABOUT_WHOM",
        "Say whom a row is about (about), or which record it belongs to (partOf), and not both.",
        path,
      );
    }
    table.about?.forEach((about, index) => {
      const at = [...path, "about", index];
      if (!subjects.has(about.subject)) {
        report("MANIFEST_DATA_UNDECLARED", `${about.subject} is not declared in data.subjects.`, [
          ...at,
          "subject",
        ]);
      }
      const kind = place(about.kind, recordClass, [...at, "kind"]);
      if ((about.column === undefined) === (about.field === undefined)) {
        report(
          "MANIFEST_TABLE_ABOUT_WHOM",
          "Name the readable column with the subject's id, or the sealed field, and not both.",
          at,
        );
        return;
      }
      if (about.column !== undefined) {
        useColumn(table.table, about.column, "link", [...at, "column"]);
        if (kind !== undefined && kind.dataClass !== "personal") {
          report(
            "MANIFEST_LINK_MUST_BE_SEALED",
            `That this row exists says ${kind.id}, which is ${kind.dataClass}, so whom it is about can't stand readable. Name a field that holds it instead of a column.`,
            [...at, "column"],
          );
        }
        return;
      }
      const field = fields.get(about.field as string);
      const stored = field?.storedIn.some((entry) => entry.table === table.table);
      if (field === undefined || !stored || !field.equalityLookup || field.kind !== about.kind) {
        report(
          "MANIFEST_LINK_FIELD",
          `${about.field} must be a field of the kind ${about.kind} that stands in ${table.table}, with equalityLookup, so that the module finds its rows by the token.`,
          [...at, "field"],
        );
      }
    });
    const people = (table.about ?? []).filter(({ subject }) => isPerson(subject));
    if (recordClass.subjects === "single" && people.length > 1) {
      report(
        "MANIFEST_RECORD_CLASS_ONE_PERSON",
        `A row of ${table.table} names two people, and ${recordClass.id} says that its records are about one.`,
        [...path, "about"],
      );
    }
    if (table.partOf !== undefined) {
      const { column, table: above } = table.partOf;
      const at = [...path, "partOf"];
      useColumn(table.table, column, "used", [...at, "column"]);
      const parent = tables.get(above);
      if (parent === undefined || parent.recordClass !== recordClass) {
        report(
          "MANIFEST_TABLE_PART_OF",
          `${above} is not on the map of ${recordClass.id}. A record ends as a whole, so its tables belong to one record class.`,
          [...at, "table"],
        );
      } else if (parent.table.recordIdColumn === undefined) {
        report(
          "MANIFEST_TABLE_RECORD_ID_COLUMN",
          `${table.table} is part of ${above}, so ${above} must name its recordIdColumn.`,
          [...parent.path, "recordIdColumn"],
        );
      } else if (aboutOfTable(tables, table.table) === undefined) {
        report(
          "MANIFEST_TABLE_PART_OF",
          `Following partOf from ${table.table} never comes to a table that says whom it is about.`,
          [...at, "table"],
        );
      }
    }
    table.columns.forEach(({ column, kind: kindId }, index) => {
      const at = [...path, "columns", index];
      useColumn(table.table, column, "used", [...at, "column"]);
      const kind = place(kindId, recordClass, [...at, "kind"]);
      if (
        kind !== undefined &&
        kind.dataClass !== "personal" &&
        sealedLinkKind(recordClass) === undefined
      ) {
        report(
          "MANIFEST_LINK_MUST_BE_SEALED",
          `${column} says ${kind.id}, which is ${kind.dataClass}, beside whom the row is about. Store it as a field.`,
          [...at, "kind"],
        );
      }
    });
    table.files.forEach(({ kind }, index) => {
      placed.add(kind);
      report(
        "MANIFEST_FILES_NOT_AVAILABLE",
        "Files about people can't be declared before Ekklesia encrypts them.",
        [...path, "files", index],
      );
    });
  }
  manifest.storage.buckets.forEach(({ kind }, index) => {
    if (kind === undefined) return;
    placed.add(kind);
    report(
      "MANIFEST_FILES_NOT_AVAILABLE",
      "Files about people can't be declared before Ekklesia encrypts them.",
      ["storage", "buckets", index, "kind"],
    );
  });
  data.kinds.forEach(({ id }, index) => {
    if (placed.has(id)) return;
    report(
      "MANIFEST_KIND_STANDS_NOWHERE",
      `No field and no place on the map holds ${id}, so nobody's could be found or erased.`,
      ["data", "kinds", index, "id"],
    );
  });

  // --- Record classes, and links that are sealed (§3) ----------------------------------------------

  data.recordClasses.forEach((recordClass, index) => {
    const at = ["data", "recordClasses", index] as const;
    if (recordClass.children) {
      report(
        "MANIFEST_RECORD_CLASS_CHILDREN_NOT_AVAILABLE",
        "Records about children can't be declared before the safeguarding design is accepted.",
        [...at, "children"],
      );
    }
    const own = data.kinds.filter((kind) => kind.recordClass === recordClass.id);
    if (own.length === 0) {
      report("MANIFEST_RECORD_CLASS_WITHOUT_KIND", `No kind belongs to ${recordClass.id}.`, [
        ...at,
        "id",
      ]);
    }
    const { defaultDays, maximumDays, minimumDays } = recordClass.retention;
    const kept = defaultDays ?? Number.POSITIVE_INFINITY;
    if (kept < minimumDays || kept > (maximumDays ?? Number.POSITIVE_INFINITY)) {
      report(
        "MANIFEST_RECORD_CLASS_RETENTION_BOUNDS",
        "The default retention must lie between the minimum and the maximum. A class with a maximum needs a default.",
        [...at, "retention"],
      );
    }
    // What a deletion request may not end, and what is about safeguarding, never stays without a period.
    const why =
      recordClass.basis === "legal" || recordClass.basis === "safeguarding"
        ? `are kept for a ${recordClass.basis} reason`
        : own.some(({ dataClass }) => dataClass === "safeguarding")
          ? "hold safeguarding information"
          : undefined;
    if (why !== undefined && defaultDays === null) {
      report(
        "MANIFEST_RECORD_CLASS_PERIOD_REQUIRED",
        `Records of ${recordClass.id} ${why}. State how many days they are kept, in retention.defaultDays.`,
        [...at, "retention"],
      );
    }
    if (
      recordClass.deletionMode === "shred" &&
      !data.fields.some(({ kind }) => kinds.get(kind)?.recordClass === recordClass.id)
    ) {
      report(
        "MANIFEST_RECORD_CLASS_SHRED_WITHOUT_KEYS",
        "No field belongs to this record class, so it has no keys to destroy. Declare another deletionMode.",
        [...at, "deletionMode"],
      );
    }

    const link = kinds.get(sealedLinkKind(recordClass) ?? "");
    if (link === undefined) return;
    recordClass.tables.forEach((table, tableIndex) => {
      table.about?.forEach((about, aboutIndex) => {
        const path = [...at, "tables", tableIndex, "about", aboutIndex];
        if (about.column !== undefined) {
          report(
            "MANIFEST_LINK_SEALED_AND_READABLE",
            `${recordClass.id} has sealed links, and a readable one beside them would give them away. What may stand readable goes into another record class.`,
            [...path, "column"],
          );
        } else if (about.kind !== link.id) {
          report(
            "MANIFEST_LINK_KINDS",
            `The sealed links of ${recordClass.id} already say ${link.id}. A link that says something else goes into another record class.`,
            [...path, "kind"],
          );
        }
      });
    });
    for (const kind of own) {
      if (informationClassRank(kind.dataClass) >= informationClassRank(link.dataClass)) continue;
      report(
        "MANIFEST_LINK_KIND_BELOW",
        `Everything in ${recordClass.id} also says ${link.id}, so ${kind.id} is ${link.dataClass} too, and not ${kind.dataClass}.`,
        ["data", "kinds", data.kinds.indexOf(kind), "dataClass"],
      );
    }
  });

  data.subjects.forEach(({ is, memberField, type }, index) => {
    if (memberField === undefined) return;
    const field = fields.get(memberField);
    const ofPerson = field?.storedIn.some(({ table }) =>
      aboutOfTable(tables, table)?.some(({ subject }) => isPerson(subject)),
    );
    if (is !== "group" || !ofPerson) {
      report(
        "MANIFEST_SUBJECT_MEMBER_FIELD",
        is === "group"
          ? `${memberField} must be a field of a table that is about a person: it says which ${type} they belong to.`
          : "Only a group has a memberField.",
        ["data", "subjects", index, "memberField"],
      );
    }
  });

  // --- Fields (ADR 0081 §5 and §8, ADR 0156 §3 and §4) ---------------------------------------------

  const linkFields = new Set(
    data.recordClasses.flatMap((recordClass) =>
      recordClass.tables.flatMap(({ about }) => (about ?? []).map(({ field }) => field)),
    ),
  );
  data.fields.forEach((field, index) => {
    const at = ["data", "fields", index] as const;
    const kind = kinds.get(field.kind);
    if (kind === undefined) {
      report("MANIFEST_DATA_UNDECLARED", `${field.kind} is not declared in data.kinds.`, [
        ...at,
        "kind",
      ]);
    }
    const recordClass = recordClasses.get(kind?.recordClass ?? "");
    const subject = keyScopeSubjectType(field.keyScope);
    if (subject !== undefined && !subjects.has(subject)) {
      report("MANIFEST_DATA_UNDECLARED", `${subject} is not declared in data.subjects.`, [
        ...at,
        "keyScope",
      ]);
    }
    if (subject !== undefined && recordClass?.subjects === "multiple") {
      report(
        "MANIFEST_FIELD_SUBJECT_KEY_NOT_ALLOWED",
        `A record of ${recordClass.id} can be about several people, and destroying one ${subject}'s key would erase what is about the others. Use the record key scope.`,
        [...at, "keyScope"],
      );
    }
    if (
      subject !== undefined &&
      (recordClass?.basis === "legal" || recordClass?.basis === "safeguarding")
    ) {
      report(
        "MANIFEST_FIELD_SUBJECT_KEY_NOT_ALLOWED",
        `Records of ${recordClass.id} are kept for a ${recordClass.basis} reason, and must outlive a deletion request. Use the domain or record key scope.`,
        [...at, "keyScope"],
      );
    }
    if (field.keyScope === "domain" && recordClass?.deletionMode === "shred") {
      report(
        "MANIFEST_FIELD_SHRED_NEEDS_OWN_KEY",
        `Records of ${recordClass.id} end by destroying their keys, and a domain key is shared. Use the record or subject key scope.`,
        [...at, "keyScope"],
      );
    }

    field.storedIn.forEach((stored, storedIndex) => {
      const storedAt = [...at, "storedIn", storedIndex];
      const mapped = tables.get(stored.table);
      if (mapped === undefined) {
        report(
          "MANIFEST_FIELD_TABLE_NOT_MAPPED",
          `${stored.table} is not on the map, so nobody could tell whose ${field.id} stands there. Add it to its record class's tables.`,
          [...storedAt, "table"],
        );
      } else {
        if (recordClass !== undefined && mapped.recordClass !== recordClass) {
          report(
            "MANIFEST_KIND_OF_ANOTHER_RECORD_CLASS",
            `${field.kind} belongs to the record class ${recordClass.id}, and ${stored.table} to ${mapped.recordClass.id}. A table's rows have one period and one end.`,
            [...storedAt, "table"],
          );
        }
        if (mapped.table.recordIdColumn === undefined) {
          report(
            "MANIFEST_TABLE_RECORD_ID_COLUMN",
            `${field.id} stands in ${stored.table}, so the table must name its recordIdColumn.`,
            [...mapped.path, "recordIdColumn"],
          );
        }
      }
      useColumn(stored.table, stored.column, "used", [...storedAt, "column"]);
      if (stored.tokenColumn !== undefined) {
        useColumn(stored.table, stored.tokenColumn, "used", [...storedAt, "tokenColumn"]);
      }
      if ((stored.tokenColumn !== undefined) !== field.equalityLookup) {
        report(
          "MANIFEST_FIELD_TOKEN_COLUMN",
          field.equalityLookup
            ? "Name the column with the value's token, so that Core writes it again with the value."
            : "Only a field with equalityLookup has a tokenColumn.",
          [...storedAt, "tokenColumn"],
        );
      }
      const about = aboutOfTable(tables, stored.table);
      const whose = (about ?? [])
        .filter((entry) => entry.subject === subject)
        .map((entry) => entry.column ?? (entry.field as string));
      if (subject === undefined ? stored.keyOf !== undefined : about !== undefined) {
        const clear =
          subject !== undefined &&
          (stored.keyOf === undefined ? whose.length === 1 : whose.includes(stored.keyOf));
        if (!clear) {
          report(
            "MANIFEST_FIELD_SUBJECT_KEY_WHOSE",
            subject === undefined
              ? "Only a field with a subject:<type> key scope says whose key it is under."
              : whose.length === 0
                ? `A row of ${stored.table} is about no ${subject}, so this value would be under nobody's key.`
                : `Say in keyOf whose key this value is under: ${list(whose)}.`,
            [...storedAt, "keyOf"],
          );
        }
      }
    });

    if (field.search) {
      const why = whyNotSearched(field, {
        about: field.storedIn.flatMap(({ table }) => aboutOfTable(tables, table) ?? []),
        isPerson,
        kinds,
        recordClass,
      });
      if (why !== undefined) {
        report("MANIFEST_FIELD_SEARCH_NOT_ALLOWED", why, [...at, "search"]);
      } else {
        const said = kindsOfHit(data, field);
        if (!data.tasks.some((task) => said.every((id) => task.kinds.includes(id)))) {
          report(
            "MANIFEST_FIELD_SEARCH_NOT_ALLOWED",
            `A hit says ${list(said)}. Declare a task for the search that names all of it.`,
            [...at, "search"],
          );
        }
      }
    }
  });

  // --- Tasks (§2), and who else gets it (§6) --------------------------------------------------------

  const linkOf = (kindId: string) => {
    const recordClass = recordClasses.get(kinds.get(kindId)?.recordClass ?? "");
    return recordClass === undefined ? undefined : sealedLinkKind(recordClass);
  };
  const sent = new Map<string, Set<string>>();
  data.tasks.forEach((task, index) => {
    const at = ["data", "tasks", index] as const;
    const { effect } = task;
    const service = typeof effect === "object" ? effect.service : undefined;
    if (effect === "device") {
      report(
        "MANIFEST_TASK_EFFECT_NOT_AVAILABLE",
        "Information can't be kept on a device before that design is accepted.",
        [...at, "effect"],
      );
    }
    if (service !== undefined && !connections.has(service)) {
      report("MANIFEST_DATA_UNDECLARED", `${service} is not declared in externalConnections.`, [
        ...at,
        "effect",
        "service",
      ]);
    }
    refuseRepeated(task.kinds, (kindIndex) => [...at, "kinds", kindIndex]);
    task.kinds.forEach((reference, kindIndex) => {
      const path = [...at, "kinds", kindIndex];
      if (parseKindReference(reference).moduleId !== undefined) {
        if (!passedOn.has(reference)) {
          report("MANIFEST_TASK_KIND_NOT_PASSED_ON", `${reference} is not in data.passesOn.`, path);
        } else if (
          service === undefined &&
          !(["device", "export", "print"] as unknown[]).includes(effect)
        ) {
          report(
            "MANIFEST_TASK_KIND_ONLY_OWNER_SHOWS",
            `${reference} is recorded by its own module when it is given to this one. Name it only in a task that exports, prints, or sends it.`,
            path,
          );
        }
        return;
      }
      if (!kinds.has(reference)) {
        report("MANIFEST_DATA_UNDECLARED", `${reference} is not declared in data.kinds.`, path);
        return;
      }
      const link = linkOf(reference);
      if (link !== undefined && !task.kinds.includes(link)) {
        report(
          "MANIFEST_TASK_LINK_KIND_MISSING",
          `Whoever opens ${reference} also learns ${link}. Name both.`,
          path,
        );
      }
    });
    if (service !== undefined) {
      sent.set(service, new Set([...(sent.get(service) ?? []), ...task.kinds]));
    }
  });
  manifest.externalConnections.forEach((connection, index) => {
    const at = ["externalConnections", index] as const;
    const given = sent.get(connection.id) ?? new Set<string>();
    const receives = new Set(connection.receives);
    refuseRepeated(connection.receives, (kindIndex) => [...at, "receives", kindIndex]);
    const unsaid = [...given].filter((kind) => !receives.has(kind));
    const unsent = [...receives].filter((kind) => !given.has(kind));
    if (unsaid.length + unsent.length > 0) {
      report(
        "MANIFEST_SERVICE_RECEIVES_DISAGREES",
        unsaid.length > 0
          ? `A task sends ${list(unsaid)} to ${connection.id}, and receives doesn't say so.`
          : `${connection.id} receives ${list(unsent)}, and no task sends it.`,
        [...at, "receives"],
      );
    }
    for (const key of ["countries", "keeps"] as const) {
      if (receives.size > 0 && connection[key] === undefined) {
        report(
          "MANIFEST_SERVICE_RECIPIENT_UNSTATED",
          `${connection.id} gets information about people. Say ${key === "countries" ? "in which countries it is" : "how long it keeps it"}, or "unknown".`,
          [...at, key],
        );
      }
    }
  });

  // --- Exceptions and upgrade steps (ADR 0081 §5 and §7) --------------------------------------------

  refuseRepeated(
    data.encryptionExceptions.map(({ field }) => field),
    (index) => ["data", "encryptionExceptions", index, "field"],
  );
  data.encryptionExceptions.forEach(({ field: fieldId }, index) => {
    const path = ["data", "encryptionExceptions", index, "field"];
    const kind = kinds.get(fields.get(fieldId)?.kind ?? "");
    if (!fields.has(fieldId)) {
      report("MANIFEST_DATA_UNDECLARED", `${fieldId} is not declared in data.fields.`, path);
      return;
    }
    const recordClass = recordClasses.get(kind?.recordClass ?? "");
    const why =
      kind?.dataClass === "safeguarding"
        ? "Safeguarding information is always encrypted. No exception exists."
        : linkFields.has(fieldId)
          ? "Whom a sealed link is about never stands readable. No exception exists."
          : recordClass?.deletionMode === "shred"
            ? `Records of ${recordClass.id} end by destroying their keys, which erases nothing that is readable. Give this field a record class with another deletionMode.`
            : undefined;
    if (why !== undefined) report("MANIFEST_EXCEPTION_NOT_ALLOWED", why, path);
  });
  data.upgradeSteps.forEach((step, index) => {
    const at = ["data", "upgradeSteps", index] as const;
    if (step.reads.length + step.writes.length === 0) {
      report("MANIFEST_UPGRADE_STEP_EMPTY", "Name the fields this step reads or writes.", at);
    }
    for (const key of ["reads", "writes"] as const) {
      step[key].forEach((fieldId, fieldIndex) => {
        if (fields.has(fieldId)) return;
        report(
          "MANIFEST_DATA_UNDECLARED",
          `${fieldId} is not declared in data.fields. A field stays declared until nothing is stored under it.`,
          [...at, key, fieldIndex],
        );
      });
    }
  });
  const { length } = JSON.stringify([manifest.content, data, manifest.externalConnections]);
  if (length > MODULE_DATA_MAX_LENGTH) {
    report(
      "MANIFEST_DATA_TOO_LARGE",
      `content, data and externalConnections are ${length} characters long as JSON. The most is ${MODULE_DATA_MAX_LENGTH}.`,
      ["data"],
    );
  }
}

/** Why Core may not search a field (ADR 0156 §4): a hit says more than the value. */
function whyNotSearched(
  field: ModuleProtectedFieldDeclaration,
  facts: {
    readonly about: readonly ModuleRecordAbout[];
    readonly isPerson: (type: string) => boolean;
    readonly kinds: ReadonlyMap<string, { readonly dataClass: InformationClass }>;
    readonly recordClass: ModuleRecordClassDeclaration | undefined;
  },
): string | undefined {
  const { about, isPerson, kinds, recordClass } = facts;
  const subject = keyScopeSubjectType(field.keyScope);
  const personal = (id: string) => (kinds.get(id)?.dataClass ?? "personal") === "personal";
  if (recordClass !== undefined && sealedLinkKind(recordClass) !== undefined) {
    return `A hit would say that somebody has a record of ${recordClass.id}, whose links are sealed. Nothing there is searched.`;
  }
  if (!personal(field.kind) || !about.every(({ kind }) => personal(kind))) {
    return "Only personal information is searched, and only where whom it is about is personal too.";
  }
  if (subject === undefined || !isPerson(subject)) {
    return "Only a field under a person's key is searched, so that each hit is somebody who can be named.";
  }
  if (field.storedIn.length !== 1) return "A field that is searched stands in one column.";
  if (recordClass?.children === true) return "Nothing about children is searched.";
  return undefined;
}
