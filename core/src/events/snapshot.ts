import { SnapshotReaderError } from "./errors.js";

declare const pgSnapshotBrand: unique symbol;

/**
 * A PostgreSQL `pg_snapshot` in its text form, `xmin:xmax:xip,xip,…` (PostgreSQL 13 and later).
 * Branded so that only a value read from PostgreSQL, or checked by `parsePgSnapshot`, reaches a
 * query as `$n::pg_snapshot`.
 */
export type PgSnapshot = string & { readonly [pgSnapshotBrand]: true };

export interface PgSnapshotParts {
  readonly xmin: bigint;
  readonly xmax: bigint;
  /** The transactions in progress when the snapshot was taken, ascending. */
  readonly xip: readonly bigint[];
}

const snapshotPattern =
  /^([1-9][0-9]{0,19}):([1-9][0-9]{0,19}):((?:[1-9][0-9]{0,19})(?:,[1-9][0-9]{0,19})*)?$/u;
const maximumXid8 = 2n ** 64n - 1n;

/**
 * The snapshot in which no committed transaction is visible: the cursor of a reader that has dealt
 * with nothing yet. Its `xmin` is 1, so even the frozen transaction id 2, which ADR 0075's
 * re-baseline writes, counts as not yet dealt with. A reader that must start from a later point (an
 * event consumer after reconciliation) stores that point instead.
 */
export const BEGINNING_OF_HISTORY = "1:1:" as PgSnapshot;

/** Splits a snapshot's text form, refusing anything PostgreSQL itself would not produce. */
export function parsePgSnapshot(value: unknown): PgSnapshotParts {
  if (typeof value !== "string") {
    throw new SnapshotReaderError("SNAPSHOT_READER_DEFINITION_INVALID");
  }
  const match = snapshotPattern.exec(value);
  if (match === null) {
    throw new SnapshotReaderError("SNAPSHOT_READER_DEFINITION_INVALID");
  }
  const xmin = BigInt(match[1] as string);
  const xmax = BigInt(match[2] as string);
  const xip = (match[3] ?? "")
    .split(",")
    .filter((entry) => entry !== "")
    .map((entry) => BigInt(entry));
  const ascending = xip.every((entry, index) => index === 0 || (xip[index - 1] as bigint) < entry);
  if (
    xmax > maximumXid8 ||
    xmin > xmax ||
    !ascending ||
    xip.some((entry) => entry < xmin || entry >= xmax)
  ) {
    throw new SnapshotReaderError("SNAPSHOT_READER_DEFINITION_INVALID");
  }
  return Object.freeze({ xmin, xmax, xip: Object.freeze(xip) });
}

/** Checks a value is a well-formed snapshot and brands it. */
export function asPgSnapshot(value: unknown): PgSnapshot {
  parsePgSnapshot(value);
  return value as PgSnapshot;
}

/**
 * `pg_visible_in_snapshot` in TypeScript, for diagnostics and tests only: the reader itself always
 * asks PostgreSQL. A transaction is visible when it finished before the snapshot was taken.
 */
export function isVisibleInSnapshot(xid: bigint, snapshot: PgSnapshot): boolean {
  const parts = parsePgSnapshot(snapshot);
  if (xid < parts.xmin) {
    return true;
  }
  if (xid >= parts.xmax) {
    return false;
  }
  return !parts.xip.includes(xid);
}
