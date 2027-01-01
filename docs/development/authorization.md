# Authorization

Phase 4C establishes Core's authorization foundation and wires it into `apps/api` over HTTP. Phase
5A extends that same system so an installed module's declared permissions are enforced and
grantable through the identical mechanism as Core's own. This page covers all of it: the
schema/evaluator/store/registry Core owns, the platform-owner bootstrap operation, the
enforcement/endpoints `apps/api` exposes, and how module manifests contribute to the one platform
permission registry. See [Identity](identity.md) for the identity foundation this builds on,
[API](api.md) for the HTTP transport it is mounted into, [Module development](../module-development/README.md)
for the manifest shape that declares module permissions, and
[ADR 0013](../architecture/decisions/0013-core-authorization-and-owner-bootstrap.md) /
[ADR 0014](../architecture/decisions/0014-module-permission-declarations-and-platform-registry.md)
for the durable architectural decisions this page describes in more implementation detail.

## What this is, and is not

An operator can bootstrap exactly one platform owner for a deployment; a platform owner, or anyone
they delegate to under ADR 0076 §6, can administer roles, role assignments, and *explicit*
authorization grants over HTTP for any registered permission, Core-owned or module-owned
([below](#who-may-change-access-adr-0091)); a module can register its own HTTP routes and
have them mounted, enforced, and reachable in production (see
[API](api.md#module-http-routes)); and every enforced route fails closed on infrastructure trouble
instead of silently allowing or denying. It is **not** possible to manage groups, teams, or
tenants; management can be delegated at a module's scope, within what the owning module says lies
within it ([below](#scoped-delegation-and-scope-labels-adr-0095)); an Account can see its own effective
access and why, and an inspector anyone's ([below](#effective-access-and-inspection-adr-0092)); there is no user-deletion endpoint, owner-management HTTP endpoint, or owner-recovery
workflow (revoking or re-granting platform-owner status is not exposed at all, and deleting the last
owner does not reactivate bootstrap); there are no service accounts or API tokens, so only
cookie-authenticated
browser callers can reach mutation routes, Core-owned or module-owned. Relationship-derived grants
(for example, automatic access from a roster assignment) are written only by their module, in its
own database transaction, of permissions an administrator approved for them
([below](#relationship-grants-adr-0096)); the generic grants API structurally cannot create or revoke
them.

**Partly built:** [ADR 0076](../architecture/decisions/0076-roles-grants-and-effective-authorization.md)
designs the next model. Its storage (task 14) and its evaluator (task 16,
[ADR 0090](../architecture/decisions/0090-the-evaluator-decides-from-permission-records.md)) are built,
below: roles, approved `implies`, and candidate scopes decide access, and permission records gate
it. Task 17a's routes administer roles, assignments, and grants under §6
([ADR 0091](../architecture/decisions/0091-authorization-administration-and-delegation-rules.md),
below), and task 17b's routes explain access
([ADR 0092](../architecture/decisions/0092-effective-access-and-inspection.md), below), and task
17c's review lists what waits and records keep-dormant, while the host operator reactivates, starts
fresh, and accepts expansions
([ADR 0093](../architecture/decisions/0093-permission-review.md), below). Scope checks in modules
(task 18a, [ADR 0094](../architecture/decisions/0094-module-runtime-authorization.md)), and scoped
delegation and scope labels through the modules' scope directories (task 18b,
[ADR 0095](../architecture/decisions/0095-scope-directory-and-scoped-delegation.md), below), are
built. Relationship grants inside a module's transaction (task 18c) are not built yet.

- **Roles.** Editable, optionally scoped, assignable with an optional expiry.
- **Scoped grants.** Scopes are typed (`<scope-type>:<id>`), and declared by the module that owns
  them.
- **Permission dependencies** (`implies`).
- **Relationship grants** that modules create atomically with their own data.
- **One evaluator** that unions every active source, denies by default, and powers route gates,
  module in-handler checks (`check` / `require` / `filter`), and explanations alike.
- **Separate rules for changing access.**
  - **Granting** needs delegable authority covering the scope, the `implies` closure, and the expiry.
  - **Revoking** needs management authority over the target's scope, plus peer-or-higher authority
    for administrative access, but never the content permissions being removed.
  - **Expanding a role** needs unscoped, non-expiring holdings.
- **Dormant permissions.** When a module is removed, access involving its permissions is preserved
  but inactive. Reinstalling it never reactivates that access: an administrator reviews it first.
  Restarts and disabling or re-enabling a module never need review.
- **No platform owner** ([ADR 0077](../architecture/decisions/0077-administrative-authority-without-a-permanent-owner.md)).
  - Administration comes from editable, revocable roles (Administrator, Operations administrator).
  - The owner bypass and owner-only Settings sections are removed at a single cutover release, which
    converts owners by migration and excludes protected content.
  - Administrators grant **classified**, non-protected module access deliberately and visibly,
    through `core.authorization.module-access.administer`, and never hold module content implicitly.
  - Host-verified recovery re-establishes administration when none remains.
  - While another active administrator exists, a recovery is contested. Its temporary authority
    cannot weaken an administrator, make anyone an administrator, or shorten its own waiting
    period.
- **Protection levels** ([ADR 0078](../architecture/decisions/0078-protected-content-and-emergency-access.md)).
  - Every permission is `public`, `internal`, `sensitive`, or `safeguarding`. Unclassified (manifest
    8 or 9) permissions are treated as protected wherever access would widen.
  - Protected access comes only from someone who holds it, from an approved, narrow, time-limited
    **access request**, from **emergency access** (`sensitive` only, only when no custodian exists,
    and never for whoever caused the gap), or from an announced **custodian appointment**.
  - Revocation reaches `safeguarding` content before its next delivery: realtime is re-authorized
    before every delivery, and objects are served through authorized routes with no bearer URLs.
  - No administrator, recovery, or role edit reaches protected content implicitly, and nothing reaches
    end-to-end encrypted content.
- **Invitations** ([ADR 0079](../architecture/decisions/0079-invitations-and-email-first-registration.md)).
  - An invitation offers exactly what its inviter could grant directly.
  - Every item is checked again against the inviter's authority **at acceptance**. Items that fail
    are dropped visibly, and the account still proceeds.
  - Acceptance needs the invited mailbox's credential, plus, for an existing account, a session for
    that address. Elevated invitations also need a fresh sign-in.

## `core.accounts.display-names.read`

`restricted`, protection `internal` (ADR 0078 §1), registered from task 15 (ADR 0088 §8). It lets a
person see other people's display names in the module routes that show them, and nothing else.
Core evaluates it for the request's principal on every display-name lookup; until roles decide
access (task 16), it is held by an explicit grant or through the owner bypass.

## The evaluator: records, sources, and explanations (ADR 0090)

ADR 0076 slice 3 (Stage 2 implementation plan, task 16). `createAuthorizationEvaluator`
(`core/src/authorization/evaluator.ts`) is Core's one decision procedure. It takes one port,
`createAuthorizationFactsReader` (`facts.ts`), which reads in **one SQL statement**:
- the requested permissions' records, with every other record of the same owner;
- the Account's live and recently ended grants and role assignments of those permissions;
- its status row and its owner row.

Nothing is cached beyond one call. In order:
1. **A malformed request denies**: a permission, a baseline, or more than 16 candidate scopes.
2. **A device** is decided as before: `public` allows, `authenticated` never does, and `restricted`
   only by its own device permission, unscoped. Records never apply to it.
3. **Nobody signed in** is allowed only a `public` permission whose record is active and approved
   `public`.
4. **A deactivated Account** is denied everything else (ADR 0088).
5. **The owner bypass** allows a platform owner every registered permission, whatever its record
   says, until task 27b.
6. **The record:** none, `dormant`, or `pending_review` denies everyone. The baseline applied is the
   stricter of the registry's and the approved one.
7. **`restricted`:** allowed by a live grant, relationship grant, or role assignment (its role not
   archived) of the permission, or of one whose **approved** `implies` reach it (within the same
   owner, every link active). A relationship grant counts only while its own permission's approved
   declaration allows relationship grants (ADR 0096 §7); otherwise it is the near miss
   `relationship-not-approved`. An unscoped source matches any check; a scoped one only a check that
   names its scope among the candidates, and only at a scope type the approved declaration accepts.
   A permission with no approved scope types is unscoped only, so a narrowing to none removes its
   scoped access at once. The two management permissions also accept every scope type a running
   module declares (ADR 0095 §3).

`explain` returns the same decision with its outcome (why it was denied), its sources (including
"included by X"), and its near misses (ended within 30 days, or at another scope). `authorizeMany`
decides several permissions from one read, `holdingsMany` where the principal holds each
(ADR 0094, [below](#module-runtime-authorization-adr-0094)), and `explainEveryScopeMany` the
explanations those holdings are read from (ADR 0095). Explanations are exposed by task 17b's
routes ([below](#effective-access-and-inspection-adr-0092)). A failure to read the facts is a
sanitized `503`, never a decision. Core's own route gates pass no candidate scopes, so they are
unscoped, except the grant and assignment routes, which admit a management permission held at a
scope (ADR 0095); a module route may declare a scope (ADR 0094).

## Roles, assignments, and permission records

ADR 0076 slice 2, with [ADR 0087](../architecture/decisions/0087-role-and-permission-record-storage.md)
(Stage 2 implementation plan, task 14). Migration `core:0018_roles_permission_records` adds four
tables. **The evaluator reads them** (task 16, above), and task 17a's routes write them
([below](#who-may-change-access-adr-0091)).

- **`ekklesia_core_role`, `_role_permission`, `_role_assignment`.** `createRoleStore`
  (`core/src/authorization/role-store.ts`) creates, renames, describes, archives, and unarchives
  roles, adds and removes their permissions, changes a role's scope type, and assigns, revokes, and
  changes the expiry of assignments. A role is never deleted. An assignment's equivalence is
  (Account, role, scope), serialized like a grant's (ADR 0019). The store enforces the data's rules
  (ADR 0087 §5): a registered permission whose record is `active`, a scoped role holding only
  permissions that accept its scope type, a scope of the role's type, a future expiry. **It does not
  check who may make a change** (ADR 0076 §6): the routes do (task 17a, below).
- **`ekklesia_core_permission_record`.** One per permission Core has ever registered: its owner,
  its state (`active`, `dormant`, `pending_review`), its approved declaration, and a pending one
  awaiting review. **Every API start compares the registry with them**
  (`core/src/authorization/permission-records.ts`): a new permission is recorded `active`; a missing
  one becomes `dormant`; a returning one waits in `pending_review`; a narrowing applies at once and an
  expansion waits. Disabled and blocked modules stay registered, so enablement changes nothing. The
  first start of an installation records every registered permission `active`, so there is nothing
  to review.
- **What waits for review is current.** A pending declaration follows the installed module's
  description and version (`permission.pending.refreshed`); the approved one stays as it was approved.
  Only a change of meaning (baseline, scope types, `implies`) is a narrowing, an expansion, or a return.
- **A start that fails takes nobody's access away** (ADR 0143 §6). The comparison runs twice at a start.
  Before any module starts, it records only what is new. Once every module has started, and before the
  first request is answered, it records the rest: what became `dormant`, returned, narrowed or widened.
- **The host operator's way back** (ADR 0087 §8, ADR 0089, task 15a). One start with a different
  registry can make permissions dormant, Core's included, and from task 16 that suspends access. The
  operator's command returns them without any product permission:
  `pnpm permissions:records` lists what is suspended and what recovery would do, and
  `pnpm permissions:reactivate -- --permission <id> | --module <id> | --core [--dry-run]` returns the
  selected `dormant` or `pending_review` records the current registry declares to `active`
  (`core/src/authorization/permission-recovery.ts`, `core/src/cli/permission-records.ts`).
  - **Under the intersection.** The active declaration is what the approved and the current
    declarations have in common (ADR 0087 §2's rule), and whatever the current one adds stays pending
    until it is accepted (`permissions:accept-expansion`, ADR 0093). It never creates a grant, assigns
    or edits a role, or approves an expansion.
    A permission the registry does not declare stays as it is.
  - **The owner role only.** It connects with the migration credential, and refuses, inside its
    transaction, any session whose `session_user` does not own the record table. Migration 0020's
    capture function describes a return to `active` only by its `permission.reactivate`, in such a
    session; any other return to `active`, the runtime role's included, is recorded as unattributed.
  - **Serialized with the startup comparison**, under the same table lock, and all or nothing. A
    later start with a different registry decides again (ADR 0087 §3), so the cause must be fixed
    first (deploy/README.md, *Recovering suspended permission records*).
  - Task 16 does not enforce the records until this is merged and verified.
  - **Two more host decisions (ADR 0093, task 17c).** Each takes `--permission` only, and each
    accepts `--dry-run`.
    - `pnpm permissions:start-fresh -- --permission <id>` removes a suspended permission from every
      role and revokes its grants, then reactivates it with no holders. It is refused, changing
      nothing for the whole selection, dry run included:
      - while another permission's approved declaration implies it (`PERMISSION_RECOVERY_IMPLIED`);
      - unless the declaration reactivation approves is `restricted`
        (`PERMISSION_RECOVERY_BASELINE`). An `authenticated` or `public` baseline holds it for
        every signed-in Account or everyone with no role or grant to remove. Reactivate it instead,
        or start it fresh once the installed software declares it `restricted`: reactivation
        approves the stricter baseline.
    - `pnpm permissions:accept-expansion -- --permission <id>` approves an active permission's
      pending expansion exactly as recorded. It is refused while it would newly imply a suspended
      permission. Migration 0022's capture function describes it only in the owner's own session.
      Its preview, and its record, say whether it lets the module create relationship grants of the
      permission (ADR 0096 §7). A reactivation's preview says whether relationship grants were
      dropped or are left pending; a reactivation never approves them.
  - **Migration 0023 required.** Each of these commands reads and writes the records'
    relationship-grant flag, so each refuses a database not migrated to `core:0023_relationship_grants`
    (`PERMISSION_RECOVERY_NOT_MIGRATED`).
  - **The Core management each restores** (ADR 0095 §3, review of #254). Approving a module's scope
    type, by any of the three commands, makes it acceptable to `roles.assign` and `grants.manage`
    again, and every preserved source of them there counts again. Each command's output, dry run
    included, says how much, apart from the permissions' own holders: the scope types newly approved,
    `roles.assign` and `grants.manage` sources by kind, the Accounts that regain delegable
    management, those that regain it only by relationship (always none since ADR 0096), and what
    stays ineffective (archived
    roles, deactivated Accounts). Counted with every installed module's types, so a disabled
    module's management is included, as it returns when the module is enabled. Starting fresh says
    that it does **not** discard this management. One `permission.management.restored` record per
    operation records it.
- **If the comparison cannot be written** (for example, the image runs ahead of migration 0018),
  the start continues, logs one sanitized line, and retries in the background, as the module
  inventory does (ADR 0086 §3).
- **Audited.** Every change records `role.*` or `permission.*` in the security audit, in its
  transaction. A role's name and description are free text, and never recorded. The four tables are
  under the capture triggers: a change no service records is `database.change.unattributed`
  (`docs/development/security-audit.md`).

## Core authorization schema and store

Established as a prior checkpoint on this branch (`ekklesia_core_platform_owner`,
`ekklesia_core_grant`, `ekklesia_core_authorization_audit`; `AuthorizationEvaluator`,
`AuthorizationStore`; `@ekklesia/contracts`'s `PermissionId`/`GrantId`/`AuthorizationScope`
branded types). This page does not restate that design — read `core/src/authorization/schema.ts`,
`evaluator.ts`, and `store.ts` directly for it. This page covers what pass 2 added on top: the
permission registry, the bootstrap operation, and HTTP enforcement — plus the Phase 5D pass 3
integrity rules recorded in
[ADR 0019](../architecture/decisions/0019-durable-authorization-history-and-grant-management.md).

### What user deletion removes, and what it does not

Deleting an identity user still cascades to that user's **live** authorization rows: their grants
(`ekklesia_core_grant`) and their platform-owner row (`ekklesia_core_platform_owner`) are removed,
so nothing continues authorizing a principal that no longer exists.

It does **not** remove security records. `ekklesia_core_authorization_audit.subject_user_id` is a
retained, non-null historical snapshot with no foreign key to the user table, and
`ekklesia_core_platform_owner_bootstrap` has no user foreign key at all. Both survive user
deletion. Previously the audit subject cascaded, so deleting a user destroyed exactly the record of
what they had been granted, by whom, and when it was revoked.

Only opaque identifiers are retained — a subject id and an actor id. No name, email, or other
profile data is ever copied into an authorization table.

**Append-only is an application convention, not a database guarantee.** Core's authorization store
exposes no update or delete path for audit rows. Nothing in PostgreSQL enforces that: no role,
trigger, or rule prevents a database administrator, a future migration, or anything else holding
the same credentials from modifying them. They are not cryptographically immutable.

[ADR 0080](../architecture/decisions/0080-security-audit.md) (accepted, not yet implemented) replaces
this table with the unified security audit: refusal triggers, a sealed hash chain, and signed
checkpoints. Until its first slice ships, the paragraph above describes what is true.

### Deploying these changes

All of the above depends on Core migration `0002_authorization_integrity`, which creates
`ekklesia_core_platform_owner_bootstrap`, drops the cascading audit-subject foreign key, and
backfills consumed state. **Migrations remain explicit operator work and never run at application
startup** — apply `0002` with `pnpm migrations:apply` *before* starting the new code, exactly as
with every other migration. It is classified `{"mode":"none"}` in
`core/drizzle/meta/_ekklesia.json`: it creates a table, removes one referential constraint
specifically to *retain* data, and inserts one backfill row; it drops no table, column, or row.
Migrations `0000_identity_core_tables` and `0001_authorization_core_tables` are byte-identical and
retain their existing checksums.

## Permission registry

`PermissionDeclaration` (`packages/contracts/src/authorization.ts`) is the one authoritative,
strict Zod-validated shape of a *registered declaration* — exactly `{id, baseline, description}`,
nothing more — shared by Core's authorization registry and a module manifest's `permissions` array.
Core does not declare its own separate interface for this; `core/src/authorization/permissions.ts`
imports and re-exports the contracts type so existing `@ekklesia/core/authorization` consumers keep
importing it from the same place. `id` is a branded `PermissionId`, `baseline` is
`public`/`authenticated`/`restricted`, and `description` is required, trimmed, non-empty operator
and audit-facing text up to 240 characters — informational only; nothing in authorization reads or
interprets it.

`core/src/authorization/permissions.ts` defines the smallest possible registry on top of that
shape: an immutable, composition-time-built `PermissionRegistry` distinguishing a *registered*
declaration from a merely well-formed `PermissionId` string. Two properties matter:

- **Duplicate declarations fail at composition time.** `createPermissionRegistry` throws
  `PermissionRegistryError` (`PERMISSION_REGISTRY_DUPLICATE_DECLARATION`) if the same permission id
  is declared twice — this can only happen while wiring the registry itself, not at request time.
- **Unknown permissions fail closed at lookup time.** `registry.get(permissionId)` and
  `registry.has(permissionId)` both re-validate their input (`safeParsePermissionId` internally)
  and return `undefined`/`false` for anything malformed or simply not registered — there is no
  "trust this permission id because it looks right" path.

Permission matching is always exact string equality, both in the registry and in the evaluator's
grant lookup — there is no wildcard, prefix, or namespace-inheritance matching anywhere; the
required dot-namespacing in a `PermissionId` (`core.authorization.grants.manage`,
`calendar.events.read`) is purely a naming convention for readability and collision-avoidance.

`CORE_PERMISSION_REGISTRY` is Core's own registry and remains what Core-only code and existing tests
use directly. `CORE_PERMISSION_DECLARATIONS` is the same declarations exported separately in deeply
immutable form, for the module composition helper below to build on without reconstructing Core's own
list:

| Permission | Baseline | Description |
| --- | --- | --- |
| `core.authorization.grants.manage` | `restricted` | Create, list, and revoke another user's explicit authorization grants. |
| `core.modules.ui.read` | `authenticated` | List the installed module UIs a browser host may mount. |
| `core.dashboard.navigation.manage` | `restricted` | Organize the Dashboard for everyone in Settings → Navigation: create, rename, re-icon, order, and delete navigation groups, and place modules in them (ADR 0067). Grants no module authority. |
| `core.modules.lifecycle.manage` | `restricted` | Read and change which installed modules are enabled. |
| `core.modules.configuration.manage` | `restricted` | Read and change an installed module's own configuration values. |
| `core.devices.manage` | `restricted` | Settings → Devices: approve display device pairing; list, rename, move, and revoke devices; set what a screen shows; and add, rename, order, and archive rooms (ADR 0138 §3). |
| `core.account.self.manage` | `authenticated` | Read your own account and read and change your own preferences. |

Every Core permission is a **platform** permission and can never be declared, gated, or influenced by
a module — `core.*` is a reserved namespace (see below). `core.modules.lifecycle.manage` gates both
reading and changing module enablement
([ADR 0028](../architecture/decisions/0028-module-operational-lifecycle.md)): the read is not a
milder version of the write, because the lifecycle view is the only place a *disabled* module, a
*blocked* module, and the required-dependency edges between them are visible at all, whereas
`core.modules.ui.read` deliberately covers only what is mountable. Holding it confers no authority
inside any module.

`core.account.self.manage` is the one Core permission every signed-in person holds by baseline
besides `core.modules.ui.read`: choosing your own appearance is not church administration
([ADR 0062](../architecture/decisions/0062-account-area-and-synced-appearance-preferences.md)). It is
**self-only by construction** rather than by a check: the account routes take the account from the
session and accept no user id at all, so the permission, however it is held, confers nothing over
anyone else's account. A device never satisfies its `authenticated` baseline.

`core.modules.configuration.manage` is deliberately **separate from** the lifecycle permission
([ADR 0029](../architecture/decisions/0029-module-configuration-and-secrets.md)): deciding whether a
module runs and deciding how it behaves are different authorities, and someone trusted to tune a
module's settings need not be trusted to take modules offline. It gates reading as well as writing,
because the read returns every stored value — endpoints, bucket names, and whatever else an operator
configured. It never exposes secret material: a secret is deployment-supplied, never persisted, and
never returned by any route, so holding this permission confers no ability to read a credential.

Enablement never changes how a permission is enforced. A **disabled** module's permissions stay
registered and grantable — composition spans the whole discovered inventory, not the eligible subset
— so a grant survives an enable/disable cycle and can be issued ahead of enabling a module. Nothing
enforces those permissions while the module is disabled, because it mounts no routes at all.

## Module permission composition

A module manifest's `permissions` array (introduced in `manifestVersion: 4`; Core loads versions 8
and 9 — see
[Module development](../module-development/README.md#canonical-manifest)) declares permissions in
the exact same `PermissionDeclaration` shape — but declaring one there only proves it is
well-formed and correctly namespaced under the module's own id; it does not, by itself, register
anything. `composePlatformPermissionRegistry` (`core/src/modules/permissions.ts`) is the trusted
composer: given an already-discovered module list (for example `discoverModules`'s result), it
builds one combined `PermissionRegistry` from `CORE_PERMISSION_DECLARATIONS` followed by every
module's declarations, in discovery order, using the same `createPermissionRegistry` constructor —
not a second registry implementation. Declaration order is deterministic: Core first, then each
module in the order it appears in the supplied list, then each module's own declarations in
manifest-array order. A duplicate exact permission id anywhere in that combined list fails
composition the same way a duplicate would fail `createPermissionRegistry` directly — since a
permission id must start with its own module's id, this is only reachable across two entries that
share the same module id, which real discovery already rules out (`MODULE_ID_DUPLICATE`);
composition still re-derives the check rather than trusting that guarantee alone.

`core.*` is reserved for Core's own permissions. A discovered module contributing any
`core.`-prefixed permission id fails composition with `ModulePermissionCompositionError`
(`MODULE_PERMISSION_RESERVED_NAMESPACE`) before duplicate detection ever runs — since every
Core-owned id is itself `core.`-prefixed, this is what actually catches a module attempting to
collide with a Core-owned id specifically, regardless of that module's own id and regardless of
whether the id happens to exactly match an existing declaration.

Composition itself performs no filesystem, environment, database, network, or module-code
operation — it is pure, synchronous, in-memory composition over data a caller already discovered
and validated (`core/src/authorization` never imports module discovery or runtime; the module
integration layer depends on authorization. The one exception is the relationship-grant service,
`authorization/relationship-grants.ts`, which imports the Database ABI's Core-work runner,
`runCoreWorkInModuleTransaction`, to join a module's transaction, ADR 0096 §3).

**Manifest version 10** adds classified permission declarations
(`classifiedPermissionDeclarationSchema`: `protection`, `scopes`, `implies`,
`relationshipGrantable`), scope types, and role templates, beside account and audit declarations
([Module development](../module-development/README.md#manifest-version-10-permissions-accounts-and-audit)).
`account.displayNames` requests the resolver only: every lookup still evaluates
`core.accounts.display-names.read` for the request's principal.

**Manifest version 11** adds each permission's `label` and `access`
(`placedPermissionDeclarationSchema`): its row and box in the matrix a role is edited as (ADR 0128 §2).
Like a description, they are presentation only, and authorization never reads them. Everything below
about version 10 holds for version 11 too (`isClassifiedManifest`).

Core reads version 10 (Stage 2 implementation plan, task 5), and **nothing above changes**:

- `composePlatformPermissionRegistry` registers a version 10 permission's `id`, `baseline`, and
  `description` only, the strict shape of `permissionDeclarationSchema`. Its `scopes` and `implies`
  reach the evaluator only through its permission record, once approved there (ADR 0090 §2), and so
  does `relationshipGrantable` (ADR 0096 §7). Its `protection`, and the module's role templates,
  never do.
- `composePlatformPermissionClassification` describes each registered permission for diagnostics:
  Core's own are `internal` (`CORE_PERMISSION_PROTECTION`), a version 10 module's carry their
  declared level, and a version 8 or 9 module's are unclassified, with a declared display permission
  marked as such (ADR 0078 §1). The evaluator never reads it, and nothing already granted is
  withdrawn.
- `protectedLevelRefusal` (`core/src/authorization/protection.ts`) says why protected levels cannot
  be used: `owner-bypass` while `OWNER_BYPASS_IN_FORCE` (the evaluator's owner path) is true, and
  `encryption-inactive` in production until encryption is active (`encryptionActivationFor`,
  [Platform encryption](encryption.md)). In this release it is always `owner-bypass`, so module discovery refuses every protected
  level on a permission, bucket, or audit action (`MODULE_PROTECTION_LEVEL_UNAVAILABLE`). Task 27b
  sets `OWNER_BYPASS_IN_FORCE` to false when it removes the bypass, and passes the activation read
  from the database, which discovery does not have.

## API startup: discovery, composition, and enforcement

`apps/api` builds its production permission registry, and starts the module runtime, from the
exact same installed-module inventory every time it starts, in a fixed order, before anything
else:

1. Resolve module-discovery configuration: the installed-modules directory, chosen by Core's one
   resolver from `EKKLESIA_MODULES_DIR` (the repository's own `modules/` when it is unset, ADR
   0048), and the platform/Module SDK versions from the platform's own `package.json` files.
2. Discover installed modules exactly once (`discoverModules`).
3. Compose the platform permission registry from that exact discovered list
   (`composePlatformPermissionRegistry`).
4. Construct Core's PostgreSQL pool.
5. Construct Identity, the authorization store, and the evaluator.
6. Start the module runtime from that same discovered list (`startDiscoveredModuleRuntime`) —
   modules are never rediscovered for this step.
7. Create the Hono application, injecting the composed registry and mounting the started module
   runtime's published routes (see [API](api.md#module-http-routes)).
8. Bind the HTTP server.

`apps/api/src/platform-permissions.ts`'s `prepareStartupModuleInventory` performs steps 1–3,
returning both the discovered module list and the composed registry so step 6 can start the module
runtime from that identical list rather than rediscovering modules a second time.
(`composeStartupPermissionRegistry` remains available as a registry-only convenience wrapper
around it, for callers — Doctor, `modules:validate`, existing tests — that only need the
registry.) Discovery and composition happen strictly before any pool, Better Auth instance, module
entrypoint import, or HTTP server exists, so a failure there — an invalid manifest, a broken
dependency graph, a module claiming the reserved `core.*` namespace, or a duplicate permission
declaration — leaves nothing to close: it propagates directly out of `startApi()`, and startup
never falls back to `CORE_PERMISSION_REGISTRY` or any Core-only registry. The repository root is
resolved from this compiled/source file's own location (two directories up from
`apps/api/dist/*.js` or `apps/api/src/*.ts`, which sit at identical depth), never `process.cwd()`
— a package-scoped test run has `apps/api` as its working directory, which would otherwise point
discovery at the wrong `modules/` directory. A configured `EKKLESIA_MODULES_DIR` that is not an
absolute path to an existing directory fails at step 1, before anything else exists.

The resulting registry is a **static, immutable snapshot** taken once at startup. There is no hot
installation, removal, or dynamic mutation of installed modules or their permissions while the
process is running — an installed-module change (add, remove, or edit a manifest) takes effect
only on the next API restart. `createApiApp` requires this registry as part of its injected
authorization options; `requirePermission` and the explicit-grant routes
(`GET/POST /api/v1/grants`, `POST /api/v1/grants/:grantId/revoke`) consult exactly the same
registry Core's own `core.authorization.grants.manage` permission is registered in, so a
module-owned permission and Core's own are enforced, and grantable, through the identical
mechanism — there is no module-specific enforcement path. Removing a module from the next
startup's discovered inventory makes its permission unknown to new authorization checks and new
grants (a well-formed but unregistered permission denies exactly as before, including on
`POST /api/v1/grants`, which checks the registry explicitly before calling the store); it never
deletes, revokes, or otherwise modifies a historical grant or audit row already recorded for that
permission. A previously granted, still-unrevoked explicit grant for a now-uninstalled module's
permission remains visible through `GET /api/v1/grants` and simply stops being something a
`restricted`-baseline authorization check can newly succeed against. Listing and explicit
revocation (`POST /api/v1/grants/:grantId/revoke`) are unaffected either way: neither route
consults the registry for a grant that already exists — revocation is keyed to the grant's own id
and source kind, not to whether its permission is currently registered — so a manager can still
revoke a historical grant for a now-unregistered permission.

A module's own mounted HTTP routes (`/api/v1/modules/<module-id>/*`) are enforced through this
identical registry and `requirePermission` middleware — see [API](api.md#module-http-routes) for
the route-mounting contract. Relationship-derived grant creation remains a deferred, unrelated
slice — this work only makes a module's *declared* permission usable through Core's existing,
generic explicit-grant HTTP API, enforcement middleware, and now its own mounted routes.

## Doctor and modules:validate

`pnpm doctor`'s `modules.permissions` check composes the platform permission registry from the
same already-discovered module list `modules.discovery`/`modules.dependencies` already produced —
it never re-discovers modules itself. A successful composition reports a pass with a safe
declaration count (for example `11 permissions registered` with zero installed modules, since Core's
own declarations are always present); zero installed modules still composes successfully. If module
discovery itself failed, the check is skipped, matching the existing schema/migration checks'
pattern; if discovery succeeded but composition failed, schema and migration checks still run
normally — they are independent diagnostics that do not depend on the permission registry. A
reserved-namespace violation (`ModulePermissionCompositionError`,
`MODULE_PERMISSION_RESERVED_NAMESPACE`) and a generic duplicate declaration
(`PermissionRegistryError`, `PERMISSION_REGISTRY_DUPLICATE_DECLARATION`) are reported as distinct
failure details — a reserved `core.*` claim is never described as an ordinary duplicate, even
though (see above) a module attempting to exactly collide with a Core-owned id always surfaces as
the reserved-namespace failure specifically. Composition requires no database and never imports or
executes a module's server entrypoint. `pnpm modules:validate` composes the same registry from its
own already-discovered modules for the identical reason: a manifest that is otherwise structurally
valid but claims the `core.*` namespace, or duplicates a permission id, now fails validation before
that module is considered installable.

### Two layers, not one: shape versus registration

`createAuthorizationEvaluator` (`core/src/authorization/evaluator.ts`) has no registry and is
never given one — it independently re-validates `permission`, `baseline`, and `scope` as a pure
shape check (`safeParsePermissionId`/`permissionBaselineSchema`/`safeParseAuthorizationScope`) and
denies a malformed value under **every** baseline, including `public` and `authenticated`, before
any baseline is allowed to return an allowed decision. This is defense in depth for a future
caller that reaches the evaluator directly, not a substitute for the registry: the evaluator has
no way to tell a well-formed-but-unregistered permission id (for example a plausible-looking
`calendar.events.read` that nothing has ever declared) from a genuinely registered one — it can
only reject what is not even shaped like a `PermissionId` at all.

*Registration* — "does this permission actually exist" — is exclusively the registry's
responsibility, consulted by every trusted caller before the evaluator ever runs:
`requirePermission` (`apps/api/src/authorization-middleware.ts`) looks up the *caller's own*
required permission (for example `core.authorization.grants.manage`, always a hardcoded route
constant, never client-supplied) in the registry before resolving a principal or evaluating
anything; `POST /api/v1/grants` (`apps/api/src/grants-routes.ts`) separately looks up the *target*
permission being granted — the one named in the request body — in the same registry, after body
shape-validation and before ever calling `store.createGrant`, so a caller cannot create a dormant
grant for an invented permission id that might later become effective the moment someone actually
registers it. A malformed target permission (fails `PermissionId` shape validation) still resolves
to the body-level `400 {"code":"INVALID_REQUEST"}` documented below, unchanged; a well-formed but
unregistered target permission instead receives the sanitized `403 {"code":"AUTHORIZATION_DENIED"}`,
naming no permission. Only a caller already admitted by the `grants.manage` gate reaches that check;
a caller the gate refuses is told the gate's permission (ADR 0097 §10) before the body is read,
whatever it names, so neither answer says anything about the target's registration that an admitted
caller could not already learn from the route's other answers.

## Device permissions

A paired display device holds explicit permissions of its own, in `ekklesia_core_device_permission`
rather than in `ekklesia_core_grant`
([ADR 0036](../architecture/decisions/0036-managed-device-identity-and-pairing.md)). That table's
`user_id` is a non-null foreign key into the user table, and making it polymorphic would rewrite the
platform's central authorization record to serve one narrow case.

**It is a separate table, not a separate decision.** `createAuthorizationEvaluator` consults exactly
one authority per call, chosen by principal kind: the device port for a device, and the facts port
(ADR 0090) for anyone else. A device reaches `allowed` only by holding the exact permission being
checked, and permission records do not apply to it (ADR 0090 §4):

- `public` — allowed, as for any principal.
- `authenticated` — **denied**, always. A device is not a person.
- `restricted` — allowed only with an active, unrevoked permission for that exact device.

A device is never a platform owner, and an Account's facts (owner row, grants, roles) are not read
for one at all. A deployment that composed no device support denies every device. Revoking a device revokes its
permissions with it, and the permission lookup joins the device row so a revoked device has no
permissions even if a row were left behind.

Approving a pairing grants exactly the one display permission the host derived from the module's
validated display declaration — never a bundle, never a permission the browser named.

## Platform-owner bootstrap

There is no "first user becomes owner" inference anywhere in this repository, and no HTTP
endpoint exposes bootstrap. The only way to establish a platform owner is the local CLI command:

```bash
pnpm migrations:apply   # the database must already be migrated
DATABASE_URL=postgresql://... pnpm authorization:bootstrap-owner -- \
  --user-id <existing-ekklesia-user-id> \
  --confirm-user-id <same-id>
```

`DATABASE_URL` is read only when the command actually executes (never merely by importing the CLI
module — proved by `core/tests/cli-bootstrap-platform-owner.test.ts`), and it is never printed,
logged, or included in any error. `--user-id` and `--confirm-user-id` must match exactly, checked
before the id is even parsed as a valid `EkklesiaUserId` — this command never infers a target from
signup order or "the only user in the database"; the operator must name the exact, opaque id
twice.

**The command grants authority; it does not create credentials.** It requires a user id that
already exists, which is the right shape when an identity is already there and only ownership is
missing.

For a *fresh* installation, where no identity exists at all, use
`pnpm identity:create-initial-owner` instead
([ADR 0035](../architecture/decisions/0035-initial-platform-owner-bootstrap.md)):

```bash
pnpm migrations:apply   # the database must already be migrated
DATABASE_URL=postgresql://... pnpm identity:create-initial-owner -- --email owner@example.org
```

It creates the identity through the identity system's own sign-up path and then performs this exact
single-use grant, so both commands consume the same sentinel and neither weakens it. Whichever runs
first is the one bootstrap this installation gets. The password is prompted for invisibly, or read
from standard input for automation; it is never a command-line argument and never an environment
variable. See [Identity](identity.md#creating-the-first-platform-owner) for the full operator
workflow, including its rerun and recovery behaviour.

Development integration tests may still enable signup, create a user, bootstrap that existing id,
and prove its Dashboard session; that remains test composition exercising the public signup
transport, which is a different thing from the production bootstrap path.

### Bootstrap is permanently single-use

`core/src/authorization/bootstrap.ts`'s `bootstrapPlatformOwner(db, {userId})` is a dedicated,
Hono-independent Core operation — deliberately *not* a composition of "check for an owner, then
call the existing grant function."

"Already consumed" means **the singleton row exists** in `ekklesia_core_platform_owner_bootstrap`
— a dedicated Core-owned table with `id` pinned by a check constraint to the literal `'singleton'`
and **no foreign key to any user**. Core never deletes from it.

This is deliberately no longer "an owner row exists". That marker cascaded on user deletion, so
deleting the bootstrapped owner's user row removed the owner row *and* its audit evidence, after
which the one operation that establishes a platform's first administrator could be run again. The
operational consequence of the fix is explicit and intended: **deleting the last platform owner
does not reactivate bootstrap**, and neither does revoking one. Re-establishing an owner after that
requires a separately designed owner-management flow, which does not exist yet. There is no reset
command, deletion path, HTTP endpoint, environment override, or force flag.

Upgrading an existing installation is handled by Core migration `0002_authorization_integrity`,
which inserts the singleton if any platform-owner row already exists — active or revoked — so an
existing deployment cannot gain a fresh first use. It records no `consumed_for_user_id`, because a
backfill cannot know which of several historical owner rows the original single use targeted, and
guessing would fabricate history. An installation that never had an owner is left untouched and
keeps its one first use.

One upgrade limitation is irrecoverable: if an operator manually deleted the bootstrapped owner's
user row *before* this migration, the old cascade already erased both the owner row and its audit
evidence, and the migration has nothing left to detect — such an installation backfills as
never-bootstrapped. At the current checkpoint no supported Better Auth or API user-deletion path
exists that could produce this state; it requires direct database access.

The sentinel claim, the target user's existence check, the owner-grant insert, and its audit entry
are all one PostgreSQL transaction. Consumption is therefore tied to *success*: a missing target
user, a constraint violation, or any other failure rolls the sentinel back with everything else,
leaving the one legitimate first use available. The very first statement inside that transaction is a
transaction-scoped advisory lock:

```sql
select pg_advisory_xact_lock(1500000001, 1500000002)
```

This lock key pair is distinct from the migration runner's own advisory lock
(`core/src/migrations/postgres-database.ts`), so bootstrap serialization can never collide with or
be blocked by unrelated migration locking. `pg_advisory_xact_lock` releases automatically on
commit or rollback, so no manual unlock path is needed even when the transaction fails partway.
Two concurrent bootstrap attempts serialize on this lock: the second caller blocks until the
first's transaction commits or rolls back, then re-evaluates the "does any owner row exist" check
against now-current state — so exactly one of two concurrent attempts ever succeeds, proved live
against real PostgreSQL in `core/tests/authorization-bootstrap.integration.ts`
(`Promise.allSettled` on two simultaneous calls; asserts exactly one `fulfilled`, exactly one
`rejected` with `PLATFORM_OWNER_BOOTSTRAP_ALREADY_CONSUMED`, exactly one owner row, exactly one
audit row).

A failed target-user lookup, an audit-insert failure, or losing the concurrency race all roll back
the entire transaction — there is no partial state where an owner row exists without its audit
entry, or vice versa.

The audit entry for a bootstrap grant always uses a fixed, sanitized, non-user actor identity —
never derived from any caller input — so an auditor can tell a given `platform_owner.grant` row
came specifically from this command rather than from a future owner-management flow:

| Field | Value |
| --- | --- |
| `actor_type` | `system` |
| `actor_id` | `authorization-bootstrap-cli` |

### Error codes

`PlatformOwnerBootstrapError` never carries the underlying database error, SQL text, host, port,
path, or stack — only a stable `code` and a fixed message:

| Code | Meaning |
| --- | --- |
| `PLATFORM_OWNER_BOOTSTRAP_ALREADY_CONSUMED` | The durable bootstrap-consumed singleton exists; bootstrap has already been used and cannot be used again. |
| `PLATFORM_OWNER_BOOTSTRAP_USER_NOT_FOUND` | `--user-id` does not match an existing identity user. |
| `PLATFORM_OWNER_BOOTSTRAP_FAILED` | Any other failure (database/infrastructure). |

## HTTP authorization enforcement

`apps/api/src/authorization-middleware.ts` exports `requirePermission(options, permissionId)`, a
Hono middleware factory reused by every protected route:

1. Looks up `permissionId` in the trusted, server-side `PermissionRegistry` (never a
   client-supplied baseline) — an unregistered permission id fails closed with `403` before the
   principal is even resolved. In today's wiring only hard-coded registered constants are ever
   passed by route code, but the check stays live per-request as defense in depth rather than
   being trusted once at composition time.
2. Resolves the principal exclusively through the same server-side identity runtime
   `/api/v1/principal` already uses (`EkklesiaIdentityRuntime.resolvePrincipal`) — nothing here
   ever trusts a client-supplied claim about identity.
3. Calls the injected `AuthorizationEvaluator` with the registry's baseline and permission for
   that principal (platform owners pass through the evaluator's owner bypass here — this is how
   delegation to `core.authorization.grants.manage` recipients also works, without a second code
   path).
4. On success, stores the resolved `EkklesiaPrincipal` (Core's narrow `{kind, userId}` — never a
   Better Auth session/user object) on the Hono context via `c.set`, readable by the route through
   `getAuthorizedPrincipal(c)`. This is a deliberately narrow exception to the "no generalized
   session/user object in Hono context" concern [ADR
   0011](../architecture/decisions/0011-identity-http-transport-and-public-enrollment.md) raised —
   only this already-public-safe principal shape is ever set.

A denied decision and an unregistered permission id both return a sanitized `403
{"code":"AUTHORIZATION_DENIED"}`. When the denied principal is a signed-in Account, a denied decision
also names the gate's one permission, `{"code":"AUTHORIZATION_DENIED","permission":"<id>"}` (ADR 0097
§10, amending ADR 0092 §8), so the Dashboard can say what is missing. It names nothing else: never a
scope, a source, whether a resource exists, or a permission inferred from a protected target. An
anonymous or device principal, a gate of more than one permission or of the owner (the role reader
`GET /api/v1/roles*`, the Account lookup and directory, the catalog and scope choices, and
`/api/v1/dashboard/settings`'s owner-only sections), a refusal inside a handler (ADR 0094's
`require`), a `404`, and `AUTHORIZATION_DELEGATION_REFUSED` all answer exactly as before. The grant,
role-change, assignment, inspector, and review gates are each one permission (admission by reach
included), so their denials now name it. A genuine infrastructure failure — principal resolution,
evaluation, or the database underneath either — is never folded into that `403`; it returns a
sanitized `503` instead (`PRINCIPAL_RESOLUTION_FAILED` or `AUTHORIZATION_EVALUATION_FAILED`),
mirroring `/api/v1/principal`'s existing rule that "could not be determined" must never look like
"no permission." Neither response ever reveals whether a grant or owner row exists for the caller.

### Module runtime authorization (ADR 0094)

Task 18a, by `apps/api/src/module-request-authorization.ts`, `apps/api/src/module-http-routes.ts`,
and the evaluator's `holdingsMany`. The module-authoring side is in
[Module development](../module-development/README.md#scoped-routes-and-checking-access-in-your-handler).

- **Holdings.** `evaluator.holdingsMany(principal, requests)` answers where the principal holds each
  permission: `all` (unscoped, a non-`restricted` baseline, or the owner bypass), `unscoped` (a
  device's own permission, which satisfies no scoped check, ADR 0090 §4), `scopes` (only scoped
  sources, at exactly those scopes), or `none`. It runs the decision with every scope the principal's
  sources carry as the candidates, from one read, so it always agrees with `authorize`; a property
  test checks that.
- **Route gates.** `requirePermission` takes an optional `decide` hook. A module route that declares
  `scope: { param, type }` decides `authorize` at exactly `<type>:<parameter>`, denying a parameter
  that does not make exactly a valid scope without asking. One declared `"in-handler"` admits any
  holding but `none`. A route without `scope` is unchanged.
- **`context.authorization`.** `check` and `require` call `authorize` with the candidates; `filter`
  makes one `holdingsMany` read for the whole list. Each validates strictly:
  - **the permission:** the module's own, and registered;
  - **the options:** absent or exactly `{ scopes? }`;
  - **every scope:** exactly a valid scope, of a type the module's declaration of that permission
    accepts, with a non-empty identifier, at most 16;
  - **`filter`'s callback:** returns a list for every item, never `undefined` or `null`.

  A mistake is `false` from `check`, and from `require` and `filter` a
  `ModuleAuthorizationUsageError` in development or a denial in production. The scope types come
  from `modulePermissionScopeTypes`, composed from the running modules' manifests, the same
  declarations the runtime checked route scopes against.
- **Detached calls are contained.** Every returned promise has a handler attached, so a call never
  awaited cannot become an unhandled rejection in the API process.
- **The guard.** It refuses an `"in-handler"` route whose handler answers below `400` before a valid
  operation has **completed** (the evaluator answered), with
  `500 MODULE_ROUTE_AUTHORIZATION_UNCHECKED`, and logs it.
  - **What never counts:** a pending call (a missing `await`), a usage mistake, or a failed
    evaluation.
  - **What counts:** a completed `check` that answered `false`, and a completed `filter` that kept
    nothing.
  - **What it is:** a response-time misuse detector and a defence in depth, not a transaction. It
    does not undo database writes, realtime publications, storage changes, or other effects already
    made, so a handler must complete its authorization before it changes anything.
  - **What it does not prove:** a completed call is not proof that the handler used the decision
    correctly or passed the resource's true scopes. Error responses remain the module's, and must not
    disclose a protected resource.
  - **What it catches:** a call still pending when the handler answers. A detached call that
    completed while the handler awaited something else counts, so every call must be awaited.
  - **Request-local:** each request's state is its own.
  - **Deferred:** the module CI harness check of ADR 0076 §7 waits for ADR 0047's implementation.
- **Module UI hints.** The module UI inventory's descriptor gains `permissionScopes`, the module's
  permissions held only at scopes, at most 100 scopes each, from the same `holdingsMany` read that
  gives `permissions` (held unscoped). It is absent when empty, so a page loaded before an upgrade
  keeps working. The shell answers `permissions.scopes(id)` from it.
- **Devices are unchanged** (ADR 0090 §4): a display's own **restricted** permission is the holding
  `unscoped`. It passes an unscoped or `"in-handler"` gate of a permission it holds, never a `param`
  gate, and a scoped `check` of it never allows. A `public` baseline allows a device as it allows
  anyone, at any scope (`all`).

### Origin enforcement for mutations

`requireTrustedOrigin(trustedOrigins)` requires an exact match against the same
`EKKLESIA_IDENTITY_TRUSTED_ORIGINS` set the API already uses for CORS and Better Auth's own
checks (see [API](api.md#origin-cors-and-cookies)) — a missing or untrusted `Origin` header is
rejected with `403 {"code":"UNTRUSTED_ORIGIN"}` before the permission check or the route handler
ever runs. This exists because CORS response headers alone are not CSRF protection: they only
stop a browser from *reading* a cross-origin response, not from *sending* the state-changing
request in the first place. Every grants mutation route (`POST /api/v1/grants`,
`POST /api/v1/grants/:grantId/revoke`) requires this; the read-only list route does not.
Non-browser, non-cookie automation (service accounts/API tokens) is out of scope for this slice
and has no way to satisfy this check yet.

## Who may change access (ADR 0091)

ADR 0076 §6, built by task 17a
([ADR 0091](../architecture/decisions/0091-authorization-administration-and-delegation-rules.md)).
Three Core permissions manage access. All are `restricted`, `internal`, and **administrative**, as is
every `core.authorization.*` permission:

| Permission | Allows |
| --- | --- |
| `core.authorization.roles.manage` | Create, rename, describe, and archive or unarchive roles, and add or remove their permissions. |
| `core.authorization.roles.assign` | Assign roles, revoke assignments, and change their expiry. |
| `core.authorization.grants.manage` | Create, revoke, and change the expiry of explicit grants. |

**Holding the management permission is not enough.** Each change is then decided by the rules in
`core/src/authorization/delegation.ts`, over the delegator's own explanations from the evaluator, so
a delegation check never disagrees with an access check:

- **Granting** (assigning a role, creating a grant, extending an expiry) needs:
  - the management permission, at a scope covering the target's (unscoped, for an unscoped target);
  - every permission the change yields, including its whole `implies` closure, at a scope covering
    the target's;
  - one of the delegator's own sources lasting at least as long as the change;
  - an unscoped source for any administrative permission.
- **Revoking** (revoking an assignment or grant, shortening an expiry) needs the management
  permission at a scope covering the target's. For every administrative permission the target
  yields, the delegator must also hold it unscoped (peer or higher). Content permissions are never needed: taking access away never needs
  the access itself.
- **Expanding a role** (adding a permission, unarchiving) needs `roles.manage`, and everything the
  edit newly yields, held unscoped and without expiry.
- **Narrowing a role** (removing a permission, archiving) needs `roles.manage`, and peer for every
  administrative permission the role yields.
- **Changes that give no access** (creating, renaming, describing a role, or changing its scope type
  while it has no assignments) need `roles.manage` alone.
- **Delegable sources** are role assignments, explicit grants, the transitional owner bypass, and
  baselines. A relationship grant is never authority to hand on. An owner passes every rule through
  the bypass, until task 27b.
- **Coverage** ([below](#scoped-delegation-and-scope-labels-adr-0095)): a source covers a target when
  it is unscoped, at the same scope, or at a scope the owning module confirms the target lies within.
  Without a directory, only the same scope.
- **Nothing new is given while a permission is suspended** (ADR 0091 §5). A change that would give a
  `dormant` or `pending_review` permission is refused for everyone, the owner included: creating
  a grant, creating a role with it, adding it, assigning a role holding it, unarchiving such a role,
  and extending, reviving, or removing the expiry of a grant or assignment of it.
  - **Implied permissions count.** An active permission that implies a suspended one counts as that
    one.
  - **Taking access away is never refused:** shortening, revoking, removing a permission, and
    archiving. Access held before the suspension is kept, and is effective again after the operator's
    recovery.
  - **Where it is decided.** The stores decide it in the write's transaction, under a `SHARE` lock on
    the record table, which the startup comparison and the recovery wait for, and which waits for
    them (`core/src/authorization/suspension.ts`).
    The wait is bounded at 10 seconds, after which the change fails with a sanitized `503`.
  - **The way forward is the review.** An administrator reads it, or keeps it dormant, over HTTP
    ([below](#permission-review-adr-0093)). The host operator returns it with
    `pnpm permissions:reactivate` ([above](#roles-assignments-and-permission-records)). The `409`
    names the permission.
  - **An administrative permission that is suspended** keeps the peer rule. Only an owner can take
    away a role or grant that yields it, because nobody else holds it while it is suspended.

A refusal is `403 {"code":"AUTHORIZATION_DELEGATION_REFUSED","reason":...,"permission":...}`.

- **`reason`** is one of `not-permitted`, `not-held`, `held-too-briefly`, `administrative-scoped`,
  or `not-peer`.
- **`permission`** names the permission the delegator lacks, when there is one. It may be one the
  request did not name, because the rules check the whole `implies` closure.
- **Records.** The refused attempt is recorded as a `refused` outcome of the action it would have
  been, with the reason as its reason code.
- **Read failures.** If the delegator's access cannot be read, the answer is
  `503 {"code":"AUTHORIZATION_EVALUATION_FAILED"}`, never a refusal.
- **A suspended permission is a conflict, not a refusal:**
  - `409 {"code":"ROLE_PERMISSION_NOT_ACTIVE","permission"}` for roles and assignments;
  - `409 {"code":"AUTHORIZATION_GRANT_PERMISSION_SUSPENDED","permission"}` for grants.

  It names the suspended permission, the same for an owner as for a delegate, and it is not recorded
  as a refusal.

### Role and assignment HTTP API

Mounted by `apps/api/src/role-routes.ts`. Every mutation needs a trusted `Origin` and is limited to
16 KiB, checked before any authorization work. Every response is `Cache-Control: no-store`.

| Route | Needs | Rule |
| --- | --- | --- |
| `GET /api/v1/roles[?includeArchived=true]`, `GET /api/v1/roles/:roleId` | `roles.manage`, or `roles.assign` anywhere | — |
| `POST /api/v1/roles` `{name, description?, scopeType?, permissions?}` | `roles.manage` | none |
| `PATCH /api/v1/roles/:roleId` `{name?, description?}` | `roles.manage` | none |
| `POST /api/v1/roles/:roleId/permissions` `{permission}` | `roles.manage` | expanding |
| `DELETE /api/v1/roles/:roleId/permissions/:permissionId` | `roles.manage` | narrowing |
| `PUT /api/v1/roles/:roleId/scope-type` `{scopeType}` | `roles.manage` | none; refused while assigned |
| `POST /api/v1/roles/:roleId/archive` | `roles.manage` | narrowing |
| `POST /api/v1/roles/:roleId/unarchive` | `roles.manage` | expanding, everything it gives |
| `GET /api/v1/role-assignments?userId=&limit=&cursor=` (or `encodedUserId=`, ADR 0100) | `roles.assign` anywhere | only covered scopes |
| `POST /api/v1/role-assignments` `{userId, roleId, scope?, expiresAt?}` | `roles.assign` | granting |
| `POST /api/v1/role-assignments/:assignmentId/revoke` | `roles.assign` | revoking |
| `PUT /api/v1/role-assignments/:assignmentId/expiry` `{expiresAt}` | `roles.assign` | granting if it extends, revoking if it shortens |

A role is `{id, name, description, scopeType, permissions, createdAt, updatedAt, archivedAt}`, and an
assignment is `{id, userId, roleId, scope, createdAt, expiresAt, revokedAt}`. Absent values are
`null`. `expiresAt` takes the grants API's one representation, strictly in the future.

The role store's codes map as follows:

- **`404`:** `ROLE_NOT_FOUND`, `ROLE_ASSIGNMENT_NOT_FOUND`. A revoked assignment counts as not found.
- **`409`:** archived, in use, already present, not present, and an equivalent assignment.
  Also a suspended permission (`ROLE_PERMISSION_NOT_ACTIVE`, with `permission`), which refuses an
  assignment, an extension or revival, an unarchive, and adding or creating with it.
- **`400`:** an invalid name, description, scope type, scope, expiry, or limit, an unregistered
  permission, and one that does not accept the role's scope type. An assignment's scope is exactly a
  valid scope, `<type>:<identifier>`, of at most 200 characters (`ROLE_ASSIGNMENT_SCOPE_INVALID`).
- **`503`:** anything else, sanitized.

`roles.assign` routes admit a holder at a scope too: see
[scoped delegation](#scoped-delegation-and-scope-labels-adr-0095).

## Scoped delegation and scope labels (ADR 0095)

Task 18b. A module that declares scope types (manifest version 10 or later) provides a **scope directory**
for each during `register` (`context.scopes.directory(type, { labels, contains? })`; see
[Module development](../module-development/README.md#scope-directories-labels-and-containment)). Core
stores no hierarchy and no label: it asks the owning module.

- **Every permission: a scope type needs an installed owner** (ADR 0095 §3, ADR 0076 §2). A source
  at a scope type that no installed module declares counts for nothing, for any permission, and the
  stores give nothing new there. Installed means discovered, enabled or not: disabling the owner
  changes nothing, removing it makes those sources inert, and returning it restores them at once.
  `startApi` composes the installed set from the whole inventory (`installedScopeTypes`).
- **The management permissions accept running modules' reviewed scope types.** `roles.assign` and
  `grants.manage` accept a scope type that a running (eligible, started) module declares **and** that
  an `active` record of its owning module approves (`managementScopeTypes`,
  `core/src/authorization/holders.ts`). `startApi` composes the declared set once
  (`declaredScopeTypesOf`, `apps/api/src/scope-directory-access.ts`) and gives it to the evaluator,
  the grant store, the role store, and the review. The evaluator reads the reviewed types with each
  decision's facts; the stores check them in their transaction, under the record table's lock
  (`core/src/authorization/scope-types.ts`). Their records are unchanged.
  - **A disabled or removed module's** types go inert; a **returned** one's stay inert until its
    permissions are reviewed (reactivated or started fresh); preserved scoped assignments and grants
    count again, unchanged, once they are. Meanwhile the stores refuse anything that would give
    management at the type: assigning, extending or reviving, and unarchiving.
  - **A new permission does not approve its module's type by itself** while a waiting record of
    the module approves it or preserved management exists there: the startup comparison records it
    `active` with that type held as a pending expansion, approved only by a review.
  - Accepting a type confers nothing: a source at a scope of it is still needed.
  - `roles.manage` and `access.inspect` stay unscoped only. The host command that accepts an
    expansion counts with every installed module's declared types.
- **Coverage.** A delegator's delegable source at `P` covers a target at `S` when it is unscoped,
  when `P` is `S`, or when the module that owns `S`'s type confirms `S` lies within `P`.
  - Only a parent of a type that module declares, or a module it depends on declares, is asked;
    nothing is chained across modules.
  - Up to 15 candidate parents are asked for one target; with more, none is, and only equal and
    unscoped sources cover.
  - The evaluator then explains each permission at `S` and the confirmed parents, and the rules
    above decide exactly as before. Administrative permissions are still handed on only from an
    unscoped source, so a scoped manager can never hand on management.
- **Admission and listings.** The grant and assignment routes admit anyone who holds the management
  permission from a delegable source anywhere (`DelegationAuthority.reach`). A scoped holder's
  listing of a person shows only rows at scopes they cover, filtered in the query, so the page and its
  cursor hold only those. The covered scopes are resolved first, from the holder's own scopes and
  the directories alone, before anything about the person is read (`listableScopes`,
  `apps/api/src/management-scope.ts`; hidden authorization never changes what is shown):
  - the holder's own scopes (exact; all a flat type has);
  - everything the hierarchical directories list strictly within them and then confirm:
    - **listed** by `within`: at least one page for each of the holder's scopes a directory may
      claim, and at most 32 pages per request;
    - **confirmed** by the same directory's `contains`: one question for each listed parent and
      scope, the holder's own scopes needing none, within the request's 64 questions and deadline,
      reusing the request's earlier answers. Only an explicit `true` confirms.

    A type with more than 15 claimable parents among the holder's scopes is not enumerated, as a
    change by id asks nothing then. So a listing shows exactly what a change by id accepts.

  When that cannot all be known and confirmed, the listing answers
  `503 {"code":"SCOPE_COVERAGE_UNAVAILABLE"}`, never part of a page. That happens when a
  hierarchical directory that may claim the holder's scopes:
  - has no `within`;
  - needs more than 32 pages;
  - answers malformed, fails, or times out;
  - lists a scope its `contains` does not confirm;
  - would need more than 64 confirmations.

  The answer is the same whoever is listed. Nothing is ever confirmed or enumerated from the person's
  holdings.
  - **It can be persistent:** it repeats until the module or the holder's scopes change. A client
    should explain it rather than retry.
  - **What confirmation does not catch:** a `within` that omits a scope (the trusted-module
    boundary). That scope is simply not listed; completeness is the module's to test.
- **A change by id outside coverage answers as missing.** Revoking, or changing the expiry of, a
  grant or assignment outside the delegate's coverage answers exactly the `404` of one that does not
  exist, decided before anything that could tell them apart (a suspended permission's `409`, a
  `not-peer` refusal). The attempt is recorded as a `refused` outcome with reason `not-permitted`
  and the target's id; an attempt on no live target, by anyone, as `target-not-found` with no
  target. A record that cannot be taken never changes the `404`.
- **Role definitions stay visible** to anyone who may assign roles, scoped or not: a role carries no
  assignment, Account, or count. Defining roles stays unscoped `roles.manage`.
- **A refusal at a gate claims no target.** Refused before the route has read anything, a grant,
  role, assignment, inspector, or keep-dormant request is recorded with no `targetId` for the id the
  caller named (an inspector's and a keep-dormant refusal still name the Account or permission
  asked about). A refusal after the target is read keeps its id.
- **Scoped grants over HTTP.** `POST /api/v1/grants` takes an optional `scope` (below).
- **Labels in explanations** ([below](#effective-access-and-inspection-adr-0092)). The Account
  itself sees each scope as stored, with its label when the owning module shows it to them; an
  inspector sees `{"label": ...}` when the owning module shows it to the inspector, and
  `{"hidden": true}` otherwise, never a scope's id. Labels are asked after the inspection is
  recorded. An inspector's explanation still takes no scope.
- **Labels in listings** (ADR 0097 §8). A grant or assignment listing adds `scopeLabel` to a scoped
  row when the scope's owning module shows a label to the viewer. The listing is filtered by
  coverage first and cut to its page second; only that page's rows are labelled, so labels never
  change which rows are listed, and a failure only leaves `scopeLabel` out. A row with no label is
  otherwise unchanged.
- **Labels are bound to the viewer**, and the API tells `shown`, `hidden`, `missing` (no running
  directory), and `unavailable` (failed, timed out, malformed, or past the limit) apart internally;
  only `shown` labels leave it.
- **Transaction boundaries** ([ADR 0095 §9](../architecture/decisions/0095-scope-directory-and-scoped-delegation.md)):
  the decision and the directory's answers are read before the store's transaction, which re-checks
  suspension and scope acceptance under the record table's lock, but not the delegator's sources or
  the module's containment.
- **Bounded, failing closed, contained** (`apps/api/src/scope-directory-access.ts`). The directory
  calls of one request share one 2-second deadline and at most 64 containment questions, each asked
  once. A thrown error, a rejection, a timeout, or anything malformed hides a label or confirms
  nothing; a module's rejection never reaches the process; a failure is logged with the module and
  scope type only. A call that times out is abandoned, not cancelled.

## The permission catalog and scope choices (ADR 0097)

Task 19a, for the Settings pages that choose what to give and where. Both answer metadata and
choices, never authority: every change is still decided by ADR 0091's rules and ADR 0095 §4's
coverage. Neither is recorded or limited (ADR 0097 §8), and neither gate names a permission in its
denial (§10).

**`GET /api/v1/permissions`** (`createPermissionCatalog`, `core/src/authorization/permission-catalog.ts`;
`apps/api/src/permission-catalog-routes.ts`). For `core.authorization.roles.manage`, or
`roles.assign` or `grants.manage` reach from a delegable source anywhere. No query string.

```json
{"permissions": [{
  "id": "boards.edit",
  "approved": {"description": "…", "baseline": "restricted", "scopeTypes": ["boards.board"], "implies": ["boards.view"]},
  "acceptedScopeTypes": ["boards.board"],
  "module": {"id": "boards", "name": "Boards"},
  "state": "active",
  "registered": true,
  "awaitingReview": false,
  "administrative": false
}]}
```

- **Every permission record**, in identifier order. A permission that is registered but has no record
  yet (the moment between startup composition and the record comparison) is not listed.
- **`approved`** is the approved declaration exactly as recorded, never a pending one.
  `awaitingReview` is `true` for a record waiting for review (`pending_review`) or holding a pending
  declaration, such as a waiting expansion, whose new types are in neither list.
- **`acceptedScopeTypes`** is what Core accepts for the permission **now**, kept apart from the
  declaration and computed by the evaluator's own `acceptsScopeType`:
  - an ordinary permission accepts its approved types that an installed module owns, so a disabled
    module's types stay and a removed module's go;
  - `roles.assign` and `grants.manage` accept the types `managementScopeTypes` gives: declared by a
    running module and approved by an `active` record of it. Their declarations name none, so
    `approved.scopeTypes` is empty while `acceptedScopeTypes` lists those types. A returned module's
    types are accepted only once its records are active again.
- **`module`** is `null` for Core's own; a module that is not running has `name: null`.
- **`state`** is the record's (`active`, `pending_review`, `dormant`); `registered` says whether this
  process's registry holds it; `administrative` marks the permissions handed on only from an
  unscoped source (ADR 0091).
- No holder, Account, count, or scope. A read failure is `503 AUTHORIZATION_EVALUATION_FAILED`.

**`GET /api/v1/scope-choices?management=<permission>&type=<scope type>`**. `management` is
`core.authorization.roles.assign` or `core.authorization.grants.manage`, and the viewer must hold
**that** permission's reach; the other's does not count. Any other key, a repeated key, or a malformed
type is `400 INVALID_REQUEST`.

- **Unscoped reach, or no `type`:** `{"everywhere": <reach is unscoped>, "scopes": []}`. Nothing is
  enumerated: a directory cannot list a type's scopes from the top (#263).
- **Scoped reach and a `type`:** ADR 0095 §5's own coverage (`listableScopes`) of that type, with every
  bound and the same `503 SCOPE_COVERAGE_UNAVAILABLE`, then each scope's label for the viewer:
  `{"everywhere": false, "scopes": [{"scope": "boards.board:b1", "label": "Lobby"}]}`, ordered by label
  ignoring case, then scope. A hidden, missing, or unavailable label leaves its scope out, uncounted.
- It depends only on the viewer, never on a person the choice is for.

## The Dashboard's access pages (tasks 19b–19d)

Your access (`/account/access`) and Settings → Roles & Access (`/settings/access/…`) are the first
pages over these routes (ADR 0097 design §3.4–3.13), and Settings → Accounts (`/settings/accounts`,
task 19c) the pages over the administrative Account reads. They hold no authority of their own:

- **What they offer** comes from the Settings response's seven `access` flags, never from a
  permission list the page works out. A flag only decides what is shown; every request is still
  checked by its route. A viewer the flags do not admit sees the ordinary "not available" page.
- **Permission review** (`/settings/access/review`, task 19d) reads `GET /api/v1/permission-reviews`
  and one item, and appears only with `access.review` (`roles.manage`).
  - **One decision is made there:** Keep switched off (`POST …/keep-dormant`, recorded as
    `permission.dormant.keep`), which changes nobody's access.
  - **Reactivating, starting fresh, and accepting an expansion** stay the host operator's (ADR 0089,
    0093). The page offers them as commands to copy, for the actions the item lists, and runs none.
  - **Its count** shows on the Settings landing card, Roles & Access, and Settings → System.
  - **Links to it** come from a suspended-permission refusal, Your access, an inspection, and the
    catalog's waiting entries.
  - **Anyone else** sees none of this, and nothing is asked for them. Doctor reports the same items
    as `permissions.review` (information only).
- **Accounts** appears when the Settings response lists `accounts`, and the page checks for no owner:
  the directory's gate (`ACCOUNT_DIRECTORY_AUTHORITY`) is the server's alone, so task 21 can change
  it with no change to the shell. An Account's details link to its access only when the Settings
  response opens an Account's access (`access` listed, with a tab's flag), the same rule as that
  page's own. Nothing on Accounts changes an Account: deactivation and reactivation stay host
  commands (ADR 0088 §3), offered as text to copy.
- **Inspection** (`GET /api/v1/accounts/:id/access[/explain]`, recorded) runs only from *Show what
  they can do* or *Check*, never on opening a page or tab, after a lookup, or after a change. An
  inspection that cannot be recorded shows its own message and is not retried. A repeat inspection
  that fails, for any reason, discards the earlier listing and its *Check*: only a new deliberate
  *Show* brings a result back. Changing *Check*'s permission abandons the explanation in flight, and
  an abandoned request never clears the busy state of the one that replaced it.
- **The Account's status** is the most recent authorized source's: a lookup made before the page
  opened, then each successful inspection, which supersedes it either way. None is assumed, and
  nothing is asked only to learn it.
- **Typed confirmations** never weaken when classification is unknown: a role that can't be read or
  found, or a catalog that can't be read, still asks for typing, and says it can't be checked rather
  than calling the role administrative or not. A role's phrase is its exact name; a permission's
  description loses only its final stop; a phrase is never empty.
- **Where** comes from `GET /api/v1/scope-choices` for the operation's own management permission
  (`roles.assign` to assign, `grants.manage` to give), at the role's scope type or the permission's
  `acceptedScopeTypes`. Everywhere is offered only when the answer says `everywhere: true`, is never
  preselected or substituted, and once chosen is named on the button ("Assign everywhere") with a
  warning when the role or permission could have been limited to one area. Coverage that can't be
  worked out offers nothing, Everywhere included.
- **Scopes** are shown by `scopeLabel` or not at all. A raw scope id is never shown for another
  Account; the Account's own ids appear only under Technical details on Your access.
- **Refusals** are explained in the panel or dialog where they happen. A denial naming a permission
  is described from the viewer's own unrecorded explanation, once per permission per page visit,
  never recursively, and generically if that fails. No change is retried by itself; a `404` on a row
  reloads its list. Settings → Devices and Navigation do not describe named denials yet (#266).
- **Names**: an Account is named by its display name for a viewer who may read names, otherwise by the
  address typed into Find an Account (in page memory only, while Roles & Access stays open), otherwise
  as "An Account · «first 8 characters»".

## Relationship grants (ADR 0096)

[ADR 0096](../architecture/decisions/0096-relationship-grants-in-the-module-transaction.md)
(Stage 2 implementation plan, task 18c). A module writes a relationship grant **in its own Database ABI
transaction**, with the relationship that justifies it, through `services.relationshipGrants`
(`core/src/authorization/relationship-grants.ts`, over the writer in `relationship-grant-store.ts`).
The module's side is in [Module development](../module-development/README.md#relationship-grants).

- **Bound to its module.** Core creates each module's service at startup (`apps/api/src/server.ts`),
  for modules on the ABI only. A request never names a module, and the transaction must be one Core
  created for the same module: its own transaction, a savepoint in it, or an account event handler's
  transaction. Anything else is `MODULE_RELATIONSHIP_GRANT_TRANSACTION_INVALID`, before anything is
  sent.
- **In the module's transaction.** Core's statements run on that transaction's connection, in a
  savepoint of Core's (`runCoreWorkInModuleTransaction`, `core/src/modules/database-abi.ts`), only
  while no statement of the module's is in flight through the scope, and only if the transaction
  **is** `read committed` read-write: Core reads `transaction_isolation` and `transaction_read_only`
  in its savepoint, whatever `BEGIN` said, since a module can change them in SQL afterwards. The grant, its record, and the module's row commit, or roll back, together.
- **One database function for each change** (migration `core:0030_module_transaction_functions`,
  [ADR 0153](../architecture/decisions/0153-a-database-user-for-each-module.md) §4). Every lock, check,
  write, and record below is in `ekklesia_core_module_grant_create_as` or `_revoke_as`, so the
  module's connection needs no right on Core's tables for it. The function checks the module's
  arguments and the isolation again itself, by exactly the rules of `sourceRefOf` and `scopeOf`: both
  count a text in UTF-16 units and refuse whatever whitespace JavaScript's `trim()` would remove, so
  each accepts what the other does. For the scope types that installed modules declare it reads
  `ekklesia_core_installed_scope_type`, which the API writes when it starts, before any module does, in
  one transaction with the permission records and with their retries.
- **For a module's own login** there are forms without a module's id (`ekklesia_core_module_grant_create`
  and `_revoke`): they take the module from the login that opened the session, never from an argument.
  Modules' logins may execute these alone. The forms with an id serve single-role mode.
- **What it checks, in order:** the scope fits a grant's record (#253); the record exists, is the
  module's, and its **approved** declaration allows relationship grants (`not-relationship-grantable`);
  nothing suspended (`permission-suspended`); the scope type is accepted and owned
  (`scope-not-accepted`); the Account exists (`account-not-found`); then an effective equivalent is
  found (`created: false`, nothing written) or the grant and its `grant.relationship.create` record
  are written.
- **Revoking** a reference revokes every unrevoked grant the module holds under it, one
  `grant.relationship.revoke` each, whatever the permission's state or declaration: it is never
  refused by a rule.
- **Results and errors.** A refusal (`refused`, with its reason) and a lock not had in time
  (`unavailable`, within 10 seconds, or a deadlock) leave nothing of Core's, and the module's
  transaction usable. Anything else throws `ModuleRelationshipGrantError`, sanitized.
- **Locks.** Per module reference (an advisory lock), per grant tuple (the grant store's equivalence
  lock), and, for a grant, `SHARE` on the permission record table, all held until the module's
  transaction ends.
- **Storage.** `source_kind = 'relationship'`, `source_ref = '<module id>:<source reference>'`, and
  the module as creating and revoking actor (migration 0023). No expiry: `changeGrantExpiry` refuses
  one (`AUTHORIZATION_GRANT_SOURCE_KIND_INVALID`), and `createGrant` refuses the relationship kind
  outright.
- **The reviewed flag.** `relationshipGrantable` is part of a permission's approved declaration
  (`approved_relationship_grantable`, `pending_relationship_grantable`). A new permission's flag is
  held pending until `pnpm permissions:accept-expansion` accepts it, which its preview shows; a module
  declaring it later is an expansion; a module withdrawing it narrows at once; a reactivation never
  approves it. Every existing record started unapproved.
- **In decisions.** A relationship grant counts only while its own permission's approved declaration
  allows them. Otherwise it is kept, and explained as `relationship-not-approved`, counted in a
  review's `ineffective.relationshipNotApproved`, and never restored as management. It is never
  delegable, through implication or otherwise.
- **Never seen.** The source reference is in no record, error, log, explanation, or response.

## Permission review (ADR 0093)

Task 17c, by `apps/api/src/permission-review-routes.ts` and
`core/src/authorization/permission-review.ts`. It covers ADR 0076 §11's review of what waits for a
decision:
- `dormant`: its module was removed;
- `returned`: it is declared again;
- `expansion`: an active permission declares something wider.

Every route needs `core.authorization.roles.manage`, and every response is `no-store`:

| Route | Does |
| --- | --- |
| `GET /api/v1/permission-reviews` | `{ "items": [...] }`, every item that waits for somebody, in permission-id order |
| `GET /api/v1/permission-reviews/:permissionId` | `{ "item": {...} }`, or `404 PERMISSION_REVIEW_NOT_FOUND` |
| `POST /api/v1/permission-reviews/:permissionId/keep-dormant` | keeps a suspended permission dormant; empty body; `200 { "item" }` |

**What the list holds** (ADR 0143 §8): every `expansion`, and a suspended permission only when
- its module is installed, enabled or not, or it is Core's: a removed module's permissions come back with
  the module; and
- it would give access to somebody: it isn't `restricted`, or a role, a grant or an assignment names it
  or what implies it.

The single item is found either way, for the pages that link to one permission.

**A removed module that is installed again** from the Dashboard gets back exactly the permissions that
were active when it was removed there. The owner approves them with the module, by name
([the server's side](../../deploy/README.md#modules-from-the-dashboard)). The rest waits, and is on this
list from then on. The server reads which permissions are active with
`permission-records.js --active --module <id>`, which changes nothing.

**A module that goes back to the version before its update** gets back the permissions that were active at
the update, in the same way.

**Who can use a module** is what the Dashboard says before and after installing one, and before going back
(`core/src/authorization/module-holders.ts`). Both answers apply the rules of the start and of a
reactivation; neither is a second set of them:
- **Before:** `returningHolders` works out the records as they will be with what the release to install
  declares, which may be less or more than the removed one did. `returns` is `all` when whoever could use
  the module has all of it again, `part` when somebody has less, and `none` when nobody could. `waits`
  says whether a decision that concerns somebody will wait. Before going back, `returns` is only about
  the permissions that the update suspended, so it is `none` when nobody lacks anything.
- **After:** `moduleHolders` reads the records as they are, so an access that couldn't be given back shows
  as that. `given`: somebody besides an owner can use it.

A platform owner can use everything, so what an owner was given counts for neither `returns` nor `given`.
`waits` is about what this list holds, and counts it as the list does.

**An item:**
- **Identity:** `{ permission, moduleId, kind, state, registered }`.
- **Declarations:** `approved`, `pending`, and `current`, each `{ baseline, scopeTypes, implies,
  relationshipGrantable, description, moduleVersion }` or `null`.
- **`changes`:** the approved declaration against the one under review. It gives the baseline as
  `same`, `looser` or `stricter`, the scope types and `implies` added and removed,
  `relationshipGrantable` as `same`, `added`, or `removed` (ADR 0096 §7), and whether the description
  changed.
- **`affects`:** who would hold it once active under the declaration the decision leaves approved:
  the pending one for an expansion, the one reactivation would approve for a suspended permission
  the software declares (the intersection, ADR 0089), else the approved one. Judged as the evaluator
  judges a decision, by `core/src/authorization/permission-impact.ts`, in counts, never an Account id:
  - `baseline`: what it would have. Unless `restricted`, every signed-in Account (`authenticated`)
    or everyone (`public`) holds it without a source; the other counts are of sources only.
  - `accounts`: distinct Accounts that would hold it through a source.
  - `direct`: `{ accounts, assignments, grants, relationshipGrants }` through a live grant of it, or
    a live assignment of a role listing it.
  - `indirect`: the same, through a permission of the same owner whose approved declaration implies
    it, transitively, along active records that accept the source's scope type. An Account that also
    holds it directly is counted only under `direct`.
  - `ineffective`: preserved, but not counted above: `archivedRoleAssignments`,
    `deactivatedAccounts`, `scopeTypeNotAccepted` (a permission on the path does not accept the
    source's scope type, or the scope has none), `throughSuspended` (only through a dormant or
    pending-review permission), and `relationshipNotApproved` (a relationship grant of a permission
    whose declaration, as it would stand, does not allow them, ADR 0096 §7). Revoked and expired
    sources are not counted at all.
  - `roles`: `{ direct, indirect }`, roles listing it, and roles listing only what implies it,
    archived ones included.
  - `references`: `{ assignments, grants, relationshipGrants }`, the live sources naming it, counted
    as `permission.reactivate` counts them.
  - `untypedScopes`: sources at a scope with no valid scope type. Counted, never shown.

  Platform owners hold everything through the bypass, and paired devices are decided apart: neither
  is counted unless a source names them.
- **`impliedBy`:** the permissions whose approved declaration implies it.
- **`scopeTypesWithoutOwner`:** scope types that no installed module declares. Valid scope-type ids
  only: no raw scope, and nothing from a scope without a valid type, ever reaches a response.
- **`hostActions`:** the host commands that apply now (`reactivate`, `start-fresh`,
  `accept-expansion`), each decided as its command decides it, `start-fresh`'s baseline rule
  included.
- **`managementRestored`** (ADR 0095 §3): Core management the decision would restore, apart from the
  permission's own holders, in counts: `scopeTypes` newly made acceptable to the management
  permissions; `rolesAssign` and `grantsManage` sources, each `{ grants, assignments }`; `accounts`
  that regain delegable management; `relationshipOnly` `{ grants, accounts }`, always 0 since
  ADR 0096 (no relationship grant of a Core permission ever counts); and `ineffective`
  `{ archivedRoleAssignments, deactivatedAccounts }`. Judged with the installed modules' types. Never
  an Account, a scope, or a type.

**Keep dormant** changes nothing and appends `permission.dormant.keep` with the reviewer, the
`baseline`, the live references naming it (`roles`, `grants`, `assignments`), and the Accounts that
would hold it (`accounts`, of which `indirectAccounts` only indirectly). The item stays in the list.
- **Errors:** `404` when it no longer waits, and `409 PERMISSION_REVIEW_NOT_SUSPENDED` for an active
  permission with an expansion pending.
- **Body:** none. A body with any field is `400`: no free text.
- **Locking:** its state is checked under the record table's `SHARE` lock, in the same transaction as
  the record.
- **Refused attempts** are recorded.

**Widening and wholesale removal are the host's** (above): reactivate, start fresh, and accept an
expansion. Doctor does not report open review items: task 19 adds them to diagnostics as
information (ADR 0093, *Consequences*).

## Effective access and inspection (ADR 0092)

Task 17b, by `apps/api/src/access-routes.ts` and `core/src/authorization/inspection.ts`. Every
answer is the evaluator's own explanation (`explainMany`, one read of the Account's facts), shaped
for its viewer. Every response is `no-store`.

| Route | Needs | Whose |
| --- | --- | --- |
| `GET /api/v1/account/access` | `core.account.self.manage` | the session's own |
| `GET /api/v1/account/access/explain?permission=<id>[&scope=<scope>]` | `core.account.self.manage` | the session's own |
| `GET /api/v1/accounts/:userId/access` (or `/api/v1/encoded-accounts/:encoded/access`) | `core.authorization.access.inspect` | anyone's |
| `GET /api/v1/accounts/:userId/access/explain?permission=<id>` (or the encoded form) | `core.authorization.access.inspect` | anyone's |

**What is listed.** `{ "access": { userId, deactivated, permissions: [...] } }` includes every
permission, from the running registry or the permission records, that the Account can use, or
holds a source of that does not count now. Each entry is
`{ permission, description, registered, allowed, outcome, baseline, sources, nearMisses }`.

- **A source** is
  `{ kind, roleId?, roleName?, assignmentId?, grantId?, includedBy?, scope, expiresAt }`. `kind`
  is one of `role`, `grant`, `relationship-grant`, `baseline`, or `platform-owner`.
- **A near miss** adds `why`:
  - `expired`, `revoked`, or `role-archived`, within the last 30 days;
  - `other-scope`, or `scope-type-not-accepted`;
  - `relationship-not-approved`: a relationship grant of a permission whose approved declaration
    does not allow relationship grants (ADR 0096 §7). The grant is kept, and counts again once
    accepted;
  - `permission-suspended`: the permission is dormant or pending review, and this source would
    count for the request once the permission is recovered **as approved**. A suspended
    permission's sources are judged exactly as a decision would judge them under its approved
    declaration, so a source at a scope type it no longer accepts reads `scope-type-not-accepted`,
    and one at another scope reads `other-scope`. The operator's recovery can narrow the
    declaration further (ADR 0089), so `permission-suspended` is what is preserved, not a promise of
    what recovery restores.
- **An explanation** is `{ "explanation": { ... } }`, one such entry, whatever it decides.

**Scopes.** `scope` is `null` when unscoped. The Account itself sees `{ "id": "<scope>" }`, with
`"label"` when the owning module shows it to them; an inspector sees `{ "label": "<name>" }` when the
owning module shows it to the inspector, and `{ "hidden": true }` otherwise
([ADR 0095](../architecture/decisions/0095-scope-directory-and-scoped-delegation.md) §7). Labels are
asked once per answer, after its record is written; a directory failure only hides them. An
inspector's explanation takes no `scope` (`400 ACCESS_INSPECTION_SCOPE_NOT_ALLOWED`), so a hidden
scope cannot be confirmed by guessing it. Inspecting yourself through the inspector routes is your own
view.

**Recorded.** Each inspection of another Account appends `access.inspect`, with the inspector, the
Account, and `view` (`effective-access` or `explanation`, which also names the permission). It is
written in its own transaction **before** the answer is sent.

- **Not recorded, not answered.** If the record cannot be written, the answer is
  `503 ACCESS_INSPECTION_NOT_RECORDED`, with no access data.
- **Refused attempts** are recorded too, as boundary records (`not-permitted`).
- **Unknown Accounts** answer `404 ACCESS_INSPECTION_ACCOUNT_NOT_FOUND`, and nothing is recorded.
- **The Account's own view** is never recorded.

**Cross-site requests** (`Sec-Fetch-Site: cross-site`) to the inspector routes answer
`403 CROSS_SITE_REQUEST_REFUSED`, before the permission gate, so nothing is recorded. An inspection
writes a record, and the session cookie is `SameSite=Lax`.

**Limits.** An owner's listing shows the bypass for everything until task 27b, dormant permissions
of removed modules included. A relationship grant shows its id, not its owning module (its
permission's) and never its module's source reference. A deactivated
Account's listing is marked `deactivated` and holds only `public` permissions. A route-level denial
names its gate's permission for a signed-in Account (ADR 0097 §10, [above](#http-authorization-enforcement)).

## Explicit-grant HTTP API

Mounted at the API's root by `apps/api/src/grants-routes.ts`. Every route requires
`core.authorization.grants.manage` from a delegable source, unscoped or at a scope
([ADR 0095](#scoped-delegation-and-scope-labels-adr-0095)), and every change is then decided by
ADR 0076 §6 ([above](#who-may-change-access-adr-0091)): creating and extending are granting; revoking
and shortening are revoking. A holder at a scope lists, and changes by id, only grants at scopes they
cover. The routes only ever act on *explicit* grants — the generic HTTP API
structurally cannot create, revoke, or change a relationship-derived grant.

| Route | Origin required | Notes |
| --- | --- | --- |
| `GET /api/v1/grants?userId=<id>&limit=<1..100>&cursor=<opaque>` (or `encodedUserId=<encoded>`) | No | One bounded page of the subject's explicit grants only (`sourceKind: "explicit"` filter applied server-side on every page), and, for a scoped holder, only at scopes they cover. |
| `POST /api/v1/grants` | Yes | Creates a new explicit grant, unscoped or at a `scope`. |
| `POST /api/v1/grants/:grantId/revoke` | Yes | Revokes an explicit grant, and every unrevoked equivalent of it, without deleting anything. |
| `PUT /api/v1/grants/:grantId/expiry` | Yes | Changes an explicit grant's expiry in place: `{"expiresAt": "<instant>" \| null}`, one `grant.expiry.change` record, never a revoke and a create. |

`:grantId` must be the canonical lowercase hyphenated UUID PostgreSQL emits (`8-4-4-4-12` lowercase
hexadecimal). Uppercase, whitespace-padded, shortened, overlong, and non-UUID values are rejected
with `400 {"code":"INVALID_REQUEST"}` after authorization but strictly before any store or database
call — previously such a value reached PostgreSQL's own UUID comparison and returned an
indistinguishable `503`. A *canonical* id that does not exist still returns the sanitized `404`.

### `POST /api/v1/grants` request body

Only four keys are accepted; any other key present (`actor`, `owner`, `isOwner`,
`sourceKind`, `sourceRef`, `id`, `createdAt`, `revokedAt`, `createdByActorId`,
`effectivePermissions`, or anything else) makes the **entire body** invalid rather than being
silently dropped, so a caller cannot smuggle a server-derived field through a request that
otherwise looks well-formed:

| Field | Required | Notes |
| --- | --- | --- |
| `subjectUserId` | Yes | Must parse as a valid `EkklesiaUserId`. |
| `permission` | Yes | Must parse as a valid `PermissionId` **and** be registered in the running API's composed platform registry (Core's own declarations plus every installed module's — see [API startup](#api-startup-discovery-composition-and-enforcement)). A malformed value is a `400`; a well-formed but unregistered one is a `403`. |
| `expiresAt` | No | Exactly `YYYY-MM-DDTHH:mm:ss.sssZ`, byte-for-byte equal to the parsed date's own `toISOString()`, and strictly in the future. |
| `scope` | No | Exactly a valid scope, `<type>:<identifier>` with a non-empty identifier, at most 200 characters, never trimmed or changed. The permission's approved declaration must accept its type (the two management permissions accept every running module's scope types); otherwise `400 AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED`. |

The server always derives, and the request body can never supply: the grant id, `sourceKind`
(always `"explicit"`), the actor (always the authenticated caller, via
`createUserActor(principal.userId)`), and all audit/timestamp fields.

**Scoped grants (ADR 0095 §6).** Module routes decide at scopes (ADR 0094), so a grant at a scope
authorizes. A `scope` that is `null`, empty, padded, untyped, without an identifier, or longer than
200 characters (what a security audit record holds) is `400 {"code":"INVALID_REQUEST"}` before any
store work. The grant store refuses a scope type the permission does not accept, whoever calls it.
It also refuses, whoever calls it, a scope longer than its record holds
(`AUTHORIZATION_GRANT_SCOPE_INVALID`, #253): the scope grammar allows 256 characters, a security
audit record 200 (`SECURITY_AUDIT_TEXT_MAX_LENGTH`). That refusal comes before any database work, so
nothing is written, rather than the record failing inside the grant's transaction. Over HTTP it is
`400 INVALID_REQUEST`, though the route refuses such a scope first. The role store applies the same
bound to an assignment's scope. Both measure as the record's envelope does, in UTF-16 code units, so
an astral character counts twice.

**Taking access away never fails on a long scope.** A grant or assignment written with a longer
scope before this refusal existed (by an older release, or around the stores) can still be
shortened, revoked, or purged by starting fresh. Its change's record then omits the scope rather
than truncating it, and names the source by its id; the source's own row keeps the scope
(`recordableScope`).

`expiresAt` deliberately accepts one representation and nothing else. Rejected: offsets
(`2027-01-01T00:00:00.000+02:00`), missing milliseconds (`2027-01-01T00:00:00Z`), excess fractional
precision, lowercase separators, whitespace padding, date-only (`2027-01-01`), locale forms
(`March 5, 2027`), extra trailing text, normalized impossible dates (`2026-02-31T00:00:00.000Z`,
which bare `new Date()` silently rewrote to March 3rd), and any instant at or before the acceptance
clock. Core's store independently rejects an invalid or non-future `Date` before any SQL, so a
trusted internal caller cannot create a dead-on-arrival grant either. A rejected expiration creates
no grant and no audit row. There is no maximum lifetime, renewal workflow, scheduler, or background
expiration job.

### Duplicate creation and all-equivalent revocation

Two grant issuances are the **same authorization source** when all five of these are equal, with
`NULL` equal only to `NULL`: `user_id`, `permission_id`, `scope`, `source_kind`, `source_ref`.
`expires_at`, creation metadata, actor metadata, and the grant id do not distinguish them.

Creating a grant while an equivalent one is *currently effective* (`revoked_at IS NULL` and
`expires_at IS NULL OR expires_at > now()`) fails with
`409 {"code":"AUTHORIZATION_GRANT_ALREADY_EXISTS"}` and `Cache-Control: no-store`. The response
names no existing grant id, actor, scope, source reference, expiry, database detail, SQL, or stack —
only the code. A rejected duplicate creates no grant and no audit row. A revoked or already-expired
equivalent does not block a fresh issuance. This is a conflict rather than an idempotent return of
the existing grant: the caller asked to record a new authorization with their own actor and expiry,
and answering "done" while recording neither would hide that nothing happened.

Enforcement is database-backed, not process-local: every create and revoke touching one equivalence
tuple takes a transaction-scoped `pg_advisory_xact_lock` keyed by a hash of that tuple, so multiple
API processes serialize identically. Its single-key lock space is disjoint from the two-key space
used by the migration runner and platform-owner bootstrap.

**One revocation revokes every unrevoked equivalent**, including expired-but-unrevoked legacy rows,
in one transaction, writing one `grant.revoke` audit row per grant actually revoked, each carrying
that row's own grant id. Grants with a different subject, permission, scope, source kind, or source
reference are untouched. This replaces behavior where revoking one of two equivalent grants returned
`success` while the other kept authorizing the same user. The public success response remains
`200 {"success": true}`.

Historical duplicates are **not** silently revoked by any migration. The store now prevents creating
another effective equivalent, and an operator's explicit revocation resolves the whole equivalence
class.

### Response shapes

A grant, wherever returned:

```json
{
  "id": "...",
  "userId": "...",
  "permission": "core.authorization.grants.manage",
  "scope": null,
  "sourceKind": "explicit",
  "createdAt": "2026-07-23T00:00:00.000Z",
  "expiresAt": null,
  "revokedAt": null
}
```

`POST /api/v1/grants` → `201 {"grant": {...}}`.
`POST /api/v1/grants/:grantId/revoke` → `200 {"success": true}`.
`PUT /api/v1/grants/:grantId/expiry` → `200 {"grant": {...}}`. An unchanged expiry writes nothing.

`GET /api/v1/grants` → `200 {"grants": [...], "nextCursor": <string|null>}`, or, for a scoped holder
whose coverage cannot all be known, `503 {"code":"SCOPE_COVERAGE_UNAVAILABLE"}`
([ADR 0095 §5](#scoped-delegation-and-scope-labels-adr-0095)). `GET /api/v1/role-assignments`
answers the same way.

### Listing is bounded keyset pagination

```text
GET /api/v1/grants?userId=<id>&limit=<1..100>&cursor=<opaque>
```

| Parameter | Required | Notes |
| --- | --- | --- |
| `userId` | One of the two | The subject whose explicit grants to list, when its identifier is plain (`[A-Za-z0-9_-]`), as itself. |
| `encodedUserId` | One of the two | Any other subject, by its encoded form ([Account references in a URL](api.md#account-references-in-a-url-adr-0100)). Exactly one of `userId` and `encodedUserId`; a non-plain `userId` is `400 ACCOUNT_REFERENCE_NOT_PLAIN`. |
| `limit` | No | Canonical base-10 integer, 1 through 100. Defaults to 50. |
| `cursor` | No | An opaque position string returned as a previous page's `nextCursor`. |

Unknown query keys, duplicated `userId`/`limit`/`cursor` keys, empty values, non-canonical numbers
(`0`, `101`, `-1`, `+5`, `01`, `1.5`, `1e2`, whitespace-padded), and malformed cursors are all
rejected with `400 {"code":"INVALID_REQUEST"}` before any store or database work. Permission
enforcement completes first, so query validation never discloses a validation distinction — or the
existence of any subject or grant — to an unauthorized caller.

Rows are ordered `created_at DESC, id DESC`, with a strict keyset boundary on **both** values, so
grants sharing a `created_at` can neither be skipped nor repeated across pages. At most `limit + 1`
rows are read internally and at most `limit` returned. The final page returns `"nextCursor": null`.
Relationship grants never appear on any page. There is no total count, offset pagination, search, or
sorting option.

The cursor is a small versioned payload containing only the subject user id, boundary creation
timestamp, and boundary grant id, encoded as canonical unpadded base64url. Decoding is strict —
exact version, exact keys, a subject matching the *requested* one, a canonical `toISOString()`
timestamp, a canonical `GrantId`, and a re-encoding that reproduces the supplied string
byte-for-byte — and a rejected cursor reveals nothing it decoded.

**It is a pagination position, not an authorization token.** It is deliberately unsigned: the
permission check and the server-side subject filter remain authoritative on every page, so a forged
cursor can at most name a different position within grants the caller may already list. It carries
no permission, scope, source reference, actor data, credential, or secret, and it is not a
consistency snapshot — rows created or revoked between pages are seen or not seen according to the
ordering.

### Status-code mapping

| Status | When |
| --- | --- |
| `200` / `201` | Success. |
| `400 {"code":"INVALID_REQUEST"}` | Malformed query/body/param (including a disallowed extra field). |
| `400 {"code":"AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED"}` | The permission does not accept the scope's type. |
| `403 {"code":"AUTHORIZATION_DENIED"}` | Caller lacks `core.authorization.grants.manage` from a delegable source anywhere (for a signed-in Account, with `"permission":"core.authorization.grants.manage"`, ADR 0097 §10); the caller's own required permission id was unregistered; or, for `POST /api/v1/grants`, the well-formed *target* permission named in the body is not registered. |
| `403 {"code":"AUTHORIZATION_DELEGATION_REFUSED", "reason", "permission"?}` | The caller holds `grants.manage` but may not make this change ([§6](#who-may-change-access-adr-0091)). |
| `403 {"code":"UNTRUSTED_ORIGIN"}` | Missing or untrusted `Origin` on a mutation route. |
| `404 {"code":"AUTHORIZATION_GRANT_NOT_FOUND"}` | The canonical grant id does not exist as an unrevoked *explicit* grant — this is also what revoking, or changing the expiry of, a real relationship-derived grant's id looks like, indistinguishably — or it is outside a scoped holder's coverage (decided first, and recorded as a refused attempt). |
| `409 {"code":"AUTHORIZATION_GRANT_ALREADY_EXISTS"}` | An equivalent grant is already currently effective for the subject (including an expiry change that would revive an expired grant while one is). |
| `409 {"code":"AUTHORIZATION_GRANT_PERMISSION_SUSPENDED", "permission"}` | The permission, or one it implies, is `dormant` or `pending_review` (ADR 0076 §11, ADR 0091 §5): creating it, or extending or reviving it with `PUT …/expiry`, would bypass the review, even for an owner. `permission` names the suspended one. Shortening and revoking are never refused for it. |
| `503` | Principal resolution, evaluation, or store failure (`PRINCIPAL_RESOLUTION_FAILED`, `AUTHORIZATION_EVALUATION_FAILED`, or an `AuthorizationStoreError` code). |

Every response sets `Cache-Control: no-store`.

## Shared database composition

`apps/api/src/database.ts`'s `createApiDatabase(databaseUrl, options)` is the one place `apps/api`
touches PostgreSQL connection setup. For Core it constructs exactly one validated, timeout-bounded
`pg.Pool` (`createValidatedPostgresPool`, `@ekklesia/core/database`) and wraps it with
independent typed Drizzle views — `createIdentityDrizzleView(pool)`,
`createAuthorizationDrizzleView(pool)`, and the others — rather than separate pools. Each module that
declares a database has a small pool of its own, signed in as that module
([ADR 0153](../architecture/decisions/0153-a-database-user-for-each-module.md) §3), behind its Module
Database ABI executor (what module code reaches through `context.services.database`; see
[API](api.md#module-database-access) and
[Module development](../module-development/README.md#module-database-abi-v1)). `close()` on the returned
handle closes them all and is the only thing that ever calls `pool.end()`;
no domain view owns or closes a pool itself. `apps/api/src/server.ts` calls `createApiDatabase`
once during `startApi()`, builds the identity runtime from `.identity`, the
`AuthorizationStore`/`AuthorizationEvaluator` from `.authorization`, and the frozen
`ModuleRuntimeServices` from `.module` off that same handle, and closes the handle exactly once —
on graceful shutdown, and on any startup failure after the pool was already constructed (mirroring
the existing identity-only failure-cleanup path from [API](api.md#graceful-shutdown)).

The existing per-domain factories (`createIdentityDrizzleDatabase`,
`createAuthorizationDrizzleDatabase`), which each construct and own a private pool, are
unaffected and remain available for standalone/testable use — the CLI bootstrap command uses
`createAuthorizationDrizzleDatabase` directly for exactly that reason, since it only ever needs
the authorization schema and has no reason to share a pool with anything else.

Core's pool, modules' pools, and the per-domain factories accept the same optional `transport` policy —
Ekklesia's single PostgreSQL TLS decision, described in
[API § Database transport (TLS)](api.md#database-transport-tls). Every executable that opens a
connection (the API, both migration commands, the platform-owner bootstrap CLI, and `pnpm doctor`)
resolves it the same way, so production connections are TLS-verified regardless of which factory
built them. Omitting it is a development/test affordance only: no `ssl` option is set and the
connection is plaintext, which a production configuration refuses outright.

`apps/api/tests/lifecycle.test.ts` proves this composition explicitly: exactly one
`new Pool(...)` call for a full `startApi()` lifecycle without separate roles (covering identity,
authorization, and module database usage), and exactly one `pool.end()` call regardless of how many concurrent
`shutdown()` callers there are or whether the failure happened during startup.

## Tests

- `core/tests/authorization-permissions.test.ts` — registry construction, duplicate-declaration
  rejection, fail-closed lookup, `CORE_PERMISSION_REGISTRY`/`CORE_PERMISSION_DECLARATIONS` contents
  and immutability.
- `packages/contracts/tests/authorization.test.ts` — `PermissionDeclaration` shape validation:
  every baseline, unknown-property/missing-baseline/invalid-baseline/blank-or-oversized-description
  rejection, malformed permission id rejection.
- `packages/contracts/tests/module-manifest.test.ts` — exact-version acceptance and version
  2/string-array rejection, per-declaration validation (mirroring the contracts-level cases above),
  module-namespace enforcement, duplicate permission id at its exact `permissions[index].id` issue
  path, and default-empty-list isolation across separate parses.
- `core/tests/module-permissions.test.ts` — `composePlatformPermissionRegistry`: Core-only and
  Core-plus-modules composition, deterministic ordering, exact baseline/description preservation,
  duplicate rejection, reserved `core.*` namespace rejection, unknown-permission denial once a
  module is absent from the supplied list, and input/output immutability with no I/O.
- `core/tests/database-pool.test.ts` — pool validation/construction (mirrors the existing
  per-domain database tests).
- `core/tests/authorization-bootstrap.test.ts` — import safety, `PlatformOwnerBootstrapError`
  behavior.
- `core/tests/cli-bootstrap-platform-owner.test.ts` — the CLI never constructs a pool merely by
  being imported.
- `core/tests/authorization-bootstrap.integration.ts` (live PostgreSQL) — successful bootstrap and
  its audit row, nonexistent-user rollback, second-bootstrap rejection, a revoked historical owner
  still blocking reuse, and the concurrency scenario described above. Pass-3 scenarios add: exactly
  one consumed row plus one owner row plus one audit row in one transaction; deleting the owner's
  user row keeping the sentinel and the audit history while removing the live owner row and not
  reactivating bootstrap; a grant subject's create/revoke audit rows surviving that subject's
  deletion while their live grant cascades; a forced failure after the sentinel was claimed rolling
  everything back so the one first use is not burned; and migration `0002` backfilling consumed
  state for an active *and* a revoked existing owner while leaving a never-owned installation with
  exactly one first use.
- `core/tests/authorization-store.integration.ts` (live PostgreSQL) — pass-3 grant-integrity
  scenarios: sequential and six-way concurrent equivalent creation yielding exactly one grant and
  one create audit row; a differing expiry not bypassing the conflict; different subject/permission/
  scope/source-kind/source-ref being non-equivalent; fresh issuance after a revoked or expired
  equivalent; one revocation clearing every unrevoked equivalent (including an expired-but-unrevoked
  one) with per-row audit entries while leaving differently scoped or sourced grants untouched; a
  concurrent create/revoke race serializing without an unexplained duplicate; a forced transaction
  failure rolling back every grant and audit change; and bounded keyset pagination traversing seven
  rows that all share one `created_at` with no duplicates or omissions.
- `apps/api/tests/authorization-middleware.test.ts` — allow/deny/unregistered/infrastructure-
  failure paths for `requirePermission`, and `requireTrustedOrigin`'s allow/reject behavior;
  a dedicated block proves `requirePermission` enforces module-owned `public`/`authenticated`/
  `restricted` declarations identically to Core's own, that the evaluator receives the registry's
  exact id/baseline, and that an absent module permission denies before principal resolution or
  evaluator access — the shared mechanism, not a module-specific code path.
- `core/tests/doctor.test.ts` / `core/tests/doctor-report.test.ts` — the `modules.permissions`
  check: passing count (including zero installed modules), reuse of the already-discovered module
  list (no rediscovery), distinct reserved-namespace vs. generic-duplicate failure detail, an
  unexpected-exception fallback to a fixed generic detail, schema/migration checks continuing
  independently after a composition failure, and the exact documented terminal report shape.
- `apps/api/tests/grants-routes.test.ts` — all three routes' allow/deny paths, disallowed-field
  and malformed-field rejection (including every form of a `scope` field), canonical-`GrantId` and
  canonical-future-`expiresAt` rejection with the store never called, the sanitized `409` conflict,
  the full pagination contract (default/boundary limits, non-canonical limit rejection, unknown and
  duplicated query keys, multi-page traversal, and every malformed or foreign cursor),
  a well-formed but unregistered target permission rejected with
  `403` and `store.createGrant` never called, exact server-derived-argument assertions,
  sourceKind-filtered revoke returning 404 for a non-explicit grant, origin enforcement, and
  store-error mapping.
- `apps/api/tests/module-http-routes.test.ts` — the production route-mounting contract: exact
  prefix/path joining (including the non-trailing-slash root case), every supported method,
  independent same-path routes across two modules, deterministic static-versus-parameterized
  resolution by published order, request/handler adaptation (raw `Request`, frozen context, decoded
  and frozen path parameters, empty frozen params for static/root routes), the registry's exact
  baseline for `public`/`authenticated`/`restricted` module permissions, denial/infrastructure-
  failure paths never invoking the handler, `ModuleRouteConfigurationError` for an inconsistent
  route/registry snapshot, trusted-origin enforcement for state-changing methods, CORS (advertised
  methods, no reflection for an untrusted origin, no authorization or handler invocation on
  preflight), fixed sanitized `500` for a throwing/rejecting/non-`Response`-returning handler with
  no raw leakage, a valid module-owned 4xx/5xx response passing through unchanged, forced
  `Cache-Control`/`Vary` with a handler's own `Vary` preserved, stripped module-supplied CORS
  headers, `HEAD` traversing the same permission middleware as `GET` with no body, and unmatched
  paths/zero-route/no-handler-during-construction behavior.
- `apps/api/tests/lifecycle.test.ts` — shared-pool-closes-exactly-once coverage described above,
  plus module-permission composition at startup: discovery/composition run before any pool,
  Better Auth instance, or HTTP server is constructed; a discovery failure, a reserved-namespace
  failure, and a generic duplicate-declaration failure each create zero pools/Better Auth
  instances/servers and remain distinguishable from one another; zero installed modules still
  succeeds; and import safety for `platform-permissions.ts`. A dedicated block covers module
  *runtime* startup and shutdown against real, working (non-throwing) fixture modules: permission
  composition and module runtime startup share the exact same discovered inventory, route mounting
  order matches discovery order, a load/register/start failure each close the pool exactly once and
  bind no server (preserving Core's own rollback for a start failure), an app-construction failure
  and a bind failure both stop the module runtime before closing the pool, normal shutdown stops the
  server/module-runtime/pool in that exact order, a module stop failure still runs pool cleanup
  before the shutdown rejection surfaces, and a direct `discoveredModulesOverride` drives both
  composition and runtime startup identically.
- `core/tests/authorization-evaluator.test.ts` (task 16, ADR 0090) — the decision procedure over an
  in-memory facts port: a malformed request denies under every baseline without reading anything;
  records decide every baseline; sources, scopes, implication, account state, and the owner bypass;
  ADR 0076's six scenarios; and property tests over 600 seeded cases each, against an independent
  reference of ADR 0076 §5, with every listed source re-checked and monotonicity. Holdings (ADR 0094
  §3): where each permission is held, from one read, and a property that `authorize` at any
  candidate scopes agrees with the holding.
- `core/tests/module-runtime.test.ts`, "route scopes at registration" (ADR 0094 §1) — each scope
  form accepted when the permission's declaration allows it, and each `MODULE_ROUTE_SCOPE_*` refusal.
- `apps/api/tests/module-scoped-routes.test.ts` (ADR 0094) — `param` and `"in-handler"` gates, a
  parameter that is not exactly a scope, `check`/`require`/`filter` validation, development versus
  production misuse, one holdings read per `filter`, a denial thrown by another copy of the contracts,
  a `503` from the handler, a device's unscoped holding, the guard on unchecked successes, and the
  module UI hints.
- `apps/api/tests/module-authorization-guard.test.ts` (ADR 0094 §4–§5, review of #252) — with
  deferred evaluations: a missing `await` on `check`, `require`, or `filter`; a detached call that
  later denies or fails (never an unhandled rejection); a failed evaluation the handler catches; a
  completed `false` and an empty `filter`; invalid calls; concurrent requests; malformed options; a
  `filter` callback that returns no list; a typed scope with no identifier; and opaque identifiers.
- `packages/module-sdk/tests/authorization-recorder.test.ts` — the recorder counts completed, valid
  operations as the guard does, and validates as Core does.
- `apps/api/tests/module-scoped-routes.integration.ts` (live PostgreSQL) — the built template's
  scoped routes through Core's module runtime, gates, and evaluator, with a role assigned at one board
  and an unscoped grant.
- `apps/api/tests/auth-audit.integration.ts`, "module runtime authorization" (live PostgreSQL) — the
  real `startApi` with the template installed: scoped holders over HTTP, through the composed scope
  types.
- Scoped delegation and labels (ADR 0095):
  - `core/tests/scope-directory-registration.test.ts` — the registrar only for a declaring module,
    during `register`, and each `MODULE_SCOPE_DIRECTORY_*` refusal;
  - `core/tests/authorization-delegation.test.ts`, "coverage" and "at scopes" — candidates, the cap,
    reach from delegable sources, coverage by equality and confirmed parents, a failing or
    unclaimable directory, management judged by its own candidates, never handing on administrative
    permissions, and revoking within coverage;
  - `apps/api/tests/scope-directory-access.test.ts` — the claim rule, one deadline and a question
    budget per request, failures and late rejections contained and logged without scopes, and label
    validation;
  - `apps/api/tests/scoped-delegation-routes.test.ts` — a scoped delegate's grant listing equals what
    they may change by id; outside coverage answers exactly as missing and is recorded; coverage
    before a suspended permission's `409`; and admission refused by relationship or a removed module;
  - `core/tests/scoped-management.integration.ts` and `core/tests/access-inspection.integration.ts`
    (live PostgreSQL) — the management permissions' scope types in both stores and the evaluator,
    removal, return, and reactivation through the records, listings filtered by scope in the query,
    and labels asked after the inspection record;
  - `core/tests/management-recovery-impact.integration.ts` (live PostgreSQL) — the management a
    reactivation, a start fresh, and an accepted expansion restore: the review's facts, the host
    previews, the record, and the evaluator agree; two permissions approving one type count once; an
    already approved type adds nothing; one Account across two types and two permissions counts once;
    an expired source is left out and a disabled module's type counted; the built command's dry runs
    print it and write nothing; refusing the restoration record rolls back each operation, a start
    fresh's purge included; a module returning with a new permission revives nothing until that is
    reviewed, and a type only preserved management waits at is held across restarts, removal, and
    return, until accepted;
  - `core/tests/earlier-release-management-restored.integration.ts` (live PostgreSQL, with the
    release before this one's build) — its protection check, sealer, and verifier accept a chain
    with the new action and held records, and its start keeps the held type pending;
  - `core/tests/cross-module-scope-types.integration.ts` (live PostgreSQL) — another module's scope
    type: held while its owner is installed, disabled included; inert in decisions, holdings,
    explanations, and both stores once it is removed; restored on its return;
  - `apps/api/tests/scoped-delegation.integration.ts` (live PostgreSQL, over HTTP) — through the
    built template's directory and a second module's: containment two levels down and refused across
    ministries; cross-module isolation (a module that would confirm anything is never asked); the
    delegator's expiry and the peer rule; filtered listings and pages that reveal nothing outside;
    outside and missing targets answered alike and recorded; role definitions visible without
    holders; labels per viewer; a failing directory; a covered record listed however many unrelated
    or sibling scopes the person holds (`within`); coverage unavailable, identically for every
    person listed, from a directory that only confirms; listings equal to what a change by id
    accepts, for a manager of one board, of two nested ones, and of 15 and 16; the template's `within`
    and `contains` agreeing on real data, a cycle and a 17-board chain included; an over-reporting
    `within`, or a malformed, failing, or late `contains`, answered with the one `503` for every
    person listed; confirmation past the 64 questions unavailable; and the module removed,
    returned, and reviewed;
  - `apps/api/tests/auth-audit.integration.ts`, "scoped delegation" (live PostgreSQL) — the real
    `startApi`: the declared scope types reach the role store, the grant store, and the evaluator,
    and the template's directory reaches the grant, role, and access routes; and another module's
    scope type is inert, and nothing new is given at it, while its owner is absent, or installed but
    no longer declaring it.
- `core/tests/authorization-facts.integration.ts` (live PostgreSQL) — what the facts port's one
  statement reads, and decisions made through it.
- `apps/api/tests/api-http.integration.ts` (live PostgreSQL) — end-to-end: anonymous/non-owner
  denial, real bootstrap against the running API's own database, owner authority over the HTTP
  grants API, the owner delegating `core.authorization.grants.manage` to another account and that
  account then managing grants as a non-owner, a well-formed but unregistered target permission
  rejected with `403` (with no grant or audit row written) even for a caller with full
  grant-management authority, a create/list/revoke cycle with audit-trail verification (using
  `core.authorization.grants.manage` itself as the granted permission), disallowed-field
  rejection, missing/untrusted-origin rejection, a real relationship-derived grant proven
  invisible to LIST and unreachable by REVOKE, and an infrastructure-failure scenario (database
  dropped out from under a live session) asserting a `503` rather than a false `403` or `200`.
- `apps/api/tests/api-http.integration.ts`, "installed module permission end-to-end" (live
  PostgreSQL) — a real temporary module fixture (structurally valid manifest; a real, working
  server entrypoint recording register/start/stop markers instead of throwing, and declaring a
  restricted `GET /events/:eventId` route plus a restricted, state-changing `POST /events` route
  against its own manifest permission) proves the complete chain against a real API process and
  real Doctor run: Doctor recognizes the installed module and passes permission composition
  without executing its entrypoint (an empty marker set); a successful `startApi()` discovers the
  same fixture, imports/registers/starts its runtime exactly once, and makes its declared
  permission enforceable; a bootstrapped platform owner creates a real explicit grant for the
  module's permission with an atomic audit row recorded under its exact declared id; the module's
  own mounted route denies an anonymous caller and then serves the newly granted owner with the
  decoded path parameter and authenticated principal; the module's state-changing route requires a
  trusted `Origin` exactly like the platform's own mutation routes; a well-formed permission absent
  from the composed registry is rejected with no grant or audit write; and, after a clean shutdown
  (module stop invoked exactly once) and restart with the module absent, its former route returns
  the ordinary `404`, the same permission can no longer be newly granted, and the earlier,
  still-unrevoked grant remains listed — with ordinary identity HTTP behavior (sign-up, sign-in,
  principal resolution) unaffected throughout.
- **Task 19a (ADR 0097):**
  - `core/tests/permission-catalog.test.ts` — the catalog's two scope-type facts: a running module's
    reviewed type for the management permissions, never in their declarations; a disabled module's
    types kept for ordinary permissions and not for management; a removed module's for nobody; a
    returned module's only once review makes its records active; a pending declaration or waiting
    expansion never accepted; the approved declaration as recorded beside the accepted types;
    `administrative`; and metadata only.
  - `apps/api/tests/permission-catalog-routes.test.ts` — who may read the catalog (`roles.manage`,
    `roles.assign` or `grants.manage` reach, scoped or not) and who may not, naming no permission;
    no query and a failed read; scope choices by exactly the named management permission's reach;
    strict query keys; unscoped reach and an omitted type enumerating nothing; a scoped manager
    offered only covered scopes of the type with `shown` labels, asked for the viewer; missing and
    unavailable labels omitted; and coverage's `503`.
  - `apps/api/tests/scoped-delegation-routes.test.ts` and `apps/api/tests/role-routes.test.ts` —
    `scopeLabel` on grant and assignment listings: labelled after filtering and paging, only the
    page's rows asked about, for the viewer, and a failing directory leaving the rows unchanged.
  - `apps/api/tests/authorization-middleware.test.ts` — ADR 0097 §10: a signed-in Account's denial
    names the gate's permission and nothing else, `no-store`; an anonymous or device principal's
    does not. `apps/api/tests/module-scoped-routes.integration.ts` shows a scoped module route's
    denial naming its permission identically for a missing board and one outside the holder's.
  - `apps/api/tests/dashboard-settings-routes.test.ts` — the seven access flags for unscoped and
    scoped assigners, a grant manager, an inspector, a role editor, the owner, and an Account with
    none, each by its route's own check; `accounts` only through the directory's gate, also when it
    is swapped for a stand-in permission; and a `503` rather than an empty answer.
  - `apps/api/tests/auth-audit.integration.ts`, "Settings contracts over live HTTP" — with the built
    template module on real PostgreSQL: the role store accepting a scoped role of both management
    permissions at the template's type; the catalog listing that type as accepted for both while
    their declarations name none; scope choices from the template's own directory and labels;
    `scopeLabel` on grant and assignment listings; and the Settings flags and sections of a scoped
    manager, the owner, and an Account with none.
- **Task 19b (ADR 0097 design §3.4–3.13):**
  - `surfaces/shell/tests/access-invariants.test.tsx` — against a fetch-level fake of these routes:
    no inspection unless asked; Everywhere never preselected, substituted, or offered to a scoped
    manager, and nothing offered when coverage is unavailable; no raw scope in another Account's
    page; no looked-up address in a URL, history, title, or storage; no link to an unshipped page; a
    named denial described once per visit; no change retried by itself; permissions added one at a
    time.
  - `surfaces/shell/tests/access-pages.test.tsx` — every Find an Account answer, what each flag
    opens, coverage, typed confirmations, ends in the viewer's time zone, scope types from the
    catalog, and Your access.
  - `surfaces/shell/tests/access-corrections.test.tsx` (review of #265) — answers that arrive after
    the question changed, failed repeat inspections, typed confirmations with unknown
    classification and unusual role names, status from the most recent source, coverage copy,
    suspended versus wider-awaiting permissions, and a limited Find's countdown and request id with
    a graceful fallback.
  - `apps/api/tests/api-http.integration.ts`, "the shell's access client against the real routes" —
    the shell's own client on a migrated database over split-origin HTTP, including a rate-limited
    lookup whose `Retry-After` is not exposed to the browser.

Run the focused suites:

```bash
pnpm --filter @ekklesia/core test
pnpm --filter @ekklesia/api test
pnpm test:migrations:integration   # requires Docker
```

## Next phase

Module HTTP route registration and production mounting (see
[ADR 0014](../architecture/decisions/0014-module-permission-declarations-and-platform-registry.md#deferred)
for the deferral this closes) is now implemented — see [API](api.md#module-http-routes) and
[Module development](../module-development/README.md#http-routes). So are a module runtime-context
authorization service (ADR 0094), reinstall and reactivation of a permission whose owning module
was removed (ADR 0087, ADR 0089), roles (ADR 0087), and relationship-derived grants written by their
module (ADR 0096). Deliberately deferred, unrelated slices remain: groups, teams, and tenants, an
owner-management HTTP endpoint, and service accounts/API tokens for non-browser automation.
