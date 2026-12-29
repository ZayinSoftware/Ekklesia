# Design and threat model

It explains how [ADR 0154](../decisions/0154-privacy-is-a-property-of-the-platform.md) and
[ADR 0155](../decisions/0155-every-opening-is-recorded-and-people-can-see-it.md) work together with what is
decided already, and outlines three decisions that aren't written yet: 0156, 0157 and 0158. Outlines are a
direction, not a decision.

It adds to the threat model in [`security.md`](../../development/security.md) and ADR 0081 §12, and doesn't
replace either.

1. [Who can reach what](#1-who-can-reach-what)
2. [Threats](#2-threats)
3. [Which information, and how little of it](#3-which-information-and-how-little-of-it)
4. [Encryption and who holds the keys](#4-encryption-and-who-holds-the-keys)
5. [The history of openings](#5-the-history-of-openings)
6. [What modules declare (outline of ADR 0156)](#6-what-modules-declare-outline-of-adr-0156)
7. [A person's requests (outline of ADR 0157)](#7-a-persons-requests-outline-of-adr-0157)
8. [Consent and purpose](#8-consent-and-purpose)
9. [What leaves the server](#9-what-leaves-the-server)
10. [Safeguarding](#10-safeguarding)
11. [Hosting (outline of ADR 0158)](#11-hosting-outline-of-adr-0158)
12. [Ekklesia Lite](#12-ekklesia-lite)
13. [What an administrator sees](#13-what-an-administrator-sees)
14. [When something fails, and what it costs](#14-when-something-fails-and-what-it-costs)
15. [How it will be tested](#15-how-it-will-be-tested)
16. [How it fits with work under way](#16-how-it-fits-with-work-under-way)
17. [Open questions and trade-offs](#17-open-questions-and-trade-offs)

## 1. Who can reach what

```text
 a person ── browser/app ──┐                         ┌── outside services (mail, texting, …)
                           │  encrypted              │   get what is sent to them
                     [ tunnel or router ]            │
                           │                         │
 ┌──────────────── the server: whoever runs it can read all of this ───────────────┐
 │  API process:  Core  +  every installed module      ← one box, no walls inside  │
 │                │ keys in memory                                                 │
 │  PostgreSQL  (encrypted fields, readable links)     audit worker (signing key)  │
 └───────────┬──────────────────────────────────────────────┬──────────────────────┘
             │ encrypted backups                            │ hashes, and the encrypted entries (proposed)
      [ backup place ]                    [ a place the server can add to, and not delete from ]
             │
   recovery kit, on paper, with the church
```

| Who | Can read people's information? | Why, or what stops them |
| --- | --- | --- |
| Someone with a role | What the role allows | Permissions, in Core. The entry says that they opened it |
| Someone who gives out roles | `sensitive` and `safeguarding`: no, once the owner bypass ends (task 27). **Directory and contact details: today's rules let them give themselves the permission.** Then: only when somebody independent agrees (0154 §5) | ADR 0078 keeps administration away from the protected levels. The directory and contact details have ordinary (`internal`) permissions |
| An installed module | **Everything the API can** | Nothing technical. Trust in who made and reviewed it |
| Whoever runs the server | **Everything** | Nothing. For a church at home that is someone it chose |
| Someone with only the database | Accounts' names and sign-in addresses, times, and which records belong together. Not the encrypted fields: contact details, households, and names in People | The key isn't in the database |
| Someone with only the backup place, or the place for the history's copy | Nothing but sizes and times | Both are encrypted. The keys are elsewhere |
| Someone with the recovery kit and a backup | **Everything** | The kit is the church's to keep safe |
| Cloudflare, where its tunnel is used | **All traffic, in clear** | Nothing. Other ways in don't have this |
| Zayin Software | Nothing | It has no account, key or connection |

## 2. Threats

**P** prevented by the software. **R** made harder by permissions or limits. **D** can be found out afterwards.
**O** outside what the software can control today. **F** needs work that isn't designed yet. "Then" assumes
that everything decided and proposed is built.

| # | Threat | Today | Then | What remains |
| --- | --- | --- | --- | --- |
| 1 | An administrator who has no business seeing something | R | **P** alone for `sensitive` and `safeguarding`, however small the church. **P** alone for the directory and contact details where somebody else can agree, and **D** after 72 announced hours where nobody can. **D** for two together (0154 §5) | A second person who was made up, or who agrees without looking. And 6 |
| 2 | Someone allowed, for the wrong reason | — | **D** | Software can't know a motive. The person can ask |
| 3 | A volunteer who looks around, or searches for one person again and again | R | **R D** | Roles for one team only (scopes, ADR 0076). Lists and searches are recorded for everyone in them. A search that finds nobody isn't |
| 4 | A stolen password or an open laptop | R D | **R D** | Two-step sign-in (ADR 0131) isn't built. Openings under a stolen login are recorded under its owner |
| 5 | **A harmful or taken-over module** | **O** | **O**, with less reach for SQL mistakes (0153) | A process for each module: **F**, issue #400. Until then only reviewed modules |
| 6 | **Whoever runs the server** | **O** | **O**. **D** for rewritten history, if copies are kept elsewhere | Choosing that person. For hosting, §11 |
| 7 | A database administrator | O | **P** for encrypted fields, **D** for a rewritten history | Accounts' names and addresses, and patterns, stay readable. A false entry can be written |
| 8 | Whoever looks after the backups | P | **P** | Not if they also have the recovery kit |
| 9 | Ekklesia's developers | P | **P** | They write the software. See 13 |
| 10 | Hosting by Ekklesia | — | **F** | Doesn't exist, and takes no protected information before ADR 0158 |
| 11 | Support staff | P (none) | **R D** | A person can always read out what is on their screen |
| 12 | An outside service | R | **R D** | What it does with what it gets is out of reach. A module could send more than it says: **F** (§6) |
| 13 | A tampered update | P D | **P D** | Signed, checked and separately approved releases (ADR 0108). A harmful release that passes review would run |
| 14 | A leak through logs, exports, search, messages or caches | P R | **P R D** | Exported files are out of reach |
| 15 | Household and family used against someone | P | **P R** | Sharing a household gives nothing. Two people who share an email address or a phone do share what arrives there |
| 16 | Children's information | P (none held) | **F** | Waits for the safeguarding design |
| 17 | Someone who is a danger learns that they are being looked into | — | **P** in the history, until those who oversee decide otherwise (0155 §9), **R** elsewhere | People talk |
| 18 | Usage statistics or tracking | P | **P**, with a test | An installed module could: 5 |
| 19 | Hiding what one did: deleting an entry, one's Account, or the person concerned; shortening a period; calling it safeguarding | P for entries, O for the rest | **P** in the product, **D** outside it. 0155 §4, §5, §9 and §10 close one each | 6 and 7. Two people acting together |
| 20 | **The history itself used against staff**: to rate them, or to find one of them | — | **R** | The church's rules, and labour law. No report by staff member. A name can be left out for somebody's safety (0155 §9) |
| 21 | Someone pretending to be another to get their copy | — | **R D** | The church checks who asks. The software records how |
| 22 | Restoring an old backup to undo an erasure or lose a week of evidence | R D | **P** for erasures. Evidence comes back, but for about the last minute | Only if what is kept apart survives |
| 23 | **Destroying the server before the last entries were copied,** or stopping the copying first | O | **R D**. Normally a minute is lost. Who controls the server can stop copying, and at the limit openings stop, unless they changed that too. What is recorded after the limit can be lost as well | What was copied stays. Whoever controls the server from then on can write anything |
| 24 | Stealing the access that adds copies | — | **P** for what is there, **D** for rubbish added | A new place and a new access |
| 25 | A removed module's information is forgotten, or a harmful module has to be installed again to erase it | O | **P** (§7) | Files and formats that only the module understood |
| 26 | People's information in content: a name on a slide, a prayer request in an event | R | **R**. Permissions, and saying what a module isn't for (0154 §3) | Ekklesia can't know whom it is about |
| 27 | **Getting around the independent yes**: through a role, a second Account, removing the other person, their sign-in, or an emptied module | O for the directory | **P** in the product (0154 §5's table) | 6, and one person who invents another |

**Where this is honest and uncomfortable:** 5 and 6 are the two largest, and nothing here removes them. For
everything a church does with its own server and reviewed modules that is acceptable. For modules by strangers
and for hosting it isn't, so both stay closed until there is an answer.

### Two that need a closer look

**An unusually curious account.** Nobody reads a million entries. A fixed rule could tell those responsible when
one account opens many more people's details than its work ever needs, for example 200 in an hour. PRINCIPLES
§17A wants such a rule to be readable, not a guess. FDPIC's advice is that logs aren't there to watch employees.
Recommended: only the count, only above a limit the church knows, and to the people responsible for
safeguarding or administration. It fits ADR 0080's alerts (task 45). Left open in §17.

**Someone who controls another person's login.** A violent partner could read a victim's history or copy. The
history shows no address and no one else's details. A copy does. So a copy asks for the password again, and
two-step sign-in where it is on. A church can also hand it over in person.

## 3. Which information, and how little of it

ADR 0081's five classes stay. They already cover the six kinds the brief asks about:

| The brief's kinds | In Ekklesia | Encrypted | Openings recorded |
| --- | --- | --- | --- |
| Public | `public` | No | No |
| Internal, about the work | `operational` | By the disk | No |
| About a person, not public | `personal` | **Yes.** Only the sign-in library's fields are excepted (0081 §1) | **Yes, however it is stored** |
| Sensitive | `sensitive` | **Yes** | **Yes** |
| Highly sensitive and safeguarding | `safeguarding` | **Yes, no exception** | **Yes** |
| Keys and passwords | Not a data class. Never shown, never exported, never in an entry (0080 §4) | Kept apart, or hashed | Their use and change |

**The class is what the information *says*, not what the column is called.** A module's author has to ask what
someone could conclude:

| It looks harmless | But it says |
| --- | --- |
| "Group: Tuesday evening" | That someone is in a recovery group. `sensitive`, if the group is |
| Which team a volunteer is on | Religious activity, and where they are on Sunday at ten |
| Attendance | Practice of a religion, health when it stops |
| Who was written to, and when | Membership, giving, a pastoral matter |
| That a record exists | A case. So safeguarding records aren't counted for those who can't see them (0080 §9) |
| Two lists put side by side | More than either. A joined view takes the higher class |
| A photo | A face, a child, a wheelchair |

**Less is safer than encrypted.** For each field a module declares why (§6), and:

- it is needed for the task, or it is optional and marked so. No field is filled "to be complete";
- an import brings in only the columns somebody chose;
- a page asks for what it shows. A picker gets at most 20 names, not records;
- another module gets the answer, not the information: "can be emailed", not the address. People's approved
  design works so already, and 0150 does for messages;
- a directory for members, a photo on a screen, or a name on a website is a choice each person makes, and off
  until then;
- **searching isn't a reason to store something readable.** Exact values are found through a lookup token (0081 §5).
  Names are searched by Core, in memory (0155 §1). Both are recorded for whoever was found;
- it ends. Each kind of record has a time, and a reason for it (0081 §8).

## 4. Encryption and who holds the keys

**Nothing here changes the cryptography ADR 0081 chose.** No weakness was found that would need it. What was
missing is a plain statement of who can read:

| Layer | Protects against | Not against | State |
| --- | --- | --- | --- |
| Encrypted connection | Someone on the network | Both ends, and Cloudflare where its tunnel is used | Built |
| Encrypted disk | A stolen computer that is off | Anyone while it runs | Checked and reported (0102 §16) |
| Encrypted fields, one key per person where the information is only theirs | A copied database, a leaked backup | Modules, whoever runs the server | Written, off |
| Encrypted files | A leaked file store | The same | Decided |
| Encrypted backups | Whoever stores them | Whoever has the kit | Built |
| End-to-end, for Chat | **Everyone but the people in it,** the church and the server included | Their own devices, and the code the browser loads | Direction (ROADMAP Stage 8) |

- **Who owns the keys:** the church. One root key for each installation, on its server, with a copy in its
  recovery kit. There is no key that opens two installations.
- **A person's own key** exists to *erase* that person, not so that only they can read. Ekklesia never calls it
  "your key" in the product.
- **Losing the key** and every kit means the encrypted information is gone, for good, for everyone. Setup says so
  before anything is encrypted, and Doctor asks for the kit to be tried (0081 §4, §9).
- **After a restore** the keys still have to be checked against the list of destroyed keys (0081 §9), or a person
  would come back. That stands.

## 5. The history of openings

ADR 0155 decides it. In one picture:

```text
request ─► permission ─► open, or disclose ─► entry saved? ──no──► nothing given, 503
                                                 │ yes
                                                 ▼
                                       to the module ─► answer ─► guard: is everyone in it covered? ─► page

entry ─► sealed chain ─► hashes kept elsewhere
  │         │
  │         └─ every minute ─► encrypted copy, where the server can't delete it ─► comes back after a restore
  ▼
Core asks People "which person is this Account?" ─► Your account → Privacy
```

What is claimed about each step, from "refused" to "delivered", is in 0155 §3. When an entry ends, and what is left of it,
is in 0155 §10. "Nobody can erase what happened" and "nothing is kept for ever" are both true, because an entry ends by a
rule for all, and the proof that nothing was changed doesn't need its content.

## 6. What modules declare (outline of ADR 0156)

**One manifest.** Everything goes into fields that exist or are planned, in the manifest version that brings
task 53's `data`. There is no privacy file, and no second list.

| Declaration | Where | What Core does with it |
| --- | --- | --- |
| Kinds of records, their class, how long, why, what happens at the end | `data.recordClasses` (task 53) | **Refuses** a value or a retention outside it |
| Encrypted fields and their permission, and **whether Core may search them** (new) | `data.fields` (task 53) | **Refuses** to open or seal anything else, or to search what isn't marked |
| Fields stored readable, with the reason and the risk | `data.encryptionExceptions` (task 53) | **Refuses** the module until an administrator accepts it |
| **Kinds of information that aren't one field:** who is on a team, who was there, names in readable content | New, beside `data.fields` | **Refuses** `disclose` for a kind that isn't declared |
| **Tasks**: a plain name, which kinds, what it does with them (shows, uses inside, exports, prints, sends), whether it needs a matter of safeguarding | New: `data.operations[]` | **Refuses** a release without one |
| **What each route, capability and file can give out,** or "none". A live channel is always "none" (0155 §7) | New, on each of them | **Refuses** an answer that doesn't say which saved entry covers each person and kind in it, piece by piece (0155 §1) |
| **Whether people appear in what users write or upload,** and what the module isn't made for | New, on the module | Shows it, lists the place in requests (§7), tells Lite (§12) |
| **Where a record says whom it is about:** table, id, person | New, on the record class | Finds the records without the module's code after it was removed (§7) |
| **Purpose** of each kind of record, and whether the person must give it | New, on the record class | Shows it, and puts it in the privacy notice |
| Outside services, **what they get, from which record classes, where they are, how long they keep it, optional or not** | `externalConnections[]`, more fields | Shows it, asks again when it grows. **Can't stop** a connection that isn't listed |
| That it can **export, erase and restrict** a person's records | New entry points on the server side | **Refuses to start** a module with personal records and without them. Whether they are complete, tests show |
| Whether records can be about children | New, on the record class | Refused until the safeguarding design is accepted |
| Needs for backups | Nothing new: all module data is in the backup | — |
| Permissions | `permissions[]`, as today | As today |

**What an update may not do quietly.** ADR 0143 §9 already shows new permissions and outside services before a
module is updated. The same review shows a new kind of information, a higher class shown as lower, a changed
purpose, a new task, a new recipient, and a longer time. The person who agrees is recorded.

**How far each promise goes:**

| | Means |
| --- | --- |
| **Refused by Core** | It doesn't work without. True for every module that uses Core's calls |
| **Shown as the module's own word** | "Giving says that it sends amounts to Stripe" |
| **Tested** | The module test kit and Core's deployment test show it for the cases they cover |
| **Needs walls** | Only a process of its own could enforce it: outside connections, reading another module's keys, naming the right person |

**For authors** *(after the contracts are released, not before)*. The template gets one small example: a record with
one encrypted field, one task, an export and an erase. The test kit fails a module that:

- puts a protected value into a log, an error, a live update or a temporary file;
- returns a protected value without `no-store`;
- gives out invented people's names or details in an answer declared as "none", or anyone whom the answer's cover leaves
  out, in a later piece too;
- leaves a person's records behind after erasing, or another person's name in an export.

An author never touches a key. Where there is no `open`, one call to `disclose` makes the entry (0155 §1).

## 7. A person's requests (outline of ADR 0157)

**One request, every module.** Core keeps the request, the due date and each module's answer. Modules keep the
information.

```text
asked ─► who is it? ─► each module answers ─► someone looks it over ─► handed over / partly refused, with reasons
           │                 │
     how it was checked      ├─ here it is
     is recorded             ├─ kept, because …, until …
                             └─ hasn't answered  ← the request can't be finished
```

| Kind | What happens |
| --- | --- |
| **A copy** | A readable file and a file for other software, by kind of record, with why each is held, how long, who gets it, and the history of openings. 30 days (FADP Art. 25(7), DPO Art. 18) |
| **A correction** | Goes to where the field is edited. If the church disagrees, the person's objection is noted beside it (FADP Art. 32(3)) |
| **Erasure** | Each module erases, or says which rule keeps what until when. Ekklesia shows ADR 0081's three steps: asked, deleted, erased |
| **Restriction or objection** | The person's record is marked. Modules stop optional use: messages, directories, statistics. Safeguarding and legal duties go on, and the answer says so |
| **Withdrawing consent** | Works at once, without a request (0150) |

**Who can ask**

- **Someone with an Account** in *Your account → Privacy*, after their password again.
- **Someone without one** asks at the church. A member of staff opens the request, notes how they checked who
  it is, and hands over a file that is protected by a passphrase. Nobody has to sign up for anything.
- **A former member:** the same. Where nothing is found, that is the answer.
- **Someone who was only a guest,** and never had a record in People: the same. The module that knows them answers, and the
  history of who opened their information is part of it (0155 §4). They show the registration, or its message.
- **For a child:** waits for the safeguarding design. A parent isn't always entitled to everything.
- **For someone who has died, or with a power of attorney:** the church decides. Ekklesia has the note, not the
  rule.

**Hard cases, with what is proposed**

| Case | Answer |
| --- | --- |
| Something about several people: a household, a counselling note, a group's chat | Each person gets their part. If it can't be separated, a person decides, and the file says that something was left out |
| Merged records | The request covers both. The merge's memory, kept so that it can be undone, is part of the copy, and is erased with the person |
| Giving | Kept as long as the law of the country says, with the reason shown. The church sets it (0081 §8) |
| A legal hold | Nothing it covers is erased. The person learns that something is kept for a legal reason, unless showing that is itself restricted |
| Safeguarding records | Never in an automatic copy. Two people who oversee decide, with 0155 §9's rules, and the answer is recorded |
| Slides, announcements, events that name someone | Not found by themselves. The request lists the places, a person looks (0154 §3) |
| Entries about the person | In the copy. Not erased. They keep a reference that leads to nobody, and the person gets a code to ask again (0155 §4) |
| What someone did as staff | Stays in the entries about others. Erasing a person doesn't erase what they did |
| **Deleting an Account** | Ends the login. The page says: "This doesn't remove what your church knows about you", and offers the request |

**Modules that are off or gone.** Today, removing a module keeps its data and forgets what it was (0143 §8). A
request would then be answered wrongly. The maintainer has decided: removing asks **"Delete its information, or keep
it?"** What 0157 has to settle:

- **No export by itself.** An export is a release of everybody's information. Whoever wants one asks for it, needs the
  permission, gets it encrypted, and it is recorded (0081 §10).
- **Deleting respects what has to stay.** Records under a legal hold, or a period that hasn't ended, stay and are listed
  with the reason and the date. Core ends them when the time comes.
- **When it is kept, Core remembers:** the module and its publisher, its last version, its declarations, periods and holds,
  who decided and when. Settings shows "Giving was removed on 3 March. Its records are still here".
- **Every later request names it,** and isn't finished while that part is open.

**Answering without the module's code.** Installing it again isn't possible when it was discontinued or doesn't fit
Core any more, and must not be needed when it was removed because it was harmful. Four ways, best first:

| Way | Can do | Can't do |
| --- | --- | --- |
| **1. Core uses the map in the manifest:** table, record id, whom it is about, which fields | Find a person's records, hand them out as plain fields, erase them and destroy their keys, add a note that something is disputed | Understand what only the module understood, or correct it in its place |
| **2. A successor takes over:** another module that declares it can read these records | Everything | Exists only if somebody writes it. The church approves it like a new recipient |
| **3. The same module again,** a repaired version | Everything | Not for one that was removed for security |
| **4. Delete everything** | End it for good | Give anybody a copy afterwards |

- 1 is what makes the promise true for every module, so the map is required, and the test kit compares what Core finds by it
  with what the module exports itself.
- **It needs a way that doesn't exist yet.** With 0153, the API has no right to any module's tables, and that should stay
  so. Recommended: a command that an operator runs with the module's owner role, which stays when the module goes. The
  database-user decision doesn't give this, 0157 has to.
- For content written by hand, 1 shows where to look, not what is in it.

**A restore must not undo it.** Encrypted information is safe by ADR 0081's ledger: the key is gone. Readable rows
and choices aren't. Proposed: a **journal of what must be done again**, kept with the key backup and not with the
data:

- one line for each erasure and each withdrawn consent: which module, which record or person id, what, when;
- after a restore, before anyone can sign in, every line newer than the backup is done again and checked;
- a line ends when the last backup from before it has expired, 35 days by default. It must hold an id to work, so
  it must not live longer than it is needed;
- without the journal, the restored installation says that erasures since the backup may have been undone, lists
  the dates, and isn't `READY`;
- the history's copy (0155 §11) is read first, because it says which erasures there were.

| Event | What happens to people's information |
| --- | --- |
| Ordinary backup | Holds what was there. Expires by the church's rule |
| Restore on the same or another server | The journal and the key ledger are applied first. Newer entries come back as evidence (0155 §11) |
| Moving to a new server | ADR 0136: one is in charge. The old one still has a copy until it is wiped, and the page says so until somebody confirms it |
| Removing a module | Above |
| A lost root key | Encrypted information is gone. Readable information isn't, and has to be deleted |
| **A church closes** | A written procedure: tell people, answer open requests, hand over what the law says must be kept, then destroy the root key, the kits, the backups and the disk. Ekklesia can prove the part it did itself, and lists the rest |

## 8. Consent and purpose

- **Most of a church's work doesn't rest on consent.** Keeping a member's address so that the office can write to
  them doesn't. A checkbox for it would be dishonest, because saying no changes nothing.
- **Consent is for what a person can really refuse:** newsletters, texting, the members' directory, photos and the
  livestream, passing something on to others.
- **One place:** People keeps consents (0150), for all modules. A module declares the kinds it needs and asks "may
  I?". It doesn't store its own.
- Each consent keeps the **exact words and their version**, when, how, and who entered it. A new version of the
  words asks again. **An old yes never becomes a yes to something new.**
- No box is ticked beforehand. Optional things are asked one by one, and refusing one never blocks another. Saying no
  is as easy as saying yes, and so is changing one's mind.
- **The church's privacy notice** is put together from what is really installed (pull request #202, §20A.11). The
  church reviews and publishes it. Earlier versions stay, and each consent and request points to the one that was
  current.
- Consent for children waits for the safeguarding design.

## 9. What leaves the server

**A register of outside connections**, in the repository, for Core and the installer: to whom, what for, what they
learn, optional or not. [The first version](current-state.md#outside-connections) is already written. A test
compares it with the addresses in Core's code and with the reference deployment, so that a new one can't come in
unnoticed. Modules add theirs through the manifest. The church sees one list.

**Needed to run isn't telemetry, and both are said.** Looking for an update tells GitHub that some server at this address
asked for this version. That is a connection the register names. Telemetry would be a report about how Ekklesia is used or
what went wrong. There is none, and none can be switched on. Two tests hold that: the libraries' own telemetry stays off, and
Core and the reference deployment run in a network where only the register's addresses answer, with every other attempt
failing the test. **An installed module can still connect elsewhere,** because it runs in the same process. No test
of Core's can rule that out.

| Kind of service | Rule |
| --- | --- |
| Mail | The church's own account with its provider, no relay by Ekklesia. Little in the message, and a link for the rest |
| Texting | The same (0148). A phone company can read every text |
| Push | Only "Something new in Ekklesia". Apple and Google see that a phone got something, and when |
| Payments | Card details never touch Ekklesia. The provider gets what a payment needs, and not which fund it was for, where it can do without |
| Background checks | Only that one was done, the result, and until when. The report stays with the provider, and with those responsible |
| Backup place | Encrypted before it leaves |
| Streaming | Public by nature. Whoever is on camera is a question of consent |
| AI | None in Ekklesia (PRINCIPLES §17A). A module by others needs the church's explicit yes, and says what it sends |
| Statistics, advertising, tracking pixels, fonts or scripts from others | None. Also not in mail |

For every one of them the church can see: what, why, who, whether it is optional, in which country, how long they
keep it, and whether there is a more private way to set it up. Where Ekklesia doesn't know, it says "not known".

**Diagnosis stays at home.** Doctor and the installation report run locally. If a church wants help, it can make a
**support file**:

- from a fixed list of what may be in it, such as versions, states, counts and error codes. Not "the logs with
  names removed";
- shown in full before it is saved. The church sends it itself. Ekklesia never does, not after a crash either;
- making one is recorded.

**Help from a distance** isn't planned. If it is ever built: an ordinary Account that the church creates, for hours and
not months, with a reason, two-step sign-in, no protected permission, and a button that ends it. Its openings are in
everyone's history, as "Support: name, company". There is no other way in.

## 10. Safeguarding

The design is pull request #202, on hold. This one leaves its questions to it, and fits it so:

- openings in safeguarding work are recorded always. They wait before they are shown to the person, and somebody
  independent looks at each one (0155 §9). The word "safeguarding" alone hides nothing for good;
- a phone number opened from a case waits too, so that a history doesn't give the case away, but only with the
  matter named and a `safeguarding` permission;
- **who can't decide** is taken from #202: never the one who acted, their husband or wife, or anyone in their household, and
  two Accounts of one person count once. New here: never the person concerned either, and they don't see the restricted
  entry in the audit, whatever their role;
- a history or a copy about a child goes to nobody by itself. Being a parent, or living together, isn't enough;
- an erasure never removes a safeguarding record without a decision by those responsible.

#202 and ADR 0119 need no change for this. If they are accepted later than 0155, safeguarding modules wait, and nothing
else does.

**Privacy isn't used against safety.** Recording never stops a helper from acting: whoever may open an emergency
contact can, and the entry is made on the way. What protects the person who reports something is that nobody can
see in a history that a report exists.

**A conflict that stays:** a person under suspicion may ask what is held about them. The law may let the church
withhold it, but may also ask it to say that something is withheld (FADP Art. 26). Only a lawyer can say how that is
worded without warning them.

## 11. Hosting (outline of ADR 0158)

**Ekklesia offers no hosting today.** The roadmap's Stage 3 puts a church's installation into *its own* Azure
subscription. The church then holds the contract, and Microsoft runs the machine. Everything here applies to that
too, with Microsoft as "whoever runs the server".

**The question:** can someone else run the machine and *not* be able to read? Five ways, honestly:

| Way | Who runs the machine can read | What it takes |
| --- | --- | --- |
| **A. Key on the machine**, as at home | **Everything** | Nothing. It is only a promise |
| **B. Key with the church**, handed over when the server starts | Everything while it runs. Not a stopped machine, a disk or a backup. The church can take the key back | A key service or a device of the church's. A restart may need it |
| **C. A sealed machine** (AMD SEV-SNP, Intel TDX) that gets the church's key only after proving which release it runs | Not with ordinary administrator tools. **Yes** with hands on the hardware | Releases that anyone can rebuild and compare, a public list of them, and somebody other than the host who checks |
| **D. The church's own small computer**, with hosting only for the way in, the backups and the updates | Nothing: encrypted backups, and encrypted traffic if the way in doesn't open it | A box at the church, and what happens when it breaks |
| **E. End-to-end**, only people's own devices have keys | Nothing, for the information it covers | Gives up what the server does with it (below) |

- **Whose hands may be on what.** "We can't read it" is true only if whoever hosts can't get around it through any of
  these. For C, each needs an answer in 0158:

  | Who controls … | could otherwise … |
  | --- | --- |
  | the machine and its hypervisor | read memory. That is what sealing is for |
  | the check that proves what runs | approve a changed release. So it can't be the host alone |
  | the release of the key | give it to a copy. So the church holds it |
  | the software that is delivered | ship one that reads. So releases must be rebuildable and publicly listed |
  | the web pages the browser loads | send the password elsewhere. The same, and hardest to check |
  | the way in, such as a tunnel | read the traffic, if encryption ends there |

- **C isn't a wall against everyone.** Researchers read keys out of such machines in 2025 with a device for under
  $1,000 placed on the memory of a server they could touch, and both makers say that physical attacks are outside
  what they protect against ([TEE.fail](https://thehackernews.com/2025/10/new-teefail-side-channel-attack.html)).
  It does shut out remote administrators. Microsoft offers it with
  [keys bound to a successful check of the machine](https://learn.microsoft.com/en-us/azure/confidential-computing/confidential-vm-overview),
  with limits on backup and moving machines.
- **Whoever ships the update can read, in every way but D and E,** and in E too if the browser loads its code from the
  same host. An installed app, or code that others can check, is needed there.

**What happens to the work, if the server can't read:**

| Work | Server reads while it works (A, B, C) | Church's own computer (D) | Only devices read (E) |
| --- | --- | --- | --- |
| Search, reports | As at home | As at home | Only on a device that has everything |
| Giving statements | Yes | Yes | No, unless a treasurer's device makes them |
| Rosters, check-in | Yes | Yes, also without internet | Hardly |
| Messages, reminders, background jobs | Yes | Yes | No. The server doesn't know what to write |
| Push | "Something new" only | The same | The same |
| Outside services | Yes | Yes | Only from a device |
| Phones, new devices | Sign in | Sign in | Each device needs keys from another one |
| Without internet | Only what a device already has | Works in the building | Works for what is there |
| A forgotten password | Reset by mail | The same | **Information is lost** without a second device or a paper code |
| A burned-down building or data centre | Backup and kit | Backup and kit | Each person's own keys |
| Handing out keys | One, to the church | One, to the church | Everyone. The hardest part |
| New web pages from the host | Trusted | Trusted, comes from the church | **Breaks the promise** unless checked |

**Recommended direction**

1. **D first.** It keeps hosts out with what exists today: the tunnel, encrypted backups, and signed updates. The way
   in must not open the traffic, so a service that promises this can't use Cloudflare's tunnel as it is now. For a church's
   own server the tunnel stays supported. Setup and the register say that Cloudflare sees the traffic, and the church
   decides.
2. **Full hosting only as B and C together**, after a trial and an outside review, and described as "our staff can't read
   it with their tools", never as "we can't". It is one part of an answer, not the answer.
3. **E for Chat,** as decided, and later perhaps for private pastoral notes, where nothing on the server has to read
   them. **Not for everything:** a church office can't work on information its own server can't read.
4. **Until then, no protected information on a machine Ekklesia runs.** A trial with invented people is fine.

**Money:** hosting may cost what machines, storage and work cost. B, C or D is never "the secure plan". If it exists,
it is how hosting works.

**In law,** Ekklesia would then be the church's processor (FADP Art. 9): a contract, sub-processors only with the
church's agreement, breaches reported to the church at once, its own list of processing, and its own logs.

## 12. Ekklesia Lite

Lite runs modules on a trusted network. It has no Accounts, no permissions and no paired devices (ADR 0036).

- It can't know *who* opened something. So it has no history, no requests and no audit of people's information, says so,
  and **refuses a module that declares records about people**.
- **Naming somebody on a slide is fine.** Signs, announcements and a calendar are made to be shown to everyone in the room.
  "Welcome Anna and Ben" is what a sign is for. A module that only says "people may appear in what is written here" runs on
  Lite.
- **What Lite is right for:** what the church would put on a notice board. **What it isn't for:** drafts about people,
  contact lists, prayer requests, anything about a child's situation. Everyone on that network can open what is in it,
  unpublished content too. Lite says so where one sets it up.
- Nothing in full Ekklesia gets weaker so that a module also runs on Lite, and no page about Lite repeats
  Ekklesia's promises.

## 13. What an administrator sees

**One place, Settings → Privacy,** when there is something to show in it. Not a page in every module. It is drawn
in DESIGN with its first part, in this order:

1. **Requests.** Who asked for what, what is still missing, until when.
2. **What we hold, and why.** From the modules' declarations: kinds of information, purpose, how long. It is the
   basis for the church's list of processing (FADP Art. 12) and its privacy notice.
3. **Who else gets it.** The outside connections.
4. **How well it is protected.** Below.
5. Later, if churches need them: notes on an incident with the facts a report needs (DPO Art. 15), and the facts for
   an impact assessment (FADP Art. 22). Ekklesia supplies facts and never the judgement.

Retention stays in *Settings → Data* (task 57), and who has access in *Roles & Access*. Privacy links to them.

**Each statement carries one of five labels:**

| Label | Example |
| --- | --- |
| **Checked by Ekklesia** | "The history is complete through 14:05" |
| **Confirmed by you** | "The disk is encrypted. Confirmed by Daniel on 3 March" |
| **Missing** | "Backups don't leave the building" |
| **Not known** | "Whether the mail provider keeps copies" |
| **Your church's job** | "Tell your staff that openings are recorded" |

No score, no colours that add up, no seal. An office volunteer must understand it without knowing what a key or a
container is.

## 14. When something fails, and what it costs

ADR 0155 §2 has the order and the failures, and §12 the numbers. In addition:

- **One database.** The audit and the information share it. That is a weakness for independence and a strength for
  reliability: there is hardly a moment when one works and the other doesn't.
- **A page that opens one person** adds one short write: under a millisecond in the trial. A list of 50 adds about the
  same.
- **Encrypted names cost time.** With the key service as built, 20,000 people take 4.7 seconds to open and 52 to create, for
  example in an import. The first has to come well under a second before People (0155 §1). The second happens once.
- **An export of 5,000 people** adds 5,000 small rows, about 0.8 MB, and one sealed record for each call of at most
  500 values.
- **Checking the chain** reads one hash for each entry. Bulk entries keep the number of links small.
- **Large churches:** the audit grows by about 7 GB a year, and with three years for ordinary entries it stays at about 20.
  If that ever hurts, the rows can be split by month without changing what they say.
- **When the disk fills,** Doctor warns weeks before, from the growth it measures. Nothing is thrown away early.
- **When the place for the copies can't be reached,** work goes on, with warnings after 15 minutes, 24 and 48 hours. At
  the limit protected information isn't opened any more until everything that waited is copied and checked (0155 §11). Signs,
  announcements and everything else go on. With a storage in the building, an internet outage doesn't start any of this.

## 15. How it will be tested

Three rules: the test goes through **the path that really runs** (API, PostgreSQL with its roles, a real module package);
people in tests are **invented**; and what no test can show is written down as such.

| Must be true | How it is shown |
| --- | --- |
| An allowed opening is recorded | A real module opens a value over HTTP. The entry has who, whom, what for |
| How something is stored makes no difference | The same information encrypted, readable, and as a link between two ids, on a page, in a list, a search, a picker and an export. The same people in the entry each time |
| A list names everyone, and one call never hides another | 50 people, one row taken out is noticed. Two notes of one person in one request are two entries |
| Everyone in an answer is covered, not just someone | A route that declares names and calls nothing. One that records the first person and returns two, with a cover for one and for both. The same in a capability's result, in the third piece of a stream, in the answer to a change that failed, and in an export's download. A route declared "none" that returns invented names. Core refuses what it can see, and the kit finds the rest |
| What a search found is recorded, opened or not | Search, and open nothing. The entry has every hit, and is on disk before the module has the first id. Only "nobody" and "there are more" come without one. The same for a bare "yes" by a lookup token. With a permission for one team, nobody outside it is found or recorded, and nobody deleted a moment ago |
| A guest is a person | One who is never linked: recorded, found by the church, handed out, erased. One linked later: the earlier entries appear, and go when the link is undone. Two with the same name and address stay two |
| Working inside isn't shown as looking | A job that counts, one that prepares statements |
| No outcome is claimed without evidence | A module fails after the release, the browser goes away, a provider answers late, twice, or never |
| A forbidden one gives nothing, and says so | Refused, no value in the answer, a refusal in the audit, nothing in the person's history |
| No entry, no information | Take away the right to append, fill the disk, stop the database between the steps, let saving time out. Each time: `503`, and no value in the answer, the log or the module |
| The platform owner isn't exempt | The same tests as the owner, and after the bypass has ended |
| Nobody can change or delete an entry | Every role, over HTTP, SQL and the commands |
| A module's database user can't invent an opening | Log in as it. Run what writes openings, and ask the function for changes to write "opened", or for another module. Each is refused |
| Deleting an Account, a person or a module leaves the entries | Count and check the chain before and after |
| No value in an entry | Open invented values that are easy to find. Search the audit, its copy, logs and exports for them |
| An export names everyone in it | Export 501 people. The list has 501, its hash fits, and one row taken out is noticed |
| A job is attributed to what ran and who started it | A scheduled one, one a person started, one another module asked for |
| A person sees theirs, never someone else's | Two people, one household, a shared address, ids changed in the request |
| Living together gives no authority | The same, as spouse, parent and child |
| Restricted isn't deleted, and doesn't show | Compare two people's pages, one with a restricted entry: the same sentence, count and shape |
| Nobody restricts for themselves | As the one who acted, their household, the person concerned, a second Account, an administrator, the platform owner. Alone, for eight days. With a task declared as safeguarding and no matter |
| A reason that ended, ends | Close the matter, let six months pass, let nobody review |
| Leaving doesn't make anonymous | Change role and name, delete the Account, make it again, erase the person. The entry says who it was, in the role of that day |
| Erasing somebody doesn't cover up who looked | The entries still belong together, and the code finds them |
| One hold over several months | A hold on one person's entries, in two classes and three months that end at different times. Each month ends without them, each time as many are left as the hold says, and after its release each ends |
| "Prepared", "sent" and "confirmed" stay apart | A provider that never answers, one that answers late, and an answer whose connection breaks. The page says what is known and no more |
| No period reaches back | Shorten one, run the pruning, count. Lengthen one, the same |
| A hash that stays can't be guessed | Delete an entry, then try every invented member against its hash |
| An older backup doesn't replace newer history | Restore with real tools on another machine. The gap is named, and the kept entries appear, with who and whom |
| The server can't delete its copies | With everything the server has, as `root`: delete, overwrite, shorten the lock. Refused each time, on each supported place |
| A dead server loses about a minute | Pull the plug while entries are written. Compare what comes back with what was given out |
| Copying that fails shows, and stops openings | Block the place for 15 minutes, 24 and 48 hours, and up to the limit. At each step the right people are told. Cut only the internet, with the storage in the building: nothing happens |
| The limit can't be stretched | Restart, update, switch off, set the clock back and forward, change the place, restore a backup, stop the audit worker, copy only the oldest entry, break a copy off halfway, wipe a stick after copying. Put the machine to sleep, pause it, stop the job that saves the age, and let a release wait across the limit. The age stays right each time, and no setting or command changes it |
| A time nobody can confirm gives nothing | Restart with entries waiting, the clock wrong, and neither storage nor time service in reach: nothing opens. Give back one of them: it goes on, or stays stopped, by the real age |
| Only what is safe ends the stop | A place that answers but lost a piece, keeps a wrong one, or lets things be deleted. Openings stay stopped. When all is there and checked, they go on without anybody's doing |
| Entries can't be taken away during an interruption without a trace | Stop copying, take the seal from a warning mail, delete entries as `root`, seal the rest again with the server's key, let copying go on. The verifier names what is missing up to that seal |
| A second place takes over only by what it has | Two places. Let the second lag behind, then stop the first: the time runs until the second has all of it, checked. Remove a place, add an empty one, change its access: the time gets no longer. Two folders on one storage, two places that disagree, a second one that answers and lost a piece |
| The longer history doesn't win by its length | Restore with two places whose histories are both whole and valid and part at one entry, the wrong one longer. With an anchor that fits one: that one is taken. Without, or with anchors for both: both are kept, the rest is marked as disputed, nothing opens, and nobody gets access back from either. A place that only lags behind stops nothing |
| A long interruption is told as it was | Stop copying for ten days. After the limit send in forms, change a permission, hand in a station's journal, refuse openings. Then lose the server: the gap says ten days, its number is "not known" after the newest seal that left, and nothing says "three days at most" |
| The directory gives nobody away | A dump of the database: no person's id is readable in it, also not together with the entries and the keys' records of protected links |
| What waits isn't lost by a restore | With entries waiting: restore, undo an update, set up again. They are saved first, or the gap is recorded |
| A restore brings nothing back that was taken back | After the backup: end somebody's access, withdraw a readable field, replace a keyholder, erase a person. Restore, with the copy and without it. All of it stays ended, or waits for a new yes |
| Recording here goes on, or nothing opens | Break the local entry an hour after copying failed and an hour after the limit, also with emergency access and on a station that can't write its journal |
| The way for somebody's safety stays narrow | An hour after the limit: one card with the permission, without it, two at once, a list, an export. Each one is on the list for review |
| Nobody gets access to people's information alone | As the only administrator and as one of two, by each way in 0154 §5's table, for each class, before and after the first record. A keyholder agrees and still can't open anything. Nobody answers for a month: still no |
| Setup's exceptions can't be had again | After the first record: empty the module, remove it and install it again, restore a backup from before it, go back to an older release, set up again on the old data, import into a new installation. The same with the first keyholder. **Then each again with the server lost right after that entry, before it was copied,** and an older backup restored: the only administrator gets nothing alone. Every supported way back to a release from before the marks refuses |
| A faster search keeps its rules | Search while every write to the disk and each log is watched: nothing made from a name. Erase one person: only their key goes. Every hit has its entry, however the keys were fetched |
| What stays after an entry ended names nobody | End entries, then look for their id, class and time in every table, file and copy |
| "Ended" and "missing" can be told apart | Three classes, two periods and a hold in one month. End one group. Then take out one entry of another group too early, and clear its link as well. End a held one. End a group before its time, with the clock set forward. Each is refused, or found from the counts alone |
| Nothing expired stays readable in the copy, and nothing held is lost | End a group with one held entry. With the recovery kit and a data backup made afterwards, only the held one opens. With one made before, the others still open, and Ekklesia says so until that backup is confirmed deleted. Restore it: the group ends again before the history opens. Change a period: no month begins without its key in a backup. Send a late piece for an ended group: it is refused |
| Core's search gives nothing else away | Search from a module. It gets the ids of the hits, names only where the entry says so, and never how many more there are. Look for the names in logs, errors and dumps, and in memory after the time is up |
| Nobody waits for anybody else's change | Hold a transaction that creates a person open, and open that person and others meanwhile |
| Rubbish in the copy's place is harmless | Add false, old and doubled pieces with the stolen access, then restore |
| A station without a connection keeps its journal | Lose the internet, the server, the network, power. Fill its storage, turn its clock back, reset it, hand in twice, never |
| Tampering is noticed | Change, remove, reorder and add rows as the database owner. What isn't noticed is listed, such as a false entry through the append function |
| Erased stays erased | Erase, restore a backup from before, look for the person in every table, file and index |
| Removing a module hides nothing | A request afterwards names it, and isn't finished. Its records are found, handed out and erased without its code, and a hold stops that |
| An update can't widen access quietly | Add a task, a recipient, a class, a longer time. Each stops at the review |
| Nothing goes out that isn't listed | Core and reference deployment run without internet access but for the register. A module in the same process stays a known gap |
| Retries lose nothing and don't invent | Repeat within a request, repeat the request, two at once, a crash at each step |
| Diagnosis gives nothing away | The support file, Doctor, errors and reports, with findable invented values in every table |
| Ekklesia claims nothing it can't show | Each label in §13 has a check behind it. A test looks for the words of ADR 0154 §12 in the product's texts |
| No setting turns it off | A test over all settings, environment variables and permissions |

**Adversarial reviews** by a person: before People holds anyone's real information, and before any hosting.

## 16. How it fits with work under way

| Work | Where it meets this |
| --- | --- |
| **Encryption for modules** (tasks 50, 51, 53; #381) | 0155's changes to the calls go into task 53, and the entries into the pull request after it, both before a release has either. Its author read both versions against the code, tried the parts that looked doubtful, and what couldn't work was changed. The whole hasn't been built. Tasks 50 and 51 don't touch anything a module can use, and can merge now (plan, step 1) |
| **A database user for each module** (0153, accepted, for 0.2.15) | Gives 0155 "who asked through whom", and allows only plain data where personal information is given out. It leaves what is recorded to 0155, and its daily count never stands in for an entry |
| **Manifest 11** (branch, for a coming release) | 0156 joins the version that brings `data`. If 11 ships before, that is the next one |
| **People** (design approved 25 December) | **Changes.** That design keeps names, households and relationships readable. The maintainer's review of 28 December asks for a reason first, and none was found that holds (0155 §1). So: households sealed, names sealed and searched by Core, lists and searches recorded, merges reported to Core, export and erase, a map of its records. Relationships are treated like households |
| **Communications** (0148 to 0151, Proposed) | Fits: consent stays in People, no person ids in Core's delivery records. When People gives an address for sending, the entry says "sent to the mail provider", without which message |
| **Safeguarding** (#202, on hold) | §10. Its privacy notice (§20A.11) uses 0156's declarations |
| **Updating Ekklesia from the Dashboard** (0152, accepted) | A new outside connection in an update belongs in the register, and so in its review. A step that opens people's information begins only once the update is decided, so that undoing it takes no entry away (0155 §7) |
| **Stage 2's plan** | Tasks 43 to 48, 53 to 57 keep their places. 0155 to 0157 add to them. No finished task is opened again |

## 17. Open questions and trade-offs

**For the maintainer:** the [decision list](maintainer-decisions.md).

**To be answered while building, without a new decision:**

- the exact calls in task 53 for a task, a person, a change, and `disclose`, and with 0156 the form of an answer's cover;
- the form of the months' statements (task 43), and what may confirm the server's time (Stage 2.5b). What both have to
  achieve is decided in 0155 §10 and §11;
- how a child's record is linked to those who may ask, with #202;
- whether an unusual number of openings raises an alert, and at what number (§2);
- the files and the tool for the history's copy, on each kind of place (0155 §11), after a trial;
- whether Core's search over encrypted names holds up in a real church, once keys can be fetched together (0155 §1);
- where the journal for restores lives in the key backup (§7);
- which attacks on a sealed machine matter for a church (§11), with a trial;
- how a church's own network storage does with one small file a minute, and which models have a write-once mode that
  even their administrator can't undo.

**Trade-offs that were made, so that they can be argued with:**

| Chosen | Given up |
| --- | --- |
| The history may say too much after a crash | Certainty that each entry was a real opening |
| No information without an entry | A few seconds of work when the audit is broken |
| Lists and searches are recorded for everyone in them | A smaller audit. It grows about nine times as fast as with single pages alone |
| Opening stops when no place has everything for 72 hours | Working on with a history that could vanish |
| After a restart, a time nobody can confirm stops it at once | The time until the limit, in the rare case that the storage and the time service are both gone |
| All entries of a month end together | Ending each one to the day. It stays up to a month longer |
| Nobody opens sensitive information alone, however small the church | Speed, for a church in which nobody else has been named |
| Tasks have fixed names, nobody types a reason | A personal explanation for each opening |
| Three years for ordinary entries, the same for every church | A church's choice, and finding out about something older |
| A reference that leads to nobody after an erasure | Full anonymity. The entries about that person still belong together |
| The same sentence for everyone about what may not be shown yet | Telling an individual that something is |
| No telemetry at all | Knowing how Ekklesia is used, except by asking |
| No hosting with protected information yet | An easier start for churches without a server |
