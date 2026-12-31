# 0155: Every opening of protected information is recorded, and people can see theirs

- Status: Accepted on the maintainer's approval of the pull request that accepts it, after two rounds of independent review of
  its text (#413) and a third of what that pull request adds. Not built.
- §10 amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built: entries about contact details are kept like
  those about `sensitive` information, although these are `personal`. A lower class never shortens how long entries stay.
- §11 amended by [0162](0162-governance-protects-the-church.md) §10 (2026-12-31), once it is built: the 72 hours also run from the last answer of a
  place while no entry waits, so that a server that was replaced has an end that the new one can know. They don't get shorter.
- Date: 2026-12-28. Fourth version.
- §5 amended by [0171](0171-links-in-emails-without-an-account.md) (2026-12-30), once it is built: an entry can say
  that something was opened or answered with the link that was sent to a certain person.
- §10 amended by [0169](0169-young-people-serve-by-name.md) (2026-12-30), once it is built: entries that name people
  on a roster stay for 10 years, for everybody.
- §3, §7 and §11 amended by [0174](0174-a-published-roster-can-have-a-public-page.md) (2026-12-30), once it is built: a
  page that anybody can open is a way out of its own. Its entry comes first, with everybody on it, and visitors aren't
  recorded. While openings have stopped, it can stay only if that entry was itself copied elsewhere and checked.
- Records the maintainer's directions of 2026-12-28 (UTC):
  - **00:54:** access to sensitive information is recorded every time it is used;
  - **01:40**, the privacy brief: every person can see how their protected information was opened, no entry
    means no disclosure, nobody is exempt, and history isn't rewritten;
  - **02:18**, the review of the first version: what counts is what is disclosed, not how it is stored.
    The history names who it was. A restore must bring the history back **before** real people's information
    goes in;
  - **02:42 and 02:43:** openings stop when no copy could be made for some time, with the conditions in §11. Entries are
    kept 3 years, about `sensitive` information 10 (§10);
  - **21:34:** how long that time is needs a justification and a decision of its own (§11);
  - **21:40:** the direction is approved. Emergency access never gets around the entry on the spot (§2, §7), setup's exceptions
    can't be had again by a restore (§11, 0154 §5), and a faster search weakens nothing (§1);
  - **21:43:** the time is **72 hours** for `personal` and `sensitive` information. Several places for the copy, and one
    takes over from another only by what it verifiably has (§11).
- Amended by [0166](0166-ekklesia-names-no-law-as-its-measure.md) (2026-12-30): §9's wording and §10's periods no longer wait for a
  lawyer, and the sign ⚖ asks for nothing any more. The articles named there are reasons and examples, not a measure.
- Amended by [0157](0157-a-person-asks-once-and-every-module-answers.md) (2026-12-31), once it is built: §4, an Account can be whom an entry is about, and the
  way to a person goes with the last record about them; §11, after a restore erasures are repeated first, and then the newest directories are taken over.
- Amended by [0177](0177-a-withdrawal-outlives-the-server.md) (2026-12-31), once it is built: §7, what is printed about who may collect a child ends by itself; §11, a
  place has a withdrawal before it is carried out, and whoever makes one is told where it is kept; wherever a backup is kept, a place is kept too; when no place
  answers, the first withdrawal closes what is about people; after a restore what waits is one single thing, once a person has answered.
- Amended by [0157](0157-a-person-asks-once-and-every-module-answers.md) §12 (2026-12-31), once it is built: §10, what happened stays for good, in a list that is sealed when its month closes, and the names end with the entry when its period is over.
  An entry has one period.
- Carries out [0154](0154-privacy-is-a-property-of-the-platform.md) §4 to §7 and §11.
- **Amends,** each once the part of §14 that it belongs to is built:

  | Decision | What changes |
  | --- | --- |
  | [0078](0078-protected-content-and-emergency-access.md) §9 | "Ordinary `sensitive` use is not logged", and "Ordinary access never depends on the audit store", end for protected information. The rest of §9 stays |
  | [0078](0078-protected-content-and-emergency-access.md) §7a | Live channels carry change notices only at every protected level, not just for `safeguarding` |
  | [0080](0080-security-audit.md) §2, §4, §9 | An envelope version with subjects and a random value; a reference that stands for a person; a person may read entries about themselves, and nobody reads restricted entries about themselves |
  | [0080](0080-security-audit.md) §6 | A link stays, and loses the record's id, class and times when its entry ends. Counts that are sealed when each month closes take their place as evidence, and the verifier uses them (§10) |
  | [0080](0080-security-audit.md) §8 | Classes for these entries. Entries of one month end together. **A change of retention applies only to what is recorded after it.** Whoever acted stays known after their Account is deleted, until the entry ends |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §5, §10 | `open` needs a declared task and knows whom a value is about. `seal` takes the module's transaction. "Decryption is not audited one value at a time" becomes "every call that releases protected information is recorded". One custodian can no longer dispose of `safeguarding` records (§10) |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §9 | A restore drill must also bring entries back |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §12 | "No server-side cache holds decrypted values" gets one exception: Core's own search over a field that is declared for it (§1). Nothing else may keep one |
  | [0074](0074-account-and-person-boundary.md), [0075](0075-account-contracts-for-modules.md) §1 | Core may keep another owner's id as an opaque string in one more place. 0081 §3's key records already do. Core still can't resolve one |
  | [0094](0094-module-runtime-authorization.md) §5 | A second guard, and a stricter one: it asks whom an answer names, not only whether a call was made |
  | [0097](0097-settings-accounts-and-access.md) §2 | A read of the Account list also says which Accounts it returned |
  | [0102](0102-stage-2-5a-installation-and-operational-setup.md) §13 to §15 | Entries are copied off the server, to a place the server can't delete from, and a restore brings them back (§11) |
  | [0083](0083-two-phase-key-destruction-and-rules-before-activation.md) and Stage 2.5b's activation | One more condition: that copy exists and a drill has recovered entries from it (§11) |

- Uses, and doesn't repeat, 0153 (a database user for each module): Core knows which module
  asks another, and for which request.
- **Leaves unchanged:** one audit store with its chain, checkpoints, anchors and verifier; every permission
  rule; who may read protected audit records; 0083's rules before activation.

## Context

**What is recorded today.** Reading Accounts in the Dashboard already works the way this decision wants for
everything: the entry is committed first, and without it the answer is a `503` (0097 §2 and §3). Nothing else is
recorded when it is read. That was deliberate. 0078 and 0081 expected a flood, and recorded decisions
instead of use.

**Why that isn't enough.** "Anna may see contact details" doesn't tell a member that Anna looked up theirs.
And somebody can learn a lot without opening one encrypted field: search for one name again and again, look at who
lives with whom, find out who serves where.

**Why the flood is manageable.** What makes a flood is one entry for each value. One call that gives out many
people is one sealed record with an exact list beneath it (§3). §12 has the measured sizes.

**Why now.** Modules open protected values through one call of Core's, `protection.open` (0081 §5). It is
built, but not merged or released. No module depends on it yet, so it can still ask for what an entry needs.

## Decision

### 1. What is recorded: what is disclosed, not how it is stored

**Protected information** is anything that isn't public about a person who can be identified: 0081's classes
`personal`, `sensitive` and `safeguarding`. Whenever Ekklesia makes such information available, there is an entry
that says whose it was and which kind. Whether it was stored encrypted, readable, or only as a link between two
records makes no difference. Encryption and accountability are two protections, and neither replaces the other.

**What it says about somebody decides the class**, not the column it stands in. The same name can be one thing in one
place and another elsewhere:

| Made available | It says | Class | Entry |
| --- | --- | --- | --- |
| A name in the directory, a search or a picker | This person belongs to the church | `personal` | Yes |
| Who lives in a household | Family, address, relationships | `personal` | Yes |
| Who is on a team, or was there on Sunday | Religious activity, and where somebody is | `personal` | Yes |
| Who is in a recovery group | Health | `sensitive` | Yes |
| The speaker's name on the public website | Nothing the church hasn't published | `public` | No |
| "Published by Anna", beside an announcement, for her colleagues | Whose work it was | `operational` | No |
| "42 people came" | Nothing about anyone | `operational` | No |

- **No way of showing it is exempt.** Lists, searches, pickers, reports, exports and jobs are held to the same rule.
- **Many at once is one record**, with the exact list of the people in it. Never only a number.
- **Not a disclosure:** a query whose answer nobody gets, such as sorting, or looking for duplicates inside a module; a
  number that answers no question about one person; Core re-encrypting values, which has its own record; a value whose
  key was destroyed. "Is there an Anna Example?" *is* a question about one person, and a yes names her.
- **Processing is said to be processing.** When a job opens protected values and nobody sees them, the entry says
  "used automatically". It isn't shown as if a person had looked.
- **Never recorded:** scrolling, hovering, how long a page was open, what a screen drew. This is a record of
  what Ekklesia gave out. It doesn't watch people work.
- **Also recorded:** creating, changing and destroying protected information, refused attempts, and reading this
  history.

**How Core gets the entry.** A module can't leave it out by accident:

1. **`open`.** Every encrypted value goes through Core, and Core writes the entry itself.
2. **`disclose`.** Everything else the module holds, such as a readable value, who is in a team, or whose phone number
   a search found, has no such gate. The module makes this second call first, and Core writes the same entry.
3. **A guard that looks at the answer, not only at the request.** Each route, capability and file of a module states
   which kinds of protected information its answers can hold, or that they hold none. An answer that can hold some reaches
   Core with its **cover**: whose information is in it, which kinds, and on which saved entry each of them rests. The
   module gets what it needs for that from `open`, `disclose` and Core's search. Before the answer leaves, Core checks that
   - each entry is saved, and belongs to this request and this way out. It may be the entry of another module that was
     asked for this in the same request. The one exception is a file that is fetched in parts: they are one opening for an
     hour at most (§7);
   - each entry really names these people with these kinds;
   - the kinds are among those the route declares.

   Otherwise Core throws the answer away and gives an error. **That the request has *some* entry is never enough:** with an
   entry for Anna, an answer about Anna and Ben doesn't leave. An answer that names nobody says so, with an empty cover.
   - **A capability's result** has a cover too, checked before the module that asked gets it. It must be a promise: a
     capability that answers at once can't have waited for an entry, so it has to be declared "none".
   - **Each piece of an answer sent in pieces** has its own, checked before that piece leaves. A route that declares
     protected kinds can't send anything past Core: Core reads its ordinary answer to the end, up to a limit, checks it, and
     then sends it. Whatever is longer uses a form that hands Core each piece with its cover.
   - **An answer to a change,** such as "Saved: Anna", may rest on the entry of that change (§2), once Core knows that it was
     committed, and only for the same person and kinds.
   - **For the download of an export,** Core takes the people from the export's own entry. The module keeps no list for that.
   - **An error** can name somebody too ("this number belongs to Anna"). So errors name nobody. That is a rule, and the
     test kit looks for it.

**What the guard can't see** is a person in the answer whom the cover leaves out. The test kit finds that. It gives every
invented person values of their own for each kind, calls every route, capability and piece, and compares what comes out with
the cover. **A module fails if it recorded one person and forgot a second,** also if that happens in the third piece of a
stream, or in an answer declared "none". It doesn't recognise what a module works out, such as an age from a date of birth,
and shows which declared kinds it never got to see. Review and §13 deal with the rest.

The exact form of a cover is settled with 0156 and task 53. This rule isn't open there.

**How it is stored** is 0081's decision, and this one asks for no exception:

- **Household membership** is `personal` in 0081 §1, and in PRINCIPLES §17 among what must be encrypted. **No accepted
  decision makes an exception, and none is proposed.** Each person's record keeps its household sealed, and
  each household its list of members. Both are opened by id.
- **Names in People** have no exception either. 0081 only *expects* one, "for directory search", and leaves it to
  People's design and to §5's procedure. It doesn't seem to be needed. **Core searches instead:**
  - a module declares a field as searchable. Core opens its values itself and keeps them in its own memory while
    the search is in use, 15 minutes at most after the last one. Filling that memory is no disclosure. If the module did
    the search, each time would be an opening of everyone;
  - **who was found is information itself, so Core records it before it says so.** A search names its task, like every
    release. Its entry has each person whom Core gives out as a hit, with "found by name", and is saved before the
    module gets the first id. Whether the module then opens anything makes no difference;
  - **only what the person may see is found.** Whoever holds a permission for one team only has it for the records the module
    names to search within, because Core doesn't know where a record belongs. Without them, Core refuses. A changed value
    comes into Core's memory once the change is committed, and the hits are compared with the table before the entry is
    written. So nobody is found who was deleted;
  - the same call can open what is shown beside a hit, such as the name. That is one entry for both. Whatever is opened
    later has an entry of its own;
  - **ids are no exception.** An id looks like nothing, but the module can find out whose it is. A result is opaque only if
    nobody can get from it to a person, not the module, not whoever it answers, not with a second question. From Core's
    search only two are: "nobody", and "there are more", without how many;
  - where a module finds a row itself, in its own table or with a lookup token (0081 §5), Core can't see the hit. There the
    module calls `disclose` before anything leaves it, also before a bare "yes, there is one";
  - this is the exception to 0081 §12 named above. Its risk: whoever can read the process's memory finds the names
    there. They would find the keys there too, so it opens no new door. It is still a second place, for a while;
  - *measured, with 20,000 invented people, each with a key of their own:* searching takes less than a millisecond.
    Opening all of them takes 0.14 seconds of arithmetic, but **4.7 seconds with the key service as it is built**,
    which fetches one key at a time. Fetching them all in one query took 0.06. So the key service has to learn that
    first, and until then "well under a second" is an estimate;
  - **making it faster takes nothing of this away** *(the maintainer, 2026-12-28, 21:40 UTC)*. Whatever speeds it up:
    - nothing made from a name is stored or leaves the process: no index, hash, first letters or sorted list, not in the
      database, in a file, in a log, or with another service. A name gets no lookup token (0081 §5) either;
    - only `personal` fields can be searched this way. `sensitive` and `safeguarding` values never enter that memory;
    - nothing stays in memory longer, and nothing is opened in advance because somebody might search. The memory is emptied at
      once when the module stops, when the keys can't be had, and when openings stop (§11);
    - each person keeps a key of their own, so that erasing one still works. Fetching many keys at once is allowed. One key for
      many people isn't;
    - keys fetched for a search serve only that, go when the values go, and never reach a module;
    - every hit is recorded with its person before the module has it. Not later, not gathered, not left out.

    A change that needs one of these isn't an improvement but a decision of its own;
  - if it doesn't hold up, an exception for readable names comes back to the maintainer as its own question, with the
    reason and the risk.
- **Links between records by id** may stay readable in the database (0081 §1: "Identifiers, foreign keys, and
  timestamps that queries need are not encrypted"). That covers the ids, not what they mean, and it doesn't cover
  households. Where the link itself is `sensitive`, as in a recovery group, it belongs inside an encrypted record,
  which 0081 §1 describes.
- **Accounts' names and addresses** stay readable, by 0081 §1's closed list for the sign-in library.

### 2. The order: allowed, taken out, saved, given

```text
1  check the permission for everything asked            refused → a refusal is recorded, nothing is taken out
2  take it out, inside Core's memory                    failed  → nothing is given
3  write the entry and wait until it is really on disk  failed  → nothing is given
4  hand the information on
```

- **Step 3 has a connection of its own**, outside every pool, that saves waiting entries together.
  - A module may be inside its own transaction. If that fails, the information was given all the same, so the
    entry must not disappear with it.
  - On a pooled connection, callers that each hold one and want a second would all wait for each other. On the
    encryption key's connection, every entry would queue behind every other piece of key work.
  - It logs in as Core's runtime role. **No module's login may write there**, or run what does.
- **"On disk" is meant.** The commit is synchronous. Where PostgreSQL runs without `fsync`, protected
  information isn't given out, as 0107 already decides for test mail.
- **A change** is the other way around: its entry commits in the module's own transaction, together with the
  change, through a database function (0153 §4). Either both happened or neither. So `seal` takes the module's
  transaction, as `destroy` does, and says whether it creates or changes. A module's login may run that function, so
  it is held to this:
  - it writes only "created", "changed" and "destroyed", and refuses every other word of §3;
  - a change to something that isn't sealed, such as adding a person to a team, has a call of its own through the same
    function. `seal` doesn't see it, and `disclose` is only for giving out;
  - it takes the module from the session, never from an argument;
  - the entry says that it came over the module's own connection. Who acted, about whom and for which task are
    what Core's code passed. The database can't prove them.

| What goes wrong | What happens |
| --- | --- |
| The entry can't be written, or waiting takes too long | Nothing is given. The person sees "This can't be opened right now", the module a `MODULE_PROTECTION_UNAVAILABLE`, the caller a `503` |
| The connection breaks while saving, so nobody knows whether it worked | Treated as not saved, and nothing is given. There may be an entry for something that wasn't given |
| The API stops between 3 and 4 | The same. **The history can say too much, never too little.** That is why it says "opened for", never "seen by" |
| Core learns afterwards that nothing went out | A second entry says so (§3). The first one stays |
| Somebody asks again, by hand or because the browser repeats | A new entry, every time. Core never drops one because it looks like the last |
| The disk is full | PostgreSQL stops, and so do openings. Doctor warns before. No entry is thrown away to make room |
| Sealing is behind | Openings go on. The entry is saved, and the audit says that it isn't sealed yet (0080 §6) |
| The copy off the server is behind | Openings go on up to a limit, then stop. If nobody can say for how long it has been behind, that counts as over the limit (§11) |

**This doesn't make an emergency worse.** The entry and the information are in the same database. A situation
in which the information could be read but no entry written is rare, and is itself a sign that something is
wrong. There is no way around it, for anyone. What a church needs when Ekklesia is down altogether, such as a
printed list for the children's rooms, is a matter of its own planning.

**Emergency access is no exception** *(the maintainer, 2026-12-28, 21:40 UTC)*. Being given it is refused when its own record can't
be written (0078 §5), and each opening under it saves its entry here first, like any other. No emergency, task, station or
mode opens something whose entry couldn't be saved.

### 3. What an entry holds, and what it claims

The entry is a record in 0080's store, with a new envelope version:

| Holds | Example |
| --- | --- |
| who | an Account, a device, a module's job, an operator (§5) |
| about whom | a reference, not a name or a Person id (§4) |
| which kind of information | "contact details", from the module's declaration. Never the value |
| for which task | "Prepare giving statements" (§6) |
| what it was released for | to show to a person, to show on a device, to use inside, to another module, to a named service, to export, to print |
| how it was found, if by a search | "by name", "by phone number". Never the text or the number |
| through which module, and for which other module | People, for Roster |
| the permission, and whether it came from a role, a request or emergency access | as 0080 §2 has it |
| when, which request or job, and what caused it | as 0080 §2 has it |

- **Never a value, a name, an address, a search text, a file name or free text.** Core refuses fields that
  aren't in the schema, as 0080 §4 decides.
- **Many people at once are one sealed record with a list beneath it.** The record holds the number and a hash
  of the list. The list has one row for each person, with the kinds of information. So nobody is hidden in a
  number, a row can't be taken out unnoticed, and the chain doesn't grow by one for each person. One call holds at
  most 500 values, and a larger export makes several calls.
- **Each call writes its own record.** Calls of one request carry the same request id, and that is only for showing
  them together. It never makes them one event: a second note, a further person, or another kind of information a
  second later is a record of its own.

**Each word claims only what is known.** A committed entry never changes. What is learned later is appended and
points to the first:

| Step | Recorded as | Who knows it | A person reads |
| --- | --- | --- | --- |
| Refused | `denied` | Core | Not in their history. Those who oversee see it |
| Allowed, and handed to a module's code | **`released`**, before it happens | Core | "Opened for Anna Example" |
| The answer never left: the module failed, or the guard refused it | `not completed`, appended. Only to a release for showing to a person: a module can hand something to a mail service and fail afterwards | Core, where it still runs | "Prepared for Anna Example, but not sent" |
| The connection broke while the answer was on its way | `broken off`, appended | Core, where it still runs | "Opened for Anna Example. The connection broke off" |
| The answer went out | Nothing more. Ekklesia knows that it wrote it to the network, not that it arrived | — | "Opened for" stays |
| The screen showed it, somebody looked at it | **Never** | Nobody | Never claimed |
| An export was made | `released` for export, then `export ready` | Core | "Exported a list with your name" |
| An export was downloaded | `download started` before the first byte, `download sent` after the last | Core | "Downloaded on …" |
| Handed to an outside service | `released` to that service, before sending | Core or the module | "Sent to Example Mail" |
| The service answered | `accepted`, `refused` or `delivered`, with what the service said | The service. Ekklesia repeats it as its word | "Example Mail says it was delivered" |
| Nobody answered, or Ekklesia stopped in between | Nothing, or `not completed` at the next start | — | "Not confirmed" |

- **Ordinary pages get no second entry when all is well.** It would double the record and say little.
- A module that catches its own failure and answers with an error of its own isn't noticed. Then "Opened for" stays, which
  says too much and not too little.
- An entry without an outcome means "not known". The page never turns that into "delivered" or "not delivered". It keeps
  "prepared for Example Mail" apart from "Example Mail confirmed it", and "sent over the network" from "received", which
  Ekklesia never knows.

### 4. About whom, without knowing who

- Core gives each person a random reference the first time an entry is about them, and keeps in one table, the
  directory, which reference belongs to which module's id. **Entries hold only the reference.**
- **In the directory that id is sealed,** and Core finds the row by a token that nobody can make without the installation's keys. Otherwise a
  stolen database would show, by the directory and the entries together, that something `sensitive` is kept about a certain id.
- **A new reference is always saved first, on the connection of its own,** and only then used, also for a change. If a
  module's transaction made it, every opening about that person would have to wait for that transaction, and everyone
  else's with it, for ever if the transaction waits for one of them. (Tried.) If the transaction then fails, an unused
  reference is left, which says nothing. The same holds for §5's directory.
- **Where the id comes from:**
  - for a value under a person's own key, Core reads it from the key's record. The module isn't asked. Where already the link to a
    person is protected (0156), that record holds a token instead of the id. Then the module says who it is, and **Core checks it** against
    the key;
  - for everything else, the module says whom it is about, several people if so. Without that, Core refuses,
    unless the kind of record is declared as about nobody. Such a kind can't hold `personal` information.
    Core can't check that the module says the truth;
  - for a value under a household's key, the module names the members it concerned.
- **Whoever has a record in People is named by People's person id, in every module.** Another module gets it from People
  and passes it on. When People merges two records, it tells Core that two references are one person. Undoing the merge
  undoes that. No entry is touched.

**Somebody without a record in People is a person all the same:** a guest at one event, or whoever filled in a form.
Neither an Account nor a record in People is ever a condition for an entry.

- **Recording.** The module names its own identifier, and Core gives it a reference that is valid for this module and this
  kind of record only. Every opening is recorded, from the first one on.
- **Nobody guesses.** The same name, address or phone number joins nothing. One guest with two registrations is two, until
  somebody who checked says otherwise.
- **Asking.** A guest asks the church, like anyone without an Account (0157). The module finds its records by what the guest
  can show, such as the registration and the address that confirmed it. A member of staff notes how they checked. If two
  people could be meant, neither history is shown until that is settled.
- **Linking later.** When such a record is linked to a person in People, the module tells Core that two references are one
  person. That is an entry of its own, with who decided it. No earlier entry is touched, and the person's history then
  shows the earlier ones too. So a link needs somebody who confirms it: the guest, through the message their registration
  sent them, or staff who checked. Software alone may propose one. Undoing it separates the two again.
- **Ending.** When the module erases a guest's record, or its time is over, the same happens as for a person, below. The
  code is offered before that. Later, without it, the church can only say that it can no longer tell.

**When a person is erased, the evidence stays and the way to them goes:**

- the directory's row loses the person's id and its token, and keeps the reference with "erased on …". All entries about them
  still belong together, and still say who opened them. So nobody can make their own looking around disappear by
  having the other person erased;
- before that, the person is offered their history. With the confirmation they get a **history code**. Whoever
  shows it to the church later can still be answered, until the entries end;
- the erasure is itself recorded, with who carried it out.

**This is pseudonymous, not anonymous.** A backup from before connects them until it expires. Somebody who knows what
happened at 14:05 may recognise the entry. Ekklesia says so, and never calls it anonymous.

### 5. Who

| It was | The entry names |
| --- | --- |
| Someone using Ekklesia | Their Account |
| A job someone started | The module and its task, **and** who started it. The module says who that is |
| A job on a schedule or after an event | The module and its task, with what set it off. **Never a person who didn't act** |
| A module asked by another | The module that gave it out, the one that asked it, and the person whose request began it (0153 §8) |
| A screen or a check-in station | The device, and the signed-in helper where there is one |
| An operator's command on the server | "Server operator", with the name they typed. Nobody verified it, and the history says so |
| Someone who acted for another, through a request, or through emergency access | Themselves, and which of these it was |
| An outside service that fetches something | That connection's name, and who set it up |

"System" is used only for Core's own fixed work, with the name of that work. The actual actor is always recorded, also
where §9 keeps the name from being shown.

**Who it was stays known** *(D3)*. Entries hold an Account's id. 0080 §8 turns a deleted Account into "Deleted
account" at once. Someone could look through a hundred records, leave, delete their Account, and be nobody. So:

- Core keeps a second directory, of people who acted: a random reference for each Account **with the roles it had at
  that time**. When a role or a name changes, a new row begins. The entry points to the row that was true then, and
  repeats no name.
- **It shows the roles of that moment and the newest known name.** The name helps to recognise somebody today, and
  nobody has to read their former name in other people's histories. Those who oversee see the earlier names too.
- With several roles at once, it names those that gave the permission. For that, the permission check has to say
  what allowed something. Today it answers only yes or no.
- **It is encrypted, and used for the history and the audit only.** Each row has a key of its own, not the Account's, or
  deleting the Account would erase it. A row ends with the last entry that points to it,
  not with the Account, the role or the employment. The page where one deletes an Account says so.
- An Account made again later is a new one. Ekklesia doesn't guess that it is the same person. If People has linked
  both, those who oversee can see that.
- Merging two people in People changes nothing here: an Account acted, not a Person record.
- **A request to erase one's own data** doesn't remove who opened other people's information before the entry ends.
  The answer names this and the date. ⚖

### 6. For what

- **Every release names a task the module has declared**, such as "See a person's contact details". An
  undeclared one is refused. The module names it when it asks Core for protection, with one call for both
  cases. In a request, Core knows who is asking and takes no other word for it. Outside one, the module also
  says what the run was started by: this person, or this schedule.
- **The declaration says what the task does** with what it gets: shows it, uses it inside, exports it, prepares it to
  print, or sends it to a named service. That is where §3's word comes from.
- Protection for outside a request is refused while a request runs, because it would skip that request's
  permission check. A module that is asked by another in a request gets one from Core for that call, bound to the
  person whose request it is (0153 §8).
- The task's name is written for the person it is about, and is shown to them. It changes only with a new
  version of the module, and is reviewed like new access (0156).
- **It says what the software was doing, not what somebody was thinking.** Nobody has to type a reason to look
  up a phone number. That would train people to type nonsense. Where 0078 asks for a reason, it stays.

### 7. Every way out

| Way out | Rule |
| --- | --- |
| A page or an API answer | §2. Answers say `Cache-Control: no-store` |
| A list, a search, a picker | One record for each answer, with everyone in it. What Core's search found is recorded before the module has it, shown or not (§1). A picker asks from the second letter on, waits until typing pauses, and gets at most 20 |
| An answer sent in pieces | Each piece has its own cover (§1), and its record is saved before that piece leaves |
| Live updates | They say only "something changed", and the page asks again like any other request. **A live channel can't carry protected information,** as 0078 §7a already has it for `safeguarding`: sending on it doesn't wait for an entry, and the module doesn't know who listens. If something ever needs it, that is a new contract of its own |
| A file | A record before the first byte. Encrypted files go through Core (0081 §6). The parts of one file fetched within one reading, an hour at most, are one opening. Where an exception still allows a one-minute link, the record is made with the link, because anyone who has it can use it |
| An answer kept to be used again | On the server, protected information is never kept to be given to somebody else, or later, without a new release. On the device, it is kept only while the page is open |
| An export or a printout | Everyone in it is listed. Making it and each download are records of their own (§3). 0081 §10 allows one download |
| Another module | The module that owns the information releases it. **Core adds which module asked and for whose request** (0153 §8). Neither module fills that in. The other one makes a new record only for a new way out, such as an export |
| A long job | Records as it goes, before each part is used, and one at the end |
| Email, texting, or another outside service | "Sent to", with the service's name, before sending. It doesn't say what the message was about, and doesn't link to Communications' own delivery records (0150) |
| A push message, or a screen | Holds nothing protected (0081 §12) |
| An update's own step, which may open every value of a kind | Like any other call: each one saves its record with everyone in it, on disk before the first value, with the module, the step and the operator. Also when a stopped step goes on. It begins only once the update is decided (0143 §6, 0152 §6), so that an undo never takes an entry with it. In a person's history that is one line: "An update of People went through your contact details" |

#### Without a connection *(D7, for named Check-In tasks only)*

"Offline" is four different things:

| What is gone | What happens |
| --- | --- |
| The internet, while the station reaches Ekklesia in the building | Nothing changes. Only a copy that goes over the internet waits (§11) |
| Ekklesia, because the server or its cable is down | The station works from the set it was given before |
| The building's network | The same. Stations also can't see each other, so each works alone |
| Everything: a tablet alone in a room | The same, until its set ends |

- **Before:** the server gives a signed-in helper's station the smallest set the task declares, for the people
  expected. **That is a release for each person in it, saved before it leaves:** "made available on the check-in
  tablet". A station without a signed-in helper gets no `sensitive` information, as 0078 §7 decides.
- **On the device:** the set is encrypted, ends by itself with the service, twelve hours at most, and is deleted as
  soon as the server says so or the station is signed out.
- **Before something is shown there,** the device writes it to a journal of its own, which is only added to: a counter,
  a hash of the entry before, the helper, the task, the time. No line, nothing shown. How firmly a browser can keep
  such a journal is to be tried in Check-In's design. If it can't, the station needs an installed app.
- **Afterwards** the journal is handed in. Its entries say "reported afterwards by the device", with both clocks.
  The same line twice is taken once. A missing number, an older journal than one already seen, or two that disagree are
  recorded as such and shown to those who oversee.
- **Having had the set is never presented as having looked at it.** Both are shown, apart.
- **Lost, stolen, reset, or broken before it reported:** the record that it had the information stays, with "never
  reported". The church can end the set. If the device never comes back online, only its end time does that.
- **If the journal can't be written, nothing opens there,** in an emergency either *(the maintainer, 2026-12-28, 21:40 UTC)*.
  Earlier versions proposed an exception for an emergency card. It is gone. So that nobody stands in front of a closed tablet
  when a child has an allergic reaction:
  - the station tries its journal when it is given the set, and again before the service. If that fails, it gets no set and says
    so, while there is still time;
  - a **printed emergency list** in the room belongs to preparing a service without a connection. Printing it is recorded for
    everyone on it, before it is printed.

The rest is Check-In's own design (ROADMAP Stage 10A). No task uses this before that design.

### 8. What a person sees

**Your account → Privacy** has the history. For each action, in one line, **with name and role** *(D2)*:

> **12 March, 14:05.** Anna Example (Church office) opened your **contact details**. *See a person's contact
> details, in People.*
>
> **12 March.** Your **name** was in 3 lists and searches that Anna Example (Church office) opened.
>
> **1 February.** Your **address** was used automatically to **prepare giving statements**. Started by Daniel
> Example (Treasurer).
>
> **20 January.** Anna Example (Church office) **exported** a list with your **name and address**.

- **It is made from the audit's own entries, each time.** Core reads them. People says which person belongs to
  the signed-in Account, because Core doesn't know (0074), and Core keeps no copy of the answer.
- Filters: dates, kind of information, person or service, module, and what happened. **Being in a list stands apart
  from being opened,** so that one doesn't bury the other. What you opened yourself is folded away. The same person
  opening the same thing on the same day for the same task is one line that opens into its times.
- **Words** come from §3. Never "saw", "viewed" or "read".
- **It says what isn't in it**, on the page: anything before the day recording began, a time that a lost server may
  have left out (§11), what people talk about or photograph, and the sentence of §9.
- Entries with other people in them show only you. An export may say how many people it held. An opening of
  one record never says that it is about others too.
- **Nobody is notified** about ordinary openings. It is there when somebody looks.
- **No church can show roles instead of names for everybody.** There is no such setting. Where a name would put that
  person in danger, §9 has a way for that one case.
- Looking at your own history is recorded for the audit, once an hour at most, as 0080 §9 does for auditors.
- **Without an Account, or a record in People:** a member of staff who may handle requests opens one for the person, notes
  how they checked who it is, and gives them the history with the rest of the copy (0157). That itself is a release,
  and is in the history.
- **If People isn't installed or is off,** Core can show only what concerns the Account itself, and says so. The church can
  still answer for the guests another module knows (§4).
- **Children, and who may see a child's history,** wait for the safeguarding design. Until then Ekklesia shows
  a child's history to nobody but those who may read the audit. Sharing a household opens nothing.

### 9. Showing an entry later, or in part

The history must not warn someone who is a danger to others, or reveal who spoke up. It must also not become a place to
hide. So two things are always kept apart: **the entry**, which exists, is complete and never changes, and **whether it
is shown to one person now**, which can be restricted, by others, for a reason and a time.

**Safeguarding isn't a switch for silence.** A restriction never follows from a word that a module or a person picks:

- Entries about information of class `safeguarding` wait for a decision before they are shown. So do entries about
  ordinary information, such as a phone number, that somebody opened **with a `safeguarding` permission, for a named
  matter**. Without the matter, Core refuses the task.
- **Waiting isn't the end.** Each such entry goes at once to a list for oversight, sorted by matter and by who acted.
  Somebody independent of the person who acted confirms that it belongs to the matter, or not. Whatever doesn't
  belong is shown.
- Until that happens it stays unshown, is listed as overdue, and can't be closed by the one who acted. Nothing
  is shown *because* a reviewer was slow: that could hurt someone. The overdue list is what makes the abuse visible.
- **When the matter is closed, and every six months before that,** the restriction is decided again. When its reason has
  gone, the entries are shown at their true date.

**What can be restricted,** always the least that is enough:

| | A person reads |
| --- | --- |
| **Only the name** of who acted, where naming would put them in danger | "Church office. The name isn't shown, for that person's safety. You can ask who decided this" |
| **Only the task** | "Your contact details were opened" |
| **The whole entry** | Nothing about it, only the sentence below |

**Everyone's page always has the same sentence:** "Some entries may not be listed yet, for example to keep a child or an
adult safe. You can ask your church." Because everyone has it, it says nothing about anyone.

**Who decides,** for everything beyond the waiting above:

- **Two people:** one asks, another agrees. Both hold a permission of their own for oversight, of level
  `safeguarding`, which nobody can give themselves (0078 §6). It opens the entries, not the information. **Being an
  administrator or the platform owner gives no say.**
- **For one of these grounds:** a safeguarding concern; another person's protected information; someone who
  reported something in confidence; a danger to a child or to the person who acted; confidential pastoral or legal
  matters; a legal duty. "Other" isn't one. Neither is that it is embarrassing or would cause trouble.
- **For named entries, or for one matter's entries from now on.** Never for a person's whole history, and never for
  everything a member of staff did.
- **For at most six months.** Then it ends, unless both decide again.
- **Each step is a record of its own:** who asked, who agreed, the ground, what it covers, until when, each review, and
  its end.

| When one of the two … | Then |
| --- | --- |
| … is the one who acted | They can neither ask nor agree. If a matter also holds entries of theirs, those need two others |
| … is the person it is about | They have no say. **And the audit shows them no restricted entry about themselves,** whatever they may read otherwise. The others see that one reader is left out |
| … is related, or has another conflict | A husband, a wife, or anyone in the household of the one who acted, or of the person concerned, is refused, as #202 does for lowering a protection. Everyone confirms that they have no other conflict, and that is recorded. Two Accounts of one person count once |
| … doesn't exist, in a small church | The church names somebody from outside, for example from its denomination. That Account may oversee, and sees nothing else. Until there are two, nothing beyond the waiting can be restricted |
| … can't be reached, and a court or an authority demands it at once | **One person may restrict it for seven days,** never their own acts, with the order's date and reference. A second one confirms or ends it. If nobody does, it ends after the seven days, unless the order itself sets a later date. Then it is shown to all who oversee as unconfirmed |

**A formal request for one's information** (FADP Art. 25) may need the answer that something was withheld, and why
(Art. 26). Whoever handles the request is told only that oversight has to answer a part. Those two decide, and what they
say is recorded. *The wording needs a lawyer.* ⚖

This fits the safeguarding design (#202 with ADR 0119, on hold) and changes nothing in it: 0119 is about lowering a
protection, this about showing a record. The exact screens and the first confirmation wait for it. **No module with
safeguarding tasks runs before that part is built and two people are named.**

### 10. How long

Seven things that are easily taken for one:

| | Ends |
| --- | --- |
| **An entry that says who opened whose what** | By its class, together with its month, below |
| **Who the person's reference belongs to** | With their last entry, or when they are erased (§4) |
| **Who acted** | With the last entry that needs it (§5) |
| **The proof that nothing was altered:** the chain's hashes, checkpoints, anchors | Never, but only what names nobody stays (below) |
| **The copy off the server** | With its entries: their key is destroyed. *Erased* only when no data backup holds that key any more (§11) |
| **A legal hold** | Comes before every period: what it covers doesn't end until it is released (0081 §8). Nothing beside it stays because of it |
| **Making an entry anonymous** | Not done. An entry is there as a whole, or it has ended. Taking a name out isn't anonymity |

| Entries about | Kept | Why this long |
| --- | --- | --- |
| `personal` information | **3 years** | Somebody has to notice, ask, and be able to act. In Switzerland, claims for damages end three years after one learns of the harm (CO Art. 60). France's authority names three years as the usual upper limit for logs that guard against misuse from inside, if the need is documented. One year is only the least (DPO Art. 4(5)) |
| `sensitive` information | **10 years**, instead of 0081 §10's 7 | Seven came from other administrative records, not from a reason. Ten is what Swiss law sets for the nearest thing that exists: the access log of the electronic patient record, which patients read with names in it (EPRA Art. 10). It is also, as a rule, the last moment for a claim for damages (CO Art. 60) |
| `safeguarding` information | **Doesn't end yet** | 0081 §10 lets one custodian dispose of records older than a date they choose. That is a way to clear history, so it goes. When and how these end is decided with #202, by a rule for all and never by one person |

*Decided by the maintainer on 2026-12-28, subject to a lawyer's review* before anybody's real information goes in. Nothing
ends today: no pruning is built (task 43).

- **The church can't set them.** One period for each class, for every church. That leaves nothing to authorize, and
  nothing to misuse. If a country's law asks for something else, that is a decision for the platform.
- **A period belongs to the entry.** Each one carries the rule under which it was written. A new period, shorter or
  longer, applies to entries written after it. **So nobody can shorten a rule to get rid of what is there.**
- **Entries end in groups.** A group is what was sealed in one calendar month under one rule, that is one class with one
  period. The period runs from the end of that month, and then the whole group ends at once. So an entry stays for its
  period and up to a month longer, never less. Where 0080 has periods under a year, for sign-ins, a group is a day.
- **The same holds for the rest of the audit.** 0080 §8 lets a church shorten `administrative` records from seven years
  to one, for existing ones too. With this decision a change applies only to later records, and shortening takes somebody
  independent who agrees (0154 §5).
- **Entries end through 0080's one pruning function:** by group, for everyone, recorded with their number. No supported
  way ends one entry, one actor's, one person's, or all of them.

**What stays for good names nobody.** 0080 §6 keeps a link for each record: two hashes, its number, and also its id, class
and times. That is more than the proof needs, and the maintainer's direction is to keep only what is genuinely
non-identifying. So when an entry ends:

- **the link keeps its number and its hashes, and loses the id, the class and the times,** through the same pruning
  function. The chain doesn't need them: a link's hash covers its number, the one before, and the record's hash. Nothing else;
- **a random value of its own**, which was part of the entry and its hash, ends with the entry, as does the list beneath it.
  Without it, a hash of little-varied facts could be guessed: try each member and each volunteer until it fits. European
  guidance treats such hashes as personal data until a secret in them is destroyed. Then no guess can be checked.

What is left: around a certain time, *something* was recorded, a sign-in as well as an opening. If a lawyer finds that even
that points to somebody, the links between two checkpoints can go too, once everything between them has ended. ⚖

**"Ended by the rule" and "missing" must stay different,** though a cleared link no longer says which class its entry had.
So the evidence is made early, while everything is still there and nobody knows what they may want to hide one day:

1. **When a month closes** (or a day, for those short periods), Core seals a statement into the chain: from which number to
   which the month goes, and for each rule its period and how many entries it has. It is counted from the entries
   themselves, covered by the next signed checkpoint, and copied off the server.
2. **A group ends** only if its statement is signed and copied, and its period is over by a confirmed time (§11). What a
   hold covers is left out and stays. In one transaction, the pruning function removes the other entries, clears their
   links, and seals a second statement: this group, so many ended, so many held back, for which holds. Once a hold is
   released, what it covered ends in the same way. The statements themselves don't end.
3. **The verifier counts what is left,** at any time later:

| In each month | Must be true |
| --- | --- |
| A group that hasn't ended | As many entries are there as the first statement says |
| A group that has ended | None is there but the held ones, each under a hold that is still in force. Ended and held together make the number of the first statement |
| Cleared links | As many as ended, by the second statements. Not one more |
| When a group ended | The signed checkpoint that covers it is later than the month's end plus the period |
| A hold | It says how many entries of each group it covers, when it is placed and again when a month closes. They are all there until it is released, also when it covers several groups that end at different times |

An entry that is still there says itself which rule it has, and can't lie about it, because its hash is in the chain. So
whoever takes out one `sensitive` entry early, and hides it among ordinary ones that have ended, leaves the `sensitive`
group one short, for as long as it should have lasted. No list of which number had which class is needed for that, and none
is kept. What stays is a count: "March 2027, 3 entries about `sensitive` information". It names nobody. ⚖

It can't say *which* of the cleared links was the missing one. And it can't find what somebody who controlled the server
took out before the month's statement was copied, unless the link or an earlier copy is still there (§13).

**The exact form is settled with task 43. Until the verifier can do this, the tests for mixed classes, periods and holds
pass, and the hold registry exists (task 47), no entry ends and no link is cleared.**

### 11. Kept where the server can't delete it, and brought back after a restore

**The gap today.** Only the audit's *hashes* leave the server: sealed within seconds, signed every 15 minutes, copied
every 5. A server that dies takes the entries since the last nightly backup with it. Ekklesia could prove that they are
missing, not what they said. And with 0102's setup, whoever is `root` on the server can delete the copies too (0102 §13).

**Five things that are easily taken for one:**

| | When | What it guarantees | While copying is interrupted |
| --- | --- | --- | --- |
| **1. Recorded** (§2) | On the server's disk before anything is given out | No opening without an entry | Unchanged. If it fails, nothing is opened from that moment |
| **2. Sealed** (0080 §6) | Within seconds, in the chain. Signed every 15 minutes | That an entry was changed or removed is noticed. It keeps nothing from being lost | Goes on. It needs nothing outside the server |
| **3. Kept elsewhere** | Normally within a minute, where the server can't delete it | The entry outlasts the server, and whoever controls it | **Stops. This is the gap** |
| **4. An interruption is noticed** | Every minute, from the last copy that was read back and compared | It can't stay unknown inside Ekklesia | Told in steps, below |
| **5. Recovered** | When copying works again, or after the server was lost | What was kept elsewhere comes back. What is missing is named, from when to when | Everything that waited is copied and checked before it counts as over |

Only the third keeps an entry from being lost. The others show that it existed, show that it is missing, or bring back what the
third has kept.

**Three ways to close the gap,** and one that is a mixture:

| | **1. Elsewhere first** | **2. Here first, elsewhere soon** | **3. Two places here, then elsewhere** |
| --- | --- | --- | --- |
| How | The entry is stored on another machine before anything is given out | The entry is on the server's disk before. Within a minute an encrypted copy is where the server can't delete it. **After some time without one, openings stop** | As 2, and each entry is also written at once to a second device in the building |
| Guarantees | Nothing is given out whose entry could die with the server | The loss is limited, measured, and shown | A broken disk loses nothing |
| Doesn't | Say anything about what is opened around Ekklesia | Save the last minute. Or more, if copying was already failing | Survive a fire or a thief before the copy has left |
| Most that can be lost | Nothing, if the other place survives | **Normally about a minute. If copying was interrupted: up to 72 hours of ordinary openings, and what else was recorded, for as long as it lasted** | The same as 2 for the building, nothing for one disk |
| When it fails | Every opening stops with the internet, or with the other machine | Warnings from 15 minutes, then a stop (below) | The same, and one more thing that can break |
| Costs | A second server that is always on. A wait at each opening | Some space elsewhere, many small uploads | A second device and new software for it |
| Fits | Hosting, later (0158) | **A church with one computer** | A church that wants more. Can be added to 2 |

PostgreSQL itself can do the first: with a synchronous standby, a commit waits for the other server, and never finishes
if that one is gone. For a church whose internet fails on a Sunday, that would close Check-In.

**The second,** built so that the first and third can be added without changing an entry.

**When copying fails** *(decided by the maintainer on 2026-12-28: the steps and conditions at 02:42 UTC, the
[number of hours](#how-long-the-limit-is) at 21:43 UTC)*

| Age of the oldest entry without a checked copy | What happens |
| --- | --- |
| 15 minutes | A warning to administrators, in the Overview and in Doctor |
| 24 hours | A stronger one, also by mail, and to those who may agree to access (0154 §5) |
| 48 hours | Critical. Everyone who works with people's information sees when it will stop |
| **72 hours, the limit** | **No new disclosure of protected information.** Everything else in Ekklesia goes on |
| Everything that waited is copied and checked | It goes on by itself |

- **Recording here never stops,** before the limit and after. If the entry can't be saved here, nothing is opened from
  that moment, however short the time (§2).
- **The time runs from the oldest entry** that has no checked copy, also if it isn't sealed yet. So a stopped audit worker
  doesn't hide anything. **Nothing starts it again:** not a restart, an update, a new place, or time when the server was
  off. After a restore, nothing is opened until a place has been checked. How the time is known is below.
- **It is looked at for every release,** not now and then: when the release is asked for, and again once its entry is
  saved, directly before the information is handed on, and for each piece of an answer. It isn't a mark that a job sets. If
  that job has stopped, the time still runs. If the time can't be read, nothing is given.
- **Nobody can lengthen it, pause it or get past it.** There is no setting, permission, command or variable for it.
- **"Checked" is more than "reachable":** every entry that waited was read back from the place and compared, none is
  missing since the last checked one, they fit the chain, and the place still refuses to delete. The stop ends when all
  of them are there, not when the first is. **A copy that broke off halfway counts for nothing** beyond the last entry
  before the first gap.
- **A copy by hand, on a stick, saves the entries and doesn't end the stop.** A stick can be wiped, and then it would be a
  way to lengthen the time.
- If the place is gone for good, another one can be set up. It gets everything again and counts once that is checked.

**Several places** *(the maintainer, 2026-12-28, 21:43 UTC)*. A church can have more than one, each protected on its own:

- **What a place verifiably has is what counts, not whether it answers.** For each place Core knows up to which entry it has
  everything, without a gap, read back and compared. **The time runs from the first entry after the furthest such point.**
- **One takes over from another** in the same way. If the first fails and the second lacks some older entries, those are copied to it
  first. Until it has all of them, checked, the time goes on running, however well it can be reached.
- **No place starts the time again.** Adding one doesn't. When one is removed or declared lost, what only it had counts as not
  copied, from the moment it was recorded.
- **Independent** means: another device, and accesses and an administrator password of its own. What opens one place opens no other.
  Two folders on one storage are one place. Ekklesia can't see all of that, and shows it as *confirmed by you*.
- **Each is tried and watched on its own:** that it refuses to delete, that everything is there, and in the restore drill.
- **Adding, changing or removing one** is an entry, and those who may agree to access are told (0154 §5).
- **One place out while another is complete** stops nothing. It is shown at once, and administrators are told after 24 hours that only
  one is left.
- **Two places that contradict each other,** or the chain, are a finding like any rewritten history (0080 §6). Nothing after the last
  entry on which they agree counts as copied.
- **After a restore** every place that can be reached is read. A place that only lags behind contradicts nobody. **The history that is taken is
  the furthest one that agrees with every other place and with every anchor that is known,** not simply the longest. If they contradict each
  other, "After a restore" below says what happens.
- **Recommended: one in the building and one outside it.** Neither has to be a cloud. Outside can be a storage at another church, or
  at somebody's home, as well as online storage with a lock. With one place Ekklesia works too, and says that there is only one.

**How Ekklesia knows how long it has been.** The server's clock alone isn't enough. It can be set back, and after a
restart nobody knows from it how long the server was off.

| | How the time is counted |
| --- | --- |
| While the server runs | By the kernel's own count since it started, which setting the clock doesn't touch and which goes on while the machine sleeps. The remote access already uses it (`/proc/uptime`, 0104). The age is saved every minute, and only a checked copy makes it smaller |
| After a restart | The time it was off is added. For that, the server's clock counts only if **something outside agrees with it**, the copy's storage or the time service that the server is synchronised with, and if it isn't earlier than the last minute that was saved |
| When two clocks disagree, for example after a virtual machine was paused | The longer time counts |
| **When entries are waiting, and nothing outside can confirm the time after a restart** | **How long it has been isn't known, and then nothing protected is opened.** It goes on when the time is confirmed and is under the limit, or when everything that waited is copied and checked |
| When nothing is waiting | There is nothing to count. It begins with the next entry |

- In practice: the power comes back, the server reaches its storage, copies what waited, and goes on. Only when entries wait
  and the storage **and** the time service are both out of reach after a restart does it stop at once instead of at the
  limit. The page and Doctor say which of the two is missing.
- A clock that is wrong in the other direction can only stop too early. And it never ends an entry early: §10 asks for
  a confirmed time too.
- Which services count as "outside", and how far two clocks may be apart, is settled with Stage 2.5b, after a trial.

**What can be lost while copying is interrupted**

| What happens meanwhile | Entries lost | What shows it |
| --- | --- | --- |
| The place comes back | None | An entry that says how long it was, and how many waited |
| Somebody tries to remove one inside Ekklesia, an administrator too | None. There is no such function | — |
| The server or its disk is lost | **All since the last checked copy.** Ordinary openings among them come from 72 hours at most. **What is recorded after the limit has no such bound** (below) | The gap, from when to when, however long it is, and how many up to the newest seal that left. How many after that isn't known, and that is said. Never who, or about whom |
| Somebody who can write to the database deletes some | Any of the same ones | The verifier: sealed entries are missing (0080 §6) |
| Somebody with full control of the server deletes some, and seals the rest again with the server's key | Any of the same ones, as long as Ekklesia itself is unchanged | The interruption. That entries are missing shows only up to **the newest seal that has left the server** |
| The same person changes Ekklesia itself | Whatever they open from then on. **No limit helps against that** (§13) | Nothing by itself. What was copied before stays |

**The limit stops openings, not the recording.** While copying is still interrupted after 72 hours, Ekklesia goes on recording what goes on:
forms that come in, changes, refusals, who gets which permission, the journals that stations hand in, and one day what is opened for
somebody's safety. If the server is lost on the tenth day, ten days of these entries are lost with it. So Ekklesia never says that at most
three days are missing. It says from when to when.

**What makes that smaller, whatever the limit is** *(approved by the maintainer, 2026-12-28, 21:43 UTC)*

- **The newest seal leaves by another way too:** every warning mail carries it, as the reference that 0080 §6 already accepts as an
  anchor (a number, a hash and a signature, nobody's id). So does the copying of checkpoints every five minutes (0102 §14),
  where it goes to another place. Entries up to there can't be taken away without a trace.
- **After 24 hours somebody besides the administrators knows,** namely whoever may agree to access.
- **An entry that isn't copied yet says so,** in the audit and on a person's own page.
- **What waits is saved first,** before a restore, before an update is undone, and before a new setup on the same server. By hand,
  if the place can't be reached. If that isn't possible either, whoever does it confirms it, and the gap is recorded.
- **With several places, the time runs only while none of them has everything** (above).

#### How long the limit is

**72 hours, for `personal` and `sensitive` information** *(decided by the maintainer, 2026-12-28, 21:43 UTC)*. `safeguarding` isn't
covered: its own design sets its limit, and no such module runs before.

The first answer, at 02:42, had named 72 hours too. It took them from this text's own proposal, whose only reason was a weekend
without internet. With a storage in the building that doesn't hold, so these are the reasons:

- **Why there is a limit at all.** Warnings can be ignored for months. The history would then be on one computer only, and
  nobody would have decided that. A limit doesn't make a loss impossible. It bounds the ordinary openings that can be lost.
- **It comes from no law, and the number doesn't change what is guaranteed,** only how many hours of ordinary openings are at risk.
- **What the number has to allow for** is a repair: a storage that broke, is full, or refuses its password, while the one person who
  looks after it is away.

| Limit | Working time inside it, at least (Monday to Friday, 9 to 5) | If nobody repairs it, Sunday at 9 is closed by a failure | Ordinary openings at risk |
| --- | --- | --- | --- |
| None: copied first, then opened | None | At any time, also during the service | Nothing, while the other place survives |
| 24 hours | None | Before Saturday at 9 | Those of a day |
| 48 hours | None | Before Friday at 9 | Of two days |
| **72 hours** | **8 hours** | **Before Thursday at 9** | **Of three days** |
| 96 hours | 16 hours | Before Wednesday at 9 | Of four days |

- **72 hours is the shortest limit, in whole days, that always contains a working day.** For a long holiday weekend a second place
  helps more than a longer limit.
- **Why not less for `sensitive` information,** though its entries matter more: children's allergies are `sensitive`, and with 24
  hours a failure on Friday evening would close them on Sunday.
- **Why not "copied first, then opened":** each restart of the storage, for an update for example, would stop every opening while
  it lasts.

**What the 72 hours are, and what they aren't.** They bound how long Ekklesia ordinarily **opens** protected information while
entries exist on the server only. They don't bound how much of the history can be lost: recording goes on after them (above).
**They are no guarantee** against the destruction of the server, or against somebody hostile with full control of it. Such a person
can destroy what wasn't copied yet, or change Ekklesia so that it neither records nor stops (§13). What was copied before stays, and
the interruption shows.

**What stops at the limit, and what doesn't**

| Stops | Goes on |
| --- | --- |
| Every new `open` and `disclose`: pages, lists, searches, exports, printing, jobs, sending, one module asking another. An export that is running stops at its next call | Signs, announcements, the calendar, and all else without protected information |
| A new set for a check-in station | A station's set that it has already, until its end (§7). Handing in its journal |
| A person's own history and copy | Taking in what somebody sends, such as a form. It shows nothing, and its entry is saved here |
| | Signing in, one's own Account, repairing the copy, and locking an Account whose address one types in |

**When somebody's safety depends on it.** A child has an allergic reaction an hour after the limit. Ekklesia needs a way for that,
made for it and accountable, and not a general way around:

- **What:** a few tasks that a module declares as needed for somebody's safety, such as the emergency card with allergies and
  whom to call, who may collect a child, or the one safeguarding matter where somebody is in danger now. One person at a time. Never a list, a search or an export.
- **Who:** only somebody who has that permission anyway. It gives nobody more access than before. They confirm that it is an
  emergency.
- **Recorded as always,** here and before it opens. Where that fails, it doesn't open either, and what is left is
  the printed list (§7).
- **Visible at once:** it is marked "opened while copying had failed", those who oversee are told, and somebody
  independent looks at each one afterwards. Until then it is listed as open.
- It doesn't touch the limit, and opens nothing else.
- The tasks, the limits and the wording are settled with Check-In and the safeguarding design (#202). **Until then there is no
  such way, and no module that needs one runs.** A printed list for the children's rooms is a good idea in any case, and
  printing it is recorded like any other.

**How it works**

- **What is copied:** the sealed entries with their lists, links and checkpoints, encrypted by Core. Every minute, also when
  nothing happened: a sign of life is how one knows later until when the copy is complete.
- **The two directories** (§4, §5) go along, whole and encrypted, but are kept only as long as a data backup, 35 days
  by default. So the newest one can always say who a reference is, and an erased person disappears from the older ones.
- **Keys:** one for each group of §10, ordinary keys in Core's key table (0081 §3), made a year ahead, so that every
  data backup already holds the ones for what is written after it. **A key covers one group and nothing else,** and each
  piece of the copy holds entries of one group. A new period gets its keys first, and begins with a month whose keys a data
  backup already holds.
  - **When a group ends, its key is destroyed,** as 0083 has it. All entries under it end at the same moment. So none stays
    readable because a neighbour isn't due yet.
  - **What a hold covers is moved before that:** copied again under a key of that hold, one for each class, and read back, and
    a data backup holds the new key. Then the group's key goes, and its other entries with it. The hold's key is destroyed when the hold
    is released and the group has ended. If moving fails, the group ends on the server all the same. Only its key waits,
    and Doctor shows since when.
  - **A group that has ended gets no new key.** The copying checks that first, or a late piece would lie there under a key that
    nobody destroys.
  - **After a restore, or when keys are replaced because somebody may have them,** groups get second keys that no data backup
    holds yet. So the coming year's are made again at once, followed by a data backup. A group's end destroys all its keys.
  - **Destroyed isn't erased yet** (0081 §8, §9). Every data backup made while the key existed still holds it, wrapped, and
    whoever has that backup and the recovery kit can read those pieces. They are unreadable for good only when the last such
    backup is **confirmed** deleted. That is about five weeks later as a rule, more if a backup is kept longer, and unknown if
    nobody confirms it. Until then Ekklesia says "ended on …, backups may still hold it until about …", and never "erased".
  - **A restore from such a backup** brings the key and the ended entries back. Before anything is read, the list of destroyed
    keys destroys the key again (0081 §9), and the group ends again.
  - If the place keeps a piece longer than its key lasts, what lies there is unreadable once that backup is gone. No lock
    ever has to be lifted for it.
  - Not in the key set: its backups never stand in the way of an erasure *because* they hold no such keys (0081 §9).
  - **Reading the copy takes a data backup and the recovery kit.** Whoever has only the place has nothing. A church
    without any data backup can't read the copy either.
  - The API encrypts. The audit worker, which has no encryption key today, gets none and only carries.
- **Where: off the server, not necessarily out of the building.** A network storage in the same building, reached over the
  local network, is enough. Then an internet outage changes nothing. It counts only if **the server's own access can add but
  neither change nor delete, and whoever is `root` on the server can't either**:

  | Place | Counts |
  | --- | --- |
  | A write-once folder on the church's network storage (makers call it WORM), with an administrator password that isn't on the server | Yes. Best in the mode that even the storage's administrator can't undo before the date, because often one person looks after both. Synology calls it ["compliance mode"](https://global.download.synology.com/download/Document/Software/WhitePaper/Os/DSM/7.2/enu/WriteOnce_White_Paper_enu.pdf) |
  | An append-only service that runs **on** the network storage, or on another computer, with an administrator password that isn't on the server | Yes |
  | Object storage with a lock that nobody can lift before its date | Yes. Amazon's "compliance mode" holds even against the account's owner, short of closing the account |
  | An ordinary shared folder on the network storage, as 0102 sets it up for backups | **Not enough:** the server can delete in it. Snapshots help, but what came since the last one can still be deleted |

  **A fire or a thief can take the server and the storage together.** A second copy outside the building is recommended.
  Without one, Ekklesia shows it as missing, and doesn't refuse.

- **Four different accesses:** adding (on the server), checking (on the server, reads back what is still encrypted),
  reading (recovery kit), and maintenance (recovery kit, by hand). A stolen "adding" can put rubbish there. It can't change
  what is there, and rubbish doesn't fit the chain.
- **It checks itself:** setup tries to delete and to overwrite, and must be refused. That is repeated every week. Every
  day, what is there is compared with what should be. Every restore drill reads entries back on another machine.

**After a restore**

1. The entries that the restored database lacks are read from the copy, checked against the chain and the anchors, and
   kept beside the restored history as **"kept from before the restore"**. The history shows them. They are never
   inserted into the chain as if nothing had happened. They stay in their groups and end with them, and the restore's own
   entry says how many there are of each, so that the verifier can count them too.
   - **If two places contradict each other,** each of them whole and valid by itself, neither wins by being longer. The restored database counts as
     one of them. Where there is at least one anchor from after the point where they part, and every known one fits the same history, that one
     is taken, and the other is kept as a finding. An anchor is a checkpoint that was kept somewhere else than these places, or the seal in a
     warning mail.
   - **If that doesn't settle it, both are kept as evidence,** and everything after the last entry they agree on is marked as disputed, in the audit
     and on everyone's page. **Until it is settled, no protected information is opened, and nobody gets access or a role in agreeing from
     either of them.** Somebody independent settles it, never the one who restored alone, by the rules for recovery
     ([0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md) §4). That is an entry too, and the disputed ones stay marked for good.
   - A place that couldn't be read is named, and compared as soon as it can be. If it contradicts then, the same holds from that moment.
2. The newest directories are taken over, 0157 repeats the erasures that came after the backup, and whatever had ended ends
   again.
3. **What was taken back since the backup stays taken back.** An older database would bring back access to people's information that
   had ended, a yes to keeping a field readable that had been withdrawn, and a person who may agree and was replaced. All of these
   are entries, so the copy shows what ended later, and it ends again. **What the copy can't show waits:** no such access and no
   such yes counts until it is confirmed anew, by the rules for giving it (0154 §5).
4. If something doesn't fit, or is missing, Ekklesia says from when to when, in the audit and on everyone's page: "The
   server was lost on 3 March. Openings between 14:03 and 14:04 may be missing."
5. After a break-in, entries from the time somebody else had control are kept and marked as untrustworthy (0102 §15).

An older history never becomes the current one without a word: 0102's and 0122's checks stay as they are.

**What it can't do.** Whoever controls the server can stop the copying, and can write false entries from then on
(§13). What was copied before stays. And if server and copy are both destroyed, the history is gone.

**This is a condition for real people's information, not an improvement for later.** Stage 2.5b's activation refuses
until the place is set up, the attempt to delete was refused, and a drill has brought back entries that weren't in
the backup.

### 12. What it costs

Measured outside Core's real code, with invented data. Saving one entry took 0.64 ms (median, PostgreSQL 18.4). An entry
takes 383 bytes with its indexes. In a list, each person takes 152 bytes with two indexes, and a list of 50 took 0.3 ms
longer to save than a single entry (PostgreSQL 16).

| A church in which each day | Adds in a year | After three years |
| --- | --- | --- |
| 500 people's details are opened, and 200 lists of 50 | about 0.7 GB | about 2 GB |
| 5,000, and 2,000 lists | about 7 GB | about 20 GB |

- A module asks for what one page needs in one request, and doesn't ask again while the page is open. The
  shared client does that for it. A page that asks a hundred times makes a hundred entries, and that is a
  defect in the page.
- Indexes cover the reference with the time, and the actor with the time. A person's page reads one of them.
- Doctor shows how much the audit holds and how fast it grows.

### 13. What it can't show

- **A module written to do harm.** Modules run in Ekklesia's process (0084 §3). Such code could keep what it
  opened, name the wrong person, declare "none", use another module's keys, or write a false entry. This history is
  complete for modules that keep the contract. Only a process for each module changes that (#400).
- **A module that forgets,** where §1's guard doesn't reach: a route wrongly declared as "none", or a person in an answer
  whom its cover leaves out. The test kit looks for both with invented people, and shows what it covers and no more.
- **A mistake in a module's SQL that lets somebody else's SQL in** (0153 §9). It could write a false "changed",
  in that module's name only (§2), and naming a person who didn't act. It couldn't write a false "released".
- **What a module does with a hit.** Core's search records whom it gave out. Whether the module then showed them, the entry
  doesn't say. And if a module finds somebody in its own table and keeps that to itself, no entry says so.
- **A function handed from one module to another.** Core would see only the first call, and so would the entry. So a
  capability that gives out personal information takes and returns plain data only (0153 §8). Whoever breaks that rule on
  purpose is the first point of this list.
- **A search that finds nobody** names nobody. That somebody was looked for and isn't there leaves no entry.
- **Someone who controls the server** and its keys can open values without Ekklesia. They can also feed it a wrong time from
  every side, or stop a virtual machine together with its clocks.
- **What happens afterwards:** a screenshot, a conversation, an exported file passed on.
- **That a person looked, or why.** Never claimed.
- **Names and pictures in things people write,** such as an announcement or a slide. Ekklesia can't know whom they are
  about (0154 §3).

### 14. Order

Each part is a pull request or more:

1. **With the protection API for modules** (Stage 2 task 53): the task and "about whom" in `open`, `disclose`, the
   transaction in `seal`, the guard and the covers it checks, the protection for a module that is asked, both directories
   with the references of a module's own guests, the entry before the values, the entry with a change, and the list beneath
   a record. The calls can come first and the entries in the pull request after it. **No release has the calls without the
   entries.** Otherwise a released contract would promise accountability that isn't there. The exact calls are settled there.
2. Erasing references, merging them, and linking a guest. Core's search over a declared field, with its entry before the
   hits, before People.
3. The retention classes, the months' statements and a verifier that counts them (with tasks 43 and 47), and the Account list's
   subjects.
4. Outcomes (§3).
5. **The copy off the server, the confirmed time, a key for each group, and what a restore does with it** (with Stage 2.5b,
   as a condition of activation).
6. Reading for auditors (task 44), then **Your account → Privacy** (with tasks 44 and 45).
7. Restricting, with the safeguarding design's people and rules.
8. Working without a connection, with Check-In.

**No real person's information goes in before 1 to 5 and the reading half of 6 are released** and the installation is
activated. 7 comes before any module with safeguarding tasks, 8 before Check-In works offline.

The [plan](../privacy/implementation-plan.md#what-has-to-be-shown-first) lists what has to be shown before each of these is
released.

## For the maintainer

The [decision table](../privacy/maintainer-decisions.md) has what was decided and what is left. In this text nothing is
open now. Later, each with its own design: what may be opened for somebody's safety after
the limit (§11), and who must be named for oversight (§9).

## Consequences

- A person can find out who opened their phone number, or found their name, and nobody can prevent that quietly.
- **Staff's work becomes visible** to the people it is about. A church must tell its staff and volunteers before
  they start. In Switzerland the rules on monitoring employees apply to how the church uses it. The audit isn't a
  tool to rate how somebody works, and Ekklesia offers no report by staff member for that.
- Opening protected information needs a working audit, **and a place off the server that has everything, or had it less than 72
  hours ago** (§11). A church needs such a place before it uses People. That is new, and costs something.
- A module author names a task and a person with each release, and says for each route what it gives out. The kit does
  the rest.
- The audit grows with use, not only with administration.
- The history contains personal information about members *and* staff. It is protected, limited in time, and
  part of what a person can ask for.

## Alternatives

- **Count only what is encrypted,** the first version of this text. Rejected by the maintainer: how something is
  stored doesn't decide what its disclosure reveals.
- **A privacy log beside the audit.** Rejected: two authorities that could disagree, and the second without
  chain, anchors or verifier.
- **Record the permission decision, not the opening** (as 0078 does now). Rejected: it says that somebody could,
  not whose information it was.
- **Give the information out, and record it in the background.** Rejected by the direction: a crash would lose
  the entry and keep the disclosure.
- **One entry for each value.** Rejected: a flood that says nothing more.
- **One entry for each request.** Rejected: a request can open a second person or another kind of information after the
  first, and that would be invisible.
- **Ask only whether a request has an entry.** That was the second version. Rejected in review: it would let through the
  second person of an answer whose first was recorded.
- **Leave out repeats within some minutes.** Rejected: it would hide a second look for another reason. The page
  groups them, and the record keeps them.
- **An outcome for every page.** Rejected: twice the entries, to say that something was written to a network.
- **The Person id, or names, in the entry.** Rejected: 0074 and 0080 §4 keep them out for good reason. Erasing a person
  would then mean changing sealed records, or leaving them named.
- **Cut the reference when a person is erased.** That was the first version. Rejected: entries about that person would
  no longer belong together, and erasing somebody would cover up who had looked at them.
- **Safeguarding never shows.** That was the first version. Rejected by the maintainer: a class that hides by itself is
  an invitation to use it for that.
- **When copying fails, only warn.** Rejected by the maintainer: a warning can be ignored for ever, and then the server's end
  is the history's end.
- **Open only what has been copied already.** Rejected: safest for the history, but one broken cable would stop Check-In on a
  Sunday morning.
- **Count another place as soon as it can be reached.** Rejected by the maintainer: it may lack what only the failed one had.
- **Require a place outside the building, or a cloud.** Rejected by the maintainer: recommended, never required.
- **Let the church choose how long.** Rejected: whoever chooses can choose what is forgotten.
- **Keep class and month of each ended entry in the chain,** to prove that it was due. Rejected: counts prove the same and
  say less.
- **Trust the server's clock after a restart.** Rejected in review: a clock that stood still would give more time.
- **Tell people about each opening.** Rejected by the direction, and it would teach everyone to ignore it.
- **A switch that lets a church turn the history off, or show only roles.** Rejected: 0154 §5.
