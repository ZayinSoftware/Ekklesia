import { SnapshotReaderError } from "./errors.js";
import { runQuery, type SnapshotSession } from "./session.js";

/**
 * What a snapshot reader reads, and where it keeps its progress. Both are Core's own constants —
 * the event log (ADR 0075) and the security audit (ADR 0080) — never anything a module supplies.
 * Every identifier is checked against a strict pattern and always quoted, so a definition can never
 * carry SQL.
 */

const identifierPattern = /^[a-z_][a-z0-9_]{0,62}$/u;

export type SnapshotKeyType = "bigint" | "integer" | "text";

export interface SnapshotKeyColumn {
  readonly name: string;
  readonly type: SnapshotKeyType;
}

export interface SnapshotTableName {
  readonly schema: string;
  readonly name: string;
}

/**
 * A table of rows, each written by one transaction whose id it stores. A row belongs to the first
 * window whose `target` snapshot was taken after that transaction committed (ADR 0075 §3).
 *
 * - `xidColumn` is `xid8`, `NOT NULL`, and holds the writing transaction's
 *   `pg_current_xact_id()`, set by the table's single append function.
 * - `keyColumns` is the order rows are read in within a window, and the keyset the window resumes
 *   from: `(stream, stream_version)` for the event log, `(position)` for the audit sealer. Each is
 *   `NOT NULL`, and a `text` key is declared `COLLATE "C"`, so the order is the same on every server
 *   and an index can serve it. Together they must be unique.
 * - `columns` are returned with each row, besides the key columns.
 */
export interface SnapshotSourceDefinition {
  readonly table: SnapshotTableName;
  readonly xidColumn: string;
  readonly keyColumns: readonly SnapshotKeyColumn[];
  readonly columns: readonly string[];
}

/**
 * The table holding one row of progress per reader (an event consumer, or the audit sealer). The
 * reader identifies its row by `identityColumns` (all `text`), and requires four columns with fixed
 * names:
 *
 * | Column | Type | Meaning |
 * | --- | --- | --- |
 * | `done_snapshot` | `pg_snapshot`, nullable | Every row whose transaction is visible in it has been dealt with. Null until the reader has a starting point. |
 * | `target_snapshot` | `pg_snapshot`, nullable | The snapshot the current window ends at, or null between windows. |
 * | `window_key` | `jsonb`, nullable | The key of the last row dealt with in the current window. |
 * | `generation` | `bigint`, `NOT NULL` | The fencing token: incremented by every claim. |
 */
export interface SnapshotCursorDefinition {
  readonly table: SnapshotTableName;
  readonly identityColumns: readonly string[];
  /**
   * For a cursor its reader may not write directly (the event consumer's, ADR 0085 §4): the Core
   * functions that perform each of the reader's writes instead. The reader's reads are unchanged;
   * its writes become calls, and each function applies the reader's own predicates itself. Such a
   * cursor has exactly one identity column, the integer key its claim locks.
   */
  readonly transitions?: SnapshotCursorTransitions;
}

/**
 * The functions a function-backed cursor's writes go through, each called with the cursor's key
 * (`integer`) and, after the claim, the claimer's generation (`bigint`). None accepts a snapshot.
 *
 * - `claim(key) → bigint`: the caller's session must hold the claim's advisory lock.
 * - `fence(key, generation) → (done, target, window_key, generation)`, locking the row.
 * - `beginWindow(key, generation) → text`: takes `target` itself, with restore check B.
 * - `advanceWindow(key, generation, …keyValues)`: only the window's next row, which it recomputes.
 * - `completeWindow(key, generation) → text`: only when nothing is left in the window.
 *
 * A function-backed cursor is never restarted through the reader: its restarts are the owner's own
 * transitions (an event consumer's reconciliation and re-baseline).
 */
export interface SnapshotCursorTransitions {
  readonly claim: string;
  readonly fence: string;
  readonly beginWindow: string;
  readonly advanceWindow: string;
  readonly completeWindow: string;
}

export const CURSOR_COLUMNS = Object.freeze({
  done: "done_snapshot",
  generation: "generation",
  target: "target_snapshot",
  windowKey: "window_key",
});

function invalid(): never {
  throw new SnapshotReaderError("SNAPSHOT_READER_DEFINITION_INVALID");
}

export function quoteIdentifier(value: unknown): string {
  if (typeof value !== "string" || !identifierPattern.test(value)) {
    invalid();
  }
  return `"${value}"`;
}

export function quoteTable(table: SnapshotTableName): string {
  return `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`;
}

function checkTable(table: unknown): SnapshotTableName {
  if (typeof table !== "object" || table === null) {
    invalid();
  }
  const { schema, name } = table as SnapshotTableName;
  quoteIdentifier(schema);
  quoteIdentifier(name);
  return Object.freeze({ schema, name });
}

const keyTypes: ReadonlySet<string> = new Set(["bigint", "integer", "text"]);

/** Validates a source definition and freezes it. Throws `SNAPSHOT_READER_DEFINITION_INVALID`. */
export function defineSnapshotSource(
  definition: SnapshotSourceDefinition,
): SnapshotSourceDefinition {
  if (typeof definition !== "object" || definition === null) {
    invalid();
  }
  const table = checkTable(definition.table);
  quoteIdentifier(definition.xidColumn);
  if (!Array.isArray(definition.keyColumns) || definition.keyColumns.length === 0) {
    invalid();
  }
  if (definition.keyColumns.length > 4 || !Array.isArray(definition.columns)) {
    invalid();
  }
  const keyColumns = definition.keyColumns.map((column) => {
    quoteIdentifier(column?.name);
    if (!keyTypes.has(column.type)) {
      invalid();
    }
    return Object.freeze({ name: column.name, type: column.type });
  });
  for (const column of definition.columns) {
    quoteIdentifier(column);
  }
  const names = [definition.xidColumn, ...keyColumns.map((column) => column.name)];
  if (
    new Set(names).size !== names.length ||
    new Set(definition.columns).size !== definition.columns.length
  ) {
    invalid();
  }
  return Object.freeze({
    table,
    xidColumn: definition.xidColumn,
    keyColumns: Object.freeze(keyColumns),
    columns: Object.freeze([...definition.columns]),
  });
}

/** Validates a cursor definition and freezes it. Throws `SNAPSHOT_READER_DEFINITION_INVALID`. */
export function defineSnapshotCursor(
  definition: SnapshotCursorDefinition,
): SnapshotCursorDefinition {
  if (typeof definition !== "object" || definition === null) {
    invalid();
  }
  const table = checkTable(definition.table);
  if (
    !Array.isArray(definition.identityColumns) ||
    definition.identityColumns.length === 0 ||
    definition.identityColumns.length > 4
  ) {
    invalid();
  }
  for (const column of definition.identityColumns) {
    quoteIdentifier(column);
  }
  const fixed: ReadonlySet<string> = new Set(Object.values(CURSOR_COLUMNS));
  if (
    new Set(definition.identityColumns).size !== definition.identityColumns.length ||
    definition.identityColumns.some((column) => fixed.has(column))
  ) {
    invalid();
  }
  const identityColumns = Object.freeze([...definition.identityColumns]);
  if (definition.transitions === undefined) {
    return Object.freeze({ table, identityColumns });
  }
  const given = definition.transitions;
  if (typeof given !== "object" || given === null || identityColumns.length !== 1) {
    invalid();
  }
  const names = ["claim", "fence", "beginWindow", "advanceWindow", "completeWindow"] as const;
  if (Object.keys(given).some((name) => !(names as readonly string[]).includes(name))) {
    invalid();
  }
  for (const name of names) {
    quoteIdentifier(given[name]);
  }
  const transitions: SnapshotCursorTransitions = Object.freeze({
    claim: given.claim,
    fence: given.fence,
    beginWindow: given.beginWindow,
    advanceWindow: given.advanceWindow,
    completeWindow: given.completeWindow,
  });
  return Object.freeze({ table, identityColumns, transitions });
}

/** The integer key a function-backed cursor's functions take: its one identity value. */
export function transitionKey(
  cursor: SnapshotCursorDefinition,
  identity: readonly string[],
): number {
  const [value] = checkIdentity(cursor, identity);
  const key = Number(value);
  if (
    cursor.transitions === undefined ||
    value === undefined ||
    !/^-?(0|[1-9][0-9]{0,9})$/u.test(value) ||
    !Number.isSafeInteger(key) ||
    key < -(2 ** 31) ||
    key > 2 ** 31 - 1
  ) {
    invalid();
  }
  return key;
}

/** The values naming one cursor row, in `identityColumns` order. */
export function checkIdentity(
  cursor: SnapshotCursorDefinition,
  identity: readonly string[],
): readonly string[] {
  if (
    !Array.isArray(identity) ||
    identity.length !== cursor.identityColumns.length ||
    identity.some((value) => typeof value !== "string" || value.length === 0 || value.length > 512)
  ) {
    invalid();
  }
  return Object.freeze([...identity]);
}

interface CatalogColumn {
  readonly name: string;
  readonly type: string;
  readonly collation: string | null;
  readonly notNull: boolean;
}

async function readColumns(
  session: SnapshotSession,
  table: SnapshotTableName,
): Promise<ReadonlyMap<string, CatalogColumn>> {
  const rows = await runQuery<{
    name: string;
    type: string;
    collation: string | null;
    not_null: boolean;
  }>(
    session,
    `SELECT a.attname AS name, t.typname AS type, c.collname AS collation, a.attnotnull AS not_null
       FROM pg_catalog.pg_attribute a
       JOIN pg_catalog.pg_class r ON r.oid = a.attrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = r.relnamespace
       JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
       LEFT JOIN pg_catalog.pg_collation c ON c.oid = a.attcollation
      WHERE n.nspname = $1 AND r.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped`,
    [table.schema, table.name],
  );
  return new Map(
    rows.map((row) => [
      row.name,
      { name: row.name, type: row.type, collation: row.collation, notNull: row.not_null },
    ]),
  );
}

const catalogKeyTypes: Readonly<Record<SnapshotKeyType, string>> = Object.freeze({
  bigint: "int8",
  integer: "int4",
  text: "text",
});

/**
 * Checks the live table matches the definition, so a schema drift fails at startup with
 * `SNAPSHOT_READER_SOURCE_INVALID` instead of reading in the wrong order.
 */
export async function verifySnapshotSource(
  session: SnapshotSession,
  source: SnapshotSourceDefinition,
): Promise<void> {
  const columns = await readColumns(session, source.table);
  const xid = columns.get(source.xidColumn);
  const keysMatch = source.keyColumns.every((key) => {
    const column = columns.get(key.name);
    return (
      column?.notNull &&
      column.type === catalogKeyTypes[key.type] &&
      (key.type !== "text" || column.collation === "C")
    );
  });
  if (
    xid === undefined ||
    xid.type !== "xid8" ||
    !xid.notNull ||
    !keysMatch ||
    source.columns.some((name) => !columns.has(name))
  ) {
    throw new SnapshotReaderError("SNAPSHOT_READER_SOURCE_INVALID");
  }
}

/** Checks the live cursor table has the identity and fixed columns with their required types. */
export async function verifySnapshotCursor(
  session: SnapshotSession,
  cursor: SnapshotCursorDefinition,
): Promise<void> {
  const columns = await readColumns(session, cursor.table);
  // A function-backed cursor's one identity column is the integer key its claim locks.
  const identityType = cursor.transitions === undefined ? "text" : "int4";
  const required: readonly [string, string][] = [
    [CURSOR_COLUMNS.done, "pg_snapshot"],
    [CURSOR_COLUMNS.target, "pg_snapshot"],
    [CURSOR_COLUMNS.windowKey, "jsonb"],
    [CURSOR_COLUMNS.generation, "int8"],
    ...cursor.identityColumns.map((name): [string, string] => [name, identityType]),
  ];
  const ok =
    required.every(([name, type]) => columns.get(name)?.type === type) &&
    columns.get(CURSOR_COLUMNS.generation)?.notNull === true;
  if (!ok) {
    throw new SnapshotReaderError("SNAPSHOT_READER_SOURCE_INVALID");
  }
}
