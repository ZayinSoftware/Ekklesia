# 0075: Modules learn about Accounts through identifiers, gated names, a durable platform event log, and post-registration steps

- Status: Accepted
- Amended by [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) (2026-12-28), once it is built:
  §1: Core keeps another owner's id as an opaque string in one more place, to say whom an entry is about.
- Date: 2026-11-08
- Builds on: [0074](0074-account-and-person-boundary.md) (the "account lifecycle notifications"
  and "registration extension point" it names are designed here)
- Extends: [0006](0006-versioned-capabilities-and-compiled-module-runtime.md),
  [0028](0028-module-operational-lifecycle.md),
  [0050](0050-module-database-abi-v1.md)
- Implementation: slices 1 to 3 built, as amended by
  [0085](0085-account-event-trust-boundaries.md): the contracts (Stage 2 plan tasks 3 and 4), the event
  log's storage (task 10, [event-log.md](../../development/event-log.md)), and its delivery (task 11,
  [event-delivery.md](../../development/event-delivery.md)). Slices 4 and 5 are not started. The
  slices are listed at the end; none of them was part of this decision's pull request.

> **Update — see [ADR 0079](0079-invitations-and-email-first-registration.md).** Invitations may
> carry an opaque context value for a named module, which only that module's post-registration step
> receives. The "separately authorized" address access anticipated in §2 is defined there for one
> narrow case only. A module that declares `registrationIdentity`, approved at activation, receives
> the verified sign-in address once, while that Account completes the module's own pending step. It
> is audited, and must not be kept as an Account attribute. Every other address access still needs
> its own decision.

> **Update — see [ADR 0080](0080-security-audit.md).** Each "security-audit record (decision A7)"
> named here is written as ADR 0080 §5 specifies, in the same transaction where this ADR requires
> it. The audit's sealer is a second, Core-internal reader built on this ADR's snapshot reader.
> Nothing is delivered to modules.

> **Update — manifest version 10's contract.** §7's declarations (`account.displayNames`,
> `account.events`, `account.postRegistrationSteps`), §4's event types and payloads, and §2's lookup
> and §3's registrar interfaces are defined in `@ekklesia/contracts` (Stage 2 implementation plan,
> task 4). No Core provides them yet, and Core does not load version 10 until task 5.

> **Update — Core reads manifest version 10.** Discovery loads a version 10 module and keeps its
> account declarations (Stage 2 implementation plan, task 5). They are requests only: no account
> service is given to a module until the task that builds it (11, 15, 35).

> **Update — the shared snapshot reader.** §3's snapshot windows, advisory-lock claim, generation
> fencing, restore checks A and B, and PostgreSQL feature floor are implemented once in
> `core/src/events/` (Stage 2 implementation plan, task 7; `docs/development/snapshot-reader.md`).
> Nothing calls it yet: the event log and dispatcher (tasks 10 and 11) and ADR 0080's sealer build on
> it.

> **Update — see [ADR 0085](0085-account-event-trust-boundaries.md) (accepted; #206).** Before tasks
> 10 and 11 are built, it amends:
>
> - **Appending (§3, §5):** only `SECURITY DEFINER` capture triggers on Core's Account tables append,
>   with no callable append function.
> - **Changes triggers do not see (§5):** `TRUNCATE` and identifier changes on Account tables are
>   refused.
> - **Delivery state (§3):** it changes only through Core's fenced transitions.
>   - These enforce valid transitions, not who the caller is: while modules share the runtime role,
>     SQL as that role can acknowledge another consumer's events without its handler.
>   - So §3's "the only other way an owed event leaves without being handled is an operator's
>     explicit skip" holds for supported interfaces only.
> - **Failing consumers (§3):** their deferred state is bounded, by a deferred-stream limit that pauses
>   the consumer and an owed-version limit that forces a recorded reconciliation. Their backlog is
>   not bounded by these limits: it is handled by expiry and reconciliation, as here.
> - **Handlers (§3):** they act on the Account's current status, and the status lookup moves to the
>   dispatcher slice.
>
> It also states that a new consumer never receives `created` for Accounts that already existed.

> **Update — slice 2, the event log's storage, is built** (Stage 2 implementation plan, task 10;
> [event-log.md](../../development/event-log.md)), as amended by ADR 0085 §2 and §3. Its producer is
> the definer capture trigger on `ekklesia_core_user`, not a callable append function. Slice 3, the
> dispatcher (task 11), is not started, so nothing delivers events yet.

> **Update — see [ADR 0088](0088-account-status-and-account-information.md).** Slice 4
> is built: the status lookup answers `deactivated`, the display-name resolver is `accounts` on a
> declaring module's route handler context, and `core.account.deactivated` and `.reactivated` are
> appended by a capture trigger on the account-status table (task 15).

## Context

[ADR 0074](0074-account-and-person-boundary.md) made Core the owner of the Account and the People
module the owner of the Person and of the Account↔Person link. A module may therefore refer to an
Account only by its opaque `EkklesiaUserId`, stored as plain text with no foreign key. That leaves
four gaps, and ADR 0074 named two of them as contracts still to be designed:

1. **Modules cannot show anyone.** A module that records "uploaded by" holds an identifier and has
   no supported way to turn it into a name.
2. **Modules cannot learn what happened to an Account.** Without a foreign key, a module cannot tell
   that an Account it references was deleted, deactivated, or changed its sign-in email. Its records
   go stale silently.
3. **Modules cannot take part in registration.** People (Stage 4) has to claim or create a Person
   once a new Account has proved its email address, and today it has no hook for that.
4. **None of this is versioned.** Modules are versioned independently of Core, so every new contract
   needs a defined compatibility rule.

What already exists, and constrains this decision:

- **Module runtime.** A module's `register` hook is declarative and I/O-free. Platform features
  arrive as registrars on its context (`http.route`, `realtime.channel`) that refer to identifiers
  the manifest declares (ADR 0006, 0015, 0032). The runtime definition's own keys are strict.
- **Module lifecycle.** A module is either running or not. It is never told whether it is enabled,
  so that the same code can run under a future standalone host (ADR 0028, and
  `platform-architecture.md`). Startup is all-or-nothing, and enabling or disabling a module takes
  effect at the next restart.
- **Module Database ABI v1.** Core opens, commits, and rolls back a module's transactions
  (ADR 0050). Modules share the API's PostgreSQL role and pool. That is a documented limitation, not
  isolation (`docs/development/security.md`).
- **Realtime.** Realtime is latest-state snapshots over SSE, with no durability, history, or
  cross-module subscription. It explicitly refuses to be a bus (ADR 0032).
- **Better Auth.** Better Auth writes the Account rows itself. In the pinned 1.6.23 release its
  database `after` hooks are queued and run **after** the surrounding transaction commits
  (`queueAfterTransactionHook` in `@better-auth/core/context/transaction`). Anything written from
  those hooks can therefore be lost if the process stops between the commit and the hook.
- **Other constraints.** There is no background job or event mechanism in Core today. The docs
  already assume a deployment may run several API processes. MQTT is a legacy integration that no
  Core contract uses (ADR 0028, 0029, 0032). The reference deployment pins PostgreSQL 18.

The maintainers' direction for this decision was that lifecycle notifications must be **durable**,
with **retry and replay** and **idempotent consumers**, never fire-and-forget. A transactional
outbox should be evaluated, and reconciliation defined for modules that are unavailable. The
result should also be a foundation that later platform events can reuse, without building a
general-purpose message broker.

## Decision

### 1. Account references

- A module stores an Account reference as the `EkklesiaUserId` string, in a text column of its own
  table, with **no foreign key** (ADR 0007, 0050, 0074). Every Account reference in every module
  contract is this type.
- An `EkklesiaUserId` is never reused. Better Auth generates random identifiers and Core never
  recycles one. A module may therefore keep a reference to a deleted Account as history and never
  mistake it for a new Account.
- Core never receives, stores, or resolves a Person identifier or any other module's identifier.
  Every contract below carries Account identifiers only.
- A module must treat a reference as possibly stale. The lifecycle events (§3, §4) and the status
  lookup (§2) are how it finds out.

### 2. Account information a module may read

The information is split into three contracts, so that each kind of data is authorized on its own:

| Contract | Returns | Who may call it | Gate |
| --- | --- | --- | --- |
| **Display names** | `displayName` per requested identifier | A module route handler, on behalf of the **request's principal** | (a) the module's manifest declares it reads display names, **and** (b) the principal holds the Core permission `core.accounts.display-names.read` |
| **Account status** | `active`, `deactivated`, or `absent` per requested identifier | A module's runtime and event handlers (system level, no principal) | the manifest declares account events (§7) |
| **Sign-in email, and anything else** | not provided | — | each needs its own decision and its own authorization; nothing in this ADR exposes it |

Rules that hold for all three:

- **Batched and bounded.** Every lookup takes at most 100 identifiers per call. It returns a result
  for every requested identifier, including ones Core does not know (`absent`, or no name). It never
  reveals whether an unknown identifier was ever valid.
- **No principal means no name.** Event handlers and runtime hooks have no principal, so they cannot
  resolve names. This keeps modules from building their own copies of Account names. A module
  resolves names when it renders a response, for the person looking at it.
- **The baseline of `core.accounts.display-names.read` is `restricted`.** It is granted through
  roles (Stage 2 decision A3, issue #144), and starter role templates may include it for ordinary
  members. A church can therefore narrow who sees names without a code change. Until roles exist,
  nothing ships that needs it.

**The display-name resolver enforces both gates itself, on every call.** Neither gate is enough on
its own:

1. **The module's declaration is structural.** The resolver exists on a handler context only when
   the module's manifest declares display names. A module without the declaration has no resolver to
   call. Core also re-checks the declaration on each call, as defense in depth.
2. **The principal is the request's, not the module's choice.** The resolver is created per request
   and bound to that request's principal. It accepts identifiers only, never a principal, so a
   module cannot resolve names on someone else's behalf.
3. **The permission is evaluated by Core.** Before returning anything, Core evaluates
   `core.accounts.display-names.read` for that principal through the authorization evaluator, deny
   by default. Anonymous and device principals are always denied.
4. **A denial returns nothing.** The call fails with one stable code and no partial result. It
   never reveals which identifiers exist.
- **Status is not a profile.** The status lookup exists so a module can reconcile the references it
  already holds (§3). It is not a directory: there is no way to list Accounts or search by email or
  name. A paged account-identifier listing is deferred until a module shows a need for one.
- **Account facts never travel on the principal.** Display names and status are separate calls. The
  principal every handler receives still carries only an identifier (ADR 0074 and its boundary
  test).

### 3. A platform event log: a transactional outbox Core can reuse

Core gains one **platform event log**: an append-only outbox in PostgreSQL, plus a delivery
dispatcher in the API process. Account events (§4) are its first producer. It is deliberately
generic in shape and deliberately narrow in features.

**What an event is.**

| Field | Meaning |
| --- | --- |
| `id` | A UUID, assigned once at append and never changed. **The idempotency key**: every delivery and every replay of an event carries the same `id`. |
| `stream` | The ordering key, for example `account:<EkklesiaUserId>`. |
| `streamVersion` | 1, 2, 3, … within a stream: **gap-free**, and in commit order (see *Ordering*). |
| `xid` | The appending transaction's 64-bit identifier (`pg_current_xact_id()`, type `xid8`). The dispatcher reads by transaction visibility, never by position. |
| `position` | An identity value, used only for indexing and for showing an event to an operator. **Never a cursor**: identity values are handed out when a row is inserted, not when its transaction commits. |
| `type`, `version` | A namespaced type (`core.account.deleted`) and a payload schema version (an integer). |
| `occurredAt` | The appending transaction's timestamp (`now()`). Informational only: it is when the transaction began, not when it committed, and ordering never uses it. |
| `payload` | Small, schema-validated JSON, limited to identifiers and change facts (see *Privacy*). |

**Ordering.** Core guarantees order **within a stream**, and nothing more.

- **Every append goes through one Core SQL function.** It upserts a **stream head** row
  (`stream`, `last_version`), incrementing `last_version` and returning it as the event's
  `streamVersion`.
- That upsert takes the stream head's row lock, and the producer's transaction holds it until it
  commits or rolls back. A second transaction appending to the same stream waits for the first to
  finish, then reads the committed counter. Versions in one stream are therefore assigned in commit
  order.
- A rolled-back append rolls back its counter increment, so a stream's versions are **gap-free**.
- A unique constraint on (`stream`, `streamVersion`) turns any producer that bypassed the function
  into a loud failure instead of a silent reordering.
- Appending requires `read committed`, PostgreSQL's default, which Better Auth and the triggers use. A
  producer in a stricter isolation level gets a serialization failure on a contended stream and must
  retry.
- Stream heads are never pruned. A stream's counter must not restart, and a head is one small row
  per stream.
- There is no global order across streams, and no consumer may rely on one.

**Reading only committed history, without missing late commits.** The snapshot mechanism exists
because neither a sequence nor a transaction id can serve as a watermark on its own.

- **A sequence is not commit order.** Suppose transaction T1 inserts at position 100, T2 inserts at
  101, and T2 commits first. A reader that delivers 101 and moves its cursor to 101 never sees 100
  when T1 commits.
- **"Below the oldest open transaction" is not enough either.** Suppose T2 began first, so it has the
  smaller transaction id, but inserted later, at position 101. T1 is still open at position 100. T2's
  id is below the oldest open transaction (T1), so 101 is eligible, and a position cursor passes it.
  T1 then commits 100 behind the cursor.
- **Ordering by transaction id instead breaks per-stream order.** A transaction can take its id early
  (from an unrelated write) and then wait on a stream head behind a transaction with a larger id.

The dispatcher therefore cursors by **PostgreSQL snapshots**, compared with
`pg_visible_in_snapshot(xid, snapshot)`. A consumer's progress is a sequence of **windows**:

- `done` is a stored `pg_snapshot`. Every event whose transaction is visible in `done` has been dealt
  with for this consumer: acknowledged, deferred (below), or covered by reconciliation.
- To start a window, the dispatcher records `target := pg_current_snapshot()` **before** reading
  anything.
- The window is exactly the events whose transaction is visible in `target` and not visible in
  `done`. The read query states both conditions. A cheap index prefilter, `xid >= xmin(done)`, drops
  only rows that the second condition would drop anyway, because every transaction below `xmin(done)`
  is visible in `done`.
- The window is processed in batches, ordered by (`stream`, `streamVersion`), with a stored keyset
  position (`windowKey`). It can be resumed after a crash: membership depends only on the two stored
  snapshots, never on when a later query runs.
- When the window is exhausted, one transaction sets `done := target` and clears `target` and
  `windowKey`.

Why this neither misses nor duplicates events across windows:

- **Each committed event belongs to exactly one window.** A committed transaction is visible in
  every snapshot taken after it commits and in none taken while it is open. Its window is therefore
  the first one whose `target` was taken after it committed.
- **A transaction still open when `target` was taken lands in a later window.** Its id is in that
  snapshot's in-progress list, so it is not visible yet.
- **A rolled-back transaction leaves no rows.**
- **Per-stream order holds across windows.** If version *n + 1* is visible in a snapshot, that
  snapshot was taken after its transaction committed. That transaction waited for version *n*'s
  transaction to commit, so *n* is visible too. Version *n* is therefore in the same window or an
  earlier one, and within a window versions are delivered in order.

Limitations, stated plainly:

- **The prefilter's range depends on the oldest open transaction.** A long-running transaction keeps
  `xmin(done)` low, so each window's index scan starts further back. This costs more work, but it
  does **not** delay delivery: other transactions' events still arrive window by window, and the long
  one's events arrive in the window after it commits. `pnpm doctor` reports the age of the oldest
  transaction, the one keeping the scan range wide.
- **Snapshots come from the primary.** The dispatcher never reads from a replica.
- **Two-phase commit.** A prepared transaction counts as open until it is committed. Ekklesia does not
  use two-phase commit.
- **Within a window, order across streams is arbitrary.** It is the stream key's order, not commit
  order.
- **The PostgreSQL features this relies on**, and which versions are supported, are set out
  separately below (*PostgreSQL versions*). `xid8` is 64-bit, so it does not wrap around.

**PostgreSQL versions: feature floor vs supported versions.** These are two different things, and
only the second is a promise.

- **Feature floor: PostgreSQL 13.** That is the first release with `xid8`, `pg_snapshot`,
  `pg_current_xact_id()`, `pg_current_snapshot()`, and `pg_visible_in_snapshot()`. The
  implementation checks `server_version_num` at startup. Below the floor it refuses to start the
  dispatcher with a sanitized error, because the mechanism cannot work there. The floor is a
  technical fact. It is **not** a statement that 13, which is past its upstream end of life, is
  supported.
- **Supported versions: those Ekklesia tests, and only while upstream still supports them.** Today
  that is **PostgreSQL 18**, the version the reference deployment, the infrastructure stack, and
  every CI integration and smoke job pin (`postgres:18.4`).
  - Adding a supported major (for example one a managed host in Stage 3 offers) means adding it to
    CI.
  - A major that reaches its upstream end of life leaves the supported set, even though the feature
    floor still admits it.
- **Between the floor and the supported set**, the software may run but is unsupported. `pnpm doctor`
  reports that state as a warning. No documentation, release note, or error message implies
  otherwise.

**Several API processes.** All API processes share one PostgreSQL cluster, and transaction
visibility is cluster-wide. A snapshot stored by one process therefore means exactly the same thing
to any process that takes over.

- Exactly one process delivers to a given consumer at a time. It claims the consumer with a
  session-level advisory lock (`pg_try_advisory_lock`), held on a connection the dispatcher
  dedicates to it, never a pooled one. The key space is distinct from the migration runner's, the
  bootstrap's, and the grant serializer's.
- **Claiming also increments the consumer's `generation`.** That generation is the fencing token.
  Every acknowledgement updates the consumer row `WHERE generation = <the claimer's generation>`. A
  process that lost its lock without noticing (a dropped connection, a stalled event loop) and still
  finishes a handler matches zero rows, raises, and rolls back the whole transaction, handler effects
  included. A stale process can never commit progress.
- A process that dies releases its lock, and another process continues from the stored `done`,
  `target`, `windowKey`, and deferred streams.
- Different consumers deliver in parallel. One consumer's failures slow only that consumer.

**Consumers and their persisted state.** A consumer is one subscription of one module, keyed by
module id and subscription id, not by module version, so its state survives a module upgrade. A
module subscribes only to event types its manifest declares (§7), and binds a handler for each during
`register`, as it binds HTTP routes. Core keeps all delivery state in Core tables, and modules never
touch it.

| Per consumer (one row) | Meaning |
| --- | --- |
| `done`, `target`, `windowKey` | The cursor described above |
| `state` | `delivering`, `reconciling`, or `paused` |
| `generation` | The fencing token |
| `reconcileHead` | The snapshot captured when reconciliation began (§ *Retention*) |
| failure counters, next attempt time | For a consumer-wide pause |

| Per **deferred stream** (one row per failing stream, per consumer) | Meaning |
| --- | --- |
| `stream` | The held stream, for example `account:A` |
| `fromVersion`, `throughVersion` | The versions the main pass has passed but this consumer has not yet handled |
| `state` | `retrying` (automatic, with backoff) or `parked` (needs an operator) |
| attempts, first failure time, next attempt time | Retry bookkeeping |
| last error code | **Sanitized code only.** Never a message, stack, cause, or payload, matching `core/src/migrations/runner.ts`. |

There is **no delivery row per event or per module**. A healthy consumer has one row. A failing one
adds a row per failing stream, never one per event.

**The main pass.** The main pass handles each event of the current window, in order:

- **Stream not deferred.** Core opens a transaction through the module's Database ABI v1 executor,
  calls the handler with the event and that transaction, then updates the consumer's `windowKey`
  (fenced) **in the same transaction**, and commits. Acknowledgement and the module's database
  effects commit together, or not at all.
- **Stream deferred for this consumer.** No handler runs. One Core transaction sets the deferred
  row's `throughVersion` to this event's version and advances `windowKey`, both fenced.
- **Handler rejects or exceeds its deadline (ADR 0020).** Its transaction rolls back. Then one Core
  transaction inserts a deferred row (`fromVersion = throughVersion =` this version, `retrying`, the
  next attempt scheduled with backoff) and advances `windowKey`, both fenced.
  - If the process dies between the rollback and this transaction, nothing was recorded, and the
    event is delivered again. That is at-least-once, not a loss.

**A module-wide fault is not a per-Account fault.** If the handler fails for a configured number of
consecutive events in *different* streams, the dispatcher stops deferring streams. It leaves
`windowKey` where it is, and puts the whole consumer in `paused` with backoff. A broken module
therefore cannot turn every Account into a deferred stream. When the pause ends, delivery resumes at
the same event.

**The replay pass for a deferred stream.** When a `retrying` row's next attempt is due, or an
operator retries a `parked` one:

- The same process runs the replay serially with the main pass, under the same lock, so the two
  never race.
- It reads that stream's events from `fromVersion` to `throughVersion`, in version order. Versions
  are gap-free, so every number in that range must exist.
- For each event, one transaction runs the handler and then either sets `fromVersion` to the next
  version, or deletes the deferred row if that was `throughVersion`. Both updates are fenced. Once the
  row is gone, the main pass delivers that stream's later events normally.
- If the handler fails, the transaction rolls back. A Core transaction then increments the attempt
  count, records the sanitized code, and schedules the next attempt. Once the retry budget (attempts
  and elapsed time) is exhausted, the row becomes `parked` and is retried only when an operator asks.
- **Operator actions.** An operator may **retry** a parked stream, or **skip** its head event. A skip
  advances `fromVersion` past that event, or deletes the row if it was the last one, in one
  transaction recorded in the security audit (decision A7). Neither action is ever automatic.

**The example: event 100 (Account A) fails, 101 (Account B) succeeds, 102 (Account A) must wait.**
Event numbers here are positions, shown for clarity; delivery uses windows and versions. Say
A's events are versions 7 and 8.

| Step | Transaction | Persisted afterwards |
| --- | --- | --- |
| 100 (A v7), handler fails | handler transaction rolled back; Core transaction inserts deferred(A, from 7, through 7, `retrying`) and advances `windowKey` | A deferred 7–7 |
| 101 (B v3) | handler + `windowKey` advance, one transaction | B handled |
| 102 (A v8) | A is deferred, so no handler; Core transaction sets through 8 and advances `windowKey` | A deferred 7–8 |
| window ends | `done := target` | 100–102 all passed; A still owes 7–8 |
| retry due | replay A v7: handler + `fromVersion := 8`, one transaction | A deferred 8–8 |
| | replay A v8: handler + delete the deferred row, one transaction | A flows normally again |

If A v7 fails again, the row's attempts increase and it backs off. A v8 is never delivered before
A v7, and B never waits.

**Waking up.**

- The dispatcher polls on a short interval.
- PostgreSQL `LISTEN`/`NOTIFY` may be added as a latency optimization. It is never relied on for
  correctness, so a lost notification only means waiting for the next poll.
- No external broker, queue service, or MQTT is involved, now or as a requirement.

**When delivery runs.** Delivery runs only for modules that are **running** in this process, under
ADR 0028's meaning:

- it starts after startup completes;
- it stops, and in-flight handlers are given a bounded deadline (ADR 0020), before `stop` hooks run;
- a stopped, disabled, blocked, or uninstalled module receives nothing, and its state waits;
- a module is never told why delivery paused, which keeps ADR 0028's rule that a module cannot see
  its own enablement.

**What a module must do.**

- Handlers are delivered **at least once**. Database writes made through the provided transaction
  take effect **exactly once** per event, because they commit with the acknowledgement. Anything
  else a handler does (mail, external calls) may repeat, so it must be idempotent by event `id`.
- The module SDK documentation will give the standard pattern: record the `id` in the module's own
  table in the same transaction, before any external side effect.
- Event handlers require the Database ABI v1 (ADR 0050). Modules on the legacy facade cannot
  subscribe.

**Retention, catch-up, and reconciliation.**

- Events are kept for a **configured retention window**, with a default of 90 days. They are **not**
  held back for a consumer that is merely behind, or a disabled or removed module would make the log
  grow forever. Such a consumer expires and reconciles.
- Core records `pg_current_snapshot()` periodically, with a timestamp. Pruning deletes the events
  visible in the newest recorded snapshot that is older than the retention window, and stores that
  snapshot as `prunedThrough`.
- **A consumer is current only if `xmax(prunedThrough) <= xmin(done)`.** In that case every pruned
  transaction is visible in `done`, so the consumer had already passed everything that was deleted.
  Otherwise the consumer is **expired**. This test is conservative: near the boundary it may ask for
  a reconciliation that was not strictly needed, but it never misses one that was.

**Pruning never silently drops an event a deferred stream still owes.** A deferred stream (retrying
or parked) is a known, recorded debt, unlike a consumer that is simply behind. So:

- **Owed events are retained.** Pruning skips every event whose (`stream`, `streamVersion`) lies in
  some consumer's outstanding `fromVersion` to `throughVersion`. Retention for those events is held
  by the deferred row, not by the age rule. This stays small by construction: only *failing* streams
  have rows, and a module-wide fault pauses the consumer instead of deferring every Account (above).
- **Past a hard ceiling, the debt becomes a reconciliation.** If a deferred row stays outstanding
  past a hard ceiling (default: the retention window again, so 180 days in total), Core converts it.
  In one fenced transaction it marks that stream *reconciliation required*. That transaction also
  writes a security-audit record (decision A7) and makes the change visible in `pnpm doctor`.
- **Only then are the events released to pruning.** That Account's stream stays held for the
  consumer until its scoped reconciliation completes (below). The events are never dropped without
  that replacement.
- **The only other way an owed event leaves without being handled is an operator's explicit skip**,
  which is audited.

**Reconciliation always completes before any newer event is consumed.**

1. In one fenced Core transaction, the dispatcher sets `state := reconciling` and captures
   `reconcileHead := pg_current_snapshot()`. From this moment the consumer receives **no events**.
2. Core calls the module's reconciler, with no principal and scope "all Accounts". The module walks
   the Account references it already holds and checks them in batches with the status lookup (§2):
   `active`, `deactivated`, or `absent`. It brings its own state into line in its own transactions,
   idempotently. If the reconciler fails, Core retries it with backoff and the consumer stays in
   `reconciling`. Nothing newer is delivered in the meantime.
3. Only when the reconciler resolves does one fenced Core transaction set `done := reconcileHead`,
   clear `target`, `windowKey`, and every deferred row of this consumer, and set
   `state := delivering`.
4. Delivery then continues with the events committed after `reconcileHead`. Because the head was
   captured **before** the reconciler read anything:
   - every change committed before it is reflected in the state the reconciler read;
   - every change after it arrives as an event;
   - nothing falls in between, and a change seen both ways is absorbed by idempotency.

A deferred stream marked *reconciliation required* (the ceiling above) reconciles the same way,
scoped to that one Account:

- Only that stream stays held until the reconciler resolves, and the deferred row is then deleted.
- That Account's later events are delivered in order afterwards.
- Because they arrive in order, the module converges on the Account's latest state even if the
  reconciler already saw a newer one.

| Situation | What happens |
| --- | --- |
| Process restart, crash, or module stopped and started again | Continues from the stored `done`, `target`, `windowKey`, and deferred rows. Nothing is lost. |
| Module disabled, then re-enabled within retention | Continues where it stopped, and receives what it missed in per-Account order. |
| Module upgraded, same subscription id | Continues where it stopped. |
| Module newly installed, or upgraded with a new subscription id | A new consumer **starts in `reconciling`** and follows steps 1–4 before its first event. |
| Consumer expired, or an operator requests it | Reconciles (steps 1–4) **before** any newer event. |

A module that subscribes to account events must provide a reconciliation hook. Registration fails for
a module whose manifest declares account events but whose `register` binds no reconciler, the same
way it fails for an undeclared route permission. Reconciliation never needs the missing events, and
never needs a copy of Core's data.

**Restoring the database onto a different PostgreSQL cluster.** The log stores PostgreSQL
transaction ids (`xid`) and snapshots, and those numbers belong to the cluster that issued them. A
logical restore (`pg_dump`/`pg_restore`) copies the numbers as plain data into a cluster that
numbers its own transactions independently. A fresh PostgreSQL 18 cluster starts near transaction
id 754, while a production cluster may be millions ahead.

What goes wrong, and only then:

- **New events could be skipped.** A new transaction gets a *low* id, say 760, and a consumer's
  restored `done` snapshot says everything below, say, 5 000 is already handled. The new event would
  be treated as delivered and never handled. That is silent loss.
- **Restored events could be delayed or reordered.** A restored event carries a *high* old id that
  the new cluster has not reached yet. It looks uncommitted until the new counter passes it, so it
  would surface late, out of order with its stream's newer events.

A restore that does **not** move ids backwards is safe as it stands: restoring into the same
cluster, a physical restore or point-in-time recovery (which carry the cluster's own transaction
history), or a cluster whose counter is already past every restored id. A consistent dump captures
the log, the checkpoints, and every module's tables at one instant, so they agree with each other.
Only the transaction-id arithmetic can break.

**Detection.** Two checks catch exactly the two harmful cases. Both are **impossible on the cluster
that wrote the checkpoints**, so neither can fire falsely:

- **A. At every append.** Core keeps `latestSnapshot`, the most recent snapshot the dispatcher
  recorded (any consumer's `target`, or a retention snapshot). It is written only by the dispatcher,
  never on the append path. The append function asks whether its own transaction id is visible in
  `latestSnapshot`.
  - On the original cluster that is impossible: a transaction visible in a snapshot had already
    finished when the snapshot was taken, so it cannot be appending now.
  - If it happens, the cluster changed. The append still succeeds, because an Account change must
    never fail for this. It also sets a durable *restore detected* marker in the same transaction.
  - This catches the skip case at the very event that would have been skipped. Any id visible in a
    consumer's `done` is also visible in the later `latestSnapshot`.
- **B. Before every window and every pruning run.** In the same snapshot that is about to become the
  `target`, the dispatcher checks two things:
  - that no stored event has `xid >= xmax(current snapshot)`;
  - that `xmax(latestSnapshot) <= xmax(current snapshot)`.

  On the original cluster every committed id is below the current `xmax`, and `xmax` never moves
  backwards. A violation therefore means the cluster changed. This catches the reorder case before
  any window could deliver out of order.

While the marker is set, or a check fails, the dispatcher and pruning **fail closed** for every
consumer: they deliver nothing and delete nothing. Appends continue normally.

**Recovery: re-baselining.** One fenced Core transaction, which locks every consumer row:

1. rewrites the `xid` of every event already committed in the log to `2`, PostgreSQL's frozen
   transaction id, which is visible in every snapshot. Restored events therefore read as "committed
   before now" and can never surface later. Events appended by transactions still in progress keep
   their real new ids and are delivered normally once they commit.
2. sets every consumer to `reconciling` and clears its `done`, `target`, `windowKey`, and deferred
   rows. Reconciliation (steps 1–4 above) then runs before any consumer receives a newer event.
   Deferred debts are covered, because reconciliation re-derives every Account's state.
3. clears the recorded retention snapshots and `prunedThrough`, sets
   `latestSnapshot := pg_current_snapshot()`, and clears the marker.
4. writes a security-audit record (decision A7) with the reason, and increments a re-baseline
   counter that `pnpm doctor` reports.

The rewritten events are pruned by age once new retention snapshots accumulate. Stream heads and
`streamVersion` hold no transaction ids, so they survive unchanged, and versions continue without
restarting.

**Who triggers it.**

- **Automatically**, when check A or B fires. The detection is definitive, and the remedy is always
  safe (it only costs a reconciliation), so waiting for a person would add an outage for no
  benefit.
- **By an operator**, with an explicit command (`pnpm events:rebaseline -- --reason restore`, name
  fixed in the implementation). It is always safe to run, including when it was not needed.
- **The supported restore procedure includes that command** (the backup and restore runbooks of
  Stages 2.5 and 3), so a restore is re-baselined deliberately rather than only through detection.

**Privacy and authorization of payloads.**

- Payloads carry **identifiers and change facts only**: never a name, an email address, a token, a
  credential, a Person identifier, or free text.
- Payload schemas are strict, and Core validates them when an event is appended. A producer cannot
  slip extra fields in.
- A module receives only the event types its manifest declares. Declaring account events is a
  platform service an administrator sees before activation (roadmap §3.5).
- The log itself lives in the shared database. Like every other table, it is readable by module code
  through the shared role. That is exactly why it holds no personal data, and the limitation is
  documented rather than hidden (`security.md`).
- After an Account is deleted, the log keeps its identifier until retention expires, in the same
  retained-identifier sense as authorization audit history (ADR 0019).

**Operator inspection.**

- `pnpm doctor` reports, and never shows a payload:
  - each consumer's state (`delivering`, `reconciling`, or `paused`) and an estimate of its lag;
  - the number of deferred streams, split into `retrying` and `parked`;
  - whether the consumer is expired;
  - the age of the oldest open transaction holding the scan range back.
- Operator commands, run explicitly and never over HTTP in the first slice, can:
  - list consumers and their deferred streams;
  - retry or skip a parked stream's head event;
  - request reconciliation.

  All of them sanitize their output.
- A permission-gated Settings → System view may present the same read model later. It is not part
  of the first slices.

**What this is not.**

- There are no topics, wildcards, or broker semantics.
- There is no cross-process transport outside PostgreSQL.
- Modules cannot publish events, and no module can subscribe to another module's events. Both would
  be later decisions. The shape allows them, using module-namespaced types and per-module streams,
  but nothing here builds them.
- There are no scheduled jobs.
- There is no external delivery: no webhooks, and no mobile push.

Each of those is a later decision that may reuse this log rather than replace it.

### 4. Account lifecycle events, version 1

All account events live in stream `account:<EkklesiaUserId>`, and every payload includes
`accountId`.

| Type | When | Extra payload |
| --- | --- | --- |
| `core.account.created` | An Account row is created, by any path: setup command, invitation acceptance, registration | — |
| `core.account.identity-changed` | The display name, the sign-in email, or its verification state changes | `changed`: one or more of `display-name`, `sign-in-email`, `email-verification`. **The new values are never included.** A module that needs one calls the corresponding authorized contract (§2). |
| `core.account.deactivated` / `core.account.reactivated` | The account status (ADR 0074; built in a later Stage 2 slice) changes | — |
| `core.account.deleted` | The Account row is deleted | — |

`deactivated` and `reactivated` are reserved now and emitted once account status exists. Nothing in
version 1 announces sign-in, sign-out, sessions, password changes, or authorization changes. Those
are security events, and they belong to the security audit (decision A7), not to a module feed.

### 5. What is atomic with an Account change, especially deletion

The rule: **an event exists if and only if its change committed.**

Every account event is appended **in the same database transaction as the change it describes**. A
committed change without its event is impossible, and so is an event for a change that rolled back.

Better Auth writes Account rows, and its `after` hooks run outside the transaction, so capture
happens **at the table**:

- A Core migration installs PostgreSQL triggers on Core's own Account tables. Today that is
  `ekklesia_core_user`; the account-status table will be covered when it is created.
- The triggers call **one** Core-owned SQL append function, which also advances the stream head
  (§3, *Ordering*). Any future application producer will use the same function, so there is exactly
  one way to append an event.
- Inserting an Account row emits `created`.
- Updating a row emits `identity-changed`, only when the name, the email, or the verification state
  actually changed. An update that touches only `updated_at` emits nothing.
- Deleting a row emits `deleted`.
- This holds for every write path: Better Auth, Core commands, and a direct SQL change by an
  operator. None of them can forget to emit.

Account **deletion** commits these together, in one transaction:

1. removal of the Account's own state: sessions, sign-in methods, preferences, and authorization it
   holds (ADR 0074);
2. nulling of Core references on records that outlive it (ADR 0074);
3. the `core.account.deleted` event;
4. the security-audit record of who deleted it and why, once decision A7 is built.

Deletion **does not wait for modules**, and modules are not part of that transaction. A module's
cleanup happens afterwards, when it handles `core.account.deleted` or reconciles. Its own rules
decide what that means: unlinking, keeping history, or reassigning. A module that is down cannot
block or fail a deletion. ADR 0074's rule holds: deletion never cascades into module data or shared
content. There are no cross-owner foreign keys for it to cascade through, and the event only
**informs**.

No Account deletion or deactivation flow ships before this log and its delivery exist (ADR 0074).

### 6. Registration: modules add post-registration steps, and never block Account creation

The contract has three parts.

**Core creates the Account first, and never waits for a module.** Registration is email-first: the
person proves the address, then completes the Account with their own credentials (roadmap §6; the
details belong to decision A6). Core commits the Account without asking any module for permission.
An installation whose People module is missing, stopped, or failing still creates Accounts.

**Modules contribute post-registration steps.**

- A module may declare, during `register`, one or more steps (normally an interactive screen in its
  own UI) for a newly created Account to complete after signing in. People's Stage 4 flow, which
  claims or creates a Person and links it, is the motivating step.
- Core keeps a small per-Account record of each step: `pending`, `completed`, or `dismissed`. This
  is Core-owned onboarding state about the Account, not Person data.
- A module marks its own step `completed` through the contract. Core never interprets what the step
  did.

**Rules that make several participating modules safe:**

- Each step is namespaced by its module and cannot complete, reorder, or hide another module's step.
- Order is deterministic: dependency order between the modules (ADR 0006), then module id, then the
  step's declared order.
- **No step is ever mandatory for the Core Account or the platform.** Account creation, sign-in,
  Core's own pages, and every *other* module work whether or not any step is complete.
- **A module may require its own step before exposing its own functionality.** For example, People
  may decline to show its directory until the person has confirmed or created their Person. The
  module enforces that requirement itself, in its own routes and UI, from the step's state for the
  requesting Account, which the contract lets it read. Core never enforces one module's requirement
  anywhere outside that module.
- A missing or failing module's step simply stays pending. If that module's own features are
  unavailable meanwhile, that is the module's own choice.
- Steps are presented only while their module is running. A pending step for a module that is
  unavailable stays pending and is offered again later.
- A step learns about the new Account through the step itself (it receives the Account identifier
  when the person opens it), **or** through `core.account.created`. It never learns about it through
  a synchronous call inside Account creation.

The exact screens and the People flow belong to decision A6 and Stage 4. This ADR fixes only that
participation comes after creation, cannot veto it, and cannot collide.

### 7. Compatibility, versioning, and SDK exposure

**Every addition is optional.**

- The new contracts are optional registrars on `ModuleRegistrationContext`: event subscriptions,
  their reconciler, and post-registration steps.
- They are also optional services on the runtime and handler contexts: display names on handler
  contexts only, and account status.
- The runtime definition's own keys are unchanged.
- A module that uses none of this, which today is every module including Signage, is unaffected
  and needs no new release.

**Use is declared in the manifest. Manifest version 10 is required only to use these contracts.**

- A new **manifest version 10** adds an inert declaration of what a module uses: display names,
  account event types (and so a reconciler), and post-registration steps. This is what an
  administrator is shown before activation (roadmap §3.5), and what the registrars and the resolver
  check. A registrar call that names an undeclared type fails registration, exactly as an
  undeclared route permission does today.
- **Version 10 changes nothing else.** Its new declarations are optional and default to empty, so a
  version 10 manifest that declares none of them means exactly what the same version 9 manifest
  means.
- **The general rule:** a new manifest version is needed only when a contract adds something the
  manifest must declare. An additive runtime service that needs no declaration arrives without a
  manifest change, gated by `compatibility.platform` alone.
- **Versions 8 and 9 stay accepted, unchanged and indefinitely.** The manifest schema is selected by
  `manifestVersion`, so Core validates each version by its own rules. Dropping an old version is a
  separate, breaking decision, made only on a platform version boundary and with notice.
- **Signage stays on version 9.** It uses none of these contracts, so this decision requires no
  Signage change, release, or new compatibility range. *(Separately from this ADR: Signage's
  current `compatibility.platform` of `^0.2.8` does not admit a Core 0.3.0 under semver's caret rule
  for 0.x versions, so the 0.3.0 foundation release has to account for it either way.)*
- A Core older than version 10 rejects a version 10 manifest outright, and also by
  `compatibility.platform`. A module that uses these contracts therefore never half-loads on a Core
  without them.

**Core version requirements.**

- A module that uses these contracts states the first platform release that provides them in
  `compatibility.platform`. Discovery already rejects a module whose range the running Core does not
  satisfy, so it can never start on a Core that lacks them.
- A Core release containing these contracts does not remove or change any existing contract.

**Event versions.**

- Each event type carries an integer schema `version`. Adding an optional payload field does not
  change it.
- A breaking change introduces version `n + 1`. Core then emits **both** versions for a deprecation
  window, and the manifest declares which version a module consumes.
- Removing an old version is a breaking platform change, made only on a platform version boundary.

**Where the types live.**

- The types and validators live in `@ekklesia/contracts` and are re-exported by
  `@ekklesia/module-sdk`.
- None of this is exposed to `@ekklesia/module-ui-sdk`. Module UI asks its own module's API, which
  resolves names for the viewing principal.

**Standalone hosts.** Nothing names a table, SQL, Better Auth, or Ekklesia-only concept. A future
standalone host satisfies the same contracts from its own identity system: a source of account
events, a status lookup, and a name lookup. A module still cannot ask which host it runs in.

## Alternatives

- **Fire-and-forget in-process callbacks.** Rejected by the maintainers' direction. A crash, restart,
  or stopped module loses events silently, which is the failure this decision exists to prevent.
- **Better Auth `after` hooks writing the outbox.** Rejected. In the pinned release those hooks run
  after commit, so a crash in between loses the event. They also miss Account changes made outside
  Better Auth.
- **Better Auth `before` hooks inside its transaction.** Rejected as the capture point. They are
  atomic only on paths where Better Auth opens a transaction, they depend on internal behaviour that
  may change between releases, and they miss direct changes.
- **Application code emitting events for every Account change.** Rejected as the only mechanism. Core
  does not own most Account writes (Better Auth does), and every new write path would be one more
  place to forget. Table triggers make "change committed ⇔ event exists" structural.
- **Fan-out at write time (one delivery row per subscriber).** Rejected. It must know every
  subscriber when the event is written, so a newly installed module, or one whose subscription
  changed, still needs reconciliation. Every event would also cost a write per module. Per-consumer
  cursors over one log give the same guarantees with one write.
- **Holding events until every consumer has acknowledged them.** Rejected. A disabled or removed
  module would make the log grow without limit. Time-based retention, plus reconciliation for an
  expired consumer, is bounded and still correct.
- **A position (sequence) cursor, read only below the oldest open transaction.** Rejected. As §3
  shows, a transaction with an older id can commit a higher position while a younger transaction
  still holds a lower one, so the cursor passes an event that has not committed yet.
- **A cursor ordered by transaction id.** Rejected. It does not miss events, but it breaks
  per-stream order: a transaction can take its id early and then wait on a stream behind a younger
  one.
- **A global append lock held until commit**, so that positions follow commit order. Rejected. It
  serializes every event-producing transaction in the installation, and one slow transaction stalls
  all producers. Snapshot windows give the same guarantee without that lock.
- **A delivery row per event per consumer**, to track failures. Rejected. A deferred-stream row per
  *failing* stream, with a version range, carries the same information.
- **Skipping a poison event automatically (a dead-letter queue).** Rejected. It would break
  per-Account order for that consumer. Parking only that stream for only that consumer keeps order
  and keeps every other Account flowing, and an operator decides.
- **An external broker (Redis Streams, NATS, RabbitMQ, Kafka) or MQTT.** Rejected for now. It adds a
  required service to every installation, and it cannot commit atomically with the Account change
  without an outbox anyway. If one is ever wanted, a relay that reads this log can feed it.
- **Putting display names or email on the principal, or in event payloads.** Rejected. Every handler
  and every module would receive personal data without any permission being checked, and payloads
  would copy that data into a log that deletion cannot reach.
- **A synchronous registration hook that could veto or delay Account creation.** Rejected. An
  optional module being unavailable must never stop someone joining, and two modules' vetoes could
  conflict. Steps after creation have neither problem.
- **Reusing realtime (ADR 0032) for lifecycle events.** Rejected. Realtime is latest-state, browser
  oriented, and not durable, by design.

## Consequences

- Modules get one stable, host-neutral way to refer to Accounts, show names to authorized viewers,
  reconcile stale references, react durably to Account changes, and join onboarding. None of it
  imports Core or touches Core tables.
- Core gains its first durable background mechanism: an event log, consumer cursors, and a
  dispatcher in the API process. These are new operational surfaces, and `pnpm doctor` and operator
  commands must cover them from the first slice.
- **PostgreSQL gains a stated feature floor (13) and a stated support policy** (tested majors that
  upstream still supports, today 18). The two are deliberately distinct, and the floor is not a
  support promise.
- **Logical restores onto another cluster are detected and re-baselined.** Every consumer reconciles
  after such a restore. Restore runbooks (Stages 2.5 and 3) must include the re-baseline command.
- **A parked Account's owed events are retained until they are handled, skipped by an operator, or
  converted to a recorded reconciliation at the ceiling.** A long-parked stream therefore holds a
  small number of events beyond the normal retention window.
- **A long-running transaction costs scan work, not delivery time.** Snapshot windows keep
  delivering other transactions' events, but an old open transaction keeps each window's index scan
  starting further back. `pnpm doctor` reports its age.
- **Stream heads are permanent.** There is one small row per stream (per Account) for the life of
  the installation, so that versions never restart.
- **Delivery state is small by construction.** There is one row per consumer, plus one per *failing*
  stream per consumer. There is never a row per event per module.
- Core migrations gain their first **database triggers**. They are created through the existing
  single migration system (ADR 0008/0009) and are covered by the integration suite, not hidden in
  application code.
- Account deletion and deactivation flows are unblocked once the log and its delivery exist.
  Without them, ADR 0074 forbids those flows.
- Manifest version 10 and a new platform release line are needed before any module can use the
  contracts. Signage and every existing manifest keep working unchanged.

## Implementation slices (each its own pull request, none started)

1. **Contracts.** Types, validators, manifest v10, and the registrar and service interfaces in
   `@ekklesia/contracts` and `@ekklesia/module-sdk`. No runtime behaviour, a package-train release,
   and compatibility tests showing v8/v9 manifests are unchanged.
2. **Event log.** A Core migration for:
   - the log table, with its `xid8` column and the unique (`stream`, `streamVersion`) constraint;
   - the stream heads;
   - the consumer and deferred-stream tables;
   - the installation-wide delivery state (`latestSnapshot`, the *restore detected* marker, and the
     re-baseline counter);
   - the append function, including restore check A, and the account triggers.

   Integration tests prove that an event exists if and only if its change committed, for Better
   Auth sign-up, a Core command, a direct SQL change, and deletion. They also prove that a rolled-back
   append leaves no gap in `streamVersion`.
3. **Dispatcher.** Snapshot windows, transactional delivery through ABI v1, fenced acknowledgement,
   advisory-lock claiming, deferred streams with retry and parking, the consumer-wide pause, retention
   pruning, expiry, reconciliation, the `pnpm doctor` check, and operator commands.

   **This slice may not merge without these concurrency tests**, each against real PostgreSQL and
   each controlling commit order explicitly (for example, two connections stepped by the test, not
   timing):
   - **Out-of-order commit by position.** T1 appends (lower position) and stays open; T2 appends
     (higher position) and commits. The dispatcher completes a window. Then T1 commits. T1's event
     is delivered exactly once, in the next window, and nothing is missed.
   - **Out-of-order commit by transaction id.** T2 takes its transaction id first (an earlier
     unrelated write) but appends after T1, at a higher position. T1 stays open while T2 commits and
     a window completes. Then T1 commits. Nothing is missed.
   - **Same-stream contention.** Two transactions append to one stream. The second blocks until the
     first commits, takes the next `streamVersion`, and delivery follows version order. This
     includes the case where the waiting transaction holds the *smaller* transaction id.
   - **A rolled-back append** leaves no version gap and no delivery.
   - **The deferral example in §3.** 100 (A) fails, 101 (B) succeeds, 102 (A) is deferred. After the
     window, A's deferred row covers 7–8; the replay delivers 7 then 8 and removes the row. B is never
     delayed.
   - **Crash mid-window.** Delivery resumes from `windowKey` in the same window, with no loss and
     only at-least-once repetition of the in-flight event.
   - **Two dispatcher processes.** Only one claims a consumer. A stale holder whose generation has
     moved on cannot commit an acknowledgement, and its handler's effects roll back.
   - **A long-running open transaction** does not delay other transactions' events.
   - **Expiry.** An expired consumer completes reconciliation before receiving any newer event.
     Events committed while it reconciles are delivered afterwards.
   - **The consumer-wide pause** trips on consecutive failures across different streams and does
     not create a deferred row per stream.
   - **Logical restore onto a fresh cluster.** `pg_dump` a database with active consumers, a deferred
     stream, and events not yet delivered, then restore it into a **new** PostgreSQL container.
     - A new Account change there sets the marker (check A).
     - Delivery and pruning fail closed until re-baseline.
     - After re-baseline every consumer reconciles before its next event, no restored event is
       delivered, and no post-restore event is lost.
     - A restored event whose old id is ahead of the new cluster's counter trips check B before any
       window.
   - **No false positive.** A same-cluster dump and restore, a physical copy of the data directory,
     and normal operation across restarts never set the marker.
   - **Retention keeps owed events.** Pruning past the retention window leaves a parked stream's
     owed events in place. Crossing the ceiling converts the stream to *reconciliation required*,
     audited, and releases the events only after that conversion.
   - **Version floor.** Startup against a server reporting a version below 13 refuses to start the
     dispatcher, with a sanitized error. This can be simulated at the version-check seam, because no
     unsupported server is ever run in CI.
4. **Account information.** The status lookup, and display-name resolution with
   `core.accounts.display-names.read`. That permission's grant path depends on decision A3.
5. **Post-registration steps.** Delivered with or after decision A6 (enrollment).

The template module (`templates/module`) gains a worked example in slices 3 and 4, so that every
contract is proven by a real consumer before any first-party module depends on it.
