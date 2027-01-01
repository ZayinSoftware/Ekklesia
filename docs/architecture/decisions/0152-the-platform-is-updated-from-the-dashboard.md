# 0152: The platform is updated from the Dashboard, by the installation's own installer

- Status: Accepted on the maintainer's approval of the pull request that adds it. It records the
  maintainer's decisions of 2026-12-28:
  - **00:27 UTC:** the platform's own update is designed now, for release 0.2.15;
  - **00:49 UTC:** its design and direction are approved from its pictures, with **Now** and
    **Tonight**, a release of 0.2.15 and four pull requests, and with nine groups of requirements,
    which this ADR answers. Building starts only after this ADR is accepted;
  - **01:39 UTC:** a database user for each module comes first, in the same release (§16);
  - **02:06 UTC:** the revised design is approved, with four choices as recommended: people who are
    working get two minutes' notice (§10); a night on which the update couldn't run isn't repeated by
    itself (§11); 0147's unsaved work stays with 0.2.16 (§10); and an update doesn't ask for the
    password again (§2).
- Amended by [0165](0165-the-sign-in-is-asked-for-again-before-critical-changes.md) (2026-12-29), once it
  is built: an update asks for the sign-in again (§2).
- Amended by [0161](0161-when-the-dashboard-may-have-a-public-address.md) (2026-12-29), once it is built: after an
  update or an undo, a public address opens only once what runs then has passed its checks, and never if the owner
  had closed it (§5). The waiting page answers there only if it was open (§9).
- Amended by [0167](0167-changes-reach-the-backup-within-seconds.md) §12 (2026-12-30), once it is built: an update
  is marked in the copy of changes, the service that copies them isn't there during a trial (§5, §6), and the
  room an update needs counts what waits for the copy (§7).
- Amended by [0176](0176-an-update-brings-the-modules-along.md) (2026-12-30), once it is built: a module that the
  new version doesn't accept no longer stands in the way of it, and an update can bring the modules along (§3,
  §14); and after one that failed over a module, the next goes without that version, and doesn't wait an hour
  (§2, §8).
- Date: 2026-12-28
- Amends (each keeps its text and has a cross-reference to this ADR):
  - [0102](0102-stage-2-5a-installation-and-operational-setup.md) §5: who confirms an upgrade, which
    installer is in charge while it runs, when it can still be undone, and with what (§1, §3, §5 to §8
    below); §3: what the installation record and its report keep about updates (§13); §11: a running
    update also makes a local copy, beside the restore point and never instead of it (§7); §14: nothing
    is anchored during a trial (§6);
  - [0143](0143-modules-are-installed-from-the-dashboard.md) §1, "comes later"; §3 and §5, whose
    requests, lock, journal and door now also serve the platform's update; §6, whose rule for what waits
    behind the closed door now also binds the audit worker and the installer's own steps (§6);
  - [0127](0127-installed-modules-and-their-updates-are-one-page.md) §3: how a platform update is applied,
    which it left open;
  - [0130](0130-settings-system-reads-the-installation-report.md) §1 and §3: System is no longer
    read-only, and shows a release, its state and the history (§3, §13);
  - [0108](0108-github-native-releases-and-npm-staged-publishing.md) §18 and §19: the release manifest
    states three more facts (§14);
  - [0043](0043-display-offline-code-fallback.md), *Network first, always*: a proxy's `502`, `503` or
    `504` counts as "the platform can't be reached" (§12);
  - [0080](0080-security-audit.md) §6 and [0084](0084-database-roles-migration-authority-and-module-trust.md)
    §5: the audit worker waits for the door before it seals or signs (§6);
  - [0009](0009-transactional-module-migrations.md) and
    [0044](0044-self-hosted-reference-deployment.md), *Migrations stay explicit*, and 0084 §7: the owner's
    approval of an offer is the operator's approval of exactly its migrations, for Core's as well (§3).
- Leaves unchanged:
  - the API's boundary: no root, no Docker, no migration, no writable access to anything the installer
    trusts (0048, 0084, 0102);
  - how a release is made, authorized and verified (0108), and the pinned verifier
    ([0115](0115-release-job-credentials-promotion-record-and-verifier-pin.md));
  - the off-host restore point before every upgrade: no verified restore point, no update (0102 §5);
  - restore, moving, claims and the recovery kit
    ([0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md),
    [0136](0136-one-installation-in-charge-move-cancel-and-return.md)); an update changes no claim;
  - the terminal's `upgrade`, `rollback` and `restore` (§15);
  - that nothing updates by itself.
- Related: 0142 (the church's time zone, which comes with its own pull request),
  [0147](0147-keeping-your-place-and-your-work.md) (unsaved work),
  [0104](0104-installer-networking-proxy-paths-and-exposure.md),
  [0109](0109-api-managed-cloudflare-tunnel.md) and
  [0112](0112-certificate-management-managed-proxy-and-dns-01.md) (the ways an installation is reached),
  [0046](0046-installation-owned-branding.md) (branding),
  [0106](0106-dependencies-decide-order-not-a-pull-request-limit.md) (order of work). *Product documents*
  below lists what changes in ROADMAP, DESIGN and PRINCIPLES.

## Context

An installation is updated at the server's terminal today: `ekklesia-install upgrade`, a typed
confirmation, and, if it fails after the database has changed, an attended rollback that asks for the
recovery codes. A church's owner can install and update modules in the Dashboard (0143), but not the
platform those modules need.

Most of what is needed exists. The installer verifies a release, builds its image beside the running one,
checks the installed modules with it, takes a restore point with everything stopped, and applies the
update from a journal that survives a restart (0102 §5). The module installer added a safe way to be asked
from the Dashboard, a door that stays closed until a change is decided, and an undo that needs nobody
(0143). What is missing:

- **Undoing a failed platform update needs a person and the recovery kit.** A church's owner can't do that
  at 3 AM, and shouldn't have to for an ordinary failure.
- **The audit worker doesn't know the door.** A module change never stops it. A platform update replaces it.
- **The new release's installer takes over before the update is decided.** A defect in it could then stop
  the undo from working.
- **Nothing answers while the API is away.** The Dashboard can say "Back in a moment" for ten seconds. An
  update takes minutes, and the page has to survive a reload.

## Decision

### 1. One way to update, with two ways to ask for it

- **The host's installer prepares, runs, checks and undoes the update.** The Dashboard and the terminal
  start the same steps, with the same lock, journal, checks and undo. There is no second update system.
- **It extends 0143's parts instead of adding its own:**

| Part | What the platform's update uses |
| --- | --- |
| Request directory, systemd units, daily look | 0143's own, with four more fixed verbs (§2) |
| Offer, and approval by its digest | 0143 §4, for the platform |
| Lock | The installation's one lock, which every command already takes |
| Journal | 0102 §5's upgrade journal, extended |
| Migrations | Core's one runner, from the new release's image, for exactly the approved plan |
| Closed door, `whenOpen`, held calls | 0143 §5 and §6, now for the audit worker as well |
| Release verification | 0108 §18, by the installed release's pinned verifier |
| Restore point | 0102 §11's quiesced backup run |

- **The installed release's installer stays in charge until the decision.** It runs the new release's
  installer for the steps that belong to the new release, as a child with a time limit, and it alone
  decides or undoes. A new installer that hangs, fails or answers nonsense is a failed step, not a new
  master. After the decision the new release's installer finishes, and is the installation's from then on.
- **So the version that is installed runs the update.** The first update with the button is the one *from*
  0.2.15. Getting to 0.2.15 is done at the terminal, and 0.2.15's installer still finishes an update that
  0.2.14's began.

### 2. What the Dashboard may ask, and what that costs

A request is still an empty file whose name is the whole request. Four verbs are added:

| Request | Carries |
| --- | --- |
| Look again, and prepare what is found | Nothing |
| Update now | The offer's digest, and whether others get a notice first (one of two fixed words) |
| Update at a time | The offer's digest, and one exact moment |
| Cancel the planned update | The planned update's own id |

- A name that doesn't match its pattern exactly is removed and never acted on. A moment must be within
  the next 48 hours.
- The API can't name a version, a release, a file, a command or an option, and it can't skip a check.
- Only the platform owner may ask. The API audits who asked for what, and later what became of it.

**What it costs, plainly.** Until now, only someone with root on the server could change the platform.
From now on, whoever controls the API, or an owner's session, can also:

- make the installation move to a **newer, genuine** release that the installer has verified and prepared,
  at a time of their choosing;
- plan or cancel an update, and so cause a restart and some minutes away;
- cause at most one such absence for each preparation: a failed update withdraws its offer, and the next
  one is made at most once an hour.

They can't choose code of their own, an older version, a release nobody published, or a way around the
restore point. They can't read or change the journal, the copy, the backups or the kit. A release that the
release process was tricked into publishing is outside this ADR: 0108's approvals are the protection
there, and nothing updates without the owner's click.

**The owner isn't asked for the password again,** as for modules (0143). It wouldn't stop someone who
controls the API, since the API is what checks it. Two-step sign-in
([0131](0131-two-step-sign-in-and-the-8-character-minimum.md)) is the better protection for an
unattended computer, and its confirmation step applies here once it exists.

### 3. Available, Getting ready, Ready, Scheduled, Blocked

Once a day, and when asked, the installer looks for the newest release this installation can go to. Each
word has one meaning, in the interface and in the code:

| State | Means |
| --- | --- |
| **Available** | A newer release exists. Nothing more is promised. |
| **Getting ready** | It is being verified, built and checked, beside the running version. |
| **Ready** | It is verified and built, and every check below passed for this installation as it is now. |
| **Scheduled** | The owner approved exactly this prepared update for a stated time. |
| **Blocked** | Something has to be done first, and the page says what. |

**Preparing changes nothing that runs.** It works at low priority, doesn't hold the installation's lock
while it builds, and gives way to a backup and a module change. It:

1. verifies the release's authorization with the installed release's verifier (0108 §18);
2. builds its image, and gets every other image it names, by digest;
3. checks every installed module with the new image, without starting it;
4. plans the migrations, read-only;
5. checks that the release can be reached from this version (§14), that there is room for the image, the
   restore point and the copy (§7), that the backup place answers and the last backup is good, and that
   Doctor finds nothing wrong that an update would make worse.

**The result is an offer,** and its digest covers everything the owner relies on: the installed release
and the new one with their manifests, every image, each installed module with its version and package, the
exact migrations, and what can't be taken back (§14). **Approving the offer approves exactly that,** the
migrations included.

**A release that a module stands in the way of is available, and never ready.** The page names the module
and leads to its update in Discover, with 0143's own review and approval. When that module is updated, the
installer prepares again. When no suitable version exists yet, it says that the update waits for one.

**Other reasons to be blocked:** not enough room; no backup place, or no good backup; a restore, a move or
a replacement of keys that isn't finished; a server that isn't in charge (0136); a problem Doctor names; a
version that has to be reached through another one first; or a step this release needs a person at the
server for. Each is one sentence, and where the Dashboard can solve it, a link.

### 4. What an update can change, and how each thing goes back

Nothing may change before the decision that this table can't take back.

| What | During the trial | How it goes back |
| --- | --- | --- |
| **PostgreSQL:** data, schemas, roles, passwords, grants, settings, migration history | Changed by provisioning, the migrations and the modules' starts | The whole volume, from the local copy (§7) |
| **Images** of the platform | The new ones run; the old ones stay, held by id | The old ones are started |
| **PostgreSQL's own image** | A newer minor version of the same major | The volume's copy, opened by the old image |
| **Object storage's image** | Changed only when the release states that the old one opens what the new one wrote (§14) | The old image is started |
| **Configuration, secrets and the installation's records** | Rewritten for the new release | An exact copy, made and compared before, and then checked by the installed release's own install run |
| **Module storage** | Not changed. It is mounted read-only, and its digest is the same after | Nothing to do |
| **Objects** (pictures and files) | Nothing is replaced or deleted. Core holds the modules' calls (0143 §6), and a release may not do it in its own steps. An empty new bucket may stay | Nothing to do |
| **Audit history** | Written with the database, neither sealed nor signed | With the volume |
| **Off-host anchors and backups** | Nothing is sent between the restore point and the decision | Nothing to do |
| **systemd units and firewall rules** | Not changed. The new release's are checked, not installed | Nothing to do |
| **The proxy** | Not touched. The new one is tried beside it, on a network without a way out | Nothing to do |
| **Cloudflare, certificates, DNS, mail, claims, the recovery kit** | Not touched | Nothing to do |

- **The last four change after the decision,** each as a step that can be repeated until it is done and
  that tells System when it isn't. So a release has to work behind the proxy files of every version it can
  be reached from (§14). If the new proxy doesn't answer, the previous image and files are put back.
- **A release that needs more than this** (a new major version of PostgreSQL, a storage format the old
  server can't read, a file to delete before it can run) can't be installed from the Dashboard. Its
  manifest says so, the page says what to do, and the terminal's attended way remains.
- **An erasure is never brought back** by going back: nobody could ask for one while everything was
  stopped.

### 5. The order, and the one decision

Everything in step 1 happens days or hours before; steps 2 to 9 hold the installation's lock.

1. **Prepare and verify** (§3). Give notice (§10).
2. **Stop every writer, and seal the old version's history.** Check the approved offer again (§11). End
   the API's open requests, stop it and put the waiting page up (§9). The **old** audit worker then seals
   and signs what is there for the last time, as today, and stops after its checkpoint. That checkpoint is
   sent off the host, read back and compared. See that no one-shot service runs. Only then is the door
   closed for the trial (§6), and that is on the disk before step 3 begins.
3. **Make and check both ways back:** the off-host restore point, exactly as today, and then, with
   PostgreSQL stopped, the local copy of its volume and of the configuration (§7). One line in the
   journal, synced to the disk, says that the copy is good. Until that line, nothing of step 4 may start.
4. **Apply the update:** configuration, images, provisioning, the approved migrations. The plan is made
   once more right before; if it isn't the approved one, the update is undone.
5. **Start the new version behind the closed door** (§6): PostgreSQL, storage, the audit worker, the API
   and every module.
6. **Check it:** every service is healthy, every module started, the audit chain verifies, Doctor finds
   nothing that it didn't find before, a session from before the update is still valid, and the new proxy
   answers for the church's own address.
7. **Decide.** One line in the journal, synced to the disk, says that the update stays. Before that line,
   everything goes back (§8). After it, nothing does, whether or not anyone has used the new version yet.
8. **Open the door:** the local copy is removed, the door opens, held work begins, and the waiting page
   goes.
9. **Finish:** the proxy, units, firewall and outside services (§4), the anchors, the history and the
   result. The previous image is kept until the next update.

**The copy is gone before anyone can write.** Removing it comes between the decision and the open door, so
there is never a moment in which people work and an older database could be put over what they entered.

**When the Dashboard is away.** From step 2 to step 8. The waiting page answers all that time (§9). What
screens do is in §12.

### 6. Behind the closed door

0143 §6 holds here unchanged: what a module may do as it starts, what Core holds, and `whenOpen`. A
platform update adds what a module change never touches:

| Part | While the door is closed |
| --- | --- |
| **The API** | Starts every module, listens to nobody, delivers no account event, sends no mail, runs no clean-up |
| **The new audit worker** | Checks its key, its role and the chain, says that it is ready, then waits. It seals, signs and writes no checkpoint. It learns the same door file as the API |
| **The new release's install steps** | Run only what §4 lets a trial change. A step that reaches outside the server says so in the release, and the trial skips it |
| **The network** | The new containers join only the installation's internal networks. No connector, proxy or mail relay is among them |
| **Backups, anchors, certificates, clean-up timers** | Find the installation's lock taken, and wait or leave |

- **The old version's last seal comes before the door, never through it.** The old audit worker finishes in
  step 2, while the door isn't closed for the trial yet and nothing of the new version runs. If the server
  restarts just then, no trial has begun: the installer ends the update and starts the old version, its
  audit worker goes on from where it was, and one more checkpoint is an ordinary one, because the history
  it seals is still the only one. If the last checkpoint can't be sent, or reads back differently, the update stops there.
  From the closed door until it opens, no worker of either version seals, and no checkpoint is sent.
- **A start by itself changes nothing.** Docker starts containers again after a restart of the server. An
  API or audit worker that starts that way finds the door closed. PostgreSQL is **removed**, not only
  stopped, while its volume is being copied or put back, so Docker can't start it on half a volume.
- **What a module does through a connection of its own** stays its own to hold back, as 0143 says. The
  integration test in each module's repository proves it, and an update with that module goes through the
  same trial.

### 7. The local copy: what it is for, and what it is not

**The off-host restore point stays what protects the church's data.** It is taken for every update,
checked, and kept as today. It survives the server. The local copy survives nothing but this update. It
exists so that an ordinary failed update can be undone by the server itself, without the recovery kit.

- **What is copied:** the whole PostgreSQL volume, with PostgreSQL shut down cleanly, and the
  installation's configuration and records. A copy of one database inside PostgreSQL would be faster, but
  it leaves out roles, passwords, memberships and settings, which provisioning changes.
- **How:** into a new volume of its own, by the installer's existing copy-and-compare: a container without
  a network that can write only the copy. Every file, owner and mode is compared with the original, and
  everything is synced to the disk, before the journal says that the copy is good.
- **The copy is never worked on.** It is read to put things back, and stays until that is complete and
  compared. So putting back can start again from the beginning, however often it is cut off.
- **Protected like the original.** It is on the same disk, under the same storage encryption, owned by
  root. The API, the modules and the waiting page never get it. It lives for minutes; it is removed at
  the decision or once everything is put back, and Doctor reports one that is left over.
- **Room for it** is checked while preparing and again before anything stops: the volume's size, the new
  release's largest expected growth, and a reserve.

**Tried before writing this,** on PostgreSQL 18.4 with 250,000 rows, on a disk that forgets at the cut
whatever wasn't synced, keeping none, half or most of the rest at random:

| What was run | Power cuts | Result |
| --- | --- | --- |
| An update that is undone | 100, at every stage | Each time the exact database from before, file by file |
| An update that is kept | 100, at every stage | Before the decision, the old database. After it, the new one, with what was entered since |
| The same without syncing and comparing | 40 | 38 damaged databases. The test does see the difference |

### 8. When it fails, or is cut off

**Before the decision,** any failure, any exceeded time limit, and any restart of the server ends with the
old version, without a person and without a key. **How it gets there depends on one line in the journal,**
the one that says that the copy is good (§5, step 3):

| The journal says | Which database counts | What the installer does |
| --- | --- | --- |
| Stopping, backing up or copying: **no good copy yet** | The original volume. Nothing has changed it | Never puts anything back. It removes only the unfinished copy that this journal names, checks that the configuration is the old one, and starts the old version |
| **The copy is good,** and later, until the decision | The copy | Stops what the trial started, puts the volume and the configuration back from the copy, and compares them |
| Putting back has begun | The copy | Begins putting back again, from the start |

In each case the installed release's own install run then checks everything, starts the old version and opens
the door. An unfinished copy is never read, whatever is in it, and a copy without that line counts as
unfinished. The history says that the old version came back only after those checks passed.

**After the decision,** any interruption ends with the new version: the copy is removed if it is still
there, the door opens, and the finishing steps go on. That holds from the decision itself, also when
nobody has used the new version yet. A platform that has trouble from then on is an ordinary failure, for a
fix or, in the worst case, a restore. It is never "undone", and nothing says that the old version came
back. When a finishing step fails, the new version runs, the step is tried again, and System says that the
update is installed but not finished, and what is still missing.

**After a power cut** the installer runs as the server starts, reads the journal, and does one or the
other. Until then every writer is absent or behind the closed door, and only the waiting page answers. The
one exception is step 2, before the door is closed: there the old audit worker may still run, on the
database that nothing has changed.

**When putting back fails too,** for example because the disk is full or broken, the state is **recovery
required**. The installer tries again at each start and at growing intervals, and deletes nothing: the
copy, the restore point and the journal stay. The waiting page says that the server needs help, and what
to have at hand. The terminal's `rollback`, a restore from the setup page and the recovery kit (0135) are
the ways out.

**A failed update withdraws its offer.** The same release isn't tried again by itself. System says what
happened, in one sentence, and offers to prepare again.

### 9. A page that doesn't depend on the application

A small **waiting page** answers at the church's address from the moment the API stops until the door
opens. It is a process of its own, from the *installed* release's image, kept until the update has ended.
It has no database, no secret, no way out to the network and nothing it can write, and it starts again by
itself with the server.

**It stands where the API stands.** Every way an installation is reached leads to one name and one address
on the installation's own ingress network: an existing proxy, a proxy on this host or on another machine,
the managed proxy and both kinds of tunnel. The API and the waiting page hold that name and address in
turn, never together. While the new API waits behind its door, the page runs in the API's own network
place, and ends right before the door opens. There it could reach what the API can reach, but it holds no
key to any of it.

- **Tried** with Caddy and with nginx, both looking the name up each time and only once at its start.
  Handing over took up to about a second each time. Two findings became rules: with both holding the name
  at once, nginx answers from either; and when the address changes, an nginx that looked it up once
  answers `504` until someone reloads it. So the address is fixed, and held by one at a time.
- **For that second the proxy answers `502`.** So an open Dashboard, a display and the waiting page itself
  all treat `502`, `503` and `504` as "away, try again".

**What it shows** comes from one small file the installer writes and it can only read:

| State | What people see |
| --- | --- |
| **Updating** | The stage it is really in: *Making a backup*, *Installing*, *Checking*. A stage is marked done when it is done |
| **Putting the old version back** | That the update didn't work, and that the old version is coming back |
| **Done** | It leads to the Dashboard by itself |
| **Didn't work** | The old version is back, and everything saved is still there |
| **Needs help** | What the owner can do, without technical detail |

- **An estimate is called one:** "about 6 minutes", from this server's last backup and the size of its
  database. When it is exceeded, the page says that it is taking longer than usual, and never counts below
  zero or shows a made-up percentage.
- **Everyone who opens the address sees the same page.** It asks nobody to sign in, so it shows no
  version, name, path, log or reason. Those are in System afterwards, for the owner. The owner can close
  the page and come back at any time, on any device.
- **Requests that aren't a page** (`/api/…`) get `503`, *try again*, and a fixed short body. Never `401`,
  `403` or `404`, which would sign people out or make a screen ask to be paired.
- **It looks like the church's own:** its name, logo and colours, from a copy the API leaves when the
  update begins, checked again and dropped if anything is off; the shared design tokens; light and dark;
  phone to desktop; and stages that a screen reader announces.

### 10. People who are working

Nothing in this section keeps work on the server for a module. Work belongs to the module that made it
(DESIGN §2.8, 0147), the host stores none of it, and no message, log or page names it.

- **Notice first.** When others are using the Dashboard, *Update now* starts in two minutes, and everyone
  reads that the Dashboard goes away then, for a few minutes. For a planned update the notice comes 15
  minutes before. When nobody else is there, *now* is now.
- **An open Dashboard never reloads by itself.** It stays as it is, with everything typed, says "Back in a
  few minutes", and stops asking the server for anything but whether it is back.
- **A save that was under way** is answered before the API stops, for up to its usual time. One that got no
  answer is **not known to be saved**, because the server may have kept it and only the answer was lost. The
  page says so, and keeps what was typed.
- **A page sends such a save again by itself only when both are true:**
  - **Doing it twice is the same as doing it once.** Either the save carries an id of its own that the server
    stores with the change, in the same transaction, and answers a second time without a second change; or
    a test proves that repeating it changes nothing. A save that states the revision it was based on is
    refused when that revision has passed. The page then compares, and calls it saved only if what it sent is
    what is there.
  - **The same account is still signed in,** in a session that is still valid, and may still do it. A save
    is never sent under another account, and someone else who signs in on that page neither sends nor sees
    it.
- **In every other case it isn't sent again.** The page shows what is there now beside what was typed, and
  the person decides. That is so for anything that creates something new without such an id, such as a new
  timeline in Signage today: sent again, it could be there twice.
- **The host never repeats a module's request.** The module guide states the rule, and each first-party
  module is checked against it before 0.2.15.
- **Afterwards an open page still works.** The new release accepts what the previous release's Dashboard
  sends. A small line asks to reload when the person is done; it never does that for them.
- **After an update that was undone,** the page says two different things and never mixes them: *Everything
  saved is still there*, which is always true, and *This page still has changes that aren't saved*, when
  that is so.
- **0147 fits on top.** Its `context.unsaved` gives the notice something better to say ("2 things are still
  being saved") and lets the host save them before the time is up. It is planned with 0.2.16. What this
  section asks works without it, with the saving that Core's pages and the modules have today.

A person's session is kept, so nobody signs in again. Someone whose access was taken away meanwhile can't
save, as always.

### 11. Now, and Tonight

- **Tonight is 3 AM in the church's time zone** (0142). When the church hasn't set one, choosing *Tonight*
  asks for it first, right there. The installer keeps the exact moment, so a later change of the time
  zone or of the clocks doesn't move it.
- **It is kept on the server,** root's, and doesn't depend on a browser, a session or the API. Anyone who
  is an owner can cancel it until it starts.
- **Right before it starts, everything is checked again:** the installed and the new release, every module,
  the migration plan, the backup place and the last backup, the free space, that this server is still in
  charge, and that nothing else is under way.
  - **Something the owner approved is different** (a module was changed, the plan differs): it doesn't
    start. It is prepared again, and needs a new approval.
  - **Something is in the way for the moment** (a backup is running): it waits, until 5 AM.
  - **Something is wrong** (the backup place doesn't answer): it doesn't start, nothing is stopped, and
    System says why in the morning.
- **A missed night.** If the server was off, or something was in the way until 5 AM, the update doesn't run
  during the day and doesn't move to the next night by itself. It stays ready, and System says that it
  didn't run. The owner chooses again.
- **One approval is for one update.** Nothing here switches on automatic updates.

**What can't overlap.** Everything that changes the installation takes its one lock:

| Under way | A platform update |
| --- | --- |
| A backup, a certificate renewal, the anchors, pruning | Waits for it |
| A module change | Waits for it, and is then checked again |
| A restore, a move, a takeover, a replacement of keys or credentials, setup | Is blocked, and says so |
| Another platform update, from either place | Is refused |

While an update is planned, all of these stay possible. While it runs, they wait or are refused.

**Room for later.** Right before the start, one place in the installer asks "is there a reason to wait?"
and gets a list of fixed reasons. Today the list has only the ones above. Calendar, a livestream or a
service can be added there, by a decision of their own.

### 12. Displays

**What is promised.** The platform promises that a screen stays paired, keeps its assignment, and comes
back by itself. Whether it keeps playing meanwhile is the module's doing. Signage does it, from what the
screen has stored.

| During an update | What happens |
| --- | --- |
| A screen that is playing Signage | It goes on playing what it holds. It gets no changes until the platform is back |
| A screen that is switched on or reloaded meanwhile | It can't show content: that needs a current permission, which is never stored (0043). It shows that it is waiting, and goes on by itself afterwards |
| Pairing, assignments, a screen that was removed | Unchanged. A removed screen stays removed |

- **0043 changes in one point.** A proxy's `502`, `503` or `504` for the display's page or its code now
  counts as "can't be reached", and the stored page is used. Today the proxy's error page is shown and
  stays ([issue 402](https://github.com/ZayinSoftware/Ekklesia/issues/402)). `401`, `403` and `404` are
  passed on as before, and nothing more than before is ever stored.
- **For a screen that has nothing stored,** the waiting page tries again by itself.
- **This is proven, not assumed.** The list is in *Verification*. Until those tests pass, no page and no
  release note says that screens keep playing.

### 13. What System shows

The approved pictures stay, with §3's words. The version card has one line for the state, one button at
most, and a quiet **History** that opens a list: each version, when, and how it ended:

| In the history | When it may say so |
| --- | --- |
| *Installed* | It was decided, and every finishing step is done |
| *Installed, not finished yet* | It was decided, and a finishing step is still being tried |
| *Didn't work, the old version came back* | The old version was checked and runs. Not before |
| *Needs help* | Putting the old version back hasn't worked yet |
| *Didn't run* | Nothing was stopped |

It covers updates made at the terminal, too. No path, run or check name is in it.

The installer keeps the list in the installation's record, and gives System a short copy through the
report (0130). The report still holds nothing secret, because every module can read it.

### 14. What a release has to state

The release manifest (0108 §18) gains three facts. An installed release that finds one missing treats the
new release as terminal-only.

- **The versions it can be reached from** with the Dashboard: exactly those from which the release's own
  CI made the update, and undid it, on real installations. From any other version the page names the one
  to install first.
- **What the trial can't take back,** if anything (§4). Then it can't be installed from the Dashboard.
- **That the previous images open what the new ones wrote,** for PostgreSQL's and object storage's, when
  they changed. CI proves it with the undone update.

The release also proves that it works behind the previous release's proxy files, and with a Dashboard that
is still open from before.

**Our modules release first.** A module that has to change for a new platform version is released so that
it runs on both the installed and the new one. Otherwise each would wait for the other. A platform update
that brings module updates along in one step isn't part of this decision.

### 15. The terminal and the recovery kit stay

`upgrade`, `upgrade --plan`, `rollback`, `restore` and `status` keep working, and are how a person gets
out of what the Dashboard can't. `upgrade` runs the same steps and gains the same undo. `rollback` before
the decision does at once what the server would do by itself. The recovery kit is needed for what it is
for: a lost or broken server. An ordinary failed update never asks for it.

### 16. Database users

An update may change PostgreSQL's users, passwords, memberships and rights, because provisioning is part
of the trial. The copy holds the whole volume, so all of them go back with the data, exactly.

A database user for each module ([issue 400](https://github.com/ZayinSoftware/Ekklesia/issues/400)'s first
step) comes first, in 0.2.15. The maintainer decided that on 2026-12-28; ADR 0153 states it (pull request 411).

- **A server gets those users with the terminal's upgrade to 0.2.15.** So the first update with the button is
  an ordinary one.
- **Its installer part merges before ours,** because both change the same steps.
- **A later update that changes such users again** is undone like any other: the users, the tables' owners
  and the server secret their passwords come from are in §4's first and fourth row. Nothing has to run
  after copying, since nothing is copied inside PostgreSQL.
- **An older release never starts on a newer database.** The volume from before is put back first, and that
  one has exactly the users the older release knows.

## Consequences

- A church's owner keeps the platform up to date without a terminal, and an ordinary failure costs a night,
  not a church's data or a call for help.
- The server's root side can be asked for its largest operation from the Dashboard. What can be asked is
  fixed, and names something already verified (§2).
- The Dashboard is away longer than for a module: for the backup, the copy, the migrations and the checks. It
  grows with the database. The time on a real church's data is measured before release, not promised here.
- An update needs free space of about the database's size more than today, for as long as it runs.
- The audit worker, the display's worker and the Dashboard each learn one new rule.
- Every release has to prove which versions it can be reached from, and that it can be undone. A release
  that can't be undone can't be installed with the button.
- The first update with the button is the one after 0.2.15. A mistake in 0.2.15's own updating can only be
  repaired at the terminal, so 0.2.15 isn't published before the attended test below.

## Verification

**Cut off at every step.** The installer's suite stops the update after every journal line, and in the
middle of the copy, the migrations and putting back; as a killed process and as a restart of the server.
Each time the installation ends with exactly the old or exactly the new version, before anything can write
and before anyone is answered. **Before the copy is good** it stops while the old audit worker seals, while
its checkpoint is sent, and during the backup and the copy: the original volume is byte for byte the same,
only the unfinished copy is gone, a damaged or complete-looking copy without its journal line is never used,
and the audit history goes on without a gap. **Around the decision** it stops at every boundary: checks
passed, decided, copy removed, door opened, page gone, finished. A row written right after the door opened is
always there. An update that was decided goes forward also when nobody has used it.

**The power-cut test of §7** becomes part of CI, with its careless control, on the file systems we
support.

| What is made to go wrong | What must be true |
| --- | --- |
| The backup fails, or its place doesn't answer | Nothing changed, the old version runs, System says why |
| Too little room, before and during | Refused before; undone during |
| A migration fails, takes too long, or isn't the approved one | Undone |
| A module doesn't start, or waits for what is held | Undone, and the module is named to the owner |
| The new installer hangs, ends, or answers nonsense | Undone by the installed one |
| Putting back fails; then works | *Needs help*, nothing deleted; then the old version, and only then *the old version came back* |
| The last checkpoint can't be sent, or reads back differently | The update stops, and the old version runs |
| A finishing step fails after the decision, with and without anyone having signed in | The new version stays, *Installed, not finished yet*, and the step is tried again |
| An old approval, a changed module, a changed plan, a wrong moment, a malformed or repeated request | Refused, with nothing stopped |
| Two updates, or an update with a module change, backup, restore, move or terminal upgrade, at once | One runs; the other waits or is refused |
| A trial that mails, calls a service or a device, deletes a file, seals, uploads or renews | Nothing leaves the server before the decision; done once after it |
| The server is off at 3 AM; the clocks change that night; the time zone is changed; cancelled one second before | As §11 says |

**On an installation like a real one.** CI's nearly empty database isn't evidence of how long it takes. The
test installation has Signage, Announcements and Calendar, a database of several gigabytes with realistic
rows and audit history, several thousand pictures, accounts with roles, and paired screens. The time away,
each stage, and the free space used are measured there and put in the release notes.

**Every way to be reached.** The waiting page is asked for once a second during a whole update and a whole
undo, through each supported proxy and tunnel, including an nginx that looks names up only once.

**Displays, with real Signage in a real browser:** an update that works; one that fails and is undone; the
API away, the network away, and both; coming back to the new version; a screen restarted at each stage; a
screen removed just before. Pairing and assignments are the same after each, no frame is black or an error
page, and what the screen shows is compared, not assumed.

**People:** an open page with unsaved text through an update and through an undone one; a save cut off
before, during and after the server took it; **something new that was created while its answer was lost,**
which must be there once; someone else's change to the same thing meanwhile; a session that ran out or was
ended; another account signing in on the same page; a person whose access ended meanwhile; the previous
release's page with the new server. Core's saves and those of Signage, Announcements and Calendar are each
listed with the reason why they may be repeated, or that they aren't.

**The attended test before 0.2.15 is published.** On a real server that isn't the church's, set up like
one, the owner updates between two test versions from the Dashboard, on a phone and on a computer: *now*,
*tonight*, one made to fail, and one with the power pulled. The test versions come from the suite's own
release server and trust root, so nothing unfinished is ever signed as a real release.

## Order of the work

| | Pull request | Holds | Needs |
| --- | --- | --- | --- |
| 1 | **This decision** | The ADR, its cross-references, the product documents below | — |
| 2 | **The server's part** | Preparing and offers; the copy; the decision and the undo; the audit worker's door; the manifest's facts; the terminal using the same steps; the power-cut test | #392, the module updates and the guided setup's five parts merged; ADR 0153's installer part |
| 3 | **The waiting page** | The page, its address, every proxy; the display's worker (#402); the display tests | 2 |
| 4 | **System** | The states, *Now* and *Tonight*, the notice, open pages, which saves may be sent again (§10), the history | 3, and the church's time zone (0142) |

Then the attended test, and only then 0.2.15. Each builds on the merged one before it (0106). Pull request 2
may be reviewed in smaller pieces, as the guided setup's parts are, and is approved as one.

**Product documents that change with pull request 1:**

- **ROADMAP:** §5.6 (the platform's own update, and that automatic updates stay deferred for it, too), the
  Stage 1 table and its completion milestone, and §23 (0.2.15 holds this, 0.2.16 Windowlight).
- **DESIGN:** §9.5 (System updates the platform and has a history), §12.5 (the five words, *Now* and
  *Tonight*), §12.7 (the waiting page), decision 99.
- **PRINCIPLES:** §17 (who may start a platform update, and the one moment until which it undoes itself).
- **`deploy/README.md`** (*Upgrading with the installer*, *Rolling an upgrade back*), `docs/development/releases.md`
  (the manifest's facts), `docs/architecture/database-trust-boundaries.md` (the copy), the security
  documentation (§2's costs) and the module development guide (an update with the platform is a trial, too,
  and which saves may be sent again) change with the pull request that builds each part.

## Alternatives considered

- **Give the API a way to run the update itself.** It would need Docker or root, and every module runs in
  its process. Refused, as in 0143.
- **A separate update service.** It would be a second thing with root, a second lock and a second journal.
- **Only the off-host backup, no local copy.** Undoing would need the recovery codes, or would leave a key
  on the server that opens the backups. That is what the kit exists to avoid.
- **Copy the one database inside PostgreSQL.** It is faster (319 MB in 0.6 seconds), but it leaves out
  roles, passwords, memberships and the database's own rights.
- **A snapshot of the file system.** It would be instant, but most church servers can't make one.
- **Two versions side by side, switching over.** The migrations would have to suit both, and today only one
  API can run at a time. It stays the direction for later (ROADMAP §5.7).
- **Undo after the decision, while "nobody has done much yet".** Nobody could say what "much" is, and one
  lost sign-up is a loss.
- **Let the proxy show its own error page.** There are five kinds of proxies, some not ours, and none knows
  how far an update is.
- **Update by itself at night.** That is a later decision, once this has proven itself.
