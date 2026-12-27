# 0093: Administrators review suspended and expanded permissions over HTTP and keep them dormant; the host operator reactivates, starts fresh, and accepts expansions

- Status: Accepted
- Date: 2026-11-24 (the split between HTTP and the host, keep-dormant as a record only, and refusing
  start-fresh while implied, chosen by the maintainer). Corrected the same day after independent
  review: the impact counts direct and implied holders (§1), start-fresh requires a `restricted`
  baseline (§4), no raw scope reaches a response (§1), and the diagnostics move to task 19
  (*Consequences*). Accepted by the maintainer on 2026-11-24 on the reviewed implementation at
  `ab1701f`.
- Implements [0076](0076-roles-grants-and-effective-authorization.md) slice 4, part c (Stage 2
  implementation plan, task 17c): §11's review, and §9's `permission.declaration.accept` and
  `permission.dormant.purge`.
- Extended by: [0096](0096-relationship-grants-in-the-module-transaction.md) §7: each review item shows `relationshipGrantable` in every declaration and its
  change; accepting an expansion records `relationshipGrantsAdded` (`permission.declaration.accept`
  version 2).
- Extended by: [0095](0095-scope-directory-and-scoped-delegation.md) §3: each review item
  and each host command's preview also show the Core management the decision restores
  (`managementRestored`), recorded once per host operation as `permission.management.restored`.
- Amended by: [0143](0143-modules-are-installed-from-the-dashboard.md) §8: a suspended permission is
  listed only while its module is installed and something names it, and an owner's approval of a module's
  installation in the Dashboard also approves reactivating the permissions that were active when it was
  removed, which the installer does.
- **Amends:**
  - 0076 §11: who starts fresh and who accepts an expansion (§4 and §5 below).
  - [0089](0089-permission-record-operator-recovery.md): the host command gains two modes that
    remove roles' entries, revoke grants, and approve an expansion.
  - [0080](0080-security-audit.md) §5: the capture function describes an accepted expansion
    (migration 0022).
  - [0091](0091-authorization-administration-and-delegation-rules.md) §5's lock-order statement:
    start-fresh takes row locks after the table lock (§4).
- Builds on 0087 (the records), 0090 (the evaluator), and 0092 (counts, never Account ids). Everything
  else stands.

## Context

ADR 0076 §11 suspends a permission whose module disappears (`dormant`), holds it for review when it
returns (`pending review`), and holds a wider declaration of an active permission as a pending
expansion. A holder of `core.authorization.roles.manage` then sees the compatibility facts and
decides one of four things: **reactivate**, **keep dormant**, **start fresh**, or **accept** the
expansion.

Task 15a's host command (0089) already reactivates. For task 17 the maintainer chose:
- **"Host-only widening, HTTP for the rest."** Reactivating, starting fresh, and accepting an
  expansion go through the host command. The HTTP review lists items, shows facts, and records
  keep-dormant.
- **Keep-dormant is an audit record only:** no stored marker and no migration.
- **Start-fresh is refused while another permission implies the one being started fresh.**

## Decision

### 1. The administrator's review, over HTTP

All three routes need `core.authorization.roles.manage`, and every response is `no-store`
(`apps/api/src/permission-review-routes.ts`, `core/src/authorization/permission-review.ts`):

| Route | Does |
| --- | --- |
| `GET /api/v1/permission-reviews` | every record that waits: `dormant`, `pending_review` (`returned`), or active with a pending expansion (`expansion`) |
| `GET /api/v1/permission-reviews/:permissionId` | one of them, or `404` |
| `POST /api/v1/permission-reviews/:permissionId/keep-dormant` | keep a suspended one dormant (§3) |

**The facts are 0076 §11's:**
- the approved declaration, the pending one, and what the installed software declares now
  (baseline, scope types, `implies`, description, module version);
- every difference between the approved declaration and the one under review: baseline looser or
  stricter, scope types and `implies` added and removed, description changed;
- what a decision affects, in **counts** (`affects`, below);
- the permissions whose approved declaration implies it;
- the scope types it or its holders use that no installed module declares (manifest 10);
- the host commands that would act on it now (`reactivate`, `start-fresh`, `accept-expansion`),
  each checked as the command checks it against the same records and registry, §4's baseline rule
  included. The command reads them again under its lock, so a change in between can still refuse it.

**What a decision affects** is who would hold the permission once it is active under the
declaration the decision leaves approved. That is the pending declaration for an expansion, what
reactivation would approve for a suspended permission the software declares (0089's intersection),
and otherwise the approved one. Every source is judged as the evaluator judges a decision (0090),
by the same implication code (`core/src/authorization/holders.ts`), so the review and a decision
cannot disagree:
- **Direct holders:** a live grant of it, or a live assignment of a role listing it.
- **Indirect holders:** a live source of another permission of the same owner whose approved
  declaration implies it, transitively, along active records that each accept the source's scope
  type. Implication never leaves the owner's namespace.
- **Preserved but ineffective**, counted apart, in the evaluator's precedence:
  - the path runs through a dormant or pending-review permission (`throughSuspended`);
  - a permission on the path does not accept the source's scope type, or the scope has none
    (`scopeTypeNotAccepted`);
  - the assignment's role is archived;
  - the Account is deactivated.

  Revoked and expired sources are ended, and not counted.
- **Deduplicated:** each Account, assignment, and grant once, by its strongest reason: direct, then
  indirect, then ineffective. Roles are counted as listing it, or listing only what implies it.
- **Baseline access apart.** The baseline it would have is shown. Unless `restricted`, every
  signed-in Account or everyone holds it without a source, and the counts are of sources only.
- **The live references naming it** are shown too, exactly as `permission.reactivate` counts them.
- Platform owners (the bypass) and paired devices (0090 §4) are not counted unless a source names
  them.

**Never an Account id, and never a raw scope.** The review is not a way around `access.inspect`
(0092), nor around task 18's scope labels. A scope is read only for its type, cut in the database,
and only a valid scope-type id is reported. A scope with no valid type is only counted
(`untypedScopes`). The list is a snapshot for a person to read, and takes no lock.

### 2. The host operator decides what widens or removes access wholesale

These are host commands, in the same command as recovery (0089), on the owner role's connection:

```sh
pnpm permissions:reactivate    -- --permission <id> | --module <id> | --core   # 0089
pnpm permissions:start-fresh   -- --permission <id> ...                        # §4
pnpm permissions:accept-expansion -- --permission <id> ...                     # §5
# each with --dry-run: plan and check everything, change nothing
```

0089 §2's authority applies unchanged: host access, the owner role checked by `session_user` inside
the transaction, and no product Account, permission, or bypass. 0089 §5's transaction applies too:
one `READ COMMITTED` transaction, under the startup comparison's `SHARE ROW EXCLUSIVE` lock, with a
lock timeout. **Start-fresh and accept-expansion take named permissions only**, and are all or
nothing for the whole selection. Output and errors carry identifiers, states, and counts, never a
description, scope type, `implies` target, or SQL.

### 3. Keep dormant (the maintainer's choice: a record only)

Keep-dormant changes nothing. It appends `permission.dormant.keep` with the reviewer, the permission,
its owner, its state, and the counts the reviewer was shown: the baseline, the live references naming
it (roles, grants, assignments, as `permission.reactivate` counts them), and the Accounts that would
hold it (`accounts`, of which `indirectAccounts` only through what implies it). The question stays open: the item stays
in the list. Details:
- **Locking.** The state is checked under 0091 §5's `SHARE` lock, in the transaction that writes the
  record, so a comparison or recovery committing first is seen.
- **Answers.** An item that no longer waits answers `404`. An active permission with a pending
  expansion answers `409`, because keeping dormant applies to suspended permissions only.
- **No free text:** the body is empty.
- **Refused attempts** are recorded as `refused` boundary records.

### 4. Start fresh (amends 0076 §11)

0076 §11's "start fresh" is an audited purge: the preserved role entries are removed, the grants
revoked, and the permission made active with no holders. It runs as the host command, and is
refused, changing nothing, unless every selected permission:
- **is `dormant` or `pending_review`, and declared by the installed software,** so the reactivation
  happens. A purge never leaves a permission suspended.
- **is implied by no other permission's approved declaration, active or suspended.** That is the
  maintainer's "refuse while implied", which named active impliers. It extends to suspended ones:
  their holders would hold it again at their recovery, so "no holders" would not hold. The implying
  permission must stop implying it first, for example through a module update.
- **would be active with a `restricted` baseline**, as the reactivation approves it
  (`PERMISSION_RECOVERY_BASELINE`). With `authenticated` or `public`, every signed-in Account or
  everyone holds it with no role or grant to remove, so "no holders" would not hold either. The
  installed software's declaration can narrow it: reactivation approves the stricter baseline, so a
  permission now declared `restricted` is eligible. Otherwise reactivate it, or keep it dormant.

The checks run inside the owner's transaction, under its lock, before anything is written, for the
dry run too. One refused permission refuses the whole selection. The review offers `start-fresh` only
when all three hold.

**What it does**, per permission:
- **Roles:** removes it from every role, one `role.update` (`permission-removed`) per role.
- **Grants:** revokes every unrevoked grant of it, explicit and relationship, one `grant.revoke` each.
  The row's revoking actor is `system`, because the column admits only `user` or `system`. The audit
  record names the `operator`.
- **Reactivation:** reactivates it as 0089 §3 does, so a pending expansion stays pending. One
  `permission.reactivate` record.
- **Summary:** one `permission.dormant.purge` with the counts: roles, explicit and relationship grants
  this transaction revoked, and live assignments affected.
- **Assignments are kept.** Their roles simply no longer hold the permission.
- **"No holders" means Accounts.** No role or grant gives it any longer. Two kinds of holder are left
  alone:
  - a paired display device holding it as its own permission (devices are decided apart, 0090 §4),
    which is neither changed nor counted;
  - platform owners, who still hold everything through the bypass until task 27b.

The capture function describes every one of these changes as it describes the stores' (0080 §5), so
nothing is unattributed.

**Lock order (amends 0091 §5's statement).** After the table lock, start-fresh writes role-permission
and grant rows. It takes **no role row lock and no grant or assignment tuple lock**. The stores take
those before the table, so they can hold a role row or a tuple lock while waiting for the table, but
never a row start-fresh writes:
- the role store's narrowing and the grant store's revocation write their rows without waiting for
  the table;
- everything that waits for the table writes its rows only after it.

The two therefore cannot deadlock. Start-fresh is tested against a waiting unarchive, a waiting
assignment, and a revocation in flight.

### 5. Accept an expansion (amends 0076 §11)

0076 §11 lets a holder of `roles.manage` accept an expansion if they hold everything it newly
implies, unscoped and without expiry. Under the maintainer's host-only widening, the **host operator**
accepts it instead, with host authority, as with recovery. The command refuses, changing nothing,
unless every selected permission:
- **is `active` with an expansion pending**, and declared by the installed software;
- **is declared exactly as pending** (baseline, scope types, `implies`). Otherwise it is stale: start
  the API with that software, and review again.
- **newly implies nothing suspended or unrecorded,** through the whole closure. Accepting would
  otherwise give every holder a claim that takes effect at that permission's recovery, unreviewed. That
  is the bypass 0091 §5 closed.

The approved declaration becomes the pending one, column for column, and the pending one is cleared.
One `permission.declaration.accept` records it, in counts:
- the baselines;
- scope types and `implies` added;
- whether the description changed;
- the module versions;
- the live references naming it (roles, grants, assignments), with their meaning unchanged;
- `accounts`: the distinct Accounts that hold it under the accepted declaration, directly or through
  what implies it, counted as in §1. The review's `affects` for an expansion is the same count.

A returned permission with a wider declaration is reactivated first, under the intersection, and its
expansion is then accepted. Two decisions, two records.

### 6. Migration 0022

It replaces 0020's capture function with one more branch. An active permission's update that
changes only its approved and pending declarations is described by `permission.declaration.accept`
for that permission when, and only when:
- it is in a session the host operator opened as the table's owner (`session_user`, as 0089 §4);
- the approved declaration becomes **exactly** the old pending one;
- the pending one is cleared;
- the state stays active.

Any other such change stays `database.change.unattributed`. That covers one by the runtime role, one
after `SET ROLE`, an approved declaration other than the pending one, a pending one not cleared, a
state change, or another permission's record. Every other branch is 0020's. The new digest is pinned
and recorded.

**Rolling back.** The release before (17b, `4cded82`) declares the same Core permissions, so its start
suspends none of them. Its protection check fails on the replaced function, so its sealer stops until
rolling forward. Its `migrations:apply` refuses (`MIGRATION_UNKNOWN_APPLIED`). An accepted
declaration stays approved. `core/tests/earlier-release-0022.integration.ts` shows it.

## Consequences

- **An administrator can see what waits, and why**, without host access, and record a decision to
  leave something suspended.
- **Widening and wholesale removal stay with whoever runs the installation.** A delegated
  administrator, or an Account holding `roles.manage`, cannot reinstate access from a removed module,
  wipe its holders, or approve a wider declaration.
- **Diagnostics move to task 19; Doctor is unchanged here (the maintainer's decision).** Until then,
  0076 §11's "shown in diagnostics" is met by the review list and `pnpm permissions:records`. Task 19
  must:
  - show outstanding review items in diagnostics as information, not as a warning or failure;
  - tell `dormant`, `returned`, and `expansion` items apart;
  - not treat a module removed on purpose as a failure;
  - give actionable navigation from Settings to each review item.
- **No new permission.** Rolling back to 17b suspends nothing.
- **Limits of the review's facts.** They are a snapshot for a person to read; the host commands decide
  again under their lock.
  - **No lock.** The records and the sources are read in two statements without a lock, so a change
    committed in between can show in one and not the other.
  - **Cost.** The review reads one row per live source of the permission and of every permission
    that implies it, rather than an aggregate: proportionate to the sources, read on request only.
  - **An expansion's Accounts** are those it reaches, not only those who newly gain something.
  - **`throughSuspended` sources** become effective once the permission between them is recovered;
    the review shows them as preserved, and does not predict that recovery.
  - **A suspended permission the software no longer declares** is counted under its approved
    declaration, as 0092's explanations judge it.

## Alternatives

- **Accept an expansion over HTTP, under 0076 §11's holding rule.** Rejected by the maintainer:
  widening is the host's.
- **Store a "kept dormant" marker.** Rejected by the maintainer: it needs a migration and a capture
  change, and nothing reads it.
- **Start fresh removing only direct holders, and report implied ones.** Rejected by the maintainer:
  "no holders" would not be true.
- **Start fresh on an `authenticated` or `public` baseline, removing the sources only.** Rejected in
  review: everyone it covers would still hold it.
- **Count only the direct references in the review.** Rejected in review: it undercounts who a
  reactivation or an accepted expansion reaches through implication, and counts sources that would
  not count.
- **Let start-fresh lock role rows**, as the role store does. That inverts the stores' order and can
  deadlock with them.
