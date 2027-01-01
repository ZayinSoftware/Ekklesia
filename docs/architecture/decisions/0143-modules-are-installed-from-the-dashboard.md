# 0143: Modules are installed, updated and removed from the Dashboard, by the installation's own installer

- Status: Accepted on the maintainer's approval of the pull request that adds it. It records two of
  the maintainer's decisions:
  - **2026-12-26, 23:47 UTC:** the Dashboard module installer moves up: it comes next in Core, and the
    rest of Stage 2 comes after it;
  - **2026-12-27, 00:07 UTC:** its design is approved, from its pictures, with going back offered only
    when nobody loses work (§7).
- Amended by [0152](0152-the-platform-is-updated-from-the-dashboard.md) (2026-12-28), once it is
  built: the platform's own update uses this ADR's requests, offers, lock, journal and closed door (§1, §3
  to §6), and the audit worker learns the door.
- Amended by [0153](0153-a-database-user-for-each-module.md) §6 (2026-12-28): a change of modules also makes, or
  closes, the module's own database user, and an undone change hands the tables back to it.
- Amended by [0156](0156-modules-say-what-they-know-about-people.md) §6, §8 and §10 (2026-12-28), once it is built: the review
  also shows what a module knows about people, what for, and who else gets it, and calls for protected
  information are refused until the door opens.
- Amended by [0157](0157-a-person-asks-once-and-every-module-answers.md) §7 (2026-12-31), once it is built: removing a module that knows people asks whether
  its information stays or is deleted (§8).
- Amended by [0165](0165-the-sign-in-is-asked-for-again-before-critical-changes.md) (2026-12-29), once it
  is built: installing, updating, taking back or removing a module asks for the sign-in again (§3, §4).
- Amended by [0161](0161-when-the-dashboard-may-have-a-public-address.md) (2026-12-29), once it is built: after a
  change, a public address opens only once what runs then has passed its checks (§5).
- Amended by [0167](0167-changes-reach-the-backup-within-seconds.md) §12 (2026-12-30), once it is built: a change
  of modules is marked in the copy of changes, so that a restore never lands in the middle of one.
- Amended by [0176](0176-an-update-brings-the-modules-along.md) §1 to §3 (2026-12-30), once it is built: an update
  of the platform can bring modules along, with offers made for the new version, and can take one out that has no
  version for it, which then waits for its own update under Installed (§2, §4, §8).
- Date: 2026-12-26
- Amends:
  - [0106](0106-dependencies-decide-order-not-a-pull-request-limit.md) rule 9 and ROADMAP §23: when
    Stage 1's completion milestone runs (§1 below);
  - [0048](0048-generic-image-and-installed-module-storage.md): who writes module storage, "today an
    operator, later perhaps an installer" (§3, §5);
  - [0049](0049-module-package-v1.md), its install lifecycle and *Rollback*, and
    [0009](0009-transactional-module-migrations.md) and
    [0044](0044-self-hosted-reference-deployment.md), *Migrations stay explicit*: what counts as the
    operator's approval of a module's migrations (§4), and what may be undone (§6, §7);
  - [0102](0102-stage-2-5a-installation-and-operational-setup.md) §8: an installation's modules are no
    longer fixed by its first install;
  - [0087](0087-role-and-permission-record-storage.md) §3, when a start records what is no longer
    declared (§6), and [0093](0093-permission-review.md) §1 and §2, what the review lists and what
    also approves a reactivation (§8);
  - [0028](0028-module-operational-lifecycle.md), [0030](0030-host-provided-module-object-storage.md)
    and [0096](0096-relationship-grants-in-the-module-transaction.md): what a module may do as it
    starts, while the change it starts with isn't decided (§6).
- Leaves unchanged:
  - the API's boundary: read-only module storage, no root, no Docker, no migration of its own
    (0048, 0084, 0102);
  - that a module is trusted code in the API's process, and that no screen calls it sandboxed
    ([0084](0084-database-roles-migration-authority-and-module-trust.md) §3): unreviewed third-party
    modules stay unsupported;
  - how a release is made and proven ([0108](0108-github-native-releases-and-npm-staged-publishing.md)),
    and which repositories an installer accepts;
  - Discover's two pages ([0127](0127-installed-modules-and-their-updates-are-one-page.md));
  - Stage 2.5a's open checks, the 0.3.0 gates, and that no church's real data or services depend on an
    installation before those checks are done
    ([0137](0137-module-work-starts-once-0-2-11-is-published.md) §2 to §4).
- Related: [0028](0028-module-operational-lifecycle.md) (on and off),
  [0130](0130-settings-system-reads-the-installation-report.md) (the API reads a report the installer
  writes).

## Context

An installation chooses its modules once, in the answers of its first install. Adding, updating or
removing one afterwards means following `deploy/README.md` by hand at the server's terminal: stop the
API, unpack, verify, plan, migrate, start. No church volunteer can do that, and three first-party
modules are now being built.

ROADMAP §5 planned the Dashboard's module installer as Stage 1's completion milestone, in Track A
after Stage 2.5b. The maintainer moved it up on 2026-12-26.

Two facts of the platform as built shape the design:

- **Only one API may serve an installation at a time.** Its sign-in limits and its mail lock are in
  its own memory. ROADMAP §5.7's candidate, a second revision started beside the first, isn't possible
  yet.
- **One module that can't start stops the whole platform** (0028, 0048). So a module that fails must
  be taken out without a person at the server.

Signage, Announcements and Calendar, packaged from their development branches, were installed one after
another on 0.2.12 by the documented procedure, outside containers. The API was away for 2.8 to 3.0
seconds each time.

## Decision

### 1. It comes next in Core

Stage 1's completion milestone starts with this decision, before Stage 2.5a's open checks are done and
ahead of the rest of Track A. Stage 2 tasks 50, 51 and 53 carry on beside it. The rest of Track A, from
M4 onward, follows it, and still waits for Stage 2.5a to be complete and released.

The milestone's other part, the platform's own update in Settings → System, isn't part of this
decision and comes later.

### 2. Discover lists modules; nobody pastes an address

Discover shows the modules the installed release's catalog names, when they have a release that suits
the installation. Name, description and icon come from the module's verified manifest. A module whose
newest release needs a newer platform says so.

Installed is 0127's page. A count beside it in the navigation says how many updates are ready.

Installing from a pasted repository address (ROADMAP §5.5) isn't built now. Every module an installer
accepts is in the catalog already, so an address would add a step and no choice. It returns when
modules from other people are supported, and extends this installer.

### 3. The installer does the work, and the API only asks

`deploy/ekklesia-install` gains the module commands. The API asks for them the way a person could not
misuse:

- The API creates an empty file in a directory made for this. **Its name is the whole request:** a
  request id, one fixed verb (look, install, update, go back, remove, restart), a module id, and an
  offer's digest (§4).
- A systemd path unit of its own starts the installer as root, which reads names only, never a file's
  content. A name that doesn't match the fixed pattern exactly is removed and ignored.
- The installer answers in a second directory, which the API can read and not write. An answer is
  sanitized: no path, log, command or cause.
- A daily timer looks for new releases. "Check again" asks for the same.

The API can name a module and an offer. It can't give a URL, a version, a file, a digest of its own or
an option.

Only the platform owner may install, update, go back or remove. Turning a module on or off keeps its
own permission. Every request and its result is audited.

This needs an installation made by the installer, from a checkout only root can write. Anywhere else,
Discover says that modules can't be added there.

### 4. An offer is checked before anyone is asked, and approving it is the operator's approval

For each module the installer finds the newest published release that suits the installation, and:

1. verifies the release's authorization with the installed release's own verifier (0108 §18);
2. downloads the package for this server and checks it against that authorization;
3. checks the package without running any of its code;
4. reads what it can do, and what it needs, from its manifest;
5. plans its migrations, read-only.

What it found is an **offer**: the module, the version, the package's SHA-256, and every fact the
review shows, the access it gives back included (§8). Its digest covers all of them. Pre-releases are
offered only while the installed platform is a pre-release. An older version than the installed one is
never offered as an update. Going back (§7) is an offer of its own, with a digest the same way.

The owner approves that offer, and:

- **the approved offer is the pin.** The installer installs that package and no other. If a newer
  release appeared meanwhile, it isn't installed;
- **it is the operator's explicit approval of its migrations,** for exactly the plan in the offer.
  When the plan differs at the moment of applying, nothing is applied and the owner is asked again.

At the terminal nothing changes: plan, then `migrations:apply` with its own confirmation.

### 5. How a change is applied

One change at a time, holding the installer's lock, with a journal like an upgrade's:

1. Refuse on an installation that is fenced, claimed elsewhere, or partway through a move. Wait for a
   running backup, and refuse during an upgrade, a restore or a move. Those refuse while this journal
   is open. The first check is repeated right before anything is started.
2. Check the package's bytes again, load it once in a container of its own, and validate the whole set
   of modules as it will be. Check the free space.
3. Stop the API. Copy the tables of every module (§6).
4. Put the package in module storage, keeping the version it replaces beside it.
5. Apply the approved migrations, in one transaction, as always.
6. Start the API **with its door closed.** It starts every module and answers nobody: it doesn't listen,
   and it delivers no account event. Once every module has started it says so, by an empty file in the
   directory it can write (§3), and Doctor is asked. The change is good when Doctor finds nothing new.
7. **Decide that the change stays.** The journal says so, on the disk, and the copy is deleted. Only
   then is the door opened.
8. Record the installation's modules, in its record and in its saved answers together.

The door is a file in the directory the API can only read (§3). The installer puts it there before it
starts the API in step 6, and takes it away in step 7. So an API that a power cut started again by
itself still waits for the decision.

Turning a module on or off starts the API the same way, with the same copy, door and decision.

Steps 1 and 2 are done before the API stops, so it is away only for steps 3 to 7. Screens keep playing
what they hold. The Dashboard says "Back in a moment" and returns by itself.

### 6. A change that fails is undone by itself, until it is decided

**Before the decision,** any failure in steps 3 to 6 puts back what was there, without a person: the
package that was in module storage, or none, and **every module's tables, with the migration history,
from the copy.** Tables that a new module's migrations made go again.

Nobody could enter anything since the API stopped, so nothing a person entered is lost.

**Starting is part of the trial.** Behind the door every module runs its `start()` and what that sets
going, so whatever a module does there must be undone with the change, or not happen before the
decision. This holds for every module, not only the changed one: a new version of one can make another
write.

| What a module does behind the closed door | What becomes of it |
| --- | --- |
| Writes its own tables | Goes on. An undone change puts every module's tables back. |
| Reads: tables, files, names, the state of an account | Goes on. |
| Stores, replaces or deletes a file (0030) | Core holds it until the door opens. |
| Gives or takes away access (0096) | Core holds it until the door opens. |
| Works by itself: a schedule, a queue, a clean-up | The module hands it to `whenOpen`. |
| Reaches an outside service, or a device | The module hands it to `whenOpen`. |

- **What Core holds happens after the decision, or never.** The call waits, and goes on once the door is
  open. If the change is undone, that API ends with the call still waiting.
- **`whenOpen` is a function in the context a module starts with.** The module gives it the work to begin,
  and Core runs that work once the change is decided and the door is open. If the change is undone, it is
  never run. On a start that is no part of a change, nothing is held, and the work runs as soon as every
  module has started.
- **What a module does through its own connections is its own to hold back.** Core can't hold it, as a
  module is trusted code in the API's process (0084 §3). This is a rule of the module contract, and the
  integration test in each module's repository proves that the module keeps it.
- **`start()` can't wait for what is held,** because the door opens only after every module has started.
  Core ends a start that waits for it after ten seconds, says so in the log, and the change is undone.
- **A later service of Core's follows the same rule.** One that a module can change something with, such as
  sending an e-mail, is held behind the door, unless undoing the change takes that back too.
- **The platform keeps the rule as well:** account events, clean-ups and the sealing of the audit begin
  after the door is open. The audit keeps what it recorded: that a change was tried is true.

**Step 2 comes before all this and has no effects.** The container that loads the package has no network,
no database, no files and no settings of the installation, and never calls `start()`. The set of modules
is checked and its migrations are planned without running any module's code.

An empty place for a new module's files may stay. Nothing is in it.

**After the decision nothing is undone, only finished.** The copy is gone before anyone can write, so no
later step, crash or person can put it back over their work. If the installer is cut off in step 7 or 8,
the next run opens the door and completes the record. A platform that gets into trouble after that is
an ordinary failure, not a failed change.

That is what makes this narrower than 0049's rule, which still holds everywhere else: older code never
runs against a newer schema. Only modules' own objects are put back, by their table prefixes, never
Core's.

What people may do is as it was, too. Until now every start recorded, before the modules started, each
permission that was no longer declared or had become narrower, and that takes access away until someone
at the server gives it back. From now on a start records those only once every module has started and the
door is open, still before the first request. A new permission is recorded before the modules start, as
before.

A change cut off by a power failure is finished or undone from the journal when the server starts,
before the API answers anyone.

### 7. Going back after an update that worked

The owner can go back to the version before, until the module's or the platform's next update, when both
hold:

- **the update had no migrations;**
- **the new version states that the one before can work with whatever it stores.** Having no migrations
  isn't enough: new code can write a value, a shape or a file that old code doesn't know, without
  changing a table.

The statement is a manifest field, `dataReadableBy`, from the next manifest version: the exact earlier
versions that can read, and go on working with, everything this version can have stored. It may be
empty, and names versions, never a range. Each is lower than the module's own version, except where that
is exactly `0.0.0-development`, as on a module's main branch between releases.

A module names a version only while its integration test proves it: everything the new version can store
is written with the new version, and that earlier version then runs on it. The list stays from release
to release, so the test proves every version on it each time, not only when it is added.

Anything else, every module without the field included, can't go back, and the review says so before the
update: "You can't go back to the old version after this update."

Going back changes the package alone, the same way (§5). It never restores what the tables were before
the update: what people entered since stays, and the version before reads it.

### 8. Removing

Removing takes the module's code away and keeps its data, so installing it again brings everything
back. It is refused while another installed module requires it, naming that module. Deleting a module's
data isn't part of this.

**The access people had comes back with the module, and no other.** While a module is away, its
permissions authorize nobody (0076 §11). Until now, giving them back took a command at the server.
From now on:

- **What there was is recorded.** Right before a removal, or an update the owner can go back from, the
  installer records which of the module's permissions are active.
- **The offer names what it gives back:** the permissions on that record. The owner who installs the
  module again, or goes back, approves exactly those with it (§4). Once the module runs, the installer
  reactivates them by name, with 0089's command.
- **A permission that already waited for review waits on,** and so does each one without a record, as for
  a module that was removed by hand, or whose installation was restored or moved since.
- **Nothing is widened.** 0089 gives back only what the approved and the new declaration have in common;
  what the module newly asks for waits for review. Grants and roles are as they are now: what was taken
  from someone while the module was away stays taken.

The review says that everyone who could use the module can use it again, when there is someone. When
access that waited for review stays waiting, it says that too.

**Permission review lists only what waits for someone.** A suspended permission is listed while its
module is installed and it would give access to somebody: a role or a grant still gives it, directly or
through a permission that implies it, or it needs neither. A module that is away is no question to
answer, and neither is a permission nobody ever had. Its own page still opens from wherever a
suspended permission stops someone, and the host command still lists every one.

### 9. What the review says

Access is said in plain words the Dashboard derives from the manifest by fixed rules, such as "Store
files", "Read people's names" or "Work with Signage". An update marks what is new. The version, the
checksum and the migrations are under Details, and "What's new" opens the release's page.

A module's connections to outside services (ROADMAP §3.5) become a manifest field too,
`externalConnections`, from the next manifest version: for each, an id, the service's name and what it
is for. It is the module's statement, shown to the owner. It isn't enforced, and nothing on the screen
says it is.

Updates never install themselves. That still waits for updates and going back to be proven (ROADMAP
§5.6).

## Consequences

- A church's owner can add and update modules without a terminal.
- The server's root side gains a daily job that reaches the release server, and a second way to be
  asked for work. What can be asked is a fixed list, and each request names something already checked.
- An attacker who controls the API can restart it, or install, update or remove our own released
  modules. They can't install anything else, or an older version.
- Going back is offered only once a module's manifest states what §7 asks for, so by none of the
  versions that exist today. It is built after the next manifest version.
- Each change costs a short restart. Two APIs side by side would remove it, once sign-in limits and
  mail no longer live in one process.
- Every change copies all the modules' tables, so the time away grows with what they hold. Files are
  never copied, because nothing changes them before the decision.
- Modules get a rule for starting, and `whenOpen` to keep it with. The module development guide states it.
  A module that only writes its own tables as it starts, as Signage does, needs no change.
- Every release of a module must install and update through this path. The integration test in each
  module's repository is where that is proven.
- The product documents change with this decision: ROADMAP §5, §21 and §23; DESIGN §12.2, §12.4, §12.7
  and decisions 39 and 44; the Stage 2 implementation plan; and `CLAUDE.md`.

## Verification

- The installer suite cuts a change off after every step, for an install and for an update with and
  without migrations, and finds the installation running with what it had, or with the change complete.
- **Around the decision,** it cuts off at every boundary: every module started, Doctor asked, decided,
  the copy deleted, the door opened, recorded. Before the door opens, no request is answered, also by an
  API that was started again by itself. After it, a row written through the new version right before the
  cut is there when the change is finished.
- An update that doesn't start, or fails its check, returns every module's rows exactly, and touches no
  table of Core's. People keep the access they had.
- **Behind the closed door,** a new version starts that writes its own tables and, through another
  module, that module's; and that has work waiting which replaces and deletes files that were there,
  takes access away, and calls an outside service. The change then fails; and, in another run, the power
  fails before the decision and the API starts again by itself. Until the decision, every file and grant
  is as it was and the service heard nothing. Undone, every row is as it was too. Decided, the waiting
  work is done, once, and what the module does by itself goes on.
- A module whose `start()` waits for a held call doesn't start, the log says why, and the change is
  undone.
- Going back isn't offered for an update without migrations whose manifest doesn't name the version
  before. Where it is, a row written with the new version is there, and works, after going back.
- Every malformed request name is refused without being read.
- A tampered package, a release without its authorization, an older version, and a plan that changed
  after approval are each refused with nothing changed.
- A module that never came up, and one that was removed, leave nothing in permission review.
- A module with one active permission and one that already waited for review is removed and installed
  again, and a grant is revoked in between: the first works again at once, the second still waits, and
  the revoked grant gives nothing. An offer whose list of permissions changed is asked about again.
- A browser installs, updates, goes back and removes through the Dashboard, and the time away is
  measured with containers.

## Alternatives considered

- **Give the API access to module storage and migrations.** Rejected: any flaw in the API would then be
  a way to run code as the platform, which 0048 and 0084 exist to prevent.
- **A second API beside the first.** Not possible today (*Context*). Making it possible is work of its
  own and would delay this for seconds of absence.
- **A full restore point before every module change.** Not chosen: it takes minutes with the platform
  stopped, and undoes every other module's data as well. Upgrades of the platform keep it.
- **Go back after any update without migrations.** Not chosen: no migration means that no table changed,
  not that the version before understands what was written since.
- **Give back every suspended permission of a module that returns.** Not chosen: one that waited for
  review before the module was removed would be approved without anyone having looked at it.
- **Copy files too, and put them back.** Not chosen: a church's pictures and recordings can be far larger
  than its tables, and holding a change back is as safe.
- **Hold every write to a table as well.** Not chosen: a module may write its own tables as it starts, and
  Signage does. Holding those would keep it from starting.
- **Start only the changed module behind the door.** Not chosen: whether the others still start with it is
  what the trial is for.
- **Run the trial on a copy of the whole database, without a network.** Not chosen: everything would start
  twice, so the platform would be away about twice as long, and the second start could still fail.
- **Always allow going back,** restoring the copy made before the update. Not chosen: whatever people
  entered in that module since then would be lost at the press of a button.
- **Paste a repository's address,** as ROADMAP §5.5 planned. Deferred (§2).
