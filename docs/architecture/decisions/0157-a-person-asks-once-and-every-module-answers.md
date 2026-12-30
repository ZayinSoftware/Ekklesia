# 0157: A person asks once, and every module answers

- Status: Proposed. [Nine choices](#for-the-maintainer) in it are the maintainer's. Nothing is built.
- Date: 2026-12-30.
- Carries out [0154](0154-privacy-is-a-property-of-the-platform.md) §8 and §11, and what
  [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) and [0156](0156-modules-say-what-they-know-about-people.md) leave to it.
- **Amends,** each once the part it belongs to is built:

  | Decision | What changes |
  | --- | --- |
  | [0143](0143-modules-are-installed-from-the-dashboard.md) §8 | "Deleting a module's data isn't part of this" ends. Removing a module that knows people asks: keep it, or delete it (§7) |
  | [0153](0153-a-database-user-for-each-module.md) §1, §6 | A removed module's login stays open, for Core's own work only, as long as something about people is left (§7). A module's login may write the tables of its map anew (§8) |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §8 | Whoever erases a person, Core asks every module. People doesn't tell the others by events of its own. For a whole person the time to think again is always 30 days (§5) |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §9 | What was stored readable is erased again after a restore too (§9), and counts as *erased* only on the same proof as a key (§8) |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §10 | For a person's own copy, that person has the passphrase, and not whoever hands it over (§4) |
  | [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §4 | An Account can be whom an entry is about (§3). The way to a person goes when the last record about them has gone, not before (§5) |
  | [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §11, *After a restore* | No. 2: erasures are repeated **first**, and then the newest directories are taken over (§9) |
  | [0156](0156-modules-say-what-they-know-about-people.md) §2, §3 | A fourth kind of subject, columns that only name an Account, from when a period counts, which tasks are optional, and which fields are never about somebody else too (§3) |

- The API's login gets `MAINTAIN` on every one of Core's tables that can be about a person, and not only on the two of
  [0167](https://github.com/ZayinSoftware/Ekklesia/pull/435) §10 (§8).
- Rests on [0162](https://github.com/ZayinSoftware/Ekklesia/pull/448) for what two keyholders agree to, and on 0167 for the
  copies of the database. Neither is accepted yet.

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
- **One way to erase a person,** whoever starts it: the person, the office, or the period of their record in People.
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
- **Due after 30 days.** Core reminds after 20, and shows it as overdue after 30 until it is done. If it takes longer, the reason is noted and the
  person is told. A church can't change the number.
- **A request is itself something about a person.** It is stored sealed, as `personal`. It never holds what was found: only how many records of
  which kind, and only for those who may know that (§4).
- **Each step is an entry** (0155): opened, recognised and how, each answer, looked over, handed over, done. They are in the person's own history.
- **It ends three years after it was done,** as entries about `personal` information do. After an erasure its name goes with the
  person, and what stays is a reference: "erased on 5 March, on their own request".
- **Places Ekklesia can't look into** are on every request as lines that a person ticks off: where a module says that people can appear in
  what others write (0156 §7), each outside service that got something about them, files that belong to nobody (§6), and a list that the
  church keeps itself, such as the paper files or an old program.

### 2. Who asks, and how they are recognised

| Who | How |
| --- | --- |
| Somebody whose Account belongs to a person in People | In *Your account → Privacy*, after signing in again |
| Somebody without one, or a former member | At the church. A member of staff opens the request. Nobody has to make an Account for it |
| A guest who was never in People | The same. They show the registration or its message (0155 §4) |
| A guardian | For what they agreed to for a young person who serves ([0169](https://github.com/ZayinSoftware/Ekklesia/pull/452)). Everything else about children waits for the safeguarding design, and so does a young person's own request |
| Somebody with a power of attorney, or for a person who has died | The church decides, and notes why. Ekklesia has no rule for it |

- **Handling requests is a permission of its own,** `core.privacy.requests.manage`. It includes no other, and nobody gives it to themselves (0154 §5).
- **It has to be shown who asks, in one of the two ways of 0162 §3c:**
  1. **the person shows something that only they hold:** they sign in again. After somebody else changed their sign-in, or after a new password by
     mail without a second step, their own page rests, and with it every request on it. A passkey, an app or a recovery code from before brings it
     back. So does one person who handles requests and confirms them: whoever made the change is the other one, and can't be it;
  2. **two people confirm that it is them.** The one who opens the request, and a second one who has talked to them. A keyholder can be that where a
     church has nobody else. Neither of them learns by this what the church has. Otherwise one member of staff could sit down alone and be "Anna
     Example".
- **How they were recognised is chosen from a list:** I know them; they showed a document; they showed the registration's message. **No copy of a
  document is kept,** and a free note isn't asked for. The address a request came from proves nothing.
- **The person is told at once** at every contact they have, also at one that was replaced in the last 30 days: "Example Church has a request in your
  name. If you didn't make it, please tell the church", with the contact the church has confirmed. A word stops the request until somebody has looked.
  The message says neither which kind of request it is nor what the church has.
- **Others may read along at such a contact,** for example a husband or a wife. Somebody who was recognised can ask that nothing goes there. Both who
  confirmed them agree to that, because it is also what somebody would say who only pretends.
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
  person is left that the module didn't name, all of it is undone and the request says so.
- **What stays needs a ground that Core can check:** a legal hold, or a record class whose basis is `legal` or `safeguarding` with a period that
  hasn't ended (0081 §8). `operational` and `consent` are none. Core refuses them.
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

- In *Your account*, the person downloads it, after signing in again. Once, within 24 hours (0081 §10).
- Otherwise a member of staff hands over the closed file. **The passphrase never appears on their screen:** the person types one in at the church. If
  they aren't there, Core sends one to a contact that has been theirs for at least 30 days, and never by mail when whoever hands over the file is the
  one who last changed the mail server.
- **Printed only by somebody who may open every kind in it.** That is an ordinary printout with its own entry. Where nobody may, each prints their part.
- The entry says "A copy for you was made, asked for at the church, handed over by Daniel Example". If it wasn't you, that is where you see it.

### 5. Erasing somebody

**The same steps for everyone.** The person asks, the office deletes somebody (one click, 0162 §3b), or the period of their record in People ends.
Only who begins it differs. A single record whose period ends isn't this: the module ends it, as 0081 §8 has it.

| When | What happens |
| --- | --- |
| **At once** | Core holds back everything about the person (below). They are on no page, in no search, and get no messages. What will go and what will stay is on the person's own page, or in a closed file like the one of §4 |
| **For 30 days** | It can be brought back, by the person or by whoever may delete. Nothing else is possible with it |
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
- **Two sentences, and the second only when it is true.** "This holds now" comes with that. "It also holds if the server is lost" comes once the entry
  was read back from a place off the server (0155 §11). Core sends the entries of requests, restrictions and withdrawals there at once, not with the
  next minute's. If the place can't be reached, the page says that the second isn't so yet, and the person hears when it is.
- **Then the modules tidy up,** by `restrict`. Until one has confirmed it, its pages may fail where that person would have been. They can't show them.
  The request says which module hasn't, and it is tried again. For a module that is off nothing goes out anyway, and for a removed one only Core
  answers.
- **`optional`** works in the same way for the tasks that the manifest names as optional (§3).
- **Three things may still open something about somebody who is held back:** this request's own steps; Core's page of those who wait, for whoever may
  bring them back; and an update's own steps, which convert what is stored and show it to nobody (0155 §7). Otherwise one person who waits would keep
  a module closed for 30 days. What stays under a ground is opened only for that ground.
- **For a refusal of this kind the module gets a code of its own.** Whoever looks reads the same as for somebody who isn't there, and never "try again".
- **What Core can't hold back:** what has left already, such as a printed page or an email, and what a module gives out without saying whom it is
  about (0156 §9). The page says the first, and the review looks for the second.
- **A person's own request doesn't wait for a keyholder and isn't counted** (0162 §3b). It is a kind of its own from its first step on, with how the
  person was recognised. A deletion can't be turned into one. If the office has already deleted somebody who then asks, the 30 days count from the
  first of the two.
- **Why 30 days for an own request too:** somebody else may have asked in the person's name, and an erasure can't be taken back. To everybody but
  the few who can bring it back the person is gone at once.
- **While something is kept,** such as giving records for the tax office, the person's reference stays too, or the next opening of that record would
  have nobody to name. It goes with the last record. Kept records are seen only by whoever needs them for that ground.
- **Before it is final the person is offered their history,** with a code: 128 random bits, shown once, of which Core keeps only a hash beside the
  reference. With it the church can still answer them later, by a request like any other. Without it nobody can connect them any more.
- **The entry comes first.** That an erasure is final is saved while the directory still has the id, because afterwards Core would give the same
  person a new reference. Only when that entry is off the server too, in every place that is set up, and read back (0155 §11), does Core call the
  modules and destroy keys. It is the order of a protected change (0162 §10). While a place can't be reached this waits, until it is back or has been
  taken out, and the person stays gone from every page.
- **What was erased and what was kept** is a second entry, before the id goes. The kinds in it may be those of a module that is gone: Core reads them
  from the table of names (0156 §8).
- **Entries stay** (0155 §4), and so does what somebody did as staff until those entries end (0155 §5). The page says it.
- **Deleting an Account is something else.** It ends the login (task 48). The page says "This doesn't remove what your church knows about you", and
  offers the request. An erasure asks separately about the Account.

**What is about several people**

| | |
| --- | --- |
| A household, a relationship | The person's part goes. The household stays while anybody is in it |
| Merged records | Both are one person. What is kept for undoing the merge goes too |
| A note or a chat about several | What is one person's goes. If it can't be separated, somebody who may open it decides, with one of §4's grounds |
| A file about several (0156 §3) | Their row goes. Somebody decides about the file, because Ekklesia can't take anybody out of a picture |
| A plan that others rely on, such as a past roster | "Somebody" instead of the name |
| Under a legal hold | Nothing it covers goes. The person learns that something is kept for a legal reason, unless that is restricted |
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
| **What has to stay** | Everything keeps its period | Records under a hold or in a `legal` period stay, with the date. Core ends them when it comes |
| **Core remembers** | The module, its publisher and last version, its map, words, periods and holds, and who decided when | The same, until nothing is left |

**Core answers with the map, without the module's code.** It finds the person's rows and files, puts the values into a copy as plain fields under the
names of their kinds, erases them with their keys, and ends what is due by `periodFrom`. It can't explain what only the module understood, and it
can't correct anything: an objection is noted instead. The request says that the answer was made this way.

- **It works as the module's own database user.** Today that login is closed when a module is removed. It stays open instead, as it does for a module
  that is switched off (0153 §3), until nothing about people is left. None of the module's code runs. The API still has no right of its own to any
  module's table, and this login reaches only that module's. Nobody has to use a terminal.
- **The same for a module that is switched off,** and for one that Core doesn't start because it is harmful or too old. What a trigger in its tables
  does, it does as that user, and Core counts afterwards.
- **A period that never begins** would keep something for ever once the module is gone. Once a year Core asks whether it is still needed.
- **Tables are dropped** when nothing in them has to stay, by the step that applied the module's migrations, and the login is closed.
- **Later, by a decision of its own:** another module that takes such records over. Installing the same module again works as today.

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
- **Not the audit.** It is large, everything waits for it, and its entries hold no names. How a month's entries leave the disk is part of task 43.

A table can't be used while it is written anew. A million rows took one second, 150,000 a quarter of one (below). At night nobody notices.

### 9. After a restore

**No list of erased people is kept anywhere.** It would be one more place with their ids, beside the backups. What is needed is in the history already:

- Every erasure that waits, was called off or became final, every restriction and withdrawn consent, and every agreement that was ended, is an entry
  with **the person's reference,** what it concerned, and what was kept. A withdrawal says which consent. None holds an id.
- The history's copy off the server has them within a minute (0155 §11), and nobody on the server can delete them there.
- **The restored database is older, so its directory still leads from the reference to the id.** The directory's rows are under a key they share, so
  the list of destroyed keys doesn't close them.
- **Where the backup is older than the reference itself,** the copy of the directory helps that first had it. Those copies are kept for as long as any
  data backup (0155 §11), and a reference exists at least 30 days before an erasure is final: Core makes it with somebody's first record, or at the
  latest when the request is opened. So as long as a backup could bring somebody back, one of the two still knows whom.
- **Core looks for people without one.** Each night it compares the ids on the map with the directory, gives a reference to whoever has none, and
  names the module that didn't report them.
- **These entries end too,** after three or ten years (0155 §10), and so does what they prove. So a backup can be restored with people's information
  only if the history still holds every entry from that backup's moment on, for each class: Core compares it with the oldest month that is whole. **If
  it is older, nothing about people opens,** and the page says why. Ekklesia's own backups are weeks old and never get there. It is meant for a disk
  that lay in a drawer. No period is lengthened for it, and no list is kept.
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
  erasure that was waiting goes on waiting, and its 30 days don't begin again (after a gap: below).
- **A gap loses no erasure that was final.** Each one was in every place off the server before (§5), so a place that counts knows them all.
- **What else could have been taken back in a gap doesn't count until it is verified or confirmed anew** (0154 §11, 0155 §11 no. 3). When a server
  dies, nobody can show that nothing came in after the history's last sign of life. So the door opens with all of this closed, **also for work that
  the church needs:**

  | | What may have come in | Until it is settled | How it comes back |
  | --- | --- | --- | --- |
  | **Who may open something about people,** or give that to others | A permission or role that was taken away, an Account made inactive | It rests for every Account, as after a changed sign-in (0162 §3c) | Each by name, once, from the list as the copy last had it, by whoever may give it (0154 §5, 0162 §3a) and is shown to by a place that counts. Keyholders and administrators are, because the end of either counts only once it is in every place (0162 §2, §10). Nobody confirms themselves |
  | **About whom** | Somebody asked to be held back entirely, or to be erased | **Everybody counts as held back, `all`** (§5), for every task | One person at a time, by their own answer to one question: "Did you ask us for anything after 3 March, 14:03?" |
  | **What rests on somebody's yes:** the optional tasks (§3), consents, a guardian's agreements (0169), public pages and files that name people (0174) | It was withdrawn | Closed. Messages that waited, prepared copies and exports, and links from before are gone | One person at a time, by the rule for giving it |

  - **An opening needs both:** somebody who was confirmed, and a person who has answered. The copy alone shows neither. Core holds this back by
    itself, and the modules aren't called for it.
  - **Nothing that the restored database knows about signing in shows who somebody is.** A password that was replaced in the gap, a lost phone that
    was removed and a recovery code that was used up all work again there, and nobody can tell them from the others (0167 §11). So no password,
    passkey, app, code or link counts for this, alone or together. **Two people confirm who it is, as in §2, also for somebody with an Account.** Then
    that person sets up their sign-in anew, and in the same step everything that was there before ends. Until then the old one opens only what has
    nothing to do with people, as after a changed sign-in (0162 §3c).
  - **It begins with the keyholders.** Their keys are the only ones that a place shows to be current, because a key that is replaced or on hold counts
    once it is in every place (0162 §10). Two of them confirm an administrator, as 0162 §3c has it for a changed sign-in. From there it goes on.
  - **The message only asks people to get in touch.** Whoever may get one (0150) gets one from Core with the question and the contact that the church
    has confirmed, and no other until they have answered. Nobody answers for a group, and silence isn't an answer.
  - **For a young person who serves** it is the guardian whom the office has confirmed (0169 §5), recognised in the same way. That they are the
    guardian may have ended in the gap too. So first somebody with the permission for it, once confirmed themselves, confirms again that this is the
    guardian, and the address. Everything else about children waits for the safeguarding design, as in §2.
  - **A "no" settles the gap and nothing else.** An erasure that waits, a restriction, a hold or an ended agreement that the history shows stays as it
    is, and ends only in its own way (§5). With a "yes" the request is made anew, and they stay held back.
  - **An erasure that waits may have been called off in the gap.** So the message says that it waits, and it is final seven days after that at the
    earliest, also if the 30 days are over. **As long as nobody can show that they were told, it goes on waiting:** the message couldn't be sent, or
    there is no address. Then somebody who handles requests talks to them, or, where the office or a period began it, somebody who may delete looks at
    it again.
  - **Besides that one message the exceptions of §5 hold, and no others.** So whoever handles requests, once confirmed, sees by name who hasn't
    answered yet, and nothing else about them. What stays under a ground is opened for that ground.
  - **Or it is verified:** the disk that the old server ran on last has the history to its end. It shows what came in, or that nothing did, and then
    all of it stands as it was, with what was taken back. A place that couldn't be read before only makes the gap shorter.
  - **What has nothing to do with people goes on at once,** from the backup.
  - **There is no exception for what is urgent.** It would weaken what 0154 §11 and 0155 §11 promise. Whether there should be one is the maintainer's
    to decide (no. 9 below), and it would be a decision of its own.
- **A planned stop has no gap.** A move, an update and going back begin with an entry in every place, after which nothing more comes in.
- **Without a place that counts, or with a backup older than what the history still holds, nobody can tell who was erased.** People's information stays
  closed until such a place can be read, or a newer backup is restored, and then the order above runs first. Nobody can accept the risk for the others,
  and without such a place nobody counts as a keyholder either (0162 §10). What opens nothing goes on meanwhile: asking for an erasure or a restriction,
  carrying it out, and periods that end.
- **The same for every other way that brings back older rows:** going back after an update, an earlier moment (0167 §11), and putting things together
  from two histories.
- **Two installations** of one church, while both exist, both erase (0162 §6a). A file from the old one names references, and what is erased under one
  isn't taken in again.
- **What it can't prevent:** somebody imports last year's list, or types the name in again. Ekklesia keeps nothing by which it could recognise an
  erased person. The page for imports says so.

### 10. Nothing new beside what there is

| Needed | It is |
| --- | --- |
| Steps and evidence | The audit (0080, 0155). No log of its own |
| The closed file | The export service (0081 §10, task 55) |
| Destroying keys, holds, periods | 0081, 0083, tasks 47 and 51 |
| Finding a person's records | 0156's map |
| Repeating after a restore | 0167 §11's step, 0155 §11's copy |
| **New in Core** | The request, the state that holds somebody back, five actions in the audit ("asked", "called off", "erased", "restricted", "withdrawn"), and one narrow right: a function that takes the id out of a directory's row. Today nobody may change one |
| Many deletions at once | 0162 §3b's count, at the moment an erasure becomes final |

## For the maintainer

What the text above proposes, and what it means the other way round. Only no. 5 was decided before, in principle.

| | Proposed | Otherwise |
| --- | --- | --- |
| **1. What may be erased, and what must stay** | Everything goes but four things: what a legal hold covers, records in a period the law asks for, safeguarding records, and the entries of who opened what. Those entries lose the way to the person (§5) | A module could keep more, by its own word |
| **2. 30 days before it is final** | For everybody, also when somebody asks for themselves. They are gone from every page at once (§5) | Final at once. It couldn't be taken back when somebody else asked in their name |
| **3. 30 days to answer** | The same for every church. Later is possible, with a reason that the person is told (§1) | A church sets its own number |
| **4. Who sees the answer, and who confirms the asker** | Whoever handles the request doesn't see it. For somebody without an Account two people confirm that it is them (§2, §4) | Handling requests would open everything about everybody, by one person's word |
| **5. When a module is removed** | Keeping its information is the default, and Ekklesia goes on answering for it. Two keyholders agree to deleting it (§7) | Deleting is the default, or one person decides |
| **6. How long a request is kept** | Three years after it was done. After an erasure without the name (§1) | Shorter. Then nobody can show that it was answered |
| **7. After a restore without the history's copy,** or of a backup older than the history reaches back | People's information stays closed, because nobody can tell who was erased (§9). 0162 §10 closes it too, for a reason of its own. | It opens with a warning that erased people may be back |
| **8. No list of erased people** | An import can bring an erased person back, and Ekklesia can't notice (§9) | A list of those who wanted to be on none |
| **9. After losing a server, when only the last minutes are missing** | Nobody opens anything about people until they were confirmed by name, and nothing about a person opens until two people have recognised them and they have answered, also for necessary work (§9). It is what 0154 §11 and 0155 §11 ask for | Once the staff are confirmed, necessary work goes on for everybody whom the copy doesn't show as held back. Whoever said no in the last minutes is seen by staff until they ask again. **That would change 0154 §11 and 0155 §11 no. 3,** in a decision of its own |

## Order

| Slice | What | Needs |
| --- | --- | --- |
| 48a-1 | The five additions to the manifest (§3) and their checks | 53a. Together with it, if no release has that version yet |
| 48a-2 | The state that holds somebody back, at every way out, the functions, `copy` and `erase` by the map, Core's own list, and the test kit | 53b to 53d |
| 48a-3 | Requests, recognising, looking over, and the closed file, handled by staff | 47, 48, 55 |
| 48a-4 | Erasing in every module, 30 days, what stays, the history code | 47, 51 |
| 48a-5 | Removing with the question, and answering for a module that is gone | 0162, 0153 |
| 48a-6 | Writing tables anew at night, and *erased* | 0167 |
| 48a-7 | Repeating after a restore | Stage 2.5b, with the history's copy |
| 48a-8 | *Your account → Privacy*: asking there | 44, 45, Accounts linked to people |

**All but the last come before the first real person's information** (0154 §16). Each is a pull request or more.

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
- The one call that opens without a permission gives nothing outside such a job, for another person, or to the module.
- A module is removed, its information kept: Core answers, erases and ends what is due, with no code of the module on the server. A hold stops that.
  Then the same with a module whose table has a trigger that puts a row back.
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
- **The last minute:** one person asks to be held back entirely, one to be erased, and one withdraws a yes. A planner loses their role, a member of
  staff a permission, and an Account is made inactive. No entry of these reaches a place, and the server is lost. After the restore:
  - nobody is in the directory, no message that waited leaves, no prepared file can be fetched, no public page names anybody, and no agreement counts;
  - **the work that has to be done on Sunday:** the planner who lost their role opens nothing, and neither do the other two or anybody else who wasn't
    confirmed, a job included. An administrator can't confirm themselves, and somebody whose right to give only the backup shows can't confirm
    anybody;
  - a second planner is confirmed. Everyone who hasn't answered is missing for them from every page, list, search, number, export and job, the one who
    asked to be held back among them. One person answers, and only they are back. Their optional things wait for their own yes;
  - then the old disk is read: everybody else is back, and the six things that were taken back stay so.

  The same restore with nothing lost is just as strict, because nobody can show it.
- **Who may give that answer:** with the link, a code from the mailbox, the password, a passkey, an app, a recovery code, or all of them together;
  with one person who confirms; with two of whom one is from the same household; as a guardian whom nobody has confirmed again: no answer is saved,
  and nothing opens. With two who confirm, and as a guardian who was confirmed again: it is saved, and that one person is back.
- **A sign-in that ended in the gap:** one person replaces a stolen password, one removes a lost phone, one uses up a recovery code, and one changes
  nothing. After the restore each of the old ones is tried, the unchanged one too: none opens anything about people, gives a permission or confirms
  anybody. After two people confirmed them and they set up a new sign-in, none of the old ones works at all. The same for an administrator, with two
  keyholders. A keyholder's key that was put on hold and is in every place doesn't count.
- **"No" brings nothing back that the history shows:** of three people with an erasure that waits, a full restriction and an ended agreement each
  answers "no". All three stay as they were. The first calls the erasure off in its own way, and is back. Another one doesn't, and it is final on its
  day, but not before the seven days. A fourth one has no address, and a fifth one's message is refused: both go on waiting until somebody has talked
  to them. Somebody answers "yes": there is a request, and they stay held back.
- While no place can be reached, no page says that a request would survive the loss of the server.
- **A disk from the drawer:** a backup from before the oldest month that the history still holds, and one where a single month is missing. Nothing
  about people opens, and the page says why.
- Thirty days pass by a confirmed time and not by the server's clock alone. Bringing back works until the last minute and not after it.
- Somebody without the code asks after their erasure. The answer is that nothing can be found, and it is the same for somebody who was never there.

## Privacy

PRINCIPLES §17B's five questions. **Which information:** new is only the request: that somebody asked, what for, and how they were recognised, with
their contact. **Why:** to answer them, and to be able to show that it was done. **Who can open it:** whoever handles requests, and the person. Not
what is in the answer. **Where the entry is made:** in Core, at every step. **When it ends:** three years after it was done.

## Consequences

- Every module with information about people has to write three functions before it can start. The template and the test kit have an example, and the
  map does the counting.
- A small church with one person in the office needs a second one for each request of somebody without an Account. That is a talk, and no work at the
  computer but one yes.
- Until 48a is released, no church can answer a request with Ekklesia. That is why it comes before real information.
- **After losing a server without warning, the work with people comes back person by person:** first the staff, by name, then everybody it is about,
  by their own answer, with two people at the church who confirm who they are. That is a table in the foyer on a Sunday, and for some it takes weeks,
  and until then the office can't look them up. What has nothing to do with people goes on at once. A planned move or update needs none of it.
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
- **Not tried yet:** the closed file's format on Windows, macOS, iOS and Android without installing anything. The first part of 48a-3 does that before
  it chooses.
