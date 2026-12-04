# 0088: Account status is a Core table an operator changes, enforced at every authentication point, announced by the event log, and read by modules through two gated lookups

- Status: Accepted
- Cross-reference (2026-11-26): the maintainer's Governance & Recovery decision (Stage 2 plan
  [D7](../../development/stage-2-implementation-plan.md#d7-governance-and-recovery), tasks 21a and
  26c) plans in-product deactivation and reactivation through an isolated execution boundary, which
  may amend §1, §3, and §7. This ADR stands unchanged until that ADR is accepted.
- Cross-reference (2026-11-27): [0100](0100-exact-account-identifiers.md) (Accepted, #273, merged as
  `3cb1294`) has the host status commands validate with the exact identifier contract, and take the
  identifier by an explicit literal or encoded option (steps 273a–273c; not implemented yet). This
  ADR's text is unchanged.
- Date: 2026-11-22 (revised the same day after review: a direct status write serializes with a
  session insert, a sign-in that loses the race is refused cleanly and recorded, and realtime's bound
  is stated; accepted by the maintainer on the reviewed implementation at `a22ca12`)
- Implements [0075](0075-account-contracts-for-modules.md) slice 4 and the account status of
  [0074](0074-account-and-person-boundary.md) (Stage 2 implementation plan, task 15), and settles what
  0074, 0075, [0080](0080-security-audit.md), and [0085](0085-account-event-trust-boundaries.md)
  leave open. Amends 0080 §5 (the account-status table's coverage). Everything else in those ADRs
  stands.
- Related: [0077](0077-administrative-authority-without-a-permanent-owner.md) (the active
  administrator, and the transitional last-owner rule until task 26),
  [0084](0084-database-roles-migration-authority-and-module-trust.md) (the owner and runtime roles),
  [0087](0087-role-and-permission-record-storage.md) (exact attribution).

## Context

0074 says account status lives in its own Core table, not on `ekklesia_core_user`. 0075 reserves
`core.account.deactivated` and `core.account.reactivated`, specifies the status and display-name
lookups (§2), and requires an event exactly when its change commits (§5). 0085 makes every account
event come from a definer capture trigger on a Core Account table, refuses `TRUNCATE` and
identifier changes there, and adds `deactivated` to the status lookup in task 15 (§6). The plan
refuses deactivating the last active platform owner until task 26.

Building it found questions those ADRs leave open:

1. **Who may change an Account's status.** No accepted ADR defines a permission for it. ADR 0077
   describes administrators deactivating Accounts, through a permission model built in tasks 17 to
   27.
2. **What the table holds**, and how existing Accounts start active with no backfill.
3. **How deactivation is enforced** against a sign-in that is already in flight.
4. **Which database role writes the table.** The runtime role is shared with every module.
5. **How an Account's deletion avoids a false `reactivated`.**
6. **How the last-owner rule holds under concurrency.**
7. **Where the display-name resolver lives** on a handler context, and the permission behind it,
   which is not yet registered.

## Decision

### 1. Only the host operator changes status, through a CLI (question 1)

- **`pnpm accounts:deactivate -- --account <id>`** and **`pnpm accounts:reactivate -- --account <id>`**
  (`core/src/cli/account-status.ts`): explicit, operator-invoked, never exposed over HTTP. This is the
  shape of `authorization:bootstrap-owner` and `modules:enable`.
- **No HTTP route and no new permission.** An administrator-facing route needs the permission model
  of ADR 0077, which tasks 17, 19, and 21 build. It is decided with them, not invented here.
- **The audit actor is `operator`**, with the command's correlation id.

### 2. A row means deactivated (question 2)

`ekklesia_core_account_status`: one row per **deactivated** Account, keyed by its `user_id`, a foreign
key to `ekklesia_core_user` with `ON DELETE CASCADE`, and when it was deactivated.

| The Account | Its status |
| --- | --- |
| no user row | `absent` (identifiers are never reused, 0075 §1) |
| a user row and no status row | `active` |
| a user row and a status row | `deactivated` |

- **Existing Accounts are active with nothing to migrate.** The migration creates an empty table.
- **Reactivation deletes the row.** History lives in the security audit, not in the table.
- **No row ever stands for an Account that does not exist**, because the foreign key cascades.

### 3. The runtime role reads the table; only the owner writes it (question 4)

- The runtime role holds `SELECT` only. It reads status for enforcement and for the module lookups.
- The CLI writes **as the owner role**, through the same connection the migration commands resolve
  (`EKKLESIA_MIGRATION_DATABASE_URL` in split-role mode; `DATABASE_URL` in single-role mode).
- **So SQL as the shared runtime role, a module's included, can neither deactivate nor reactivate
  an Account.** That is stronger than 0085 §2.7's limit for the user table, which Better Auth must
  write. It can still delete sessions, as it always could.

### 4. Enforcement in layers, each sufficient against what it covers (question 3)

1. **The guarantee: principal resolution.** After Better Auth resolves a session, Core reads the
   Account's status. A deactivated Account resolves as anonymous, whatever session it presents. A
   failure to read status fails the request (`PRINCIPAL_RESOLUTION_FAILED`, a sanitized `503`). It is
   never taken as active. Device principals are a separate path and are unchanged.
2. **A deactivated Account holds no session, however its status was written.**
   - The command deletes the Account's sessions, then inserts the status row, in one transaction
     holding the Account's user row `FOR UPDATE`.
   - An `AFTER INSERT` trigger on the status table (`ekklesia_core_account_status_end_sessions`)
     deletes them too, so a status row written directly, as the owner, also leaves none. It first
     takes the Account's user row `FOR UPDATE`, exactly as the command does. The foreign key's own
     check takes only `FOR KEY SHARE`, which does not conflict with layer 3's lock, so without it a
     direct status insert and a concurrent session insert could both commit and leave a session
     (found in review of #243, and reproduced in both orders).
   - Better Auth's own endpoints read sessions without Core. The API exposes only an allow-list of
     them (`apps/api/src/auth-endpoints.ts`, #208), and the session-reading ones on it (sign-out and
     the session revocations) only reduce access. With no session left, none of them has one to read.
   - The trigger's function checks where it fired, as ADR 0085 §2 requires of a definer. It runs as
     the inserting role, which is only ever the owner, because the runtime role cannot insert.
3. **No session is created for a deactivated Account, even concurrently.** A `BEFORE INSERT` trigger
   on `ekklesia_core_session` refuses it.
   - **Its function is a `SECURITY DEFINER`** with a fixed search path, and checks where it fired:
     its table, its trigger, `BEFORE`, row, `INSERT`. It is a definer so that the refusal never
     depends on the inserting role's privileges. A provisioning that revoked the runtime role's
     `SELECT` on the status table (§9) would otherwise make every sign-in fail.
   - **It first takes a `FOR KEY SHARE` lock** on the Account's user row, then reads its status, in a
     separate statement. Deactivation holds `FOR UPDATE` on that row.
     - **Deactivation first:** the session insert waits for the lock. Its next statement, under `READ
       COMMITTED`, sees the committed status, and the insert is refused with SQLSTATE `EKD01`, which
       nothing else raises. The identity runtime recognizes that code on the failure's cause chain
       and answers the same `403 ACCOUNT_DEACTIVATED` as layer 4, so the boundary records the lost
       race as `auth.signin.failed`, reason `account-inactive`. That point is reached only after
       the password is checked, so the answer reveals nothing more than layer 4's. Any other failure
       stays an unclassified, sanitized `500` with no sign-in record.
     - **Sign-in first:** deactivation waits for the sign-in to commit, then deletes the session it
       created. The sign-in was a success and is recorded as one; the deactivation's
       `account.sessions.end` records the session it ended.

     This holds whether the status row is written by the command or directly, because both take the
     user row `FOR UPDATE`. It needs `READ COMMITTED`, which every Core and Better Auth transaction
     uses: under `REPEATABLE READ` or `SERIALIZABLE` the statement after the wait would keep its
     older snapshot. Both triggers therefore refuse to run under any other isolation level. A database whose
     `default_transaction_isolation` is not `read committed` therefore fails every sign-in closed (a
     sanitized `500`) and refuses every status change, until the setting is restored. The command
     sets `READ COMMITTED` itself; Better Auth uses the default. Deleting
     the Account takes the same row, so it serializes with deactivation in either order without a
     deadlock (`core/tests/account-status.integration.ts`). Layer 1 covers anything else.
4. **A clean refusal: Better Auth's session hook.** `databaseHooks.session.create.before` refuses a
   deactivated Account with `403 ACCOUNT_DEACTIVATED`, after the password is checked, as
   `EMAIL_NOT_VERIFIED` is. The boundary records it as `auth.signin.failed`, reason `account-inactive`
   (ADR 0080 §3). The shell shows a calm message.

**Other paths.**
- Password reset revokes sessions and creates none, and verification never signs in
  (`autoSignInAfterVerification: false`). A deactivated Account may reset its password; it still
  cannot sign in.
- Every new HTTP request and every sign-in is refused at once, and the Account's sessions are
  deleted in the deactivation's own transaction.
- **Realtime is bounded eventual disconnection, not immediate revocation.** A realtime stream
  authorized before the deactivation may stay connected for up to five minutes from when it
  connected (`MODULE_REALTIME_MAX_CONNECTION_AGE_MS`). The host sets that timer once, when the
  stream opens. No update, keepalive, or error resets it: an error only closes the stream sooner.
  The browser's reconnect is a new request, which resolves the deactivated Account as anonymous and
  is refused (`apps/api/tests/module-realtime-routes.test.ts`, "never lets traffic extend the maximum
  age"). Today's channels are ADR 0078's `public` and `internal` levels, which
  re-authorize at that reconnection. A future protected channel must do what ADR 0078 §7a requires
  before it discloses anything: a `sensitive` channel closes on any authorization change, and a
  `safeguarding` channel re-authorizes before every delivery. This ADR does not redesign realtime.
- Outside the guarantee: a superuser who disables the status table's triggers (ADR 0085's T5). Layer
  1 still refuses any session that leaves.
- Also outside layer 3: the runtime role's `UPDATE` of a session's `user_id`, which re-points an
  existing session at a deactivated Account. Layer 3 fires on `INSERT` only. Layer 1 still refuses
  that session. Re-pointing identity rows is #190's concern, and this ADR does not change it.

### 5. Events from the status table (question 5)

A new definer capture function on `ekklesia_core_account_status`, built as 0085 §2 requires: `AFTER`
row, `SECURITY DEFINER`, fixed search path, `EXECUTE` revoked from `PUBLIC`, refusing any other table,
trigger name, timing, or level. It embeds restore check A and appends to the Account's stream.

| Change | Event |
| --- | --- |
| `INSERT` | `core.account.deactivated` |
| `DELETE`, the user row still exists | `core.account.reactivated` |
| `DELETE` by the cascade of the Account's deletion (the user row is gone) | none: the user table's trigger writes `core.account.deleted` |
| `UPDATE` changing `user_id` | refused |
| any other `UPDATE` | none: status did not change |
| `TRUNCATE` | refused, by the existing refusal function (0085 §3) |

A repeated deactivation or reactivation is a no-op that writes nothing. Each committed change has
exactly one event, in the same transaction.

### 6. Audit records and capture

- **Service records** (category `account`, ADR 0080 §3), in the change's transaction, actor
  `operator`, the Account as subject and target:
  - `account.deactivated`;
  - `account.reactivated`;
  - `account.sessions.end`, with the number of sessions ended and reason `deactivated`, when there
    were any.
- **Capture (0080 §5).** `ekklesia_core_account_status` joins the unattributed-change triggers, with
  exact attribution (0087 §4):
  - an `INSERT` must be named by `account.deactivated` for that Account;
  - a `DELETE` while the user row exists, by `account.reactivated`;
  - a `DELETE` by the Account's deletion is covered by `account.deleted`;
  - an `UPDATE` is never described.
- A refused attempt records nothing: an Account already in the state, the last-owner refusal, or an
  unknown Account.
- The consistency check gains nothing. A status row is not current security state that needs a
  creation record beyond its own capture.

### 7. The last active platform owner (question 6)

Until task 26:
- An **active platform owner** is an unrevoked `ekklesia_core_platform_owner` row whose Account is not
  deactivated.
- Deactivating an Account that is one is refused (`ACCOUNT_STATUS_LAST_ACTIVE_OWNER`) unless another
  active platform owner remains.
- **Serialization:** the deactivation locks every unrevoked owner row (`FOR UPDATE`, in identifier
  order) before counting. Two concurrent owner deactivations therefore contend on the same rows: the
  second waits, recounts, and is refused if it would leave none.
- **Unchanged:** reactivation, and the owner bypass, which a deactivated owner cannot reach because
  it cannot authenticate. `revokePlatformOwner` is not exposed over HTTP, and can still revoke the
  last owner row; that is task 26's concern, stated, not changed.

### 8. Module lookups (question 7)

- **Status lookup** (task 11's): it now answers `deactivated`. It is unchanged otherwise: at most 100
  identifiers, gated by the manifest's account events, and in the handler's transaction.
- **Display names:**
  - **The resolver lives at `accounts` on `ModuleRouteHandlerContext`.** That is an optional field,
    present only when the module's manifest (version 10) declares `account.displayNames`. It is
    additive in `@ekklesia/contracts`, and versions 8 and 9 are unchanged.
  - **It is built per request and bound to that request's principal.** It takes identifiers only.
  - **Order of checks, on every call:**
    1. the declaration again;
    2. at most 100 identifiers;
    3. the principal's kind: only an authenticated human, never anonymous or a device;
    4. `core.accounts.display-names.read`, through Core's current evaluator.

    No query runs before all four pass.
  - **A denial is `ACCOUNT_DISPLAY_NAMES_DENIED`**, with no result.
  - **What it returns:** a deactivated Account's name; for an unknown identifier, `null`. Never an
    email, a verification state, or a credential.
- **`core.accounts.display-names.read` is registered** as a Core permission: `restricted`, protection
  `internal` (ADR 0078 §1). Until task 16, it is held by explicit grant or the owner bypass.
- **Background handlers get no resolver.** It is absent from runtime and event-handler contexts.

### 9. What an older release does against this migration

Shown with the earlier release's own code (pre-PR `main`, `01f969c`) by
`core/tests/earlier-release-0019.integration.ts`:
- **It runs and signs active Accounts in.** Its API has no status check and no session hook, but the
  database's session refusal still applies. A deactivated Account's sign-in therefore fails, as a
  `500` rather than a clean refusal, and its sessions were ended at deactivation. Its status lookup
  still answers `active`.
- **Its protection check fails** on the session table's refusal trigger, which it does not know, so
  **its sealer stops** (`integrity-failed`). Records are written but not sealed until rolling forward,
  as for a rollback past 0016.
- **Its Doctor** fails `database.privileges` and `database.owner-rights`, naming 0019's objects.
- **Its `migrations:apply`** refuses (`MIGRATION_UNKNOWN_APPLIED`) and changes nothing.
- **Its provisioning**, unsupported against a migrated database, revokes the runtime role's `SELECT`
  on the status table. The refusal is a definer, so sign-ins still work under the earlier API, and the
  deactivated Account is still refused. This release then fails closed (`503`) for every signed-in
  request until it rolls forward.
- **Rolling forward** with this release's `migrations:apply` restores every grant. Every check
  passes, every record is sealed, and the chain verifies.

The supported ways back stay the backup or rolling forward (`deploy/README.md`).

## Consequences

- Deactivation takes effect at once for every new request and sign-in. An open realtime stream ends
  within five minutes of when it connected (§4, other paths).
- Administration of status stays with the host operator until ADR 0077's permissions exist.
- A module cannot change an Account's status through the shared role, and cannot read names without
  a principal who may.
- Four more functions, each pinned by its digest, with five triggers, all `ENABLE ALWAYS` and checked
  by the protection check:
  - the definer event capture;
  - the audit capture;
  - the definer session refusal;
  - the session ending.
- Rolling back past 0019 stops the earlier release's sealer until rolling forward (§9).

## Alternatives

- **A status column on `ekklesia_core_user`.** Forbidden by ADR 0074 and ADR 0010.
- **A row for every Account** (`active` or `deactivated`). That needs a backfill and a trigger to
  create a row for every new Account, so it adds triggers on Better Auth's table and buys nothing.
- **An HTTP route for owners.** It would invent the authority ADR 0077 defines with roles.
- **Relying on the pre-sign-in check alone.** It leaves the race of §4.
- **Runtime write privileges on the status table.** They would let module SQL reactivate an Account.
