# 0077: Administrative authority belongs to revocable roles, not to an owner

- Status: Accepted
- Amended by [0154](0154-privacy-is-a-property-of-the-platform.md) (2026-12-28), once it is built:
  §4: somebody else agrees before an administrator gives themselves access to people's information. Where
  nobody else can, ordinary information opens after 72 announced hours.
- Amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built and keyholders are named: §1 and §7, two keyholders make, end and bring back
  administrators. §4 stays, and administrators may also give somebody else the right to give what they name. §6 and §9, recovery at the
  server needs the recovery kit's code too, gives 24 hours, and never becomes permanent by waiting.
- Date: 2026-11-09
- Supersedes, in part:
  - [0013](0013-core-authorization-and-owner-bootstrap.md): platform-owner authority as a separate
    table that bypasses grants, and the owner bootstrap;
  - [0019](0019-durable-authorization-history-and-grant-management.md): bootstrap consumption as a
    permanent singleton with no recovery;
  - [0035](0035-initial-platform-owner-bootstrap.md): the initial *owner*, and "no setup route, no
    setup token";
  - [0038](0038-email-verification-and-password-recovery.md): the verified-at-creation exception's
    wording, owner to initial administrator and recovery;
  - [0061](0061-settings-hierarchy-and-module-settings-routes.md): Settings → General, Branding,
    and System visible to "the platform owner only".
- Amends: [0076](0076-roles-grants-and-effective-authorization.md): it adds administrative
  permissions, one bounded exception to delegable authority (§4), and removes the transitional owner
  bypass.
- Leaves to later decisions:
  - protected-content tiers, custodians, second-person approval, and emergency content access (A5,
    issue #146);
  - the security audit store (A7, #148);
  - the guided installer (Stage 2.5).
- Implementation: **not started.** The sequence is at the end. Nothing changes until ADR 0076's roles
  exist.

> **Update — see [ADR 0078](0078-protected-content-and-emergency-access.md).** Unclassified
> permissions are treated as protected, so the cutover's carry-over excludes both protected and
> unclassified permissions. Protected levels cannot be declared until the owner bypass is gone.
> Recovery authority never yields, approves, appoints, or invokes protected access.

> **Update — see [ADR 0080](0080-security-audit.md).** Setup, establishment, recovery, and every
> action under recovery authority are recorded in the unified security audit, with the `authority`
> field identifying the source.

> **Update — the installation identifier exists (Stage 2 implementation plan, task 8).** It is
> created once, a random UUID, by migration `core:0011_security_audit` in
> `ekklesia_core_installation`, because the security audit's chain is derived from it (ADR 0080 §6).
> Recovery (task 25) uses the same identifier; showing it in `pnpm doctor` arrives with that task.

> **Update — see [ADR 0083](0083-two-phase-key-destruction-and-rules-before-activation.md).** Before
> encryption is activated, §6's recovery reason is a required category with no free text; the free
> text, sealed, joins it after activation. Recovery itself is never blocked.

## Context

Today one structural concept carries all administrative power: the **platform owner**.

- **The table and the bypass.** `ekklesia_core_platform_owner` is a table of its own. For every
  `restricted` check, `createAuthorizationEvaluator` allows `isPlatformOwner(userId) || hasGrant`.
  An owner therefore holds **every** restricted permission: all of Core's, and every module's,
  Signage's six included. Today an owner reaches Signage only through this bypass, because no grants
  UI exists.
- **The bootstrap.** `pnpm identity:create-initial-owner` (ADR 0035) and `pnpm
  authorization:bootstrap-owner` (ADR 0013) create the first owner. Their single use is a permanent
  singleton, `ekklesia_core_platform_owner_bootstrap` (ADR 0019). Once consumed, it is consumed
  forever: "deleting the last platform owner does not reactivate bootstrap", and no recovery exists.
- **Settings.** General, Branding, and System are shown to the owner only
  (`apps/api/src/dashboard-settings-routes.ts`, ADR 0061), because they have no permissions of their
  own.
- **Everything else.** Migration `0007_verified_bootstrap_owners`, the deploy smoke test, the module
  CI harness (ADR 0047), the deploy README, `.env.example`, and `pnpm doctor`'s mail text all assume
  an initial owner.

The maintainers' direction for Stage 2:

- No Account permanently owns an installation.
- The first account is an ordinary **Initial Administrator**.
- Administrative authority comes from revocable roles, and it is transferable and delegable. Several
  administrators may exist at once.
- Deleting the initial account must affect nobody else and nothing the church owns.
- Administration does not automatically grant access to protected content.
- Core never silently makes anyone an administrator.
- An installation stays recoverable even with no administrators left, through verified control of
  the installation, not through a privileged account.

ADR 0076 supplies the machinery:

- roles, assignments with expiry, and one evaluator;
- delegable-authority rules for granting;
- peer-or-higher protection for anything that yields **administrative authority** (today
  `core.authorization.*`, which ADR 0076 left to A4 to extend);
- a transitional owner bypass that this decision removes.

## Decision

### 1. Three kinds of authority, kept apart

| Kind | What it covers | How it is held |
| --- | --- | --- |
| **Operational administration** | Running the installation: module lifecycle and configuration, displays and devices, navigation, General, Branding, and System settings | Ordinary Core permissions, held through roles |
| **Access administration** | Managing roles, assignments, grants, and other administrators; granting module access (§4); inspecting access | The **administrative** permissions of ADR 0076, held through roles, protected peer-or-higher |
| **Emergency recovery authority** | Re-establishing administration when none is available | **Not a permission and not a role anyone holds.** It exists only as a time-limited result of the host-verified recovery procedure (§6). |

**None of the three includes protected content.** No administrative permission yields a module's
content permission, and nothing in this ADR grants, implies, or bypasses A5's protected tiers.
**This ADR adds no break-glass content access.** That is A5's question, with A5's safeguards.

### 2. New Core permissions and the administrator templates

New `restricted` Core permissions:

| Permission | Kind |
| --- | --- |
| `core.settings.general.manage`, `core.settings.branding.manage`, `core.settings.system.manage` | operational |
| `core.authorization.module-access.administer` | administrative (§4) |

ADR 0076's `core.authorization.*` permissions stay administrative, and **all** of
`core.authorization.*` is administrative.

Core ships two **role templates** (ADR 0076, §3). They are editable data, not built-in roles:

- **Administrator**: every operational and every administrative Core permission.
- **Operations administrator**: the operational permissions only. This role can run the
  installation, but cannot manage access or other administrators.

Neither template contains any module permission. A church may rename, edit, duplicate, or archive
either one. No code path refers to a role by name or by id. Code refers to permissions only.

**An *active administrator*** is computed, never stored as a flag on an Account. At the moment it is
evaluated, an Account counts if and only if:

1. **the Account exists and is active.** It is not deleted, and not deactivated once account status
   exists (ADR 0074);
2. **it holds both `core.authorization.roles.manage` and `core.authorization.roles.assign`
   unscoped**, through at least one source for each that is:
   - not revoked;
   - not expired at that moment;
   - not dormant (ADR 0076, §11);
   - **not recovery-sourced** (§6).

   A recovery that is still waiting for permanence never counts. Neither does the temporary
   authority it grants.

**Having authority is not the same as being reachable.** Core never infers that an administrator is
unavailable from inactivity: there is no "last signed in" or "has not answered" heuristic. An
administrator on holiday, without a phone, or who has forgotten their password is still an active
administrator. That is exactly the case contested recovery (§6) exists for: it notifies them and
lets any of them cancel.

**Edge cases:**

- An Account that holds the authority but has no usable sign-in method still counts. It holds
  authority it cannot currently use, so recovery is contested and simply waits out its period.
- An assignment that expires *after* a recovery began does not change that recovery's status (§6).
- Recovery refuses a target that is already an active administrator, since there is nothing to
  recover.

The safeguards in §6 and §7 use this one definition.

### 3. The platform-owner model is retired

- **The evaluator bypass is removed.** `restricted` is satisfied only by ADR 0076's sources.
  `AuthorizationPlatformOwnerPort` is deleted.
- **Settings → General, Branding, and System** are gated by their new permissions, exactly like
  Displays, Navigation, and Discover already are.
- **The owner commands are replaced** by initial-administrator enrollment (§5) and recovery (§6).
  `pnpm authorization:bootstrap-owner` and `pnpm identity:create-initial-owner` stay for one release
  as deprecated aliases that print the replacement and run it.
- **The owner tables become history.** No new rows are written, and nothing reads them for
  authorization. They are kept (§9), because dropping a table is a destructive migration and the rows
  are evidence.

### 4. Granting module access without holding it

ADR 0076 requires a delegator to hold what they grant. A newly installed module's permissions are
held by **nobody**, so under that rule alone nobody could ever grant them. Making administrators hold
every module's permissions would bring back the owner by another name.

So there is one bounded exception: **module-access delegation.**

- **Who.** A holder of `core.authorization.module-access.administer`, **unscoped**, from a source
  that is not recovery-sourced while a recovery is contested (§6).
- **What.** That holder may grant module permissions they do not themselves hold: putting them into
  roles, assigning those roles, and direct grants. This **includes granting them to themselves.**
- **Which permissions.** Only a module permission that is **explicitly classified as non-protected**
  under A5's classification **and** whose entire `implies` closure is too. The permission and
  everything it implies must be active and not dormant (ADR 0076, §11), with that classification
  approved.

**Excluded, always.** These follow ADR 0076 and A5 with no exception:

- Core permissions;
- administrative authority;
- safeguarding permissions;
- protected content;
- **unclassified permissions.** These include every permission of a module still on manifest 8 or 9,
  which cannot declare a classification.

A permission whose closure touches any of these is excluded as a whole.

**Never implicit.** Holding `module-access.administer` gives its holder **no** module permission. It
is authority to grant, not access:

- An administrator holds Signage only after someone deliberately granted it, possibly themselves.
- Module activation (roadmap §5.5) **offers** to grant the eligible permissions to the approving
  administrator, or to a role they choose. The offer is **not preselected**: a grant results only
  from a deliberate selection the administrator can see.

**Authorized, visible, audited.**

- Every use is checked server-side by the same administration service the API and every CLI path
  call.
- Every use is audited as `grant.module-access` or `role.assign.module-access`, with the actor.
- Explanations show it as "granted by an administrator under module-access authority". A self-grant
  is never hidden.

**Classification and dependency changes trigger review; they never silently broaden access.**

- A module upgrade or reinstall that changes a permission's classification or its `implies` is a
  declaration change under ADR 0076, §11.
- **A change that would make a permission newly eligible** is *pending review*. That covers an
  unclassified permission becoming classified non-protected, a protected one becoming non-protected,
  and a closure losing its last excluded member. Until an administrator accepts it, the permission
  stays ineligible.
- **A change that makes a permission ineligible** applies at once. That covers becoming protected,
  safeguarding, or unclassified, and its closure gaining an excluded member. In addition, every
  source previously created **under module-access delegation** for that permission is **suspended**,
  so it stops authorizing, and goes to review under the rules that now apply (A5's, for protected
  content). Sources created by ordinary ADR 0076 delegation are judged by those rules, unchanged.
- Additions to `implies` are already held for review by ADR 0076, §11. Here they must also keep the
  closure eligible.

**A one-administrator church can still configure a new module.**

- *Configuring* a module needs no module permission at all. Enabling it, setting its configuration
  values, placing it in navigation, and pairing displays are operational Core permissions, which the
  Administrator role already holds.
- *Using* a module's content needs its permissions. For any module that classifies them, the
  administrator grants them to themselves or others at activation or later, with one deliberate
  selection.
- **First-party modules must classify their permissions before the cutover** (§9). For Signage that
  is a small manifest-only release adopting manifest version 10, so a fresh installation can grant
  Signage access through this path.
- A third-party module that never classifies remains usable only through ADR 0076's ordinary rule:
  someone who already holds its permissions, which, after the cutover, may include former owners
  (§9). It is also shown as "unclassified: access cannot be granted by administrators" in Settings,
  so the limitation is visible rather than mysterious.

This keeps "administration is not content access" true without making a classified new module
unusable.

### 5. Initial administrator enrollment

**One host-side operation** makes the first administrator.

- `pnpm admin:enroll-initial -- --email <address> [--name <name>]` (the final name is set in
  implementation).
- It needs `DATABASE_URL` and a shell on the host: the same authority, and the same shape, as
  migrations and today's ADR 0035 command.
- It keeps ADR 0035's proven behaviour:
  - the password comes from a hidden prompt or standard input, never an argument or variable;
  - the identity is created through Better Auth's own sign-up path in a separate in-process instance;
  - the result is read back from the database, never trusted from the sign-up response;
  - an existing usable identity is **adopted** without touching its password, and a credential-less
    row is refused;
  - the address is marked verified under ADR 0038's exception;
  - it never migrates the database.

What changes is the result:

1. In one transaction, serialized by its advisory lock, it installs the **Administrator** template
   as a role if absent, and **assigns it unscoped and without expiry** to that Account (`source:
   enrollment`).
2. It records an **administrative establishment** entry (§8) and an audit entry.
3. It writes **no owner row and no flag on the Account.**

**Allowed only on an installation that has never been established.** That means no establishment
entry of any kind, which includes the backfilled entry for a migrated legacy owner (§9).

- The check runs under the lock, and a unique constraint permits only one *initial* entry, so
  concurrent runs leave exactly one administrator and one entry.
- On an established installation it refuses and names the recovery procedure (§6). It never
  silently becomes a second way to make administrators.

**For the Stage 2.5 installer**, enrollment is also a Core library function. The command gains
`--json`, emitting `created`, `adopted`, or `already-established` with stable exit codes. `pnpm
doctor` gains an `administration` check reporting:

- whether the installation is established;
- the number of active administrators;
- whether a recovery is in progress.

The installer never stores or logs the password.

**Browser enrollment, through a host-issued setup link.** This is listed for approval, and it is off
until Stage 2.5 implements it.

- On an **unestablished** installation only, a host command issues a one-time setup link. The token
  is 32 random bytes, stored only as a hash, valid for at most 60 minutes, single-use, and serialized
  with enrollment.
- Its holder can complete enrollment in the browser.
- Possessing the token proves control of the host, just as running the command does. That is why
  ADR 0035's "no setup route, no setup token" is superseded **only** to this extent.
- The route answers exactly like an unknown address whenever no valid token exists. A remote caller
  can neither use it nor learn whether an installation is established.
- Recovery never uses a link (§6).

### 6. Recovery: re-establishing administration from verified control of the host

Recovery exists because people leave, forget passwords, and die. An installation with no reachable
administrator must not be stuck, and must not need hand-written SQL.

**What it is, honestly.** Recovery is a **supported, audited, host-side procedure.** It is **not**
an authentication bypass and **not** a new trust boundary:

- Anyone with write access to the database can already change authorization rows directly, because
  modules share that role (`security.md`). Recovery gives operators a correct way to do that, with
  safeguards and a trail.
- **Recovery authenticates nobody.** It changes what an existing Account may do. The person still
  signs in with that Account's own credentials.

**Operator verification.** The command (`pnpm admin:recover`, final name in implementation)
requires:

1. **A shell on the host with `DATABASE_URL`.** It is never reachable over HTTP, and never through a
   setup link.
2. **The installation identifier**, typed back to confirm, as `--confirm-user-id` confirms in today's
   bootstrap. Core generates it once (a random UUID), and `pnpm doctor` shows it. This prevents
   running recovery against the wrong database.
3. **The target:** an existing **active** Account by email, confirmed by typing it again, **or** a
   new Account created exactly as enrollment creates one. Recovery never sets or resets an existing
   Account's password. Password reset uses the ordinary email flow.
4. **A reason** (required free text, stored in the audit record only).
5. **The installation's recovery code**, where one exists. The Stage 2.5 installer issues one at
   setup for the church to keep offline, and stores only its hash. It proves the operator holds the
   church's recovery kit, not merely a database credential found in a backup. Installations created
   before Stage 2.5 may add one with a host command. It is recommended, not required, so a church
   that lost its kit can still recover with host control alone.

**Contested or uncontested, decided once.** Inside the recovery transaction, holding its advisory
lock, Core evaluates whether **any active administrator other than the target exists** (§2).

- That answer is recorded on the establishment entry, and **it does not change afterwards.** An
  administrator whose assignment expires mid-way, or who is deactivated mid-way, does not turn a
  contested recovery into an uncontested one.
- Only a **new** recovery run re-evaluates it. A new run **replaces** the pending one: its own
  waiting period starts from the new run and is never shorter than what remained.
- No run, command, or API operation ever shortens or skips a waiting period.

**Uncontested recovery: no active administrator exists.** In one transaction, Core:

1. assigns the **Administrator** role to the target, **permanently and unscoped**, with
   `source: recovery-established`;
2. records the establishment entry as `effective`;
3. writes an audit entry carrying the operator's host-provided label, the reason, the installation
   identifier, the target, and the result of the recovery-code check.

There is nobody whose authority could be defeated, so there is no waiting period and no temporary
stage. The new authority applies only to **sessions created after the recovery ran**, so a session
stolen earlier cannot inherit it. Every later administrator sees the "recovery was performed" banner
until one of them acknowledges it, and the acknowledgement is audited.

**Contested recovery: at least one other active administrator exists**, but none can be reached.
The run produces two things:

- **Restricted temporary authority, immediately.** The Administrator template's permissions are
  assigned to the target with `source: recovery`, unscoped, **expiring after 24 hours**, not
  renewable, and usable only by sessions created after the run.
- **A pending permanent assignment**, which takes effect after a **72-hour waiting period** unless
  any active administrator cancels it.
  - Every active administrator is notified at the start, by email and a Settings banner. They are
    reminded again 24 hours before the assignment would take effect.
  - **Cancelling** ends the temporary authority and the pending assignment immediately. It is
    audited.
  - When the period ends uncancelled, the permanent assignment takes effect in one audited
    transaction. The temporary authority then has nothing left to restrict, and simply expires.

**What contested temporary authority cannot do.** The rule is enforced in Core's administration
service, which every API route and every CLI path calls. No path performs these operations without
going through it:

> **Recovery-sourced authority never satisfies ADR 0076's peer-or-higher requirement. It never
> counts as a delegable source of administrative permissions. It never counts toward "active
> administrator" (§2).**

Through the rules ADR 0076 already enforces, that one statement closes every route:

| Attempt | Why it is refused |
| --- | --- |
| Revoking, shortening, or otherwise weakening an administrator's assignment or grant | Needs peer-or-higher holdings. Recovery-sourced authority does not qualify. |
| Narrowing or archiving a role that yields administrative authority | The same peer-or-higher requirement |
| Deactivating or deleting the Account of anyone who holds administrative authority, or ending their sessions | Treated as weakening their authority, so the same requirement applies |
| Assigning any role that yields administrative authority, permanent or temporary, to anyone, itself included | Needs a delegable, non-recovery source of every administrative permission it yields |
| Expanding a role so that it yields administrative authority, or so that an existing assignment gains it | Needs unscoped, non-expiring, non-recovery holdings (ADR 0076, §6) |
| Direct grants of administrative permissions | Needs delegable sources, as for assigning |
| Cancelling, shortening, or accelerating the waiting period; approving its own elevation; acknowledging the recovery banner | Reserved to active administrators (§2), which a recovery-sourced holder is not. Its own pending assignment cannot be acted on by it at all. |
| Changing recovery policy (durations, the waiting period, the recovery code) | **Recovery policy is host configuration**, changed only by host commands. No HTTP operation exists for it. |
| Creating a new Account and making *it* an administrator, as an indirect route | The same assignment rule applies to any target Account |

**What contested temporary authority can do:**

- operational administration, such as fixing a display schedule, changing module configuration, or
  pairing a screen;
- ordinary access administration of **non-administrative** roles and grants, under ADR 0076's normal
  rules;
- module-access delegation (§4), within its own limits.

Everything it does is audited with its source. Whatever it cannot do waits for the permanent
assignment, or for an administrator to return.

**In both cases:**

- Recovery never includes a module permission, protected content, or A5 emergency access.
- It never changes another Account's access, and never revokes absent administrators: they may
  return.
- The audit records everything listed above, plus every action taken under recovery authority,
  tagged with that source.

**Safeguards against remote attackers**, stated precisely:

- there is no network path to recovery;
- setup links exist only before establishment;
- a session that predates recovery cannot carry recovery authority;
- permanence waits and is announced whenever other administrators exist;
- while it waits, temporary authority cannot weaken an administrator, make anyone an administrator,
  or touch the waiting period;
- the authority is time-limited and visible;
- nothing about it is undocumented.

What recovery cannot defend against is an attacker who already controls the host or the database.
Such an attacker can do anything recovery does, and more. The security model says so.

### 7. Succession and the last administrator

There is nothing to *transfer* except role assignments, so succession is ordinary ADR 0076
operations:

| Situation | What happens |
| --- | --- |
| An administrator hands over | They assign Administrator to the successor (they hold it unscoped and permanently, so ADR 0076 allows it), then remove their own, or the successor removes it under the peer rule. |
| An administrator leaves the church | Any active administrator revokes their role (peer-or-higher), or deactivates their Account. Their content and everyone else's are untouched. |
| The original administrator's Account is deleted | Their sessions, preferences, and assignments go with it (ADR 0074). The establishment entry keeps their identifier as history. Nothing else changes, because being first was never authority. |
| Several administrators exist, none reachable | **Contested** recovery (§6): restricted temporary authority now, permanent after the announced waiting period, which any of them can cancel. |
| The final administrator is deactivated or deleted, or their assignment expires | Allowed after the warning below. Afterwards the installation has **no active administrator**: `pnpm doctor` reports it with the recovery command, and recovery establishes the next one. |

**The last-administrator warning** is enforced by the server, not just shown by the browser. Any
change that would leave **zero** active administrators needs an explicit acknowledgement field in
the request (`acknowledgeNoActiveAdministrator`). Without it, the API refuses with a stable code.
That covers revoking, shortening an expiry, editing or archiving a role, and deactivating or deleting
an Account.

The interface shows what the acknowledgement means, in the in-product confirmation of ADR 0059:
"No one will be able to manage this installation's access. Restoring it will require someone with
access to the server Ekklesia runs on." It also warns ahead of time when the only administrators'
assignments are due to expire.

**The change is not blocked.** A church may deliberately hand administration to its hosting
operator, and the installation remains recoverable. Core never assigns administration to someone
else to prevent it.

### 8. How administrative authority was established

A Core table of **administrative establishment** entries is the durable answer to "how did anyone
become an administrator here?". It replaces the meaning of `ekklesia_core_platform_owner_bootstrap`.
Each entry holds:

- its **kind**: `legacy-owner` (migrated, §9), `initial-enrollment`, or `recovery`;
- its **method**: command, or setup link;
- the target Account's identifier, a retained snapshot with no foreign key (ADR 0019);
- the reason, for recovery;
- its timestamps, its expiry and waiting period for recovery, and its outcome (`active`, `expired`,
  `cancelled`, or `effective`).

There is **at most one** `legacy-owner` or `initial-enrollment` entry, enforced by the database.
Entries are never deleted. This table, not the existence of any Account or row, is what makes an
installation *established*.

### 9. Migrating from the platform-owner model

**Preconditions.** The migration is part of one *cutover* release. That release requires:

- ADR 0076's roles, evaluator, and **permission records** to be implemented, and to have run at least
  once, so that every registered permission, including every module's, has a record;
- A5's **protection-tier** field to exist in permission declarations and records, so that protected
  permissions can be excluded. If A5's tiers are not yet implemented, the cutover waits.
- **First-party modules to classify their permissions** (manifest version 10). Otherwise a fresh
  installation could not grant their access through module-access delegation (§4). For Signage this
  is a manifest-only release, and the cutover's release notes name the minimum Signage version.

**The conversion.** A forward-only Core migration, applied by the operator with `pnpm
migrations:apply`, never automatically:

1. Installs the **Administrator** template as a role, if absent.
2. For each **active** platform-owner row:
   - assigns Administrator unscoped and without expiry (`source: migration`);
   - assigns a role named **"Module access carried over from platform ownership"**. That role is
     created once, from the permission records, and contains every **active, restricted, module**
     permission **that is not protected**. This is exactly the module access that owner already
     exercised through the bypass, minus anything protected.

   Each assignment gets an audit entry.
3. Revoked owner rows get nothing, because they had nothing.
4. Writes one `legacy-owner` establishment entry, from the bootstrap singleton if it exists, keeping
   its `consumed_for_user_id`. An installation that never bootstrapped gets none, and so stays
   enrollable.
5. **Fails closed.** If permission records are missing, the migration aborts with a sanitized
   message and changes nothing.

The carried-over role is ordinary data: visible, editable, revocable. Administrators are shown it
once, after the cutover, with what it contains.

**Carrying over is not delegation.** The carried-over role preserves module access an owner
**already exercised**. It is not a new grant under module-access delegation (§4), so §4's eligibility
rules do not decide what it contains:

- Permissions A5 treats as protected are excluded.
- So are unclassified permissions, **if A5 decides they are to be treated as protected.**
- Any unclassified permission that *is* carried over is flagged as such in the summary shown to
  administrators after the cutover.

Classification changes later suspend or review these entries exactly as §4 describes.

**What each existing thing becomes:**

| Existing | After the cutover |
| --- | --- |
| An active owner | An Administrator, plus the carried-over module access. **Their effective access is unchanged except for protected content, which they lose.** |
| A revoked owner | Nothing (unchanged) |
| Explicit grants (including Signage grants to non-owners) | Unchanged |
| Signage | Owners keep it through the carried-over role, other holders keep their grants, and displays keep device permissions (ADR 0036). Signage's code is unchanged. It needs only the manifest-only release that classifies its permissions, before the cutover. |
| Settings General, Branding, System | Visible to holders of their new permissions, which Administrator includes |
| Sessions and Accounts | Unchanged. Nobody is signed out, because authorization is evaluated per request and nothing about authentication changes. |
| Devices | Unchanged |
| Owner and bootstrap tables | Kept, read by nothing for authorization, written by nothing |

**Ordering within the cutover release:**

1. The operator applies the migration. The old code ignores the new rows, and the owner rows are left
   untouched, so the old code keeps working if the release is rolled back.
2. The new code starts. It reads roles only.
3. The new code refuses to start against a database whose migration has not been applied, through the
   existing migration-state check.

**Rollback** to the previous release is supported **only before anyone has been made an
administrator by the new code**. The previous code still honours the untouched owner rows, but knows
nothing of roles. Fresh installations created on the cutover release cannot roll back below it. The
release notes say so.

**Supersession.** These ADRs are superseded in part:

| ADR | What is superseded | What stays |
| --- | --- | --- |
| 0013 | the owner table and bypass, and owner bootstrap | the registry, the evaluator's fail-closed rules, the grant model |
| 0019 | the bootstrap singleton as the record of establishment; "no recovery" | audit retention, grant equivalence, pagination |
| 0035 | the initial *owner*, and "no setup route or token" | the command shape, adoption, password handling, never migrating |
| 0038 | the exception's wording | the exception itself, now for initial enrollment and recovery-created Accounts |
| 0061 | owner-only Settings sections | the Settings hierarchy |

ADR 0076 is **amended** by §2–§4. ADRs 0011, 0026, 0036, 0044, and 0047 only mention the owner in
passing. They get cross-reference notes when the cutover lands, and the deploy README, the smoke
test, and the module CI harness switch to enrollment in the same release.

## Scenarios

**A one-person church.** Dana installs Ekklesia.

- Dana runs `admin:enroll-initial` on the server (or, after Stage 2.5, follows the installer's setup
  link) and becomes the Initial Administrator: an ordinary Account holding the Administrator role.
- Activating Signage offers Dana Signage's permissions, which Dana accepts.
- Months later Dana adds Kim, the secretary, as a second Administrator, and Kim's access is ordinary
  and revocable.
- Had Dana left first, without adding anyone, the installation would have had no active
  administrator, and `pnpm doctor` would say so. The church's IT helper runs `admin:recover` for
  Kim's existing Account, typing back the installation identifier and the reason, and entering the
  recovery code from the installer's printout.
  - No other administrator exists, so Kim's permanent Administrator role takes effect at once.
  - Kim signs in fresh and sees the recovery banner.
  - Dana's content, and every other account, is untouched.

**A one-person church deleting its only administrator.** Dana tries to delete Dana's own Account.

- The server refuses without the acknowledgement. The confirmation explains that restoring
  administration will need server access.
- Dana confirms, and the installation has no active administrator until recovery.

**A church with three administrators.** Lee, Pat, and Sam are Administrators. Jo is an
**Operations administrator**: Jo runs displays and modules, but cannot change anyone's access.

- *Pat leaves.* Lee revokes Pat's role. Pat's Signage role is a separate assignment, and Lee revokes
  it too. Nothing Pat created is removed.
- *Lee's Account is deleted.* Pat's and Sam's authority is unaffected. The `legacy-owner` or
  `initial-enrollment` entry still names Lee's identifier as history.
- *Everyone is away on a mission trip, and a display schedule must change today.* The operator
  recovers administration for Jo's Account.
  - Sam and Pat are still active administrators: they are away, not without authority. So the
    recovery is **contested**.
  - Jo gains restricted temporary authority at once, for 24 hours, and fixes the display schedule.
  - Jo tries to revoke Pat's Administrator role, to give a colleague Administrator, and to make Jo's
    own pending assignment permanent now. **All three are refused** by the server, whether through the
    Dashboard, the API, or a command.
  - Jo's permanent assignment waits 72 hours. Sam and Pat are emailed, and see the banner.
  - Sam cancels from the trip. Jo's temporary authority ends immediately, and everything Jo did under
    it is in the audit.
  - *Had Sam's and Pat's assignments both expired before the recovery ran*, there would have been no
    active administrator. The recovery would have been **uncontested**, and Jo would have become a
    permanent Administrator at once, with the trail and banner.
- *Jo is given Administrator by Sam with an expiry "through Sunday", while Sam's own role is
  permanent.* ADR 0076 allows this. The warning appears only if every active administrator's access
  is due to expire.

**An existing installation upgrading.** Chris is the platform owner, and Alex has explicit Signage
grants.

- After the cutover, Chris holds Administrator plus "Module access carried over from platform
  ownership" (Signage's six permissions), so Chris sees and does exactly what Chris did before.
- Alex is unchanged. Displays keep showing their timelines, nobody is signed out, and the Settings
  sections Chris saw are still there.
- An installation with a module classified protected by A5 would see that module's protected
  permissions **excluded** from Chris's carried-over role.

## Alternatives

- **Keep a platform owner, but make it transferable.** Rejected. It is still one structurally
  privileged Account, with a special code path and a single point of failure. Roles already give
  transfer and several administrators.
- **Make administrators hold every module permission** (an Administrator role that grows with every
  installed module). Rejected. It recreates the owner's content access by another name, and it is
  exactly what "administration is not content access" rules out. Bounded module-access authority
  (§4) gives administrators the ability without the access.
- **Block removing the last administrator.** Rejected by direction. A deliberate hand-over to an
  operator is legitimate, and the installation stays recoverable. A server-enforced acknowledgement
  stops accidents without forbidding the choice.
- **Recovery through the browser** (a "forgot administrator" email, or a link reachable over the
  network). Rejected. It puts the most powerful operation on the network, where remote attackers
  are. Host control is the proof, and only enrollment of a never-established installation gets a
  host-issued link.
- **Permanent recovery immediately, even when administrators exist.** Rejected. A quiet takeover of
  administration in a church whose administrators are merely unavailable would be undetectable until
  too late. Announced waiting, with cancellation by any existing administrator, costs three days of
  permanence, not of urgent work.
- **A permanent hidden recovery account or a hard-coded privileged identifier.** Rejected by
  direction. It is precisely the structural privilege being removed.
- **Dropping the owner tables in the cutover.** Rejected. It is destructive (an approval-required
  migration under ADR 0008), it removes rollback, and it erases evidence. They can be removed in a
  later release with its own approval.
- **Converting owners in application code at startup.** Rejected. Migrations are explicit, operator
  actions (`CLAUDE.md`). The conversion is a migration, and it fails closed if its inputs are absent.

## Consequences

- No Account is special. The Initial Administrator is distinguished only by an establishment entry
  in history.
- Administration is transferable, delegable, revocable, and can be held by several people at once,
  all through ADR 0076.
- Recovery is a documented, host-side, audited procedure: no hidden account, no bypass, and no
  network path.
- Administrators no longer hold module content implicitly. They grant **classified**,
  non-protected module access deliberately and visibly. Protected, safeguarding, and unclassified
  permissions are outside that authority, and protected content is A5's.
- A contested recovery cannot defeat its own waiting period. Recovery-sourced authority never counts
  as peer-or-higher, as delegable administrative authority, or as an active administrator.
- The cutover depends on ADR 0076's implementation, on A5's tier field, and on first-party modules
  classifying their permissions (Signage: a manifest-only release). It is one release, with an
  explicit migration and a bounded rollback window.
- New operational surfaces: the installation identifier, the optional recovery code, the `pnpm
  doctor` administration check, recovery notifications, and the banner. The Stage 2.5 installer
  consumes the enrollment, setup-link, and recovery-code contracts.

## Implementation sequence (each its own pull request, none started)

Every step needs ADR 0076's slices 1–4 first.

1. **Permissions and templates.**
   - Adds the settings and module-access permissions, and the Administrator and Operations
     administrator templates.
   - Behaviour is unchanged: the owner bypass still satisfies everything.
   - *Tests:* registry contents; the templates contain only Core permissions; the administrative
     classification.
2. **Settings gating by permission.**
   - `dashboard-settings-routes` uses the new permissions. The owner still sees every section through
     the bypass.
   - *Tests:* visibility for each permission, with and without the bypass; no `platform-owner` literal
     remains.
3. **Module-access authority (§4)**, with module activation offering it.
   - *Tests:*
     - a holder grants classified non-protected module permissions they do not hold, including to
       themselves, with each use audited and explained;
     - refused for Core, administrative, safeguarding, protected, and **unclassified** permissions,
       and for any permission whose `implies` closure contains one of them;
     - scoped holders, and recovery-sourced holders during a contested recovery, are refused;
     - holding `module-access.administer` alone yields no module permission;
     - the activation offer is not preselected;
     - classification changes: a newly eligible permission stays ineligible until accepted, and a
       newly ineligible one suspends the sources created through module-access delegation, but not
       those created by ordinary ADR 0076 delegation.
4. **The cutover release.**
   - The migration (§9), removal of the evaluator bypass and the owner port, enrollment replacing the
     owner commands (with aliases), the establishment table, the `pnpm doctor` administration check,
     and the switch of the deploy smoke test, the module CI harness, and the deploy README to
     enrollment.
   - *Tests (real PostgreSQL):*
     - migration fixtures: a fresh database; one owner; several owners; a revoked owner; an owner
       with explicit grants; with and without Signage permissions recorded; a permission marked
       protected; missing permission records, which must abort and change nothing;
     - former owners' effective access equals pre-cutover access minus protected permissions,
       compared permission by permission;
     - non-owners' access is unchanged;
     - the old code still runs against a migrated database (rollback);
     - enrollment: concurrent runs leave one administrator and one entry; refused when established;
       adoption; `--json` output;
     - no code path reads the owner tables for authorization (a structural test);
     - the deploy smoke test passes end to end with the enrolled administrator granting themselves
       the test module.
5. **Recovery (§6).**
   - The command, installation identifier, recovery code, temporary authority, fresh-session rule,
     pending permanence with its waiting period, cancellation, notifications, banner, and audit.
   - *Tests:*
     - the active-administrator definition (§2): deactivated and deleted Accounts, expired, revoked,
       dormant, scoped, and recovery-sourced sources do not count; an unreachable administrator and a
       credential-less one do;
     - uncontested recovery is permanent immediately, with no temporary stage;
     - contested recovery: the decision is fixed when it starts; waiting; cancellation by any active
       administrator ends the temporary authority; expiry; a re-run never shortens the wait;
     - **every refusal in the §6 table**, through the HTTP API **and** every CLI path, including the
       indirect ones: creating a new Account and assigning it, expanding a role, and deactivating an
       administrator's Account;
     - a pre-recovery session cannot use recovery authority;
     - recovery never grants module or protected permissions;
     - a wrong installation identifier or recovery code is refused;
     - no HTTP route exists (structural);
     - sanitized output.
6. **Last-administrator safeguards (§7).**
   - The acknowledgement field on every path that can remove the last administrator, the expiry
     warnings, and the UI confirmation.
   - *Tests:* each path, via revoke, expiry change, role edit and archive, Account deactivation, and
     deletion, is refused without the acknowledgement and allowed with it, and `pnpm doctor` reports
     the result.
7. **Browser enrollment link (§5)**, with Stage 2.5 and only if approved.
   - *Tests:*
     - the token is hashed, single-use, and expires;
     - it is refused once the installation is established;
     - the route is indistinguishable from an unknown address without a valid token;
     - rate limiting;
     - concurrent use with command enrollment leaves one administrator.
