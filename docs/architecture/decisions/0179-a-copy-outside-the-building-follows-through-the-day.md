# 0179: A copy outside the building follows through the day, and a backup in the same machine is called that

- Status: Accepted on the maintainer's approval of the pull request that adds it. Nothing of it is built. It
  carries out what the maintainer asked for on 2026-12-31:
  - **04:42 UTC:** a copy to a cloud that goes once a night isn't enough. If the server dies, and its backup lay in
    the same machine, that whole day is gone;
  - **04:47 UTC:** plan it;
  - **13:02 UTC:** go on with both parts, and the three choices at the end as recommended.
- Date: 2026-12-31
- Tracking: #473 (the copy outside), #472 (the warning)
- Amends (each keeps its text and has a cross-reference to this ADR), once it is built:

  | Decision | What changes |
  | --- | --- |
  | [0102](0102-stage-2-5a-installation-and-operational-setup.md) §15 | A restore can first fetch what it needs from the copy outside (§11) |
  | [0103](0103-backup-responsibility-boundary.md) §1 and §3 | Ekklesia can keep a copy outside itself. Of that one it *verifies* what §6 names. How long the provider keeps things stays *operator-confirmed* |
  | [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md) §7, §9 and §10 | A new kit also names the copy outside. Setup asks one question about the storage, there is a seventh state, and the restore page offers the copy outside (§2, §11) |
  | [0161](0161-when-the-dashboard-may-have-a-public-address.md) §3, *could be brought back from outside the server* | A storage in the same machine doesn't count, and one of which nobody knows it doesn't either. A copy outside counts only with a whole nightly run that was fetched and proven, its files included (§2, §10) |
  | [0167](0167-changes-reach-the-backup-within-seconds.md) §3, §9, §13 and §16 | What "backed up" means when the storage is in the same machine (§3); a second place that is thinned out without an operator (§8); the line about the copy outside is measured (§13) |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §9 | The copy outside is in the backup inventory, with its own end (§8) |
- Leaves unchanged:
  - **the church's own storage comes first.** It decides what is backed up and who is in charge (0136, 0167). The
    copy outside follows it and replaces nothing;
  - the nightly backup, attended pruning on the storage (0102 §11), the one recovery kit (0135 §7), and the format of
    the changes (0167 §5);
  - **what a storage must be to hold the history of openings and the withdrawals** (0155 §11, 0177 §2). A
    cloud drive isn't one (§7);
  - Ekklesia works without the internet, and nobody needs a cloud (PRINCIPLES §17A and §17B).

## Context

From 0.2.16 every change reaches the church's backup storage within seconds (ADR 0167). Two things are still open:

- **Nobody looks at where that storage is.** The installer accepts any share that speaks SMB 3 with encryption, also
  one that this server offers itself, or one in a virtual machine beside it on the same disk. Everything then says
  "Backed up", and one broken disk takes both.
- **Nothing says how old the copy outside the building is.** Ekklesia only repeats what somebody recorded about it (0103
  §3). Most storages copy to a cloud once a night. After a fire, or in the case above, the day is gone. And such a
  copy often deletes in the cloud whatever was deleted at home.

## Words used here

| Word | Meaning |
| --- | --- |
| **Backup storage** | The church's own storage that Ekklesia backs up to (0102 §11, 0103) |
| **Copy outside** | The copy that this ADR adds, at a provider the church chose. The first one is Google Drive |
| **Sender** | The one service that makes it |
| **Generation** | A folder outside that belongs to exactly one server and one backup storage (§12) |
| **Book** | The small files of a generation that say what counts in it, what is needed, and what will go (§12) |
| **Slice** | A piece of a change file, from one byte to another, stored outside as a file of its own |
| Section, starting point, stream, claim | As in ADR 0167 |

## Decision

### 1. What it is, and what it isn't

- **An extra.** Who doesn't want it does nothing, and Ekklesia is complete without it. It costs nothing and is part of
  Core. It asks for a backup storage first.
- **It holds only what is on the backup storage already,** encrypted as it lies there. No key is sent, and nothing new
  is encrypted, so the same recovery kit opens it.
- **It belongs to the church:** its own Google Workspace, its own access. No account, project or server of Ekklesia's
  makers is in between, so nobody could break into many churches at one place.
- **It isn't a place of 0155 §11 or 0177 §2,** and meets no condition about audit anchors (0080 §6, 0081 §9), because
  its login can change what lies there (§7).
- **The key-set backup of Stage 2.5b never goes there.** 0081 §9 keeps it apart from the data.

### 2. Is the storage in the same machine?

Ekklesia knows one of three things about a backup storage:

| | From where |
| --- | --- |
| **In this machine** | The address that the share is connected to is one of this server's own. Or a person said so |
| **Another device** | A person said so, and the look above found nothing |
| **Not known** | Nobody has answered yet, or the answer was *Not sure* |

- **The look** reads the kernel's own tables: the connected share's address and the server's addresses. It sends
  nothing, and runs at setup, after a change of the storage, and with each report. What it finds counts more than an
  answer. A tunnel that ends on this server looks the same, and then counts as in this machine.
- **A share behind a network that exists only inside this server,** such as one for containers, makes the page ask
  more plainly: "This storage seems to run on this computer. Is that right?" There the answer counts.
- **What can't be seen is asked, once,** when the storage is set up, and on the Backups card of an installation that
  exists already: **"Is your backup storage a separate device?"** *Yes*, *No, it's in this computer*, *Not sure*. Two
  virtual machines on one computer look like two devices from inside. So a *Yes* is shown as **said by a person, on a
  date,** never as checked. It ends when the storage is changed or the installation moves.
- **Nothing is refused.** Somebody who tries Ekklesia out may keep a backup beside it. It just isn't called what it
  isn't.
- **A seventh state joins 0135 §9: "Backed up in this machine only."** It stands in place of "Backed up" when the storage
  is in this machine and no copy outside is up to date (§13). The Overview says it too: "If this computer breaks, its
  backup is gone as well." It has one action, *Change storage*, and later *Copy outside the building*. While it isn't
  known, "Backed up" stays, with the question beside it.
- **For a public address** (0161 §3) only *another device* is a backup off the server, or a copy outside that meets that
  row itself: a **whole** nightly run outside that is at most seven days old, and one that was fetched whole and proven
  within 15 days, **with the church's files** (§10). A healthy database isn't enough. *Not known* counts as no, and what is
  known to be missing or damaged closes the address at once, as everywhere in 0161.
- **The backup before an update** (0152 §5) stays as it is. It is there for an update that goes wrong, not for a broken
  disk.
- ADR 0155's and 0177's places use the same look and the same question.

### 3. What "backed up" means then

ADR 0167 §3 says when a saved change is backed up. One condition joins it: **the copy isn't in the same machine as the
server.** Where the storage is known to be in this machine:

- with a copy outside, a change is backed up once that copy has it (§6). It takes minutes instead of seconds;
- without one, nothing is called backed up. Core's answer to a module (0167 §4) is then *only in this machine*, and
  Core supplies the words: "Saved, and copied in this machine only."

Everywhere else nothing changes: "backed up" is about the backup storage alone, and the copy outside has its own line.

### 4. The sender, and what it can reach

- **One small service** from the API's image, with an entry point of its own. It is there only when a copy outside was
  set up. No capabilities, a read-only file system, limits on memory and processor time.
- **It sees the backup storage read-only, and there is only ciphertext.** It has no database, no key, no password of a
  repository, no part of the kit, and no Docker. It gets its orders as files it can only read, and writes its state to
  a directory of its own, as the copier does.
- **It alone has the login to the provider,** and of the parts that touch backups it alone reaches the internet. The
  copier still doesn't.
- **It reads past the server's cache,** in a process of its own that can be ended, for the reasons in 0167 §8. A storage
  that hangs keeps neither the sender nor an update from stopping.
- Whoever breaks into this service gets encrypted files and the login. They can spoil the copy outside, and read
  nothing.

### 5. What is sent, and in which order

1. The claims and the kit record, which a restore reads first.
2. **The stream's key.** It lies in the data repository (0167 §5). The server's own tool, which can open that repository
   when it makes a backup, names the few files that hold it.
3. **The newest complete section:** its starting point, and the changes after it. From here on the database is covered.
4. The anchors, the keys repository, and the nightly runs with the church's files. The first time this can take days.

- **After that the changes follow:** a slice at the latest five minutes after a change, or as soon as 32 MB wait. Things
  outside can't be appended to, so each slice is a file of its own, named after its file and its first and last byte.
- **Only what the copier has confirmed is sent, never more.** The copier's state says in one piece: confirmed up to this
  time and position; and for each file of the section how many of its bytes count, with their SHA-256. A byte beyond
  that may still change: a storage that loses its power can lose it, and the next writer begins before it.
- **A repository's files** never change, and are named after the SHA-256 of what is in them. So the sender checks each
  before it sends it, without a key. (The one file with another name, `config`, is compared with the copy the server's
  tool has read. Locks aren't sent.) Content goes first, then the index, then the snapshots.
- **A repeated try makes no second file.** Google hands out the number of a new file before the upload, and refuses a
  second file under it.
- **The sender never changes a file that is there.** It adds, and it moves to the trash. **What it adds counts only once
  the folder's book names it** (§12), with its size and hash.
- **The copies of apps from the church's computers** (0178 §7) aren't sent. They come in a later release, and whoever builds
  them decides whether they go outside too. Until then the page doesn't say that they do.

### 6. When something is outside

**The database is outside up to a time** when all of this holds, and the page says it at no other time:

1. the time and the position come from **one** statement of the copier (§5), and all it names is outside. A time read
   after the amount would say too much. It did in 7 of 83 tries;
2. for each file, the hash over everything that was sent is the copier's own;
3. for each upload, the provider answered with the size and the SHA-256 of what it stored, both are right, and an entry
   in the book names it (§12);
4. the files with the stream's key are outside, checked the same way;
5. on this installation, a section **was fetched and restored once** (§10). Until then the line says "Being set up".

- **The nightly runs and the church's files have their own answer.** A nightly run is outside when every file that the
  repository had after the run is. A healthy line for the database says nothing about files, as in 0167 §14.
- **While the backup storage is away,** nothing new is confirmed, so nothing new goes outside. The time stands still and
  the page says so.

**Not knowing and knowing better are two things:**

- **It can't be checked just now,** because the internet, Google or the storage is away. Nothing speaks against what was
  shown. The time stays as it is, and the page says since when nobody could look.
- **Something that counted is missing or damaged.** The nightly list, a fetch or a restore has shown it (§10). **Then the
  time is taken back at once,** before anything is repaired. It goes back to the newest point that is whole without the
  damaged part, by the list of that same look: the end just before it, or an older section. Is there none, the line says
  that nothing outside can be restored.
  - Everything that rested on it goes back too, in the same moment: §3's "backed up", the state of §2, and the
    condition of a public address. A module that asks about its mark again gets *only in this machine*. The Overview says
    from when to when changes are not outside.
  - If the backup storage still has the same bytes, they are sent again, and fetched once before they count.
  - **If it no longer has them,** nothing can fill the gap. The copier takes a new starting point, the time goes on from
    there once §6 holds for it, and the page keeps saying what is missing. The database itself has lost nothing.
- **What can't be seen:** whether the provider really has what it confirmed. Only fetching shows it.

### 7. The login, and what somebody could do with it

For Google Drive the copy lies in **a shared drive of the church's Workspace that is used for nothing else.** Whatever
the login is, it has these five properties, or it isn't used:

1. it belongs to the church, and the church can end it at Google at any time, without Ekklesia;
2. it reaches this one drive and nothing else of the church's: no mail, no other files;
3. it can add files, and move them to the trash, but **can't delete anything for good.** At Google that is the role
   *Content manager*. Google empties the trash after 30 days. Setup refuses a login that is the drive's *Manager*;
4. it works without a person, and never asks one to sign in again just because time has passed;
5. each server has its own, which can be ended alone, and **the end can be seen at the provider** by whoever comes after
   (§12).

- **Two ways can have them, and both are tried with a real Workspace before anything is built** (the plan's first step):
  - **a Google account that is only for this,** and an entry the church makes once in Google's console. The person then
    types a short code on Google's own page, as for a television. That kind of sign-in allows only the permission to
    see files that Ekklesia made itself. Not known yet: whether it may put them into a shared drive;
  - **a service account.** Google refuses keys for one by default in organizations made since May 2024, and counts it as
    a stranger to the church's Workspace.
  If neither has all five, this section goes back to the maintainer. A shared app of Ekklesia's makers isn't a third way.
- **Setting it up and ending it** is for the platform's owner, asks for the sign-in again (0165), and is recorded in the
  audit. Once [0162](0162-governance-protects-the-church.md) is built, setting it up is adding a backup place. Ending it
  takes two keyholders where the backup storage is in the same machine, because then it is the end of the last backup
  that survives (0162 §2).
- **The login is in no backup and in no log.** After a restore somebody signs in anew, and ends the old one (§12).
- **Not a protection against an intruder.** Whoever controls the server has the login too. They can move everything to
  the trash, where a person can bring it back for 30 days, and a Workspace administrator for up to 25 more. **They can
  also replace what is in the files,** and Google keeps older versions only for 30 days or until there are a hundred
  newer ones. So this copy helps against fire, theft, broken disks and mistakes. Against somebody who has the server,
  only what the server can't change helps: the storage's own snapshots (0102 §13).

### 8. What goes, and when

**Nothing goes outside because it is gone inside.** Otherwise one mistake, or one thief at the storage, would empty both.

| What | Goes to the trash when |
| --- | --- |
| A section | It is older than seven days, and a newer one is outside and complete, with everything after it. The same rule as 0167 §9, judged by what is *outside* |
| Files of the nightly runs | An operator's prune finished on this installation, its tool wrote down what it removed, and everything the repository has since then is outside |
| A stream that was closed | A section of the newer stream is outside, complete, and seven days old |
| An earlier generation, after a move, a restore or a change of the storage | A person asks for it on the card, and §12 allows it. Never by itself |
| **Anything else that is missing on the backup storage** | **Never by itself.** It stays, and the card says that it is missing there |

**Every removal goes through the folder's book, whichever row it comes from:**

1. **Announced.** An entry says exactly which files will be given up, by their file numbers. Only one server can write it
   (§12), and only if the book names no hold on any of them. It also reserves one more file number, under which it will
   be decided.
2. **A day passes.** Whoever relies on any of it objects, by making a file under that number.
3. **Given up, for good.** After the day the sender looks whether the newer section is still whole, and then makes the file
   *given up* under the same number. Google makes only one file under it. **So it is either objected to or given up, never
   both,** and no look beforehand decides that.
4. **To the trash,** by exactly those file numbers. Each removal is recorded, as 0167 §13 has it.

**The third step is the line, and nothing takes it back.** From then on these files count for nothing, for no server, no
copy and no restore, also while they still lie there. No file number ever comes again. So it doesn't matter when the call
of the fourth step arrives: at once, twice, weeks later, after a mark, or in the middle of a restore. It can only reach what
was given up. **It can't be called back either, and the page doesn't say that it could.**

- **What a legal hold names stays** (0167 §9). It is held outside only once the book says so. Is something of it already
  announced, the hold objects first. Is it given up already, the book says that, and the hold names another section.
- **The end of a hold frees nothing by itself.** What it held goes only when a person asks for it, by the same four steps.
  The page says that another copy of this server, if there is one, loses it too.
- **A check keeps nothing.** If a section goes while it is fetched, it takes the next one. A restore closes the book (§11).
- **What a person brings back from the trash** counts for nothing by itself. A restore can be told to read it, and compares
  it with the hash that the book had for it.
- **How long something deleted can still be there:** about eight days, then 30 in the trash, then up to 25 in which a
  Workspace administrator can bring it back. **About two months** for the database; for the nightly runs, that long after
  they were pruned. The inventory has the copy outside with that end, and an erasure is complete only after it (0081
  §9). If the church's Workspace keeps deleted things longer, it says so once, or it stays *unknown*, and then an erasure
  can't be verified.
- **Switching it off** stops the sending. What lies there stays until a person deletes it at Google. The page says that,
  and the inventory counts it until somebody confirms it.

### 9. The church's internet comes first

- **By day only the slices and small new files go,** at no more than 4 Mbit/s. Starting points, nightly runs and large
  files wait for the night, and go at no more than a fixed speed then too. A Sunday livestream must not notice it.
- **Nobody sets anything.** The numbers are starting values. The plan measures them on a slow line, and changes them if
  they are wrong.
- **An idle church** writes about 10 MB of changes a day, so its slices are nothing. At most 288 slices a day fit into
  Google's limits many times over.
- **Never at the cost of saving.** Nothing waits for the copy outside, and PostgreSQL keeps nothing for it. It reads only
  what already lies on the backup storage.

### 10. It checks itself

| When | What | What it shows |
| --- | --- | --- |
| **Each night** | The list of what lies outside is compared with the book: names, sizes, hashes | That nothing is missing, as far as the provider says it |
| **Each week,** and after the first complete section | The newest section, and the database of the newest nightly run, are **fetched** and restored into a temporary database, with the checks and the clearing away of 0167 §15. Some of the church's files are fetched and compared with their names | That **the database** can be brought back. For files it is a sample, and is called one |
| **Within every 15 days,** where a public address rests on this copy (§2) | **One nightly run, whole:** its database is restored, its record is read, and **every file of the repository that this run needs** is fetched and compared with its name | That **the whole run** can be brought back |

- **The sender fetches,** and the server's own tool, which has the keys, restores, and names what a run needs from the
  repository's own index. The card shows each with its time.
- **The whole run is spread over the nights:** for 200 GB that is 4 Mbit/s, eight hours a night. Where the line is too slow
  for it, this copy isn't enough for a public address, and the page says so. A backup storage in another device is.
- **What one of them finds wrong counts at once** (§6), whatever another has shown before. A weekly check that finds the
  database healthy says nothing for a run whose files are missing.

### 11. Getting everything back

- **On the restore page: "My backup storage is gone too."** The person names the new backup storage, signs in to Google,
  and types the kit's code. The kit record outside says which installation it is. The page always offers this. A kit made
  after the copy was set up also names it, and an older one keeps working.
- **First the restore closes the old generation's book** with a last entry, and objects to everything that is announced
  there and not yet given up (§8, §12). After that the old server can neither add anything that counts there nor give
  anything up, whether its login has ended or not. **What was given up before counts as gone,** also if it still lies
  there, so a late call for the trash reaches nothing that the restore reads. The person is asked to end the old login
  too. A trial of a restore closes nothing, and only reads.
- **Everything is fetched onto the new storage,** in the layout it always has, slices joined to files. Then the
  restore is the one that exists (0102 §15, 0135 §10, 0167 §11), with every check, every ended session and every rule in
  it. There is no second way of restoring.
- **What was damaged or left out outside is found while reading,** by the format and by the repository's names. What can't
  be found is that the newest slices are missing. The page says up to when the copy goes and that something may have come
  after it, and compares it with the nightly runs, the anchors and the claims.
- **The fetching changes nothing outside.** What is restored goes on in a generation of its own (§12).
- **How long it takes** is mostly the download: 200 GB on a line of 100 Mbit/s are four and a half hours. The page says
  so, and never calls it minutes. The database is fetched first.
- **People's information after a fire.** This copy can't show whether somebody took something back in the last minutes.
  So it opens nothing by itself. 0162 §10 and 0177 §5 decide what may be opened and when, and both want a place for the
  history of openings and the withdrawals beside every backup of people's information, so outside the building too. **A
  church that has only this copy outside gets its data back, and its pages about people stay closed.** Setting it up says
  that as soon as the installation holds real people's information, and the Overview and Doctor name the missing place, as
  0162 §10 has it.

### 12. One server in charge, and each with a folder of its own

- **A cloud drive can't decide who is in charge.** Two files there can have the same name, so nobody can be first (0136 §1
  depends on that). The claims on the backup storage decide, as today.
- **Is that storage gone,** its claims are fetched with everything else, and the restore takes the next number. **That
  number isn't unique:** two restores from the same copy, on two new storages, both take it. And whether the old server is
  off can't be shown by a drive. A person confirms it as 0136 §8 has it, and what is about people waits for two
  keyholders and the old server's 72 hours (0162 §10). The page helps: "The old server last wrote here at 14:07."

**So nothing outside depends on a claim's number.** Everything lies in **generations:**

- **A generation is a folder with a random number of 128 bits.** The server's own tool draws it when the copy is set up,
  and draws a new one **for every other server and every other backup storage:** after a move, a takeover, a restore, and
  a change of the storage. Its first file says which installation, server and claim it belongs to, and from which
  generation it came. The number is in no backup, so no restored server has the old one.
- **A sender adds and removes in its own generation only.** An old sender, or an old removal, that wakes up after weeks
  works in the old folder, by the old folder's rules, and reaches nothing of the new one.
- **A new generation gets everything again.** That takes nights for a church with many files. Until it is whole, the
  earlier one stays untouched, and the card shows both.
- **An earlier generation is only removed when all of this is true:** a person asks for it; the new one has a whole nightly
  run that was fetched and proven, and a section that was restored; and **the old server's login has ended, which the new
  one has seen at the provider.** Nobody's word stands in for that. Where it can't be seen, Ekklesia removes nothing
  there, and the page says how a person does it at Google. The old book is closed by then, so the new one's book announces
  the files and gives them up (§8). Until it is gone, the inventory counts it, and an erasure
  stays pending.

**Each generation has a book, and only what the book says counts.** Two servers can have the same number, login and
memory: a virtual machine that was copied together with its storage. Then no look at the folder decides who may do
something there, because both can look before either acts. The book decides:

- **It is a row of small files** that are never changed, and stay as long as the generation. An entry says what counts
  from now on, what somebody needs, what will go (§8), or that the book is closed. It has a random number of its own,
  and names the entry before it by its hash.
- **Each entry names the file number under which the next one will be made.** Google hands out such a number beforehand and
  makes one file under it, never two. **So of all who want to write the next entry exactly one can,** wherever they run
  and whatever they know.
- **Whoever has written reads the book to its end.** Its own entry has to be the last. If another one stands in its place,
  or behind it, this server **stops there for good:** it adds nothing that counts, and gives nothing up. It leaves a mark
  in the folder and tells the owner. It goes on looking each hour, and **objects to everything that is announced,** until a
  person has said which server is right. The other one gets a generation of its own.
- **So a mark stops everything that isn't given up yet.** It doesn't stop a call for what was given up before it (§8).
- **Every running server writes an entry at least once an hour,** also when nothing is new, and what will go is announced a
  day ahead. So a copied server finds out in time, and objects. **What both had kept can't be given up by one alone.**
- **Copied in the middle of writing,** both have the same entry in mind, and both find it as their own. It is the same to
  the letter, so nothing differs yet. The next one does, and only one of them can write it. **Copied after the day,** both
  have the same announcement in mind and give up the same files, once.
- **A sender that has lost its state** writes that it begins again, and goes on. If there is another one, that one stops
  and leaves its mark.
- **The limit, said plainly:** a copied server that has no internet for more than a day can't object. What has become too old
  by the rules of the other one can then go, but nothing that a hold had named. It lies in the trash for 30 days. When it is back, it stops, and its page
  says what isn't there any more (§6).
- **All of this rests on Google making one file for one number,** also for two that ask at the same moment. Its
  documentation says so for a repeated upload. The plan's first step tries it. **If it doesn't hold, Ekklesia removes nothing
  there by itself,** and this section goes back to the maintainer.

### 13. What people see

On the Backups card (0167 §13), in the line that is there already:

| State | The line *Copy outside the building* |
| --- | --- |
| None | "None", with *Set up*. If the church's storage makes one by itself, what somebody recorded, as today |
| Being set up | "Google Drive, being set up", with how much of it is there |
| Up to date | "Google Drive, up to 2:25 PM". Files beside it, if some wait: "Files: 212 waiting" |
| Behind | "Google Drive, up to 9:10 AM", and why: no internet, the backup storage is away, the drive is full, Google no longer accepts the login |
| Something outside is missing or damaged | "Google Drive, up to Tuesday 11:40 PM. **What came after that isn't safe there.** Being sent again" |
| Two servers with one folder | "Another copy of this server is writing to Google Drive." On the one that has stopped: "Nothing is sent from here until you choose." On both: "Nothing more is given up until you choose. What was given up before Tuesday 11:40 PM can still go." *Which one is right?* |
| Something is missing on the backup storage | "14 files are missing on your backup storage. They are still at Google" |

- **On the Overview** only when somebody has to do something: at once if the login ended, the drive is full, something is
  missing or damaged on either side, or something else writes there; otherwise after a day. **After an hour if the
  storage is in the same machine,** because then it is the only copy that survives. It counts as up to date (§2) until
  then.
- **"Backed up" never comes from this line** except in §3's case.

### 14. Another provider

- **Core knows four things to ask of a provider:** store a new file under a number that is given only once, and say its
  hash; list files with their hashes; fetch one; move one to the trash. All else in this ADR is the same for every provider.
- **A provider says what it can't do,** and the page shows it: whether its login could delete for good, how long its
  trash lasts, whether it says hashes. **Where a number can be given twice, nothing is removed by itself** (§12).
- **Only Google Drive is built.** A storage of another church, or one that locks files, can come when a church asks for
  it (PRINCIPLES §18).
- **It is in Core and not a module.** A server that is being brought back has no modules yet, and backups belong to the
  platform.

## Privacy

PRINCIPLES §17B's five questions. **Which information:** everything in the backups, encrypted, now also at a company that
the church chose. Google sees how many files there are, how large, and when they come, the installation's random number,
and the account. It sees no names of files or people. **Why:** so that a fire or a broken machine doesn't take a church's
day with it. **Who can open it:** nobody new. It takes the recovery kit. Google and Ekklesia's makers have no key.
**Where the entry is made:** setting it up, ending it, each removal, and each restore are in the audit. **When it ends:**
about two months after it went from the backups at home (§8). That is longer than today, and it is the price of a login
that can't delete for good.

## Consequences

- After a fire, a church has everything up to a few minutes before.
- A backup in the same machine is no longer called a backup without saying so.
- One more service, with a way to the internet, and code for one company's interface that can change. If it breaks,
  the line gets old and says so, and no other backup notices.
- What was deleted stays recoverable for longer, for somebody who has both the drive and the kit.
- After a move or a restore a church's files are sent once more, and the drive holds them twice for a while.
- The church has to set something up once in Google's console. That is the hardest part for a person, and the reason why
  the plan begins with trying it.

## Verification

**The rule:** *what the card calls outside up to a time can be restored up to that time when the server and the backup
storage are both gone, with only the drive and the recovery kit.* One counterexample blocks the release. The
[plan](../../development/outside-copy-plan.md) has the tests.

## What was tried

On 2026-12-31, with throwaway code, PostgreSQL 18.4, and the copier and restore that are being built for 0.2.16. A sender
without a key copied the storage on in slices while three connections saved without a pause. One upload in ten broke
off, and four starting points were made. Then the database was killed. All of it twice.

| What | Result |
| --- | --- |
| The copy outside as it was at 83 moments, put together again and restored | 83 of 83 came back at least up to the time it claimed |
| In 9 of them PostgreSQL was started and searched | Every one of the saves called outside was there, up to 20,902 at a time, and PostgreSQL's own check found everything whole |
| The same, if the time is read *after* the amount instead of before | 7 of 83 claimed more than was there |
| **Two copies of one server with one book,** copied with its memory at any step, and a restore from elsewhere at any time, with a call for the trash that comes whenever it likes (a model) | 131,943 situations, none wrong. Something goes that another relies on if objecting and giving up don't share one number, without the day, if the one that stopped objects only once, or if a restore only reads |

**Not tried:** anything at Google. All about it here is from its documentation (below), and the plan's first step tries
it. Nor a storage that loses its power while the sender reads, for which §5 sends only confirmed bytes. Nor two
servers with one folder, except as a model.

## What the maintainer chose

All three as recommended, on 2026-12-31, 13:02 UTC ("Yes, both parts").

| | Chosen | Not chosen |
| --- | --- | --- |
| **When** | The warning (§2) with 0.2.16, where the new card is. The copy outside not before 0.2.18, after files are copied as they come, and only once what the plan's §2 names is there | The copy outside later. The warning alone already closes the worst case |
| **How long deleted things stay at Google** (§7, §8) | About two months, because the login can't delete for good | A login that can: about eight days, and a thief, or one mistake in our code, could delete everything at once |
| **A storage in the same machine** (§2) | Say it plainly, everywhere, and refuse nothing | Refuse it. Then nobody can try Ekklesia out with a backup on one computer |

## Alternatives considered

- **Leave it to the storage's own cloud copy.** It works today, and stays possible. But it goes once a night, Ekklesia
  can't say how old it is, and it may repeat a deletion.
- **Run the nightly backup a second time, to the cloud.** The day is still lost.
- **The copier sends to both.** Then the part that reads the whole database would have a way to the internet. And a slow
  line would hold up what takes seconds today.
- **rclone, or restic through it.** Well proven, and it knows many providers. But the order and the proof of §5 and §6
  would be ours anyway, its usual mode repeats deletions, and it brings a large program for four calls. If Google's
  interface turns out harder than that, it is the way back.
- **Drive as the only backup storage,** for a church without one. A drive can't flush, can't append, and can't decide who
  is first, so nothing of 0167 §3 and §7 holds there. A church can't get "backed up within seconds" that way, and a second
  way of deciding it would be needed. Not now.
- **A role at Google that can only add.** *Contributor* can add and also replace, but not move to the trash. Then the
  drive only grows, and nothing erased would ever go.

## Sources

Google's documentation, read on 2026-12-31: [roles in shared drives](https://support.google.com/a/users/answer/12380484?hl=en),
[the trash](https://support.google.com/a/users/answer/7212025?hl=en) and
[bringing files back](https://knowledge.workspace.google.com/admin/drive/recover-deleted-files-and-folders-for-drive-users),
[older versions](https://developers.google.com/workspace/drive/api/guides/manage-revisions?hl=es-419),
[limits](https://developers.google.com/drive/api/guides/limits?authuser=5),
[reserved names for uploads](https://developers.google.com/workspace/drive/api/guides/create-file),
[signing in with a code](https://developers.google.com/identity/protocols/oauth2/limited-input-device?authuser=6),
[permissions](https://developers.google.com/workspace/drive/api/guides/api-specific-auth),
[service accounts in new organizations](https://docs.cloud.google.com/organization-policy/manage-baseline-constraints), and
[the edition for nonprofits](https://knowledge.workspace.google.com/admin/billing/compare-google-workspace-features-for-nonprofits).
