# 0178: One Devices install for every managed computer

- Status: Accepted on the maintainer's approval of the pull request that adds it; Proposed until then. **Its
  acceptance builds nothing.** Each phase starts only when the maintainer says so. It records the maintainer's
  decisions of 2026-12-30 and 31:
  - **22:01 UTC:** instead of installing Classroom, a church installs Devices, links it to the site node, and can
    then give that computer any job. Replacing a computer is installing Devices and choosing what to restore.
  - **22:37 UTC:** that also brings back apps by others, such as Companion or Home Assistant.
  - **22:51 UTC:** Devices can also keep Docker containers up to date that a church already runs.
  - **23:50 UTC:** Devices also runs on its own, with the same application and updater, and is never called Ekklesia
    Lite. A restore is opened by the server after a fresh passkey, and a church may ask for its recovery kit every
    time. Versions of apps by others are tested and approved centrally, and each installation keeps its own update
    policy. Existing containers can be managed. Phase one stays 0.2.25, and People and Roster don't wait.
  - **03:56 UTC on the 31st:** the final design is approved, to be written up here.
- Date: 2026-12-31
- Extends [0138](0138-devices-rooms-and-managed-computers.md), which stays the record of devices, rooms, roles,
  settings, commands and the 14 days (§9 there, unchanged word for word).
- Amends:
  - [0138](0138-devices-rooms-and-managed-computers.md) §5 (eight characters or a scan instead of six digits; how
    the agent reaches a computer; Replace keeps the computer's identity and changes its key), §6 (the site node
    beside Ekklesia is a service of its own, put there by the installer), §12 (more is recorded), and its list "Not
    included", which loses software updates, backups of a computer, restoring one, and Classroom's conversion;
  - [0036](0036-managed-device-identity-and-pairing.md), for computers only: new hardware keeps the computer's
    identity and gets a new key. An old key still never comes back, and nothing changes for a screen;
  - [0102](0102-stage-2-5a-installation-and-operational-setup.md) §11 to §13: repositories for apps on computers, a
    backup service that those computers can reach, and old nights removed without an operator, for these
    repositories only, as its §17 foresaw and as 0167 §9 does for one directory. §17's rows about an agent on the
    server that runs Ekklesia are not taken up: the installer keeps that server's backups and updates (§4 below);
  - [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md) §7: the kit's code gives one more key, which
    opens the copies of apps;
  - [0165](0165-the-sign-in-is-asked-for-again-before-critical-changes.md) §1's table (§14 below), and for restoring
    an app a passkey bound to that restore, which is stricter than 0165;
  - [0086](0086-device-and-module-audit-coverage.md)'s registry (new device actions) and
    [0128](0128-roles-as-a-read-write-permission-matrix.md) §3 (one more row, for restarting).
- Applies [0108](0108-github-native-releases-and-npm-staged-publishing.md) §18 and
  [0115](0115-release-job-credentials-promotion-record-and-verifier-pin.md) to one more repository, and changes
  nothing in them. Adds two things to the list of what [0167](0167-changes-reach-the-backup-within-seconds.md) §11
  repeats after a restore: ended enrollments of computers (§5) and *the kit every time* (§7).
  [0177](0177-a-withdrawal-outlives-the-server.md) §1 has both kinds: a device whose pairing ended, and a limit that
  a church made stricter.
- Leaves unchanged: [0043](0043-display-offline-code-fallback.md) (displays never act on a cached permission),
  [0049](0049-module-package-v1.md) and [0053](0053-standalone-module-development-packages.md) (how modules are
  packed and own their data), what Ekklesia Lite is (0036), and the maintainer's answers on Core #48.
- Related: [0080](0080-security-audit.md) (the audit), [0103](0103-backup-responsibility-boundary.md) (the storage
  stays the operator's), [0029](0029-module-configuration-and-secrets.md) and
  [0149](0149-a-module-secret-can-be-typed-in-settings.md) (modules' secrets: the keys here are none),
  [0131](0131-two-step-sign-in-and-the-8-character-minimum.md) §6 (passkeys),
  [0143](0143-modules-are-installed-from-the-dashboard.md) and
  [0152](0152-the-platform-is-updated-from-the-dashboard.md) (the installer's side does the work),
  [0139](0139-large-uploads-in-pieces.md) (files), [0162](0162-governance-protects-the-church.md) (governance),
  [0141](0141-new-first-party-modules-are-trusted-before-their-first-release.md) (how a repository of ours comes to
  be trusted), [0157](0157-a-person-asks-once-and-every-module-answers.md) (people's requests),
  [0167](0167-changes-reach-the-backup-within-seconds.md) and [0177](0177-a-withdrawal-outlives-the-server.md) (what
  outlives the server). One decision isn't on `main` yet: 0163 (who may bring in code). ROADMAP §5.6 and §7A, DESIGN
  §11.7a and §12.5.

## Context

0138 decided what a managed computer is, and left out how its software gets there, stays current and comes back
after the computer dies. Today each kind of computer is set up in its own way. Classroom has an installer and an
updater of its own, and other jobs are set up by hand. A computer that fails means a day of remembering how it was.

A church also runs apps that Ekklesia didn't make, on the same computers. They fail in the same way and are
forgotten in the same way: nobody updates them, and nobody knows whether their data was ever saved.

ROADMAP §7A deferred installing software through the agent, rebuilding a computer and converting Classroom "unless
separately approved". The maintainer approved a design for all three on 2026-12-31.

## Words used here

- **Devices:** the program a person installs on a computer, and **Settings → Devices**, where they look after it.
  0138's *agent* is its part on the computer.
- **Program:** what Devices runs there. A module's role (0138 §7) is one kind. An **app by others**, such as
  Companion or Home Assistant, is the other.
- **Site node:** 0138 §6.
- **Copy:** a saved state of one app on one computer, which can be restored.
- **Helper:** the separate service that may control Docker on a computer (§13).

## Decision

### 1. One program, part of the platform

- **Every managed computer gets the same install,** whatever it will do. What it does is chosen afterwards and can
  change. One computer can run several programs.
- **Devices is part of the platform, not a module.** Core holds every record and takes every decision. It owns
  computers, rooms, credentials, health, which program runs where and with which display and sound, updates, copies
  and recovery. A module owns what its program does, its settings and its pages, and says which settings may be
  copied to another computer.
- **Nothing is made twice.** Accounts, permissions, the audit, backups, uploads and the asking for a sign-in are the
  ones Core has. The agent and the site node carry out what Core decided. They hold their own key, the settings and
  approvals meant for them, and downloads that they can check.
- **The agent and the site node have a repository and releases of their own.** Ekklesia's release doesn't contain
  them, and they don't wait for it.
- **It runs on Debian 12 or newer.** A program that needs a newer one says so before it is chosen.

### 2. The first install is verified like Ekklesia's own

One line is run on the computer. **HTTPS alone never replaces the verification of a release.**

- **What the line fetches** is a small script from the protected `main` branch of the Devices repository, over
  verified HTTPS and following no redirect, as 0135 §2's does. It runs nothing of a release. The line carries Core's
  address and the site node's addresses as plain arguments, never a secret.
- **Before anything of a release runs,** that script verifies the newest one, item by item as 0108 §18 asks: the
  signature against Sigstore's trust root; the release authorization as the only statement that counts; the
  repository and its owner by their numeric ids; the release workflow on the protected `main`; the version, tag and
  commit; and the SHA-256 of every file used. The verifier is pinned by its digest (0115).
- **It fails closed.** A missing proof, any mismatch, a verifier that isn't the pinned one or a trust root that
  can't be read ends it before anything is made. No option skips, weakens or replaces it.
- **The same check covers every later update,** a site node on another computer, and Devices on its own (§12). On
  Ekklesia's server the installer does it (§4).
- **The trust root is the one Ekklesia's installer has:** the protected `main` on GitHub. §15 says what that leaves.
- **New work:** Ekklesia's installer runs its check in a container. A classroom computer has no Docker, so the same
  check has to run without one, and has to refuse everything that the installer's own tests refuse.
- **Ekklesia never serves the program or a script** (0138 §5). The Dashboard only shows the line, with this
  installation's address in it. That is what 0138 asked an administrator to type, and it is no credential.

### 3. Adding a computer

- **Who may:** the permission to change devices, and a fresh sign-in with a passkey or an app code (0165).
- **Five steps:** run the line; scan the code on the computer's screen, or type it; prove who one is; choose a new
  computer or one to restore; give it a name, a room and its programs. "Same as" another computer copies settings
  that their programs allow to be copied. It never copies keys, passwords, serial numbers, names of ports, or data
  of apps by others.
- **No discovery is needed.** The line says where the church is, so a computer on a separate network needs one way
  out: to the site node, on one TCP port, opened by the computer. The node reaches Core over HTTPS, and opens that
  itself. The page says which of the two fails. Where the line can't be used, ordinary DNS is asked first and the
  local network after it. Both give an address and never trust. A computer that finds nothing asks for the
  Dashboard's address, and the Dashboard shows the one network rule it needs.
- **The code has 8 characters** (40 random bits). It works once, for ten minutes and for five wrong tries. It is
  used in 0135 §4's password-authenticated key exchange between the computer and Core, so whoever passes the
  messages on learns nothing and can't try codes later. The QR code carries a long random secret and the fingerprint
  of the computer's key instead.
- **A site node is trusted only once Core names it.** It passes the messages on. Core tells the computer the node's
  key inside that exchange, and the computer accepts that key alone.
- **A computer nobody confirmed gets nothing,** and never appears in a list by itself. 0138's limits on waiting
  requests apply.
- The computer's Ed25519 key, what it signs, its sign-in to the link and the check of its revocation on every
  request stay as in 0138 §5.

### 4. The site node beside Ekklesia

- **The first one is usually on the server that runs Ekklesia.** The owner chooses *This server*. The API leaves a
  fixed request without content, as in 0143 §3. The installer's side verifies the release (§2) and installs the node
  as a Compose project of its own, with its own user, data, updates and removal.
- **Neither depends on the other's installation.** Updating, restoring or removing one leaves the other alone.
  Nothing is reinstalled.
- **On that server Devices doesn't manage the computer:** its screen, its system updates and its restarts stay the
  church's own.
- If that server is lost, the node beside it is lost too, and the computers go on with what they have (§11).
- A site node on another computer is that computer's program, as in 0138 §6. A network that is closed off can have
  one of its own.

### 5. A computer's identity, and replacing its hardware

- **A computer in Ekklesia is a place in the church,** such as the booth's. It has a permanent identity. Its name,
  room, programs, settings, presets and history belong to that. **Each piece of hardware is an enrollment under
  it,** with its own key, a start and an end. An enrollment that ended never comes back.
- **Every enrollment has a rising number.** Core, the site node and the equipment behind the node accept the highest
  only.
- **A restore shows first** which point the settings and each app come back to and whether that copy was checked,
  and lets the person choose an earlier one. It asks only about what differs in the hardware: displays, sound, USB,
  graphics, memory, disk, processor. A program that can't run there says so before anything starts. At the end the
  page names what was not restored.
- **The order:**
  1. If the old computer can be reached, it stops its programs, lets go of its equipment and confirms.
  2. **Core ends the old enrollment, and refuses its key from that moment,** whatever else can be reached.
  3. **The end is written outside the server and read back:** in 0167's copy, and in the places of 0177 §2 once they
     are there. The node confirms that it knows.
  4. Only then does the new hardware count. Until then it prepares what it can, and gets no command, no shared
     equipment and no copy. If the backup storage or the node can't be reached, the page says which one it waits
     for. Nobody can skip this. A church without a backup storage has no evidence outside. There only the node is
     asked, and the page says what that means after the server was put back (below).
- **If it can't be reached, revoking doesn't switch it off.** It goes on with what it was doing. The node refuses it
  from the moment it knows, so it gets no new command and nothing that goes through the node. What is plugged into
  it still works. While the node itself can't be reached, the page says that the old computer may still be in use,
  and the new one waits.
- **When it comes back,** it learns that it was replaced, stops, and deletes its settings and keys.
- A computer that was removed can come back for 12 months. After that its settings and copies go together.

**After Core was restored,** an older state could bring an ended enrollment back. That can be a restore of
Ekklesia's own, or a snapshot of the server's virtual machine or disk that somebody put back outside Ekklesia. The
rules are the same for both. Ended enrollments are on the list of what 0167 §11 repeats, and:

- **What shows the current number** is only evidence from outside the server that is whole up to its newest end:
  0167's copy, or 0177's places. The ends in it are repeated before any computer gets an answer.
- **A node can only show that a number is too low.** If it has seen a higher one than Core, the higher one counts,
  and the page says so. That a node knows of no end proves nothing: it may have been away, replaced or put back
  itself. A new node takes its list from Core and never from an older node. The node beside Ekklesia is lost with
  the server, and then there is none to ask.
- **Where the current number can't be shown, nobody has it.** This holds for every computer that such an end could
  concern, so for all of them if the newest part of the evidence is missing. Core and the node refuse their keys for
  commands, settings, files, copies and shared equipment. What runs on them goes on. **A church without a backup
  storage is always in this case after its server was put back.** What shows that a snapshot was put back is decided
  in 0177 §6, and a node with a higher number shows it too. Each one counts again when a person with the permission
  confirms it with the code on its own screen (§3). It keeps its identity and gets a new key and the next number. A
  replaced computer that is switched on somewhere shows a code too, and nobody confirms it.
- **What can be missing all the same** is an end that Core had begun and never saw confirmed outside before the
  server was lost. Whoever asked for it was told so. After the restore the page says from when on one can be
  missing.
- **0138 §9 is a separate thing and stays as it is:** while Ekklesia can't be reached, a node goes on with controls
  that were approved, for up to 14 days. That is never evidence for a number, and starts no enrollment. Once the
  restored Core answers, its answer counts, also when it is no.

### 6. Equipment that the old computer still reaches

**Revoking and numbering protect what goes through the site node, and nothing else.** A computer can also hold a
password for a video switcher or a projector, or simply reach one that asks for none. That works until the equipment
itself says no.

- **Where equipment can be reached through the node, the node holds its password** and the computer never gets it.
  How such a password is typed and kept is decided before the first role that needs one, as 0138 §8 says.
- **A program declares every piece of equipment that it reaches by itself,** and whether that has a password. For an
  app by others Devices can't know, so it names the app and asks the person to check.
- **The new computer gets such equipment only after one of three things,** for each piece:
  1. **the old computer is cut off:** switched off, unplugged, or its network port blocked;
  2. **the equipment has a new password.** The page recommends this for a computer that was stolen or can't be
     found;
  3. **a person with the permission confirms** that it may go ahead.
- Devices can't see any of the three by itself. It asks, and records which one, for what, who and when. Until then
  the new computer prepares everything else and leaves that equipment alone. An app by others that controls
  equipment starts on it only after the same step.

### 7. Copies and restoring

**What is copied.** Settings of the platform's own programs are in Ekklesia's database, hold no secret (0138 §8) and
are in its backup already. Apps by others get copies of their own.

- **When:** every night and before every update. Seven nights and four weeks are kept, for the church or changed for
  one computer. A checked copy that a computer needs for §5's 12 months is never thinned out.
- **How:** the app is stopped and its whole data folder is copied. An app's own backup is used beside that only
  where it was tried and says what it leaves out.
- **Where:** on the backup service and storage that Ekklesia uses (0102 §11), one repository for each app on each
  computer. The computer can add to its own and read it. It can't delete, and it can't see another one. Old nights
  are removed by a separate job with a credential no computer has, for these repositories only.
- **Checked** means read back completely against its fingerprints. Once a week the newest copy is also started in a
  closed space without a network. Where that isn't possible yet for an app, its page says only what was done. The
  words for the states are 0135 §9's. A failed copy says so, shows the last good one, and never counts as saved. If
  the storage is away, the locked copy waits on the computer, within a limit.

**Who can open one.** Each repository has a random password of its own. It is locked twice: for a separate process
on the church's server (the **key process**), and for a public key whose private half comes only from the recovery
kit's code (0135 §7, with a label of its own). The second lies beside the repository.

- **An ordinary restore needs the permission and a passkey, fresh for that restore.** What the passkey signs is made
  from the operation, this Ekklesia, the computer, the new hardware's key, the app, the exact copy, and an end after
  ten minutes. It counts once.
- **The key process** loads no module, isn't the API, and checks the passkey itself. It locks the password for that
  hardware's key before it leaves the process. The API passes on what it can't open. The computer restores only the
  copy that was named.
- **Only a passkey counts here.** An app code proves who somebody is, and not what they agreed to. Where there is no
  passkey, as on an installation without a public host name (0131 §6), a restore needs the kit.
- **The recovery kit every time** is a choice of the church. The server gives up its locks, as below, and each
  computer starts a new repository that never had one. The kit's code is typed on a page that is published like the
  setup page (0135 §4) and doesn't come from the server. It opens the one password there and locks it for the new
  hardware. Turning this on needs a passkey. Turning it off needs the kit's code **and** a person with the
  permission who says so with a fresh passkey. Keyholders aren't asked: it isn't one of the things that 0162 §2
  lists, and it takes the kit's code, as a new kit does there.
- **If the server and the node are both lost,** the kit and the backup storage bring everything back, the same two
  things that bring back Ekklesia. **The new server gets locks of its own only where the church has the ordinary
  way** (below). A kit made before this exists has its code typed once. If the kit is lost too, nobody can open
  these copies.
- **A restore never weakens the choice.**
  - *The kit every time* is a protection the church made stricter, so it is on the list that 0167 §11 repeats after
    a restore, also one of an earlier backup. The key process keeps the choice beside its key as well, and follows
    the stricter of the two.
  - Where neither shows which way the church had chosen, it counts as *the kit every time*. The server makes no
    lock, and the church turns it off as above if it wants to.
  - The kit's code that was typed to bring back the server is no answer to that question. The page never makes locks
    along the way.
- **How a server gives up its locks.** The key process has a key of its own, and all its locks are made for that one
  key. **The key is on that server alone:** never in a backup, in 0167's copy, in an export or in a report, and
  Doctor checks that. So the locks that lie in older backups open nothing on another server. With *the kit every
  time* the key is destroyed, and no new one is made until the church changes back.
- **What that guarantees, and what it doesn't.** No copy made afterwards could ever be opened with something the
  server had. **For copies from before, Ekklesia can only promise that it kept nothing that opens them.** Somebody
  who has an image of the server's disk from that time, a virtual machine's snapshot for example, and can read the
  backup storage, can open those older copies. Ekklesia can't see or delete such an image, and the page says so when
  a church makes the choice. The older copies end by the rule above, after four weeks, or after up to 12 months for
  a computer that was removed.
- **A new kit** replaces the old one's locks. Who may make one is decided where kits are (0135 §8, and 0162 §2).
  Where the church needs the kit every time and has lost it, each running computer starts a new repository for the
  new kit, and the older copies stay closed.

**What the keys cover, said plainly.**

- **One password opens every night of one app on one computer,** not only the copy that was named. It opens no other
  app and no other computer. After a restore the new computer starts a new repository with a new password, and the
  old hardware loses its access to the storage.
- **They keep out** the storage, the site node, other computers, the modules, whoever listens on the network, and
  Ekklesia's makers.
- **They don't keep out the administrator of the church's own server.** Somebody with `root` there can reach the key
  process, change the Dashboard, or watch the next restore. The kit every time takes the keys off the server, and
  doesn't take away that person's power to change it. The Dashboard never claims otherwise.
- **What has to be settled before phase 4 is released:** the key process must not believe Core's database alone
  about whose passkey may open a copy, because somebody who can write there could add their own. How it tells is
  decided then, on 0162 §3c: after somebody else changed a person's sign-in, what they can open about people rests,
  and the right to restore a copy with it. Without that, this design doesn't keep out somebody who took over the
  API.
- Somebody with administrator rights on a computer can read that computer's apps and its own copies.

### 8. Updates, maintenance and restarting

What Core #48, ROADMAP §5.6 and DESIGN §11.7a say stays: hours and days for each computer, Stable and Preview, a
hold until a date, staying on one version, history, going back, and never during a service or while in use. What is
set for the church holds for a room, and what is set for a room holds for a computer, unless something else is
chosen there. A computer that is held still shows the security fixes that wait, and holding a critical one shows a
warning.

- **A release states** which versions of Core, the node, the agent and its programs it works with, the access it
  needs, its data format, the oldest version that can safely follow it back, and whether it needs a restart. One
  without these is not accepted. Core and the node support the version before and the one after. Ekklesia goes
  first, then the node, the agent and the programs. What doesn't fit yet waits, and says for what. More access waits
  for a person's yes.
- **One room first,** which the church chooses, for at least a night. Then a tenth, then the rest. A computer that
  went back, or a program that isn't ready, stops the rest and shows why.
- **The agent has two versions side by side.** If the new one doesn't report within a few minutes, a watchdog starts
  the old one. A program that isn't ready goes back as well.
- **Going back** is offered only where the release says that the data allows it, or together with the copy from
  before the update. Settings keep their last 20 versions and go back separately. Without that choice a computer
  never takes a version older than the one it has.
- **The system:** Debian's own signed security and stable updates, in the same hours. A new kernel is started once
  on trial, and the next start takes the old one if the computer doesn't report. This is proven on real hardware
  before it is on by default.
- **"In use" is never guessed.** It comes from what the programs say, from sound that is playing, and from the
  church's quiet times. Maintenance doesn't override it. If Devices can't tell, the computer counts as in use and
  waits. After three nights the page asks. A person can go ahead after a warning that names what will stop.
- **Restarting** a program or a computer are two fixed actions with a right of their own (§14), a time limit and
  0138 §8's outcomes. There is no other command.
- **Maintenance** holds automatic work, and routine messages, for a computer or a room. What is playing goes on. It
  ends after two hours, or when the person chose. **It never changes what the page shows.**
  - Held back: an update that waits, a planned restart, and a computer or display that is off while somebody works
    on it. If that isn't back when maintenance ends, the message goes out then.
  - Never held back: a program that stopped or can't start, a disk that is nearly full, a copy that failed or is
    overdue, an update that failed, a critical security fix, and a computer or key that was refused.

### 9. What can be installed, and what the Dashboard can say

- **The Dashboard sends choices, never instructions:** the id of a program, of a version and of a computer, and
  values that fit settings the program declared. Everything is typed and has a length limit. Core, the node and the
  computer each check it, and the computer has the last word. No value becomes part of a command line, a path or an
  address. There is no command, script, download address, container image, extra right or folder to send.
- **What a program may touch** is in its signed release: its user, folders, devices, ports and system rights. Nobody
  widens it from the Dashboard.
- **On the computer,** a small part with administrator rights takes typed requests from the part that talks to the
  network, which has none. Programs run as users of their own.
- **The computer verifies every download itself** (§2). A copy that the node keeps for the building saves time and
  is no authority.
- **Apps by others have no release of our kind.** A Devices release carries a signed **list** that names every
  approved version by its exact digest, for one processor and one Debian version, with how its data is copied, how
  far back it can go, and which steps an update takes. Where the maker signs, that signature is required as well.
  What isn't on the list can't be installed.
- **New versions are tried centrally:** a scheduled job installs, copies, restores, updates and goes back, and opens
  a pull request with the results. A maintainer approves it. **That makes a version available and installs it
  nowhere.** When a church gets it follows its own choice, for the church, a room or a computer: Automatic, Ask me,
  held, staying on one version, Stable or Preview, and the hours. A version that is taken off the list is no longer
  offered. Where it is installed it stays, with a warning.
- **Their add-ons are not covered.** Companion's modules and Home Assistant's community add-ons are written by
  others again. They can do what their app can do. Each app is kept to its own folders and equipment, and its page
  says that its add-ons aren't checked. Companion keeps its switches for shell commands and for installing modules
  over the network off.

### 10. Displays, sound and other hardware

- A program claims a display, a sound device, a controller or a port. A claim is exclusive, or shared where the
  audio router allows it. Core refuses a conflict, and the computer refuses it again.
- A person gives equipment its name. It is recognized by its serial number, else by its maker and port. If two can't
  be told apart, or a port changed its name, Devices asks.
- Something that is missing says so, with a time. **Nothing moves to another output by itself.**
- **The audio router first shows the connections that exist, and owns none.** Taking over, and every change of a
  connection in use, is a review with Now and After, and goes back after 30 seconds unless it is kept. Picture and
  sound stay in step: the service preset is never replaced (ROADMAP §7A.D).

### 11. Health, and when something is down

- **Online is not the same as well.** A computer is online with a sign of life in the last 90 seconds, and otherwise
  offline since a time. Each program has a state of its own beside it. What an offline computer said before is
  removed or carries its time.
- **Warnings come up by themselves:** a disk that is nearly full, copies that are overdue, a restart that has waited
  for more than 14 days, a wrong clock, and a computer that is too hot.
- **Something else that only sends its backups here** stands apart and has neither an online state nor "Checked",
  because Devices can't see it.
- **Reports for support** are a fixed list of fields. No free log text leaves a computer before somebody looked at
  it.
- **Everything that runs goes on** if the internet, Ekklesia, the site node or another computer is down. New work
  waits for what is missing. 0138 §9 stands word for word, for approved controls only. Never offline: adding,
  replacing, restoring, new settings, restarting, updating, and opening a copy.

### 12. On its own, without Ekklesia

A church that only wants Classroom installs Devices **on its own**. It is the same application with the same
releases, checks and updater. Only the place where one changes things differs: a setup page on the computer,
protected by a code from its screen, for that one room.

- It runs Classroom only, makes no claim about other rooms, and has no accounts. Its settings can be saved as a
  file.
- Joining Ekklesia later is the ordinary way of adding a computer (§3), and its settings come along.
- **It is called Devices, never Ekklesia Lite.** Lite is something else: a module runtime for a trusted network,
  without accounts, permissions or paired devices (0036). That definition stays.
- **Today's Classroom moves over in steps.** An ordinary Classroom update brings Devices along, and nothing changes.
  When the church is ready, Devices reads the old settings, starts the new Classroom at night and compares room,
  features, playlist, look, messages, sound and display. If anything differs or isn't ready, the old one is back
  before morning. It can be brought back for 30 days, and is removed after that only if somebody agrees.
- **No support for today's standalone Classroom ends without a decision of the maintainer's.**

### 13. Docker containers and packages that are there already

An option. Everything else works without it. Devices can keep containers up to date that somebody set up on the
computer.

**Allowed on the computer, not in the Dashboard.** Controlling Docker is the same as having administrator rights.

- The helper is a separate service that is off. An administrator turns it on with one command **on that computer**.
  The Dashboard and the node have no request for it. Both sides can turn it off.
- There the administrator also allows each Compose project by itself, and sees what limits it (below). The
  permission is a file only `root` can write. It holds the project's containers, where each image comes from, and
  the rights each has. **More of any of these stops updates until it is allowed there again.** Another version in
  the project's file doesn't.
- **From the Dashboard a project can only be used as it is configured:** one container to one exact digest, going
  back, and *Automatic*, *Ask me* or *Leave alone*. No file, setting, command, log or shell. All start on *Ask me*.
- **The project's file is never written.** Devices gives the approved image the name that the file uses. If the file
  names a digest or one exact version, only its owner changes that.

**What the Dashboard learns** is a fixed list: project, container, image name, version, digest, age, state, and the
limits as fixed words. Never environment variables, labels, command lines, folder names, Compose files or logs.
Docker's complete view of a project contains its passwords, so only the helper reads it.

**An update:**

1. The registry is asked which digest the tag has, for this processor. **The approval names that digest, and only
   that is fetched and started.** If the tag moves later, that is a new question. *Automatic* does the same, and
   records the digest first. An image without a digest from a registry is left alone.
2. There is enough room, no other update runs, and the current image gets a name of its own, because a moving tag
   loses it.
3. Everything that writes to the same storage stops, in the reverse order of the project's `depends_on`. A database
   is stopped and copied together with its app.
4. The data is copied and read back. **If stopping, copying or reading back fails, nothing is updated** and the old
   version starts again.
5. It starts in order, each one well before the next. "Well" is the container's own check, else the list's, else
   "still running after two minutes", which the page calls just that.
6. If it isn't well, the old image comes back with the copied data. What the failed version wrote stays aside for
   seven days.

**The same main version is no proof that a version fits.** A version number only ever makes Devices ask more often:
a new main version, an unknown one or a missing tag always asks, on *Automatic* too. Every other update gets the
same copy, the same watch and the same way back. Devices never takes a database to a new main version.

Between projects Compose knows no order. The administrator says there what else needs a project, and one project is
updated at a time. A name server fetches its new version first and stops last. The version before is kept. Older
images that Devices fetched are removed, and images that it didn't fetch are never touched.

**What limits an update** is read from the project and shown before it is allowed, and on its page:

| What it finds | What that means | *Automatic* |
| --- | --- | --- |
| Full rights (`privileged`), added rights, control over Docker, the host's network or processes, devices | A new version gets the same power. What it changes outside its own storage doesn't come back | Only if that was accepted on the computer |
| A folder of the host | Copied if only this project uses it. System folders never are | Only if it is copied |
| An external volume, storage shared with another project, a network share | Not copied, so going back doesn't bring it back | No. With *Ask me*, a person goes on only after reading what can't come back |
| No check of its own | Devices only knows that it keeps running | If the church chooses it |
| A database, message broker, name server, password manager or tunnel | Much depends on it | Only if the church chooses it for this one |
| Built on that computer | There is nothing to fetch | Left alone |

**Ekklesia's own infrastructure is never part of this.** The helper refuses every project, container, network and
storage that Ekklesia's installer or the site node made, also when somebody tries to allow it on the computer.

**A package** such as `snapclient` goes on §9's list, with the exact file for each Debian version and sound system.
Its settings stay, and the package from before stays on the disk. **An app that runs in a container today** can stay
there and be updated, or Devices takes it over once: it copies the data, starts its own, and leaves the old
container switched off. Only then can it be restored on another computer.

### 14. Permissions, asking again, and audit

- **Permissions:** 0128's Devices row, Read and Write. Restarting is a row of its own with one box, so that it can
  be given to somebody who changes nothing.
- **Asked again** (0165): adding, replacing and restoring a computer; more access for a program; *Automatic* for a
  container; turning the kit every time on. Restoring an app needs the passkey of §7. Restarting, maintenance and
  turning something off don't ask.
- **Recorded in the security audit,** with the change and in its transaction (0138 §12): a computer added, replaced,
  restored or removed; a site node set up or removed; each of §6's three answers; every opening of a copy, also one
  that was refused; the kit's choice; a program installed, updated, taken back or removed; a policy changed; a
  container's update with its digest; the helper and its projects, as the computer reports them; restarts and
  maintenance.
- 0163, once decided, may ask more of whoever brings in a program. Which process is §7's key process, and how it
  relates to the one of 0162 §8, is decided in the pull request that builds it.

### 15. What this does not protect against

- **Our releases.** Somebody who takes over the release workflow or `main` of the Devices repository could publish a
  bad program that passes every check. One room first is there to notice it.
- **The small script of the first install** comes from the protected `main` over HTTPS. Everything after it is
  verified. This is the starting point that Ekklesia's installer has, and no better.
- **Administrator rights** on a computer or on the server (§7).
- **An app by others** can reach other equipment on its network. That is its job.
- **Containers somebody set up** come from wherever their file says. Nobody here checked them.
- **Somebody who opens the case** can take the disk. The copies stay locked. What is on the disk is readable unless
  the disk is encrypted.
- **A good start is not a good version.** Devices sees that something runs and answers, not that every button in it
  works.

## Order of the work

Each phase is a release of its own, with a security review before it. Later phases don't wait for each other, and
nothing here delays People, Roster or 0.3.0.

1. **Devices itself:** the first install, the site node, adding, programs, updates, replacing. **Target: Core
   0.2.25.** It needs passkeys (0.2.19) and 0138's first step, rooms and names.
2. **Classroom:** on its own and with Ekklesia, and the move.
3. **Production:** the video player, the audio router and the booth's controls.
4. **Apps by others:** Companion and Home Assistant first, then packages and the containers of §13. §7's copies and
   keys come with this phase.

## Acceptance tests

A phase isn't complete without tests that prove its part, on real computers where one is named.

- **First install (§2):** every kind of wrong release that the installer's tests refuse is refused without Docker as
  well, and leaves nothing behind.
- **Adding (§3):** a wrong code, a sixth try, a code used twice, a node that Core didn't name, a node that changes
  messages, and a computer on a network of its own.
- **Replacing (§5, §6),** on real computers: the old one is off, still runs, comes back later, or comes back while
  the node is away. Equipment waits until one of the three was recorded. The backup storage or the node can't be
  reached: the old key is refused at once, and the new hardware waits.
- **Restoring Core after a replacement (§5):** from a backup before it, with whole evidence; with the newest part of
  the evidence missing or damaged; with the node replaced as well, away, put back to an earlier state, or knowing a
  higher number; with the server lost between an end and its confirmation outside; and with a snapshot of the
  server's virtual machine put back, with a backup storage and without one. The old computer gets nothing in any of
  them, and without whole evidence no computer does until it was confirmed at its screen. A node's 14 days are tried
  beside each, and prove no number.
- **Copies (§7):** a passkey's answer for another app, copy, computer, hardware or operation, a second use and a
  late one are refused; a changed API gets nothing that it can open; no key of the key process is in any backup,
  copy, export or report; everything but the kit and the storage is lost, for each app on the list.
- **The church's choice through a restore (§7),** before phase 4 is released, for both ways: the server is lost;
  Core goes back on the same server, and on another one; to a backup from before the choice, and from after it; and
  the choice can't be shown. With *the kit every time* there is no lock and no key on the server after any of them,
  an old backup's locks open nothing, and only the kit's code together with a person's yes changes back. With the
  ordinary way the new server's locks work.
- **Updates (§8):** an agent that doesn't start, a program that isn't ready, a kernel that doesn't start on real
  hardware, and a failure that stops the other computers. In maintenance each message that is never held back comes.
- **Containers (§13):** nothing happens without the permission on the computer; a moved tag; a failed stop, copy and
  reading back; a project with a database; each limit in the table; no value of a secret in anything that leaves the
  helper; Ekklesia's own projects are refused.
- **On its own (§12):** the same releases and refusals as with Ekklesia, and a room that is moved over and back.
- **Something is down (§11):** each part is switched off once.

## What was tried

On 2026-12-30, with official images, made-up data and throwaway scripts. Nothing of Devices exists yet.

| What | Result |
| --- | --- |
| Home Assistant 2026.12.4: its own locked backup on a new installation | Sign-in, areas, an automation and a stored password came back. A wrong key was refused |
| A value changed shortly before that backup | Missing in it. The copy of the whole folder, with the app stopped, had it |
| A backup of 2026.12.4 on 2026.11.3 | Refused, and the app stopped |
| Update, then the old version with its old data | Worked. On the new data it started in this small test, which the [maker's documentation](https://www.home-assistant.io/common-tasks/container) advises against |
| Everything deleted but the storage and a test kit (restic, append-only) | The copy opened with the kit's code, and the app ran without a network. A wrong code was refused, the password wasn't in the storage, and the computer couldn't delete its copy |
| A container's update that breaks, under the same tag | Noticed. The old version was back with its data in 5 to 12 s |
| The tag moved after the approval | The approved digest was installed |
| No room for the copy | No update. The old version ran again |
| 1.0.1 to 1.1 of a made-up app that stores its data in a new way | Updated. 1.0 refused to start with that data, so the same main version proves nothing |
| Order in a project with a database | The database was there at each of the app's 4 stops. Without it the app didn't start |
| Limits and secrets | Privileged, the host's network, control over Docker, an external volume, a host folder, a database and a missing check were found. No password was in the result, although Docker's complete view has them |
| A project's file changed after it was allowed | More rights or another image source: refused. Another version: accepted |

**Not tried:** Companion, `snapclient`, Home Assistant on a machine of its own, radio sticks, add-ons, large
histories, real container projects, a passkey bound to a restore, the first install's check without Docker, adding
and replacing a computer, Classroom's move, and everything in §10.

## Privacy (PRINCIPLES §17B)

- **Which information:** names of rooms and computers, and what an app by others holds. That can be people's
  information, such as who is at home, and Devices can't know it.
- **Why:** so that a dead computer doesn't take a church's work with it.
- **Who can then open it:** whoever may restore, with a passkey or the kit, onto a computer of the church. And
  whoever administers the server (§7).
- **Where the entry is made:** every opening of a copy is in the security audit, with who, which and where to.
- **When it ends:** after four weeks by itself, and at the latest 12 months after the computer was removed. The
  storage's own snapshots can keep it longer. **What a person asks for under 0157 doesn't reach an app by others or
  its copies,** because Ekklesia doesn't know what is in them. The church does that in the app, and the older copies
  end by the same rule.

## Consequences

- Setting up a computer, giving it another job and replacing it become the same few steps.
- The project maintains one updater for classrooms instead of two, once the move is done, and a list of apps by
  others that has to be tried again with every version.
- Core gets a separate key process, the backup service gets an entrance for the building's computers, and the kit's
  code gets one more use. Each needs a security review.
- A church that loses its kit and its server loses these copies, as it loses Ekklesia's.
- A computer can't be replaced while the backup storage or the site node is away. After a restore without whole
  evidence, somebody has to go to each computer once.
- ROADMAP §5.6, §7A and §19, and DESIGN §11.7a and §12.5, change with this record.

## Alternatives considered

- **Ekklesia Lite as the small server for Classroom.** Not chosen: Lite doesn't exist yet, has no paired computers
  by definition, and one room doesn't need a server.
- **Two Classrooms,** one with Ekklesia and one without. Not chosen: every fix twice, and two updaters.
- **Classroom only with Ekklesia.** Not chosen: a church that wants one screen would need a server.
- **Opening copies with the kit every time, for everybody.** Safer against a server that was taken over, and slower
  on a Sunday. It is a choice of the church.
- **The Dashboard opens the copies.** Not chosen: whoever controls the API could then read every app's data.
- **An app code for a restore.** Not chosen: it can't name what was agreed to.
- **Every church tries new versions of apps by others itself.** Not chosen: the same failure in many churches.
- **Trusting the maker's newest version,** or a container's main version. Not chosen: both were wrong in a simple
  test.
- **Allowing containers from the Dashboard,** after asking again. Not chosen: a stolen sign-in would become
  administrator rights on a computer.
- **Changing the Compose file from the Dashboard.** Not chosen: it would be a way to run anything.
- **Refusing privileged containers.** Not chosen: common home-automation setups run that way. The limit is shown and
  accepted on the computer instead.
- **A signed installer to download, without a line.** Left for later. The check is the same.

## Not decided here

How a password for equipment is typed and kept (0138 §8); restoring other people's containers on another computer;
the public control API; remote desktop; Parent Call's transport; other systems than Debian.

## Sources

Read on 2026-12-30: Home Assistant on [backups](https://www.home-assistant.io/common-tasks/general/backups/) and
[its container](https://www.home-assistant.io/common-tasks/container); Companion on [its
backups](https://companion.free/user-guide/v5.0/config/settings), [import and
export](https://companion.free/user-guide/v5.0/config/import-export),
[modules](https://companion.free/user-guide/v4.3/config/modules) and [version
5](https://companion.free/whats-new/v5-0-0); Snapcast's [releases](https://github.com/snapcast/snapcast/releases),
which show checksums, and no signatures that we could find.
