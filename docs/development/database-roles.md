# Database roles in development and CI

ADR 0084 separates the database identity Ekklesia uses into roles: a **runtime** role that the API,
Doctor, and the operator commands use, an **owner** role that only migrations use, and a **sealer**
role that only the audit worker uses (phase P4). [ADR
0153](../architecture/decisions/0153-a-database-user-for-each-module.md) gives each module
two more: a login, and the owner of its tables. Phase P1a
applied that to development and CI, described here; phase P1b to the reference deployment, where
`deploy/README.md` ([Database roles](../../deploy/README.md#database-roles)) is the operator's guide,
including converting an existing installation and recovery mode.

The design, the reasons, and the later phases are in
[Database trust boundaries](../architecture/database-trust-boundaries.md) and
[ADR 0084](../architecture/decisions/0084-database-roles-migration-authority-and-module-trust.md).

## The roles

| Role | Name | Used by | Can |
| --- | --- | --- | --- |
| Owner | `<database>_owner` | `pnpm migrations:apply`, `pnpm migrations:plan` | Own schema `public` and everything of Core's in it; run DDL; grant; act as the owner of a module's tables |
| Runtime | `<database>_runtime` | The API, Doctor, every other command | Exactly Core's privilege manifest: no DDL, no ownership, no `TRUNCATE`, no `TEMPORARY`; reads the audit and appends through its definer function only |
| Sealer | `<database>_sealer` | `pnpm audit:worker`, `pnpm audit:acknowledge-gap`, `pnpm audit:suspect-key` | The audit worker's grants alone: read the audit, insert links, move the sealer's progress, call the re-baseline and the checkpoint functions; nothing on any other table |
| Backup | `<database>_backup` | Backups (slice S6); provisioned from `.env.backup` | Read every table, through one membership of `pg_read_all_data` that it inherits and can never `SET ROLE` to; it changes no table: no grant but `CONNECT`, nothing owned, no temporary object, no sequence, no privileged routine, no bypass of row-level security. Like every role that can connect, it can still take advisory locks, send notifications, and create large objects (Doctor counts any it owns). It cannot read large objects (`pg_read_all_data` does not cover them), so Doctor fails while one exists: `pg_dump` as it would fail rather than leave it out. `pg_dump` works as it otherwise. PostgreSQL 16 or later. |
| A module's login, one each | `<database>_module_<module id>` | The API, for that module's `services.database` | Read and write that module's own tables, and call the functions Core offers in a module's transaction (`ekklesia_core_module_*`). Nothing of Core's tables, no other module's, no DDL, no ownership, at most ten sessions |
| The owner of a module's tables, one each | `<database>_tables_<module id>` | `pnpm migrations:apply`, for that module's migrations | Own that module's tables, sequences, functions and types. It can't sign in, and only the owner role may act as it. It may create in schema `public` only while that module's migrations run |

**A module's roles are made by provisioning only,** for each module in the installed-modules directory. It
gives the module everything that carries its name, too: a module's tables never belong to Core's owner role.
One that was removed keeps the owner of its tables for as long as they are there. Provisioning
closes the login of a module that is no longer there: no sign-in, no password. The password is an
HMAC-SHA-256 of the database's name and the module's id, keyed with `EKKLESIA_MODULE_DATABASE_SECRET`, so
nothing stores it. The API and provisioning each work it out. A comment on the role, which only a
superuser can write, says which module it is, and Core's functions read the module from there.

**Whose a table is, its name says,** and it says so for good: no two modules may be installed whose
tables' names could be either's, such as `songs` and `songs-import`. A removed module counts, because its
tables stay. Discovery, the migration run, provisioning and the reconciliation of privileges each refuse
such a pair before they change anything, and Doctor looks for one on its own. So nothing that is
installed, removed or restored later hands a table to another module's login.

**This is not isolation.** It holds a module's own mistake, or an SQL injection in it, to its own tables.
Modules run in the API's process, so one written to do harm can read the secret and every credential there
([security.md](security.md)).

The backup role (ADR 0102 §6, slice S1a) is optional: without `.env.backup` (`backup.env` in the
reference deployment) provisioning creates none, and Doctor warns. One that exists is never dropped,
and provisioning without its credential leaves its password alone while restoring its shape.

None is a superuser, and none can create a schema, a database, or a role. The names are derived
from the database name (decision D2); a name too long for PostgreSQL's 63-byte limit is shortened
with a hash of the whole name, never truncated silently.

The development PostgreSQL container's own superuser (`POSTGRES_USER`) only initializes the cluster
and provisions the roles, through the container's socket. Nothing in Ekklesia connects as it.

## Setting up

```bash
cp .env.example .env
cp .env.migrations.example .env.migrations
cp .env.audit.example .env.audit
cp .env.backup.example .env.backup   # optional: the read-only backup role (ADR 0102 §6)
pnpm infrastructure:up     # starts the containers, then provisions the roles
pnpm migrations:apply      # as the owner: applies migrations and reconciles both roles' grants
pnpm audit:worker          # as the sealer: seals the audit and records checkpoints (keep it running)
pnpm doctor
```

- **`.env`** holds `DATABASE_URL`, the runtime role's connection, and
  `EKKLESIA_MODULE_DATABASE_SECRET`, which modules' passwords are made from. `.env.example`'s is for
  development only.
- **`.env.migrations`** holds `EKKLESIA_MIGRATION_DATABASE_URL`, the owner role's connection. Only the
  migration commands load it, with the operator commands that run as the owner
  (`pnpm accounts:deactivate`/`reactivate`, ADR 0088; `pnpm permissions:records`/`reactivate`,
  ADR 0089), which read module manifests at most and never load module code. The API refuses to start with it in its environment, and Doctor fails,
  because both load module code.
- **`.env.audit`** holds `EKKLESIA_SEALER_DATABASE_URL`, the sealer role's connection. Only the audit
  worker, the gap acknowledgement, and provisioning load it. The API refuses to start with it, and
  Doctor fails while it holds it. In a split-role database the API does not seal: without
  `pnpm audit:worker` running, records wait unsealed and Doctor's `audit.worker` warns.
- **`pnpm database:provision`** provisions or repairs the roles on its own. `pnpm infrastructure:up`
  runs it after the containers are healthy. It is idempotent. **Run it again whenever you add a module to
  `modules/` or take one out,** before `pnpm migrations:apply`.

The provisioning SQL is generated by `core/dist/cli/provision-database.js` from those URLs, the modules'
secret, and the installed modules, and piped
into `psql` inside the container. It carries SCRAM-SHA-256 verifiers computed on your machine, never a
password, and the command refuses to print it to a terminal.

### An existing development database

Your old `.env` still works: with `DATABASE_URL` pointing at the superuser and no
`.env.migrations`, everything runs in **single-role mode** as before, and `pnpm doctor` warns about
it. To convert:

1. Copy the new `DATABASE_URL` and `EKKLESIA_MODULE_DATABASE_SECRET` from `.env.example` into `.env`, and copy `.env.migrations.example` to
   `.env.migrations` and `.env.audit.example` to `.env.audit`.
2. Run `pnpm database:provision`. It creates the roles, gives schema `public` and Core's objects to the
   owner role and each module's to the owner of its tables, and applies the grants. Your data is not
   touched.
3. Run `pnpm migrations:apply`, start `pnpm audit:worker`, then run `pnpm doctor`.

A database converted before P4 has no sealer role: copy `.env.audit.example` to `.env.audit` and run
`pnpm database:provision` again. Until then `pnpm migrations:apply` refuses with
`MIGRATION_SEALER_ROLE_MISSING` and changes nothing.

A database converted before ADR 0153 has no roles for modules: copy `EKKLESIA_MODULE_DATABASE_SECRET`
from `.env.example` into `.env`, run `pnpm database:provision`, then `pnpm migrations:apply`. In
**single-role mode** there are no logins, and modules use the one role, as before.

### When something is wrong

- **`database.roles` fails**: `DATABASE_URL` is not the derived runtime role, the runtime role has an
  attribute or a membership it should not, another role is a member of the owner, runtime or sealer
  role, whatever the membership's options (it would reach everything that role may do, or could switch
  to it; provisioning again removes it), or `EKKLESIA_MIGRATION_DATABASE_URL` is in `.env`.
- **`database.privileges` fails**: grants differ from the manifest. `pnpm migrations:apply` reconciles
  grants even when nothing is pending; `pnpm database:provision` also repairs ownership and settings.
- **`database.modules` fails**: an installed module has no login, or can't sign in with it; a login is
  open for a module that isn't installed; or the owner of a module's tables is missing, or isn't as
  provisioning makes it. Run `pnpm database:provision`. It warns when PostgreSQL's `max_connections` is too
  low for the installed modules.
- **`migrations:apply` refuses** with `MIGRATION_MODULE_ROLES_MISSING`, or the API stops at start because
  a module can't sign in: the installed modules changed since the last provisioning, or a module's tables
  belong to somebody else, as after a restore. It also refuses to run a module's migrations while the owner
  of its tables may do anything beyond them, and names what. Run `pnpm database:provision`. A right on
  something that isn't Ekklesia's, such as a server parameter, is for whoever gave it to take back. Nothing
  falls back to the runtime role, or to Core's owner role.
- **Two modules' tables can't be told apart** (`MODULE_ID_OVERLAP`, `MIGRATION_MODULE_IDS_OVERLAP`,
  `database.modules`, or provisioning's own message): one module's id continues another's after a hyphen.
  Take the one you added last out of `modules/`. Nothing was changed.
- **`database.owner-rights` fails**: an object runs code with its owner's privileges (D10). See below.
- **Recovery mode** (ADR 0084 §7): to run against the superuser on purpose, point `DATABASE_URL` at it
  and move `.env.migrations` away. On a converted database Doctor's `database.roles` **fails**
  throughout; it only warns on a database that was never converted. Nothing ever falls back to the
  superuser on its own.
- **`migrations:apply` refuses** with `MIGRATION_ROLE_INVALID` when `DATABASE_URL` is the runtime role
  and `.env.migrations` is missing: migrations never run as the runtime role.
- **Provisioning refuses** when schema `public` holds an object that belongs to neither Core nor an
  installed or retained module, or when anything grants privileges to a role Ekklesia does not
  manage. It names them; move or remove them, then run it again. Nothing is changed by a refusal.

## What Doctor checks

- **`database.roles`**: which role `DATABASE_URL` is. A superuser is a warning on an unconverted
  database (D6), and a failure on a converted one (an unfinished conversion, or recovery mode);
  anything else wrong is a failure. That includes a member of the owner, runtime or sealer role: a
  membership in either direction would hand that role's reach to a role Ekklesia does not manage
  (#235). **The backup role** is read from the catalogs too: it fails for any membership other than
  an inherited, unsettable, ungrantable `pg_read_all_data`, any member of its own, an attribute such
  as `BYPASSRLS`, anything it owns, a default privilege naming it, and anything PostgreSQL's
  `has_*_privilege` functions say it may do beyond reading (writes on any table or column, a
  sequence's `USAGE` or `UPDATE`, `CREATE` on a schema or the database, `TEMPORARY`, `MAINTAIN`, and
  `EXECUTE` on any `SECURITY DEFINER` routine, a module's included). **Every** grant of
  `pg_read_all_data` is checked, one per grantor, so a safe one never hides an unsafe one. Large
  objects count too: one it may update, `lo_compat_privileges` on, or one it cannot read (no complete
  backup could be made) each fails. So does its credential, `EKKLESIA_BACKUP_DATABASE_URL`, in
  Doctor's own environment; the API refuses to start with it. Its absence is a warning.
- **`database.privileges`**: every grant compared exactly with Core's manifest
  (`core/src/database/privileges.ts`) and the module rule. Missing or extra privileges, a `PUBLIC`
  grant, a grant to another role, a wrong owner, a default privilege, or an `ekklesia.*` setting each
  fail. Its passing result also names what is still transitional (below).
- **`database.modules`** (ADR 0153): each installed module's login is there with its marker, and Doctor can
  sign in as it. No login is open for a module that isn't installed, and no table could be another
  module's by its name. The owner of each module's tables, a removed module's included, can't sign in, and
  only the owner role may act as it, without inheriting anything. The server has room for every module's
  connections: five each, beside 30 for everything else.
- **`database.owner-rights`**: decision D10. It fails on any object through which code runs with its
  owner's privileges whoever triggers it: for a module's, those of the owner of its tables, and for
  anything else, those of Core's owner role:
  - `SECURITY DEFINER` functions (trigger functions included) and functions that switch role;
  - rules;
  - views without `security_invoker`, and materialized views;
  - operators, casts, aggregates, domains, and other kinds a module may not create;
  - functions without an installed module's prefix, which can shadow built-ins;
  - functions reached from an expression index or expression statistics, which `ANALYZE` and
    autovacuum run as the table's owner;
  - triggers, defaults, and checks on a table that a cascading foreign key modifies, which run as that
    table's owner;
  - triggers on Core tables that Core does not ship.

  Since P3, `migrations:apply` refuses any of these that a module's migrations add, before commit
  (below). Neither sees a migration's changes to data, and Doctor cannot see an object a migration
  created and removed before it ran.

## Writing a migration

- Never name a role, and never `GRANT` or `REVOKE`: grants come from the manifest.
- A new Core table or function needs an entry in `core/src/database/privileges.ts`. A test holds the
  manifest equal to a migrated database, so forgetting fails CI.
- A module's tables, sequences, `security_invoker` views, and `SECURITY INVOKER` functions named with
  its prefix are granted to that module's own login automatically, and to no other role. Nothing else is.
- Neither the runtime role nor a module's login can create temporary tables. A module that relied on them will fail with
  SQLSTATE `42501`. In a provisioned database, nor can the owner role, so neither can a migration.
- **A module's migrations run as the owner of that module's tables** (ADR 0153 §5). They make, change and
  drop what is the module's. PostgreSQL refuses them every other module's tables and all of Core's, its
  functions included (`MIGRATION_EXECUTION_FAILED`): reading them, changing them, or a foreign key to one. Each migration's text
  runs inside a function of its own, which that role owns and the runner drops afterwards, so `SET ROLE` and
  `RESET ROLE` are refused too. Before any of it runs, the runner checks that the role is as provisioning
  makes it and has no right on anything but the module's own (`MIGRATION_MODULE_ROLES_MISSING`). Settings a
  migration makes end with that module's migrations. Core's own
  migrations run as the owner role.
- **Two things differ in single-role mode,** where one role does everything: PostgreSQL refuses none of
  that, and the runner's own rules below are what is left. So try a migration with the separate roles
  before you release it.
- **What the runner refuses** (ADR 0084 P3). Each refusal rolls back the whole run and names the
  module; the error never contains SQL.
  - **Transaction control:** `COMMIT`, `ROLLBACK`, `BEGIN`, `SAVEPOINT`, `PREPARE TRANSACTION`, and
    the like, even inside a `DO` block (`MIGRATION_EXECUTION_FAILED`). A migration's text runs inside
    PL/pgSQL `EXECUTE`.
  - **A deferrable trigger that isn't Core's,** existing or new, in every run, even one with no
    module migration pending: it would run at commit, after the checks
    (`MIGRATION_OBJECTS_NOT_ALLOWED`). A deferrable foreign key is fine.
  - **Any change to Core's objects** by a module's migrations, even one undone before they end
    (`MIGRATION_CORE_OBJECTS_CHANGED`). That includes an index, trigger, policy, or rule on a Core
    table, a foreign key to one, a child table of one, an overload of a Core function, default
    privileges, and role or database settings.
  - **An object Doctor's `database.owner-rights` fails** (the list above), when the run added it
    (`MIGRATION_OBJECTS_NOT_ALLOWED`, naming up to three).
  - **A name without the module's own prefix,** for a table, view, sequence, function or type that a
    module's migrations add (`MIGRATION_OBJECTS_NOT_ALLOWED`). Another installed module's prefix is
    refused too: whose something is, and who may use it, follow its name.
  - **Broken protections before commit:** the audit's integrity check, and the privilege comparison
    (`MIGRATION_PROTECTIONS_FAILED`). Run `pnpm doctor` for the cause.
- What a module's migrations do to the module's own data is not checked. They stay reviewed before release
  (ADR 0084 §4).

## Tests

Every PostgreSQL integration suite runs as these roles: migrations as the owner, everything else as
the runtime role. `core/tests/support/restricted-database.ts` (and its API copy) provisions each
suite database with the same SQL `pnpm database:provision` emits, and a suite that uses a module names it
so that it gets its two roles. `asTablesOwner` there does what a module's migration could, without the
runner's checks. The cluster superuser's URL,
`EKKLESIA_TEST_POSTGRES_ADMIN_URL`, is used only to create, provision, and drop databases, and by the
few suites `tests/integration-roles.test.ts` names with their reasons. A test that needs DDL as a
fixture (a broken trigger, a revoked privilege) does it as the owner, never through the runtime
connection.

## Still transitional after P4

These are deliberate, asserted by tests, and reported by Doctor. Nothing here claims they are closed.
Since P2 (migration 0016) the runtime role can no longer insert audit records directly or update the
restore marker; since P4 it can no longer insert links, move the sealer's progress, or call the
re-baseline or the checkpoint functions. It appends through the definer append function, and the audit
worker seals as the sealer role. Since ADR 0153 it reads and writes no module's table.

| What the runtime role still can do | Until |
| --- | --- |
| Append a forged record through the append function, which is sealed as genuine (ADR 0080 §11) | Not planned: a stated limit |
| Hold the sealer's or the audit worker's advisory lock, which needs no privilege, stalling them while it does (Doctor's `audit.worker` fails, naming it) | Not planned: detected |
| Use an owner-rights object a module migration left behind before P3 (Doctor reports it; the runner refuses new ones) | Until it is removed |

In development, `.env` also still holds the container's `POSTGRES_PASSWORD`, because Compose reads
it from the same file and `pnpm api:start` loads that file: a module running in a development API
process can read it. A developer's workstation is the developer's own trust boundary, so P1b leaves
this as it is. The reference deployment does not share the problem: `postgres.env` reaches only the
`postgres` container, and the deploy smoke checks that the API's process cannot read it.
