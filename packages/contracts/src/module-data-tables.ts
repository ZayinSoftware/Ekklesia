import { z } from "zod";

/**
 * Whether the map of a manifest (ADR 0156 §3) fits the tables a module's migrations really make. Both come
 * from the package, so this needs no database: an author learns it when the module is built, and no church is
 * offered a version that would be refused at its start.
 */

export const MODULE_DATA_TABLE_ISSUE_CODES = Object.freeze([
  "MODULE_DATA_TABLE_UNACCOUNTED",
  "MODULE_DATA_TABLE_MISSING",
  "MODULE_DATA_COLUMN_MISSING",
  "MODULE_DATA_COLUMN_NOT_TEXT",
  "MODULE_DATA_RECORD_ID_NOT_UNIQUE",
  "MODULE_DATA_MAP_LEAVES_OUT",
] as const);
export type ModuleDataTableIssueCode = (typeof MODULE_DATA_TABLE_ISSUE_CODES)[number];

/** Table and column names are the module's own declared words, never anybody's information. */
export interface ModuleDataTableIssue {
  readonly code: ModuleDataTableIssueCode;
  readonly message: string;
  readonly table: string;
}

export interface MigratedTable {
  /** Each column with its PostgreSQL type. */
  readonly columns: ReadonlyMap<string, string>;
  /** Columns that name one row each: unique by themselves, and never empty. */
  readonly identifying: ReadonlySet<string>;
}
export type MigratedTables = ReadonlyMap<string, MigratedTable>;

const snapshotTablesSchema = z.object({
  tables: z.record(
    z.string(),
    z.object({
      name: z.string(),
      columns: z.record(
        z.string(),
        z.object({
          name: z.string(),
          type: z.string(),
          primaryKey: z.boolean(),
          notNull: z.boolean(),
        }),
      ),
      indexes: z
        .record(
          z.string(),
          z.object({
            columns: z.array(z.object({ expression: z.string(), isExpression: z.boolean() })),
            isUnique: z.boolean(),
            where: z.string().optional(),
          }),
        )
        .default(() => ({})),
      uniqueConstraints: z
        .record(z.string(), z.object({ columns: z.array(z.string()) }))
        .default(() => ({})),
    }),
  ),
});

/** The tables a module has once its migrations ran, from the snapshot of the newest one. `undefined` when it
 * isn't a snapshot of the format Ekklesia reads. */
export function readMigratedTables(snapshot: unknown): MigratedTables | undefined {
  const parsed = snapshotTablesSchema.safeParse(snapshot);
  if (!parsed.success) return undefined;
  return new Map(
    Object.values(parsed.data.tables).map((table) => {
      const columns = Object.values(table.columns);
      const unique = new Set<string>();
      for (const constraint of Object.values(table.uniqueConstraints)) {
        if (constraint.columns.length === 1) unique.add(constraint.columns[0] as string);
      }
      for (const index of Object.values(table.indexes)) {
        const [only] = index.columns;
        const whole = index.isUnique && index.where === undefined && index.columns.length === 1;
        if (whole && only?.isExpression === false) unique.add(only.expression);
      }
      // PostgreSQL lets a unique column be empty in any number of rows, and those would have no name.
      const identifying = columns
        .filter(({ name, notNull, primaryKey }) => primaryKey || (notNull && unique.has(name)))
        .map(({ name }) => name);
      return [
        table.name,
        {
          columns: new Map(columns.map(({ name, type }) => [name, type])),
          identifying: new Set(identifying),
        },
      ];
    }),
  );
}

/** The part of a manifest's `data` that says where records stand. */
export interface ModuleDataMap {
  readonly aboutNobody: readonly string[];
  readonly fields: readonly {
    readonly storedIn: readonly {
      readonly column: string;
      readonly table: string;
      readonly tokenColumn?: string | undefined;
    }[];
  }[];
  readonly kinds: readonly unknown[];
  readonly recordClasses: readonly {
    readonly tables: readonly {
      readonly about?: readonly { readonly column?: string | undefined }[] | undefined;
      readonly columns: readonly { readonly column: string }[];
      readonly files: readonly { readonly column: string }[];
      readonly partOf?: { readonly column: string } | undefined;
      readonly recordIdColumn?: string | undefined;
      readonly table: string;
    }[];
  }[];
}

const NO_MAP: ModuleDataMap = Object.freeze({
  aboutNobody: [],
  fields: [],
  kinds: [],
  recordClasses: [],
});

/** What a manifest of any version says of its tables. One that says nothing about people has an empty map. */
export function moduleDataMap(manifest: object | undefined): ModuleDataMap {
  return (manifest as { readonly data?: ModuleDataMap } | undefined)?.data ?? NO_MAP;
}

/** Every column that a manifest accounts for, by its table: `sealed` ones hold a field or its token. */
function mappedColumns(
  data: ModuleDataMap,
): ReadonlyMap<string, ReadonlyMap<string, "readable" | "sealed">> {
  const tables = new Map<string, Map<string, "readable" | "sealed">>();
  for (const { tables: mapped } of data.recordClasses) {
    for (const { about, columns, files, partOf, recordIdColumn, table } of mapped) {
      const names = [
        recordIdColumn,
        partOf?.column,
        ...(about ?? []).map(({ column }) => column),
        ...columns.map(({ column }) => column),
        ...files.map(({ column }) => column),
      ];
      tables.set(
        table,
        new Map(names.flatMap((name) => (name === undefined ? [] : [[name, "readable"]]))),
      );
    }
  }
  for (const { column, table, tokenColumn } of data.fields.flatMap(({ storedIn }) => storedIn)) {
    for (const name of [column, tokenColumn]) {
      if (name !== undefined) tables.get(table)?.set(name, "sealed");
    }
  }
  return tables;
}

/**
 * What a module with kinds says of its tables, against those its migrations make. A table in neither list is
 * refused, so a forgotten one isn't found out when somebody asks for their information.
 */
function checkTables(
  data: ModuleDataMap,
  migrated: MigratedTables,
): readonly ModuleDataTableIssue[] {
  if (data.kinds.length === 0) return [];
  const issues: ModuleDataTableIssue[] = [];
  const mapped = mappedColumns(data);
  const nobody = new Set(data.aboutNobody);
  for (const table of migrated.keys()) {
    if (mapped.has(table) || nobody.has(table)) continue;
    issues.push({
      code: "MODULE_DATA_TABLE_UNACCOUNTED",
      message: `The manifest doesn't say whom ${table} is about. Put it on the map of its record class, or in data.aboutNobody.`,
      table,
    });
  }
  for (const table of [...mapped.keys(), ...nobody]) {
    if (migrated.has(table)) continue;
    issues.push({
      code: "MODULE_DATA_TABLE_MISSING",
      message: `The manifest names ${table}, and no migration makes it.`,
      table,
    });
  }
  for (const [table, columns] of mapped) {
    const there = migrated.get(table);
    if (there === undefined) continue;
    for (const [column, holds] of columns) {
      const type = there.columns.get(column);
      if (type === undefined) {
        issues.push({
          code: "MODULE_DATA_COLUMN_MISSING",
          message: `The manifest names ${table}.${column}, and no migration makes it.`,
          table,
        });
      } else if (holds === "sealed" && type !== "text") {
        issues.push({
          code: "MODULE_DATA_COLUMN_NOT_TEXT",
          message: `${table}.${column} holds encrypted values, so it must be text, and it is ${type}.`,
          table,
        });
      }
    }
  }
  for (const { recordIdColumn, table } of data.recordClasses.flatMap(({ tables }) => tables)) {
    const there = migrated.get(table);
    if (recordIdColumn === undefined || !there?.columns.has(recordIdColumn)) continue;
    if (there.identifying.has(recordIdColumn)) continue;
    issues.push({
      code: "MODULE_DATA_RECORD_ID_NOT_UNIQUE",
      message: `${table}.${recordIdColumn} names one record, so it needs to be the primary key, or unique by itself and NOT NULL.`,
      table,
    });
  }
  return issues;
}

/**
 * What an update would drop from the map though it is still in the database: Core would no longer find it for a
 * person who asks, or erase it. `migrated` is what the new version's migrations leave.
 */
function checkUpdate(
  installed: ModuleDataMap,
  next: ModuleDataMap,
  migrated: MigratedTables,
): readonly ModuleDataTableIssue[] {
  const kept = mappedColumns(next);
  return [...mappedColumns(installed)].flatMap(([table, columns]) => {
    const there = migrated.get(table);
    if (there === undefined) return [];
    const still = kept.get(table);
    const lost =
      still === undefined
        ? [table]
        : [...columns.keys()]
            .filter((column) => there.columns.has(column) && !still.has(column))
            .map((column) => `${table}.${column}`);
    return lost.map((name) => ({
      code: "MODULE_DATA_MAP_LEAVES_OUT" as const,
      message: `The version before had ${name} on the map, and it is still in the database. Keep it there, or remove it with a migration.`,
      table,
    }));
  });
}

/**
 * Everything wrong with what a version says of its tables. `replaced` is the map of the version before, where it
 * is an update: also one that no longer says anything has to say it of what that one left. `newestSnapshot` is
 * asked for only when either knows something about people, and gives `null` for a module without migrations;
 * `undefined` is the answer when it can't be read.
 */
export function checkModuleData(
  maps: { readonly declared: ModuleDataMap; readonly replaced?: ModuleDataMap | undefined },
  newestSnapshot: () => unknown,
): readonly ModuleDataTableIssue[] | undefined {
  const { declared, replaced = NO_MAP } = maps;
  if (declared.kinds.length === 0 && replaced.kinds.length === 0) return [];
  const snapshot = newestSnapshot();
  const migrated =
    snapshot === null ? new Map<string, MigratedTable>() : readMigratedTables(snapshot);
  return (
    migrated && [...checkTables(declared, migrated), ...checkUpdate(replaced, declared, migrated)]
  );
}
