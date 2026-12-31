# 0177: A withdrawal outlives the server

- Status: Accepted on the maintainer's approval of the pull request that adds it. Not built, and nothing is switched on for real
  people before the trials with real machines and storages.
- Date: 2026-12-30, the fourth version 2026-12-31.
- Why now: the maintainer reviewed [0157](0157-a-person-asks-once-and-every-module-answers.md) and asked for a recovery in which "congregation-wide
  manual reverification should be the last resort, not the ordinary recovery experience", and in which nothing comes back "based solely on the absence
  of evidence" that it changed.
- **Amends accepted decisions,** each once this is built. [What each one gives and costs](#what-changes-in-accepted-decisions) is below.

  | Decision | What changes |
  | --- | --- |
  | [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §11, *How it works* | Withdrawals don't wait for the next minute's copy. A storage outside the server has each one **before it is carried out** (§3) |
  | 0155 §11, *Several places* | Wherever a backup is kept, a place is kept too. Which places are in use stands in the places (§2) |
  | 0155 §11, *When copying fails* | One case closes earlier than 72 hours: somebody withdraws something while no place answers (§4) |
  | 0155 §11, *After a restore* no. 3 | "What the copy can't show waits" **stays as it is.** What waits is one thing and not everything about everybody (§5) |
  | 0155 §7 | What is printed about who may collect a child ends by itself (§7) |
  | [0167](0167-changes-reach-the-backup-within-seconds.md) §11 | "Repeat what was taken back" runs after every way back, the ordinary one too (§5) |

- 0154 §11 stays word for word, its last sentence above all: "Where that can't be established, the installation says so and doesn't pretend."
  [0162](0162-governance-protects-the-church.md) §10 goes with this one. It has the rules for who is a keyholder, and for the one server
  that is active.

## Context

A server dies without warning. The backup brings the database back up to some moment. If somebody took something back after that moment, nobody knows.
0155 §11 therefore lets nothing count that the copy can't show. If no copy can ever show that nothing came after it, **everybody in the church would
have to answer after every broken disk.** That was the first version of 0157 §9.

The second version opened by itself when nothing spoke against it. The maintainer refused that, rightly: a permission, a guardian or a consent that
had ended would have come back because nobody had noticed.

The third version put a counter into the server, in its security chip or on a USB stick, to show that nothing came after the last copy. The maintainer
asked whether a matching counter could ever hide a withdrawal. **It could.** There a withdrawal took effect first and was written down after that, for
up to three seconds. And if the chip or the stick failed in the very moment in which no storage answered, the number stayed as it was, and looked
right later on.

**So this version turns the order round.** A withdrawal is carried out only once a storage outside the server has it. Then the storages alone show all
that was ever carried out, there is nothing left for a counter to show, and it is gone. A virtual server is as good as a real one.

**What no design can do.** Somebody asks while no storage answers. Ekklesia can hold the thing back at once, and tell them that it isn't confirmed. If
the server is lost just then, nobody can know that they had asked. Such moments can be made rare, short and **visible to everybody while they last.**
They can't be made impossible. Ekklesia says so, before and after.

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

### 2. The places outside

**The register.** Each withdrawal gets the next number and a line: what was taken back, for which reference, and all that is needed to do it again.
The lines are signed, chained and encrypted by Core like the history's entries, and lie beside them in the places of 0155 §11. No name is in them, and
no second system is added.

- **A place** is what 0155 §11 says: a storage off the server to which the server can add and in which it can change or delete nothing, neither can
  whoever controls the server. It gives each number once.
- **Nothing in the server is one:** no second disk, no USB stick, no security chip. None of them is part of any proof here.
- **At least one place, as today.** Two are recommended, one in the building and one outside. Neither has to be a cloud, and none is run by Ekklesia's
  makers.
- **Wherever a church keeps a backup of people's information, it keeps a place beside it** *(approved)*. Otherwise a fire could leave a backup that
  nobody can open again, because nothing shows what was taken back or who is a keyholder.
- **Which places are in use is written down in the places,** each time it changes, before it is used:
  - one that doesn't answer is taken out, and one of the others has that in writing;
  - one that comes back, or a new one, first gets everything it lacks. **It is in use again only when one that already is has that in writing.**
    Otherwise two could each believe to be the only one;
  - a place never takes a line while an earlier one is missing. It has one only when it was read back from there. A line that is found in a place that
    was taken out counts only once it is in one that is in use.
- **Each minute every place gets a sign of life,** the same one as in 0162 §10, under the next number of its own row and with a random value. It says
  which places are in use, up to which number everything was carried out, and on which computer and disk the server runs. The newest number also goes
  along with the seals that leave by other ways, such as the warning mails (0155 §11). So a place that was itself put back to an earlier state shows.
- **On a computer or a disk that no place knows yet,** a virtual one too, nothing is carried out and nothing about people opens until one that is in
  use has it in writing. So the newest sign says on which one the server ran last (§6).

**What a church's equipment survives.** Setup shows this for what is there, before the first real person is entered, and Doctor afterwards:

| What the church has | The disk breaks, or the computer with its disk left | Neither is left, such as a virtual server's host with its storage | Fire or theft that takes the building's storage too | Internet is out | Somebody breaks in |
| --- | --- | --- | --- | --- | --- |
| A place in the building and one outside | All that was confirmed is back | The same, after 0162's wait | In part, from the outer one's last minute, after the wait | Goes on | Up to the break-in |
| Only one outside | The same | The same | All that was confirmed is back, after the wait | Closes at the first withdrawal | Up to the break-in |
| Only one in the building | The same | The same | **Nothing is left: people's information stays closed for good** | Goes on | Up to the break-in |

- These are the levels of §5. The words on the page are plain: "If this computer's disk breaks, everything that was confirmed is back. If this
  computer and the storage in the building are stolen, everybody is asked, and it takes three days at least."
- **Whether a storage is really independent** is said for each one, in two kinds that are never mixed:

  | Ekklesia has tried it | The church has said it |
  | --- | --- |
  | What is written there can't be deleted or changed from here, tried again each week (0155 §11). Its access opens nothing else. It answered in the last hour, and everything was read back | It is another computer, and not another virtual machine on the same one. In which building it is. Its administrator's password isn't kept on this server. Who looks after it |

  A second folder on the same storage is the same place. A storage in the same rack is one in the building.

### 3. Held back at once, written down outside, carried out, answered

```text
"I take it back" ─► held back here, ─► its line is in a place, ─► carried out ─► in every place, ─► the answer
                    in the same moment   read back from there                      3 seconds at most
                                              │
                                              └─ no place takes it: it stays held back, everything about people
                                                 closes (§4), and the answer says that it isn't confirmed
```

1. **It is checked, and held back in the same moment:** who asks, whether they may, and every yes that is needed. From then on this server acts as if
   it was taken back, on every way out, whatever the places do. A refused request gets no number and no line.
2. **Its line goes to every place at once.** Before one of them has it and it was read back, it isn't carried out.
3. **Then it is carried out,** and that is written down here. A line in a place is a promise: after a restart Core first carries out what is in a
   place, and first sends what isn't.
4. **Then Core waits for the other places,** 3 seconds at most. That is a first number, to be settled with real storages. One that hasn't answered by
   then is taken out (§2).
5. **Then the answer,** and it says no more than is true.

**So nothing was ever carried out that no storage outside knows of.** Whatever breaks, and whenever, every withdrawal that was carried out is in a
place that was in use. That isn't silence taken for a proof: a server that can't write a withdrawal down outside can't carry it out.

**Three things that are never mixed up,** on the page, in the history and after a restore:

| | What there is | What the person has read | After the server is lost |
| --- | --- | --- | --- |
| **Confirmed** | Carried out, and in a place | "Done, and safe if this server is lost." Or, as long as one place doesn't answer: "Done. Kept in the building since 14:03, not in the other place yet", and they are told when it is, if there is a way to reach them | It is there |
| **Interrupted** | Its line is in a place, and the server stopped before it had answered | Nothing. The page says: "No answer yet. Look again before you rely on it" | It is there. The restore carries it out, because it can only take away, names it as interrupted, and tells the person |
| **Waiting** | Only held back here. No place has it | "Held back here, and **not confirmed.** No storage outside this server answers. Until one does, nothing about people is opened for anybody. We tell you when it is confirmed. If this server is lost before that, please ask again" | It is lost, if this server's disk is too (§6). Nobody can say who had asked, and the page says that (§5) |

**What is held back holds on every way out, from step 1 on.** Core looks at the state each time, so nothing has to be called back:

| Way | What Core does |
| --- | --- |
| Pages, lists, searches, long answers | Looks at each opening and each piece (0157 §5) |
| **Copies in between** | A page, file or picture that names people is sent with "don't keep". No cache in front of the server and no service worker keeps one. A page that is open asks again when somebody comes back to it, and once a minute |
| **Public pages and files** | Go through Core each time, and never by a lasting link straight to a storage. In the same step they are served without what was taken back |
| **Screens** | Whatever names people is dropped by a screen that hasn't reached the server for 15 minutes. That is a first number |
| **Messages that wait** | Looked at again at the moment they are sent, one by one (0148 §5) |
| Prepared files, exports, links in emails, calendars that others have subscribed to | Looked at when they are fetched |
| Jobs and other modules | By the cover of each answer (0156 §5). What a module keeps for later is on its map |

**It holds on this server.** What an old one still does that was replaced and runs on is 0162 §10: it loses its authority as soon as one place shows it
the new one, and after 72 hours without a place in any case.

**What has left can't be called back:** an email that was sent, a printed list, what somebody saw or saved, an event that a phone has already fetched.
The page says that, with what it was if Ekklesia knows it. Lists of who may collect a child end by themselves (§7).

- **Where nobody may learn what was answered,** such as on a guardian's page ([0169](https://github.com/ZayinSoftware/Ekklesia/pull/452) §12), **every
  answer leaves the same line with the same effect,** a yes too: "this was answered again, so nothing from before counts any more". It has a reference
  and a number, can only close, and brings no yes back. The words, the wait and §4 are the same as well. A second kind of line, for an answer that
  takes nothing back, could be told apart later, and whoever reads that mailbox could tell a no from a yes.
- **What *gives* authority still counts nowhere** until every place has it (0162 §10). What is only halfway there when somebody takes something back is
  stopped. For ends of authority the order is 0162's own (§5 of its companion). It is the same as here: held back at once, and done when every place
  has it.
- Whoever controls the server could write false lines. They could only take something away with it.

### 4. When no place takes it

*(Approved: closing when a withdrawal can't be kept outside.)*

- **One place is out, another answers:** everything goes on. The page says what is missing, and 0155's warnings and 72 hours run as they do today.
- **None answers.** Every page says to everybody who is signed in: **"Nothing is being kept outside this server since 14:03."** Work goes on, within
  0155's limit, as long as nobody takes anything back.
- **The first withdrawal closes everything about people,** for everybody, until a place has it. The thing itself is held back anyway. The page doesn't
  say what it was, nor from whom. Ekklesia also writes to the administrators and keyholders, if mail still leaves: "Everything about people is closed
  since 14:20, because no storage answers."
  - Signs, screens, media, the calendar and all else without people's information go on. So does a public page with names, if nobody on it took
    anything back: it opens nothing new.
  - More people can ask. Each is held back, reads the same, and waits.
- **When a place answers again,** what waits is written down there, carried out and confirmed, in its order. Then everything opens by itself.
- **Why close.** Nobody but this server knows of the request. The closed pages are what everybody can remember, and with that somebody can say later
  that a request was waiting (§5). And it is soon over: the storage is switched on again, or a phone gives the server internet for a minute.
- **Nobody can skip it.** There is no setting, permission or command for it, and no confirmation that accepts the risk for others.

### 5. The ways back

Every restore reads all places it can reach, before anybody can sign in, and does again whatever the database lacks (0157 §9 has the order). It can
run twice without harm. Then Core works out which of three levels it is. **Nobody chooses it, and nobody can raise it.** As 0155 has it, nothing about
people opens after a restore before one place was checked.

| | 1. All that was confirmed is back | 2. In part | 3. Uncertain |
| --- | --- | --- | --- |
| **When** | **Every place that was in use at the end can be read, whole,** and nothing shows that a request was waiting. Or the server was stopped as planned | One of these: a place that was in use can't be read, after a fire or a theft. Something shows that a request was waiting, and it can't be read which. The server may have run for more than 24 hours without a place, and its disk isn't there. It was a virtual one that can't notice when it is put back (§6) | A break-in. Two histories that contradict each other. No place shows until when it can be trusted |
| **What can be missing** | Nothing that was carried out. **Only a request that was waiting,** and whoever made it has read that it isn't confirmed. If the end is shown (below), not even that | What was taken back after 18:40, the last sign of life that can be read | Anything since then |
| **What opens** | **If the end is shown,** everything, by itself. **If it isn't,** what can't be undone waits for an answer, and the administrators' authority over the church for two keyholders. Everything else opens by itself *(decided)* | What isn't about people. Each person when they have answered, and each single thing when whoever can give it has given it (below) | The same, and nothing is taken over from before without being given anew |
| **How soon** | At once on the same computer, with the old disk at hand, or after a planned stop. Otherwise two keyholders authorize the change of server, and it waits until the old one's 72 hours are over (0162 §10) | After that same wait. People are asked meanwhile | The same |

- **It is called what it is.** The page never says "complete". It says: "Everything that was confirmed until Saturday, 18:40 is back: 214 withdrawals.
  One was interrupted. It is carried out now, and the person was told. **If you asked for something and got no confirmation, please ask again.**" The
  last sentence stands on the sign-in page and on everybody's own page for 30 days, **and on every page behind a link from an email**
  ([0171](https://github.com/ZayinSoftware/Ekklesia/pull/452) §4), because many who serve and many guardians have no Account. Whoever may open
  something about people sees it at their first sign-in. Nobody has to answer it.

- **Doubt can be added by anything, and taken away only by what can be read.** The mail of §4, or one person who says "the pages about people were
  closed before it stopped", makes it the second level, unless the old disk shows what was waiting. That nobody remembers anything doesn't make it the
  first.
- **It is validated first,** on every level. Every quarter of an hour, and whenever the places change, a line carries a fingerprint of *all* that is
  taken back at that moment. After the repeating, Core works it out from the restored database and compares. If they differ, the door stays closed and
  Doctor says what differs.
- **When the server stopped** decides only whether it ran for more than 24 hours without a place. That can be known, by the newest mail or by the two
  keyholders who say since when it is off. If it isn't known, the longer time counts.
- As soon as a place can be read after all, what it shows counts, and only what it can't show is still asked. If it is only out of reach, Core says so
  first, because switching on a storage is quicker than any question.

**The first level, when the end isn't shown**

The places show that everything that was *carried out* is back. They can't show that nobody was waiting in the last moments: a request that was only
held back here is lost with the server and its disk. **So the first level is no proof that what counts now is what everybody wanted last,** and
Ekklesia doesn't call it one. Two things show the end, and nothing else does: a planned stop, or the very disk (§6), because it has whatever was
waiting. With one of them nobody is asked anything. Without:

- **What can't be undone waits for an answer, on this level too.** The calling off of an erasure, or a legal hold, can be what was waiting.
  - **An erasure that waits** goes on being counted and held back, and is final only after the person has said once more that it stands. Where the
    office or a period began it, somebody who may delete decides anew.
  - **Nothing else becomes final either,** no key, no module's information, no period and no name in the history, before each person who may place
    holds has been asked, and one of them has decided for the thing in question that none is needed. A page lists what would end.
  - It is the same rule as on the second level (below), and **no number of days replaces an answer.**
- **Administrators are confirmed once** (0162 §10). An end of somebody's administration can be what was waiting, and that one person could then give
  everything to anybody. So nobody has authority over the church, such as giving new permissions, until two keyholders have confirmed the
  administrators, all together. Everybody's work goes on meanwhile.
- **Everything else opens by itself:** permissions, sign-ins, guardians, consents and public names, as they were confirmed last. *(The maintainer
  decided this on 2026-12-31, knowing that a request that was never confirmed can be missing: [what was weighed](#a-dead-disk-what-was-weighed).)*

**In part: what waits, and what alone brings it back**

**Nothing comes back because nothing speaks against it.** The maintainer chose the stricter way on 2026-12-30: **nothing about a person opens before
they have answered,** their name neither, and nothing is opened merely to make the recovery easier. Everybody counts as held back (0157 §5) until
then. After that, what waits is one thing, and not the person it belongs to.

| What | Until then | What brings it back, and nothing else does |
| --- | --- | --- |
| **Authority over the church** | Rests for each administrator | Two keyholders, once for all of them (0162 §10) |
| **A permission, a role, the right to give one,** for each Account | Rests | It is **given again,** by name, by somebody who may give it and was confirmed before, to somebody whom one other person has recognised. That is a new yes and nobody's memory. The list as of 18:40 is shown, one tick each, no "all" |
| **How somebody signs in,** for each Account | An old password, passkey, app or recovery code opens nothing about people, not even one's own | A code to a contact of 90 days. For staff also somebody who recognises them. Then they set it up anew, and everything from before ends. Without such a contact, or if it is shared or was reported: two people (0157 §2) |
| **Everything about a person,** their place in the directory, in teams and on the roster too | Closed. The roster shows a gap, and says nothing about whose it was | **Their own answer** on a page with only their own things, as they were at 18:40: it is still right, or this one isn't. What rests on a yes, such as a public name, a subscription or an agreement, comes back only by their yes to that very thing |
| **A guardian, and who may collect a child,** for each child and each guardian | Counts for nothing. On screens and pages: "Not confirmed. Don't hand the child over by this." A list that was printed before has ended (§7) | **Both:** the guardian's own answer through a contact that was theirs before, and the office by name, which talks to them first. Neither alone. What is missing can also be that they had named somebody who shouldn't learn when the child is there, and an answer from the mailbox alone must not undo that |
| **Everything about a child** | Closed | The answer of one guardian who counts again. Another guardian of the same child still waits for their own |
| **`safeguarding`** | Closed | Its own design |
| **An erasure that waits,** and may have been called off | They stay held back, on no page | Their own answer, recognised as in 0157 §2. **No number of days replaces it.** Where the office or a period began it, somebody who may delete decides anew |
| **A legal hold that may be missing** | Nothing becomes final, nowhere: no erasure, no key, no module's information, no period | Each person who may place holds is asked what they placed after 18:40. Then, **for each thing that would end,** one of them looks at it and decides anew that none is needed. No number of days replaces it |
| **A limit that the church had made stricter** | What it limits waits | Whoever may set it looks at the page of limits, once |

- **What staff remember only ever takes away.** Each is asked for their own actions: "Did you enter anything for somebody after 18:40?" What they name
  is entered again. "Nothing" is their answer for themselves, and **gives nobody anything back.**
- **Silence isn't an answer,** and nobody answers for another person. A thing that nobody gives again stays off. Mostly that is right by itself.
- **An answer settles only what is the answerer's own.** Somebody with Ben's old password *and* his mailbox could say yes in his name to what is
  optional about him. They get no permission, no child, and nothing of anybody else's. Ben is told at every contact, also at one that was replaced in
  the last 90 days.
- **What nobody could have taken back needs no answer:** signs, media, the calendar, plans without their names, what was final before. Neither do new
  permissions and keyholders, which counted only once every place had them.
- **What is *not* used to narrow it,** because it shows nothing: how short the open time was, that two storages fell silent in the same minute, that
  nobody remembers anything, or that the backup looks right.

**The recovery page**

It exists only while something is waiting, and it is the only page that shows how far the recovery is. It opens nobody's record.

- **Who sees it:** the administrators whom two keyholders have confirmed, and confirmed staff to whom one of them gives it, by name. It is an ordinary
  permission of Core's (0076). It ends with the recovery.
- **Ekklesia asks by itself.** Once two keyholders have authorized the change of server, one message goes to everybody with a safe contact: one of 0157
  §2, theirs for 90 days, theirs alone, and never reported. First to staff, then to guardians, then to whoever serves in the next two weeks, then to
  all the others. It has a link and a code, the church's name, and why it comes: "Our server had to be replaced. Please look at what we have about you."
  Nothing else about them is in it. It comes again after 2 and after 7 days, and then no more.
  - **Nothing is sent before those two,** so that neither a trial of a restore nor a stolen backup writes to a whole church.
  - The questions go out while the 72 hours still run. What is answered meanwhile is kept, and opens when they are over.
- **What it shows are numbers:** "70 asked, 41 have answered, 9 messages didn't arrive, 6 have no contact of their own", for staff, guardians and
  everybody else, and for the next two weeks how many places on the roster are filled again. And what it still needs from whom: two keyholders, the
  office, somebody who may place holds.
- **A name stands there only where somebody has to talk to that person:** no safe contact, a message that didn't arrive, or no answer after 7 days. It
  is the name and nothing else: no address, no number, no team, no child, and not whether they are somebody's guardian. How to reach them is what the
  church knows without Ekklesia. If nobody does, it waits until they come. Each name that is shown is an opening, on that person's own page too
  (0155).
  - **What can go wrong, said plainly:** somebody who had asked to be erased in those last minutes can be among them. Without a name nobody could ask
    them.
- **What it can't do:** confirm for somebody else, open several at once, send again beyond the two, skip the wait, or end the recovery while something
  waits. Whoever never answers stays closed, without a last day. Nobody is erased for not answering.

**Uncertain**

What was true at the last sign of life isn't trusted here either. So nothing comes back by "it is still right". **Each thing is given anew,** and
whoever answers has to be recognised by somebody (0157 §9 has the rest). The recovery page is the same.

- **It is narrowed first, and only by what can be shown:** by the kind of thing, by the time since which it is uncertain, and by whom it can be about.
  After a break-in the time begins when the attacker had control, if that is known. Whoever could have taken back nothing since then isn't asked.
- **If it can't be narrowed, everybody is asked.** That is the last resort.
- Nothing about it can be shortened by a confirmation, an administrator, keyholders or waiting.

**Nothing left.** If every place is lost, nobody can show who is a keyholder either, and so nobody could recognise anybody. People's information then
stays closed in that installation (0162 §10), also when a backup is there *(approved)*. That is why a place is kept beside each backup.

### 6. The old server, and virtual ones

**The old disk is no proof, and still worth having.** A copy of its data directory is started in the same temporary PostgreSQL that 0167 §11 uses, of
the same version and without a network, and is then handed over as a dump, with the same checks. Ekklesia never writes to the disk. It shows two things:

- **what was waiting.** Those requests are carried out like interrupted ones, and nobody has to ask again;
- **that the old server isn't running on it** any more. Then 0162's wait is over at once.

**Both only if it is the very disk that the newest sign of life names,** connected itself, with every place read that was in use. Any other one, an
old image, a mirror's other half or a virtual copy, is read too and can only add: what it has was mostly carried out long ago. It ends no wait and
changes no verdict. The same holds for the very computer: a restore on it shows that the old server isn't running there. For a virtual one that is the
machine with the same number as in the newest sign (below), so neither a copy nor one that was put back.

**A virtual server, on Proxmox for example, needs nothing passed through to it:** no chip, no USB stick, no disk of its own. All the proof is in the
places, and those are what a church has for its backups anyway:

| Place | Why it fits |
| --- | --- |
| A write-once folder or an append-only service on the network storage | 0155 §11, and 0102 already sets one up for the backups |
| A Proxmox Backup Server **on another computer** | An access with the role `DatastoreBackup` can add backups and read its own again. [Deleting them](https://pbs.proxmox.com/docs/user-management.html) takes another role. *Not tried yet:* how quickly it takes one small line, and how it gives each number once |
| Object storage with a lock | 0155 §11 |

It has to be another computer. A backup server that is a virtual machine on the same one is lost with it, and Ekklesia can't see that. So setup asks.

**What happens to virtual machines, and what shows it:**

| What happens | What shows it | What Ekklesia does |
| --- | --- | --- |
| It is restarted, paused, or moved to another host while it runs | The host's clock shows a pause. Otherwise nothing changes | Goes on. A paused time counts for the 72 hours |
| **It is put back to a snapshot,** with its memory or without | Its next sign of life is refused, because that number was given long ago. The number of the machine is another one. The host's clock is ahead of its own | Nothing about people opens on it any more. It can go on only as a restore, with the kit (0162 §10), and **every rule of §5 holds for it.** Everything confirmed is in the places and is done again. But what waited when it was put back is gone with the later state, and it can't be told from a copy whose original still runs. So the end isn't shown: two keyholders authorize it and confirm the administrators, the 72 hours run out, and nothing that can't be undone becomes final before it was answered. If a place can't be read, it is the second level. **Nobody is asked only if it was stopped as planned before it was put back** |
| **It is copied, and both run.** Or the host's own backup of it is started beside it | The same | The copy closes, and the original goes on. Where the host gives no number, the one whose next sign is refused closes. What it still held back it writes into its note in that place (0162 §10), and the other one does it too, because it can only take away |
| **Its virtual chip is put back** along with it | Nothing depends on a chip | — |
| **No place answers, and it is put back** | The number of the machine, or the host's clock | Everything about people closes until a place has answered. Then it is a restore, as above |

- **The number of the machine** is something the host gives each virtual machine and changes when it is put back, copied or restored, and not when it
  is moved ([VM generation ID](https://uapi-group.org/specifications/specs/vmgenid/)). Proxmox gives [every new
  one](https://pve.proxmox.com/wiki/Manual:_qm.conf) such a number. Ekklesia looks at it, and at the host's clock, before it gives a sign of life,
  before it carries out a withdrawal, and for each opening, where 0155 §11 looks at its limit. So a machine that was put back shows nobody what was
  taken back since. A container can't see either, so the part of Ekklesia that is installed on the computer itself reads them.
- **So stop it before you put it back.** The guide and the page of the restore say it: after a planned stop everything opens by itself, and without
  one it takes two keyholders and up to three days.
- **Where a host gives neither,** setup says so, and how to switch it on. Until then a loss without a planned stop is the second level there, and
  nothing about people is opened while no place answers. It isn't an error, and it isn't hidden.
- **A real computer** can't be put back with its memory. An image that somebody writes back to its disk by hand is noticed at its first sign of life.
  The guide says that this is a restore, and has to be done as one.
- **None of it needs a service of Ekklesia's makers,** or tells them anything.

### 7. A printed list ends by itself

A sheet of paper from last week can't know that a guardian isn't one any more, or that the server had to be replaced. So it doesn't rely on that:

- **Whatever Ekklesia prints or exports that says who a child's guardian is, or who may collect a child, is made for one event.** It ends with that
  event, and twelve hours after it was printed at the latest. That is the limit that 0155 §7 has for a station without a connection. So a list from
  Saturday afternoon is over on Sunday morning, whatever happened in between.
- **It says so itself,** at the top of each page: for which event and until when, its number, and: "Before you use this list, ask whether it is still
  valid. **After 12:30, if the answer is no, or if nothing answers, this list alone lets nobody collect a child.**"
- **Whether it is still valid can be asked** with its number, on any device, without signing in. The answer is "Valid until 12:30" or "Not valid", and
  no name.
- **It ends at once** when somebody on it may not collect any more, and whoever printed it is told. **After every restore all lists from before have
  ended,** and every set on a station too. New ones are printed from what counts then.
- **So a list that can't be asked about is worth no more than an old one.** The server may be out of reach on a Sunday morning, and somebody was taken
  off an hour before. The same question comes up for a station without a connection (0155 §7), and Check-In's design has to answer it before the first
  service.
- **The printed emergency list of 0155 §7** says whom to call. It lets nobody collect a child, and says that as well.
- **It is one step in Core.** A task that opens such a kind to print or to export goes through it, or its module isn't started (0156 §2). A test prints
  one of each.
- **Who hands over a child when no list counts** isn't for Ekklesia to guess. The church's safeguarding rules say it, and Check-In's design asks for
  them before the first service (#202, ROADMAP Stage 10A). No module prints such a list before that.

### 8. What goes on whatever happens

Signs, screens, media, the calendar and everything else without people's information start with the restore, on every level. So do asking to be erased
and being left out, because they open nothing. No level closes Ekklesia as a whole.

## The Saturday evening

A church of 70. 28 have an Account, 42 don't, and 11 of those are children. Six people work with people's information, two of them are administrators,
and three are keyholders. All are invented. At 18:38 **Anna** asks for her information to be erased, from her phone. At 18:39 **Ben**, who plans the
roster, replaces a password that somebody had stolen. At 18:40 the server is gone.

**Until a machine is there again,** nothing depends on this decision: the roster is what was mailed and printed. Screens go on with what they have, but
one that is restarted without the server can't begin (Signage ADR 0006). Ekklesia has no livestream and no check-in yet (ROADMAP, Stages 10A and 11), so
whatever the church uses for them today isn't touched.

| | **A. The ordinary failure:** the disk or the computer breaks, or a virtual server's disk | **B. A virtual server's host is gone,** with all that was on it | **C. A fire.** The storage in the building is gone too, the outer one answered until 18:40 | **D. All of it is lost,** only an old backup is left |
| --- | --- | --- | --- | --- |
| **Level** | 1 | 1 | 2 | None. Stays closed |
| **When everything about people is open again** | Sunday at 7, when it is restored | Tuesday at 18:50, after two keyholders authorized the change (0162 §10) | From Tuesday at 18:50 on, person by person | Not in this installation |
| **Anna's request** | She had read "safe if this server is lost". It waits as before, and she is on no page. It is final after her 30 days and one more yes, or without it if the old disk can be read | The same, with one more yes | The same. It isn't final before she has answered, however long that takes | Lost. Nothing about her can be opened |
| **The stolen password** | Doesn't work | Doesn't work | Doesn't work. No old one opens anything about people | Opens nothing about people |
| **The roster on Sunday** | As it was | What was mailed and printed | The same. Later each name comes back with that person's answer | Without names |
| **What staff may do** | As it was. New permissions for the whole church once the administrators are confirmed | As it was, from Tuesday | Six people, six short talks and a list with ticks. The administrators first, by two keyholders | Nothing about people |
| **Children** | As it was | Closed until Tuesday | Closed until one guardian of theirs counts again. No list from before Saturday evening counts | Closed |
| **Signs, screens and media** | Go on | Go on | Go on | Go on |
| **What the church has to do about it** | Two keyholders confirm the administrators, on one page. **Nothing at all** if the old disk can still be read | Two keyholders, one page for the administrators and the change of server | Two keyholders on Saturday or Sunday. Then Ekklesia writes to everybody with a safe contact by itself. Most answer from home before Tuesday evening. The office talks to the guardians, and to whoever the recovery page names | Begin again (0162 §6a), or find a place after all |

**If no storage had answered since 17:10,** Anna's request would have closed everything about people at 18:38, for everybody to see. She and Ben would
have read "not confirmed, please ask again". Then the server is lost:

- with its disk at hand both requests are found and carried out, and it is column A;
- without it, somebody remembers the closed pages. It is the second level from 17:10 on, and everybody is asked, Anna and Ben too;
- if nobody says so, it is the first level, and Anna and Ben read on the sign-in page that they have to ask again. Until then Anna is on the pages,
  and the stolen password works. **That is the one gap that is left.** The maintainer has decided that it may be there, and that Ekklesia says so. It
  takes both storages out at once, a request in just that time, the loss of the server *and* its disk, and nobody who noticed. Nothing that was
  confirmed is ever in it.

**If both had been out for days,** with a warning on every page, it is the second level as well, from the day on which they fell silent.

## What changes in accepted decisions

| | Gives | Costs | If it isn't wanted |
| --- | --- | --- | --- |
| **0155 §11: a place has the line before it is carried out** | After any failure the places show all that was ever confirmed. No hardware in the server, and virtual servers count as real ones | Each withdrawal waits for a storage, mostly well under a second. Openings don't get slower. A withdrawal without any place is only held back | Something could be taken back that nothing outside knows of |
| **0155 §11: closing when no place answers and somebody withdraws** *(approved)* | Whoever loses something then was told so, and everybody could see it | People's information can close before the 72 hours, by one person's withdrawal. With two places it takes two failures at once, with only one it takes one | The 72 hours run as they do, and after such a failure nobody can say whether something is missing |
| **0155 §11: a place beside every backup** *(approved)* | No fire leaves a backup that can't be opened | A second locked storage for a church that has a backup elsewhere | As today: recommended |
| **0155 §11 no. 3: what waits is a single thing, once a person has answered** | One uncertain guardian doesn't close a whole child's record | More cases to build and to test | After every fire each thing about everybody is given anew |
| **0155 §7: a list of who may collect a child ends by itself** *(asked for by the maintainer)* | Old paper lets nobody collect a child | It has to be printed anew for each service | A list from last month looks as good as today's |
| **0167 §11: repeating after every way back** | A line that isn't in the backup yet isn't lost | It has to be safe to run twice | A gap of seconds between the two copies |

## For the maintainer

### Decided

| | Decided | Where |
| --- | --- | --- |
| *30 December 2026, 22:42 UTC* | | |
| **Opening by itself on "no sign of a gap"** | **No.** Absence of evidence brings nothing back | §5 |
| **The staff's word for somebody else** | **No.** They confirm only their own actions, and nothing comes back by it | §5 |
| **Seven days in place of an answer** | **No.** A missing hold or a cancelled erasure isn't settled by waiting | §5, 0157 §9 |
| **Closing when a withdrawal can't be kept outside** | Yes. Held back at once, on every way out. A drive is never equal to a storage off the server | §3, §4 |
| **A place beside every backup, and nothing left stays closed** | Yes. Setup and Doctor say what each storage survives | §2, §5 |
| *30 December 2026, 23:51 UTC* | | |
| **The direction** | Approved, subject to the refinements below | |
| **What staff see after a fire of somebody who hasn't answered** | **Nothing.** With a recovery page of its own, and messages that go out by themselves | §5 |
| **Old printed lists** | Nobody counts as allowed to collect a child by one | §7 |
| **A match must never hide a withdrawal** | Could happen in the third version. Nothing is carried out any more before a storage outside has it, and nothing is compared with a counter | §3 |
| **Confirmed, interrupted, and never confirmed are told apart** | On the page, in the history and after a restore | §3, §5 |
| **Virtual servers, without hardware passed through and without a service of ours** | The proof is in the storages that a church has for its backups | §6 |
| *31 December 2026, 00:06 UTC, for 0162* | | |
| **One active server** | Two keyholders authorize the change, and the new one waits until the old one's 72 hours are over, unless it can be shown that the old one is off | §5, 0162 §10 |
| *31 December 2026, 03:04 UTC* | | |
| **After a dead disk, with every storage there: may everything that was confirmed open by itself?** | **Yes, and Ekklesia says what can be missing** | §5, and below |

No choice is left in this one. **Trials with real machines and storages stay a condition** before anybody's real information goes in.

### A dead disk: what was weighed

What can be missing is one thing only: a request that was held back here while no storage answered. Everybody saw at that time that the pages about
people had closed, and whoever had asked read "not confirmed, please ask again". It takes four things at once: no storage in reach, a request in just
that time, the loss of the server and of its disk, and nobody who says that the pages were closed.

| | What it means | What it costs |
| --- | --- | --- |
| **Open it, and say what can be missing** *(decided)* | Everything that anybody ever read as done holds. For 30 days everybody reads: "If you asked for something and got no confirmation, please ask again" | A permission, guardian or consent that somebody had taken back in such a moment is there again until they ask again |
| Open it, but not guardians | They count again only as on the second level, by the guardian's own answer and the office | After every dead disk each guardian is asked, and the public names of everybody who serves wait too, or the gaps would show who is under age. The gap stays for permissions and consents |
| Ask everybody, as after a fire | Nothing about a person opens before they have answered | The whole church is asked after every dead disk, in nearly every case for nothing. That is what the maintainer called the last resort |

**This isn't what was refused on 30 December.** There something could come back that had been reported as done, because nobody had noticed a gap. Here
the places show everything that was ever reported as done, and what can be missing is only what its own person has read to be open.

What can't be undone, and the administrators, would have waited in all three.

## Order

| Slice | What | Needs |
| --- | --- | --- |
| 0 | **Trials with real machines and storages:** how long a line takes to each kind of place, each number given once, a Proxmox server that is put back, copied, moved and restored, its number and its clock, a killed server, a storage without power | Nothing. Before anything else, and again before anybody's real information |
| 1 | The register, the places and which are in use, the sign of life, with 0155 §11's copying and 0162 §10 | 0155's copying (Stage 2.5b) |
| 2 | Holding back, the three answers, the closing, and every way out | 1, 0157 §5's state |
| 3 | Repeating after every way back, the fingerprint, the first level with what waits for an answer on it, the old disk | 0, 2, 0167's restore, 0162 §10, 0157's requests (48a-3) for asking whether an erasure stands |
| 4 | The second and third level, the recovery page and its messages, with 0157 §2's ways to recognise somebody and the page of one's own things | 3, 48a-3, 0162 |
| 5 | What setup and Doctor say about each storage and about a virtual host | 1, 3 |
| 6 | Lists that end by themselves | With the first task that prints one (Check-In) |

All but the last come before real people's information, together with 48a-7 of 0157. Whatever can be taken back before then is on 0167 §11's list as
today.

## What has to be shown

With real storages, a real and a virtual server, a killed one, and invented people.

- **The Saturday, in every column,** with Anna and Ben, and the three ends of the evening without a storage. Each row is looked at through the API and
  the pages.
- **The power is cut at every step** between "I take it back" and the answer, and before and after every change of which places are in use. Then the
  server goes on, or its disk is taken away, or both it and a place. Whatever anybody had read as done is there again. Whatever was only held back is
  never called done. An interrupted one is there, named, and told.
- **Several things at once:** the power is cut while a storage falls silent, while another comes back, and while the machine is being put back.
- **Every place is stopped, and the server runs on.** Each kind of §1 is taken back, one at a time: the thing is held back on every way out, everything
  about people closes at the first, and nobody reads "done". The places come back: all of it is carried out in its order, confirmed, and open.
- **A storage** is put back to an older state, loses its power after it had said "saved", has a line that was changed, one that is missing, and one from
  another installation. Each is noticed.
- **A virtual server on Proxmox:** put back with and without its memory, copied while it runs, moved while it runs, paused for a day, restored from
  the host's own backup beside the original, and with its virtual chip put back. Each time with a storage in reach and without. What was taken back
  since is on no page once the machine has looked, and it looks before it carries out anything. A host that gives neither number nor clock is named by
  setup, and a loss there is the second level.
- **A virtual server is put back to a snapshot, and every place can be read.** Once after a planned stop: everything opens, and nobody is asked. Once
  while it ran and nothing waited, and once while no place answered and the end of an administrator, the calling off of an erasure, and a legal hold
  were only held back. The places look the same after both, so both get the same: nothing about people before two keyholders and the 72 hours, no
  authority over the church before the two have confirmed the administrators, no erasure final, no key destroyed and no period ended before each was
  answered, a year later neither. What was confirmed is there, and the page says what can be missing. And once with a place that can't be read: the
  second level.
- **The old disk:** the requests that were waiting are found. An older image, a copy and half a mirror change no verdict. None of them, and no number
  from a chip or a stick, ever makes a second level a first.
- **Every way out,** while no place answers and again while one does: an open page, a cached copy, the service worker, a cache in front of the server,
  a public page and its picture, a screen without contact, a message that waits, a prepared export, a link, a subscribed calendar, another module's
  answer. The person is on none of them from the moment they asked.
- **An administrator is taken off while no place answers,** and the server and its disk are lost. On the first level the backup still has them: they
  have no authority over the church, and nobody else has, until two keyholders have confirmed the administrators without them.
- **Second level, nothing about anybody:** for each role, on every page, list, search, export, screen and module, somebody who hasn't answered is
  nowhere, not by name, team, place on the roster or number of hits. The recovery page has their name only in the three cases of §5, and each time it is
  on their own page as an opening.
- **Its messages:** none before two keyholders have said yes, none to a contact of less than 90 days, a shared one or a reported one, none from a trial
  of a restore, and no fourth one. None says more than §5 has.
- **Guardians and collecting.** One guardian of a child is uncertain: they count nowhere, while the other one, once confirmed, does. The guardian
  answers alone, then the office alone: no. **Lists:** one from before the loss, one whose time is over, one on which somebody was taken off since,
  and one with an invented number: "Not valid", without a name. Each says at its top what to do without Ekklesia.
- **What staff remember:** each says "nothing", and one of them is wrong. No consent, guardian, permission or public name is back by it. One of them
  says that the pages were closed: the second level.
- **No day passes for an answer, on the first level neither.** While no place answers, one erasure is called off and one hold is placed. No mail
  leaves, and nobody says that the pages were closed. The server and its disk are lost, and every place can be read. The erasure's 30 days end, then a
  year goes by, by a confirmed time: nothing was erased, no key destroyed, no period ended, until each was decided anew. The same on the second level.
- **What was only held back, with no warning left.** While no place answers, somebody loses a permission, a guardian ends, and a consent is withdrawn,
  each once alone and once together. No mail leaves, nobody says anything, the server and its disk are lost. The restored one says until when
  everything confirmed is back, and what can be missing, on every page where §5 has it, the ones behind links too. It never says "complete", "proven"
  or "nothing is missing". The three are as they were confirmed last, no erasure is final, no key destroyed, and nobody has authority over the church
  before two keyholders have confirmed the administrators. With the old disk each of the three is found and carried out.
- **An answer gives nobody else anything.** The old password, the mailbox and a yes to everything are used for a member of staff, a guardian, an
  administrator, and whoever may give permissions. None gets back anything but what is optional about themselves.
- The old place is silent, a new one is added, and the server is lost before the old one has that in writing. The new one alone isn't enough, and the
  page says so.
- The outer place is out for ten hours. Nothing closes, and nothing is called safe. A withdrawal in that time survives the loss of the server.
- The fingerprint doesn't fit, because a module's table was changed by hand: the door stays closed.
- The repeating runs twice, and after an ordinary restore, a nightly one, an earlier moment and the old disk. The result is the same.
- A stolen place shows no name, no reference that leads anywhere, and no kind of withdrawal.
- **Setup and Doctor** name each case of §2's table rightly, with two folders on one storage, a storage that lets itself be deleted from, and one that
  hasn't answered for a day.

## Privacy

PRINCIPLES §17B's five questions. **Which information:** none that isn't in the history anyway. A line has a reference and what was taken back. The
recovery page has a name where somebody has to be talked to. **Why:** so that a withdrawal holds after the server is lost. **Who can open it:** a
restore with the recovery kit, and nobody else. The recovery page is for confirmed administrators and staff. **Where the entry is made:** in Core, with
the withdrawal, and for each name on the recovery page. **When it ends:** a line ends with the entry it belongs to (0155 §10), the page with the
recovery, a list with its event.

## Consequences

- After an ordinary failure a church restores its backup, and everything about people is back. **Nobody has to confirm what they had,** on a virtual
  server neither. Unless the old disk can be read, two keyholders confirm the administrators, and whoever had asked to be erased says once more that
  it stands.
- **Without a storage outside nothing can be taken back for good,** only held back. That is the price, and it is on the page.
- A church with only one place, outside, closes its information about people during an internet failure as soon as somebody takes something back. A
  storage in the building prevents that. With both, a fire costs more questions than with the outer one alone.
- After a fire a church works without names for three days and longer. Everybody with a contact of their own answers from home, and some have to be
  talked to. What nobody gives again stays off.
- Every page and email that says "done" about a withdrawal says where it is kept.
- Everything that can be taken back, in Core and in modules, goes through one step in Core. A module that keeps such a thing by itself can't be started.

## Alternatives

- **Everybody confirms after every failure.** The first version. Honest and unbearable, so sooner or later somebody would ask for a way around it.
- **Open by itself when nothing speaks against it.** The second version. Good evidence and no proof, and refused.
- **A counter in the server's security chip or on a USB stick.** The third version. It was needed only because withdrawals took effect before anything
  outside knew. It can't be made safe in the one case it was for: when no storage answers and the counter fails too, its number looks right afterwards.
  An ordinary stick can be put back, a chip can be exchanged, and a virtual server has neither. Now nothing is claimed by it. It could still help to
  *find* a waiting request, by keeping it on a second disk. That can be added later, because it only ever adds.
- **Nothing is done before a place has it, and nothing is held back either.** Then somebody would still be on a public page while a storage is slow.
- **Every place has to have it, not only one.** Then a fire would cost nobody an answer, and with two places every internet failure would close
  people's information at the first withdrawal. A church could be given that choice later. The lines would be the same.
- **Trust what the staff remember, or let seven days pass.** Refused. The first is no proof, and the second settles nothing.
- **Staff see name, contact and teams after a fire,** to reach people more easily. Refused. Ekklesia writes to them by itself.
- **A second server that has everything at the same moment.** It stops all work when it is away. A church that wants one can have it later (0158).
- **A service of Ekklesia's makers as the witness.** Simple to run, and it would make every church depend on us and tell us when somebody withdraws
  something.
- **An override for an emergency.** 0154 and 0155 have none, on purpose. This decision makes it needless in the ordinary case instead.

## What was tried

**The order itself, as a small program** that goes through every possible order of events: up to three withdrawals, or five failures of storages,
which fall silent, come back, or die and are replaced; the power cut after any step, so that an answer of a storage is lost; the machine put back to
an earlier state; and the server lost at any moment with any of the storages left. In each state the verdict is compared with what had really been
carried out and what each person had read.

| | |
| --- | --- |
| **This version** | "All that was confirmed is back" was right in every one of about 7 million states |
| **The third version's order,** in effect first and written down after | Wrong after 63 states. The maintainer's question was the right one |
| **Any one storage is enough to say it** | Wrong after 171 states |
| **A line counts in a storage that was taken out** | Wrong, after a machine was put back. That was a mistake of this version's own first draft. §2 has the rule now |
| **A machine is put back and can't notice it** | Wrong. That is why a loss is the second level where a host gives neither its number nor its clock |

It checks the order, not a program: a storage that says "saved" and hasn't saved defeats every rule. The backup's trials found one that did (0167),
which is why a line counts only after it was read back.

**A virtual machine that is put back,** with QEMU, on which Proxmox is built, and a storage outside. Put back with its memory, it noticed nothing by
itself: its own time simply went on. In the same second its look at the storage showed four newer lines, and the number that the host gives it was
another one. With no storage in reach and the same number, the host's clock was 15 seconds ahead of its own, which is as long as it had been put back.
A copy that ran beside the original was behind at its first look. *Not tried:* Proxmox itself, a container on it, and real storages. That is slice 0.
