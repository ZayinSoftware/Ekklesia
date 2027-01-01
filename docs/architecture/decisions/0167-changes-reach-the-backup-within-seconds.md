# 0167: Changes reach the backup within seconds, and "Backed up" is only said with proof

- Status: Accepted on the maintainer's approval of the pull request that adds it. Nothing is built before
  that. It records the maintainer's decisions of 2026-12-30:
  - **00:53 and 01:25 UTC:** the direction, with ten groups of requirements: the whole database is copied
    continuously; Ekklesia keeps working while the backup storage is away, and says what isn't backed up;
    "Back up now" comes with 0.2.15, the database with 0.2.16, files and a confirmation for modules with
    0.2.17;
  - **02:46 UTC:** going back to an earlier moment comes with Stage 2.5b, 0.2.20 today.
- Amended by [0179](0179-a-copy-outside-the-building-follows-through-the-day.md) (2026-12-31), once it is built: §3, where the backup storage is
  in the same machine, "backed up" waits for a copy outside; §9 and §16, that copy and what goes there; §13, its line is
  measured, no longer only reported.
- Date: 2026-12-30
- Tracking: #429 ("Back up now")
- Amended by [0177](0177-a-withdrawal-outlives-the-server.md) §5 and §6 (2026-12-31), once it is built: §11, repeating what was taken back runs after every way
  back, and the old server's own disk can show what was still waiting.
- Amends (each keeps its text and has a cross-reference to this ADR):
  - [0102](0102-stage-2-5a-installation-and-operational-setup.md) §3: one more service and login that the
    installer looks after; §11: beside the nightly run there is a continuous copy, and **one directory is
    thinned out without an operator, an exception to attended pruning (§9 below)**; §12: one more key, kept in
    the data repository; §15: what a restore begins with;
  - [0081](0081-encryption-keys-deletion-and-retention.md) §9: when a physical copy counts as free
    of a destroyed key; when the ledger inside a restored database counts; what a legal hold does to a backup
    (§9, §10);
  - [0084](0084-database-roles-migration-authority-and-module-trust.md) §1 and
    [0153](0153-a-database-user-for-each-module.md) §1: one login that has `REPLICATION` and nothing else
    (§2), and for the API's login the right `MAINTAIN` on exactly two tables, those of the keys (§10);
  - [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md) §9 and §10: what the Dashboard says about
    backups, *Back up now*, and what a restore offers first (§11, §13);
  - [0136](0136-one-installation-in-charge-move-cancel-and-return.md) §4: right after its claim, a server that
    takes over closes the old one's copy and looks once more whether something came after (§7);
  - [0143](0143-modules-are-installed-from-the-dashboard.md) §5 and
    [0152](0152-the-platform-is-updated-from-the-dashboard.md) §5 to §7: a change of modules or of the
    platform is marked in the copy; the copier isn't there during a trial; the room a trial needs counts the
    changes that are waiting (§12);
  - [0080](0080-security-audit.md) §3: new actions (§13);
  - [0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md) §1: four additions to its releases, and
    one more condition before real people's information goes in (§11).
- Leaves unchanged:
  - the nightly backup, its three repositories, its weekly check, and the anchors (0102 §11, §14);
  - **the one recovery kit** (0135 §7). It opens the continuous copy too, and nobody has to print a new one;
  - how the storage is mounted and what it must offer (0103);
  - what still has to be proven before a church relies on an installation: Stage 2.5a's proofs, on the
    church's own storage, with published releases and a real restore (0102, 0137 §2). This ADR replaces none
    of them;
  - one server in charge, decided by claims and never by a clock (0136 §1);
  - the shape of a platform update, its restore point and its decision (0152);
  - **[0155](0155-every-opening-is-recorded-and-people-can-see-it.md).** This is not the protected copy of the
    history of openings (§16).
- Related: [0106](0106-dependencies-decide-order-not-a-pull-request-limit.md),
  [0139](0139-large-uploads-in-pieces.md), ADRs 0157, 0161, 0162, 0163 and 0168 (not written or not accepted
  yet), PRINCIPLES §17A and §17B.

## Context

Backups are made once a night. A server that dies at 23:00 takes a day with it. For some information that is
unbearable: a church that counted the offering on Sunday and lost the server on Sunday evening can't count it
again.

Making the nightly run hourly doesn't solve it. It leaves up to an hour, reads the whole database each time,
and grows a repository that only an operator prunes. Copying "important" tables doesn't either. What belongs
together would come back from different moments, and each module would have to be right about what is
important.

PostgreSQL already writes every change to one ordered log before it calls a transaction committed. A copy of
that log, taken as it is written, holds everything, in order, for Core and for every module, without any of
them doing something for it.

**What people need from this is not speed but truth.** A "Backed up" that isn't true is worse than none,
because somebody throws away the paper because of it. Most of this decision is about when the word may be
used.

## Words used here

| Word | Meaning |
| --- | --- |
| **Change log** | PostgreSQL's write-ahead log (WAL) |
| **Copier** | The one service that reads the change log and stores it, encrypted, on the backup storage |
| **Starting point** | A complete physical copy of the database, taken while it runs. Changes are replayed onto it |
| **Stream** | Everything the copier of one installation, under one claim, stores for one database: its own directory and its own key |
| **Chain** | A starting point and the changes after it, without a gap. Only a chain can be restored |
| **Section** | A starting point and the change files up to the next one. What is kept, needed or removed is always whole sections |
| **Writer** | One file of a stream, and whoever writes it. A new run of the copier and a new starting point each begin the next one. Writers are numbered |
| **Position** | A place in the change log (LSN) |

## Decision

### 1. A part of Core, and one backup system

- **It belongs to the platform.** Every table of Core and of every module is covered because it is in the
  database. A module does nothing for it, can't leave itself out, and has no mechanism of its own. It isn't an
  option, and nothing about it is paid.
- **It joins the backups that exist.** The same storage, set up once, the same kit, the same page, the same
  way back. The nightly run stays as it is, and is the second, independent way back: a different format, read
  by different code.
- **All of the database** means every table that PostgreSQL logs. A table made `UNLOGGED` wouldn't be in the
  copy, so Core's migrations and the check of a module's migrations refuse one. There is none today.
- **Nothing new is asked.** An installation with a backup place gets it with the supported update. There is no
  setting, no environment variable, no second server and no command to learn.

### 2. The copier, and what it can reach

- **One small service** in the release's Compose file, from the same image as the API, with an entry point of
  its own. It loads no module. It runs without capabilities, with a read-only file system and limits on memory
  and processor time.
- **Its login has `REPLICATION` and nothing else:** no table, no membership, nothing owned. It can still read
  all of the database, because a physical copy is all of the database. So it is a login for this one service,
  its password isn't in the API's environment, and `pg_hba.conf` lets it in only over TLS and only for
  replication. Doctor knows it by name, reports any other role with that right, and reports a missing or wider
  one.
- **It reaches the database and one directory on the backup storage.** It has no route to the internet, no
  Docker, no access to the nightly repositories or their credentials, and no part of the recovery kit.
- **It writes only to the real backup storage.** Before each writer it checks its own mount as the backup
  service does (0102 §11): the recorded share, SMB 3, encrypted by the client. A directory on the server's own
  disk in its place is refused. Otherwise everything would be "backed up" onto the disk that is about to die.
- **Changes are encrypted in memory.** No readable change log, and no readable starting point, is written to a
  disk on the way.

### 3. When a change is backed up

A committed transaction is **backed up** when all of this holds, and Core says it at no other time:

1. **the position after its commit** is covered by what the copier has confirmed (§4);
2. the copier confirms a position only after it has, in this order, written the encrypted changes to its file,
   **past the server's own cache**, **flushed** the file on the storage, **read them back from the storage**
   and compared them, and **taken its turn** (§7);
3. there is a **starting point** that was stored completely, read back and authenticated, and the changes from
   it to that position have no gap (§6);
4. **the stream's key** lies in the data repository, which the recovery kit opens, and was read back from
   there;
5. all of it belongs to this database's identity, its timeline, and the claim that is in charge;
6. on this installation, a chain **was restored once** by the automatic check (§15). A backup that was never
   restored isn't one (0135 §9).

- **A flush alone isn't enough.** A round can be several writes. When the storage loses its power after the
  first, comes back, and the connection is made again before the next, the flush reports success and the first
  write is gone. This happened each of the three times it was tried, on an encrypted SMB 3 share. Reading back
  finds it: what is there after the flush either came from the storage's disk or was covered by the flush.
- **What neither finds** is a storage that says "flushed" and doesn't do it. Only pulling its plug shows that
  (§15).
- **What isn't covered yet is waiting, not failed.** The person's work is saved. Nothing asks them to enter it
  again.
- **An answer about the backup is never an error of the save.** Asking has a time limit, and "still waiting"
  is a normal answer to it. So no timeout can make anything repeat a committed operation.
- **If in doubt, it is waiting.** A state that is too old, unreadable, or from another database counts as
  nothing confirmed.

### 4. Which transactions a position covers

- **For everything together,** Core takes the list of transactions that are visible now
  (`pg_current_snapshot()`), and *after that* the position up to which the log is written
  (`pg_current_wal_insert_lsn()`). PostgreSQL writes a transaction's commit into the log before anybody can
  see it, so every transaction on that list is covered once the copy has reached that position.
- **For one transaction,** its number (`pg_current_xact_id()`, 64 bits) is kept in the row it writes. It is
  backed up when it is visible in a list whose position is confirmed. This costs no second write.
- **Never** a position read before the commit, and never the position up to which the server has *flushed*,
  read right after it: with `synchronous_commit = off` that one can be before the commit. Both were tried, and
  both are wrong.
- **One contract for modules** (0.2.17). In its transaction a module asks for a mark and keeps it in its own
  row. Later it asks Core about it, and gets *backed up* or *waiting, since when*. It never sees a position, a
  number of the log or the copier. An import says "Saved. All 214 gifts are backed up", and for a few seconds
  before that "Saved. Backing up".
- **A mark names the database it was made in.** After a restore into a new one, transaction numbers begin
  again. A mark from before counts as backed up once the new database's first starting point does, because the
  row itself is in it.

### 5. How it is stored

- **One directory for each stream,** beside the nightly repositories:
  `ekklesia-changes/<installation>/<claim>-<number>/`. Its key is random, 256 bits, made by the installer, put
  into the data repository **and read back from it before the first byte is written.** A new key is only made
  with a new stream.
- **One format, written down, with a version,** for changes and for starting points. A file begins with a
  header: installation, claim, stream, chain, database identity, timeline, PostgreSQL's version and image, the
  writer's number, the first position, and the hash of the file before it up to where it was read. Then come
  numbered pieces, each with its position and length.
- **Encryption with authentication** (AES-256-GCM, from the runtime's own library). Each writer draws 256
  random bits and derives a key of its own from them, the stream's key and the whole header (HKDF-SHA-256).
  **Each piece then gets a key that depends on what is in it:** a keyed hash of its place and its readable
  content (HMAC-SHA-256) is stored beside it, and the piece's key is derived from that. The nonce is the
  piece's number. A reader checks the hash again after decrypting.
- **So one key and nonce never come twice with different content.** After a retry, a restart, a restore, or on
  a cloned machine it is another writer. A machine that is put back to a snapshot *with its memory* is the
  same writer, with the same counter, and may even draw the same random numbers again. There, a counter alone
  gives away what both contents have in common (tried). With this rule only the same content gets the same
  key. The independent review judges this construction by itself.
- **A writer never continues another one's file.** After any error, the next one flushes the old file itself,
  reads it from the storage up to its last piece that proves itself, and begins there in a new file. Without
  that flush it could build on something that only lies in the storage's memory.
- **A reader hands nothing on before it is proven,** including a file's place after the one before it. It
  finds a changed, missing, doubled, swapped or foreign piece or file, and stops there.
- **What this can't find:** that the *end* is missing, or that the whole storage was put back to an older
  state. What is left is then a shorter, valid copy. The restore compares it with the nightly runs, the
  anchors and the claims, shows up to when the copy goes, and says that later changes can't be ruled out
  (0081's and 0155's own limits are the same).

### 6. Starting points and chains

- **One starting point each night,** after the nightly run, by the same copier, in the same format. It is
  complete when its last piece is stored, all of it was read back and authenticated, and the changes up to its
  end are confirmed. PostgreSQL checks its own page checksums while it is taken. Until then the one before
  stays in charge.
- **A new file first, then the starting point.** So no file reaches back over the starting point it belongs
  to, and what is too old can really go (§9, §10).
- **One that was cut off** counts as nothing. The next one ends its writer (§7) and removes it. None is taken
  during a change (§12).
- **A new chain begins** when changes are missing, when the last stored bytes and the database's own don't
  match, and when the database's identity or timeline changed. **A new stream begins** with a new claim, after
  a restore, after PostgreSQL's files were changed while it was stopped, for a new major version, and when a
  key may be known to somebody (0102 §15). The one before is closed first (§7).
- **Before a writer goes on, it looks back.** The database must not be behind what is stored, and the stored
  bytes before that position must be the same in the database's own log. At least the last 16 MB are compared,
  and PostgreSQL is told to keep that much. This finds a virtual server that was put back to a snapshot: the
  same identity, the same timeline, another history. Every commit carries its time to the microsecond, so two
  histories don't look alike.
- **A gap is never bridged.** The copier says since when changes are unprotected, takes a new starting point
  at once, and nothing is called backed up until that one is valid. The old chain stays, and a restore can
  still choose it.

### 7. One writer, and one server in charge

A claim decides which server is in charge (0136). A server that was replaced looks at the claims once a
minute. That is too late for "backed up": the new server may already have read the copy. **So no confirmation
depends on when somebody looked, or on a cache:**

- **To confirm a round, a writer creates its *turn*,** one name beside its file, exclusively, and deletes it
  again. Creating a name exclusively is decided by the storage alone.
- **To end a writer, one creates the same name as a directory and puts a mark in it,** a small file with a
  name of its own. The writer is ended once **that very mark was flushed and read back.** Somebody else's mark
  doesn't count, because nobody knows whether it was flushed. If anything of it fails, one begins again. From
  then on the writer can't create its turn, so it can never confirm again. Whatever it had confirmed was
  flushed before that, so whoever reads *after* ending it reads all of it.
- **A writer that died in its turn holds nobody up.** Its turn still lies there, and the one that ends it
  takes it away, at once, and without asking how old it is. That is always safe: everything the turn could
  confirm was flushed and read back before the turn was taken. A writer that is only slow, or wakes up later,
  finds its turn gone or a directory in its place. In both cases this writer is over. Its copier begins again
  from the start and asks the claims first. A server that takes over made its claim before it touched the
  turn, so the copier finds that claim and stops for good. Whoever takes over needs a handful of calls,
  whatever the writer does or doesn't do any more, and no waiting time decides anything.
- **The storage can lose its power at any of these steps.** Then a turn can be gone or back again, and a
  directory without a flushed mark as well. Nothing depends on that: a turn never stands for data that wasn't
  flushed, and a mark counts only once it was read back after its flush.
- **Nothing relies on the answer to giving a turn back.** A storage can say "removed" although a directory
  with a mark lies there by now, and leave it as it is (tried, each time). What ends the writer is that it
  can't create its next turn.
- **A writer exists only after the one before it was ended.** Its file's name is the next number, created
  exclusively. A new server ends the last writer and then takes the next number, as a directory with a flushed
  file in it, too. If a copier was faster, that writer is ended as well, and so on.
- **The same holds for streams.** A claim's streams are numbered without holes, and a new one exists only
  after the one before was *closed*: its last writer ended, its next number taken. So after closing the last
  stream, a new server also takes the first number of the one after it, and of the first one where the old
  claim has none yet. If the old server was faster, that stream is closed as well, and so on. After that, no
  writer of the old claim can begin anywhere.
- **A copier that finds its next number taken stops for good.** It never goes on to the number after it.
- **A mark stays as long as its stream,** and what closed the last stream of an old claim stays for good. They
  are a few small names. When all sections of a closed stream are given up (§9), it goes as a whole: its
  directory is moved away first, and emptied after that. So a writer that wakes up after weeks finds a mark,
  or no directory, and never a free name.
- **The order of a takeover** stays as 0136 §4 has it: the database is restored up to the end that is there,
  and checked. Then the new server claims, closes the old stream, and looks, past its own cache, whether
  something came after. Mostly nothing did, because the old server is off. If something did, the database is
  brought up to that end and checked again. The temporary PostgreSQL stays in recovery until then, so nothing
  is read twice. **If that last part can't be read, the restore goes on with what was checked,** and says from
  when on changes are missing.
- **The same rule covers a copier that starts again and a cloned machine.** One that was ended by its own
  claim, while it was running, stops and reports it. It doesn't start again by itself, or two clones would end
  each other in turns.
- **A machine that wakes up in the middle,** put back to a snapshot with its memory, doesn't notice that it
  slept, and the system connects the share again by itself. It could write over what is newer, also while the
  original goes on beside it. So every round has this order: what it will hold is fixed first; then the writer
  creates **the round's own name,** exclusively; then it looks, past the cache, whether its file still ends
  with its own last piece; and only then it writes. If the name is taken, or there is more in the file, it
  ends. The name is given back after the turn. Whenever such a machine was copied, the two can only write the
  same bytes to the same place, or one of them ends.

### 8. The church's work comes first

**The primary database never waits for the copy.** PostgreSQL's synchronous replication isn't used: it would
hold every save while the storage is away. While the copy is behind, PostgreSQL keeps changes for it.

- **How much it keeps is a fixed amount, and PostgreSQL itself holds to it** (`wal_keep_size`), whatever the
  copier does. It may be slow, hang, or be gone. The change log on the server is never larger than **what
  PostgreSQL needs without any copy, plus this amount, plus one file of 16 MB.** Time and speed don't appear
  in that. It was measured at 1.2 to 2 GB a second, with a copier that hung: at most the amount, to the
  megabyte.
- **Never a replication slot.** It would keep everything until somebody reads it. Its own limit
  (`max_slot_wal_keep_size`) acts only at a checkpoint, and that waits until the copier's connection has
  ended. With a copier that hung and was still connected, PostgreSQL couldn't clear up any more. The disk
  filled in seconds, **and the database went down** (tried). Without a slot, nothing can be left behind
  either.
- **The amount** is 2 GB. While the storage is away it is raised, to a quarter of the room that is free and at
  most 20 GB, and lowered again when the copy has caught up. An idle Ekklesia writes about 10 MB a day.
- **The reserve** is a tenth of the disk and at least 5 GB, and the amount never reaches into it: *free room
  and what is already kept, less the amount, is at least the reserve.* The reserve is for what PostgreSQL
  needs without any copy. Its own limit is set to 1 GB (`max_wal_size`) and isn't a hard one: at up to 2 GB a
  second it needed up to 1.7 GB.
- **The installation's timer looks every minute** at the free room and sets the amount. It only adjusts. If it
  comes late, or not at all, the last amount goes on holding. Whatever is written between two looks, the copy
  takes no more than the amount, and at least three quarters of the room that was free are for the church's
  own data.
- **If 2 GB are more than a quarter of the free room, or reach into the reserve, the copy steps back.** The
  amount becomes zero, the copier stops, PostgreSQL clears up, and the page says since when changes are
  unprotected and that the server has too little room. The nightly backup goes on. When there is room for
  twice as much, a new chain begins. **A save is never refused, and never waits, because of the copy.**
- **A copier that comes too late is told so by PostgreSQL:** the changes it asks for are gone. That is a gap
  (§6). The page says before that when half of the amount is used, and how long the rest will last.
- **A hanging copier doesn't keep PostgreSQL from stopping.** It is stopped first. If it can't be, PostgreSQL
  gives up on it after ten seconds (`wal_sender_timeout`). With the usual minute it took 58 seconds (tried).
- **A full backup storage** stops confirmations and nothing else.
- **A storage that doesn't answer can block a program for good.** Through the server's cache that happened:
  the program couldn't be ended any more, not even by the system's administrator, and such a one also keeps a
  service from stopping. So the copier writes past the cache (§3), and the part that touches the storage is a
  process of its own. When it is ended, the next writer begins.

### 9. How long it is kept, and who removes it

- **Seven days of changes,** and every starting point needed for them, so about eight days in all. Then the
  oldest starting point and the files that only it needed go. Broken chains and the streams of older claims go
  by the same rule. As long as no newer starting point can be completed, nothing goes, and it takes longer.
- **Most of this is in the nightly runs too, and for longer. Not all of it:** what is typed in and deleted on
  the same day never reached a nightly run. Now it is in the change files for those days. §10 says what can
  stay even longer.
- **The exception to 0102 §11:** backups are thinned out only with an operator there, and with the recovery
  key. **This one directory is thinned out every night without one,** by the installer's job on the server,
  not by the copier. Without it, the storage fills up, or the copy holds deleted information for good. The
  exception is narrow:
  - it asks the claims first, as a backup does. Only the server in charge thins out, and only streams of its
    own claim and of older ones. What may go is decided by the storage, though, and not by that look (below);
  - it reaches only files under `ekklesia-changes/` of this installation, by exact names. It never touches the
    nightly runs, the anchors, the keys or the claims;
  - it removes nothing unless a newer starting point is complete, checked, and covers what stays;
  - each removal is confirmed by looking again, and recorded.
- **Whoever needs a section says so on the storage, and the storage decides.** Who thins out may be held up
  between looking and removing, for minutes or for weeks. Meanwhile another server takes over, a restore
  begins, or a hold is placed. So nothing is removed because somebody looked. **Beside each section is one
  name that is either a directory or a file:**
  - **a directory: it is kept.** Whoever needs the section puts a file of its own in there, with who, since
    when and why, flushes it and reads it back, and puts a new one there if a power cut took it meanwhile.
    Only then may it rely on the section. The server in charge does it before a starting point counts, a
    server that takes over does it for every section it finds, before it closes the old stream, and so do a
    restore, the automatic check, and a hold that names a backup;
  - **a file: it is given up for good.** Who thins out takes its own file away and then the directory. **The
    storage refuses that while anything is in it.** Then it creates the same name as a file, flushes it, and
    reads back that very one. If something else comes back, or nothing, that name stands for nothing, and it
    makes a new one. Only after that does it remove data. Whoever comes later can't put anything in there,
    learns that the section is gone, and takes another one;
  - who thins out and wakes up later finds a directory that isn't empty, and removes nothing. If it had
    already given the section up, nobody can have relied on it since.
- **A restore that can't write there,** because the storage is full, may read all the same. It notices when
  something is missing, because it proves every piece, and then takes another section.
- **Whoever set a file there takes it away.** The server in charge may remove those of older claims, and its
  own checks' that a crash left behind. No other one, however old: a restore on another machine that was given
  up is shown by Doctor, and a person ends it. Until then every erasure it could undo says "pending".
- **How old a section is** is taken from the times of the starting points and from the storage's own times for
  them, and both have to agree. A server whose clock jumps removes nothing.
- **Removed isn't gone.** The storage's own snapshots, which 0102 §13 asks for, a recycle bin, or a copy
  outside the building can still have it. Such copies are declared with how long they keep things, or as
  *unknown*, and then an erasure can't be verified (0081 §9).
- **It gives nobody new power.** Whoever is `root` on the server can delete this directory today (0102 §13),
  and only the storage's own snapshots protect against that. This ADR doesn't change it.
- **The backup inventory** (0081 §9, Stage 2.5b) counts each chain as a backup of the database. Until it
  exists, a list with the same fields is kept on the server and beside the stream: what it is, from when to
  when, when it ends, which versions of the root key it needs, which other copies the storage makes of it,
  what §10 has proven about it, and that its removal was confirmed. An entry exists **before** the first byte
  is stored, and a chain that is still written always counts as holding everything. A database that was
  restored for a check is in it too, with its end.
- **A legal hold keeps a backup only if it names it.** A hold protects what is live, and needs no backup for
  that. One is kept only when what is held is gone from the database and stands nowhere else. While it is
  kept, each erasure it could undo says "pending". It is a file in that directory, and counts for the backup
  only once it is there. Until task 47 builds holds, one that is set on the server does it, with a reason from
  a short list. No free text: 0081 §8 encrypts what is written about a hold.

### 10. What was erased stays erased

**A physical copy holds more than a dump.** `pg_dump` writes rows. A starting point copies pages, and a page
can still hold the bytes of a row that was deleted, until PostgreSQL writes over them. It was tried: a
destroyed key was still in a starting point that was taken *after* its destruction. So 0081 §9's "backups
taken before the deletion was committed" isn't enough here:

- **That a section is free of a destroyed key is proven from the section itself, never from a time.** A copy
  whose recorded beginning was *after* the destruction still had the key, because the changes it needs began
  before (tried). All of this has to be true:
  1. the key tables were written anew (`VACUUM FULL`) after the destruction, no old row was left, and Core
     noted the change log's **position** after that;
  2. **the starting point begins at or after that position.** What counts is where PostgreSQL begins to replay
     it, its checkpoint's own position, as it stands in the stored starting point;
  3. **the first byte of the section's change files is at or after it too.** They begin at a byte, not at a
     segment. PostgreSQL begins a new segment for each starting point, so nothing from before is needed;
  4. **the starting point holds no file that the database doesn't know.** A server that dies while it writes a
     table anew leaves an unfinished file behind. PostgreSQL never removes it, and it is in every later copy.
     It was tried, and a key destroyed later was in it, although 1 to 3 were true;
  5. identity and timeline are the ones that the position belongs to.
- **It is read from the stored files,** after they were read back and authenticated, by the server's job, and
  noted with the section's hash. **The erasure is done when every section that is left was proven,** and the
  others are gone. Until then, and whenever something can't be read or isn't known, it is *pending*.
- **An unfinished file is named by Doctor,** and erasures stay pending while it is there.
- **Core writes the two key tables anew itself,** right after a destruction, under the API's login. That login
  gets the right to maintain exactly these two tables, which lets it read or change nothing it couldn't
  before. **It counts only when PostgreSQL reports that no old row was left.** While an older transaction is
  open, such as a running `pg_dump`, the destroyed key is copied along (tried), and Core tries again later. If
  it isn't done by the night, the starting point is taken all the same, and the erasure stays pending.
- **PostgreSQL's own statistics keep samples of every column.** A destroyed key was still there after its
  table had been written anew (tried). So the columns that hold wrapped keys have statistics switched off from
  the beginning (tasks 50 and 51).
- **"Deleted" is said at once, as today** (0081 §8), also while the storage is away. Only *erased* waits until
  the copy has the destruction's entry, by §3's rule, and the older chains are gone.
- **A limit, stated plainly:** the same is true for every deleted row that was never encrypted. Its bytes can
  stay on the server's own disk and in new starting points for longer than seven days. Nobody sees them in
  Ekklesia. Somebody who has the storage *and* the recovery kit could find them. ADR 0157 names the tables
  that are written anew after an erasure, when, and by which login. Until then, nothing may say that such
  information is gone from the backups because it is old.
- **Whatever is restored, the ledger of destroyed keys comes from the newest end that can be read.** Going
  back to just before a change (§12), to an older chain or to a nightly run must not bring back a key that was
  destroyed after that. So the newest end is read first, and what it says about destroyed keys, about
  deletions that wait or are already decided, and about holds is taken along. Core finishes that before it
  reads anything. **A destruction that was decided goes on,** also if its entry isn't in the ledger yet. For
  the others the holds of the newest end count, not those of the moment that was chosen.
- **Core checks every entry itself,** wherever the ledger comes from, and applies none that this installation
  didn't write. ADR 0168 says how it tells.
- **The ledger** in the restored database counts as a copy if the changes up to there are whole,
  authenticated, and belong to this installation's claim, **and** it reaches the newest audit anchor that is
  kept **somewhere else than on this storage.** Today's anchors lie on the same one, and putting it back to an
  older state takes both back. Without an anchor from elsewhere, 0081 §9 goes on as it stands: a person is
  asked, and what may be missing is recorded. **Once encryption is in use, that is nearly every restore onto a
  new server,** until the key-set backup exists (Stage 2.5b).
- **After every restore, the keys in use are replaced** before anything new is encrypted, except lookup keys.
  Another server may still use them.

### 11. Getting everything back

- **One way back.** The restore page and `ekklesia-install restore` do what they do today (0102 §15, 0135
  §10). New is only where the database comes from: the starting point and its changes are replayed in a
  temporary PostgreSQL of the recorded version, on the machine that is being restored and without a way out.
  **Its content is then handed over as a dump, into the same step as today.** So a restored installation gets
  no old password, no old role and no foreign database, as before.
- **The newest point is offered first,** with its time, and what may be missing after it. A nightly run stays
  one tap away. If the copy can't be used, the page says why and offers the newest nightly run.
- **Every session is ended,** whichever way is chosen.
- **A move** still restores the run that its claim names (0136 §3). Nothing changes there.
- **Never the middle of a change.** If modules or the platform were being changed when the server died, the
  restore goes back to just before that change began (§12).
- **An earlier moment** within the seven days is possible with the same steps. The maintainer decided that it
  is offered with Stage 2.5b (0.2.20 today), and not before. Going back takes back more than mistakes. **It is
  offered only when one step, "repeat what was taken back", does all of that again before anybody can sign
  in,** and keeps what came after the moment, so that going back can't clear a history. This ADR reserves that
  step. In 0.2.16 it covers the destroyed keys (§10).
- **What that step repeats is a list in Core,** not something to remember: destroyed keys and holds; ended
  access, removed roles and people who may no longer agree to something; changed passwords, removed second
  steps and used recovery codes; ended pairings of devices; used and withdrawn one-time links; withdrawn
  consents. **Whoever adds something that can be taken back adds its part in the same release.** A test fails
  for a table that isn't on the list. A module says which of its tables hold such things, and going back isn't
  offered while one is installed that doesn't say. Erasure across modules comes after 0.2.20 (tasks 48 and
  48a) and brings its part then.
- **Some moments are never offered:** from before the owner became an administrator, before the first
  keyholders were named, before encryption was switched on, before keys were replaced after a break-in, and
  before the ledger of destroyed keys was started anew. Otherwise the rules from before would come back
  (0160 §4), or Core couldn't check the newest ledger.
- **The installed release opens an earlier state,** with its own migrations, and never one below the oldest
  that is allowed (0160 §5). Who may go back is decided where that is decided for everything that brings an
  older state (ADRs 0162 and 0163).
- **No time limit starts again.** What ran out or was running at the newest end counts, 0155's 72 hours too. A
  public address stays closed after every restore until its own checks have passed.
- **A nightly run is an earlier moment too,** and that way has to stay, because it is the second one. If newer
  changes can be read, the page says what comes back with it and who has to look at that, until the step can
  repeat it. **Real people's information goes in only when the step covers both ways.** That becomes a
  condition where such conditions are checked: in the Stage 2 plan (§5) and in the privacy plan.
- **It isn't for one deleted thing.** Bringing back a single object is a matter for the module that owns it,
  never a reason to turn back a whole church's database.
- **Two numbers, never mixed up:**
  - **how much can be lost:** normally what was saved in the last seconds. While the storage is away:
    everything since then;
  - **how long it takes to be back:** the time to have a machine, read the copy, replay it and check it. For
    the database alone that was about a minute and a half for 3 GB and 1.5 GB of changes, on a test machine
    and without the network, decrypting, and setting up. A church's files take longer than its database. No
    page and no text calls that "seconds".

### 12. Updates, going back, and module changes

- **The copier stops before the restore point and is removed, not only stopped,** because Docker starts
  stopped containers after a reboot. During a trial there is none, neither the old nor the new one. It starts
  after the decision. Then it looks back (§6) and goes on in the same chain, whether the update stayed or was
  undone. This was tried both ways, and so was the wrong way: a copier that ran during the trial confirmed
  everything afterwards, and the restore ended at the fork.
- **If the changes are gone before the copier is back, the update still stands.** A new chain begins.
- **The room an update needs** (0152 §7) counts the amount that is kept for the copy (§8), which a trial can't
  go beyond.
- **The attended rollback** stays in the same PostgreSQL. An older release may have no copier. Then the amount
  stays as it is, and nothing grows.
- **Each change is marked in the database,** by the installer: first a named point in the change log, then a
  row with that name, *began*. The row gets its end, *decided* or *went back*, as the last thing before the
  door opens. **No door opens while a change has no end,** also after a restart, and after going back. If the
  newest point holds a change without an end, the replay is done again up to its name.
- **Where *began* stands:** in an update of the platform, after the dump of the restore point and right before
  PostgreSQL is shut down, so that no dump holds an open change. In a change of modules, after the API has
  stopped and before the tables are copied. *Went back* is needed as well as *decided*, because a volume that
  is put back already holds *began*. Without it, each later restore would lose everything since.
- **No starting point is taken while a change is open,** also not after a gap (§6): one from after the name
  can't go back to it. A change waits for a starting point that is being taken, for a limited time, and then
  ends it.
- **A newer minor version of PostgreSQL** only replays with the same or a newer one. The stream names the
  newest one in it.

### 13. What people see

On **Settings → System**, the *Backups* card, in plain words. The Overview shows one line only while something
needs somebody.

- **Four things, each with its own state, never one word for all:** saved on this server; the database on the
  backup storage; files on the backup storage; a copy outside the building. **The last one is only reported,**
  with who said so and when, because Ekklesia can't see what the storage does with its data.
- **Everything is backed up up to a time,** how far the copy is behind, since when changes wait, the last
  nightly backup, the last starting point, and the last time a restore was tried by itself.
- **When the storage is away:** "**Backup storage not reachable.** Changes are saved on this server, but not
  yet protected if it fails. Since 14:32." It leaves by itself. On the Overview after 15 minutes. At once if
  the copy is broken or the disk is getting full.
- **Never** "WAL", "replication" or "container" on the card. *Details*, for the platform's owner, has
  positions, sizes and the last errors, without paths or secrets.
- **Back up now** (0.2.15) is on the card, and on the Overview when the last try failed or the first backup is
  late. It asks for the same nightly run at once, never two at a time, and doesn't replace the night's.
- **The history of openings has its own line** with its own state (§16).
- One function makes the words for System, the Overview and Doctor, as 0135 §9 has it. Its six states stay for
  the nightly backup, and a public address (ADR 0161) asks for those only.
- **Recorded in the audit:** a copy that broke and why, a new chain, a restore and from when, a removal, a
  backup somebody asked for.

### 14. Files (0.2.17)

- **A healthy database copy says nothing about files.** Each file has a state of its own, and each place that
  shows one state shows the other.
- **Core's storage is where it is known.** Every stored version of a file is recorded in the transaction that
  makes it part of something: bucket, key, hash, size, and *waiting* or *copied*. Nothing is asked of a
  module.
- **New files are copied as they come,** into the data repository that the nightly run uses, with the tool
  that does it today. Nothing is encrypted by a second home-made format. A transfer that was cut off goes on
  where it was, and counts only when it was read back.
- **Replacing and deleting:** a version that a kept recovery point refers to stays available as long as that
  point. After that it goes with it. A deletion never waits for a copy, and never makes a file "missing" that
  was deleted on purpose.
- **A file that is copied as it comes and deleted the same day** stays in that repository until an operator
  thins it out (0102 §11). That is longer than for the database, and the list of copies says so.
- **Large recordings** are shown as waiting, with their size. They never hold back the database, other files,
  or the word "backed up" for what is.
- **After a restore,** Ekklesia compares what the database expects with what is there: *there*, *an older
  version is there*, or *missing*, with names. What it can't know, it calls unknown.
- **The transfer has to prove itself first** (the plan's first step for 0.2.17). If the existing tool can't
  take single files within minutes, this section comes back to the maintainer.

### 15. It checks itself

- **Each night:** the day's files are read back from the storage and proven. A damaged piece begins a new
  chain the same night, not on the day of the disaster.
- **Each week,** and after the first starting point: the automatic restore check (0102 §11) also restores the
  newest chain into a temporary database, checks it, and compares it with what Core wrote about itself. The
  card shows when. The database it restores is readable for those minutes, on the server only. Its removal is
  recorded, and one that a crash left behind is removed by the next run.
- **After each update of the platform,** the next night's check does the same once.
- **The storage's promise.** Whether a storage really keeps what it says it has flushed when its power goes
  can't be asked from outside. The church's storage is tried once, with a person there, before the
  installation is used for real (0137 §2), and again when the storage is replaced. Doctor shows it as
  **confirmed by a person, on a date,** never as verified.

### 16. What this is not

- **Not the protected history of openings** (0155 §11). That one must be where the server can't delete it.
  This one can be deleted by whoever controls the server. It counts as no copied entry, stops none of 0155's
  clocks and meets none of its conditions, although the entries are in it. The two are never called by one
  word.
- **Not the key-set backup** (0081 §9). The root key never comes near this directory.
- **Not a copy outside the building.** The church's storage may make one. Ekklesia says only what it was told
  about it.
- **Not a protection against somebody with full access to the server,** and not a way to undo mistakes.
- **No access for anybody.** Ekklesia's makers get no key, no way in, no statistics. Nothing here needs the
  internet.

## Privacy

PRINCIPLES §17B's five questions. **Which information:** everything in the database, as in the nightly backup.
New is what was typed in and deleted on the same day (§9), and what only a physical copy has: bytes of deleted
rows (§10), and the database's own password hashes, which a restore doesn't take over. **Why:** so that a dead
server doesn't take a church's day with it. **Who can open it:** no new person. It takes the storage and the
recovery kit. One more service on the server can read the whole database, and holds the key of the copy it
writes. **Where the entry is made:** a restore is recorded in the audit, with the name that was given, from
when, and why. Whoever restores has the kit and no account there yet, so the name isn't proven. **When it
ends:** on the backup storage after about eight days, by itself. The storage's own snapshots can keep it
longer (§9), and §10 says what else can.

## Consequences

- Losing the server costs seconds instead of up to a day, for Core and every module.
- Ekklesia has code of its own that reads the change log and encrypts it. That is the price of never having it
  readable on a disk and never calling something safe too early. **It isn't merged without an independent
  review of its security and its correctness,** and a false "backed up" stops a release, whatever else is in
  it.
- The storage needs room for eight compressed starting points and a week of changes. One was 183 MB for 3 GB
  of test data, which compresses better than a church's. Setup's look at the free room (0135 §9) counts it.
- An idle Ekklesia writes about 10 MB of changes a day.
- One more thing can be broken, and says so. A church whose storage is away for a day reads that on the
  Overview.

## Verification

**The rule everything is measured by:** *every transaction reported as backed up can be recovered after the
primary server is gone, if the backup storage and the recovery kit are still there.* One counterexample blocks
the release.

The plan has each test, and what it runs on:
[`docs/development/continuous-backup-plan.md`](../../development/continuous-backup-plan.md). They run on a
real encrypted SMB 3 share, with a storage that loses its power in the middle, and with programs that do it
wrong on purpose, to show that the tests would notice.

## What was tried

On 2026-12-30, with throwaway code, PostgreSQL 18.4, on one cloud machine:

| What | Result |
| --- | --- |
| Databases killed in the middle of an import, their disk deleted | 7 of 7 came back. Of 8,140 saves reported as backed up, none was missing. Where nothing waited for the copy, about the last tenth of a second was gone |
| When is a commit covered? 32 connections, a third of them without waiting for the disk, checked against the log itself | The position taken after the commit: 0 of 31,248 too early. The position before the commit: all of 41,237 too early. The position that was *flushed*: 13,278 of 36,482 too early |
| Damaged, missing, doubled, swapped and foreign pieces and files | All 1,168 found while reading, none handed on. A missing end (101 cases) only shows against an expected end |
| An encrypted SMB 3 share whose storage loses its power (ext4, kernel 6.8), 50 times | Of 1,087 confirmed pieces none was missing |
| The same: written, power lost, connected again, written on, flushed | **"Flushed" was reported, and the first part was gone, each time.** Reading back found it each time |
| The same, with a storage that ignores a flush | 147 of 147 confirmed pieces were gone. Nothing in the software noticed |
| The storage goes away for good in the middle of a write | Written through the server's cache: the program couldn't be ended, not even by force. Written past it: ended after 0.1 s |
| A server that takes over while the old one still copies, on that share | Looking for a newer claim: confirmed rounds were lost in 16 of 18 takeovers. Taking turns: in none of 18 |
| All orders of steps of a writer, a second copier and a server that takes over (a model, two rounds each) | 5,622 situations, none wrong. Without the file in the directory, or without taking the next number, there are wrong ones |
| The same, where the old server may begin a new stream at any step and a look can be out of date (a model) | 133,843 situations with three streams, none wrong. Without taking the next stream's first number, without closing the stream before, or with a copier that skips a taken number, there are wrong ones |
| A machine that is copied with its memory at any step, and both go on, while another server may take over (a model, up to five rounds) | 18,719 situations, none wrong. Without a name for the round, with one name for all rounds, or if the content is only fixed after the name was taken, confirmed changes can be written over |
| **A writer that is dead, slow or awake again, two servers that take over, and a storage that loses its power, at any step** (a model), also if it says "removed" and removed nothing | 17,330 situations, none wrong, and whoever takes over always comes to an end alone, in at most ten steps. If a turn is never taken away, it doesn't. Without flushing the mark, without reading it back, or with somebody else's, confirmed changes are missing |
| **Two that thin out, two that need the section, and the same power cuts** (a model) | 150,499 situations: nobody who relies on a section loses it. It goes wrong if one only looks before removing, without the file in the directory's place, without its flush or its reading back, and if one relies on a file before reading it back |
| **Both with real calls** on an encrypted SMB 3 share whose storage loses its power, one side held before each of its calls | 1,280 tries with 65 power cuts, on ext4, XFS and Btrfs: nothing confirmed was missing, and nothing that somebody relied on was removed. Whoever took over had ended the old writer after at most 6 s, with the storage's restart in it. This text's earlier rules, on ext4: a section that somebody relied on was removed in 32 of 64 tries, and 17 of 64 takeovers never came to an end. Without the file in the directory's place, or without reading it back, nothing went wrong in 136 tries: only the model shows that these are needed |
| A server is cut off with its turn open, and comes back later | The other one had ended it after 1.5 s, 3 of 3 times. The old one was told that its turn was removed, although the mark lay there, untouched. It couldn't take another turn |
| The same writer twice, with other content, as after a snapshot with memory | With a counter alone, the two files show what their contents have in common. With a key from the content they don't. It costs half a millisecond more for each megabyte |
| A restored database that stays in recovery | It could be dumped, and went on when more came, also in the middle of a segment (PostgreSQL 16) |
| A database put back to a snapshot, with its slot | Noticed at once, and also after more had been saved than before |
| **How much log is kept,** at 1.2 to 2 GB a second, with a copier that hangs, still connected, and nothing that looks after it | With a fixed amount (256 MB, 1 GB, 2 GB): never more than that beyond PostgreSQL's own need, and the database went on. **With a replication slot and its limit: no limit at all.** The checkpoint waited for the copier, the disk filled, and the database went down |
| PostgreSQL is stopped while a copier hangs | 58 s with the usual setting, 8 s with ten seconds. In the middle of a starting point 0.2 s |
| 3 GB, 20 million rows, 1.5 GB of changes | The starting point took 5 s. The database came back with the same content |
| A platform update, undone and not | The chain went on. The restore gave exactly the running database |
| **When is a destroyed key gone?** 140 times it was destroyed and its table written anew, around a new change file and a starting point. Every stored byte was searched | By position (§10): "gone" 69 times, never wrong. By time: "gone" 126 times, wrong 27 times |
| The server dies while the key table is written anew. After that a key is destroyed and the table written anew once more | The unfinished file is in the next starting point, with the destroyed key in it. Position and time both say "gone". Only the list of files shows it |
| A destroyed key in a new starting point | Still there, also after `VACUUM`. Gone after `VACUUM FULL`, but not while an older transaction was open, and not from PostgreSQL's statistics |

**Not tried:** the church's real storage, other kernels, servers other than Samba, a restore through the real
installer, and files. Nothing here says that it works there.

## Order of the work

1. **0.2.15:** *Back up now* (#429). It needs nothing of the rest.
2. **0.2.16:** the database, in the plan's ten pull requests. The word "backed up" appears on the card only
   with the last one, when the restore works and was tried.
3. **0.2.17:** files, and the contract for modules.
4. **0.2.20, with Stage 2.5b:** the step that repeats what was taken back, and going back to an earlier
   moment.

It comes before Stage 2.5b's inventory and before any real person's information, wherever the numbers fall
(0160 §1).

## Alternatives considered

- **More frequent dumps.** Up to an hour is lost each time, and the repository grows by about 2 MB with each
  run even if nothing changed.
- **Only chosen tables, or each module for itself.** Things that belong together come back from different
  moments, and a module that forgets loses data silently.
- **PostgreSQL's synchronous replication.** No save without the storage. The maintainer decided against it.
- **`pg_receivewal`, or `archive_command`.** The first writes the readable log to a disk. The second waits for
  16 MB or a time limit.
- **pgBackRest, Barman, WAL-G.** Proven tools, and each is a second backup system with its own repository, its
  own keys and its own kit. They copy whole segments or need a second server, and none of them says when one
  transaction is safe. If the review of the copier fails, pgBackRest with a time limit of a minute is the way
  back, and "backed up" for single saves is dropped.
- **A second PostgreSQL that follows the first.** It needs another machine, always on. It can come later
  beside this.
- **Asking at each confirmation whether there is a newer claim.** The answer can come from a cache, or be true
  and too late.
- **Starting points in the nightly repository.** It would save room, but only an operator prunes it, so
  neither "seven days" nor an erasure would hold.
