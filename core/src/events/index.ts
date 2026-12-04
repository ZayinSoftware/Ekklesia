/**
 * Core's shared snapshot-window reader (Stage 2 implementation plan, task 7): the one
 * implementation of ADR 0075 §3's snapshot windows, advisory-lock claim, generation fencing, restore
 * checks A and B, and PostgreSQL feature floor, which the event dispatcher (ADR 0075) and the audit
 * sealer (ADR 0080 §7) are both built on.
 *
 * **Core-internal.** It is deliberately not exported from `@ekklesia/core`'s root or any package
 * subpath, and no module API reaches it: modules never receive a snapshot, a cursor, a claim, or a
 * session. The audit sealer (task 8, `core/src/audit/sealer.ts`) uses it; the event log (task 10)
 * and the dispatcher (task 11) will. See `docs/development/snapshot-reader.md`.
 */
export {
  type ClaimSnapshotReaderOptions,
  claimSnapshotReader,
  SNAPSHOT_READER_LOCK_NAMESPACES,
  type SnapshotReaderClaim,
  type SnapshotReaderKind,
} from "./claim.js";
export {
  CURSOR_COLUMNS,
  defineSnapshotCursor,
  defineSnapshotSource,
  type SnapshotCursorDefinition,
  type SnapshotCursorTransitions,
  type SnapshotKeyColumn,
  type SnapshotKeyType,
  type SnapshotSourceDefinition,
  type SnapshotTableName,
  transitionKey,
  verifySnapshotCursor,
  verifySnapshotSource,
} from "./definitions.js";
export {
  isSnapshotReaderError,
  SnapshotReaderError,
  type SnapshotReaderErrorCode,
} from "./errors.js";
export {
  assertSnapshotFeatureFloor,
  checkSnapshotFeatureFloor,
  SNAPSHOT_READER_POSTGRES_FLOOR,
} from "./postgres-version.js";
export { appendSeesRestore, RESTORE_CHECK_A_EXPRESSION, takeCheckedSnapshot } from "./restore.js";
export { type SnapshotSession, withSnapshotTransaction } from "./session.js";
export {
  asPgSnapshot,
  BEGINNING_OF_HISTORY,
  isVisibleInSnapshot,
  type PgSnapshot,
  type PgSnapshotParts,
  parsePgSnapshot,
} from "./snapshot.js";
export {
  advanceWindow,
  type BeginWindowOptions,
  beginWindow,
  completeWindow,
  fence,
  type ReadWindowBatchOptions,
  readCursor,
  readWindowBatch,
  restartCursor,
  SNAPSHOT_WINDOW_DEFAULT_BATCH,
  SNAPSHOT_WINDOW_MAXIMUM_BATCH,
  type SnapshotCursorState,
  type SnapshotWindow,
  type SnapshotWindowBatch,
  type SnapshotWindowItem,
  type SnapshotWindowKey,
  windowOf,
} from "./window.js";
