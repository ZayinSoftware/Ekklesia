# 0177: A withdrawal outlives the server

- Status: Proposed. This is the third version. The maintainer approved much of the second on 2026-12-30 (22:42 UTC) and asked for the rest to be
  revised. [What was decided, and the one choice that is left](#for-the-maintainer). Nothing is built.
- Date: 2026-12-30.
- Why now: the maintainer reviewed [0157](0157-a-person-asks-once-and-every-module-answers.md) and asked for a recovery in which "congregation-wide
  manual reverification should be the last resort, not the ordinary recovery experience", and in which nothing comes back "based solely on the absence
  of evidence" that it changed.
- **Amends accepted decisions,** each once this is built. [What each one gives and costs](#what-changes-in-accepted-decisions) is below.

  | Decision | What changes |
  | --- | --- |
  | [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §11, *How it works* | Withdrawals don't wait for the next minute's copy. They leave the server at once, and whoever makes one is told where it is kept (§3) |
  | 0155 §11, *Several places* | Wherever a backup is kept, a place is kept too. A counter inside the server helps to show the end, and never counts as a place (§2) |
  | 0155 §11, *When copying fails* | One case closes earlier than 72 hours: somebody withdraws something while no place answers (§4) |
  | 0155 §11, *After a restore* no. 3 | "What the copy can't show waits" **stays as it is.** New is a way to show the end, so that nothing is left that the copy can't show, but for one single withdrawal at most whose maker knows of it (§5). And what waits is one thing and not a whole person |
  | [0167](0167-changes-reach-the-backup-within-seconds.md) §11 | "Repeat what was taken back" runs after every way back, the ordinary one too (§5). The old server's database is a source, if it can be read (§6) |

- 0154 §11 stays word for word, its last sentence above all: "Where that can't be established, the installation says so and doesn't pretend."
  [0162](https://github.com/ZayinSoftware/Ekklesia/pull/448) §10 goes with this one, and keeps its stricter rule for who is a keyholder.

## Context

A server dies without warning. The backup brings the database back up to some moment. If somebody took something back after that moment, nobody knows.
0155 §11 therefore lets nothing count that the copy can't show. The first version of 0157 §9 drew the consequence: since no copy can show that nothing
came after it, **everybody in the church would have to answer in person after every broken disk.** That is right about what can be known, and wrong as
an ordinary Saturday.

The second version let people's information open by itself when nothing spoke against it: two storages had fallen silent in the same minute, and nobody
knew of anything later. The maintainer refused that, rightly. A permission, a guardian or a consent that had ended would have come back because nobody
had noticed.

So there are two questions, and each has its own answer:

1. **How can an ordinary failure be shown to be complete?** By something that a withdrawal always leaves behind, wherever it is noted: in a place
   outside, or, if none answers, in the server itself but not on its disk (§2, §3).
2. **What if it can't be shown?** Then only what could have been taken back waits, thing by thing, and it comes back when the one person who can give it
   gives it again (§5).

**What no design can do.** A withdrawal has to take effect at once, also when nothing outside can be reached. In that moment only this server knows of
it, and if all of it burns then, the withdrawal is lost too. Such moments can be made rare, short and **visible to everybody while they last.** They
can't be made impossible, and **no silence proves that there was none.** Ekklesia says so.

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
- **One step in Core makes all of these changes,** for modules too: a module says which of its tables hold such things (0167 §11).
- **It isn't for lost work.** A new address or a changed roster comes back as far as the backup goes, and 0167 §5 says what may be missing.

### 2. Places outside, and a counter inside

**The register.** Each withdrawal gets the next number and a line: what was taken back, for which reference, and all that is needed to do it again.
The lines are signed, chained and encrypted by Core like the history's entries, and lie beside them in the places of 0155 §11. Together they are what
counts as taken back, up to the last one. No name is in them, and no second system is added.

**What the places can't show is their own end:** whether a line came after the last one they have. For that the server has a **counter,** outside its
disk, that can only go up. It is needed only while no place answers.

| | A **place** (0155 §11) | The computer's **security chip** | A **drive of its own** |
| --- | --- | --- | --- |
| What it is | A write-once folder on a storage in the building, or a locked storage elsewhere | A TPM 2.0, which most PCs built since about 2016 have and many small boards don't. It keeps a number that nobody can set back, not even by clearing the chip | A second disk or a USB stick that stays plugged in. Not the database's disk, which Ekklesia checks |
| What it holds | All lines and entries | A number | The number, and the lines that no place took |
| Outlasts | The server. In another building a fire too | A broken disk | A broken disk or a broken computer |
| Counts for the 72 hours, keeps people's information open, shows who is a keyholder | **Yes** | **Never** | **Never.** Whoever controls the server can change it |
| After a break-in | Counts | Doesn't | Doesn't |

- **A drive or a chip is no storage off the server,** and nothing in Ekklesia treats it as one. It answers one question only: was anything taken back
  that no place has?
- **A virtual server has none.** Its chip and its disks can be copied and set back. Ekklesia sees that it is one, and says that an abrupt loss can't be
  shown to be complete there.
- **At least one place, as today.** Two are recommended, one in the building and one outside. Neither has to be a cloud, and none is run by Ekklesia's
  makers.
- **Wherever a church keeps a backup of people's information, it keeps a place beside it** *(approved)*. Otherwise a fire could leave a backup that
  nobody can open again, because nothing shows what was taken back or who is a keyholder.
- **Which places count is written down in the places,** each time it changes, before it is used:
  - one that doesn't answer is taken out, and one of the others has that in writing;
  - one that comes back, or a new one, first gets everything it lacks. **It counts again only when one that already counts has that in writing.**
    Otherwise two could each believe to be the only one;
  - a place never takes a line while an earlier one is missing, and has one only when it was read back from there.
  - **which counters count** stands there too. If the server has two, both have to go up each time.
- **Everything that is written to a place names the disk** that the server runs on, by its maker's number and a number of Ekklesia's own that goes up
  with each start (§6). **On a disk that no place knows yet, nothing is accepted** until one has it in writing.
- Each minute every place gets a sign of life: the newest number, who counts, and what each counter shows. The newest number also goes along with the
  seals that leave by other ways, such as the warning mails (0155 §11). So a place that was itself put back to an earlier state shows.

**What a church's equipment survives.** Setup shows this table for what is there, before the first real person is entered, and Doctor afterwards:

| What the church has | The disk breaks | The computer breaks | Fire or theft of both | Internet is out | Somebody breaks in |
| --- | --- | --- | --- | --- | --- |
| A place in the building and one outside, chip or drive | Complete | Complete | In part, from the outer one's last minute | Goes on | Up to the break-in |
| The same without chip or drive | **In part** | Complete, by its disk | In part | Goes on | Up to the break-in |
| Only a place outside, chip or drive | Complete | Complete | In part | Closes at the first withdrawal | Up to the break-in |
| Only a place in the building, chip or drive | Complete | Complete | **Nothing is left: people's information stays closed for good** | Goes on | Up to the break-in |

- *Complete* and *in part* are the levels of §5. The words on the page are plain: "If this computer's disk breaks, everything about people is back by
  itself. If both are stolen, about 11 people have to confirm something."
- **Whether a storage is really independent** is said for each one, in two kinds that are never mixed:

  | Ekklesia has tried it | The church has said it |
  | --- | --- |
  | It is another machine. What is written there can't be deleted or changed from here, tried again each month. Its access opens nothing else. It answered in the last hour, and everything was read back | It is in another building. Its administrator's password isn't kept on this server. Who looks after it |

  A second folder on the same storage is the same place. A storage in the same rack is one in the building. A drive in the server is never on this list.
- If the chip is missing or can't be used, setup says so and asks for a USB stick. It is a step that can be left out, with the sentence of the table.

### 3. In effect first, then written down, then answered

```text
"I take it back" ─► in effect on this server, ─► its line goes to every place ─► the answer
                    on every way out, at once     3 seconds at most
                                                         │
                                                         └─ no place took it: everything about people closes (§4),
                                                            the counter goes up, and only then the answer
```

1. **It is checked and takes effect in one step,** with its number: who asks, whether they may, and every yes that is needed. From that moment it holds
   on this server, whatever the places do. A refused request gets no number and no line.
2. **Then its line goes to every place at once.** The copying program writes, and Core waits 3 seconds at most. That is a first number, to be settled
   with real storages.
3. **Then the answer,** and it says no more than is true:

   | What happened | What the person reads |
   | --- | --- |
   | Every place has it | "In effect, and safe if this server is lost" |
   | At least one has it | "In effect. Kept in the building since 14:03, not in the other place yet." They are told when it is, if there is a way to reach them |
   | None has it | "In effect here, and kept nowhere else yet. Until it is, nothing about people is opened for anybody. If this server is lost before we tell you otherwise, please ask again" |

4. **If the server dies before the answer,** the person has read nothing, and asks again.

**It holds on every way out, from step 1 on,** also while the places are silent. Core looks at the state each time, so nothing has to be called back:

| Way | What Core does |
| --- | --- |
| Pages, lists, searches, long answers | Looks at each opening and each piece (0157 §5) |
| **Copies in between** | A page, file or picture that names people is sent with "don't keep". No cache in front of the server and no service worker keeps one. A page that is open asks again when somebody comes back to it, and once a minute |
| **Public pages and files** | Go through Core each time, and never by a lasting link straight to a storage. In the same step they are served without what was taken back |
| **Screens** | Whatever names people is dropped by a screen that hasn't reached the server for 15 minutes. That is a first number |
| **Messages that wait** | Looked at again at the moment they are sent, one by one (0148 §5) |
| Prepared files, exports, links in emails, calendars that others have subscribed to | Looked at when they are fetched |
| Jobs and other modules | By the cover of each answer (0156 §5). What a module keeps for later is on its map |

**It holds on this server.** An old one that was replaced and still runs has to be out of the way first (§6).

**What has left can't be called back:** an email that was sent, a printed list, what somebody saw or saved, an event that a phone has already fetched.
The page says that, with what it was if Ekklesia knows it.

- **Where nobody may learn what was answered,** such as on a guardian's page ([0169](https://github.com/ZayinSoftware/Ekklesia/pull/452) §12), **every
  answer leaves the same line with the same effect,** a yes too: "this was answered again, so nothing from before counts any more". It has a reference
  and a number, can only close, and brings no yes back. The words, the wait and §4 are the same as well. A second kind of line, for an answer that
  takes nothing back, could be told apart later, and whoever reads that mailbox could tell a no from a yes.
- **What *gives* authority still counts nowhere** until every place has it (0162 §10). What is only halfway there when somebody takes something back is
  stopped. The order for ends of authority is 0162's own (§5 of its companion): in effect first, then the places. It is the same as here.
- **An ordinary restart loses nothing.** Core first sends the lines that are in the database and in no place.
- Whoever controls the server could write false lines. They could only take something away with it.

### 4. When no place takes it

*(Approved: closing when a withdrawal can't be kept outside.)*

- **One place is out, another answers:** everything goes on. The page says what is missing, and 0155's warnings and 72 hours run as they do today.
- **None answers.** Every page says to everybody who is signed in: **"Nothing is being kept outside this server since 14:03."** Work goes on, within
  0155's limit, as long as nobody takes anything back.
- **The first withdrawal closes everything about people,** for everybody, until a place has it. The page doesn't say what it was, nor from whom. The
  counter in the server goes up, and the drive takes the line.
  - Signs, screens, media, the calendar and all else without people's information go on. So does a public page with names, if nobody on it took
    anything back: it opens nothing new.
- **If there is no counter,** the withdrawal is in effect all the same, and the answer is the same. After a loss it is the second level (§5).
- **If the counter fails in that moment as well,** the person reads: "In effect here. Nothing else knows of it, and nothing more is taken until
  something does. If this server is lost, please ask again." From then on nobody can sign in, and public pages with names close too. Otherwise a
  second person would take something back in vain.
- **Why close.** Nobody but this server knows of the withdrawal. The closed pages are what everybody can remember. And it is soon over: the storage is
  switched on again, or a phone gives the server internet for a minute.
- **Nobody can skip it.** There is no setting, permission or command for it, and no confirmation that accepts the risk for others.

### 5. The ways back

Every restore reads all places it can reach, before anybody can sign in, and does again whatever the database lacks (0157 §9 has the order). It can
run twice without harm. Then Core works out which of three levels it is. **Nobody chooses it, and nobody can raise it.** As 0155 has it, nothing about
people opens after a restore before one place was checked.

| | 1. Proven complete | 2. In part | 3. Uncertain |
| --- | --- | --- | --- |
| **When** | **Every place that counted at the end can be read, and the end itself is shown:** by a planned stop, by the server's own disk (§6), by the chip still showing the number of the newest sign, or by the drive, which has whatever is missing | What was read is whole and fits, up to a last sign. What came after it can't be shown: a fire, a theft, or no chip, drive or disk that can be read | A break-in. Two histories that contradict each other. Or the last sign is more than 24 hours older than the end, or nobody knows how old |
| **What can be missing** | With the disk nothing. With the counter **one single withdrawal at most,** and whoever made it knows: they had got no answer yet, or had read that nothing else knows of it (§4) | What was taken back after 18:40, the last sign | Anything since then |
| **What opens** | Everything, by itself. Requests and their days go on | All that nobody could have taken back. The rest thing by thing (below) | Nothing about people until each is settled |
| **Who has to do something** | **Nobody.** Only if a drive was moved to another computer, two keyholders confirm that the old one is off (§6) | Those who can give a thing again, each from home where that is possible | Everybody it can be about |

- **It is validated first,** on every level. Every quarter of an hour, and whenever the places change, a line carries a fingerprint of *all* that is
  taken back at that moment. After the repeating, Core works it out from the restored database and compares. If they differ, the door stays closed and
  Doctor says what differs.
- **If the counter shows more than the newest sign,** that many withdrawals are in no place. With the drive their lines are there, and it is complete
  all the same. With only the chip it is the second level, and the page says how many: "Two things were taken back after 18:40 that nobody can show
  any more."
- **When the server stopped** is a fact that can be known: by the newest mail, or by what two keyholders saw. It decides only between the second level
  and the third. **That nobody took anything back isn't such a fact,** and no statement about it counts.
- As soon as a place, the drive or the disk can be read after all, what it shows counts, and only what it can't show is still asked. If it is only out
  of reach, Core says so first, because switching on a storage is quicker than any question.

**In part: what waits, and what alone brings it back**

**Nothing comes back because nothing speaks against it.** For each thing Core knows its state at the last sign. Until then it is proven. If somebody
could have taken it back since, it waits, and *that thing* waits, not the person it belongs to.

| What | Until then | What brings it back, and nothing else does |
| --- | --- | --- |
| **Authority over the church** | Rests for each administrator | Two keyholders, once for all of them (0162 §10) |
| **A permission, a role, the right to give one,** for each Account | Rests. The Account's other things go on | It is **given again,** by name, by somebody who may give it and was confirmed before, to somebody whom one other person has recognised. That is a new yes and nobody's memory. The list as of 18:40 is shown, one tick each, no "all" |
| **How somebody signs in,** for each Account | An old password, passkey, app or recovery code opens nothing about people, not even one's own | A code to a contact of 90 days. For staff also somebody who recognises them. Then they set it up anew, and everything from before ends. Without such a contact, or if it is shared or was reported: two people (0157 §2) |
| **A guardian, and who may collect a child,** for each child and each guardian | The child's record stays open for whoever may work with it. The guardian is shown as "not confirmed since Saturday", sees nothing, and nobody counts as allowed to collect | **Both:** the guardian's own answer through a contact that was theirs before, and the office by name, which talks to them first. Neither alone. What is missing can also be that they had named somebody who shouldn't learn when the child is there, and an answer from the mailbox alone must not undo that |
| **A consent, a public name, a subscription, an agreement,** each by itself | Off | The person's own yes to that very thing, by link and code or on their own page. For a child, the guardian's, once confirmed |
| **`sensitive` information about a person** | Closed | That person's own answer to "Did you ask us for anything after 18:40?" Safeguarding follows its own design |
| **Ordinary information about a person** | What confirmed staff may see before the person has answered is [the choice that is left](#for-the-maintainer) | |
| **An erasure that waits,** and may have been called off | They stay held back, on no page | Their own answer, recognised as in 0157 §2. **No number of days replaces it.** Where the office or a period began it, somebody who may delete decides anew |
| **A legal hold that may be missing** | Nothing becomes final, nowhere: no erasure, no key, no module's information, no period | Each person who may place holds is asked what they placed after 18:40. Then, **for each thing that would end,** one of them looks at it and decides anew that none is needed. No number of days replaces it |
| **A limit that the church had made stricter** | What it limits waits | Whoever may set it looks at the page of limits, once |

- **What staff remember only ever takes away.** Each is asked for their own actions: "Did you enter anything for somebody after 18:40?" What they name
  is entered again. "Nothing" is their answer for themselves, and **gives nobody anything back:** no consent, no guardian, no permission, and nobody
  who may have asked to be left out.
- **People are asked where they are.** One message to each, through a contact that was theirs before the last sign, with a link and a code. Behind it is
  one page with only their own things, each with yes or no. Nobody is asked about something that they never had. The message also says: "If you asked us
  for anything after Saturday, 18:40, please ask again." Whoever has no such contact is talked to, in a call or at the church (0157 §2).
- **Silence isn't an answer,** and nobody answers for another person. A thing that nobody gives again stays off. Mostly that is right by itself.
- **An answer settles only what is the answerer's own.** Somebody with Ben's old password *and* his mailbox could say yes in his name to what is
  optional about him. They get no permission, no child, and nothing of anybody else's. Ben is told at every contact, also at one that was replaced in
  the last 90 days.
- **What nobody could have taken back needs no answer:** signs, media, the calendar, plans without their names, what was final before. Neither do new
  permissions and keyholders, which counted only once every place had them.
- **What is *not* used to narrow it,** because it shows nothing: how short the open time was, that two storages fell silent in the same minute, that
  nobody remembers anything, or that the backup looks right.

**Uncertain**

What opens on the second level because its state at the last sign is trusted doesn't open here. **Nothing about anybody is shown until they have
answered,** and the rest is as in the table above. 0157 §9 has what holds meanwhile.

- **It is narrowed first, and only by what can be shown:** by the kind of thing, by the time since which it is uncertain, and by whom it can be about.
  After a break-in the time begins when the attacker had control, if that is known. Whoever could have taken back nothing since then isn't asked.
- **If it can't be narrowed, everybody is asked.** That is the last resort.
- Nothing about it can be shortened by a confirmation, an administrator, keyholders or waiting.

**Nothing left.** If every place is lost, nobody can show who is a keyholder either, and so nobody could recognise anybody. People's information then
stays closed in that installation (0162 §10), also when a backup is there *(approved)*. That is why a place is kept beside each backup.

### 6. The old server is the best witness

**If the disk broke and the computer didn't:** put a new disk in, and restore on the same computer. The chip or the drive is there, and Core reads it.
If another computer takes over, the drive is plugged in there, or the old computer is started once from Ekklesia's stick to read its chip.

**If the computer broke and the disk didn't:** everything that ever took effect is on it. A copy of its data directory is started in the same
temporary PostgreSQL that 0167 §11 uses, of the same version and without a network. It finishes its own log as after a power cut and is then handed
over as a dump, with the same checks. Ekklesia never writes to the disk. If it is encrypted, its passphrase is needed.

**The disk shows the end only if nothing newer can exist anywhere.** That it is the right disk isn't enough: the server could have gone on with another
one. So all of this has to hold, and otherwise it counts only for what is on it:

- **every place that counted at the end can be read.** One that can't could be the only one that knows of a later disk;
- **it is the disk with the newest start that any place knows,** by its maker's number and Ekklesia's. A server on any other disk accepted nothing
  before a counting place had that in writing (§2), so there was no later state that anybody was told about;
- it is that disk itself, connected and read, and not an image of it on another one;
- its last sign is no older than that of any place. Otherwise an older state was written back to it.

**A virtual disk, an image, a snapshot, one half of a mirror and a storage in the network don't show it.** After a break-in nothing in the server does.

- **The chip shows the end if** it is the same chip, and its number is the one in the newest sign of a place, with every place that counted read. A chip
  that was cleared or exchanged has no such number, and shows nothing.
- **If the old server is still running somewhere,** it closes as soon as one place shows it that it was replaced. One that reaches no place can't know
  it, and what is withdrawn on the new one doesn't hold there. So the new one opens nothing about people before the old one is out of the way.
  [0162](https://github.com/ZayinSoftware/Ekklesia/pull/448) §10 and its companion §6 have the rule, and what shows it. Here it means:
  - with a planned stop, with the disk, and with the chip or the drive **on the same computer** nothing more is needed, because the old one can't be
    running;
  - **with the drive on another computer** the end is shown, but not that the old one is off: somebody can pull a stick out of a server that runs on.
    That is settled as 0162 has it. One single withdrawal can be missing at most, because a server whose counter is gone takes one without a place and
    then stops (§4);
  - on the second and third level it is part of the step in which two keyholders confirm the administrators.
- *Not tried yet with real machines:* whether the installed product can reach the chip, how often a chip can count, whether ordinary disks give a number
  that can be relied on, and all of it with a killed server. That comes before anything is built. Where one of them can't be relied on, it is the second
  level there, and setup says so.

### 7. What goes on whatever happens

Signs, screens, media, the calendar and everything else without people's information start with the restore, on every level. So do asking to be erased
and being left out, because they open nothing. No level closes Ekklesia as a whole.

## The Saturday evening

A church of 70. 28 have an Account, 42 don't, and 11 of those are children. Six people work with people's information, two of them are administrators,
and three are keyholders. All are invented. At 18:38 **Anna** asks for her information to be erased, from her phone. At 18:39 **Ben**, who plans the
roster, replaces a password that somebody had stolen. At 18:40 the server is gone.

**Until a machine is there again,** nothing depends on this decision: the roster is what was mailed and printed. Screens go on with what they have, but
one that is restarted without the server can't begin (Signage ADR 0006). Children's rooms have their printed list. Ekklesia has no livestream yet
(ROADMAP, Stage 11), so whatever the church streams with today isn't touched.

**The ordinary failure: the disk or the computer breaks.** *Complete.* It has been restored at 7 on Sunday.

| | A place outside answers | No internet since 17:10, the building's storage is there |
| --- | --- | --- |
| **Roster, directory, children and guardians, permissions** | As they were at 18:40, less what was taken back | The same |
| **Anna's request** | She had read "safe if this server is lost". It waits as before, and she is on no page | She had read "kept in the building". The same |
| **The stolen password** | Doesn't work | Doesn't work |
| **What the church has to do about it** | **Nothing** | **Nothing** |

If *no* storage had answered since 17:10, Anna's request would have closed everything about people at 18:38. With the drive it is complete all the same.
With only the chip, the page says that two things are missing, and it is column D.

**The others:**

| | **C. Stale.** The storage in the building broke in autumn, and the outer one has refused its password since Wednesday | **D. A fire.** The building's is gone, the outer one is sure until 18:40. Or a broken disk, and neither chip nor drive | **E. All of it is lost,** only an old backup is left |
| --- | --- | --- | --- |
| **Level** | Uncertain, since Wednesday. The pages had been closed since the first withdrawal after that, and everybody knew | In part, from 18:40 | None. Stays closed |
| **Sunday's roster** | Its dates and gaps. Names come back with each answer | Ben sees it with its names once he has been recognised and his permission was given again. In emails and on paper it says "Covered" for everybody who serves, until they have tapped yes, once for all of their own settings. Nobody gets a new date before that | Without names |
| **The directory** | Closed. Fills person by person | Off for members, who each say yes again. The staff's list as [chosen](#for-the-maintainer) | Closed |
| **Children, and who their guardians are** | Closed. Printed lists | The children's records are open to their confirmed staff. Each guardian counts again after their answer and the office's yes. Until then printed lists | Closed. Printed lists |
| **What staff may do** | Each given again by name | Six people, six short talks and a list with ticks. The administrators first, by two keyholders | Nothing about people |
| **Signs, screens and media** | Go on | Go on | Go on |
| **Anna's request** | Lost with the server. She had read "kept nowhere else, please ask again". She is held back like everybody, and is asked | Her line is in the outer one: it waits, and she is on no page. It isn't final before she has answered, however long that takes | Lost. Nothing about her can be opened |
| **The stolen password** | Would work again. So it opens nothing about people, and Ben sets a new one | Doesn't work. No old one opens anything about people | Opens nothing about people |
| **What the church has to do about it** | Ask everybody. The warnings since Wednesday said so | **On Saturday evening or before the service:** two keyholders, six staff. **By message, from home:** everybody who serves, whoever had said yes to something else, and the guardians. **Nobody has to come,** but those without a contact of their own | Begin again (0162 §6a), or find a place after all |

C and E aren't bad luck with a server. In C both storages had been out for days, with a warning on every page. In E every copy of the history was
lost, for example because all of them were in one building.

## What changes in accepted decisions

| | Gives | Costs | If it isn't wanted |
| --- | --- | --- | --- |
| **0155 §11: the line leaves at once** | An ordinary failure can be complete | Each withdrawal takes up to 3 seconds to answer when a place is slow. Openings don't get slower | Everybody is asked after every failure, or withdrawals can be lost without a word |
| **0155 §11: a counter inside the server** | It shows the end of an ordinary failure, for nothing or for the price of a USB stick | One more thing to set up. It doesn't help against fire, theft or a break-in | Every broken disk is the second level |
| **0155 §11: closing when no place answers and somebody withdraws** *(approved)* | Whoever loses something then was told so, and everybody could see it | People's information can close before the 72 hours, by one person's withdrawal. With two places it takes two failures at once, with only one it takes one | The 72 hours run as they do, and after such a failure nobody can say whether something is missing |
| **0155 §11: a place beside every backup** *(approved)* | No fire leaves a backup that can't be opened | A second locked storage for a church that has a backup elsewhere | As today: recommended |
| **0155 §11 no. 3: what waits is a single thing** | A fire doesn't close a whole church's records | More cases to build and to test | After every fire everybody answers before anything about them is used |
| **0167 §11: repeating after every way back** | A line that isn't in the backup yet isn't lost | It has to be safe to run twice | A gap of seconds between the two copies |

## For the maintainer

### Decided

On 2026-12-30, at 22:42 UTC, about the second version.

| | Decided | Where |
| --- | --- | --- |
| **Opening by itself on "no sign of a gap"** | **No.** Absence of evidence brings nothing back. That level is gone | §5 |
| **The staff's word for somebody else** | **No.** They confirm only their own actions, and nothing comes back by it | §5 |
| **Seven days in place of an answer** | **No.** A missing hold or a cancelled erasure isn't settled by waiting | §5, 0157 §9 |
| **Closing when a withdrawal can't be kept outside** | Yes. In effect at once, on every way out. A drive is never equal to a storage off the server | §3, §4 |
| **A place beside every backup, and nothing left stays closed** | Yes. Setup and Doctor say what each storage survives | §2, §5 |

### One choice is left

| | Proposed | Otherwise |
| --- | --- | --- |
| **On the second level, what may confirmed staff see about somebody who hasn't answered yet?** Whether they had asked to be left out or erased after the last sign can't be shown | **Name, how to reach them, their teams and duties.** Nothing `sensitive`, nothing optional, nothing public, no message but the one that asks. **What can go wrong:** somebody who asked for it in those last minutes is still in the office's list, though no longer in the directory, until they answer or ask again. Without it the office can't reach the people it has to ask | **Nothing until they have answered.** Strict, and then a fire means a roster without names on Sunday, and 70 answers. Core itself sends the messages, and whoever has no contact stays closed until they come |

## Order

| Slice | What | Needs |
| --- | --- | --- |
| 0 | **Trials with real machines:** a chip from the installed product, a USB stick, a disk's own number, and a killed server | Nothing. Before anything else |
| 1 | The register, the places and who counts, with 0155 §11's copying | 0155's copying (Stage 2.5b) |
| 2 | In effect first, the three answers, the closing, the counter, and every way out | 1, 0157 §5's state |
| 3 | Repeating after every way back, the fingerprint, and the proof by the chip, the drive and the old disk | 0, 2, 0167's restore |
| 4 | The second and third level, with 0157 §2's ways to recognise somebody and the page of one's own things | 3, 48a-3, 0162 |
| 5 | What setup and Doctor say about each storage | 1, 3 |

All of it comes before real people's information, together with 48a-7 of 0157. Whatever can be taken back before then is on 0167 §11's list as today.

## What has to be shown

With real storages, a real chip, a killed server, and invented people.

- **The Saturday, in every column,** with Anna and Ben. Each row is looked at through the API and the pages.
- **The server is killed at every step** between "I take it back" and the answer, and before and after every change of who counts. Then the disk is
  taken away, or the computer. Whatever anybody had read "in effect" about is there again, or the page doesn't say "complete".
- **The program that writes to the places is stopped, and the server runs on.** Each kind of §1 is taken back, one at a time: everything about people
  closes at the first. The disk is destroyed. With the drive all of them are there again. With only the chip the page names their number, says since
  when, and nothing that they could concern is open. Without either it is the second level. No page, entry or mail ever says "complete" for these two.
- **Two places fall silent in the same minute, and nothing else is there:** the second level. So with one place that only answered until the end.
- **The disk:** connected itself, complete. As a copied image, an old snapshot, one half of a mirror, a virtual disk: never. **A server that was moved
  to another disk in its last hour,** by hand and by replacing half of a mirror, while one place was out: the old disk is offered and isn't believed,
  and with the place that knows of the later disk unreadable it isn't either. An older image was written back to the right disk: noticed.
- **The chip:** cleared, exchanged, that of another computer, a virtual one, and one whose number is higher: none shows the end. It can't be used in the
  middle of an outage: nothing more is accepted.
- **Every way out,** while no place answers and again while one does: an open page, a cached copy, the service worker, a cache in front of the server,
  a public page and its picture, a screen without contact, a message that waits, a prepared export, a link, a subscribed calendar, another module's
  answer. The person is on none of them after the withdrawal.
- **Single things.** On the second level one guardian of a child is uncertain: the child's record is open, the other guardian counts once confirmed, and
  this one doesn't. The guardian answers alone, then the office alone: no. A permission rests, and the same Account's own page works after the new
  sign-in. One consent waits, and another person's record isn't touched.
- **What staff remember:** each says "nothing", and one of them is wrong. No consent, guardian, permission or public name is back by it, and the
  person who had asked to be left out is on no page but what the maintainer's choice allows.
- **No day passes for an answer.** A hold and a cancelled erasure are lost with the server. A year goes by, by a confirmed time: nothing was erased, no
  key destroyed, no period ended, until each was decided anew.
- **An answer gives nobody else anything.** The old password, the mailbox and a yes to everything are used for a member of staff, a guardian, an
  administrator, and whoever may give permissions. None gets back anything but what is optional about themselves.
- The person who answers with the old, stolen password: refused without the code.
- The old place is silent, a new one is added, and the server is lost. The new one doesn't count, and the page says so.
- The outer place is out for ten hours. Nothing closes, and nothing is called safe. A withdrawal in that time survives the loss of the server.
- A line is taken out of a place, two are exchanged, and one comes from another installation. Each is noticed. The fingerprint doesn't fit, because a
  module's table was changed by hand: the door stays closed.
- The repeating runs twice, and after an ordinary restore, a nightly one, an earlier moment and the old disk. The result is the same.
- After a break-in neither the chip, the drive nor the disk is believed.
- **The replaced server is switched on again,** with a place in reach: it closes before it opens anything. Without one: 0162's test for it.
- **The stick is pulled out of a server that runs on,** and plugged into the new one. The old one reaches no place, and somebody takes something back
  there: they read that nothing else knows of it, and nobody can take back anything more. The new one shows the end, and opens nothing about people
  before 0162's rule is met.
- A stolen drive or place shows no name, no reference that leads anywhere, and no kind of withdrawal.
- **Setup and Doctor** name each case of §2's table rightly, with two folders on one storage, a storage that lets itself be deleted from, one that
  hasn't answered for a day, and a virtual server.

## Privacy

PRINCIPLES §17B's five questions. **Which information:** none that isn't in the history anyway. A line has a reference and what was taken back.
**Why:** so that a withdrawal holds after the server is lost. **Who can open it:** a restore with the recovery kit, and nobody else. A drive that is
taken out of the server can't be read, and the chip has a number. **Where the entry is made:** in Core, with the withdrawal. **When it ends:** a line
ends with the entry it belongs to (0155 §10).

## Consequences

- After an ordinary failure a church restores its backup, and everything about people is back. Nobody is asked anything.
- That needs a chip or a stick in the server. Without either, a dead disk costs a church about as much as a fire. So the first sentences of the guide
  are "keep the computer, and keep the disk".
- After a fire some people have work: a few at once, the others from home. What nobody gives again stays off.
- Every page and email that says "done" about a withdrawal says where it is kept.
- A church that ignores the warning that nothing is being kept pays for it after a loss, and only then.
- A church with only one place, outside, closes its information about people during an internet failure as soon as somebody takes something back. A
  storage in the building prevents that.
- Everything that can be taken back, in Core and in modules, goes through one step in Core. A module that keeps such a thing by itself can't be started.

## Alternatives

- **Everybody confirms after every failure.** The first version. Honest and unbearable, so sooner or later somebody would ask for a way around it.
- **Open by itself when nothing speaks against it.** The second version, for two storages that fell silent together. The maintainer refused it: it is
  good evidence and no proof. The [check](#what-was-tried) finds the case in which it is wrong in a few steps.
- **Trust what the staff remember,** for people without an Account. The second version too, and refused.
- **Let seven days pass** before something is final. It gives time to object, and settles nothing.
- **Treat the drive in the server as a place.** Then an internet failure would close nothing. But whoever controls the server controls the drive.
- **Wait for a place before a withdrawal takes effect.** Then nothing could be missing. But without internet nobody could take anything back.
- **A second server that has everything at the same moment.** It stops all work when it is away. A church that wants one can have it later (0158).
- **A service of Ekklesia's makers as the witness.** Simple to run, and it would make every church depend on us and tell us when somebody withdraws
  something.
- **The phone that asked keeps a receipt and hands it in after a restore.** It can only take away, so it could be added later. It proves nothing,
  because phones forget.
- **An override for an emergency.** 0154 and 0155 have none, on purpose. This decision makes it needless in the ordinary case instead.

## What was tried

**The rule itself, as a small program** that goes through every possible order of events: places and counters that fail and come back between any two
steps, slow lines, changes of who counts, a disk that is replaced or copied, and the server lost after any step. In each state every combination of
what could be left is read, and the verdict compared with what really happened. "Complete" was right in all 2.5 million states of the largest four
runs, with up to three withdrawals, four failures, two counters and two exchanged disks. Eight versions with one deliberate mistake were each caught:
a second version's "the same minute"; any one counter instead of every one; no counter; a place that can't be read left out; the answer before the
counter; a sign of life before the lines that are missing; and work on a disk that no place knows.

- **The eighth was a mistake of this text's own.** It named the disk only once, at the start. Then one place could know of the new disk and another one
  not, and the old disk was believed. Now everything that is written to a place names it (§2).
- It checks the rule, not a program: no real storage, network or database was part of it. A storage that says "saved" and hasn't saved defeats every
  rule. The backup's trials found one that did (0167), which is why a place counts only after reading back.

**The chip,** with a software one that follows the same standard (swtpm), no real one: its counter survived a killed server, refused to be set, and
never went back. Deleted or with the whole chip cleared, a new one began above the highest that was ever reached, and the old one had no number any
more. Counting took 17 ms. A real chip, and reaching it from the installed product, are slice 0.
