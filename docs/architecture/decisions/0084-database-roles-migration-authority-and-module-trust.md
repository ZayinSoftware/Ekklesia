# 0084: The runtime is not the database owner, migrations hold the only DDL authority, and modules stay trusted code

- Status: Accepted
- Amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built, §1 and §6: one more process, `governance`, with a login of its
  own, which alone writes who has authority over the church.
- Amended by [0152](0152-the-platform-is-updated-from-the-dashboard.md) (2026-12-28), once it is
  built: §5, the new audit worker waits while a platform update isn't decided yet; and §7, a failed
  platform update is undone by the server from a local copy of the whole database.
- Amended by [0167](0167-changes-reach-the-backup-within-seconds.md) (2026-12-30), once it is built: §1, one
  more login, for the service that copies changes to the backup storage, with `REPLICATION` and nothing else; and the runtime role
  may maintain exactly the two key tables.
- Date: 2026-11-13
- Amended by [0153](0153-a-database-user-for-each-module.md) (2026-12-28): §3's per-module login roles, with an
  owner role for each module's tables (§1 and §2 there), and §4's migrations as that role. Modules remain
  trusted code, and per-module processes remain a separate decision.
- Tracking: issue #196 (and its checkpoint 2 comment on the migration runner)
- Design, evidence, and roadmap: [Database trust boundaries](../database-trust-boundaries.md). Every
  claim below about PostgreSQL behavior was checked there, on PostgreSQL 18.4.
- Amends:
  - [0080](0080-security-audit.md) §6, layer 3: from "the runtime role gets `INSERT` and `SELECT` on
    the audit tables" to appends only through a `SECURITY DEFINER` function (§5 below). Also §6's
    "one Core worker in the API process", which moves to its own process (§6 below), and §10's
    `audit.privileges` check, which gains its definition.
  - [0009](0009-transactional-module-migrations.md): how the runner executes a migration's text, and
    what it checks before commit (§4).
  - [0044](0044-self-hosted-reference-deployment.md): one more operator service and env file
    (§6).
- Leaves unchanged: [0006](0006-versioned-capabilities-and-compiled-module-runtime.md),
  [0016](0016-module-database-access.md), and [0050](0050-module-database-abi-v1.md)'s trust
  boundary. Installed modules remain trusted code, and the Module Database ABI remains a correctness
  boundary, not a sandbox.
- Related: [0075](0075-account-contracts-for-modules.md) (#206), [0081](0081-encryption-keys-deletion-and-retention.md) §12,
  the Stage 2 implementation plan §5 (activation prerequisite 5); issues #189, #197, #206.

> **Update — P3 is implemented (#196; PR #321, merged as `fda13e3`).** The runner executes each migration's text inside PL/pgSQL
> `EXECUTE`, where transaction control is refused, and checks the transaction's id after each one.
> Around each module's migrations it compares a digest of Core's catalog rows, and refuses any
> object Doctor's `database.owner-rights` fails that the run added. In every run it refuses a
> deferrable trigger that isn't Core's, which would run at commit after the checks. Before commit,
> when the run leaves this release's Core, it runs the audit's integrity check and, in split-role
> mode, the privilege comparison. Every refusal rolls back the whole run. No migration was added
> (`docs/architecture/database-trust-boundaries.md` §11, *P3 as implemented*).

> **Update — P4 is implemented (#196, #197).** The audit worker runs the sealer and the checkpoint
> signer as the installation's sealer role, `<database>_sealer` (§1), provisioned with the other two
> and reconciled from the same manifest. The runtime role holds `SELECT` on every audit table and
> `EXECUTE` on the append function only: no link `INSERT`, no update of the sealer's progress, and no
> `EXECUTE` on the re-baseline or the worker's claim or checkpoint functions. The API seals in its own
> process only in single-role mode. `audit.privileges` passes on a converted installation, and
> `audit.worker` reports who holds the worker's claims. No migration was added
> (`docs/architecture/database-trust-boundaries.md` §11, *P4 as implemented*).

> **Update — P2 is implemented (migration 0016, #196).** The append function is a `SECURITY DEFINER`
> with a fixed search path; `PUBLIC` holds `EXECUTE` on no audit or event-log function; the runtime
> role holds no `INSERT` on records and no `UPDATE` of the restore marker; and the protection check
> compares each function's owner, security mode, and `EXECUTE` grants with the release.
> `audit.privileges` reports the interim warning of §5 until P4
> (`docs/architecture/database-trust-boundaries.md` §11, *P2 as implemented*).

> **Update — the audit worker exists, with the checkpoint signer only (Stage 2 implementation plan,
> task 12, #197).** Task 12 landed before P2 and P4, so it created the `audit` worker process and
> service §6 describes with the checkpoint signer alone: the signing key is mounted only there, and
> the API never reads it. Until P4, the worker connects with the runtime role, and the sealer stays
> in the API; P4 moves the sealer into the same worker under its own role. `audit.privileges` warns
> until then, as §5 requires.

## Context

- **One database identity does everything.** The API, every module, the audit sealer, the migration
  runner, Doctor, and every operator command connect with one `DATABASE_URL`. In the reference
  deployment that role is the cluster superuser, and it owns every object.
- **Every guarantee that rests on a separate runtime role is untested.** ADR 0080 layer 3 and ADR 0081
  §12's privileged-operator row are examples. Each new Stage 2 task adds tables and functions developed
  as a superuser.
- **Module migrations run with that same authority.** Their SQL is never restricted. A migration
  containing `COMMIT` breaks the runner's all-or-nothing transaction: this was reproduced, and the
  history and the schema diverged.
- **Modules run in the API process.** Separate PostgreSQL roles cannot isolate code that can read the
  process's environment and connections. ADR 0050 says so, and that remains true.

## Decision

### 1. Roles

Every role is named `<database>_<purpose>`, so installations sharing a cluster never share a role. None
is a superuser, and none has `CREATEDB`, `CREATEROLE`, `REPLICATION`, or `BYPASSRLS`.

| Role | Used by | Holds |
| --- | --- | --- |
| Bootstrap superuser | Provisioning, conversion, restore, break-glass. Never any Ekklesia service. | Cluster administration |
| `<db>_owner` | `migrations:apply` only | Ownership of schema `public` and every object in it, and `CREATE` on `public`. No `CREATE` on the database and no `TEMPORARY`. |
| `<db>_runtime` | The API, including in-process modules, and Doctor and the operator commands that do DML | Exactly the privileges in Core's manifest (§2). It owns nothing and is a member of nothing. |
| `<db>_sealer` | The audit worker (§6) | `SELECT` on records, `INSERT` and `SELECT` on links, `SELECT` and `UPDATE` on the sealer row |
| `<db>_backup` | Backup tooling | Membership of `pg_read_all_data` only |

`PUBLIC` loses every right on the database. Nobody but the owner may create objects. `EXECUTE` on every
Core function is revoked from `PUBLIC`.

### 2. Privileges come from a manifest, are reconciled, and are checked exactly

- **The manifest.** Core ships a manifest of the runtime and sealer roles' privileges on each Core
  object. Tests hold it equal to a migrated database.
- **Module tables.** An ordinary table carrying an installed module's prefix gets `SELECT`, `INSERT`,
  `UPDATE`, and `DELETE` for the runtime role, and nothing more.
  - A module view gets those grants only if it is `security_invoker`.
  - A module function gets `EXECUTE` only if it is `SECURITY INVOKER`.
  - `EXECUTE` is revoked from `PUBLIC` on every function in `public`.
- **No module object runs with the owner's privileges.** That excludes `SECURITY DEFINER` functions
  (trigger functions included), rules, views without `security_invoker`, operators, casts, and
  aggregates.
  - Doctor reports any such object, and the runner refuses one (§4).
  - Without this rule, a module migration could leave the runtime role a way to disable an audit
    trigger. That was verified.
- **Reconciliation.** `migrations:apply` reconciles every grant to the manifest inside its own
  transaction.
- **No grants in migrations.** Migrations never name roles.
- **Doctor compares exactly.** Doctor reports any difference:
  - a missing or extra privilege;
  - a `PUBLIC` grant;
  - a wrong owner;
  - a module object that runs with the owner's privileges;
  - a runtime role that is a superuser, an owner, or a member of another role.

  An extra privilege is never a pass.

### 3. Modules remain trusted code

- **What separate roles can and cannot do.** Separate database roles do not isolate modules that run
  in the API process. A module there can read every credential the process holds, and Ekklesia does
  not claim otherwise.
- **`SET ROLE` is not a boundary for module SQL.** A single statement, `set_config('role', …)`,
  switches roles.
- **Per-module login roles.** Each module would get its own pool. That contains bugs and SQL
  injections in a module, and it is not a boundary against malicious module code. This is later work,
  under its own ADR.
- **Isolation against malicious modules needs a module host process per module.** It would hold its
  own credentials, and Core would broker platform services. That is a separate decision. It is a
  prerequisite for accepting any module whose code has not been reviewed.
- **Until it exists:**
  - installing a module remains equivalent to deploying trusted server code;
  - unreviewed third-party modules are unsupported;
  - no document or interface calls modules sandboxed or isolated.

### 4. Migration authority

**Module migrations remain administrator-approved, trusted SQL.**

- **Trusted because of how they arrive.** They ship and are verified with the module's package. An
  operator applies them explicitly, never automatically, in a process that holds only the owner
  credential.
- **No statement is safe by placement.** A statement is not safe because it runs inside the runner's
  transaction: there it has the owner role's authority.
- **The runner enforces five properties.** They are safety checks against mistakes and against DDL on
  Core. **They are not isolation, and they do not detect a malicious migration's data changes.**
  Reducing database privileges and isolating a malicious module are different things. This ADR
  delivers the first. The second needs a module host process per module (§3).

1. **All or nothing.** Each migration's text runs through PL/pgSQL `EXECUTE`, inside a `DO` block
   whose dollar-quote tags are random and checked to be absent from the text. PostgreSQL then refuses
   every transaction-control statement. Core does not parse SQL. After each migration, the runner
   checks that its transaction is still open and is the same one.
2. **No change to Core's objects from a module migration.**
   - Around each module's migrations, the runner compares the tuple identity of every catalog row
     describing a Core object.
   - Any change rolls back the whole run and names the module, including a change the migration undid
     before it finished.
3. **Protections intact at commit.** Before commit, the runner runs the #189 integrity check and the
   privilege comparison, and rolls back on any problem.
4. **No new schemas.** The owner role cannot create a schema.
5. **No owner rights leak to run time.** After each module's migrations, the runner refuses any new
   object outside an allow list:
   - tables, indexes, sequences, and constraints;
   - enum and composite types;
   - `security_invoker` views;
   - `SECURITY INVOKER` functions named with the module's prefix.

**Stated limit:** a module migration's data changes are not detected: inserts, updates, deletes, and
copies, in any table the owner reaches. That includes Core tables and other modules' tables. It equals,
or slightly exceeds, what the module's code can already do at run time. Per-module roles remove it for
migrations later. Until then, the only control against a malicious migration is not installing the
module.

### 5. The audit under the split (ADR 0080 layer 3, strict form)

- **The append function becomes `SECURITY DEFINER`.**
  - It is owned by the owner role, with `search_path = pg_catalog, public, pg_temp`.
  - `EXECUTE` goes to the runtime role only.
  - The runtime role keeps `SELECT` on the audit's tables, and has no `INSERT`, `UPDATE`, `DELETE`, or
    `TRUNCATE` on them.
- **Capture functions stay `SECURITY INVOKER`.** Capture and service records are still written in the
  changing transaction, and an append that cannot be written still fails the change.
- **Every later append path follows the same rule.** For example, Task 10's event log, whose append is
  trigger-only (#206).
- **The #189 integrity check grows.** It also checks each audit function's owner, its definer state,
  and its `EXECUTE` grants.
- **The restore marker.** The runtime role's `UPDATE` on the sealer row is limited to the columns the
  sealer writes. Only the definer append function sets the marker.
- **Separation comes in two steps.**
  - **The interim.** Until the sealer runs in its own process (§6), the runtime role still inserts
    links and updates the sealer's progress. Through those privileges it can break the chain
    permanently, make the sealer skip records, stall the sealer, or weaken restore detection for later
    backups. The first three are visible in `audit:verify` or Doctor. The last is not.
  - **What Doctor reports.** ADR 0080 §10's `audit.privileges` is a **warning** in that interim, and
    **passes** only once the runtime role can modify no audit table.
  - **What no one may claim.** No document or check may call the separation complete before then.

### 6. Credentials and processes

- **Each credential lives only where it is used.** It sits in its own root-owned, mode-600 env file,
  mounted only into the service that uses it.
- **Migrations get their own operator service.** It holds the owner credential and nothing else, and
  never loads module code. Doctor and the other operator commands use the runtime credential.
- **The sealer runs in its own process, directly after the strict form (§5).**
  - It holds the sealer credential, and the runtime role then loses `INSERT` on links and `UPDATE` on
    the sealer row.
  - This does not wait for checkpoints. Task 12 adds the checkpoint signer to the same process, with
    the signing key mounted only there (#197).
  - The strict form must come first. Once the runtime role loses the sealer row, only a definer append
    function can still record a detected restore.
- **Nothing falls back to a superuser.**
  - No Ekklesia process holds the superuser credential, reads `postgres.env`, or retries with another
    role.
  - A runtime role that cannot connect, or lacks a privilege, leaves the API not ready or fails the
    request. It never widens the API's authority.
- **Credentials are generated, never typed.**
  - The reference script, and later the Stage 2.5 installer, generate every password.
  - Provisioning applies SCRAM-SHA-256 verifiers computed on the client, never clear text.
  - Rotation is one command per role.
  - No credential is stored in PostgreSQL.

### 7. Compatibility, upgrade, and rollback

- **Single-role mode stays supported until activation.** Existing installations, and a development
  `DATABASE_URL` alone, keep working. Doctor warns, and Stage 2.5 activation fails while the runtime
  role is a superuser.
- **Converting an existing installation is one operator-run transaction.** It runs as the bootstrap
  superuser:
  - creates the roles;
  - transfers ownership of `public` and every object in it to the owner role;
  - revokes `PUBLIC` rights;
  - applies the manifest.

  Data, history, Signage's tables, sessions, and the owner path are untouched.
- **Superuser recovery mode is an explicit, temporary operator procedure,** never a fallback and
  never a supported way to run.
  - **Starting it.** An operator stops the API and writes a superuser `DATABASE_URL` by hand. After
    activation they must also set `EKKLESIA_DATABASE_RECOVERY_MODE=1`; otherwise the API refuses to
    start as a superuser.
  - **While it lasts.** The API logs recovery mode at every start, and Doctor fails on every run.
  - **Ending it.** The operator re-provisions and restores the runtime URL.
  - **Always available.** The superuser is never altered by any step.
- **New installations use the roles from the start.** From the reference deployment's role support
  onwards, a new installation provisions them before its first migration. Single-role mode remains
  only for installations not yet converted, and for a bare development `DATABASE_URL`.
- **A restore follows a fixed order.** Provision the roles, restore as the owner, provision again to
  reapply privileges, then verify the audit before reopening.

## Consequences

- **The runtime loses most of what it never needed.** Code running as the runtime role can no longer
  run programs or read files on the database host, change triggers, functions, grants, or defaults,
  change or delete audit records, or create shadowing objects. That includes a module, an injection
  in one, and someone holding only `DATABASE_URL`.
- **Migrations become reliably atomic.** A module migration can no longer leave Core's security
  objects changed, or leave behind an object that lends the owner's rights to the runtime role.
- **Not prevented:**
  - data changes by a module migration, which remains trusted SQL;
  - until the audit worker exists, writes to links and the sealer's progress by the runtime role;
  - forged audit records through the append function;
  - capture silenced by the attribution flag;
  - reads and writes of any table the runtime role can reach, other modules' included;
  - changing the runtime role's own password;
  - anything done by the owner credential's holder or the superuser.
- **Two new credentials now, then one more with the audit worker, and a backup role with Stage 2.5.**
  All are generated and placed by tooling.
- **More operator surface.** The reference deployment gains a `migrations` service and, later, an
  `audit` service.
- **Grants become part of the release.** A change to grants needs the manifest updated in the same PR,
  as #189 already requires for audit triggers and functions.

## Alternatives

- **Keep one role, and document it.** Rejected. Every guarantee that rests on a runtime role would
  stay untested until activation (#196).
- **Two roles with ADR 0080 layer 3 as written** (`INSERT` and `SELECT` on the audit). Rejected as the
  end state. It still allows inserts that skip the append function's validation, forged links, and
  moving the sealer's position. All three were verified.
- **Grants inside each migration**, or `ALTER DEFAULT PRIVILEGES`. Rejected. Role names vary per
  installation, default privileges are invisible in review, and both drift without an exact check.
- **`SET ROLE` per module, or per module migration.** Rejected. One statement switches back
  (ADR 0050 already rejected it).
- **Parsing migration SQL** to refuse transaction control or cross-module statements. Rejected, as in
  ADR 0050. PostgreSQL's `EXECUTE` refuses transaction control with its own grammar.
- **A schema per module.** Deferred. It would change every module's SQL, and per-module login roles
  give the same isolation without that.
- **In-process sandboxes** (`vm`, ShadowRealm, worker threads). Rejected. None is a security boundary
  in Node.

## Decisions requested

These are D1–D10 in the design document's §13. Each is listed there with a recommendation and its
tradeoff. D10 was added in review:

1. modules remain trusted;
2. role naming;
3. layer 3 strict form;
4. the audit worker process;
5. the migration authority model;
6. when a superuser runtime stops being allowed;
7. one schema;
8. per-module roles as later work;
9. the `migrations` service;
10. no module object runs with the owner's privileges.
