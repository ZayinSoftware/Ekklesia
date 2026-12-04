export type SnapshotReaderErrorCode =
  | "SNAPSHOT_READER_CLAIM_FAILED"
  | "SNAPSHOT_READER_CLAIM_LOST"
  | "SNAPSHOT_READER_CURSOR_MISSING"
  | "SNAPSHOT_READER_DEFINITION_INVALID"
  | "SNAPSHOT_READER_FENCED"
  | "SNAPSHOT_READER_POSTGRES_UNSUPPORTED"
  | "SNAPSHOT_READER_QUERY_FAILED"
  | "SNAPSHOT_READER_RESTORE_DETECTED"
  | "SNAPSHOT_READER_SOURCE_INVALID"
  | "SNAPSHOT_READER_TRANSACTION_FAILED"
  | "SNAPSHOT_READER_WINDOW_STATE_INVALID";

const errorMessages: Readonly<Record<SnapshotReaderErrorCode, string>> = Object.freeze({
  SNAPSHOT_READER_CLAIM_FAILED: "The snapshot reader could not claim its lock.",
  SNAPSHOT_READER_CLAIM_LOST: "The snapshot reader no longer holds its lock.",
  SNAPSHOT_READER_CURSOR_MISSING: "The snapshot reader's cursor does not exist.",
  SNAPSHOT_READER_DEFINITION_INVALID: "The snapshot reader definition is invalid.",
  SNAPSHOT_READER_FENCED:
    "The snapshot reader's claim has been superseded; its progress was not recorded.",
  SNAPSHOT_READER_POSTGRES_UNSUPPORTED:
    "This PostgreSQL server is older than 13, which the snapshot reader requires.",
  SNAPSHOT_READER_QUERY_FAILED: "A snapshot reader database operation failed.",
  SNAPSHOT_READER_RESTORE_DETECTED:
    "The database's transaction ids do not match its recorded snapshots; it may have been restored onto another cluster.",
  SNAPSHOT_READER_SOURCE_INVALID:
    "A snapshot reader table does not have the columns, types, or collation it requires.",
  SNAPSHOT_READER_TRANSACTION_FAILED: "A snapshot reader transaction could not be completed.",
  SNAPSHOT_READER_WINDOW_STATE_INVALID:
    "The snapshot reader's window is not in the state this operation requires.",
});

/**
 * The only error the snapshot reader raises. It carries a fixed code and a fixed message: never a
 * driver message, SQL text, a value, a connection string, a cause, or a stack beyond its own name
 * and message, matching `core/src/migrations/runner.ts` and `core/src/database/transport.ts`.
 */
export class SnapshotReaderError extends Error {
  readonly code: SnapshotReaderErrorCode;

  constructor(code: SnapshotReaderErrorCode) {
    super(errorMessages[code]);
    this.name = "SnapshotReaderError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export function isSnapshotReaderError(
  error: unknown,
  code?: SnapshotReaderErrorCode,
): error is SnapshotReaderError {
  return error instanceof SnapshotReaderError && (code === undefined || error.code === code);
}
