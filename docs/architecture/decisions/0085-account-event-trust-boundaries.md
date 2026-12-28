# 0085: Account events come only from Core's Account-table triggers, bulk deletion is refused, and delivery state changes only through bounded Core transitions

- Status: Accepted
- Date: 2026-11-13
- Amended by [0153](0153-a-database-user-for-each-module.md) §4 (2026-12-28): a module's own database user calls only
  forms of the acknowledgements and the reconciliation fence that accept that module's own consumers.
- Tracking: issue #206 (security audit, checkpoint 2, items 1–5). #206 also tracks the residual risk
  this ADR does not remove: SQL running as the shared runtime role can drive another consumer's
  delivery transitions (§4.4, §4.6). Track M1 is its remedy.
- Amends [0075](0075-account-contracts-for-modules.md), before its tasks 10 and 11 are built:
  - §3, *Ordering*, and §5: who may append, and how (§2 below);
  - §5's "every write path": the changes row triggers do not see (§3 below);
  - §3, *Consumers and their persisted state*: how delivery state changes, and what that does and does
    not protect (§4 below);
  - §3, *Pruning never silently drops an event a deferred stream still owes*: the statement that an
    operator's audited skip is the only other way an owed event leaves unhandled is scoped to
    supported interfaces (§4.5);
  - §3, *The main pass* and *The replay pass*: bounds on a failing consumer (§5 below);
  - §3, *What a module must do*, and §2's slice order: handlers act on the Account's current status
    (§6 below);
  - the test lists of 0075's slices 2 and 3 (*Acceptance criteria* below).
- Builds on:
  - [0084](0084-database-roles-migration-authority-and-module-trust.md): the owner and runtime roles,
    the privilege manifest, and Doctor's exact check. Phases P1a and P1b are merged, so every rule
    below is enforced by real PostgreSQL privileges in development, CI, and the reference deployment.
  - [0080](0080-security-audit.md): the protection integrity check (#189), and audit records for
    operator actions.
  - The shared snapshot reader (Stage 2 implementation plan, task 7;
    [snapshot-reader.md](../../development/snapshot-reader.md)).
- Leaves unchanged:
  - from 0075: snapshot windows and their membership, per-stream ordering, generation fencing, restore
    checks A and B and the re-baseline, retention and expiry, payload privacy, event types and
    versions, manifest 10's declarations, and the rule that deletion never waits for a module;
  - [0050](0050-module-database-abi-v1.md)'s statement that the Module Database ABI is not a security
    boundary.
- Implementation: **§2 and §3 built by task 10** (the event log's storage,
  [event-log.md](../../development/event-log.md)); **§4 to §6 built by task 11** (the dispatcher,
  [event-delivery.md](../../development/event-delivery.md)).

> **Update — see [ADR 0088](0088-account-status-and-account-information.md).** The
> account-status table joins §2's Account tables with its own definer capture function, and §3's
> `TRUNCATE` and identifier refusals (task 15).

## Context

The security audit's second checkpoint (#206) found the delivery design sound, with no way for a
committed event to be skipped or reordered within a stream. It also found five requirements that ADR
0075 does not state:

1. **Appending.** "Modules cannot publish events" was a statement, not a property. A callable append
   function is callable by every module's SQL, so a module could forge `core.account.deleted` for
   someone else's Account, and every subscriber would clean up.
2. **Cursors.** "Modules never touch" delivery state was also a statement. The acknowledgement runs in
   the module's own transaction, as the same role, so a module could move another consumer's cursor
   or fence its dispatcher out.
3. **Changes the triggers do not see.** Row triggers do not fire for `TRUNCATE`. Task 9's capture
   showed the gap: `TRUNCATE ekklesia_core_user CASCADE` deleted Accounts and recorded nothing (#190).
4. **Events are hints.** Handlers that delete on an event should confirm the current state first.
5. **Bounds.** A handler that fails for some Accounts and not others never trips the consumer-wide
   pause. It creates a deferred row, and retains owed events, for every failing Account.

What has changed since 0075 was accepted: ADR 0084 is accepted, and P1a and P1b are merged. Core's
API, its integration tests, the deploy smoke, and the 0.2.8 upgrade test all run as a runtime role
that owns nothing and holds exactly the privileges in Core's manifest. Each PostgreSQL behaviour this
ADR relies on was checked on PostgreSQL 18.4, with an owner role and a runtime login role set up as
ADR 0084 sets them up:

| Probe, run as | Result |
| --- | --- |
| Runtime: `INSERT` into the event log, or `UPDATE` of a stream head | Refused, `42501` |
| Runtime: call the capture trigger function directly | Refused, `42501` (no `EXECUTE`) |
| Owner: call it directly | Refused: "trigger functions can only be called as triggers" |
| Runtime: insert an Account row (the path Better Auth uses), with the `SECURITY DEFINER` capture trigger | Event appended. PostgreSQL does not check `EXECUTE` when a trigger fires. |
| Runtime: `CREATE TRIGGER` on a module table using the capture function | Refused, `42501` |
| Owner: create that trigger, then the runtime role inserts into the module table | The insert fails: the function's `TG_RELID` check refuses |
| Runtime: `TRUNCATE ekklesia_core_user CASCADE` | Refused, `42501` (no `TRUNCATE` privilege) |
| Owner: `TRUNCATE` the user table with `CASCADE`, or a referencing status table alone | Refused by `BEFORE TRUNCATE` triggers |
| Owner: the user table's own refusal disabled, then `TRUNCATE … CASCADE` | Still refused, by the cascaded status table's trigger. PostgreSQL fires `BEFORE TRUNCATE` triggers on every table a `TRUNCATE` reaches. |
| Runtime: `SET session_replication_role = replica` | Refused, `42501` |
| Runtime: `UPDATE` an Account's `id` | Refused by a `BEFORE UPDATE OF id` trigger |
| Runtime: `COPY … FROM STDIN` and `MERGE` into the user table | Events appended: both fire row triggers |
| Runtime: `DELETE` an Account row directly | **Allowed**, with a genuine `deleted` event (the shared-role limit, §1) |
| Runtime: `UPDATE` another consumer's cursor row | Refused, `42501` |
| Runtime: call a `SECURITY DEFINER` acknowledgement function, naming another consumer and its readable generation | **Allowed** (the shared-role limit, §4) |
| Runtime: `pg_try_advisory_lock` on another consumer's claim key | **Allowed**: an advisory lock proves nothing about the caller |
| Runtime: `set_config('role', '<owner>', true)` | Refused, `42501` |

## Decision

### 1. Which threat each guarantee covers

Every guarantee below is stated against one of these, and none is claimed against a later row:

| Threat | Examples | What this ADR does |
| --- | --- | --- |
| **T1. Accidental SQL** | A bug in Core or in a module, a mistaken operator statement | **Prevents** direct writes to the log and delivery state, and `TRUNCATE` and identifier changes on Account tables |
| **T2. SQL through the shared runtime role that names Core objects** | A module's executor used outside ADR 0050's conformance rules, or an SQL injection in a module | **Prevents** forged events and direct state writes. **Does not prevent** real Account changes (§2.7), or calls to Core's delivery functions naming another consumer (§4.4). Those calls include acknowledging that consumer's events without running its handler, which in effect skips them with no audit record. Track M1 removes these. |
| **T3. Malicious module code in the API process** | Reads the environment, opens its own connections, patches Core | **Nothing.** Modules are trusted code (ADR 0084 §3). Only track M2 changes this. |
| **T4. The owner credential** | A module migration (trusted SQL, ADR 0084 §4), an operator with `migrations` | Refusal triggers stop mistakes. A deliberate change to Core's triggers is noticed by the protection check (§2.6), and refused for module migrations only once P3 lands. |
| **T5. The superuser and the host** | Break-glass, restore | Outside every boundary (ADR 0084, W11). The re-baseline and reconciliation (0075 §3) cover restores. |

**Supported interfaces** means the module SDK's contexts and services, used as ADR 0050's conformance
rules allow. Through them no module can reach the event log, a consumer, a cursor, a generation, a
claim, or a snapshot. The reader stays Core-internal and unexported (task 7 tests this), and no handler,
runtime, or registration context carries any of them. That is the guarantee for supported interfaces.
T2 is what remains when SQL ignores the conformance rules.

### 2. Appending: only Core's Account-table triggers (task 10)

This replaces 0075 §3's "every append goes through one Core SQL function" and §5's "any future
application producer will use the same function".

1. **Only capture triggers append.** Each capture function:
   - returns `trigger`, so PostgreSQL refuses a direct call;
   - is `SECURITY DEFINER`, owned by the owner role, with `search_path = pg_catalog, public, pg_temp`;
   - has `EXECUTE` revoked from `PUBLIC` and never granted to the runtime role, which needs none
     because PostgreSQL does not check `EXECUTE` when a trigger fires.
2. **Each capture function checks where it fired.** It refuses, failing the statement, unless:
   - `TG_RELID` is one of its fixed Core Account tables;
   - `TG_NAME` is the expected trigger;
   - it is an `AFTER` row trigger for an expected operation.

   Today the only Account table is `ekklesia_core_user`. Task 15's account-status table joins the
   list when it is created. A trigger that fires the function anywhere else fails. Only the owner can
   create one, because creating a trigger needs the table's `TRIGGER` privilege and the function's
   `EXECUTE`.
3. **The payload comes from the row change, never from a caller.** The function builds the type and
   payload from `OLD` and `NEW` and validates them against the strict schema. Restore check A is
   embedded as 0075 requires.
4. **No other producer.** A helper the capture functions share, if any, gets no `EXECUTE` for the
   runtime role. There is no application producer. An event that does not come from a change to a Core
   table needs its own decision.
5. **The runtime role's privileges.**
   - It holds `SELECT` on the log and the stream heads, so the log stays readable, as 0075's privacy
     rules assume.
   - It holds no `INSERT`, `UPDATE`, `DELETE`, or `TRUNCATE` on the log, the stream heads, the consumer
     and deferred-stream tables, or the installation delivery state. Writes the dispatcher needs go
     through §4's functions, including retention pruning and the re-baseline's rewrite.
   - The manifest records every event-log table, function, and trigger. Doctor's exact privilege check
     covers them.
6. **The triggers are protected like the audit's.**
   - Capture and refusal triggers are `ENABLE ALWAYS`.
   - They are listed in the manifest's trigger list and covered by the protection integrity check,
     against constants shipped in the release (#189). The audit's check already fails on any trigger
     it does not expect on `ekklesia_core_user`, so task 10 extends its constants in the same pull
     request.
   - A missing, disabled, or altered event trigger or function fails Doctor.
   - Changes made while capture was off produced no events. After repair, the operator requests
     reconciliation for every consumer, and the runbook says so. Nothing infers which Accounts were
     missed.
7. **What an event proves.** It proves that a change to a Core Account table committed. It does
   **not** prove that Core's Account services authorized that change:
   - The runtime role holds `INSERT`, `UPDATE`, and `DELETE` on `ekklesia_core_user`, because Better
     Auth writes through it.
   - SQL running as that role, a module's included (T2), can therefore make a real Account change. The
     trigger records it truthfully, and task 9's capture records it in the security audit.
   - Consumers must never treat an event as evidence that a change was authorized.
   - Track M1 removes this for T2: module executors get a role with no privilege on Core's tables.

### 3. Changes the row triggers do not see (task 10)

This amends 0075 §5's "This holds for every write path".

1. **`TRUNCATE` of an Account table is refused.**
   - Every Account table has a `BEFORE TRUNCATE … FOR EACH STATEMENT` trigger that raises, and is
     `ENABLE ALWAYS`. PostgreSQL fires it for a direct `TRUNCATE`, a `TRUNCATE` listing several
     tables, and a table reached through `CASCADE`.
   - The runtime role never holds `TRUNCATE`, because Core's privilege manifest has no such privilege
     to grant. It is refused `42501` before any trigger.
   - The owner, and so any migration, is refused by the trigger.
   - A superuser is refused unless they disable the trigger first (T5).
   - Refusal was chosen over marking every consumer for reconciliation (*Alternatives*). A row-level
     event cannot be written for `TRUNCATE`, because PostgreSQL exposes no rows to its triggers.
2. **Changing an Account's identifier is refused.** A `BEFORE UPDATE OF id` row trigger raises when
   the value changes. Without it, a change would end one Account and begin another with neither
   `deleted` nor `created`, against 0075 §1's rule that identifiers are never reused. Better Auth never
   changes one.
3. **The event-log tables refuse `TRUNCATE` too.** That covers the log, the stream heads, the consumer
   and deferred-stream tables, and the delivery state. Otherwise, truncating stream heads would make
   every Account change fail on the unique (`stream`, `streamVersion`) constraint, and truncating
   deferred rows would silently drop owed events.
4. **Bulk paths that fire row triggers stay supported**, one event per row:
   - multi-row `INSERT`, `UPDATE`, and `DELETE`;
   - `COPY … FROM`;
   - `MERGE`;
   - `INSERT … ON CONFLICT`.

   The supported way to remove many Accounts is row-level deletion through Core's deletion flow
   (task 48). Clearing a development database means recreating it.
5. **Outside the guarantee, stated:**
   - Disabling or dropping Core's triggers needs ownership (T4) or superuser (T5). The protection check
     notices it, and P3's Core-object guard refuses it in module migrations.
   - `session_replication_role` can be set only by a superuser, and `ENABLE ALWAYS` triggers fire
     regardless.
   - A restore with triggers disabled is covered by 0075's restore detection, re-baseline, and
     reconciliation.
6. **0075 §5's rule now reads:** an event exists if and only if its change committed, for every change
   to an Account table that does not first disable Core's triggers. Statements that would bypass row
   triggers are refused rather than missed.

### 4. Delivery state: Core-owned transitions, not authentication (task 11)

This amends 0075 §3's "Core keeps all delivery state in Core tables, and modules never touch it".

1. **The runtime role cannot write delivery state directly.** It holds `SELECT` only on the consumer,
   deferred-stream, and delivery-state tables.
2. **Every change goes through a fixed set of Core-owned functions.** Each is `SECURITY DEFINER`,
   with the fixed `search_path` and no `PUBLIC` `EXECUTE`, and each performs one transition of 0075's
   state machine:
   - claim;
   - begin a window, and complete it;
   - acknowledge;
   - defer, extend a deferral, and step a replay;
   - record a failure, and park;
   - pause and resume;
   - begin and finish a reconciliation, and mark a stream *reconciliation required*;
   - prune;
   - re-baseline;
   - the operator's retry and skip.

   Each function:
   - is **fenced** by the claimer's generation, as task 7's reader fences today;
   - **never accepts a snapshot.** `target`, `done`, `reconcileHead`, `latestSnapshot`, and
     `prunedThrough` are set inside the function from `pg_current_snapshot()` or from stored values;
   - **acknowledges exactly one event:** the next event of the current window after the stored
     `windowKey`. A single call cannot skip ahead. This is a correctness property: it stops a bug from
     jumping past events. It does not bound what repeated calls can do (§4.4);
   - **derives a deferral's versions from the log**, never from the caller;
   - **completes a window only when nothing is left in it**, as task 7's `completeWindow` checks;
   - **records errors as codes from a fixed set**, never as text;
   - **for an operator skip, writes its security-audit record in the same transaction** (0075 §3,
     ADR 0080).
3. **Task 7's reader and its guarantees are preserved.**
   - Window membership, order, keyset resumption, fencing, check B, and the feature floor are
     unchanged, and the reader's reads are unchanged.
   - For the event consumer's cursor, the reader's writes run inside these functions, with the reader's
     own predicates.
   - Task 7's integration tests run against that function-backed cursor as well as the fixture cursor.
     There is still exactly one reader. The audit sealer's cursor is unchanged, and ADR 0084's P2 and
     P4 own it.
4. **Stated limit: the functions are not authentication.** They enforce valid transitions of 0075's
   state machine. They do **not** check who the caller is, or which consumer the caller acts for.
   - **Who can call them.** Any SQL running as the runtime role can call them and name any consumer.
     That includes Core's dispatcher, a module's statements through its executor, and an injection
     in those statements (T2).
   - **Why nothing distinguishes the caller.** A consumer's generation is readable, and anyone can
     take its advisory lock.

   Such SQL can therefore do to another consumer what the dispatcher is allowed to do:
   - claim it while no dispatcher holds it, fencing the real one out;
   - **acknowledge its events without running its handler.** Each call acknowledges one event, and
     repeated calls reach every event. The result is the same as skipping them, but no skip record is
     written. The consumer's obligations are silently left undone, including the Account cleanup a
     `deleted` handler would have performed. Neither Core nor Doctor nor the audit can tell these
     acknowledgements from the dispatcher's;
   - defer, pause, or reconcile it;
   - skip a parked event, which writes a record but is not proof of who asked (§4.6).

   It cannot:
   - write a cursor or deferred row directly;
   - set a snapshot of its choosing, rewind a cursor, or move more than one event in one call;
   - delete events or owed ranges outside these transitions;
   - forge an event.

   The per-call limits are correctness properties, not security bounds against T2.

   So this is a correctness boundary that also blocks every direct write.
   - **An acknowledgement is not evidence that a handler ran.** No document, check, Doctor state, or
     audit record may treat it as evidence.
   - **No document, check, or interface may say that cursor ownership is enforced between modules.**

   That changes only with:
   - **Track M1** (per-module database roles), against T2. Each module's executor logs in as its own
     role. That role's only delivery function is an acknowledgement that takes the consumer from
     `session_user`, never from an argument.
   - **Track M2** (module host isolation). It is required, in addition to M1, against T3: malicious
     in-process module code.

   Neither track is part of this ADR. #206 tracks this residual risk until M1 resolves it.
5. **What task 11 guarantees, and against which threat.** Task 11's delivery guarantees are stated
   for the trusted-module model (ADR 0084 §3) and for modules that use only supported interfaces
   (§1):

   | Guarantee | Supported interfaces and T1 | T2 | T3 |
   | --- | --- | --- | --- |
   | No direct write to delivery state, no rewind, no snapshot chosen by the caller | Yes | Yes | No |
   | Each event delivered, at least once, in order within its stream | Yes | No: another consumer's events can be acknowledged without its handler | No |
   | An event leaves a consumer's obligations unhandled only by a recorded reconciliation or an audited operator skip | Yes | No: as the previous row | No |
   | A consumer is claimed and fenced only by its own dispatcher | Yes | No: any caller can claim an unheld consumer | No |
   | Bounds on deferred state (§5) | Yes | Not claimed: a caller can invoke the defer transitions directly, and whether they enforce the limits themselves is left to task 11 | No |

   This scopes 0075 §3's "the only other way an owed event leaves without being handled is an
   operator's explicit skip, which is audited". That statement holds for supported interfaces and T1,
   and not against T2.
6. **What an operator skip's audit record establishes.**
   - **What it does establish.**
     - The skip transition writes its `events.stream.skip` record (ADR 0080) itself, in the same
       transaction as the skip.
     - So every skip made through the transition has a record, whoever called it, and no skip through
       it can commit without one.
     - The record establishes that this consumer's stream skipped this event version, through Core's
       transition, at this time.
   - **What it does not establish.** It does not show that an authorized operator initiated the skip.
     - The supported command connects with the runtime credential, as Doctor and every operator
       command do (ADR 0084 §1, §6).
     - So the database sees the same role whether the command or a module's SQL calls the skip.
     - The record's `actor`, `authority`, `operatorLabel`, and `correlationId` come from the caller.
       The command fills them as ADR 0080 requires. SQL running as the runtime role can supply the
       same values.
   - **What the supported command establishes.**
     - The command runs on the host, explicitly, and never over HTTP (0075 §3, *Operator
       inspection*).
     - Using it shows only that someone had shell access to the host and its runtime credential.
     - It records the operator label and the operating-system user name, and neither is verified
       (ADR 0080 §2).
     - Stage 2 has no authenticated operator identity for host commands, and this ADR adds none.
   - **What direct runtime-role SQL can still do.**
     - It can make a skip with any claimed actor and label. The skip is recorded, but attributed to
       whoever the caller named.
     - It can also leave events unhandled with no record at all, by acknowledging them (§4.4).
   - **Effect on ADR 0080.** None of its requirements changes, and this does not contradict it.
     - The skip record is a service record, written by Core's code with the context the command
       supplies, as 0080's "ADR 0075's operator actions write audit records through the service path"
       requires.
     - 0080 already states the limits this inherits:
       - operator labels are not verified (§2);
       - attribution is a cooperation signal, not a security control (§5);
       - code that ignores the API can insert records with any actor (§11).

### 5. Bounds on a failing consumer (task 11)

This amends 0075 §3's deferral, pause, and retry rules. The defaults are named constants. An
operator may change them within the ranges the implementation states, and the tests use an injected
clock.

| Bound | Default | When it is reached |
| --- | --- | --- |
| Retry backoff, for deferred streams, pauses, and a failing reconciler | 30 s, doubling, at most 1 h, ±20 % jitter | — |
| Retry budget of a deferred stream | 12 attempts or 24 h, whichever comes first | The stream is `parked` until an operator acts (as 0075) |
| **Deferred streams per consumer**, in any state | **100** | The consumer is **paused** with the reason `deferred-limit`. The event that would have been deferred is neither deferred nor acknowledged. |
| **Versions owed by one deferred stream** | **100** | The stream becomes *reconciliation required*, audited, exactly as at 0075's time ceiling |
| Time ceiling on an owed stream | The retention window again (as 0075) | As 0075 |
| Consecutive failures across different streams | 5 | The consumer is paused with the reason `failing` (0075's pause) |
| Consumers delivering at once in one process | 4 | The rest wait their turn. Each claim holds a dedicated connection, so this bounds connections. |
| Handler deadline | ADR 0020's | The handler fails |

Rules:

- **A bound never drops or acknowledges an event.**
  - A `deferred-limit` pause leaves `windowKey` on the event.
  - Replay passes continue while the consumer is paused.
  - The main pass resumes at the same event once the consumer is below the limit.
- **An event still leaves a consumer's obligations unhandled in only two ways,** as in 0075, through
  Core's dispatcher and supported interfaces (§4.5):
  - a reconciliation, full or scoped, which is recorded;
  - an operator's skip, which is audited.

  The version bound is a scoped reconciliation, and its events are released to pruning only after the
  conversion commits. What T2 SQL can still do is stated in §4.4.
- **The bounds limit deferred state, not a consumer's backlog.**
  - **What is limited:**
    - the deferred rows, including those awaiting a scoped reconciliation, which count toward the 100;
    - the owed versions each row holds past ordinary pruning.

    Owed events retained for a consumer's deferred streams are therefore at most 100 × 100.
  - **What is not limited:** how many events a consumer has still to process.
    - A paused or slow consumer falls further behind for as long as Account changes continue.
    - Those events are the log's ordinary events. They are not held for the consumer, and are pruned
      at the retention window like any other (0075 §3).
    - Once the consumer is past that window it is `expired`. It reconciles, and the reconciliation is
      recorded in its state and shown by Doctor, before it receives anything newer.
    - Its owed events stay until they are handled, reconciled, or skipped.
  - **Pausing discards nothing.** Outstanding deferred rows, owed events, and the main pass's position
    are all kept.
- **Producers are never slowed.** Account changes never wait for a consumer (0075 §5). Back-pressure
  acts on delivery only: a consumer that cannot keep up pauses and falls behind, as above.
- **Failure states operators can see.** Doctor and the operator list command show each state with
  sanitized codes, never a payload or an error message:
  - **for a consumer:** `delivering`; `reconciling`, with its failed attempts; `paused`, with its
    reason (`failing`, `deferred-limit`, or `operator`) and since when; and `expired`;
  - **for a deferred stream:** `retrying`, `parked`, or `reconciliation-required`.

  Doctor reports:
  - **a warning** for any parked stream, any paused consumer, a reconciler past its retry budget, or an
    expired consumer;
  - **a failure** for a detected restore (as 0075) or a failed protection check (§2.6).

  A failing module never makes the platform not ready. A long failure stays visible:
  - a warning lasts as long as its state does, with no way to dismiss it;
  - it shows since when the state has held, and, for a consumer, its estimated lag (as 0075).
- **Crash recovery is unchanged.** Every transition is one fenced transaction, so a crash between any
  two of them repeats work and never loses it. Delivery stays at least once.

### 6. Handlers act on the Account's current status (tasks 11 and 15)

This amends 0075 §3's *What a module must do*, and moves the status lookup from 0075's slice 4 to
slice 3.

1. **An event is a prompt, not the current state.** It says that a change committed at some earlier
   time. Delivery is at least once, and it is delayed by retries, pauses, and reconciliation. After a
   reconciliation, a handler can receive an event older than the state its reconciler already saw.
2. **The standard pattern** for any handler that deletes, unlinks, or otherwise acts on an Account
   reference:
   1. If the event's `id` is already recorded, return (0075's idempotency).
   2. Look up the Account's status in the handler's transaction.
   3. Act on the status, not on the event's type:

      | Status | What the handler may do |
      | --- | --- |
      | `absent` | Remove or unlink. Identifiers are never reused, so `absent` is final. |
      | `deactivated` | Only reversible actions, such as hiding or suspending. `reactivated` may follow. |
      | `active` | Nothing destructive, whatever the event says. |

   4. Record the `id`. The acknowledgement commits with the module's changes.
3. **Why a lookup inside the transaction is enough.**
   - The lookup runs on the handler's own transaction under `read committed`, so it never takes a
     second pooled connection.
   - A change committed after the lookup is a later version in the same stream, so it is delivered
     after this event, and the module converges.
   - `absent` cannot change back.
4. **The lookup arrives with the dispatcher.**
   - Task 11 provides the status lookup to event handlers and reconcilers, with the same gate as 0075
     §2 (the manifest declares account events) and the same batches of 100.
   - Until account status exists, it answers `active` or `absent`.
   - Task 15 adds `deactivated`. Display names stay in task 15.
5. **Task 7's guarantees hold.** The lookup only reads. The acknowledgement still commits with the
   handler's effects, under the same fence, in the same per-stream order.
6. **Completeness, stated (#206 item 5).**
   - A new, expired, or re-baselined consumer reconciles only the Account references it already
     holds. It never receives `created` for Accounts that existed before its `reconcileHead`.
   - This ADR adds no Account listing and no identifier stream.
   - A module that must know every Account needs a separate, authorized listing contract. People
     (Stage 4) is the first such module, and that contract is decided with it.
   - The SDK documentation states this beside the reconciler.

## Acceptance criteria

These are added to 0075's slice 2 and slice 3 lists. Every test runs under the runtime role, as P1a's
harness does, and the 0.2.8 upgrade test applies task 10's migration under the roles, as P1b's does.

**Task 10 (event log):**

- As the runtime role, `INSERT`, `UPDATE`, `DELETE`, and `TRUNCATE` on the log, the stream heads, the
  consumer, deferred-stream, and delivery-state tables are refused with `42501`. A direct call of every
  capture function is refused. The manifest grants the runtime role `EXECUTE` on no capture or append
  function, and Doctor's privilege check is exact over every new object.
- A trigger created by the owner on any other table with a capture function fails the statement that
  fires it, and appends nothing.
- `TRUNCATE` of `ekklesia_core_user` is refused in every form: direct, `CASCADE`, in a list, and
  `ONLY`. It fails with `42501` as the runtime role and is refused by the trigger as the owner.
  Nothing changes and no event is written. The account-status table gets the same test in task 15.
- An update of an Account's `id` is refused.
- `COPY`, `MERGE`, `INSERT … ON CONFLICT`, and a multi-row `DELETE` each write exactly one event per
  changed row.
- 0075's "an event exists if and only if its change committed" list gains `TRUNCATE` and identifier
  changes. Both are refused, so neither a change nor an event exists.
- The protection check fails, with sanitized output, on a disabled or missing event trigger and on an
  altered capture function. The audit's integrity check passes with the new triggers on
  `ekklesia_core_user`.
- A test pins the T2 limit of §2.7: a direct `DELETE` of an Account as the runtime role writes a
  genuine `deleted` event, and the security audit records the deletion.

**Task 11 (dispatcher):**

- Every delivery-state change goes through §4's functions. Direct writes fail with `42501`.
- The functions refuse:
  - a stale generation;
  - an acknowledgement of anything but the next event in the window;
  - completing a window that still has events.

  None of them accepts a snapshot.
- A test pins the T2 limit of §4.4: runtime SQL naming another consumer can only perform that
  consumer's defined transitions. It cannot write its rows, rewind it, or move it more than one event
  per call. The same test shows that repeated acknowledgement calls do advance that consumer without
  running its handler, so the limit stays stated rather than assumed away.
- A skip through the skip transition writes its `events.stream.skip` record in the same transaction,
  including when called directly as the runtime role (§4.6). A skip without its record cannot commit.
- **The deferred-stream limit pauses the consumer** without deferring, acknowledging, or dropping the
  event. Replays continue, and delivery resumes at that event below the limit.
- The version bound converts a stream to *reconciliation required*, with its audit record, before
  releasing any event.
- Retry, backoff, and parking follow the stated schedule under an injected clock.
- A crash between any two transitions loses nothing.
- Doctor shows every §5 state with sanitized codes and no payload. A failing consumer is a warning,
  never a failure of the platform. The warning persists, with since when, until the state clears.
- No handler, runtime, or registration context exposes a consumer id, generation, claim, cursor, or
  snapshot. The reader stays unexported.
- The status lookup answers `active` or `absent` to handlers and reconcilers, gated by the manifest's
  account-event declaration.
- **The template module's `deleted` handler confirms `absent` before removing anything.** Delivered
  twice, it acts once. Delivered after a reconciliation that saw a newer state, it does no harm.
- Every concurrency test in 0075's slice 3 passes as the runtime role, with the cursor behind the
  functions.

## Consequences

- **Forging an event needs the owner role or more.** A module, through supported interfaces or
  through SQL as the shared role, cannot append an event or change the log. Every event comes from a
  committed change to a Core Account table.
- **Unauthorized but real Account changes remain possible** through the shared runtime role, and are
  recorded truthfully. The security audit records them too. Track M1 is the fix.
- **Bulk destruction is loud.** `TRUNCATE` and identifier changes on Account tables fail instead of
  silently skipping lifecycle events.
- **Delivery state can be changed only through Core's transitions.** As the runtime role, these are
  impossible:
  - direct writes and arbitrary corruption;
  - rewinds;
  - moving more than one event in one call.

  Calls naming another consumer remain possible until M1. That includes acknowledging its events one
  call at a time without its handler, which in effect skips them with no audit record. This is stated
  wherever cursors are described, and #206 tracks it.
- **An acknowledgement is not proof that a handler ran, and a skip record is not proof of who asked
  for it.** It proves only that the skip happened through Core's transition (§4.6).
- **A faulty module's deferred state is bounded:**
  - at most 100 deferred rows per consumer, and 100 × 100 owed events;
  - a paused consumer that operators can see for as long as it stays paused;
  - no effect on producers or other consumers.

  Its backlog is not bounded by these limits. A paused consumer falls behind until it expires at the
  retention window and reconciles.
- **The status lookup moves earlier**, from task 15 to task 11, as `active` or `absent`.
- **More objects to protect.** Task 10 adds definer functions, refusal triggers, manifest entries, and
  protection constants, and extends the audit's expected triggers on `ekklesia_core_user`.

## Alternatives

- **A callable `SECURITY DEFINER` append function that validates its input.** Rejected. The shared
  runtime role could still call it, and every forged event would pass validation. The audit's append
  function has exactly this limit (ADR 0084 *Consequences*). The event log avoids it because events
  have one source, the Account tables.
- **A transaction-local "Core is writing" flag checked by the append path.** Rejected. Any SQL can set
  one (#189, #196).
- **On `TRUNCATE`, mark every consumer *reconciliation required* instead of refusing.** Rejected. It
  turns a destructive mistake into a silent full reconciliation of every module, and the truncation
  itself still succeeds. Refusing loses nothing. `TRUNCATE` has no supported use on these tables.
- **An `AFTER TRUNCATE` trigger that writes `deleted` events.** Not possible. Statement-level
  `TRUNCATE` triggers receive no rows.
- **A secret claim token in place of the generation**, so that only Core's dispatcher can call the
  delivery functions. Rejected for now. Under one role, the claim must be authenticated by a secret
  that only Core holds, which means a new secret in the process's environment. That protects only
  against T2, and track M1 does so structurally. Revisit if M1 is not scheduled before modules
  consume account events in production.
- **A separate dispatcher login role in the API process.** Rejected, for the same reason. It adds a
  credential to the same process and gives no more protection than the token.
- **Unbounded deferral, or skipping events automatically at a limit.** Rejected. The first lets a
  faulty module grow the log without limit, and the second loses events silently. Pausing at the limit
  keeps both bounds and every event.
- **An Account-identifier stream for new consumers.** Deferred to People's contract (§6.6). It is a
  listing of every Account and needs its own authorization decision.

## Left to the implementation

- Function, trigger, Doctor check, and constant names, and the configuration surface for §5's
  defaults.
- How task 7's reader is given the function-backed cursor seam, provided it remains one reader and its
  tests run against both forms.
- Whether the capture functions share an internal append helper, provided the runtime role cannot
  execute it.
- Whether the defer and extend transitions enforce §5's deferred-state limits themselves, or the
  dispatcher enforces them before calling. Enforcing them in the transition would extend the bounds to
  T2 (§4.5).
