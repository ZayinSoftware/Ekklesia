# 0087: Roles, assignments, and permission records are stored and audited, and permission records follow the registry from the first startup

- Status: Accepted
- Date: 2026-11-22 (the startup comparison's scope and its behaviour on failure chosen by the
  maintainer; revised the same day after review: exact attribution, a current pending declaration,
  rollback verified, and §8's prerequisite for task 16; accepted by the maintainer on the reviewed
  implementation at `8fafdc9`, with §8's task 15a approved)
- Amended by [0157](0157-a-person-asks-once-and-every-module-answers.md) §12 (2026-12-31), once it is built: §1, a role that was taken back goes, and who created or gave something is emptied
  when the names of the history's entry that says the same have ended.
- §2 amended by: [0096](0096-relationship-grants-in-the-module-transaction.md) §7: `relationshipGrantable` is part of the compared declaration; turning it
  on is an expansion held for review, turning it off a narrowing applied at once, and a new
  permission's flag is held pending.
- §3 amended by: [0143](0143-modules-are-installed-from-the-dashboard.md) §6: a start records what is
  no longer declared, or narrower, only once every module has started and the installer has decided that a
  module change stays.
- Implements [0076](0076-roles-grants-and-effective-authorization.md) slice 2 (Stage 2 implementation
  plan, task 14), and settles what 0076 §11 and slice 2 leave open. Amends
  [0080](0080-security-audit.md) §3 (two actions added, and the `role.*` and `permission.*` metadata
  defined), §5 (the permission-record table added to the capture triggers' coverage) and §6 (what
  the consistency check counts). Everything else in 0076 and 0080 stands.
- Related: [0019](0019-durable-authorization-history-and-grant-management.md) (equivalence and
  serialization), [0084](0084-database-roles-migration-authority-and-module-trust.md) (privileges),
  [0086](0086-device-and-module-audit-coverage.md) (startup reconciliation).

> **Update — see [ADR 0090](0090-the-evaluator-decides-from-permission-records.md).** Task
> 16's evaluator reads the records: a permission with no record, or one `dormant` or `pending_review`,
> authorizes nobody, and only the approved declaration grants.

> **Update — see [ADR 0089](0089-permission-record-operator-recovery.md).** §8's operator
> mechanism is the `pnpm permissions:records` and `pnpm permissions:reactivate` commands (task 15a),
> and migration 0020 teaches §4's capture function `permission.reactivate`.

## Context

ADR 0076 slice 2 asks for additive tables for roles, role permissions, role assignments, and
**permission records**, the last "seeded as `active` from the current registry so that an existing
installation starts with nothing to review". Nothing reads them for authorization yet: the evaluator
changes in slice 3 (task 16), and the administration routes in slice 4 (task 17).

Building it found questions the accepted ADRs do not settle:

1. **Who keeps the records' state.** §11 says what each startup does when a permission goes missing,
   returns, or changes its declaration. Slice 4 tests it, but no slice says which one builds it.
   Slice 3's evaluator reads the records before slice 4 exists. Until then a record that stayed
   `active` across a module's removal and reinstallation would let access return silently, which §11
   forbids.
2. **When the records are written.** The registry is only known once the API has discovered its
   modules, so a migration cannot seed it. A write at startup can fail, for example when a new image
   starts before its migration is applied.
3. **A declaration that narrows and widens at once.** §11 applies a narrowing at once and holds an
   expansion for review. One upgrade can do both, for example by replacing one `implies` target with
   another.
4. **Audit coverage.** ADR 0080 §5's trigger list already names roles, role permissions, and role
   assignments. It does not name permission records, and they decide whether a permission's holders
   are authorized.
5. **What the store enforces.** §6's rules about who may grant, revoke, and edit need the evaluator
   and the administration routes. The store can only enforce what the data itself requires.

## Decision

### 1. Four tables

- **`ekklesia_core_role`.** An id, a name, a description, an optional scope type, who created it and
  when, `updated_at`, and when and by whom it was archived. **A role is never deleted** (0076 §3:
  deleting archives it). The runtime role has no `DELETE` on it.
- **`ekklesia_core_role_permission`.** One row per permission in a role, keyed by both. Removing a
  permission deletes its row: the audit keeps the history.
- **`ekklesia_core_role_assignment`.** An id, the Account, the role, an optional scope, who created it
  and when, an optional expiry, and when and by whom it was revoked. Soft-revoked, never deleted by a
  service. Deleting the Account deletes its live rows (0076 §4), as for grants.
- **`ekklesia_core_permission_record`.** One row per permission Core has ever registered, keyed by
  the permission id:
  - its owner: a module id, or none for Core;
  - its state: `active`, `dormant`, or `pending_review`;
  - its **approved declaration**: baseline, scope types, `implies`, description, and the module
    version it came from;
  - a **pending declaration**, the same fields, when a returned or expanded declaration awaits
    review, and none otherwise;
  - when its state last changed.

  **A record is never deleted.** The runtime role has no `DELETE` on it. ADR 0078's protection level
  is added to it by task 20, as an additive column.

Equivalence and serialization follow ADR 0019. An assignment's equivalence is (`account`, `role`,
`scope`). Creating, revoking, or changing the expiry of an assignment holds a transaction-scoped
advisory lock on that tuple, in the single-key space grants already use, hashed with a distinct tag so
the two kinds never share a key. Revocation revokes every unrevoked equivalent, re-validating the
addressed row once the lock is held, exactly as `revokeGrant` does.

### 2. Every startup compares the registry with the records (0076 §11), from this slice

Each API start compares the discovered registry with the records. Disabled and blocked modules are
discovered too (ADR 0028), so their permissions stay registered.

| The record | The permission is | Result | Record |
| --- | --- | --- | --- |
| none | registered | created `active`, with this declaration approved | `permission.registered` |
| `active` | registered, declaration the same, or changed only in its description or module version | nothing | — |
| `active` | registered, declaration narrowed | the narrowed declaration approved at once | `permission.declaration.narrowed` |
| `active` | registered, declaration widened | the approved declaration stays; the widened one pending | `permission.declaration.expanded` |
| `active` or `pending_review` | missing | `dormant`; any pending declaration cleared | `permission.dormant` |
| `dormant` | registered again | `pending_review`, with this declaration pending | `permission.returned` |
| `pending_review` | registered, with a different pending declaration | the newer one pending | `permission.returned` |
| `pending_review`, or `active` with an expansion pending | registered, the pending declaration's meaning the same, but its description or module version different | the pending declaration becomes this one; nothing else changes | `permission.pending.refreshed` |
| `dormant` | missing | nothing | — |

**Meaning and description are compared separately.** A declaration's **meaning** is its baseline,
scope types, and `implies`: only a change of meaning is a narrowing, an expansion, or a new return.
Its **description and module version** decide nothing, but a review shows them (0076 §11: the
versions, and the declaration with every difference flagged). So:
- **What waits for review is always what is installed now.** A pending declaration follows the module's
  current description and version. A change of those alone is recorded as `permission.pending.refreshed`,
  so the write is described, and nothing reactivates or is approved by it.
- **The approved declaration is what was approved.** It keeps the description and module version it
  was approved with, until a narrowing replaces it. The installed version of an active module is the
  module inventory's (ADR 0086), and the version a removed module had is its `module.removed` record.
- **An ordinary restart records nothing.** Neither does a new version or description of a permission
  with nothing pending.
- **A limit:** the version a removed module had is known to a later review only from its
  `module.removed` record. Audit retention (task 43) must keep that record while the module's
  permissions are dormant or pending review, or the review will show the returned version alone.

**What counts as wider.** A looser baseline, a new `implies` target, or a **new scope type**. 0076 §11
names the first two as expansions and fewer scope types as a narrowing. A new scope type is treated
as an expansion here, deliberately: it lets the permission be held at scopes no administrator approved
it for.

**Narrowing and widening together (question 3).** The approved declaration becomes what the old and
new declarations have in common:
- the `implies` targets and scope types in both;
- the stricter baseline.

That part is applied at once. If the new declaration still adds anything, it is pending as a whole.
Access therefore never widens without review, and a narrowing never waits for one. A pending
expansion the module withdraws is cleared, recorded as `permission.declaration.narrowed` with
`pendingCleared`.

**The first startup is a seed.** On an installation with no records, every registered permission is
recorded `active`, so there is nothing to review (0076 slice 2). A permission whose module was removed
before this slice shipped has no record. If its module returns, its permissions are recorded `active`
like any new one. This is a limit, stated rather than repaired: no installation runs a release before
this slice, and Core keeps no list of what it registered before records existed.

**Owner.** Permission ids are namespaced by their module, so a record's owner never changes. Core's
own permissions have no owner and no module version.

### 3. Written at startup, best effort, like the module inventory (question 2)

- **The comparison runs at every API start, after discovery.** It writes the records and their audit
  records in one transaction, under a `SHARE ROW EXCLUSIVE` lock on the record table.
- **If it cannot be written, the start continues.** The failure is logged once, and the API retries
  with the same observation, in the background, with ADR 0086 §3's delays and guard: a retry that
  finds the records changed since its first attempt read them stops, because another instance
  reconciled meanwhile. The retry loop is the one the module inventory uses, shared.
- **This is safe only while nothing reads the records.** When task 16's evaluator starts reading
  them, a permission without a record must not authorize.
- **One start decides** (and see §8). Any start whose registry differs moves the records: two instances with
  different module sets during a rolling upgrade, an empty or missing module mount, or an older Core
  after a rollback, which no longer declares a newer Core permission. Each makes the missing
  permissions `dormant`, recorded each time, and they come back only as `pending_review`. No access
  appears that way. But once task 16 reads the records, it **suspends** access until someone reviews
  it, and that can include Core permissions, even the one a review needs. **§8 makes an operator's way
  back a precondition of task 16.**
- **No operator signal yet.** The module inventory has Doctor's `audit.inventory`. Records that are
  not current have only the one log line until task 17's diagnostics (0076 §11: what waits for review
  "is shown in diagnostics").

### 4. The permission-record table joins the capture triggers (question 4)

ADR 0080 §5's list gains `ekklesia_core_permission_record`: `INSERT`, `UPDATE`, `DELETE`, and
`TRUNCATE`. One new capture function serves the four tables of §1, so earlier capture functions and
their recorded digests are unchanged.

**A change is left to a service record only when a record in its transaction names exactly that
change.** Naming the row's owner is not enough. A record adding one permission to a role must not
cover another permission of the same role changed beside it, or a rename. Each record's entry in the
transaction's list (0080 §5) therefore also carries, where the record names them, its **permission**
and its **kind of change** (`role.update`'s `change`). For an `UPDATE`, **every column group the
statement changes** must be named:

| Table | Row key | Insert | Update, by column group | Delete |
| --- | --- | --- | --- | --- |
| roles | the role's id | `role.create` | name: `role.update` `renamed`; description: `description-changed`; scope type: `scope-type-changed`; archival: `role.archive` or `role.unarchive`; anything else: never | never |
| role permissions | role id and permission id | `role.update` `permission-added`, naming the role **and the permission** | never | `role.update` `permission-removed`, naming both |
| role assignments | the assignment's id | `role.assign` | revocation: `role.assignment.revoke`; expiry: `role.assignment.expiry.change`; anything else: never | never (an Account's deletion, below) |
| permission records | the permission id | `permission.registered` | state: the transition into it (`permission.dormant`, `permission.returned`; into `active`: none yet); approved declaration: `permission.declaration.narrowed`; pending declaration: what set, replaced, refreshed, or cleared it | never |

Every record named must be for the same row: the role, the assignment, or the permission. `role.create`
names no permission, so a role created with permissions records one `role.update` per permission
(§6). Anyone holding the runtime role can still forge an entry in the transaction's list: that is
0080's trusted-runtime limit, and §7's consistency check is the backstop.

An update that changes only `updated_at` (and, for a permission record, `state_changed_at`) is
ignored, as 0080 §5 already allows. No service
truncates, so a `TRUNCATE` is always recorded. An Account's deletion cascades to its assignments
without a service record, as it does to its grants today: until account deletion is built (task 48),
those deletions are recorded as unattributed.

### 5. The store enforces the data's own rules, not who may act (question 5)

The role store refuses:
- an unregistered permission;
- a permission whose record is not `active`. 0076 §11: a permission pending review cannot be added
  to a role, and neither can a dormant one;
- in a scoped role, a permission whose **approved** declaration does not accept the role's scope type;
- a scope type change while the role has any unrevoked assignment;
- an assignment of an archived role;
- a scope on an assignment of an unscoped role, or a scope of another type than the role's. A scope is
  `<scope type>:<id>`, at most 256 characters (0076 §1);
- an expiry that is not strictly in the future;
- a second unrevoked, unexpired equivalent assignment (`409`, as ADR 0019).

**Who may do each of these (0076 §6) is checked by the routes that call the store**, in task 17. No
route calls the store in this slice.

**Grants are unchanged here.** `createGrant` does not yet refuse a permission pending review, and
changing a grant's expiry waits for task 17. That second change needs the grant table's capture
function (migration 0012) to accept `grant.expiry.change`, which is task 17's migration to make.

### 6. The audit records (ADR 0080 §3)

Category `authorization`, retention `administrative`. Identifiers, enumerations, counts, and booleans
only. **A role's name and description are free text, and never recorded.**

| Action | Target | Account | Permission | Metadata |
| --- | --- | --- | --- | --- |
| `role.create` | role | — | — | `scopeType` (when scoped) |
| `role.update` | role | — | when the change is a permission | `change`: `renamed`, `description-changed`, `permission-added`, `permission-removed`, `scope-type-changed`; `scopeType` for the last |
| `role.archive`, `role.unarchive` | role | — | — | — |
| `role.assign` | assignment | the assignee | — | `roleId`; `expiresAt` when it expires; the scope in the envelope's scope field |
| `role.assignment.revoke` | assignment | the assignee | — | `roleId` |
| `role.assignment.expiry.change` | assignment | the assignee | — | `roleId`; `fromExpiresAt`, `toExpiresAt`, each when present |
| `permission.registered`, `permission.dormant`, `permission.returned`, `permission.declaration.expanded` | permission | — | the permission | `moduleId` (absent for Core) |
| `permission.declaration.narrowed` (**new**) | permission | — | the permission | `moduleId`; `pendingCleared` |
| `permission.pending.refreshed` (**new**) | permission | — | the permission | `moduleId` |

A role created with permissions records `role.create`, then one `role.update` per permission
(`permission-added`), because a record names one permission. The startup records are written with
the `system` actor and the start's correlation id. That same id is on the module records of ADR 0086,
which carry the module versions.

### 7. The consistency check (ADR 0080 §6)

It also counts roles with no `role.create`, assignments with no `role.assign`, and permission records
with no `permission.registered`. The tables are new and empty when migration 0018 creates them, so
they need no baseline.

### 8. A prerequisite for task 16: an operator's way back from suspended permissions

**Before any authorization decision reads a permission record** (task 16), a working,
independently authorized operator mechanism must exist to return a permission from `dormant` or
`pending_review` to `active`. **This is a precondition of task 16, not a follow-up.**

Why: §3 lets one start with a different registry make permissions dormant, Core's included. A
rollback to an older Core, an empty module mount, or a misconfigured instance can each do it. Once the
evaluator honours the records, that suspends access. It can suspend the very permission
(`core.authorization.roles.manage`) that 0076 §11's review needs, and nobody could then administer the
installation through the product.

**What the mechanism must be:**
- **Independent of what it repairs.** Authorized by the operator's host access, the authority
  migrations and the initial-owner command already rest on, never by a permission that may be
  suspended. It is not a product account, and it is not the platform-owner bypass, which ADR 0077
  retires (task 27b) and which must not become a dependency.
- **Registered permissions only.** It reactivates a permission only while the current registry
  declares it; a permission still missing stays `dormant`.
- **Limited, and never blocked by a wider declaration.** It returns a permission to `active` **under
  what its approved and currently registered declarations have in common** (§2's rule for a mixed
  change), so access is at most what was approved. Whatever the current declaration adds (an
  `implies` target, a scope type, a looser baseline) stays pending as an expansion, for an
  administrator under 0076 §6. A wider current declaration therefore never keeps the permission
  suspended, even when it is the permission a review needs. It never creates a grant, assigns or edits
  a role, or approves an expansion, so it cannot give anyone access they did not already hold.
- **The host operator, not the runtime role.** It connects with the host's migration (owner)
  credential, never through the API or the runtime role. Code holding only the shared runtime role,
  modules included, cannot make an attributed reactivation: the capture function accepts
  `permission.reactivate` only from the owner role's session, and records any other return to
  `active` as unattributed.
- **Audited.** Each return is `permission.reactivate` (0076 §9), with the `operator` actor and the
  compatibility facts of 0076 §11 in its metadata, in the transaction that changes the record. A
  return whose record cannot be written changes nothing.
- **Durable.** It needs no platform owner, so it stays usable after task 27b retires the bypass.
- **Not a large subsystem.** A Core CLI command over the records, in the style of the other operator
  commands. Its one database change: migration 0018's capture function describes a permission
  record's return to `active` by nothing yet (§4), so the command's task adds a migration teaching it
  `permission.reactivate` for that change, with the function's new digest.

**The sequence conflict.** The plan's recovery (task 25) and last-administrator safeguards (task 26)
come after task 16. Neither exists when task 16 would start reading records. The platform-owner bypass
does exist then, but it ends at task 27b, and relying on it would tie record safety to the path ADR
0077 removes. **Resolved (approved by the maintainer): task 15a**, a separate pull request between
tasks 15 and 16, builds this command: it lists the records, returns eligible ones to `active`, and
leaves the rest waiting. **Task 16 does not activate permission-record enforcement until task 15a is
implemented and verified.** Task 25's host-verified recovery must later restore administration
whatever the records' state, and the command stays available after task 27b.

### 9. Rolling back from migration 0018

Shown with the earlier release's own code (pre-PR `main`, `8359e25`), against a database this
release migrated and used, by `core/tests/earlier-release-0018.integration.ts`:
- **It runs.** Its whole API starts and is ready. Its grant changes carry their own records, and it
  writes none of the four tables, so nothing in them changes unrecorded.
- **Its own checks.** Its protection check passes, because it checks only what it knows; it does not
  see 0018's triggers, so while it runs nothing checks them. Its sealer seals, and its verifier finds
  the chain intact (records are checked by their hashes, whatever their action), though its
  consistency check counts none of 0018's tables. Its Doctor fails
  `database.privileges` and `database.owner-rights`, naming 0018's objects.
- **It cannot migrate.** Its `migrations:apply` refuses (`MIGRATION_UNKNOWN_APPLIED`) and changes
  nothing.
- **Its provisioning** revokes every runtime grant on the four tables and leaves their triggers.
  deploy/README.md already says never to run an earlier image's provisioning against a migrated
  database. This release's startup comparison then fails, logs, and retries.
- **Rolling forward** with this release's `migrations:apply` restores the privilege manifest exactly.
  The comparison then finds nothing to change, the protection check and every database-role check
  pass, every record is sealed, the chain verifies, and nothing is inconsistent.

**Supported, and not.** As for every migration, the supported ways back are restoring the backup taken
before the upgrade, or rolling forward (deploy/README.md). Running the earlier image against the
migrated database is tolerated, as shown above, but it is not a supported rollback. Running its
provisioning there is an unsupported configuration. Nothing in this release is weakened to make
either work.

## Consequences

- Task 16's evaluator can read records whose state is right from the first startup. A permission
  that went missing stays out of effect, even before any review routes exist.
- A start can succeed with its records not yet written. That is acceptable only until task 16. The
  evaluator must then treat a permission with no record as not authorizing.
- Task 17 adds the review actions (reactivate, keep dormant, start fresh, accept an expansion), the
  §6 rules, the grant changes of §5, and their migration.
- A single start with a different registry, such as a rollback or an empty module mount, can make
  permissions dormant, Core's included. Task 16 does not enforce the records until task 15a's operator
  command (§8) is implemented and verified.
- One more capture function, and four more audited tables. The digest pinned for the new function
  changes only through a later migration.

## Alternatives

- **Seed only, and leave the state changes to slice 4.** Smaller, but access to a reinstalled
  module's permissions would come back without review between tasks 16 and 17. Rejected by the
  maintainer.
- **Refuse to start until the records are written.** Stricter, but an image started ahead of its
  migration would stay down. Not needed while nothing reads them. Rejected by the maintainer.
- **Seed in the migration.** A migration cannot see the registry, which needs module discovery.
- **Hold a mixed change entirely, as an expansion.** The narrowed part would then stay in force while
  the module no longer declares it.
- **Extend an earlier capture function** instead of adding one. That changes a function whose digest
  is pinned, and buys nothing.
