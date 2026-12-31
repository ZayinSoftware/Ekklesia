# Account event delivery: the dispatcher

The dispatcher delivers Core's account events to the modules that declare them. It is decided in
[ADR 0075](../architecture/decisions/0075-account-contracts-for-modules.md) §3 (slice 3), as amended by
[ADR 0085](../architecture/decisions/0085-account-event-trust-boundaries.md) §4 to §6, and built by
Stage 2 implementation plan task 11. The event log's storage is task 10's ([event-log.md](event-log.md)).
The reader it is built on is task 7's ([snapshot-reader.md](snapshot-reader.md)).

## What a module gets

A module receives these only if its manifest (version 10 or later) declares `account.events` and uses
`database: { abi: 1 }`:

| Where | What |
| --- | --- |
| `register` context: `accounts` | `handle(type, handler)` for each declared type, and `reconcile(reconciler)`, exactly once. A declared type without a handler, a missing reconciler, an undeclared type, or a second binding fails registration with a stable code (`MODULE_ACCOUNT_*`). |
| A handler's arguments | `(event, transaction, { accounts })`. `transaction` is the delivery's own transaction, shaped as the module's ABI executor: `query` runs in it, and `transaction(…)` runs as a savepoint inside it. `accounts` is the status lookup, run in that same transaction. |
| A reconciler's arguments | `(scope, { accounts, database })`. `scope` is `{ kind: "all" }`, or `{ kind: "account", accountId }` for one stream that needed reconciliation. `database` is the module's own executor. |
| `start` and `stop` contexts: `accounts` | The status lookup |

The status lookup answers `active`, `deactivated`, or `absent` for at most 100 identifiers per call,
with one answer for each, in order (`deactivated` from task 15: an Account with a row in
`ekklesia_core_account_status`, ADR 0088 §2). It is not a directory: it never lists Accounts. In a
handler's transaction the answer comes from a database function (below), because that connection is the
module's.

**Nothing a module receives carries a consumer, a generation, a claim, a cursor, or a snapshot**
(ADR 0085 §1). The reader and the delivery transitions are Core-internal and unexported.

### Guarantees, and what a module must do

- **At least once, in order within each Account's stream.** There is no order across Accounts.
- **Database effects exactly once.** The handler's writes through `transaction` commit together with
  the delivery's acknowledgement, or not at all. A handler that throws, or passes ADR 0020's deadline
  (10 s), leaves nothing committed.
- **Anything else may repeat.** Mail and external calls in particular must be idempotent by the
  event's `id`. Core does not claim exactly-once execution of external effects. For those, record the
  `id` before the effect, or use a durable outgoing-work table of your own.
- **The standard pattern (ADR 0085 §6.2)**, for any handler that deletes, unlinks, or otherwise acts
  on an Account reference:
  1. If the event's `id` is already recorded, return.
  2. Look the Account up with `context.accounts.status([accountId])`.
  3. Act on the status, never on the event's type alone:
     - `absent`: remove or unlink. Identifiers are never reused, so this is final.
     - `deactivated`: only reversible actions.
     - `active`: nothing destructive.
  4. Record the `id`. It commits with your changes.

  An event is a prompt, not the current state. It may arrive after a retry, a pause, a
  reconciliation, or a restore, and older than what the module already knows. A stale event must
  never authorize an irreversible action on its own.
- **Completeness (ADR 0085 §6.6).** A new, expired, or re-baselined consumer reconciles **only the
  references it already holds**. It never receives `created` for Accounts that existed before it began
  delivering, and there is no listing of every Account. A module that must know every Account needs a
  separate, authorized listing contract (decided with People, Stage 4).
- **An event proves that a change committed, not that it was authorized** (ADR 0085 §2.7).

The template module (`templates/module`) is the worked example. Its `created` handler links an
Account only while it is `active`. Its `deleted` handler removes a link only once the Account is
`absent`. Its reconciler walks its own links in batches of 100 and removes the absent ones. It
records every event `id` it handles.

## How delivery works

Each module subscription is a **consumer** (`ekklesia_core_event_consumer`), keyed by module id and
subscription id (`account-events`), so its state survives an upgrade. Its cursor is task 7's snapshot
cursor, and it is **function-backed** (ADR 0085 §4.3):
- the reader's reads are unchanged;
- every write goes through a `SECURITY DEFINER` function of migration 0014, because the runtime role
  holds `SELECT` only on every event table.

### A pass

The dispatcher runs in the API process, after module startup completes, and stops before any
module's `stop` hook runs. Every second it runs one pass over the running modules' consumers:
- **Claims.** It claims a consumer only when a cheap check finds work for it. It holds at most four
  claims at once, each on a dedicated connection, and releases each one after the consumer's turn.
- **Other processes.** Another API process delivers to a consumer only while this one does not hold
  its claim.

For each consumer, in order:

1. **Reconcile when required.** That means a new consumer, an expired one, one re-baselined, or one an
   operator asked to reconcile:
   - `begin` captures `reconcileHead := pg_current_snapshot()`, checked for a restore;
   - the module's reconciler runs;
   - `finish` sets `done := reconcileHead` and clears the window and the deferred streams.

   Nothing newer is delivered until the reconciler resolves. A failing reconciler is retried with
   backoff.
2. **Resume an automatic pause** when it is due to end: `failing` after its backoff, and
   `deferred-limit` once the consumer is below the limit. Only an operator ends an operator's pause.
3. **Replay deferred streams whose retry is due,** in version order, one transaction per event. This
   continues while a bound has paused the consumer. A `reconciliation-required` stream runs the
   reconciler for its one Account.
4. **Main pass.** It begins a window or resumes the stored one, then delivers it event by event:

   | The event | What happens |
   | --- | --- |
   | Its type is one the module consumes | The handler and the acknowledgement commit in one transaction |
   | The handler fails | Its transaction rolls back, and a Core transaction defers that one stream |
   | Its stream is already deferred | It is held: the deferred range grows to it, and no handler runs |
   | Its type is one the module does not consume | It is acknowledged without a handler |

   When the window is exhausted, `done := target`.

### A reconciler's lifecycle

A reconciler runs outside any delivery transaction: it walks the module's references in transactions
of its own. Each attempt is bounded, so an attempt that has ended can change nothing (ADR 0020, ADR
0075 §3).
- **Every transaction is fenced, at its start and at its commit.** The `database` a reconciler
  receives is an executor for that attempt only; a statement sent outside a transaction runs as a
  transaction of its own. Core calls `ekklesia_core_event_reconcile_fence` twice in each transaction:
  - **unlocked, as the transaction begins,** so a stale attempt fails at once;
  - **locked, immediately before `COMMIT`,** as `acknowledge` is for a handler.

  Either call admits the transaction only while three things hold: the claimer's generation is
  current; the reconciliation is still in progress (the consumer is `reconciling`, or the stream is
  `reconciliation-required`); and it is still the same attempt.

  The locked check holds a share lock on the consumer row, and on the stream's row, only through
  that commit. So no transition can commit in between (not the attempt's failure, not the finish,
  not a newer claim), and a stale transaction delays one by at most a commit. A read-only
  transaction cannot write, so it takes only the unlocked check.
- **When an attempt ends, its executor is closed first, then the outcome is recorded.** An attempt
  ends when the reconciler resolves, fails, passes its 5-minute deadline, or the dispatcher stops. On
  closing:
  - later calls are refused (`MODULE_DATABASE_SCOPE_CLOSED`);
  - a transaction still open has its connection destroyed, so it rolls back on the server.
- **What the two layers cover.** A reconciler that overruns its deadline keeps running, because an
  in-process promise cannot be cancelled, but nothing it does commits:
  - In the process that ran it, the closed executor refuses its work.
  - Anywhere else, the fence does: after a retry (a new attempt), after the finish (newer events
    are being delivered), or after its claim was lost (a new generation, perhaps another
    dispatcher).
- **Stopping the dispatcher does not wait for a reconciler.** The attempt in flight ends at once and
  is recorded as failed, and whichever process delivers next retries it.

**What a module must do.** Make every reconciler write through the `database` it is given. A write
made any other way, such as through an executor the module kept from `start`, is not fenced, so it
can land after the attempt has ended. Reconcilers stay idempotent: an attempt may be cut short and
retried.

### Maintenance

Maintenance runs once a minute:
- **A retention snapshot,** at most one every five minutes, on the database's clock.
- **Pruning.** It deletes the events visible in the newest snapshot older than 90 days, in bounded
  batches, keeping every event a deferred stream still owes.
- **Ceiling conversions.** A deferred stream past the ceiling (90 days after its first failure) is
  converted to `reconciliation-required`, audited, and its events are released only by a later run.

A consumer whose `done` no longer covers what was pruned is **expired**. Every main-pass transition
refuses it (`E1X01`), so it must reconcile first.

### Bounds on a failing consumer (ADR 0085 §5)

They are enforced **inside the transitions**, under the consumer's row lock, so concurrent callers
cannot exceed them. They are fixed in this release; there is no configuration surface yet.

| Bound | Value | At the bound |
| --- | --- | --- |
| Retry backoff | 30 s, doubling, at most 1 h, ±20 % jitter (capped at 1 h) | — |
| Retry budget | 12 attempts or 24 h since the first failure | The stream is `parked` until an operator acts |
| Deferred streams per consumer | 100 | The consumer pauses (`deferred-limit`). The event is neither deferred nor acknowledged: `windowKey` stays on it. |
| Versions owed by one stream | 100 | The stream becomes `reconciliation-required`, audited, before any event is released |
| Consecutive handler failures | 5 | The consumer pauses (`failing`) with backoff, and resumes at the same event. Its four deferred streams stay. |
| Consumers delivering at once | 4 per process | The rest wait their turn |
| Handler deadline | 10 s (ADR 0020) | The connection is destroyed, so the transaction rolls back, and the stream defers with `handler-deadline` |

**These bound deferred state, not a consumer's backlog.** A paused consumer keeps falling behind. Once
it is past the retention window it expires, and it reconciles before it receives anything newer.

**Time.** The dispatcher passes its clock to the retry-scheduling transitions only. That clock sets
when a retry is next due and when a stream's first failure was. Retention, pruning, and every recorded
state time use the database's clock.

A caller that lies about the time can only:
- schedule retries;
- park a stream early (12 attempts park it whatever the clock says);
- bring a ceiling conversion forward or delay it. A conversion is itself an audited reconciliation.

It cannot make pruning delete an owed event.

**Failure codes** come from a fixed set and are never a message, stack, or payload:
- handlers: `handler-failed`, `handler-deadline`, `transaction-failed`, `payload-invalid`;
- replays only: `event-missing`;
- reconcilers: `reconciler-failed`, `reconciler-deadline`.

### Account identifiers in events are exact (ADR 0100, steps 273a and 273b)

An event is delivered only when its Account is named exactly ([identity.md](identity.md), *Account
identifiers are exact*).
- **Every `accountId` is delivered exactly as stored** (273b). The payload schemas use the exact
  contract, so an identifier with whitespace at an end, such as U+00A0 followed by `a`, reaches the
  module as itself. Before 273a it reached the module as `a`, another Account; 273a deferred it.
- **An event Core can't deliver exactly fails as `payload-invalid`,** and takes the usual path: that
  Account's stream is deferred for that module, retries, and parks for an operator. Since 273b that
  is only:
  - a stored `accountId` outside the contract (only a row inserted directly before migration 0013 can
    hold one);
  - a payload that names a different Account than its stream, which only the owner or a superuser
    could have written. The check is kept.
- **A module's reconciler gets exactly its stream's Account,** and is never handed a stream name
  outside the contract (that reconciliation fails as `reconciler-failed`, and retries).
- **The module's own parsing is the contract it bundled.** Core delivers the exact payload to every
  module; a module built before 273b that re-parses `accountId` with its own schema still trims it
  (ADR 0100 decision 9). Such a module stays turned off on an installation holding affected
  identifiers until it is rebuilt: [the module upgrade procedure](../module-development/account-identifiers.md#upgrading-an-installation-that-holds-affected-identifiers).

**What an upgrade from 273a finds, and what happens to it:**
- **A deferred stream that isn't parked yet** is retried when its backoff ends, and its events are
  delivered exactly, once, in order. Nothing is cleared, rewritten, or discarded to make that happen.
- **A consumer 273a paused** (five deferrals in a row, `failing`) resumes on its own when its backoff
  ends: the event it stopped at now delivers. No operator's `pnpm events:resume` is needed, though it
  does no harm. At 100 deferred streams a consumer pauses (`deferred-limit`) until fewer remain.
- **A parked stream for any valid Account can be retried or skipped** (#267). `pnpm events:retry` and
  `events:skip` record the stream's Account as their subject, exactly as its identifier is (ADR 0099),
  whichever option named the stream. Before #267 the audit writer refused one whose identifier held a
  character outside its old `[A-Za-z0-9._:@/-]` (every non-ASCII one among them): each failed with
  `SECURITY_AUDIT_RECORD_INVALID`, and the stream stayed parked, its obligation owed. A skip still
  leaves its event undone for that consumer, and says so in its record.
- **The `events` commands check their arguments,** like the other host commands: a `--stream` holding
  U+FFFD, or an invalid byte, is refused (ADR 0100 decision 7). A stream whose Account holds a
  genuine U+FFFD is named by `--stream-account-encoded` (below).

### Restore detection and the re-baseline (ADR 0075 §3)

While the restore marker (check A) is set, or check B fails, every window, retention snapshot, and
pruning run fails closed (`E1R01`). Appends continue.

**The dispatcher then re-baselines automatically,** as ADR 0075 decides: detection is definitive, and
the remedy costs only a reconciliation. Set `automaticRebaseline: false` in the dispatcher's options
to leave the re-baseline to the operator. That is the one place this decision is made.

The re-baseline is one transaction. It:
- locks every consumer;
- rewrites every committed event's `xid` to the frozen id 2, so no restored event can surface later;
- sends every consumer to reconcile, keeping an operator's pause, and increments its generation so a
  stale claim is fenced out;
- clears the deferred streams, the retention snapshots, and `prunedThrough`;
- takes a new `latestSnapshot`, clears the marker, and counts the re-baseline;
- writes `events.rebaseline`.

The automatic reason, `restore-detected`, is accepted only while a restore is actually detected. An
operator's re-baseline is accepted at any time: it is always safe.

**Nothing is marked delivered.** Every consumer reconciles before its next event. A post-restore
event is never lost.

**What it does not establish.** The re-baseline is an internal consistency step. It is not
independent proof that the history before the restore is complete, which only the security audit's
anchors can give (ADR 0080 §6). The security audit's sealer has its own restore handling, the same
re-baseline after one bounded sweep, and its own missing-row refusal (#219): see
[security-audit.md](security-audit.md#restores).

## The delivery transitions, and what they do not protect

Every change of delivery state is one of migration 0014's functions. Each:
- is `SECURITY DEFINER`, with `search_path = pg_catalog, public, pg_temp`, and executable by the
  runtime role only through the privilege manifest;
- is fenced by the claimer's generation, except the operator's transitions (below);
- **never accepts a snapshot or a transaction id**;
- **acknowledges exactly one event**: the window's next. It is recomputed inside with the reader's
  own predicate (`ekklesia_core_event_next`), and any other event is refused (`E1W01`);
- completes a window only when nothing is left in it;
- raises a fixed SQLSTATE that Core maps to a sanitized code:

| SQLSTATE | Meaning |
| --- | --- |
| `E1F01` | The claim has been superseded (fenced) |
| `E1W01` | Not the next event, or the window is not in the required state |
| `E1S01` | The consumer's state does not allow it |
| `E1X01` | The consumer is expired and must reconcile first |
| `E1R01` | A restore was detected |
| `E1D01` | The delivery row is missing |
| `E1C01` | This session does not hold the claim |
| `E1A01` | The audit record is missing or invalid |
| `E1V01` | An argument is invalid |
| `E1N01` | No such consumer or deferred stream |

The functions, by role:
- **Claimer transitions:** `register_consumer`, `claim`, `fence`, `begin_window`, `acknowledge`,
  `defer`, `extend_deferral`, `complete_window`, `replay_acknowledge`, `replay_failure`, `resume`,
  `begin_reconciliation`, `reconcile_fence`, `reconcile_failure`, `finish_reconciliation`,
  `begin_stream_reconciliation`, `stream_reconcile_failure`, `finish_stream_reconciliation`.
- **Maintenance:** `record_retention_snapshot`, `prune`, `rebaseline`.
- **Operator transitions:** `operator_pause`, `operator_resume`, `operator_retry`, `operator_skip`,
  `operator_reconcile`.
- **Internal helpers**, which no role but the owner may execute: `backoff`, `fail`, `lock_consumer`,
  `lock_consumer_unfenced`, `expired`, `next`, `expect_next`, `checked_snapshot`, `stream_account`,
  `audit`, `convert`, `may_replay`.

ADR 0085 §4.2's list does not name `register_consumer`. It creates the row the other transitions
change, starting `reconciling`.

**These functions don't check who calls them (ADR 0085 §4.4, the shared-role limit).** They check valid
transitions only. A module's own SQL can't call them: its login may execute only the forms below (ADR
0153). What still can is anything holding the runtime role's credential, a module's code in the API's
process included:
- SQL running as the runtime role can call them and name any consumer;
- such SQL can claim an unheld consumer;
- **it can acknowledge another consumer's events one call at a time, without its handler.** That is
  an unaudited skip in effect;
- it cannot write a row directly, rewind a cursor, choose a snapshot, move more than one event per
  call, or forge an event.

**So an acknowledgement is not evidence that a handler ran.** Against a mistake or an injection in a
module's SQL (T2), each module's login enforces whose cursor it is. Against malicious in-process module
code (T3) nothing here protects, and only a process for each module (track M2) changes that. These limits
are tested, not assumed away (`event-delivery-transitions.integration.ts`,
`module-transaction-functions.integration.ts`).

### For a module's own login (migration 0030, ADR 0153 §4)

The steps that commit with the module's own work each have a form that takes the module from the login
that opened the session, never from an argument, and answers `E1N01` for another module's consumer:
- `ekklesia_core_module_event_acknowledge` and `ekklesia_core_module_event_replay_acknowledge`;
- `ekklesia_core_module_event_reconcile_fence`;
- `ekklesia_core_module_account_status`, the status lookup, only for a module that has a consumer.

They change nothing themselves: migration 0014's functions behind them still decide. Modules' logins may
execute them, and no other role may. The dispatcher uses them on the module's own connection, and
migration 0014's own functions for everything it does on Core's.

In single-role mode there are no logins of modules, so it uses migration 0014's functions there, and
`ekklesia_core_module_account_status_as`, which takes the module's id.

## Operator commands

These run on the host, against `DATABASE_URL`, and never over HTTP:

| Command | What it does |
| --- | --- |
| `pnpm events:list [-- --streams]` | Lists consumers with state, since when, lag, deferred counts, and sanitized codes. `--streams` lists each deferred stream by name; the name carries the Account identifier the operator needs, shown safely (a hidden character as `[U+XXXX]`, ADR 0099 decision 7). Beside a stream whose Account isn't plain, it shows `--stream-account-encoded <encoded>`, which names that stream exactly. |
| `pnpm events:pause -- --module <id> --operator <label>` | Pauses delivery to a consumer until it is resumed. Nothing is skipped. |
| `pnpm events:resume -- --module <id> --operator <label>` | Ends any pause. Delivery continues at the event it stopped at. |
| `pnpm events:reconcile -- --module <id> --operator <label>` | Asks for a reconciliation before any newer event |
| `pnpm events:retry -- --module <id> --stream <stream> --operator <label>` | Retries a parked stream now, with a fresh budget |
| `pnpm events:skip -- --module <id> --stream <stream> --version <n> --operator <label>` | Skips exactly that one parked version. It must still be the stream's head: a skip of a head that changed since it was read is refused. |
| `pnpm events:rebaseline -- --reason restore\|repair\|other --operator <label>` | Re-baselines the log. Every consumer reconciles. |

`--subscription <id>` names a subscription other than `account-events`.

**Naming an Account's stream** (ADR 0100 §8, step 273c). An Account's stream is
`account:<identifier>`. `--stream` takes it literally, exactly as typed, and never decodes it. Instead
of `--stream`, retry and skip take `--stream-account-encoded <encoded>`: the stream
`account:<identifier>`, named by the identifier's encoded form (canonical unpadded base64url of its
UTF-8 bytes, ASCII only), decoded strictly. Use it for any Account that isn't plain, and for one whose
identifier holds U+FFFD, which a literal argument can't name. Exactly one of the two, once; both, a
value that isn't canonical, or the option on another command is a usage error, before any database
work. The transition, its transaction, and its audit record are unchanged: the record names the
identifier itself.

**What authorizes these, stated plainly (ADR 0085 §4.6).** Stage 2 has no authenticated operator
identity for host commands. Running one shows only that someone had shell access to the host and its
runtime database credential. So each command:
- is explicit, and needs an operator label;
- writes its audit record (`events.consumer.pause`, `.resume`, `.reconcile`, `events.stream.retry`,
  `.skip`, `events.rebaseline`) **inside the transition**, in the same transaction, so the change
  cannot commit without it, whoever calls it.

What the record establishes, and what it does not:
- It shows the change went through Core's transition.
- It does not prove who asked: the label and the operating-system user are recorded as given, and are
  unverified (ADR 0080 §2).
- The caller's envelope supplies only who acted. The transition sets the target, subject, and
  metadata from what it actually did, such as the version skipped.

ADR 0080 names three actions: `events.stream.skip`, `events.consumer.convert`, and
`events.rebaseline`. Task 11 adds the records of the other operator actions.

**Operator transitions take no generation.** They are serialized with the dispatcher by the consumer's
row lock instead:
- an operator does not hold the claim;
- each waits for the dispatcher's transaction in flight;
- a dispatcher transition that no longer matches is refused and rolls back, handler effects included.

No command, and no bound, erases an obligation silently or claims that events were delivered:
- a skip removes one parked version and records it;
- a re-baseline sends every consumer to reconcile;
- a conversion is a recorded reconciliation.

## Doctor

`events.delivery` reports each consumer:
- its state (`delivering`, `reconciling` with its failed attempts, `paused` with its reason, or
  `expired`) and since when;
- its estimated lag;
- its deferred streams by state (`retrying`, `parked`, `reconciliation-required`);
- its last error code.

It also reports the oldest open transaction visible to the runtime role. It never shows a stream, an
Account identifier, a payload, or a message.

| Status | When |
| --- | --- |
| **Failure** | A detected restore, while delivery is stopped |
| **Warning** | A parked stream, a paused consumer, an expired consumer, or a reconciler past its budget (12 attempts). A warning lasts as long as its state, and cannot be dismissed. |
| **Pass** | Otherwise. A failing module never makes the platform not ready. |

`events.log` still reports the storage and its protections. The delivery functions are part of the
protection check (`EXPECTED_EVENT_DELIVERY_FUNCTIONS`), so a replaced transition fails `events.log`.
That covers, for example, a skip that no longer writes its record, or a defer that no longer enforces
its bound.

## Database: migration 0014

The migration is additive:
- a table, `ekklesia_core_event_retention_snapshot`, which refuses `TRUNCATE` and is `ENABLE ALWAYS`;
- columns: `pruned_through` on the delivery row; `paused_state`, `reconcile_requested_at`, and
  `last_error_code` on consumers; `reconcile_through_version` on deferred streams;
- the delivery functions above, and their recorded digests.

Nothing existing is rewritten. The runtime role still holds `SELECT` only on every event table.

### Upgrade, rollback, and recovery

**Upgrade.** Releases are cut from `main`, so the first release with this task also carries tasks 8 to
10. An installation on 0.2.10 or earlier applies migrations 0011 (the security audit) to 0014 (event
delivery) together, when an operator runs `pnpm migrations:apply`; nothing applies them
automatically. None of them can be undone: Core has no down migrations.

**Starting an older release against the migrated database** (0.2.10 or earlier) is possible, with
the limits [security-audit.md](security-audit.md#upgrade-and-rollback) states for migration 0011. Migrations
0013 and 0014 add none of their own, because the older release never touches the event tables or
calls the delivery functions:
- **What keeps working:** it starts, signs people in, and reads as before.
  - Account changes it makes are still recorded as events by migration 0013's triggers, and in the
    security audit by migration 0012's, because those triggers live in the database.
  - Its Doctor does not know the new tables or functions and reports nothing about them.
- **What is blocked: grant and owner changes.** The older release writes their audit rows to
  `ekklesia_core_authorization_audit`, which migration 0011 froze. The write is refused, so the change
  and its row roll back together and nothing changes unrecorded. This comes from migration 0011, not
  from 0014, and is not relaxed to suit older code. Do not disable the frozen table's triggers to let
  it write (see security-audit.md).
- **What does not happen:** the older release has no dispatcher, so nothing is delivered or pruned
  while it runs. Consumers stay exactly where they were.
- **One build is different.** A build with migration 0013 but not 0014 exists only on `main` between
  tasks 10 and 11, and was never released. Run against a database with 0014 applied, its protection
  check and Doctor's owner-rights check would report the new functions as unexpected. It has no
  dispatcher, so it would lose or deliver nothing.

**Recovering, either way:**
- **Roll forward** with a fix on the current release. Nothing needs undoing.
  - Every consumer resumes from its stored cursor.
  - Events the older release's Account changes appended while it ran are delivered in order.
  - A consumer that the retention window passed meanwhile reconciles first, as any expired consumer
    does.
- **Restore the backup taken immediately before the upgrade.** The restored database predates
  migrations 0011 to 0014, so the older release runs fully, grant and owner changes included.
  - The restore discards everything written after the backup was taken, as security-audit.md
    describes.
  - Upgrading again applies the migrations again. The event log starts empty, with no backfill, and
    every consumer starts by reconciling (ADR 0085 §6.6).

There is no writable rollback of delivery state, and none is needed. Delivery state written by this
release is kept, and only this release or a later one uses it.

## Tests

- **`core/tests/event-delivery.test.ts`** (`pnpm verify`) covers:
  - migration 0014 against the release's constants;
  - the reader's predicate inside `next`;
  - the bounds, the in-transition audit records, the error codes, the CLI's arguments, `events:list`,
    and every state of `events.delivery`.
- **`core/tests/account-event-registration.test.ts`** covers registration, the contexts, and that
  nothing exposes delivery state.
- **`templates/module/tests/account-events.test.ts`** covers the template's handlers and reconciler.
- **`core/tests/event-delivery-transitions.integration.ts`** runs every transition and its refusals
  as the runtime role, including:
  - direct writes refused with `42501`;
  - one event per call;
  - the shared-role limit, demonstrated;
  - the retry schedule and parking under an injected clock;
  - the five-failure pause;
  - the deferred limit under concurrent callers;
  - the version bound with its audit record;
  - operator records in the same transaction, and refused without one;
  - restore, re-baseline, retention, expiry, and the ceiling.
- **`core/tests/event-dispatcher.integration.ts`** runs ADR 0075 slice 3's concurrency tests through
  the dispatcher, each stepping commits explicitly:
  - out-of-order commits by position and by transaction id;
  - same-stream contention;
  - a rolled-back append;
  - the deferral example;
  - a crash mid-window and a crash before commit;
  - two dispatchers;
  - a long-running transaction;
  - expiry;
  - the consumer-wide pause;
  - a simulated restore;
  - no false positive across restarts;
  - status-confirming handlers;
  - the four-consumer cap;
  - missing or corrupted delivery state;
  - **the reconciler lifecycle:** a timed-out attempt, a transaction held open past the deadline, a
    lost claim with another dispatcher reconciling and delivering, a stale transaction still open
    while the next claim proceeds unhindered, and a timed-out per-stream attempt. None can write
    after its attempt has ended. A read-only reconciler transaction works. Stopping the dispatcher
    does not wait out a hung reconciler.
- **`core/tests/snapshot-reader-functions.integration.ts`** runs task 7's reader cases against the
  function-backed cursor.
- **`core/tests/event-template.integration.ts`** proves plan task 11's acceptance with the built
  template module:
  - it consumes `created` exactly once across a restart and a restore;
  - its `deleted` handler removes a link only once the Account is `absent`.

- **`core/tests/event-restore.integration.ts`** runs ADR 0075 slice 3's restore tests on **real**
  clusters, in PostgreSQL 18.4 containers it starts itself:
  - the source installation runs the built template and a probe with a deferred stream, with
    transaction ids pushed far ahead, and keeps one event undelivered;
  - a `pg_dump` of it is restored into a **new** container, with provisioning and the privilege
    reconciliation an operator runs. The protection check passes there. Check B fails closed before
    any window, and pruning fails closed. A new Account change sets check A's marker. The dispatcher
    re-baselines automatically, audited. Every consumer reconciles, no restored event is delivered,
    the template has handled `created` exactly once, and a change after the re-baseline is
    delivered once;
  - **no false positive:** the same dump restored onto the cluster that wrote it, and a physical
    copy of the data directory started as a new server, never set the marker and keep delivering.

The other suites simulate a restore where they need one: they write what such a restore leaves
(committed transaction ids far ahead of the cluster's counter, or the marker check A sets).
