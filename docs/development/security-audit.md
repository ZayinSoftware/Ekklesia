# The security audit

`core/src/audit/` is Core's security audit store, writer, sealer, checkpointer, and verifier, with
its capture triggers and boundary recorder: slices 1, 2, and 3 of
[ADR 0080](../architecture/decisions/0080-security-audit.md), tasks 8, 9, and 12 of the
[Stage 2 implementation plan](stage-2-implementation-plan.md), as narrowed before encryption is
activated by [ADR 0083](../architecture/decisions/0083-two-phase-key-destruction-and-rules-before-activation.md). The ADR is authoritative; this page
says what exists today, how to use it, and what it does **not** yet do.

## What exists

| Part | Where |
| --- | --- |
| Records, one row each, ADR 0080 §2's envelope version 1 | `ekklesia_core_security_audit` |
| The sealed chain, one link per sealed record, `seq` 1, 2, 3, … | `ekklesia_core_security_audit_link` |
| The sealer's progress (the shared reader's cursor) | `ekklesia_core_security_audit_sealer` |
| The digest of each audit function, as its migration recorded it (checked against the release, never trusted) | `ekklesia_core_security_audit_function` |
| The protection check, against the release's constants | `core/src/audit/integrity.ts` |
| The installation identifier the chain starts from (ADR 0077) | `ekklesia_core_installation` |
| The one append function | `ekklesia_core_security_audit_append(jsonb)` |
| The writer, with each action's schema | `core/src/audit/writer.ts`, `actions.ts` |
| The canonical form and hashes | `core/src/audit/canonical.ts` |
| The sealer, in the API process | `core/src/audit/sealer.ts`, started by `apps/api` |
| The capture triggers (table records) and their helper functions | migration `core:0012_security_audit_capture` |
| The module inventory and its reconciliation (ADR 0086 §3), and the consistency baseline (§5) | `ekklesia_core_module_inventory`, `core/src/modules/inventory.ts`; `ekklesia_core_security_audit_baseline` (migration `core:0017_device_module_audit`) |
| Permission records and the startup comparison (ADR 0087 §2–§3); roles and assignments (ADR 0087 §1, §5) | `ekklesia_core_permission_record`, `core/src/authorization/permission-records.ts`; `ekklesia_core_role`, `_role_permission`, `_role_assignment`, `core/src/authorization/role-store.ts` |
| The startup reconciliations' shared retry loop | `core/src/audit/startup-reconciliation.ts` |
| The boundary recorder (failed sign-ins, sign-outs, refused tokens, refused grant and role changes, refused pairing steps and device credentials) | `core/src/audit/boundary.ts`, wired by `apps/api/src/auth-audit.ts`, `grants-routes.ts`, `role-routes.ts`, `device-routes.ts`, and `device-principal.ts` |
| A request's audit context (correlation id, session row id, client) for a route's service record | `apps/api/src/request-audit-context.ts` |
| The client's network and kind, in TypeScript and SQL | `core/src/audit/client.ts`, and the migration's twins |
| Request ids (`X-Request-Id`) | `apps/api/src/request-id.ts`, assigned in `client-address.ts` |
| Checkpoints, one row each, and the audit worker's claim | `ekklesia_core_security_audit_checkpoint`, `…_checkpointer` (migration `core:0015_security_audit_checkpoints`) |
| The audit worker: the sealer, and checkpoints signed with a host key only it holds, as the sealer role (ADR 0084 P4) | `core/src/audit/sealer.ts`, `core/src/audit/checkpointer.ts`, `core/src/cli/audit-worker.ts`, `core/src/audit/worker-door.ts`, `core/src/audit/worker-status.ts`; the reference deployment's `audit` service |
| The signing key's host file, and its public half | `core/src/audit/signing-key.ts`, `pnpm audit:signing-key`, `deploy/scripts/create-audit-key.sh` |
| The host's checkpoint file, and files it retained | `core/src/audit/checkpoint-file.ts`, in `EKKLESIA_AUDIT_DIR` |
| A quiesced backup's check of its copy of the checkpoint file, and the off-host anchors uploader's of each copy, bound with `--key` to the installation's own public key, with the same reader | `core/src/cli/audit-checkpoint-file.ts` (`deploy/ekklesia-install` runs it in the installation's image) |
| The checkpoint, anchor, and printed-reference formats | `core/src/audit/checkpoint-format.ts` |
| The one verification engine (chain, checkpoints, anchors, trusted keys, assurance) | `core/src/audit/assurance.ts` |
| The verifier against the database | `core/src/audit/verify.ts`, `pnpm audit:verify` |
| The export, and the standalone verifier | `core/src/audit/export.ts`, `export-format.ts`, `export-verify.ts`; `pnpm audit:export`, `core/dist/cli/audit-verify-export.js` |
| Re-baselining the sealer after a restore onto another cluster | `core/src/audit/sealer.ts`, `ekklesia_core_security_audit_rebaseline` |
| Gap acknowledgement and key registration | `core/src/audit/operations.ts`, `pnpm audit:acknowledge-gap`, `pnpm audit:signing-key -- register` |
| A replaced signing key recorded as suspect, and the host's marker | `core/src/audit/suspect-keys.ts`, `pnpm audit:suspect-key`, `suspect-keys.json` in `EKKLESIA_AUDIT_DIR` |
| Doctor's checks | `audit.store`, `audit.capture`, `audit.sealing`, `audit.integrity`, `audit.checkpoints`, `audit.anchors`, `audit.privileges`, `audit.worker`, `audit.inventory` |

All of it arrives with migration `core:0011_security_audit`, which an operator applies like any other
(it is additive). The same migration imports every row of `ekklesia_core_authorization_audit`,
marked `imported`, and **freezes** that table: it stays readable, and a trigger refuses any change to
it (ADR 0080 §12).

## Writing a record

Core's code writes through the writer, in the transaction of the change it describes:

```ts
await appendSecurityAuditRecord(tx, {
  action: "grant.create",
  actor: { kind: "account", id: userId },
  permissionId,
  subjectAccountId,
  targetId: grantId,
});
```

- **Exactly one path.** The writer calls the database's one append function. A row inserted around
  it is refused (a transaction-local flag only the function sets; a cooperation signal, not a
  security control).
- **Schemas.** Each action in `CORE_SECURITY_AUDIT_ACTIONS` declares its category, version, retention
  class, target kind, and exactly which metadata fields it carries (identifiers, enumerations,
  counts, booleans; never free text). The writer refuses anything else, and the append function
  refuses fields outside the envelope and non-scalar metadata. `source` is always `core`.
- **Identifiers, by domain** (ADR 0099, reconciled by ADR 0100 decision 6; #267). A field that names
  an Account follows the Account identifier contract, `isEkklesiaUserId`: a string, well-formed,
  without U+0000, of 1 to 128 code points, recorded exactly as given, whether or not the Account
  still exists. That is exactly three fields: `actor.id` when the actor's kind is `account`,
  `subjectAccountId`, and `target.id` when the action's **registered** target kind is `account`. A
  caller can't choose the target kind; it is the action's. Every other identifier field (other
  actors' ids, `actorSessionId`, `permissionId`, `idempotencyKey`, targets of other kinds, and every
  metadata `identifier`) keeps the shared rule `^[A-Za-z0-9._:@/-]{1,200}$`: identifiers Core mints
  and keys it builds, never free text. A valid Account identifier may hold spaces, controls, or
  bidirectional characters; whoever shows one from a record shows those visibly, and never uses the
  display as the identifier (ADR 0099 decision 7).
- **No justification yet.** A justification is refused, and there is no column for one: ADR 0081
  requires it to be sealed under `core:audit.justification` (task 52), and a sealed record is never
  re-encrypted.
- **Atomic.** If the record cannot be written, the writer throws a sanitized `SecurityAuditError`,
  and the change fails with its transaction. A rolled-back change leaves no record. This is ADR
  0080's *service record*. The writer also marks its transaction **attributed**, so the capture
  triggers below stay silent about the change it describes.
- **Bounded text.** A scope, like every identifier and label, is at most
  `SECURITY_AUDIT_TEXT_MAX_LENGTH` (200) UTF-16 code units. A store that records a scope refuses a
  longer one before writing anything (#253). A change to a source stored with a longer scope
  earlier (a revocation, an expiry change, a start-fresh purge) is recorded without the scope,
  never truncated, and names the source by its id (`recordableScope`).
- **Context.** A service passes the request's `correlationId`, the acting session's row id, and the
  client (`SecurityAuditRequestContext`); the writer keeps the client's network and kind only.
- **No contention.** Appends are plain inserts and take no lock that another append waits on.
- **Idempotency.** A producer that can repeat a step passes an `idempotencyKey`; the second append
  returns the first record's id.

Today services record `grant.relationship.create` and `grant.relationship.revoke` (task 18c, ADR 0096 §6: a module's relationship grant written or revoked in the module's own transaction, with the **module as actor**, the grant as target, the Account and the permission, the scope when it fits, and no metadata; never the module's source reference), `permission.management.restored` (task 18b, ADR 0095 §3: a host operation that newly approves a module's scope type for the management permissions, once per successful operation, in its transaction and never by a dry run, with its counts: the scope types, `roles.assign` and `grants.manage` sources by kind, the Accounts regaining delegable management, relationship-only holders, and archived or deactivated ones left out; never an Account, a scope, or a type), `permission.dormant.keep` (task 17c: an administrator kept a suspended permission dormant; nothing changed; with the counts shown: the baseline, the live references naming it as `permission.reactivate` counts them, and the Accounts that would hold it, directly or through what implies it, ADR 0093), the operator's `permission.declaration.accept` (with the same references, and the Accounts that hold it under the accepted declaration; version 2 adds `relationshipGrantsAdded`, ADR 0096 §7) and `permission.dormant.purge` (with exactly what it removed and revoked) (with the `role.update` and `grant.revoke` records of each change a purge makes), `access.inspect` (task 17b: each inspection of another Account's access, before it is answered, with `view` and, for an explanation, the permission; an inspection that cannot be recorded is not answered, ADR 0092), `grant.create`, `grant.revoke`, `grant.expiry.change` (task 17a: the old and
new bounds, `fromExpiresAt` and `toExpiresAt`, each present when there is one), `platform_owner.grant` (including the
initial-owner bootstrap, as an `operator` actor), `platform_owner.revoke`, `audit.verify.failed`, and
task 12's `audit.restore.detected`, `audit.gap.acknowledge`, `audit.signing-key.register`, and
`audit.export`, and slice S12-2's `audit.signing-key.suspect` ([below](#a-signing-key-suspected-exposed)). Task 13 adds the device, module, and migration records:

| Action | Written by | Actor | Notes |
| --- | --- | --- | --- |
| `device.pairing.request` | the device store, with the new request row | `anonymous` | Names the request only; no Account or permission yet. A record that cannot be written fails the request. |
| `device.pairing.approve` | the device store, with the approval | the Account | The chosen display permission and module, if any (a platform display may have neither), and the room it was put in, if any (`roomId`, ADR 0138). Never the code. |
| `device.pairing.complete` | the device store, with the new device, its permission, and the consumed request | the new device | `pairingRequestId` in metadata. Never the claim secret or the credential. |
| `device.permission.revoke`, `device.permission.grant` | the device store, when a display's target changes | the Account | One record per permission ended, then one for the one granted. |
| `device.revoke` | the device store, with the device and its permissions, in **one** transaction | the Account | `permissionsRevoked` counts what it ended. Revoking again changes nothing and records nothing. |
| `device.rename` | the device store, with the new name | the Account | That it was renamed. **Never a name**, old or new. The same name again records nothing. |
| `device.move` | the device store, with its room | the Account | `fromRoomId` and `roomId`, each absent for no room. Also one for each device in a room that is archived. |
| `room.create`, `room.rename` | the room store (ADR 0138 §12) | the Account | Target `room`, by its id. Never a name. |
| `room.archive` | the room store, with its devices moved to no room | the Account | `devicesMoved` counts them. The order of the rooms is not a security event, and changing it records nothing. |
| `module.enable`, `module.disable` | the lifecycle store | the Account (Settings) or `operator` (`set-module-enabled`) | Only when the stored decision changes. |
| `module.change.request` | the API, before it asks the server (ADR 0143) | the Account: a platform owner, or for `restart` whoever may turn modules on and off | `change` (`install`, `update`, `remove`, `restart`), the request's id, and for an install or an update the version and the package's SHA-256. A request that can't be recorded isn't made. |
| `module.change.result` | the API that runs after the change | `system` | Once for each request, under its id. `failed` with the server's reason, such as `not-started`. A request without one was never finished. |
| `module.look` | the API, before it asks the server to look for releases | the Account | Changes nothing. |
| `platform.update.request` | the API, before it asks the server (ADR 0152) | the Account: a platform owner | `change` (`now`, `at`, `cancel`), the plan's id, and for an approval the version, the offer's SHA-256 and the moment. A request that can't be recorded isn't made. |
| `platform.update.result` | the API that runs after the update | `system` | Once for each `now` and `at`, under the plan's id: `succeeded` when it was installed, `failed` when it was undone, missed or cancelled, `refused` when the server didn't plan it, each with the server's reason. The server keeps each one until it is told that it is recorded, so one is late, never lost, when the API or the database is away. Two reasons are the API's own: `not-asked` (`refused`), when it recorded the request and then saw that asking the server failed, and `unknown` (`failed`), when the audit has the request and the server nothing more of it. The latter may never have been asked, because the API stopped in between, or have ended in an audit that a restore has since replaced: read it with `audit.restore.detected`, and with the updates in the installation report. |
| `platform.update.look` | the API, before it asks the server to look for a newer release | the Account | Changes nothing. |
| `module.configuration.change` | the configuration store | the Account | **One record per changed key**, `key` and `change` (`set` or `cleared`), never a value (the envelope's metadata holds scalars only). An unchanged save records nothing. |
| `settings.identity.update` | the installation store (ADR 0102 §9) | the Account (the platform owner, in Settings) | **One record per changed field**, `field` (`name`, `logo`, `sidebar`, or `time-zone`) and `change` (`set` or `cleared`), never the name, the place, or a logo's bytes, digest, or type. Target `installation`, with no id. An unchanged save records nothing; a change from a stale view is refused and records nothing. |
| `migrations.apply` | the migration runner, after the run's last migration, in the run's transaction, for an **operator's run** (`pnpm migrations:apply`, the reference deployment's `migrations` service); other callers of the runner (tests, tooling) record nothing | `operator` | **One record per applied migration**, `moduleId` and `migration` (its identity), with the run's correlation id. A run that rolls back records nothing; a record that cannot be written rolls the run back (`MIGRATION_AUDIT_FAILED`). Appended as the migration role (the owner under split roles, who owns the append function). A run that creates the audit store records itself once the store exists. |

Every device and module record outlives the Account that acted: deleting an Account clears the device
rows' `…_by_user_id` references, but the records keep their actor.

**The module inventory** (`ekklesia_core_module_inventory`, ADR 0086 §2–§3) is what the module records
compare with. It has one row per module last observed, with its version and the state last seen
while it was **enabled**: a blocked reason, or none. A disabled module is the administrator's
decision, recorded by `module.disable`/`module.enable`. The inventory compares it on presence and
version only, so disabling a blocked module records nothing, and `module.unblocked` means a module
last seen blocked is enabled and runnable again.

`reconcileModuleInventory` (`core/src/modules/inventory.ts`) is the inventory's only writer. In one
transaction, with the table locked so concurrent instances record each change once, it records:
- `module.discovered`;
- `module.removed`, and deletes the row;
- `module.version.changed`;
- `module.blocked` and `module.unblocked`.

Each version is recorded as `version` (the release) and `build` (the build metadata). A part too long
to be an identifier is recorded as `versionSha256` or `buildSha256`, and `module.version.changed`
prefixes the fields `from` and `to`.

The API calls it at startup as `system`. If the records cannot be written:
- the start continues, and one sanitized line is logged;
- the API retries with its own startup observation, with backoff, until it is recorded, and stops at
  shutdown. Each retry checks, under the table lock and in the same transaction as its write,
  whether the inventory still matches what its first attempt read. If another instance reconciled
  meanwhile, the retry stops as superseded and writes nothing, so an older observation never
  overwrites a newer one;
- Doctor's `audit.inventory` warns while the recorded inventory differs from what is installed now:
  presence and version, and blocked versus runnable where Doctor can judge it. That excludes disabled
  modules, and modules Doctor sees blocked only by a missing secret, since it may not hold the API's.

**This is best effort.** A state observed only by starts that never recorded it is not in the audit.
Doctor cannot tell a failed reconciliation from an API that has not started since the change. A
passing `audit.inventory` means the inventory matches now, never that every past change was recorded,
and it says how many modules it did not compare. It is separate from the verified integrity of the
audit chain (`audit.integrity`).
Installing a module without a restart, when it is built, calls the same function with the Account
that installed it.

**Permission records** (`ekklesia_core_permission_record`, ADR 0087) follow the registry the same way,
with the same retry loop and the same correlation id as the inventory. At each start
`reconcilePermissionRecords` (`core/src/authorization/permission-records.ts`) compares the
registry with the records, under a table lock, and records each change as `system`, with
`moduleId` (absent for Core's own):
- `permission.registered`: a permission seen for the first time, recorded `active`;
- `permission.dormant`: a recorded permission no longer registered;
- `permission.returned`: a dormant permission registered again, now `pending_review`, or a different
  declaration while it waits;
- `permission.declaration.expanded`: an active permission's declaration widened; the wider one waits;
- `permission.declaration.narrowed`: a narrowing applied at once, or a pending expansion withdrawn
  (`pendingCleared`);
- `permission.pending.refreshed`: what waits for review (a return, or an expansion) now has another
  description or module version, with the same meaning. The pending declaration follows what is
  installed; nothing reactivates.

A restart, disabling or enabling a module, and a new description or version of a permission with
nothing pending, record nothing: the approved declaration stays as it was approved. The evaluator
decides from the records (task 16, ADR 0090).

**The host operator's recovery** (ADR 0089, task 15a) records `permission.reactivate`, as the
`operator` with authority `operator` and the command's correlation id, once for each record it
returns to `active`, in that change's transaction. Its metadata is ADR 0076 §11's compatibility
facts, within the store's 16 keys:
- `moduleId` (absent for Core) and `fromState` (`dormant` or `pending_review`);
- `approvedBaseline` and `currentBaseline` (the active one is the stricter);
- `scopesDropped` and `impliesDropped` (approved, no longer declared), and `scopesPending` and
  `impliesPending` (declared, never approved);
- `descriptionChanged`;
- the approved and current module versions, carried as `module.discovered` carries them;
- `roles`, `grants`, and `assignments`, the holders it lets authorize again.

Never a description, a scope type, or an `implies` target. A recovery that cannot write its record
changes nothing; a repeat writes nothing.

**Account status** (ADR 0088 §6) records `account.deactivated`, `account.reactivated`, and
`account.sessions.end` (`sessions`, the count, and `reason` `deactivated`), as the `operator` with the
command's correlation id, the Account as subject and target. A refused deactivation records nothing.

**Compromise recovery's credential commands** (ADR 0102 §15) record, as the `operator` with the
command's correlation id, `account.sessions.end-all` (`sessions`, `accounts`, and `verifications`,
the counts, and `reason` `recovery`) for `accounts:end-every-session`, and
`account.password.invalidate-all` (`credentials` and `accounts`, the counts, and `reason` `recovery`)
then `account.sessions.end-all` for `accounts:invalidate-passwords`. Each concerns the whole
installation (target kind `installation`, no target identifier, no subject), and every run is
recorded, even one that found nothing to end. Each Account's replaced password is also recorded on
its own by the account table's capture, as `auth.password.changed` with actor `database`, because
that action is the table's: the operator's record counts the change, the table's name each Account.
Never a hash, a token, a session, or which Accounts held them.

**Roles and assignments** (ADR 0087 §6) record `role.create`, `role.update` (`change`: `renamed`,
`description-changed`, `permission-added`, `permission-removed`, `scope-type-changed`),
`role.archive`, `role.unarchive`, `role.assign` (`roleId`, `expiresAt`, and the scope),
`role.assignment.revoke`, and `role.assignment.expiry.change` (`fromExpiresAt`, `toExpiresAt`).
**A role's name and description are free text, and never recorded.** Nothing calls the role store
yet except its tests (task 17 adds the routes).

**The pairing purge.** Creating a pairing request first deletes requests that expired unapproved,
and any request a day past its expiry. That deletion is `device.pairing.purge` (`system`, with
`expired`, `unclaimed`, and `consumed` counts), in a transaction holding only it. Nothing deleted, nothing recorded. A sweep whose
record cannot be written deletes nothing.

**The consistency check** (`pnpm audit:verify`, Doctor's `audit.integrity`) counts current security
state with no record of its creation: grants, active owners, active devices (no
`device.pairing.complete`), module decisions (no `module.enable` or `module.disable`), roles (no
`role.create`), role assignments (no `role.assign`), and permission records (no
`permission.registered`). The last three tables are new in migration 0018, so they need no baseline.

**State that predates those records is baselined** (ADR 0086 §5):
- Migration 0017 copies the devices and module decisions that exist when it runs into
  `ekklesia_core_security_audit_baseline`, then creates triggers that refuse every later change.
- When there is anything to baseline, it seals one `audit.consistency.baseline` record with the counts
  and a SHA-256 digest of the keys. A fresh installation has neither.
- The check excludes baselined rows only, so anything created afterwards without a record still
  counts.
- Verification compares the table with its one sealed record: same counts, same digest, exactly one
  record. A mismatch is reported as a protection problem.
- On the 0.2.8 upgrade fixture, the paired display and the stored module decision are baselined, and
  every count is zero.

**What the check can and cannot establish:**
- **It can establish** that every such row has a creation record or predates them.
- **It cannot say why** a record is missing: removed before sealing, written by code that writes none
  (an earlier release, or SQL), or older than the audit.
- **It cannot see a forged record.**
- **The baseline is only as strong as its role boundary:** the owner role can rewrite it. The second
  baseline record that would need is reported, unless the chain is also rewritten, which only a
  checkpoint or anchor can show.

The refusals go through the boundary recorder: `device.pairing.refused` (`step` `approve`, naming the
administrator, or `claim`, anonymous) and `device.credential.refused` (anonymous). Neither names the
code, the claim secret, or the credential presented.
The table and boundary paths below add the authentication and account actions. Later tasks add their
actions to `actions.ts` as they are built.

### Account reads (ADR 0097)

Task 19a records the administrative Account reads (ADR 0097 §5), as **service records** written by
`recordAccountRead` (`core/src/account/directory.ts`) in their own transaction, with the runtime role,
committed **before** the read is answered. A read whose record cannot be written is not answered:
`503 ACCOUNT_LOOKUP_NOT_RECORDED` or `503 ACCOUNT_DIRECTORY_NOT_RECORDED`, though the read may have
happened. Both are version 1, category `account`, retention `administrative`, and name no permission.

| Action | Written for | What it holds |
| --- | --- | --- |
| `account.lookup` | each exact-email lookup answered | The actor (and session, network, and correlation id, as every service record), and `found`. **Never** the address, a hash or any other form of it, the found Account's id, or its display name: no target and no subject. |
| `account.directory.read` | each directory page or Account detail answered | The actor, and `operation`: for `list`, `searched` and `statusFiltered` (booleans, never the search text or the status) and `returned` (a count); for `detail`, `found`, and the Account read as target and subject. A list names no Account; a detail of no Account names none. |

Refusals are boundary records ([below](#boundary-records-what-commits-nothing)). A malformed request,
a read failure, and an authentication refusal write nothing. No email or search text is ever in a
record's context or in a log.

### Dashboard mail (ADR 0107)

Settings → Email writes **service records**, version 1, category `administration`, retention
`administrative`, with the installation as target. None names a host, a port, a username, an
address, a sender, the password, or anything else from the settings, and none names a recipient.

| Action | Written for | What it holds |
| --- | --- | --- |
| `settings.mail.update` | each change's intent, committed durably before the file changes | `changeId`, `fromRevision`, `kind` (`configure`, `update`, `clear` or `confirm`), `password` (`set`, `cleared` or `unchanged`), and which fields changed, as booleans. The key `settings.mail.update:<changeId>` holds one intent per change. |
| `settings.mail.update.result` | each change's result, by the owner's request or by reconciliation (`system`) | `changeId` and `kind`. `succeeded` when applied; `failed` with a reason code when abandoned or discarded. The gate authorizes a file only when the newest applied result names its revision. |
| `settings.mail.test` | each test message, committed durably before the relay is reached (refused when PostgreSQL runs with `fsync` off) | `attemptId`, `source` (`host` or `dashboard`), and the Dashboard settings' `revision` (`none` for host mail): the one revision the message may be sent with. A test whose attempt can't be recorded is not sent. |
| `settings.mail.test.result` | each test message's outcome | `attemptId`, `result` (`accepted` by the relay, which is not delivery to an inbox; `rejected`; `not-sent`; or `unknown`), and a fixed mail error `code` (`none` when accepted; `MAIL_SETTINGS_CHANGED` when the settings changed after the attempt was recorded). `failed`, with the result as its reason code, unless accepted. Durable like the attempt, but best effort: the message may already have gone. |

### Platform encryption's keys (ADR 0081 §10)

Five records, each in the `platform` category, `administrative`, with the installation as target. None
holds a key, a value, or whose data it is. Reading an encrypted value writes none of them
([encryption.md](encryption.md)).

| Action | Written for | What it holds |
| --- | --- | --- |
| `encryption.root.create` | the root key, by the host's command, with the `--operator` label | `version`, `provider` (`local`), and `fingerprint`, which reveals nothing about the key |
| `encryption.key.create` | a domain's first domain key or data key, in the transaction that stores it | `keyId`, `purpose`, `domain`, `dataClass`, `version` |
| `encryption.key.rotate` | a new data key in place of one that reached its limit or a year | the same |
| `encryption.key.unavailable` | a recorded key that cannot be used, once each time that begins (`failed`; the reason code says why) | nothing else |
| `encryption.integrity.failure` | five stored values in one domain failing their integrity check within ten minutes (`failed`) | `domain`, `failures` |

The last two are boundary records: best effort, written after the call that met the failure.

### The operator's terminal reset of an owner's password (ADR 0117)

`pnpm accounts:reset-owner-password` writes three records in its own transaction, each as the
`operator` with authority `operator`, the `--operator` label, the operating-system user, and one
correlation id. Each targets the owner's Account and names it as the subject:

| Action | What it describes |
| --- | --- |
| `auth.password.reset.request` | Better Auth's reset row for the owner. The token stays in the command's process. |
| `auth.password.changed` | Better Auth's password update for the owner |
| `account.password.operator-reset` | The reset: `sessions` (the owner's sessions ended), `resetTokens` (the owner's outstanding reset tokens deleted), and `reason` (`lost-access` or `compromise`) |

The first two are the capture triggers' own actions. Core's writer also accepts them for this
command alone. They describe exactly Better Auth's two writes, so no trigger record names the owner,
an anonymous requester, or the database as the actor. A refused reset changes nothing and records
nothing.

## Table records: the capture triggers

Better Auth writes its own tables, and its statements carry no context, so what it changes is
recorded by triggers on those tables (ADR 0080 §5). So is any out-of-band SQL on the grant and owner
tables.

| Table | Operation | Record |
| --- | --- | --- |
| `ekklesia_core_session` | `INSERT` | `auth.signin`: the Account, the session **row id**, and the client network and kind from the row, which holds only those two (ADR 0081 §1; migration `core:0031_session_client_reduced` lets the kind describe itself). A trigger cannot tell a Better Auth sign-in from a row inserted by SQL. Updates and deletes record nothing. |
| `ekklesia_core_account` | `INSERT`, `DELETE` | `account.signin-method.add` / `.remove`, with the provider id only |
| | `UPDATE` of `password` | `auth.password.changed`. The hash is never copied. Any other update: nothing. The operator's terminal reset (ADR 0117) writes its own `auth.password.changed` as the `operator`, which describes the change, so this trigger stays silent for it. |
| `ekklesia_core_user` | `INSERT` | `account.created`, how `database` |
| | `UPDATE` of `email` / `email_verified` | `account.email.changed`; `auth.email.verified` or `account.email.unverified`. Neither address is copied. Name, image, `updated_at`: nothing. |
| | `DELETE` | `account.deleted`, actor `database` |
| `ekklesia_core_verification` | `INSERT` of a `reset-password:` row, or of a `reset-password-sha256:` row, the form one is stored in since ADR 0121 | `auth.password.reset.request`, with the Account from the row's value. **The identifier, the token or its hash, is never copied.** Anything else: nothing. The operator's terminal reset (ADR 0117) writes its own `auth.password.reset.request` as the `operator`, so this trigger stays silent for its row. |
| `ekklesia_core_grant`, `_platform_owner`, `_platform_owner_bootstrap` | `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE` | `database.change.unattributed`: the table, the operation, and the primary key (none for `TRUNCATE`). Never a column value. **A relationship grant's row** (migration `core:0023_relationship_grants`, ADR 0096 §6) is described only by its owning module's own records: its insert by `grant.relationship.create` naming it, from the module whose namespace its `source_ref` carries, as its creating actor; its revocation, changing nothing else, by that module's `grant.relationship.revoke`, or by an operator's or Core's `grant.revoke` (the start-fresh purge, also for an earlier release's row with no reference); its deletion by `grant.revoke`. No relationship record describes an explicit grant, and an explicit grant keeps migration 0021's rules. |
| `ekklesia_core_device`, `_device_permission`, `_device_pairing_request`, `ekklesia_core_room`, `ekklesia_core_module_state`, `_module_configuration`, `_module_inventory` (migration `core:0017_device_module_audit`, ADR 0086 §4) | `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE` | `database.change.unattributed`, the same way, from a capture function of their own. An update that changes only `last_seen_at` or `updated_at` records nothing. A service record describes its rows by the device, the pairing request, the room, or the module it targets. Since `core:0032_rooms_and_device_names` (ADR 0138 §12), a change to an existing device or room is described only by the record naming what changed: a name by `device.rename` or `room.rename`, a room by `device.move`, a revocation by `device.revoke`, an archiving by `room.archive`. A change of a room's place in the order records nothing. The purge describes pairing-request deletions in its own transaction. A configuration row's key is `<module>:<key>`, the key's name and never its value. |
| `ekklesia_core_role`, `_role_permission`, `_role_assignment`, `_permission_record` (migration `core:0018_roles_permission_records`, ADR 0087 §4) | `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE` | `database.change.unattributed`, the same way, from a capture function of their own. **A service record covers only the exact change it names**: its action, the row's owner, and, where it names them, the permission and the kind of change, so adding one permission to a role never covers another permission or a rename beside it. Every column group an `UPDATE` changes must be named (ADR 0087 §4's table). An update that changes only `updated_at` (or `state_changed_at`) records nothing. **A permission record's return to `active`** (from `dormant` or `pending_review`) is described only by `permission.reactivate` for it, in a session whose `session_user` owns the table, and only if the approved declaration does not widen (migration `core:0020_permission_reactivation`, ADR 0089 §4). The runtime role, a session that `SET ROLE` to the owner, and an owner-owned definer function all leave it unattributed. A role permission's key is `<role id>:<permission id>`. An Account's deletion takes its assignments with it unrecorded by any service, so each is recorded here, as its grants are. |
| `ekklesia_core_account_status` (migration `core:0019_account_status`, ADR 0088 §6) | `INSERT`, `UPDATE`, `DELETE` | `database.change.unattributed`, by Account, from a capture function of its own. A deactivation is left to `account.deactivated` naming that Account, a reactivation to `account.reactivated`, and nothing else names either. A row removed by the Account's own deletion is covered by `account.deleted`. No service updates a row. `TRUNCATE` is refused by the event log's trigger. |

- **Only committed changes.** Each trigger is `AFTER`, `DEFERRABLE INITIALLY DEFERRED`, so it fires
  at commit, inside the writing transaction. A rolled-back write leaves nothing. A committed one
  keeps its record even if its connection dies straight afterwards.
- **Fail closed.** The record is part of the write's transaction: if it cannot be written, the
  write fails. This includes Better Auth's sign-in (ADR 0080 §1; the plan's task 9 states the
  availability tradeoff).
- **Without disclosing an Account.** Only a password-reset request for an address **with** an
  Account writes anything, so during an audit outage only that request fails. The API answers any
  server-side failure of `POST /api/auth/request-password-reset` exactly as Better Auth answers an
  unknown address: the same status, body, and headers. The failed reset row has already rolled back
  with its record, so nothing commits unaudited and no message is sent. One sanitized log line carries
  the request id. `auth-audit.integration.ts` compares known and unknown addresses with the store up
  and refusing writes. Timing in normal operation is a separate, pre-existing gap (issue #188).
- **Exactly one record, per change.** A Core service marks its transaction attributed when it
  appends its service record (`ekklesia.audit_attributed`, transaction-local), and lists the change
  that record describes: its action, target, and subject (`ekklesia.audit_described`). The triggers
  are deferred to commit, so they see the list however the service ordered its statements. A trigger
  stays silent only about a change on that list: a grant by its id, an owner or the bootstrap marker
  by its Account, an identity row by its Account and action. **Any other covered change in the same
  transaction is still recorded**, and a `TRUNCATE` always is.
- **Forged attribution** is a cooperation signal, not a control: the shared role can set the flag
  and the list itself. The verifier's consistency check (`pnpm audit:verify`, Doctor's `audit.integrity`) reports
  grants with no `grant.create` (for a relationship grant, no `grant.relationship.create` either) and
  active owners with no `platform_owner.grant`, as a warning, not a chain problem.
- **Always on.** Every capture trigger is `ENABLE ALWAYS`, fires as a replica, and is checked by the
  sealer and Doctor like the store's own triggers: its full definition, its function, and that
  function's digest, against the release (see *Append-only* below).
- **Not covered yet:** the Stage 2 security tables, as each is created. An Account deleted by SQL
  clears the device rows' `…_by_user_id` references through their foreign keys, and those updates are
  recorded as unattributed: nothing describes them until a deletion service exists (plan task 48). A session deleted by SQL is not recorded (it removes access). A row Better Auth's
  development sign-up creates is recorded as `database`, like any other insert.

## Boundary records: what commits nothing

A failed sign-in, a refused token, or a refused grant change commits nothing, so no trigger sees it.
The API hands these to the **boundary recorder**, which writes each in its own short transaction,
**after** the response:

| Action | When | What it holds |
| --- | --- | --- |
| `auth.signin.failed` | `POST /api/auth/sign-in/email` answered 401, 403 `EMAIL_NOT_VERIFIED`, or 429 | Reason `invalid-credentials`, `email-unverified`, or `rate-limited`; the Account, if the address has one, looked up after the response; the client network and kind |
| `auth.signout` | `POST /api/auth/sign-out` succeeded for a session | The Account and the session row id, read before Better Auth ends it |
| `auth.sessions.revoke` | `POST /api/auth/revoke-session`, `/revoke-sessions`, or `/revoke-other-sessions` succeeded | The same, plus which (`one`, `all`, `others`); never the revoked session's token |
| `auth.token.refused` | Better Auth refused a reset or verification token (`INVALID_TOKEN`, `TOKEN_EXPIRED`) | Purpose (`password-reset` or `email-verification`) and reason (`invalid` or `expired`) only |
| `auth.password.refused` | The password policy refused a new password (ADR 0101 §7): reported once per attempt by the password seam through the identity runtime's hook, never derived from the response. A password Better Auth's own outer bounds refuse (under 15 or over 512 code units) never reaches the seam and is not recorded | The reason class (`length`, `common`, `predictable`, or `compromised`), never the password or anything derived from it; the Account when a reset or change names one; the client network and kind; the correlation id |
| `auth.password.check.degraded` | A password was accepted although its optional breach check degraded, so it was judged by the local policy alone (ADR 0101 §6, §7): reported once per evaluation by the password seam through the identity runtime's hook, including a degraded outcome reused from a host command's handoff. Outcome `failed`, with the cause as its reason | The cause class (`timeout`, `unavailable`, `invalid-response`, or `busy`), never a prefix, a URL, or anything derived from the password; the Account when a reset or change names one; the client network and kind; the correlation id |
| `grant.create`, `grant.revoke`, `grant.expiry.change` (refused) | The grant routes refused the caller (`not-permitted`), named an unregistered permission (`unknown-permission`), or ADR 0076 §6 refused the change (`not-held`, `held-too-briefly`, `administrative-scoped`, `not-peer`; ADR 0091). A scoped delegate's revoke or expiry change of a grant outside their coverage is recorded as `not-permitted` with the grant's id, while they are answered as for a missing grant; anyone's revoke or expiry change of no live explicit grant is recorded as `target-not-found`, with no target, subject, or permission (ADR 0095 §5). Refused at the gate, before the grant is read, no grant id is recorded. A suspended permission's `409` is a conflict, not a refusal, and is not recorded (ADR 0091 §5) | The caller; the grant id and subject for a revoke or expiry change; the permission the caller lacks, for a §6 refusal |
| `permission.dormant.keep` (refused) | The review routes refused a caller without `core.authorization.roles.manage` (`not-permitted`; ADR 0093) | The caller and the permission named: refused at the gate, before it is read, so it is not recorded as the target (ADR 0095 §5) |
| `access.inspect` (refused) | The inspector routes refused a caller without `core.authorization.access.inspect` (`not-permitted`; ADR 0092) | The caller, the Account they asked about, and `view`: refused at the gate, before that Account is established, so it is not recorded as the target (ADR 0095 §5) |
| `role.create`, `role.update`, `role.archive`, `role.unarchive`, `role.assign`, `role.assignment.revoke`, `role.assignment.expiry.change` (refused) | The role routes refused the caller (`not-permitted`), or §6 refused the change (as for grants; ADR 0091). A scoped assigner's change of an assignment outside their coverage is recorded as `not-permitted` with the assignment's id, while they are answered as for a missing one; anyone's change of no live assignment is recorded as `target-not-found`, with no target or subject (ADR 0095 §5). Refused at a gate, before the role or assignment is read, no id is recorded | The caller; the role or assignment, its subject, the role id, and the kind of change, as far as each is known; the permission the caller lacks. A refusal before the body is read knows none of them, so these actions require `roleId` and `change` only of a succeeded record (`optional: "unless-succeeded"`), and name a permission only on a refusal (`permission: "refusal"`) |
| `account.lookup`, `account.directory.read` (refused) | The Account reads' gate refused the caller (`not-permitted`), or the caller's per-Account limit did (`rate-limited`, at most once per Account per rolling hour per limiter; ADR 0097 §2–§3) | The caller only: refused before anything is read, so never an address, a search, or an Account asked about (ADR 0095 §5) |
| `audit.records.suppressed` | A flood bound held records back, or the store was unreachable | Per action and 10-minute window: suppressed and lost counts |

- **Before encryption is activated** (ADR 0083 §2), a failed sign-in for an address with no Account
  is recorded with **no form of the address**: no keyed hash exists yet. The address is read from a
  copy of the request body only to look the Account up, and is never stored or logged. Records
  written now are never retrofitted with a hash.
- **Off the response's timing path.** The recorder returns at once and never throws. The lookup and
  the write run afterwards, one at a time, so a stalled store holds at most one pool connection and
  never delays a response.
- **Flood bounds, per process.** 20 records per (action, client network) per 10 minutes, 1 000 per
  action per hour, and 200 waiting writes. Beyond them, records are counted, and one
  `audit.records.suppressed` record per action and window carries the count.
- **Lost, and counted.** If the store cannot be written, one fixed log line marks the outage, and the
  lost count is carried into the next suppression record. Doctor's `audit.capture` warns when any were
  lost in the last 24 hours.
- **Refused is not lost** (#267). A record the writer refuses, because it doesn't match its action's
  schema, never reached the database: it is a defect in the code that built it. It is not counted as
  lost, and neither starts nor ends an outage. Each is logged, one fixed line naming only its action
  and how many have been refused since the process started, never a value of the record. No record
  holds that count: the suppression record's schema (version 1) has no field for it, and none was
  added.
- **Best effort, by design.** A crash before the write loses the record. ADR 0080 §5 accepts this:
  nothing changed.
- **Session endings are boundary records, deliberately.** A sign-out or revoke deletes session rows,
  and ADR 0080 §5's coverage table, which is exhaustive, records no session `UPDATE` or `DELETE`:
  ending a session removes access, and expiry is not an event. So `auth.signout` and
  `auth.sessions.revoke` are best effort, like the rows above, and are not transactional. A lost one
  is counted. Making them transactional would need a new ADR.
- **Read from outside Better Auth.** Only the status, `Location`, and Better Auth's small JSON error
  code are read, from copies. Better Auth itself is not modified.

## Request correlation

Every request gets a fresh id at the transport boundary (`wrapFetchWithClientAddress`), which
overwrites any `X-Request-Id` a client sent. It is returned as `X-Request-Id` on every response,
including a 404, a preflight, a redirect, and the transport's own 503, written on that 503's log line,
and carried as the `correlationId` of every boundary and service record the request writes. CLI runs
(`bootstrap-platform-owner`, `audit-verify`, `audit-export`, `audit-acknowledge-gap`, `audit-signing-key`,
`audit-suspect-key`) use one id per run. Table records carry the session row
id instead, because Better Auth's statements carry no request.

## Append-only, and what that means here

Every update, delete, and truncate of a record, a link, a checkpoint, a recorded digest, or the
installation identifier is refused by a trigger, and so is any write to the frozen authorization
audit, and any delete or truncate of the sealer's or the audit worker's single row (#219). The one
exception is narrow and exists for the re-baseline after a restore (below): an update that changes
**only** an already sealed record's reader `xid` to `2`, inside the definer re-baseline function. The
`xid` is never part of a record's hash. Every
audit trigger is `ENABLE ALWAYS`, so it also fires in a session that sets
`session_replication_role = replica`.

That stops mistakes, careless SQL, and cooperating code. It does **not** stop the database role that
owns the tables: it can disable, drop, or redefine a trigger, replace a function, or add an object
that undoes one. So one check, `checkSecurityAuditIntegrity` in `core/src/audit/integrity.ts`, runs
in `pnpm doctor`, in `pnpm audit:verify`, and in the sealer before every pass. It compares the
database with **the release's own constants**, which tests hold equal to the migrations, never with
anything the database says about itself (#189):

| Checked | Reported when |
| --- | --- |
| Each expected trigger, on its table | It is missing, is not `ENABLE ALWAYS`, or does not have exactly its released definition: timing, level, events, constraint trigger and deferral, `WHEN` condition, and no column list, arguments, or transition tables |
| The function each trigger runs | It is not **the** audit function in the audit's own schema, compared by identity. A same-named function in another schema does not count |
| Each audit function | Its digest (name, arguments, result, language, security mode, configuration, and body) or its properties (`STRICT`, volatility, kind) differ from the release's; the name the function bodies call resolves on the search path to another function; or another function anywhere has its name |
| The recorded digests (`ekklesia_core_security_audit_function`) | A row is missing, or differs from the release's digest. The table is checked, never trusted |
| Anything else on the audit's tables and every table it captures, and the sealer's row | Another trigger, a rule, or row security |
| The writer's transaction-local flags (`ekklesia.audit_attributed`, `ekklesia.audit_described`, `ekklesia.security_audit_append`, `ekklesia.security_audit_rebaseline`) | A database, role, server, or connection default supplies one, which would silence capture in every session |

On any problem the sealer **stops sealing** and logs one `CRITICAL` line naming each problem, Doctor
fails `audit.capture` and reports the chain as *cannot be relied on* rather than passing it, and
`pnpm audit:verify` exits 1 and names each problem. Names are sanitized identifiers; no definition,
value, or setting's content is ever printed. A clean chain is never taken as evidence that the
protections are intact: records a changed protection let through unwritten were never in the chain.

**Restoring a changed protection.** Preserve the database as it is first (it is the evidence). Then
restore each object Doctor names **from the release's migrations**, never from the database being
checked: recreate a trigger with its migration's `CREATE TRIGGER` and `ENABLE ALWAYS`, recreate a
function with its migration's definition (`CREATE OR REPLACE FUNCTION`), drop what the release does
not install, reset a default (`ALTER DATABASE … RESET`, `ALTER ROLE … RESET`), and restore a recorded
digest from the release's constant. The next pass seals what waited. Core never recreates an object
itself: a protection silently put back would hide that it was changed. Writes made while a protection
was changed are **not reconstructed**, and nothing shows what such a change let through; only an
anchor kept independently (below) can show what was removed.

**A migration that changes an audit trigger or function** changes `EXPECTED_SECURITY_AUDIT_TRIGGERS`
or `EXPECTED_SECURITY_AUDIT_FUNCTIONS` in the same pull request, and records the new digest as
migration 0012 records its own. `security-audit.test.ts` holds the constants equal to the migration
text, and `security-audit-integrity.integration.ts` to a migrated database, so neither can drift.

**What the check cannot do.** It runs inside the database it checks, as a role that can change what
it checks. It detects the changes it looks for, while they are in place; it is not a proof that
nothing else was changed. A superuser can subvert in-database safeguards, including the catalog this
check reads. Separating the database owner from the runtime role is #196 (ADR 0084); independent
evidence of completeness is what anchors provide (below).

**Ownership, security mode, and `EXECUTE` (ADR 0084 P2).** The same check also reports:
- an audit or event-log function not owned by the audit table's owner;
- a function whose `SECURITY DEFINER` state differs from the release's privilege manifest;
- a definer that `PUBLIC` can execute (a NULL ACL counts);
- a definer granting `EXECUTE` to a role the release does not let call it.

A definer runs with its owner's privileges for whoever may call it, so each of these widens what code
can do as the owner. Restore the release's grants with `pnpm migrations:apply`, which reconciles
them, or with provisioning.

The API and the operator commands share **one runtime role** (ADR 0084), or in single-role mode one
superuser. Each module has a login of its own (ADR 0153), which may call no audit function and read no
audit table. The audit worker has a role of its own, the **sealer role** (P4). With
the roles separated (ADR 0084 P2, migration 0016, and P4):
- **Records.** The runtime role appends **only** through the `SECURITY DEFINER` append function,
  with a fixed search path. It cannot insert a record directly (`42501`, the function's validation
  skipped), change or delete one, or update the restore marker directly; restore check A sets it as
  the owner. It can still append a *forged* record through the function, which the sealer seals as
  genuine (ADR 0080 §11).
- **Links, progress, re-baseline, checkpoints (P4).** Only the sealer role inserts links, updates the
  sealer's five progress columns (never the restore marker), and may call the re-baseline and the
  worker's claim and checkpoint functions. The runtime role can do none of these, directly or through
  a definer (`42501`). Between P2 and P4 it could, and through them break the chain, stall sealing,
  force a spurious re-baseline, or record a badly signed checkpoint: each of those probes is now a
  refusal test (`core/tests/security-audit-privileges.integration.ts`).
- **The sealer role** reads the audit's tables and the installation's id, and nothing else: no
  identity, authorization, module, device, or event table. It may call the append function, for
  `audit.restore.detected` and `audit.gap.acknowledge`.

Doctor's `audit.store`, `audit.privileges`, and `audit.worker` say this on every run.

## Sealing

The sealer runs in the **audit worker**, as the sealer role (ADR 0084 P4), one pass every 5 s. The
API seals in its own process only in single-role mode, where its role owns the audit; in a converted
installation it takes no claim and logs that the worker seals. It is built entirely on Core's shared
snapshot-window reader ([snapshot-reader.md](snapshot-reader.md)): its claim (lock namespace
`1_500_000_012`, key 1), generation fencing, windows, cursor, and restore check B. It starts at the
beginning of history, `1:1:`, so its first pass seals the imported rows and everything since.

- **Order.** Records are read window by window, then by `position`. A record committed late by a
  long transaction belongs to a later window and is sealed then, exactly once; it is never skipped,
  and it never delays the others.
- **Atomic batches.** Each batch (at most 200 records, at most 50 batches a pass) inserts its links
  and advances the cursor in one fenced transaction. A crash rolls the batch back whole, and the next
  holder repeats it.
- **One sealer.** Only the holder of the claim seals. Another worker waits and takes over when it
  stops, including when it is killed outright: its lock goes with its connection. A process that lost its claim without noticing cannot record anything: its generation no
  longer matches, and its transaction rolls back.
- **The chain.** `link_hash = SHA-256(prev_link_hash ‖ seq ‖ record_hash)`. The first
  `prev_link_hash` is derived from the installation identifier. `record_hash` is the SHA-256 of the
  record's canonical JSON (RFC 8785), with null fields left out and without the reader's `xid` and
  `position`. `canonical.ts` documents the exact bytes; a test pins a known answer.
- **It stops**, sealing nothing, when a protection has changed (above). Records keep being appended
  and wait, unsealed and counted by Doctor.
- **It re-baselines** when a restore onto another cluster is detected (*Restores*, below).
- **It does not sign.** Checkpoints are the other job of the same worker (next section), with a claim
  of their own. On `SIGTERM` the sealer finishes its pass first, then the signer checkpoints what was
  sealed.
- **Its role, checked first.** Before either job starts, the worker checks the session it connected
  with, not just its URL: the derived sealer role logged in as itself, or, in single-role mode, a
  database never converted to the roles. A wrong role is refused at once; a database not reachable yet
  is retried, and nothing seals or signs meanwhile.
- **The installer's door, next** (ADR 0152 §6, `core/src/audit/worker-door.ts`). While the server's
  installer tries another version, `told/closed` stands in the directory
  `EKKLESIA_MODULE_REQUESTS_DIR` names, which the reference deployment mounts read-only into `audit`. A
  worker that starts then has loaded its key and checked its role. It checks that it could begin
  (`checkSecurityAuditStandby`: the protections, the host's checkpoint file, that the database reaches the
  file's newest checkpoint, and every link after the newest checkpoint) and waits. It takes no claim and
  writes nothing, in the database or on the host, so an update that is undone leaves a history that goes
  on where it was. Once the file is gone it begins, by itself. A worker that is already past the door
  never looks at it again: a module change closes the same door, and the history is kept meanwhile.
- **Readiness.** The worker's container is healthy only while both jobs pass; a sealer stopped on a
  changed protection, or a signer waiting on a restore gap, makes it unhealthy while it stays alive
  (`core/src/audit/worker-status.ts`). Behind the door it is healthy only when it could begin.

## Checkpoints and the signing key

A **checkpoint** names a sealed link (`seq` and its `link_hash`), the time it was made, and, when a
signing key is configured, the key's fingerprint and an Ed25519 signature
(`checkpoint-format.ts`). The signed message is the RFC 8785 JSON of
`{format: "ekklesia.security-audit.checkpoint.v1", installationId, seq, linkHash, at, keyId}`: ADR
0080 §6's tuple, bound to this installation, this format, and this key. A test pins its exact bytes.

**Who holds the key (ADR 0084 §6, #197).** The **audit worker** (`node core/dist/cli/audit-worker.js`,
the reference deployment's `audit` service) is the only process the private key is mounted into. It
loads no module code (a test holds its import graph to that), reads no identity, storage, mail, or
module secret, and reaches only the database. The API never imports the key's loader, never reads its
path, and has neither the key's directory nor the audit directory mounted; the deploy smoke proves the
API cannot reach either. So code running in the API process, a module included, **cannot sign a
checkpoint**.

- **Key file.** PKCS#8 PEM, created by `pnpm audit:signing-key -- create --out <path>` (in the
  reference deployment, `deploy/scripts/create-audit-key.sh`, which runs it in a container with no
  network). It is written exclusively (never over an existing key), mode 600, with its public half
  beside it (`.pub`, mode 644). The worker refuses to start with a key that is missing, a symbolic
  link or not a regular file, readable or writable by group or others, not owned by the worker's
  user, larger than 8 KiB, or not Ed25519, each with a fixed code. It never logs, stores, exports, or
  records the private key.
- **Fingerprint.** The lower-case hex SHA-256 of the 32-byte raw public key. `pnpm audit:signing-key
  -- show` prints it and a `ekklesia-audit-key-v1 <fingerprint> <public key>` line to keep off the
  server.
- **Without a key** (`EKKLESIA_AUDIT_SIGNING_KEY_FILE` empty), checkpoints are recorded unsigned.
  They prove nothing against anyone who can write the database, and Doctor's `audit.checkpoints` says
  so. A key that is **configured but unusable** never silently becomes "no key": the worker refuses to
  start.
- **Registering a key** (`pnpm audit:signing-key -- register --operator …`) records
  `audit.signing-key.register` with the fingerprint and public key. It is **informational**: no
  verifier ever trusts a key because the database names it, since anyone who can write the database
  could register one and re-sign a rewritten chain.

**When.** Each minute the worker checks, and records a checkpoint when the newest is at least 15
minutes old and links were sealed since; when it is a day old, whatever was sealed; at start, when
links are newer than it; and at an orderly shutdown, when links are newer than it. It writes **no
audit record per checkpoint**: the checkpoint row is the record, and a record per checkpoint would
itself be sealed, leaving a new link to checkpoint every time.

**It is not a signing oracle.** Before each checkpoint, the worker re-verifies the chain from its last
anchor (the newest checkpoint in the host's file) to the head it is about to sign: that link must
still be in the database with the same hash, and every link and record after it must recompute. It
never signs a chain that does not, nor one whose protections changed. A rewrite made in the database
is therefore never vouched for by a genuine signature.

**One worker.** A session advisory lock (namespace `1_500_000_013`, key 1) on a connection of its own,
and a generation `ekklesia_core_security_audit_checkpointer_claim()` increments. Checkpoints are
recorded only through `ekklesia_core_security_audit_record_checkpoint`, a definer that refuses a
superseded generation, a link that is not sealed with that hash, and a checkpoint not after the last
one by sequence number and time, or more than ten minutes ahead of the database's clock. The runtime
role can neither insert a checkpoint nor change the claim directly.

**Taking the claim back (#154).** A database restart ends every session, and the claim's lock with
it. The worker does not wait for its next minute's pass to take it back: once the claim's connection
ends or fails, it tries after 1 s, then 2, 4 and 8 s, and every 10 s while the database stays away. So
the claim is held again within seconds of the database's return, and Doctor's `audit.worker` passes
without the worker being restarted. The lock still decides who holds it: a worker that finds another
holding it keeps its usual pass. The sealer's claim needs nothing more, since it passes every 5 s.

## Anchors, and what each proves

| Evidence | What it proves | What it cannot prove |
| --- | --- | --- |
| A **signed checkpoint**, checked against a trusted key | The links it covers were not altered since it was signed: a database-only attacker cannot forge the signature | That nothing was removed after it: whoever deletes the newest records can delete the newest checkpoints |
| A checkpoint kept **only in the database** | Nothing about completeness, however well signed | That the tail is complete, or that the chain was not replaced together with its checkpoints |
| An **unsigned** checkpoint | Nothing against anyone who can write where it is kept | Integrity or completeness |
| The **host's checkpoint file** (`EKKLESIA_AUDIT_DIR/checkpoints.json`) | Completeness up to its newest checkpoint against a **database-only** attacker, if it was not restored from the same backup as the database | Anything against someone who controls this server; anything at all if it was restored with the database. Software cannot tell whether it was, so every report says "unless it was restored from the same backup" |
| A **copy** of the file, an **export**, or a **printed reference**, kept off the server | Completeness up to it against the database **and** this server, while its custody keeps it apart from both | What happened after it was made; what removed records said, unless an export holding them survives |

**Trusted keys** come only from outside the database: this server's public key file
(`EKKLESIA_AUDIT_PUBLIC_KEY_FILE`, written by the worker from the key it holds), `--public-key`, the
keys anchors carry, and a fingerprint given with `--trusted-key` (from the recovery kit or a
printout), which makes a key the database names trusted. A signature that **fails** against a trusted
key is a problem; one by an untrusted key is reported and relied on for nothing.

**Stage 2.5 owns the rest:** generating the key at installation and putting its fingerprint in the
recovery kit, an off-host destination for checkpoint copies, and backup and restore procedures that
keep anchors apart from database dumps. **Off-host anchors** (ADR 0102 §14, slice S7): an
installation with a backup share copies this file to its own anchors repository on the share every 5
minutes when it changes, apart from the database's backups (`deploy/README.md`, *Off-host anchors*).
Doctor's `audit.anchors` reports those copies as the installer recorded them, and says *reported*,
never *verified*. Without them, the host's file is the only anchor Ekklesia keeps by itself, and
`audit.anchors` never passes. **Keep your own** as well, or instead:

- `pnpm audit:checkpoint -- --print` after a week's activity, on paper or anywhere off this server;
- `pnpm audit:export` periodically, stored apart from database backups;
- a copy of `EKKLESIA_AUDIT_DIR/checkpoints.json`, never in the same backup as the database.

**No email is needed** for any of it: signing, the file, verification, and Doctor all run with no
mail configured. Without email, the digest anchor of ADR 0080 §10 (a later task) is simply absent.

## The checkpoint file

`EKKLESIA_AUDIT_DIR/checkpoints.json`: one JSON object (`ekklesia.security-audit.anchors.v1`) with the
installation identifier, the signing keys, and the newest 256 checkpoints. It belongs **outside the
database's backup set**; in the reference deployment it is a host directory mounted into `audit`
(read-write) and `migrate` (read-only), never into `api`.

There is no transaction across PostgreSQL and the filesystem, so the order is fixed instead:

- **Database first, then the file.** A crash between them leaves the file one checkpoint behind; the
  next pass copies the database's checkpoints that verify (signed by this key, over links that
  recompute) into the file. A file **ahead** of the database never comes from a crash: it is evidence.
- **Atomic replacement.** A temporary file beside it, synced, renamed over it, the directory synced. A
  reader sees the old file or the new one. A temporary file a crash left is removed at the next start.
- **Never overwritten with older evidence.** The worker writes only a file whose newest checkpoint is
  newer than the one on disk, and only while it holds its claim.
- **Kept, never deleted.** An unreadable file, one from another installation, and one the database no
  longer reaches are moved into `retained/` under a dated name (a taken name gets a suffix). Ekklesia
  never deletes anything there; Doctor and `pnpm audit:verify` keep reading every retained file.
- **Bounded parsing.** Opened without following a symbolic link, a regular file of at most 1 MiB,
  parsed strictly.

## Verifying

```sh
pnpm audit:verify -- --anchors <file>… [--public-key <file>…] [--trusted-key <fingerprint>…]
# in the reference deployment:
docker compose run --rm -v /path/to/kept:/kept:ro migrate \
  node core/dist/cli/audit-verify.js --anchors /kept/checkpoints-copy.json /kept/printout.txt
```

It recomputes every link and record in one consistent read-only snapshot, a page at a time, checks
every checkpoint in the database and every anchor (this server's file, every retained file, and each
`--anchors` file: a copy of a checkpoint file, an export, or printed reference lines), and reports by
sequence number:

| Finding | Meaning |
| --- | --- |
| **altered** | a record no longer matches its link's hash |
| **missing** | a link's record is absent (no pruning exists yet, so nothing explains an absence) |
| **removed or reordered** | a `seq` gap, a link that does not follow its predecessor, or a link whose own hash does not recompute |
| **rewritten** | a checkpoint or an anchor disagrees with the link it names, or a signature fails against a trusted key |
| **truncated** | a checkpoint or an anchor names a link beyond the head: links up to **at least** that number existed. A lower bound, never an inventory |

**One state per stretch of history**, exactly ADR 0080 §6's three:

- **Verified through N**: an anchor signed by a trusted key matches link N, and nothing before N is
  wrong. The report names the anchor and what it is, and is not, independent of; the host's own file
  is always "on this server only … unless it was restored from the same backup".
- **Problem found**, from the first finding on.
- **Completeness cannot be established**: after the newest matching anchor, and for the whole history
  when no anchor matches, when checkpoints are unsigned, or when the only signatures are in the
  database. The summary is never better than its weakest stretch.

It also reports unsealed records, the state of the protections, a pending restore, and every restore
the audit recorded, with its acknowledgement. It exits 1 on any problem or an anchor it could not
read, and records one `audit.verify.failed` (action version 3: the five finding counts, the number of
changed protections, whether a restore is pending, and the legacy rows not imported; counts and one
boolean). An anchor reaching beyond the head records `audit.restore.detected` once. Both are best
effort. Doctor's `audit.integrity` and `audit.checkpoints` run the same verification, with this
server's evidence, for chains up to 100 000 links.

## The export and the standalone verifier

```sh
docker compose run --rm -T migrate node core/dist/cli/audit-export.js --out - --operator "Name" > audit.jsonl
node core/dist/cli/audit-verify-export.js audit.jsonl --public-key signing-key.pub --anchors kept.json
```

- **The export** (`ekklesia.security-audit.export.v1`, JSON Lines; `export-format.ts` documents it) is
  the whole chain: a header, the signing keys the installation names, every checkpoint, one line per
  link with its record in the exact canonical form its hash covers, and an end line whose counts
  expose a file cut short. It is one consistent snapshot, and records `audit.export` (counts only) in
  the same transaction, so a failed export records nothing. Host-only: there is no HTTP route, reader
  permission, or redaction yet (ADR 0080 §9, a later slice). It holds what records hold (identifiers,
  never secrets or content) and is written with mode 600.
- **The standalone verifier** needs no running service, database, credential, signing key, or
  environment: its whole import graph is thirteen of Core's files and Node's own modules (a test
  holds it to that), so those files can be copied anywhere with Node 24. It trusts no key the export
  names; give it `--public-key`, `--trusted-key`, or an anchor carrying one. Exit status: 0 verified,
  2 completeness cannot be established, 1 problem found or an unreadable export or anchor.
- **Lines** (#274): **LF (U+000A) alone ends a line.** U+2028 and U+2029 are ordinary characters
  inside a JSON string, never line ends.
  - **Writing:** an export written now carries them as their JSON escapes (`\u2028`, `\u2029`), so
    other line-oriented tools read it safely too. The escapes are representation only: a record parses
    to the same value, so its canonical form, its hash, every link, every checkpoint, and every
    signature are what they were, and the format stays version 1.
  - **Reading:** an export written before carries them raw, and verifies unchanged: it is never
    rewritten. `core/src/audit/export-lines.ts` is the one reader, for the standalone verifier and
    for an export given to `pnpm audit:verify --anchors`:
    - **CR:** a CRLF's CR is dropped, and so is a CR ending the file; any other CR refuses the line.
    - **The bound:** 1 MiB per line, its LF and a CRLF's CR not counted, enforced as the bytes
      arrive, so a file is never loaded whole and a line that never ends is refused at once.
    - **Strict UTF-8:** a malformed sequence refuses the line, never becoming U+FFFD. Inside a
      hashed record it used to be reported as that record *altered*; the whole file is now refused
      as malformed. Either way the export doesn't verify.
    - **Blank lines** are skipped, and the final line needs no LF, as before.

    A refused line is `export-line-invalid` or `export-line-too-large`: the verifier says the export
    can't be verified, and `audit:verify` names the anchor as not used.
  - **Before #274** the readers used Node's `readline`, which also ended a line at a lone CR, U+2028,
    and U+2029, and decoded with substitution. So an export holding either separator couldn't be
    verified, nor used as an anchor when one appeared by its first link. A malformed byte in a link's
    retention class, which no hash covers, became U+FFFD and was accepted. A real export written
    before (`core/tests/fixtures/security-audit-export-586380d/`) verifies byte for byte.

## Restores

**Onto another PostgreSQL cluster** (a logical dump restored elsewhere): restore check A, embedded in
the append function, sets a durable marker when an appending transaction is already visible in the
sealer's latest snapshot; check B runs before every window. Either stops ordinary sealing. Appends
continue. Then the sealer **re-baselines**, automatically, as ADR 0075 §3 decides for the event log:

1. **One bounded sweep:** in batches of 200, every committed record with no link is sealed, by
   `position`: the restored records the old cluster had not sealed, and any appended since.
2. **One `REPEATABLE READ` transaction** seals what is left and calls
   `ekklesia_core_security_audit_rebaseline`, a definer fenced by the sealer's generation. It refuses
   unless a restore was really detected and nothing visible is unsealed, rewrites every record's
   reader `xid` to `2`, restarts the cursor at that transaction's snapshot, clears the marker, and
   records `audit.restore.detected` (evidence `cluster`).
3. A record committed by a transaction still running during that step keeps its real id and is
   sealed by the next window, exactly once. Nothing restored is skipped or sealed twice, and no hash
   changes. A real fresh-cluster restore tests all three (`security-audit-restore.integration.ts`).

**From an older backup onto the same cluster**, or any restore that keeps transaction ids moving
forward: the restored chain is internally consistent, so no transaction-id check can see it (#197).
**Only an anchor newer than the restored head shows it**:

- The audit worker finds its host file ahead of, or disagreeing with, the database. It records
  `audit.restore.detected` once (evidence `anchor`: the restored head, the anchor's sequence number
  and time, where the two last agree, and how many links at least are missing), and **stops signing**.
  Sealing continues in the API, so new records are not lost.
- `pnpm audit:verify` reports the range as *truncated* (or *rewritten*), as a lower bound, and records
  `audit.restore.detected` for any `--anchors` file ahead of the head. What the missing records said is
  not known unless an export holding them survives.
- Doctor's `audit.checkpoints` fails, naming the record.
- An operator who has understood it acknowledges it, **where the audit directory is writable** (the
  reference deployment's `audit` service):
  `pnpm audit:acknowledge-gap -- --record <id> --reason restored-from-backup|investigated|other
  --operator <label>`. That records its own `audit.gap.acknowledge` (the reason is a code: free text
  waits for sealed justifications, task 52) and writes a marker on the host,
  `EKKLESIA_AUDIT_DIR/acknowledged/<record id>.json`, naming that record. **Both are required.** A row
  in the database alone counts for nothing, because anything holding the database role, an in-process
  module included, could append one; the marker can be written only by someone who can write the
  audit directory, which the API cannot. Each run records its own acknowledgement, so an earlier row,
  forged or not, can neither take its place nor lend its reason.
- Acknowledging **erases nothing**: the worker moves its file into `retained/`, where it is still
  read, and resumes from the database's head; `pnpm audit:verify` still reports the range as *problem
  found*. The worker resumes after any acknowledgement, so new evidence is never lost.
- **An acknowledgement covers only an expected truncation** (ADR 0102 §15). Doctor decides it by
  **position**, against the database's head when the restore was found (the record's
  `databaseHead`):
  - a finding **after** that head is the range the restore lost: that gap's failure becomes a
    warning;
  - a finding **at or before** it is a link the restored database already had, which the anchor saw
    differently: the restored history is not the history the anchor saw. It stays a **failure**,
    shown as acknowledged but unresolved. So does a signature that fails against a trusted key, and
    any integrity failure.

  Position decides, never the finding's kind: links written after the restore reuse the lost
  sequence numbers, so a lost checkpoint reads *truncated* at first and *rewritten* once the chain
  grows past it. An acknowledgement covers its own anchor only, the file whose newest checkpoint is
  the one the record names, by sequence, time **and** link hash (the record's idempotency key holds
  its first 16 hex digits): a later file that ends at the same sequence, or any later contradiction,
  fails again.
- **A later restore check and history an earlier restore lost** (ADR 0122). After a takeover that
  continued in the same repositories, the old host's anchors copies still hold the checkpoints the
  takeover lost, and the new host reuses their sequence numbers. `audit-verify --restore-check`
  compares such a copy only through that takeover's head when the restored database records the
  takeover (`audit.restore.detected`, unique per anchor checkpoint, with a `restored-from-backup`
  acknowledgement) and the signed copies bear it out: no restore recorded before it with a later head;
  every copy ending at its anchor holds the same checkpoints past the head, under a key the
  verification trusted, none matching the restored chain; and a copy outside them verifies the chain
  through both records. Such a copy records no gap, even while it is still ahead of the head: its gap
  was the earlier restore's. A copy holding anything else past the head is compared whole, and
  everything at or before any restore's head counts as before (`securityAuditAbandonedBranches`,
  `readSecurityAuditRecordedRestores`).
- **The command classifies the gap for every reason** before it records anything. It compares the
  gap's own anchor with the database's links at or before the recorded head, and each signature with
  this server's public key, as the audit service's database role. The result is one of:
  - *matches*: every checkpoint at or before the head matches, and at least one was compared;
  - *no overlap*: the anchor holds nothing at or before the head (a restore that lost more than the
    file keeps). No disagreement was observed, but **no matching history was verified either**: it is
    never proof on its own that the history matches;
  - *disagrees*: a checkpoint at or before the head differs, the file is another installation's, or a
    signature fails against a trusted key.

  `--reason restored-from-backup` asserts the expected truncation, so it is refused, recording
  nothing, unless the result is *matches* or *no overlap*. `investigated` or `other` are still
  accepted, so the worker can resume.
- **The checked classification is recorded on the host**, beside the marker:
  `acknowledged/<record id>.<acknowledgement id>.json`, created exclusively, one per acknowledgement.
  It names the acknowledgement, the anchor checkpoint, the head and the result. Like the marker, only
  someone who can write the audit directory can write it, which the API cannot; a reason or time in
  the database is never enough. The worker never reads it. It is written **before** the
  acknowledgement commits: if it can't be written, nothing is recorded, so a disagreement found is
  never left unrecorded beside an earlier match.
- **What Doctor decides from it.** A recorded *disagrees* fails, whatever else is known. When the
  anchor is on this server and the chain was verified here, Doctor classifies the gap itself, by
  position. Otherwise it can't: the anchor is on no file here (a gap `pnpm audit:verify` recorded
  from a file it was given), or the chain was too long to verify, or verification was skipped. Then
  only a recorded *matches* or *no overlap* makes the gap a warning, and Doctor says which. An
  acknowledgement with none, including every acknowledgement made before this release, stays a
  **failure**, acknowledged but unresolved, until the gap is acknowledged again with the anchor
  file. Unavailable verification never downgrades a gap on its own.
- **Doctor reads everything a restore's verdict depends on** (#59, before slice S8). A restore
  from a backup a day or more old must be able to reach `READY` with its expected truncation, so
  none of these is capped:
  - **every finding each anchor shows.** `pnpm audit:verify` still lists at most 100 findings,
    and an anchor shows one per lost checkpoint. But each anchor's report counts all of its own
    findings and where each starts, and Doctor classifies every one of them from that, by position.
    An anchor holds at most what its file holds, so this is bounded by the anchors given, never by
    the history's length. Findings no anchor accounts for come from the store's own checkpoints,
    which no acknowledgement covers, and fail;
  - **every acknowledgement of each restore record,** so a later acknowledgement's checked match
    counts, however many came before it. Every classification recorded for the gap is read too,
    whichever acknowledgement it names: a *disagrees* fails the gap, and so does a classification
    file that can't be read, or one that names another anchor or head. Only a match bound to one of
    the gap's own acknowledgements can make it a warning;
  - **every marker and classification file** in `acknowledged/`. When `acknowledged/` exists but
    can't be read (permissions, not a directory, an I/O error), no acknowledgement counts as
    checked. Only an absent `acknowledged/`, which holds nothing yet, reads as empty;
  - **every restore record,** in pages of 50, newest first. If the audit holds more than Doctor read,
    because one was recorded while it read, `audit.checkpoints` fails; run Doctor again.
- **A gap `pnpm audit:verify` recorded from a file it was given** (`--anchors`) names that file's
  newest checkpoint. After a restore onto a host rebuilt without its audit directory, no file here is
  that anchor, so give the same files to the acknowledgement with `--anchors` (and `--public-key`, as
  `audit:verify` takes them). Acknowledging again reclassifies an older acknowledgement: the marker
  stays as it was, and the new acknowledgement's classification is its own.
- **An earlier restore's acknowledgement, after a restore onto another host** (#240). A backup
  carries the database, never the audit directory. So when a run of an installation that was
  restored before is restored onto another host, or as another instance, the database holds the
  earlier acknowledgement and the new host has no marker for it, and Doctor fails it as
  acknowledged in the database only. `pnpm audit:acknowledge-gap -- --acknowledged-elsewhere
  --reason restored-from-backup --operator <label> --anchors <files>` acknowledges again, on this
  host, every anchor gap the database holds acknowledged with no acknowledgement of it marked here,
  one after another, each exactly as `--record` would: checked against its anchor among the files
  given, and refused, recording nothing, unless it is an expected truncation. Only
  `restored-from-backup` is accepted with it, and only a gap every earlier acknowledgement of which
  was `restored-from-backup` is made again: one an operator acknowledged as `investigated` or `other`
  records a decision the command does not make for them, so it is named ("Left for an operator"),
  with nothing recorded or marked, and Doctor reports it until an operator acknowledges it here. A
  gap the database never acknowledged stays open, and a gap already marked here is left as it is,
  so on the host that made the acknowledgements it records nothing. The installer's restore runs it in the audit service right after its check, with
  the same anchors copies, whatever the result; a gap it cannot check stops the restore before
  anything starts.
- **One limit of the position rule:** links written between the restore and the worker's first pass
  count as at or before the recorded head, so a lost checkpoint among them reads as a disagreement.
  The rule fails closed; let the audit worker run its first pass before anything writes.

**With no newer anchor**, Ekklesia cannot tell whether anything was lost: the report is *completeness
cannot be established*, never *verified*. A host file restored from the same backup as the database
would match it, and no software can tell; that is why every report qualifies the host file, and why
anchors must be kept apart from database backups.

**Before reopening a restored installation:**

1. Make sure the API has run long enough for the sealer to re-baseline, if the restore was onto
   another cluster (`pnpm doctor`: `audit.sealing` passes).
2. Run `pnpm audit:verify -- --anchors …` with **every** anchor you hold: printed references, exports,
   copies of the checkpoint file kept off the server.
3. Read the result. *Truncated* means records were lost: decide what that means for the church, then
   acknowledge the gap. *Completeness cannot be established* means nothing you hold covers the end of
   the history; say so in your records of the restore.

**Backups** contain the audit like any other table. The key's directory and the audit directory must
**not** be in the database backup: back the key up as its own item, and keep anchors apart from both.

## A signing key suspected exposed

After a compromise recovery (ADR 0102 §15) the old host's signing key is replaced, but whoever took it
can still sign checkpoints, with any time they choose. `pnpm audit:suspect-key` records that the key
is suspected exposed from a time *T* (ADR 0080 A8's necessary part, slice S12-2):

```bash
pnpm audit:suspect-key -- --key <fingerprint> --from <time> --operator <label> [--evidence <file>…] [--public-key <file>…]
```

- `--key` is the replaced key's fingerprint, and `--from` is *T*: the earliest time its exposure is
  suspected, in ISO 8601 with its zone (`2026-12-01T09:30Z`).
- `--evidence` gives copies of the checkpoint file kept off the host from before *T*: the anchors
  copies in a backup share snapshot taken before *T*, the offsite copy's version from before *T*, or a
  file a reviewer kept. Each is read once, through one descriptor: the SHA-256 recorded is of the very
  bytes that were parsed and checked, and the path is never opened again. Every checkpoint of the key
  in it is checked against the key's public half (from the file's own keys, this server's checkpoint files, or
  `--public-key`). A failing signature, or a checkpoint of the key made at or after *T*, refuses the
  command and records nothing: the file is not from before *T*, or *T* is wrong. *T* is used for that
  check alone. With no evidence, none of the key's checkpoints is relied on.
- It runs in the `audit` service, which alone writes the audit directory. It appends
  `audit.signing-key.suspect` (the operator, the key, *T*, and how many evidence files and held
  checkpoints) and, before that commits, writes the marker, `suspect-keys.json`, beside the checkpoint
  file. If the marker cannot be written, nothing is recorded.
- **One marker update at a time.** The transaction takes a lock first and holds it until it commits:
  under it, the marker is read again as it is then, this key's entry merged in, and the file
  replaced. Two overlapping runs therefore update it one after the other, and neither entry is lost.
- It refuses the key this server signs with (replace the key first, so that the audit worker signs
  with the new one), a marker it cannot read (restore it from the audit directory's backup first), and
  a marker of another installation. Marking the same key again replaces its entry, evidence and all.

**What the marker changes.** `pnpm audit:verify` and Doctor apply this server's marker, never the
database: a checkpoint signed by a suspect key, in the database or in an anchor, is relied on only
where the marker holds that exact checkpoint, every field equal. Any other is *signed by a suspect
key* and proves nothing, as an untrusted key's does, whatever time it carries; an anchor that holds
only such checkpoints is not relied on. A checkpoint's own time never decides.

- **A record in the database alone counts for nothing.** Anyone holding a database role can append an
  `audit.signing-key.suspect` record; one the marker does not name changes nothing, and `audit:verify`
  and Doctor name it as a warning.
- **A marker that cannot be read** fails `audit:verify` and Doctor: the key would otherwise be relied
  on again.
- **The standalone export verifier reads no marker.** To verify an export of such an installation
  elsewhere, give it only the keys you trust (`--public-key`).

## Doctor

| Check | Pass | Warning | Failure |
| --- | --- | --- | --- |
| `audit.checkpoints` | The newest checkpoint is signed by this server's key, recent, and the file agrees with the database; a note names each key the marker records as suspect, with how many of its checkpoints were relied on | Unsigned, no public key to check against, signed by another key, no checkpoint or a stale worker, no file, a file behind the database, an acknowledged gap's expected truncation (findings after the head the restore left, or a checked classification where Doctor cannot classify it), an `audit.signing-key.suspect` record this server's marker does not name, or a marker of another installation | An anchor ahead of or disagreeing with the database not yet acknowledged, an acknowledged gap's anchor disagreeing at or before that head, a recorded *disagrees*, or an acknowledgement Doctor cannot classify that was never checked (each acknowledged but unresolved), a signature failing against a trusted key, a suspect-key marker that cannot be read, or this server's own key recorded as suspect |
| `audit.anchors` | Only with off-host anchors (ADR 0102 §14): the installer reports a copy holding every checkpoint older than 30 minutes, and the operator confirmed the storage's deletion protection, so the copies are independent of this server. It says *reported*: Doctor never reads the repository | Off-host anchors with none copied yet, behind, or with that protection unconfirmed; without them, always, saying what is verified and against what, or that nothing is | — (reduced assurance never stops the platform) |
| `audit.privileges` | The API's role can modify no audit table, and can call none of the sealer's functions (ADR 0084 P4) | The role owns the audit: single-role mode (D6) | The role can write any audit table or call the re-baseline, claim, or checkpoint function (`database.privileges` names each grant); or it owns a converted installation's audit (the owner role, or a superuser in recovery mode) |
| `audit.worker` | The sealer's and the audit worker's claims are both held by the sealer role (in single-role mode, the one role) | A claim nobody holds: the worker is stopped or cannot connect; records wait | A claim held by another role: an earlier release's API, or a session holding the lock to stall sealing |

`audit.sealing` also fails when the sealer's row is missing (#219): the append function then refuses
every audited change, sign-ins included, because restore detection cannot run.

## Upgrade and rollback

- **Upgrade:** apply migrations as usual. The import is part of the migration, so it runs only when
  an operator applies it. On first start the sealer seals the imported rows.
- **The earlier-release tests** (`core/tests/earlier-release-00NN.integration.ts`) each run the
  release before migration 00NN, with its own built code (`EKKLESIA_EARLIER_CORE_DIST` at that build's
  `core/dist`), against a database this release migrated **through 00NN only**. Later migrations are
  applied by the test's roll-forward, so a later release's objects never reach what the earlier code is
  checked against. Each runs only against the build it was written for, and is skipped otherwise,
  including in CI. Before task 15a, the 0017 and 0018 tests migrated to the latest migration, and
  had failed since 0019's session trigger (found while adding 0020).
- **Historical since 0023 (task 18c):** the 0018, 0020, 0021, and 0022 tests, and the management-
  restored test, run the current release's permission-record code against a database without
  migration 0023, which that code now needs (ADR 0096 §9). They skip themselves in the current tree.
  `pnpm test:historical-compatibility` runs each as it was, pinned to its source revision (the last
  `main` before 0023, `0d8fd13`) and its own earlier-release build
  ([testing](testing.md#historical-compatibility)). The 0017, 0019, 0023, 0024, and 0025 tests still
  run in the current tree.
- **Migration `core:0015_security_audit_checkpoints`** (task 12) is additive: the checkpoint table, the
  worker's claim row, the checkpoint, claim, and re-baseline functions, refusal triggers on the
  sealer's and the claim's rows, the records' split refusal triggers, and the append function's
  missing-row refusal (#219), with their digests. Create the key and the audit directory, and start
  the `audit` service (`deploy/README.md`); until it runs, Doctor warns that there is no checkpoint.
- **Migration `core:0017_device_module_audit`** (task 13, ADR 0086) is additive:
  - the inventory and baseline tables;
  - the device and module tables' capture function, its triggers, and its digest;
  - the baseline and its one record.

  The release's manifest grants the runtime role the inventory, and the baseline read-only.

  **Shown with the earlier release's own code** (pre-PR `main`, `2a33624`), against a database
  migrated and provisioned by this release, by `core/tests/earlier-release-0017.integration.ts`. Run
  it with `EKKLESIA_EARLIER_CORE_DIST` pointing at that commit's built `core/dist`; without it, it is
  skipped.
  - **Its code's writes are recorded.** Every pairing, approval, claim, revocation, module decision,
    and configuration change it makes is recorded by 0017's triggers as `database.change.unattributed`,
    including after its own provisioning. Nothing changes unrecorded.
  - **It keeps sealing.** Its protection check passes, because it checks only what it knows, and its
    sealer seals.
  - **Its Doctor is not ready.** It fails `database.privileges` and `database.owner-rights`, naming
    the objects it does not know.
  - **It cannot migrate.** Its `migrations:apply` refuses (`MIGRATION_UNKNOWN_APPLIED`) and changes
    nothing.
  - **Its provisioning** revokes the runtime role's grants on the two new tables, which its code never
    uses. This release then cannot reconcile the inventory or read the baseline until it rolls
    forward.
  - **Rolling forward** with this release's `migrations:apply` restores the manifest exactly. Every
    role and integrity check passes, every record is sealed, and the chain verifies. The decisions the
    earlier code made have no `module.enable`/`.disable`, so the consistency check counts them, as it
    should.
  - **Recovery** is to roll forward, or to restore the backup taken before the upgrade.
  - **0017's checksum changed** while this PR was open. A database that applied an earlier draft
    refuses this one (`MIGRATION_CHECKSUM_MISMATCH`); none was released.
- **No migration, two new actions (task 19a, ADR 0097 §5, §16):** `account.lookup` and
  `account.directory.read`, service records written by the runtime role. No migration, no new
  object or privilege, and no digest changes; `accounts` and `access` become reserved module ids.
  - **Shown with the earlier release's own code** (pre-PR `main`, `8e72493`, which has every
    migration this release has) by `core/tests/earlier-release-account-reads.integration.ts`. This
    release writes every succeeded and refused shape of both actions; then the earlier release
    runs:
    - **Its protection check passes,** with no problem.
    - **Its sealer seals** every record, the new actions included: a record is sealed and checked by
      its hash, not by its action's catalog entry.
    - **Its verifier finds the chain intact** and consistent, with nothing unsealed.
    - **This release continues:** nothing is left to seal, and no record holds an address.
  - It runs only with `EKKLESIA_EARLIER_CORE_DIST` at that build's `core/dist`, and skips otherwise
    ([testing](testing.md#earlier-release-account-reads)).
  - **Rolling back** loses the routes, the reads' limits, and the reservation; the records stay, and
    the earlier release keeps verifying them. Its Dashboard parses Settings as before.
- **No migration, one new action (task 18b, ADR 0095 §3):** `permission.management.restored`, and a
  new permission's held scope type (an `INSERT` with a pending declaration, attributed by
  `permission.registered`).
  - **Shown with the earlier release's own code** (pre-PR `main`, `9f52c9b`, which has every
    migration this release has), by `core/tests/earlier-release-management-restored.integration.ts`.
    This release writes a held permission's records and a reactivation's restoration record; then
    the earlier release runs:
    - **Its protection check passes,** and **its sealer seals** every record, the new action
      included: a record is sealed and checked by its hash, not by its action's catalog entry.
    - **Its verifier finds the chain intact** and consistent, with nothing unsealed.
    - **Its start leaves the held type pending:** it approves nothing pending.
    - **This release continues:** its start changes nothing, every check passes, and nothing is
      unattributed.
  - **Audit compatibility is not authorization compatibility.** The suite proves the earlier
    release reads, seals, and verifies the new records, nothing more. Rolling back removes the hold,
    the owner rule, and confirmed listings: a permission it records first approves its whole
    declaration, and a grant at a type no installed module owns counts again under it. It never
    writes the new action itself. Assess scoped authorization and the module inventory before
    rolling back (`deploy/README.md`, *Rolling back*).
- **Migration `core:0029_installation_time_zone`** (ADR 0142) is additive: two columns on the church's
  identity row, under the privileges the row already has. No function, no trigger, no capture, and no
  digest: a change is described by its service record, `settings.identity.update` with the field
  `time-zone`, in the same transaction.
  - **Shown with the earlier release's own code** (pre-PR `main`, `0ad5369`) by
    `core/tests/earlier-release-0029.integration.ts`: it runs, reads and saves the church's name, seals
    and verifies this release's records, passes its role checks, and leaves the time zone alone. It
    cannot migrate (`MIGRATION_UNKNOWN_APPLIED`). Rolling forward applies nothing new and loses nothing.
- **Migration `core:0032_rooms_and_device_names`** (ADR 0138 §12) adds the rooms table with its capture
  and its privileges, and replaces migration 0017's capture function, recording its new digest. A
  change to an existing device is now described only by the record naming what changed, where before any
  service record about the device in the same transaction described it. A record's target may be a
  `room`. The migration keys the names of the devices there are, with their capture lifted for that one
  statement: it changes no name, and the run's own `migrations.apply` records it. A history the release
  before sealed keeps every link exactly.
  - **Shown with the earlier release's own code** (pre-PR `main`, `3ff57ef`) by
    `core/tests/earlier-release-0032.integration.ts`:
    - **It runs.** It lists screens under the names they have now, and pairs and revokes them. One it
      pairs holds no key; where it took a name another has, this release asks for a new one.
    - **Its protection check fails** on the replaced function (`function-changed`, `digest-changed`), so
      **its sealer stops** until rolling forward. Its verifier finds the chain intact, the room records
      included.
    - **Its Doctor** fails `database.privileges` and `database.owner-rights`, naming the rooms table,
      which its manifest doesn't know.
    - **It cannot migrate:** `MIGRATION_UNKNOWN_APPLIED`.
    - **Rolling forward** applies nothing new. Every check passes, every record is sealed, and nothing
      either release did is unattributed.
- **Migration `core:0025_installation_identity_branding`** (ADR 0102 §9, slice S4a) is additive: two
  tables for the church's name and branding, each seeded with one row, and their privileges (the
  runtime role reads and updates them, and can't insert, delete, or truncate). No function, no
  trigger, no capture, and no digest: a change is described by its service record,
  `settings.identity.update`, in the same transaction. A history the release before sealed keeps
  every link exactly.
  - **Shown with the earlier release's own code** (pre-PR `main`, `c144ed6`) by
    `core/tests/earlier-release-0025.integration.ts`:
    - **It runs,** creates Accounts, and reads nothing 0025 added.
    - **Its protection check passes, and its sealer seals and its verifier verifies** this release's
      `settings.identity.update` records.
    - **Its Doctor** fails `database.privileges` and `database.owner-rights`, naming the two tables,
      which its manifest doesn't know.
    - **It cannot migrate:** `MIGRATION_UNKNOWN_APPLIED`.
    - **Rolling forward** applies nothing new. Every check passes, every record is sealed, and the
      church's name, logo, and sidebar choice are as they were set.
- **Migration `core:0024_account_identifier_alignment`** (#273, step 273e, ADR 0100 §8) refuses a
  database whose encoding isn't UTF8 before anything else, changing nothing. It adds the creation rule
  for new Account identifiers, `ekklesia_core_user_identifier_creation_rule`, a `BEFORE INSERT`
  trigger with its plain function `ekklesia_core_account_identifier_creation_rule()`, and replaces the
  event-capture functions of migrations 0013 and 0019 with only their identifier condition changed.
  It records all three digests, lifting the digest table's refusal for those statements only. It
  changes no Account, credential, session, authorization, event, delivery, or audit record
  (`core/tests/account-identifier-alignment.integration.ts` compares every Core table's rows before
  and after, each populated, the run's own `migrations.apply` record apart), and adds no privilege. A
  history the release before sealed keeps every link exactly
  (`core/tests/earlier-release-0024.integration.ts`). This release's sealer refuses a database
  without 0024, as every release refuses one it didn't migrate (#189).
  - **Shown with the earlier release's own code** (pre-PR `main`, `586380d`) by
    `core/tests/earlier-release-0024.integration.ts`:
    - **It runs,** and its Better Auth creates Accounts as before: their generated identifiers meet
      the rule. A direct insert outside the rule is refused, whichever release runs. Its changes to a
      legacy Account are captured by the corrected functions.
    - **Its protection check fails** on the two replaced functions (`function-changed`,
      `digest-changed`) and on the creation rule, a trigger on a protected table it doesn't know
      (`trigger-unexpected`), so **its sealer stops** (`integrity-failed`) until rolling forward. Its
      verifier finds the chain intact.
    - **Its Doctor** fails `database.owner-rights`, naming the creation rule's trigger and function
      as objects Core doesn't ship, and can't establish the capture finding (a function that is
      neither the released one nor the one it expects). Its `database.privileges` passes.
    - **It cannot migrate:** `MIGRATION_UNKNOWN_APPLIED`.
    - **Rolling forward** applies nothing new. Every check passes, every record is sealed, and the
      capture finding has retired.
- **Migration `core:0030_module_transaction_functions`** (ADR 0153 §4) is additive: one table of the
  scope types that installed modules declare, which the API writes when it starts, and fourteen
  functions, Core's part of a module's transaction, with their digests
  (`EXPECTED_MODULE_FUNCTIONS`). A relationship grant is written and recorded by them instead of by
  SQL from the API; the records are the same. Modules' logins may execute the five forms for them. The
  three that take a module's id serve single-role mode, and no other role may execute them.
  - **Apply it before starting this release:** an image started before it runs, but its startup
    comparison fails, logs, and retries until the migration is applied. Until then modules can't give
    or take back access, and an event handler that asks for an Account's state fails and is retried.
  - **Shown with the earlier release's own code** (`main` before this migration, `2a463c0e`; run by
    hand):
    - **It runs** and is ready, and every change its start makes is described.
    - **Its checks.** Its protection check passes, because it checks only what it knows. Its Doctor
      fails `database.privileges` and `database.owner-rights`, naming the new table and functions.
    - **It cannot migrate:** `MIGRATION_UNKNOWN_APPLIED`, nothing changed.
    - **Rolling forward** applies nothing new. Every check passes, and nothing is unattributed.
- **Migration `core:0023_relationship_grants`** (task 18c, ADR 0096) adds the permission records'
  relationship-grant flag (`approved_relationship_grantable`, false for every existing record, and
  `pending_relationship_grantable`), lets a grant's creating and revoking actor be a `module`, and
  indexes relationship grants by reference. It replaces two capture functions, migration 0021's for
  grants (a relationship grant described only by its module's own `grant.relationship.*` records)
  and migration 0022's for permission records (the flag only narrowed by a reactivation, taken
  exactly from the pending declaration by an acceptance, and otherwise only cleared), and records
  both digests. It adds no privilege. Two actions are new, `grant.relationship.create` and
  `grant.relationship.revoke`, with the module as actor; `permission.declaration.accept` gains a
  version 2 that says whether it approved the flag. (`permission.reactivate` cannot carry it: it is
  at the store's 16 metadata keys, and a reactivation never approves the flag.) The operator's
  recovery commands need 0023.
  - **Apply it before starting this release:** this release's evaluator reads the flag with every
    decision, so an image started before 0023 fails every decision closed (a sanitized `503`), and
    its startup comparison fails, logs, and retries until the migration is applied.
  - **Shown with the earlier release's own code** (pre-PR `main`, `3044fe1`) by
    `core/tests/earlier-release-0023.integration.ts`:
    - **It runs.** Without the module mount, the module's permissions go dormant; every approved flag
      stays as it was, and a pending flag, which it does not know, is left where nothing reads it.
      Every change its start makes is described.
    - **Its protection check fails** on the two replaced functions (`function-changed`,
      `digest-changed`), so **its sealer stops** until rolling forward. Its verifier finds the chain
      intact, the relationship records included, but its consistency check counts relationship
      grants as having no record of their creation. Its Doctor's privilege checks pass.
    - **It cannot migrate:** `MIGRATION_UNKNOWN_APPLIED`.
    - **It honours every relationship grant, whatever its permission's flag.** Audit compatibility
      is not authorization compatibility (`deploy/README.md`, *Rolling back*).
    - **Rolling forward** applies nothing new; recovery reinstates the module's permissions, each
      approved flag kept and none newly approved. Every check passes, every record is sealed, and
      nothing is unattributed or inconsistent.
- **Migration `core:0022_permission_declaration_accept`** (task 17c, ADR 0093) replaces migration
  0020's capture function for roles, assignments, and permission records with one more branch.
  `permission.declaration.accept` describes an active permission's update that makes the approved
  declaration exactly the pending one and clears the pending one, in the owner role's own session
  only. Anything else stays unattributed. It records the new digest, every other branch is unchanged,
  and it adds no object and no privilege.
  - **Shown with the earlier release's own code** (pre-PR `main`, `4cded82`) by
    `core/tests/earlier-release-0022.integration.ts`:
    - **It runs**, and suspends no Core permission, because it declares the same ones. Without the
      module mount, the module's permissions go dormant, as at any start without it. An accepted
      declaration stays approved.
    - **Its protection check fails** on the replaced function (`function-changed`,
      `digest-changed`), so **its sealer stops** until rolling forward. Its verifier finds the chain
      intact, and its Doctor's privilege checks pass.
    - **It cannot migrate:** `MIGRATION_UNKNOWN_APPLIED`.
    - **Rolling forward** applies nothing new. With the module back, its permissions return for
      review, and recovery reinstates them with the accepted declaration. Every check passes, every
      record is sealed, and nothing is unattributed or inconsistent.
- **Migration `core:0021_grant_expiry_change`** (task 17a, ADR 0091) replaces migration 0012's
  capture function for grants, owners, and the bootstrap marker. A `grant.expiry.change` naming a
  grant now describes an update of that grant that changes its expiry and nothing else. A
  revocation, or an update of any other column, in the same transaction is still unattributed. The
  migration records the new digest; every other branch is unchanged, and it adds no object and no
  privilege.
  - **Shown with the earlier release's own code** (pre-PR `main`, `41729de`) by
    `core/tests/earlier-release-0021.integration.ts`:
    - **It runs**, and its start makes `core.authorization.roles.manage` and `.roles.assign`
      `dormant`, and, from task 17b, `.access.inspect`: it does not declare them.
    - **Its protection check fails** on the replaced function (`function-changed`,
      `digest-changed`), so **its sealer stops** until rolling forward. Its verifier finds the chain
      intact, `grant.expiry.change` records included, and its Doctor's privilege checks pass.
    - **It cannot migrate:** `MIGRATION_UNKNOWN_APPLIED`.
    - **Rolling forward** applies nothing new. This release's start holds the two permissions in
      `pending_review`, and `pnpm permissions:reactivate -- --core` returns them. Every check passes,
      every record is sealed, and nothing is unattributed or inconsistent.
  - **The 0020 test now migrates through 0020 only**, as the 0017–0019 tests do, and observes
    Core's permissions as that release declared them. All five earlier-release tests pass against
    their own builds at this change.
- **Migration `core:0020_permission_reactivation`** (task 15a, ADR 0089) replaces migration 0018's
  capture function with one that also describes a permission record's return to `active` by the
  operator's `permission.reactivate`, from the owner role's own session only, and records its new
  digest. Every other branch is unchanged. It adds no object and no privilege.
  - **Shown with the earlier release's own code** (pre-PR `main`, `5f5dcb4`) by
    `core/tests/earlier-release-0020.integration.ts` (ADR 0089 §7):
    - **It runs**, and its startup comparison leaves a recovered record as it is.
    - **Its protection check fails** on the replaced function (`function-changed`,
      `digest-changed`), so **its sealer stops** until rolling forward. Its verifier finds the chain
      intact, and its Doctor's privilege checks pass.
    - **It cannot migrate:** `MIGRATION_UNKNOWN_APPLIED`.
    - **Rolling forward** applies nothing new; every check passes and every record is sealed.
- **Migration `core:0031_session_client_reduced`** (task 56a, ADR 0081 §1) replaces the client-kind
  function, so that a session's row, which now holds only the network and the kind, describes itself. It
  records the new digest and reduces the sessions already stored.
  - **Shown with the earlier release's own code** (`v0.2.14`), against a database migrated through 0031:
    - **It signs people in,** each sign-in recorded as before, and stores the full address and user
      agent in the session's row.
    - **Its protection check fails** on the replaced function and its recorded digest, so **its sealer
      stops** (`integrity-failed`): records are written, not sealed.
    - **It cannot migrate:** `MIGRATION_UNKNOWN_APPLIED`, nothing changed.
    - **Rolling forward** applies nothing new. Every record is sealed, and the API reduces the sessions
      the earlier release stored (`reduceStoredSessionClients`, `core/src/identity/expiry-sweep.ts`).
  - **Held by tests:** the earlier contract against this database
    (`core/tests/security-audit-integrity.integration.ts`), and a session an earlier image stored after
    the migration (`apps/api/tests/upgrade-0.2.8.integration.ts`). That test also shows the supported way
    back: a restored earlier database, upgraded again, has every session reduced.
- **Migration `core:0019_account_status`** (task 15, ADR 0088) is additive: the status table, its
  event capture and `TRUNCATE` refusal, its audit capture, its ending of the Account's sessions, the
  session table's refusal of a deactivated Account, and the four functions' digests. The runtime role reads the status table and
  writes none of it.
  - **Shown with the earlier release's own code** (pre-PR `main`, `01f969c`) by
    `core/tests/earlier-release-0019.integration.ts` (`EKKLESIA_EARLIER_CORE_DIST` at that build;
    ADR 0088 §9):
    - **It runs and signs active Accounts in**, and cannot sign the deactivated one in: the session
      table refuses its session, so it fails as an error (`500`) rather than a clean refusal. Its
      status lookup still answers `active` for that Account.
    - **Its protection check fails** on the session table's new trigger, which it does not know, so
      **its sealer stops** (`integrity-failed`): records are written, not sealed, until rolling
      forward. Its Doctor fails `database.privileges` and `database.owner-rights`.
    - **It cannot migrate:** `MIGRATION_UNKNOWN_APPLIED`, nothing changed.
    - **Its provisioning** (unsupported) revokes the runtime role's `SELECT` on the status table.
      The refusal is a definer, so sign-ins still work and the deactivated Account is still refused;
      this release's principal resolution then fails closed (`503`) until it rolls forward.
    - **Rolling forward** restores the grants. Every check passes, every record is sealed, and the
      chain verifies.
- **Migration `core:0018_roles_permission_records`** (task 14, ADR 0087) is additive: the role,
  role-permission, assignment, and permission-record tables, their capture function, its triggers, and
  its digest. The release's manifest grants the runtime role no `DELETE` on roles or permission
  records. Nothing is backfilled: the first start after it records the registry.
  - **An image started before it is applied** keeps running. Its permission comparison fails, logs
    one line, and retries until the migration is applied.
  - **Shown with the earlier release's own code** (pre-PR `main`, `8359e25`) by
    `core/tests/earlier-release-0018.integration.ts` (run it with `EKKLESIA_EARLIER_CORE_DIST`, as
    for 0017; ADR 0087 §9). Each earlier-release test runs only against the build it was written
    for, judged by that build's own migrations: point the variable at a build of `2a33624` for 0017's,
    and of `8359e25` for 0018's; the other is skipped:
    - **It runs.** Its whole API starts and is ready, its grant changes carry their records, and it
      writes none of the four tables.
    - **Its checks.** Its protection check passes (it checks only what it knows, so it does not see
      0018's triggers), its sealer seals, and its Doctor fails `database.privileges` and
      `database.owner-rights`, naming 0018's objects.
    - **It cannot migrate:** `MIGRATION_UNKNOWN_APPLIED`, nothing changed.
    - **Its provisioning** revokes every runtime grant on the four tables and leaves their triggers;
      this release's startup comparison then fails and retries.
    - **Rolling forward** with this release's `migrations:apply` restores the manifest exactly. The
      comparison then changes nothing, every check passes, every record is sealed, the chain
      verifies, and nothing is inconsistent.

    The deploy smoke's upgrade scenario with `EKKLESIA_SMOKE_ROLLBACK_IMAGE` set to an image of that
    commit (run by hand; CI does not set it) also passes: the earlier image passes every upgrade
    check against the upgraded database, and after rolling forward each of Signage's permissions has
    exactly one `permission.registered`. **Supported** ways back remain the pre-upgrade backup or
    rolling forward; running the earlier image against the migrated database is tolerated, and its
    provisioning there is unsupported.
  - **0018's checksum changed** while this PR was open. A database that applied an earlier draft
    refuses this one (`MIGRATION_CHECKSUM_MISMATCH`); none was released.
- **Migration `core:0016_security_audit_strict_privileges`** (ADR 0084 P2) is additive and forward
  only. It makes the append function a definer, revokes `PUBLIC` `EXECUTE` on every audit and
  event-log function, and records the new digest; the release's manifest drops the runtime role's
  record `INSERT` and narrows its sealer `UPDATE`. With split roles, `pnpm migrations:apply`
  reconciles the grants in the same run.
  - **An earlier release against it** still records changes, but its sealer stops on the changed
    digest. Its `migrations:apply` refuses the database (`MIGRATION_UNKNOWN_APPLIED`, 0016 is not in
    its inventory) and changes nothing. Its **provisioning** does apply its own manifest, which
    re-grants record `INSERT` and the restore marker's `UPDATE`.
  - **Recovery:** roll forward and run this release's provisioning or `pnpm migrations:apply` again
    (it reconciles even with nothing pending), which revokes them; or restore the backup taken before
    the upgrade.
  - **Single-role mode after `pg_restore --no-acl`:** the definers become executable by `PUBLIC`
    again and sealing stops (`function-public-execute`). As the single role, run
    `REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;`.
- **ADR 0084 P4: the audit worker under its own role.** Grants and a credential only; no migration.
  The cutover, after a backup: write `EKKLESIA_SEALER_DATABASE_URL` into `audit.env` (replacing its
  `DATABASE_URL`), update the image, provision again (it creates the sealer role and reconciles), plan
  and apply migrations (it reconciles again), then `up -d --wait`. `deploy/README.md` gives the steps.
  - **`migrations:apply` before the provisioning** refuses (`MIGRATION_SEALER_ROLE_MISSING`) and
    changes nothing.
  - **An earlier release against P4 grants** still records changes, but its in-process sealer and its
    checkpoint worker each fail to claim, as the runtime role; records wait for a P4 worker.
  - **Rollback.** An earlier release's `migrations:apply` succeeds (P4 adds no migration) and
    reconciles its own manifest: the runtime role regains link `INSERT`, the progress columns, and the
    re-baseline, claim, and checkpoint functions, and the sealer role loses its grants. The earlier
    release then seals again in the API. That deliberately reopens the P2–P4 interim; Doctor of this
    release fails `audit.privileges` and `database.privileges` while it lasts. An earlier release's
    provisioning does the same, and also removes the sealer role's `CONNECT`.
  - **Roll forward:** this release's provisioning or `pnpm migrations:apply` restores P4 exactly. All
    of the above was shown with the earlier release's own code against a P4 database.
- **Running an earlier release against a database migrated to 0015** keeps signing people in and
  recording changes (the append function's signature is unchanged), but its own protection check sees
  the changed append digest and the renamed record triggers, so **its sealer stops** and its Doctor
  fails `audit.capture`; records wait unsealed. The recovery plan is to roll forward, or restore the
  backup taken before the upgrade.
- **The migration cannot be undone.** Core has no down migrations. Its tables, triggers, and
  imported rows stay.
- **Running the previous release against the migrated database** is supported only with a stated
  limit: it starts, signs people in, and reads as before, but its grant and owner changes **fail**.
  It writes their audit rows to `ekklesia_core_authorization_audit`, which is frozen, so the change
  and its row roll back together and nothing changes unrecorded.
- **Writable rollback onto the migrated database is not supported.** Do not disable the frozen
  table's triggers to let the previous release write. Migration 0011 has already run and does not
  run again, so nothing would import those rows into the security audit, and no reconciliation
  exists yet. If it happens anyway, the rows are not lost silently: the frozen table keeps them (it
  refuses their removal once its triggers are back), and `pnpm audit:verify` and Doctor's
  `audit.store` fail, naming how many there are, until a later decision provides a way to deal with
  them. Re-enabling a disabled trigger (`ENABLE ALWAYS TRIGGER`) is needed for sealing to resume.
- **Recovery plans, either of which is tested** (`core/tests/security-audit.integration.ts`):
  - **Roll forward** with a fix on the current release. Nothing in the audit needs undoing.
  - **Restore the backup taken immediately before the upgrade.** The restored database predates
    migration 0011, so the previous release writes its authorization audit as it always did. When the
    installation is upgraded again, the import runs again and takes every one of those rows. What the
    restore discards is everything written after the backup was taken: each change together with its
    audit record, so nothing is left changed without a record, and no record survives of the
    discarded work. Before restoring, decide whether that history matters, and keep a verifiable copy
    of it with `pnpm audit:export` first.

## What remains open

Stated plainly, as ADR 0080 §6 and §11 and ADR 0084 require:

- **The runtime role.** Anything holding it (module code that takes the API's credential from the process
  they share, a holder of `DATABASE_URL`) can append a forged record through the append function, which is sealed
  and signed as genuine; P2 removed the direct insert that skipped validation, and P4 every write to
  links, the sealer's progress, and checkpoints. It can still take the sealer's or the worker's
  advisory lock, which needs no privilege, and hold it to stall sealing or signing; it cannot seal or
  claim with it. Doctor's `audit.worker` fails, naming the holder.
- **The sealer role.** Whoever holds its credential can break the chain, stall or skip sealing, force a
  re-baseline, and record an unsigned or wrongly signed checkpoint, which verification reports. Its
  credential lives in `audit.env` alone, beside the key, in the one container that loads no module
  code.
- **The host.** Whoever controls the host controls the key, the checkpoint file, and the database.
  Only anchors kept off the host, made before a rewrite, can expose one.
- **The key's lifecycle** (ADR 0081 §9, A8): marking a replaced key suspect so that its later
  checkpoints are distrusted is implemented ([above](#a-signing-key-suspected-exposed)); rotation
  signed by the outgoing key and escrow in the recovery kit are **not implemented**. A lost key means new checkpoints are signed by a new key that verifiers must be told
  to trust; nothing records that hand-over yet.
- **The restore procedure** is Stage 2.5's (ADR 0102 §15, slice S8). Off-host anchors exist where
  backups are configured (slice S7); elsewhere, the anchors that count against a compromised host are
  only the ones operators keep themselves.

## What later tasks add

| Task | Adds |
| --- | --- |
| 11 | ADR 0075's operator commands writing audit records |
| 50 and Stage 2.5 | Encryption activation; after it, a failed sign-in for an unknown address is recorded as the address's keyed hash (ADR 0080 §4–§5). Stage 2.5 also generates the signing key at installation, records its fingerprint in the recovery kit, and configures off-host anchors |
| A8 (ADR 0081 §9) | The signing key's rotation and escrow (the suspect-key marker is S12-2's) |
| 43–46 (M7) | Retention and pruning (43), reading with redaction (44), alerts and the Security activity view (45), and the module audit API (46) |
| 52 | Sealed justifications |
