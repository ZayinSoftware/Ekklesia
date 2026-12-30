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
  | 0155 §11, *After a restore* no. 3 | "What the copy can't show waits" becomes three levels (§5). The third is today's rule. **In one case it doesn't wait** (1b), though nothing proves that nothing is missing. That is the maintainer's to decide |
  | [0167](0167-changes-reach-the-backup-within-seconds.md) §11 | "Repeat what was taken back" runs after every way back, the ordinary one too (§5). The old server's database is a source, if it can be read (§6) |

- 0154 §11 stays word for word, its last sentence above all: "Where that can't be established, the installation says so and doesn't pretend."
  [0162](https://github.com/ZayinSoftware/Ekklesia/pull/448) §10 goes with this one, and keeps its stricter rule for who is a keyholder.

## Context

A server dies without warning. The backup brings the database back up to some moment. If somebody took something back after that moment, nobody knows.
0155 §11 therefore lets nothing count that the copy can't show, and the first version of 0157 §9 drew the consequence: since no copy can show that
nothing came after it, **everybody in the church would have to answer in person after every broken disk.** That is right about what can be known,
and wrong as an ordinary Saturday.

The uncertainty has one cause: a withdrawal is saved here first and leaves the server afterwards. So the way out isn't a better guess after the failure.
It is another order before it.

**What no design can do.** A withdrawal has to take effect at once, also when nothing outside can be reached. In that moment only this server knows of
it, and if it is lost then, the withdrawal is lost too. Such moments can be made rare, short and **visible to everybody while they last,** so that
afterwards those whom it concerns can be told exactly what to do again. They can't be made impossible, and **no silence proves that there was none.**
Ekklesia says so.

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

1. **The line first,** once everything was checked: who asks, whether they may, and every yes that is needed. Otherwise a refused request would leave
   a line that takes something away. It says what is being taken back, for which reference, and all that is needed to do it again. It is numbered,
   chained to the line before, signed, and encrypted by Core like an entry. Nobody's name is in it. A recorder has it only when it was read back from
   there.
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
   - **The change itself can still refuse,** though everything was checked: two administrators give up their administration in the same second, and
     the second one would be the last. Then a second line says that the first didn't take effect. **It counts only if no sign of life lies between the
     two,** which is a minute at most. Otherwise whoever controls the server could undo any earlier withdrawal with it.
   - If that second line can't be written, or comes too late, the first one counts after a restore. Every line that was left alone is named there: to
     the person it is about, and for authority over the church to the two keyholders who confirm, so that they can put it right.
6. **An ordinary restart loses nothing** and needs none of this. Core closes a line that was left open.

- **What *gives* authority still counts nowhere** until every place has it (0162 §10). What is only halfway there when somebody takes something back is
  stopped, and void everywhere, also in a restore that reads just the first place. **A withdrawal is never void:** one recorder that has it is enough.
- **Which of the two came first** is decided by one row in the database that both lock for a moment, never by when something arrives in a place. That,
  and how places that differ still show one history, is in §5 of 0162's companion ([#448](https://github.com/ZayinSoftware/Ekklesia/pull/448)) and
  isn't built a second time. When somebody's authority over the church ends, both apply: the line of this decision first, and then 0162's own entry.
- Whoever controls the server could write false lines. They could only take something away with it.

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

### 5. The ways back

Every restore reads all recorders it can reach, before anybody can sign in, and does again whatever the database lacks (0157 §9 has the order). It can
run twice without harm. Then Core works out which of the ways below it is. **Nobody chooses it, and nobody can raise it.** As 0155 has it, nothing about
people opens after a restore before one place was checked. A drive of the server's own doesn't replace that.

**What can be proven, and what can't.** Up to the last sign of a recorder that is whole, everything is proven. Then comes the **open time,** until the
old server was really gone. No recorder can show what happened in it, however short it was. Two that fell silent in the same minute are a strong sign
that the server stopped then. They are no proof: the program that writes to both could have stopped alone. So the word *complete* is used only where
the end itself can be shown, and everywhere else Ekklesia names the minute from which on something can be missing.

| | 1a. Proven complete | 1b. No sign of a gap | 2. In part | 3. Uncertain |
| --- | --- | --- | --- | --- |
| **When** | The server stopped by itself, and its last line is in every recorder. Or its own disk shows its end (§6) | Every recorder that counted at the end can be read, and they fit. At least two, silent since the same minute, and nothing else knows of anything later, such as a newer piece of the backup or a mail with a later number. Or one, and two keyholders know of nothing later either | One that counted, and may know more, is lost | Ekklesia was used for more than 24 hours after the last sign, or nobody knows. Or a break-in. Or two histories contradict each other |
| **What can be missing** | Nothing | What was taken back in the open time while nothing at all answered. Whoever did it had read "please ask again" | The same, and what only the lost recorder had | Anything since then |
| **What opens** | Everything, by itself | People's information, by itself. Four things wait (below) | What is proven, by itself. The rest as it is settled | Nothing about people, until each is settled |
| **Who has to do something** | Nobody | Two keyholders, once. Everybody a code at their first sign-in | The staff, and those who could have taken something back themselves | Everybody it can be about |

**In all of them it is validated first.** Every quarter of an hour, and whenever the recorders change, a line carries a fingerprint of *all* that is
taken back at that moment. After the repeating, Core works it out from the restored database and compares, with the lines that came after it. Only if
both are equal does the door open. Otherwise it stays closed and Doctor says what differs. That proves what the recorders have. It says nothing about
the open time.

**1b. No sign of a gap**

- **What can be missing, exactly.** A withdrawal is only then in no recorder that can be read when none answered while it was made (checked in every
  order of events, [below](#what-was-tried)). Then every page said that nothing is being kept, everything about people was closed from that moment on,
  and whoever made it had read: "Kept nowhere else yet. If this server is lost before we tell you otherwise, please ask again." Nobody who had read
  that it is kept, even in one place, can be affected.
- **What it would mean,** until it is done again: somebody whose permission had ended has it back. A consent or a public name that was withdrawn counts
  again. A guardian who had ended is one again. A hold is missing. A password that was replaced fits again.
- **Opening all the same is a choice, and it is [the maintainer's](#for-the-maintainer).** It lets something count that the copy can't show, and so
  0155 §11 no. 3 changes for this one case. It is never called complete, on no page and in no entry.
- **So that it stays small, four things hold after every restore that has an open time,** on the next two levels as well:
  1. **It is said, to those whom it concerns.** At their first sign-in, and for 30 days on each page: "Everything up to Saturday, 18:40 is back. If you
     took something back after that, please do it again." Whoever may place holds, end permissions or confirm guardians gets it by mail as well.
  2. **An old password opens nothing about people by itself.** Every restore ends all sessions (0167 §11). The first sign-in after it also takes a
     code to a contact that has been theirs for 90 days, or somebody who recognises them (0157 §2). Until then the Account opens nothing about people,
     and gives and confirms nothing.
  3. **Authority over the church waits.** An administrator's rests until two keyholders who count confirm it, once, for all of them together (0162
     §10). Everyday work doesn't wait for it.
  4. **Nothing becomes final for seven days:** no erasure (0157 §9 has more), no key destroyed, no module's information deleted, no period ended. So a
     hold or a cancellation that is missing can be made again.
- **With only one recorder at the end** nothing beside it speaks for the minute in which the server stopped. Then this level takes the word of the two
  keyholders, before people's information opens: "Do you know of anybody who used Ekklesia after 18:40, or who read that nothing is being kept?" It is
  their word and no proof. If both say no, it is this level. If one of them says yes or doesn't know, it is one of the next two. If the place that
  shows who they are (0162 §10) is only out of reach, this waits for it.

**2. In part**

The typical case is a fire or a theft that takes the server together with the recorder in the building. The outer one is sure up to its last sign.
Whatever was taken back after it was called "not in the other place yet", but no page said that nothing is being kept. The four things above hold
here too. And of what somebody could have taken back in the open time, nothing counts by itself:

| What could have been taken back | What brings it back, and nothing else does |
| --- | --- |
| Authority over the church | Two keyholders (0162 §10) |
| **A role, a permission, the right to give one, an Account that is active** | A yes by name, from somebody who may give it and was confirmed before. The one who gets it was recognised by one other person (0162 §3c). **No statement by anybody that they took nothing back counts for this** |
| **That somebody is a guardian, and who may collect a child** | The office confirms it with the guardian, by name |
| **What rested on somebody's yes, if they could have ended it themselves,** by their Account or by a link: a consent, a public name, a subscription, a guardian's agreement | Their own yes to that very thing |
| **That somebody with an Account isn't held back:** they could have asked for it, or to be erased | Their own answer, from home: "Did you ask us for anything after 18:40?" It takes their sign-in and the code of no. 2, or somebody who recognises them |
| **What only staff could have entered,** for the people without an Account: a consent, being left out, a request | Each member of staff says for themselves what they entered in the open time, or that it was nothing, after being recognised by one other person. This is their word |
| A stricter limit that the church had set | Whoever may set it looks at the page of limits, once |

- **An answer settles what is the answerer's own, and nothing of anybody else's.** Somebody who signs in as Ben, with his old password and his
  mailbox, can bring back into use what is known about Ben, and say yes in his name to what is optional about him. They can't bring back a permission,
  his or another's, nor anything about anybody else. For a child's agreement the office has talked to the guardian first. Ben is told of the answer at
  every contact he has, also at one that was replaced in the last 90 days, and his own page stays closed as after a changed sign-in (0162 §3c).
- **The staff's word is the one exception,** and what it can get wrong is part of [the maintainer's choice](#for-the-maintainer): somebody without an
  Account asked to be left out or erased, or withdrew a consent, in the open time, and the one who entered it forgets that or denies it. Then that
  person is in the directory again, until they ask again. It never gives anybody a permission, a guardian or a child.
- **It opens piece by piece,** and the page shows what is still missing. Silence isn't an answer, and nobody answers for another person. **If one of
  the staff can't be asked,** those for whom they could have entered something wait.
- **The end of the open time needn't be proven here,** because everybody says what they did after 18:40, whenever that was. If Ekklesia was used for
  more than 24 hours after it, nobody remembers reliably, and it is level 3.
- **As soon as the missing recorder can be read after all,** what it shows counts, and only what it can't show is still asked. If it is only out of
  reach, Core says so first, because a phone's internet is quicker than any question.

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

Most servers that "die" have a disk that can still be read, and everything that ever took effect is on it. **A copy of its data directory** is started
in the same temporary PostgreSQL that 0167 §11 uses, of the same version and without a network. It finishes its own log as after a power cut and is
then handed over as a dump, with the same checks.

**It shows the end, and so 1a, only if it is the very disk the server ran on last.** That no recorder and no backup knows anything later isn't enough,
because a second and newer state could exist somewhere. So all of this has to hold:

- at each start Ekklesia writes a line with the number of that start and the disk's own name, as its maker gave it. The disk that is connected now has
  that name, and the newest start that any recorder knows is on it;
- it is that disk itself, connected and read. While it is here, the server can't have gone on with it somewhere else;
- its last sign is no older than that of any recorder.

**A virtual disk, an image, a snapshot, one half of a mirror and a storage in the network don't show it:** there can be a second one. What is on them
counts like a recorder's lines, and shortens the open time. Then it is 1b or 2. After a break-in it counts for nothing that opens.

- Ekklesia never writes to the disk. If it is encrypted, its passphrase is needed.
- *Not tried yet:* this, whether ordinary machines give a name that can be relied on, and going on from the old change log when only that can be read.
  All three are tried with a killed server before anything is built. Where the name can't be relied on, it is 1b.

### 7. What goes on whatever happens

Signs, screens, media, the calendar and everything else without people's information start with the restore, on every level. So do asking to be erased
and being left out, because they open nothing. Periods go on running, and what is final waits (§5). No level closes Ekklesia as a whole.

## The Saturday evening

A church of 70. 28 have an Account, 42 don't, and 11 of those are children. Six people work with people's information, two of them are administrators,
and three are keyholders. All are invented. At 18:38 **Anna** asks for her information to be erased, from her phone. At 18:39 **Ben**, who plans the
roster, replaces a password that somebody had stolen. At 18:40 the server is gone.

**Until a machine is there again,** nothing depends on this decision: the roster is what was mailed and printed. Screens go on with what they have, but
one that is restarted without the server can't begin (Signage ADR 0006). Children's rooms have their printed list. Ekklesia has no livestream yet
(ROADMAP, Stage 11), so whatever the church streams with today isn't touched.

**When it has been restored,** say at 7 on Sunday. If the dead server's own disk can be read (§6), A, B and C are *proven complete*: nobody is asked
anything, and nothing waits. The table is for the case that it can't.

| | **A. The storage outside is there** (and one in the building) | **B. It is unavailable:** no internet since 17:10. The one in the building is there | **C. It is stale:** the one in the building broke in autumn, and the outer one has refused its password since Wednesday | **D. A fire:** the building's is gone, the outer one is sure until 18:40 | **E. All of it is lost,** only an old backup is left |
| --- | --- | --- | --- | --- | --- |
| **Level** | 1b, by itself | 1b, after two keyholders have said that they know of nothing later | 3, since Wednesday. The pages had been closed since the first withdrawal after that, and everybody knew | 2, with an open time from 18:40 | None. Stays closed |
| **Sunday's roster** | There. Ben can change it after his first sign-in, with a code | The same | Its dates and gaps are there. Names come back with each answer | Whoever plans was confirmed by name, and sees the names of the 42 after six short answers, but for a young volunteer's (below). The other 28 with their own. In emails and on paper it says "Covered" for whoever had a link to choose where their name appears, until they tap yes again | Without names |
| **The directory** | There, without Anna | The same | Closed. Fills person by person | The 42 are back on Sunday morning. The 28 as they answer | Closed |
| **Children, and who their guardians are** | As they were, less what was taken back. What Check-In needs is its own design's, and until then no such module runs | The same | Closed. The office confirms each guardian first. Printed lists | The office confirms the guardians of the 11 by name, with a call. What a guardian could take back by a link or their Account, such as a young volunteer's name on the roster, waits for their own yes. Until then printed lists | Closed. Printed lists |
| **What staff may do** | As it was, after their first sign-in with a code. Authority over the church, such as changing who may do what, waits for two keyholders | The same | Each confirmed by name | Six confirmations by name, and six answers | Nothing about people |
| **Screens and media** | Go on | Go on | Go on | Go on | Go on |
| **Anna's request** | Waits as before, and she is on no page. She had read "safe for a restore". She is told again that it waits | The same. She had read "kept in the building, not in the other place yet" | Lost with the server. She had read "kept nowhere else, please ask again". She is held back like everybody, and is asked | Her line is in the outer one, so it waits as before, and she is told again. Had it come after the last sign: held back until she answers | Lost. Nothing about her can be opened |
| **The stolen password** | Doesn't work. Had Ben replaced it while nothing answered: it fits again, and opens nothing about people without the code to his mailbox | The same | Would work again. So it opens nothing about people, and Ben sets a new one after he was recognised | Doesn't work. Had it come after the last sign: as in A | Opens nothing about people |
| **What the church has to do about it** | **For Sunday nothing,** but a code at each first sign-in. Two keyholders confirm the two administrators in the days after | The same, but the two keyholders come first, and settle both in one step | Ask everybody. The warnings since Wednesday said so | About six people at church, calls to the guardians, and 28 answers from home | Begin again (0162 §6a), or find a place after all |

**What A and B can miss,** in one sentence: something that was taken back after both had fallen silent, while every page said that nothing is being
kept, and that nobody asks for again.

C and E aren't bad luck with a server. In C both recorders had been out for days, with a warning on every page. In E every copy of the history was
lost, for example because all of them were in one building.

## What changes in accepted decisions

| | Gives | Costs | If it isn't wanted |
| --- | --- | --- | --- |
| **0155 §11: the line before the withdrawal** | After an ordinary failure the congregation isn't asked | Each withdrawal takes up to 3 seconds when the outer place is slow. Openings don't get slower | Everybody is asked after every failure, or withdrawals can be lost without a word |
| **0155 §11: a drive of the server's own as a recorder** | A church without a storage in the building gets the first level for the price of a USB stick, and an internet failure closes nothing | One more thing that can break. It doesn't help against theft, and never counts for the 72 hours | Such a church closes at the first withdrawal during an internet failure |
| **0155 §11: closing when nothing answers and somebody withdraws** | Whoever loses something then was told so, and everybody could see it | People's information can close before the 72 hours, by one person's withdrawal. With two recorders it takes two failures at once, with only one it takes one | The 72 hours run as they do. After such a failure nobody can say whether something is missing, and the third level applies to all |
| **0155 §11: a place beside every backup** | No fire leaves a backup that can't be opened | A second locked storage for a church that has a backup elsewhere | As today: recommended |
| **0155 §11 no. 3: three levels** | "Everybody confirms anew" is left for the cases in which nothing else is honest | More cases to build and to test | After every failure the third level |
| **0155 §11 no. 3: in 1b what the copy can't show counts all the same** | After an ordinary failure people's information opens by itself | **This is weaker than what was accepted.** For one thing taken back in the open time, while nothing answered: a permission, a guardian or a consent counts again until somebody takes it back again (§5) | After every failure without a readable disk the second level: names, six answers, and one from each person with an Account |
| **0167 §11: repeating after every way back, and the old disk as a proof of the end** | A line that isn't in the backup yet isn't lost | It has to be safe to run twice | A gap of seconds between the two copies |

## For the maintainer

| | Proposed | Otherwise |
| --- | --- | --- |
| **1. Closing when nothing answers** (§4) | From the first withdrawal on, nothing about people opens until a recorder answers | Nothing closes before the 72 hours, and after a loss in that time everybody is asked |
| **2. After an ordinary failure, when the disk can't be read** (§5, 1b) | **People's information opens by itself,** if two recorders fell silent in the same minute. If only one was left, after two keyholders have said that they know of nothing later. Neither is a proof. **What can go wrong:** both were cut off, the server ran on, somebody took something back, had read "please ask again", and doesn't. Then a permission that had ended opens people's information again, somebody who had ended as a guardian is one again, a withdrawn consent shows a name again, or a hold is missing. A replaced password fits again, and opens nothing about people without a code. It is said on every page, authority over the church waits for two keyholders, and nothing is final for seven days | **Strict:** the second level after every such failure. Everybody with an Account is held back until they have answered from home, permissions are given again by name, and guardians are confirmed. Nothing unproven counts, and a church of 70 works on it for some days after each dead disk. Or in between: 1b only with two recorders, and with one the second level |
| **3. After a fire or a theft** (§5, 2) | Permissions, guardians and authority come back only by a yes by name. Whoever has an Account answers for themselves, from home. **For people without an Account the staff's word is enough,** for what they entered after the last sign. **What can go wrong:** one of them forgets or denies it, and somebody who had asked to be left out or erased, or had withdrawn a consent, is in the directory again until they ask again. And whoever has both Ben's old password and his mailbox can bring Ben himself back into use and say yes in his name, though they get no permission and nothing of anybody else's | Those without an Account answer for themselves too, and are recognised by somebody at the church. For a church of 70 that is 42 people more |
| **4. A place beside every backup, and nothing left** (§2, §5) | It becomes a condition for real people's information. If all is lost anyway, people's information stays closed for good in that installation | Recommended only, as today. Or: a second place in another building is asked of every church |

## Order

| Slice | What | Needs |
| --- | --- | --- |
| 1 | Lines, recorders and the state of who counts, with 0155 §11's copying | 0155's copying (Stage 2.5b) |
| 2 | "In effect here", "safe for a restore", the notice and the closing | 1 |
| 3 | Repeating after every way back, with the fingerprint, 1b and the four things that wait | 1, 0157 §2's code, 0162 §10, 0167's restore |
| 4 | The old disk as a source, and as a proof of the end (1a) | 3, and the trial |
| 5 | The second and third level, with 0157 §2's ways to recognise somebody | 3, 48a-3, 0162 |

All of it comes before real people's information, together with 48a-7 of 0157. Whatever can be taken back before then is on 0167 §11's list as today.

## What has to be shown

With real recorders, a killed server, and invented people.

- **The Saturday, in all five columns,** with Anna and Ben. Each row is looked at through the API and the pages.
- The server is killed at every step between "I take it back" and the answer, and before and after every change of who counts. Whatever was in effect
  while people's information was open is there again.
- Two administrators give up their administration in the same second. One stays, and a restore from a recorder shows the same one, also when the server
  is killed between the first line and the second: then the page names the line. Somebody asks for what they may not have, or with one yes where two
  are needed: no recorder gets a line. A line "didn't take effect" that is written an hour after the withdrawal it names changes nothing.
- **The program that writes to both recorders is stopped, and the server runs on.** Each kind of §1 is taken back, one at a time: everything about
  people closes at the first. Then the server is lost, and its disk can't be read. Both recorders show the same last minute. What was taken back is
  missing, no page, entry or mail says "complete", each names 18:40 and says what to do again, and nothing is final for seven days. The old password
  alone, and the old password with a new address, open nothing about people. An administrator who had ended can't give anybody anything before two
  keyholders have confirmed the list, and they aren't on it if one of the two says so.
- The same with the disk: connected itself, it is 1a, and all of it is there. As a copied image, a snapshot that is an hour old, one half of a mirror,
  and a virtual disk: never 1a.
- **The only recorder goes silent on Thursday, an administrator is ended on Friday, the server is lost on Saturday.** The recorder is read and fits.
  Nothing about people opens before the two keyholders have answered. One of them says "I don't know": it isn't 1b.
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
- **An answer gives nobody else anything.** After a fire the old password, the mailbox and an answer of "nothing" are used for a member of staff, for a
  guardian, for an administrator, and for whoever may give permissions, each of whom had taken something back for somebody else in the open time. No
  role, permission, guardian, agreement, consent or hold of anybody else counts afterwards, and none of their own either, until the yes by name that
  the table in §5 asks for. The person themselves is told at every contact.
- After a fire a member of staff says "nothing" and is wrong: exactly what §5 names is back, for the person without an Account whom they had entered,
  and nothing else.
- A stolen recorder shows no name, no reference that leads anywhere, and no kind of withdrawal.
- The repeating runs twice, and after an ordinary restore, a nightly one, an earlier moment and the old disk. The result is the same.
- After a break-in the server's own drive isn't believed.
- Somebody answers the question of the second level with the old, stolen password: refused without the code. With both: that one person is back in use,
  and their own page stays closed.
- **An erasure that waits,** on every level, with its 30 days over and not over, called off in the open time and not, with an address that works, one
  that refuses the message, and none (0157 §9). None becomes final before seven days after a message that was accepted, and without one it goes on
  waiting. On 1a its days simply go on.
- A storage hangs in the middle of a line: the withdrawal takes effect after 3 seconds all the same.
- The replaced server is switched on again: no recorder answers it, and at the first withdrawal it closes.
- The only recorder is put back to last week's state: the number in the newest warning mail shows it, and it isn't 1b.

## Privacy

PRINCIPLES §17B's five questions. **Which information:** none that isn't in the history anyway. A line has a reference and what was taken back.
**Why:** so that a withdrawal holds after the server is lost. **Who can open it:** a restore with the recovery kit, and nobody else. A drive that is
taken out of the server can't be read. **Where the entry is made:** in Core, with the withdrawal. **When it ends:** a line ends with the entry it
belongs to (0155 §10).

## Consequences

- After an ordinary failure a church restores its backup and goes on. The congregation isn't asked. Everybody with an Account needs a code once, and two
  keyholders look at the list of administrators once.
- If the dead server's disk can be read, not even that. So the first sentence of the guide is "keep the disk".
- **Without the disk Ekklesia says that something can be missing, and since when,** also when nothing is. Some people will read that on a page and
  worry.
- A USB stick, or a storage in the building, decides whether people's information opens by itself or after two people have answered.
- Every page and email that says "done" about a withdrawal has two sentences, and the second can come later.
- A church that ignores the warning that nothing is being kept pays for it after a loss, and only then.
- Everything that can be taken back, in Core and in modules, goes through one step in Core. A module that keeps such a thing by itself can't be started.

## Alternatives

- **Everybody confirms after every failure.** The first version. Honest and unbearable, so sooner or later somebody would ask for a way around it.
- **Call it complete if the last copy is only seconds old,** or if two recorders stopped together. This text's first version did. It claims what can't
  be known: the last confirmed copy never proves that nothing came after it. 1b opens on the same signs, says what they are worth, and leaves the
  choice to the maintainer.
- **Close people's information as soon as nothing answers,** also when nobody takes anything back. It wouldn't help: what is taken back afterwards is
  just as unknown to every recorder. It would only make each short failure of a storage felt by everybody.
- **Wait for a place outside before a withdrawal takes effect.** Then nothing could be missing. But without internet nobody could take anything back.
- **PostgreSQL's synchronous standby.** It needs a second server, stops all work when that one is away, and makes everything wait, not only withdrawals.
- **A service of Ekklesia's makers as the witness.** Simple to run, and it would make every church depend on us and tell us when somebody withdraws
  something.
- **Somebody's word for when the server died,** as a proof. It is none. With only one recorder it decides between 1b and the second level, because
  nothing better is there, and that is said (§5).
- **The browser keeps the line and hands it to the restored server.** It can help in §4's rare case and can be added. It is no guarantee, because
  browsers forget.
- **An override for an emergency.** 0154 and 0155 have none, on purpose. This decision makes it needless in the ordinary case instead.

## What was tried

**The rule itself, as a small program** that goes through every possible order of events: recorders that fail and come back between any two steps,
lines that are slow, changes of who counts, and the server lost after any step, with two and with three recorders. In each state every combination of
recorders is read, and the verdict compared with what really happened. What §5 says of 1b holds in all 1.2 million states. Seven versions with one
deliberate mistake were each caught, among them: saving before writing the line, a recorder that counts again without a witness, a recorder that takes
a line while an earlier one is missing, and a new one that is added while the only other is silent.

- The third of these was a mistake in this text's own first draft, and the check found it.
- **It shows that 1b is no proof.** In about one state of seven with two recorders something was missing although every recorder that counted could be
  read. (That is a share of the possible orders of events, and says nothing about how often it happens.)
- **It also shows what exactly can be missing then.** In every one of these states the notice of §4 was on the pages when the server was lost,
  everything about people was closed, and whoever had made the change had been told that nothing else has it.
- It checks the rule, not a program: no real storage, network or database was part of it. A storage that says "saved" and hasn't saved defeats every
  rule. The backup's trials found one that did (0167), which is why a recorder counts only after reading back.
