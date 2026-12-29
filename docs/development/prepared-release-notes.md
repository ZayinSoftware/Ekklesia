# Prepared release notes

Notes written with the change that needs them, for the maintainer to paste into the **notes** of the
`Release Ekklesia` run (or the Gitea draft) that first publishes that change
([releases.md](releases.md#release-notes)). An entry is removed once a release carries it. Nothing
here is a version number: which release carries a change is decided when it is released.

## Before you use it: what has not been tried yet (ADR 0102, slice S11; ADR 0123 §7)

This entry stays, shortened, until each check below is recorded on #50.

- **Installing from the documentation alone has not been proven.** In the hands-on test, the server and
  the settings files were prepared for the person installing it, and most checks were run for them.
- **Moving to a new server is hard.** The restore works, but the whole move asks for long recovery keys
  14 times. In a hands-on test, a person with step-by-step help could not finish it. Once the old
  server is shut down for the move with `fence`, it can't be started again, so have both recovery
  records at hand first. A simpler way is being designed (#328).
- **A Cloudflare tunnel made by the installer has not been tried on a real Cloudflare account,** only
  against a stand-in for Cloudflare's API. Don't rely on it yet. Certificates through Cloudflare's DNS
  were tested for real, and worked.
- **No upgrade between two published releases has been done yet.** Upgrade and rollback have only been
  tested automatically, between test releases.
- **Backups have not been tried on a real NAS.** The share must support SMB 3 with encryption, and the
  installer refuses one that doesn't.
- **Recovering after a break-in** has only been tested automatically.

## The installer can verify a release again (#390)

**For operators, important.** 0.2.12's installer refuses every release with `TRUST_ROOT_UNAVAILABLE`,
its own included, on every server: to install, to upgrade, and for a module from a release. It stops
before it makes or changes anything. The program that checks a release's signature could not reach
Sigstore, because the image it runs in has no list of certificate authorities. It gets one now.
0.2.12 itself can't be repaired. Install this release instead, verified from `main`'s checkout as the
guide says ("Before a first install").

No migration, and no API, permission, or module contract changes.

## A module that ships sharp can be released again (#408)

**For module authors, important.** A module that ships `sharp` 0.35.5 could not finish a release or a
practice run: it stopped at **Build and verify the corresponding source** with
`CORRESPONDING_SOURCE_ACQUISITION_FAILED`. A library inside sharp, libimagequant, had moved its `v2.4.1`
tag, so the recorded address served another file. `@ekklesia/module-pack` now carries the recorded file
itself. Move the module's `@ekklesia/*` packages to this release before its next release. A module
without sharp is not affected.

No migration, and no API, permission, or module contract changes.

## A module with a large source archive can be released

**For module authors, important.** A module release with a file over 100 MiB, such as the source archive of
a module that ships `sharp`, stopped in **finalize** after it was signed, and nothing was published. The
release tool pushed a copy of every file to `release-authorization/v<version>`, and GitHub refuses a push
with a file that large. It now keeps the authorization and the release manifest there, which names every
other file by its SHA-256. A copy kept earlier still counts. Move `ci/release-tool.env` to this release
before the module's next release.

No migration, and no API, permission, or module contract changes.

## A screen no longer gets stuck when it starts at the wrong moment (#402)

**For platform owners:** a screen that was switched on or reloaded while the server was restarting could
show "502 Bad Gateway" and stay there until someone reloaded it. It now shows its own page and goes on by
itself once the server is back. A screen gets this the first time it loads its page from this release.

No migration, and no API, permission, or module contract changes.

## Modules are installed, updated and removed in the Dashboard (ADR 0143)

**For platform owners:** Settings → Discover shows the modules there are, and installs one: what it can do
is said first, in plain words. Settings → Discover → Installed turns a module off and on, and removes it.
What was written in a removed module is kept, and is there again when it is installed again. The Dashboard
is away for about 10 seconds during a change, and screens keep playing. A module that doesn't start is
taken out again by itself.

Installed also says when a module has an update, and installs it when an owner asks; nothing updates by
itself. An update that fails puts back the version before, with everything it had stored. After one that
worked there is no way back to the old version yet, and the window says so first. Whoever could use a
module that was removed can use it again once it is installed again, as far as its new version still has
what they could do; the window says so first when it doesn't, and when some access waits for review.

**For operators:**

- The next run of the installer adds one step, `module-requests`: two directories, and three systemd
  units named `ekklesia-<instance>-<id>-modules`. The API is started once more for it. About once a day
  the server looks for new releases of the modules in the catalog, and it installs or removes one when a
  platform owner asks for it ([Modules from the Dashboard](../../deploy/README.md#modules-from-the-dashboard)).
  An installation without systemd, or one not made by the installer, has none of this.
- The same step adds two units named `ekklesia-<instance>-<id>-setup`, with which a platform owner can
  open the guided setup from the Dashboard, also on an installation that was made in the terminal.
- Once an installation has its first modules, `MODULE_1` to `MODULE_9` in the answers file no longer say
  what is installed: a run keeps what is there, and says so, where it used to stop at another pin.
- Installer commands wait for a change of modules to end, up to 15 minutes, instead of refusing at once.
- The API stops at once when it is told to, also while an open page keeps asking. It could take 30
  seconds.
- A start that fails no longer suspends the permissions of a module that it didn't find.

**For module authors:** `start()` may be a trial. While a change of modules isn't decided, storing or
deleting a file and granting or revoking access wait, so `start()` must not wait for them: one that does is
given up after ten seconds. Work that a module begins by itself, and whatever it asks of an outside service
or a device, goes in the new `context.whenOpen`
([`start()` may be a trial](../module-development/README.md#start-may-be-a-trial)). A module that only reads,
and writes its own tables, needs no change.

No migration.

## Backups no longer fail once the database has grown (#241)

**For operators, important.** In 0.2.12, `ekklesia-install backup`, the nightly backup, and an upgrade's
restore point fail with "the database could not be backed up and read back" once the database holds more
than about 64 KB of compressed rows, and now and then before that. Nothing already backed up is lost,
`status` says that the backup failed, and the last good backup still restores. But there is no newer one
from then on. A failed run also left restic's lock on the repository for 30 minutes, which stopped
`maintenance keys` and a prune meanwhile. A run now reads the whole dump back, not only its list.

**Upgrading from 0.2.12 can fail for the same reason,** because 0.2.12's own installer makes the
upgrade's restore point (#388). Run its `ekklesia-install backup` first:

- **It succeeds:** this doesn't stand in the way of the upgrade. If the restore point fails all the same,
  nothing was changed: run the upgrade again.
- **It fails every time:** this installation can't be upgraded, to this release or a later one. The
  upgrade stops before it changes anything, and 0.2.12 runs on as before. Install this release new
  instead. Don't edit 0.2.12's installer: one with changes refuses to upgrade.

Once this release is installed, check that the next backup succeeds, with `ekklesia-install status`, or
make one at once with `ekklesia-install backup`.

No migration, and no API, permission, or module contract changes.

## A module's page can keep a bar in view, and typing isn't interrupted (#371, #372)

**For module authors:**

- `position: sticky` works in a module's page. The Dashboard's page no longer scrolls sideways to make
  that possible: content wider than the page is cut off, so give anything that has to be wide, such as
  a table, its own `overflow-x: auto`.
- `navigate(path, { replace: true })` leaves the focus and the scroll position alone while the focus is
  inside the module, so a record can get its own address while someone types.
- `@ekklesia/ui` has a multi-line `TextArea` (#339).

## Settings → Branding: a Logo and an Icon, and five sidebar choices (ADR 0133)

**For operators. Migration `core:0028_installation_compact_logo` is applied by
`pnpm migrations:apply`** (and so by an install or upgrade run). It adds four columns to the
branding table, empty, and their checks, and replaces the sidebar choice's check so it allows a
fifth value. It changes no stored row. No new table, privilege, trigger or audit action.

- **What changes for the church.** Settings → Branding takes two logos, side by side under the
  church's name: the **Logo**, the church's full logo or wordmark (the logo an installation already
  has, with nothing to do), and the **Icon**, a smaller emblem. Both are optional. Each is uploaded
  and removed on its own, from its own tile, with the same rules as before (PNG or SVG, at most
  256 KiB, checked by the server, only ever shown as an image).
- **Five sidebar choices,** at the top of Settings → Navigation: *Name*, *Logo*, *Icon* (new),
  *Name and icon* (what *Name and logo* was: the Icon beside the name), and *Hidden*. An installation
  keeps its choice and looks as it did. A choice whose logo isn't set uses the other logo, then the
  name, so the sidebar is never blank unless *Hidden* is chosen. The collapsed sidebar shows the Icon
  for every choice that shows a logo. Sign-in shows the Logo, or the Icon when it is the only one.
- **The API.** The presentation and the owner's settings gain `compactLogo` (and the settings
  `compactLogoRevision`); `sidebar` may be `compact-logo`. The compact logo's routes are `PUT` and
  `DELETE` `/api/v1/installation/settings/compact-logo`, and it is delivered at
  `/api/v1/installation/logo/<digest>` as the full logo is. `settings.identity.update` records name
  the compact logo's changes `compact-logo`.
- **A Dashboard tab left open across the upgrade** reads the new presentation as one it doesn't
  know, and shows neutral wording until it is reloaded.
- **Rolling back the Core release after applying it:** the earlier release's code reads and writes
  only the columns it knows, so the Icon isn't shown and the Logo is, as before, and it shows *Icon*
  as *Name only*. Its `migrations:apply` refuses a migration it doesn't
  know (`MIGRATION_UNKNOWN_APPLIED`), as after any rollback across a migration. Roll forward to clear
  it: nothing is applied again.

## A quiesced backup no longer refuses when a stopped service is found running (#231)

**For operators:** a quiesced backup (`backup --quiesced`, and every upgrade's restore point) could,
now and then, refuse with "the audit worker could not be stopped, or started again (it is running)",
or "the API (and every module with it) could not be stopped", though nothing had started it: Docker
reported the service running again right after it said the service stopped. The run then backed
nothing up and started the services again, so nothing was at risk, but an upgrade stopped before it
began and had to be run again.

The run now waits two seconds after it stops each service and looks again, before it stops the next.
One that did not stop, or is running again, is stopped again, up to three stops, and the run says so,
naming the container, whether it is the service's own or a `docker compose run` one, when it started
and how often Docker restarted it. Only if it is still running after that does the run refuse, as
before, with the same details. The API is found stopped before the audit worker seals its last
records and stops, so what the API wrote if it ran again is still sealed; if the API runs again
after that, or a service is paused, the run refuses at once. Nothing is copied until every service
the run stopped is found stopped.

No migration, and no API, permission, or module contract changes.

## A backup or check no longer stops over a container that has just ended (#332)

**For operators:** a backup, a weekly restore check or a run of the installer could, now and then, stop
with "a Docker container of project … exists that this installation did not create (or Docker could not
say who did)", and say to choose another instance name, though nothing was wrong. It happened when one
of the installation's own short-lived backup containers, such as the copy made every 5 minutes, ended
at the moment the run looked at it. The run now looks again, and passes over a container that is gone.
One that is still there and isn't this installation's is refused as before.

## Password-reset links are stored only as hashes (ADR 0121)

**For operators. Migration `core:0027_password_reset_stored_hashed` is applied by `pnpm
migrations:apply`**, as every migration is. From then on, a password-reset link is kept in the
database only as a SHA-256 hash of its token, so neither the table nor a copy of it, such as a backup,
holds a link that works. A link sent before the upgrade still works until it expires, within the hour.
The migration changes no row: it lets the security audit's record of a reset request recognize the new
stored form, and Doctor's audit integrity check expects that. Nothing to do.

No API, permission, or module contract changes.

## Verifying a release no longer ends without a word, now and then (#238)

**For operators:** the installer could, rarely, stop just after `Verifying release <version> from
https://github.com/ZayinSoftware/Ekklesia: …` with exit status 141 and no message. That could happen on a
busy host, when installing, planning an upgrade, upgrading or checking a release with `verify-release`.
Reading a field of the release check's result could race with the end of that reading. It no longer can.
Such a run stopped before it acted on the verification, and running it again went on as usual.

No migration, and no API, permission, or module contract changes.

## The first backup always starts when the installer says so (#394)

**For operators:** when backups are set up, the installer starts the first one as it ends. When another of
the installation's own tasks was running at that moment, the first backup could start up to 15 minutes
later. It now waits for that task, which takes a few seconds.

## Restoring an installation that was restored before, onto another host (#240)

**For operators:** a restore of a backup taken by an installation that was itself restored before
could not finish when it ran on another host or as another instance: its Doctor step failed with
"audit.restore.detected … is acknowledged in the database only", and the restore stayed isolated.
That covered a proof restore after a takeover, moving to a new host a second time, and a
compromise recovery after a takeover. A backup carries the database but not the audit directory,
where the earlier restore had also marked its acknowledgement, so the new host had no mark of it.

The restore now makes each such acknowledgement again on its own host, in the audit service, right
after its check against the anchors. Each is checked against its anchor among the same copies, as
the restore's own are, and one that cannot be checked stops the restore before anything starts.
Only an acknowledgement made as `restored-from-backup` is made again: a gap someone acknowledged as
`investigated` or `other` is named in the restore's output and left for you to acknowledge in the
new instance's audit service, and the restore stays isolated until you do. An in-place restore on
the same host keeps its marks and makes none again. The same step is available
by hand: `audit-acknowledge-gap.js --acknowledged-elsewhere --reason restored-from-backup --operator
"<name>" --anchors <files>`, in the audit service.

No migration, and no API, permission, or module contract changes.

## Replacing an installation's credentials (ADR 0102 §15, slice S12-4)

**For operators:** `ekklesia-install rotate --instance <name>` is new. It replaces, together and on the
live installation, every credential the installer generated and keeps on the host: the identity secret
(everyone signs in again), the four database roles' passwords, object storage's keys and the backup's
storage identity, the backup service's two REST passwords, and the certificate authorities with every
certificate they issued: the installation CA (with `ca-rotate`'s mechanism and no overlap, so the old
CA is trusted only until every server certificate is issued again from the new one), the backup
service's CA, and the client CA of a listener for proxies on other machines (every proxy's certificate
is revoked; pair each again with `proxy-client issue`). Given `BACKUP_SHARE_CREDENTIALS` in an answers
file of its own, it also mounts the backup share again with the share account's new password, changed
on the share's server first. The services are down or restarting for a few minutes, and Doctor runs at
the end. It asks for the instance's name, changes nothing until every check passes, and an interrupted
run is finished by running it again; until then the other commands refuse the instance. It lists what
it does not change, and where each is changed: the share account's password (unless given), the mail
relay's password, module secrets, the tunnel's token, a DNS provider's token, and the recovery keys;
and every verifier outside the installation that must take the new installation CA at once, such as
your proxy. See deploy/README.md, "Replacing credentials".

No migration, and no API, permission, or module contract changes.

## Restoring an installation that was taken over before (ADR 0122, #230)

**For operators:** after a takeover restore, the new host's later restores and restore checks no
longer stop on the old host's anchors copies. Those copies hold the history the takeover lost and
acknowledged, at sequence numbers the new host has since used again, so once the new host's history
passed them every later check stopped with "checkpoint(s) … disagree with the restored database".
Such a copy is now compared only through the takeover's head, and the check's report names it. A
copy that holds anything else after that head, and any disagreement at or before it, still stops the
check, as before. Nothing to do.

No migration, and no API, permission, or module contract changes.

## A database restart no longer crashes a service in the middle of a transaction (#229)

**For operators:** if PostgreSQL restarted, or a database session was ended, while the API or the
audit worker was in the middle of a database transaction, that process could crash instead of just
failing that one request or pass. Docker started it again, but requests in progress were lost and
Doctor could report the audit worker as not running until it was back. Now only that transaction
fails, as any database error does, and the process keeps running and connects again. Nothing to do.

No migration, and no API, permission, or module contract changes.

## Object storage no longer keeps the CPU busy on an idle server (#45)

**For operators:** object storage is now SeaweedFS 4.53 (it was 4.28). 4.28 could keep the CPU busy on an idle server, with nothing in its health check to show it, in two ways. If one of its background maintenance scans failed, it went on scanning once a second for as long as it ran, a whole CPU core. And after every restart of the object storage service, its master checked its own state every millisecond until it was stopped, about 6% of a core. 4.53 fixes both: an idle server uses well under 1% of a core, also after a restart. Existing objects are kept and read as before: the upgrade starts the new image on the same data. The new image takes more disk space: about 1.07 GB unpacked, where 4.28 took 356 MB.

From 4.45 SeaweedFS reports anonymous cluster statistics to its project unless told not to. Ekklesia turns that off (`-master.telemetry=false`), and the storage network has no route out in any case. SeaweedFS's own administration page now listens only inside the object storage container.

No migration, and no API, permission, or module contract changes.

## The audit worker takes its claims back after a database restart (#154)

**For operators:** after the database restarts (a certificate renewal, a restore, an upgrade, or
`docker compose restart postgres`), the audit worker now holds its checkpoint claim again within
seconds of the database's return. Before, it waited for its next pass, up to a minute, and during
that time Doctor reported "The audit worker is not running", which could stop an install run at its
doctor step for nothing. Nothing to do: the worker recovers on its own, without being restarted.

No migration, and no API, permission, or module contract changes.

## The backup share's checks fail closed (#205, #210)

**For operators:** the installer no longer treats a mount table it cannot read as "nothing mounted", or a mount point it cannot list as "empty". This applies to mounting the backup share, stopping its unit and discarding. When the kernel's mount table cannot be read, or the backup mount point cannot be listed, the run now stops and changes nothing. It says what could not be read and suggests `findmnt` on the mount point. Before this, it could mount the share over files it never saw, or go on with a discard without knowing what was still mounted.

No migration, and no API, permission, or module contract changes.

## Rolling an upgrade back (ADR 0102 §5, slice S9-3)

**For operators:** `ekklesia-install rollback --instance <name>` is new. Run with the installed
release's own installer while an upgrade is under way (an upgrade that stopped, which `status` shows,
with the command), it returns the installation to the release it was upgraded from. It says what it
does and asks you to type the instance's name (or give `--confirm <name>`); from then on the upgrade
never goes on, and a rollback that stops goes on when it is run again. Until the new release first
changes the database, the installed release's image and record are put back and its own install run
starts it again, with its data as it was. From then on, the upgrade's restore point is restored in
place (below), attended at a terminal with R and R′ from recovery record 1: everything recorded since
the restore point is lost, and what the upgrade left is kept aside until you remove it with
`restore --mode in-place --remove-replaced`. The installation's history records the rollback; the new
release's image is kept, as the plan's, for a later upgrade. An upgrade whose last steps have begun
(its history records it) is finished, not rolled back (deploy/README.md, "Rolling an upgrade back").

No migration, and no API, permission, or module contract changes.

## Restoring an installation in place (ADR 0102 §15, slice S8-5)

**For operators:** `ekklesia-install restore --mode in-place --instance <name> [--run <run>]` puts a
complete run of the installation's own, from its own backup share, in the place of its data: its
database, its objects and its module storage. It is what rolling an upgrade back goes back with, once
the upgrade has begun to change the database (above).
Its configuration, credentials, signing key, backups, proxy and tunnel stay as they are, so the run
must have been made by the release and modules the installation has now. At a terminal, it asks for R
and R′ from recovery record 1 (never K), says what is lost (everything recorded since the run), and
asks you to type the instance's name. Every service stops, and what it replaces is kept aside, never
deleted: the database under another name that accepts no connection, the objects copied whole into
another volume (the restore checks there is room for that copy, with 1 GiB to spare, before it sets
anything aside), and module storage moved. The run is restored isolated, its audit history checked
against every anchors copy and against the server's own checkpoint file, then the same command starts
the installation again as it is set up, and it is recorded `restored`. Until then nothing else starts,
changes or backs it up, `status` says where it stands, and every error names the one command that goes
on. `--put-back` puts the replaced data back until the restore has finished, and `--remove-replaced`
removes it once you are satisfied (deploy/README.md, "Restoring in place").

No migration, and no API, permission, or module contract changes.

## Upgrading with the installer (ADR 0102 §5, slices S9-2 and S9-2b)

**For operators:** `ekklesia-install upgrade --instance <name> [--to <version>]` upgrades the
installation to a newer release. Run with the installed release's own installer, it makes the plan
(below), and once you have read it and typed the instance's name (or given `--confirm <name>`), it
takes a restore point with everything that writes stopped, hands over to the new release's installer,
which the installed release's verifier checked first, and that installer starts the new release:
provisioning, the migrations the plan showed (that one confirmation covers exactly those, and no
others), the services, then Doctor, with the audit's and the event log's protections among its
required checks. The Dashboard and its API are unavailable from the restore point until the upgrade
ends, and displays show their offline state. No restore point, no upgrade: if it cannot be taken,
everything starts again as it was. An upgrade that stops is still under way: `status` says where it
stands, every error names the one command that goes on with it (the upgrade again), and until it ends
nothing else starts or changes the installation. When it ends, the installation's installer is the
new release's, kept at `<STATE_ROOT>/<instance>/releases/<version>`. Until then, it can also be
rolled back (above; deploy/README.md, "Upgrading with the installer").

No migration, and no API, permission, or module contract changes.

## Planning an upgrade with the installer (ADR 0102 §5, slice S9-1)

**For operators:** `ekklesia-install upgrade --plan --instance <name> [--to <version>]` is new. Run
with the installed release's own installer, it says, in plain words, what upgrading the installation
would do, and changes nothing of it: the release installed and the one it would go to (the newest,
or the one `--to` names), verified by the installation's kept verifier exactly as an install verifies
a release; whether the installation is ready (its install finished, backups set up, and the installed
release's Doctor passing with the audit's and the event log's protections), with what to do about
anything that is not; the new release's image, which it builds beside the running one and keeps for
the upgrade, and what that image says of every installed module and of the database's migration plan,
read-only, with the backup service and both backup repositories checked too; and the upgrade's steps, when the Dashboard is
unavailable, and what a rollback would mean. With backups set up, it also checks that this host has
room for the restore point's staged copy (the objects, module storage and the configuration, with
1 GiB to spare). `upgrade` without `--plan` upgrades (below).

Every install run that goes through its steps now keeps the answers it was given, without the
one-run answers, in `<ETC_ROOT>/<instance>/answers` (root's, mode 600), and which installer ran it,
in `<ETC_ROOT>/<instance>/installed-with`. An upgrade uses those answers, so its `--answers` needs
only what changes. An installation installed before this release has none until its next install run
(deploy/README.md, "Upgrading with the installer").

No migration, and no API, permission, or module contract changes.

## Restoring after a compromise (ADR 0102 §15, slice S12-5a)

**For operators:** `ekklesia-install restore --mode takeover --compromised-from <time>` restores an
installation whose host, or a credential on it, is suspected to be exposed from that time, onto a
clean host, from the storage server's snapshot of the share from before then. You confirm that the
share is that snapshot and that the old host is cut off by typing the instance's name; a share holding
any run or anchors copy recorded at or after that time stops it before anything is made. The keys
repository is never read and the old signing key never restored: a new key is made, and the old one,
named by the line you kept when it was made, is recorded as suspect from that time, with every anchors
copy from the snapshot as the evidence of its earlier checkpoints. Every session and sign-in link ends
and every password is replaced with one nobody knows, before anything starts; each person sets a new
one through password reset. Every credential the installer generated (the identity secret, the
database roles' passwords, object storage's keys) is made new instead of restored, and so are the
installation CA and its certificates; the restore then lists what the host does not hold alone (the
mail relay's password, module secrets, a tunnel's or a DNS provider's token) to change where each is
kept. It ends verified and isolated (deploy/README.md, "Recovering from a compromise").

`ekklesia-install install`, at a terminal and with a `BACKUP_COMPUTER` other than the old host's,
then takes it over (slice S12-5b). It makes new data, anchors and keys repositories under that name,
with new recovery keys R, R′ and K and both records written down as on a first install, and backs the
new signing key up there; the old host's repositories stay on the share, untouched. Before anything
is published, the owner sets a new password at the terminal (`reset-owner-password.js --reason
compromise`), because the restore replaced every password and mail may not work yet. The installer
asks for the address the owner signs in with now, which may have changed since the bootstrap (Enter
for `OWNER_EMAIL`, or `RECOVERY_OWNER_EMAIL` in the answers file, never kept). Without a
terminal, with no backup share, or with the old host's `BACKUP_COMPUTER`, the takeover stops before
anything is changed; and nothing is published until the new repositories and recovery records are
made and verified.

No migration, and no API, permission, or module contract changes.

## Removing an old host's backup keys (ADR 0102 §15, slice S12-3b)

**For operators:** `ekklesia-install maintenance keys` is new. After a takeover, it removes the old
host's keys from the data and anchors repositories, which the append-only backup service never does:
at a terminal, with R and then R′ typed from record 1, directly on the share, in a container with no
network. It never removes this host's own keys or a recovery key; it shows every other key with when
it was added, and removes them only once you type the instance's name, then reads both repositories
back. A key list it cannot read whole, or a live restic lock in either repository (a restore or a
check from another computer, say), stops it with nothing removed. Run it once the old host is fenced
or gone. `status` now points each key the record does not
name at this command, and shows the last removal (deploy/README.md, "Removing an old host's keys").

No migration, and no API, permission, or module contract changes.

## Fencing the old host (ADR 0102 §15, slice S12-3a)

**For operators:** `ekklesia-install fence --answers <file>` is new. It stops an installation on its
old host for good, before a takeover makes another host the live installation: it records the fence,
closes the tunnel's path, removes the backup and anchors timers, stops every container (removing
none), and unmounts the backup share, each counted done only once systemd or the kernel's mount table
confirms it. From then on `install`, `configure`, `backup`, `maintenance`,
`tunnel-provision`, `ca-rotate` and `proxy-client` (all but `list`) refuse the instance, and `status`
shows the fence. There is no undo: the instance
comes back only by a restore. Change the share account's password on the share's server afterwards
(deploy/README.md, "Fencing the old host"). `discard`, and an install run answering
`BACKUP_SHARE=later`, now ask for the same confirmations when they remove those timers or the share's
unit, and stop, to be run again, without them.

No migration, and no API, permission, or module contract changes.

## A takeover restore, taken over by install, its backups continuing (ADR 0102 §15, slices S8-4b1 and S8-4b2)

**For operators:** `ekklesia-install restore --mode takeover --answers <file>` is now in this release:
it makes a verified backup run the live installation on another host, in a planned migration or
disaster recovery. It first asks you to confirm, by typing the instance's name, that the old host is
fenced: the share account's password changed on the storage server (and `RESTORE_SHARE_CREDENTIALS`
holding the new one), every connection of the old host to the share ended, the old host cut off or
stopped, and nothing of the installation served by it. The restore keeps the installation's own host
names (`HOSTNAME` and `STORAGE_HOSTNAME` must be the run's), restores the audit signing key from the
keys repository once its fingerprint is proved against the line you kept, checks the audit history
against every anchors copy, starts the instance isolated with the live key, and ends `verified`, still
isolated. Then `ekklesia-install install --answers <file>`, with the installation's `PROXY` and its
`BACKUP_SHARE` and `BACKUP_SHARE_CREDENTIALS`, takes it over. Once every check that can refuse the
run has passed, it records the installation's `PROXY` and leaves isolation (its services are stopped
and started again outside it). A run that stops part-way leaves it shown as being taken over, and
running the install again finishes it. Its backups continue in the repositories the run came from, and
only in them: the restore records each repository it read (data, anchors and keys) by its restic
identifier, and the install refuses, before adding a key or backing up the signing key, a repository
whose identifier differs (the same paths on another share, or another repository the same key opens)
or a keys repository that is gone, which it never makes again; a restore continued later reads only
the repositories it began with. `BACKUP_COMPUTER` is the run's; another is refused. The new backup service has new REST
credentials and unattended keys; the install, at a terminal, adds this host's keys with R and R′
typed from record 1, proves K from record 2 against the keys repository, and makes records 1 and 2
again: the same R, R′ and K, with the share's new password and a new keys REST password. Write both
down twice and type them back as at enrollment, then destroy the old copies. The old host's keys stay
in the repositories, and `status` lists them as keys the record does not name: `maintenance keys`
removes them (above). A takeover is attended: without a terminal, the install run
changes nothing. No migration, permission, or contract changes.

## A restore proves the audit signing key's copy by its fingerprint (ADR 0102 §15, slice S8-4a)

**For operators:** a proof restore (`ekklesia-install restore --mode proof`, without `--plan`) now
asks, after R and R′, for K from recovery record 2 and for the audit signing key's
`ekklesia-audit-key-v1` line that `create-audit-key.sh` printed when the key was made (or its
fingerprint alone). It reads the keys repository's listing whole with K (a listing it cannot read
whole, or that holds anything but this computer's signing key copies, stops it), reads the newest
copy, computes its fingerprint without writing the key anywhere, and stops before anything of the new
instance is composed unless it is the line's. A restore continued later reads the recorded copy again
with the K and line typed then, and proves it again unless both still agree with it. The proof's record names the fingerprint; the key itself is never
kept. Keep that line with the recovery records: a restore cannot go on without it. `--plan` says
whether the share holds a keys repository, and never asks for K. No migration, permission, or
contract changes.

## A proof restore, checked against every anchor and started isolated (ADR 0102 §15, slice S8-3)

**For operators:** `ekklesia-install restore --mode proof --answers <file>` now finishes what S8-2b
(below) begins. From its Compose step the new instance runs with its own isolation overlay
(`<ETC_ROOT>/<instance>/isolation.yaml`): its outbound network is internal, nothing is published, and
its audit worker has no signing key. Every copy in the anchors repository is read with R′ and kept in
`<STATE_ROOT>/<instance>/restore-anchors`, with an inventory of each copy's snapshot id and digest
(no anchors repository, no copy, or not the copy the run's manifest names stops the restore there,
before anything starts); the share is unmounted; then, before anything starts,
`audit-verify.js --restore-check` compares the restored audit history with every copy. Its result is
bound to that inventory: a restore continued over changed evidence stops. A verified
history or an unanchored tail proceeds; an expected truncation proceeds once each restore gap is
acknowledged as `restored-from-backup` in the audit service, checked against its anchor; anything else
stops the restore for good (recorded `stopped`, never started, never continued). The instance then
starts isolated, Doctor must report READY, and it is recorded `proved`; `status` shows it. A proof
restore never leaves isolation: `install` and `configure` refuse it, and `discard` removes it, its
Accounts included, once the proof is accepted.

`audit-verify.js --restore-check` now prints each restore gap it records
(`Restore gap recorded: audit.restore.detected <id>, for <anchor file>.`) and exits 1 when a gap
could not be recorded. No migration, permission, or contract changes.

## A proof restore rebuilds a backup run as a new instance (ADR 0102 §15, slice S8-2b)

**For operators:** `ekklesia-install restore --mode proof --answers <file>`, without
`--plan`, now rebuilds the chosen run on this host as a new instance, at a terminal with R and R′
typed: the run's files restored with R and counted; its env files, CA and server certificates,
composition, installation id, modules and first use restored, never generated (this checkout must be
the run's commit); only this host's names set again (`HOSTNAME`, `STORAGE_HOSTNAME`; a proof refuses
the live installation's); the storage-encryption verifications voided (#101); the dump streamed into
the empty database as the owner role between two provisionings; the objects imported as the
installation's own identity; and an empty migration plan required. It is then checked and started
isolated (slice S8-3, above). An interrupted restore is continued by running it again.

New `deploy/scripts/restore-database.sh` restores the dump in one transaction that also records the
run and its dump's snapshot as the comment on schema public. `deploy/scripts/database-state.sh`
reports two more facts, `tables=<n>` and `restore-mark`. `storage-import.js` gains `--check`, which
reads object storage back without writing, and a continued restore uses it. No migration,
permission, or contract changes.

## Doctor says when a database is behind this release (#285, GitHub #44; ADR 0102 §5, slice S9-0)

**For operators:** nothing to do. Doctor compares the database's audit and event log protections with
the release it belongs to, never with the database. Run before that release's migrations are applied,
it used to report a function a migration replaces, or a trigger one adds, with wording meant for
tampering. Now, when its own migration section finds Core migrations not yet applied, `audit.capture`
and `events.log` say "protections differ from this release: migrations pending" and that this
database is behind this release. Both checks still fail, and still name every object. Apply the
migrations first only where every object listed is one they replace or add, in a database the
earlier release's Doctor found in place just before the upgrade. Otherwise, or if you can't tell,
preserve the database as it is before applying anything, since the migrations replace the objects and
the evidence of what they were, then follow the same remediation as before. Doctor passing after the
migrations shows only that the protections match this release, not that nothing went uncaptured
before. A pending module migration does not count, and a database with no pending Core migration gets
the earlier wording unchanged.

## Ending every session and invalidating every password for compromise recovery (ADR 0102 §15, slice S12)

**For operators:** nothing to do. Two host commands are new, for recovery from a compromise only:
`accounts:end-every-session` ends every session and every outstanding sign-in or reset link, and
`accounts:invalidate-passwords` also replaces every password with one nobody knows, so each person
sets a new one through password reset. Both require `--reason recovery`, run as the owner role in
the `migrations` service, and are meant for an API that is stopped or isolated
(`docker compose run --rm migrations node core/dist/cli/account-recovery.js --end-every-session --reason recovery`).
Each run writes new audit records: `account.sessions.end-all` and `account.password.invalidate-all`.

No migration, and no API, permission, or module contract changes.

## Resetting a platform owner's password at the server's terminal (ADR 0117, slice S12-1b)

**For operators:** nothing to do. A new host command resets a platform owner's password when mail
can't deliver a reset link, and in compromise recovery:
`docker compose run --rm -it migrate node core/dist/cli/reset-owner-password.js --email <owner's address> --reason lost-access --operator "<name>"`
(`pnpm accounts:reset-owner-password` in development).
- It resets only a platform owner's password. Every other Account still resets through the emailed
  link.
- The new password is typed at the terminal without echo, never given as an argument, a variable or a
  pipe, and checked by the same password policy as any reset.
- It ends every session and reset link the owner had, signs nobody in, and needs only the database:
  no mail and no running API.
- It writes `auth.password.reset.request`, `auth.password.changed` and
  `account.password.operator-reset`, all as the operator, so an audit review shows who reset it.

No migration, no new route, and no module contract changes.

## Settings → Branding: the church's name and logo (ADR 0102 §9, slices S4b and S4c; ADR 0129, ADR 0134)

**For operators:** nothing to do beyond applying S4a's migration `0025` (below). The platform owner
now finds **Settings → Branding**, which sets the church's name and uploads a logo (a PNG or an
SVG of at most 256 KiB, dropped on the logo or chosen through its upload button, checked by the
server and only ever served as an image). What the top of the sidebar shows, the name, the logo,
both, or nothing, is chosen at the top of **Settings → Navigation**, beside a live picture of the
sidebar (ADR 0134). There is no Save button: the name saves once the owner leaves its field or
presses Enter, and the sidebar choice as it is picked, each with Saved and Undo beside it (#296,
ADR 0129). Each
change takes effect without a restart, is saved against the version it was read at, and writes one
`settings.identity.update` record; removing the logo asks first. The name had a page of its own,
Settings → General, while this was built; a link to `/settings/general` opens Branding.
- **Where the church's identity appears.** Sign-in, password recovery, and verification show the
  name and the logo whenever they are set, whatever the sidebar's choice; the sidebar follows the
  choice; the browser tab names the church after the page; and a display's pairing screen shows the
  name. With nothing set, every screen keeps its neutral wording.
- **The API** adds two public routes, which sign-in reads: `/api/v1/installation/presentation` and
  the logo at `/api/v1/installation/logo/<digest>`, served with a `sandbox` Content-Security-Policy
  and cached for good, since a new logo has a new address. The owner's routes are under
  `/api/v1/installation/settings`. A reverse proxy in front of the API needs no change unless it
  limits request bodies below 256 KiB.
- **Another tab or a display** shows a change on its next load; the tab that made it shows it at
  once.
- **Hidden** leaves no empty row at the top of the sidebar: its collapse button sits just above
  the account area instead (ADR 0134 §4). Collapsing and expanding the sidebar now change its width
  at once, with no slide, so the name and logo are never drawn again at every width in between.

No migration beyond `0025`, and no permission or module contract changes.

## Settings → Email (ADR 0107, slice S5c)

**For operators: check that no installed module is named `email`.** `email` is now a reserved
module id, and a module with it stops the API from starting (`MODULE_ID_RESERVED`). The upgrade's
module check (step 3 of *Upgrading* in `deploy/README.md`) names it before anything is stopped; stay
on the current release until it passes. Changing a module's id does not keep its data: its tables,
history and settings stay under `email`, so ask the module's author for a supported way forward. The platform owner now finds **Settings → Email** after Branding: set up the
mail server, port, security, username and password (never shown again once saved) and the sender,
remove them with a confirmation, and send a test message to their own address, which reports whether
the mail server **accepted** it, not whether it arrived. Settings the server sets (`EKKLESIA_SMTP_*`)
are shown read-only. A change that couldn't be finished, or settings restored without their record,
keep email off until the owner discards or confirms them on that page. The Settings landing page says
whether email is being sent.

No migration, permission or audit action changes. The module contract changes only by the reserved
id.

## Settings → Email's API (ADR 0107, slice S5b)

**For operators:** nothing to do. The API adds the platform owner's routes for Dashboard mail
(`/api/v1/installation/mail`, with `test` and `discard`): save, change and remove the relay without a
restart, and send a fixed test message to the owner's own verified address, at most 3 an hour. A
test reports whether the mail server **accepted** the message, not whether it reached the inbox. The
Dashboard page that uses them is S5c's, above. Host-configured mail (`EKKLESIA_SMTP_*`) still takes
precedence and is shown read-only. When the owner sets no sender name, Dashboard mail sends as the
church's name once one is set, and with the address alone otherwise.

The security audit gains `settings.mail.test` and `settings.mail.test.result`. No migration, and no
permission or module contract changes.

## Dashboard mail's directory (ADR 0107, slice S5a)

**For operators:** this release adds Dashboard mail's directory, where the settings the owner will
save in **Settings → Email** live. Compose mounts `EKKLESIA_MAIL_HOST_DIR` (default
`/var/lib/ekklesia/mail`) into `api` (writable) and `migrate` (read-only).
- **Nothing is required to upgrade.** If the directory is missing, Compose creates it empty and
  root-owned; the API starts with Dashboard mail off and Doctor reports *Dashboard mail not set up*.
  Prepare it, while it is empty, with
  `sudo install -d -o 1000 -g 1000 -m 700 /var/lib/ekklesia/mail` (the installer does this on its next
  run). Host-configured mail (`EKKLESIA_SMTP_*`) is unchanged and still takes precedence.
- The API refuses to start if that directory holds files with the wrong owner, mode, type or links,
  naming the fault; Doctor's `outbound-email.configuration` fails the same way.
- Every outbound email exchange now has a 45-second overall deadline that closes its connection.

Migration `core:0026_security_audit_mail_applied` adds one partial index to the security audit,
applied by `pnpm migrations:apply` as every migration is; it follows S4a's `0025` below. No
permission or module contract changes.

## The church's name and logo, stored by the platform (ADR 0102 §9, slice S4a)

**For operators. Migration `core:0025_installation_identity_branding` is applied by `pnpm
migrations:apply`** (the reference deployment's `migrations` service), as every migration is. It adds
two tables, each with one row: the church's name, which starts empty, and its branding, which starts
with no logo and the name in the sidebar. Nothing existing changes, and nothing is migrated.
- **The owner sets them** in Settings → Branding (slices S4b and S4c, above). Until
  then they stay empty, and everything below behaves as if no name were set.
- **Emails no longer name the product.** Verifying an address and resetting a password say "Verify
  your email address" and "Reset your password". Once a name is set, they name the church.
- **The password policy uses the name** (ADR 0101 §10): once a name is set, a password made from it
  is refused, as one made from the sign-in address is. The name is read for each password.
- **Until it is applied,** setting, changing, or resetting a password fails with "The password
  couldn't be checked", because the policy can't read the name and never skips it, and the
  initial-owner command stops with `INSTALLATION_READ_FAILED`. Emails use the neutral wording.
  Doctor's migration section shows 0025 pending; apply it as usual.
- **New audit action:** `settings.identity.update` (administration), one record per changed field,
  naming the field (`name`, `logo`, or `sidebar`) and whether it was set or cleared, never a value.
- **Rolling back the Core release after applying it:** the earlier release runs, seals, and
  verifies as before, and ignores the new tables. Its Doctor fails `database.privileges` and
  `database.owner-rights`, naming the two tables it doesn't know, and its `migrations:apply` refuses.
  Roll forward to clear both: nothing is applied again.

## A replaced signing key can be marked suspect (ADR 0080 A8, ADR 0102 §15, slice S12-2)

**For operators:** nothing to do on upgrade. After a compromise recovery has replaced the audit
signing key, `audit-suspect-key`, run in the `audit` service, records that the old key is suspected
exposed from a time you give, with the copies of the checkpoint file you kept off the server from
before then:
`docker compose run --rm --no-deps -v /path/to/kept:/kept:ro audit node core/dist/cli/audit-suspect-key.js --key <fingerprint> --from <time> --evidence /kept/… --operator "<name>"`.
It writes `suspect-keys.json` in the audit directory and one `audit.signing-key.suspect` record.
From then on `audit-verify` and Doctor rely only on the old key's checkpoints those copies held; any
other checkpoint it signed proves nothing, whatever time it carries.
- Doctor's `audit.checkpoints` passes with a note naming the key. It **warns** about an
  `audit.signing-key.suspect` record the audit directory's marker does not name (a record in the
  database alone counts for nothing), and **fails** if the marker cannot be read or names the key the
  server signs with.
- The command refuses the key the server signs with: replace the key first.
- `audit-verify-export` reads no marker: give it only the keys you trust.

No migration, and no permission or module contract changes.

## Restore gaps: an acknowledgement covers only an expected truncation (ADR 0102 §15, slice S8a)

**For operators:** after a restore, `pnpm doctor`'s `audit.checkpoints` narrows what an acknowledged
restore gap excuses:
- links lost **after** the database's head when the restore was found are the expected truncation,
  and stay a warning once acknowledged;
- an anchor that disagrees with the database **at or before** that head is a failure, acknowledged or
  not, shown as acknowledged but unresolved: the restored history is not the history the anchor saw.

**On upgrade, an installation whose acknowledged gap is such a disagreement fails
`audit.checkpoints` again.** That is by design. The audit worker keeps running. Restore a backup
whose history agrees with the anchors, or investigate.

`audit-acknowledge-gap --reason restored-from-backup` now checks the gap first, in the `audit`
service, and refuses a disagreement, recording nothing. `investigated` and `other` are still
accepted, so the worker can resume. It takes `--anchors` and `--public-key`, as `audit-verify`
does: give it the same kept files after a restore onto a rebuilt host.

The command now classifies the gap for every reason and records the result in the audit directory
(`acknowledged/<record id>.<acknowledgement id>.json`). Where Doctor can't classify a gap itself
(its anchor is on no file on this server, or the chain wasn't verified), only that recorded check
makes it a warning. **Acknowledgements made before this release have none, so such a gap fails
`audit.checkpoints` until it is acknowledged again**, in the `audit` service, with the anchor file
(`--anchors`). The worker keeps running either way.

No migration, permission, or contract changes.

## A restored database, checked against the anchors kept off the server (ADR 0102 §15, slice S7)

**For operators:** `audit-verify --restore-check --anchors <files>` checks a restored database against
the anchors you kept off the server and classifies the result as ADR 0102 §15's table does: by
position against the restored head, `verified`, `expected-truncation` (links an anchor holds after
the head, lost with the restore, while every link the database has agrees), `unanchored-tail`, or
`stop`. Only the files given count as anchors: this server's own checkpoint file is left out. The
report's last line is `Restore check: <result>`; it exits 0 to proceed and 1 to stop. Without the
flag, `audit-verify` is unchanged. With backups configured, the weekly restore check now uses it
against the anchors repository.

No migration, permission, or contract changes.

## A restore's plan, read from the backup share alone (ADR 0102 §15, slice S8-1)

**For operators:** `ekklesia-install restore --mode proof|takeover|in-place --answers <file> --plan`
shows what a restore would take, and changes nothing. At a terminal, it asks for R and R′ from
recovery record 1, mounts the share named by `RESTORE_SHARE` itself, read-only with SMB 3 encryption
required, and reads it without the backup service or the host that made the backups. It chooses the
newest complete run of `RESTORE_COMPUTER` (or the one `--run` names), passes over newer runs that are
not complete and says why, and reports the anchors repository's copies. The share is unmounted when
it ends. Without `--plan`, a restore goes on to rebuild the run (slices S8-2b, S8-3, S8-4 and S8-5,
above).

No migration, permission, or contract changes.

## Permission review in Settings (Stage 2 task 19d, ADR 0097)

**For administrators** (holders of `core.authorization.roles.manage`): **Settings → Roles & Access →
Permission review** lists every permission that waits for a decision:
- **Switched off:** the installed software no longer declares it, because its module was removed or
  an installed version stopped declaring it.
- **Came back:** it is declared again, and waits for your host operator to turn it back on.
- **Asks for more:** an update declares more than was approved. What was approved stays in force
  until the wider version is accepted.

Each shows what changed, who it would affect (counts only), and what can be done:
- **Keep switched off** records your decision, and changes nobody's access;
- **every other decision** is your host operator's, and the page gives the exact commands to copy,
  dry run first.

The count of what waits appears on the Settings page, in Roles & Access, and in Settings → System.

**For operators:** `pnpm doctor` gains **Permission review** (`permissions.review`):
- one line per waiting permission: its kind, its first host command, and its review link;
- information only: it never affects readiness;
- set `EKKLESIA_DASHBOARD_ORIGIN` for absolute links.

No migration, permission, or contract changes.

## Exact Account identifiers (#273 step 273b, ADR 0100)

**Account identifiers are now exact.** An Account identifier is a string, well-formed, without
U+0000, of 1 to 128 code points, and nothing about it is ever trimmed or normalized.

**For module authors** (`@ekklesia/contracts` and `@ekklesia/module-sdk`):
- `ekklesiaUserIdSchema`, `parseEkklesiaUserId`, and `safeParseEkklesiaUserId` no longer trim:
  - a value they trimmed is accepted unchanged, as its own identifier (U+00A0 followed by `a` is not
    `a`);
  - a lone surrogate and U+0000 are refused;
  - identifiers of 65 to 128 astral characters are accepted (the limit counts code points).
- `isEkklesiaUserId` is new, in both packages. Validate with it and compare with `===`.
- Account event payloads carry the exact stored identifier. Event types, versions, and shapes are
  unchanged.
- **An installed module keeps the contracts it bundled.** Upgrading the platform doesn't change a
  module's own parsing: rebuild it against this release's packages, and declare them as
  `compatibility.moduleSdk`'s lowest version.

Details: [Account identifiers in a module](../module-development/account-identifiers.md).

**For operators.** Run `pnpm doctor` before upgrading. If `accounts.identifiers` reports Accounts its
strict handling refuses (or, from this release, Accounts that modules built before it mishandle),
follow [the upgrade procedure](../module-development/account-identifiers.md#upgrading-an-installation-that-holds-affected-identifiers):
turn off every module not yet rebuilt or verified, upgrade, install the rebuilt modules, and turn
each back on. Otherwise, nothing changes and no step is needed.

**Completed by #267** (below): an operation that must be audited, on an Account whose identifier
holds a character outside the audit writer's old `[A-Za-z0-9._:@/-]` (every non-ASCII one, and ASCII
ones such as `a b`), is recorded exactly, and such an Account's parked event stream can be retried
or skipped.

## One URL for every Account identifier (#273 step 273c, ADR 0100 §8)

**A compatibility change for API clients.** An Account identifier travels in a URL in one form,
decided by its position, and never reinterpreted:
- **Plain identifiers keep their URLs.** An identifier of 1 to 128 of `[A-Za-z0-9_-]`, which every
  generated one is, travels as itself, exactly as before: `/api/v1/accounts/<id>`, `?userId=<id>`,
  and the Dashboard's `/settings/accounts/<id>`.
- **Every other identifier moves to an encoded namespace,** as canonical unpadded base64url of its
  UTF-8 bytes: `GET /api/v1/encoded-accounts/<encoded>` (and its `/access` and `/access/explain`),
  `?encodedUserId=<encoded>` on the grant and role-assignment listings, and the Dashboard's
  `/settings/accounts/~/<encoded>` and `/settings/access/accounts/~/<encoded>`. For example `.` is
  `Lg`, and U+00A0 followed by `a` is `wqBh`.
- **What changes for an existing client:** a request that put a non-plain identifier, percent-encoded,
  in `/api/v1/accounts/…` or `?userId=` now gets `400 {"code":"ACCOUNT_REFERENCE_NOT_PLAIN"}`; send it
  in the encoded position instead. A listing takes exactly one of `userId` and `encodedUserId`: both
  are refused, on the role-assignment listing too. These routes also refuse a request target that
  URL parsing would change, such as one with a dot segment, so `/api/v1/accounts/./x` no longer
  reaches `x`. JSON bodies are unchanged.

**For module authors:** `@ekklesia/contracts`, `@ekklesia/module-sdk`, and `@ekklesia/module-ui-sdk`
publish the same helpers, for a module that carries an identifier in its own URLs:
`ekklesiaUserIdReference`, `isPlainEkklesiaUserId`, `encodeEkklesiaUserId`, and
`decodeEkklesiaUserId`; `@ekklesia/module-ui-sdk` also publishes `isEkklesiaUserId`. They need nothing
beyond what browsers and Node provide. Rebuild to use them; nothing else in a module changes.

**For people using the Dashboard:** links and bookmarks to ordinary Accounts are unchanged. A link
the Dashboard made before this release to an Account whose identifier isn't plain now opens nothing by
itself: it says the link uses an older format, shows the Account it names, and offers its current
link. Settings → Accounts now lists every Account the identifier contract accepts (#280).

**For operators:** `--account-encoded <encoded>` beside `--account`, the pair `--user-id-encoded` and
`--confirm-user-id-encoded` beside bootstrap's literal pair, and `--stream-account-encoded <encoded>`
beside `--stream` on `events:retry` and `events:skip`. Literal values are never decoded. The encoded
form is an Account's Dashboard address after `~/`, and `events:list -- --streams` shows it for each
stream that needs it. The bootstrap command now refuses an option it doesn't know.

An audited operation on any valid Account, whichever form names it, is recorded exactly (#267,
below).

## Account identifier diagnosis (#273 step 273d, ADR 0100 §7)

**For operators.** `pnpm doctor`'s `accounts.identifiers` check now reports every kind of Account
identifier finding, as counts only. It never shows an identifier, and it changes nothing. Each line
appears only when its count isn't zero, and the counts overlap, so they don't add up:
- **outside the contract** (a failure, as before): recovery needs a reviewed procedure;
- **refused by this database's capture checks** (a warning, new): an Account with a character this
  database counts as whitespace at an end of its identifier. Its name and email changes, deletion,
  and deactivation stay refused until migration 0024 corrects those checks (below). Which characters
  count depends on how the database was initialized;
- **mishandled by modules built before 273b** (a warning, as before, and it persists after
  upgrading): keep modules not yet rebuilt or verified turned off;
- **confusable groups** (informational, new): separate Accounts connected through the approved
  comparisons, identifiers equal after trimming, NFC normalization, or lowercasing. Their access may
  be worth reviewing in Settings → Accounts;
- **outside the creation rule** (informational, new): they remain valid. No identifier changes are
  required, and every audited operation records them exactly (#267).

A finding Doctor can't establish (a capture function this release didn't install, or more than
100,000 Accounts to group) says so, as a warning, rather than reporting zero.

**Still limited:** the capture restriction above remains until migration 0024 (below) is applied.

## Account identifiers in the database (#273 step 273e, ADR 0100 §8)

**For operators. Migration `core:0024_account_identifier_alignment` is applied by `pnpm
migrations:apply`** (the reference deployment's `migrations` service), as every migration is.
- **It needs a UTF-8 database.** On any other encoding it refuses, and the run applies nothing: the
  command reports `Migration execution failed. Migration: core:0024_account_identifier_alignment.`
  `pnpm doctor`'s `postgresql.encoding` says why. Core never converts an encoding; move the data into
  a new UTF-8 database with a reviewed backup and restore. The reference deployment creates UTF-8
  databases.
- **New Account identifiers** must be a letter or digit, then up to 127 letters, digits, `_`, or `-`.
  The database refuses any other new one, for every role and every import, direct SQL included.
  Better Auth's generated identifiers already meet it. **No existing identifier is checked, changed,
  or migrated.**
- **Until it is applied,** this release's Doctor fails `events.log` and `audit.capture`: it sees the
  two capture functions as changed and the creation rule as missing, shows 0024 pending, and says
  the database is behind this release (#285, GitHub #44). If those are all it lists and the earlier
  release's Doctor passed both checks just before the upgrade, applying it clears both; otherwise
  preserve the database first.
- **Accounts whose identifier this database's locale counted as whitespace at an end** can again
  have their name and email changed, be deleted, and be deactivated and reactivated. Doctor's
  capture warning retires once the migration is applied.
- **Unchanged:** every other behaviour of the two capture functions, their events and event schema
  versions, every historical event and audit record, the audit chain, and every privilege.
- **Backups and restores:** the supported full restore (`deploy/README.md`, *Backups*) loads
  existing Accounts before it creates triggers, so an installation holding identifiers outside the
  rule restores as before, before or after this migration. A data-only restore into an existing
  schema isn't supported.
- **Rolling back the Core release after applying it:** the earlier release runs, but its audit
  sealing stops (it sees the replaced functions and the new trigger as changed protections) and its
  Doctor reports them, until you roll forward again. Its `migrations:apply` refuses.

**Still limited:** an identifier outside the contract (empty, or over 128 code points, only possible
in a row from before migration 0013) is still refused and still a Doctor fault: its recovery needs
its own reviewed procedure.

## Security audit exports with U+2028 or U+2029 verify (#274)

**For operators.** An audit export (`pnpm audit:export`) is JSON Lines, and **LF alone ends a line**.
- **Exports written before this release:** an export holding U+2028 or U+2029 inside a record
  couldn't be verified: `audit:verify-export` refused it as malformed (`export-line-invalid`). It also
  couldn't serve as an anchor to `audit:verify --anchors` when the character appeared by its first
  link. It now verifies unchanged: keep it as it is, without rewriting it.
- **Exports written from this release** carry those two characters as their JSON escapes (` `,
  ` `). Nothing a record says changes, nor its hash, a link, a checkpoint, or a signature, and
  the format is still version 1. Earlier releases' verifiers read them too.
- **Stricter, where the earlier reader was lenient:**
  - an export whose lines are separated by a CR alone, or by U+2028 or U+2029 between records, is now
    refused, though no Ekklesia release writes one;
  - so is one holding a malformed UTF-8 sequence, which was turned into U+FFFD. Where no hash
    covered it, the export could be accepted; inside a record, the record was reported altered. Now
    the file is refused as malformed.
- **Memory:** a line longer than 1 MiB is refused as soon as it is read, rather than once it had
  been held in memory.

## Every valid Account is audited exactly (#267, ADR 0099)

**For operators.** Before this release, the security audit's writer refused an Account identifier
holding anything but letters, digits, and `._:@/-` (every non-ASCII one, and ASCII ones such as
`a b`). Every operation on such an Account that must be recorded failed closed:
- its details and access answered `503`;
- roles, grants, and their removal failed;
- the host's `accounts:deactivate` and `accounts:reactivate` failed, as did its bootstrap;
- its parked event stream couldn't be retried or skipped;
- its sign-outs went unrecorded and were logged as a database outage.

Now each records the Account exactly as its identifier is, and completes. Accounts with generated
identifiers were never affected.
- **Nothing to do,** and no migration: no identifier, record, hash, checkpoint, or signature changes.
  Earlier exports verify as before.
- **Shown safely.** Wherever Core shows such an identifier, a character that prints nothing or
  controls layout appears as its code (`U+202E`), and Copy copies the exact identifier. The
  Dashboard still offers a copyable status command only for identifiers that are safe in one; name
  any other by `--account-encoded` (its Dashboard address after `~/`).
- **A refused record is not an outage.** If the writer ever refuses a best-effort record (a sign-out,
  say) because it doesn't match its schema, the log says so, naming only the action, and it isn't
  counted as lost. Doctor's `audit.capture` loss warning still means an outage.
- **Doctor** no longer says audited operations refuse identifiers outside the creation rule.

**For module authors.** A relationship grant for such an Account, which failed with
`MODULE_RELATIONSHIP_GRANT_FAILED`, now succeeds and is recorded. No module API changes.

## The read-only backup role (ADR 0102 §6, Stage 2.5a slice S1a)

**For operators:**
- **A fifth database role, `<database>_backup`,** for the backups Stage 2.5a adds. It reads every
  table through one membership of `pg_read_all_data`, which it inherits and can never `SET ROLE` to,
  and changes no table: no grant beyond `CONNECT`, nothing owned, no temporary object, no sequence,
  no privileged routine, and no bypass of row-level security. Like every role that can connect, it
  can still take advisory locks, send notifications and create large objects; Doctor counts any large
  object it owns.
- **It's optional for an existing installation.**
  - **To add it:** `sh deploy/scripts/gen-secrets.sh` now prints a fifth password. Put
    `EKKLESIA_BACKUP_DATABASE_URL` in `/etc/ekklesia/backup.env` (root, mode 600, from
    `deploy/env/backup.env.example`), and run `bash scripts/provision-database.sh` again.
  - **Without it:** nothing changes, and Doctor's `database.roles` warns ("No backup role").
  - **The installer** (slice S1b) always creates it.
- **Doctor fails `database.roles` for a backup role that can do more than read,** whatever made it
  so: another membership, a settable or grantable one, an attribute such as `BYPASSRLS`, anything it
  owns, a default privilege, or a write, sequence, `CREATE`, `TEMPORARY`, `MAINTAIN` or privileged
  `EXECUTE` privilege, found from PostgreSQL's own catalogs. Provisioning again repairs it.
- **Requirements:**
  - the backup role needs PostgreSQL 16 or later; the reference deployment ships 18;
  - **Docker Compose 2.24 or later**: `compose.yaml` now lists `backup.env` as an optional env file,
    which older Compose can't parse, for any command.
- **Large objects:** the backup role can't read them, because `pg_read_all_data` doesn't cover them,
  so `pg_dump` as it would fail rather than leave one out. Ekklesia stores none. Doctor fails while
  one exists, and also fails for one the backup role may write, or while `lo_compat_privileges` is on.
- **The API refuses to start with `EKKLESIA_BACKUP_DATABASE_URL` in its environment,** and Doctor
  fails while it holds it, so neither the API nor a module can.
- **Rolling back to an earlier image:** its Doctor reads the backup role's `CONNECT` as an unexpected
  grant.
  - **Prefer** the upgrade's verified restore point (slice S9), or rolling forward.
  - **Until S9:** remove the role through the socket and confirm that image's Doctor passes. Never run
    with Doctor failing.

  See `deploy/README.md`, *Rolling back past the backup role*.
- **Recovery mode's documentation is revised:** trusted local administrative access through the
  `postgres` container's socket comes first. An installation whose superuser has no network password
  gives it a temporary one through the socket for recovery mode, and removes it again afterwards.

No migration, permission, or contract changes.

## The first backup starts right after setup, and is checked

**For operators:** a new installation with a backup share had no backup until the next `BACKUP_TIME`,
often most of a day later, and none that had been restored to check it for up to a week. Now the
install run that enrolls the recovery keys starts the first backup as it ends, and that backup is then
restored once into a database of its own, as the weekly check does. The same holds for an installation
taken over on another host. Both go on by themselves, in a few minutes. Until they end, another
installer command is refused, as during any backup, and `ekklesia-install status` says that the first
one is running.

An installation that already has its recovery keys is not affected: nothing starts by itself there.

No migration, and no API, permission, or module contract changes.

## Names on your own network, with no DNS

**For operators:** a new answer, `ANNOUNCE=yes`, with `CERTIFICATES=private-ca`. The server then answers
for its own host names on its own network, so phones and computers there find `church.local` with no
domain and nothing typed into a router. Every host name is one word and `.local`, and the first install
refuses a name another device already answers for. One small container, `announce`, does it: the
installation's only one on the host's own network, with no root and nothing it can write
([deploy/README.md](../../deploy/README.md#names-on-your-own-network)).

An installation that exists stays as it is: nothing answers unless `ANNOUNCE=yes` was given at its
first install.

A new site CA is now named for the installation's `HOSTNAME`, not for whichever of its host names
sorts first. One that exists keeps its name until it is replaced.

## A private installation refuses visitors from the internet itself

**For operators:** with `PROXY=caddy` and `PRIVATE=yes`, the managed proxy now closes the connection of
every visitor whose address is not a private network's (RFC 1918, 100.64.0.0/10, link-local). A port
forwarded on the router by mistake no longer opens the installation. An existing installation gets
this with its next install or upgrade run, which restarts the proxy once.

**If people reach a `PRIVATE=yes` installation from the internet on purpose, they no longer will.** It
was never meant to be public. Reaching it that way needs a VPN: a new installation can't be public yet
(the next entry).

No migration, and no API, permission, or module contract changes.

## An address that opens from anywhere comes later

**For operators:** a new installation is reached on the church's own network or VPN. The installer refuses
one that would open from the internet (`PRIVATE=no` with any proxy, or `PROXY=tunnel`), before it makes
anything. Public addresses come back in a later release, together with the checks that they need.

**An installation that is public already stays public.** It upgrades as before, and a restore gives it the
address it had. Don't remove its tunnel with `tunnel-remove` for now: this release doesn't make it again.
Those coming checks aren't made for it yet, so keep its Dashboard to the owner's account, with no
information about people in it.

The installer can't see a router that forwards a port, or your own proxy that lets the internet in. Don't
put either in front of a private installation.

No migration, and no API, permission, or module contract changes.

## Settings → System says how well backups protect the church, and a new backup share is checked

**For everyone who looks after an installation:** Settings → System shows one of six states for
backups: not set up, place set, first backup running, backed up, failed, or overdue. *Backed up* means
that the newest backup is recent and that a backup was restored to check it. The last good backup's
time stays in view when a later one fails. Doctor's `backup.recent` names the same state, from the same
judgement.

**For operators:** before the installer records a backup share, it now writes a small file of its own
there, reads it back and removes it, and reads the free space. A share that can't be written to, or
that has too little room for the installation, is refused and unmounted, and another can be named. A
share recorded before is not checked again.

**For API clients:** in `GET /api/v1/installation/system`, `backups.state` is now `not-set-up`,
`place-set`, `first-running`, `backed-up`, `failed`, `overdue`, `not-reported` or `unreadable`, in place
of `ok`, `attention`, `not-set-up` and `not-reported`, and `backups.problem` is new. The installation
report may hold when the first backup started. An older version of Ekklesia can't use a report that
holds it, which is only while the first backup is being made.

No migration, and no permission or module contract changes.

## One recovery kit in place of four recovery keys (ADR 0135)

**For operators:** setting up backups used to end with two recovery records on paper: four values of 40
characters, each written down twice and typed back twice. It now ends with **one recovery kit**: one
code of 8 groups of 4 letters and digits, with the backup place, its login and this computer's name.
You write it down twice and type the code back once. A mistyped group is named, and only that group is
asked for again.

The code is all that a restore, a takeover, a prune, the removal of an old host's keys and a rollback
ask for, once a run. A restore no longer asks for the audit signing key's line either: the kit has a
small record on the backup share that names that key, and only the kit can make or check it. After a
takeover the same kit keeps working. Only the share's new password has to be written on it.

Keep both copies away from the server, in different places: whoever holds the kit and reaches the
backup share can read everything the installation holds. `deploy/README.md` has a command that gives
the keys from the code without Ekklesia.

An installation that has two recovery records keeps them, and they go on working: every command still
takes a key as the record shows it, by the same names. Nothing to do.

`ekklesia-install maintenance kit` makes a new kit while the server works, for a lost kit or in place of
the two records. It doesn't ask for the old one, which keeps working until the new kit has opened every
backup, and then opens nothing. If the server is lost meanwhile, one of the two always restores.

No migration, and no API, permission, or module contract changes.

## Installing, restoring and moving from the browser (ADR 0135, ADR 0136)

**For whoever sets it up:** one line on the server, and a phone or a computer does the rest. The line
prints a QR code. The page that it opens asks who can open the installation, for the first account, and
where backups go, and hands over one recovery kit to print or save. Nothing has to be typed at the
server again, and a page that was closed goes on where it was.

- **Only at church** needs no domain, no Cloudflare and nothing on the internet: phones and computers on
  the church's network open `church.local`, and each has to trust the installation's certificate once.
- **Anywhere** comes later (*An address that opens from anywhere comes later*, above). A church that is
  public already gets its own address back when it is restored or moved.
- **What the church already runs** for its own network, a web server or names of its own, stays the
  church's: the page shows what to add there, and changes nothing.
- **Just trying it out** asks nothing.

**Restoring** asks for the kit, finds the newest backup, and brings everything back on an empty server.
The church can choose an older backup, or another web address: then everyone signs in again, and screens
are paired again.

**Moving** to another server is started from the page of the old one: it makes a last backup, checks it
and lets go. The new server brings that backup back. Until it has, the move can be cancelled.

**On an installed server,** the Dashboard's Overview says what is left to set up, and Settings → System
opens the page again: to set up backups, make a new kit, use another backup place or login, or move. It
asks for an owner's password or the kit first.

**For operators:** `deploy/ekklesia-install` stays the only installer, and an answers file works as
before. The page can do nothing of its own: a service on the server takes a fixed list of requests from
it, and only while setup is open.

- **Which server is in charge** is now written on the backup place, as a numbered claim that each server
  renews. A server that finds another in charge stops itself, so an old server that is switched on again
  after a restore no longer runs beside the new one. A restore says so when the old server still runs.
- `ekklesia-install move` stops an installation so that it can still be brought back, unlike `fence`.
- `restore --new-address` brings a backup back at other host names.
- `discard` also removes the copy of a takeover restore that never left isolation, and one that stayed
  behind on a server once the installation is back there.

No migration. The API gains the setup page's own routes for a platform owner; no permission or module
contract changes.

## A module release asks for one approval

**For module maintainers:** the shared release workflow asked three times for each release. It now asks
once, after every check has passed and before anything is written, and the run's summary shows what you
approve. The title and notes are published exactly as shown there: a draft release written on GitHub no
longer supplies them, so type them when you run the workflow, or edit the notes once it is published. A
module gets this when it moves its pin in `ci/release-tool.env` to this release. Before that,
make its `release-app` environment and put the release App's key there: *Moving from three approvals to
one* in `docs/module-development/releasing.md`. Without it, a release stops before anything is built.

No migration, and no API, permission, or module contract changes.
