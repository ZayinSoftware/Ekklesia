# 0177: A withdrawal outlives the server

- Status: Proposed. [Four choices](#for-the-maintainer) in it are the maintainer's. Nothing is built.
- Date: 2026-12-30.
- Why now: the maintainer reviewed [0157](0157-a-person-asks-once-and-every-module-answers.md) on 2026-12-30 (20:54 UTC), approved its direction, and
  asked for a recovery in which "congregation-wide manual reverification should be the last resort, not the ordinary recovery experience".
- **Amends accepted decisions,** each once this is built. [What each one gives and costs](#what-changes-in-accepted-decisions) is below.

  | Decision | What changes |
  | --- | --- |
  | [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §11, *How it works* | Withdrawals don't wait for the next minute's copy. They leave the server before they are saved (§3) |
  | 0155 §11, *Several places* | A drive of the server's own can be a **recorder** beside the places. It never counts for the 72 hours (§2). Wherever a backup is kept, a place is kept too (§2) |
  | 0155 §11, *When copying fails* | One case closes earlier than 72 hours: somebody withdraws something while nothing at all answers (§4) |
  | 0155 §11, *After a restore* no. 3 | "What the copy can't show waits" becomes three levels (§5). The third is today's rule |
  | [0167](0167-changes-reach-the-backup-within-seconds.md) §11 | "Repeat what was taken back" runs after every way back, the ordinary one too (§5). The old server's database is a source, if it can be read (§6) |

- 0154 §11 stays word for word. [0162](https://github.com/ZayinSoftware/Ekklesia/pull/448) §10 goes with this one, and keeps its stricter rule for who
  is a keyholder.

## Context

A server dies without warning. The backup brings the database back up to some moment. If somebody took something back after that moment, nobody knows.
0155 §11 therefore lets nothing count that the copy can't show, and the first version of 0157 §9 drew the consequence: since no copy can show that
nothing came after it, **everybody in the church would have to answer in person after every broken disk.** That is right about what can be known,
and wrong as an ordinary Saturday.

The uncertainty has one cause: a withdrawal is saved here first and leaves the server afterwards. So the way out isn't a better guess after the failure.
It is another order before it.

**What no design can do.** A withdrawal has to take effect at once, also when nothing outside can be reached. In that moment only this server knows of
it, and if it is lost then, the withdrawal is lost too. Such moments can be made rare, short and **visible to everybody while they last,** so that
afterwards one question settles them. They can't be made impossible, and Ekklesia says so.

## Decision

### 1. What counts as a withdrawal

A list in Core, the same as in 0167 §11. Whoever adds something that can be taken back adds it here, and a test fails for a table that is on neither
side.

| | |
| --- | --- |
| **About a person** | A request to be erased, calling one off, and that it became final. A restriction. An address that must not be used any more |
| **What rests on a yes** | A withdrawn consent, a public name or page taken down, a subscription ended |
| **For somebody else** | A guardian who isn't one any more, an agreement a guardian took back, somebody who may no longer collect a child |
| **What somebody may do** | A role, a permission or the right to give one that ended. An Account made inactive |
| **How somebody signs in** | A password, passkey, app or recovery code that was replaced, removed or used up, by the person or by somebody else, an administrator's own too. A device whose pairing ended |
| **What protects** | A legal hold that was placed. A limit that the church made stricter |

- **All of these only take away or hold still.** So an older state can only allow *too much*. If something that *gives* is lost, such as a new role,
  nobody is harmed, and it is given again. Calling off an erasure is on the list all the same, because an erasure can't be undone.
- **Sessions and links from emails need nothing.** Every restore ends all of them (0167 §11).
- **One step in Core makes all of these changes,** for modules too: a module says which of its tables hold such things (0167 §11), and asks Core to
  write the line before it saves the change.
- **It isn't for lost work.** A new address or a changed roster comes back as far as the backup goes, and 0167 §5 says what may be missing.

### 2. Recorders

A **recorder** keeps the history's entries (0155 §11) and answers whether it has them. There are two sorts, with the same files, the same keys and the
same program. No second system is added.

| | A **place** of 0155 §11 | A **drive of the server's own** |
| --- | --- | --- |
| What it is | A write-once folder on a storage in the building, or a locked storage elsewhere | A second disk or a USB stick. Not the database's disk, which Ekklesia checks |
| Survives | The server. In another building also a fire | A broken disk or mainboard: it is taken out and read |
| Counts for the 72 hours, and shows who is a keyholder | Yes | **No.** Whoever controls the server can change it |
| Shows what was taken back | Yes | Yes, except after a break-in |

- **At least one place off the server, as today.** Setup asks for two recorders, one in the building and one outside, and says what one alone means
  (§5). Neither has to be a cloud, and none is run by Ekklesia's makers. What lies there can't be read without the church's own recovery kit.
- **Wherever a church keeps a backup, it keeps a place beside it.** Otherwise a fire could leave a backup that nobody can open again, because nothing
  shows what was taken back or who is a keyholder. So a place in another building isn't asked of every church. It is asked of each that has a backup
  there, and only such a church could come back after a fire at all.
- **Which recorders count is written down in the recorders,** each time it changes, before it is used:
  - one that doesn't answer is taken out, and one of the others has that in writing;
  - one that comes back, or a new one, first gets everything it lacks. **It counts again only when one that already counts has that in writing.**
    Otherwise two recorders could each believe to be the only one;
  - a recorder never takes a line while an earlier one is missing.
- Each minute every one gets a sign of life, which names the others that count (0155 §11). The number of the newest line goes along with the seals
  that leave by other ways, such as the warning mails (0155 §11). So a recorder that was itself put back to an earlier state shows, also if it is the
  only one.
- **A server that was replaced** gets no answer from any recorder any more, because each number is given once (0162 §10). If it runs on somewhere, §4
  closes it.

### 3. Written down first

```text
"I take it back" ─► a line goes to every recorder at once ─► it is saved, and in effect ─► "In effect here"
                         │                                                                   + "Safe for a restore", if all have it
                         └─ 3 seconds at most. Then it is saved in any case
```

1. **The line first.** It says what is being taken back, for which reference, and all that is needed to do it again. It is numbered, chained to the line
   before, signed, and encrypted by Core like an entry. Nobody's name is in it. A recorder has it only when it was read back from there.
2. **Then the withdrawal itself,** in any case, at the latest after 3 seconds. A drive or a storage in the building should answer in some hundredths
   of a second. The 3 seconds are a first number, to be settled with a real storage. The copying program does the writing and Core only waits for it,
   so a storage that hangs holds nothing up.
3. **Two statements, never mixed up:**
   - ***In effect here*** comes at once, always;
   - ***Safe for a restore*** comes when **every** recorder that is set up has the line. Until then the page says which has it: "Kept in the building
     since 14:03. Not in the other place yet." The person is told when it becomes true, if there is a way to reach them.
4. **Where nobody may learn what was answered,** such as on a guardian's page
   ([0169](https://github.com/ZayinSoftware/Ekklesia/pull/452) §5), a line is written for every answer, also for one that takes nothing back. The words,
   the wait and §4 are then the same for all of them. Otherwise whoever reads that mailbox could tell a no from a yes.
5. **A line without its withdrawal** is left when the server dies in between. After a restore it counts as done, for exactly this person and this one
   thing. Only a cancelled erasure is the other way round: it goes on waiting, and the person is asked.
6. **An ordinary restart loses nothing** and needs none of this. Core closes a line that was left open.

What *gives* authority still counts nowhere until every place has it (0162 §10). Whoever controls the server could write false lines. They could only
take something away with it.

### 4. When nothing answers

- **One recorder is out, another answers:** everything goes on. The page says what is missing, and 0155's warnings and 72 hours run as they do today.
- **None answers.** Every page says to everybody who is signed in: **"Nothing is being kept outside this server since 14:03."**
  - Work goes on, within 0155's limit, as long as nobody takes anything back.
  - A withdrawal takes effect at once. **From the first one on, nothing about people is opened,** for anybody, until a recorder answers and has it.
    The page doesn't say what it was, nor from whom. Whoever withdrew reads: "In effect here. Kept nowhere else yet. If this server is lost before we
    tell you otherwise, please ask again."
  - Signs, screens, media, the calendar and all else without people's information go on. So does a page that is public already, if its own entry is
    kept somewhere and nobody on it took anything back ([0174](https://github.com/ZayinSoftware/Ekklesia/pull/454) §5): it opens nothing new.
- **Why close.** Nobody but the server knows of this withdrawal, and nobody could ask for it afterwards. The closed pages are what everybody can
  remember. And it is soon over: the storage is switched on again, or a phone gives the server internet for a minute.
- **Nobody can skip it.** There is no setting, permission or command for it, and no confirmation that accepts the risk for others.

### 5. Three ways back

Every restore reads all recorders it can reach, before anybody can sign in, and does again whatever the database lacks (0157 §9 has the order). It can
run twice without harm. Then Core works out which of the three it is. **Nobody chooses it, and nobody can raise it.** As 0155 has it, nothing about
people opens after a restore before one place was checked. A drive of the server's own doesn't replace that.

| | 1. Complete | 2. Trustworthy in part | 3. Uncertain |
| --- | --- | --- | --- |
| **When** | Every recorder that counted at the end can be read, and they fit. Or the old server's database can be read to its end (§6) | One that counted, and may know more, is lost. The others show until when they are sure | The open time is longer than 24 hours or isn't known. Or a break-in. Or two histories contradict each other |
| **What opens** | **Everything, by itself** | All that is proven, at once. The rest after a few people have answered | Nothing about people, until each is settled |
| **Who has to do something** | **Nobody.** With one recorder at the end: two keyholders answer one question | The staff, and those who could have withdrawn something themselves | Everybody it can be about |

**1. Complete**

- **Validated, not assumed.** Every quarter of an hour, and whenever the recorders change, a line carries a fingerprint of *all* that is taken back at
  that moment. After the repeating, Core works it out from the restored database and compares, with the lines that came after it. Only if both are
  equal does the door open. Otherwise it stays closed and Doctor says what differs.
- **At least two recorders counted at the end,** their last signs are from the same minute, and nothing else shows that the server ran longer, such as a
  newer piece of the backup: nobody is asked anything. Staff, administrators, passwords and agreements count as they did, less what was taken back.
- **Only one counted at the end:** from it alone nobody can tell a server that died from one that went on without it. Then the notice of §4 was on every
  page. So **two keyholders who count answer one question, once, for everything:** "When Ekklesia was last used, did the pages say that nothing is
  being kept?" *No* is complete. *Yes*, or *we don't know*, is one of the other two. They state a fact that everybody could see. They accept no risk.
  If the place that shows who they are (0162 §10) is only out of reach, this waits for it.
- **Its limit:** two recorders are cut off in the same minute, the server goes on without both, somebody withdraws something, nobody mentions
  the closed pages, and then the server is lost. Then that one withdrawal is missing, and whoever made it had been told to ask again.

**2. Trustworthy in part**

The typical case is a fire or a theft that takes the server together with the recorder in the building. The outer one is sure up to its last sign.
What came after that is the **open time**, often a minute. Whatever was taken back in it was called "not in the other place yet".

| Who could have taken something back in the open time | How it is settled |
| --- | --- |
| Keyholders and administrators | By 0162 §10 |
| **Staff,** for themselves or for others | An administrator who counts goes through the list of who may do what, and confirms each by name. Each of them has signed in and was recognised by one other person (0162 §3c). Then each says **for themselves** what they took back for anybody in the open time, or that it was nothing |
| **Whoever has no Account** | Nothing. Only staff could have entered it for them, and those have answered. If they had a link by which they could take one thing back, such as a subscription, where their name appears, or a guardian's agreement, just that one thing stays off until they say yes again. A new link for it goes to them |
| **Whoever has an Account** | They answer one question, from home: "Did you take anything back after 18:40?" It takes their sign-in **and** a code to a contact that has been theirs for 90 days, or somebody who recognises them (0157 §2). Until then they are held back, each on their own. All others are back |

- **Only what gives too much is affected:** what the restored state allows and somebody could have ended in the open time.
- **The answer only ends the wait.** It doesn't open the person's own page or their copy. Those rest like after a changed sign-in, until 0162 §3c is
  met. So whoever answers with a stolen sign-in learns nothing.
- **It opens piece by piece,** and the page shows who is still missing. Silence isn't an answer, and nobody answers for another person.
- **If one of the staff can't be asked,** those for whom they could have entered something wait.
- Longer than 24 hours nobody remembers reliably what they entered. Then it is the third level.
- **As soon as the missing recorder can be read after all,** all of it is settled at once. If it is only out of reach, Core says so first, because a
  phone's internet is quicker than any question.

**3. Uncertain**

The rule that 0157 §9 had for every failure is kept here, and only here: who may open something is confirmed by name, whom it is about answers
for themselves, what rests on a yes is asked again, and no sign-in that only the backup knows shows who somebody is.

- **It is narrowed first.** For each sort of §1 the time since which it is uncertain is worked out on its own. Whoever could have taken back nothing
  since then isn't asked. After a break-in the time begins when the attacker had control, if that is known.
- **If it can't be narrowed, everybody is asked.** That is the last resort.
- Nothing about it can be shortened by a confirmation, by an administrator, by keyholders or by waiting.

**Nothing left.** If every place is lost, nobody can show who is a keyholder either, and so nobody could recognise anybody. People's information then
stays closed in that installation (0162 §10), also when a backup is there. That is why §2 wants a place beside each backup. It is [the maintainer's
choice](#for-the-maintainer).

### 6. The old server is the best witness

Most servers that "die" have a disk that can still be read. **A copy of the old data directory** is started in the same temporary PostgreSQL that 0167
§11 uses, of the same version and without a network. It finishes its own log as after a power cut and is then handed over as a dump, with the same
checks. If it is the recorded installation, and no recorder and no backup knows anything later, this is a complete recovery with nothing to repeat.

- A copy, never the disk itself. If it is encrypted, its passphrase is needed.
- A disk that was itself put back to an earlier state shows up, because a recorder knows a later line.
- *Not tried yet:* this, and going on from the old change log when only that can be read. Both are tried with a killed server before they are built.

### 7. What goes on whatever happens

Signs, screens, media, the calendar and everything else without people's information start with the restore, in all three levels. So do asking to be
erased, being left out, and periods that end, because they open nothing. No level closes Ekklesia as a whole.

## The Saturday evening

A church of 70. 28 have an Account, 42 don't, and 11 of those are children. Six people work with people's information, two of them are administrators,
and three are keyholders. All are invented. At 18:38 **Anna** asks for her information to be erased, from her phone. At 18:39 **Ben**, who plans the
roster, replaces a password that somebody had stolen. At 18:40 the server is gone.

**Until a machine is there again,** nothing depends on this decision: the roster is what was mailed and printed. Screens go on with what they have, but
one that is restarted without the server can't begin (Signage ADR 0006). Children's rooms have their printed list. Ekklesia has no livestream yet
(ROADMAP, Stage 11), so whatever the church streams with today isn't touched.

**When it has been restored,** say at 7 on Sunday:

| | **A. The storage outside is there** (and one in the building) | **B. It is unavailable:** no internet since 17:10. The one in the building is there | **C. It is stale:** the one in the building broke in autumn, and the outer one has refused its password since Wednesday | **D. A fire:** the building's is gone, the outer one is sure until 18:40 | **E. All of it is lost,** only an old backup is left |
| --- | --- | --- | --- | --- | --- |
| **Level** | 1, by itself | 1, after two keyholders have said "no" once | 3, since Wednesday. The pages had been closed since the first withdrawal after that, and everybody knew | 2, with an open time from 18:40 | None. Stays closed |
| **Sunday's roster** | There, Ben can change it | The same | Its dates and gaps are there. Names come back with each answer | Whoever plans sees the names of the 42 after six short answers, but for a young volunteer's (below). The other 28 with their own. In emails and on paper it says "Covered" for whoever had a link to choose where their name appears, until they tap yes again | Without names |
| **The directory** | There, without Anna | The same | Closed. Fills person by person | The 42 are back on Sunday morning. The 28 as they answer | Closed |
| **Children, and who their guardians are** | As they were, less what was taken back. What Check-In needs is its own design's, and until then no such module runs | The same | Closed. The office confirms each guardian first. Printed lists | Back with the staff's answers. What a guardian could take back by a link or their Account, such as a young volunteer's name on the roster, waits for the guardian | Closed. Printed lists |
| **What staff may do** | As it was | The same | Each confirmed by name | Six confirmations and six answers | Nothing about people |
| **Screens and media** | Go on | Go on | Go on | Go on | Go on |
| **Anna's request** | Waits as before, and she is on no page. She had read "safe for a restore" | The same. She had read "kept in the building, not in the other place yet" | Lost with the server. She had read "kept nowhere else, please ask again". She is held back like everybody, and is asked | Her line is in the outer one, so it waits as before. Had it come after the last sign: held back until she answers | Lost. Nothing about her can be opened |
| **The stolen password** | Doesn't work | Doesn't work | Would work again. So it opens nothing about people, and Ben sets a new one after he was recognised | Doesn't work. Had it come after the last sign: as in C | Opens nothing about people |
| **What the church has to do about it** | **Nothing** | One question to two people | Ask everybody. The warnings since Wednesday said so | About six people at church, and 28 answers from home | Begin again (0162 §6a), or find a place after all |

C and E aren't bad luck with a server. In C both recorders had been out for days, with a warning on every page. In E every copy of the history was
lost, for example because all of them were in one building.

## What changes in accepted decisions

| | Gives | Costs | If it isn't wanted |
| --- | --- | --- | --- |
| **0155 §11: the line before the withdrawal** | After an ordinary failure nobody has to be asked | Each withdrawal takes up to 3 seconds when the outer place is slow. Openings don't get slower | Everybody is asked after every failure, or withdrawals can be lost without a word |
| **0155 §11: a drive of the server's own as a recorder** | A church without a storage in the building gets the first level for the price of a USB stick, and an internet failure closes nothing | One more thing that can break. It doesn't help against theft, and never counts for the 72 hours | Such a church closes at the first withdrawal during an internet failure |
| **0155 §11: closing when nothing answers and somebody withdraws** | What is lost then is known to everybody, and one question settles it | People's information can close before the 72 hours, by one person's withdrawal. With two recorders it takes two failures at once, with only one it takes one | The 72 hours run as they do. After such a failure nobody can say whether something is missing, and the third level applies to all |
| **0155 §11: a place beside every backup** | No fire leaves a backup that can't be opened | A second locked storage for a church that has a backup elsewhere | As today: recommended |
| **0155 §11 no. 3: three levels** | "Everybody confirms anew" is left for the cases in which nothing else is honest | More cases to build and to test | After every failure the third level |
| **0167 §11: repeating after every way back, and the old disk** | A line that isn't in the backup yet isn't lost | It has to be safe to run twice | A gap of seconds between the two copies |

## For the maintainer

| | Proposed | Otherwise |
| --- | --- | --- |
| **1. Closing when nothing answers** (§4) | From the first withdrawal on, nothing about people opens until a recorder answers | Nothing closes before the 72 hours, and after a loss in that time everybody is asked |
| **2. When nobody is asked, and when two are** (§5) | If two recorders stopped in the same minute, nobody is asked, though one last withdrawal could be missing if both were cut off at once and the server ran on. If only one was left at the end, two keyholders say whether the notice was on the pages | The question is always asked. Or, with one recorder, it is the second level at once: staff and everybody with an Account answer |
| **3. After a fire or a theft** (§5) | Staff answer for what they entered, up to 24 hours back. That is their word, no proof. Whoever has an Account answers for themselves from home, with their sign-in and a code. Somebody who holds both could answer in their name, and would learn nothing by it | Everybody answers for themselves, those without an Account too, and is recognised by somebody at the church |
| **4. A place beside every backup, and nothing left** (§2, §5) | It becomes a condition for real people's information. If all is lost anyway, people's information stays closed for good in that installation | Recommended only, as today. Or: a second place in another building is asked of every church |

## Order

| Slice | What | Needs |
| --- | --- | --- |
| 1 | Lines, recorders and the state of who counts, with 0155 §11's copying | 0155's copying (Stage 2.5b) |
| 2 | "In effect here", "safe for a restore", the notice and the closing | 1 |
| 3 | Repeating after every way back, with the fingerprint and the first level | 1, 0167's restore |
| 4 | The old disk as a source | 3, and the trial |
| 5 | The second and third level, with 0157 §2's ways to recognise somebody | 3, 48a-3, 0162 |

All of it comes before real people's information, together with 48a-7 of 0157. Whatever can be taken back before then is on 0167 §11's list as today.

## What has to be shown

With real recorders, a killed server, and invented people.

- **The Saturday, in all five columns,** with Anna and Ben. Each row is looked at through the API and the pages.
- The server is killed at every step between "I take it back" and the answer, and before and after every change of who counts. No recovery is called
  complete while something is missing that was in effect with people's information open.
- **The only recorder goes silent on Thursday, an administrator is ended on Friday, the server is lost on Saturday.** The recorder is read and fits.
  Nobody comes back without the question, and "yes" leads to the third level.
- The same, and on Friday a new recorder is added while the old one is silent. It doesn't count, and the page says so.
- The outer place is out for ten hours. Nothing closes, and nothing is called "safe for a restore". A withdrawal in that time survives the loss of the
  server, by the recorder in the building.
- Nothing answers, and somebody withdraws a consent. It holds at once, everything about people closes, screens go on, and no administrator, keyholder,
  command or setting opens it. One recorder comes back: it gets all lines, then it opens.
- A line is taken out of a recorder, two are exchanged, and one comes from another installation. Each is noticed. One recorder is put back to an earlier
  state: the other shows it.
- The fingerprint doesn't fit, because a module's table was changed by hand: the door stays closed.
- After a fire: a member of staff doesn't answer, and exactly those whom they could have entered stay held back. An administrator tries to answer for
  them.
- A stolen recorder shows no name, no reference that leads anywhere, and no kind of withdrawal.
- The repeating runs twice, and after an ordinary restore, a nightly one, an earlier moment and the old disk. The result is the same.
- After a break-in the server's own drive isn't believed.
- Somebody answers the question of the second level with the old, stolen password: refused without the code. With both: the wait ends, and their own
  page stays closed.
- A storage hangs in the middle of a line: the withdrawal takes effect after 3 seconds all the same.
- The replaced server is switched on again: no recorder answers it, and at the first withdrawal it closes.
- The only recorder is put back to last week's state: the number in the newest warning mail shows it, and nothing is called complete.

## Privacy

PRINCIPLES §17B's five questions. **Which information:** none that isn't in the history anyway. A line has a reference and what was taken back.
**Why:** so that a withdrawal holds after the server is lost. **Who can open it:** a restore with the recovery kit, and nobody else. A drive that is
taken out of the server can't be read. **Where the entry is made:** in Core, with the withdrawal. **When it ends:** a line ends with the entry it
belongs to (0155 §10).

## Consequences

- After an ordinary failure a church restores its backup and goes on. Nobody is asked anything.
- A USB stick, or a storage in the building, makes the difference between that and a question to two people.
- Every page and email that says "done" about a withdrawal has two sentences, and the second can come later.
- A church that ignores the warning that nothing is being kept pays for it after a loss, and only then.
- Everything that can be taken back, in Core and in modules, goes through one step in Core. A module that keeps such a thing by itself can't be started.

## Alternatives

- **Everybody confirms after every failure.** The first version. Honest and unbearable, so sooner or later somebody would ask for a way around it.
- **Take the last copy as complete if it is only seconds old.** It assumes what can't be known: the last confirmed copy never proves that nothing came
  after it.
- **Wait for a place outside before a withdrawal takes effect.** Then nothing could be missing. But without internet nobody could take anything back.
- **PostgreSQL's synchronous standby.** It needs a second server, stops all work when that one is away, and makes everything wait, not only withdrawals.
- **A service of Ekklesia's makers as the witness.** Simple to run, and it would make every church depend on us and tell us when somebody withdraws
  something.
- **Somebody's word for when the server died.** It opens nothing by itself here. The one question is about something else: what was on everybody's
  screen.
- **The browser keeps the line and hands it to the restored server.** It can help in §4's rare case and can be added. It is no guarantee, because
  browsers forget.
- **An override for an emergency.** 0154 and 0155 have none, on purpose. This decision makes it needless in the ordinary case instead.

## What was tried

**The rule itself, as a small program** that goes through every possible order of events: recorders that fail and come back between any two steps,
lines that are slow, changes of who counts, and the server lost after any step, with two and with three recorders. In each state every combination of
recorders is read, and the verdict compared with what really happened. The right version holds in all 1.2 million states. Seven versions with one
deliberate mistake were each caught, among them: saving before writing the line, a recorder that counts again without a witness, a recorder that takes
a line while an earlier one is missing, and a new one that is added while the only other is silent.

- The third of these was a mistake in this text's own first draft, and the check found it.
- It also showed what §5 rests on: **whenever something is missing although every recorder that counted can be read, the notice of §4 was on the pages
  when the server was lost.** So the one question covers it.
- It checks the rule, not a program: no real storage, network or database was part of it. A storage that says "saved" and hasn't saved defeats every
  rule. The backup's trials found one that did (0167), which is why a recorder counts only after reading back.
