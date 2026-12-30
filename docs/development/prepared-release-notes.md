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
  cuts, and nothing was lost. Going back to the release before has only been tested between test releases.
- **Backups have not been tried on a real NAS.** The share must support SMB 3 with encryption, and the
  installer refuses one that doesn't.
- **Recovering after a break-in** has only been tested automatically.

## The sign-in library's telemetry can't be switched on

**For operators:** Better Auth, the library behind sign-in, can report how it is set up to an address
given in its environment. It sends nothing unless both a switch and an address are set there, and
Ekklesia sets neither, so this repairs no leak. Now it can't be switched on either: the server, and the
two commands that create the first owner and reset an owner's password, ignore every
`BETTER_AUTH_TELEMETRY…` variable. A test keeps it so when the library is upgraded. Nothing to do.

No migration, and no API, permission, or module contract changes.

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
