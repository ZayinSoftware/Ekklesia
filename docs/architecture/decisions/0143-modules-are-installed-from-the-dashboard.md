# 0143: Modules are installed, updated and removed from the Dashboard, by the installation's own installer

- Status: Accepted on the maintainer's approval of the pull request that adds it. It records two of
  the maintainer's decisions:
  - **2026-12-26, 23:47 UTC:** the Dashboard module installer moves up: it comes next in Core, and the
    rest of Stage 2 comes after it;
  - **2026-12-27, 00:07 UTC:** its design is approved, from its pictures, with going back offered only
    when nobody loses work (§7).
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
    also approves a reactivation (§8).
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
review shows. Its digest covers all of them. Pre-releases are offered only while the installed platform
is a pre-release. An older version than the installed one is never offered.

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
3. Stop the API. For an update with migrations, copy the module's own tables and its migration history.
4. Put the package in module storage, keeping the version it replaces beside it.
5. Apply the approved migrations, in one transaction, as always.
6. Start the API. It is done when the API is ready, the module runs, and Doctor finds nothing new. For
   an update with migrations Doctor is asked before the API starts, so nothing is left to find once
   people can write again.
7. Record the installation's modules, in its record and in its saved answers together.

Steps 1 and 2 are done before the API stops, so it is away only for steps 3 to 6. Screens keep playing
what they hold. The Dashboard says "Back in a moment" and returns by itself.

### 6. A change that fails is undone by itself

Any failure in steps 3 to 6 puts back what was there, without a person:

- **a new module** is taken out of module storage. Tables it made stay, unused, as for a removed
  module;
- **an update** gets the previous package back, and, if its migrations were applied, its own tables and
  history from step 3's copy.

Nothing a person entered is lost: the API answers nobody before every module has started, and once it
is ready with the update, the update stays. That is what makes this narrower than 0049's rule, which
still holds everywhere else: older code never runs against a newer schema. Only the module's own
objects are touched, by its table prefix, never Core's or another module's.

What people may do is as it was, too. Until now every start recorded, before the modules started, each
permission that was no longer declared or had become narrower, and that takes access away until someone
at the server gives it back. From now on a start records those only once every module has started, still
before the first request. A new permission is recorded before the modules start, as before.

A change cut off by a power failure is finished or undone from the journal when the server starts,
before the API does.

### 7. Going back after an update that worked

- **The update had no migrations:** the owner can go back to the version before, until the module's or
  the platform's next update. Only code changes, so nothing entered is lost.
- **The update had migrations:** going back isn't offered, and the review says so before the update:
  "You can't go back to the old version after this update."

### 8. Removing

Removing takes the module's code away and keeps its data, so installing it again brings everything
back. It is refused while another installed module requires it, naming that module. Deleting a module's
data isn't part of this.

**Access comes back with the module.** While a module is away, its permissions authorize nobody (0076
§11). Until now, giving them back took a command at the server. The owner who installs the module again,
or goes back to its version before, approves that too: once the module runs, the installer reactivates
its permissions with 0089's command. That never widens access: what the module newly asks for still
waits for review. The review before installing says that everyone who could use the module can use it
again, when there is someone.

**Permission review lists only what waits for someone.** A suspended permission is listed while its
module is installed and it would give access to somebody: a role or a grant still gives it, directly or
through a permission that implies it, or it needs neither. A module that is away is no question to
answer, and neither is a permission nobody ever had. Its own page still opens from wherever a
suspended permission stops someone, and the host command still lists every one.

### 9. What the review says

Access is said in plain words the Dashboard derives from the manifest by fixed rules, such as "Store
files", "Read people's names" or "Work with Signage". An update marks what is new. The version, the
checksum and the migrations are under Details, and "What's new" opens the release's page.

A module's connections to outside services (ROADMAP §3.5) become a manifest field,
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
- Each change costs a short restart. Two APIs side by side would remove it, once sign-in limits and
  mail no longer live in one process.
- Every release of a module must install and update through this path. The integration test in each
  module's repository is where that is proven.
- The product documents change with this decision: ROADMAP §5, §21 and §23; DESIGN §12.2, §12.4, §12.7
  and decisions 39 and 44; the Stage 2 implementation plan; and `CLAUDE.md`.

## Verification

- The installer suite cuts a change off after every step, for an install and for an update with and
  without migrations, and finds the installation running with what it had, or with the change complete.
- An update that doesn't start, or fails its check, returns the module's rows exactly, and touches no
  other table. People keep the access they had.
- Every malformed request name is refused without being read.
- A tampered package, a release without its authorization, an older version, and a plan that changed
  after approval are each refused with nothing changed.
- A module that never came up, and one that was removed, leave nothing in permission review. A module
  installed again is usable at once by everyone who could use it before.
- A browser installs, updates, goes back and removes through the Dashboard, and the time away is
  measured with containers.

## Alternatives considered

- **Give the API access to module storage and migrations.** Rejected: any flaw in the API would then be
  a way to run code as the platform, which 0048 and 0084 exist to prevent.
- **A second API beside the first.** Not possible today (*Context*). Making it possible is work of its
  own and would delay this for seconds of absence.
- **A full restore point before every module change.** Not chosen: it takes minutes with the platform
  stopped, and undoes every other module's data as well. Upgrades of the platform keep it.
- **Always allow going back,** restoring the copy made before the update. Not chosen: whatever people
  entered in that module since then would be lost at the press of a button.
- **Paste a repository's address,** as ROADMAP §5.5 planned. Deferred (§2).
