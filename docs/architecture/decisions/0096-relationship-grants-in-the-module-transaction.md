# 0096: Modules write relationship grants in their own Database ABI transaction, of permissions an administrator approved for them

- Status: Accepted
- Amended by [0153](0153-a-database-user-for-each-module.md) §4 (2026-12-28): Core's writes here become database
  functions that take the module from the session. What a module calls and gets back is unchanged.
- Amended by [0156](0156-modules-say-what-they-know-about-people.md) §3 (2026-12-28), once it is built: that somebody belongs to a record
  class whose links to people are sealed never becomes a grant.
- Date: 2026-11-25 (one pull request, after #253's fix in its own; the maintainer chose: a Core
  migration, 0023, with the module as the records' actor and a capture rule of its own; the
  `relationshipGrantable` flag as part of the **reviewed** declaration, a new permission's flag held
  until accepted; expected refusals returned as results, in a savepoint of Core's, so the module
  decides what to commit; and the whole as task 18c's own pull request; revised after independent
  review of #259: the transaction's **actual** isolation and access mode judged, not its `BEGIN`; a
  registration that approves the flag never described; and the earlier-release suites this
  migration retires from the current tree run by a version-pinned historical runner).
  Accepted by the maintainer on 2026-11-25 on the reviewed implementation at `ed24911` (PR #259),
  after independent re-review found the three review findings resolved, with these limitations
  accepted as documented below:
  - **Rollback:** an earlier release does not enforce the reviewed relationship-grant capability,
    and its audit sealer stops on the two replaced function digests until roll-forward. Rolling back
    is not authorization-equivalent: operators assess and revoke inappropriate relationship grants
    first (§9, `deploy/README.md`).
  - **Locks held to the module's commit:** a grant holds the permission record table's `SHARE`
    lock, so a long module transaction after a call delays the startup comparison and the operator's
    recovery; two modules taking references' locks in opposite orders can deadlock, and one gets
    `unavailable` (§3, *Consequences*).
  - **The trusted-module boundary:** Core's statements share the module's session (0050, 0084), so a
    module that changes its own session's settings in the same transaction could disturb them
    (*Consequences*). The transaction's isolation and access mode are read as they are (§3).
  - **`permission.reactivate`** cannot record the flag, at the audit store's 16 metadata keys; its
    preview shows it, and a reactivation never approves it (§7).
  - **Historical compatibility:** five earlier-release suites skip themselves in the current tree
    and run, as they were, through the version-pinned runner (`pnpm test:historical-compatibility`).
    Their success is historical evidence only: it is not evidence that the current release's
    authorization was tested against those schemas (§9).
  - **No expiry:** a relationship grant lasts until its module revokes it (§4).
- Implements [0076](0076-roles-grants-and-effective-authorization.md) §4's relationship grants and §9's
  `grant.relationship.create` and `grant.relationship.revoke` (slice 5, part c; Stage 2
  implementation plan, task 18c).
- §3's use for a second service, accepting an uploaded file, added by: [0139](0139-large-uploads-in-pieces.md) §4
- **Amends:**
  - [0050](0050-module-database-abi-v1.md): Core may run its own statements inside a module's open
    ABI transaction, in a savepoint it names, for this service only (§3). The ABI a module sees does
    not change.
  - [0076](0076-roles-grants-and-effective-authorization.md) §11 and
    [0087](0087-role-and-permission-record-storage.md) §2: `relationshipGrantable` is part of a permission's
    approved declaration. A new permission's flag is held pending; turning it on is an expansion,
    turning it off a narrowing (§7).
  - [0089](0089-permission-record-operator-recovery.md) and [0093](0093-permission-review.md): a reactivation
    never approves the flag; accepting an expansion does. Both previews show it, and
    `permission.declaration.accept` records it, in a version 2 (§7).
  - [0090](0090-the-evaluator-decides-from-permission-records.md) §2: a relationship grant counts only
    while its own permission's approved declaration allows relationship grants (§7).
  - [0080](0080-security-audit.md) §5 and §6: a relationship grant's row is described only by its
    module's own records, and the verifier accepts `grant.relationship.create` as its creation (§6).
  - [0095](0095-scope-directory-and-scoped-delegation.md) §3: restoration counts no relationship grant
    of Core's management permissions, which can never be approved for them (§7).
  - [0074](0074-account-and-person-boundary.md): the identifier fragment `relationship_grantable` is
    authorization metadata, not person data (§5).
- Amended by: [0143](0143-modules-are-installed-from-the-dashboard.md) §6: while a change of modules
  isn't decided yet, a module's grant or revocation waits.
- Builds on #253's fix (PR #257, merged as `0d8fd13`): a grant's record holds a scope of at most 200
  characters.
- One Core migration (0023), two new audit actions, one new action version, and an optional runtime
  service. No manifest version: manifest 10 already declares `relationshipGrantable`.

## Context

0076 §4 makes relationship grants usable by modules: direct grants a module creates and removes
because of a relationship it owns, such as "on the youth team, so may read the youth roster". The
grant must change **with** the relationship: a roster row and the access it implies commit together or
not at all. The source kind `relationship` has existed since migration 0001, and the generic grants
API has always refused it (ADR 0013), but nothing let a module write one.

Writing one inside a module's transaction raises questions that no earlier decision answered:

- **Whose transaction?** The module's ABI transaction (0050) is on a connection Core lent it. Core's
  own stores open transactions of their own, which cannot be atomic with the module's.
- **Who is asking?** A module must reach only its own permissions and its own grants, so its identity
  must not come from anything it passes.
- **Which permissions?** 0076 §4 says "only for permissions declared `relationshipGrantable`, which an
  administrator sees before activation". A module's manifest alone must not approve it.
- **What is recorded?** The security audit's capture triggers (0080 §5) attribute a change to a Core
  service record. A module's write needs a record naming the module, and must not satisfy any other
  record's attribution.
- **What when a rule refuses?** A module may want to keep its relationship and report why the access
  was not given, or roll everything back.

## Decision

### 1. In brief

A module on the Database ABI receives `services.relationshipGrants`, bound to it. Inside its own
transaction, it calls `grant` or `revoke`. Core runs its writes and their records **on the same
connection, in a savepoint of Core's**, so they commit or roll back with the module's work. A rule that
refuses, or a lock that cannot be had in time, returns a result and leaves nothing of Core's; anything
else throws a sanitized error. Only a permission whose **approved** declaration allows relationship
grants can be granted, and the grant counts only while it still does.

### 2. The service

```ts
interface ModuleRelationshipGrants {
  grant(transaction, { account, permission, scope?, sourceRef }):
    Promise<{ outcome: "granted"; created: boolean }
          | { outcome: "refused"; reason: "permission-suspended" | "not-relationship-grantable"
                                         | "scope-not-accepted" | "account-not-found" }
          | { outcome: "unavailable" }>;
  revoke(transaction, { sourceRef, permission? }):
    Promise<{ outcome: "revoked"; revoked: number } | { outcome: "unavailable" }>;
}
```

- **Where:** `services.relationshipGrants`, present for a module whose manifest declares
  `database: { abi: 1 }`, on a Core that provides it. It is optional in the contract, so a module
  detects it rather than assuming it (the template answers `501` without it). A legacy-facade module
  has no ABI transaction and receives none.
- **Identity:** each module's service is created by Core at startup with that module's id. Nothing in a
  request names a module, and the transaction must be one Core created for the same module (§3).
- **The request:** `account` is an Account id exactly as Core's account contracts give it;
  `permission` one of the module's own (its namespace); `scope`, when given, a typed scope of the
  permission; `sourceRef` the module's own key for the relationship, 1 to 128 characters, with no
  control characters and no surrounding whitespace. Anything else, an unknown key included, is a
  programming error.
- **Errors** are one sanitized class, `ModuleRelationshipGrantError`, with a stable `code` and a static
  message, recognized by `isModuleRelationshipGrantError` (0049):
  - `MODULE_RELATIONSHIP_GRANT_REQUEST_INVALID`: the request is malformed, before anything is sent;
  - `MODULE_RELATIONSHIP_GRANT_TRANSACTION_INVALID`: not an open, idle, `read committed` read-write
    transaction of this module's (§3);
  - `MODULE_RELATIONSHIP_GRANT_FAILED`: anything else, a record that could not be written included.
    Nothing of Core's was kept; if that could not be ensured, the transaction can no longer commit.

  No error, result, record, log line, or explanation ever carries a source reference.

### 3. Core's work in the module's transaction (amends 0050)

- **One physical transaction.** Core's statements run on the module transaction's own connection, in a
  savepoint Core names (`ekklesia_core_savepoint_<n>`), with the same machinery as a module's own
  savepoint. The grant, its record, and the module's relationship therefore commit together, and roll
  back together with the module's transaction, or with any savepoint of the module's that encloses the
  call.
- **Which transactions.** Only an executor Core created for this module that is a transaction, a
  savepoint, or an account event handler's transaction. The module's base executor, a fenced
  executor's own (each of its statements is a transaction of its own), another module's transaction, a
  finished one, and any other object are refused before anything is sent.
- **In what state.** The scope must be open, usable, and **idle**: no statement or savepoint of the
  module's in flight through it. While Core works, the scope is inactive, so nothing the module sends
  interleaves with Core's statements, and the call counts as outstanding work: a module that forgets to
  await it has its transaction rolled back (`MODULE_DATABASE_SCOPE_WORK_OUTSTANDING`).
- **`read committed` read-write only, as the transaction actually is.** Core's writes lock, then read
  what is committed; under `repeatable read` or `serializable` the read would come from the
  transaction's older snapshot, and a read-only transaction cannot write. A module can change both
  after `BEGIN`, in SQL (`SET TRANSACTION`, `SET LOCAL transaction_isolation`, or a read-only
  savepoint), so Core never judges how the transaction began. Once its savepoint is open, and so
  while the scope is Core's alone and nothing of the module's can change them, Core reads
  `transaction_isolation` and `transaction_read_only` on that connection (through `pg_catalog`, so
  the module's `search_path` cannot stand in for them). Anything but `read committed` and read-write
  is refused, `TRANSACTION_INVALID`, before anything is locked or written. A transaction begun
  otherwise and changed to `read committed` read-write is accepted: what it is decides.
- **Undo.** If Core's work fails, it is rolled back to Core's savepoint and the module's transaction
  stays usable. If even that undo fails, the transaction is marked so the module cannot commit it.
- **Bounded waits.** Core sets `lock_timeout` to 10 seconds, the bound every grant already has on the
  permission record table, for its own work only, and restores the module's own setting afterwards. A
  wait past it, a deadlock, a serialization failure, or a cancelled statement returns `unavailable`.
- **Locks, held to the module's commit:**
  - an advisory lock per (module, source reference), so a revocation waits for a concurrent grant
    under the same reference, and sees it;
  - the grant store's own equivalence lock, so an operator's revocation of the same grant serializes
    with it, taken in one order when a revocation covers several;
  - for a grant, `SHARE` on the permission record table, as every grant takes it (0091 §5): the
    startup comparison and the operator's recovery wait for the module's commit.

  Keeping the module's transaction short after a call is the module's part (the guide says so).
- **Trust.** This is the trusted-module boundary of 0050 and 0084, unchanged: a module already runs
  in the API process with the runtime role's privileges. The service gives it no SQL of Core's and no
  Core executor, only the two calls.

### 4. Writing and revoking

**`grant`**, in order, inside Core's savepoint:

1. The scope fits a grant's record (200 characters, #253), checked before anything is sent.
2. The locks of §3.
3. The permission's record exists, belongs to this module, and its **approved** declaration allows
   relationship grants. Otherwise `not-relationship-grantable`: no record is no approval.
4. Neither it nor anything it implies is suspended (0076 §11, 0091 §5). Otherwise
   `permission-suspended`.
5. A scope is typed, has an identifier, and is of a type the approved declaration accepts and an
   installed module owns (0095 §6). Otherwise `scope-not-accepted`.
6. The Account exists. Otherwise `account-not-found` (also when it is deleted concurrently).
7. An effective equivalent already exists (same Account, permission, scope, and reference): `granted`,
   `created: false`, and nothing is written. Otherwise the grant and its `grant.relationship.create`
   record are written.

**`revoke`** revokes every unrevoked grant the module holds under the reference (or only one
permission's), one `grant.relationship.revoke` record each, and returns how many. It is never refused
by a rule: it works whatever the permission's state or approved declaration now is. It reaches only
the module's own namespace.

- **No expiry.** A relationship grant lasts as long as its relationship. The grant store refuses to
  change one's expiry (`AUTHORIZATION_GRANT_SOURCE_KIND_INVALID`), and refuses to create a grant of the
  relationship kind at all: only this service creates one. The generic grants API is unchanged
  (ADR 0013).
- **Removing a relationship.** The module must not commit a removal while the access stays: unless
  `revoke` returns `revoked`, it rolls the removal back too. The template's worked example does this.
- **Account deletion** removes the Account's grants, relationship grants included, as before. The
  module removes its own side through its account events (0075).

### 5. Storage (migration 0023)

- A relationship grant is a grant row with `source_kind = 'relationship'`, `source_ref =
  '<module id>:<source reference>'`, and the module as its creating, and its revoking, actor
  (`created_by_actor_type = 'module'`, `created_by_actor_id = '<module id>'`). The two actor checks
  admit `module`, and a partial index on `source_ref` serves revocation by reference.
- A permission record gains `approved_relationship_grantable` (not null, false by default) and
  `pending_relationship_grantable` (null). The pending flag is read only while a declaration is
  pending, and null reads as false; no constraint ties it to the pending columns, so a release that
  does not know it can still clear or replace a pending declaration. **Every existing record is
  false:** approval is never inferred from a module's installed manifest.
- `relationship_grantable` is added to the person-data boundary's allowed fragments (0074): it names a
  kind of grant, not a relationship between people, and holds a boolean.

### 6. Records and capture (amends 0080 §5, §6)

- **`grant.relationship.create` and `grant.relationship.revoke`** (version 1): target the grant,
  subject the Account, permission required, the scope when it fits the record, no metadata, and the
  **module as actor** (`{ kind: "module", id }`), never `system`.
- **The writer lists the acting module** in the change a record describes, so a capture trigger can
  tell which module described it.
- **The grant table's capture function** (migration 0021's, replaced by 0023):
  - A relationship grant's insert is described only by `grant.relationship.create` naming that grant,
    recorded by the module whose namespace its reference carries, with that module as the row's
    creating actor.
  - Its revocation is described by that module's `grant.relationship.revoke` naming it, changing
    nothing but the revocation columns; or by an operator's or Core's `grant.revoke` naming it (the
    start-fresh purge), also for an earlier release's row with no reference at all. Its deletion, by
    `grant.revoke`.
  - Nothing else describes a change to it. An explicit grant keeps 0021's rules exactly, and no
    relationship record describes an explicit grant.
- **The permission record table's capture function** (0022's, replaced by 0023) covers the flag:
  - a registration (`permission.registered`) is described only if it does not approve the flag;
    holding it pending is the only way a new permission declares it;
  - a reactivation may only narrow it;
  - an acceptance takes exactly the pending one (a missing one is false);
  - anything else may only clear it.
- **Both new function digests** are recorded and pinned (0080 §6, layer 2).
- **The verifier's heuristic** `grantsWithoutCreation` accepts `grant.relationship.create` as a
  relationship grant's creation.

### 7. The reviewed flag (amends 0076 §11, 0087 §2, 0089, 0090 §2, 0093, 0095 §3)

- **Part of the approved declaration.** Comparisons, narrowings, and acceptances treat it like a scope
  type: allowing relationship grants is wider than not.
- **At registration:** a new permission's declaration is approved at once, as 0076 §11 requires,
  except the flag, which is held as a pending expansion until the host operator accepts it. So it is
  visible before it takes effect: in the review's declarations and changes (`relationshipGrantable`:
  `same`, `added`, or `removed`), in `pnpm permissions:accept-expansion`'s preview, and in the
  recorded acceptance (`relationshipGrantsAdded`).
- **Afterwards:** a module declaring it for an existing permission is an expansion, held for review; a
  module no longer declaring it is a narrowing, applied at once. A reactivation keeps it only if both
  the approved and the current declaration have it, and never approves it; its preview says whether
  relationship grants were dropped or are left pending. Its `permission.reactivate` record does not:
  that record is already at the audit store's 16 metadata keys with both module versions, and a
  reactivation can only keep or drop the flag, never approve it.
- **In every decision:** a relationship grant counts only while its **own** permission's approved
  declaration allows relationship grants; what that permission implies follows it. Otherwise:
  - the evaluator gives the near miss `relationship-not-approved`;
  - holdings and explanations omit it;
  - a review's impact counts it under `ineffective.relationshipNotApproved`;
  - restoration (0095 §3) never counts one of Core's management permissions, which no module can
    grant and no review can approve, so `relationshipOnly` is always 0.

  The grant itself is kept, never revoked or deleted by a narrowing, and counts again if the flag is
  approved again.
- **Never delegable.** A relationship grant is never authority to hand on (0076 §6), whatever it
  implies, and only a module's own permissions can be granted this way: never Core's management
  permissions.

### 8. The template's worked example

`templates/module`'s boards gain members (migration `0004`): `PUT /boards/:boardId/members/:accountId`
inserts the membership and grants `example.notes.read` at the board, keyed by the membership's id, in
one transaction, and rolls the membership back unless Core granted it. `DELETE` deletes it and revokes
that grant, and rolls the removal back unless Core revoked it. Both are guarded by a new permission,
`example.boards.members.manage`, at the board. `example.notes.read` declares `relationshipGrantable`.

### 9. Compatibility, upgrade, and rollback

- **Contracts:** additive. `services.relationshipGrants` is optional; the request, result, and error
  types are new; the Module SDK re-exports them.
- **Upgrade from 0.2.8:** the two widened actor checks are the first change to a 0.2.8 table since
  0.2.8, listed as allowed in the upgrade test with their rollback stance. 0.2.8 writes those columns
  and never reads them back. The fixture's one relationship grant (of `signage.view`, which Signage
  0.2.0 does not declare relationship-grantable) **no longer counts**: three of its 0.2.8 decisions
  change from allowed to denied. No released route could create it.
- **Apply 0023 before starting this release.** Its evaluator reads the flag with every decision, so an
  image started before the migration fails every decision closed (a sanitized `503`, never a wrong
  answer), and its startup comparison fails, logs, and retries, until 0023 is applied. The operator's
  recovery commands read and write the flag too, and say so on an older database
  (`PERMISSION_RECOVERY_NOT_MIGRATED`).
- **The release before this one on a database migrated to 0023**
  (`core/tests/earlier-release-0023.integration.ts`):
  - It starts. Its startup comparison keeps every approved flag, and clears pending declarations
    without touching the pending flag, which nothing reads then. Its changes are all described.
  - Its protection check reports the two replaced capture functions, so its sealer refuses to seal
    until this release rolls forward. Its verifier finds the chain intact, relationship records
    included, but counts relationship grants as having no record of their creation (a heuristic).
    Its Doctor's privilege checks pass. Its `migrations:apply` refuses (`MIGRATION_UNKNOWN_APPLIED`).
  - **It honours every relationship grant, whatever the flag.** Rolling back is audit-compatible, not
    security-equivalent: before rolling back, revoke relationship grants whose permission's flag is
    not approved, or accept that they count again (`deploy/README.md`).
  - Rolling forward again keeps each approved flag, and recovery never approves one.
- **Earlier-release suites this migration retires from the current tree.** The 0018, 0020, 0021,
  and 0022 suites, and task 18b's management-restored suite, drive the current release's
  permission-record code against a database without 0023, which that code now needs. They skip
  themselves in the current tree. `pnpm test:historical-compatibility` runs each **as it was**,
  pinned to two revisions: its source (the last `main` before 0023, `0d8fd13`) and its own
  earlier-release build (`8359e25`, `5f5dcb4`, `41729de`, `4cded82`, `9f52c9b`). It is historical
  verification, kept apart from the current release's (`docs/development/testing.md`, *Historical
  compatibility*).

## Consequences

- **A module can tie access to its own relationships**, atomically: a roster membership and the access
  it implies are never out of step, and the module never handles Core's tables.
- **An administrator decides which permissions a module may grant this way**, and sees it before it
  takes effect. It is withdrawn at once when the module stops declaring it; while the module still
  declares it, nothing un-approves it (a recovery keeps what both the approved and the current
  declaration allow).
- **Every relationship grant is recorded with its module as actor**, and only that module's record
  attributes it.
- **Limits:**
  - A grant holds the permission record table's `SHARE` lock until the module's transaction ends: a
    long transaction after a call delays the startup comparison and the operator's recovery (each
    waits with its own bound). It does not serialize audit appends.
  - Two modules' transactions that take references' locks in opposite orders can deadlock; one gets
    `unavailable`.
  - Core's statements share the module's session. A module that changes its own session's settings
    (its `search_path`, say) in the same transaction could disturb them: the trusted-module boundary
    of 0050 and 0084.
  - The owning module of a relationship grant is its permission's; an explanation shows the grant's id
    and kind, never its reference.
  - A relationship grant cannot expire.

## Alternatives

- **Throw on a refusal.** Rejected by the maintainer: a module may keep its relationship and say why
  the access was not given. Refusals are results; faults still throw.
- **Infer the flag from each module's installed manifest at migration.** Rejected: a manifest is not a
  review. Every existing record starts unapproved.
- **Approve a new permission's flag with the rest of its declaration.** Rejected by the maintainer: a
  module is enabled by default when discovered, so the flag would take effect before anyone saw it.
- **Let Core write in a transaction of its own.** Rejected: the grant and the relationship would not
  be atomic; a crash between them leaves access without its relationship, or the reverse.
- **Record as `system`, or with the module in metadata.** Rejected: 0076 §9 names the module as actor,
  and the capture must tell modules apart.
- **Let the module pass its id.** Rejected: identity comes from Core's binding, and the transaction's
  own module must match it.
