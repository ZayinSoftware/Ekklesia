# 0076: Roles, scoped grants, and one effective-authorization decision

- Status: Accepted
- Amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built, §6: authority over the church is given and ended by two
  keyholders, never through a role alone. And whoever gives a permission needs the right to give exactly that, named by an
  administrator, instead of holding it.
- Date: 2026-11-08
- Amended by [0157](0157-a-person-asks-once-and-every-module-answers.md) §12 (2026-12-31), once it is built: a permission or role that was taken back goes
  when the names of the history's entry that says the same have ended.
- Extends: [0013](0013-core-authorization-and-owner-bootstrap.md),
  [0014](0014-module-permission-declarations-and-platform-registry.md),
  [0019](0019-durable-authorization-history-and-grant-management.md),
  [0075](0075-account-contracts-for-modules.md)
- Leaves to later decisions: platform-owner replacement and administrative recovery (Stage 2
  decision A4, issue #145); protected content and emergency access (A5, #146); the security audit
  model (A7, #148)
- Implementation: **not started.** The slices are listed at the end.
- §2's "inert while the owning module is missing", and §11's "a new permission is recorded active",
  refined by: [0095](0095-scope-directory-and-scoped-delegation.md) §3: no permission's
  source counts at a scope type no installed module owns; and a new permission's first approval of a
  type whose approval would revive preserved management is held as a pending expansion.
- §4's relationship grants and §9's `grant.relationship.*` implemented, and §11 refined, by:
  [0096](0096-relationship-grants-in-the-module-transaction.md): `relationshipGrantable` is part of a permission's approved declaration, and a new
  permission's flag is held pending until the host operator accepts it.

> **Update — see [ADR 0077](0077-administrative-authority-without-a-permanent-owner.md).** ADR 0077
> adds the `core.settings.*.manage` and `core.authorization.module-access.administer` permissions
> and the Administrator and Operations administrator templates. It adds one bounded exception to
> delegable authority: unscoped module-access administrators may grant non-protected **module**
> permissions they do not hold. It also removes the transitional platform-owner bypass at its
> cutover.

> **Update — see [ADR 0078](0078-protected-content-and-emergency-access.md).** Every permission
> gains a protection level (`public`, `internal`, `sensitive`, `safeguarding`). `implies` may not
> point to a higher level. Two new source kinds are added, `access-request` and `emergency`, both
> never delegable. Purpose is recorded for safeguarding access, and lowering a level is held for
> review.

> **Update — see [ADR 0080](0080-security-audit.md).** §9's events are written to the unified
> security audit, which decides the store, retention, and readers (`core.audit.*` permissions).

> **Update — manifest version 10's contract.** §2's `scopes` and `implies`, §3's role templates,
> §4's `relationshipGrantable`, and §7's route scope declarations are defined in
> `@ekklesia/contracts` (Stage 2 implementation plan, task 3). Core does not load version 10 yet.

> **Update — Core reads manifest version 10.** Discovery loads it (Stage 2 implementation plan,
> task 5). The registry still holds each permission's `id`, `baseline`, and `description` only:
> `scopes`, `implies`, `relationshipGrantable`, and role templates are kept but change no decision
> until slices 2–4.

> **Update — see [ADR 0087](0087-role-and-permission-record-storage.md).** Slice 2's
> storage: roles, role permissions, assignments, and permission records, with §11's startup
> comparison kept from this slice on, best effort at each start (Stage 2 implementation plan,
> task 14). Nothing reads them for a decision until slice 3, which needs an operator's way back from
> suspended permissions first (0087 §8; the plan's task 15a).

> **Update — see [ADR 0090](0090-the-evaluator-decides-from-permission-records.md).**
> Slice 3's evaluator (task 16): §5's procedure reads the permission records for every check but a
> device's, applies the stricter approved baseline, follows approved `implies`, and keeps the owner
> bypass over every registered permission until A4; §8's explanation shares its code path.

> **Update — slice 4 (task 17).** [ADR 0091](0091-authorization-administration-and-delegation-rules.md)
> administers roles, assignments, and grants under §6;
> [ADR 0092](0092-effective-access-and-inspection.md) gives §8's effective access and inspection;
> [ADR 0093](0093-permission-review.md) gives §11's review. 0093 amends §11: the host operator, not a
> holder of `roles.manage`, starts a permission fresh and accepts an expansion, and start-fresh is
> refused while the permission is implied or would not be `restricted`.

> **Update — slice 5, part a (task 18a).** [ADR 0094](0094-module-runtime-authorization.md) gives
> §7's route scopes, `check`, `require`, `filter`, and `permissions.scopes`. It amends §7: until the
> module CI harness (ADR 0047) exists, its check on `in-handler` routes is a runtime guard that
> refuses a success unless a valid authorization operation completed first. Slice 5's relationship
> grants, and the scope directory moved from slice 4, are task 18's later parts.

> **Update — slice 5, part b (task 18b).** [ADR 0095](0095-scope-directory-and-scoped-delegation.md)
> gives §6's scope coverage through module scope directories (`labels`, `contains`, and an optional
> `within` whose candidates `contains` confirms), §8's scope labels, scoped delegation of
> `roles.assign` and `grants.manage`, and scoped grants over HTTP. It implements §2's "inert while
> the owning module is missing" for every permission, and refines §11: a new permission's first
> approval of a type that would restore preserved management is held for review. Slice 5's
> relationship grants are task 18c.

> **Update — slice 5, part c (task 18c).** [ADR 0096](0096-relationship-grants-in-the-module-transaction.md)
> gives §4's relationship grants: a module writes them, through `services.relationshipGrants`, in its
> own Database ABI transaction, with the relationship that justifies them, of its own permissions
> whose approved declaration allows them. §9's `grant.relationship.create` and `.revoke` record the
> module as actor. It refines §11: `relationshipGrantable` is part of the approved declaration, held
> pending at registration, an expansion when added, and narrowed at once when withdrawn.

## Context

Authorization today (ADR 0013, 0014, 0019) is correct but narrow.

**What exists:**

- **One permission registry.** It is composed at startup from Core's seven declarations and every
  installed module's manifest. Matching is exact, unknown or malformed ids deny, and every
  permission declares one baseline: `public`, `authenticated`, or `restricted`.
- **One gate per route.** Every Core and module route names one registered permission, which
  `requirePermission` checks before the handler runs. A module handler receives the authorized
  principal and has **no way to make a further check**. Signage uses route gates only: six
  `restricted`, unscoped permissions, and its handlers never inspect the principal.
- **Explicit grants.**
  - They give one Account one permission, optionally with an expiry.
  - They are soft-revoked, with equivalent grants blocked, and an audit row per change.
  - The store already supports a `scope` (an unscoped grant matches any check; a scoped grant
    matches only that exact scope). The HTTP API **rejects** `scope`, because nothing could
    evaluate it (ADR 0019).
- **Relationship-derived grants.** These are reserved (`source_kind = 'relationship'`), with no
  producer.
- **The platform-owner bypass.** `restricted` is satisfied by an active grant **or** platform-owner
  status, so the owner holds everything. Settings → General, Branding, and System are visible to the
  owner only.
- **Devices.** They hold only their own device permissions (ADR 0036, 0056).
- **Module UI** receives the subset of its own declared permissions the viewer holds
  (`permissions.has`).
- **Realtime streams** authorize when they connect, and reconnect at least every five minutes
  (`MODULE_REALTIME_MAX_CONNECTION_AGE_MS`).

**What the roadmap (§6) and DESIGN.md §10 need:**

- roles as the normal baseline, with direct grants beside them;
- optional expiry for both;
- scoped permissions (a ministry, a group, a resource);
- permission dependencies the administrator does not have to discover;
- effective access that people can understand;
- module-defined permissions;
- audit.

They also need starter role templates that churches may edit, duplicate, rename, or remove, and
the ability to tell where someone's access comes from: a role, a direct grant, a dependency, or a
temporary grant.

**Constraints:**

- No account is permanently or inherently privileged. Administrative authority must become
  transferable and revocable. A4 does that, using what this ADR builds.
- Modules stay independently versioned and cannot import Core.
- Account identifiers stay opaque (ADR 0074, 0075).
- Existing Signage installations and grants keep working.
- Installed modules are trusted in-process code sharing the API's database role
  (`docs/development/security.md`). Everything below is a **correctness and administration**
  boundary for cooperating modules, enforced by the platform's APIs. It is not isolation from
  hostile module code.

## Decision

### 1. Vocabulary

| Term | Meaning |
| --- | --- |
| **Permission** | A registered, namespaced id (`signage.timelines.manage`) with a baseline and a description. Declared by Core or by the module that owns the namespace. |
| **Scope type** | A namespaced kind of boundary (`people.ministry`, `groups.group`), declared by the module that owns those things. |
| **Scope** | One boundary: `<scope-type>:<opaque-id>` (`people.ministry:7f3c…`), at most 256 characters. Core never interprets the id. |
| **Role** | A named, editable set of permissions. Optionally it is bound to one scope type. |
| **Role assignment** | One role given to one Account, optionally at one scope, optionally until an expiry. |
| **Direct grant** | One permission given to one Account, optionally at one scope, optionally until an expiry. This is today's explicit grant. |
| **Relationship grant** | A direct grant created and removed by a module because of a relationship it owns, such as a roster assignment. |
| **Source** | Anything that can contribute to a decision: a baseline, a role assignment, a direct grant, a relationship grant, or a dependency. |
| **Effective access** | The union of all active sources for an Account. |
| **Administrative authority** | Permissions Core marks `administrative`: today every `core.authorization.*` permission (§6). |
| **Dormant** / **pending review** | The state of a permission whose module was removed, or which returned and awaits an administrator's decision. Its sources are preserved but do not authorize (§11). |

### 2. Permission declarations gain scopes and dependencies

`PermissionDeclaration` gains two optional fields:

- **`scopes`**: the scope types this permission can be held at. If it is empty, as for every
  permission today, the permission is unscoped only: a scoped grant or assignment of it is rejected.
- **`implies`**: other permissions that holding this one automatically includes. For example,
  `signage.timelines.manage` could imply `signage.view`. This is the roadmap's "permission
  dependency handling".

The rules for `implies`:

- It may name only permissions in the **declaring module's own namespace**. Core's permissions may
  name only `core.*`. A dependency therefore can never reach into another module, and it cannot
  break when another module is upgraded or removed.
- The graph must be acyclic, which manifest validation checks.
- **The implication carries its scope.** Holding X at scope S includes Y at scope S. That requires Y
  to accept S's scope type, which is also validated.
- Implication is computed **at evaluation time**, never copied into stored grants. Revoking X
  therefore removes what it implied, and an explanation can say "included because you hold X".
- An administrator who assigns X sees Y listed as included. They never have to discover it.

A module also declares its own **scope types** (id and description). A permission may accept a
scope type owned by **another** module only if its manifest declares a dependency on that module
(ADR 0006). If that module is missing, grants and assignments at its scope types are inert and are
reported in diagnostics.

These are additive declaration fields. They join the manifest version 10 that ADR 0075 already
reserved, so there is **one** new manifest version for Stage 2. Versions 8 and 9 stay accepted, and
a permission declared without the new fields behaves exactly as it does today.

### 3. Roles

- **A role is data, not code.** It has a name, a description, an optional **scope type**, and a set
  of registered permissions. Roles are installation-wide, the same as enablement and navigation.
- **There are system roles and custom roles, and the difference is origin only.**
  - A *system role* is created from a **role template** that Core or a module ships. Templates are
    declared in the manifest and may contain only the declaring module's own permissions, or
    `core.*` for Core.
  - A *custom role* is created by an administrator.
  - Both are fully editable, renameable, duplicable, and deletable (DESIGN.md §10.3). No role is
    sacred, and no role is privileged by being a template.
  - **Core never changes a role after creating it.** When a newer template version differs, Core
    offers the difference to an administrator and does not apply it silently.
  - Installing templates is offered, not automatic, except where A4 decides otherwise for the
    initial administrative role.
- **A scoped role contains only permissions that accept its scope type.** Unscoped roles may contain
  any registered permission. This is checked when the role is edited, so a role cannot silently
  contain a permission that would never apply.
- **Only registered permissions can be added**, exactly as for grants (ADR 0013): no dormant
  entries.
- **When a module is removed**, role entries, grants, and assignments involving its permissions are
  **preserved but dormant**. They never authorize, and **reinstalling does not reactivate them**. An
  authorized administrator reviews and reactivates them after compatibility checks (§11).
- **Deleting a role archives it.** Its assignments stop authorizing immediately, and its history
  stays auditable.

### 4. Role assignments and direct grants

| | Role assignment | Direct grant (unchanged from ADR 0013/0019, except scope) |
| --- | --- | --- |
| Gives | every permission in the role, plus what those imply | one permission, plus what it implies |
| Scope | none, or one scope of the role's scope type | none, or one scope of a type the permission accepts. **Scoped direct grants become creatable over HTTP once scopes are evaluable.** |
| Expiry | optional, strictly in the future when created | the same |
| Revocation | soft, audited, effective at the next authorization check | the same |
| Equivalence | (`account`, `role`, `scope`). A second active equivalent is a `409`, as in ADR 0019. | (`account`, `permission`, `scope`, `sourceKind`, `sourceRef`), unchanged |
| On Account deletion | live rows deleted. Audit history retained (ADR 0019, 0074). | the same |

**Changing an expiry** (extending a temporary role "through Sunday", or making it permanent) is an
explicit, audited operation on an existing assignment or grant. It is not a revoke-and-recreate, so
the history reads as one decision. ADR 0019 deferred any renewal path, and this adds it.

**Relationship grants** become usable by modules through a contract:

- A module may create or remove them only for **its own** permissions, and only for permissions
  declared `relationshipGrantable`, which an administrator sees before activation.
- Each is keyed by a module-chosen `sourceRef`, so the module can remove exactly what it created.
- The call takes the module's Database ABI transaction (ADR 0050). The grant then changes
  **atomically** with the relationship that justifies it. For example, the roster row and the access
  it implies commit together or not at all.
- The generic grants API still cannot touch relationship grants (ADR 0013).

### 5. Effective authorization: one decision procedure

For a request (`principal`, `permission`, optional **candidate scopes**), Core decides in this
order:

1. **Registration.** An unregistered or malformed permission is **denied** before anything else.
2. **Baseline.**
   - `public`: allowed.
   - `authenticated`: allowed for a signed-in human. Roles and grants are irrelevant.
   - `restricted`: continue to step 3.

   A **device** never satisfies `authenticated`. For `restricted`, it is decided only by its own
   device permissions, unscoped, exactly as today (ADR 0036). Roles and grants never apply to
   devices.
3. **Account state.** Once account status exists (ADR 0074), a deactivated Account is denied
   everything except `public`. Its assignments are retained, so reactivation restores them.
4. **Active sources.** Core collects every active source that yields the permission:
   - role assignments whose role (not archived) contains the permission, or contains a permission
     that implies it;
   - direct and relationship grants of the permission, or of a permission that implies it.

   *Active* means all of the following:
   - not revoked;
   - either no expiry, or `expiresAt > now`;
   - the permission's record is `active`, not `dormant` or `pending review` (§11);
   - dependencies follow only the permission's last **approved** declaration (§11).
5. **Scope match.** A source matches if it is **unscoped**, which covers every scope, or if its
   scope **equals any one** of the candidate scopes.
   - With no candidate scopes, the check is unscoped, and only unscoped sources match.
   - Core has **no scope hierarchy**. A module that knows a resource lies in a group, inside a
     ministry, passes all of them as candidates (at most 16), and the check succeeds if any matches.
     Containment stays with the module that owns the structure.
6. **Platform owner, transitional.** Until A4 replaces it, platform-owner status still satisfies
   any `restricted` check, exactly as today. Nothing here extends or depends on it.
7. **Decision.** Allowed if at least one source matched, otherwise **denied**.

**Invariants:**

- **Deny by default, and the result is a union of grants.** There are no deny rules, negative
  grants, or precedence orderings, so adding a source can only add access and removing one can only
  remove access.
- **There is one procedure.** Route gates, module in-handler checks, the UI permission view, and
  explanations (§8) all call the same evaluator. An explanation can never disagree with a decision,
  and a property test in the implementation enforces that.
- **No caching beyond one request.** A revocation or expiry takes effect at the next check. A
  realtime stream re-authorizes when it reconnects, at most every five minutes.
- **Infrastructure failure is never a decision.** A database error raises a sanitized `503`, never
  a silent deny or allow (ADR 0013).

### 6. Who may change access: granting, revoking, and editing follow separate rules

New Core permissions, all `restricted`:

| Permission | Allows | Scope |
| --- | --- | --- |
| `core.authorization.roles.manage` | create, edit, archive, unarchive roles; accept template updates; review dormant permissions (§11) | unscoped only |
| `core.authorization.roles.assign` | assign roles, revoke assignments, change their expiry | unscoped, or delegated at any declared scope |
| `core.authorization.grants.manage` (existing) | direct grants, including scope and expiry changes | unscoped, or delegated at any declared scope |
| `core.authorization.access.inspect` | read any Account's effective access and explanations (§8) | unscoped only |

The two delegable management permissions accept **any** declared scope type. That is the one
exception to "a permission accepts only the scope types it declares", and it is reserved for these
Core permissions. It is what lets an administrator make someone a "Youth access manager" without
making them an administrator.

**Administrative authority** is the set of permissions Core marks `administrative`: today, every
`core.authorization.*` permission. A4 may add others, such as delegable Settings permissions. Modules
cannot mark a permission administrative. Assignments and grants that yield any administrative
permission get the extra protection described below.

**What counts as delegable.** Only these sources count as authority to hand on, or to judge another
person's access by:

- the delegator's own **role assignments** and **explicit direct grants**;
- the transitional platform-owner bypass, until A4.

Relationship grants do not count. A roster place is not authority to give access to others.
Emergency access does not count either (A5).

#### Granting: assign a role, create a grant, or extend an expiry

The delegator needs all of the following:

1. **The management permission at a scope covering the target.** That is `roles.assign` or
   `grants.manage`, held unscoped or at a scope that covers the target scope (see *Scope coverage*).
2. **Every permission the grant yields, at a scope covering the target.** "Yields" includes the
   whole `implies` closure, so dependencies are delegated only by someone who holds them.
3. **Delegable sources that last at least as long as the grant.** For each yielded permission, the
   delegator's own delegable source must have no expiry, or an expiry at or after the requested
   one. A grant without an expiry therefore needs non-expiring sources. Someone holding a role until
   Sunday cannot hand it on until next month.
4. **For administrative permissions, the delegator's own source must be unscoped.** Administrative
   authority is never handed on from a scoped source.

#### Revoking: revoke an assignment or grant, or shorten an expiry

The revoker needs:

1. **The management permission at a scope covering the target.**
2. If the target yields **administrative** permissions, the revoker must hold **every
   administrative permission it yields**, unscoped. This is peer-or-higher protection: a delegated
   access manager cannot remove or weaken an administrator's authority.

The revoker does **not** need to hold the target's content permissions. An access administrator can
remove someone's Safeguarding or Finance access without being able to read either. Taking access
away must never require holding the protected content it guards.

Removing the *last* administrative authority in an installation is A4's question, not this ADR's.

#### Editing roles

Editing a role changes access for **everyone** who holds it, at every scope and for every expiry
they hold it with. An edit that **expands** what the role yields therefore counts as granting it to
all of them at once, under the strongest form of the granting rule:

- **Expanding edits.** These are adding a permission, accepting a template update that adds one, and
  unarchiving a role. The editor must hold each newly yielded permission, including its `implies`
  closure, **unscoped and without expiry**, from delegable sources. Anything less would let an edit
  give an existing holder more than the editor could have granted them directly. That is the
  indirect escalation path this rule closes.
- **Narrowing edits.** These are removing a permission and archiving. They need `roles.manage`. If
  the role yields administrative permissions, the editor also needs those permissions themselves,
  under the same peer-or-higher rule as revoking.
- **A role's scope type cannot be changed** while it has assignments, because that would move every
  holder's access. Create a new role instead.
- **Assigning a role never lets the assigner expand it.** Assigning and editing are separate
  permissions, checked separately.

Expansions that arrive **without** anyone editing a role, from module upgrades and reinstallation,
are held for review instead (§11). They never take effect silently.

#### Scope coverage, without a Core hierarchy

A delegator's source at scope `P` covers a target scope `S` when:

- the source is unscoped; or
- `S` equals `P`; or
- **the module that owns `S`'s scope type confirms, server-side, that `S` lies within `P`.** It does
  this through a `contains(parent, child)` function on its scope directory. It may only claim
  containment in scope types it declares or depends on.

The containment answer always comes from the owning module's own data. Never from the request, and
never from the delegator. If no module confirms containment, the source does not cover the target,
and a delegated leader of the Youth ministry may assign only at Youth itself. Core stores no
hierarchy, and a confirmation is evaluated when the delegation is made, against current data. A later
reorganisation does not retroactively widen anyone's past delegations, which remain exact assignments
at exact scopes.

Until A4, a platform owner satisfies all of these checks through the bypass, so nothing an owner can
do today is lost.

### 7. How modules check authorization

Everything below is reached through `@ekklesia/module-sdk`. None of it imports Core.

**Route gates keep working, and become scope-aware without becoming unsafe.** A route still names
one permission it declared. For a permission that accepts scopes, the route also says where the
scope comes from:

| Route declares | The gate allows | Who checks the resource |
| --- | --- | --- |
| nothing (every route today) | **unscoped holders only** | — |
| `scope: { param: "ministryId", type: "people.ministry" }` | holders at the scope built from that path parameter, or unscoped holders | the gate itself |
| `scope: "in-handler"` | holders at **any** scope, or unscoped | the handler, which **must** call `require` or `filter` below |

The default is the safe one: a scoped holder never passes a gate that did not opt in. `in-handler`
is an explicit declaration that the handler narrows access. The module CI harness (ADR 0047) gains
a check that flags an `in-handler` route whose handler never calls the authorization service.

**In-handler checks** live on the request context. They are bound to that request's principal; the
module passes permissions and scopes, never a principal:

- `authorization.check(permission, { scopes })` returns `true` or `false`.
- `authorization.require(permission, { scopes })` throws the platform's standard `403`.
- `authorization.filter(permission, items, (item) => scopes)` returns only the items the principal
  may act on. It is batched and bounded, so list endpoints do not make one query per row.

The rules for these calls:

- **Own namespace only.** A module checks its own permissions, at scope types those permissions
  accept. Checking another module's permission means calling that module's capability.
- **Unknown denies.** An undeclared permission, an unaccepted scope type, or a malformed scope
  makes `check` return `false`, and `require` and `filter` throw a sanitized programming error in
  development. They never allow.
- **Candidate scopes come from trusted resource context, never from the request.** A module derives
  them from its **own stored record** of the resource being accessed, loaded server-side: the scope
  the resource belongs to, and the containers the module itself records for it.
  - A value from the request body, a query string, or a header is never passed as a candidate.
  - The one exception is a `param` route. There the path parameter **identifies the resource being
    accessed**, and the handler must select its data by that same parameter, so the scope checked is
    the scope served.
  - Core validates every candidate's syntax and type acceptance, and that the scope type is the
    module's own or one it depends on.
  - Core cannot verify that a module's stored containment is true. That is the trusted-module
    boundary (`security.md`), covered by review, the CI-harness check, and the template example.
- **Existence is the module's to protect.** When a resource is missing **or** the principal may not
  view it, the module returns the same response (normally `404`), so a denial cannot be used to
  probe for things a person cannot see.

**Module UI** keeps `permissions.has(id)`, with today's meaning: the viewer holds it unscoped. It
gains `permissions.scopes(id)`, which returns `"all"`, the list of scopes the viewer holds it at
(bounded), or none. That is the viewer's own access, used to show or hide controls. Deciding about
a particular resource is always the module's API's job, never the browser's.

**Devices** are unchanged: a display's permission is a device permission, not a role.

### 8. Explaining access without exposing protected information

- **Explanations share the decision's code path.** They are produced by the evaluator in an
  *explain* mode.
- **The output is authorization metadata only:**
  - the decision;
  - each contributing source: role (name), direct grant, relationship grant (the owning module, never
    its `sourceRef` contents), dependency ("included by X"), or baseline;
  - each source's scope and expiry.

  It never includes resource contents or another module's data.
- **Scope labels are resolved for the viewer.** The module that owns a scope type provides a label
  lookup for it, and Core asks it on behalf of the viewer. A scope the viewer may not see is shown
  as *a scope you can't view*, so an explanation never reveals the existence or name of something
  the viewer cannot see.
- **Denials** can say "no role or grant gives this permission at this scope". They can also list
  near misses the viewer is entitled to see: expired within the last 30 days, revoked, or held at a
  different scope (subject to the label rule).
- **Who sees what:**
  - **Everyone:** their own roles, grants, and expiries, from "Your account" (DESIGN.md §4.5). They
    see what they have, never other people's access.
  - **Holders of `core.authorization.access.inspect`:** any Account's effective access, plus *why
    allowed / why denied* for a permission and scope. Each inspection of another Account is audited
    (A7).
- **What an end user sees on a denial** is the human-readable description of the permission the
  route needed ("You don't have permission to *edit events*"). The API response adds only the
  permission id. It never adds the scope, the sources, or whether the resource exists.

### 9. Audit events, coordinated with A7

Each event records identifiers only: actor, subject Account, role, permission, scope, expiry, and an
optional reason. Never names or emails (ADR 0019). A7 decides the store, retention, and readers;
this list is what A7 must cover.

- **Roles:**
  - `role.create`, `role.update` (each permission added or removed, scope type, name), `role.archive`;
  - `role.template.install`, `role.template.update.accept`.
- **Role assignments:** `role.assign`, `role.assignment.revoke`, `role.assignment.expiry.change`.
- **Grants:** `grant.create`, `grant.revoke` (existing), `grant.expiry.change`.
- **Relationship grants:** `grant.relationship.create` and `grant.relationship.revoke`, with the
  module as actor.
- **Registry changes at startup:** `permission.registered`, `permission.dormant` (its module was
  removed), `permission.returned` (now pending review), and `permission.declaration.expanded`
  (pending review).
- **Review decisions (§11):** `permission.reactivate`, `permission.declaration.accept`, and
  `permission.dormant.purge`. Each is recorded with the reviewer and the compatibility facts they
  were shown.
- **Inspection:** `access.inspect` when someone views another Account's access.
- **Expiry is not an event.** An expired source simply stops matching. The expiry was recorded when
  the source was created or changed, so history can say when access ended without a background job.

### 10. Compatibility and transition

- **Existing permissions are unchanged.** Every permission declared today has no `scopes` and no
  `implies`, so it evaluates exactly as before.
- **Existing grants are unchanged** and become one kind of source among several.
- **Existing route gates are unchanged.** A route without a scope declaration keeps today's meaning.
- **The owner bypass stays until A4**, which replaces it with ordinary, revocable role assignments
  and a migration for existing installations. A3 builds the roles A4 needs, and decides nothing about
  who holds them.
- **Settings sections** that are owner-only today (General, Branding, System) stay so until A4
  gives them delegable permissions.
- **Signage needs no change and no release.** Its six permissions are unscoped `restricted`
  permissions with no dependencies. Administrators can put them in custom roles immediately. A later
  Signage release *may* adopt manifest version 10 to declare `implies` (each `*.manage` implies
  `signage.view`) and a starter "Signage editor" template. That is an improvement, not a
  requirement.
- **Modules on manifest 8 or 9** keep their current behaviour indefinitely. Using scopes,
  dependencies, templates, relationship grants, or in-handler checks requires manifest version 10
  and a `compatibility.platform` range that admits the first Core release providing them.

### 11. Dormant permissions, and declaration changes that would expand access

Core keeps a **permission record** for every permission it has ever registered. It holds the owning
module, a state (`active`, `dormant`, or `pending review`), the last **approved declaration**
(baseline, scope types, `implies`), the module version it came from, and when it last changed. At
each startup Core compares the discovered registry with these records:

| What startup finds | What happens |
| --- | --- |
| The same modules as before (an ordinary restart) | Nothing changes. Nothing to review. |
| A module disabled or re-enabled (ADR 0028) | Nothing changes. A disabled module is still discovered, and its permissions stay registered (ADR 0028), so enablement never causes dormancy or review. |
| A module upgraded, with permission declarations unchanged or **narrowed** (fewer `implies`, fewer scope types, a stricter baseline) | Applied at once. Narrowing only removes access. |
| A new module, or a new permission | Recorded `active`. Nothing references it yet, so there is nothing to review. |
| A recorded permission **missing** (its module removed, or a version that no longer declares it) | It becomes **`dormant`**. Every role entry, direct grant, and relationship grant for it, and every role assignment's share of it, stops authorizing. All of them are **preserved**, not deleted. |
| A `dormant` permission **reappears** (the module reinstalled, or a later version declaring it again) | It becomes **`pending review`**. It is registered and visible, and it **still does not authorize**. |
| An `active` permission's declaration **expands** (a new `implies` target, or a looser baseline) | The expansion is **`pending review`**. The last approved declaration stays in force until the expansion is accepted. |

Dormancy needs the module to be **actually absent**. A package that is present but fails validation
aborts startup instead of being skipped (ADR 0014, 0028), so a broken deployment can never silently
make permissions dormant.

**Review.** A holder of `core.authorization.roles.manage` reviews pending permissions, usually per
module, from Settings or an operator command. Core first shows the **compatibility facts**:

- the module version that was removed and the version that returned;
- the returned declaration against the last approved one: baseline, scope types, `implies`, and
  description, with every difference flagged;
- what the decision affects: which roles, how many assignments and grants, how many Accounts, and
  whether any of them sit at a scope type that no longer has an owner.

The reviewer then chooses, per permission or for the whole module:

- **Reactivate.** The preserved entries authorize again. This is allowed directly when the returned
  declaration is **identical to or narrower** than the approved one, because it restores access an
  administrator already granted. If it is **wider**, accepting the difference is an expanding edit:
  the reviewer must hold each newly implied permission unscoped and without expiry (§6).
- **Keep dormant.** Nothing changes. The question stays open and is shown in diagnostics.
- **Start fresh.** The preserved role entries are removed and the grants revoked, as an audited purge.
  The permission becomes `active` with no holders.

**New grants of a permission wait for that decision.** A permission that is `pending review` cannot be
newly granted or added to a role, so the review cannot be bypassed by granting afresh.

**Accepting a declaration expansion** on an `active` permission uses the same rule: the reviewer must
hold the newly implied permissions unscoped and without expiry. A looser baseline is accepted the
same way. Until then, the permission keeps its stricter approved baseline.

Until A4, a platform owner can review through the bypass.

## Scenarios

**1. A volunteer serving in two ministries.** An administrator creates the role "Ministry Volunteer"
with scope type `people.ministry`, containing `scheduling.roster.view` and
`scheduling.availability.manage`. Sam is assigned it twice, at `people.ministry:youth` and at
`people.ministry:worship`.

- `GET /scheduling/ministries/:ministryId/roster` declares a `param` scope. For Youth and Worship it
  is allowed; for Children's it is **denied**, because there is no source at that scope.
- `GET /scheduling/rosters` declares `in-handler`, so the gate lets Sam in. The handler calls
  `filter`, and Sam sees exactly Youth's and Worship's rosters.
- Revoking the Worship assignment changes the next request only. Youth is unaffected.

**2. A role that expires.** Lee is assigned "Event Coordinator" (unscoped) until Sunday 23:59.

- On Monday, every check that relied on it is denied, with no background job.
- An administrator's *why denied* view shows "Event Coordinator — expired Sunday 23:59".
- Extending it is one audited `role.assignment.expiry.change`, not a new assignment.

**3. A temporary individual permission.** A visiting technician gets a direct grant of
`media.livestream.schedule` for seven days.

- The declaration `implies` `media.livestream.view`, so the technician can see what they schedule.
- No role is created.
- On day eight both are gone, because the implied permission was never stored separately.

**4. An administrator whose role is revoked.** Pat holds a role containing
`core.authorization.roles.assign` and `core.modules.lifecycle.manage`.

- **Who can revoke it.** Pat's role yields an administrative permission (`roles.assign`), so the
  revoker needs `roles.assign` **unscoped**. That is peer-or-higher protection. The revoker does
  *not* need `core.modules.lifecycle.manage`, because revoking never requires holding the content it
  removes.
- **Who cannot.** Robin is a delegated "Youth access manager", holding `roles.assign` at
  `people.ministry:youth`. Robin can revoke Youth volunteers' roles without holding their content
  permissions, but **cannot** revoke or shorten Pat's role.

When the revocation happens:

- Pat's next request to those routes is denied.
- Pat stays signed in, because an authenticated session is not a permission. Pat keeps every
  `authenticated` baseline.
- Any open realtime stream that relied on the role ends at its next reconnection, within five
  minutes.
- *Transitional caveat:* if Pat is also the platform owner, the bypass still applies until A4.
  Whether the last administrative authority may be removed is also A4's decision, not this one's.

**5. A module checking access to one resource.** Calendar declares `calendar.events.edit` with
`scopes: ["people.ministry", "groups.group"]`, and routes `PUT /events/:id` as `in-handler`.

1. The handler loads event 42, which belongs to group G inside ministry Youth.
2. It calls `require("calendar.events.edit", { scopes: ["groups.group:G", "people.ministry:youth"] })`.
3. A Youth leader passes through the ministry scope, and a leader of G passes through the group
   scope. A leader of another group fails.
4. If the person cannot even view event 42, the handler answers `404`, exactly as it would for an
   event that does not exist.

Core never learned what an event is, or how groups nest.

**6. Signage during the transition.**

- **Unchanged:** the platform owner keeps full Signage access through the bypass (until A4), and
  paired displays keep `signage.display.view` as a device permission.
- **New:** an administrator creates a custom role "Signage editor" with `signage.view`,
  `signage.timelines.manage`, and `signage.assets.manage`, and assigns it to Jordan. Jordan's
  Dashboard now lists Signage, its UI's `permissions.has` reflects those three, and every Signage
  route gate passes.
- **Without dependencies:** until Signage declares `implies`, the role editor shows that
  `signage.timelines.manage` alone would not let Jordan open Signage. It suggests adding
  `signage.view`; it does not add it silently.
- **Disabling and re-enabling Signage**, or restarting, changes nothing about Jordan's role (§11).
- **Removing Signage** makes its permissions `dormant`: the "Signage editor" role and Jordan's
  assignment are kept but stop authorizing.
- **Reinstalling Signage later** makes them `pending review`. An administrator sees the versions and
  any declaration differences, then reactivates, after which Jordan's access returns. Nothing comes
  back on its own.
- Signage's code, manifest, and release are untouched.

## Alternatives

- **Roles as built-in, fixed sets** (Owner, Admin, Staff, Volunteer). Rejected: DESIGN.md §10.3
  makes templates editable starting points, and fixed roles are exactly the privileged accounts this
  stage removes.
- **Copying a role's permissions into grants on assignment.** Rejected. Editing a role would then
  not reach existing holders, and history would show hundreds of grants where an administrator made
  one decision.
- **Deny rules or negative grants.** Rejected for this version. They need precedence rules, make
  "why was this allowed?" depend on ordering, and turn adding a role into something that can remove
  access. The cost is that an exception ("all of Youth except this one group") must be modelled by
  scoping more narrowly, not by subtracting.
- **A scope hierarchy kept by Core.** Rejected. Ministries, groups, campuses, and events are owned by
  different modules and change independently. A Core copy of their nesting would be a second source
  of truth. Modules pass candidate scopes instead.
- **Free-form scope strings** (today's `AuthorizationScope`). Rejected for new grants. Without a
  declared type, nothing can validate a scope, label it, or check that a permission accepts it.
  Typed `type:id` references keep the existing column and add those checks.
- **Letting route gates admit scoped holders by default.** Rejected. Every existing handler assumes
  the gate means "may do this everywhere", so scoped holders would see everything. Opting in is
  required.
- **Allowing modules to check any permission** (Core's, other modules'). Rejected. A module could
  then make decisions that belong to another module, coupling their versions. Capabilities are the
  supported route between modules.
- **Caching effective access** per session or for minutes. Rejected for now. It would delay
  revocation, which is exactly what scenario 4 must not have. Per-request evaluation is cheap at a
  church's scale, and the implementation measures it.
- **Unrestricted delegation**: anyone who may assign roles may assign any role. Rejected in favour of
  delegable-authority checks for granting (§6).
- **Revocation by the same rule as granting** (an earlier draft of this ADR). Rejected. It would make
  an access administrator hold every protected content permission just to remove someone's access.
  Revocation is instead bounded by management scope plus peer-or-higher protection for
  administrative authority (§6).
- **Reactivating a reinstalled module's permissions automatically** (an earlier draft of this ADR).
  Rejected. Reinstallation can bring a different version with different meanings, so returning access
  is an administrator's decision, made with the differences in front of them (§11).

## Consequences

- Churches get roles, scopes, expiry, and dependencies with one evaluator behind every check, and
  explanations that cannot drift from decisions.
- Modules can protect individual resources without importing Core, and with a default that stays
  safe for routes written before scopes existed.
- A4 has what it needs to replace the platform owner with an ordinary, revocable administrative role.
- Manifest version 10 now carries Stage 2's declarations from both ADR 0075 and this ADR. Its
  contracts slice ships them together.
- New Core tables (roles, role permissions, role assignments) and new audit actions are needed. The
  existing grant table, its equivalence rules, and its history are kept.
- In-handler scope checks rely on the module calling them, with candidate scopes taken from its own
  stored resource context. That is a review and CI-harness concern, stated plainly, consistent with
  trusted in-process modules.
- **Granting, revoking, and editing have different rules (§6).**
  - Access administrators can remove access they cannot read.
  - Delegated administrators cannot touch higher authority.
  - A role edit can never be used to grant existing holders more than the editor could grant
    directly.
- **Access never returns silently (§11).** Removing a module, or a module upgrade that widens a
  permission, leaves an explicit review in Settings and diagnostics. Restarts and disable/enable
  never do.

## Implementation slices (each its own pull request, none started)

1. **Contracts.** `scopes`, `implies`, and `relationshipGrantable` on permission declarations;
   scope-type and role-template declarations; route scope declarations; the in-handler
   authorization, relationship-grant, and UI scope interfaces. All of this is in manifest version 10,
   together with ADR 0075's declarations. Validation covers acyclic `implies`, own-namespace targets,
   scope-type acceptance, and dependency-gated foreign scope types.
2. **Storage.** Additive Core tables for:
   - roles, role permissions, and role assignments, with equivalence and serialization following
     ADR 0019, and the expiry-change operation;
   - **permission records**, holding state and the last approved declaration (§11), seeded as
     `active` from the current registry so that an existing installation starts with nothing to
     review.

   New audit actions follow A7's model.
3. **Evaluator.** Collecting sources, the dependency closure, candidate-scope matching, explain mode,
   and account-state denial. Tests must include:
   - a property test that *explain* always agrees with *authorize*;
   - the six scenarios above;
   - unknown, expired, revoked, and archived sources;
   - `dormant` and `pending review` permissions never authorizing;
   - an unaccepted declaration expansion being ignored.
4. **HTTP and administration.** Roles, assignments, scoped grants, expiry changes, the effective-access
   and explanation endpoints, scope-label and `contains` lookups, and the §11 review (reactivate, keep
   dormant, start fresh, accept an expansion). Tests must cover the §6 rules separately:
   - granting checks scope coverage, the `implies` closure, and expiry against the delegator's own
     sources;
   - revoking needs no content permissions;
   - a delegated manager cannot revoke, shorten, or edit administrative authority;
   - an expanding role edit by someone without unscoped, non-expiring holdings is refused, even when
     they could assign the role;
   - containment comes only from the owning module.

   They must also cover the startup comparisons: restart, disable and enable, removal, reinstall,
   and a declaration expansion.
5. **Module runtime.** Route scope parameters, the `in-handler` gate, `check`, `require`, and
   `filter`, relationship grants inside the ABI transaction, `permissions.scopes`, and the CI-harness
   check. `templates/module` gains a worked example.
6. **Settings → Roles & Access UI.** This is a separate design and UI pull request following
   DESIGN.md §10.

A4 follows: the owner migration and the delegable Settings permissions.
