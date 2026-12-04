# 0091: Roles, assignments, and grants are administered over HTTP under 0076 §6, decided from the evaluator's own explanations, with unscoped management until scopes arrive

- Status: Accepted
- §3 amended by: [0095](0095-scope-directory-and-scoped-delegation.md) §4–§6: management
  may be held at a scope, covering what the owning module confirms lies within it; a scoped delegate
  lists and changes only what they cover; and the grants API takes a scope. A refusal at the
  management gates records no `targetId` for the id the caller named (0095 §5).
- §5's lock-order statement amended by: [0093](0093-permission-review.md) §4, whose start-fresh
  writes role-permission and grant rows after the record table's lock while taking no role row or
  tuple lock, so it cannot deadlock with the stores.
- Date: 2026-11-23 (the slicing, the grants API's shape, the review path, and deferring scopes chosen
  by the maintainer; §5 revised the same day after review of #246, so that no new or extended
  authorization can involve a suspended permission; accepted by the maintainer on the reviewed
  implementation at `1d41b98`)
- Cross-reference (2026-11-27): [0100](0100-exact-account-identifiers.md) (Accepted, #273, merged as
  `3cb1294`) gives its role-assignment listing an `encodedUserId` query parameter, for identifiers
  that aren't plain (step 273c; not implemented yet). Plain identifiers keep today's form, and this
  ADR's text is unchanged.
- Implements [0076](0076-roles-grants-and-effective-authorization.md) slice 4, part a (Stage 2
  implementation plan, task 17a): §6's three permissions and its granting, revoking, and editing
  rules, and §4's in-place expiry change. Builds on [0090](0090-the-evaluator-decides-from-permission-records.md)
  (the evaluator) and [0087](0087-role-and-permission-record-storage.md) (the role store). Amends
  [0080](0080-security-audit.md) §4 (two rules for a refused record's fields) and §5 (when a grant
  write counts as described); amends 0087 §5 (the stores refuse a new assignment, an extension, and
  an unarchive involving a suspended permission, under a table lock rather than a row lock) and the
  role actions' schemas of 0087 §6 (§5 to §7 below); and extends 0076 §11's "new grants wait for
  the review" from `pending review` to `dormant`, and to every change that gives access. Everything
  else in 0076, 0080, and 0087 stands.
- Related: [0089](0089-permission-record-operator-recovery.md) (recovering a suspended record, which
  a rollback needs, §10), [0078](0078-protected-content-and-emergency-access.md) (the new
  permissions' level), [0077](0077-administrative-authority-without-a-permanent-owner.md) (the
  bypass, until task 27b).

## Context

ADR 0076 slice 4 is the authorization administration API: who may create and edit roles, assign
them, and grant permissions directly (§6), explanations and inspection (§8), and the review of
dormant and expanded permissions (§11). Building it as one pull request would mix three reviews, so
the maintainer chose to split it:

- **17a** (this ADR): the three management permissions, role, assignment, and grant administration
  under §6, and changing a grant's expiry in place (§4), with its migration.
- **17b**: effective access, explanations, and inspection (`core.authorization.access.inspect`).
- **17c**: §11's review. Over HTTP an administrator lists the items, reads their facts, and keeps a
  permission dormant. Reactivating, starting fresh, and accepting an expansion widen access, so they
  go through the host command of ADR 0089, extended.
- **Task 18**: scoped delegation, scope labels, and the `contains` confirmation of 0076's *Scope
  coverage*. Until then, management is unscoped only (§3 below).

The maintainer also chose that `/api/v1/grants` keeps its request and response shapes, and enforces
§6 on create and revoke.

Building 17a found questions 0076 does not settle:

1. **How the rules read access.** §6 talks about what the delegator holds, from which sources, at
   which scope, until when. That is what the evaluator decides and explains (0090).
2. **Whether a baseline counts as a delegable source.** §6 lists role assignments, explicit grants,
   and the bypass.
3. **What creating a role needs.** §6 lists creating with editing, but creating gives nobody anything.
4. **Suspended permissions.** A grant of a permission whose record is dormant authorizes nothing
   until it is reinstated, and then authorizes at once.
5. **Recording a refusal.** Task 14's role actions require a role and a kind of change, which a
   request refused before its body is read does not know.
6. **The gap between deciding and writing.**

## Decision

### 1. Three Core permissions

`core.authorization.roles.manage` and `core.authorization.roles.assign` join
`core.authorization.grants.manage`, all `restricted` and `internal` (0078 §2: administrative
permissions are never protected). Every `core.authorization.*` permission is **administrative**.
`core.authorization.access.inspect` comes with 17b.

### 2. The rules decide over the evaluator's explanations (question 1)

The rules are pure functions (`core/src/authorization/delegation.ts`) over the delegator's
explanations from the evaluator: one `explainMany`, from one read of the delegator's facts. They use
the same procedure as `authorize`, so a delegation check can never disagree with an access check.

A second read gives the `implies` closure. It reads the permission records alone, for nobody. If
either read fails, the request fails with `503`. A failed read is never a decision.

- **Granting:** assigning a role, creating a grant, or extending an expiry. The delegator needs all
  of the following:
  - the management permission (`roles.assign` or `grants.manage`) from a delegable, unscoped source;
  - every permission the change yields, including the whole `implies` closure, at the target's
    scope, from delegable sources;
  - some of those sources lasting at least until the change ends;
  - for an administrative permission, an unscoped source.
- **Revoking:** revoking an assignment or grant, or shortening an expiry. The delegator needs the
  management permission, and every administrative permission the target yields, held unscoped (peer
  or higher). They never need the content permissions.
- **Expanding a role:** adding a permission, or unarchiving. The editor needs `roles.manage`, and
  each **newly** yielded permission held unscoped and without expiry. Newly yielded means the
  closure after the edit minus the closure before it. Unarchiving checks everything the role gives.
- **Narrowing a role:** removing a permission, or archiving. The editor needs `roles.manage`, and is
  a peer for every administrative permission the role yields: the whole role, not only what the edit
  removes, because 0076 conditions on what the role yields.
- **Changing an expiry:** extending it is granting until the new expiry. That covers making it
  never-ending, moving it later, or moving it out of an expiry already past. Shortening it is
  revoking.

### 3. Management is unscoped until task 18

0076 lets `roles.assign` and `grants.manage` be held at a scope, covering targets within it as the
scope's owner confirms. That needs task 18's scope directories, so until then the management
permission counts only from an unscoped source.

A delegator's own scoped source covers a target only **at the same scope**. That is what the
evaluator's scope match (0090 §7) answers when asked at the target's scope.

The grants API stays unscoped, as it was. An assignment may carry a scope, and is checked exactly
at it.

### 4. Delegable sources, and what creating a role needs (questions 2 and 3)

**A baseline counts.** A `public` or `authenticated` permission is held by every signed-in Account,
so handing it on changes nothing. Every management and administrative permission is `restricted`,
so a baseline never stands in for one. A relationship grant and a device never count (0076 §6).

**Creating a role needs only `roles.manage`.** A role gives nobody anything until it is assigned,
and assigning it is the granting rule. Renaming and describing change no access. A scope type changes
only while the role has no assignments, which the role store already enforces.

### 5. Suspended permissions (question 4)

**No new or expanded authorization while its permission is suspended.** A change that gives access,
made while a permission it gives is `dormant` or `pending_review`, would sit inert. Then the moment
the operator recovered the permission (0089), it would take effect without anyone reviewing it. So
such a change is refused, whoever makes it, the owner included. The bypass satisfies *who* may make a
change (§2, 0090 §3), never whether the data may hold it. Revised after review of #246, which found
that an assignment, an expiry extension, or an unarchive could otherwise bypass the review.

**What a change gives** is every permission it names, plus the approved `implies` closure through
active records of the same owner (0090 §2). An active permission that implies a suspended one counts
as that one: at recovery it would hand the suspended one on.

| Change | Gives | On a suspended permission |
| --- | --- | --- |
| Creating a grant | the permission | refused |
| Extending, reviving, or removing the expiry of a grant | the permission, for longer | refused |
| Creating a role with permissions, or adding one | each permission (nobody holds it until assigned, but the role is then assignable) | refused |
| Assigning a role | everything the role holds | refused |
| Extending, reviving, or removing the expiry of an assignment | everything the role holds, for longer | refused |
| Unarchiving a role | everything the role holds, to every assignment | refused |
| Shortening an expiry, revoking a grant or assignment, removing a permission from a role, archiving | nothing | **allowed** |
| Renaming, describing, changing the scope type (only while unassigned) | nothing | allowed |

- **Existing authorization stays.** An assignment or grant made before the suspension is kept, and
  is effective again after recovery. Only *new* authority waits.
- **Where it is decided.** In the stores, inside the write's own transaction (`suspendedAmong`,
  `core/src/authorization/suspension.ts`). That takes the record table's lock in `SHARE` mode,
  reads the records, and refuses the change if any permission it gives is not `active`.
- **How the lock serializes.**
  - The startup comparison (0087 §3) and the operator's recovery (0089) take `SHARE ROW EXCLUSIVE`,
    which conflicts with `SHARE`. So a change and a state change serialize: a change decided here
    commits before the record can change, or waits and decides on what the other committed.
  - `SHARE` does not conflict with itself, so changes do not wait on one another.
- **No deadlock.** Every change takes its locks in the same order: its role (`FOR SHARE` to assign
  or extend, `FOR UPDATE` to edit), then its grant or assignment tuple's advisory lock, then the
  record table, then its audit record. The comparison and the recovery take only the record table
  and their audit records.
  - No row lock is taken on a permission record any more. The role store's earlier per-record
    `FOR SHARE` reads could deadlock with a comparison updating several records in another order.
  - An extension of an assignment now locks its role first (`FOR SHARE`), as an assignment does.
- **The HTTP answer is a `409` conflict that names the suspended permission:**
  `{"code":"ROLE_PERMISSION_NOT_ACTIVE","permission"}` for roles and assignments, and
  `{"code":"AUTHORIZATION_GRANT_PERMISSION_SUSPENDED","permission"}` for grants. No new code is
  needed.
  - **Never a `403`.** For a delegate, the §6 rules see the record's state first (`suspended`,
    before whether they hold the rest, after whether they hold the management permission), so they
    get the same `409` the stores give an owner.
  - **Not recorded.** Like every conflict, it is not a refusal record: the change was refused for
    the data, not for who asked.
- **A read failure** of the delegator's access is still `503`.
- **The lock wait is bounded** at 10 seconds, the recovery's own default. A comparison or recovery
  that holds the table longer fails the change with the store's sanitized failure (`503`), and
  nothing is written. The bound applies to that lock only.
- **The way forward is the review.** Until task 17c, that is the operator's
  `pnpm permissions:reactivate` (0089). The `409` names the permission to recover.
- **The peer rule still applies to an administrative permission that is suspended.** Taking away a
  role or grant that yields a suspended `core.authorization.*` permission needs a peer (0076 §6).
  While it is suspended, nobody but an owner holds it, so only an owner can revoke, shorten, or
  narrow it. A delegate gets `403 not-peer`. This keeps 0076's rule unchanged rather than letting
  a delegate strip an administrator's suspended authority (accepted with this ADR).

### 6. An expiry changes in place

`grant.expiry.change` records the change, naming the old and new bounds (0076 §4). It is never a
revoke followed by a create.

- **Migration 0021** replaces 0012's capture function (amending 0080 §5). A `grant.expiry.change`
  naming a grant describes an update of that grant that changes its expiry **and nothing else**. A
  revocation, or an update of any other column, in the same transaction is still captured as
  unattributed. The function's handling of `grant.create` and `grant.revoke` is 0012's, unchanged.
  The migration records the new digest, and adds no object and no privilege.
- **Nothing is written** when the expiry is unchanged.
- **Reviving an expired grant is refused** while an equivalent grant is effective, as creating a
  second one would be.

An assignment's expiry change is task 14's (`role.assignment.expiry.change`).

### 7. Refusals (question 5)

A refused change answers
`403 { "code": "AUTHORIZATION_DELEGATION_REFUSED", "reason", "permission"? }`.

- **`reason`** is one of `not-permitted`, `not-held`, `held-too-briefly`, `administrative-scoped`, or
  `not-peer`. A sixth, `suspended`, is answered as §5's `409`, never as a `403`.
- **`permission`** names the permission the delegator lacks, when the refusal is about one. Because
  the rules check the whole `implies` closure, it can differ from the permission the request named.
  The delegator learns only about their own access, and about a role or grant that their management
  permission already lets them read.

Every refused change is a boundary record of the action it would have been, with the reason as its
reason code, and the permission, subject, and target as far as they are known.

This amends 0080 §4 and the role actions' schemas (0087 §6) with two rules for what a refused record
may carry. Neither changes a succeeded record:

- **A metadata field may be required only of a success** (`optional: "unless-succeeded"`). A
  `refused` or `failed` record may lack it, as 0080 already lets it lack a `required` subject or
  permission. The role actions' `roleId` and `role.update`'s `change` use it.
- **A permission may be named only by a refusal** (`permission: "refusal"`). A `succeeded` record
  still carries none. `role.archive`, `role.unarchive`, `role.assign`, `role.assignment.revoke`, and
  `role.assignment.expiry.change` use it. `role.update` already names one when the change is about
  one.
- **Every other action** keeps its fields as they were, on every outcome.
- **No `actionVersion` changes.** Every record written before this change is a succeeded one, which
  the rules do not touch, and no refused role record could be written before this release.

### 8. Deciding, then writing (question 6)

The decision reads the delegator's access, and the store then writes in its own transaction. A
change to the delegator's own access between the two lets that one request through on access they
held a moment earlier.

This is the same window every authorize-then-act route has today. It lasts one request, the change is
attributed and recorded, and nothing is cached (0076 §5). Closing it would need the decision and the
write in one transaction, with the delegator's sources locked. 17a does not do that.

The window is only about the delegator's access. Whether a permission is suspended is decided inside
the write's transaction, under the record table's lock (§5), so it has no such window.

### 9. The API

| Route | Needs | Rule |
| --- | --- | --- |
| `GET /api/v1/roles`, `GET /api/v1/roles/:roleId` | `roles.manage` or `roles.assign` | |
| `POST /api/v1/roles` | `roles.manage` | none (§4) |
| `PATCH /api/v1/roles/:roleId` (name, description) | `roles.manage` | none |
| `POST /api/v1/roles/:roleId/permissions` | `roles.manage` | expanding |
| `DELETE /api/v1/roles/:roleId/permissions/:permissionId` | `roles.manage` | narrowing |
| `PUT /api/v1/roles/:roleId/scope-type` | `roles.manage` | none (only while unassigned) |
| `POST /api/v1/roles/:roleId/archive` | `roles.manage` | narrowing |
| `POST /api/v1/roles/:roleId/unarchive` | `roles.manage` | expanding, everything |
| `GET /api/v1/role-assignments?userId=` | `roles.assign` | |
| `POST /api/v1/role-assignments` | `roles.assign` | granting, at its scope, until its expiry |
| `POST /api/v1/role-assignments/:assignmentId/revoke` | `roles.assign` | revoking |
| `PUT /api/v1/role-assignments/:assignmentId/expiry` | `roles.assign` | granting or revoking |
| `POST /api/v1/grants` (unchanged shape) | `grants.manage` | granting |
| `POST /api/v1/grants/:grantId/revoke` (unchanged shape) | `grants.manage` | revoking |
| `PUT /api/v1/grants/:grantId/expiry` | `grants.manage` | granting or revoking |

- **Errors.** A revoke or expiry change of a grant that is missing, revoked, or not explicit answers
  `404` before any decision, exactly as a missing one did. Mutations enforce the trusted `Origin` and
  the body limit before any authorization work, as the grants API does.
- **Error codes.** The role store's codes map to `404`, `409`, or `400`. Anything else is a
  sanitized `503`.

### 10. Rolling back

An earlier release's start does not declare `roles.manage` or `roles.assign`, so it suspends both,
as it would any permission that disappeared (0087 §3).

Rolling forward then holds them for review rather than reinstating them (0076 §11). The operator's
`pnpm permissions:reactivate --core` (0089) returns them to `active`. Until then, only owners hold
them.

The earlier release's protection check also fails on the replaced capture function, so its sealer
stops until rolling forward. `core/tests/earlier-release-0021.integration.ts` shows all of it.

## Consequences

- **Delegated administration works without the owner.** An Account holding `roles.assign` and a
  role's permissions can assign that role, for no longer than it holds them, and cannot take
  administrative access from an administrator.
- **The grants API refuses more.**
  - A `grants.manage` holder who is not an owner can no longer grant a permission they do not hold,
    nor grant beyond their own expiry.
  - A grant of a suspended permission is refused, even for the owner.
  - Owners are otherwise unchanged (the bypass passes §6).
- **Suspended permissions wait for their review (§5).** While a permission is dormant or pending
  review, nobody, owners included, can give it anew. That covers granting, assigning, extending,
  reviving, or unarchiving, and anything that implies it. Access held before the suspension is kept.
  An installation whose start suspended a permission by mistake must recover it (0089) before
  anyone can hand it on again.
- **A comparison or a recovery may wait** for a change in flight, and a change for them. The wait
  lasts one short transaction. The recovery's own lock timeout (10 seconds by default) is unchanged.
- **Refusals are visible.** A delegator sees why a change was refused, and the audit records each
  refused attempt.
- **A rollback costs a recovery.** Running an earlier release suspends the two new permissions until
  the operator reinstates them (§10).

## Alternatives

- **Compute the rules in SQL from the facts directly.** That would be a second decision procedure
  that could drift from the evaluator's.
- **Allow scoped management now, with exact-scope coverage only.** Deferred to task 18 by the
  maintainer, so that scoped delegation arrives with its labels and `contains` in one review.
- **Change an expiry by revoking and recreating.** 0076 §4 forbids it: the grant's identity and its
  history would split.
- **Let a refused record omit any required metadata.** It would weaken actions whose refusals always
  know their metadata, such as `auth.token.refused`'s `purpose`.
- **Narrow-check only what the edit removes.** That is weaker than 0076's "if the role yields
  administrative permissions", and saves nothing a peer would not already hold.
- **Leave suspended implied permissions out of the closure.** A reinstatement would then widen
  every past grant of the implying permission, beyond what its delegator could have given.
- **Check suspension only in the routes (the §6 decision).** The owner passes §6 through the bypass,
  and the check would be outside the write's transaction. Review of #246 showed an owner could
  assign, extend, or unarchive a suspended permission that way.
- **Lock each permission record `FOR SHARE`.** One lock per record, taken in the change's order,
  could deadlock with a comparison updating several records in its own order. One table lock in
  `SHARE` mode, taken in one place, cannot.
- **Refuse extensions only when the grant has expired.** Extending a live grant past its expiry
  would, once the permission is recovered, give it for longer than anyone decided while it was
  suspended.
