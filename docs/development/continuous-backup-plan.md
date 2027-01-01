# Plan: changes reach the backup within seconds

Builds [ADR 0167](../architecture/decisions/0167-changes-reach-the-backup-within-seconds.md). Written 2026-12-30. Nothing of it is built yet.
Each release is started and approved by the maintainer. This plan approves none.

**The rule:** every transaction reported as backed up can be recovered after the primary server is gone, if the backup storage and the recovery
kit are still there. A counterexample blocks the release, whatever else is in it.

## 1. What comes when

| Release | What a church gets | What stays hidden until then |
| --- | --- | --- |
| **0.2.15** | *Back up now*, and *Try again* when a backup failed | — |
| **0.2.16** | The whole database within seconds, with its state on the Backups card, and a restore up to the last second | The words "backed up" for the continuous copy appear with the release's last pull request, not before |
| **0.2.17** | Files as they come, and "Saved. All 214 gifts are backed up" in modules | The files' line on the card |
| **0.2.20** | Going back to an earlier moment within seven days | The choice on the restore page |

If 0.2.16 gets too large with the new look and the public address, it is split and the numbers after it move (ADR 0160 §1). Nothing in 0.2.16 waits for this
work, and this work waits for nothing in it. Two things are fixed: before Stage 2.5b's inventory, and before any real person's information.

## 2. What has to be there first

| Needs | Why | Where |
| --- | --- | --- |
| 0.2.14 is published | No push to Core before that | The coordinator says when |
| Labels in the Compose file: when a service stops and starts around an update | 0.2.15's installer is the one that brings in 0.2.16's copier, so it has to know them already | ADR 0152's server part, **in 0.2.15** |
| The roles of ADR 0153, and Doctor's list of them | The copier's login needs a place there, or nobody would notice another one with `REPLICATION` | 0.2.15 |
| Tasks 50 and 51 | Which tables are written anew, what a restore repeats, and no statistics on the columns with keys, from the beginning | 0.2.15 |
| An order for `ekklesia-install` in 0.2.16 | ADR 0161's part changes `maintenance due`, the units and `compose.yaml` too | Agreed with the release plan's thread before either starts |
| One version of the module contracts | The backup mark comes beside ADR 0156's manifest change (53a) | 0.2.17, with the privacy and encryption threads |
| Somebody at the church's storage, for an hour | To pull its plug (§6, A1) | Before real use |

## 3. The pull requests

Each is small enough to review in one sitting, starts from `main`, has its own tests, and changes nothing people see unless it says so.

### 0.2.15

**15-1. "Back up now" (#429).** Two directories, asked and told, as the setup opener has them. A path unit starts the nightly's own unit, so there is one lock and never
two backups. What was asked for stands in *told*, where the Dashboard reads it too. The file leaves *asked* before anything can refuse. The night's slot isn't used up. Every run says that it is under
way. On the card, and on the Overview when the last try failed or the first backup is late; not when only the *check* failed, because another
backup isn't the answer then. Since when the first backup is due is recorded, or nobody could say that it is late. "Under way" ends with the backup,
not with the certificates and the check that follow it. A server that isn't in charge gets an answer in words. The nightly's unit gets `StartLimitIntervalSec=0`, as
the others behind a path unit have it: otherwise a few quick starts would keep the night's timer from starting it too. For the platform's owner, recorded in the
audit, no second sign-in.
*Proof:* two people press at once, one backup runs; pressed while the nightly runs, it is one backup, and the card says so; pressed during a module change, it waits
and runs; the night's backup still runs, also after many presses; a file that can't be read doesn't start the unit for ever.

### 0.2.16

| # | What | Owns | Proof beside the usual |
| --- | --- | --- | --- |
| **16-1** | The ADR and this plan, their rows in the release table, the new requirement and condition in the Stage 2 plan (§5) and the privacy plan, cross-references. It also settles that the journal of erasures comes with task 48a in 0.2.22, because the two plans said different things | Documents only | — |
| **16-2** | **The format:** writing and reading, no database, no network | `core/src/backup/changes/format*` and a page that describes it byte by byte | §5, D1 to D6. A second reader, written only from the page, reads the same files |
| **16-3** | **Storing:** append, flush, read back, turn, ending a writer, the next one. As a process of its own | `core/src/backup/changes/store*`, `scripts/test-backup-share-host.sh` | §5, S1 to S15, on SMB 3 with a storage that loses its power |
| **16-4** | **The login:** role, password, `pg_hba.conf`, Doctor, PostgreSQL's settings (`wal_compression`, `wal_keep_size`, `max_wal_size`, `wal_sender_timeout`). No `UNLOGGED` table in a migration | `deploy/scripts/provision-database.sh`, `core/src/database/provisioning.ts`, `deploy/postgres/` | The login can read no table over SQL. Another role with the right is reported |
| **16-5** | **The copier:** replication, looking back, chains, starting points, the state it publishes | `core/src/backup/changes/copier*`, `deploy/compose.yaml` | §5, P1 to P8 |
| **16-6** | **The server's part:** key and stream, the amount of log that is kept, thinning out, who needs a section, the proof of an erasure, the list of sections, existing installations | `deploy/ekklesia-install` | §5, R1 to R12, B6, B12 to B14 |
| **16-7** | **The way back:** the order of a takeover, closing the old stream, replaying, handing over; what is repeated after a restore; the nightly and weekly checks | `deploy/ekklesia-install`, `core/src/backup/` | §5, B1 to B14 |
| **16-8** | **Updates and module changes:** the table for the marks and who writes them, the trial without a copier, going back | With ADR 0152's thread | §5, U1 to U8 |
| **16-9** | **Evidence and words:** Core's own answer to "is it backed up", the card, the Overview, Doctor, the audit | `core/src/diagnostics/backup-state.ts`, `surfaces/shell/src/browser/system-copy.ts`, `apps/api` | §5, E1 to E7. Pictures on a phone and a computer, for the maintainer, before it is built |
| **16-10** | **The whole of it:** the trials in §5 that need everything, a long run, sizes and times written down | `scripts/test-continuous-backup*.sh` | §5, all. Turns the words on |

16-2 to 16-4 can be built at the same time. 16-5 needs them. 16-6 and 16-7 follow one another, because they share a file. 16-9 can begin with made-up states.

**Independent review.** 16-2, 16-3, 16-5 and 16-7 are reviewed for security and correctness by somebody who built none of it, from the ADR and the page about the format. The question for
the review is one: *how can this say "backed up" and be wrong?* Its findings and what became of them stand in the pull request. It doesn't replace the maintainer's approval.

### 0.2.17

| # | What | Proof beside the usual |
| --- | --- | --- |
| **17-1** | **Try the transfer first:** single files into the data repository with the tool of today, within a minute, 4 GB in one file, cut off in the middle. If it fails, the ADR's §14 goes back to the maintainer | Numbers in the pull request |
| **17-2** | **Every stored version is known:** Core's storage records it in the transaction that uses it. For files from before, once, in the background | F1, F2 |
| **17-3** | **The transfer** and the files' own state | F3 to F5 |
| **17-4** | **After a restore:** there, an older version, missing, unknown, with names | F6, F7 |
| **17-5** | **The contract for modules:** a mark in the transaction, an answer later. In the SDK, the template, the guide | E8, E9 |
| **17-6** | The files' line on the card, and what an import says | Pictures first |

### 0.2.20

Part of Stage 2.5b, planned in detail when that begins.

| # | What | Proof beside the usual |
| --- | --- | --- |
| **20-1** | **The list, and the step** that repeats what was taken back. It covers all that exists in 0.2.20, for the newest point, a nightly run and an earlier moment. Tasks 48 and 48a add their part in 0.2.22 | G1 to G4 |
| **20-2** | **The choice on the restore page,** with the moments that are never offered | G5, G6. Pictures first |

If 0.2.20 gets too large, 20-1 stays before activation (0.2.21), because real people's information waits for it. Only 20-2 could move, and that is the maintainer's decision.

## 4. Every requirement, and where it is met

The maintainer's ten groups of 2026-12-30.

| | Requirement | ADR 0167 | Built in | Proven by |
| --- | --- | --- | --- | --- |
| 1 | A part of Core, for every module, extending what exists | §1, §14 | all | A module that knows nothing of it gets its rows back (B1) |
| 2 | Health and visibility; four protections kept apart; no word about a copy outside the building that nobody checked | §13 | 16-9, 17-6 | E3 to E7 |
| 3 | "Backed up" only with evidence; one contract; never a repeated operation | §3, §4 | 16-3, 16-5, 16-9, 17-5 | E1, E2, E8, E9, S1 to S15 |
| 4 | The primary never suffers; own guard for the disk; a gap is never bridged | §6, §8 | 16-5, 16-6 | P1 to P8, R1 to R12 |
| 5 | Encrypted before it leaves; no nonce twice; damage is found; erased stays erased; not 0155's copy; no way in for anybody | §2, §5, §9, §10, §16 | 16-2, 16-6, 16-7 | D1 to D6, R4 to R12, B5, B6, B11 to B14, P6 |
| 6 | Files have a state of their own | §14 | 17-1 to 17-4 | F1 to F7 |
| 7 | One way back; the newest point; what may be missing; an earlier moment judged; two different times | §11 | 16-7, 20-1, 20-2 | B1 to B14, G1 to G6 |
| 8 | Storage set up once, nothing else to do; existing installations by the usual update | §1 | 16-6 | R1, U1 |
| 9 | The list of failures; a real encrypted share; the church's storage; a false "backed up" blocks | *Verification* | 16-10 | §5 and §6 |
| 10 | ADRs amended in the open; an independent review; Core first; small pull requests | *Amends* | 16-1 | §3 |

## 5. The tests

*Where:* **P** every pull request, **N** every night on virtual servers, **H** by hand on real devices. A test marked **✗** also runs once against a version that does it wrong on purpose,
and has to fail there.

**The format**

| | What happens | What must be true | |
| --- | --- | --- | --- |
| D1 | One bit changed, a file or piece cut, missing, doubled, swapped, or from another installation, claim, stream or file | Found each time. Not one wrong byte is handed on | P ✗ |
| D2 | The end is missing, or everything was put back to an older state | The restore says up to when it goes and that more can't be ruled out | P |
| D3 | 10,000 writers with one key, also with the same number. One writer goes on twice from the same state with the same random numbers and writes other content | No key and nonce come twice with different content | P ✗ (a counter alone) |
| D4 | Random rubbish in place of a file | Refused, in bounded time and memory | P |
| D5 | Files written by the version before | Can be read | P, from the second version on |
| D6 | The storage's files are searched for a known text, a known key, and names | Nothing readable. Sizes and times can be seen, and the page says so | P |

**Storing, on a real SMB 3 share with encryption required**

| | What happens | What must be true | |
| --- | --- | --- | --- |
| S1 | The storage loses its power at random moments, 200 times, with ext4, XFS and Btrfs | Every confirmed piece is there | N ✗ (without a flush; with a storage that ignores it) |
| S2 | Written, power lost, storage back, connection back, *then* the flush | Nothing is confirmed that isn't there | P ✗ (without reading back) |
| S3 | The network goes and comes back, also in the middle of a piece | Waiting, then on in a new file. Nothing twice, nothing missing | P |
| S4 | The storage is full, and has room again | The same. The server doesn't notice | P |
| S5 | The storage never answers | The process ends within a minute, the service can be stopped, and the server can restart | P ✗ (writing through the server's cache) |
| S6 | Two servers, one stream: each is held before each of its calls while the other runs through | No confirmed round is missing from what the new one read. The old one confirms nothing after that | P ✗ (looking for a newer claim instead) |
| S7 | A copier starts again, or begins a new stream, exactly while another server takes over. Also under a claim that has no stream yet | It never begins, or what it confirmed is read | P ✗ (without the next number; without the next stream's first number; with a copier that skips a taken number) |
| S8 | Two clones with the same claim. Also one that was copied with its memory at any step of a round, and both run at the same time | One goes on, the other stops and says so. They don't end each other in turns, and nothing confirmed is written over | P ✗ (without a name for the round; one name for all rounds; content fixed after the name was taken) |
| S9 | The storage loses its power right after a new writer began behind an old one | What the new one built on is still there | N ✗ (without flushing the old file) |
| S10 | The storage loses its power right after a number was taken | It is still taken | N ✗ (a directory without a flushed file in it) |
| S11 | The models of all orders (a takeover, a new stream, a machine copied with its memory, a power cut at any step, thinning out), with the real calls' names | None wrong, and each wrong version is found. Whoever takes over, or thins out, always comes to an end alone | P ✗ |
| S12 | The share isn't mounted, or without encryption, or is another one | Nothing is written, not even on the server's own disk | P |
| S13 | A writer dies for good at each step of a round, also **with its turn taken**, and its server is cut off without closing its connection | The server that takes over ends it within a handful of calls and reads every confirmed round. It waits for nothing but the storage | P ✗ (a turn that is never taken away) |
| S14 | **The storage loses its power between taking the turn and giving it back,** and at each step of ending a writer, with ext4, XFS and Btrfs. The writer is dead, slow, or goes on | Nothing confirmed is missing. The takeover comes to an end. A mark, or a file, that comes back empty or with something else is replaced | P with ext4, N ✗ (a mark that isn't flushed, or not read back, or is somebody else's) |
| S15 | An old writer is held before each of its calls and goes on after the takeover: at once, after another power cut, and after its stream was removed weeks later. The storage answers "removed" to giving its turn back, although a directory lies there | It confirms nothing, and changes nothing that anybody reads | P ✗ (its mark was removed before its stream) |

**The copier and PostgreSQL**

| | What happens | What must be true | |
| --- | --- | --- | --- |
| P1 | The server is destroyed at random moments under load, 100 times | Everything reported as backed up comes back | N ✗ (confirming what was only received) |
| P2 | The copier is killed at each step of a round and of a starting point | It goes on, or begins a new chain. Never a gap that nobody mentions | P |
| P3 | A starting point is cut off | The one before counts. The remains are removed | P |
| P4 | The changes that the copier asks for were already removed | "Not protected since …" at once, a new chain by itself | P |
| P5 | The server is put back to a snapshot, the copier starts at once, or only after more was saved than before | Noticed both times. A new chain, and the old one can still be chosen | P ✗ (without looking back) |
| P6 | The same with the machine's memory, so that the copier wakes up in the middle | Nothing stored later is written over, and no key and nonce come twice with different content | N ✗ (without looking before each write) |
| P7 | Identity, timeline or PostgreSQL's version change | A new stream or chain as the ADR says | P |
| P8 | A database of 10 GB, an import of 500,000 rows, an hour of steady work | Saving isn't slowed measurably. The delay, the room and the times stand in the document | N |

**The server's part**

| | What happens | What must be true | |
| --- | --- | --- | --- |
| R1 | An installation of 0.2.15 with backups is updated | It copies by itself. Nobody was asked anything. The kit is the old one | N |
| R2 | The storage is away until the kept amount is used up, with a small disk | The disk never gets full, people go on working, the copy says that it is broken and comes back by itself | P ✗ (a replication slot) |
| R3 | **The timer is switched off, and more is written than fits between two of its looks:** ten times the kept amount, at the highest rate the machine can do. The copier is gone, slow, or hangs with its connection open, also in the middle of a starting point | At every moment the log is no larger than PostgreSQL's own need since its last checkpoint, plus the amount, plus one file. The database goes on | P ✗ (a slot with `max_slot_wal_keep_size`, whose copier hangs) |
| R4 | A week goes by (with the clock set), with a copier that never stopped, a broken chain and a stream of an older claim | Exactly what is too old goes, those two as well. No file is left that holds older changes. Everything kept can be restored | P ✗ (one file across starting points) |
| R5 | Somebody needs a section: another server, a restore, the automatic check, a hold. Or the storage doesn't answer | It isn't removed, nor anything in it. When nobody needs it any more, it goes the next night | P ✗ |
| R6 | Thinning out finds other files, links, or another installation's directory | It doesn't touch them | P |
| R7 | A key may be known to somebody and is replaced; a claim changes | A new stream with a new key. The old one can be restored until it goes | P |
| R8 | A server that is no longer in charge, or a clone, wants to thin out | It removes nothing that the one in charge keeps | P ✗ |
| R9 | **Thinning out is held before each of its calls. Meanwhile another server takes over, a restore begins, or a hold is placed. Then it goes on,** at once or weeks later | Whoever could put its file there finds the whole section, always. Whoever couldn't is told, and takes another one | P ✗ (asking the claims and the holds first, and then removing) |
| R10 | The same, the other way round: who needs the section is held before each of its calls | The same | P ✗ (relying on its file before it was read back) |
| R11 | The storage loses its power during R9 and R10, with ext4, XFS and Btrfs | The same. Thinning out comes to an end, and never leaves half a section that somebody relies on | P with ext4, N ✗ (without the file in the directory's place; without reading it back; with somebody else's taken for the own one) |
| R12 | There is too little room for the smallest amount, at the start or later. The server's clock jumps by years | The copy steps back and says so, and the nightly backup goes on. No save is refused. Because of a clock nothing is removed | P |

**The way back**

| | What happens | What must be true | |
| --- | --- | --- | --- |
| B1 | A new machine, only the storage and the kit | The database up to the last confirmed second, with a module that knows nothing of backups | N |
| B2 | The newest chain is damaged at its beginning, in the middle, at its end | What can be read up to there is offered, with its time, beside the nightly run | P |
| B3 | The old server still runs and still copies. Something came after the restored database was checked. That last part can't be read | S6's and S7's rules, through the real page. It is brought up to the end and checked again. If it can't be read, the restore goes on and says since when changes are missing | N |
| B4 | The restore is cut off at each step | It goes on, or begins again. The storage is as it was | P |
| B5 | A key was destroyed, and then the newest point is restored, or the point before a change, an older chain, or a nightly run | It stays destroyed, if the copy had it, also if only the decision was in the copy and not yet the ledger's entry. A hold placed after the chosen moment keeps its key, and one lifted after it stops nothing. An entry that another installation wrote destroys nothing. If the end or the anchor from elsewhere is missing, a person is asked | P ✗ (the ledger, and the holds, from the restored point) |
| B6 | **The rehearsal with a real PostgreSQL:** a key is destroyed and its table written anew at random moments before, during and after a new change file and a starting point, with checkpoints that take their time, a dump that runs, and `ANALYZE`. At least 50 times | Whenever §10 says "gone", the key is in no stored byte, looked for in the raw bytes of the starting point and its changes (values that can't be compressed, `wal_compression` off), and not in `pg_stats` of the restored copy. Otherwise it says "pending" | P ✗ (a rule by times; without writing anew; with a dump open; with statistics on) |
| B7 | The key of the stream isn't in the repository | Nothing was ever called backed up | P |
| B8 | The weekly check finds something wrong | The card and Doctor say so, and a new chain begins | P |
| B9 | The weekly check is killed in the middle | No readable database is left after the next run, and its end is recorded | P |
| B10 | Somebody chooses a nightly run although newer changes can be read | The page says what comes back and who has to look at it. Every session is ended | P |
| B11 | Something is deleted while the storage is away | "Deleted" at once. "Erased" only when the copy has it and the older sections are gone | P ✗ |
| B12 | The server dies while a key table is written anew, and a key is destroyed after that | The unfinished file is found in the starting point's own list. Doctor names it, and the erasure stays pending | P ✗ (only the positions) |
| B13 | A section can't be read, its list is missing, or it is kept by somebody | Every erasure it could undo is pending. "I don't know" is never "gone" | P |
| B14 | The change file begins in the same 16 MB as the table's new writing, before and after it. The starting point's checkpoint begins before it and ends after it | Pending in each case where one stored byte is older | P ✗ (only the starting point's position; only its time) |

**Updates and module changes**

| | What happens | What must be true | |
| --- | --- | --- | --- |
| U1 | An update that stays, one that is undone, one that is cut off at each step | The same chain goes on, and a restore gives exactly the running database | N ✗ (a copier that runs during the trial) |
| U2 | The changes are gone before the trial has ended | The update stays, a new chain begins | P |
| U3 | The server is lost in the middle of an update or a module change | The restore goes back to just before it | N |
| U4 | The server is lost some time after a change that was undone | Everything entered since then comes back | N ✗ (without the mark *went back*) |
| U5 | A starting point is asked for during a change, at night or after a gap. A change begins during a starting point | None is taken until the change has its end. The change waits, with a limit | P |
| U6 | Going back to a release without a copier | The kept amount stays as it is, the disk doesn't fill | P |
| U7 | The server restarts during a trial | No copier starts | P |
| U8 | The storage is away when an update begins | As 0152 has it: no restore point, no update. The copier doesn't hold it up | P |

**Evidence and words**

| | What happens | What must be true | |
| --- | --- | --- | --- |
| E1 | 32 connections save at once, a third without waiting for the disk | No position that Core uses is before the commit, checked against the log itself | P ✗ (a position from before the commit) |
| E2 | Long transactions, savepoints, one that is undone | Each is right on its own | P |
| E3 | Every state, on the card, the Overview and in Doctor | The three never disagree. Read aloud it makes sense without knowing PostgreSQL | P |
| E4 | The copier is dead, its state is old, unreadable or from another database | "Not known" or waiting, never backed up | P ✗ |
| E5 | The storage goes away and comes back | The page changes by itself, with the right time | P |
| E6 | The database is copied, files wait | Nobody can read that as "everything is safe" | P |
| E7 | Nobody said anything about a copy outside the building | The page says that it isn't known | P |
| E8 | A module asks and gets no answer in time | Its saved result stays, nothing is saved twice | P ✗ |
| E9 | A mark from before a restore | Right after it: waiting. After the first starting point: backed up | P |

**Files** (0.2.17)

| | What happens | What must be true | |
| --- | --- | --- | --- |
| F1 | A file is replaced, deleted, uploaded and given up | Each version has the right state | P |
| F2 | An upload is cut off between the storage and the database | No entry without a file, no file without an owner for long | P |
| F3 | The transfer is cut off, the storage is full | It goes on where it was | P |
| F4 | A file of 4 GB is on its way | The database and small files don't wait for it | N |
| F5 | A file is deleted while it is copied | Neither "missing" nor back again | P |
| F6 | The server is lost while files wait | After the restore, exactly those are named as missing | N ✗ |
| F7 | An older version is there, a file nobody knows is there, a hash is wrong | Each is called what it is | P |

**Going back** (0.2.20)

| | What happens | What must be true | |
| --- | --- | --- | --- |
| G1 | Everything on the list is taken back, one by one. Then the newest point, a nightly run, and an earlier moment are restored | Each stays taken back, before anybody can sign in | P ✗ (one entry of the list left out) |
| G2 | A migration adds a table that nobody put on the list, or a module doesn't say | The test fails. Going back isn't offered while that module is installed | P ✗ |
| G3 | What came after the moment: openings, audit, deletions | All of it is still in the history | P ✗ |
| G4 | The copy of the history was interrupted two days ago, and somebody goes back three days | The 72 hours go on where they were | P ✗ |
| G5 | A moment from before keyholders, before activation, before the owner became an administrator, before a break-in, or before the ledger of destroyed keys was started anew | It isn't offered, and is refused at the terminal too | P ✗ |
| G6 | A moment from before an update | The installed release opens it. None below the oldest allowed one starts | N |

**What a run costs.** The tests on every pull request use one share, one database and small sizes, and get at most ten minutes in a job of their own, beside the others. What needs machines
that die runs at night, on the same virtual servers as the setup's trials.

## 6. By hand, before a church relies on it

| | What | Who | When |
| --- | --- | --- | --- |
| A1 | **The church's own storage:** its plug is pulled ten times while a test writes to a folder of its own. Nothing of the church's is touched | The maintainer pulls the plug, a program judges | Before "ready for real use". Again when the storage is replaced |
| A2 | A restore onto a different machine, with the printed kit, up to the last second, from the page alone | The maintainer | With 0.2.16 |
| A3 | A day with the storage switched off, then on | The maintainer | With 0.2.16 |

**A storage that fails A1 can't be used for "backed up".** Ekklesia would say so, and the nightly backup goes on.

## 7. What it is done for

A release has this only when all of it is true:

- [ ] every test of §5 that belongs to it passes, and each ✗ was seen to fail against its wrong version;
- [ ] the independent review has no open finding that could make "backed up" false;
- [ ] the numbers for delay, room, and time to be back are measured on 10 GB and written down, the two times apart from each other;
- [ ] the kit of an older release restores up to the last second;
- [ ] System, Overview and Doctor were read by somebody who doesn't know PostgreSQL;
- [ ] the documents say what it doesn't protect against;
- [ ] the maintainer released it.

## 8. Open

| | | Who decides |
| --- | --- | --- |
| O1 | *Decided on 2026-12-30:* a church can go back to an **earlier moment** with Stage 2.5b (0.2.20 today), when "repeat what was taken back" covers everything it has to. The seven days are kept from the beginning | The maintainer |
| O2 | Whether 0.2.16 is split, if it gets too large. Recommended: backups in a release of their own, first. Then the web address, the new look and every later number move by one, the earliest real use included (0.2.22 becomes 0.2.23). The security fixes that are planned for 0.2.16 go with whichever comes first | The maintainer, when it is known |
| O3 | Which tables are written anew after an ordinary erasure, and how long that locks them | ADR 0157, with numbers |
| O4 | Under which login tables of modules are written anew. For the two key tables the ADR says: Core does it, under the API's login, with the right to maintain just these two | ADR 0157 |
| O5 | Whether files can go one by one with the tool of today | 17-1 |
| O6 | Whether the first installation's storage keeps its promise | A1 |
| O8 | How an unfinished file that a crash left in the database (ADR §10) is removed safely. Until then erasures stay pending while there is one, and a restore, which begins with a new database, ends it | 16-6, with the encryption thread |
| O7 | Whether the storage can write once and never delete. That is 0155's need, not this one's | Stage 2.5b |

## 9. Risks

| Risk | What is done |
| --- | --- |
| Our own code says "backed up" too early | One rule, wrong versions on purpose, an independent review, a weekly restore. The nightly run is there, in another format |
| The operating system's client for network storage has a fault | The same tests on each kernel that is supported (Debian 13, Ubuntu 24.04), reading back, a process that can be ended |
| The disk fills | A fixed amount that PostgreSQL itself holds to, no replication slot, tried at full speed and on a small disk |
| The storage's client answers wrongly after a power cut: old content from its cache, errors for minutes | Nothing counts before it was read back past the cache. What comes back different is written anew, never tried again as it is |
| PostgreSQL's next major version changes the log | The stream names the version. The nightly dump doesn't depend on it |
| It gets too large for one release | 16-2 to 16-8 change nothing people see and can lie in a release unused |
