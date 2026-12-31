# 0138: Settings → Devices: screens and computers, in rooms, with roles

- Status: Accepted on the maintainer's approval of the pull request that adds it. It records the
  maintainer's decision of 2026-12-25 (20:27 UTC), made on pictures of the pages: the design as shown,
  with approved controls in the building working for up to 14 days while Ekklesia is unreachable (§9).
  - **Extended and amended by [0178](0178-one-devices-install-for-every-managed-computer.md) (2026-12-31), once it is built:** one install for
    every computer, checked like Ekklesia's own; a scan or eight characters instead of six digits (§5); a site node
    that the installer puts beside Ekklesia (§6); a computer that keeps its identity when its hardware is replaced;
    and software updates, copies and restoring, which *Not included* left out. §9 is unchanged.
- Date: 2026-12-26
- **Amends:** [0036](0036-managed-device-identity-and-pairing.md) (a device may be a computer, whose
  credential is a key pair rather than a cookie), [0061](0061-settings-hierarchy-and-module-settings-routes.md)
  and [0065](0065-display-setup-phone-forms-and-drawer-scroll-lock.md) (Settings → Displays becomes
  Settings → Devices), and [0086](0086-device-and-module-audit-coverage.md)'s registry (new device and room
  actions).
- **Records a bounded exception beside** [0043](0043-display-offline-code-fallback.md), which is
  unchanged for every display (§9).
- **Related:** [0029](0029-module-configuration-and-secrets.md), [0031](0031-direct-object-delivery.md),
  [0032](0032-native-module-realtime-transport.md), [0056](0056-device-credentials-last-while-in-use.md),
  [0078](0078-protected-content-and-emergency-access.md),
  0128 (roles as a Read/Write matrix, not on `main` yet), and
  [0139](0139-large-uploads-in-pieces.md) (large uploads). ROADMAP §5.4 and
  §7A.C, DESIGN §11. Core issues #48 and #50 (the maintainer's decisions this ADR carries out), #12,
  and #313.

## Context

ROADMAP Stage 2.6 extends the platform's device model to computers and the on-site node, and says a
new accepted ADR is required first. The maintainer's decisions on #48 and #50 already settle much of
it: one agent program per managed computer; one site node per building; settings as a target the
device confirms; commands that are never late; no "run this command" message; software only from
independently signed releases; and a node that, while cut off from Ekklesia, does only what was
already approved.

What Core has today is smaller than the name suggests. A device is an id, a name, a credential hash,
and three dates. The name cannot be changed after pairing, and nothing stops two devices sharing one.
There is no room, no device page, and no way for a module to learn a display's name, so Signage shows
"Paired screen" (#12). Everything a computer needs is absent.

Rooms and names are useful without any computer: Signage needs the names, and Calendar and Check-In
need the rooms.

## Decision

### 1. One list, one page per device

- **Settings → Displays becomes Settings → Devices.** `/settings/displays` opens it and is respelled
  in place, as `/settings/general` is. `devices` joins `displays` as a reserved name, so no module
  can take the address. No first-party module has that id.
- The page lists every device under its room. A device's page is `/settings/devices/<id>`.
- **A device is a `screen` or a `computer`.** Every existing device is a screen. Its credential,
  cookie, pairing, and permission are untouched, and nothing is paired again.
- **A browser on a managed computer is a separate screen.** The two are different principals with
  different credentials. A screen may name the computer it runs on, for the page only. The link
  grants nothing.
- **Equipment without a principal is not a device.** A projector, a switcher, or a camera belongs to
  the module that drives it (ROADMAP §3.4), which may place it in one of Core's rooms.

### 2. Rooms

- Core owns one flat, ordered list of rooms: an opaque id, a name, and a position. Room names are
  unique, compared as §3 compares device names.
- A device has one room or none. Those with none are listed last, under "No room".
- **Removing a room archives it.** Its devices move to "No room", and its id keeps resolving, so a
  module's old records still name it. An archived room is never offered for a new choice.
- A building is not modelled. A later `building` on a room is additive.

### 3. Names

- A device can be renamed, by the holder of the permission that paired it.
- **A name is unique among devices that are not revoked,** compared after Unicode NFC, trimming,
  collapsing spaces, and case folding. The comparison key is a column of its own with a unique index.
- **An installation with duplicates still migrates.** The oldest device of each set takes the key.
  The others keep their names and no key, and the page asks for a new name. No name is changed by the
  migration.
- A revoked device gives its name up.

### 4. Modules read names and rooms

- A module that declares it receives two read-only services in its runtime context:
  - **rooms:** id, name, position, and whether archived;
  - **device names:** id, name, room, and kind, only for a device that holds this module's display
    permission or one of its roles.
- Neither exposes last-seen times, credentials, addresses, or another module's devices.
- The module keeps the id and reads the name when it shows it. Signage's own roster can then go,
  which is Signage's change to make.
- Both are new manifest declarations, so they wait for the next manifest version. That version is shared
  with other planned declarations (ADR 0128 and Stage 2 task 53), which do not depend on these.

### 5. A computer's identity and pairing

- **The agent makes an Ed25519 key pair on the computer.** The private key never leaves it. Core
  stores the public key, and nothing that could be used to pose as that computer.
- **Pairing keeps ADR 0036's shape.** The agent asks for a church address, exactly as a person types
  one for a screen, and sends its public key with what it found. It shows a six-digit code and the QR
  form of #313. An administrator enters the code, sees the computer's own name and what it found,
  gives it a name and a room, and approves. The code only finds the request. It is worthless alone,
  lasts ten minutes, and is refused after use. The existing limits on waiting requests apply.
- **The agent checks Ekklesia's certificate as a browser does.** Where an installation uses its own
  certificate authority, that authority is installed on the computer first, as it is for a screen.
- **Core's origin and the device id are part of everything the agent signs,** so a signature for one
  installation is useless at another.
- **Signing in to the link.** The agent signs a single-use nonce that lasts 60 seconds, and receives
  an opaque token that lasts one hour. Core keeps the token's hash in memory only. The token is
  accepted by the device-link routes (§6) and nowhere else, and it is never a cookie.
- **Revocation is checked on every request,** as ADR 0036 requires. Revoking also closes that
  computer's open streams at once, and tells the site node to drop it.
- **Replace** pairs a new computer, then moves the old one's name, room, roles, and settings to it in
  one transaction that also revokes the old identity. The old record stays as evidence. Settings that
  name hardware are marked for review when the new computer reports different hardware. A screen can be
  replaced the same way.
- **How the agent reaches a computer** is a signed release published by its own repository.
  Settings → Devices links to it. Ekklesia never serves the program, or a script that installs it, so
  a compromised Ekklesia cannot author software for the computers (#48 decision 5).

### 6. The site node and the links

- **The site node is a role on a managed computer,** the one role Core itself declares. In most
  churches that computer is the one Ekklesia runs on. It is paired like any other, first, and connects
  straight to Core. An installation may have more than one node, and each computer records the node it
  connects through.
- **Every connection is opened outward.** Computers dial the node, and the node dials Core. Nothing on
  the church's network accepts a connection from outside the building.
- **Node to Core** uses ADR 0032's shape: one `text/event-stream` down, ordinary HTTPS requests up. A
  new stream always begins with a complete snapshot of what each device should be. The stream's five
  minute limit stays, and a reconnect is routine.
- **Computer to node** is a WebSocket over TLS, where each side pins the other's public key. Core tells
  each of them the key to expect, so there is no certificate authority to run in the building.
- **A replaced node is found again without visiting each computer.** A computer that cannot reach its
  node, or finds another key there, asks Core directly for its node's current address and key. It asks
  Core for nothing else.
- **A computer has one connection and one credential,** held by the agent. Role programs connect to the
  agent locally (#50).
- The messages are a versioned contract: JSON Schemas with shared example messages, published from this
  repository as a public package, so that the node and the agent can be written in Rust and still be
  held to them. An unknown message is refused, never guessed at.

### 7. Roles

- **A role is a job a module gives a computer,** such as Production's Video player. The module
  declares it in its manifest: an id, a label, what the computer must have (a display, sound), a
  schema for its settings, a schema for its state, and its commands, each with a schema for its input.
- An administrator adds a role on the computer's page. **Assigning a role is what lets that module
  reach that computer,** for that role only. Removing it takes that away.
- Two roles that need the same display or sound device are refused on the page, with the reason.
- A module that is switched off keeps its roles, and sends nothing. A role whose module was removed is
  shown as such and can be removed.
- **The list of remote actions stays short and typed.** A command exists only because a role declares
  it. There is no free-form command, no shell, and no file path from the Dashboard.

### 8. Desired and applied settings, and commands

- **The module owns the settings' meaning. Core owns their delivery.** For each role on each computer
  Core keeps one desired document, at most 64 KiB and valid against the role's schema, with a number
  that rises on every change. The computer reports the number it applied, or the number that failed and
  why, in at most 200 plain characters.
- The page shows **Pending** until the computer answers for the current number, then **Applied** or
  **Failed**. An older answer never marks a newer change as applied.
- The computer keeps the last settings it applied, and starts with them after a restart.
- **Settings carry no secret.** A role schema cannot declare one (ADR 0029). How a role receives a
  password, such as a projector's, is decided before the first role that needs one.
- **State is what the computer says now.** Core holds the latest in memory with its time. When the
  connection is lost, the page says Offline and when it was last seen, never the last activity as if it
  were current.
- **A command** names a device, a role, a declared command, and a deadline of one to thirty seconds. Its
  outcome is one of:

  | Outcome | Meaning |
  |---|---|
  | `done` | The role program confirmed it. |
  | `refused` | The role program answered no, with its reason. |
  | `unavailable` | It was never handed over: the computer, or that role's program, is not connected. |
  | `unconfirmed` | It was handed over and no answer came in time. It may have happened. |

- A command is never stored, never retried by the platform, and never delivered after its deadline or a
  reconnect. After `unconfirmed`, the module reads the state the computer reports.
- **Modules use a devices service** in their runtime context, declared in the manifest and shown at
  install as "Uses your computers". It lists the module's own roles and their state, sets their desired
  settings, sends commands, and tells the module when something changes. It never names another
  module's roles. A change to settings carries the request it came from, so that Core's record names the
  person (§12). Whether the *person* may press Play is the module's own permission, checked on the
  module's own route as always.
- This relies on Core's single API process, as ADR 0032 does.

### 9. While something is unreachable

Running things keep running in every case.

| Lost | Continues | Does not |
|---|---|---|
| The internet | Everything between the node and the computers | Whatever reaches Ekklesia through a tunnel |
| Ekklesia | Commands from controls in the building that were already approved, for up to 14 days | Pairing, roles, settings, revocation |
| The site node | What each computer is doing, with its last applied settings | New commands |
| One computer | Every other device | Its commands. Its settings stay Pending. |

- **The exception, and its limit.** While Ekklesia is unreachable, the node accepts commands only for
  roles that were assigned, only from controls that were approved, and only from roles declared
  `public` or `internal`. It does so for at most 14 days after it last heard from Ekklesia. Fourteen
  days covers two Sundays after a failure on any day of the week.
- **The end is fixed by Ekklesia.** Each time the node's stream begins, which is every five minutes or
  sooner while it is connected, Core sends an authorization with Core's time and an end 14 days later.
  Only a newer one, received from Core over the authenticated link, replaces it. Nothing the node, a
  computer, or a control does moves the end. The node keeps an authorization only when its own clock
  agrees with Core's to within a minute, and stops a minute early to cover the difference. Otherwise it
  accepts commands only while it is connected, and its page says that its clock is wrong.
- **Two clocks, and the first to reach the end decides,** before every command: the computer's clock,
  and a counter that nobody can set and that also counts while the computer sleeps. A clock set back
  does not help. A clock set ahead ends it early, which is the safe mistake.
- **After a restart the counter is gone, so the time must be established again.** The node saves the
  latest time it saw at least once a minute. After a restart it accepts new commands only when the
  computer's clock was set by network time since the start or comes from a hardware clock that kept its
  power, is not earlier than the saved time, and is before the end. If any of that is missing,
  unreadable, or uncertain, it refuses every new command until it has reached Ekklesia.
- **What is running is left alone** in all of these cases.
- **What it costs:** a computer, a role, or a control that was removed during an outage keeps working
  until the node hears from Ekklesia or the limit passes. The page shows such a removal as Pending.
- **It does not extend to displays.** A screen still never acts on a cached permission decision (ADR
  0043), and nothing here applies to Signage.
- Which controls exist in the building, and how they are approved, is Production's local control
  contract, a decision of its own.

### 10. Files a role needs

- A role's settings may name files in the module's own bucket. That reference is what lets a computer
  holding that role read that file. Nothing else does.
- The node asks Core for a file that a computer connected through it needs, and receives an ADR 0031 read
  URL. It keeps a copy for the building and hands it to the computers that need it. Both check every
  piece against the digests recorded at upload (0139 §5).
- **Core checks the file's protection itself, on every request,** from the level the bucket declares
  (ADR 0078 §7a). What the module says, and what the settings' schema allows, do not matter. A node or a
  computer receives a file only from a bucket declared `public` or `internal`, and never one above the
  level its role declares, so a `public` role is refused an `internal` bucket. A bucket with no declared
  level (manifest 8 or 9) is refused.
- **`sensitive` and `safeguarding` files are always refused,** by read URL or any other delivery, before
  and after protected data is activated. ADR 0078's boundary does not move.
- Settings that name a file Core would refuse are refused when the module sets them. If a module's update
  raises a bucket's level, Core stops serving its files and tells the nodes to delete their copies and
  the computers'. A node that is out of reach does so when it is back.
- **A computer plays only its own complete copy.** Until every file has arrived, the setting is Pending
  and says how much is left. A file no setting names is removed after seven days.
- These copies can always be fetched again, so they are never backed up. A replaced computer downloads
  its files again.

### 11. Enforcement without Stage 2 tasks 20 and 24

- **A computer holds no permission at all.** It is never a principal for a module's routes, realtime,
  objects, or displays, and the permission evaluator is never asked about it.
- Each device-link route decides by rows alone: a live, unrevoked device; the role assigned to it; the
  module and role the message names. Anything else is refused as not found.
- Roles declare the highest class they show, `public` or `internal`. Anything higher fails manifest
  validation, which is ADR 0078's rule for devices.
- `core.devices.manage` gates the pages, rooms, pairing, roles, and Replace. When ADR 0128 adds
  `core.devices.read`, reading needs only that.

### 12. Audit

Core records these with the change, in the same transaction: a room created, renamed, or archived; a
device renamed, moved, or replaced; a role assigned or removed; and a role's settings changed, with
the module, the role, and the number, never the contents. Pairing and revocation keep their actions
and gain the device's kind. Commands and playback are the module's own history, not security audit, so
Stage 2.6 does not wait for the module audit API (task 46).

### 13. Acceptance tests

The work that builds these sections is not complete without tests that prove them:

- **Offline limit (§9),** with the clock and the restart under the test's control. New commands are
  accepted before the end and refused after it. They are refused after a restart with a clock earlier
  than the saved time, with a hardware clock that lost its power, with a missing or damaged
  authorization, and after a sleep that passed the end. Setting the clock back does not move the end.
  Setting it past the end refuses. A copy of the node's older disk does not renew anything. Reaching
  Ekklesia does. In each case, what was running is still running.
- **Files (§10):** each bucket level against each role level, a bucket with no level, a file no setting
  names, a computer without the role, a node the computer does not use, and a bucket whose level rises
  after its files were delivered.
- **Links (§5, §6, §11):** a revoked computer, a token used on any other route, a signature made for
  another installation, and a nonce used twice.
- **Commands and settings (§8):** no delivery after the deadline or a reconnect, `unconfirmed` when the
  answer is lost, and an old answer that does not mark a newer change as applied.

## Order of building

Each is its own Core release. When the work may start is for
[0137](0137-module-work-starts-once-0-2-11-is-published.md),
[0140](0140-module-work-and-encryption-tasks-start-once-0-2-12-is-published.md) and ROADMAP §23, not
this ADR.

1. **Devices, rooms, and names** (§1 to §4, and §12 for them). No new software in the building.
2. **Large uploads** (0139).
3. **Computers** (§5 to §11): the link contract, then pairing and the site node, then roles and
   settings, then commands and files. The node, the agent, and Production follow in their own
   repositories.

## Consequences

- Signage, Calendar, and Check-In share one set of rooms and names.
- Screens in use are not touched. The migration adds columns and tables and changes no credential.
- DESIGN's and ROADMAP's passages on **Settings → Displays → Add display** describe today's page. They
  change with the page, in the pull request that builds it.
- Core gains a second kind of device credential and a second long-lived connection. Both need a
  security review before step 3 is released.
- One building's node can misreport what its computers are doing, and can send them the commands their
  roles declare. It cannot install software, reach another role's settings, or read protected data.
- A church with one server has the node and Ekklesia on the same computer. Losing it loses both, and
  the 14 days help only when Ekklesia alone is down.

## Alternatives

- **Rooms owned by Calendar.** Rejected: devices would depend on an optional module.
- **One record for a computer and its browser.** Rejected: it would join two credentials with different
  lifetimes and give the browser's cookie the computer's reach.
- **An install command shown in the Dashboard, with a token in it** (#48's sketch). Replaced by a signed
  release and the code the computer shows: the command would be a script that Ekklesia serves, and it
  sends a volunteer to a terminal.
- **A shared secret for computers.** Rejected: the node relays their traffic and would then hold what is
  needed to pose as them.
- **Client certificates to Core.** Rejected: TLS often ends at Cloudflare or another proxy, which would
  have to be trusted to say who connected.
- **MQTT, or a WebSocket from the node to Core.** Rejected: ADR 0032's reasons stand, and a stream with
  requests is enough for the traffic described here.
- **Computers connected straight to Core, with no node.** Rejected by #48: the booth would stop with
  the server's connection.
- **No new commands while Ekklesia is unreachable.** Safest, and it would stop the booth buttons on a
  Sunday when the server is down.
- **No limit on working without Ekklesia.** Rejected: a removed computer could keep its role for ever.

## Not included

Device software updates and their signing key; backups of each computer; rebuilding a computer
automatically; remote desktop; the public control API; Parent Call's transport; and Classroom's
conversion. ROADMAP §7A defers them, and nothing here prevents them.
