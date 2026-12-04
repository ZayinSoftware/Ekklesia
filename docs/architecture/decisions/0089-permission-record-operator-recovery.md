# 0089: The host operator returns a suspended permission record to active with a CLI command, under the intersection, attributed only in the owner role's own session

- Status: Accepted
- Extended by: [0093](0093-permission-review.md) §2, §4, and §5: the same host command, under the same
  owner transaction, gains `--start-fresh` and `--accept-expansion` for named permissions.
- Amended by: [0096](0096-relationship-grants-in-the-module-transaction.md) §7: a reactivation never approves the relationship-grant flag, and its preview
  says whether relationship grants are dropped or left pending; the commands need migration 0023.
- Date: 2026-11-22 (revised on 2026-11-23 after review: what the append locks, what is tested, and
  the unconverted single-role case; accepted by the maintainer on the reviewed implementation at
  `8fe64dd`)
- Implements [0087](0087-role-and-permission-record-storage.md) §8 (Stage 2 implementation plan, task
  15a), and settles what §8 leaves open. Amends [0080](0080-security-audit.md) §3 (the
  `permission.reactivate` metadata) and §5 (the permission-record table's capture of a return to
  `active`). Everything else in 0087 and 0080 stands.
- Related: [0076](0076-roles-grants-and-effective-authorization.md) §9 and §11 (the action and its
  compatibility facts), [0084](0084-database-roles-migration-authority-and-module-trust.md) (the owner
  and runtime roles), [0077](0077-administrative-authority-without-a-permanent-owner.md) (the bypass
  this must outlive).

## Context

ADR 0087 §8 makes an operator's way back from suspended permission records a precondition of task 16.
It fixes what the mechanism must be: authorized by host access, registered permissions only, under
what the approved and current declarations have in common, `permission.reactivate` with the
`operator` actor in the change's transaction, never through the runtime role, and needing no platform
owner. It leaves these questions open:

1. **The command.** What it is called, what it selects, and how an operator sees what it would do.
2. **How the database knows the owner.** 0087 §8 says the capture function accepts
   `permission.reactivate` "only from the owner role's session". The function runs as the invoker, at
   commit. `current_user` changes with `SET ROLE` and inside a `SECURITY DEFINER` function, so it does
   not identify who connected.
3. **What the record carries.** 0076 §11's compatibility facts, within the audit store's limits:
   identifiers, enumerations, counts, and booleans, and at most 16 metadata keys.
4. **How it meets the startup comparison**, which writes the same table at every API start (0087 §3).
5. **What the release before it does** against a database migrated with this one.

## Decision

### 1. Two commands, explicit selection

```sh
pnpm permissions:records                                    # list, read-only
pnpm permissions:reactivate -- --permission <permission-id> # one or more
pnpm permissions:reactivate -- --module <module-id>         # a module's suspended records
pnpm permissions:reactivate -- --core                       # Core's own suspended records
# any of these with --dry-run: plan and check everything, change nothing
docker compose run --rm migrations node core/dist/cli/permission-records.js --reactivate --core
```

- **The listing** shows every record that is not plainly `active` (dormant, pending review, or active
  with an expansion pending), and what recovery would do with each against the current registry.
- **The selection is always named.** `--permission` names one record. `--module` and `--core` take
  that owner's records that are not active, and its declared permissions that have no record yet.
  **There is no "everything".**
- **Output** names permission ids, states, baselines, and counts. It never prints a description, a
  scope type, an `implies` target, SQL, a driver message, or a credential.

### 2. Authorized by host access, checked by the database

- **The connection** is the owner's, by the migration commands' rule (ADR 0084):
  `EKKLESIA_MIGRATION_DATABASE_URL`, else `DATABASE_URL` in single-role mode. A URL naming the runtime
  role is refused before connecting.
- **The database decides who connected.** Inside the transaction, before anything is written, the
  command checks that `session_user` is the role owning `ekklesia_core_permission_record`. Otherwise it
  is refused (`PERMISSION_RECOVERY_NOT_OWNER`), and nothing is written. The runtime role can write that
  table, because the startup comparison runs as it, so the check must be in the database session, not
  only in the URL.
- **`session_user`, not `current_user`.** `session_user` is the role that logged in. `SET ROLE` and a
  `SECURITY DEFINER` function change `current_user` and never `session_user`. Only a superuser can
  change it (`SET SESSION AUTHORIZATION`). The owner role is a login role that owns every Core object
  directly (ADR 0084 P1a), so "logged in as the table's owner" is "the host operator's migration
  credential".
- **No product authority.** It needs no Account, session, role, grant, permission, or platform owner,
  and does not consult the evaluator or the bypass. It therefore stays usable after task 27b.
- **Migration 0020 must be applied.** Without it, every return to `active` would be recorded as
  unattributed, so the command refuses (`PERMISSION_RECOVERY_NOT_MIGRATED`).

### 3. The algorithm

For each selected permission, against the records read under the lock (§5) and the registry the
command composes from Core and the installed modules, as the API composes it: `discoverModules`, then
`composePlatformPermissionRegistry` (an invalid registry refuses everything), then
`composeObservedPermissions`. Disabled and blocked modules are included, as at startup.

| The record | The current registry | Result |
| --- | --- | --- |
| `dormant` or `pending_review` | declares it | **reactivated** (below) |
| `active` | declares it | nothing (an expansion pending on it is an administrator's, task 17) |
| any | does not declare it | nothing: it stays as it is |
| none | declares it | nothing: the next API start records it `active` |
| owned by another module than the declaration | declares it | refused (cannot happen through discovery) |

**Reactivated** means, with the approved declaration *A* and the current one *C*:

- the **active declaration** is what *A* and *C* have in common, by the startup comparison's own rule
  (0087 §2): the scope types and `implies` targets in both, and the stricter baseline. When that is
  *A*'s meaning exactly, *A* is kept as it was approved, with its description and module version.
  Otherwise the common part replaces it, as a narrowing does;
- the **pending declaration** is *C* if *C* still adds anything to the active one (a scope type, an
  `implies` target, a looser baseline), and none otherwise;
- the **state** is `active`.

So access is never more than *A*, nor more than *C*. A wider *C* never keeps the permission
suspended, and nothing in it is approved. The result is a **fixed point** of the startup comparison:
a start with the same registry straight afterwards writes nothing. The recovery never creates a grant,
assigns or edits a role, approves an expansion, or changes a record outside the selection.

### 4. The capture boundary (migration 0020)

Migration 0020 replaces 0018's capture function with one that adds a single branch. Every other branch
is unchanged, and the function keeps its name, owner, grants, and triggers. A permission record's
`UPDATE` from `dormant` or `pending_review` to `active` is described when, and only when:

- the transaction lists `permission.reactivate` for that permission (its target and permission);
- **`session_user` is the table's owner**;
- the approved declaration **does not widen**: its scope types and `implies` are subsets of the old
  ones, and its baseline is no looser;
- it changes only the state, the approved declaration, and the pending declaration.

That one record describes all three column groups for that transition. Any other return to `active` is
`database.change.unattributed`, as under 0018:
- one by the runtime role, even with a forged record;
- one in a session that `SET ROLE` to the owner;
- one made inside an owner-owned definer function;
- one that widens what was approved;
- one described by another action.

The new digest is pinned and recorded in the migration (ADR 0080 §6, layer 2), as migration 0016
recorded the append function's.

**A limit, stated:** the runtime role can still append a `permission.reactivate` record of its own,
with the `operator` actor, as it can append any record (0080's trusted-runtime limit). What it cannot
do is make one describe a change: its record always stands beside a `database.change.unattributed` for
the change it made, and the chain shows both.

### 5. Serialized with the startup comparison

- **One `READ COMMITTED` transaction**, under the `SHARE ROW EXCLUSIVE` lock on the record table that
  the startup comparison takes (0087 §3). That mode conflicts with itself, so the two never
  interleave, and whichever comes second reads what the first committed. Different API instances with
  different registries serialize the same way.
- **Order inside it:** the owner and migration checks, the lock, the read, every record's update, then
  one `permission.reactivate` per permission. Appending a record is a plain insert, and the sealer links
  records later, so an append holds nothing another writer waits on. The only waits are for the table
  lock and for a record row another transaction holds, such as a role-store change reading it
  `FOR SHARE`.
- **A lock timeout** (10 seconds by default): an instance comparing at startup, or anything else holding
  the table, makes the command refuse with `PERMISSION_RECOVERY_BUSY`, changing nothing. A deadlock or
  serialization failure, should one occur, is reported the same way; only the lock timeout is
  exercised by a test. Running it again is safe.
- **All or nothing.** A failure anywhere, including an audit record that cannot be written, rolls back
  every change. A repeat finds the permissions active and writes nothing, so a retry never duplicates
  a record.
- **A start's retry that read the records before a recovery stops.** Its guard sees the records
  changed since its first attempt (0087 §3) and stops as superseded. A stale observation therefore
  cannot undo a recovery by retrying.
- **Recovery is not sticky.** A later start whose registry does not declare the permission makes it
  `dormant` again, recorded, by 0087 §3's rule that one start decides. The operator must fix the
  cause (the module mount, the image) before recovering, and run the command with the same image and
  module mount as the API (deploy/README.md).

### 6. The record

`permission.reactivate`: category `authorization`, retention `administrative`, the `operator` actor
with authority `operator`, the permission as target and permission, the command's correlation id. Its
metadata, at most 16 keys:

| Key | Kind | Meaning |
| --- | --- | --- |
| `moduleId` | identifier | the owner; absent for Core |
| `fromState` | enum | `dormant` or `pending_review` |
| `approvedBaseline`, `currentBaseline` | enum | the approved and the current baselines. The active one is the stricter |
| `scopesDropped`, `impliesDropped` | count | approved, no longer declared: removed |
| `scopesPending`, `impliesPending` | count | declared now, never approved: left pending |
| `descriptionChanged` | boolean | the current description differs from the approved one |
| `approvedVersion`, `currentVersion` (or `…Sha256`), `approvedBuild`, `currentBuild` (or `…Sha256`) | identifier | the module versions, carried as `module.discovered` carries them; absent for Core |
| `roles`, `grants`, `assignments` | count | the roles listing it, and the live grants and role assignments holding it: what the reactivation lets authorize again once task 16 reads the records |

A narrowing (anything dropped, or a stricter current baseline) and a pending expansion (anything
pending, or a looser current baseline) follow from these, so they are not recorded separately. No
description, scope type, or `implies` target is recorded.

### 7. Rolling back from migration 0020

Shown with the earlier release's own code (pre-PR `main`, `5f5dcb4`), against a database this release
migrated and in which it recovered Core's administrative permission, by
`core/tests/earlier-release-0020.integration.ts`:

- **It runs.** Its API starts and is ready. Its own startup comparison, with the same registry, leaves
  the recovered record as it is.
- **Its protection check fails** on the replaced function, whose digest it does not know
  (`function-changed`, `digest-changed`). Its **sealer stops** (`integrity-failed`): records are
  written, not sealed, until rolling forward. Its verifier finds the chain intact.
- **Its Doctor's privilege checks pass**, because 0020 adds no object and no privilege.
- **It cannot migrate.** Its `migrations:apply` refuses (`MIGRATION_UNKNOWN_APPLIED`).
- **It has no recovery command.** A permission it makes dormant waits for this release.
- **Rolling forward** applies nothing new. Every check passes, every record is sealed, the chain
  verifies, and nothing is unattributed.

As for every migration, the supported ways back are the pre-upgrade backup or rolling forward.

## Consequences

- Task 16 may start reading permission records once this is merged and verified (0087 §8, the plan).
- An installation whose start suspended Core's own permissions can be repaired at the host, whatever
  the product's state, and without the bypass.
- **Single-role mode has no boundary here.** When one role is both owner and runtime, the API's role is
  the table's owner, so code running as it could make an attributed reactivation. That covers
  development and CI, and an installation not yet converted to the database roles (ADR 0084), whose
  API still connects as the role that owns everything. The split roles of the reference deployment
  are what separate them.
- One capture function changed, through a migration. The pinned digest changes with it, and an older
  release's sealer stops until rolling forward (§7).
- Today, Core's administrative permission is `core.authorization.grants.manage`.
  `core.authorization.roles.manage`, which 0076 §11's review needs, is registered by task 17. The
  command treats every Core permission alike.

## Alternatives

- **An HTTP route, or a permission for recovery.** It would depend on the authorization it repairs.
- **Recover every suspended record by default.** It would silently undo deliberate removals. Each
  owner or permission is named instead.
- **Approve the current declaration.** It would let a module's upgrade widen access through the
  operator. Accepting an expansion stays an administrator's decision (0076 §6, task 17).
- **Identify the owner by `current_user`, or by the role's membership.** `SET ROLE`, or a definer
  function, would let the runtime role pass. Membership in the owner role is not the migration
  credential.
- **Refuse the runtime role's forged `permission.reactivate` in the append function.** It would
  change the one function every record goes through, for one action, and the forged record already
  stands beside the unattributed change it cannot describe.
- **A separate lock or table for recovery.** The startup comparison's own lock already serializes
  both, and a second mechanism could interleave with it.
