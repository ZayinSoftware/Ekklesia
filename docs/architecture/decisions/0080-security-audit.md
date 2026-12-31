# 0080: One security audit: append-only, sealed into a verifiable chain, and honest about its limits

- Status: Accepted
- Amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built: §3, new actions for governance. §9, entries about contact
  details stay redacted for whoever reads the audit.
- Amended by [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) (2026-12-28), once it is built:
  §2, §4, §6, §8 and §9: entries about people, counts in place of what a link loses when its entry ends,
  periods that never reach back, and people who read the entries about themselves.
- Amended by [0152](0152-the-platform-is-updated-from-the-dashboard.md) (2026-12-28), once it is
  built, §6: the old version's audit worker makes its last checkpoint before the update's trial begins.
  From then until the update is decided, no audit worker seals, signs or writes a checkpoint.
- Amended by [0157](0157-a-person-asks-once-and-every-module-answers.md) §12 (2026-12-31), once it is built: §2, a record says its period and by which
  class it is read, and has a random value; §9, whether an entry about people is shown in full, and what is left
  of a redacted one, goes by what its task may open; §8, what happened stays
  for good, in a list that is sealed when its month closes, and the names end with the entry when its period is over, and no church sets a period.
- §9 amended by [0169](0169-young-people-serve-by-name.md) and [0171](0171-links-in-emails-without-an-account.md)
  (2026-12-30), once they are built: entries that name people on a roster are redacted too, for everybody, and where
  a link to a roster or to somebody's choices was used, a redacted reader doesn't see whose link it was.
- Cross-reference (2026-12-28): [0153](0153-a-database-user-for-each-module.md) §8 adds actions to §3, for what a
  module may ask others, how much it asked, and what the database refused it.
- Cross-reference (2026-11-30): [0101](0101-password-security-policy.md) (**Accepted**, #271) adds
  two `authentication` actions to §3, `auth.password.refused` and `auth.password.check.degraded`,
  under §5's flood bounds. This ADR's text is unchanged, and 0101 is implemented (task 24a,
  complete 2026-11-30).
- Cross-reference (2026-11-30): [0102](0102-stage-2-5a-installation-and-operational-setup.md) (**Accepted**, #303) amends three things:
  - **§3** gains `settings.identity.update` and `settings.mail.update`;
  - **§6:** an acknowledged restore gap downgrades only an expected truncation. A rewrite, a
    disagreement, an invalid signature or an integrity failure stays a failure, acknowledged or not,
    while the worker still resumes after any acknowledgement (0102 §15, slice S8a, implemented by
    PR #329, merged as `08ce9f2`);
  - **A8 (#149):** it decides the part of the signing key's compromise response that 0102's slice
    S12 builds, an attended marker of suspected exposure from a time applied on independently
    retained evidence. The rest of A8 stays open.

  It also moves the off-host destination for checkpoint copies into Stage 2.5a. This ADR's text is
  unchanged. Of those amendments, §6's is implemented (slice S8a); the others are not.
- Cross-reference (2026-12-11): [0117](0117-owner-password-reset-at-the-terminal.md) (**Accepted**)
  amends §3 and §5 for the host operator's terminal reset of a platform owner's password: one new
  action, `account.password.operator-reset`, and `auth.password.reset.request` and
  `auth.password.changed`, which that Core path now also writes, attributed to the operator. This
  ADR's text is unchanged.
- §5's capture of an active permission's update amended by: [0093](0093-permission-review.md) §6
  (migration 0022), which describes the host operator's exact acceptance of a pending declaration as
  `permission.declaration.accept`; every other such change stays unattributed.
- §5's boundary records refined by: [0095](0095-scope-directory-and-scoped-delegation.md) §5: a
  refusal at a management, inspector, or keep-dormant gate records no `targetId` for the id the
  caller named, which the gate has not established.
- §5 and §6 amended by: [0096](0096-relationship-grants-in-the-module-transaction.md) §6 (migration 0023): a relationship grant's row is described only by its
  owning module's own `grant.relationship.*` records, an operator's `grant.revoke` still describing
  a purge; a registration that approves the relationship-grant flag is never described; the
  verifier accepts `grant.relationship.create` as a relationship grant's creation.
- Cross-reference (2026-11-26; accepted 2026-11-27):
  [0099](0099-account-identifiers-in-the-security-audit.md) (Accepted, #267; implemented by PR #290, merged as `c3ded5d`)
  gives the writer's Account identifier fields the Account identifier contract's own rule, keeping
  today's rule for every other identifier field.
- Cross-reference (2026-12-30): [0167](0167-changes-reach-the-backup-within-seconds.md) §13 adds actions to §3, for a
  continuous copy that broke, a new one, what was removed from it, a restore from it, and a backup somebody asked for.
- Date: 2026-11-10
- Tracking: issue #148 (Stage 2, decision A7)
- Builds on:
  - [0019](0019-durable-authorization-history-and-grant-management.md): retained identifiers, and no
    update or delete path for audit rows
  - [0074](0074-account-and-person-boundary.md) and
    [0075](0075-account-contracts-for-modules.md): the Account boundary, the platform event log, its
    single append function and snapshot reader, and the deletion transaction
  - [0076](0076-roles-grants-and-effective-authorization.md) §9,
    [0077](0077-administrative-authority-without-a-permanent-owner.md),
    [0078](0078-protected-content-and-emergency-access.md) §9, and
    [0079](0079-invitations-and-email-first-registration.md) §7: the events each requires, and the
    decisions each left to A7
  - [0017](0017-public-request-perimeter-hardening.md): the trusted client address
  - [0036](0036-managed-device-identity-and-pairing.md): devices as principals
  - [0050](0050-module-database-abi-v1.md): the module database ABI
- Amends:
  - [0019](0019-durable-authorization-history-and-grant-management.md): the authorization audit
    table stops receiving writes. Its history moves into this store, and "append-only is an
    application convention" becomes the layered enforcement of §6.
  - [0075](0075-account-contracts-for-modules.md): every "security-audit record (decision A7)" it
    names is written as §5 specifies. Its snapshot reader gains a second, Core-internal reader:
    the audit sealer (§7).
- Leaves to later decisions:
  - **A8 (#149):** the signing key's lifecycle (rotation, escrow, compromise response), the
    pseudonymization key, encrypting justifications and exports, retention and legal hold for
    records, anchors, and exports, and any retention longer than the defaults here (§6, §8);
  - **Stage 2.5:** generating the signing key and recording its fingerprint in the recovery kit, an
    off-host destination for checkpoint copies, backup and restore procedures that keep anchors apart
    from database dumps and verify before reopening, and separate database owner and runtime roles
    (§6);
  - multi-factor authentication, and security emails sent to a person about their own Account;
  - a read API for modules, and forwarding to an external log system.
- Implementation: **slices 1, 2, 3, and 7 implemented** (Stage 2 plan tasks 8, 9, 12, and 13); the others not started. The slices are at the end.

> **Update — see [ADR 0081](0081-encryption-keys-deletion-and-retention.md).** Justifications and
> protected metadata are encrypted under a domain key and rotated by re-wrapping only, so the
> chain is unchanged. It also sets retention for `protected` records and the lifecycles of the
> signing and pseudonymization keys.

> **Update — manifest version 10's contract.** §11's action declarations (`audit.actions`) are
> defined in `@ekklesia/contracts` (Stage 2 implementation plan, task 4). Recording arrives with
> task 46, and Core does not load version 10 until task 5.

> **Update — Core reads manifest version 10.** Discovery loads a module's `audit.actions` (Stage 2
> implementation plan, task 5), and refuses a protected level on one, as on a permission (ADR 0078).
> Nothing is recorded until task 46.

> **Update — the shared snapshot reader.** §7's "one reader implementation" exists in
> `core/src/events/` (Stage 2 implementation plan, task 7), with a lock namespace of its own for the
> sealer. The sealer (task 8) uses it; it does not implement its own.

> **Update — slice 1 is implemented (Stage 2 implementation plan, task 8).** The store, the append
> function with restore check A, the refusal triggers set `ENABLE ALWAYS`, the writer with per-action
> schemas, the sealer on the shared reader, the links, `pnpm audit:verify`, the import of the
> authorization audit, and Doctor's four checks exist (`docs/development/security-audit.md`). No
> justification is stored until ADR 0081 can seal one (task 52). Until checkpoints and anchors exist
> (task 12), verification reports *problem found* or *completeness cannot be established*, never
> *verified*, and a restore onto another cluster stops the sealer until task 12's re-baseline.

> **Update — see [ADR 0083](0083-two-phase-key-destruction-and-rules-before-activation.md).** Before
> encryption is activated, a failed sign-in for an address with no Account is recorded without any
> form of the address (reason class, client network, client kind only); the keyed hash of §4 and §5
> applies from activation on. Records are never retrofitted.

> **Update — slice 2 is implemented (Stage 2 implementation plan, task 9).** Request ids and
> `X-Request-Id`, the capture triggers of §5's coverage table on the identity, grant, and owner
> tables, attribution, boundary records with flood bounds, and the lost-record count exist
> (`docs/development/security-audit.md`). The capture triggers on device and module tables arrive
> with slice 7 (task 13). Failed sign-ins for unknown addresses follow ADR 0083 until activation.

> **Update (2026-11-12) — layer 2's check compares with the release (#189).** §6's check of "every
> expected trigger … and each audit function's definition" now compares with constants shipped in
> the Core release, held equal to the migrations by tests, and treats the hashes recorded in the
> database as data to check, never as the reference. It covers each trigger's full definition and
> the identity of the function it runs, each function's digest and properties and what its name
> resolves to, and it also fails on any other trigger, rule, or row security on the audit's and the
> captured tables, and on a persistent default for the writer's transaction-local flags. Doctor,
> `pnpm audit:verify`, and the sealer share it (`docs/development/security-audit.md`). §6's limits
> stand: a change is noticed only while it remains, nothing it let through is reconstructed, and a
> superuser can subvert it (layer 3, Stage 2.5; #196).

> **Update — the sealer in its own process and role (ADR 0084 P4).** §6's "one Core worker in the API
> process" is now the audit worker, which seals and signs as the sealer role; the API seals only in
> single-role mode. Layer 3 holds in full on a converted installation: the runtime role can modify no
> audit table, directly or through a definer, and `audit.privileges` (§10) passes there. Forged
> appends through the append function remain possible, as §11 states.

> **Update — layer 3's strict form, before the sealer's own role (ADR 0084 P2, migration 0016).**
> The runtime role appends only through the definer append function, holds no `INSERT` on records
> and no `UPDATE` of the restore marker, and the layer 2 check also compares each audit function's
> owner, security mode, and `EXECUTE` grants with the release. Until ADR 0084's P4, the runtime role
> still inserts links and updates the sealer's progress, and `audit.privileges` warns.

> **Update — slice 3 is implemented (Stage 2 implementation plan, task 12).** Ed25519 checkpoints,
> the host's checkpoint file and other anchors, the verifiable export and a standalone verifier,
> `pnpm audit:verify --anchors`, the sealer's re-baseline after a restore onto another cluster, restore
> detection from a surviving anchor, gap acknowledgement, and Doctor's `audit.checkpoints`,
> `audit.anchors`, and `audit.privileges` exist (`docs/development/security-audit.md`). Per
> [ADR 0084](0084-database-roles-migration-authority-and-module-trust.md) §6 (#197), checkpoints are
> signed by a separate audit worker, the only process the key is mounted into, not "in the API
> process"; the sealer stays in the API until ADR 0084's P4. An automatic checkpoint writes no
> `audit.checkpoint` record (a record per checkpoint would always leave a new link to checkpoint). A
> gap acknowledgement's reason is a code until justifications can be sealed (task 52). Signing-key
> rotation, escrow, and compromise response remain A8's.

> **Update — slice 7 is implemented (Stage 2 implementation plan, task 13), with
> [ADR 0086](0086-device-and-module-audit-coverage.md).** Device, module-lifecycle,
> configuration (key names only), startup-inventory, and migration records exist, and migration
> `core:0017_device_module_audit` puts the device and module tables under §5's unattributed-change
> triggers (`docs/development/security-audit.md`). ADR 0086 adds `device.pairing.purge`,
> `module.unblocked`, and `audit.consistency.baseline` to §3; the module inventory the startup
> records compare with; and the baseline that keeps §6's consistency check from reporting state
> older than its records. A
> configuration change and a migration run each write one record per key or migration, because §2's
> metadata holds scalars only. `migrations.apply` is written for an operator's run
> (`pnpm migrations:apply`). ADR 0075's operator-action records were task 11's.

> **Update — see [ADR 0087](0087-role-and-permission-record-storage.md).** The `role.*`
> and startup `permission.*` records of §3's `authorization` row are defined, with two added actions,
> `permission.declaration.narrowed` and `permission.pending.refreshed`. §5's list gains the
> permission-record table beside the role tables it already names, and on these four tables a record
> covers only the exact change it names (the permission and the kind of change too). §6's consistency
> check counts roles, assignments, and permission records with no creation record (task 14).

> **Update — see [ADR 0088](0088-account-status-and-account-information.md).** The
> account-status table joins §5's coverage with exact attribution, and §3's `account.deactivated`,
> `account.reactivated`, and `account.sessions.end` are written by the operator's command (task 15).

> **Update — see [ADR 0089](0089-permission-record-operator-recovery.md).** §3's
> `permission.reactivate` is written by the host operator's recovery command, with its metadata
> defined there, and on the permission-record table §5 describes a return to `active` by it only in a
> session logged in as the table's owner (task 15a, migration 0020).

## Context

**What exists** (`main` at `cfd2edc`):

- **One audit table.** `ekklesia_core_authorization_audit` records four actions: `grant.create`,
  `grant.revoke`, `platform_owner.grant`, and `platform_owner.revoke`. Each row is written in the same
  transaction as its change.
  - Its subject is a retained identifier with no foreign key, so it survives Account deletion
    (ADR 0019).
  - Append-only is a property of the code: the store has no update or delete path. Nothing in
    PostgreSQL enforces it.
- **The API process shares one PostgreSQL role with every module**, and a module can run any SQL
  (`security.md`). Anything the API can write, an installed module can write.
- **Better Auth writes its own tables in autocommit statements**, outside any Core transaction
  (ADR 0075 §5). Its hooks run after those writes commit.
- **Devices** keep `created_by_user_id` and `revoked_by_user_id` as foreign keys with
  `ON DELETE SET NULL`. Deleting an Account therefore erases who paired or revoked a screen. That is
  correct for a live reference (ADR 0074), and it is also the only record that exists.
- **Module enablement and configuration** keep only their current state (`updated_at`), with no
  record of who changed them or what changed.
- **Logs** are plain `console` lines, sanitized by convention (ADR 0038, `runtime.ts`). There is no
  request identifier, and nothing ties a log line to a stored record.
- **ADR 0075's event log is designed and not built.** It provides an append function and a reader
  that sees committed rows exactly once, using PostgreSQL snapshots. Its retention is 90 days, and
  modules read it. It excludes security events by design (§4): *"those are security events, and they
  belong to the security audit."*

**What is audited today, and what is not:**

| Area | Audited today | Not audited |
| --- | --- | --- |
| Authentication | — | Successful and failed sign-in, sign-out, session revocation, reset requests and completions, email verification, refused tokens |
| Account lifecycle | — | Creation, email change, deletion (the deletion flow does not exist yet) |
| Initial administrator | `platform_owner.grant` from the bootstrap command | Who ran it, from where, or why. Setup links and recovery (ADR 0077) are not built. |
| Roles and grants | `grant.create`, `grant.revoke` | Expiry changes, failed attempts, inspection of another Account's access. Roles, assignments, and the registry (ADR 0076) are not built. |
| Invitations and registration | — | Not built (ADR 0079) |
| Protected content and emergency access | — | Not built (ADR 0078) |
| Devices | Who paired and who revoked, as nullable columns, **erased on Account deletion** | Pairing requests, refused credentials, permission changes |
| Modules | — | Enablement, configuration, modules appearing or disappearing at startup, migrations applied |
| Direct database changes | — | Any change made outside Core's code, by an operator or a module |

**What accepted ADRs already require of A7:**

| ADR | Requirement |
| --- | --- |
| 0019 | Identifiers survive Account deletion. No name or email is copied. |
| 0075 | Deletion commits its audit record with the deletion. Operator actions on the event log (re-baseline, converting a parked stream, skipping an event) are audited. |
| 0076 §9 | Role, assignment, grant, relationship-grant, registry, review, and `access.inspect` events, with identifiers and an optional reason. A7 decides the store, retention, and readers. |
| 0077 | Setup, establishment, recovery (with operator label, reason, installation id, and recovery-code result), cancellation, banner acknowledgement, and every action taken under recovery authority, tagged with that source. |
| 0078 §9 | Request, emergency, appointment, classification, custodianship-gap, delivery-refusal, and use events. Storage is **tamper-evident**, at least for emergency, appointment, and safeguarding events. Request grants, emergency grants, and appointments **fail** if the record cannot be written, and so does safeguarding or elevated use. Ordinary access never depends on the audit. |
| 0079 §7 | Invitation and registration events. Addresses appear only as a **keyed hash**, and never with a credential, link, or body. Audit retention is A7's decision. |

**Tensions found:**

1. **ADR 0019** says append-only is only a convention. ADR 0078 needs tamper evidence. A convention
   is not evidence. §6 resolves this.
2. **ADR 0075** forbids publishing security events to modules, yet its deletion transaction needs an
   audit record. A7 must be a separate store that shares ADR 0075's mechanics without delivering
   anything to modules (§7).
3. **Better Auth's own writes cannot join a Core transaction** (outside ADR 0079's enrollment path).
   An audit record written by Core's code after such a write is lost if the process dies in between.
   §5 captures these writes at the table, as ADR 0075 does for Account events.
4. **The shared role** means any guarantee that a module "cannot forge" a record holds only for
   modules that use the API. §11 states what is enforced and what is only detected.
5. **Device accountability is erased today** when an Account is deleted (above). The audit becomes
   the durable record. The columns stay as live references under ADR 0074.

## Decision

### 1. One Core-owned store, with four ways in

Core owns one **security audit**: `ekklesia_core_security_audit` and the tables beside it (§6). It
records security-relevant actions taken by people, devices, operators, the system, and modules. It
is the only audit store. The authorization audit table stops receiving writes (§12).

A record enters by exactly one of four paths. Each path exists because the others cannot cover its
case:

| Path | When | Atomicity | If the record cannot be written |
| --- | --- | --- | --- |
| **Service record** | Core's own code changes something: a grant, an invitation, a recovery, a device, a module, a deletion | In the **same transaction** as the change | The change fails |
| **Decision record** | Core allows a use that ADR 0078 requires to be recorded: safeguarding, request-sourced, or emergency-sourced | In its own transaction, committed **before** access is allowed | Access is denied (fail closed) |
| **Table record** | A row in one of §5's listed tables changes, by one of its listed operations, **without** a service record in the same transaction: Better Auth's own writes, and out-of-band SQL | Written by a database trigger, in the same transaction as the write. **Only committed changes leave one.** | The write fails |
| **Boundary record** | Something happened with no committed change: a failed sign-in, a refused token, a rate-limit refusal, a refused protected decision, a refused or failed Core operation | In its own transaction, after the outcome is decided. **Best effort.** | The outcome stands, and the loss is counted (§5) |

**`succeeded` and `refused` records come from different paths, and carry different guarantees.**

- A record of something that **happened** (`succeeded`) is a service, decision, or table record. It
  is committed with the change, or committed before the access, so it cannot be lost while the change
  survives.
- A record of something that **did not happen** (`refused` or `failed`) is always a boundary record.
  The operation's own transaction rolled back, or never existed, and took everything written in it
  along. So the refusal is written afterwards, separately, and can be lost (§5).

There is **one append function** (§6). Service and decision records reach it through Core's audit
writer, triggers call it directly, and boundary records go through the writer as well. Nothing else
inserts audit rows.

### 2. The record, version 1

Every record has the same envelope. Fields that do not apply are null.

| Field | Meaning |
| --- | --- |
| `id` | UUID, assigned at append. Search results, alerts, exports, and log lines refer to it. |
| `envelopeVersion` | `1`. A new version adds fields, and never reinterprets old ones. |
| `source` | `core`, or `module`, with `moduleId`. Only Core's code can write `core` through the API (§11). |
| `category` | One of §3's categories. A module's records always use `module`. |
| `action` | A namespaced action, for example `grant.create`. A module's action is always `<moduleId>.<declared id>`. |
| `actionVersion` | The version of that action's `metadata` schema |
| `outcome` | `succeeded`, `refused` (policy said no), or `failed` (an error stopped it) |
| `reasonCode` | For `refused` and `failed` outcomes only. A fixed, sanitized code, never an exception message. |
| `actor` | `kind`, plus an `id` where one exists. The kinds are `account`, `device`, `operator` (a host command), `system` (Core acting on its own schedule or rules), `module` (for example a relationship grant), `anonymous` (before authentication), and `database` (a table record with no attributable actor). |
| `authority` | The source the actor relied on: `role`, `grant`, `relationship`, `request`, `emergency`, `recovery`, `setup`, `operator`, or `self`. ADR 0077 requires this so that actions under recovery authority can be told apart. |
| `actorSessionId` | The session **row id**, never the session token. It ties every action a session took back to its sign-in record. |
| `operatorLabel` | For `operator` actors: the label the operator typed, plus the operating-system user name. Neither is verified, and the interface says so. |
| `target` | `kind` and `id` of what was acted on: `account`, `role`, `assignment`, `grant`, `permission`, `invitation`, `access-request`, `emergency-grant`, `appointment`, `custodianship-gap`, `device`, `pairing-request`, `module`, `module-configuration`, `installation`, or `audit` |
| `subjectAccountId` | The Account the action concerns, if any. It is often the target's holder rather than the target itself. "Everything about Account X" searches this field. |
| `permissionId`, `scope`, `protectionLevel` | Where a permission is involved. The scope is stored as an identifier. Its label is resolved when someone reads the record, under §9's rules. |
| `justification` | Free text, only for actions that require one: ADR 0077's recovery reason, ADR 0078's justifications and purposes, and a revocation or deletion reason. At most 1,000 characters. §4 and §9 restrict it. |
| `metadata` | A small object whose schema each action declares (`actionVersion`). It holds identifiers, enumerations, counts, and booleans only. Core validates it at append. |
| `correlationId` | One identifier per HTTP request, CLI run, or worker pass. |
| `causedBy` | The `id` of the record this one followed from. For example, a custodianship gap is caused by a revocation. |
| `clientNetwork` | The trusted client address (ADR 0017), cut down to its IPv4 `/24` or IPv6 `/56` network. Never the full address. |
| `clientKind` | A short browser and platform family derived from the user agent, for example "Firefox on Linux". Never the raw header. |
| `retentionClass` | `routine`, `failure-detail`, `administrative`, or `protected` (§8) |
| `occurredAt` | When the record was written (`clock_timestamp()`). It is informational: the chain's order is its sequence number (§6). |
| `xid` | The appending transaction's id. Only the sealer's reader (§7) uses it. |

**Request correlation.** The API assigns every request a correlation id at its outer boundary. It
returns the id as an `X-Request-Id` response header and writes it on every sanitized log line for
that request, so an error a person reports can be found in both the logs and the audit. CLI
commands and worker passes get one id per run. A table record cannot see the request it came from,
because Better Auth's statements carry no context, so it records `actorSessionId` instead where the
row provides one.

### 3. Taxonomy

The action names already chosen by ADRs 0076–0079 are kept as they are. The category tells apart
any that could be confused. Actions not listed in an accepted ADR are defined here. Each category
names the path(s) of §1 that write it.

| Category | Actions | Path |
| --- | --- | --- |
| `authentication` | `auth.signin` (succeeded: a session row was created), `auth.signin.failed` (reason: `invalid-credentials`, `email-unverified`, `rate-limited`, `account-inactive`), `auth.signout`, `auth.sessions.revoke`, `auth.password.reset.request` (the outcome class only), `auth.password.changed`, `auth.email.verified`, `auth.token.refused` (an expired, reused, or invalid reset or verification token), `auth.stepup` (ADR 0078's password re-entry; succeeded or failed) | Table, for writes Better Auth makes: session created, password column changed, verified flag set, reset row created (**its identifier contains the token, so the trigger records only the Account and the purpose**). Boundary, for everything else. |
| `account` | `account.created` (with how: `setup`, `invitation`, `registration`, `recovery`, `bootstrap`, or `database`), `account.email.changed`, `account.email.unverified`, `account.signin-method.add`, `account.signin-method.remove` (the provider id only), `account.deactivated`, `account.reactivated`, `account.deleted` (with who and why), `account.sessions.end` (by an administrator), `access.inspect` | Service; table only for out-of-band writes |
| `administration` | ADR 0077: `setup.link.create`, `setup.link.consume`, `administration.established`, `recovery.run` (contested or uncontested, with the recovery-code result), `recovery.cancel`, `recovery.effective`, `recovery.acknowledge`, `recovery.code.set`, `recovery.code.rotate`; `grant.module-access`, `role.assign.module-access` | Service |
| `authorization` | ADR 0076 §9, unchanged: `role.*`, `role.assign`, `role.assignment.*`, `grant.create`, `grant.revoke`, `grant.expiry.change`, `grant.relationship.*`, `permission.registered`, `permission.dormant`, `permission.returned`, `permission.declaration.expanded`, `permission.reactivate`, `permission.declaration.accept`, `permission.dormant.purge`; refused attempts, as `refused` outcomes of the same actions | Service |
| `protected` | ADR 0078 §9, unchanged: `request.*`, the creation, revocation, and expiry of request grants, `appointment.*`, `permission.protection.*`, `custodianship.gap.open`, `custodianship.gap.resolved`, the delivery refusals, `protected.access.use` | Service; Decision for `protected.access.use`; Boundary for refusals |
| `emergency` | `emergency.invoke`, `emergency.revoke`, `emergency.end`, `emergency.review`; a refused attempt, including one by a responsible Account | Service; Decision for its use |
| `enrollment` | ADR 0079 §7, unchanged: `invitation.*`, `registration.start`, `registration.complete`, `registration.paused`, the refusals worth reviewing, and `onboarding.address.issue` (each issue of the verified-address assertion) | Service; Boundary for refusals |
| `device` | `device.pairing.request` (anonymous, rate-limited), `device.pairing.approve`, `device.pairing.complete`, `device.pairing.refused`, `device.revoke`, `device.permission.grant`, `device.permission.revoke`, `device.credential.refused` | Service; Boundary for refusals |
| `module` | `module.enable`, `module.disable`, `module.configuration.change` (changed key **names** only, never values), `module.discovered`, `module.removed`, `module.version.changed`, `module.blocked` (each found at startup by comparing against the last recorded inventory), and module-submitted actions (§11) | Service; System at startup |
| `platform` | `migrations.apply` (an operator ran it; the migration identities applied), `events.rebaseline`, `events.stream.skip`, `events.consumer.convert` (ADR 0075), `database.change.unattributed` (§5) | Service; Table |
| `audit` | `audit.checkpoint`, `audit.prune`, `audit.retention.change`, `audit.export`, `audit.read.protected`, `audit.verify.failed`, `audit.restore.detected`, `audit.gap.acknowledge`, `audit.signing-key.register`, `audit.records.suppressed`, `audit.alert.acknowledge` | Service and System |

**Expiry is not an event** (ADR 0076 §9). An expired grant or session simply stops matching, and
Better Auth's removal of expired sessions is not recorded.

**Reading is mostly not an event.** Viewing ordinary records is not audited. Viewing protected
records in full, exporting, and inspecting another Account's access are audited (§9).

### 4. What a record may never contain

- **No secret, ever:** no password or hash, no session token, reset token, verification token,
  enrollment credential, invitation link, device credential or its hash, recovery code, API key,
  encryption key, signing key, or connection string.
- **No content:** no message body, email body, protected record, file, module data, or configuration
  **value**.
- **No profile data:** no name, email address, phone number, or Person identifier (ADR 0074). An
  email address that must be correlated without an Account appears as a **keyed hash** (ADR 0079 §7).
  The key is a platform secret that A8 owns. One key serves A7 and ADR 0079, so the same address
  correlates across invitation and sign-in records.
- **No raw errors:** no SQL, stack, driver message, or cause (CLAUDE.md, ADR 0038).
- **Free text only where required.** A justification is the only free text, and only on actions that
  require one. The input warns "Don't include case details here" (ADR 0078 §9).

The append function rejects unknown envelope fields. Core's writer rejects metadata that does not
match the action's schema. A schema that would carry a forbidden kind of value is a review failure,
and the test for each action's schema asserts which fields it carries.

### 5. Transactions, failure, and recovery

**When the record must commit with the action.** Every **service record** commits in the action's
transaction. If it cannot be written, the action fails, with a sanitized error. This applies without
exception to:

- protected-content requests, approvals, request grants, appointments, emergency access, and
  custodianship gaps (ADR 0078);
- initial-administrator setup, recovery, cancellation, and acknowledgement (ADR 0077);
- role, assignment, and grant changes (ADR 0076);
- invitation acceptance and registration completion (ADR 0079), including its two-phase fallback,
  where each phase writes its own records;
- Account deactivation and deletion (ADR 0075 §5);
- device pairing approval and revocation, module enablement and configuration, and every `audit`
  action.

**Use of protected content** writes a **decision record** in its own short transaction, committed
before the authorization decision returns *allowed*. If it cannot be written, the decision is
*denied*. The record states that access was allowed, not that content was read. The action that
follows may still fail. One request records each (permission, scope) pair once. Ordinary access never
touches the audit (ADR 0078).

**Protected actions never depend on a trigger.**

- Every protected-content, emergency, recovery, and access change is recorded by the service that
  performs it, in its own transaction, as listed above.
- Triggers are a **backstop** for writes that bypass a service. They never replace a service record.
- Each service's tests prove that it writes its record (slice 1), and the verifier's consistency check
  (§6) flags a security row whose record is missing.

**Writes Better Auth makes, and out-of-band writes,** are captured by **table records**.

- The triggers are `AFTER` row triggers, plus `AFTER TRUNCATE` statement triggers where listed. Each
  calls the append function inside the writing transaction.
- When a Core service writes one of these tables, it marks its transaction **attributed**, with a
  transaction-local setting. The triggers then stay silent, because the service record already
  describes the change with its full context. Exactly one record results.
- Better Auth's sign-in, reset, and verification writes are never attributed. Their triggers produce
  the `authentication` and `account` records below.

**Exactly what the triggers cover.** This list is exhaustive. A table or operation not listed is not
captured.

| Table | Operation | Record, when the write is unattributed |
| --- | --- | --- |
| `ekklesia_core_session` | `INSERT` | `auth.signin`: the session's Account, the session row id, and the client network and client kind derived from the row. **A trigger cannot tell a Better Auth sign-in from a row inserted by SQL.** Both are recorded the same way, and the record says only that a session came into existence. |
| | `UPDATE`, `DELETE` | **None.** Updates are Better Auth's refreshes of a session's expiry. Endings are recorded by services (`account.sessions.end`) and at the boundary (`auth.signout`, `auth.sessions.revoke`), and expiry is not an event. A session deleted by SQL is therefore not recorded, and that removes access rather than adding it. |
| `ekklesia_core_account` | `INSERT`, `DELETE` | `account.signin-method.add` or `.remove`, with the provider id only |
| | `UPDATE` of `password` | `auth.password.changed`. The hash is never copied. |
| | any other `UPDATE` | **None.** No column value is copied. |
| `ekklesia_core_user` | `INSERT` | `account.created`, with how `database` (or `registration` for Better Auth's development sign-up) |
| | `UPDATE` of `email` | `account.email.changed`. Neither address is copied. |
| | `UPDATE` of `email_verified` | `auth.email.verified` when it becomes true, or `account.email.unverified` when it becomes false |
| | `UPDATE` of anything else (`name`, `image`, `updated_at`) | **None** |
| | `DELETE` | `account.deleted`, with actor `database` |
| `ekklesia_core_verification` | `INSERT` whose identifier starts `reset-password:` | `auth.password.reset.request`, with the Account from the row's value. **The identifier, which contains the token, is never copied.** |
| | anything else | **None** |
| `ekklesia_core_grant`, `ekklesia_core_platform_owner`, `ekklesia_core_platform_owner_bootstrap`, `ekklesia_core_device`, `ekklesia_core_device_permission`, `ekklesia_core_device_pairing_request`, `ekklesia_core_module_state`, `ekklesia_core_module_configuration`; and, as each is created, the Stage 2 security tables (roles, role permissions, role assignments, account status, invitations, enrollment credentials, access requests, request and emergency grants, appointments, custodianship gaps, establishment and recovery records, and the recovery code) | `INSERT`, `UPDATE`, `DELETE`, and `TRUNCATE` | `database.change.unattributed`: the table, the operation, and the row's primary key (none for `TRUNCATE`). **Never a column value.** Updates that change only `ekklesia_core_device.last_seen_at` or an `updated_at` column are ignored, because Core writes those operationally. |
| The audit's own tables, and the frozen `ekklesia_core_authorization_audit` | `UPDATE`, `DELETE`, `TRUNCATE`, and `INSERT` into the frozen table | **Refused** (§6), not recorded |

**Not covered, deliberately:**

- Dashboard tables and Account preferences: they are not security state.
- ADR 0075's event-log and consumer tables: they are operational state, and ADR 0075's own checks
  report anomalies in them.
- ADR 0079's durable rate-limiter counters.
- Every module's own tables: a module records its own actions (§11).
- Any table that Core's migrations did not create.

**Only committed changes reach the audit through a trigger.**

- A trigger's record is part of the writing transaction. If that transaction rolls back, aborts, or
  its connection dies, the record disappears with the change. A table record therefore always
  describes a change that **committed**.
- An operation that **failed or was rolled back** leaves nothing behind through triggers, and nothing
  through a service record written in the same transaction. Its only possible record is a separate
  boundary record, written afterwards by the code that saw the failure:
  - the API writes them for Better Auth's refusals: failed sign-in, refused tokens, and failed
    step-up;
  - Core services write them for refusals worth reviewing: refused grants and assignments, refused
    emergency attempts, refused credentials, and refused protected deliveries;
  - both are best effort (below).
- A failure that no code observes leaves no record at all. Examples are a statement failing inside a
  module's own transaction, or a process killed mid-transaction.

**Attribution is a cooperation signal, not a security control.**

- Any session using the database role can set the transaction-local setting. Code in the API
  process, a module, or someone running SQL with the role can therefore silence the triggers for
  their own writes.
- Unattributed-change records catch mistakes, operators editing rows by hand, and tools that do not
  know about attribution. They do not catch an adversary who holds the role and reads this ADR.
- One check survives a forged attribution. The verifier's consistency check (§6) finds a grant,
  assignment, device, or module state that has no record of its creation. That fails in turn if the
  adversary also forges the record through the append function, which the shared role allows (§11).

**Failed sign-ins, refusals, and other outcomes with nothing to commit** are **boundary records**.
Failed authentication stays separately recorded and best effort, by design: nothing changed, so
nothing needs to be atomic with it.

- The API writes them after the outcome is decided, in their own transaction, **off the response's
  timing path**. Writing them never changes the response or its timing, so they add no enumeration
  signal (ADR 0079 §6).
- A failed sign-in records the target as an Account id if the address belongs to an Account, and
  otherwise as the address's keyed hash. It also records the reason class, the client network, and
  the client kind. Never the address in clear, and never the password.
- **Flooding is bounded.** Each process writes at most 20 records per (action, client network) per 10
  minutes, and 1,000 per action per hour for the installation. Beyond that it counts, and writes one
  `audit.records.suppressed` record per window with the counts. An attacker cannot fill the store,
  and the alerts (§10) still see the volume.
- If the database is unreachable, the record is lost. The process counts the loss, writes a single
  sanitized log line, and reports the count in `pnpm doctor` and the operator view.

**Idempotency and deduplication.**

- A rolled-back transaction leaves no record, so retrying an action never duplicates its record.
- A producer that can repeat a step after a crash supplies an **idempotency key**. Examples are
  ADR 0079's reconciler (`enrollment:<attempt id>:<step>`) and ADR 0075's operator commands. A unique
  index on (`source`, `idempotencyKey`) makes the second write a no-op.
- Boundary records are never deduplicated. Two failed sign-ins are two attempts.

**Concurrency.** Appending takes no shared lock: records are plain inserts, so audited transactions
never wait on each other because of the audit. Order is assigned later, by the single sealer (§6).

**Database outages.**

| Path | During the outage |
| --- | --- |
| Service | The action fails with its own transaction. Nothing changed. |
| Decision | Protected use is denied (fail closed). Ordinary access, if it does not need the database, is unaffected. |
| Table | Nothing can be written, so there is nothing to record |
| Boundary | Lost and counted (above) |
| Sealer, checkpoints, alerts | Paused. They resume from their stored position (§6), and `pnpm doctor` reports how old the oldest unsealed record is. |

**Crashes.** Every path either commits with its record or does not commit at all. The one gap is the
boundary path's: an outcome decided, and the process dying before its record commits. Like a
database outage, that record is lost, and it describes an outcome that changed nothing.

### 6. Integrity: append-only, sealed, checkpointed, verified

**What is claimed.** The audit is **tamper-evident, not tamper-proof.**

- Changes made through supported interfaces are **prevented**.
- Changes made directly in the database are **detected** only where evidence held **outside** the
  database survives to contradict them:
  - a signed checkpoint, checked against a key the database does not hold, proves that what it
    covers was not altered;
  - only an **independently retained** checkpoint (an *anchor*, below) proves that nothing was removed
    after it.
- Without a surviving independent anchor, the history may verify internally and still be incomplete.
  The audit then says so (*assurance states*, below). It never reports such a history as verified.
- Someone who controls the database **and** the host, including code running inside the API process,
  can rewrite everything stored there. **Application controls cannot constrain unrestricted database
  and filesystem access.** Only anchors held outside the host can expose such a rewrite.

No document or interface may describe the audit as tamper-proof, immutable, or guaranteed.

**Enforcement, in layers:**

1. **No path.** No API route, CLI command, or module interface updates or deletes a record. The
   writer exposes `append` only, as ADR 0019's store already does.
2. **Triggers refuse.** `BEFORE UPDATE`, `BEFORE DELETE`, and `BEFORE TRUNCATE` triggers on the
   audit tables raise an error. The only exception is pruning, through one function that checks the
   policy (§8).
   - This stops mistakes, careless SQL, and cooperating code.
   - Every audit and capture trigger is created `ENABLE ALWAYS`, so it also fires in sessions that
     set `session_replication_role = replica`.
   - A table owner can still disable or drop a trigger, or replace a function. So `pnpm doctor`, and
     the sealer on every pass, check three things: every expected trigger exists, it is still
     `ENABLE ALWAYS` (`pg_trigger.tgenabled = 'A'`), and each audit function's definition matches the
     hash its migration recorded. On any mismatch the sealer stops sealing and raises a critical
     alert.
3. **Database roles, where the deployment provides them.** If migrations run as an owner role and the
   API runs as a separate runtime role, the runtime role gets `INSERT` and `SELECT` on the audit
   tables and nothing else. Pruning runs through a `SECURITY DEFINER` function, owned by the owner
   role, that enforces the retention floors itself. Nothing running as the runtime role, including
   any in-process module, can then alter, delete, truncate, or un-trigger the audit. Today's
   deployments use one role, so this layer is a **Stage 2.5 installer decision** (recommended).
   Until then, `pnpm doctor` reports *"the audit is append-only through the application; the
   database role can still modify it."*
4. **The sealed chain.** Prevention can fail. The chain shows that it did.

**What triggers and the chain cannot see.** These limits are part of the design, not defects to be
fixed later in this store:

- **DDL is not captured.** Row and statement triggers do not fire for `CREATE`, `ALTER`, `DROP`, or
  `CREATE OR REPLACE FUNCTION`. Disabling or dropping a trigger, replacing an audit function, or
  dropping, renaming, or altering a table writes **no record**.
  - The supported DDL path is the migration runner, which records `migrations.apply`.
  - Anything else is noticed only **afterwards**, by the trigger and function checks in layer 2, and
    only if it is still in place when they run.
  - Writes made while a trigger was disabled are **not reconstructed**. The consistency check may
    notice some of them.
- **Event triggers could record DDL, but need a superuser.** Ekklesia does not require one. An
  operator who runs a superuser may add event triggers as host hardening. The platform does not rely
  on them.
- **Privileged direct SQL.** The table owner, or a superuser, can do all of the following:
  - disable triggers, or set attribution;
  - update, delete, or insert audit rows;
  - delete links and checkpoints.

  The chain shows changes to anything an independently retained anchor still covers. Nothing shows
  what happened after the newest surviving anchor.
- **The shared database role.** Today the API, every module, and an operator holding `DATABASE_URL`
  use one role, and it owns the tables. Everything in the previous point is therefore available to
  in-process code (§11). Layer 3 removes the update, delete, and DDL abilities from the runtime role.
  It does not stop the runtime role inserting a forged record.

**The sealed chain.** Two more tables:

- `ekklesia_core_security_audit_link` has one row per sealed record:
  - `seq` (1, 2, 3, …, gap-free);
  - `recordId`, plus the record's `retentionClass` and `occurredAt`;
  - `recordHash`, the SHA-256 of the record's canonical JSON (RFC 8785);
  - `prevLinkHash`;
  - `linkHash = SHA-256(prevLinkHash ‖ seq ‖ recordHash)`;
  - `sealedAt`.

  **Links are never pruned.** A link is about 150 bytes. A year of a busy church's records needs a
  few megabytes of links.
- `ekklesia_core_security_audit_checkpoint` has one row per checkpoint: `seq`, `linkHash`, `at`,
  `keyId`, and `signature`.
- The chain's first `prevLinkHash` is derived from the installation identifier (ADR 0077), so a
  chain cannot be spliced in from another installation.

**The sealer.** One Core worker in the API process. Exactly one process runs it at a time, using
ADR 0075's claim and fencing rules: a session advisory lock in its own key space, plus a generation
token. It reads newly committed audit records with **ADR 0075's snapshot reader** (§7), in window
order, then by position. For each record it inserts the next link. Each batch commits together with
the worker's progress. A crash rolls the batch back, and the next holder repeats it. The sealer polls
every few seconds, and a `NOTIFY` may wake it sooner. Normally a record is sealed within seconds of
commit.

**Checkpoints.**

- **When.** Every 15 minutes in which new links were sealed, at least once a day, and at shutdown.
- **Signed with a key the database does not hold.**
  - The sealer signs (`installationId`, `seq`, `linkHash`, `at`) with an Ed25519 key, held as a host
    secret.
  - **Signatures are checked only against keys trusted from outside the database:**
    - the public key derived from the host's configured signing key;
    - fingerprints carried in anchors (below);
    - the fingerprint recorded in the church's recovery kit (Stage 2.5).

    The `audit.signing-key.register` record in the chain is informational. Otherwise, an attacker
    with the database could register a key of their own and re-sign a rewritten chain.
  - A rotation is signed by the outgoing key. A rotation that cannot be signed that way, because the
    old key was lost, is recorded as **unanchored**, and needs an operator's acknowledgement.
  - Without a key, checkpoints are stored unsigned. They then prove nothing against anyone who can
    write the database, and the assurance state says so.

**Anchors: checkpoints retained independently of the database.** A checkpoint stored only in the
database proves nothing about completeness: whoever deletes the newest records can delete the newest
checkpoints too. An **anchor** is a signed checkpoint copy that is held outside the database, and was
not restored from the same backup as the database. Anchors differ in **what they are independent
of**:

| Anchor | Independent of the database | Independent of the host | Needs |
| --- | --- | --- | --- |
| The **checkpoint file** in the host's data directory | Yes, unless it was restored from the same backup as the database | No | Nothing; always written |
| An **off-host copy** of the checkpoint file, kept apart from database backups (Stage 2.5 configures where) | Yes | Yes, if the host cannot rewrite the destination | Configuration |
| An **export manifest** (§9) kept by a reviewer | Yes | Yes | A reviewer to keep it |
| A **digest reference** received by email (§10): the sequence number, the full link hash, and the signature | Yes | Yes, if the mail is not stored on the host | Outbound email and at least one recipient |
| A **printed or written reference** (`pnpm audit:checkpoint --print`) | Yes | Yes | An operator |

**The audit works without email.** Sealing, signing, the checkpoint file, verification, and every
`pnpm doctor` check work with no mail configured. Without email the digest anchor is simply absent,
and the assurance reported is correspondingly lower. It is never failed or hidden.

**Verification.** `pnpm audit:verify` reads the tables and recomputes the chain. It accepts anchors
supplied from outside (`--anchors <file>…`): checkpoint-file copies, export manifests, and
references typed in from a digest or a printout. The sealer also verifies everything since the last
verified checkpoint on each pass, using the anchors on the host. Each finding names the sequence
numbers involved:

| Finding | Meaning |
| --- | --- |
| **Altered** | A record no longer matches its link's `recordHash` |
| **Missing** | A link's record is absent, and no `audit.prune` record explains the absence by its retention class and age |
| **Removed or reordered links** | A `seq` gap, or a link whose `prevLinkHash` does not match its predecessor |
| **Rewritten** | The chain is internally consistent, but does not match a signed checkpoint or an anchor, or a signature fails against a trusted key |
| **Truncated** | An anchor names a sequence number beyond the database's head |
| **Unanchored tail** | Links after the newest anchor. Normal up to the anchoring interval; reported, never hidden. |
| **Unsealed backlog** | Committed records not yet sealed. Normal for seconds, and reported when old. |
| **Inconsistent with state** | A current security row with no record of its creation. Examples: an active grant without `grant.create`, or a paired device without `device.pairing.approve`. This is a heuristic for records deleted before sealing, and for rows inserted without attribution while triggers were off. |

A failed verification writes `audit.verify.failed`, raises a critical alert (§10), and does **not**
stop the platform: the actions being audited are still needed, and the evidence must be preserved,
not overwritten.

**Assurance states.** Verification reports exactly one state for each stretch of history. The
Settings view (§10) and `pnpm doctor` use the same three words:

| State | Means | When |
| --- | --- | --- |
| **Verified** (through sequence N, anchored by *anchor* at *time*) | Integrity **and** completeness are established up to N: every link is consistent, every record is present or explained by pruning, and signatures check against a trusted key. **An anchor that is independent of the database matches link N.** The report names the anchor's kind, so "independent of the database only" is never shown as "independent of the host". | Up to the newest matching anchor |
| **Problem found** | Tampering, or records missing: altered, missing, rewritten, truncated, or removed or reordered links | Any finding above, at the sequence numbers it names |
| **Completeness cannot be established** | The history may verify internally, but nothing independent shows that records were not removed from its end, or that it was not rewritten by someone holding the key | After the newest surviving anchor; for the whole history when no anchor survives, when the only anchors were restored with the database, or when checkpoints are unsigned. It also applies after a suspected key compromise, from the suspected time onward. |

The tail since the newest anchor is always in the third state. That is expected for a short time,
and becomes a warning once it exceeds the anchoring interval (§10).

**What it detects, by attacker:**

| Who | Can | Detected? |
| --- | --- | --- |
| A bug in Core or a cooperating module | Write a wrong record through the API | Prevented by schemas and the writer, and caught in review |
| Careless SQL by an operator | Edit or delete rows | Refused by triggers. With triggers disabled, flagged by `pnpm doctor`, and by the chain for sealed rows |
| Anyone with only the database (a stolen `DATABASE_URL`, an edited backup, SQL injection) | Anything in the database | Altering or reordering anything a surviving signed checkpoint covers: **yes**, because the key is not in the database. Removing the newest records together with the newest checkpoints, or rolling back to an older state: **only if an anchor newer than what remains survives**. Otherwise the tail is reported as *completeness cannot be established*. Inserting a forged record: **no**, it is sealed as genuine. |
| Code in the API process, including any module, under today's shared role | Everything the database attacker can, plus read the signing key and write the host's checkpoint file | Detected only against anchors independent of the host, made **before** the rewrite. A Stage 2.5 runtime role (layer 3) removes the ability to modify or delete. |
| Host root | Everything, including the checkpoint file and the key | Detected only against anchors held outside the host: the digests reviewers received, off-host copies the host cannot rewrite, and exports reviewers kept |

**After restoring a backup.** A restore is the case where completeness matters most, and where the
platform can claim least. What it can say depends entirely on which anchors survived:

- **The restored chain is checked as before.** Its signatures are verified against trusted keys
  (above), so tampering inside what it still contains is found as usual.
- **If an anchor newer than the restored head survives**, records were lost, and Core can say what
  it knows:
  1. it writes `audit.restore.detected`, stating that links after the restored head **up to at least**
     the anchor's sequence number existed, and when they were sealed;
  2. Settings shows a critical "records are missing after a restore" item;
  3. sealing continues, so new evidence is not lost;
  4. an operator acknowledges the gap with `pnpm audit:acknowledge-gap -- --reason …`, which is
     itself recorded.

  **That is a lower bound, not an inventory.** Core knows how many links at least are missing, and
  when they were sealed. It does not know what the records said, unless an export holding them
  survives. It does not know whether more records followed the newest anchor.
- **If no newer anchor survives**, Core cannot tell whether anything was lost. Examples: the only
  copy of the checkpoint file was restored from the same backup, nobody receives digests, and no
  off-host copy exists. Everything after the restored head's newest anchor is reported as
  *completeness cannot be established*, and Settings says so plainly. Core never presents a restore
  as complete without evidence.
- **A restore onto a different PostgreSQL cluster** is detected and re-baselined exactly as in
  ADR 0075, because the sealer uses the same reader. Before re-baselining, any record committed but
  not yet linked is sealed by one bounded sweep, so nothing restored is left unsealed.
- **Restore verification is a procedure step.** After a restore, and before the installation is
  reopened, the operator runs `pnpm audit:verify --anchors …` with every anchor they hold. The result
  is recorded. Stage 2.5's restore procedure makes this a required step.

**Who is responsible for what:**

| | Responsible for |
| --- | --- |
| **A7 (this ADR)** | The chain, checkpoint, anchor-file, and export formats; signing and verifying through a key interface; the assurance states; the verifier and its external-anchor input; restore detection given the anchors that exist; and reporting all of this in `pnpm doctor` and Settings |
| **Stage 2.5 (installer and bootstrap)** | Generating the signing key at installation, storing it with the host secrets, and writing its public fingerprint into the recovery kit (ADR 0077) as an anchor for the key itself; configuring an off-host destination for checkpoint copies; a backup procedure that keeps checkpoint copies and exports **apart from** database dumps; a restore procedure that runs verification with retained anchors before reopening; and the owner and runtime database roles (layer 3) |
| **A8 (data protection)** | The signing key's lifecycle: rotation, escrow and recovery, and the response to a suspected compromise, including which checkpoints are then distrusted; protection of keys at rest; retention and legal hold for anchors and exports; encryption of exports and of justifications; and the pseudonymization key (§4) |

Until Stage 2.5 and A8 provide their parts, an installation runs with whatever anchors exist (at
least the host's checkpoint file), and reports its assurance state accordingly.

### 7. How this relates to ADR 0075's event log

**The audit is not a second event system.** It has no subscribers, no consumers, no delivery to
modules, and no external transport. It shares ADR 0075's mechanics rather than duplicating them:

- **One append path per store, built the same way.** The audit's SQL append function follows
  ADR 0075's pattern: a single function, with strict validation and ADR 0075's restore check A. The
  difference is that audit appends take no stream lock (§5).
- **One reader implementation.** The sealer is a Core-internal reader of the audit table. It is
  built from the same snapshot-window reader, claim, fencing, and restore detection that ADR 0075's
  dispatcher uses. It does not deliver anything; it seals. That reader is implemented once, as part
  of ADR 0075's first slice, and both use it.
- **Both written in one transaction where both apply.** Account creation, identity changes,
  deactivation, and deletion append ADR 0075's event (for modules) **and** an audit record (for
  accountability) in the same transaction. Neither is derived from the other: an event says *what
  changed*, a record says *who did it, under what authority, and why*.
- **The audit is never published to modules,** and modules may not subscribe to it (ADR 0075 §4).
- **ADR 0075's operator actions write audit records** through the service path.
- **The two stores differ** in retention (90 days, against §8), in readers (modules, against people
  holding audit permissions), and in what they may contain (§4 allows a justification, ADR 0075
  forbids free text).

**Alerts read the chain.** Alert rules (§10) run in the same worker, after sealing, over newly
sealed records, with a cursor of the last sequence evaluated. Because the sequence is gap-free, that
cursor misses nothing and needs no snapshot.

### 8. Retention, deletion, and pseudonymization

**Retention is by class**, and every record is assigned its class at append:

| Class | What | Default | Shortest a church may set |
| --- | --- | --- | --- |
| `failure-detail` | Individual boundary records for failed sign-ins and refused tokens | 90 days. The `audit.prune` record that removes them keeps their daily counts by reason and network, and alert records remain. | 30 days |
| `routine` | Successful sign-ins, sign-outs, session revocation, verification, and device pairing requests | 1 year | 90 days |
| `administrative` | Accounts, administration, recovery, authorization, enrollment, devices, modules, the platform, and the audit itself | 7 years | 1 year |
| `protected` | Protected-content, emergency, appointment, custodianship-gap, and protected-use records, and any module record declared `sensitive` or `safeguarding` | **Not pruned** until A8 sets retention by protection level | — |

- **Pruning** runs daily in the worker, through the one pruning function. It deletes only records
  that are sealed, past their class's age, and not under hold. It writes `audit.prune` with the class,
  the cutoff, and the count. Links are kept (§6), so the verifier can tell **pruned by policy** from
  **missing**.
- **Retention can be lengthened freely.** It can be shortened only to the floors above. Every change
  is `audit.retention.change`. The floors are enforced in the pruning function as well, so an edited
  setting cannot empty the store.
- **Legal hold** (A8) suspends pruning for the records it covers. This ADR provides the hook: the
  pruning function asks whether a record is held.
- **Account deletion.** Records keep the Account's identifier, which is opaque and random (ADR 0019).
  Once the Account row is gone, nothing in Core resolves that identifier to a name or an address, and
  readers see "Deleted account" with a short form of the id. Nothing is rewritten. That is the
  pseudonymization: identifiers are meaningless without the live Account.
- **Erasure requests do not delete audit records.** They hold identifiers only. They are kept for
  security and accountability, for a stated period, and they become pseudonymous once the Account is
  gone. The privacy notice says so. Whether a jurisdiction needs more is A8's question, with legal
  hold.
- **Client networks** are kept at `/24` and `/56` precision for as long as their record, and never
  more precisely.

### 9. Who may read, and how reading cannot leak protected information

**Permissions**, declared by Core:

| Permission | Allows | Protection level (ADR 0078) |
| --- | --- | --- |
| `core.audit.read` | Searching and reading every category. Protected records are shown **redacted** (below). | normal |
| `core.audit.protected.read` | Reading protected, emergency, and protected-module records in full | **`safeguarding`**, so it can never be reached through emergency access (below) |
| `core.audit.export` | Exporting records (`audit.export` is recorded) | normal |
| `core.audit.manage` | Retention within the floors, alert recipients, and acknowledging verification and restore findings | normal |

**Defaults:**

- The **Administrator** template (ADR 0077) includes `core.audit.read`, because administrators must
  see failures and changes.
- A new **Auditor** template includes `core.audit.read`, `core.audit.protected.read`, and
  `core.audit.export`, and **no** administration.
  - Because it contains a `safeguarding` permission, assigning it follows ADR 0078's rules for
    protected access: the assigner must hold the permission and record a purpose, or the first
    holder is appointed under ADR 0078 §6.
  - A church that can should give it to someone who does not administer. A small church may give
    both to one person. The interface then marks the reviewer's own actions ("You did this"), and
    nobody may *review* their own emergency use (ADR 0078).
- **Custodians** of a protected permission may read that permission's records in full, without
  `core.audit.protected.read`.
- **Every person** sees their own authentication records (sign-ins, networks, client kinds, failures,
  password changes) under **Your account → Security**, so they can spot misuse of their own Account.

**Which records are protected.** For reading, a record is protected if any of these hold:

- it is in category `protected` or `emergency`;
- it is a module record declared `sensitive` or `safeguarding`;
- it is an `audit.read.protected` or `audit.export` record whose filter used a field that redaction
  hides.

**Redaction: what a reader without full access sees, and never sees.** The goal is that a redacted
view never reveals that a particular protected **record or subject** exists. Examples are a case
file, a person with pastoral notes, or a safeguarding scope.

| A redacted reader **sees** | A redacted reader **never sees** |
| --- | --- |
| The record's id and time, its action's description, and its outcome | The scope: neither its label nor its identifier |
| The acting Account | `subjectAccountId`, unless it is the acting Account or the holder of the access the record concerns (for example, the requester whose request was approved) |
| The holder of any request, grant, emergency access, or appointment the record concerns | The target id, when the target is anything other than Core's own access objects (request, grant, emergency grant, appointment, gap) |
| The permission's description and protection level, and any duration | The justification or purpose; all `metadata`; `correlationId` and `causedBy`; and the record's sequence number |

- **Safeguarding use is invisible to redacted readers.** `protected.access.use` records at
  `safeguarding` level, and module records declared `safeguarding`, are not shown at all. They are
  not counted in totals, and they leave no placeholder. The volume of safeguarding activity can hint
  at an open case.
- **Scope labels**, where a reader with full access sees a record, are resolved for that reader, as
  everywhere in ADR 0078.

**Search cannot become discovery:**

- **Hidden fields do not exist for that reader.** A filter on scope, subject Account, target,
  metadata, or correlation id never matches a record whose field is hidden from the reader.
- **Results never say that hidden matches exist.** There is no "3 results hidden", and counts,
  totals, charts, and pagination are computed over what the reader may see. Zero results and refused
  visibility look the same.
- **Sequence numbers are not shown** to redacted readers, anywhere. Gaps between them would reveal
  hidden records. Integrity status is shown to them as a time ("Verified through 14:05"), not a
  sequence number.
- Alerts and digests apply the recipient's own redaction, so routing an alert to someone never
  widens what they see.
- Results never include content, because records hold none (§4).
- **Reading protected records in full** records `audit.read.protected`, once per reader, filter, and
  hour. **Exporting** records `audit.export`, with the filter and the count. Who watches the auditors
  is therefore recorded too, and those records are themselves protected when their filter is.
- **Exports apply the exporter's redaction.**
  - An export by someone with full access to everything in its range includes a manifest of link
    rows and signed checkpoints. It can then be verified outside the platform, with the published
    algorithm, and serves as an anchor (§6).
  - A redacted export carries **no** link rows, because they would reveal how many records were
    withheld. It states that it cannot be independently verified.

**Full protected reading cannot be self-granted.** `core.audit.protected.read` is classified
`safeguarding`, rather than `sensitive` as first drafted, specifically to close the one route the
`sensitive` level leaves open. Every route, and why it fails:

| Route | Why it does not let someone grant it to themselves |
| --- | --- |
| A direct grant, or assigning a role containing it (including the Auditor template) | The grantor must already hold it, with its closure, from delegable sources, and must record a purpose (ADR 0076; ADR 0078 §2 and §6). An administrator who lacks it cannot give it to anyone, themselves included. |
| Editing a role they hold, to add it | Expanding a role needs the added permission held unscoped and without expiry (ADR 0076 §6, ADR 0078 §2) |
| The Administrator template, or any administrative permission | Contains no protected permission, and Core never marks one administrative (ADR 0078 §2) |
| An access request | Needs an eligible approver **other than** the requester (ADR 0078 §3, §4) |
| Emergency access | **Never applies to `safeguarding`** (ADR 0078 §6). Under `sensitive`, a sole administrator could have opened it whenever no custodian existed. That is why the level is `safeguarding`. |
| Recovery authority | Never yields a protected permission (ADR 0077, ADR 0078 §2) |
| Module-access delegation | Never applies to protected permissions (ADR 0077 §4) |
| `core.audit.manage` | Changes retention and alert routing only. Routing never widens what a recipient sees (above). |
| Custodian appointment, when nobody holds it | Not ordinary role administration. It needs another administrator's approval **plus** a 72-hour announced waiting period. With one administrator it needs the host-verified procedure plus the waiting period. It is announced and recorded (ADR 0078 §6). |

Until someone holds `core.audit.protected.read`, each protected permission's records are readable in
full only by that permission's custodians, who reached it under the same rules.

**Searching and filtering.** By time, category, action, outcome, actor, subject Account, target,
permission, client network, and correlation id. Indexes cover time, subject, actor, target, and
category with action. PostgreSQL is sufficient at church scale. No search engine or log service is
required.

### 10. Operator experience: records, items needing review, and alerts

**A record is not an alert.** Everything is a searchable record. A small number of conditions become
**items needing review**, and a smaller number also send **email**. A routine sign-in never notifies
anyone.

| Priority | Conditions | Shown | Email |
| --- | --- | --- | --- |
| **Critical** | *Problem found*: a verification finding, or records missing after a restore; an audit or capture trigger disabled, dropped, or not `ENABLE ALWAYS`, or an audit function changed; a database change to a security table with no attribution; recovery performed or pending (ADR 0077); emergency access invoked or awaiting review (ADR 0078); custodianship gap opened; boundary records dropped because the database was unreachable | A persistent banner in Settings for audit readers and administrators, until acknowledged (`audit.alert.acknowledge`) | Immediately, to audit readers, administrators, and, for protected items, the permission's custodians (ADR 0078) |
| **High** | Reduced assurance: checkpoints unsigned, a rotation unanchored, or no anchor independent of the host newer than 8 days; a new administrator assignment; a role expanded to administrative authority; repeated failures against one Account (default: 10 within 15 minutes); one network failing against many Accounts (default: 30 failures across 5 or more Accounts within 15 minutes); an installation-wide spike (default: 200 in an hour); registration paused (ADR 0079); an elevated invitation accepted; a refused emergency attempt by a responsible Account | In "Needs review" in Settings | In the daily summary, sent only on days with something in it |
| **Notable** | A device paired or revoked, a module enabled, disabled, removed, or changed version, and configuration changed | In "Recent important activity" | Weekly digest only |
| **Record** | Everything else | Search only | — |

- Each alert is raised once per rule and subject per window. Repeated failures update the count on
  the open item instead of raising new ones.
- Email follows platform mail's one-attempt rule (ADR 0037). **Settings is the durable channel**: an
  item stays there until it is acknowledged, whatever happened to the email.
- **The weekly digest** goes to audit readers. It holds counts by category, open items, the
  assurance state, and an anchor: the latest checkpoint's sequence number, full link hash, and
  signature (§6).
  - A recipient may switch it off. The setting says what that costs: **"Your copy of the weekly
    integrity reference helps prove later that records weren't removed. If nobody keeps one, and no
    other copy is kept off this server, that can't be shown."**
  - Switching it off is never presented as keeping the same protection. When no recipient receives
    digests and no other host-independent anchor is configured, the assurance state and
    `pnpm doctor` show the reduction.
  - Critical alerts always reach at least one active recipient. If none exists, `pnpm doctor` says
    so.
- **Without outbound email** nothing here stops working except the email itself. Items stay in
  Settings, and the digest anchor is absent, which is reported as above.
- A church may lower the thresholds. Raising them above twice the defaults needs `core.audit.manage`,
  and is recorded.

**Settings → Security → Activity** (a future slice, under DESIGN.md's Settings and Security naming):

- **Overview:**
  - the assurance state in plain words, never softened:
    - "Verified through 14:05 today, against a copy kept off this server";
    - "Verified through 14:05 today, against a copy on this server only";
    - "A problem was found";
    - "We can't confirm nothing is missing after Tuesday, because no independent copy covers it".

    Each comes with what to do next;
  - Needs review;
  - recent important activity;
  - failed sign-in patterns as a simple chart, by day and by Account or network.
- **Activity:** the searchable list.
  - Each record reads as a sentence, for example "Alex Morgan gave Sam Lee the role *Youth leader*
    (scope: Youth group)", with names resolved for the reader and deleted Accounts shown as such.
  - A detail panel shows every field, including the correlation id and the record's sealed state.
  - The layout works on phone, tablet, and desktop. It uses design tokens only, and never a browser
    dialog. Acknowledging an item uses the in-product confirmation (ADR 0059).
- **Export**, for holders of `core.audit.export`.
- **Alert settings**, for holders of `core.audit.manage`.

**`pnpm doctor`** gains read-only checks:

| Check | Pass | Warning | Failure |
| --- | --- | --- | --- |
| `audit.store` | Tables, functions, and triggers present | — | Missing |
| `audit.capture` | Every capture and audit trigger exists and is `ENABLE ALWAYS`, every audit function matches its recorded hash, and no boundary records were dropped since start | Dropped records | A trigger missing, disabled, or not `ENABLE ALWAYS`, or a function changed |
| `audit.sealing` | Oldest unsealed record is under 1 minute old | Over 5 minutes | Over 1 hour, or the sealer is not running |
| `audit.integrity` | The last verification passed and is recent | No verification in 24 hours | A verification finding is open |
| `audit.checkpoints` | Signed with a trusted key, recent, and the file agrees with the database | Unsigned, a rotation unanchored, or no file | An anchor is ahead of the database (a restore gap), or a signature fails against a trusted key |
| `audit.anchors` | An anchor independent of the host covers history up to 8 days ago | Only the host's file, or the newest host-independent anchor is older than 8 days: *"completeness after <date> cannot be established"* | — (reduced assurance is reported, and never stops the platform) |
| `audit.retention` | Pruning is current, and no hold is pending | Pruning backlog | — |
| `audit.privileges` | A separate runtime role cannot modify the audit | One role (layer 3 absent) | — |
| `audit.recipients` | Critical alerts have an active recipient | — | None |

The operator commands are `pnpm audit:verify` (with `--anchors`), `pnpm audit:export`,
`pnpm audit:checkpoint --print`, `pnpm audit:acknowledge-gap`, and `pnpm audit:signing-key`, with
final names set in implementation.
Each sanitizes its output and records its use.

### 11. Modules

**What a module gets.** Through `@ekklesia/module-sdk`:

- **`audit.record(event)`** writes in its own transaction, for outcomes with nothing to commit.
- **`tx.audit.record(event)`** writes through the Database ABI transaction (ADR 0050), so the record
  commits with the module's own change. It is an additive capability, and a module feature-detects
  it.
- ADR 0078 already provides that a module may record finer, resource-level use of protected content
  this way.

**Declared first.** A module declares its actions in its manifest:

- each action's id, its plain-language description, its protection level, whether it carries a
  justification, and a metadata schema (scalars only);
- the declaration needs the manifest version in which this API ships. If manifest version 10
  (ADR 0075) has not shipped by then, it joins version 10.
- Undeclared actions are refused. Older manifests, including Signage's, are unaffected and need no
  change. Core audits every module's lifecycle and configuration itself.

**What a module cannot set:**

- **The source and the module id.** Core binds them when it builds that module's service, and the
  module never passes them. The `core` source, and every action outside `<moduleId>.`, are refused.
  A module therefore cannot write a Core record, or another module's record, **through the API**.
- **The actor.** It comes from the request principal Core resolved for that request, or is `module`
  for background work. A module cannot name another Account as the actor. It may name a
  `subjectAccountId`, because it holds Account references (ADR 0075 §1).
- **Size.** Metadata is at most 2 KiB, with 16 keys and strings of up to 200 characters. A
  justification, where declared, is at most 1,000 characters.
- **Rate.** 1,000 records per hour per module by default. Beyond that, records are counted into
  `audit.records.suppressed`, and `pnpm doctor` warns.
- **Readers.** A module cannot read the audit through any API in this version.

**The trust limit, stated plainly.**

- A module runs in the API process and shares its database role (`security.md`). Code that ignores
  the API can insert rows directly, with any source, actor, or action, including `core`.
- The chain then seals that row as if genuine, because nothing in a shared role can tell an insert
  from Core apart from an insert by a module.
- What the design guarantees is narrower:
  - a **cooperating** module cannot forge a record by mistake;
  - a module that alters or removes a record already covered by an anchor independent of the host
    (§6) is detected at the next verification against that anchor. Records not yet covered by such
    an anchor are not protected this way, because in-process code can read the signing key and
    re-sign;
  - with a separate runtime role (§6, layer 3), no module can alter or remove any record at all,
    though it can still insert one.
- Preventing forged *inserts* needs what `security.md` lists before accepting untrusted modules:
  process isolation and a database role per module. Nothing in this decision claims otherwise.

### 12. Compatibility

- **The authorization audit table.** One migration imports every row into the new store:
  - each row keeps its id, time, actor, subject, permission, scope, and grant;
  - it is marked `imported`, because the old table carried no integrity evidence;
  - the first sealer pass seals the imported rows.

  The authorization store then writes only through the new writer. A trigger refuses further writes
  to the old table, which stays readable. Removing it needs a later ADR. ADR 0019's tests move to the
  new store. As with every migration, the import runs only when an operator applies migrations.
- **Better Auth** is unchanged: its configuration, its tables' columns, and its endpoints. Its 1.7
  schema validation compares schema objects, so the triggers on its tables do not affect it. The
  Better Auth upgrade procedure (`docs/development/identity.md`) gains one check: the capture
  triggers still fire for sign-in, password change, and verification.
- **Signage and existing manifests** need no change. Display pairing and revocation are audited by
  Core.
- **The API** adds an `X-Request-Id` response header. Clients may ignore it.
- **Cost.** Service paths add one insert each. A sign-in adds one, through its trigger. Boundary
  records are written off the response path. Sealing, checkpoints, and alerts run in one background
  worker. No external service, broker, or search engine is introduced.
- **Backups** contain the audit like any other table. The checkpoint file belongs outside the
  database's backup set (§6).

## Alternatives

- **Using ADR 0075's event log as the audit store.** Rejected for four reasons:
  - it delivers to modules, and security events must not reach them (ADR 0075 §4);
  - it prunes at 90 days;
  - it forbids free text;
  - its per-stream lock would serialize audited transactions.

  The useful parts, its append pattern and its reader, are reused instead (§7).
- **Widening the authorization audit table.** Rejected. Its check constraint, columns, and indexes
  describe four actions. Rewriting it in place would mix two eras of evidence in one table. A new
  store with an import keeps the old rows identifiable as unverified history.
- **Chaining at append time,** with a lock on one chain head row. Rejected. Every audited transaction
  in the installation, sign-ins included, would queue on one row lock until commit. Sealing shortly
  after commit gives the same evidence, with no contention.
- **An HMAC on every record** with a key in the environment. Rejected as the main mechanism:
  - modules in the process can read the environment;
  - nobody outside the platform could verify a keyed hash without the key.

  Publicly verifiable hashes, with checkpoints signed by a host key, give external verifiability
  plus resistance to an attacker with only the database.
- **External append-only storage, a transparency log, or a ledger service.** Not required. Each needs
  an account, network access, or infrastructure that small churches do not run. The checkpoint file,
  digests, and exports anchor the chain without one. Forwarding to such a service can be added later.
- **The `pgaudit` extension or statement logging.** Rejected as the audit, and allowed as additional
  host hardening. They record SQL statements with their values, which can include secrets. They need
  superuser configuration. And they record *statements*, not *who did what under which authority*.
- **Logs only.** Rejected. Logs are not queryable by the people who must review, have no
  transactional guarantee, and are rotated.
- **Recording every authorization decision.** Rejected for volume. Only the decisions ADR 0078
  requires are recorded.
- **Better Auth's hooks instead of triggers.** Rejected. Its `after` hooks run outside the write's
  transaction, so a crash between the two loses the record. ADR 0075 made the same choice for the
  same reason.
- **Treating the database's own checkpoints as proof of completeness.** Rejected. Whoever can delete
  the newest records can delete the newest checkpoints too, and the result verifies. Only anchors
  retained independently of the database can show that nothing was removed, so the assurance states
  (§6) depend on them.
- **`sensitive` for `core.audit.protected.read`.** Rejected in review. ADR 0078 opens emergency
  access to `sensitive` permissions that have no custodian, which would let a sole administrator open
  the protected audit alone. `safeguarding` never allows emergency access.
- **Writing failed sign-ins in the response path.** Rejected. It adds latency an attacker could
  measure, and makes availability depend on audit writes for a case where nothing changed.

## Consequences

- One store answers "who did what, when, under which authority, and why" for every security-relevant
  platform action, including direct database changes.
- Protected-content, recovery, and access changes cannot happen without their record.
- Tampering by anyone short of host control is detected against signed checkpoints, checked with
  keys the database does not hold.
- Completeness is claimed only where an independently retained anchor proves it. Otherwise the
  history is reported as unprovable, never as verified. A restore reports a lower bound of what it
  lost when an anchor survives, and says it cannot tell when none does.
- The limits around DDL, privileged SQL, attribution, and the shared role are stated, and are not
  described as stronger than they are.
- Administrators see a short list of things needing attention, not a stream of notifications.
- The platform gains one background worker, three tables, triggers on its security tables, a signing
  key, and a pseudonymization key. Each new failure mode has a `pnpm doctor` check.
- Implementing ADRs 0076–0079 depends on slice 1 below, because every one of their changes writes
  through this store.

## Decisions still open, with recommended defaults

| Decision | Recommended default |
| --- | --- |
| Retention periods (§8) | 90 days for failure detail, 1 year routine, 7 years administrative, protected not pruned until A8 |
| Client address precision | `/24` and `/56` only. Do not keep full addresses, even briefly. |
| Checkpoint signing | Required for new installations (the Stage 2.5 installer generates the key). Existing installations get a `pnpm doctor` warning until a key is added. |
| Separate owner and runtime database roles | Yes, as the Stage 2.5 installer default. Existing installations may migrate with a documented procedure. |
| Administrator template includes `core.audit.read` | Yes. Full protected reading stays with the Auditor template and with custodians. |
| Alert thresholds | As in §10: 10 per Account in 15 minutes, 30 across 5 Accounts from one network in 15 minutes, 200 per hour installation-wide |
| Weekly digest | On for audit readers, and each reader may switch it off. Switching off is shown as a reduction in assurance whenever no other host-independent anchor exists. |
| Personal security emails ("your password was changed") | Not in A7. Recommended soon after, using the same records. |
| A module read API | Not in this version. Revisit when a safeguarding module needs its own history view. |
| The old authorization audit table | Import, freeze, and keep readable. Dropping it needs a later ADR. |

## Implementation slices (each its own pull request, none started)

Slice 1 depends on ADR 0075's first slice, which builds the snapshot reader. Slices 2–8 depend on
slice 1. ADRs 0076–0079 write their records through slice 1's writer as they are built.

1. **Store, writer, and sealing.** Tables, the append function, refusal triggers, the writer with
   per-action schemas, the sealer, links, `pnpm audit:verify`, the import of the authorization
   audit, and doctor checks `audit.store`, `audit.capture`, `audit.sealing`, and `audit.integrity`.
   - *Tests:*
     - a service record rolls back with its change;
     - updating, deleting, or truncating a record is refused;
     - a disabled trigger is reported, and stops sealing;
     - concurrent appends never block each other;
     - a record committed late by a long transaction is still sealed exactly once;
     - two sealer processes never both seal (fencing);
     - a dropped trigger, a trigger set to anything other than `ENABLE ALWAYS`, or a replaced audit
       function stops sealing and raises a critical alert;
     - a capture trigger still fires in a session with `session_replication_role = replica`;
     - verification reports an altered record, a deleted record, a removed link, and reordered links
       at the right sequence numbers;
     - imported rows keep their fields and are marked imported;
     - no record contains a field outside its schema.
2. **Correlation and authentication.** Request ids, `X-Request-Id`, log-line ids, capture triggers on
   the identity tables, attribution, boundary records with flood bounds, and the dropped-record
   counter.
   - *Tests:*
     - sign-in, password reset, and verification each produce exactly one record, even when the
       process is killed immediately after Better Auth's write;
     - no reset or verification token appears in any record;
     - a failed sign-in for an unknown address stores only the keyed hash;
     - failed sign-in timing is the same with the audit store up and down;
     - flooding produces bounded rows plus a suppression record;
     - a Core service's write produces one record, not two;
     - every row of §5's coverage table, operation by operation, produces exactly its listed record
       or none;
     - updates touching only `last_seen_at` or `updated_at` produce nothing;
     - `TRUNCATE` on a covered table produces `database.change.unattributed`;
     - a write rolled back after its trigger ran leaves no record;
     - a refused operation leaves only its separate boundary record;
     - direct SQL on a grant produces `database.change.unattributed`;
     - a grant inserted with forged attribution and no service record is reported by the consistency
       check.
3. **Checkpoints and restore.** The signing key, checkpoints, the checkpoint file, the export
   format, a standalone verifier script, restore detection, and gap acknowledgement.
   - *Tests:*
     - a chain rewritten in the database, with every hash recomputed, fails against a signed
       checkpoint;
     - a signing key registered by a database write is not trusted, and a chain re-signed with it
       fails;
     - deleting the newest records and checkpoints together is reported as *completeness cannot be
       established* without an anchor, and as *truncated* with one;
     - restoring an older dump with a newer anchor reports the missing range as a lower bound;
     - restoring with no newer anchor reports that completeness cannot be established, and never
       *verified*;
     - each anchor kind is reported with what it is independent of;
     - the audit runs, signs, verifies, and reports its assurance with no mail configured;
     - restoring onto a new cluster re-baselines without losing an unsealed record;
     - an export verifies with the standalone script alone.
4. **Retention.** Classes, the pruning function and its floors, the legal-hold hook, and settings.
   - *Tests:*
     - pruning never deletes unsealed, held, or too-young records;
     - a pruned record verifies as pruned, not missing;
     - a setting below the floor is refused by the function itself.
5. **Reading.** The permissions, the Auditor template, redaction, search, export, recording of
   protected reads, and Your account → Security.
   - *Tests:*
     - a redacted reader never receives a scope id or label, a hidden subject, a non-Core target id,
       metadata, a justification, a correlation id, or a sequence number, in results, counts, alerts,
       or exports;
     - safeguarding use records are absent from a redacted reader's results and totals;
     - a filter on a hidden field returns exactly what it returns when no protected record exists;
     - a redacted export carries no link rows;
     - `core.audit.protected.read` cannot be obtained by self-grant, role edit, the Administrator
       template, a self-approved request, emergency access, recovery authority, or module-access
       delegation;
     - a custodian sees their permission's records in full;
     - a person sees only their own authentication records.
6. **Alerts and the interface.** Rules, Needs review, banners, email, the digest, and Settings →
   Security → Activity.
   - *Tests:*
     - a routine sign-in produces no alert;
     - a failure burst produces one item with a rising count;
     - critical items persist until acknowledged;
     - email failure leaves the item visible;
     - nobody acknowledges their own emergency use;
     - phone, tablet, and desktop layouts, with no browser dialogs.
7. **Devices, modules, and the platform.** Device, module-lifecycle, configuration (key names only),
   startup inventory, migration, and ADR 0075 operator-action records, plus unattributed-change
   triggers on those tables.
   - *Tests:*
     - deleting an Account keeps who paired and revoked its devices;
     - a configuration change records key names and never values;
     - a module appearing or disappearing at startup is recorded once.
8. **The module audit API.** SDK functions, the ABI capability, manifest declarations, the binding of
   source and module id, limits, and the module CI harness check.
   - *Tests:*
     - a module cannot write `core` or another module's actions through the API;
     - an undeclared action is refused;
     - the module's own transaction rollback removes its record;
     - Signage's current manifest loads and runs unchanged.
