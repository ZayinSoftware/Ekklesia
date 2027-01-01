# Prepared release notes

Notes written with the change that needs them, for the maintainer to paste into the **notes** of the
`Release Ekklesia` run (or the Gitea draft) that first publishes that change
([releases.md](releases.md#release-notes)). An entry is removed once a release carries it. Nothing
here is a version number: which release carries a change is decided when it is released.

## Before you use it: what has not been tried yet (ADR 0102, slice S11; ADR 0123 §7)

This entry stays, shortened, until each check below is recorded on #50.

- **Setting up and restoring in the browser were done by hand once, moving only on virtual servers.** One
  person with an iPhone set up a new server in about 8 minutes, from a development build of 0.2.14,
  then switched it off and brought it back on a second server with the recovery kit. Trusting the
  installation's certificate on the iPhone was skipped. The runs on GitHub's machines also lose power, make
  a new kit, move and cancel a move, and the page paired with a server in Chromium, Firefox and WebKit.
- **No published release has been installed by hand yet.** The published 0.2.14 was, on virtual servers
  only: it was set up in the browser, brought back on a new server with its recovery kit, and moved to
  another one. Cancelling that move failed, which this release repairs (below). This release itself can
  only be tried once it is published; until then the runs use test releases of the same source.
- **A Cloudflare tunnel made by the installer has not been tried on a real Cloudflare account,** only
  against a stand-in for Cloudflare's API. A new installation can't have one in this release. Certificates
  through Cloudflare's DNS were tested for real, and worked.
- **Upgrading from one published release to the next was done only on virtual servers.** The published
  0.2.13, with Calendar and a grown database, was upgraded to the published 0.2.14, through two power
  cuts, and nothing was lost.
- **Going back was done only on virtual servers, and never yet between two published releases.** The
  published 0.2.14, with Signage and Calendar, was updated to a test build of this release and brought back
  by 0.2.14's own installer, unchanged, and nothing was lost. It needed the command by hand that *Each
  module has its own database login* gives (below).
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

## A Dashboard that couldn't open tries again by itself (#445)

**For everyone who uses the Dashboard:** a Dashboard opened while the server was starting again, for example
during a module change, stayed on "The server could not be reached. Retry" after the server was back. It now
says "Can’t reach the server. Still trying.", goes on trying, and opens by itself once the server is back.
Retry stays. A Dashboard that is already open is never opened again by itself.

No migration, and no API, permission, or module contract changes.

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

## Modules you have keep working until 0.3.0 (ADR 0175)

**For platform owners:** a module that runs on this release runs on every later 0.2 release too. Ekklesia can be
updated without waiting for a new version of a module. Nothing to do.

**For module authors:** your released package stays good until 0.3.0. Every change to Ekklesia is now tried with
the published Signage and Calendar as they are.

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
injection, no longer reaches another module's information. A module's updates to its tables run with the
same limits. This isn't a sandbox: modules still run inside the API, so install only modules you trust.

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
Your migrations run as your module too, so they reach your module's tables only, and everything they make
carries your module's prefix ([Drizzle migrations](../module-development/README.md#drizzle-migrations)).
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
