# 0090: The evaluator decides from the permission records and an Account's sources, read in one snapshot, and explains with the same procedure

- Status: Accepted
- Extended by: [0094](0094-module-runtime-authorization.md) §3, `holdingsMany`: where a principal
  holds each permission, from the same decision procedure; §4's device rule is unchanged.
- §2 amended by: [0095](0095-scope-directory-and-scoped-delegation.md) §3: the two
  delegable management permissions accept every scope type a running module declares, by one rule
  in the shared implication code; their records are unchanged.
- §2 amended by: [0096](0096-relationship-grants-in-the-module-transaction.md) §7: a relationship grant counts only while its own permission's approved
  declaration allows relationship grants; otherwise it is the near miss `relationship-not-approved`.
- §5's explanation of a suspended permission amended by: [0092](0092-effective-access-and-inspection.md)
  §4, which lists the Account's preserved sources as near misses, judged by the approved declaration;
  the decision is unchanged.
- Date: 2026-11-23 (records gating every baseline, and the owner bypass's reach, chosen by the
  maintainer; revised the same day after review: no exact scope match for permissions without scope
  types; accepted by the maintainer on the reviewed implementation at `c1bcc78`)
- Implements [0076](0076-roles-grants-and-effective-authorization.md) slice 3 (Stage 2
  implementation plan, task 16), and settles what 0076 §5 and §8 leave open. Activates the
  enforcement [0087](0087-role-and-permission-record-storage.md) §3 and §8 prepared, now that task
  15a's recovery ([0089](0089-permission-record-operator-recovery.md)) is merged and verified.
  Everything else in 0076 and 0087 stands.
- Related: [0088](0088-account-status-and-account-information.md) (account status),
  [0036](0036-managed-device-identity-and-pairing.md) (device authority),
  [0077](0077-administrative-authority-without-a-permanent-owner.md) (the bypass, until task 27b).

## Context

ADR 0076 §5 fixes one decision procedure: registration, baseline, account state, active sources
(roles, grants, dependencies), scope match, the transitional owner bypass, and the decision. Its §11
and ADR 0087 add the permission records: a permission whose record is not `active` authorizes
nobody, and only the last **approved** declaration counts. Building it found questions they do not
settle:

1. **Whether records gate the `public` and `authenticated` baselines.** §5 decides the baseline at
   step 2, before sources. §11 says a pending permission "still does not authorize" and keeps its
   stricter approved baseline.
2. **What the owner bypass covers** when a record is not active. §5 step 6 says "any `restricted`
   check", and §11 that an owner can review through the bypass.
3. **How the approved declaration governs** the baseline, `implies`, and scope types, and what
   happens to a scoped grant that 0.2.8 stored for a permission that declares no scope types.
4. **Devices.** §5 decides them "exactly as today", by their own permissions.
5. **What an explanation carries**, and **how the facts are read** without mixing states across a
   concurrent startup comparison, recovery, or revocation.

## Decision

### 1. The records decide every check except a device's (question 1, the maintainer's choice)

- **No record, `dormant`, or `pending_review` authorizes nobody**, whatever the baseline, and
  whatever source the Account holds.
- **The baseline applied is the stricter** of the registry's (what the caller passes) and the
  record's approved one. A looser baseline that waits for review never takes effect.
- **Every check that is not a device's reads the record.** A signed-in request already reads the
  database to resolve its session and account status, so for it this adds no new outage path. **A
  request with no session reads nothing to resolve its principal**, so a `public` check made for it
  now depends on the database where it did not before. Nothing registered today is `public`. An
  unreadable record is a sanitized `503`, never a decision.
- **Nobody signed in** can be allowed only a `public` permission whose record is active and approved
  `public`. A check whose registry baseline is stricter is denied without a read.

### 2. Only the approved declaration grants (question 3)

- **Implication** follows the approved `implies` of active records, transitively, within the target
  permission's owner (selected by the record's `module_id`). Every link must be active. Cycles end;
  the walk is bounded by the records read.
- **A scoped source counts** only if its scope's type is one the target's approved declaration
  accepts, and, through an implication, every permission on the path. A narrowing of scope types
  therefore removes access at once.
- **A permission with no approved scope types is unscoped only** (ADR 0076 §2): a scoped grant or
  assignment of it never counts, and neither does a scope with no `:` (the contracts allow one; it
  has no type). So narrowing a permission to no scope types removes all its scoped access at once,
  as §11 requires (review of #245).
- **Compatibility (ADR 0076 §10).** No released version could create a scoped grant or assignment:
  every release's grants API, v0.1.0 onward, rejects a `scope`, no released code calls the store
  with one, and no released code creates role assignments. A scoped grant on an installation can only
  have been written directly. The 0.2.8 upgrade fixture holds one, written by its seed through
  0.2.8's store "for what 0.2.8 had no route for": it is the one recorded 0.2.8 decision that changes
  (a member's `signage.view` at `channel-group:main-hall`, now denied). The maintainer chose this over
  adding provenance to the records.
- **Narrowings take effect once a start records them.** Every start compares and records before it
  listens (ADR 0087 §3), and an approved declaration only narrows, except by review. The evaluator
  therefore reads the approved declaration alone, and does not intersect it again with the running
  registry. Between a failed comparison and its retry, a narrowing the module made waits for the
  retry.

### 3. The order (question 2, the maintainer's choice)

1. A malformed permission, baseline, or scope list denies, before anything is read.
2. A device is decided as in §4.
3. Nobody signed in: §1.
4. **A deactivated Account** is denied everything but a `public` permission with an active record
   (ADR 0088). The bypass never applies to it.
5. **The owner bypass** (`OWNER_BYPASS_IN_FORCE`, until task 27b) allows an active platform owner
   **every registered permission, whatever its record says**, exactly as before records existed. An
   owner can therefore always reach administration and review.
6. The record: none, `dormant`, or `pending_review` denies.
7. The approved baseline: `public` and `authenticated` allow.
8. `restricted`: allowed if at least one source is live (not revoked, not expired, its role not
   archived) and matches: unscoped, or its scope among the candidate scopes.

Whether a permission is **registered** stays the caller's check, against the registry, as today.

### 4. Devices are decided exactly as before (question 4)

`public` allows, `authenticated` never does, and `restricted` only by the device's own permission,
unscoped (ADR 0036). Records, roles, grants, account state, and the bypass never apply to a device,
so paired displays keep working across a module's removal and return. **A limit, stated:** a device
permission whose record is `dormant` or `pending_review` still works for a device that holds it.
Device permissions are granted by pairing, never by an administrator's role or grant.

### 5. Explanations share the decision (0076 §8)

`explain(request)` returns what `authorize` decides, from the same procedure:
- **the outcome:** `allowed`, or why not (`invalid-request`, `not-signed-in`, `device-not-held`,
  `deactivated`, `no-record`, `dormant`, `pending-review`, `no-source`). A suspended permission
  therefore never reads as a missing grant;
- **the baseline applied**;
- **each source:** the baseline, the owner bypass, a device, a role (its id, name, and assignment), a
  grant or relationship grant (its id, never a `sourceRef`), each with its scope, its expiry, and,
  when it came by implication, the permission it was included by;
- **near misses:** a source that ended within the last 30 days (expired, revoked, role archived), one
  at another scope, and one at a scope type the declaration does not accept.

No HTTP route exposes it yet: who may see what is task 17's (0076 §8). `authorizeMany` decides
several permissions for one principal from one read; the module UI inventory uses it.

### 6. One snapshot, one statement, no cache (question 5)

The facts port reads, in **one SQL statement**:
- the requested permissions' records and every other record of the same owners;
- the Account's grants and role assignments of those permissions that are live or ended within the
  near-miss window, each assignment with its role's name, archival, and permissions;
- its status row and its unrevoked owner row.

A decision therefore never mixes states across a concurrent comparison, recovery, or revocation.
Nothing is cached beyond one call (0076 §5). A failure is a sanitized `503`.

### 7. Candidate scopes

`authorize` takes up to 16 candidate scopes (0076 §5). More, or any malformed one, denies. Route
scope declarations and the module SDK's `check`, `require`, and `filter` are slice 5's (task 18).
Until then every caller passes none, so every route check is unscoped, as today.

## Consequences

- **Roles authorize.** Nothing creates one over HTTP yet (task 17), but a role created through the
  role store gives its permissions, and what they imply, to its assignees.
- **0.2.8 decides the same, but for one directly written grant.** Every recorded 0.2.8 decision is
  unchanged once the first start has recorded the installation's permissions, except the fixture's
  one scoped grant of a permission with no scope types (§2;
  `apps/api/tests/upgrade-0.2.8.integration.ts`).
- **A failed first comparison suspends unrecorded permissions** for everyone but owners, until the
  retry records them (ADR 0087 §3's retry, from 5 seconds to 5 minutes). Every start awaits its first
  attempt before listening, so this needs that attempt to fail.
- **A suspended permission suspends access**, Core's included: the operator's recovery (ADR 0089)
  is the way back, and owners keep the bypass until task 27b.
- **Checks read the database once per call** (once per request for the module UI inventory), where
  `public` and `authenticated` checks read nothing before. For a `public` permission and a caller
  with no session, that is a new dependency on the database: such a route answers `503` during a
  database outage instead of `200`.

## Alternatives

- **Gate only `restricted` checks** (0076 §5's literal order). A looser baseline waiting for review
  would take effect without one. Rejected by the maintainer.
- **Limit the bypass to active records.** A suspended Core permission would lock owners out too, with
  the operator's command the only way back. Rejected by the maintainer.
- **Intersect the approved declaration with the running registry at every check.** It changes nothing
  once a start has recorded its comparison, and needs the declaration's scope types and `implies` from
  every caller.
- **Keep an exact scope match for permissions with no scope types** (this PR's first draft). It
  honoured directly written scoped grants, but a permission narrowed from some scope types to none
  then kept its scoped grants, against §11. Rejected in review of #245.
- **Record whether a permission ever accepted scope types**, and keep the exact match only for those
  that never did. It keeps every 0.2.8 decision, but needs a migration and a capture-function change
  for grants no released version could create. Rejected by the maintainer.
- **Cache facts per process.** 0076 §5 forbids caching beyond one request, so a revocation applies at
  the next check.
