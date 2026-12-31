# Plan

**This work is part of Stage 2 and Stage 2.5b, not a stage of its own** (the maintainer, 28 December 2026, 21:40 UTC).
[Which task takes which step](#which-stage-2-task-takes-which-step) is below.

The order for what [ADR 0154](../decisions/0154-privacy-is-a-property-of-the-platform.md) and its followers need. It
starts nothing by itself: a step begins when the decisions it names are accepted, and in the release the maintainer
chooses. Stage 2's tasks keep their numbers and places in its
[plan](../../development/stage-2-implementation-plan.md).

**Rules for all of it**

- **Nothing here holds up a release that is being prepared,** and nothing finished is opened again.
- **Nothing here brings protected information into production earlier.** It adds conditions to ADR 0083 and Stage 2.5b's
  activation, and takes none away. Until then everything is built and tested with invented people.
- Each step is one or more small pull requests. When a module needs a new contract, Core is released first and the
  module follows.

## When real information may go in

**Four gates, each with somebody else checking.** Failing one means no real person's information.

| Gate | Asked of | Checked by | Holds |
| --- | --- | --- | --- |
| **A. The release** | Ekklesia, before a release lets a module hold real people's information | The maintainer, from the evidence | 0154 to 0157 accepted. Steps 1 and 2 below released. The tests of [design §15](design-and-threat-model.md#15-how-it-will-be-tested) pass. Somebody tried to break it |
| **B. The installation** | Each church's server | **The activation command, which refuses** | Below |
| **C. The church** | The people responsible | They confirm, Ekklesia records who and when, and shows it as *confirmed by you* | Staff and volunteers were told that their openings are recorded with their names. A privacy notice is published. Somebody handles requests. The church looked at the law of its own place (0166 §3) |
| **D. Special uses** | One module or service each | As named | Below |

**B, the activation command.** The first six are Stage 2.5b's. The last two are new, and the fourth says more since 2026-12-30:

| | Condition | Since |
| --- | --- | --- |
| 1 | A root key, and a recovery kit with two copies kept apart | ADR 0081 §4 |
| 2 | The audit's signing key, its fingerprint in the kit, and a place for anchors off the server | ADR 0080 §6 |
| 3 | A place for the key set, apart from the data backups | ADR 0081 §9 |
| 4 | Backups with an inventory, and one successful restore drill here, **which also takes back again what was taken back since:** ended access, roles, passwords, consents, destroyed keys. For the newest point and for a nightly run | ADR 0081 §9, ADR 0167 §11 |
| 5 | Separate database roles | ADR 0084 |
| 6 | The disk encryption check was run, and its result recorded | ADR 0102 §16 |
| **7** | **The history's copy:** a place off the server, in the building is enough, that the server can add to and not delete from (tried and refused), copying up to date, and **a drill that brought back entries which weren't in the backup**, with who and whom | 0155 §11. The maintainer's review of 28 December 2026 |
| **8** | **The platform owner no longer passes every check** (task 27b), and the database really writes to disk (`fsync`) | 0154 §5, 0155 §2 |

**D, special uses**

| Use | Also needs |
| --- | --- |
| Any module with `sensitive` information | Somebody independent is named and confirmed (0154 §5). So task 26b comes first |
| Young people who serve, by name on a roster (step by step in the [plan for Roster](../../development/roster-plan.md) §6; [0169](../decisions/0169-young-people-serve-by-name.md)) | Somebody independent is named and confirmed (0154 §5). Every use of a `sensitive` permission is recorded and shown (tasks 41 and 42). The church confirms that somebody who knows its law looked first (0166 §3). Everything that 0169 §6 refuses is refused, and its tests pass. A guardian's answers through a link ([0171](../decisions/0171-links-in-emails-without-an-account.md) §7a) have been in the independent security test by name, and what it found about them is closed, or the church has that link switched off. The decision about a public roster is accepted, and one of its ways is there (0169 §6). That stands in for the safeguarding design here and nowhere else. If one of the things comes in that 0169 leaves out (§11), the row below applies |
| Modules with safeguarding tasks, and anything else about children | The safeguarding design (#202, ADR 0119) accepted. Restricting built (0155 §9). The way for somebody's safety after the limit built and tried (0155 §11). Two people named to oversee, one of whom may be from outside. The church confirms that somebody who knows its law looked first (0166 §3) |
| Check-In without a connection | 0155 §7 built in Check-In's own design, the station's journal tried on real tablets, and the printed list |
| Hosting by Ekklesia | 0158 accepted, two trials, an outside security review, a contract that a lawyer has looked at (0166 §3) |

## At a glance

```text
0  now ─────────────────────────────────────────────────────────────────┐
1  0154, 0155 ─► with task 53 ─► 2  before anyone real ─► GATES A, B, C ─► 3  the person's page
        0156 ─────┘                  0157 ──┘   copy + drill (2.5b)            │
                                                                               ▼
4  members' surfaces, Check-In, safeguarding: gate D            5  hosting: gate D
```

## Which Stage 2 task takes which step

The [Stage 2 plan](../../development/stage-2-implementation-plan.md) keeps the tasks, their order and their tests. One is new, **48a**,
and 53 is built in five slices. The others get a part of this.

| Task | Takes on | Step here |
| --- | --- | --- |
| **53a** The declaration | ADR 0156: kinds, tasks, whom something is about, what the review of an update shows. Nothing opens yet | 1.2 |
| **53b** Inside Core | Declared columns, conversion, exceptions. A yes to a readable field waits for confirmation after a restore | 1.1 |
| **53c** Entries | References, who acted and in which role, the entry before anything is given, the list beneath a record | 1.3 |
| **53d** The calls | With a task and a person, who is covered by an answer, one module asking another, and the test kit that fails what forgets somebody. **The first release with any call has 53c too** | 1.1, 1.5 |
| **53e** Core's search | Hits recorded before they are given, keys fetched together, and 0155 §1's rules for anything faster. Before People | 1.4 |
| **54** Encrypted buckets | A file about people belongs to a record, and Core compares before it delivers (0156 §3). Refused until then | 1.2 |
| **21a**, **24**, **26b** Keyholders and granting | Nobody gives themselves access alone: the comparison before and after a change, who agrees, the 72 announced hours that end with the first keyholder, the mark that a module has held information. *Decided in [0162](../decisions/0162-governance-protects-the-church.md):* who agrees needs the right to give it, not only the permission | 2.6 |
| **25** Recovery | Gives nobody access to people's information. A restored installation is never new | 2.6 |
| **27** The cutover | The owner no longer passes every check | 2.5 |
| **38**, **39** Emergency access, appointments | 0154 §5 in place of the rules for a single administrator. Refused if the entry can't be saved | 2.6 |
| **43** Audit retention, **47** legal holds | The names in an entry end, and what happened stays in its month's list (0157 §12). One period for each entry, and what a line keeps, come first, before 53c. A month ends as a whole, its two statements, a verifier that tells "ended" from "missing", holds over several months. **Released together** | 2.2 |
| **44** Reading and redaction | Hidden parts, and a person's own entries, at first given out by the church | 2.5, 2.8 |
| **45** Alerts and Security activity | Who is told when copying is interrupted. Then *Your account → Privacy* | 2.3, 3.1 |
| **48** Account deletion | Whoever acted stays known until the entry ends | 2.2 |
| **48a** *(new)* Requests, export and erasure across modules | ADR 0157, also for a removed module. With what waits for an answer after a restore (0177 §5) | 2.1, 2.4 |
| **57** Settings → Data | Requests, holds, outside connections | 3.3 |
| **58** Stage 2 exit | Somebody has tried to break it | 2.9 |
| **Stage 2.5b** | The history's copy off the server, the confirmed time, what a restore does with both, the step that repeats what was taken back (ADR 0167 §11), activation's conditions 7 and 8. A withdrawal is carried out only when a storage outside has it, and a restore shows whether anything is missing (ADR 0177, proposed: first its trials with real and virtual machines, then its slices). Repeating erasures (0157 §9) joins that step with 48a | 2.3, gate B |

**People and Roster are built with invented people** as soon as 53a to 53d are released, and 53e for the search in People. No
gate below gets easier because of that.

**What Stage 2.5b has to fit together,** because each part needs the others:

- the keys for the copy are ordinary keys in Core's key table (task 51), and a data backup has to hold them before anything is copied
  under them;
- so the first copy comes after the root key, the recovery kit and the first data backup, and **before** activation;
- each place for the copy is set up, tried and watched on its own. One is required, one in the building and one outside are recommended. With ADR 0177: wherever a backup is kept, a place is kept beside it. Nothing in the server itself counts as one, and a virtual server needs nothing passed through to it;
- the restore drill brings back a backup, reads the newer entries from the copy, repeats the erasures they name, takes over the newest directories, in
  this order (0157 §9), and only then lets anything be opened;
- after a restore, every group gets second keys, and a data backup follows at once (0155 §11).

## 0. Now, on its own

| Step | Needs | Where |
| --- | --- | --- |
| 0.1 This design, `PRINCIPLES.md` §17B and the pointers to it | Done | #413, and the pull request that accepts 0154 and 0155 |
| 0.2 **Task 56a:** shorten the network address and browser text kept with a sign-in, and delete expired sign-ins daily | Built, for 0.2.15 | `core/src/identity/runtime.ts`, `core/src/identity/expiry-sweep.ts` |
| 0.3 **A check that the sign-in library's telemetry stays off** | Built, for 0.2.15 | `core/tests/identity-telemetry.test.ts` |
| 0.4 The register of outside connections, with its tests | 0154 | Core |
| 0.5 A test that looks for forbidden words (0154 §12) in the product's texts | 0154 | Core |
| 0.6 Module repositories point to §17B in their `CLAUDE.md` | 0154 | One small pull request each |

0.2 improved something that was there: full addresses were stored. 0.3 is a guard: **nothing is sent today**, and the
check keeps it so.

## 1. With encryption for modules

This is the step that **gets more expensive if it waits**: after it, modules are written against the calls.

| Step | Needs |
| --- | --- |
| 1.1 `open` and `disclose` ask for a task and a person, and save the entry before anything is given. `seal` takes the transaction. The guard refuses an answer unless a saved entry covers everyone in it. A module's own guests have references too. A module that another one asks gets protection for that call (0155 §1 to §6) | 0155, accepted. The calls go into 53, the entries into the pull request after it |
| 1.2 Kinds of information, tasks, purposes, what routes give out, what outside services get, and the map of records, in the manifest ([0156](../decisions/0156-modules-say-what-they-know-about-people.md)) | 0156, **accepted**. Joins the manifest version that brings `data` |
| 1.3 References instead of person ids, who acted in which role, the list beneath a record, the random value | 1.1. A Core migration |
| 1.4 Core's search over a declared field, recorded before the hits are given, and keys fetched together instead of one by one (0155 §1). Before People, not before the rest | 0155, with its exception to 0081 §12 |
| 1.5 The test kit fails modules that break this (design §6) | 1.1, 1.2 |

**What didn't have to wait for 0155,** read from the branches on 28 December:

| Work | Anything a module could use? | So |
| --- | --- | --- |
| Task 50, keys (#381), and task 51, destroying them | No | Can merge. They are switched off and say nothing about accountability |
| Task 53, the calls for modules | **Yes** | Waited, as a whole. Now it changes first, to 0155's calls |
| Manifest 11, without task 53's fields | Not these | Can ship. The fields come with the next version, together with 0156's |
| A database user for each module (0153) | Not these | Can go on. It leaves what is recorded to 0155 |

**No release has the calls without the entries.** A contract that promises accountability has to have it.

## 2. Before anyone real

People can be **built** with invented people as soon as step 1 is released. All of these come before gate A:

| Step | Needs |
| --- | --- |
| 2.1 0157: requests, export and erase for each module, what a removed module left, erasing without its code | 0157, slices 48a-1 to 48a-6 |
| 2.2 Periods, holds, Account deletion (tasks 43, 47, 48), with 0155 §10's rules: no change reaches back, a month ends as a whole, and the verifier can tell "ended" from "missing". **No entry ends before that and task 47's holds** | Already planned |
| 2.3 **The history's copy off the server, and what a restore does with it** (0155 §11), with a key for each group and a confirmed time. *It was step 3.5, after the person's page. The maintainer moved it before the first real person* | 1.3. With Stage 2.5b, on 0102's tools |
| 2.4 Repeating erasures after a restore, from the history's own entries, and holding back what a gap leaves uncertain (0157 §9, 0177 §5) | 48a-7. With 48a, as a part of the step that 2.3 brings. *(Corrected 2026-12-30: it said "together with 2.3", but there is nothing to repeat before erasure exists)* |
| 2.5 The end of the owner's bypass (task 27), and reading the audit with hidden parts (task 44) | Already planned |
| 2.6 Nobody gives themselves access to people's information alone (0154 §5): the comparison before and after a change, somebody independent who agrees, the 72 announced hours while there never was a keyholder, and setup's exceptions that can't be had again | 0154. Keyholders come with tasks 21a and 26b, emergency access and appointments with 38 and 39 |
| 2.7 People: sealed households and names, Core's search, tasks, lists through `disclose`, export, erase, merges. Its approved design changes first | 1, 2.1 |
| 2.8 A person can get their history and a copy **through the church**, even if there is no page yet | 2.1, 2.5 |
| 2.9 A person tries to break it | 2.1 to 2.8 |

### What has to be shown first

Points from the independent review of 28 December. Each is a condition, not a wish: the step isn't released before its test
passes. The tests are in [design §15](design-and-threat-model.md#15-how-it-will-be-tested).

| Before this is released | It has to be shown that | 0155 |
| --- | --- | --- |
| **1.1**, the calls for modules | A module that records one person and answers with two fails, also in a later piece of an answer | §1 |
| **1.1** | A guest without a record in People has a history. Linked later, nothing is lost, and nobody is mixed up with somebody else | §4 |
| **1.4**, Core's search | Every hit is recorded before the module has it, whether or not anything is opened afterwards | §1 |
| **1.4** | Nothing made from a name is on disk, in a log or outside the process, however fast it is | §1 |
| **2.6**, access for oneself | After a reinstall, a restore, an older release or an import, nothing counts as new again. No answer is still a no | 0154 §5 |
| **2.2**, ending entries | An entry that ended is told from one that is missing, with mixed classes, periods and holds, and without keeping whose it was | §10 |
| **2.3**, the copy | A held entry survives and its expired neighbours don't stay readable. "Erased" is said only when the backups that hold the key are confirmed deleted | §11 |
| **2.3** | An interruption leaves a trace even if somebody deletes entries as `root` and seals the rest again. A restore brings back nothing that was taken back, and doesn't choose between two histories by their length | §11 |
| **2.3** | Restart, sleep, a wrong clock and a copy that broke off give no extra time. If nobody can say how long it has been, nothing is opened | §11 |

So the promise "you can ask who opened your information" is true from the first real person on, and stays true when the
server dies.

## 3. The person's page and the church's

| Step | Needs |
| --- | --- |
| 3.1 *Your account → Privacy*: the history | 2, tasks 44 and 45, and accounts linked to people (ROADMAP Stage 4) |
| 3.2 Asking for a copy, a correction or erasure there | 3.1 |
| 3.3 *Settings → Privacy*: requests, what is held and why, outside connections, protections. DESIGN gets its section first | 2.1, task 57 |
| 3.4 The support file | 0.4 |

## 4. When members and children are there

| Step | Waits for |
| --- | --- |
| 4.1 Restricting what is shown, safeguarding tasks, children's requests, except what a guardian asks for under 0169, which comes with 0157 (step 2.1) | The safeguarding design (#202) |
| 4.2 Consents and messages | 0148 to 0151 |
| 4.3 History and requests in the member app | ROADMAP Stage 10 |
| 4.4 Check-in stations without a connection | Check-In's design (Stage 10A) |
| 4.5 Chat, end-to-end | Stage 8 |

## 5. Hosting

| Step | Waits for |
| --- | --- |
| 5.1 A trial: a sealed machine that gets a church's key after proving its release, with invented people | Interest in hosting |
| 5.2 A trial: hosting only the way in, backups and updates for a church's own computer | The same |
| 5.3 ADR 0158, with the results, and an answer for each row of "whose hands may be on what" ([design §11](design-and-threat-model.md#11-hosting-outline-of-adr-0158)) | 5.1, 5.2 |
| 5.4 Releases anyone can rebuild and compare, with a public list | Useful for everyone. Not needed before 5.3 |
| 5.5 An outside security review, and a lawyer | 5.3 |

## Beside all of it

- **A process for each module** (#400): removes the largest remaining risk, and is needed before strangers' modules. After
  1.0, as decided. New contracts between modules pass plain data, so that they still work then.
- **Every module, from its first version:** declares, exports, erases, names its tasks. Signage, Announcements and Calendar
  keep no records about people. When 0156's manifest version comes, each says that people may appear in its content, in its
  next ordinary release.

## What needs which decision

| Can begin | Once this is accepted |
| --- | --- |
| 0.2, 0.3 | Built, for 0.2.15 |
| 0.4 to 0.6, 2.6 | 0154. **Accepted** |
| 1, 2.3 | 0155, and 0156 for 1.2 and 1.5. **Both accepted** |
| 2.1, 2.4, 2.7, 2.8 | 0157, and 0177 for 2.3 and 2.4. **Both accepted** |
| 4.1 | #202 |
| 5.3 on | 0158 |
