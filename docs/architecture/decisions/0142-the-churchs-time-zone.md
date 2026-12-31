# 0142: The church's time zone is set once in Settings, and every module reads it

- Status: Accepted on the maintainer's approval of the pull request that adds it; Proposed until then. It
  records the maintainer's decision of 2026-12-26, 22:51 UTC: the church's time zone is set once in
  Settings, for every module, rather than in each module.
- Date: 2026-12-26
- **Amends [0130](0130-settings-system-reads-the-installation-report.md)** (Settings → System is
  read-only: it now also holds this one setting), **[0102](0102-stage-2-5a-installation-and-operational-setup.md)
  §9** (the installation's own settings are its name, its logo and the sidebar's choice), and
  **[0022](0022-module-ui-authoring-and-host-contract.md)** (nothing about the installation is in the module UI context).
- **Related:** [0029](0029-module-configuration-and-secrets.md) (module configuration is fixed until a restart),
  [0043](0043-display-offline-code-fallback.md) (a running display checks what it shows),
  [0050](0050-module-database-abi-v1.md) (the ABI's error for a failed query),
  [0080](0080-security-audit.md) (the audit record), [0096](0096-relationship-grants-in-the-module-transaction.md) (the
  other optional member of a module's services); DESIGN.md §2.9 and §9.5; Core issue #338.

## Context

Ekklesia keeps no time zone. A module that shows or reasons about a time of day must know which one the
church means: Calendar for every event, Announcements for "show until Sunday", and Signage for when a
slot plays. Signage has a `timezone` setting of its own, and Calendar and Announcements would each add
another. A church could then set them differently, and an event and its announcement for the same
evening would disagree.

A server doesn't know the answer by itself. Its own clock is usually set to UTC, and the person setting
it up, or looking at a page, may be somewhere other than the church.

## Decision

### 1. One time zone for the installation, unset until the owner chooses it

- **It is the name of a place** in the IANA time zone database, such as `America/Denver`: a region and a
  place, at most 64 characters, that the server's own data can calculate with. An offset, `UTC` and the
  `Etc/…` names are refused. They are wrong for part of the year wherever clocks change, so they would
  look right when chosen and move every time by an hour months later. JavaScript and PostgreSQL also read
  an offset such as `+05:00` in opposite directions, so a module that converts in SQL would be ten hours
  away from its own UI.
- **It is kept as it was chosen.** Some places have two names (`Asia/Kolkata`, `Asia/Calcutta`), and
  browsers differ in which they give. Both work, so Core doesn't turn one into the other.
- **Nothing is guessed.** It is `null` until the owner chooses, in Core and for every module. Settings
  suggests the time zone of the device the owner is using, and says that is what it is.
- **It is stored with the installation's identity** (`ekklesia_core_installation_identity`, Core
  migration `0029_installation_time_zone`), with a revision of its own, as the name, the logo and the
  sidebar's choice have. The migration only adds two columns. A stored name this server can't calculate
  with, as after moving to a server with older data, is read as `null` rather than handed to a module.

### 2. What the server offers

- **`GET /api/v1/installation/time-zone`** answers `{timeZone}` to anyone, `no-store`. It is public
  because a display's page and, later, a public page need it, and it says no more than a church's
  published service times do.
- **`GET` and `PUT /api/v1/installation/settings/time-zone`** answer `{revision, timeZone}` and are the
  platform owner's alone, through the owner gate, the cross-site refusal and the trusted `Origin` that
  the other installation settings use. A stale revision is `409 INSTALLATION_CHANGED`, and a name §1
  refuses is `400 INSTALLATION_TIME_ZONE_INVALID`.
- **Each change is audited** as `settings.identity.update` with the field `time-zone` and whether it was
  set or cleared, never the place.
- **It is in neither the presentation nor a display's descriptor.** A page keeps the script it was
  opened with, a display's for months, and both of those answers are read by scripts that refuse one with
  a field they don't know. Adding to them would stop every screen already running when the server is
  upgraded.

### 3. What a module's server reads

`context.services.installation.timeZone()`, in `start`, `stop` and every handler, answers the name or
`null` (`ModuleInstallation`, `@ekklesia/contracts`).

- **It is read from the database on each call,** outside any transaction of the module's, so a change is
  seen at once and needs no restart. A module asks each time and doesn't keep the answer. That is why it
  isn't module configuration, which stays fixed until a restart (ADR 0029).
- **Nothing tells a module that it changed.** What a module calculates from it, it calculates when asked.
- **A failed read** rejects as the module's own failed query does, `MODULE_DATABASE_QUERY_FAILED`, and
  carries nothing of Core's.
- **It is optional in the contract,** so a module detects it: an earlier Core has none. Modules on the
  Database ABI and legacy modules both receive it.

### 4. What a module's UI reads

`context.installation?.timeZone` (`ModuleUiInstallation`, `@ekklesia/module-ui-sdk`) is the same value,
as it was when the UI was mounted.

- **`null` and absent are different.** `null` is a time zone nobody has set. `installation` is absent
  when the host is an earlier one or couldn't read it just now.
- **The Dashboard** reads it once with the navigation, and gives the new one to a module opened after a
  change on Settings → System.
- **A running display** reads it with its regular check (ADR 0043), so a change reaches every screen
  within about five minutes, and the module's display is mounted again once. A read that fails changes
  nothing on a screen that is already showing something.

### 5. Modules that have a setting of their own

**Once the church's time zone is set, it wins.** A module's own `timezone` setting is what it uses while
the church's is `null` or the running Core doesn't provide it, and nothing else. A module that has one
removes it in a later version of its own, once the Core release it requires provides this. That covers
Signage today, and Calendar and Announcements if they are released first.

Core doesn't copy a module's setting into its own. Two modules can disagree, and the owner choosing once
is quicker than explaining which was taken.

### 6. Where it is set

**Settings → System** has a Time zone card, the one thing on that page that can be changed. It shows what
the time there is called and the place ("Mountain Time", "Denver"), or "Not set". Its button opens a
search over every place, with this device's first, marked as that, and what a clock in each one shows,
which is how a person checks the choice. The choice saves at once with Undo, as other installation
settings do (ADR 0129). The IANA name is never shown.

It isn't on Branding, which is how the church looks (ADR 0134). A page of its own would hold one setting,
which ADR 0129 removed a page for.

When the guided browser setup is built, it can ask for the time zone there, through the same route.

## Consequences

- An event, an announcement and a screen that name the same evening agree.
- An installation upgraded to the release that has this shows "Not set" on Settings → System, and every
  module goes on as it did until the owner chooses.
- **Changing it moves times that a module works out from it.** What that means for something already
  planned is each module's to decide and to say: Calendar keeps the date and time a person typed, so an
  event at 6:00 PM stays at 6:00 PM.
- A module can't offer a button that opens this setting: a module's UI reaches its own pages only
  (ADR 0063). It says in words where the setting is.
- PostgreSQL, the server's runtime and a browser each carry their own copy of the time zone data. A rule
  a government changed weeks ago can be in one and not yet in another. Module authors are told to
  calculate in one place and show the result, rather than calculate the same time twice.
- One church is one time zone. A church with campuses in two needs a time zone for each campus, which
  belongs to whatever first brings campuses to Core, and would use this one as its default.

## Alternatives considered

- **A setting in each module.** No Core change, but the settings can disagree, and a church answers the
  same question three times.
- **Calendar and Announcements read Signage's.** Rejected: each must work without Signage.
- **Module configuration that Core fills in.** Rejected: it is fixed until a restart, so changing the
  time zone would restart the server for everyone.
- **An event when it changes.** Rejected for now: no module needs one while it asks each time, and an
  event can be missed.
- **Take the time zone from the server, the owner's browser, or Signage's setting.** Rejected: each is
  often right and sometimes wrong, and a wrong one that nobody chose is found only when people arrive at
  the wrong time.
- **Allow an offset or UTC.** Rejected (§1).
