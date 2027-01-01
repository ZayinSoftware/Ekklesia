# Prepared release notes

Notes written with the change that needs them, for the maintainer to paste into the **notes** of the
`Release Ekklesia` run (or the Gitea draft) that first publishes that change
([releases.md](releases.md#release-notes)). An entry is removed once a release carries it. Nothing
here is a version number: which release carries a change is decided when it is released.

## Before you use it: what has not been tried yet (ADR 0102, slice S11; ADR 0123 §7)

This entry stays, shortened, until each check below is recorded on #50.

- **Setting up and restoring in the browser were done by hand once, moving only on virtual servers.** One
  person with an iPhone set up a new server in about 8 minutes, from a development build of this release,
  then switched it off and brought it back on a second server with the recovery kit. Trusting the
  installation's certificate on the iPhone was skipped. The runs on GitHub's machines also lose power, make
  a new kit, move and cancel a move, and the page paired with a server in Chromium, Firefox and WebKit.
- **Setting up from this release itself can only be tried once it is published.** Until now the runs
  used test releases of the same source.
- **Installing a published release by hand hasn't been done yet.**
- **A Cloudflare tunnel made by the installer has not been tried on a real Cloudflare account,** only
  against a stand-in for Cloudflare's API. A new installation can't have one in this release. Certificates
  through Cloudflare's DNS were tested for real, and worked.
- **No upgrade between two published releases has been done yet.** The published 0.2.13, with Calendar
  and a grown database, was upgraded on virtual servers to a build of this release, through two power
  cuts, and nothing was lost. Rollback has only been tested between test releases.
- **Backups have not been tried on a real NAS.** The share must support SMB 3 with encryption, and the
  installer refuses one that doesn't.
- **Recovering after a break-in** has only been tested automatically.

## The platform is updated in the Dashboard (ADR 0152)

**For owners:** **Settings → System** says when a newer version is ready, and updates to it: now, or tonight at 3 AM in the
church's time zone. The server makes a backup first, tries the new version, and puts the old one back by itself if anything
is wrong. A planned update can be cancelled until it begins, and **History** says how each one ended. Nothing updates by
itself.

**Update all** brings the modules along, in the same few minutes (ADR 0176). A module never keeps you from updating: when
one doesn't work with the new version yet, the page advises you to wait, and you can update without it. It is off until it
has its own update, and nothing in it is lost.

**For everyone who has the Dashboard open:** it says when the Dashboard goes away and for about how long: two minutes
ahead for *now*, a quarter of an hour ahead for a planned update. The page stays open with everything that was typed, and
says whether the last change was saved. Afterwards a small line says that there is a new version. It never reloads by
itself.

- Offered where the installation runs a release, on a host with systemd. Everywhere else, and for a release that says
  that someone has to be there, it is still `ekklesia-install upgrade` at the server.
- **The first update made this way is the one after this release.**

**For module authors:** what a module's UI does with a save that got no answer is decided by whether twice is the same as
once ([A save that gets no answer](../module-development/README.md#a-save-that-gets-no-answer)). An optional dependency on a
version that doesn't fit no longer refuses the installed modules: `resolve()` returns `undefined`, as when it isn't there.

No migration.

## An update of the platform undoes itself (ADR 0152)

**For operators:** `ekklesia-install upgrade` now tries a new release before it stays, when that release says
that it can be undone. It makes the backup it always made, then copies the database on the server, starts the
new release while nobody is answered, and checks it. If anything goes wrong, or the power fails, the server
puts the old version back by itself, with everything that was saved, and asks for no recovery code. Once it has
decided that the new version stays, nothing is ever put back over what people entered
([An update that undoes itself](../../deploy/README.md#an-update-that-undoes-itself)).

- `--with-modules` brings each module's newest version along, and says which ones would be taken out for now
  ([The modules in an update](../../deploy/README.md#the-modules-in-an-update)).
- It needs free space of twice the database's size and 1 GiB for as long as it runs. `upgrade --plan` says so
  when there is too little.
- **This release itself is still installed the old way,** by the installer of the release before. The first
  update that undoes itself is the one after it.
- The next run of the installer adds two more pairs of systemd units, `ekklesia-<instance>-<id>-prepare` and
  `-update`. Once a day the server gets the newest release ready, at low priority: it verifies it, builds its
  image beside the running one, and asks what `upgrade --plan` asks. It never installs one by itself.
- Doctor has a check more, `platform.update`: it warns of an update that couldn't be undone yet, of a copy of
  the database that was left behind, and of a proxy that is still the one from before an update.
- While the server updates, or changes a module, whoever opens the Dashboard sees a page that says so, with the
  church's name and logo, instead of an error of the proxy. It opens the Dashboard by itself when that is back.
- The installation's own proxy (`PROXY=caddy`, `other` or `tunnel`) is tried before it is replaced, and the one before
  is put back if the new one doesn't answer as it did.

**For module authors:** an update of the platform is a trial for every module's `start()`, as a change of modules
is, and there is no way out to the internet while it is tried
([`start()` may be a trial](../module-development/README.md#start-may-be-a-trial)).

No migration.

## The sign-in library's telemetry can't be switched on

**For operators:** Better Auth, the library behind sign-in, can report how it is set up to an address
given in its environment. It sends nothing unless both a switch and an address are set there, and
Ekklesia sets neither, so this repairs no leak. Now it can't be switched on either: the server, and the
two commands that create the first owner and reset an owner's password, ignore every
`BETTER_AUTH_TELEMETRY…` variable. A test keeps it so when the library is upgraded. Nothing to do.

No migration, and no API, permission, or module contract changes.

## Sign-ins keep less about the device, and expired ones are deleted (ADR 0081 §1)

**For operators. Migration `core:0031_session_client_reduced` is applied by `pnpm migrations:apply`**,
as every migration is. A signed-in session was stored with the full network address and the browser's
full description. It now keeps only the network the address belongs to (`203.0.113.0/24` instead of
`203.0.113.77`) and a short name such as "Firefox on Linux", which is what the security audit already
recorded. The migration shortens the sessions already stored in the same way; the full values can't be
brought back, and nothing used them. Nobody is signed out.

Expired sessions, and expired password-reset links, were refused but could stay in the database for
good. They are now deleted when the server starts and every hour after that.

Backups made before the upgrade still hold the full values until they are deleted. The migration replaces
one of the security audit's functions, `ekklesia_core_security_audit_client_kind`, so Doctor names it
between the new image and the migration. There is nothing else to do.

**Going back** to the earlier release means restoring the backup made before the upgrade, which the
installer's `rollback` does. Running the earlier release against the upgraded database is not supported: it
signs people in, but its audit worker stops sealing, and it stores the full values again. Once this
release starts again, it seals what waited and shortens those sign-ins too
([Rolling back](../../deploy/README.md#rolling-back)).

No API, permission, or module contract changes.

## Upgrading from 0.2.13, not from 0.2.12

**For operators:** an installation of 0.2.13 upgrades to this release with 0.2.13's own installer:
`upgrade --plan`, then `upgrade` ([Upgrading with the installer](../../deploy/README.md#upgrading-with-the-installer)).
0.2.12 still has no supported upgrade path: its installer can't verify any release (#390), as 0.2.13's
notes said, so an installation of it is replaced by a new one.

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

## Modules you have keep working until 0.3.0 (ADR 0175)

**For platform owners:** a module that runs on this release runs on every later 0.2 release too. Ekklesia can be
updated without waiting for a new version of a module. Nothing to do.

**For module authors:** your released package stays good until 0.3.0. Every change to Ekklesia is now tried with
the published Signage and Calendar as they are.

No migration, and no API, permission, or module contract changes.

## The first backup always starts when the installer says so (#394)

**For operators:** when backups are set up, the installer starts the first one as it ends. When another of
the installation's own tasks was running at that moment, the first backup could start up to 15 minutes
later. It now waits for that task, which takes a few seconds.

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

## A module can go back to the version before an update (ADR 0143 §7)

**For platform owners:** when an update of a module disappoints, **Settings → Discover → Installed** has *Go back to
last version* in the module's menu. What people entered since stays. It is there only after an update that nobody can
lose work by undoing: one without database changes, whose module says that the version before can go on with everything.
Before any other update the window says that there is no way back.

It is there until the module's next update, or the platform's. Updates made before this release leave no way back.

**For module authors:** this is what naming a version in `dataReadableBy` (manifest version 11) does.

No migration. The API gains one route for a platform owner; no permission or module contract changes.

## Module manifest version 11: a row for each permission, outside services, and going back (ADR 0128, ADR 0143)

**For module authors:** a new module declares manifest version 11. It is version 10 with four required
fields: each permission's `label` and `access`, its row and box when someone edits a role;
`externalConnections`, the outside services the module talks to; and `dataReadableBy`, the earlier
versions that can go on with its data. The module's platform range starts at this release. Modules on
versions 8 to 10 load as before. The module development guide has the steps, under "Manifest version 11".

**For platform owners:** before a module is installed or updated, the window names the outside services the
module says it connects to, and what each is for. The pages that use the other fields come in later
releases.

No migration, and no API or permission changes.

## A move can be cancelled on a release that is an early version

**For operators:** on an installation of 0.2.14, which was published as an early version, *Cancel the
move* on the setup page and `ekklesia-install move --cancel` or `--back` ended with "installing it needs
PRERELEASE=yes", and the old server stayed off. Nothing was lost. They now bring the installation back.
So does `restore --mode in-place`, without `PRERELEASE=yes` in an answers file.

No migration, and no API, permission, or module contract changes.

## The groundwork for encrypting private records (ADR 0081, Stage 2 plan task 50)

**For operators. Migration `core:0028_encryption_keys` is applied by `pnpm migrations:apply`**, as every
migration is. It adds two empty tables. **Nothing is encrypted yet, and there is nothing to do:** this is
the part that later releases build on, and no installation can turn it on in this one. Don't create an
encryption key or set `EKKLESIA_ENCRYPTION_KEY_DIR`: outside development, the command refuses.

Doctor has three new checks, for the root key, the stored keys, and the recovery kit, which pass because
there are none. When Doctor can't reach the database, it now reports encryption as not checked. The API
logs one more line when it starts: "Encryption is not activated, and nothing is encrypted".

No HTTP API, permission, or module contract changes.

## The church's time zone (ADR 0142)

**For owners:** Settings → System has a Time zone card. Choose the church's time zone once, and every
module that uses it follows, with no restart. Nothing is chosen for you: until you choose, it says "Not
set", and each module keeps using what it uses today.

**For operators:**
- **One Core migration, `0029_installation_time_zone`,** adds two columns and changes no existing value.
  Until it is applied, the Time zone card can't be loaded and modules are told nothing; everything else
  works as before.
- **New audit field:** a `settings.identity.update` record can name the field `time-zone`, never the
  place.
- **Rolling back the Core release after applying it:** the earlier release runs, seals and verifies as
  before, and leaves the time zone alone. Its `migrations:apply` refuses, and its Doctor fails the
  migration plan. Roll forward to clear both: nothing is applied again.

**For module authors:** `services.installation.timeZone()` on the server, and `installation.timeZone` in
the UI context, both optional members. Once the church's time zone is set, it wins over a `timezone`
setting of a module's own. No manifest or ABI version changes. See "The church's time zone" in the module
development guide.

## Settings → Displays is now Settings → Devices, with rooms (ADR 0138)

- **Every screen stays paired.** Nothing has to be set up again, and `/settings/displays` opens the new
  page.
- **Rooms.** Make a list of your rooms in the order you like, and put each screen in one. Removing a room
  leaves its screens paired, in no room.
- **Each screen has its own page,** where its name, its room, and what it shows change and save by
  themselves. A screen can be renamed without pairing it again.
- **Names are unique.** Two screens can't share a name any more, whatever its capital letters or spaces.
  If some already do, the one paired first keeps the name, and the page asks for a new name for the
  others. Until then they work as before.

**For operators.** Migration `core:0032_rooms_and_device_names` is applied by `pnpm migrations:apply`, as
every migration is. It adds a table for the rooms and gives each device a room and a kind. It changes no
credential. If you go back to an earlier version, screens keep working and can still be paired, but the
security audit isn't sealed until this version runs again.

**For module authors:** `devices` is now a reserved module id. No permission or module contract changes:
modules can't read rooms or devices yet.

## Each module has its own database login (ADR 0153)

Each module now signs in to the database as itself, and can read and change only its own tables. Before,
every module could reach every table the API can, Core's included. A mistake in one module, or an SQL
injection, no longer reaches another module's information. This isn't a sandbox: modules still run inside
the API, so install only modules you trust.

**For operators:**

- **With the installer, there is nothing to do.** An upgrade makes the new secret, the logins, and starts
  the API with them. Adding or removing a module does the same.
- **Without the installer,** follow [Upgrading an installation already on the roles to modules' own
  database logins](../../deploy/README.md#upgrading-an-installation-already-on-the-roles-to-modules-own-database-logins-adr-0153)
  before you start this release: one new env file, then provisioning before migrating. From now on, run
  provisioning again whenever a module is added or removed. The migration step refuses, and says so, when
  you forget.
- **Two modules whose ids begin alike** can't be used together when one continues the other after a
  hyphen, as `songs` and `songs-import` do. Nobody could say whose their tables are. Ekklesia refuses the
  second one and changes nothing. A removed module counts, because its tables stay. No two modules we
  publish are like that.
- **Room for connections:** each module may use up to five, beside 30 for everything else. PostgreSQL's
  usual limit of 100 has room for 13 modules. Doctor says when there isn't enough.
- **Going back a release:** run that release's own provisioning once before you start its API
  ([how](../../deploy/README.md#rolling-back)). The installer does it, but not 0.2.14's, when a module is
  installed: next point.
- **0.2.14's installer can stop when it goes back, or restores in place, with a module installed:** "the
  services did not become healthy". Nothing is lost. It gave the database's rights before it put the modules
  back. Run one command, then the same one again
  ([how](../../deploy/README.md#rolling-an-upgrade-back)). From this release on, the installer does it
  right by itself.
- Migration `core:0030_module_transaction_functions` adds one small table and fourteen database functions,
  and changes no row.

**For development:** with separate roles, copy the `EKKLESIA_MODULE_DATABASE_SECRET` line from
`.env.example` to `.env`, then run `pnpm database:provision`. Run it again after you add a module to
`modules/`.

**For module authors:** don't choose an id that continues another module's after a hyphen
([why](../module-development/README.md)). SQL on any table that isn't your module's fails with SQLSTATE
`42501`. Use a capability to get another module's information. Your module has at most five connections,
and a transaction holds one until it ends
([Using it well](../module-development/README.md#using-it-well)).
Nothing changes in the manifest or in the SDK.

## The old database connection for modules is gone (ADR 0153 §7)

**For operators:** a module that brings database tables but doesn't declare `database: { abi: 1 }` is
refused, by name, when the API starts and when its package is checked. No module we publish is like that:
Signage, Announcements and Calendar all declare it. If a module of your own is refused, ask its author
for a release that declares it, before you install this one.

**For module authors:** `services.database` is the Module Database ABI v1 executor, or it isn't there.
The older Drizzle database object, which a module got when it had tables and declared nothing, is removed
([Using it well](../module-development/README.md#using-it-well)).

## Back up now (ADR 0167 §13, #429)

**For platform owners:** a backup no longer has to wait for the night. **Settings → System** has **Back up
now** on its Backups card, and the Overview has **Try again** when the last backup failed or is late. The
page says that the backup waits, that it is running, and, when this server can't make one, why. The
night's backup runs as always.

**For operators:** the next run of the installer sets it up, for an installation that has a place for its
backups: two directories, `backup-requests/asked` and `told`, and one systemd path unit beside the nightly
backup's timer. The API is started once more for it. A backup that a power cut stopped is now recorded as
failed by the next tick ([Back up now](../../deploy/README.md#back-up-now)).

**For API clients:** `GET /api/v1/installation/system` has a new field, `backupNow`, and
`backups.runningSince` while a backup is under way. `POST /api/v1/installation/backup` is new.

No migration, and no permission or module contract changes.
