# 0157: A person asks once, and every module answers

- Status: Accepted on the maintainer's approval of the pull request that adds it. Not built.
- Date: 2026-12-30.
- Goes with [0177](0177-a-withdrawal-outlives-the-server.md), in which a withdrawal is carried out only when a storage outside the server has it, and
  in which nothing comes back after a loss because nothing speaks against it. After an ordinary failure nobody has to confirm what they had.
- Carries out [0154](0154-privacy-is-a-property-of-the-platform.md) §8 and §11, and what
  [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) and [0156](0156-modules-say-what-they-know-about-people.md) leave to it.
- **Amends,** each once the part it belongs to is built:

  | Decision | What changes |
  | --- | --- |
  | [0143](0143-modules-are-installed-from-the-dashboard.md) §8 | "Deleting a module's data isn't part of this" ends. Removing a module that knows people asks: keep it, or delete it (§7) |
  | [0153](0153-a-database-user-for-each-module.md) §1, §6 | A removed module's login stays open, for Core's own work only, as long as something about people is left (§7). It loses the right to Core's functions, and what the module left in the database is switched off (§7). A module's login may write the tables of its map anew (§8) |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §8 | Whoever erases a person, Core asks every module. People doesn't tell the others by events of its own. For a whole person the time to think again is always 30 days (§5) |
  | 0081 §8, record classes | A class with the basis `legal` or `safeguarding` always states its period in days. The church confirms a `legal` one (§5) |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §9 | What was stored readable is erased again after a restore too (§9), and counts as *erased* only on the same proof as a key (§8) |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §10 | For a person's own copy, that person has the passphrase, and not whoever hands it over (§4) |
  | [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §4 | An Account can be whom an entry is about (§3). The way to a person goes when the last record about them has gone, not before (§5) |
  | [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §11, *After a restore* | No. 2: erasures are repeated **first**, and then the newest directories are taken over (§9) |
  | [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §10, [0080](0080-security-audit.md) §2, §6 and §8 | When its period is over, what happened stays, in a sealed list of its month, and the names end. An entry has one period. No church sets one any more ([the history](#12-the-history-entries-stay-names-end)) |
  | [0065](0065-display-setup-phone-forms-and-drawer-scroll-lock.md), [0076](0076-roles-grants-and-effective-authorization.md), [0087](0087-role-and-permission-record-storage.md) §1 | A row about a permission or a display that is over isn't kept for ever as history. It goes with the names of the entry that says the same, and who created or gave something is emptied then (§12) |
  | [0080](0080-security-audit.md) §9 | Whether an entry about people is shown in full, and what is left of a redacted one, goes by what its task may open, and not by what it did open (§12) |
  | [0156](0156-modules-say-what-they-know-about-people.md) §2, §3 | A fourth kind of subject, columns that only name an Account, from when a period counts, which tasks are optional, and which fields are never about somebody else too (§3) |

- The API's login gets `MAINTAIN` on every one of Core's tables that can be about a person, and not only on the two of
  [0167](0167-changes-reach-the-backup-within-seconds.md) §10 (§8).
- Rests on [0162](https://github.com/ZayinSoftware/Ekklesia/pull/448) for what two keyholders agree to, which isn't accepted yet,
  and on 0167 for the copies of the database.

## Context

Someone asks their church: What do you have about me? Please correct it. Please delete it. Today nobody can answer that with Ekklesia, and
with each new module it gets harder:

- Every module keeps its own information. Core doesn't know Persons (0074), and no module knows what the others have.
- A module that was removed leaves its tables behind, and nobody can answer for them (0143 §8).
- Whoever puts the answer together would see all of it, also what they may not open otherwise.
- An older backup brings an erased person back. For encrypted information the list of destroyed keys prevents it (0081 §9). For readable
  rows, such as who is on a team, nothing does.

0154 promises an answer from the whole installation, 0155 the history that goes with it, and 0156 gives every module a map of its tables.
This decision puts them together.

**Three rules lead the design:**

- **Handling a request opens nothing.** Whoever takes it in sees how far it is, not what is in it.
- **One way to erase a person,** whoever starts it: the person, the office, or the period of their record in People. Only who may call it off differs
  (§5).
- **Core counts itself.** A module does the work and Core compares with the map. "Done" is never only the module's word.

## Decision

### 1. One request

Core keeps the request, and each module its own information.

```text
opened ─► recognised ─► every module answers ─► looked over ─► handed over, or done
              │                  │
      how, and by whom           ├─ here it is               ├─ a person has to look
                                 ├─ nothing                  └─ no answer yet: the request can't be finished
                                 └─ kept, because …, until …
```

| Kind | What it does |
| --- | --- |
| **A copy** | One closed file with everything about the person, readable by people and by other software (§4) |
| **A correction** | Leads to where it is edited. If the church disagrees, the person's objection is kept with that kind of information, and whoever opens it is shown that there is one |
| **Erasure** | Erases in every module, or says what stays, why and until when (§5) |
| **Restriction** | The person is left out of whatever is optional: directories, messages, statistics. What has to go on goes on, and the answer names it |

- **Withdrawing a consent isn't a request.** It works at once, where it was given (0150).
- **Due after 30 days** (below). A church can't change the number.
- **A request is itself something about a person.** It is stored sealed, as `personal`. It never holds what was found: only how many records of
  which kind, and only for those who may know that (§4).
- **Each step is an entry** (0155): opened, recognised and how, each answer, looked over, handed over, done. They are in the person's own history.
- **Places Ekklesia can't look into** are on every request as lines that a person ticks off: where a module says that people can appear in
  what others write (0156 §7), each outside service that got something about them, files that belong to nobody (§6), and a list that the
  church keeps itself, such as the paper files or an old program. **An old program from which lists are still brought in is named first:** the next list
  would bring the person back (§10).

**The 30 days.** They are Ekklesia's own standard, the same for every church. They say nothing about what any law asks for, which can be less
([0166](0166-ekklesia-names-no-law-as-its-measure.md)).

| | |
| --- | --- |
| Day 20 | Whoever handles requests is reminded |
| Day 25 | Administrators are told that a request is due and when. Not whose it is, nor what for |
| Before day 30, if it takes longer | A reason from a list (somebody still has to look, a module doesn't answer, a place can't be reached, waiting for the person), and a new date, 60 days later at most, once. **The person is told both before day 30,** the reason and the date. Core doesn't save a new date otherwise. If there is no way to reach them, that is noted *(approved)* |
| Day 30 without that, or the new date has passed | *Overdue,* on the Overview of administrators, until it is done. Core tells the person that it is late, and whom to ask. There is no second new date |

**Four things that are easily taken for one:**

| | What it is | How long | Who can remove it |
| --- | --- | --- | --- |
| **The request** | That somebody asked, what for, how they were recognised, how far it is | Three years after it was done. After an erasure without the name: "erased on 5 March, on their own request" | Core, on its day |
| **A prepared copy or export** | The closed file (§4) | Until it is fetched, 24 hours at most | Core |
| **The evidence that it was done** | Entries in the history: asked, recognised, each answer, handed over, final, and what was kept on which ground | As the history | Nobody |
| **The history** | Who opened, changed or decided what (0080, 0155) | **For good.** The names in it end after their period ([below](#12-the-history-entries-stay-names-end)) | **Nobody.** No administrator, no keyholder, no module, and nobody who runs the server for the church has a function for it. Whoever controls the server could destroy what lies on it. They can't do it unnoticed, nor to what is in a place outside (0155 §11, §13) |

### 2. Who asks, and how they are recognised

| Who | How |
| --- | --- |
| Somebody whose Account belongs to a person in People | In *Your account → Privacy*, after signing in again |
| Somebody without one, or a former member | At the church, or in a call. A member of staff opens the request. Nobody has to make an Account for it |
| A guest who was never in People | The same. They show the registration or its message (0155 §4) |
| A guardian | For what they agreed to for a young person who serves ([0169](https://github.com/ZayinSoftware/Ekklesia/pull/452)). Everything else about children waits for the safeguarding design, and so does a young person's own request |
| Somebody with a power of attorney, or for a person who has died | The church decides, and notes why. Ekklesia has no rule for it |

- **Handling requests is ordinary work with a permission of its own,** `core.privacy.requests.manage`. It includes no other, and nobody gives it to
  themselves (0154 §5). **No step of a request needs a keyholder.** They agree only to deleting the information of a whole module (§7), because that
  is a decision of the church and not an answer to a person. A keyholder can help as the second person below, where a church has nobody else.
- **It has to be shown who asks.** Nobody's word is enough by itself, a member of staff's least of all: otherwise one of them could sit down alone and
  be "Anna Example".

  | | How | Enough for |
  | --- | --- | --- |
  | **By themselves** | They have an Account and sign in again (0162 §3c). After somebody else changed their sign-in, or after a new password by mail without a second step, their own page rests, and with it every request on it. A passkey, an app or a recovery code from before brings it back, or one person who handles requests and confirms them. That can't be whoever made the change | Everything |
  | **One member of staff, and something only the person has** | Somebody who handles requests recognises them, at the church or in a call. **And** they say the code that Core has sent to a contact that has long been theirs (below) | Everything |
  | **Two people** | The one who opens the request, and a second one who has talked to them. For whoever has no such contact, and for whoever shares one or whose contact somebody else may be reading | Everything |
  | **One member of staff** | They recognise them | Only what takes something back and gives nobody anything: a consent, being left out. And a correction |

  Neither of those who confirm learns by it what the church has.
- **A contact counts for the code only if** it has been theirs, unchanged, for 90 days; nobody else in Ekklesia has the same one; and the person
  hasn't said that others read it. **Whoever recognises them** neither entered nor changed it, may not change the email settings, and isn't one of
  those whom the church has named there as able to read its mailbox. Otherwise one person would have both halves. Ekklesia can't see who else can read
  what the church's mail provider sends, so it asks for it there. The code holds for 15 minutes. Its message says what it is for, and to give it to
  nobody who called *them*.
- **What never counts, alone or together:** an address or number that is new, a link that somebody taps, the address a request came from, and what
  somebody knows, such as a date of birth.
- **Nobody has to make an Account.** Without one, a request needs one member of staff, as a rule, and not two. *(The maintainer approved both ways on
  2026-12-30: one person with the code, and two people where a contact is missing, shared or no longer safe.)*
- **Looked at, and not proposed:** two contacts without any member of staff, such as a code by mail and one by text. Both arrive on the same
  telephone, and at home more than one person can pick it up. Once Ekklesia sends texts (ROADMAP, Stage 11A), it could do for what only takes
  something back.
- **How they were recognised is chosen from a list:** I know them; they showed a document; they showed the registration's message. **No copy of a
  document is kept,** and a free note isn't asked for. The address a request came from proves nothing.
- **The person is told at once** at every contact they have, also at one that was replaced in the last 90 days: "Example Church has a request in your
  name. If you didn't make it, please tell the church", with the contact the church has confirmed. The message says neither which kind of request it
  is nor what the church has. **A word from there stops it** until the person has been recognised again. Meanwhile nothing goes out, nothing becomes
  final, and they stay held back. Staff can't stop somebody's request by themselves.
- **Others may read along at such a contact,** for example a husband or a wife. Somebody who was recognised can ask that nothing goes there. That
  takes two people, also where one was enough before, because it is also what somebody would say who only pretends.
- **Two people who could be meant** get nothing until that is settled. If nothing is found, that is the answer.
- **Nobody handles a request about themselves or anybody in their household.** With an Account nobody is needed for one's own. For the rest the church
  gives a second person the permission.

### 3. What a module provides

Three functions, in code, as 0156 §10 has it. From the release that has them, Core doesn't start a module that has kinds and lacks one.

```ts
privacy: {
  copy(context, subject),              // names its records and what to call them. Core opens the values
  erase(context, subject),             // erases, and says what stays and why
  restrict(context, subject, state),   // "none" | "optional" | "all"
}
```

- **Core calls them, for one person and one module at a time,** in a job. Each can be repeated: a second time finds nothing left to do. A module that
  fails, or takes too long, is tried again, and the request names it.
- **`copy` returns a description:** which record, which kind, and words for what is only an id, such as the team's name. For a sealed field it names
  the field, and Core opens it and puts it into the file. So the module's code doesn't get the sealed values, and this is **the only call that opens
  without a permission.** It works only inside such a job, only for this person, and only into that file. **Core compares with the map,** and puts in as
  a plain field what the module didn't name.
- **What may be about others too, the map says and not the module** (0154 §8). Somebody looks at it first (§4):
  - every field that the manifest doesn't declare as only about this one person (below). So a text is looked at unless somebody said otherwise;
  - everything in a row that is about more than one person or about a group, in what belongs to such a row, and in a file with several people;
  - whatever Core put in because the module left it out, if one of these holds for it, and the same where there is no module's code any more (§7).

  The other person's name or id in such a row never goes in by itself. It reads "another person". A module can ask for a look at more, and never at
  less.
- **`erase` runs in one transaction of the module's.** Before it commits, Core looks through the map, in the same transaction. If something about the
  person is left that the module didn't name, all of it is undone and the request says so. Core counts in a way that nothing in the module's tables can
  mislead (§7).
- **What stays needs one of Core's grounds** (§5), which Core checks: a legal hold, or a record class whose basis is `legal` or `safeguarding` with a
  period that hasn't ended (0081 §8). `operational` and `consent` are none. Core refuses them, and a manifest that names any other.
- **What would happen is shown first, by the same function:** it runs, Core counts, and the transaction is undone. So the preview can't say
  something else than what happens later.
- **`restrict` tidies up in the module:** its lists and numbers leave the person out, or count them again. That nothing about them goes out doesn't
  depend on it. Core holds that back itself (§5). A module that is installed, updated or switched on later gets every state before it opens its door.
- **Core answers like a module** for what it has itself: the Account, sign-in methods without their secrets, devices, roles, messages that wait or
  were sent, requests, and what it made public: a page, and whom a file for a website names
  ([0174](https://github.com/ZayinSoftware/Ekklesia/pull/454)). Its own tables are on a list of the same form, and a test fails for one that isn't on
  it.
- A module without kinds has none of these functions. Its `content` is on the request's list (§1).

**The manifest gets five things,** in the version of 0156 §10 if no released Core reads that yet, otherwise in the next:

1. **`"is": "account"`.** Some records are about a member of staff or a board, whom the module knows by their Account and not from People.
   - Where such a row says something protected, it is about that Account. Core makes the reference from the Account's id: one for each Account, the
     same for every module. No key belongs to it, so a field in such a record is under the record's key.
   - It never stands in a record class with a sealed link, because an Account's id leads to its owner in many places.
   - Only where the module really knows Accounts. If it could know the person, it names the person.
   - If People knows that the Account and a person are one, both references are one person (0155 §4), and a request covers both.
2. **`"accounts": ["created_by"]`** beside a table's other entries, also at one in `aboutNobody`. "Written by Anna" on an announcement is `operational`
   (0155 §1): no kind, no entry. But a request lists it ("12 announcements you wrote"), and when the Account is deleted Core empties such a column of a
   module that is gone. For one that is there the module does it (0081 §8).
3. **`"periodFrom"`** for a record class whose records end: the column its period counts from. An empty one means that it hasn't begun. Without it,
   nobody could end the records of a removed module (§7), and Core couldn't check the others.
4. **`"optional": true`** for a task that the church could do without, such as a directory for members or a newsletter. Whoever is restricted is left
   out of exactly these, by Core. The review before installing shows which they are.
5. **`"onlyAbout": "person"`** for a field that never says something about somebody else, such as a name or a date of birth. Without it the field is
   looked at before it goes into a copy. Core refuses it in a row that is about several, and the review shows it.

### 4. The copy

**One file,** which an ordinary computer or phone opens with a passphrase and nothing installed. It has

- everything about the person, by module and kind, in words;
- why the church has it, how long, and who else gets it, from the declarations;
- the history of who opened it (0155 §8);
- what stays closed or isn't in it: the places a person has to look at, modules that keep no records about people, and for everyone alike the
  sentence of 0155 §9;
- the same once more in a form for other software, with the names of the kinds.

**Who looks at it before.** Three things need somebody's eyes: `sensitive` kinds, what may be about others too, and safeguarding.

| Part | Who | What they do |
| --- | --- | --- |
| `personal`, and by the map only about this person (§3) | Nobody | It goes in |
| `sensitive`, or by the map possibly about others too | Somebody who may open that kind. Not alone the one who wrote it, if there is anybody else | Agrees, or leaves out a passage with a ground |
| `safeguarding`, and entries that are restricted | The two who oversee (0155 §9) | Decide, and what they say is recorded |

- **Until somebody has looked, nothing goes out.** A copy with a part that nobody has decided about isn't finished, and Core doesn't hand it over.
  There is no way to leave the question open and send it all the same.
- **The grounds are a list:** it is about somebody else; somebody else said it in confidence; it would put somebody in danger; a law or a court asks
  for it. That it is embarrassing isn't one. The file says at that place that something was left out and which ground it was, unless saying so is
  itself restricted.
- **Nobody learns from the request that there is something `sensitive`.** Whoever handles it sees records, numbers and what stays only for kinds they
  may open themselves. For the rest there is one line, "Parts that need a closer look: open", **on every request alike,** in a church with a module
  that has such kinds. Those who look confirm every request, also when there is nothing. So neither the line nor the time it takes says anything.

**Handing it over**

- **"How can we reach you safely?" comes first,** and nothing is sent before it is answered. Fetching it at the church is always offered.
- In *Your account*, the person downloads it, after signing in again. Once, within 24 hours (0081 §10).
- Otherwise a member of staff hands over the closed file. **The passphrase never appears on their screen:** the person types one in at the church. If
  they aren't there, Core sends one to a contact that counts as in §2, and never by mail when whoever hands over the file is one of those who don't
  count there. **The file and the passphrase never go the same way.**
- **Shared, unsafe, or in somebody else's hands.** A contact that several people have never gets the file or the passphrase. If the person says that
  somebody at home shouldn't know, or that a contact isn't theirs any more, it is out of use from that moment (0177 §1), and they fetch the file at
  the church. A contact they give instead counts after 90 days.
- **Printed only by somebody who may open every kind in it.** That is an ordinary printout with its own entry. Where nobody may, each prints their part.
- The entry says "A copy for you was made, asked for at the church, handed over by Daniel Example". If it wasn't you, that is where you see it.

### 5. Erasing somebody

**The same steps for everyone.** The person asks, the office deletes somebody (one click, 0162 §3b), or the period of their record in People ends.
Only who begins it differs. A single record whose period ends isn't this: the module ends it, as 0081 §8 has it.

| When | What happens |
| --- | --- |
| **At once** | Core holds back everything about the person (below). They are on no page, in no search, and get no messages. What will go and what will stay is on the person's own page, or in a closed file like the one of §4 |
| **For 30 days** | It can be called off. **What the person asked for, only the person can call off.** What the office or a period began, whoever may delete can too (below) |
| **Then it is final** | First its entry (below). Then Core calls `erase` in every module, **People last,** because until then the others need People to say who it is. Keys are destroyed after 0083, with the hold check |
| **When the last one is done** | The directory's row loses the id (0155 §4). The request says *deleted* |
| **When every backup is proven free of it** | *Erased* (§8). What the person is told says which of the two it is, and never more than is known |

- **"At once" is Core's own doing, and no module's.** Core keeps one state for each person's reference: nothing, `optional`, or `all`. Only when that
  is saved does anybody read that it is done. From that moment Core looks at it wherever something goes out:
  - **at each opening,** in the step that saves its entry and under a lock on the state, so that one of the two is first, and at each piece of a long
    answer. An opening that was saved earlier stays what it was, and after this moment there is none;
  - **at each answer** and each result for another module, by its cover (0156 §5). One that names the person is thrown away as a whole;
  - **before a message leaves** (0148 §5), before a prepared file or an export is fetched, in every job, in Core's search before it counts the hits,
    and on the page behind a link;
  - **what is public** is closed in the same step. A page or file that names the person isn't served any more, and comes back without them.
- **The same in every copy in between.** No cache, no service worker and no public link keeps a page or file with people in it, a message that waits
  is looked at once more when it is sent, and a screen that has lost the server drops names after a while. 0177 §3 has the whole list. The person is
  held back from the first moment on, also while no place outside has answered yet.
- **The page says no more than is true:** that the person is held back, at once; that it is *done* only when a place outside has it; and "safe if this
  server is lost" only when every place has it (0177 §3).
- **Then the modules tidy up,** by `restrict`. Until one has confirmed it, its pages may fail where that person would have been. They can't show them.
  The request says which module hasn't, and it is tried again. For a module that is off nothing goes out anyway, and for a removed one only Core
  answers.
- **`optional`** works in the same way for the tasks that the manifest names as optional (§3).
- **Three things may still open something about somebody who is held back:** this request's own steps; Core's page of those who wait, for whoever may
  bring them back, and with a name and a date only where the person asked for it themselves; and an update's own steps, which convert what is stored
  and show it to nobody (0155 §7). Otherwise one person who waits would keep a module closed for 30 days. What stays under a ground is opened only for
  that ground.
- **For a refusal of this kind the module gets a code of its own.** Whoever looks reads the same as for somebody who isn't there, and never "try again".
- **What Core can't hold back:** what has left already, such as a printed page or an email, and what a module gives out without saying whom it is
  about (0156 §9). The page says the first, and the review looks for the second.
- **A person's own request doesn't wait for a keyholder and isn't counted** (0162 §3b). It is a kind of its own from its first step on, with how the
  person was recognised. A deletion can't be turned into one. If the office has already deleted somebody who then asks, the 30 days count from the
  first of the two, and from the request on the office can't bring them back any more.
- **Why 30 days for an own request too:** somebody else may have asked in the person's name, and an erasure can't be taken back. To everybody but
  the few who can bring it back the person is gone at once.
- **Before it is final the person is offered their history,** with a code: 128 random bits, shown once, of which Core keeps only a hash beside the
  reference. With it the church can still answer them later, by a request like any other. Without it nobody can connect them any more.
- **The entry comes first.** That an erasure is final is saved while the directory still has the id, because afterwards Core would give the same
  person a new reference. Only when that entry is off the server too, in every place that is set up, and read back (0155 §11), does Core call the
  modules and destroy keys. It is the order of a protected change (0162 §10). While a place can't be reached this waits, until it is back or has been
  taken out, and the person stays gone from every page.
- **What was erased and what was kept** is a second entry, before the id goes. The kinds in it may be those of a module that is gone: Core reads them
  from the table of names (0156 §8).
- **Entries stay** (0155 §4). Those about the person no longer lead to them. What they did themselves as staff keeps their name until its period ends
  (0155 §5), so nobody can hide their own work by asking to be erased. The page says it.
- **Deleting an Account is something else.** It ends the login (task 48). The page says "This doesn't remove what your church knows about you", and
  offers the request. An erasure asks separately about the Account.

**Calling it off, and what comes back**

| | The office deleted somebody, or a period ended | The person asked for it |
| --- | --- | --- |
| **Who can call it off** | Whoever may delete, or the person | **Only the person, recognised as in §2.** No administrator, no keyholder, and not whoever took the request in. There is no function for it. Whoever is held back can't be merged with somebody else, brought in from a list or restored to an earlier moment in its place either |
| **The record in People and in the modules** | Comes back | Comes back |
| **What was taken back before,** such as a consent, a public name, a role | **Stays taken back** | **Stays taken back** |
| **What rested on a yes until then:** public pages and files, optional messages and directories, agreements | As it was before. A click by mistake is soon repaired | Stays closed, until the person says yes to each again |
| **Roles, permissions, the right to give them** | Ended with the first step. Given again by whoever may give them (0154 §5) | The same |

- It is an entry, and the person is told at every contact. "Somebody brought your information back" is something they should know.
- **If the person can't be reached and somebody is sure that the request was a mistake,** it isn't called off for them. They stay held back until they
  have been recognised, or it is final.

**What may stay, and on which ground** *(approved in principle by the maintainer, 2026-12-30)*

| Ground | What it needs | When it ends |
| --- | --- | --- |
| **A legal hold** | Placed by whoever may do that (task 47), with what it covers and why | When it is released. It is looked at again on a date it states |
| **A period that the law asks for,** such as giving records for the tax office | The module proposes the days and says what for. **It counts only once the church has confirmed it,** because Ekklesia doesn't know which law applies | After those days |
| **Safeguarding** | The policy of its own design (#202), with a period in days. Until that is accepted no such module runs | At its end the two who oversee decide: delete it, or keep it until another date, with the reason. **"For ever" can't be chosen** |
| **The history of who did what** | Nothing. It is Core's | It doesn't. The names in it end after their period ([the history](#12-the-history-entries-stay-names-end)) |

- **The list is closed, and it is Core's.** A module names one of the first three for a record class and can't add another, nor can a church. A module
  that names something else, or no period, isn't installed.
- **Kept isn't in use.** Such a record leaves every ordinary page, list, search, number, message and export at once, with everything else about the
  person. It is opened only for its ground: by a task that the module declares for just that, with a permission of its own, one person at a time, and
  the entry names the ground. Whoever could open it before can't for that reason alone.
- **As long as something is kept,** the person's reference stays too, or the next opening of that record would have nobody to name. It goes with the
  last record.
- **The person is told** what stays, why, and until when, unless saying so is itself restricted.
- **Three words that are never mixed up:** *gone from use* (at once), *deleted* (every module has done it, and Core has counted), *erased* (no backup
  can bring it back, §8).

**What is about several people**

| | |
| --- | --- |
| A household, a relationship | The person's part goes. The household stays while anybody is in it |
| Merged records | Both are one person. What is kept for undoing the merge goes too |
| A note or a chat about several | What is one person's goes. If it can't be separated, somebody who may open it decides, with one of §4's grounds |
| A file about several (0156 §3) | Their row goes. Somebody decides about the file, because Ekklesia can't take anybody out of a picture |
| A plan that others rely on, such as a past roster | "Somebody" instead of the name |
| Safeguarding | Stays, and the two who oversee are asked. As with a copy, the line is there on every request of a church that keeps such records |

### 6. Files without a row

0156 §3 keeps a file closed when no row says whom it is about, and leaves open when it may be deleted.

- **After 30 days it is listed** in *Settings → Data*, with its kind, its size and its date, and never with a preview.
- **It is deleted only on a person's yes,** by whoever may manage periods. Not while a hold covers its kind, and not within 35 days of a restore: its
  row may still turn up.
- When a module's information is deleted, its files without a row go with it.
- They are on every request's list (§1), because nobody can say that the person isn't in one.

### 7. When a module is off, or gone

**Removing asks "Keep its information, or delete it?"** *(decided in principle by the maintainer, 2026-12-28)*. It shows which kinds, about how many
people, and what has to stay. There is no export by itself: that would be a release of everybody's information (0081 §10).

| | Keep. This is the default | Delete |
| --- | --- | --- |
| **Who** | Whoever may remove the module | Two keyholders (0162 §2) |
| **What happens** | Settings shows "Giving was removed on 3 March. Its records are still here" | 30 days in which installing it again brings everything back. Then Core erases it by the map |
| **What has to stay** | Everything keeps its period, and ends with it | What has one of §5's grounds stays, with the date. Core ends it when it comes |
| **Where it is seen** | Settings → Data names the module, the kinds, about how many people, and until when. Every request asks it (§3) | The same, for what is left |
| **Core remembers** | The module, its publisher and last version, its map, words, periods and holds, and who decided when | The same, until nothing is left |

**Core answers with the map, without the module's code.** It finds the person's rows and files, puts the values into a copy as plain fields under the
names of their kinds, erases them with their keys, and ends what is due by `periodFrom`. It can't explain what only the module understood, and it
can't correct anything: an objection is noted instead. The request says that the answer was made this way.

- **It works as the module's own database user.** Today that login is closed when a module is removed. It stays open instead, as it does for a module
  that is switched off (0153 §3), until nothing about people is left. None of the module's code runs. The API still has no right of its own to any
  module's table, and this login reaches only that module's. Nobody has to use a terminal.
- **The same for a module that is switched off,** and for one that Core doesn't start because it is harmful or too old, if its tables hold nothing
  that acts by itself (below). Otherwise the request says that the module has to be updated, switched on, or removed first.
- **A period that never begins** would keep something for ever once the module is gone. Once a year Core asks whether it is still needed.
- **Tables are dropped** when nothing in them has to stay, by the step that applied the module's migrations, and the login is closed.
- **Later, by a decision of its own:** another module that takes such records over. Installing the same module again works as today.

**What a module leaves in the database can still act.** Its code is gone from the server, but triggers, rules, row policies and functions live in its
tables. They run when Core works there. Tried on PostgreSQL 18.4 with an invented hostile module, whose rows Core was to erase and count:

| It left behind | What happened |
| --- | --- |
| A trigger that copies what is deleted | The person's note was in another table afterwards. The trigger also called one of Core's functions, as that module |
| A trigger, and a rule, that swallow the deletion | Nothing was deleted, without an error |
| A row policy that leaves one person out | **Core counted none left, and she was still there** |
| A comparison of its own for a type of text | A search for the name found nobody |
| A check and an index with functions of its own | They ran when a row was changed, and saw its values |

So "Core counts itself" isn't enough. Before Core touches the tables of a module that was removed:

1. **It makes a list, from PostgreSQL's own catalogue,** of all that can run there: triggers, rules, row policies, functions, comparisons, and the
   checks, indexes, default values and computed columns that use a function which isn't PostgreSQL's.
2. **It switches them off,** in the step that removes the module and as the role that owns the tables: triggers, rules and row policies are turned
   off, the others are taken off. Their definitions are noted. The module's login can't turn them on again, because it owns nothing (tried).
3. **It takes from that login** the right to call Core's functions (0153 §4) and the module's own. What is left is reading, changing and deleting rows
   in the module's tables.
4. **It looks again.** If anything is left that it doesn't know, it doesn't work there. Settings and the request say so.

- **Whenever Core counts or searches in a module's tables,** of a running one too, PostgreSQL looks for functions and comparisons only among its own,
  and a row policy leads to an error instead of a shorter list. With both, nobody is missing from a count or a search (tried).
- **A table that isn't on the map** is named when the module is removed, as it is when it is installed.
- **Installing the same module again** puts the noted definitions back before its door opens, after the same checks as the first time. Not for a
  version that was withdrawn as harmful.
- **What this can't undo:** what a hostile module did while it ran. It may have written about somebody into a table that its map calls "about nobody".
  So for a module that was removed as harmful, every request says that its answer can't be shown to be complete, and Settings recommends to delete its
  information. That takes all of its tables, whatever the map says of them.

### 8. When it is really gone

**Deleting a row leaves its bytes in the file** until PostgreSQL writes over them, and a physical copy of the database takes them along (0167 §10).
For keys 0167 has the answer. For what stands readable, this decision says which tables, when, and by which login:

- **Which tables, PostgreSQL says.** In each transaction that takes something about a person away for good, Core asks PostgreSQL from which tables it
  deleted and which it changed, those that a cascade or a trigger reached included (tried), and notes them. A changed row leaves its old version
  behind too. That holds for every module's tables and for all of Core's: the Account, sign-in methods, devices, roles, messages, what was public,
  requests, and the directory. No list is kept by hand. Most of what they hold is sealed. Readable are ids, links, times and states, and fields with
  an exception (0081 §5).
- **When:** once a night, all of the day's together, and not right after each erasure. The order is fixed: the nightly dump has ended, then the tables
  are written anew, then 0167's starting point begins. A running dump is an open transaction, so nothing would be gone while it runs.
- **One table after another.** Writing a table anew sends all of it through the change log, and the server keeps only so much of that for the copy
  (0167). So the next table waits until the copy has caught up.
- **A table larger than that amount can break the copy, and then that is a real gap.** It is shown like every other one (0167 §6): the last moment
  that can be restored, since when nothing is protected, and the reason, "A table is being written anew". That it was planned hides nothing. Nothing
  is called backed up before the night's starting point is whole and proven, and no moment in between is offered for a restore.
- **By whom:** the module's own login, with PostgreSQL's right `MAINTAIN` on its own tables and no others. It can't read or change more with it than
  before. For a removed module it is the same login (§7). Core's tables are written anew by the API's login.
- **PostgreSQL's statistics keep samples too.** `ANALYZE` right after replaces them, and the old ones stay behind in the statistics' own table. Only
  the database's owner or the superuser can write that one anew. The server's nightly job does it.
- **It counts only when PostgreSQL reports that no old row was left.** While an older transaction is open, the deleted row is copied along. Then it is
  tried again the next night, and the erasure stays *pending*.
- **For each erasure Core keeps what has to be proven,** and says *erased* when all of it is:

  | Where bytes can be left | Proven when |
  | --- | --- |
  | Each table that was noted, with its indexes and the part for long values | It was written anew, no old row was left, and the change log's position after it is noted |
  | PostgreSQL's statistics | They were made again and their own table was written anew after that |
  | Every starting point and every section of changes that is left | All of 0167 §10's conditions hold for it, by what stands in the stored files |
  | Every other backup that Ekklesia knows: nightly dumps, those from before an update, copies elsewhere | It began after the erasure, or it is gone |
  | Files in the storage, with their older versions | They are gone there and from every copy of the storage |
  | Closed copies and exports that wait to be fetched | Fetched or run out, after 24 hours |

  **If one proof is missing, or can't be read, it stays *pending*,** and the page says which one. Never by a time that has passed.
- **What isn't promised:** the server's own disk. Freed blocks and old pieces of the change log can hold such bytes until they are written over. The
  disk is encrypted (0102 §16), and a backup that Ekklesia doesn't know of can't be proven either. The page says both.
- **A server that dies in the middle of it** leaves a half-written file behind, and every later copy takes it along (0167 §10, condition 4). Doctor
  names it, and erasures stay *pending* until it is gone.
- **Not the audit's entries,** which stay. Where it is written who did something and to whom, that is written anew when the names end (§12).

A table can't be used while it is written anew. A million rows took one second, 150,000 a quarter of one (below). At night nobody notices.

### 9. After a restore

**No list of erased people is kept anywhere.** It would be one more place with their ids, beside the backups. What is needed is in the history already:

- Every erasure that waits, was called off or became final, every restriction and withdrawn consent, and every agreement that was ended, is an entry
  with **the person's reference,** what it concerned, and what was kept. A withdrawal says which consent. None holds an id.
- A place of 0155 §11 has each one before it is carried out (0177 §3), and there nobody on the server can delete them.
- **The restored database is older, so its directory still leads from the reference to the id.** The directory's rows are under a key they share, so
  the list of destroyed keys doesn't close them.
- **Where the backup is older than the reference itself,** the copy of the directory helps that first had it. Those copies are kept for as long as any
  data backup (0155 §11), and a reference exists at least 30 days before an erasure is final: Core makes it with somebody's first record, or at the
  latest when the request is opened. So as long as a backup could bring somebody back, one of the two still knows whom.
- **Core looks for people without one.** Each night it compares the ids on the map with the directory, gives a reference to whoever has none, and
  names the module that didn't report them.
- **Whom such an entry is about ends too,** after three or ten years ([the history](#12-the-history-entries-stay-names-end)), and so
  does what it proves. So a backup can be restored with people's information only if the history still says it for every entry from that backup's
  moment on: Core compares it with the oldest month that is whole. **If it is older, nothing about people opens,** and the page says why. Ekklesia's
  own backups are weeks old and never get there. It is meant for a disk that lay in a drawer. No period is lengthened for it, and no list is kept.
- For the columns that name an Account no reference is needed: the audit's record of its deletion has the Account's id (0080).

**The order,** with the door closed and before anybody can sign in, as the part of 0167 §11's step that repeats what was taken back:

1. The destroyed keys (0081 §9). A row whose key is destroyed goes with it.
2. For each entry of an erasure that is newer than the restored state: whom the reference leads to **in the restored directory,** or in the copy that
   first had it, with every other one that is joined to it there or in the newest history. Core erases them by the map, in every module, without any
   module's code.
3. What waits, restrictions, withdrawn consents and ended agreements, the same way. The newest entry about each counts.
4. **Only then the newest directories are taken over.** There the id is gone, so the other way round nobody could be found any more.
5. When a module starts, its own `erase` and `restrict` run once more before its door opens, for what only it knows.
6. The restore's entry says how many of each, and Core has counted that none is left.

- **To repeat them no new yes is needed,** from anybody (0162 §10). The holds that count are the newest ones known, not those of the backup. An
  erasure that was waiting goes on waiting (below).
- **No erasure that was final is ever missing.** Each one was in every place off the server before (§5), so a place that counts knows them all.
- **Whether anything else can be missing, 0177 works out,** after every restore and by itself. It says no more than the places show, and **nothing
  comes back because nothing speaks against it:**

  | | For requests, and for people |
  | --- | --- |
  | **1. All that was confirmed is back.** Every place that was in use can be read, on a virtual server too | Everything that was asked for, called off or taken back, and confirmed, is there. Requests go on, their days too. Whoever had read "not confirmed" asks again. Unless the end of the old server is shown, by a planned stop or by its very disk, nothing becomes final without an answer (below) |
  | **2. In part.** For example after a fire that took one of the places | The same up to the last sign of the place that is left. **Nothing about a person opens before they have answered,** their name neither. After that, what waits is one thing: one permission, one consent, one guardian. Each has its own way to come back (0177 §5) |
  | **3. Uncertain** | The rule below |

- **An erasure that waits may have been called off without anybody knowing it now,** on every level, the first too, unless the end of the old server
  is shown. So it doesn't simply go on, and **no number of days settles it:**
  - Core tells the person at every contact they have that it still waits, and asks: does it stand? **It is final only after they have answered,**
    recognised as in §2, and not before its 30 days are over. If they say that they had called it off, or do it now, it is called off.
  - As long as they haven't answered, it goes on waiting, however long that takes. They stay held back, as they were, on no page. Somebody who handles
    requests is reminded to talk to them.
  - Where the office or a period began it, somebody who may delete looks at it again and decides anew.
- **A legal hold may be missing too,** in the same cases. Until that is settled, nothing at all becomes final: no erasure, no key, no module's
  information, no period, no name in the history. Each person who may place holds is asked what they placed after the last sign. Then, for each thing
  that would end, one of them looks at it and decides anew that none is needed (0177 §5). For the names in the history, which nobody may choose, that
  is the register of holds as a whole.

**When it is uncertain,** nobody can show what was taken back and since when. Then it doesn't count until it is verified or confirmed anew (0154 §11,
0155 §11 no. 3). The door opens with all of this closed, also for work that the church needs:

| | What may have come in | Until it is settled | How it comes back |
| --- | --- | --- | --- |
| **Who may open something about people,** or give that to others | A permission or role that was taken away, an Account made inactive | It rests for every Account, as after a changed sign-in (0162 §3c) | Each by name, once, from the list as the copy last had it, by whoever may give it (0154 §5, 0162 §3a) and was confirmed before. It begins with two keyholders. Nobody confirms themselves |
| **About whom** | Somebody asked to be held back entirely, or to be erased | **Everybody counts as held back, `all`** (§5), for every task | One person at a time, by their own answer to one question: "Did you ask us for anything after 3 March, 14:03?" |
| **What rests on somebody's yes:** the optional tasks (§3), consents, a guardian's agreements (0169), public pages and files that name people (0174) | It was withdrawn | Closed. Messages that waited, prepared copies and exports, and links from before are gone | One person at a time, by the rule for giving it |

- **It is narrowed first.** For each sort of withdrawal the time since which it is uncertain is worked out on its own (0177 §5). Only if that isn't
  possible is everybody asked.
- **An opening needs both:** somebody who was confirmed, and a person who has answered. The copy alone shows neither. Core holds this back by
  itself, and the modules aren't called for it.
- **Nothing that the restored database knows about signing in shows who somebody is.** A password that was replaced in the gap, a lost phone that was
  removed and a recovery code that was used up all work again there, and nobody can tell them from the others (0167 §11). So no password, passkey,
  app, recovery code or link counts for this, alone or together. **What counts are the two ways of §2 that need somebody who recognises them:** one
  confirmed member of staff and the code to a contact of 90 days, which can be done in a call, or two people. Then that person sets up their sign-in
  anew, and in the same step everything that was there before ends. Until then the old one opens only what has nothing to do with people (0162 §3c).
- **It begins with the keyholders.** Only a place shows who they are (0162 §10). Two of them confirm each administrator by name. From there it goes on.
- **The message only asks people to get in touch.** Whoever has a safe contact gets one from Core by itself, as in 0177 §5, once two keyholders have
  authorized the change of server, and no other until they have answered. Nobody answers for a group, and silence isn't an answer.
- **For a young person who serves** it is the guardian whom the office has confirmed (0169 §5), recognised in the same way. That they are the
  guardian may have ended in the gap too. So first somebody with the permission for it, once confirmed themselves, confirms again that this is the
  guardian, and the address. Everything else about children waits for the safeguarding design, as in §2.
- **A "no" settles the gap and nothing else.** An erasure that waits, a restriction, a hold or an ended agreement that the history shows stays as it
  is, and ends only in its own way (§5). With a "yes" the request is made anew, and they stay held back.
- **For an erasure that waits** the message above says that too, and the rule above holds.
- **Besides that message the exceptions of §5 hold, and no others.** How far it is stands on the recovery page of 0177 §5, in numbers. It has a name
  only where somebody has to talk to that person, and nothing else about them. What stays under a ground is opened for that ground.
- **As soon as something shows it after all,** a place that couldn't be read before, all that it settles is back
  as it was, with what was taken back.

**When nothing can show it,** because every place is lost or the backup is older than what the history still holds, **people's information stays
closed** *(approved by the maintainer, 2026-12-30)*, until such a place can be read or a newer backup is restored. Then the order above runs first.

- **Nobody can accept the risk for the others.** There is no confirmation, no permission, no setting and no command for it, for an administrator or
  anybody else. Without such a place nobody counts as a keyholder either (0162 §10).
- **All else goes on:** signs, screens, media, the calendar, the public page without names, one's own Account. So does what opens nothing: asking for
  an erasure or a restriction, and holding back whoever asked. What is final waits.

**Also:**

- **A planned stop has no gap.** A move, an update and going back begin with an entry in every place, after which nothing more comes in.
- **The same for every other way that brings back older rows:** going back after an update, an earlier moment (0167 §11), and putting things together
  from two histories.
- **Two installations** of one church, while both exist, both erase (0162 §6a). A file from the old one names references, and what is erased under one
  isn't taken in again.
- **What it can't prevent:** somebody brings in last year's list, or types the name in again (§10).

### 10. When an old list is brought in

**Ekklesia keeps nothing by which it could recognise an erased person** *(approved by the maintainer, 2026-12-30)*: no name, no address, no number,
and no hash of one either. A hash of an address is as good as the address to whoever has the list it came from. So it can't say "this one was erased".
What it can do is not let a list act by itself. That is a condition for People's import, and for every other way in which many people come in at once:

- **A list is looked at first and in use later.** What was read in waits in a closed area of People. No other module, page, search or message sees it.
  Whoever may bring people in releases it, or drops it. After 30 days without a decision it is deleted. The file isn't kept.
- **It asks where the list comes from and of when it is.** If the file has a date, it shows that one and asks whether it is right. What was answered
  is in the entry, and each new person's record says "from a list of 3 March, brought in on 12 May".
- **The page says the same to everybody, every time:** "Since this list was made, somebody may have asked your church to delete them. Ekklesia can't
  tell you who, or whether anybody did. If you know of somebody, take them out." **It never shows a number or a hint,** because a list with two new
  names and "two erasures since then" would say it.
- **People who aren't in Ekklesia yet are shown by themselves,** apart from those who are and only change. If the list is older than 90 days, or
  nobody knows of when it is, each of them is ticked one by one. There is no "take all".
- **A list brings no yes and no right** *(approved)***.** Consents, public visibility, subscriptions, roles, permissions, the right to give them and
  guardians' agreements are never read from one, whatever its columns are called. The page says which columns it left out. Everybody new begins with
  everything optional closed. Nobody gets a message because of it.
- **For somebody who is there already** it never changes what they took back. **Somebody who is held back,** for example because their erasure waits,
  is shown like anybody who isn't there. If they are released, nothing is entered and nothing changed, and whoever handles requests is told.
- **A list that comes again and again,** as during a move from an older program, goes through the same steps each time. Whoever was left out is left
  out of that list only, and Ekklesia doesn't remember it. So when somebody is erased, the request names the older program as a place where they have
  to be deleted too (§1).
- **Whoever comes back is welcome.** They are entered like anybody new, by hand, by a form or by a list. They get a new reference, and nothing
  connects them with what was.

**The limit:** somebody can still release an old list without looking. Then an erased person is in the church's directory again, with nothing optional
open. They can see it in their history, if they have an Account, and ask again.

### 11. Nothing new beside what there is

| Needed | It is |
| --- | --- |
| Steps and evidence | The audit (0080, 0155). No log of its own |
| The closed file | The export service (0081 §10, task 55) |
| Destroying keys, holds, periods | 0081, 0083, tasks 47 and 51 |
| Finding a person's records | 0156's map |
| Repeating after a restore | 0167 §11's step, 0155 §11's copy, 0177's lines in it |
| **New in Core** | The request, the state that holds somebody back, five actions in the audit ("asked", "called off", "erased", "restricted", "withdrawn"), the closed area for lists (People's, §10), and one narrow right: a function that takes the id out of a directory's row. Today nobody may change one |
| Many deletions at once | 0162 §3b's count, at the moment an erasure becomes final |

### 12. The history: entries stay, names end

*Decided by the maintainer on 2026-12-30: at 21:37 UTC that entries stay for good and the names in them end, on three conditions; at 22:42 UTC that
this model is approved, with one more question: whether a name with a short period can be kept from showing through a longer one; at 23:51 UTC that
what stays is right: "the meaningful event, its month, category, outcome, and cryptographic verification", and that it is to be tested further whether
names can be worked out by combining what is kept.* Accepted decisions let the whole entry end by a schedule (0155 §10, 0080 §8). No person could have
removed one, but a schedule would have.

**Of each entry something stays and something ends:**

| | What is in it | How long |
| --- | --- | --- |
| **What happened** | One line in the list of its month: what was done, whether it was `personal` or `sensitive`, how it ended, whether it was about one person, up to ten or more, and which period the entry had. For everything that isn't about people's information also the module and what it was done to | For good |
| **The entry itself** | All of that, and: who acted, in which role, from which session and network, whom it was about, every free text, the exact time, its number among the others, the number that all entries of one request share, and a random value of its own | Until its period ends, then all of it at once |

**The three conditions, and how each is met:**

1. **By itself, under one fixed rule of the platform. Nobody can choose an entry.**
   - The periods are the platform's and are the same for every church: those of 0155 §10 and 0162, and for the rest of the audit the ones that 0080 §8
     names as its defaults. **None is changed here.** What goes is a church's way to set them (0080 §8). A period belongs to the entry from the day it
     was written, and no later change reaches back.
   - **Where no period is decided yet, the names stay:** for safeguarding information (0155 §10) and for the audit's `protected` class (0080 §8). They
     end only once the maintainer has decided one, and until then a church is told that these don't end.
   - Names end by groups: everything of one month under one rule, for everybody (0155 §10; a day where the period is under a year). One function of
     Core's does it, on its schedule. It takes no entry, no person, no module and no date, and there is no button, command or permission for it.
   - A period is over by the confirmed time of 0155 §11 and never by the server's clock alone. Whoever sets that clock ten years ahead ends no name.
   - **The one thing that takes a name away earlier is that person's own erasure** (§5). It ends the way from the entries about them to them. It touches
     no entry, and what they did themselves as staff keeps their name until its period ends.
2. **A legal hold stops it.** What it covers stays whole until the hold is released, and then ends with the next run. Nothing ends before the register
   of holds is there (task 47), nor after a restore in which a hold can be missing, until somebody has decided anew (§9).
3. **The event can still be verified afterwards, and so can that its names ended by the rule.**
   - **While the names are there,** the chain covers the whole entry, as today.
   - **When its month closes,** the list of what happened is made from the entries, sealed into the chain, signed, and copied off the server. At that
     time nobody can know yet what somebody may want to hide one day.
   - **When its period ends,** Core first checks that every entry of the group is there. Then a second statement says how many ended, how many a hold
     kept, whether any was missing, and by which confirmed time. **Without that statement a missing entry is a finding, on every later day too.** It
     doesn't become right because its period is over by now.
   - **After that** the list still fits its sum, the counts fit, and the link of each entry stays in its place in the chain. Nobody can show any more
     who it was, not the church, not an authority, and not the one who did it.

**A short period doesn't show through a long one.** The maintainer asked for this, and it needed two things:

- **An entry has one period.** Whoever opens a household and a pastoral note in one go makes two entries, one that ends after 3 years and one after 10.
  Neither has whom the other is about. So no name waits for the longer period of somebody else's. **Reading them doesn't give the note away either.**
  Whoever may not read about `sensitive` information sees every entry of such a page redacted, without the permission and the class it was opened by,
  and one for each opening, whether there was a note or not. Otherwise the entry about the household, in full beside a redacted one, would say who
  has a note (0080 §9).
- **What stays says little enough.** The entry that still has its names was made by the same person, at the same second, for the same task and often
  about the same number of people. Whatever of these stays in the line leads from one to the other. In [an invented church](#what-was-tried) the name
  was then guessed rightly for 100 of 100 entries with the exact time, for 88 with only the month, the task and the number, and for 46 with what is
  decided here. Always naming whoever did the most in that month gives 40. **So what stays of an event says the month and no longer the minute, and
  not which task it was.**
- **And nothing in it says which module it was,** neither its name nor the exact kind of information, because each kind belongs to one module (0156
  §1). Several things that are kept can give a name away together, though none does alone. The entries about permissions stay for seven years. They
  say who could open something in pastoral care that month, and often that is two people. With the module in the line the name was guessed rightly for
  52 of 100 entries, and in 1 to 4 of 100 only one person was possible at all. With the kinds in its place it was 52 again. Without either it was 26,
  which is no better than without any of the other entries. So what stays says how sensitive it was: `personal` or `sensitive`.

**The exact form** is in [a document of its own](../privacy/history-form.md): what stays in a line, the lists, the statements, the keys, and what the
verifier says. It belongs to this decision, because it can't be changed for months that are closed.

**Gone means gone from the disk and from the copies too.** The entries stand in one part of a table for each period. Core deletes what is due, and at
night it writes that one part anew, as it does with the tables of keys (0167 §10). Until then the names count as *pending*, like an erasure (§8).
PostgreSQL keeps samples of values for its planner, and these outlast even that, so none are taken of these columns. **Off the server** each group is
under a key of its own, and that key is destroyed. What a hold covers is written there anew under another key first, because a copy can't be altered
and one key can't both go and stay. The change log and the backups have the names for as long as those are kept (§8).

**Core's own rows say who did it too.** Who created a role, gave a permission or approved a device stands beside it, with the same moment as the entry
and without any period. Through that an entry without names would still lead to somebody. So:

- **The same run empties such a column** once the entry that says the same has ended. A hold on the entry keeps both.
- **A row about something that is over,** a permission taken back or a display removed, goes then. It was kept as history (0065, 0076, 0087), and the
  history has it for good.
- **What still counts keeps whom it is for.** That is no history. And whoever gave somebody a right to give stays known for as long as that right
  lasts, because Core compares with it (0162 §3a).
- **Core's own list** (48a-2) has every column of its tables that names an Account, with when it ends. A test fails for one that isn't on it.

**What this changes, and what it leaves:**

- **0155 §10 stays** in how entries end: whole, by month and rule, with two statements, and links that lose the id, the class and the times. New is that
  the first statement also seals the list of what happened, and that this list never ends.
- **The entries that the audit has written since its first release** end the same way. Nothing has to be taken out of them, and nobody has to convert
  them.
- **0162 §3** lets an entry that names several kinds stay for the longest of their periods. With this decision it is written as one for each.
- **Each action says which of its fields lead to somebody.** The id of a role doesn't, the id of what one person was given does. A test fails for an
  action that doesn't say it.
- **An event without names is on nobody's page.** Whoever may read the audit can still see it.
- **It isn't called anonymous.** "In March something sensitive was opened, about one person" can still tell somebody something, if they remember who
  was in the office then. If a month had only one such entry, the gap it leaves among the others that are still there says when. That something was
  recorded around some time is what 0155 §10 already lets stay. And where only one or two people work with information at all, whatever was done was
  done by one of them.
- **It is tested again with each new thing that is kept** for longer than what it could give away: the test makes invented churches of different
  sizes, takes everything that is kept, and guesses. If a guess gets better by it, that thing changes before it is released. No line that is sealed
  can be made to say less later.
- **It grows for good,** by the links and the lists: an estimated 50 MB a year for a church with a thousand entries a day. Failed sign-ins are bounded
  as they are today (0080 §5).

## For the maintainer

### Decided

On 2026-12-30, at 20:54 UTC about the first version, and at 21:37 UTC about the history. What was asked for with it is in the text now.

| | Decided | Where |
| --- | --- | --- |
| **1. What must stay** | Four grounds, in principle. No others, each opened only for its purpose, safeguarding never for ever by itself | §5 |
| **2. 30 days before it is final** | Yes, and gone from use at once. Nobody else can call off what a person asked for. Coming back reopens nothing that was taken back | §5 |
| **3. 30 days to answer** | Yes, as a standard of the product, with reminders, escalation and word to the person | §1 |
| **4. Handling requests** | It opens nothing and needs no keyholder. Two people only where nothing else can be trusted | §2, §4 |
| **5. A removed module** | Its information is kept unless two keyholders agree to delete it, and is part of every request. What it left in the database must not mislead Core | §7 |
| **6. A request is kept three years** | Yes, apart from exports, evidence and history | §1 |
| **The history** (21:37 UTC) | Entries stay for good, names end. By itself under a fixed rule of the platform, never for one entry; a legal hold stops it; the event stays verifiable | §12 |
| **7. Without trustworthy evidence** | People's information stays closed, and nobody can override it. All else goes on | §9 |
| **8. No list of erased people** | Yes, no hashes either. Lists are looked at before they act | §10 |
| **9. After losing a server** | Not like the first version. Redesigned: nothing is carried out before a storage outside has it, so after an ordinary failure nobody has to confirm what they had. After a dead disk whatever was confirmed opens, and Ekklesia says what can be missing (31 December, 03:04 UTC). After a fire nothing about a person opens before they have answered | 0177, §9 |
| **One member of staff and a code** (22:42 UTC) | Yes, to a contact of at least 90 days. Two people where a contact is missing, shared or no longer safe | §2 |
| **60 days as the longest extension** (22:42 UTC) | Yes, once. The person is told the reason and the new date before the first one is over | §1 |
| **The rules for lists** (22:42 UTC) | Yes. An import never brings back a consent, a public name, a subscription or any authority | §10 |
| **How names end** (22:42 UTC) | The model is approved. Names with different periods are kept apart, and that they ended by the rule can be shown | §12 |
| **What stays of an event** (23:51 UTC) | What happened, its month, its kind and how it ended, for good, and that it can be verified. The exact time, the task and whatever else leads to somebody may end with the names | §12 |
| **The revised direction** (23:51 UTC) | Approved, "subject to these final refinements" | here and 0177 |

### What came after these answers

Both are accepted with the approval of the pull request that adds this decision:

- **The line of an event has neither the module nor the exact kind of information any more** when it is about people's information (§12). It had both
  in the version of 22:42 UTC. The further tests that were asked for at 23:51 UTC showed that each of them gives a name away together with the entries
  about permissions. The month, what was done, `personal` or `sensitive`, how it ended, and the proof stay.
- **What else follows from the decision on the history** (§12): a church can't set any period any more, also not a longer one. Where no period is
  decided, names stay. Who created or gave something ends in Core's own rows at the same time.


## Order

| Slice | What | Needs |
| --- | --- | --- |
| 48a-1 | The five additions to the manifest (§3) and their checks, and that `legal` and `safeguarding` state a period (§5) | 53a. Together with it, if no release has that version yet |
| 48a-2 | The state that holds somebody back, at every way out, the functions, `copy` and `erase` by the map, Core's own list, and the test kit | 53b to 53d |
| 48a-3 | Requests, recognising, looking over, and the closed file, handled by staff | 47, 48, 55 |
| 48a-4 | Erasing in every module, 30 days, what stays, the history code | 47, 51 |
| 48a-5 | Removing with the question, switching off what a module left in the database, and answering for one that is gone | 0162, 0153 |
| 48a-6 | Writing tables anew at night, and *erased* | 0167 |
| 48a-7 | Repeating after a restore | Stage 2.5b with the history's copy, and 0177 |
| 43a | One period for each entry, who may read it in full, and what each action's line keeps (§12). Nothing ends yet | Before 53c, which then writes its entries like that |
| 43 | The months' lists and statements, the function that ends names, the keys in the places, and what verifies them | 43a, 47, 53c |
| 48a-8 | *Your account → Privacy*: asking there | 44, 45, Accounts linked to people |

**All but the last come before the first real person's information** (0154 §16). Each is a pull request or more. The rules for lists (§10) are
People's to build, with its import. Nothing begins before this is accepted.

## What has to be shown

Through the API, PostgreSQL with its roles, and real module packages. People are invented.

- **Two modules and a guest.** A copy holds every value that was put in, by the map and by the modules' own functions alike. Erased, no table, file or
  index has the id.
- A module leaves one row and doesn't name it: nothing is erased, and the request says which module. One that names an `operational` ground is refused.
- **Held back by Core:** a module's `restrict` fails, hangs, or does nothing. The request is saved, and from then on nothing about the person comes
  out: not on a page, in a list, a search, a long answer that has begun, another module's result, a message that waited, a prepared export, a public
  page or a cached copy of one. The same while the module is off, being updated, and just installed. No number of hits counts them, and an update that
  converts every row finishes.
- **Others in the same record:** a field about two people, a text that nobody marked, a field that the module left out, and the same for a removed
  module: none of it goes into a copy before somebody has looked, and the copy can't be handed over until then.
- The preview and what happens later agree, also when a hold was placed in between: then it says so.
- **Handling opens nothing.** Whoever handles a request finds no value, number or time that differs between two people of whom one has a pastoral note.
- **A false Anna.** Staff change her email address, set her a new password, and ask in her name. The old address is told, and neither the new address
  nor the new password is enough. One person alone gets no copy and starts no erasure, whatever they enter.
- **The code:** to a contact that is 89 days old, one that two people have, one that whoever recognises her entered, one she reported as unsafe, and
  by whoever may change the email settings or reads the church's mailbox: refused each time, and the page asks for a second person. With a contact
  that counts, one member of staff is enough.
- **Anna asked, and an administrator wants her back:** no page, call, import, merge or removed module brings her back, and nobody can stop the request
  from inside. Her own word does, after she was recognised. Afterwards the consent she had withdrawn is withdrawn, her name isn't public, and she has
  no role. The same after the office had deleted her by mistake: what she had taken back stays so, the rest is as before.
- **Day 25, 30 and the new date** pass by a confirmed time. Without a reason that the person was told, a request is overdue on day 30. A second new
  date is refused.
- **A ground of one's own:** a manifest with a fifth ground, one with `safeguarding` and no days, and one with a `legal` period that the church hasn't
  confirmed. The first two aren't installed, and under the third nothing is kept. A kept record is asked for by its ordinary page, a list, a search,
  an export and its own task: only the last gets it.
- The one call that opens without a permission gives nothing outside such a job, for another person, or to the module.
- A module is removed, its information kept: Core answers, erases and ends what is due, with no code of the module on the server. A hold stops that.
  Then the same with the hostile module of §7: each of its five things is switched off, noted, and named in Settings. With one that Core doesn't know,
  it refuses to work there. Installed again, the module has all of them back.
- **Restore a backup from before,** by both ways of 0167 and with the server gone: an erased person, one who was merged after the backup, a guest
  linked after it, a member of a sealed record class, a restriction, a withdrawn consent, an agreement that ended. All of it is done again before the
  first sign-in. Then without the history's copy: nothing protected opens, and the page says since when.
- The same for somebody whose reference is younger than the backup, and for one whom a module had never reported.
- Taking over the newest directories first makes that test fail. It is there so that nobody changes the order.
- The bytes of an erased person's id are in no file of the database after the night, the statistics included, and in no copy once *erased* is said.
  With an old transaction open it stays *pending*.
- A place off the server can't be reached on the day an erasure becomes final: nothing is erased, and the person stays gone from every page. It goes
  on by itself once the place is back.
- Something is deleted from Core's own tables, by a cascade and by a trigger too: each of these tables is written anew, and the bytes are searched for
  in every file, index and statistic, and in every kind of copy of 0167. One proof is taken away: the erasure stays *pending* and names it.
- The server dies while a table is written anew: every erasure stays *pending*, and Doctor says why. A table larger than what is kept for the copy is
  written anew, and the server dies before the new starting point is whole: the page shows the true gap, and no moment inside it can be chosen for a
  restore.
- **The Saturday of 0177,** with requests and erasures that wait.
- **Uncertain** (0177's third level)**:** one person asks to be held back entirely, one to be erased, and one withdraws a yes. A planner loses their
  role, a member of staff a permission, and an Account is made inactive. No entry of these reaches a place, and the server is lost. After the restore:
  - nobody is in the directory, no message that waited leaves, no prepared file can be fetched, no public page names anybody, and no agreement counts;
  - **the work that has to be done on Sunday:** the planner who lost their role opens nothing, and neither do the other two or anybody else who wasn't
    confirmed, a job included. An administrator can't confirm themselves, and somebody whose right to give only the backup shows can't confirm
    anybody;
  - a second planner is confirmed. Everyone who hasn't answered is missing for them from every page, list, search, number, export and job, the one who
    asked to be held back among them. One person answers, and only they are back. Their optional things wait for their own yes;
  - then the place that was out of reach is read: everybody else is back, and the six things that were taken back stay so.
- **An erasure that was called off in the last minute,** while no place answered, and the server and everything in it is lost: the person is asked,
  and a year goes by without an answer. It isn't final. The same with its 30 days over on the day of the restore, with an address that refuses, and
  with none. One answers "it stands", recognised: it is final once its 30 days are over. Another says that they had called it off: it is called off.
  **A hold was placed in the same minute:** nothing at all becomes final until everybody who may place one was asked, and each thing that would end
  was decided anew.
- **Who may give that answer:** with the link, a code from the mailbox, the password, a passkey, an app, a recovery code, or all of them together;
  with one person who confirms and no code; with two of whom one is from the same household; as a guardian whom nobody has confirmed again: no answer
  is saved, and nothing opens. With two who confirm, with one who confirms and the code to a contact that counts, and as a guardian who was confirmed
  again: it is saved, and that one person is back.
- **A sign-in that ended in the gap:** one person replaces a stolen password, one removes a lost phone, one uses up a recovery code, and one changes
  nothing. After the restore each of the old ones is tried, the unchanged one too: none opens anything about people, gives a permission or confirms
  anybody. After they were recognised and set up a new sign-in, none of the old ones works at all. The same for an administrator, with two
  keyholders. A keyholder's key that was put on hold and is in every place doesn't count.
- **"No" brings nothing back that the history shows:** of three people with an erasure that waits, a full restriction and an ended agreement each
  answers "no". All three stay as they were. The first calls the erasure off in its own way, and is back. Another one says that it stands, and it is
  final on its day. A fourth one has no address, and a fifth one's message is refused: both go on waiting until somebody has talked to them. Somebody
  answers "yes": there is a request, and they stay held back.
- While no place can be reached, no page says that a request would survive the loss of the server.
- **A disk from the drawer:** a backup from before the oldest month that the history still holds, and one where a single month is missing. Nothing
  about people opens, and the page says why.
- Thirty days pass by a confirmed time and not by the server's clock alone. Bringing back works until the last minute and not after it.
- **An old list** with Anna, who was erased, Ben, whose erasure waits, and somebody new: the page shows all three alike, with the same sentence as for
  any other list. It gives no number. Nothing is in use before each was ticked. Ben isn't entered. A column "newsletter: yes" and one "role: planner"
  are left out. Anna, ticked by mistake, has nothing optional open.
- **Reading the history gives no note away:** Anna has a pastoral note, Bob hasn't, and both are opened from the same page, once in one go and once by
  asking twice. Whoever reads the audit without the permission for `sensitive`: in one go, they find no difference between the two in a page, a filter, a
  count or an export, the permission and the class included. Asked twice, neither is named, and no entry is shown in full. With a page that may open
  something under `safeguarding` they see neither.
- **Names end:** the day after a period, by a confirmed time, every entry of that month and rule is gone, and the month's list has a line for each. The
  chain, the checkpoints, the lists and both statements verify. No call, command, setting or permission ends one entry, one person's or one month early,
  for an administrator or for two keyholders.
- **Some of a group are under a hold:** they stay whole, in the database and in every place, and in no place can anybody read the others, with any key
  that is left. One of two holds is released, then the other. The server is killed after each step, and goes on or is restored from an older backup:
  the end is the same, and nothing that had ended can be read.
- **Early, and hidden:** one entry is taken out before its time, one under a hold, one of ten years among those of three that ended. Each is found on
  the same day, **and still after its whole group has ended.** A whole month is ended early with a statement of its own; a line of a list is altered
  or taken out: found.
- **A neighbour:** one request makes an entry for 3 years and one for 10. After 3 years nothing in the lists, the links, the places or the longer
  entry says that the two belong together, when the first was made, or for which task. An answer that was lost names nobody, and is gone with its
  opening.
- The server's clock is set ten years ahead: no name ends. The names that ended are searched for in every file of the database, its statistics
  included: none is there, and what a hold covers still is. Meanwhile somebody opens something, and it is recorded. Whoever created a role eight years
  ago is nowhere in Core's own tables. An entry in the form of today's releases ends in the same way.
- Somebody without the code asks after their erasure. The answer is that nothing can be found, and it is the same for somebody who was never there.

## Privacy

PRINCIPLES §17B's five questions. **Which information:** new is only the request: that somebody asked, what for, and how they were recognised, with
their contact. **Why:** to answer them, and to be able to show that it was done. **Who can open it:** whoever handles requests, and the person. Not
what is in the answer. **Where the entry is made:** in Core, at every step. **When it ends:** three years after it was done.

## Consequences

- Every module with information about people has to write three functions before it can start. The template and the test kit have an example, and the
  map does the counting.
- One person in the office can answer the requests of people without an Account, if these have an address that has been theirs for 90 days, and if
  that person doesn't look after the church's mail as well. Otherwise it takes a second one. That is a talk, and no work at the computer but one yes.
- Somebody whose only contact is shared, new or unsafe has to come to the church, or be recognised by two people. That is meant.
- Until 48a is released, no church can answer a request with Ekklesia. That is why it comes before real information.
- **After an ordinary failure a church restores its backup and goes on,** and nobody has to confirm what they had (0177). After a fire that
  took a storage too, work with people comes back person by person, as each one answers, mostly from home.
- **Nobody can take what they did out of the history, however long ago it was.** After its period nobody can find out any more who it was either, an
  authority included.
- **Bringing in a list takes longer:** somebody has to look at it, and with an old one at each new name.
- Removing a module changes its tables, and installing it again changes them back. That is one more thing that has to be tested with every first-party
  module.
- An erased person can't be told from one who never was. The church can't look up later whom it erased, only when and how many.
- For 30 days, and in the backups for some weeks longer, information about somebody who asked to be erased still exists. The page says so from the
  first day on.

## Alternatives

- **A list of what has to be repeated, with ids, beside the key backup.** This was the outline. It works too, but it would be a list of exactly those
  people who wanted to be on none, and would need a store, a period and a protection of its own. The history has what is needed.
- **Core does everything by the map, without functions in the modules.** Simpler for authors. But a team's id says nothing to a person, a past roster
  would lose its rows, and 0081 §8 leaves to a module what its records mean. The map stays the check, and the way when there is no module.
- **An operator's command with the tables' owner role,** for a removed module. This was the outline too. It needs somebody at a terminal for each
  request. The module's own login can do the same and reaches less.
- **Whoever handles the request sees everything.** Simpler, and in many programs so. It would make handling requests the widest permission in Ekklesia.
- **A hash of each erased person's address, to stop an old list.** It would recognise them. But whoever has the list can compute the same hashes and
  learn who asked to be forgotten, and so could anybody with a copy of the database. It is a register under another name.
- **Carrying a removed module's rows into plain tables of Core's own.** Nothing hostile would come along. But it copies everything about everybody
  once more, installing the module again would need the way back, and reading the old tables would need the same care first.
- **No 30 days when somebody asks for themselves.** Faster by what the backups take anyway, and it can't be undone when it wasn't them.
- **Making a removed module's information unreadable at once, and calling that kept.** Then nobody could answer for it.

## What was tried

PostgreSQL 18.4, the image Ekklesia ships, 2026-12-30. A table as a module would have it, with 150,000 rows and an index, owned by a role that can't
sign in. A login with the module's rights. One person's id in 4,000 of the rows. Then every file of the database was searched for the id's bytes.

| | The id is still in |
| --- | --- |
| After `DELETE`, committed | The table, its index, and `pg_statistic` |
| After `VACUUM (FULL, ANALYZE)` by the module's login with `MAINTAIN` on that table | `pg_statistic`, though `pg_stats` no longer shows it |
| After `VACUUM FULL pg_statistic` by the database's owner, who is no superuser | Nothing |
| The same with an older transaction open | The table and its index. PostgreSQL reports one row that it couldn't remove |

- `pg_stat_xact_all_tables` names every table that a transaction deleted from or changed, also one that only a cascade or a trigger reached. It can
  name one too many, because it also counts what a savepoint took back. It needs PostgreSQL's `track_counts`, which is on unless somebody
  changes it. With it off, erasures stay *pending*.
- Without `MAINTAIN`, the login is refused with a warning and nothing happens. With it, it can't write another table or `pg_statistic` anew.
- Writing the table anew took 0.24 s for 150,000 rows and 1.0 s for a million (141 MB with indexes), on a test machine.
- **A removed module's tables** (§7), on the same image, with an invented hostile module: a trigger, a rule, a row policy, a check, an index, a
  function and a comparison of its own. As it was, Core's login erased and counted "none left" while one person was still in a table, two deletions
  did nothing without an error, and a third left a copy elsewhere. Switched off by the tables' owner in one transaction, which took less than
  two milliseconds, the same work left nothing, foreign keys that cascade still worked, and the module's login couldn't turn anything on again or make a
  function.
- **Events that stay and names that end** (§12), as a small program with an invented church: 720 entries over five years, 134 of them due, 9 of these
  under one or two holds, copies in two places that can't be altered, and links computed as Core does. 125 ended, in the database and in both places,
  and every event still verified. With one hold released 6 more ended, and with the other the last 3. The server was killed after each of 90 steps,
  and then went on or was restored from the backup before: the same end each time. Nine ways of cheating were each found: an entry taken out early,
  the same looked at only after its group had ended, a ten-year entry hidden among three-year ones, one under a hold, names exchanged, a line altered,
  a line taken out, a month ended early with a statement, and a statement altered. With one key for a whole group it can't be done: either the held
  ones are lost or the others stay readable.
- **Whether a neighbour gives a name away** (§12), by the thread that builds the entries, in 30 invented churches over three years, with six people in
  the office and twelve tasks. For entries that were made in the same second as one with a longer period, and what is left of them, how often is the
  name guessed rightly?

  | What stays of the entry | Guessed rightly |
  | --- | --- |
  | The exact time | 100 of 100 |
  | The month, the task and the number of people | 88 |
  | The month and the task | 78 |
  | The month and the number of people | 60 |
  | **The month, and one person, up to ten, or more** | **46** |
  | Only the month: whoever did the most in it | 40 |

  The figures belong to these churches. Their order doesn't.
- **Whether several things that stay give a name away together** (§12), in 12 invented churches over three years with six people in the office. The
  guess had the lines, every entry about `sensitive` information of the same months with its names, every entry about permissions, and what each
  person mostly does. Always naming whoever did the most gives 30.

  | What stays of an entry about people's information | Guessed rightly | Only one person possible |
  | --- | --- | --- |
  | With the module's name | 52 of 100 | 1. Where one person alone has pastoral care: 4 |
  | With the exact kinds in its place | 52 | 1 |
  | With the module's name only where three or more could do it | 44 | 0 |
  | **With neither** | **26** | 0 |

  With twelve people in the office it was 50 and 20.
- **Whether names are really gone from the disk** (§12), on the same image, by the thread that builds the entries. Set to nothing in the entry's row,
  or deleted from a common table: the names were still in the files, after `VACUUM` too. In a part of its own for each period, with 3.65 million
  entries of ten years: one month ended in 0.7 s, writing the part anew took 2.2 s, and then they were in no file. Entries with another period were
  recorded meanwhile, and one with the same waited 1.7 s. The planner's samples still had names, until they were switched off for these columns. That
  was a table of names only. With whole entries it is measured again before anything ends.
- **Not tried yet:** the closed file's format on Windows, macOS, iOS and Android without installing anything. The first part of 48a-3 does that before
  it chooses.
