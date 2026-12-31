# 0086: The pairing-request purge and a module's return from blocked are recorded, a module inventory backs the module records, and legacy state is baselined

- Status: Accepted
- Date: 2026-11-22 (revised after two reviews, same day; accepted by the maintainer, with its startup
  and disabled-state choices)
- Room, name, role and replacement records for devices added by: [0138](0138-devices-rooms-and-managed-computers.md)
- Records for programs, updates, copies and containers on computers added by: [0178](0178-one-devices-install-for-every-managed-computer.md) §14
- What a module may ask others for, recorded with the inventory, added by: [0153](0153-a-database-user-for-each-module.md) §8
- Amends [0080](0080-security-audit.md) §3 (three actions added), §5 (the device and module tables'
  coverage, and two tables added) and §6 (what the consistency check counts), for its slice 7 (Stage 2
  implementation plan, task 13). Everything else in 0080 stands.
- Related: [0036](0036-managed-device-identity-and-pairing.md) and [0065](0065-display-setup-phone-forms-and-drawer-scroll-lock.md) (pairing),
  [0028](0028-module-operational-lifecycle.md) and [0029](0029-module-configuration-and-secrets.md)
  (module lifecycle and configuration), [0084](0084-database-roles-migration-authority-and-module-trust.md)
  (roles).

## Context

ADR 0080 §5 puts every write to the device, device-permission, pairing-request, module-state, and
module-configuration tables under its unattributed-change triggers: a change no service record
describes is recorded as `database.change.unattributed`. Building slice 7 found gaps that §3, §5, and
§6 do not settle.

1. **Core deletes pairing requests itself.** When a screen asks to be paired, the device store
   deletes requests that expired unapproved, and any request more than a day past its expiry (approved
   but never claimed, or consumed), so the table stays small. No action in §3 describes that, so every
   pairing would leave false unattributed records.
2. **A module can stop being blocked.** §3 records `module.blocked` when an enabled module cannot run.
   Nothing records its return to a runnable state.
3. **§3's startup records compare "against the last recorded inventory"**, which does not exist: Core
   stores only each module's enablement.
4. **State that predates its records.** §6's consistency check reports security state with no record
   of its creation. Devices paired and module decisions made before this slice cannot have one, so
   every upgraded installation would report them, permanently.

## Decision

### 1. `device.pairing.purge`: the sweep's deletion, as one record

- One record per sweep that deleted anything, in a transaction holding **only** that deletion and its
  record, so the record describes those deletions and no other. A sweep that deletes nothing records
  nothing. A sweep whose record cannot be written deletes nothing.
- Category `device`, retention `routine`, actor `system`, no target. Metadata, all counts: `expired`
  (requests that expired unapproved), `unclaimed` (approved, never claimed, a day past expiry), and
  `consumed` (consumed, a day past expiry). Never a code or an id.
- **Why this deletion is recorded when expiry is not an event (§3).** §3's rule is about state that
  stops matching: an expired grant or session needs no record, and Better Auth's removal of expired
  sessions is not recorded because the session table is not covered for deletes. The pairing-request
  table *is* covered for deletes (§5). Removing a request removes the row that showed someone asked to
  pair a screen. That is a change to covered state made by Core on its own rule, which is what a
  `system` record is for, as `audit.prune` and `permission.dormant.purge` already are.

### 2. Three module states, and `module.unblocked`

- **A module is observed in one of three states:** runnable, blocked (with one of Core's reasons:
  `required_dependency_disabled`, `required_dependency_blocked`, `configuration_missing`,
  `configuration_invalid`, `secret_missing`, `storage_unavailable`), or **disabled**. Disabled is an
  administrator's decision, recorded by `module.enable` and `module.disable`, which stay
  authoritative. It is not a recovery, and the inventory records nothing for it.
- **The inventory keeps the state last seen while the module was enabled**: a blocked reason, or none
  for runnable or never seen enabled. A disabled module is compared on presence and version only. Its
  enabled-state is neither recorded again nor forgotten.
- **What is recorded:**
  - **runnable or unseen to blocked:** `module.blocked`, with the reason (`reason`).
  - **blocked to blocked, with a different reason:** `module.blocked`, with the new reason.
  - **blocked to runnable:** `module.unblocked`, with the reason it had been blocked for. This
    includes blocked, then disabled, then enabled and runnable: the module was last seen blocked and
    is runnable again.
  - **to disabled, or disabled to enabled with the same enabled-state as before:** nothing. The
    lifecycle records already say it.
- **The disabled state is not stored (design choice approved by the maintainer).** Storing it would
  make every enable and disable change the inventory too, and that change would need a describing
  record of its own. That would duplicate `module.enable`/`module.disable`, which stay the
  authoritative record of the administrator's decision. The inventory keeps only the last
  enabled-state needed for `module.blocked` and `module.unblocked`.

### 3. The module inventory, and reconciliation

- **One table, `ekklesia_core_module_inventory`**: one row per module last observed, with its version
  and its last enabled-state. It is security state, covered by the same triggers as the other module
  tables.
- **Reconciliation is one Core function**, given the modules observed now (id, version, state) and who
  acts.
  - It compares, writes the records, and updates the table in one transaction.
  - The table is locked first, so concurrent reconciliations serialize and record each change once.
  - A row is written only when a record describes the change.
- **Records:**
  - `module.discovered`, for a module not in the inventory;
  - `module.removed`, for an inventory module no longer observed (its row is deleted, so a module that
    returns is discovered again);
  - `module.version.changed`;
  - `module.blocked` and `module.unblocked`, as in §2.
- **Versions in records.** The audit's identifiers do not admit `+`, so a version is carried as:
  - its **release** (everything before `+`) in `version`;
  - its **build metadata** (everything after `+`) in `build`, when present.

  A part longer than an identifier allows (a semantic version may run to 256 characters) is carried as
  its SHA-256 in a field of its own, `versionSha256` or `buildSha256`, so it is never mistaken for the
  literal. `module.version.changed` carries the same pairs for both sides, prefixed `from` and `to`. So
  `1.0.0+buildA` and `1.0.0+buildB` stay distinguishable in the record. These actions are new with this
  ADR: no record of an earlier schema exists.
- **Startup calls it now, with actor `system`.** Installing a module without a restart is planned.
  It is not built and not decided here. When it is built, it calls the same function with the Account
  that installed it.
- **Completeness: what reconciliation records, and what it cannot.**
  - It records the difference from the last **recorded** inventory, and nothing in between.
  - A state observed only by runs whose reconciliation never committed is not recorded. An example: a
    version installed, then replaced, across two starts that both failed to record. This is best
    effort, not complete history.
  - It also cannot see what happens while the API runs, because discovery is read at startup.
- **If reconciliation cannot write, the start continues (design choice approved by the
  maintainer).** The degradation is visible, and nothing claims the missed transitions are
  recoverable:
  - **One sanitized log line**, and one more if a retry later succeeds.
  - **The API retries** with backoff and its own startup observation, until it is recorded, and stops
    at shutdown. A retry is **guarded**: after taking the table lock, inside the same transaction as
    its write, it compares the inventory with what its first attempt read under the lock. If another
    instance reconciled meanwhile, the retry writes and records nothing and stops as superseded. So an
    older observation can never overwrite a newer one. The first attempt is unguarded, as any start
    is: concurrent starts serialize on the lock and each records its own difference. If the first
    attempt failed before it could read, the first retry that reads becomes the reference and is
    unguarded.
  - **Doctor's `audit.inventory`** compares the recorded inventory with what is installed now:
    - presence and version;
    - blocked versus runnable, where Doctor can judge it, by its own eligibility resolution. Not for a
      disabled module, and not for one it sees blocked only by a missing secret, because Doctor may
      not hold the API's secrets.

    It warns, naming each difference. It cannot tell a failed reconciliation from an API that has
    not started since the change. **A pass means the inventory matches now, never that every past
    change was recorded.** Its output says so, and how many modules it did not compare. It is a
    best-effort observation, separate from the audit chain's verified integrity (`audit.integrity`).
- **Why not refuse to start.** Sign-in fails closed when the audit cannot be written (ADR 0080 §1, task
  9), and a start could too. But that turns an audit outage into a platform outage, for a record that
  describes the platform itself, not a person's action. §5's list of records that must commit with
  their action does not include it.

### 4. Coverage, and the unattributed record's table names

- **Triggers.** The device and module tables, and the inventory, get §5's unattributed-change
  triggers. Updates that change only `ekklesia_core_device.last_seen_at` or an `updated_at` column
  record nothing, as §5 says.
- **Describing records.** A service record describes its rows by the device, the pairing request, or
  the module it targets.
- **The service paths:**
  - A claim locks its request and consumes it in one update.
  - A configuration save writes only the keys that changed.
  - The lifecycle and configuration stores lock their table, as reconciliation does, so concurrent
    identical first writes record one change.
- **`database.change.unattributed`'s `table` enumeration** gains these six names **within
  `actionVersion` 1**. No existing value changes meaning, and every earlier record still validates.
- **An Account deleted by SQL** clears the device rows' `…_by_user_id` references through their foreign
  keys. Those updates are recorded as unattributed, because nothing describes them. Account deletion
  through a service (plan task 48) describes them.

### 5. The consistency baseline

- **Migration 0017 takes one baseline.** It copies the ids of the devices and the module decisions that
  exist when it runs into `ekklesia_core_security_audit_baseline`. Then it creates triggers, always
  enabled, that refuse every later insert, update, delete, and truncate. Nothing created after the
  migration can join the baseline.
- **One sealed record.** When there is anything to baseline, the migration appends one
  `audit.consistency.baseline` record (category `audit`, actor `operator`) with the counts and a SHA-256
  digest of every key. A fresh installation has no baseline and no such record. **No historical event
  is fabricated:** the record states that a baseline was taken, not that anything happened earlier.
- **The consistency check excludes baselined rows only.** A device or decision created afterwards
  without its record is still counted. Verification compares the table with its one sealed record:
  the same counts, the same digest, and exactly one such record. A mismatch is a protection problem,
  reported by Doctor's `audit.integrity`.
- **What the check establishes, and what it cannot.**
  - It establishes that every current grant, active owner, active device, and module decision has a
    record of its creation, or was baselined as older than such records.
  - It cannot tell why a record is missing: removed before sealing, a write by code that wrote none
    (an earlier release, or SQL), or a row older than the audit.
  - It cannot see a forged record, which anything holding the runtime role can append (ADR 0080 §11).
  - **The upgrade order matters.** The baseline closes when 0017 is applied, but creation records
    start only when this release's code runs. A device paired or a decision made by the old API in
    between is recorded as unattributed and counted from then on. The upgrade instructions say to
    stop the API before applying 0017.
  - **A finding cannot be cleared.** A row counted once stays counted until it is revoked or
    changed through Core. Likewise `matches` stays false once a second baseline record exists. That
    hides nothing, and nothing resets it.
  - **Anything holding the runtime role can append a second `audit.consistency.baseline` record**
    through the append function (ADR 0080 §11). That makes the baseline report a mismatch, which is
    loud but cannot hide anything.
  - **The baseline record must survive pruning.** It is `administrative`. Retention (plan task 43)
    must never prune it, or verification would see a baseline with no record.
  - The baseline itself is as strong as its role boundary: the owner role (and the single role before
    conversion) can lift the refusals, rewrite the table, and append a matching record. Verification
    then sees two baseline records and reports them, unless the chain was also rewritten, which only a
    checkpoint or anchor reveals (ADR 0080 §6).

## Consequences

- An administrator reviewing the audit sees housekeeping as housekeeping, and an unexplained change on
  the device and module tables means what it says.
- An upgraded installation does not report the displays and decisions it had when 0017 was applied
  as missing records, provided the old API changes none of them before the restart (§5).
- Two tables, the inventory and the baseline, are added. The runtime role writes the first and only
  reads the second.
- Three actions are added: `device.pairing.purge`, `module.unblocked`, and
  `audit.consistency.baseline`. A reader that lists actions must know them.
- The release before this one, run against a migrated database:
  - records every change its code makes, as unattributed;
  - keeps sealing;
  - fails its own Doctor's `database.privileges` and `database.owner-rights`;
  - refuses to migrate it;
  - and, through its provisioning, revokes the runtime role's grants on the two new tables.

  This release's `migrations:apply` restores them. That was verified with the earlier release's own
  code (`docs/development/security-audit.md`, *Upgrade and rollback*).

## Alternatives

- **Exempt the pairing-request table from the triggers, or ignore deletions on it.** Rejected: it
  weakens §5's coverage of a security table.
- **Let the sweep's deletions be recorded as unattributed.** Rejected: a false alarm on every pairing.
- **Derive the last inventory from the audit records.** Rejected: retention prunes them (§8), and a
  pruned record would make a module look new.
- **Record no return from blocked.** Rejected: either the inventory change would be unattributed, or
  "blocked" would be recorded on every start.
- **Baseline by timestamp (rows created before 0017 was applied).** Rejected: `created_at` is
  writable by the runtime role, so a backdated row would hide. The baseline table is closed.
- **Fabricate creation records for legacy state.** Rejected: the audit would claim events it never saw.
