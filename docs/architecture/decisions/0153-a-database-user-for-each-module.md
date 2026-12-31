# 0153: A database user for each module, and Core knows which module asks

- Status: Accepted on the maintainer's approval of the pull request that adds it. It records three of
  the maintainer's decisions of 2026-12-28 (UTC):
  - **00:53:** modules get each other's information only through Core, and that can be seen in the audit;
  - **00:54:** ordinary questions may be summed up there; access to sensitive information is recorded
    every time;
  - **01:39:** this design is approved and built for release 0.2.15.
- Amended by [0167](0167-changes-reach-the-backup-within-seconds.md) §2 (2026-12-30), once it is built: §1, one
  more login that belongs to no module, with `REPLICATION` and nothing else.
- Amended by [0157](0157-a-person-asks-once-and-every-module-answers.md) §7 and §8 (2026-12-31), once it is built: a removed module's login stays
  open for Core's own work as long as something about people is left, without the right to Core's functions, and what the module left in the database
  is switched off (§1, §6). A module's login may write the tables of its map anew.
- Date: 2026-12-28
- Tracking: issue #400 (this is its first step). §4 also ends, for a module's SQL, the risk 0085 §4.4
  states.
- **Amends:**
  - [0084](0084-database-roles-migration-authority-and-module-trust.md) §1 to §4: two more roles for each
    module, the module rule of the privilege manifest, and what a module's migrations run as. This is the
    decision its §3 left for later, and it comes earlier than decision D8 planned;
  - [0016](0016-module-database-access.md): one pool per API process becomes one for Core and one for
    each installed module (§3 below). The legacy database facade is removed (§7);
  - [0050](0050-module-database-abi-v1.md), *A correctness boundary, not a security boundary*: the ABI
    itself stays one. Behind it, PostgreSQL now refuses what isn't the module's. Its phase 3 is done (§7);
  - [0085](0085-account-event-trust-boundaries.md) §4.4,
    [0096](0096-relationship-grants-in-the-module-transaction.md) §3 and
    [0139](0139-large-uploads-in-pieces.md) §4: how Core's part of a module's transaction is carried out
    (§4). What each of them promises stays;
  - [0009](0009-transactional-module-migrations.md): what executes a module's migration (§5);
  - [0006](0006-versioned-capabilities-and-compiled-module-runtime.md): each module receives a capability
    as its own copy (§8);
  - [0086](0086-device-and-module-audit-coverage.md) §3: the module inventory also records what a module
    may ask others for (§8);
  - [0080](0080-security-audit.md) §3: new actions (§8);
  - [0143](0143-modules-are-installed-from-the-dashboard.md) §5 and §6: one more step in a change of
    modules, and in undoing it (§6).
- **Leaves unchanged:**
  - **modules are trusted code in the API's process** (0084 §3). Nothing may call them isolated or
    sandboxed, and modules whose code nobody reviewed stay unsupported;
  - the Module Database ABI, the manifest, and the Module SDK: no module that uses them changes;
  - all tables in schema `public`, with the module's prefix;
  - migrations stay explicit, and a run is still one transaction.
- **Not here:** the record of access to personal information. What it covers follows what the
  information says about someone, not whether it is stored encrypted (the maintainer, 2026-12-28 02:18
  UTC). It needs a decision of its own, because it changes
  [0078](0078-protected-content-and-emergency-access.md) §9 and [0080](0080-security-audit.md) §4.

## Context

Every module's SQL runs as the runtime role, which reads and writes every module's tables and most of
Core's. So a mistake in one module, or an SQL injection in one, reaches everything that role reaches.
0084 §3 named the remedy, a login of its own for each module, and left it for later. The
[design document](../database-trust-boundaries.md) calls it track M1.

Two things have changed since:

- **Several modules are being built at once,** and People will hold private information. Roster, for
  example, will ask People for names. The rule that a module asks through a capability (0006) exists,
  but nothing enforces it in the database, and Core can't tell who asks.
- **Few installations exist, and none holds a church's real data.** Handing over a table costs about a
  millisecond, whatever its size, so waiting would not make that part much harder. What grows is the
  number of servers to convert, and of released modules that may have come to rely on the shared role.

The design document expected two costs that a trial showed are avoidable: that module migrations would no
longer share one transaction, and that Core's writes inside a module's transaction would need Core's
privileges there.

## Decision

### 1. Two roles for each module

| Role | Used by | Holds |
| --- | --- | --- |
| `<database>_module_<module id>` | The API, for that module's statements only | On the module's own objects: `SELECT`, `INSERT`, `UPDATE`, `DELETE` on tables, `USAGE`, `SELECT` on sequences, `EXECUTE` on its functions. `EXECUTE` on Core's functions of §4. It owns nothing, is a member of nothing, and can't create anything, temporary tables included. |
| `<database>_tables_<module id>` | The migration runner, while it applies that module's migrations (§5) | Ownership of the module's tables, functions and types. It can't sign in. |

- **The runtime role loses every right on module objects.** Otherwise the shared way around would still
  be there. The backup role still reads everything.
- **The owner role may act as each `_tables_` role,** and inherits nothing from it
  (`WITH INHERIT FALSE, SET TRUE, ADMIN FALSE`). It stays the owner of schema `public` and of Core.
- **Every role carries a marker,** as 0084's do, with the module's id in it. A login's is
  `ekklesia database role v1; purpose=module; module=<module id>; database=<database>`. It begins as the
  others do, so a release from before this one knows it as Ekklesia's (§6). A role with the right name and
  another marker is refused, never taken over. A name too long for PostgreSQL is shortened as 0084's are.
- **The marker says which module a session belongs to.** Only a superuser can write it: neither the
  module nor Core's owner role can.
- **Privileges come from the manifest,** are reconciled in the same places, and are compared exactly by
  Doctor, as 0084 §2 decides. A grant that a module's migration made on its own table to anyone else is
  taken back.
- **A removed module's login is closed,** and its tables stay with their owner role. No role is dropped.

### 2. One secret, from which each password is derived

- **`EKKLESIA_MODULE_DATABASE_SECRET`** is 32 random bytes, in a file of its own beside the
  installation's other secrets, `env/module-database.env`. The installer makes it.
- **Three services read it:** `api`, `migrate` and `provision`. `migrate` runs Doctor and the operator's
  commands, and already holds what the API holds. The services that apply migrations, seal the audit and
  make backups don't get it.
- **A module's password** is an HMAC-SHA-256 with that secret over a fixed label, the database's name and
  the module's id. PostgreSQL gets a verifier only, as for every role.
- So installing a module puts no new secret anywhere, and nobody types or stores a password.
- The file is backed up and restored with the others, and `ekklesia-install rotate` replaces it with
  them.

### 3. Connections

- **Each installed module has a pool of its own,** of at most **5** connections, opened when they are
  needed and closed when idle. Core keeps its pool. `apps/api/src/database.ts` still makes and closes
  every pool, and the order at shutdown stays: drain, stop, close.
- **A disabled module's login keeps working.** None of its code runs, but Core may have to check or
  convert what it stored, and does that as the module.
- **The module's login may have at most 10 sessions,** so that an API that starts isn't refused while the
  last one's connections are still closing.
- **A module that uses up its connections waits alone.**
- Statement timeouts, the session's settings, and the reset before a connection is reused are the ABI's,
  as they are now.
- Doctor compares what Core and the installed modules can open with PostgreSQL's `max_connections`, and
  warns before they don't fit. The reference deployment's 100 is enough for more than ten modules.

### 4. Core's part of a module's transaction is a database function

Sometimes a module's change and one of Core's must both happen, or neither. Core runs its part on the
module's own connection (0096 §3), which now has no right to Core's tables. So each part becomes one
function, owned by Core's owner role, `SECURITY DEFINER`:

| Function | State |
| --- | --- |
| Give or take back a relationship grant, with its audit record (0096) | Built, moves into functions |
| Acknowledge an account event, in the main pass and in a replay, and the fence of a reconciliation (0085 §4) | Built as functions that act for any consumer. A module's login gets forms that accept only that module's own |
| Read an account's state inside an event handler (0075 §2) | Built, moves into a function |
| Accept a large upload (0139 §4), write a module's own audit record, record that a protected value was created, changed or destroyed, and ask for a key to be destroyed together with what it protects | Not on `main` yet. They start this way |
| Take a message into Core's queue ([0148](0148-messages-are-delivered-through-core-routes.md), if it is accepted) | Not built. It starts this way, instead of with a statement of Core's own |

- **The module comes from the session, never from an argument.** The function reads the marker of
  `session_user`. A session that isn't a module's is refused, and so is an event consumer of another
  module.
- **Each function does one thing, with all its checks and its record.** Its search path is fixed. It
  bounds its own waits. An expected refusal is a value, a fault is an error, and Core's savepoint, the
  requirement of `read committed` read-write, and every result a module sees stay as 0096 has them.
- **Only modules' logins may execute them.** The other delivery transitions stay the runtime role's
  alone. Both are in the manifest, and the audit's protection check pins the functions as it does the
  others.
- **This needs PostgreSQL 18,** the version Ekklesia ships and tests. The audit looks at such a change
  when the transaction commits. Only since 18 does it then run as the role that made the change, and not
  as the module's login. Provisioning refuses to make the modules' roles on an older server.
- **Work that may safely be done twice gets no function.** Converting stored values is such work. Core
  holds its own row on its own connection, the module's connection changes the values and commits, and
  then Core saves how far it came. A crash in between repeats one step. A function there would let a
  module's SQL decide how its values are stored, or write a record in an operator's name.
- **With one database role for everything** (§7) there is no module's login. The same function has an
  inner form that takes the module's id, which nobody but the role that owns it may execute.
- **Which scope types installed modules own** is known only in the API's memory today, and a grant's
  check needs it. The API writes it to a small Core table when it starts. Modules' logins can't.

**What this resolves, and what not.** 0085 §4.5's table changes for T2, an injection in a module's SQL:
another consumer's events can't be acknowledged, claimed or skipped any more. The module's own can. Such
SQL can also call these functions as that module, so it can give the module's own permissions, where
they are approved for relationship grants. Each such grant is recorded with the module's name.

### 5. A module's migrations run as the module

- **One transaction, as now.** A failure anywhere leaves every module, and Core, as it was.
- **Each migration's text runs inside a function that the module's `_tables_` role owns,** `SECURITY
  DEFINER`. PostgreSQL refuses `SET ROLE`, `RESET ROLE` and every other way back there, and transaction
  control, as in 0084 §4.
- **Each migration gets a function of its own,** with a random name, made right before it and dropped
  right after. One function for several would let a migration replace it, and the runner would then run
  the replacement with the owner role's rights. The trial showed this.
- **The role may create in schema `public` only during that module's migrations.** That right is taken
  back before the next module's.
- So a module's migration can't read or change another module's tables, or Core's. 0084 §4's stated limit
  ends there.
- **0084 §4's checks all stay,** and one gets stricter: what a module's migrations add must carry that
  module's prefix, not just any installed module's.
- Core's own migrations are unchanged. They run as the owner role.

### 6. When the roles are made

Provisioning (`scripts/provision-database.sh`, 0084 §7) makes and repairs them, as the superuser, in one
transaction that is safe to run again. It reads which modules are installed, and which left tables
behind.

| When | What happens |
| --- | --- |
| A server moves to this release | The installer makes the secret and runs provisioning, which hands every module its tables. No row is copied or changed |
| A module is installed or updated | Between 0143 §5's steps 4 and 5: after the package is in place, before its migrations |
| A module is removed | After its package is gone: its login is closed |
| A change of modules is undone | After the tables came back from the copy, before the API starts. The journal has the step, so a power cut doesn't skip it |
| A backup is restored | Backups hold no roles and no rights. The restore already provisions before and after, so older backups work too |
| A server goes back to the release before | That release's own provisioning gives everything back to the shared roles. From every other role that has the marker it takes each right on this database: to connect to it, and on everything in it |

**After going back, a module's login still exists and isn't disabled.** The release before doesn't know what
it is for. It can't connect to the installation's database any more, and has no right and no membership left.
It can still sign in to the server's own `postgres` database, as every login can, where Ekklesia keeps
nothing. Provisioning gives it its rights again when the server comes forward.

`migrations:apply` never makes a role. If one is missing, it changes nothing and names the step to run.

### 7. No way back to the shared role

- **With separate roles, a module only ever uses its own login.** Before any module starts, the API
  signs in once as each one it will start. If one is refused, the API doesn't start, and says that
  provisioning has to run. It never falls back to the runtime role.
- **An installation or a development database with one role for everything keeps working,** as 0084 §7
  allows. Doctor's warning about it stays, and says that modules share that role too.
- **The legacy database facade (0016) is removed.** It shares Core's pool, so it can't work here. The
  published Module SDK has never offered it. A module that has tables and doesn't declare
  `database: { "abi": 1 }` is refused when it is discovered, by name. A module without tables needs no
  declaration and gets no database, as the SDK's types already say. No released first-party module is
  affected.

### 8. Core knows which module asks

**A capability is the only way to another module's information,** and the database now holds a module to
it. What was missing is who asks.

- **Core hands each module its own copy of a capability,** made for it. Its functions call the
  original's, and Core knows for as long as the call runs which module made it and for which request. A
  module can't leave its name out or use another's.
- **Another module's information is given out only in the answer to such a call,** so there is always a
  module that asked. When one question leads to another, each names the module that asked it, and all of
  them the request that began it.
- **A capability's implementation is a plain object** whose functions are the questions it answers. Its
  other values only describe the interface, such as its version: text, numbers, and yes or no. Core reads
  them once, when the module registers, and refuses a module that puts anything else there.
- **An object with functions, or a callback, that a call returns or is given may not be a way around
  this.** What goes through it later has to be attributed as a call is, to the module that asks and to the
  request, and meet what the audit asks of each access. Core has nothing yet that does this. Until it has:
  - a capability that gives out personal information takes and returns plain data only, without exception;
  - so does every other new capability, unless a decision of its own says why not.
- **One capability already takes callbacks,** and stays: `signage.content-providers`, through which
  Announcements gives Signage its slides. They hand on only what a church shows on its screens, and may not
  carry anything else. The daily number doesn't have them.

**What the security audit gets:**

| What | How often |
| --- | --- |
| The database refuses a module's statement, because it has no right to what it asked for | Every time, within the bounds of 0080's boundary records. It names the module, never the statement |
| Which capabilities of other modules a module may ask for | When it is installed, and when that changes (0086 §3) |
| Questions one module asks another | One record a day for each asking module and capability, with their number |

- **The daily number is for information.** It is counted in memory, so a crash loses what the day had so
  far, and the record says from when it counted.
- **Access to personal information isn't in this table, and the daily number never stands in for its
  record.** The decision of its own that covers it says which questions need one. It uses the same
  knowledge of who asks, and has to write its record before the information is given.

### 9. What it protects against, and what not

| What goes wrong | Before | Now |
| --- | --- | --- |
| A mistake makes a module read or change another module's tables, or Core's | Possible | The database refuses |
| An SQL injection in a module | Reaches every module's tables, the accounts, and Core's settings | Reaches that module's tables, and Core's functions as that module |
| A module's migration changes what isn't the module's | Structure checked, data not | The database refuses |
| One module uses up the connections | Everything waits | That module waits |
| **A module is written to do harm** | **Possible** | **Still possible** |

- **The last row is the limit, and every text about this must keep it.** All modules run in the API's
  process, which holds every credential. Harmful code there can use them. Only a process of its own for
  each module changes that: track M2, #400's second step, after 1.0.
- **So the words are "a database user of its own",** never isolated or sandboxed.
- A module's session can still see the names of other tables in PostgreSQL's catalogs. It can take
  advisory locks that Core uses, as the runtime role can now. It can change its own login's password,
  which provisioning repairs.
- Files in object storage aren't covered. Core hands a module its own buckets, as before.

### 10. Order

It is built for 0.2.15, in this order, each its own pull request:

1. this decision;
2. Core's part of a module's transaction as database functions (§4). It works with the shared role too:
   until part 3 the runtime role may execute the inner forms, and loses that with it;
3. each module's login, the secret, the connections, and what makes and checks them: provisioning, the
   installer, Doctor (§1 to §3, §6, §7). Module tables still belong to the owner role;
4. each module's `_tables_` role, which takes over its tables, and module migrations as the module (§5),
   with what a restore and an undone change need for that (§6);
5. who asks, and its records (§8). Its proofs include a question that leads to another, and requests at
   the same time: each call names the module that asked it and the request that began it, and nothing of
   one request shows in another.

- **Parts 3 and 4 are each proven** on the real installer: an upgrade from the release before with all
  first-party modules and their data, going back to that release and forward again, a restore of an older
  backup, and a change of modules that is undone. The release before is the published one, with its own
  installer and image. After going back, the proof looks at the roles themselves: which can sign in, and
  what each can reach.
- **Encryption for modules** isn't on `main` yet. What it does with a module's stored values goes through
  that module's connections, whichever of the two merges first. This decision settles nothing else about
  its interface.
- The documents that state today's limits change with the part that ends them, not before:
  `security.md`, `database-roles.md`, `event-delivery.md` and `event-log.md`.

## Consequences

- A module that was written against the ABI and its own tables notices nothing.
- A module can no longer join another module's table, or read Core's, even if it did so by mistake. It
  gets a refusal, and the audit has it.
- An installation has one more secret, and two roles more for each module.
- A change to what Core does in a module's transaction is a migration now, not only code.
- The API holds up to 5 connections for each module, so a server with many modules needs
  `max_connections` raised. Doctor says when.
- A backup, an export and the audit are read as before.

## Alternatives

- **`SET ROLE` on a shared connection.** Rejected, as in 0050 and 0084: one statement switches back.
- **Core's part after the module's commit.** Rejected: the module's change could stand without it.
- **One transaction across two connections** (prepared transactions). Rejected: a crash can leave locks
  behind that only a person can clear.
- **A connection of its own for each module's migrations,** as the design document's §7 had it. Rejected:
  a run would no longer be all or nothing, and §5 gives the same walls without that.
- **A stored password for each module.** Rejected: the installer would have to write a secret with every
  module, and undo that with the change.
- **A table that says which login belongs to which module.** Tried, and rejected: it would travel with a
  backup, and could then disagree with the roles. The marker can't.
- **A schema for each module.** Not needed, as 0084 found: it changes every module's SQL and adds no wall.
- **Row-level security on shared tables.** Rejected: modules share no table.
- **A process for each module now.** It is the stronger step, and it stays after 1.0. This one doesn't
  get in its way: such a process would sign in with the login that this decision makes.

## What was tried

On a disposable PostgreSQL 18.4, with Core's real migrations and those of Signage, Announcements and
Calendar:

- **Walls.** Each module's login used its own tables, and was refused on other modules' tables, accounts,
  the audit, creating objects, temporary tables, every change of role, and the server's files and programs.
  The runtime role was refused on module tables.
- **Together or not at all.** With Core's real ABI executor on a module's login, a module's row and a
  relationship grant committed together and rolled back together. One module couldn't give another's
  permission, and could go on after the refusal.
- **Who is signed in.** The function read the module from the marker. Neither the module's login nor the
  owner role could change it.
- **Migrations.** All three modules' migrations ran in one transaction, each as its own role. A failure at
  the end left nothing. Attempts on another module's table, on accounts, on another role, and to commit
  were refused. A foreign key's check needs the role to keep `USAGE` on schema `public`.
- **Existing data.** Handing over a 1.2 GB table took about 1 ms, and 60 tables took 11 ms.
- **Back and forward.** After the tables were handed over, the provisioning of release 0.2.13 gave all of
  them back to the shared roles. The modules' logins still existed, and were refused by the database.
  Handing everything over again worked. So did a restore without roles, and tables put back by the owner
  role.
- **Who asks.** Two people using one capability at once were told apart, and so was the module that asked,
  at 0.15 µs a call. A connection takes about 3 ms to open.

**Not tried here,** and part of §10's proofs, which come with parts 3 and 4: the real installer, an upgrade
of a server, and a change of modules from the Dashboard.
