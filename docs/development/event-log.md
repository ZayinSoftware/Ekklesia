# The platform event log: storage and capture

The platform event log is decided in
[ADR 0075](../architecture/decisions/0075-account-contracts-for-modules.md) §3 to §5, as amended by
[ADR 0085](../architecture/decisions/0085-account-event-trust-boundaries.md). It is built in two slices
of the Stage 2 implementation plan:
- **Task 10, storage (built):** the tables, the capture of Account changes, and their protections.
- **Task 11, the dispatcher (built):** delivery to modules, retries, reconciliation, pruning, the
  re-baseline, and operator commands. See [event-delivery.md](event-delivery.md).

This document covers the storage. A module that declares no account events behaves exactly as before.

## What is captured

Migration `core/drizzle/0013_event_log.sql` installs one capture trigger on Core's Account table,
`ekklesia_core_user`. In the transaction that changed the Account, it appends one event per changed
row to `ekklesia_core_event`:

| Change to the row | Event (version 1) | Payload |
| --- | --- | --- |
| Insert | `core.account.created` | `{ accountId }` |
| Update of the name, the sign-in email, or its verification | `core.account.identity-changed` | `{ accountId, changed }`, where `changed` lists one or more of `display-name`, `sign-in-email`, and `email-verification`. The new values are never included. |
| Any other update, such as `updated_at` or `image` alone | nothing | — |
| Delete | `core.account.deleted` | `{ accountId }` |

Migration `core/drizzle/0019_account_status.sql` adds Core's second Account table,
`ekklesia_core_account_status` (one row per deactivated Account, ADR 0088 §5), with its own definer
capture trigger, built the same way:

| Change to a status row | Event (version 1) | Payload |
| --- | --- | --- |
| Insert | `core.account.deactivated` | `{ accountId }` |
| Delete, while the Account exists | `core.account.reactivated` | `{ accountId }` |
| Delete by the Account's own deletion | nothing (the user table's `core.account.deleted`) | — |
| Update | nothing; a change of `user_id` is refused | — |

It refuses `TRUNCATE` like the user table.

**Capture works the same on every path.** That includes Better Auth, Core's commands (for example
the initial administrator's creation), and an operator's SQL. It also covers every bulk path that
fires row triggers: multi-row `INSERT`, `UPDATE`, and `DELETE`, `COPY … FROM`, `MERGE`, and
`INSERT … ON CONFLICT`.

**An event exists if and only if its change committed.** A rolled-back change leaves neither the
event nor its version. Payloads are checked against the strict version 1 schemas of
`@ekklesia/contracts` (`accountEventPayloadSchemas`). An Account change whose identifier is not a
valid account reference fails, so no change can commit without its event. Since migration 0024 (ADR
0100 §8) a valid reference is exactly the contract's, 1 to 128 code points, whatever the database's
locale; before it, both capture functions also refused a character the locale counted as whitespace
at either end. A new identifier outside the creation rule is refused even earlier, by 0024's
`BEFORE INSERT` trigger.

**`deactivated` and `reactivated`** are reserved. They join when the account-status table exists
(task 15), and so does that table's capture trigger.

### Ordering and stream heads

- **Streams.** Each Account's events are one stream, `account:<EkklesiaUserId>`, numbered 1, 2, 3, …
  in `stream_version`.
- **Commit order.** The capture upserts the stream's head row in `ekklesia_core_event_stream`, and
  its transaction holds that row lock until it ends. A second transaction changing the same Account
  therefore waits, then takes the next version. Versions follow commit order, never transaction-id
  order.
- **No gaps.** A rolled-back change rolls its version back.
- **Loud failure.** A unique `(stream, stream_version)` index turns any producer that bypassed the
  head into an error, never a reordering.
- **Permanent heads.** Heads are never pruned, so a stream's versions never restart.

### Restore check A

The capture runs [restore check A](snapshot-reader.md) in the appending transaction, comparing it
with `latest_snapshot` in `ekklesia_core_event_delivery`. If the transaction is visible in that
snapshot, the database was restored onto another PostgreSQL cluster. The Account change still
commits, and the durable *restore detected* marker is set in the same transaction.

`latest_snapshot` is written only by the dispatcher's delivery functions (task 11), so the check
cannot fire before the first window or retention snapshot. The re-baseline is the dispatcher's too
([event-delivery.md](event-delivery.md)).

**The delivery row must exist.** Migration 0013 creates it, with `latest_snapshot` empty, and nothing
in Core deletes it.
- **If it is missing** (only the owner role or a superuser can remove it), restore check A has nothing
  to compare with and nowhere to record a restore. The capture trigger therefore **fails closed**:
  every Account change that would append an event is refused, with a fixed message, until the row is
  back.
- **A change that appends nothing still succeeds**, such as one touching only `updated_at`.
- **Doctor's `events.log` fails** for as long as the row is missing.
- **The trigger never recreates the row.** An empty row would discard whether a restore had been
  detected, and the re-baseline count. Restore it from a backup, and find out what removed it.

This applies to **absent** delivery state only. Check A itself never fails an Account change, as ADR
0075 requires.

## Who can write what

| | The runtime role (the API, and every module through it) | The owner role (migrations) |
| --- | --- | --- |
| The log and the stream heads | Read only | Everything, but `TRUNCATE` is refused by a trigger |
| Consumers, deferred streams, delivery state, retention snapshots | Read only. The delivery functions of migration 0014 are the only way to change them (ADR 0085 §4, [event-delivery.md](event-delivery.md)). | As above |
| The capture function | No `EXECUTE`. A direct call is refused. | Can call it only as a trigger, and it refuses to run on any other table or trigger name |
| `ekklesia_core_user` | Insert, update, delete: Better Auth needs them | Everything |
| `TRUNCATE ekklesia_core_user`, in any form | Refused, `42501` | Refused by a trigger, `CASCADE` and lists included |
| Changing an Account's `id` | Refused by a trigger | Refused by a trigger |

**There is no callable append function** (ADR 0085 §2):
- **The capture function is a trigger function.** `ekklesia_core_event_capture_user()` is
  `SECURITY DEFINER` with a fixed `search_path` and returns `trigger`, so PostgreSQL refuses to call
  it directly.
- **Nothing needs `EXECUTE`.** PostgreSQL never checks `EXECUTE` when a trigger fires, so no role is
  granted it.
- **It checks where it fired.** It refuses to run unless it fired as the `AFTER` row trigger
  `ekklesia_core_user_event_capture` on `ekklesia_core_user`.

**Every event trigger is `ENABLE ALWAYS`.** Each is in Core's privilege manifest
(`core/src/database/privileges.ts`), so Doctor's exact privilege check covers it.

## What an event proves, and what it does not

An event proves that **a change to a Core Account table committed**. It does **not** prove that
Core's Account services authorized that change (ADR 0085 §2.7):
- **The runtime role can change Accounts.** It holds `INSERT`, `UPDATE`, and `DELETE` on
  `ekklesia_core_user`, because Better Auth writes through it.
- **Modules share that role.** SQL running as it, a module's included, can make a real Account change.
- **Both records stay truthful.** The trigger records that change as it happened, and the security
  audit records it too.
- **Consumers must never treat an event as evidence that a change was authorized.**

Per-module database roles (track M1) remove this for module SQL. Task 10 does not.

What modules **cannot** do, through supported interfaces or through SQL as the runtime role:
- forge an event;
- change or remove one;
- reorder a stream;
- truncate the log;
- write delivery state.

## Protection and Doctor

The capture and refusal triggers, and the three event functions, are part of the protection check
(`core/src/audit/integrity.ts`, #189):
- **Same check as the audit's.** They are checked as one set with the audit's protections, which
  also live on `ekklesia_core_user`. Each function's digest is recorded by migration 0013 and
  compared with this release's constant.
- **Any change is a problem.** A missing, disabled (or no longer `ENABLE ALWAYS`), redefined, or
  unexpected trigger is reported, as is a replaced function.

When the check finds a problem:
- **Doctor:** `events.log` fails, naming the object.
- **The audit sealer** stops, as it does for any protection problem.
- **A missing delivery row and a detected restore** also fail `events.log`.

`events.log` reports counts and Core's own object names only. It never reports an event, a payload,
a stream, or an Account identifier.

**Changes made while capture was off produced no events, and nothing can tell which they were.**
After restoring the objects from the release's migrations, request reconciliation for every consumer
(`pnpm events:reconcile`, [event-delivery.md](event-delivery.md)).

## Tables

| Table | Holds |
| --- | --- |
| `ekklesia_core_event` | One row per event. `id` is the idempotency key. `xid` is the appending transaction (`xid8`), read only by the snapshot reader. `position` is for indexing and display, never a cursor. `occurred_at` is the transaction's `now()`, informational only. |
| `ekklesia_core_event_stream` | One head per stream: its last version |
| `ekklesia_core_event_consumer` | The dispatcher's consumers. Each has the snapshot reader's cursor columns, its state and pause reason, and its retry bookkeeping. |
| `ekklesia_core_event_deferred_stream` | The dispatcher's deferred streams, one row per failing stream per consumer. |
| `ekklesia_core_event_retention_snapshot` | Retention's recorded snapshots (migration 0014) |
| `ekklesia_core_event_delivery` | One row: `latest_snapshot`, the *restore detected* marker, and the re-baseline counter |

The reader definitions the dispatcher claims and reads with are `EVENT_LOG_SOURCE` and
`EVENT_CONSUMER_CURSOR` in `core/src/events/log.ts`; the cursor is function-backed (ADR 0085 §4.3). The integration suite checks them against the
live tables.

## Compatibility, upgrade, and rollback

- **Additive.** The migration adds tables, functions, and triggers, and changes no existing table or
  row. The 0.2.8 upgrade test applies it under the owner and runtime roles.
- **Nothing is backfilled.** Accounts that existed before the upgrade have no `created` event; their
  first event is their next change. A new consumer reconciles the references it already holds and
  never receives `created` for earlier Accounts (ADR 0085 §6.6).
- **Starting the previous release against the migrated database** works, with limits. No published
  release has the security audit (0.2.10 has migrations 0000 to 0010), so the previous code ignores
  the event log's tables and triggers, and its Account changes are still captured, because the
  triggers stay in the database. But migrations 0011 to 0014 arrive together, and migration 0011
  froze the legacy authorization audit, so the previous release's **grant and owner changes fail**.
  It still starts, signs people in, and reads. The supported recoveries are rolling forward or
  restoring the pre-upgrade backup: see [security-audit.md](security-audit.md#upgrade-and-rollback)
  and [event-delivery.md](event-delivery.md#upgrade-rollback-and-recovery).
- **One stated limit, for a release that does not exist yet.** A release with the audit (migrations
  0011 and 0012) but without this migration would see the event triggers on `ekklesia_core_user` as
  unexpected, if it were run against a database that has them. Its sealer would stop and Doctor would
  fail `audit.capture` until it was rolled forward. Records would still be written and kept, waiting
  unsealed. Releases are cut from `main`, so this applies only to a release cut before this migration.
- **Bulk removal is refused.** A previous release that relied on `TRUNCATE` of the Account table
  would now be refused. None does.
- **Signage is unaffected.** It declares no account events, and no module API changes.

## Tests

- **`core/tests/event-log.test.ts`** (`pnpm verify`) checks, against the code:
  - the migration's triggers, functions, digests, and `ENABLE ALWAYS`;
  - the capture function's shape and its trigger-origin checks;
  - the contract's types and changes;
  - the manifest;
  - the reader definitions;
  - Doctor's `events.log`.
- **`core/tests/event-log.integration.ts`** (`pnpm test:migrations:integration`) runs as the runtime
  role on real PostgreSQL, and covers:
  - an event if and only if the change committed: Better Auth's sign-up, update, and delete, the
    bootstrap command, and direct SQL;
  - no version gap on rollback, and same-stream contention in commit order, including a waiting
    transaction with the smaller transaction id;
  - one event per row for `COPY`, `MERGE`, `ON CONFLICT`, and multi-row statements;
  - every forged write and direct call refused with `42501`;
  - the capture function refused on another table or trigger;
  - `TRUNCATE` refused in every form, as the runtime role and as the owner;
  - identifier changes refused;
  - the protection check failing on a disabled, missing, altered, or unexpected object, and Doctor's
    sanitized failure;
  - Doctor's exact privilege check;
  - restore check A, and its absence on the original cluster;
  - a missing delivery row: changes that would append are refused and leave nothing, a change
    appending nothing still succeeds, Doctor fails, nothing recreates the row, and capture resumes
    once it is restored;
  - the shared-role limit, with the security audit recording the same deletion.
- **`apps/api/tests/upgrade-0.2.8.integration.ts`** applies the migration to the 0.2.8 fixture under
  the roles. It shows that the runtime role can neither append nor change an event, and that an
  Account change made after the upgrade is captured.
