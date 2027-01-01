import { type AnyColumn, type SQL, sql } from "drizzle-orm";

/**
 * Names of devices and rooms (ADR 0138 §2 and §3): what one may be, and what two are compared by.
 */

/** The longest a room's name may be, in characters. */
export const ROOM_NAME_MAX_LENGTH = 80;
/** The longest a device's name may be, in characters: what pairing has always allowed. */
export const DEVICE_NAME_MAX_LENGTH = 128;

/**
 * Characters a name may never contain: control characters, line and paragraph separators, and the
 * bidirectional overrides and isolates that can make a name read as something else. The same rule as
 * a Dashboard group's name (`core/src/dashboard/store.ts`).
 */
const FORBIDDEN_NAME_CHARACTERS = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;

/**
 * The name as it is stored: Unicode-composed (NFC), trimmed, and with every run of spaces made one. Or
 * `undefined`, for one that is empty, too long, or holds a forbidden character.
 */
function normalizeName(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const name = value.normalize("NFC").trim().replaceAll(/\s+/gu, " ");
  return name.length === 0 || [...name].length > maxLength || FORBIDDEN_NAME_CHARACTERS.test(name)
    ? undefined
    : name;
}

export function normalizeDeviceName(value: unknown): string | undefined {
  return normalizeName(value, DEVICE_NAME_MAX_LENGTH);
}

export function normalizeRoomName(value: unknown): string | undefined {
  return normalizeName(value, ROOM_NAME_MAX_LENGTH);
}

/**
 * What a name is compared by: NFC, trimmed, spaces collapsed, and case folded (ADR 0138 §3), for a
 * column or for a name.
 *
 * Only PostgreSQL computes it, so the migration that gave existing devices their keys and every write
 * since agree on each letter. `pg_unicode_fast` is built into PostgreSQL 18 and is the same in every
 * database, whatever locale it was created with. It folds "Straße" and "STRASSE" to one key.
 */
export function nameKeyOf(name: AnyColumn | SQL | string): SQL<string> {
  const value = typeof name === "string" ? sql`${name}::text` : name;
  return sql<string>`normalize(casefold(btrim(regexp_replace(normalize(${value}, NFC) COLLATE "pg_unicode_fast", '\\s+', ' ', 'g'))), NFC)`;
}
