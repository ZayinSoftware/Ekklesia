# Database trust boundaries: PostgreSQL roles, migration authority, and module isolation

- Status: **accepted design; phases P1a (development and CI), P1b (reference deployment), P2
  (the audit's strict form), P3 (migration runner safety), and P4 (the audit worker under its own
  role) implemented** (P3 in PR #321, merged 2026-12-01). The decisions are recorded
  in [ADR 0084](decisions/0084-database-roles-migration-authority-and-module-trust.md) (Accepted).
  Phase P5's 2.5a part is implemented for new installations: the backup role's provisioning (ADR
  0102 slice S1a, PR #334, merged as `76fb4d1`) and the installer (slice S1b, PR #336, merged as
  `639af65`). The rest of P5 (rotation and repair, and 2.5b's activation), and tracks M1 and M2, are
  not started. P2, P3, and P4 are described as built in §11,
  *P2 as implemented*, *P3 as implemented*, and *P4 as implemented*. What P1a and P1b found beyond
  this design is in §11, *P1a as implemented* and *P1b as implemented*; how to use it is in
  [Database roles](../development/database-roles.md).
- Tracking: issue #196, including its checkpoint 2 comment on the migration runner.
- **Update (track M1, #400):** decided in
  [ADR 0153](decisions/0153-a-database-user-for-each-module.md), for release 0.2.15 and so earlier than
  D8 planned. Each module has its login and its pool (§3 of that ADR), and its migrations run as the owner
  of its own tables (§5). Where §2 to §7 here say that every module's tables belong to the owner role, or
  that a module's migration runs as it, that is how it was before. How to use it is in
  [Database roles](../development/database-roles.md). Where it differs from this document, the ADR is
  right: module migrations keep one transaction with Core's (§7 expected not), and a module's login gets
  three delivery functions, not one (§11, *Track M1*).
- **Update (ADR 0152):** while an update of the platform can still be undone, a copy of the whole PostgreSQL
  volume is on the host (§10.5), and the audit worker waits behind the installer's closed door.
- **Update (Task 12, #197):** the `audit` worker of §8 exists with the checkpoint signer only, the
  signing key mounted into it alone. It used the runtime role until P4, which moved the sealer into it
  under the sealer role (§11, *P4 as implemented*).
- Inspected on `main` at `c729643` (PR #210 merged). Every claim about current behavior names the code it
  comes from. Every claim about proposed behavior was checked on a disposable PostgreSQL 18.4 (§14).
- Related: ADR 0006, 0009, 0016, 0020, 0044, 0048, 0050, 0075, 0080, 0081 §12; issues #189 (merged as
  #210), #190, #191, #197, #206.

## Contents

1. [Summary](#1-summary)
2. [Current privilege and trust-boundary inventory](#2-current-privilege-and-trust-boundary-inventory)
3. [Identified security weaknesses](#3-identified-security-weaknesses)
4. [Responsibilities and the privileges they need](#4-responsibilities-and-the-privileges-they-need)
5. [Proposed role and ownership model](#5-proposed-role-and-ownership-model)
6. [Module runtime isolation](#6-module-runtime-isolation)
7. [Module migration authority](#7-module-migration-authority)
8. [Credential and process boundaries](#8-credential-and-process-boundaries)
9. [Preserving the security audit's guarantees](#9-preserving-the-security-audits-guarantees)
10. [Upgrade, rollback, and recovery](#10-upgrade-rollback-and-recovery)
11. [Phased implementation roadmap](#11-phased-implementation-roadmap)
12. [Prerequisites before Stage 2 Task 10](#12-prerequisites-before-stage-2-task-10)
13. [Decisions that need approval](#13-decisions-that-need-approval)
14. [Verification evidence](#14-verification-evidence)

## 1. Summary

**Today there is one database identity.** The API, every module, the migration runner, the audit
sealer, Doctor, and every operator command connect with one `DATABASE_URL`. In the reference
deployment that role is the cluster superuser, and it owns every table.

**Splitting it removes most of what the API does not need.** A non-superuser runtime role that owns
nothing loses all of these, which today's role has:

- running programs on the database container;
- reading server files;
- changing triggers, functions, or grants;
- changing or deleting audit records;
- creating objects that shadow trusted ones.

Every Core migration, 0000 to 0012, applies unchanged as a non-superuser owner role. Nothing Core runs
at run time needs ownership (§14).

**It does not isolate modules from one another.** Installed modules run inside the API process and can
read everything the process holds:

- its database connections and credentials;
- its environment, including other modules' secrets and the object-storage key;
- its memory.

No PostgreSQL role arrangement changes that while modules share the process. ADR 0050 already says so,
and this proposal keeps that statement true. Isolating a malicious module needs a separate process per
module. That is a later decision of its own, not part of #196. Section 6 describes the path to it and
what can be done before then.

**Module migrations remain administrator-approved, trusted SQL, and the runner can make them safer.**
Three changes to the runner, all checked against PostgreSQL 18.4:

- It runs each migration through PL/pgSQL `EXECUTE`. PostgreSQL then refuses every transaction-control
  statement inside a migration, so `COMMIT` can no longer break atomicity. Core does not parse SQL to
  do this.
- It compares the catalog rows that describe Core's objects before and after each module's migrations,
  and rolls back if any of them changed. This catches DDL against Core's security objects, including
  changes the migration undoes before it finishes.
- It refuses module objects that would run with the owner's privileges at run time:
  - `SECURITY DEFINER` functions;
  - rules;
  - views without `security_invoker`.

  Without this, a module migration could leave behind an object that lets the runtime role disable an
  audit trigger later. That was verified (§14.4).

These checks catch mistakes and DDL against Core. **They are not isolation.** A malicious module
migration can still change, insert, or copy data in any table the owner role reaches, and nothing
detects it. That matches what the module's own code can already do at run time. The defense against a
malicious module is not installing it (§6.5, §7).

**Stage 2 Task 10 should wait for two small PRs (P1a and P1b) and acceptance of ADR 0084.** Together
they run CI, the deploy smoke, and the reference deployment with a runtime role that is neither
superuser nor owner, so the event log is built under the role it will run as. The rest can follow:
audit hardening, the runner changes, the audit worker process, the installer, and per-module roles.

**Separation arrives in two steps, and the document says which is which.**

- **After P2,** the runtime role cannot change audit records or insert them directly.
- **Until P4,** the sealer still ran in the API process as the runtime role. So that role could still
  insert links and move the sealer's progress (§11, *Between P2 and P4*). **P4 closed that window:**
  the sealer and the checkpoint signer run in the audit worker as the sealer role (§11, *P4 as
  implemented*).
- **P4 therefore follows P2 directly,** and no longer waits for Task 12.
- **Activation (P5) requires P4.**

**Superuser access is a manual recovery procedure, never a fallback.** No Ekklesia process holds,
reads, or retries with a superuser credential. Going back to one is a deliberate, temporary operator
action that Doctor reports for as long as it lasts (§10.3).

## 2. Current privilege and trust-boundary inventory

### 2.1 Processes and the credentials each holds

| Process | Where | Database credential | Other secrets in its environment | Executes module code |
| --- | --- | --- | --- | --- |
| API (`apps/api/src/server.ts`) | `api` container | `DATABASE_URL`: one pool (`server.ts:441`, `database.ts:99-135`) | Identity secret, S3 access and secret key, SMTP password, every `EKKLESIA_MODULE_SECRET__*` | **Yes**: every enabled module's server entrypoint is imported (`core/src/modules/runtime.ts:534`) |
| Audit sealer | Inside the API process | The same `DATABASE_URL`, on its own client (`database.ts:121-133`) | As the API | Shares the process |
| Migration runner (`pnpm migrations:apply`) | `migrate` container | The same `DATABASE_URL` (`core/src/cli/apply-migrations.ts:9`) | The same `ekklesia.env` as the API (`deploy/compose.yaml:27-28`) | No. It reads SQL and JSON files only (`core/src/migrations/aggregate.ts`) |
| Doctor (`pnpm doctor`) | `migrate` container | The same `DATABASE_URL` | As above | **Yes**: it imports each module's schema entrypoint (`core/src/diagnostics/doctor.ts:317`, `core/src/modules/schema-discovery.ts:172`) |
| Operator commands: initial owner, bootstrap, enablement, `audit:verify` | `migrate` container | The same `DATABASE_URL` | As above | No |
| Module package verifier | One-shot hardened container | **None**: the backend is loaded with an empty environment (`core/src/modules/module-package-verification.ts:479`) | None | Yes, deliberately isolated |
| PostgreSQL | `postgres` container | `POSTGRES_USER` is the cluster superuser and must equal `DATABASE_URL`'s user (`deploy/env/postgres.env.example`) | `local all all trust` on the container socket (`deploy/postgres/pg_hba.conf`) | — |

### 2.2 The database identity

- **One role.** `deploy/scripts/gen-secrets.sh` writes one password into both `postgres.env` and
  `DATABASE_URL`. The image creates `POSTGRES_USER` as a superuser.
- **It owns everything.** Core's migrations contain no `GRANT`, `REVOKE`, `OWNER`, or role name. Every
  object belongs to whoever applied the migrations: today, the superuser.
- **It has the default `PUBLIC` rights.** These are `CONNECT` and `TEMPORARY` on the database, and
  `EXECUTE` on every function. PostgreSQL 15 and later no longer grant `CREATE` on `public` to
  `PUBLIC`.
- **Modules share it.** ABI v1 modules get an executor over Core's own pool (`database.ts:115`). Legacy
  modules get the Drizzle facade over the same pool (`database.ts:114`). Signage 0.2.x is ABI v1.
- **The integration suites use it too.** `scripts/test-migrations-integration.sh` creates one
  superuser, and every test, including the 0.2.8 upgrade test, connects as it.

### 2.3 What is enforced today, and by what

| Boundary | Enforced by | Against cooperating or buggy code | Against hostile in-process code |
| --- | --- | --- | --- |
| A module touches only its own tables | Table prefixes, checked statically at discovery (ADR 0007) | Collisions only | **No** |
| A module sends one statement per `query` | Extended query protocol (`core/src/modules/database-abi.ts`) | Yes | No: it can use the pool or a driver directly |
| Transaction control through the ABI | Detected afterwards; the connection is destroyed | Yes, fail-safe | No |
| A module reads only its own buckets | The scoped storage facade (ADR 0030) and key validation (#201) | Yes | **No**: the S3 key is in `process.env` |
| A module reads only its own secrets | The secret accessor (ADR 0029) | Yes | **No**: every secret is in `process.env` |
| Audit records cannot be changed or deleted | Refusal triggers, `ENABLE ALWAYS` (ADR 0080 §6, layer 2) | Yes | No: the owner can disable a trigger |
| A changed audit protection is noticed | The integrity check against release constants (#189, #210) | Yes | Only while the change remains, and not against a superuser |
| Audit records come from the writer | The insert guard: a transaction-local setting any session can set | Accidents only | No |
| Migrations are all or nothing | One `BEGIN … COMMIT` around a simple-query batch (`runner.ts:548-562`) | Unless a migration contains `COMMIT` (reproduced, §14.4) | No |
| Module migrations cannot change Core objects | Nothing | **No** | **No** |
| The API cannot reach the operating system | Container hardening: read-only root, no capabilities, non-root user | — | **No** for the database container: the superuser can `COPY … TO PROGRAM` there |

## 3. Identified security weaknesses

Each weakness says which code shows it, and whether this proposal fixes it, reduces it, or only states
it.

| # | Weakness | Evidence | Outcome |
| --- | --- | --- | --- |
| W1 | The runtime role is the cluster superuser. It can run programs and read files in the database container (including its TLS key), change server settings, create event triggers, and manage roles. | #196; §2.2. Under the proposed runtime role each probe is refused (§14.2). | **Fixed** by P1 |
| W2 | One credential serves the API, the sealer, migrations, Doctor, and operator commands. `api` and `migrate` read the same env file. | `deploy/compose.yaml:27-28` | **Fixed** by P1b (separate migration credential) and P4 (sealer) |
| W3 | Module migrations run with full authority, so they can drop or replace Core triggers and functions or rewrite the recorded digests. | #196 checkpoint 2; `runner.ts:548-562` | **Reduced** by P3 (DDL on Core objects, and owner-rights objects (W15), refused). DML is stated as a limit: the checks are not isolation. |
| W4 | A migration containing `COMMIT` commits earlier work and leaves the runner believing it holds a transaction. History and data diverge. | Reproduced (§14.4) | **Fixed** by P3 |
| W5 | ADR 0080 layer 3 as written (runtime `INSERT` and `SELECT` on the audit) still allows a direct insert that skips the append function's validation, a forged link, and moving the sealer's position. | §14.3, first table | **Fixed in two steps.** P2 fixes direct appends and protects the restore marker. Links and the sealer's progress stay writable by the runtime role until P4 (§11, *Between P2 and P4*). |
| W6 | PostgreSQL grants `EXECUTE` on every new function to `PUBLIC`. Once more roles exist, any of them could call the audit's functions. | §14.5 (the module role reached the append function's validation) | **Fixed** by P2 (`REVOKE … FROM PUBLIC`, checked by Doctor) |
| W7 | Doctor imports module schema code in a process that holds `DATABASE_URL` and every secret. The package verifier deliberately does not. Once a migration credential exists, Doctor must never hold it. | `doctor.ts:317`; `module-package-verification.ts:479` | **Fixed** by P1b (Doctor never runs with the owner credential) |
| W8 | Every module secret and the object-storage key are in the API process's environment, readable by every module. | `core/src/modules/configuration.ts:279-293`; `core/src/host/configuration.ts:156` | **Stated.** Needs process isolation (§6). |
| W9 | One object-storage key reaches every bucket. Bucket isolation is the facade alone. | `deploy/env/object-storage.env.example` | **Stated.** Per-module storage identities belong with process isolation. |
| W10 | Any login role can change its own password. A module could change the runtime role's password, so the API cannot reconnect after a restart. | §14.2 | **Stated.** It is a denial of service, not an escalation. Doctor's connection check finds it, and re-provisioning repairs it. |
| W11 | The container socket trusts every local user, so anyone who can `docker exec` into `postgres` is superuser. | `deploy/postgres/pg_hba.conf` | **Accepted:** that is host root. Stage 2.5 can drop the superuser's network password (§10.4). |
| W12 | Roles are cluster-wide. Fixed role names would let two installations on one cluster grant `CONNECT` to each other's runtime role. | — | **Fixed** by role names derived from the database name (D2) |
| W13 | A restore with `--no-privileges` leaves the runtime role without grants. Restoring roles is a cluster operation that `pg_dump` does not cover. | §14.6 | **Handled** by the restore procedure (§10.3) |
| W14 | `TEMPORARY` for `PUBLIC` lets any role create session-local tables that shadow Core's tables for its own statements. | §14.2 (refused once revoked) | **Fixed** by P1 |
| W15 | A module migration runs as the owner, so it can create its own objects that run with the owner's privileges whenever the runtime role uses them. The Core-object guard passes them, because they are the module's objects. Examples: a `SECURITY DEFINER` function, including one fired as a trigger; a rule on a module table; a view over Core tables. Through them the runtime role disabled an audit refusal trigger and deleted a record, inserted an audit record that skipped validation, and cleared the restore marker. Revoking `EXECUTE` does not stop a definer trigger function. | §14.4, *Owner-rights objects* | **Detected** by Doctor from P1a. **Refused** by the runner from P3. Until P3, a module migration can still create one, and Doctor reports it. |

Weaknesses that are outside this design and already filed: #190 and #191 (capture-trigger gaps), #192
(plaintext session and reset tokens, which every role with read access can see, the backup role
included), #197 (the signing key in the API process; P4 is its proposed remedy), and #206 (the event
log's append and cursor paths).

## 4. Responsibilities and the privileges they need

| Responsibility | Needs | Never needs |
| --- | --- | --- |
| **PostgreSQL administration and bootstrap** | Superuser: creating roles and the database, role attributes, server configuration, `pg_hba`, and any host hardening such as event triggers or `pgaudit` | To be reachable from any Ekklesia process |
| **Core migration authority** | Ownership of schema `public` and every object in it, and `CREATE` on `public` | Superuser, `CREATEROLE`, `CREATEDB`, `CREATE` on the database, `TEMPORARY`. Verified: all 13 Core migrations and both Signage migrations apply without them (§14.1). |
| **Core runtime** | `SELECT`, `INSERT`, `UPDATE`, `DELETE` on ordinary Core tables; `SELECT` on the audit's tables; `EXECUTE` on the append function; `USAGE` on `public` | DDL, ownership, `TRUNCATE`, `TRIGGER`, `REFERENCES`, `TEMPORARY`, any role membership. Verified: no Core runtime code issues DDL (§14.1). |
| **Module runtime** | Today: the same as Core's runtime (shared pool). Target: DML on that module's own tables only (§6). | DDL, and anything outside its own tables |
| **Module schema migration** | Today: the same as Core's migration authority. Target: ownership of that module's own tables only (§7). | Any change to Core objects. Any object that runs with the owner's privileges (W15). |
| **Audit storage** | Owned by the owner role. Rows enter only through `SECURITY DEFINER` functions. | An `UPDATE`, `DELETE`, or `TRUNCATE` privilege for anyone. Refusal triggers stay as the second layer. |
| **Audit sealing** | `SELECT` on records, `INSERT` and `SELECT` on links, `SELECT` and `UPDATE` on its own state row, advisory locks. Later, checkpoint writes and the signing key. | Identity tables, appending, changing records |
| **Backup** | Read everything (`pg_read_all_data`) | Any write. It reads password hashes and tokens, so its credential is as sensitive as the database. |
| **Restore and recovery** | Superuser to recreate roles and reapply privileges; the owner role to load data | To run while the API serves requests |

## 5. Proposed role and ownership model

### 5.1 Roles

Role names derive from the database name, `<database>_<purpose>` (decision D2), so the reference
deployment's database `ekklesia` gets the names shown. No role is a superuser, and none has
`CREATEDB`, `CREATEROLE`, `REPLICATION`, or `BYPASSRLS`.

| Role | Login | Used by | Owns | Phase |
| --- | --- | --- | --- | --- |
| Bootstrap superuser (`POSTGRES_USER`; today's `ekklesia`) | Local socket; network login optional | Provisioning, conversion, restore, break-glass | The database itself | Exists |
| `ekklesia_owner` | Yes | `migrations:apply` only | Schema `public` and every object in it | P1 |
| `ekklesia_runtime` | Yes | The API, Doctor, and operator commands that do DML | Nothing | P1 |
| `ekklesia_sealer` | Yes | The audit worker process (§8) | Nothing | P4 |
| `ekklesia_backup` | Yes | Backup tooling; member of `pg_read_all_data` | Nothing | P5 |
| `ekklesia_m_<module>` | Yes | One module's executor pool (§6.4, track M1) | Later, that module's tables | Track M1 (not #196) |

Database and schema rights: `REVOKE ALL ON DATABASE … FROM PUBLIC`; `CONNECT` for each Ekklesia role;
`TEMPORARY` and `CREATE` on the database for nobody; `public` owned by the owner role, with `USAGE`
for the others and `CREATE` for nobody else.

### 5.2 Who can read, write, alter, or drop each security-sensitive object

"Alter" covers `ALTER`, `DROP`, disabling a trigger, and `CREATE OR REPLACE`.

| Object | Superuser | Owner (migrations) | Runtime (API and in-process modules) | Sealer (P4) | Backup |
| --- | --- | --- | --- | --- | --- |
| `ekklesia_core_security_audit` | Everything | Read; alter; insert. Update and delete are refused by triggers only. | Read. Append only through the function (P2). Today: direct insert. | Read | Read |
| `…_security_audit_link` | Everything | Read; alter; insert | Read. Insert only between P2 and P4, while the sealer ran in the API. **From P4:** read only. | Read, insert (P4) | Read |
| `…_security_audit_sealer` | Everything | Read; alter; write | Read. **P2 to P4:** update of the five columns the sealer writes, not the restore marker. **From P4:** none. | Read; update of the same five columns, never the restore marker (P4) | Read |
| `…_security_audit_function` (recorded digests) | Everything | Read; alter; writes refused by triggers | Read | — | Read |
| `ekklesia_core_installation`, `…_authorization_audit` (frozen) | Everything | Read; alter; writes refused by triggers | Read | Read (installation) | Read |
| Audit functions and every capture or refusal trigger | Everything | Alter, detected by the integrity check (#210) and the runner's guard (P3) | `EXECUTE` on the append function and the capture helpers only; nothing else | — | — |
| Identity tables (users, accounts with password hashes, sessions, verifications) | Everything | Everything | Read, write | — | Read |
| Grants, owners, bootstrap, devices, rooms, module state and configuration | Everything | Everything | Read, write (captured by triggers) | — | Read |
| `ekklesia_core_migrations` (history) | Everything | Everything | Read | — | Read |
| Module tables | Everything | Everything | Read, write. Track M1: only the module's own role. | — | Read |
| Event log, stream heads, delivery state (Task 10 and 11) | Everything | Everything | Read; writes only through Core functions (#206) | — | Read |

No role but the superuser and the owner can alter or drop anything. The runtime role has no `TRUNCATE`,
`TRIGGER`, or `REFERENCES` privilege on any table.

The runtime role column assumes no object runs with the owner's privileges except Core's listed definer
functions. A module migration could break that assumption (W15). Doctor checks the assumption from
P1a, and the runner enforces it from P3.

### 5.3 A privilege manifest, reconciled and checked

Grants are not written into individual migrations. Role names vary per installation, so migrations
could not name them anyway.

- **The manifest.** Core ships a constant listing the runtime role's and the sealer role's privileges
  on every Core table and function. It is held equal to a migrated database by tests, the way #210
  holds trigger definitions equal to the migrations.
- **Module tables** get the module rule. An ordinary table whose name carries an installed module's
  prefix gets `SELECT`, `INSERT`, `UPDATE`, and `DELETE`, and its sequences get `USAGE` and `SELECT`.
  Nothing else gets a grant:
  - a module view gets the same grants only if it is `security_invoker`;
  - a module function gets `EXECUTE` only if it is `SECURITY INVOKER`.
- **Reconciliation.** At the end of every `migrations:apply`, inside the same transaction, the runner
  revokes everything from the Ekklesia roles and grants exactly the manifest. It also revokes
  `EXECUTE … FROM PUBLIC` on every function in `public`, not only Core's.
- **Objects that run with the owner's privileges.** Only Core's listed `SECURITY DEFINER` functions
  may exist. A module's definer function, a rule on a module table, or a module view without
  `security_invoker` is a Doctor failure from P1a. From P3 the runner refuses one (§7).
  - Withholding grants is not enough on its own. A definer function attached as a trigger runs for
    anyone who writes the table, with no `EXECUTE` check (§14.4).
  - A table created in the run is therefore never committed without its grants.
  - Any drift is removed.
  - Reconciliation is idempotent, so re-running it changes nothing.
- **Doctor compares the live grants with the manifest exactly**, the way #210 compares triggers. It
  It reports:
  - a missing privilege, an extra one, or a `PUBLIC` grant;
  - an object with the wrong owner;
  - a module object that runs with the owner's privileges;
  - a runtime role that is a superuser, owns objects, or is a member of another role.
- **Single-role mode stays supported.** It covers existing installations and a development
  `DATABASE_URL` with nothing else configured. Reconciliation is skipped and Doctor reports *one
  database role* (§10.2).

### 5.4 Shadowing and `search_path`

- **The runtime role cannot create anything.** It has no `CREATE` on the database or `public`, and no
  `TEMPORARY`. So it cannot shadow a table or function through `"$user"`, a new schema, or `pg_temp`
  (§14.2).
- **Every `SECURITY DEFINER` function sets `search_path = pg_catalog, public, pg_temp`.** `pg_temp` is
  last, `PUBLIC` loses `EXECUTE` on it, and only named roles get `EXECUTE`.
  - The #210 integrity check already covers `prosecdef` and `proconfig` through the digest.
  - P2 adds each function's owner and its `EXECUTE` grants to the check.
- **Names stay resolved through `public`.** Fully qualifying every name inside the functions would
  churn every digest. The tradeoff:
  - **What it relies on.** Only the owner can create objects in `public`, and module migrations run as
    the owner.
  - **The resulting risk.** A module migration could add a function or an operator in `public` that
    a Core definer function then resolves to.
  - **The mitigation.** P3's allow list refuses module functions without the module's prefix, and
    module operators, casts, and aggregates.
  - **Not covered.** This shadowing was not probed beyond the cases in §14.4. If the allow list
    proves insufficient, the fallback is to qualify every name in Core's definer functions.

### 5.5 What the split guarantees, and what it does not

**Guaranteed for anything running as the runtime role**, including in-process modules, a SQL injection
in any of them, and someone holding only `DATABASE_URL`, once no module object runs with the owner's
privileges (W15: Doctor checks this from P1a, and the runner enforces it from P3):

- no operating-system command, server file read, server setting, or role change;
- no DDL: triggers cannot be disabled or dropped, and functions cannot be replaced;
- no change or deletion of audit records, links, or recorded digests (from P2, no direct insert of a
  record either);
- **from P4 only:** no new links and no change to the sealer's progress. Between P2 and P4 the runtime
  role still holds both, because the sealer runs as that role (§11, *Between P2 and P4*);
- no shadowing objects;
- no database-wide or role-wide defaults for the audit's flags.

**Not guaranteed:**

- **Forged records.** A forged record can still be inserted through the append function, or a capture
  silenced with the attribution flag (ADR 0080 §5 and §11, unchanged).
- **Core's data.** Core's tables can still be read and written, including other modules' tables and
  password hashes.
- **The owner credential.** Its holder, or a module migration, can still alter anything. The runner's
  checks constrain DDL by a module migration. They do not constrain its data changes, and they are not
  isolation (§7).
- **Its own password.** The runtime role can still change it (W10).
- **The superuser.** Anyone with superuser access can still do anything.

## 6. Module runtime isolation

### 6.1 Two different threats

1. **A cooperating or buggy module that uses only the SDK and the database ABI.** This includes a
   module with a SQL injection: the attacker controls SQL text that the module sends through its
   executor.
2. **A malicious module running arbitrary server-side code in the API process.** It needs no ABI. It
   can read `process.env`, import `pg` and connect with any credential the process holds, patch Core's
   objects or another module's, read memory and files, and open network connections (`security.md`).

### 6.2 What is enforceable against each, today and after #196

The example throughout is a Video module trying to reach Signage's data.

| Can Video reach Signage's … | Threat 1 today | Threat 1 after P1–P4 | Threat 1 after track M1 | Threat 2 under any in-process design |
| --- | --- | --- | --- | --- |
| Database rows | **Yes**: any SQL through its executor | Yes (one shared runtime role) | **No**: separate login role, verified (§14.5) | **Yes**: it reads the other pool's credential, or patches the shared executor |
| Storage objects | No: facade plus #201 | No | No | **Yes**: the S3 key is in `process.env` |
| Secrets | No: the accessor | No | No | **Yes**: `process.env` |
| Core's audit, to change it | Yes (superuser) | **No** | No | Records: only by inserting forged ones. Links and sealer progress: yes until P4. Before P3, also through an owner-rights object its own migration created (W15). The owner credential itself is not in the API process after P1b. |
| Core's tables, to read or write them | Yes | Yes | **No** for its own executor | Yes, through Core's pool |

The last column is the honest answer to #196's question. **While modules share Core's process, no
database role arrangement isolates one module from another or from Core.** Separate roles constrain
SQL only for code that does not choose to use another connection.

### 6.3 Options

| Option | Threat 1 | Threat 2 | Cost and fit |
| --- | --- | --- | --- |
| **A. One runtime role** (P1) | Does not separate modules | No | Smallest. Removes superuser and DDL abilities. |
| **B. `SET ROLE` per module over one login** | **Defeated by one statement.** `SELECT set_config('role', 'other_module', true)` switches role, and so does `RESET ROLE` followed by `SET ROLE` (§14.5). ADR 0050 rejected it for this reason. | No | Rejected |
| **C. A separate login role per module, its own pool** (track M1) | **Yes**: no membership to switch to; verified refusals for other modules' and Core's tables. Credentials stay out of the module's API. | **No**: every module's credential is in the same process | Moderate. Core generates and stores N credentials automatically, and the connection count grows with modules. Also lets the database bind a module's identity to its audit appends (`session_user`), which stops forged Core records through the executor. |
| **D. In-process separation** (`vm`, ShadowRealm, `worker_threads`) | Partly | **No.** Node documents `vm` as not a security mechanism, and workers share the process, its files, and its environment. | Rejected |
| **E. A module host process or container per module**, with Core brokering platform services over a capability RPC, and the module connecting to PostgreSQL as its own role | Yes | **Yes**, to the degree the OS boundary holds: own environment, own filesystem view, own network policy, own credentials | Large: an RPC for storage, secrets, realtime, authorization, lifecycle, and UI publication, plus supervision. The ABI v1 executor is already SQL text, parameters, and rows, so it can cross a process boundary unchanged. |
| **F. A database per module** | Yes | No, unless combined with E | Adds cross-database complexity for no gain over C with E |

### 6.4 Recommendation

- **Now (#196):** option A. Design the ownership model so that options C and E are later deployment
  changes, not data migrations: module tables stay in `public`, owned by the owner role, and can be
  re-owned by a per-module role with a metadata-only `ALTER TABLE … OWNER`.
- **Next, as defense in depth for threat 1:** option C (track M1). It contains bugs and SQL
  injections, and binds module identity to appends. It is **not** a security boundary against threat
  2, and no document may present it as one.
- **For untrusted modules:** option E, in its own ADR, when Ekklesia decides to accept modules whose
  code it has not reviewed. Option E plus per-module storage identities is what `security.md`'s list
  *What would have to change before accepting untrusted modules* describes.

### 6.5 Malicious third-party modules

- **Arbitrary third-party module code cannot safely be treated as untrusted under the present
  architecture, and #196 does not change that.** Installing a module remains equivalent to deploying
  trusted server code (`security.md`, ADR 0006, ADR 0050).
- After #196 a malicious module still reaches every other module's data, storage, and secrets, Core's
  identity data, the object-storage key, and the API's memory. It can insert forged audit records.
- What it loses, and from when:

  | It can no longer | From |
  | --- | --- |
  | Take over the database container | P1b |
  | Change or delete audit records | P1b |
  | Alter the audit's protections | P1b, apart from objects planted by its own migration, which P3 refuses (W15) |
  | Write links or move the sealer | P4 |
  | Forge checkpoint signatures or read the signing key | Task 12, in P4's worker |

- **Privilege reduction is not isolation.** Everything above narrows what the API's database role can
  do. None of it stops a malicious module from reading or changing the data that role reaches, other
  modules' included. Isolation from a malicious module needs option E.
- Until option E exists:
  - **the operator rule stands**: install only modules whose source, provenance, and build you have
    reviewed;
  - no marketplace, hot install, or unreviewed third-party distribution;
  - no interface or document may call modules sandboxed or isolated.

## 7. Module migration authority

**Module migrations remain administrator-approved, trusted SQL.**

- **Why they are trusted.** A module's migrations ship in the same verified package as its server code
  (ADR 0049). An operator who installs the package already trusts that code with the runtime role's
  authority.
- **What the runner does and does not attempt.** It does not try to make hostile SQL safe. It enforces
  five narrower properties that matter even for trusted, careless code. A statement is not safe merely
  because it runs inside the runner's transaction: within that transaction it still runs with the owner
  role's authority.

**Two different things, which this document keeps apart:**

| | Database privilege reduction (#196: P1–P4) | Isolation from a malicious module (track M2) |
| --- | --- | --- |
| What it means | A role can do less than a superuser or the owner | One module's code cannot reach another module's or Core's data, credentials, or secrets |
| Against a careless or buggy module | Contains mistakes: a broken transaction, DDL on Core, an owner-rights object | Not needed for this |
| Against a malicious module's migration | DDL on Core objects and owner-rights objects are refused. **Data changes are not detected**: inserts, updates, deletes, and copies into its own tables, in any table the owner reaches. | Its SQL would run under its own role, with no reach into Core |
| Against a malicious module's run-time code | Cannot alter the audit's protections. **Can still** read and write everything the runtime role reaches, and read every credential in the API process. | Its own process, credentials, and filesystem view |
| Delivered by | This design | A later ADR. Not part of #196. |

**The catalog checks below are safety checks, not isolation.** They detect and refuse specific DDL.
They do not detect a malicious module migration's data changes. The only control against a malicious
module, its migrations included, is the operator's decision not to install it.

**Who approves and executes them.** An operator, explicitly, with `migrations:apply`, in a process that
holds only the owner credential and runs no module code (§8).

- **Never automatic:** not on start-up, not on install, not on upgrade.
- **What is approved:** the module package as installed, by digest, and the plan, which lists each
  migration's identity and checksum.
- **Destructive migrations** still need the approval provider of ADR 0009, which denies all of them
  today.

**What they may modify.** Objects named with their own module prefix. Since every module table shares
schema `public` and the owner role, PostgreSQL does not enforce this by itself.

| Property | Mechanism | Verified |
| --- | --- | --- |
| **All or nothing** | The runner executes each migration's text with `DO $<tag>$ BEGIN EXECUTE $<tag2>$<text>$<tag2>$; END $<tag>$`. Each tag is random and checked to be absent from the text: a substring check, not a parser. PostgreSQL refuses every form of transaction control inside `EXECUTE`. Afterwards the runner also checks that the connection is still in its transaction with the same `pg_current_xact_id()`. | §14.4: `COMMIT`, `ROLLBACK`, `BEGIN`, `START TRANSACTION`, `SAVEPOINT`, `RELEASE`, `PREPARE TRANSACTION`, `COMMIT AND CHAIN`, and `COMMIT` inside a nested `DO` are all refused, and nothing commits. All 15 real migrations apply through it and produce the same catalog. |
| **No change to Core's objects** | Before and after each module's migrations, the runner digests the tuple identity (`oid`, `ctid`) of every catalog row that describes a Core object. That covers the Core rows in `pg_class`, `pg_attribute`, `pg_trigger`, `pg_constraint`, `pg_rewrite`, and `pg_policy`, every `ekklesia_core_%` function, and all of `pg_default_acl` and `pg_db_role_setting`. Any difference rolls the whole run back and names the module. Every change writes a new row version, so a change undone within the migration is still seen. | §14.4: disabling a trigger, deleting audit rows, and re-enabling it; replacing a function with an identical body; dropping and recreating a trigger identically; `GRANT` then `REVOKE`; default privileges; a column; a lookalike table; an overload in another schema. All detected. A module's own tables, indexes, and triggers pass. |
| **No owner rights leak to run time** (W15) | After each module's migrations, the runner lists the objects in `public` that are not Core's and refuses any outside an allow list: tables, indexes, sequences, constraints, enum and composite types, `security_invoker` views, and `SECURITY INVOKER` functions and trigger functions named with the module's prefix. Refused examples: a `SECURITY DEFINER` function, a rule, an owner-rights view, an operator, a cast, an aggregate, an unprefixed function. Any refusal rolls back the whole run and names the module. | §14.4: the three vectors are real, and the catalog queries find each one. `security_invoker` closes the view vector. Revoking `EXECUTE` does not close the definer-trigger vector, so definer functions are refused outright. Operators, casts, and shadowing were not probed. Signage's migrations create none of these kinds. |
| **Protections intact at commit** | After every migration and the privilege reconciliation, the runner runs #210's integrity check and Doctor's privilege comparison inside the transaction, and rolls back on any problem | Uses #210's existing check |
| **No cross-schema DDL** | The owner role has no `CREATE` on the database, so no migration can create a schema, and it owns only `public` | §14.2 |

> **As built (P3):** §11, *P3 as implemented*, records where the runner differs from this table: the
> guard covers more catalogs, the allow list is Doctor's `database.owner-rights` and refuses only
> what a run adds, a deferrable trigger that isn't Core's is refused in every run, and the checks
> before commit run when the run leaves this release's Core.

**How transaction-control statements are handled.** PostgreSQL refuses them inside `EXECUTE`, so they
are refused rather than detected afterwards. `CREATE INDEX CONCURRENTLY`, `VACUUM`, and similar
commands were already impossible inside the runner's transaction and remain so.

**How schema ownership is enforced.** Today, by the static prefix check (ADR 0007) plus the runner's
guard for Core objects. Module-to-module DDL is not detected: a module migration could alter another
module's table. Track M1 adds the enforcement. Each module's migrations then run on a separate
connection that logs in as that module's own role, with a password generated for that run and revoked
after it. That role owns only the module's tables. `SET ROLE` cannot provide this, because a migration
can `RESET ROLE` (§14.4).

**Failures and interrupted upgrades.** Everything happens in one transaction.

- A failure, a guard violation, a crash, or a lost connection leaves the database exactly as before,
  and PostgreSQL releases the advisory lock with the session.
- The error names the module and the migration, never the SQL.
- Recovery means replacing or removing the module package and running the command again.
- Track M1's separate connections cannot share one transaction. It keeps all-or-nothing per module,
  and records a Core-only run first. That consequence is part of M1's own decision.

> **As built (track M1, ADR 0153 §5):** a module's migrations no longer run as the owner role. Each one's
> text is the body of a `SECURITY DEFINER` function that the owner of that module's tables owns, with a random
> name, called once and dropped. PostgreSQL refuses `SET ROLE` and `RESET ROLE` there, so this keeps one
> transaction for the whole run. That role reaches no table and no function of Core's, so the first two
> points below no longer hold for migrations. The checks are still no sandbox.

**What stays possible, stated plainly:**

- **DML on Core tables.** A module migration can still insert, update, delete, or copy rows in any
  table the owner reaches. Two examples:
  - a platform owner inserted with the attribution flag set, to silence its capture;
  - password hashes copied into the module's own table.

  Nothing detects this. It equals, or slightly exceeds, what the module's own code can do at run time
  with the runtime role. Track M1 removes it for migrations, because they then run as the module's own
  role. M1 still leaves the module's run-time code in the API process.
- **Forged audit records.** A module migration can append them through the function, as module code
  can.
- **The checks are not a sandbox.** Until track M1, a module migration runs as the owner. Each check is
  a test inside a transaction the runner controls. A check that passes means the migration did none of
  the specific things checked for. It does not mean the migration was benign.

## 8. Credential and process boundaries

| Process (reference deployment) | Database credential | Other secrets | Module code | Phase |
| --- | --- | --- | --- | --- |
| `api` | Runtime | Identity, S3, SMTP, module secrets | Yes, in-process | P1b |
| `migrations` (new operator service) | **Owner only**, as `EKKLESIA_MIGRATION_DATABASE_URL` | None | **Never.** A test asserts the migration commands import no module entrypoint. | P1b |
| `migrate` (operator commands, Doctor) | Runtime | As `api` | Doctor's schema discovery | P1b |
| `audit` worker (sealer, and from Task 12 the checkpoint signer) | Sealer | From Task 12, the signing key, mounted only here (#197) | **Never** | P4, directly after P2 |
| Backup | Backup | — | Never | P5 |
| Provisioning (installer step) | Bootstrap superuser, through `docker compose exec postgres` on the local socket, so no Ekklesia container ever holds it | — | Never | P1 and P5 |

**Rules:**

- Each credential lives in its own root-owned, mode-600 env file, mounted only into its own service,
  as the reference deployment already does for `postgres.env` and `object-storage.env`.
- No service ever receives the superuser's credential.
- **No code path falls back to a superuser.** No process reads `postgres.env`. No process holds a
  second, more privileged URL to try when its own fails, or retries a refused statement with another
  role. A runtime role that cannot connect, or lacks a privilege, makes the API not ready or makes the
  request fail. It never widens the API's authority. Superuser recovery is a manual operator procedure
  (§10.3).
- The owner credential is never present in a process that loads module code. This is why the
  `migrations` service is separate from the service that runs Doctor.
- Doctor's schema discovery should move into an empty-environment child process, as the verifier
  already does. That is optional after P1b, because the credential it would expose is the runtime
  credential, which module code in `api` already has.

**Generation, distribution, rotation, and storage. Nobody manages credentials by hand:**

- `gen-secrets.sh` and later the Stage 2.5 installer generate each password and write each env file.
- `database:provision` turns each password into a SCRAM-SHA-256 verifier, computed on the client. So
  no clear-text password ever appears in SQL or in the database's logs.
- Rotation is one command per role: write the new env line, apply the new verifier, restart the
  service that uses it. Open connections keep working; new ones use the new password.
- No credential is stored in PostgreSQL, in module configuration, or in any image.

## 9. Preserving the security audit's guarantees

| Guarantee (task or PR) | Under the role model |
| --- | --- |
| **Transactional appends** (Task 8) | Unchanged. The append function runs in the caller's transaction. Making it `SECURITY DEFINER` (P2) changes whose privileges it uses, not its transaction. Verified: service records and capture records are still written inside the changing transaction (§14.3; the probes rolled back, so commit itself is P2's test to add). |
| **Better Auth capture triggers** (Task 9) | Unchanged. The capture functions stay `SECURITY INVOKER`; they read the audit through the runtime role's `SELECT` and append through the definer function. Verified: sign-in, unattributed grant, and email change are each recorded once (§14.3). The schema-drift check ignores triggers, as before. |
| **Fail closed** | Unchanged and strengthened. If the runtime role lacks `EXECUTE` on the append function, every audited write fails, as when the store cannot accept appends today. Doctor's privilege check names the cause. Nothing falls back to an unaudited path. |
| **Definer functions and their search paths** | `search_path = pg_catalog, public, pg_temp`, `EXECUTE` revoked from `PUBLIC`, owner-owned (§5.4). The runtime role cannot create a shadowing object anyway. |
| **Trigger and function ownership** | Everything belongs to the owner role. The runtime role cannot alter it (§14.2); the owner can, and the integrity check and the runner's guard detect it. |
| **Sealer privileges** | **Separated from P4** (§11, *P4 as implemented*): the sealer role alone inserts links and moves the sealer's progress, and the runtime role can do neither, directly or through a definer. Before P4: **not separated.** P2 keeps the sealer in the API process, so the runtime role still inserts links and updates the sealer's progress. P2 removes only its ability to update the restore marker directly; a spurious re-baseline can still raise and clear one (§11, *Between P2 and P4*). P4 moves the sealer to its own process and role, after which the runtime role can write neither (§14.3). §11, *Between P2 and P4*, states what that leaves open and for how long. |
| **Catalog checks** (#210) | They work as a non-superuser: `pg_trigger`, `pg_proc`, `pg_rewrite`, `pg_class`, and `pg_db_role_setting` are readable by every role. P2 adds owner and grant expectations. A changed protection still stops the sealer and fails Doctor and `audit:verify`. |
| **Doctor and `audit:verify`** | Run as the runtime role, read-only. ADR 0080 §10's `audit.privileges` check becomes real in P2, in two states. Between P2 and P4 it is a **warning**, *records protected; links and sealer progress still writable by the API's role*. It **passes** only from P4, when the runtime role can modify no audit table. It never passes early. |
| **Immutable records** | Two layers instead of one: no privilege to change records, and the refusal triggers. The owner and the superuser remain able to change them, and are detected only as ADR 0080 §6 says. |
| **Function digests** | P2 changes the append function's properties, so its digest changes. The new value goes into #210's constants in the same PR, through a new migration. Old installations get the new value on upgrade, never by recreating objects silently. |
| **Restore and recovery** | Restore checks A and B are unchanged. After a restore, the provisioning step re-applies privileges, and `audit:verify` runs before reopening (§10.3). Restored triggers keep `ENABLE ALWAYS` (§14.6). |

Nothing in this design weakens fail-closed auditing. One limit is unchanged: without independent
anchors (Task 12, Stage 2.5), a clean chain does not establish completeness. The role split narrows who
can make changes. It does not make the history provably complete.

## 10. Upgrade, rollback, and recovery

### 10.1 Existing installations (0.2.8 and later)

A Core release that contains P1 runs unchanged in single-role mode. The operator converts the
installation when they are ready:

1. **Back up.**
2. **Generate the two new passwords.** `gen-secrets.sh` prints them; the installer, later, writes
   them.
3. **Provision, in one transaction, as the bootstrap superuser.** `database:provision` emits the SQL,
   and the reference deployment applies it through `docker compose exec -T postgres psql`. That one
   transaction:
   - creates the two roles, or updates their passwords;
   - revokes `PUBLIC` rights;
   - gives schema `public` and every object in it to the owner role;
   - applies the manifest.

   Verified on the 0.2.8 fixture: 29 superuser-owned objects become owner-owned in one transaction,
   then the owner applies 0011, 0012, and Signage 0001. The 14 authorization rows are imported, and
   Signage's 0.2.8 content, sign-in capture, and the owner path all work as the runtime role (§14.6).
4. **Install the env files and restart.** `migrations.env` gets the owner URL, and `ekklesia.env` gets
   the runtime URL. The superuser URL is in neither. Its password stays only in `postgres.env`, which
   only the `postgres` container mounts.
5. **Run `pnpm doctor`.** It must show `database.roles` and `database.privileges` passing.

Existing data, volumes, Signage's tables, the owner bypass, sessions, and the audit history are
untouched. Only ownership and grants change.

### 10.2 Safe intermediate states

| State | Behavior | Doctor |
| --- | --- | --- |
| Not converted | Works as today | `database.roles`: warning, *one database role, a superuser* (fail at activation, D6) |
| Provisioning failed | Nothing changed: one transaction | As above |
| Provisioned, env not switched | Works: the superuser bypasses grants | Warning: *roles exist, the API still connects as a superuser* |
| Env switched, password wrong | The API does not become ready. Its readiness check fails, and its log line names the configuration, not the secret. It does not try any other credential. | Fail: the runtime role cannot connect |
| Recovery mode (§10.3): an operator has pointed the API at the superuser on purpose | Works, with superuser authority | **Fail** on every run, naming recovery mode, until it is ended |
| Runtime role missing a privilege | The affected requests fail with a sanitized 5xx. Audited writes fail closed. | Fail: names the missing privilege |
| Runtime role with an extra privilege | Works | **Fail**: names it. Never a silent pass. |
| Converted | Works | Pass |

**Lockout is not possible from these steps:**

- the superuser is never altered;
- every step is one transaction or a file change;
- every state above has a documented exit, which an operator takes deliberately. None is taken
  automatically.

**Excess privilege is never silent**, because the comparison is exact.

### 10.3 Rollback and restore

**Superuser recovery mode is an explicit, temporary operator procedure.** It is the way back when
roles are misconfigured and cannot be repaired in place. It is never automatic, and it is never a
supported way to run.

1. **Started by hand.**
   - The operator stops `api`.
   - They write a superuser `DATABASE_URL` into `ekklesia.env` themselves, using the password from
     `postgres.env`.
   - After activation (P5) they also set `EKKLESIA_DATABASE_RECOVERY_MODE=1`. Without that flag, an
     activated API refuses to start as a superuser (D6).

   No command writes the superuser URL for them, and no process ever selects it on its own.
2. **Visible while it lasts.**
   - The API logs, at every start, that it runs in recovery mode.
   - Doctor fails `database.roles` on every run.
   - `audit.privileges` fails.
   - If the audit worker exists, it keeps its own role.
3. **Ended by the operator.**
   - Fix the cause, normally by re-provisioning, which is idempotent.
   - Restore the runtime URL and remove the flag.
   - Restart, and confirm that Doctor passes.
4. **Recorded.** The recovery kit says that recovery mode was used and when. Whether the API also
   appends an audit record when it starts in recovery mode is left to P5.

The superuser bypasses ownership and grants, so recovery mode behaves exactly like today's single-role
installations. The superuser itself is never altered by any step, so the procedure is always
available.

**Recovery mode is not single-role mode.**

- **Single-role mode** is today's state on an installation not yet converted. Doctor warns, and
  activation refuses it (D6).
- **Recovery mode** is a converted or activated installation deliberately and temporarily run as the
  superuser. Doctor fails.

**New installations use the roles from the start.**

- **From P1b,** the reference deployment's new-installation procedure provisions the roles before the
  first migration. Development infrastructure does the same from P1a.
- **From P5,** the installer does it.

Single-role mode remains only for existing installations not yet converted, and for a bare development
`DATABASE_URL` with nothing else configured.

- **Rolling back the Core release.** It works in either mode. Objects the old release's migrations
  create as the superuser are reported by Doctor as wrongly owned, and the next provisioning run fixes
  them.
- **Restoring a backup:**
  1. provision the roles on the target cluster (`pg_dump` carries no roles);
  2. restore as the owner role (`pg_restore --no-owner --no-privileges`);
  3. provision again to reapply privileges;
  4. run `pnpm audit:verify` with every retained anchor, then reopen.

  Verified: a dump made by the non-superuser backup role restores as the owner with every trigger
  still `ENABLE ALWAYS` (§14.6). Triggers are created after the data is loaded, so the refusal triggers
  do not block the load.

  **Account identifiers (migration 0024, ADR 0100 §8).** The creation rule is a `BEFORE INSERT`
  trigger, created after the data like every other, so a restore loads Accounts whose identifiers are
  outside it, and the capture functions' checks never see the load. Verified onto clusters
  initialised with libc `C`, libc `en_US.utf8`, and builtin `C.UTF-8`, restored as the owner role from
  a libc `en_US.utf8` source, both for an installation before 0024 then upgraded and for one already
  at 0024 (`core/tests/account-identifier-restore.integration.ts`). A data-only restore into an
  existing schema fires every trigger, the creation rule included, and is not supported; no
  protection is disabled to make one work.

### 10.4 Stage 2.5 installer responsibilities

- **New installations.** Generate every password and write every per-service env file, then provision
  the roles before the first migration. A new installation never runs a day in single-role mode. The
  P1b reference procedure already does this by hand.
- **Recovery mode.** Offer it only as the explicit procedure of §10.3, and record its use.
- **Existing installations.** Convert them with §10.1, after a backup, and record the result.
- **Rotation and repair.** Offer the rotation command, and re-provision after a restore or after
  privilege drift.
- **Backups.** Provision the backup role, and use it for backup tooling.
- **The superuser.** Remove its network password after initialization, so that it is reachable only
  through the container's socket, which is equivalent to host root anyway (W11), and record that in
  the recovery kit.
- **The audit worker.** Mount the signing key only into it (P4, #197).
- **Activation prerequisite 5.** Record that Doctor's `database.roles`, `database.privileges`, and
  `audit.privileges` checks pass. Activation refuses otherwise.

Development uses the same model. `infrastructure/compose.yaml` and `.env.example` provision both roles
with the same command, so development and production differ only in where passwords come from.

### 10.5 The copy an update goes back to

*Added with [ADR 0152](decisions/0152-the-platform-is-updated-from-the-dashboard.md) §7; how it is made is in
[the server's guide](../../deploy/README.md#an-update-that-undoes-itself).*

An update that undoes itself copies the whole PostgreSQL volume, with the database shut down, before the new
release touches it. The installation's configuration and records are copied beside it.

- **It holds everything the volume does:** every role with its password's verifier, memberships, ownership and
  grants, the event log and the audit's tables. So an undo brings back exactly the roles the older release
  knows, whatever the newer one provisioned, and nothing is provisioned afterwards.
- **Who can read it:** root on the host, as with the volume it is a copy of. It is a Docker volume of its own that no
  service mounts. Only containers without a network do, for as long as they copy, compare or put back. The
  API and the modules never see it. The configuration's copy has the environment files' secrets, in a
  directory of root's, mode `700`.
- **How long:** from the moment before the first migration until the update is decided or undone. A decided one's is
  deleted before anybody is answered, so there is no moment in which an older database could be put over what
  people entered. One that is left without an update is a fault: Doctor warns of it (`platform.update`).
- **It is no backup.** It is on the same disk, unencrypted beyond the disk's own encryption, and the encrypted
  restore point away from the host is made first, every time.
- **The audit's history goes back with the database.** Between the restore point and the decision nobody seals and
  nobody is answered: the audit worker waits behind the closed door. So no checkpoint that left this host is
  newer than what is put back, and the history goes on without a gap.

## 11. Phased implementation roadmap

Each phase is one PR, or two where noted. Each phase leaves `main` deployable, and every phase before P5
keeps single-role mode working.

### P1a — Roles in development and CI (before Task 10)

- **Scope:**
  - `database:provision` (SQL emitter with SCRAM verifiers, idempotent, one transaction);
  - the privilege manifest and its reconciliation at the end of `migrations:apply`;
  - `EKKLESIA_MIGRATION_DATABASE_URL` for the migration commands;
  - Doctor's `database.roles` and `database.privileges` checks;
  - development infrastructure and `.env.example`, provisioning both roles by default;
  - the integration harness provisions both roles, runs migrations as the owner, and runs every runtime
    path (API HTTP, stores, executor, sealer) as the runtime role;
  - Doctor's detection of owner-rights module objects (W15). Reconciliation revokes `PUBLIC`
    `EXECUTE` on every function in `public`, and grants nothing on module views or functions that run
    with the owner's rights.
- **Prerequisites:** ADR 0084 accepted.
- **Privileges and objects:** roles and grants only. No Core migration changes, and no object is
  redefined.
- **Migration strategy:** none. Reconciliation runs inside the existing migration transaction.
- **Tests:**
  - all of #196's acceptance probes as the runtime role (`UPDATE`, `DELETE`, `TRUNCATE`,
    `DISABLE TRIGGER`, and DDL on the audit tables fail with 42501);
  - the manifest equals a migrated database;
  - Doctor passes, and fails for each of:
    - superuser;
    - owner;
    - extra privilege;
    - missing privilege;
    - `PUBLIC` grant;
    - a module definer function, rule, or owner-rights view;
  - reconciliation is idempotent;
  - single-role mode still passes the existing suites;
  - no test weakened.
- **Rollback:** revert the PR; nothing persistent changed outside test databases.
- **Compatibility:** single-role installations unchanged; Better Auth's schema validation unchanged;
  Signage unchanged.
- **Accepted when:** `pnpm verify` and `pnpm test:migrations:integration` pass with a runtime role
  that is neither superuser nor owner.
- **Guarantees:** every Core runtime path is proven to need no superuser, ownership, or DDL.
- **Limits:**
  - the reference deployment still uses one role;
  - the audit append is still invoker;
  - a module migration can still create an owner-rights object, which Doctor reports but nothing
    refuses until P3.

### P1a as implemented

P1a follows the scope above, with these differences and findings. Each is tested in
`core/tests/database-roles.integration.ts`.

- **Two more owner-rights paths, found while building D10's detection.** PostgreSQL runs both as a
  table's owner, whoever causes them, so Doctor reports both:
  - **Cascading foreign keys.** An `ON DELETE` or `ON UPDATE` `CASCADE`, `SET NULL`, or
    `SET DEFAULT` action modifies the referencing table as its owner. That table's ordinary
    triggers, defaults, and checks then run with the owner's privileges, although the runtime role
    caused the change.
  - **Expression indexes and expression statistics.** `ANALYZE`, autovacuum, and `REINDEX` evaluate
    them as the table's owner. A volatile function called from an `IMMUTABLE` one can still write.
- **Shadowing becomes a refusal, not a takeover.** An unprefixed module function that shadows a
  built-in (`public.lower(varchar)`) still wins name resolution. Reconciliation leaves it with no
  `EXECUTE`, so the call fails with `42501` instead of running module code. An operator whose function
  carries the module's prefix is granted, and does take over the comparison. Doctor reports both.
- **Reconciliation revokes from every role but the object's owner**, not only from `PUBLIC` and the
  runtime role. A restore or a template copy otherwise left grants to another installation's role.
- **Provisioning also applies the manifest**, as §10.1 says. It reads module prefixes from the same
  discovery the migrations use.
- **Only installed modules' tables are granted.** A removed module's tables lose their runtime grants
  at the next `migrations:apply`. This fails closed, and the data is untouched.
- **The runtime role cannot create temporary tables** (W14). A module that relied on them now fails
  with `42501`. Signage does not use them.
- **The owner credential is kept out of module-loading processes in development too.**
  `EKKLESIA_MIGRATION_DATABASE_URL` lives in `.env.migrations`, which only the migration commands
  load. The API refuses to start with it in its environment, and Doctor fails.
- **Not done in P1a.** In development, `.env` still carries the container's `POSTGRES_PASSWORD`,
  because Compose reads the same file. The API never uses it.

### P1b as implemented

- **Services.** The reference deployment gains a `migrations` service and a `provision` service:
  - `migrations` holds `migrations.env` only, on the `data` network only;
  - `provision` holds `ekklesia.env` and `migrations.env`, with `network_mode: none`;
  - `deploy/scripts/provision-database.sh` pipes `provision`'s output into `psql` inside `postgres`,
    over the socket.

  `postgres.env` reaches `postgres` alone, and the API's environment, mounts, and container
  configuration are checked by the deploy smoke to hold neither privileged credential.
- **Provisioning and reconciliation never change silently what Ekklesia does not manage.**
  - Provisioning refuses, naming them, when schema `public` holds an object of neither Core nor an
    installed or retained module (retained: one with migration history).
  - Provisioning and reconciliation both refuse when anything grants privileges to a role that is
    neither `PUBLIC`, a superuser, nor an Ekklesia role (one carrying a marker, this installation's or
    another's).

  This replaces P1a's revocation from every non-owner grantee, which would have silently removed a
  third party's grants. A refusal half-way through provisioning undoes everything before it.
- **Doctor distinguishes the superuser states.**
  - An unconverted database connected as a superuser is the D6 warning.
  - A *converted* one (its owner role carries the marker) connected as a superuser is a **failure**:
    an unfinished conversion or recovery mode, never ordinary readiness. This is stricter than §10.2's
    "provisioned, env not switched" warning, because Doctor cannot tell that state from recovery mode
    before P5's flag exists.
- **Doctor's scope** is schema `public`, plus any other schema the runtime role can use. An operator's
  own schema, unreachable by the runtime role, is neither "wrongly owned" nor scanned. Made reachable,
  its `USAGE` grant and its objects are reported.
- **`migrations:apply` refuses (`MIGRATION_ROLE_INVALID`)** to run as the derived runtime role in
  single-role mode, which is the reference deployment's `migrate`. It points at `migrations`.
- **Verifiers stay out of logs.** Provisioning's first statement, which carries no verifier, sets
  `log_min_error_statement = panic` and `log_statement = none` for its transaction, and the scripts
  run `psql` with terse errors and no context.
- **Historical upgrade suites run the upgraded Core as the roles.** The harness restores with the
  superuser, provisions (converting), migrates as the owner, and runs the API, the evaluator, and the
  integrity check as the runtime role.
- **Not done in P1b.** The development `.env` still carries `POSTGRES_PASSWORD`, a developer's own
  boundary. The superuser keeps a network password, usable only with `postgres.env`; removing it is
  P5's installer step.

### P1b — The reference deployment and its smokes (before Task 10)

- **Scope:**
  - `deploy/compose.yaml` gains a `migrations` service and `migrations.env`;
  - `gen-secrets.sh` prints the two passwords;
  - the `deploy/README.md` procedures: conversion (§10.1), recovery mode (§10.3), and a
    new-installation path that provisions the roles before the first migration, as the default;
  - the deploy smokes run as the runtime role;
  - the 0.2.8 upgrade test restores the fixture as the superuser (today's shape), converts it, upgrades
    it as the owner, and runs the API as the runtime role;
  - a test that the migration commands import no module code.
- **Prerequisites:** P1a.
- **Privileges and objects:** as P1a.
- **Migration strategy:** the conversion procedure, run by the operator, never automatically.
- **Tests:**
  - deploy smokes (same-origin, split, lifecycle, restarts) as the runtime role, including a Signage
    package;
  - the upgrade test before and after conversion;
  - a recovery-mode test: the converted database served by the superuser URL set by hand, with Doctor
    failing throughout and passing again once the runtime URL is restored;
  - the API never connects as a superuser in the smoke (`SELECT rolsuper` asserted false);
  - no fallback: no environment of `api`, `migrations`, or `migrate` contains the superuser's
    password, and the API with a wrong runtime password stays not-ready instead of connecting another
    way.
- **Rollback:** recovery mode (§10.3), or reverting the PR.
- **Compatibility:** v0.2.8 upgrades remain supported in both modes.
- **Accepted when:** #196's acceptance criteria 1 and 3 hold: CI runs integration and smokes with a
  non-superuser, non-owner runtime role, and the reference deployment's API does not connect as a
  superuser.
- **Guarantees:** W1, W2 (migrations), W7, W12, and W14 closed for converted installations.
- **Limits:** conversion is a documented procedure, not yet an installer step.

### P2 — The audit under the split (ADR 0080 layer 3, strict form)

- **Scope:**
  - migration 0013:
    - the append function becomes `SECURITY DEFINER` with a fixed `search_path`;
    - `EXECUTE` on every audit function is revoked from `PUBLIC`;
  - the manifest:
    - the runtime role loses `INSERT` on the audit table;
    - the runtime role gains `EXECUTE` on the append function and the capture helpers;
    - the runtime role's `UPDATE` on the sealer row narrows to the five columns the sealer writes:
      `done_snapshot`, `target_snapshot`, `window_key`, `generation`, and `latest_snapshot`. It loses
      `restore_detected_at`, which only the definer append function sets;
  - #210's constants and check gain each function's owner, `SECURITY DEFINER` state, and `EXECUTE`
    grants;
  - Doctor's `audit.privileges` (ADR 0080 §10);
  - the rule for every later append path (#206: the event log's append is trigger-only and definer;
    cursors move only through a Core function).
- **Prerequisites:** P1a. It can land before, beside, or after Task 10. Task 10 must follow its rule
  either way.
- **Privileges and objects:**
  - the append function's properties and grants;
  - the runtime role's grants on the audit table.
- **Migration strategy:** additive and forward-only. The new digest is in the release's constants.
- **Tests:**
  - #196 criterion 2 in full: a direct `INSERT` fails as the runtime role;
  - capture and service records still commit with their change, once each;
  - a failed append still fails the action;
  - #210's suite extended to an `EXECUTE` re-granted to `PUBLIC`, an owner change, and a definer flag
    removed;
  - sign-in latency within tolerance.
- **Rollback:** supported with a stated limit. The previous release runs against the migrated
  database in single-role mode. With split roles, the previous release's integrity check reports the
  changed digest and its sealer stops. The recovery plan is to roll forward, or to restore the backup
  taken before the upgrade.
- **Compatibility:** Signage, Better Auth, and Tasks 7–9 unchanged.
- **Accepted when:**
  - on a converted installation, ADR 0080 §10's `audit.privileges` reports its interim warning, not a
    pass;
  - a direct `INSERT`, and any write to the restore marker, fail as the runtime role.
- **Guarantees:** W5 for appends and the restore marker, and W6, closed.
- **Limits:**
  - forged records through the function remain possible;
  - **the sealer still runs as the runtime role,** so links and the sealer's progress are not yet
    separated (see below).

### Between P2 and P4: what is not yet separated

> **Closed by P4** (§11, *P4 as implemented*). Every probe in the table below is refused to the
> runtime role from P4, and `core/tests/security-audit-privileges.integration.ts` asserts each
> refusal. The section stays as the record of what the interim allowed, and of what an earlier
> release's `migrations:apply` restores if it is run against a P4 database (*P4 as implemented*,
> *Rollback*).

P2 does not separate the sealer. Until P4, the sealer runs in the API process as the runtime role, so
that role keeps `INSERT` on links and `UPDATE` on five columns of the sealer row. Anything that runs as
that role can use them: in-process module code, a SQL injection, or a holder of `DATABASE_URL`.
Verified on PostgreSQL 18.4 (§14.3, *Interim*):

| With the runtime role, between P2 and P4 | Effect | Detected by |
| --- | --- | --- |
| Insert a link with a wrong hash, or for a record out of order | A permanent break in the chain. The runtime role cannot delete it. Repair needs the owner. | `audit:verify`: *removed or reordered*, from that link on |
| Insert a correctly computed link | Nothing new. Link hashes use no secret, so anyone who can read the records can compute them. They prove nothing against this role until Task 12's signed checkpoints. | — |
| Insert a link for a record before the sealer reaches it | The sealer's own insert then fails on the unique record index, and sealing stops | A growing unsealed backlog, which both `audit:verify` and Doctor report, Doctor with its age |
| Move `done_snapshot` forward | Records in between are skipped and never linked | `audit:verify` and Doctor count them as unsealed, and Doctor reports the oldest one's age |
| Change `generation` | Fences the running sealer, which stops until it claims again | The sealer's log; a growing unsealed backlog |
| Clear or regress `latest_snapshot` | Restore checks A and B compare against it. A backup taken afterwards could later be restored without being detected. | **Not detected** today |
| Set `latest_snapshot` so restore check A fires, then call `ekklesia_core_security_audit_rebaseline` with the generation it can read (Task 12) | A spurious re-baseline: every record's reader `xid` rewritten to 2 and the cursor restarted. Nothing is lost or sealed twice, but a restore marker can be produced and cleared at will | The `audit.restore.detected` record it writes, in `audit:verify` and Doctor |
| Take the audit worker's advisory lock while the worker is down, claim, and call `ekklesia_core_security_audit_record_checkpoint` (Task 12) | A checkpoint row with a bogus or no signature. It cannot carry a valid signature: the key is mounted only into the worker | `audit:verify` and Doctor: a signature that fails against the trusted key, or an unsigned checkpoint |
| Clear or set `restore_detected_at` | Refused (`42501`) from P2. The definer append function still sets it when restore check A fires. | — |
| Change or delete a record, a link, or a digest | Refused, as from P1 | — |

**Not a regression.** Today the runtime role is the superuser, and it can do all of this and more.
The interim state is strictly narrower. It is still short of the separation that ADR 0080 layer 3
describes, and neither the documentation nor Doctor may describe it as complete.

**Why P2 still comes first.** P4 depends on P2. Once the sealer leaves the API, the runtime role
loses `UPDATE` on the sealer row entirely. Restore check A, which runs inside the append function and
sets the restore marker, then works only if that function is a definer.

**Recommended ordering change.**

- **P4 no longer waits for Task 12.**
  - It moves the sealer into its own worker and role directly after P2, and before the 0.3.0
    release.
  - Task 12 later adds the checkpoint signer and its key to the same worker.
  - This shortens the interim window from "until Task 12" to one PR.
- **Activation (P5) requires P4,** so no activated installation ever runs in the interim state.
- **Alternatives considered:**
  - *Merge P2 and P4 into one PR.* This removes the interim state on `main`, but doubles one review
    and mixes a migration with a deployment change. Rejected, because the interim state never reaches
    an activated installation either way.
  - *Interim triggers*, for example a trigger keeping `latest_snapshot` monotonic, or one checking link
    continuity. Rejected: each adds a protected object to #210's constants to close a window that P4
    closes structurally. They remain an option if P4 slips past 0.3.0.

### P2 as implemented

Each item is tested in `core/tests/security-audit-privileges.integration.ts` and
`security-audit-integrity.integration.ts`, against real PostgreSQL with separate owner and runtime
credentials.

- **Migration 0016, not 0013.** Core had reached migration 0015 when P2 landed, so P2 is migration
  `core:0016_security_audit_strict_privileges`. No applied migration was changed.
  - It replaces the append function with `CREATE OR REPLACE … SECURITY DEFINER SET search_path =
    pg_catalog, public, pg_temp`, with migration 0015's body unchanged, and records its new digest.
  - It revokes `EXECUTE` from `PUBLIC` on all 58 functions the protection check covers: the audit's
    17 (Tasks 8, 9, and 12) and the event log's 41 (Tasks 10 and 11). The migration does this itself
    because single-role mode has no reconciliation.
- **The manifest** gives the runtime role `SELECT` only on records, and `UPDATE` on the sealer row's
  five progress columns (`SEALER_PROGRESS_COLUMNS`), never `restore_detected_at`. Reconciliation and
  Doctor's `database.privileges` learned column grants for this. `EXECUTE` on the append function is
  the runtime role's.
- **The interim covers Task 12 too.** The runtime role can still call the re-baseline and the audit
  worker's claim and checkpoint functions, which are definers, because the sealer and the worker
  connect as it. Two rows in *Between P2 and P4* say what that allows. P4 removes all three grants.
- **The protection check** also compares each function's owner (the audit table's owner), its
  security mode (`CORE_FUNCTION_MANIFEST`), and, for a definer, its `EXECUTE` grants: none to
  `PUBLIC`, and none to any role but the owner, except the runtime role (the one holding the
  release's direct `SELECT` on the records) where the manifest lets it call that definer. A
  NULL ACL counts as `PUBLIC` `EXECUTE`. `PUBLIC` `EXECUTE` on an invoker function is not a problem
  for the check: it runs with the caller's own privileges. Doctor's `database.privileges` still
  reports it in split mode.
- **Doctor's `audit.privileges`** probes what the connected role can do, with `has_table_privilege`,
  `has_column_privilege`, and `has_any_column_privilege`:
  - it warns that the role owns the audit, in single-role mode or as a superuser;
  - it warns that the role holds more than the release grants;
  - it warns with the P2–P4 interim, the expected state after this phase;
  - it passes only once the role can modify no audit table, which needs P4.
- **Compatibility, forward only.**
  - **An earlier release against a 0016 database** still records changes: its writer and capture
    triggers call the same function, now a definer. But its protection check sees the changed append
    digest, so its sealer stops, and its Doctor fails `audit.capture`.
  - **An earlier release's `migrations:apply`** refuses the database before reconciling anything
    (`MIGRATION_UNKNOWN_APPLIED`: 0016 is not in its inventory).
  - **An earlier release's provisioning** applies its own manifest with no migration check. That
    re-grants `INSERT` on records and `UPDATE` of the restore marker. This release's provisioning,
    or its `migrations:apply`, revokes them again.
  - All three were shown with the earlier release's own code (`main` at `d8c03b6`) against a
    provisioned database migrated to 0016.
  - **A role outside Ekklesia's provisioning** that reached the append function only through
    `PUBLIC` can no longer append, so its audited changes fail, sign-ins included. Doctor's
    `database.roles` already fails such a role (*Unexpected database role*). Provision the roles
    instead.
  - **Single-role mode after `pg_restore --no-acl`** brings default ACLs back, and so `PUBLIC`
    `EXECUTE` on the definers. The sealer then stops on `function-public-execute`, and nothing
    reconciles in that mode. The repair, as the single role, is
    `REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;`: in single-role mode that role
    owns every function and needs no grant. Restoring with ACLs, the documented single-role path,
    keeps the revocations.
- **Recovery plan, tested:** roll forward, then run this release's provisioning or
  `migrations:apply` again; or restore the backup taken before the upgrade.

### P3 — Migration runner safety

- **Scope:**
  - `EXECUTE` containment;
  - the transaction-identity check after each migration;
  - the Core-object guard around each module's migrations;
  - the allow list of object kinds a module migration may create (W15);
  - the integrity and privilege checks before commit;
  - an update note to ADR 0009.
- **Prerequisites:** P1a, for the privilege check before commit. Independent of Task 10.
- **Privileges and objects:** none.
- **Migration strategy:** runner code only; the history format is unchanged.
- **Tests:**
  - each transaction-control statement in a module migration and in a Core fixture: the run is refused
    and nothing commits;
  - each guard case of §14.4, including the undone ones;
  - each owner-rights case of §14.4 is refused: a definer function, a definer trigger function, a
    rule, and an owner-rights view. So are an operator, a cast, and an unprefixed function;
  - a module's own tables, indexes, invoker triggers, and `security_invoker` views pass;
  - every real Core and Signage migration applies;
  - a crash mid-run leaves no history row;
  - errors sanitized.
- **Rollback:** revert the PR. The history and data formats are unchanged.
- **Compatibility:** existing migrations, the history, and checksums are unchanged. A migration that
  relied on transaction control was already broken, and now fails cleanly.
- **Accepted when:** #196 checkpoint 2's items 1 and 2 have tests that fail without the change.
- **Guarantees:** W4 and W15 fixed; W3 reduced to DML.
- **Limits:**
  - DML by module migrations, and module-to-module DDL, are not detected;
  - module migrations remain trusted SQL, and these checks are not isolation (§7).

### P3 as implemented

Each item is tested on real PostgreSQL, with separate owner and runtime credentials, in
`core/tests/migration-runner-safety.integration.ts`. The runner's order of checks and its errors are
tested on a scripted database in `migration-runner-safety.test.ts`, and containment in
`postgres-migration-database.test.ts`.

- **Containment, as designed.** `containMigrationSql` runs each migration's text as
  `DO $ekk_outer_<tag>$ BEGIN EXECUTE $ekk_inner_<tag>$<text>$ekk_inner_<tag>$; END $ekk_outer_<tag>$`.
  - Each tag is 24 random hexadecimal characters, and never one that occurs in the text.
  - Every statement of §14.4's list is refused, in a module migration and in a Core migration
    (`MIGRATION_EXECUTION_FAILED`), and nothing commits.
  - After each migration the runner reads `pg_current_xact_id()` again. A different id, or none,
    stops the run with `MIGRATION_TRANSACTION_LOST`.
  - All 25 Core migrations, the template's, and Signage's (`main` at `224f89a`) apply through it, and
    leave the same catalog as plain execution. That was checked once, with a throwaway comparison
    that is not part of the suite.
- **The Core-object guard covers more than §7 lists.** Its digest (`CORE_OBJECT_STATE_SQL` in
  `core/src/migrations/postgres-database.ts`) adds:
  - Core's indexes and toast tables;
  - `pg_index`, `pg_inherits` (a child table of a Core table), `pg_statistic_ext`, and `pg_sequence`;
  - Core's types, in any schema.

  A constraint counts when it is on a Core table or references one, so a module's foreign key to a
  Core table is refused, as ADR 0074 already forbids. On a migrated database the digest covers
  about 1,770 catalog rows and takes about 16 ms. Core's own migrations are not guarded. Each
  module's are, as one group, and a difference is `MIGRATION_CORE_OBJECTS_CHANGED`, naming the module.
- **The allow list is Doctor's `database.owner-rights` (D10),** read inside the transaction
  (`ownerRightsFindings`). There is one definition of what no module may create, and the runner
  refuses exactly what Doctor fails. That is more kinds than §7 lists: domains, materialized views,
  functions reached from an expression index or expression statistics, and triggers, defaults, and
  checks reached through cascading foreign keys. A refusal is `MIGRATION_OBJECTS_NOT_ALLOWED`. It names
  the module and up to three findings, which are catalog identifiers and never SQL; the error's
  `details` keep them all.
- **Only what the run adds is refused** (ADR 0084 §4, property 5: "new" objects). The findings
  already present just before the first module's migrations, after Core's, are the run's baseline.
  Doctor keeps reporting them, and they do not block an upgrade, with one exception: a trigger on a
  Core table that Core does not ship is also an integrity problem (`trigger-unexpected`), so the
  protections check refuses the run until it is removed. `database-roles.integration.ts` shows both.
- **No module code runs at commit.** A deferrable constraint trigger that isn't Core's would run a
  module's function at `COMMIT`, as the owner, after every check. A test shows one that disables the
  audit's refusal triggers at commit.
  - **Refused outright, in every run:** the runner refuses any deferrable trigger that is not in
    Core's trigger manifest (`CORE_TRIGGER_MANIFEST`), whether or not this run added it
    (`MIGRATION_OBJECTS_NOT_ALLOWED`). It checks before the first module's migrations, naming no
    module, so none runs while one exists; after each module's migrations, naming that module; and
    last before commit in every run, including one of Core's migrations only or one that only
    reconciles the grants. Refusing discards whatever work is already queued, including work a Core
    migration queued for a trigger an earlier release left (tested).
  - **By the manifest, not the table's name:** a deferrable trigger on a Core table the audit's
    integrity check does not cover is refused (tested; a name filter would miss it), and a queued
    event survives renaming its table into Core's namespace, which the Core-object guard refuses in
    a module's run (tested). An event
    queued for a trigger that is then dropped never runs: PostgreSQL discards it (tested), and
    disabling one with events queued is an error. A unit test keeps every constraint trigger Core has
    ever created in the manifest, so a run that stops at an earlier Core is never refused.
  - **Why not fire deferred work earlier:** `SET CONSTRAINTS ALL IMMEDIATE` cannot close this,
    because a trigger can defer itself again when fired early (also tested). It would also move
    Core's capture triggers, which defer to commit by design (ADR 0080 §5), and make deferral
    depend on whether Core had pending migrations.
  - **Unchanged:** a module's deferrable foreign key still defers to commit, alone, after Core's
    migrations, and in a run that only reconciles the grants; it runs no module code (tested).
- **Core's capture still runs at commit.** Privilege reconciliation (P1a) narrows the transaction's
  path to `pg_catalog, pg_temp` until commit, and Core's capture triggers, deferred to commit, name
  Core's functions without a schema. A change to a captured Core table in a split-role run therefore
  failed at `COMMIT`. No released migration writes one, so it never showed. After reconciling, the
  runner sets the path to `pg_catalog, public, pg_temp`: built-ins first, so nothing in `public`
  shadows one. A test shows a Core migration's change captured at commit, not before.
  - **What it changes for modules:** the failure at commit also refused, by accident, a module
    migration's change to a captured Core table. Such a change now commits, and Core's capture
    records it (tested). That is the data-change limit §7 already states; the accidental refusal was
    never a designed protection, and only ever applied to captured tables in split-role mode.
- **The guard's reads run on their own session state.** Each read runs in a savepoint, with
  `SET LOCAL ROLE NONE`, the path `pg_catalog, public, pg_temp`, and standard string literals, and
  then rolls back to it.
  - A path or setting a migration left behind therefore cannot shadow anything the read names, and the
    read changes nothing for the migrations after it.
  - A test puts a module's own `md5` first on the path. Read on the migration's path, it would be
    blamed as a change to Core's objects. Read on the guard's path, it is an unprefixed function, and
    refused.
  - Provisioning gives the owner `CONNECT` only, so no migration can create a temporary relation to
    shadow one of Core's. A test shows the refusal.
- **Protections before commit, when the run leaves this release's Core.**
  - **What runs:** after reconciliation, the runner runs #210's integrity check and, in split-role
    mode, Doctor's privilege comparison (`privilegeDifferences`, now shared).
  - **When:** both describe this release's Core, so they run only when the run applies or already
    holds `NEWEST_CORE_MIGRATION_TAG`. That constant is in `core/src/migrations/core-source.ts`, and a
    unit test holds it equal to the last Core migration. A run that stops at an earlier Core, as an
    upgrade test does, skips them.
  - **Settings:** inside this transaction the audit writer has already set its settings locally, so
    the integrity check compares only database and role defaults there (`sessionSettings: false`).
  - **Which role:** the privilege comparison now always compares the derived runtime role's grants,
    never the session's. Doctor connects as that role, so its output is unchanged.
  - **A problem** is `MIGRATION_PROTECTIONS_FAILED`, with each problem as a finding.
- **A check that cannot complete stops the run:** `MIGRATION_SAFETY_CHECK_FAILED`, and nothing
  commits.
- **Compatibility.**
  - Existing migrations, the history, and checksums are unchanged.
  - A module migration that changes Core's objects, uses transaction control, or creates an object
    outside the allow list now fails cleanly, where it used to apply. No first-party module does any
    of these.
  - `migrations:apply` now refuses a database whose protections are broken in a way reconciliation
    does not repair, such as a changed audit function, a wrong owner, or an `ekklesia.*` default.
    Before P3 it committed, and Doctor failed afterwards. Repair what Doctor names, or restore the
    backup taken before the upgrade, then apply again.
- **Rollback:** revert the PR. The history and data formats are unchanged.
- **Limits, unchanged from §7.**
  - The checks do not detect data changes, or one module's DDL on another module's objects. A
    module's change to a captured Core table is recorded by Core's capture, unless the module also
    sets the audit's attribution settings to silence it, as §7 says.
  - They do not see an object created and removed within one module's migrations that touched none of
    Core's objects.
  - They do not refuse an owner-rights object that was already there and is replaced in place.
- **Accepted when:** this is #196 checkpoint 2's items 1 and 2. Run against `main` before P3
  (`c5dbc01`), 47 of the suite's 60 tests fail. In 45 the run committed instead of being refused.
  In the other two, a captured change to a Core table, by a Core migration and by a module's, failed
  the run at `COMMIT`, reported as `MIGRATION_PRIVILEGES_FAILED` (*Core's capture still runs at
  commit*, above; the misreport is #322). They include every guard case, every allow-list case,
  every deferrable-trigger case, and every transaction-control case
  that PostgreSQL did not already refuse. Three cases were already errors there, in both a module and
  a Core migration:
  - `RELEASE SAVEPOINT` with no savepoint;
  - `COMMIT` in a nested `DO`;
  - `PREPARE TRANSACTION`, refused only because the test cluster disables prepared transactions.

  The other seven that pass there are the stated data-change limit, the admitted kinds, the
  interrupted run, the temporary-relation refusal, the deferrable foreign key's two cases, and the
  dropped trigger whose queued work PostgreSQL discards.

### P4 — The audit worker process (directly after P2; Task 12 adds the signer)

- **Scope:**
  - the sealer runs in its own process and container (the same image, another command) with the
    sealer role;
  - the runtime role loses `INSERT` on links and every `UPDATE` on the sealer row;
  - the API stops starting the sealer;
  - `audit.privileges` changes from its interim warning to a pass.
- **Later, in Task 12:** the checkpoint signer joins the same worker, and the signing key is mounted
  only there (#197).
- **Prerequisites:** P2 (the definer append keeps restore check A working), and D4. It does not wait
  for Task 12.
- **Privileges and objects:** the sealer role's grants; the runtime role's grants on links and
  sealer state.
- **Migration strategy:** grants only. One worker at a time, as today's claim already ensures.
- **Tests:**
  - the API cannot write links or the sealer row (deploy check); from Task 12, it cannot read the key
    either;
  - every *Between P2 and P4* probe is refused as the runtime role;
  - sealing, restore detection, and the integrity stop work in the worker;
  - Doctor reports a stopped worker.
- **Rollback:** run the sealer in the API again with the runtime grants restored. A documented
  procedure.
- **Compatibility:** ADR 0080 §6's "one Core worker in the API process" changes; this needs ADR 0084's
  approval (D4).
- **Accepted when:**
  - `audit.privileges` passes on a converted installation;
  - the runtime role can modify no audit table;
  - with Task 12, #197's acceptance criteria hold.
- **Guarantees:** in-process code can no longer write links or move the sealer, and from Task 12 it
  can no longer re-sign. Together with off-host anchors, a rewrite by in-process code becomes
  detectable.
- **Limits:** forged inserts remain possible; the host administrator can do everything.

### P4 as implemented

P4 is grants, a process, and a credential; no schema migration. Migrations 0011 to 0016 are unchanged,
and every function and trigger digest is the same: the definers check locks and generations, not who
calls, so `EXECUTE` alone decides who reaches them.

**The sealer role.** `<database>_sealer` (D2), provisioned beside the owner and runtime roles, with the
same attributes: `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT`, a
SCRAM verifier computed on the client, no membership in any role or of any role, `CONNECT` on the
database only (no `TEMPORARY`, no `CREATE`), `USAGE` on `public`, and the marker
`ekklesia database role v1; purpose=sealer; database=<database>`. It owns nothing.

**The privilege matrix** (`CORE_TABLE_MANIFEST` and `CORE_FUNCTION_MANIFEST`, reconciled by
`migrations:apply` and by provisioning, compared exactly by Doctor's `database.privileges`):

| Object | Runtime role (API, modules, Doctor) | Sealer role (audit worker) | Why the sealer needs it |
| --- | --- | --- | --- |
| `ekklesia_core_security_audit` (records) | `SELECT` | `SELECT` | Reading the records it seals, and the gap acknowledgement's lookup |
| `…_security_audit_link` | `SELECT` | `SELECT`, `INSERT` | Appending links; the chain's head |
| `…_security_audit_sealer` | `SELECT` | `SELECT`; `UPDATE` of `done_snapshot`, `target_snapshot`, `window_key`, `generation`, `latest_snapshot` | The shared reader's claim, fence (`SELECT … FOR UPDATE`), and windows; restore check B's newest snapshot. **Never `restore_detected_at`.** |
| `…_security_audit_checkpoint` | `SELECT` | `SELECT` | The last checkpoint, chain verification since it; rows only through `record_checkpoint` |
| `…_security_audit_checkpointer` | `SELECT` | `SELECT` | Its claim row; changed only through the claim function |
| `…_security_audit_function` (digests) | `SELECT` | `SELECT` | The protection check before every pass |
| `ekklesia_core_installation` | `SELECT` | `SELECT` | The installation id: the chain's genesis and the checkpoint file's identity |
| Every other Core table, every module and event table | As before | **Nothing** | — |
| `ekklesia_core_security_audit_append(jsonb)` (definer) | `EXECUTE` | `EXECUTE` | `audit.restore.detected` for a host anchor the database does not reach (the checkpointer), and `audit.gap.acknowledge` from the `audit` service |
| `…_security_audit_rebaseline(bigint)` (definer) | **none** | `EXECUTE` | The re-baseline after a restore onto another cluster |
| `…_security_audit_checkpointer_claim()` (definer) | **none** | `EXECUTE` | The audit worker's claim |
| `…_security_audit_record_checkpoint(…)` (definer) | **none** | `EXECUTE` | Recording a signed or unsigned checkpoint |
| Event delivery transitions (definers, ADR 0085 §4) | `EXECUTE` | **none** | — |

The sealer role cannot insert a record directly, change or delete a record, link, checkpoint, or
digest, set or clear the restore marker, read an identity, authorization, module, device, or event
table, create anything, or call an event transition. Each is asserted on real PostgreSQL
(`core/tests/security-audit-privileges.integration.ts`).

**Callable definers, the second route.** Revoking table grants would not have been enough: until P4
the runtime role could call the re-baseline, claim, and checkpoint definers, which run as the owner.
From P4 it holds `EXECUTE` on none of them, so the P2–P4 interim's spurious re-baseline (set
`latest_snapshot`, seal the rest, call the re-baseline with the readable generation) and its bogus
checkpoint (take the worker's advisory lock, claim, record) are both refused at the first statement
(`42501`). Doctor's `audit.privileges` probes `EXECUTE` on the three functions as well as the table
grants, and passes only when the runtime role holds none of them.

**The protection check names each executor exactly.** P2's check let a runtime-callable definer grant
`EXECUTE` to whichever role held direct `SELECT` on the records. Both roles do now, so the check reads
each grantee's provisioning marker instead (a role cannot change its own: `COMMENT ON ROLE` needs
`CREATEROLE`) and allows exactly the roles the manifest names for that function: this installation's
runtime role, its sealer role, both, or neither. The runtime role granted a sealer-only function, the
sealer role granted an event transition, a role without the marker, and another installation's role
are each `function-execute-unexpected`, which stops sealing and signing.

**The worker** (`core/dist/cli/audit-worker.js`, the reference deployment's `audit` service) runs both
jobs over one pool and one credential:

- the sealer, unchanged (`core/src/audit/sealer.ts`): the shared snapshot reader, its generation-fenced
  claim, ordered windows, the protection check before every pass, restore check A and B, the bounded
  sweep, and the re-baseline;
- the checkpoint signer, unchanged (`core/src/audit/checkpointer.ts`): its own claim, the key mounted
  only here, the host file, retention, gap detection, and the acknowledgement it waits for.

Each keeps its own claim (advisory lock namespaces 1 500 000 012 and 1 500 000 013, each on a
dedicated connection, each with a generation fence), so a second worker waits; one whose claim was
superseded cannot commit stale progress (`SNAPSHOT_READER_FENCED`, `E2F01`); and a worker killed
outright loses both locks with its connections, after which the next claims and continues. On
`SIGTERM` the sealer finishes its pass and releases its claim, then the signer checkpoints what was
sealed and releases its own, then the pool closes.

**Liveness and readiness are separate.** The heartbeat file says the process is alive. The status file
records each job's latest outcome and when; the container's healthcheck
(`core/dist/cli/audit-worker-health.js`) is healthy only while both finished a pass recently without
stopping. A worker whose sealing stopped on a changed protection, or whose checkpoints wait for a gap's
acknowledgement, is alive and unhealthy. Doctor cannot read the container's files; it reads the same
facts from the database: `audit.worker` (who holds each claim, in this database only: advisory locks
are per database, and another installation's worker on the same cluster is not this one's),
`audit.sealing` (the unsealed backlog
and its age), and `audit.checkpoints`.

**The credential.** `EKKLESIA_SEALER_DATABASE_URL`, in `audit.env` (root-owned, mode 600), read only by
`audit` and by `provision` (which hashes it and has no network). The worker refuses to run beside
`EKKLESIA_MIGRATION_DATABASE_URL`, and never falls back: a set but unusable sealer URL is an error,
not a reason to try `DATABASE_URL`. The URL is read only for an early refusal (a URL naming another
role, naming its user in a `?user=` parameter, which `pg` lets replace the one before `@`, or naming
none). **The connected session decides** (`verifySealerSession`, before either job starts, and in
`audit:acknowledge-gap` before it writes): in sealer mode it must be the derived sealer role, logged in
as itself, not a superuser; in single-role mode the database must not have been converted (no role
carries its owner or sealer marker), so a superuser `DATABASE_URL` on a converted installation is
refused too. A database not reachable yet is retried, and nothing starts until the check has passed.
The API refuses to start with the sealer credential in its environment, and Doctor fails while it
holds it. `gen-secrets.sh` prints four distinct passwords; provisioning refuses shared ones.

**The API no longer seals in a converted installation.** At start it asks whether its own role owns the
audit's tables. Only then (single-role mode) does it start the in-process sealer, as before; otherwise
it logs that the audit worker seals, and takes no claim. A superuser in recovery mode on a converted
installation does not own them either (the owner role does), so recovery mode does not seal in the API.

**Single-role compatibility (ADR 0084 §7).** An installation not yet converted keeps working with no
change: the API seals in its own process, as before, and the audit worker, given `DATABASE_URL` (the
one role) in `audit.env`, seals and checkpoints through the same claims. The worker refuses
`DATABASE_URL` when it names the runtime, owner, or sealer role of a converted installation, so a
converted installation can never run the worker with the API's credential. Doctor's `audit.privileges`
warns in single-role mode, as before (D6).

**Cutover from P2** (an installation already converted to the owner and runtime roles):

1. Back up.
2. Generate the sealer's password (`gen-secrets.sh` prints `EKKLESIA_SEALER_DATABASE_URL`) and write
   it into `audit.env`, replacing the runtime role's `DATABASE_URL` there. Keep `audit.env` root-owned,
   mode 600.
3. Update `EKKLESIA_IMAGE` and pull.
4. Provision again (`scripts/provision-database.sh`): it creates the sealer role and reconciles the
   grants in one transaction. **From this commit the runtime role can no longer seal**, so a P2 API
   still running stops sealing (fail closed, logged) until the worker starts. Records keep being
   written and wait.
5. Plan, then apply migrations (none pending; the run reconciles again, and reports both roles).
6. `docker compose up -d --wait`: `api` starts without its sealer, `audit` connects as the sealer role,
   seals the backlog, and becomes healthy.
7. Run Doctor: `database.roles`, `database.privileges`, `audit.privileges`, and `audit.worker` pass.

`migrations:apply` before step 4 refuses (`MIGRATION_SEALER_ROLE_MISSING`) and changes nothing.

**Older code against P4 grants, and rollback** (shown with `main` at `8ec75ed`'s own code against a
P4-provisioned database):

- **An earlier API** still records changes (the runtime role keeps the append function). Its
  in-process sealer fails to claim (`SNAPSHOT_READER_CLAIM_FAILED`, logged, retried), and so does its
  checkpoint worker. Nothing is sealed or signed until a P4 worker runs; nothing is lost.
- **An earlier release's `migrations:apply`** succeeds, because P4 adds no migration, and reconciles its
  own P2 manifest: the runtime role regains link `INSERT`, the progress columns, and the three
  definers, and the sealer role loses its grants. That reopens the P2–P4 interim. It is the rollback,
  not an accident to tolerate: the earlier release seals again as the runtime role (shown: `sealed`).
  An earlier release's **provisioning** does the same, and also removes the sealer role's `CONNECT`.
- **Rolling forward:** this release's provisioning or `migrations:apply` restores P4 exactly (shown).
- **During a partial rollout** (an earlier API beside a P4 worker), the earlier API's sealer takes the
  sealer's advisory lock only between failed claims. The worker holds it as soon as it is free, and
  Doctor's `audit.worker` fails while another role holds it.

**What P4 does not change, stated plainly:**

- **A forged record** can still be appended through the append function by anything holding the
  runtime credential, and it is sealed as genuine (ADR 0080 §11).
- **The advisory locks need no privilege.** The runtime role can take the sealer's or the worker's lock
  and hold it, which stalls sealing or signing while it does. It cannot seal, claim, or record anything
  with it. Doctor's `audit.worker` fails, naming the holder, and `audit.sealing` reports the growing
  backlog; the worker continues once the lock is free.
- **The sealer role is powerful by design.** Whoever holds its credential can break the chain, stall
  or skip sealing, and force a re-baseline, and can record an unsigned or wrongly signed checkpoint,
  which verification reports. It cannot sign with the key unless it also holds the key file, which is
  mounted only into the same container. Its credential and the key are therefore the worker's alone.
- **The owner and the superuser** can still do everything, detected only as ADR 0080 §6 says.

### P5 — Stage 2.5 installer and activation

> **Split into two parts** by [ADR 0102](decisions/0102-stage-2-5a-installation-and-operational-setup.md)
> (accepted 2026-11-30), with Stage 2.5's 2.5a and 2.5b:
>
> - **2.5a, the installer** (ADR 0102 §6):
>   - it provisions the owner, runtime, sealer and backup roles before the first migration;
>   - it removes the superuser's network password, and mounts the signing key only into the audit
>     worker;
>   - it offers rotation and repair, and provisions the backup role for backup tooling.
>
>   **The backup role's provisioning is implemented** (slice S1a): `<database>_backup`, one
>   membership of `pg_read_all_data` `WITH INHERIT TRUE, SET FALSE`, `CONNECT` only, optional for an
>   installation made before it; Doctor's `database.roles` checks its effective privileges from the
>   catalogs. It is complete: PR #334, merged as `76fb4d1`.
>
>   **The installer is implemented too** (slice S1b, PR #336, merged as `639af65`). For a new
>   installation:
>   - it provisions the owner, runtime, sealer and backup roles before the first migration;
>   - it removes the superuser's network password;
>   - it revokes PUBLIC's `CONNECT` on the cluster's other databases, on the clusters it creates
>     only;
>   - it mounts the signing key only into the audit worker.
>
>   Rotation and repair are not built yet. Existing installations stay with the documented manual
>   procedure.
>
>   **P3 comes first,** before the installer's first slice. It is complete (PR #321, 2026-12-01).
> - **2.5b, activation:**
>   - recording prerequisite 5, and activation's refusal of a superuser runtime role;
>   - recording recovery mode in the recovery kit;
>   - the restore drill under roles.
>
> Converting existing installations stays the documented manual procedure (§10.1).

- **Scope:** §10.4.
- **Prerequisites:** P1b, P2, P3, and P4. Activation never accepts the interim state between P2 and
  P4.
- **Tests:**
  - a fresh install, a conversion, a rotation, a backup, and a restore drill, all under roles;
  - activation refuses with a superuser runtime role and passes when the checks pass;
  - after activation, the API refuses to start as a superuser without the recovery flag, and starts
    with it, while Doctor fails (§10.3).
- **Rollback:** as P1b.
- **Accepted when:** plan §5's activation prerequisite 5 is recorded by the activation command.
- **Guarantees:** an activated installation never runs with a superuser runtime role, except in
  explicit recovery mode. Recovery mode needs the operator's flag, and Doctor fails throughout it.

### Track M1 — Per-module database roles (later; not #196)

> **Decided in [ADR 0153](decisions/0153-a-database-user-for-each-module.md) (#400), and built:**
> the login, the pool, and migrations that run as the module. It keeps this scope, except that module
> migrations run in the same transaction as Core's, each as the owner of its module's tables.

- **Scope:**
  - one login role per module, with credentials generated and stored by Core;
  - a pool per module for ABI v1 executors;
  - module tables re-owned by their module's role;
  - whose an object is stays the same whatever is installed, removed or restored: two modules whose
    objects' names could be either's are refused together, a removed one included;
  - module migrations on that role's own connection;
  - appends from module roles bound to `session_user`;
  - the legacy facade removed first, since it shares Core's pool.
- **Its own ADR.** It amends ADR 0050's statement that roles in-process are only a correctness tool,
  narrowly: they become containment for threat 1, never a boundary for threat 2.
- **Guarantees:** a module's SQL, including an injection, cannot reach another module or Core.
- **Limits:** none against threat 2 (§6).

### Track M2 — Module host isolation (later; its own ADR)

- **Scope:** option E. A prerequisite for any untrusted module.

## 12. Prerequisites before Stage 2 Task 10

Task 10 adds the event log's tables, its append function, and triggers on the Account tables. Built and
tested as a superuser, nothing would show whether its append path, stream heads, and delivery state
work when the caller cannot write them directly. #206 already requires that shape.

> **Status.** All three prerequisites below are met:
>
> - ADR 0084 is accepted;
> - P1a merged as `ca60e3b`;
> - P1b merged as `a66cd7e`.
>
> #206's requirements for tasks 10 and 11 are now [ADR 0085](decisions/0085-account-event-trust-boundaries.md),
> which is accepted. Task 10 is built on that basis ([event-log.md](../development/event-log.md)). The
> append path is the trigger-only capture function described there, so no callable append function
> exists.

**Task 10 should stay blocked until:**

1. **ADR 0084 is accepted**, including:
   - the privilege manifest rule;
   - the rule that every append path is a `SECURITY DEFINER` function, with a fixed `search_path` and no
     `PUBLIC` `EXECUTE`;
   - for the event log, a trigger-only function that checks `TG_RELID` (#206 item 1).
2. **P1a is merged.** The integration harness gives Task 10's tests a runtime role that is neither
   superuser nor owner, and the manifest and Doctor's privilege check exist for Task 10 to extend.
3. **P1b is merged.** The deploy smoke and the 0.2.8 upgrade test run the API as the runtime role, so
   Task 10's migration is proven on an upgraded installation under roles.

**Task 10 itself then:**

- adds its tables and functions to the manifest;
- grants the runtime role no `INSERT`, `UPDATE`, or `DELETE` on the log, the stream heads, or the
  delivery state;
- tests a direct call of the append path as the runtime role, which fails (#206 acceptance);
- tests `TRUNCATE` on an Account table (#206 item 3).

**Not prerequisites for Task 10:** P2, P3, P4, P5, track M1, and track M2.

- **P2** should land early, so that Task 13's capture triggers extend a finished pattern.
- **P4** should follow P2 directly. It no longer waits for Task 12.
- **P3** should land before the 0.3.0 release. It is implemented (§11, *P3 as implemented*).

## 13. Decisions that need approval

| # | Decision | Recommendation | Tradeoff |
| --- | --- | --- | --- |
| D1 | Installed modules remain trusted code. No document claims module isolation. Unreviewed third-party modules are unsupported until module host isolation (M2). | Accept | Honest, but it limits the ecosystem until M2 |
| D2 | Role names derive from the database name: `<database>_owner`, `_runtime`, `_sealer`, `_backup`. | Accept | Deterministic with no configuration, and no collisions between installations sharing a cluster. A renamed database needs re-provisioning. |
| D3 | ADR 0080 layer 3 takes its strict form: appends only through a `SECURITY DEFINER` function, with no direct `INSERT`. | Accept | One more property in #210's constants. Closes W5 for appends. |
| D4 | The sealer moves to its own process and role (P4), **directly after P2 and without waiting for Task 12**. Task 12 adds the checkpoint signer and its key to the same worker. Until P4, the runtime role can still write links and the sealer's progress, and `audit.privileges` reports that as a warning. | Accept; P4 before 0.3.0 | One more container, earlier than first planned. In exchange the interim window is one PR, not "until Task 12". This is #197's only real remedy. |
| D5 | Module migrations remain administrator-approved, trusted SQL. The runner adds `EXECUTE` containment, the Core-object guard, and the owner-rights allow list (D10). These are safety checks, **not isolation**: a malicious migration's data changes are not detected. DML is a stated limit until M1. | Accept | Fixes atomicity, Core DDL, and owner-rights objects now. Leaves malicious-module isolation to M2, and module-to-module containment of migrations to M1. |
| D6 | When a superuser runtime role stops being allowed, and how recovery works | Doctor warning in single-role mode from P1. **Fail** at activation (P5). After activation, the API refuses to start as a superuser unless the operator sets `EKKLESIA_DATABASE_RECOVERY_MODE=1`, which Doctor fails throughout (§10.3). Nothing ever falls back to a superuser automatically. New installations use the roles from P1b. | Existing installations keep working until they convert. Recovery needs one deliberate flag, and it cannot be the normal state. |
| D7 | All objects stay in schema `public`; no schema per module | Accept for now | Per-module schemas change every module's SQL. Per-module roles (M1) give the same isolation without that. |
| D8 | Track M1 (per-module roles) is approved as later work, with its own ADR *(decided by ADR 0153, for 0.2.15)* | Approve in principle; schedule after Stage 2 | Defense in depth against bugs and injection, not against malicious modules |
| D9 | The `migrations` operator service and `migrations.env` | Accept | One more env file, generated by the same script |
| D10 | *(Added in review.)* No module object may run with the owner's privileges. That excludes `SECURITY DEFINER` functions, rules, views without `security_invoker`, operators, casts, aggregates, and unprefixed functions. Doctor detects them from P1a, and the runner refuses them from P3. | Accept | Modules lose definer functions and owner-rights views, which Signage does not use. Without the rule, a module migration can give the runtime role a way past the audit's protections (W15, verified). |

## 14. Verification evidence

**Environment:**

- a disposable `postgres:18.4-alpine3.24` container, with the same image digest as
  `deploy/compose.yaml`;
- started with `--network none` and removed afterwards;
- no production service or persistent database was touched;
- each probe ran in `BEGIN … ROLLBACK`, so probes could not affect each other.

Role names in the experiments use the prefix `ekk_`. *Denied* shows the SQLSTATE: `42501` is
insufficient privilege, and `P0001` is a refusal raised by a trigger or function.

### 14.1 Setup

```sql
-- As the bootstrap superuser.
CREATE ROLE ekk_owner   LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE ekk_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE ekk OWNER postgres;
\c ekk
REVOKE ALL ON DATABASE ekk FROM PUBLIC;
GRANT CONNECT ON DATABASE ekk TO ekk_owner, ekk_runtime;
ALTER SCHEMA public OWNER TO ekk_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO ekk_runtime;
```

- Core migrations 0000–0012 applied as `ekk_owner`, each in one transaction: **all 13 succeeded**, and
  the owner owns all 21 tables.
- Signage's `0000_initial` and `0001_image_folders` applied as the owner: both succeeded.
- No Core runtime code issues DDL: a search of `core/src` and `apps/api/src` outside migrations found
  none.
- The runtime grants followed ADR 0080 layer 3 as written:
  - DML on ordinary tables;
  - `SELECT` and `INSERT` on the audit and its links;
  - `SELECT` and `UPDATE` on the sealer row;
  - `SELECT` on the frozen tables and the digests.

### 14.2 The runtime role

| Probe, as the runtime role | Result |
| --- | --- |
| Sign-in: insert a session; the capture trigger appends | Allowed, one `auth.signin` |
| Service record through the append function, then an attributed grant | Allowed |
| An unattributed grant is captured | Allowed, one `database.change.unattributed` |
| Signage inserts its own row | Allowed |
| `UPDATE`, `DELETE`, `TRUNCATE` on the audit; `UPDATE` on a link | Denied `42501` |
| `ALTER TABLE … DISABLE TRIGGER` on an audit or a capture trigger | Denied `42501` |
| `CREATE OR REPLACE` the append function | Denied `42501` |
| Rewrite a recorded digest | Denied `42501` |
| `CREATE TABLE`; write the migration history | Denied `42501` |
| `CREATE SCHEMA ekk_runtime` (a `"$user"` shadow) | Denied `42501` |
| `CREATE TEMP TABLE ekklesia_core_grant`; `CREATE FUNCTION pg_temp.…` | Denied `42501` |
| `ALTER TABLE` on Signage's table | Denied `42501` |
| `SET ROLE` to the owner | Denied `42501` |
| `ALTER DATABASE … SET ekklesia.audit_attributed`; the same on its own role | Denied `42501` |
| `COPY … TO PROGRAM`; `pg_read_file`; an event-trigger function | Denied `42501` |
| `ALTER ROLE` its own password | **Allowed** (W10) |
| Read Signage's tables, the video module's secret column, or password hashes | **Allowed**: one shared role does not isolate (§6) |
| Silence a capture with the attribution flag | **Allowed**: the limit ADR 0080 §5 states |

### 14.3 Layer 3: as written, and in the strict form

| Probe | As written (INSERT and SELECT) | Strict form (definer append, sealer role) |
| --- | --- | --- |
| Direct `INSERT` into the audit, with the guard flag set | **Allowed**: skips the function's validation | Denied `42501` |
| Direct `INSERT` without the flag | Denied `P0001` (the guard) | Denied |
| Forge a Core record through the append function | Allowed | Allowed: ADR 0080 §11's limit |
| Insert a link | **Allowed** | Denied `42501` |
| Move the sealer's position forward | **Allowed** | Denied `42501` |
| Sign-in, unattributed grant, and email change each recorded through the definer function | Allowed | Allowed |
| Sealer role: insert a link, update its row | — | Allowed |
| Sealer role: change a record, read identity tables, append | — | Denied `42501` |

The append function after the strict form: `prosecdef = t`,
`proconfig = {search_path=pg_catalog, public, pg_temp}`, and `EXECUTE` held only by the owner and the
runtime role.

**Interim: P2 applied, the sealer still running as the runtime role.** This was a second run on a fresh
container with the same image, from the review of PR #212.

- Migrations 0000–0012 were applied as the owner.
- The append function was then made a definer, and the runtime role lost `INSERT` on the audit.
- The runtime role kept `INSERT` on links, and `UPDATE` on the sealer row's five sealer columns only.

| Probe, as the runtime role | Result |
| --- | --- |
| Append through the definer function | Allowed |
| Direct `INSERT` into the audit, with the guard flag set | Denied `42501` |
| Insert a link with all-zero hashes | **Allowed** |
| Delete or update that link afterwards | Denied `42501`: it stays |
| Move `done_snapshot`; change `generation`; clear `latest_snapshot` | **Allowed** |
| Clear `restore_detected_at`; set it | Denied `42501` |
| Make restore check A fire (a `latest_snapshot` in which the current transaction is visible), then append | The definer function set the restore marker |

### 14.4 The migration runner

**Today's behavior, reproduced.** As the owner: `BEGIN`; insert a history row; then one simple-query
batch, `CREATE TABLE mod_a …; COMMIT; CREATE TABLE mod_b …; SELECT 1/0`; then `ROLLBACK`.

- Result: `division by zero`, then "there is no transaction in progress".
- Afterwards the history row and `mod_a` exist; `mod_b` does not.
- That is a partly applied run, with a history row for work the runner reported as failed.

**Each case through PL/pgSQL `EXECUTE`, inside the runner's transaction:**

| Migration text | Result | Anything committed |
| --- | --- | --- |
| Several DDL statements | Applied | — |
| `… COMMIT; …` | `EXECUTE of transaction commands is not implemented` | No |
| `ROLLBACK`, `BEGIN`, `START TRANSACTION`, `SAVEPOINT`, `RELEASE SAVEPOINT`, `PREPARE TRANSACTION`, `COMMIT AND CHAIN` | Same error | No |
| `DO $$ BEGIN …; COMMIT; END $$` | `invalid transaction termination` | No |
| `CREATE INDEX CONCURRENTLY`, `VACUUM` | `cannot run inside a transaction block` | No |
| `SET ROLE ekk_runtime` (the owner is not a member) | Denied | No |
| `RESET ROLE` | Applied: why `SET ROLE` cannot confine a migration | — |

All 13 Core migrations and both Signage migrations applied through
`DO $tag$ BEGIN EXECUTE $tag2$…$tag2$; END $tag$` produce the same catalog as plain execution: tables,
constraints, triggers with their definitions and enabled state, and function bodies. The only
differences were the test's own extra tables.

**The Core-object guard.** The tuple-identity digest was taken before and after, inside one
transaction, as the owner:

| Module migration does | Guard |
| --- | --- |
| Creates, fills, and indexes its own table | Passes |
| Adds a trigger to its own table | Passes |
| Disables an audit trigger, deletes every audit row, re-enables it | **Detected** |
| Replaces an audit function with an identical body | **Detected** |
| Drops and recreates a capture trigger identically | **Detected** |
| `GRANT UPDATE` on the audit to the runtime role | **Detected** |
| `GRANT` then `REVOKE` (net equal) | **Detected** |
| `ALTER DEFAULT PRIVILEGES` | **Detected** |
| Adds a column to a Core table | **Detected** |
| An `ekklesia_core_%` overload | **Detected** |
| Renames a Core table and creates a lookalike | **Detected** |
| Sets a role default for itself | Refused by PostgreSQL |
| Inserts an attributed platform owner (DML only) | **Not detected**: the stated limit (§7) |

**Owner-rights objects (W15).** These come from the second run.

- **The setup.** A module migration, as the owner, created only objects with its own prefix, so the
  Core-object guard passes them:
  - a definer function;
  - a definer trigger function on its own table;
  - a rule on another of its tables;
  - two plain views over Core tables.
- **The grants.** The module-table grant rule then gave the runtime role DML on the module's
  relations.
- **The probes.** Each one ran as the runtime role, inside a transaction that was rolled back.

| Probe, as the runtime role | Result |
| --- | --- |
| Call the definer function, which disables the audit's refusal trigger; then delete a record through a view | **Trigger disabled; record deleted** |
| Insert a record through a plain view, with the guard flag set | **Inserted, skipping the append function's validation** |
| Clear the restore marker through a plain view | **Allowed** |
| Insert into the module table carrying the rule, whose action clears the restore marker | **Marker cleared** |
| Update a record through a plain view, with the triggers enabled | Denied `P0001`: layer 2 still holds when nothing disables it |
| The definer function with `EXECUTE` revoked from `PUBLIC` | Denied `42501` |
| Insert into a table whose definer trigger function has `EXECUTE` revoked | **Marker cleared**: trigger functions need no `EXECUTE` |
| Clear the restore marker through a `security_invoker` view | Denied `42501` |

Catalog queries, run as the runtime role, listed:

- each module definer function (`pg_proc.prosecdef`);
- the rule (`pg_rewrite`, rule name other than `_RETURN`);
- both views without `security_invoker=true` (`pg_class.reloptions`).

Signage's migrations `0000_initial` and `0001_image_folders` create no function, view, rule, or
trigger. Operators, casts, aggregates, and function shadowing were not probed.

### 14.5 Modules

| Probe | Result |
| --- | --- |
| Video's own login role: its own table | Allowed |
| Video role: Signage's table; Core accounts | Denied `42501` |
| Video role: `SET ROLE` to Signage's role | Denied `42501` |
| Signage role: Video's table | Denied `42501` |
| Video role: the append function, with `EXECUTE` still granted to `PUBLIC` | Reached the function's own validation (`P0001`): W6 |
| A gateway login with `SET`-only membership in both module roles, `SET LOCAL ROLE` to Video, then `SELECT set_config('role', 'ekk_mod_signage', true)` | **Switched to Signage** and read its table |
| The same, with `RESET ROLE` then `SET LOCAL ROLE` to Signage | **Switched** |

### 14.6 Upgrade, backup, and restore

**Upgrading the 0.2.8 fixture:**

- Restored as the superuser, today's shape: 29 objects owned by the superuser.
- The conversion transaction (schema and object ownership to the owner role, `PUBLIC` rights revoked)
  left 0 objects not owned by the owner.
- As the owner: 0011, 0012, and Signage 0001 applied; the 14 authorization rows were imported.
- As the runtime role:
  - Signage's 0.2.8 content was readable;
  - a new sign-in was captured;
  - the owner table was readable;
  - deleting imported audit rows and writing the frozen authorization audit were denied (`42501`).
- The superuser still read and wrote everything, which is the rollback path.

**Backup and restore:**

- A role with only `pg_read_all_data` produced a full custom-format dump. It could not write, and it
  could read password hashes.
- The dump restored with `pg_restore --no-owner --no-privileges` as the owner role into an empty,
  provisioned database:
  - every record present;
  - 0 triggers not `ENABLE ALWAYS`;
  - every object owned by the owner;
  - 0 grants for the runtime role, which provisioning must reapply (W13).
