# The snapshot-window reader

`core/src/events/` is Core's one implementation of [ADR 0075](../architecture/decisions/0075-account-contracts-for-modules.md)
§3's snapshot windows, advisory-lock claim, generation fencing, restore checks A and B, and
PostgreSQL feature floor. The account event dispatcher (ADR 0075, plan tasks 10 and 11) and the
security audit sealer ([ADR 0080](../architecture/decisions/0080-security-audit.md) §6 and §7, plan
task 8) are both built on it; neither implements its own (Stage 2 implementation plan, task 7).

It is **Core-internal**. It is not exported from `@ekklesia/core`'s root or any package subpath (a
test checks this), and no module API reaches it. It adds no table of its own. Its first consumer is
the security audit sealer (task 8, [security-audit.md](security-audit.md)), whose claim holds one
connection in the API process. The event log's storage (task 10, [event-log.md](event-log.md))
defines the dispatcher's source and cursor; the dispatcher (task 11,
[event-delivery.md](event-delivery.md)) reads with them.

## What it guarantees

A reader reads rows that transactions append to a table, each row storing its transaction's id
(`xid8`, from `pg_current_xact_id()`). Its progress is a stored snapshot, `done`: every row whose
transaction is visible in `done` has been dealt with.

- **A window** is the rows whose transaction is visible in `target` and not in `done`. `target` is
  `pg_current_snapshot()`, recorded **before** anything of the window is read. Membership depends
  only on those two stored snapshots, so a window read in many batches, interrupted, retried, or
  resumed by another process always has exactly the same rows.
- **Each committed row belongs to exactly one window**: the first whose `target` was taken after its
  transaction committed. A transaction still open when `target` was taken lands in a later window,
  however low its position or transaction id, even if it commits while the window is being read. A
  rolled-back transaction leaves no row. Neither a sequence nor a transaction id is ever used as a
  cursor (ADR 0075 §3 explains why each fails).
- **Order within a window** is the source's key order, `(stream, stream_version)` for the event log
  and `(position)` for the audit store, resumed from a stored keyset position (`window_key`).
  Per-stream order across windows follows from the append path's stream-head lock (ADR 0075 §3).
- **Progress commits with its effects.** Every operation runs on a session inside a transaction
  its caller owns. Recording progress (`advanceWindow`) is one statement in that transaction, so a
  handler's effects (or a batch of audit links) and the acknowledgement commit together or not at all.
- **Fencing.** A reader claims its cursor with a session-level advisory lock on a dedicated
  connection, and claiming increments the cursor's `generation`. Every progress change locks the
  cursor row only if its generation is still the claimer's, otherwise raising
  `SNAPSHOT_READER_FENCED`, which rolls back the caller's whole transaction. A process that lost its
  lock without noticing can never record progress, and a claim waits for a fenced transaction that is
  already under way, then sees its result.
- **Restore detection.** Check B runs in the same statement that takes each `target` (and is
  available for retention runs): it fails closed with `SNAPSHOT_READER_RESTORE_DETECTED` when a
  stored id is ahead of this cluster or the store's `latestSnapshot` is. Check A is the predicate an
  append function evaluates (`RESTORE_CHECK_A_EXPRESSION`); it never fails the append.
- **Feature floor.** `checkSnapshotFeatureFloor` refuses a server below PostgreSQL 13. The floor is
  not a support promise; the supported version is the one CI tests, PostgreSQL 18.

Delivery is **at least once** for anything outside the caller's transaction: if a process dies
after a handler's external side effect and before its transaction commits, the row is read again.

## The interface

| Function | Transaction | What it does |
| --- | --- | --- |
| `defineSnapshotSource`, `defineSnapshotCursor` | none | Validate and freeze a definition. Identifiers must match `^[a-z_][a-z0-9_]{0,62}$` and are always quoted: definitions are Core constants, never module input. |
| `verifySnapshotSource`, `verifySnapshotCursor` | caller's | Check the live tables at startup: `xid8 NOT NULL`, key types, `COLLATE "C"` on text keys, the cursor's fixed columns. |
| `checkSnapshotFeatureFloor` | caller's | Refuse a server below 13. |
| `claimSnapshotReader` | its own connection | Claim a cursor: lock, then increment `generation`. Resolves `undefined` if another session holds it. |
| `beginWindow` | caller's, fenced | Check B and `target := pg_current_snapshot()` in one statement; record the target. The caller stores it as `latestSnapshot` in the same transaction. Refuses to replace a window in progress. |
| `windowOf(readCursor(...))` | caller's | The window in progress, to resume after a restart. |
| `readWindowBatch` | caller's, read-only | The next rows after the window's key, at most `limit` (default 100, maximum 1 000). |
| `advanceWindow` | caller's, fenced | Record the key of the last row dealt with. |
| `completeWindow` | caller's, fenced | Check nothing is left, then `done := target`. |
| `fence` | caller's | Lock the cursor row at the caller's generation, for fenced writes that are not on the cursor row (a deferred stream's rows). |
| `restartCursor` | caller's, fenced | Set `done` to a new start (a reconciliation's head, or null for the re-baseline), discarding any window. |
| `withSnapshotTransaction` | owns one | A `READ COMMITTED` transaction on a pooled client: commit, roll back, release, and destroy a broken client. A swallowed statement error never reads as committed. |

The cursor table has the reader's identity columns (`text`) and four fixed columns:
`done_snapshot pg_snapshot`, `target_snapshot pg_snapshot`, `window_key jsonb`, and
`generation bigint NOT NULL`. A reader that has dealt with nothing starts at `BEGINNING_OF_HISTORY`
(`1:1:`); an event consumer starts unset and gets its `done` from its first reconciliation.

## How the two consumers use it

- **Event dispatcher (tasks 10 and 11).** Source `ekklesia_core_event` keyed by
  `(stream, stream_version)`; one cursor row per consumer, identified by its integer id, which is
  also its claim key (lock kind `event-consumer`). Task 10 defines the source and cursor
  (`EVENT_LOG_SOURCE` and `EVENT_CONSUMER_CURSOR` in `core/src/events/log.ts`), and its capture
  trigger, the log's only producer, embeds `RESTORE_CHECK_A_EXPRESSION`.
  - **The cursor is function-backed** (ADR 0085 §4.3). A cursor definition may name
    `transitions`: the reader's reads are unchanged, and its writes (`claim`, `fence`, `beginWindow`,
    `advanceWindow`, `completeWindow`) become calls of migration 0014's `SECURITY DEFINER`
    functions, which apply the reader's own predicates themselves. `advanceWindow` then moves exactly
    one row, the window's next, and `restartCursor` is refused: only reconciliation and the re-baseline,
    the dispatcher's own transitions, restart this cursor. It is still one reader:
    `snapshot-reader-functions.integration.ts` runs this suite's cases against it.
  - The main pass reads a batch and runs each handler through the module's ABI v1 transaction, with
    the acknowledgement in that same transaction ([event-delivery.md](event-delivery.md)).
- **Audit sealer (task 8).** Source: the audit record table keyed by `(position)`; one cursor row;
  lock kind `audit-sealer`. Each batch's links are inserted and `advanceWindow` called in one
  transaction. The audit append function also embeds check A.

## Operational limits

- **Connections.** Each claim holds **one dedicated connection** for as long as the reader runs, on
  top of the pool: one per event consumer delivering in a process, plus one for the sealer. Window
  operations use pooled connections, one at a time, for a single short transaction each.
- **Transaction length.** A window's transactions are short: one batch read, or one row's or one
  batch's acknowledgement. No transaction spans a window. Batches are bounded (at most 1 000 rows), so
  memory is bounded by the batch limit times the selected columns' size.
- **Long-running transactions elsewhere** cost scan work, not delivery: an old open transaction keeps
  `xmin(done)` low, so each window's index range starts further back, while other transactions' rows
  are still delivered window by window. Doctor's `events.delivery` reports the oldest open
  transaction visible to the runtime role.
- **A claim can wait** for a stale holder's fenced transaction to finish; that transaction is bounded
  by the pool's statement timeout.
- **Primary only.** Snapshots come from the primary; a reader never reads a replica.
- **Recovery.** A crash loses nothing: the next claimer resumes from the stored `done`, `target`, and
  `window_key`, repeating at most the row in flight. `SNAPSHOT_READER_RESTORE_DETECTED` stops reading
  until ADR 0075's re-baseline runs (the dispatcher's, [event-delivery.md](event-delivery.md)); `SNAPSHOT_READER_FENCED` means another process holds
  the reader, and the stale one should stop.
- Advisory locks are per database, in two-key namespaces `1_500_000_011` (event consumers) and
  `1_500_000_012` (the sealer), apart from `1_500_000_015` (changes to device and room names), the migration runner's, the bootstrap's, the initial
  owner's, and the grant serializer's.

## Tests

- `core/tests/snapshot-reader.test.ts` (`pnpm verify`): snapshot parsing, definitions refusing
  anything that could carry SQL, the PostgreSQL 13 floor at its seam, lock namespaces, sanitized
  errors, and that nothing exports the reader.
- `core/tests/snapshot-reader.integration.ts` (`pnpm test:migrations:integration`), against real
  PostgreSQL on fixture tables, each concurrency case stepping its transactions on separate
  connections: out-of-order commit by position and by transaction id; a transaction open at
  `target` and committed mid-window; same-stream contention; membership under concurrent inserts and
  updates; stable order and bounded batches over 10 000 rows; rollback of an append and of an
  acknowledgement; a swallowed statement error; a crash mid-window; two readers with fencing, a stale
  holder's effects rolled back, and a claim waiting for a fenced transaction; a long-running
  transaction; concurrent readers and contending writers; restore checks A and B; restarting a
  cursor; connection ownership and cleanup; and errors that never carry SQL or driver text.
