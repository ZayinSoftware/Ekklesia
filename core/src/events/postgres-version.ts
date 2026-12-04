import { SnapshotReaderError } from "./errors.js";
import { runQuery, type SnapshotSession } from "./session.js";

/**
 * ADR 0075 §3's **feature floor**: PostgreSQL 13 is the first release with `xid8`, `pg_snapshot`,
 * `pg_current_xact_id()`, `pg_current_snapshot()`, and `pg_visible_in_snapshot()`. It is a technical
 * fact, not a support promise: the supported versions are those CI tests (today PostgreSQL 18).
 */
export const SNAPSHOT_READER_POSTGRES_FLOOR = 130_000;

/**
 * The seam the floor is decided at, separate from reading the server, so a server below the floor
 * can be simulated without running one (ADR 0075 slice 3: no unsupported server runs in CI).
 */
export function assertSnapshotFeatureFloor(serverVersionNum: unknown): number {
  const version =
    typeof serverVersionNum === "string" && /^[0-9]{1,9}$/u.test(serverVersionNum)
      ? Number(serverVersionNum)
      : serverVersionNum;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version <= 0) {
    throw new SnapshotReaderError("SNAPSHOT_READER_POSTGRES_UNSUPPORTED");
  }
  if (version < SNAPSHOT_READER_POSTGRES_FLOOR) {
    throw new SnapshotReaderError("SNAPSHOT_READER_POSTGRES_UNSUPPORTED");
  }
  return version;
}

/** Reads `server_version_num` and refuses a server below the floor, with a sanitized error. */
export async function checkSnapshotFeatureFloor(session: SnapshotSession): Promise<number> {
  const rows = await runQuery<{ version: string }>(
    session,
    "SELECT current_setting('server_version_num') AS version",
  );
  return assertSnapshotFeatureFloor(rows[0]?.version);
}
