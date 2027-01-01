# 0160: People and Roster come first on the way to 0.3.0

- Status: Accepted on the maintainer's approval of the pull request that adds it. It records the
  maintainer's decisions of 2026-12-28: the order of the releases up to 0.3.0, and four corrections to
  it. It accepts none of the decisions that §8 lists.
- Amended by [0161](0161-when-the-dashboard-may-have-a-public-address.md) (2026-12-29): how the conditions of
  §3 are checked, and up to 72 hours to update, in one case, before the public address closes. The refusal
  and the exception in §3 end with the release that has it.
- Amended by [0167](0167-changes-reach-the-backup-within-seconds.md) (2026-12-30): four releases get a part of the
  continuous copy, and one condition more comes before real people's information goes in (§11 there).
- Date: 2026-12-28
- *See also* [0169](0169-young-people-serve-by-name.md) (2026-12-30): Roster is used with real people's information
  from 0.2.23 on.
- *See also* [0171](0171-links-in-emails-without-an-account.md) (2026-12-30): links in emails come with 0.2.20, on a
  public name of their own that isn't the Dashboard's.
- Amends:
  - [0106](0106-dependencies-decide-order-not-a-pull-request-limit.md), rule 9, and
    [0140](0140-module-work-and-encryption-tasks-start-once-0-2-12-is-published.md) §4: when the rest of
    Track A, Core's Stage 2 work from milestone M4 on, may begin;
  - [0137](0137-module-work-starts-once-0-2-11-is-published.md) §4: Track B's priority order;
  - [0104](0104-installer-networking-proxy-paths-and-exposure.md) §6,
    [0109](0109-api-managed-cloudflare-tunnel.md) and
    [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md) §6, until 0161 is built only: a supported
    installation gets no new public path to the Dashboard (§3).
- Leaves unchanged:
  - 0137 §2 and §3: Stage 2.5a's open checks are due before the first real church installation goes into
    use, and until then no installation holds a church's real data or runs its services;
  - every rule before activation ([0083](0083-two-phase-key-destruction-and-rules-before-activation.md)
    §2), until 0164 changes a part of it;
  - administrative recovery as [0077](0077-administrative-authority-without-a-permanent-owner.md) §6 has
    it, until 0162 changes a part of it;
  - who may install and update ([0143](0143-modules-are-installed-from-the-dashboard.md) and
    [0152](0152-the-platform-is-updated-from-the-dashboard.md)), until 0163 changes a part of it;
  - every requirement of Stages 1, 2 and 2.5, and of 0.3.0. This moves work. It drops none.
- Related: [0084](0084-database-roles-migration-authority-and-module-trust.md) (what a module can reach),
  [0154](0154-privacy-is-a-property-of-the-platform.md) and
  [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) (privacy).

## Context

Ekklesia's first purpose for a church is that its staff can look after people, teams and schedules
without one person being needed for each change. The order until now put that late. Track B had the Site
Node, the Fleet Agent and Production before People and Roster. The work on administrators and keyholders
(M4) waited for Stage 2.5a to be complete, although two of its open checks can only be done on a church's
own server. And Core's encryption for modules came long after the modules that need it could be built.

None of that protects anybody's information. What protects it is what has to be true before it goes in.

## Decision

### 1. The order

1. **Core's Stage 2 work resumes now.** M4 and what follows no longer wait for Stage 2.5a's open checks.
   Those stay due before a church uses an installation (0137 §2).
2. **Track B's order** is Signage, People, Roster, Calendar, Announcements, Communications, and then the
   Site Node, the Fleet Agent and Production. People comes before Roster. Roster and Communications don't
   wait for each other's releases. Calendar's and Announcements' own work that is under way goes on.
3. **Stage 2.5b starts when the tasks it builds on are done,** and no longer after all of M9. Invitations,
   public registration and encrypted files come after activation, because nothing that protects
   information depends on them.
4. **The privacy work of 0154 to 0157 is part of Stage 2,** not a phase of its own. What modules declare
   (0156), and what changes the protection API of task 53, comes before any release that has that API.
5. **0.3.0 adds nothing.** It is Stage 2's exit check, Signage's release for 0.3.0, and an independent
   security review of the whole platform.

Which release carries which task is in the
[Stage 2 plan](../../development/stage-2-implementation-plan.md#the-releases-up-to-030). It is a plan: a
release that gets too large is split, and the ones after it move by a number. These four rules hold
wherever the numbers fall:

- Owners become administrators in one release, and the owner's bypass goes in a later one.
- The bypass is gone before encryption is switched on in production. The activation command checks it
  (Stage 2 plan, §5).
- A person's copy, correction and erasure, also after a restore, exist before any real person's
  information goes in.
- People is released before a Roster that builds on it.

**0.2.22 is the earliest release that a church's staff could use with real people's information, and
0.2.23 the one to plan with,** because an independent test comes between them.

### 2. A release opens nothing by itself

Publishing a version is never the reason that real people's information may go in. For that, each check
that applies must have **passed, on that installation**: for the installation, the module, the workflow,
its governance, its privacy, and the independent security review. "Not known" counts as no. The conditions
are in the [Stage 2 plan](../../development/stage-2-implementation-plan.md#5-stage-2-and-stage-25) (§5) and the
[privacy plan](../privacy/implementation-plan.md#when-real-information-may-go-in). Until then People and
Roster are built, tested and shown with invented people only, with encryption and the record of openings
from their first version.

Nothing temporary stands in for a protection in the meantime: no unencrypted storage, no privileged
way around, no permission that is only for now, and no incomplete record.

### 3. Before the Dashboard has a public address

**Until 0161 is accepted and built, no supported installation can give its Dashboard a new public
address.** That is refused, not advised against. The one exception, a Dashboard that is public already, is
below. Setup in the browser ships before 0161 does, so it doesn't offer *Anywhere* yet and says that it
comes later, and the installer refuses to open a new public path in every way it has:

- its own proxy, a proxy on this server, and one on another machine, with `PRIVATE=no`;
- a tunnel that Ekklesia makes, and one that the church made.

- **Test installations** can still open these paths, so that they are proved to work. They are the ones made
  as development installations (`COMPOSITION=development`), which is recorded when they are made, never
  comes from a normal setup, and can't be turned into a release's. They hold invented information only.
- **What Ekklesia can't see,** it can't refuse: a router, or a church's own proxy on another machine that is
  open to the internet. It refuses what it opens itself, and checks what this server shows.

**The exception: a Dashboard that is public already.** Closing it in an update could lock out an owner who
isn't in the building, and would be a reason to put off updates.

| | |
| --- | --- |
| **Which** | An installation that its own record already shows as public when it is updated to the first release with this refusal. It keeps its way in, at exactly the host names it has |
| **What it keeps** | Updates never close it, and a run that was cut off is finished. After a restore or a move it comes back at exactly the names that the backup had while it was public. Only then may the way in be another one, because the new server may need it |
| **What is new, and refused** | Another name, another way in on the same server, a private installation that becomes public, a backup from a private one that is restored as public, and a tunnel that was removed on purpose |
| **What it may be used for** | What such an installation can do today: one owner's Account, and no module with people's information. No release opens more there before 0161 is built. What the installer and Doctor check for a public path (0104 §6, 0109) stays required. The conditions below aren't checked there yet, and open findings apply to it as they did before. The guide and the release notes say so |
| **When it ends** | With the release that has 0161. From then on it is held to the same conditions as a new one. If one isn't met, the public address closes, its settings are kept, and the Dashboard goes on working inside the building. 0161 can't make this exception longer |
| **What proves it** | For each way in: an update from the release before, a restore and a move bring it back at its own names, each refusal above holds, and with 0161 it closes where a condition isn't met. The [Stage 2 plan](../../development/stage-2-implementation-plan.md) says what runs for real, and with which release |

0161 decides how Ekklesia checks the conditions, for new and existing public addresses alike. It has to keep
at least these:

- **No open security finding that applies to a public address.** The maintainer's private register says
  which ones do, whichever release brings the fix. A new finding counts as one until somebody has checked
  it and written down why it isn't.
- The owner's two-step sign-in is on, and can't be turned off while the address is open.
- While the platform owner exists, an installation has either a public Dashboard with the owner's Account
  alone, or Accounts for staff and a private one.
- No module with people's information runs there before that installation is ready for it (§2).
- Each visitor's real address is known on every way in, so that limits count visitors and not one tunnel.
- Every route that answers without a sign-in is on one reviewed list, each with its limit.
- Stage 2.5a's open checks have passed.

If one of them stops being true, the public address closes, and the Dashboard goes on working inside the
building. A Cloudflare Tunnel or another proxy meets none of them by itself. Public pages without a
sign-in, such as a list of published events, get their own rule in their own decision.

### 4. Recovery never stands in for keyholders

0162 (Stage 2 task 21a) designs governance and recovery. It has to keep:

- **Once an installation has named its keyholders, bringing back an administrator takes two different
  keyholders who agree.** No answer is never agreement. No waiting period and no notice stands in for
  either of them.
- **0077's recovery on the host stays for a disaster only,** when two keyholders can't be reached at all.
  It then needs the recovery kit's code, not only a shell. It gives temporary, restricted administration.
  It can't name, replace or remove a keyholder, change a governance rule, make an administrator, or give
  anyone access to protected content, itself included. Making it permanent takes two keyholders: old ones
  who are shown to be keyholders now, or newly named ones. A wait may be added to that and never replaces
  it.
- **The rules from before don't come back:** not by removing keyholders, by restoring an older backup, or by
  going back to an older release. A release that doesn't know these rules is refused, and where it can't be
  shown that no keyholder was ever named, one counts as named. After a restore, neither the backup nor the
  copy off the server shows it, because just that entry may be missing (0155 §11).
- **Two copies of the history that contradict each other after a restore** (0155 §11) are settled by two
  different keyholders, never by whoever restored, and by no wait.
- **After a restore, a keyholder counts only if it is shown that they are one now.** That needs both:
  - **They were one:** an anchor shows it, or the part before the copies differ. That no copy contradicts it
    isn't enough.
  - **Nothing has ended it since:** every later entry that is known is applied, from every copy, the disputed
    parts too. Who was removed, replaced or suspended in any of them doesn't count. Who can't be shown to
    be unaffected doesn't count either, for example where the last entries before the restore may be
    missing. 0162 says how it can be shown, so that an ordinary gap of a minute doesn't leave everyone
    uncertain: for example, a removal holds at once, and is reported as complete only when it is kept off
    the server too.
- **Without two such keyholders, no permanent administration and no access to protected content comes back.**
  The only way on is naming keyholders again.
- **Naming keyholders again is a ceremony of its own,** which 0162 defines, with an authority that doesn't
  come from the recovery. Temporary administration can't start it alone, can't choose who takes part, and
  can't bring in anyone who then approves its permanence.
- Whoever controls the host can still change the program or the database (0084, 0077 §6). The design says so.

### 5. Code is judged by what it can reach

An installed module runs inside the API's process and can reach whatever Ekklesia can (0084 §3), whatever
its manifest declares. A declared data class tells what a module asks for, and lets Core refuse the rest.
It doesn't hold bad code back. So 0163, which decides who may bring code in once there is no platform
owner, has to keep:

- **One rule for everything that brings in code or an older state:** installing, updating and enabling a
  module, updating the platform, going back, restoring, and the installer's commands at the terminal.
  Signage counts the same as People.
- **A supported production installation only ever takes verified, published releases,** and none below the
  oldest that it allows. No number of people can agree to anything else. Their agreement is asked for on top
  of that check, and never takes its place. Development with invented information, apart from any church's
  installation, is separate.
- **None of these is a way to change who the keyholders are, what needs two people, the audit, or who may
  open what.** 0163 says how that is compared and refused, also after a restore.
- **Agreement, where it is asked for, is checked outside the API's process,** which an installed module
  could imitate, and is given on a page that loads no module code.

Who has to agree to an ordinary, verified update is 0163's to settle. A process of its own for each module
([#400](https://github.com/ZayinSoftware/Ekklesia/issues/400)) stays the only real separation.

### 6. The history's copy

How long protected information may be opened while the record of openings can't be copied off the server is
in 0155 §11, by the maintainer's decision of 2026-12-28. This decision adds nothing to it.

### 7. What this doesn't authorize

It approves no design. Each task still has its own design, review, approval and release. It publishes
nothing, and it changes no accepted decision beyond the parts named at the top.

### 8. The decisions that follow

| Decision | About | Before |
| --- | --- | --- |
| 0156, 0157 | What modules declare; requests, export and erasure | A release with task 53's API; real information |
| 0161 | When the Dashboard may have a public address | 0.2.16 |
| 0162 | Governance and recovery (task 21a) | Task 25 |
| 0163 | Who may install, update and go back, and the oldest release allowed | Task 27b |
| 0164 | Asking separately whether encryption, the installation, a module, a workflow and protected files are ready, instead of one activation that opens all (amends 0083 §2) | Activation |
| 0165 | Asking for the sign-in again before critical changes (task 26a) | 0.2.16 |

Smaller ones get their number when they are written, and come before the code: how sessions are stored and ended, before 0.2.15; the
ledger of destroyed keys, before task 51; the list of public events, before it ships; the one-time link for a staff
Account, and building access requests and emergency access before the owner's path is gone while they stay
refused, before the releases that bring them.

## Consequences

- Staff can use People and Roster before sign-up for members, large uploads and Production exist.
- The Site Node, the Fleet Agent, Production and uploads over 32 MiB come later than planned. A church's
  existing audio and video controls stay in use for longer.
- More of Core changes before a church has tried an installation. The open checks still stand between any of
  it and a church.
- A church that loses all of its keyholders has to name two new ones before anyone is a permanent
  administrator again. That is meant.
- An update of any module is treated as seriously as an update of the platform, until modules run apart.

## Alternatives considered

- **Keep the order.** Not chosen: People and Roster would wait for work that doesn't protect them.
- **Fewer, larger releases.** Not chosen: the same work, with larger upgrades and less time between a change
  to who is in charge and the next one.
- **Real information as soon as encryption works,** with exports, erasure or the history's copy following.
  Not chosen: a church couldn't answer a person who asks what it holds, or show who opened it.
- **A waiting period instead of a second keyholder.** Not chosen: waiting is not agreement.
- **Asking for a second person only when a module declares protected information.** Not chosen: the
  declaration doesn't limit what its code can reach.
