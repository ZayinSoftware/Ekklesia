# 0156: Modules say what they know about people, and what they do with it

- Status: Accepted on the maintainer's approval of the pull request that adds it. Not built. The maintainer asked for it first on
  2026-12-28 (21:40 UTC), before any release gives modules calls for protected information.
- §1 amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built: a kind may say that its entries are kept like
  those about `sensitive` information, although its class would keep them for less. Contact details of adults do. Core refuses less than the
  class has.
- Date: 2026-12-28.
- Amended by [0157](0157-a-person-asks-once-and-every-module-answers.md) §3 (2026-12-31), once it is built: a fourth kind of subject for an Account, columns that
  only name one, the column a period counts from, which tasks are optional, and which fields are never about somebody else too (§2, §3).
- §2, §3, §4 and §8 amended by [0169](0169-young-people-serve-by-name.md) (2026-12-30), once it is built: `children`
  can also say `"serving"`, for young people who serve. Core then refuses every way out that has no setting of its
  own, and its search leaves out whoever isn't to be found. `true` stays refused after the safeguarding design is
  accepted, until a decision that builds a part of it.
- §2, §5 and §8 amended by [0171](0171-links-in-emails-without-an-account.md) (2026-12-30), once it is built: a module
  can declare that something ordinary is reached by a link in an email, without a permission of the reader's. Core has
  one use of its own that takes in `sensitive` answers, a guardian's, and no manifest can declare one.
- §2 amended by [0172](0172-a-printout-can-be-saved-as-an-open-pdf.md) (2026-12-30), once it is built: a task with the
  effect `export` can say that it makes a printout.
- §2 and §5 amended by [0174](0174-a-published-roster-can-have-a-public-page.md) (2026-12-30), once it is built: a
  task can have the effect `public`, for `personal` information and with a setting only.
- Carries out [0154](0154-privacy-is-a-property-of-the-platform.md) §3 and §14, and what
  [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §1, §3, §6 and §11 leave to a module's declaration.
- **Amends,** each once the part it belongs to is built:

  | Decision | What changes |
  | --- | --- |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §5 | A field names its **kind** of information. The class and the reading permission move from the field to the kind |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §8 | A record class also says where its records stand and whom they are about, and whether they can be about children |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §1, §3 | "Metadata stays visible" ends for one thing: a link that by itself says something `sensitive` or `safeguarding` about a person. A key's record then knows the person by a token, not by their id (§3) |
  | [0094](0094-module-runtime-authorization.md) | A route, a capability and a file also state what they give out (§5) |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §6 | A file about people belongs to a record on the map, and Core compares whoever gets named with that record before it delivers the file (§3) |
  | [0143](0143-modules-are-installed-from-the-dashboard.md) §9 | The review shows more (§8), and `externalConnections` says more (§6) |
  | [0143](0143-modules-are-installed-from-the-dashboard.md) §6 | Until the door opens, a module can still write its own tables, but calls for protected information are refused. They aren't held until then, and reads don't go on (§10) |
  | [0096](0096-relationship-grants-in-the-module-transaction.md) | That somebody belongs to a record class with sealed links never becomes a grant (§3) |

- **Leaves unchanged:** who may install and update (0163), who gets which permission (0076 to 0078), how entries are kept
  (0155), keys (0081), and every module that says nothing of this today.

## Context

Core has to know some things before it can record an opening: what kind of information it was, what it was opened for, and
whom it is about. A church has to know some before it installs a module: what it will hold about its people, why, and who
else gets it. And a person who asks must get an answer for a module that was removed long ago.

Today a module declares permissions, and with task 53 its encrypted fields, their classes, periods and exceptions. That
doesn't answer these questions. A phone number can be a field, but "is on the Sunday team" is none. A permission says who
may look, not what for.

**Three rules lead the design:**

- **One declaration, one place.** It stands in the manifest beside what is there. There is no privacy file, and nothing is
  said twice, because two places come to disagree.
- **What Core can check, it refuses. What it can't, it shows as the module's own word,** and never more than that.
- **Little for a module that holds nothing about people.** For those it is one line.

## Decision

### 1. One list of kinds

```jsonc
"data": {
  "kinds": [{
    "id": "contact-details",               // stays for good: entries hold it for up to ten years, or longer
    "name": "Contact details",             // what the person reads, at most 40 characters
    "dataClass": "personal",               // personal | sensitive | safeguarding
    "purpose": "So that the church can reach you",
    "optional": true,                      // may the person leave it out?
    "readPermission": "people.contact.view",
    "recordClass": "person"                // its period and its end (0081 §8)
  }]
}
```

- **The kind is the unit** of permission, of tasks, of entries and of what an answer may hold. Values that need different
  permissions, classes or periods are different kinds.
- **A kind needn't be a field.** Who is on a team, or who was there on Sunday, is a kind like a phone number. What it says
  about somebody decides its class (0155 §1), not how it is stored.
- **An id keeps its class and its record class for good,** up and down, from the first value stored or the first entry on. The keys and the
  entries' periods hang on both. Another class is another kind, with new fields and an upgrade step that moves the values. So a church can
  also go back to the version before. A version that failed before it stored anything binds nothing.
- **A field names its kind,** and nothing that the kind says already. What stays on the field: its id, its key scope, exact
  lookup, its table and column, and whether Core may search it (§4). **A storage bucket** with files about people names its kind too.
- A record class has the highest class of its kinds, and doesn't say it again.
- The permission must be one of the module's own, for reading, and at least at the class's minimum (0081 §1). A person who asks for their own
  information gets it by a call of its own, which comes with 0157.
- **A kind of another module** is written with its owner, `people:name`. A module lists those that its own answers can hold in
  `data.passesOn`, and only from modules it says it works with. It can't change what they are called or how they are classed.
  **What it stores of them is its own:** a copy in its table has a kind of its own, and a place in its map (§3). The kind says where it
  comes from, as `"copyOf": "people:name"`, and Core refuses a lower class than the original's.
- `public` and `operational` information has no kind. It isn't protected and isn't recorded (0155 §1).

### 2. Tasks

```jsonc
"tasks": [{
  "id": "see-contact-details",
  "name": "See contact details",           // the person reads this in their history, at most 60 characters
  "kinds": ["contact-details"],
  "effect": "show"                         // show | device | use | module | export | print | { "service": "example-mail" }
}]
```

- **Every release names a task** (0155 §6), and Core refuses one that isn't declared, or a kind that isn't in it. **A task gives
  no permission.** The kind's permission is asked for each time.
- **One task has one effect.** 0155 §3's word comes from it. If one task could show and also send, the module would have to say
  each time which it was, and nobody could check that.

  | Effect | Means | A person reads |
  | --- | --- | --- |
  | `show` | For somebody to look at | "Opened for Anna Example" |
  | `device` | Kept on a named device for a time (0155 §7) | "Made available on the check-in tablet" |
  | `use` | Used by the software, seen by nobody | "Used automatically" |
  | `module` | Given to another module that asked. Core adds which one | "Given to Roster, for Anna Example" |
  | `export`, `print` | Leaves as a file or on paper | "Exported a list with your name" |
  | `service` | Sent to a service from `externalConnections` (§6) | "Sent to Example Mail" |

- **Another module's kinds** can stand only in a task that is a new way out: `device`, `export`, `print` or a service. For looking, the
  owner's own entry already says for which module and whom it was (0155 §7). They can't be given on to a third module, which asks
  the owner itself.
- `device` is refused until Check-In's design is accepted, and so is the mark for a task for somebody's safety (0155 §11) until
  that of #202 is. **Such a mark skips only the limit on copying.** It saves its entry first like any other.
- An upgrade step needs no task. Its own id and description stand in the entry (0155 §7).

### 3. Whom something is about, and where it stands

```jsonc
"subjects": [
  { "type": "person", "is": "person-in-people" },
  { "type": "guest", "is": "own-person" },                                      // only this module knows them
  { "type": "household", "is": "group", "memberField": "person.household" }     // never a person by itself
],
"recordClasses": [{
  "id": "team-membership",                 // period, reason and end as in 0081 §8
  "children": false,                       // can records be about children?
  "tables": [{
    "table": "roster_team_member",
    "about": [{ "subject": "person", "column": "person_id", "kind": "team" }],  // that this row exists says "team"
    "columns": [{ "column": "team_id", "kind": "team", "name": "Team" }]        // what stands there readable
  }, {
    "table": "roster_team_note",
    "partOf": { "table": "roster_team_member", "column": "member_id" },         // belongs to a record above
    "files": [{ "bucket": "note-files", "column": "file_id", "kind": "team" }]  // the row that a stored file belongs to
  }]
}]
```

- **Core has to know which subject is a person,** for the references of 0155 §4. For a group, the call names the members it concerned.
  `memberField` is the field in which a person's record says which group they belong to.
- **The map** says in which table a record stands, whom it is about, which tables belong to it, and which readable columns say something
  about them. With it, 0157 can find, hand out and erase a person's records **when the module is gone.** Core refuses a field whose table
  isn't in the map, and a kind that stands nowhere.
  - `recordIdColumn` is needed where a field stands in the table. Elsewhere a row is found by whom it is about.
  - If a row names two people, a field says whose key it is under. A record class for records about one person can't have two.
- **Nothing drops out of the map unnoticed.**
  - A module with kinds also lists its tables that are about nobody, as `"aboutNobody": ["roster_setting"]`. A table that is in neither list
    is refused. So a forgotten one stops the author, and isn't found out when somebody asks for their information.
  - An update can't leave out a table or a column of the map that is still in the database.
  - **Both are checked without a database first,** from the package's own list of tables and its migrations: when the module is built, and
    before an update is offered. Before the module's code runs, Core compares with the tables that are really there. Whose table one is, its
    owner says (0153), and before that the longest matching name, removed modules included.
  - **Core takes over a new map only once the change is decided** (0143 §6). Until then it compares. Otherwise an update that failed and was
    undone would leave the old version refused, and the church without the module.
  - **Going back (0143 §7) isn't an update.** The older version starts with its smaller map, and Core keeps the fuller one for requests.
    After a restore that one may name a table which the restored database doesn't have (§10). That is no error.
- **What may stand readable:** ids, links, times, states and numbers that queries need, as 0081 §1 has it. A readable name, text or
  address isn't one of these. It is a field with an exception (0081 §5).
- **A link that says something `sensitive` by itself is sealed.** "Is in the recovery group", or "there is a pastoral note
  about this person", says it all without any text. 0081 leaves such links readable, so a stolen backup would show them.
  - **That a row exists is information too,** so `about` names its kind. Where that kind is `sensitive` or `safeguarding`, Core refuses a
    readable column. `about` then names a sealed field, and the module finds its rows by the field's lookup token.
  - **A record class is sealed as a whole, or not at all.** If one `about` in it is `sensitive` or `safeguarding`, Core refuses a readable one in all
    its tables. What may stand readable goes into another record class. Two tables of one class share a person's key, so a readable link in
    one would give away the sealed one in the other. **This too stays so for good,** from the first value stored.
  - **Every value in it also says that the link exists.** The phone number that somebody left for the recovery group is no ordinary phone
    number. So in such a record class
    - all its links have **one kind,** and Core refuses a second one. A kind has exactly one record class, so Core knows from the manifest
      alone which link comes with it, also where only kinds are named and no table: in a task, a `gives`, a cover and `disclose`. Whoever wants
      two links apart, with a permission each, makes two record classes;
    - Core refuses every kind of a lower class than the link's, whether on a field, a column or a file;
    - opening a value or a file takes the permission for the link's kind as well as for its own, and the entry names both. A task, a `gives`
      or a cover that names only the value's kind is refused;
    - the same goes for a row that the module finds itself, with a token: its `disclose` (0155 §1) names both;
    - Core's search finds nothing there (§4).
  - **Nor does it stand elsewhere, and nothing else leads there.** See "What a copied database shows of a sealed link", below.
  - **There is no exception.** With one, a module would need two queries for everything it finds by the link, and each change of mind
    would need every key of that class again.
  - A `sensitive` field that is empty for most people shows by that who has one. So it is sealed for everybody, also when it is empty,
    or stands in a record of its own. Core can't see this. The test kit looks for it.
- **A file belongs to a record, and has nobody of its own.** A bucket's kind says what a file is. Whom it is about says the row that holds its
  id, by the same map: `files` names the column, and the table is about somebody or part of a record that is.
  - **A file about several people** has a row for each of them in a table on the map. Whoever isn't in one isn't known to be in the file.
  - **Core compares before it delivers.** The answer's cover (§5) has to name everybody whom the map finds for this file, at that moment. This is
    more than Core can check for other answers, and it holds for sealed links too, by their tokens. If a row is about a group, the cover names
    the group as well, and Core compares that. Whether all its members are named stays the module's word.
  - **A file without a row goes to nobody, and is reported.** Core doesn't sweep it away like a file without its key (0081 §6): the author may have
    forgotten a column, or its row may be among what a restore lost. When it may be deleted is decided with 0157.
  - **With the module gone,** the same rows lead to its files. A file ends with its record: its key is destroyed and the object deleted. Under a
    legal hold both stay. If a file is about several and one of them is erased, their row goes, and somebody in the church decides about the
    file, because Ekklesia can't take a person out of a picture (0157).
  - **Until encrypted buckets are built (task 54), Core refuses a bucket with a kind, and `files`.** Before that nothing of Core's stands between a
    file and whoever fetches it. The column needs an index, which Core checks before an update is offered. An export has no place on the map:
    whom it is about stands in its own entry (0155 §1).
- `children: true` is refused until the safeguarding design (#202) is accepted. Leaving it `false` and storing children all the same is
  a defect. Core can't see it.

**What a copied database shows of a sealed link.** Rows can be put together by more than an id. So this holds for all of the
database at once, and for the names of the stored files:

- **No value leads to the person whose link it is.** Whatever stands in a row that belongs to such a link never stands in a row that names this
  person readable, or leads to one over others. Except for what everybody shares: the module, the kind, the class, the keys of a whole
  record class, versions, states and times. That means:
  - **Tables.** In a record class with such links nobody stands readable, whoever it is. So whoever wrote a note isn't there by their person id
    or Account either. The id of something that isn't one person, such as a group, a place or an event, may stand there. It leads to whoever
    is named at the group itself, such as its leader, and to nobody whose link is sealed.
  - **Keys.** The record of a subject's key holds a token in place of the id. Core makes it with a key of its own, for that module and record class
    and for nothing else. So every field and table of the record class finds the same key, and no other record class has the same token. The
    record of a record's or a file's key names the subject by that token or not at all.
  - **What wraps them.** Above a subject's key stands only the key of its record class. No key is one person's across kinds.
  - **What waits to be destroyed** is sealed, for every kind alike: whose it is, and which record class. Readable is only that something waits, since
    when, and whether a hold keeps it. Otherwise a single erasure in a small church would connect the token with the id, by the time or
    by rows that stand side by side, and under a legal hold for years. In the audit each destroyed key has a number of its own. What waits to
    be converted holds the token.
  - **Grants.** That somebody belongs to such a record class never becomes a grant (0096), because a grant names the Account, and the audit
    keeps it for years. The module decides that access itself, by the token. Nor does the id of such a record stand in an audit record that names
    an Account. Core refuses a grant whose scope or reference is such an id. One that is put together differently it can't recognise.
  - **Ids** of records and files are random, and never made from a person's id.
  - **The directory** of 0155 §4 has the id sealed. An entry has only the reference, and a request number that nothing but entries has.
- **What stays visible, and is allowed:**
  1. that somebody, not who, has three records in one record class, with their times and sizes;
  2. that somebody, not who, has all the entries under one reference, of every module, with kinds, tasks and times, and which entries were made
     in one request (0155 §3, §4);
  3. **the words for all this, and they mean something:** the names of the module, its tables, record classes, kinds and tasks, and which
     group, place or event an id stands for. So it is there to read that somebody, not who, is in the recovery group. Most of these words
     are in the module's package anyway, for everyone.
- **What can still be worked out: about some people that something sensitive is kept, and also what kind of thing it is.** No value leads
  there. But times do, the order in which rows stand, small numbers, sizes, and what somebody knows already. If somebody was put on a team
  at 14:05, and that row names them readable, then the entry from 14:05 may be theirs, and with it the reference of all their entries.
  One of those may say "Recovery group". So **whoever has the whole database can find out about some people that they are in the recovery
  group,** without any value that says so. Nobody can say about how many. It gets easier the more is recorded about somebody, and the
  smaller the church or the group is.
- **So this is the promise, and no more:** no readable link, no value that leads to the person, and no reading what stands in a sealed field,
  such as the text of a note. It isn't that nothing sensitive can be inferred. That is why it is called pseudonymous and never anonymous, and
  neither Ekklesia nor a module says more to a church or to a person. What helps against the rest is that nobody gets the whole
  database: backups are encrypted, and few people can reach the server
  ([who can reach what](../privacy/design-and-threat-model.md#1-who-can-reach-what)).
- **Erasing needs no readable link.** Core makes the token from the person's id with the installation's keys, also when the module is gone, and
  destroys exactly the keys that carry it.

### 4. Which fields Core may search

`"search": true` on a field lets Core's own search open it in memory (0155 §1). **A hit says more than the value: that this person has
such a record.** So what counts is everything that a hit says, not only the field's own class. Core refuses `search` unless

- its kind is `personal`. `sensitive` and `safeguarding` information never enters that memory;
- the kinds of `about` are `personal` too, at its table and at every table that one is part of, and **its record class has no sealed
  link.** In a record class with one nothing is searched, whatever the field would be elsewhere. Changing that takes a decision of its own;
- it stands under the key of a person, so that each hit is somebody who can be named in the entry;
- it stands in one column, and
- its records aren't about children.

**A hit is given out as all that it says.** The search's task lists the field's kind and those of `about`. Core asks for the permission for each of
them, and the entry names them all for everybody it found. So somebody who may read phone numbers, but not who is on a team, can't search
the team's phone numbers.

The review shows it, with what a hit says, because it is an exception to 0081 §12.

### 5. What each answer can give out

Routes, capabilities and files are registered in code, and what they give out is stated there:

```ts
routes.get("/people/:id", { permission: "people.contact.view", gives: ["contact-details"] }, async (context) => {
  // ...
  return context.answer(body, [{ person: { type: "person", id }, kinds: ["contact-details"] }]);
});
```

- **`gives` is a list of kinds or `"none"`.** In a module that has kinds or passes some on, leaving it out keeps the module from
  starting, and so does a kind that isn't in the manifest. A module without either says nothing for each route.
- A route that hands over a file or a page to print also says `as: "export"` or `as: "print"`. Without it, it shows.
- **Core refuses the opening already,** not only the answer, when a request opens a kind to `show`, `export` or `print` that its route doesn't
  list for that. In a capability its own `gives` counts, not that of the route that led to it. A job can't open anything to `show`. A file that
  a job prepared has its entry when it is fetched, too (0155 §7).
- **The cover is who and what, and Core finds the entries.** The module says whose information is in the answer, and which kinds. Core looks
  for a saved entry of this request for every one of these pairs.
  - An entry covers an answer only if its task's effect fits this way out. What was opened to `use` inside **never** covers showing it.
  - If one pair has no entry, the whole answer is thrown away (0155 §1). An answer about nobody has an empty list.
  - A capability returns its result the same way. Its entries, made for the asking module in this request, then cover what that module
    **shows** of the same people and kinds. For an export, a printout or a service it needs a task and an entry of its own (§2).
  - A module that builds the list from what it answers with is caught when it recorded Anna and forgot Ben. With the entries themselves as
    the cover, it would pass on what it got and notice nothing.
- **A change** to something that isn't sealed, such as adding somebody to a team, names the person, the kinds and "created", "changed" or
  "destroyed", in the module's own transaction (0155 §2).
- **For a file** Core also asks the map whom it is about (§3), and refuses a cover that leaves somebody out.
- A live channel is always `"none"` (0155 §7), so there is nothing to state.

The names of the calls are task 53's. These rules aren't open there.

### 6. Who else gets it

`externalConnections` keeps its id, name and purpose, and says more:

```jsonc
"externalConnections": [{
  "id": "example-mail", "name": "Example Mail", "purpose": "Sends the newsletter",
  "receives": ["contact-details"],         // kinds, own or passed on. Empty: nothing about a person
  "alsoLearns": "When somebody opens the message",
  "countries": ["CH"],                     // or "unknown"
  "keeps": "30 days",                      // or "unknown"
  "optional": true                         // does the module work without it?
}]
```

- **A task that sends to a service, and what that service receives, must agree.** Core refuses a manifest where they don't.
- "Unknown" is allowed, and shown as such. A guess isn't.
- **Core can't stop a connection that isn't listed,** because modules run inside its process (0084). The list is the module's word, and the
  Dashboard says so.

### 7. People in what others write and upload

A slide or an event can name somebody, though the module has no field for a person (0154 §3). So **every module of this manifest
version says where that can be,** or that it can't:

```jsonc
"content": [{
  "id": "slides",
  "name": "Slides and their pictures",
  "where": "Signage → Library",
  "notFor": "Prayer requests, health, or anything about children that isn't meant for everyone"
}]
```

- For Signage, Announcements and Calendar this is all they declare. Nothing changes for their routes, and no opening is recorded there, because
  nobody knows who is in it.
- `notFor` is shown to whoever writes there. A person's request lists `where`, and somebody looks (0157).
- `content` is required, and may be empty. Everything else here defaults to nothing.
- **Shown,** and never as more than it is: "This module says that it keeps no records about people."

### 8. What an update can't do quietly

The review before an install or an update (0143 §9) shows, in plain words and with what is new marked:

- a new kind, a kind of another module, or another purpose;
- **another permission for reading a kind,** with who holds it now. Otherwise an update could show health notes to everyone who sees teams.
  If the permission itself is new, the review says that nobody can read this kind until somebody is given it;
- a new task, another effect, or more kinds in one;
- a new service, or one that receives more, or that is no longer optional;
- a longer period, more that is searched, and more that is stored readable;
- another place where people can appear in content, and a table that is now said to be about nobody.

Whoever agrees is recorded with the list. If the purpose or a recipient changes, the review also says that the church's privacy notice has
to change, and that the people should learn of it first.

**Names outlive the module, and nobody can rewrite them:**

- An entry holds ids, and says which version of the words belongs to it. **Core keeps every name a module ever had here,** in a table that
  is only added to: a new row whenever the words differ, written before any of the module's code runs, an upgrade step included. So a
  history can be read when the module is gone. The table goes along in the history's copy off the server (0155 §11), or a restored
  history would hold ids that nobody can read.
- **Each kind's permission and class stand beside its name,** and a change of either makes a new row too. An audit record has room for one permission (0080 §2). Where an opening
  took two, for a value and its link (§3) or for a search (§4), the entry names every role that gave them, and the least ordinary
  way among them (a role, a grant, a relationship), but no permission: it would look as if one had been enough. Which ones were asked for is
  then found in this table, by the kinds and the version. It never says which grant, because a grant belongs to one Account, and the entry holds
  only a reference for who acted (0155 §5).
- **Beside it Core writes which version of each module really ran,** and whether it named a kind, once a change is decided (0143 §6). It does this for
  modules that declare nothing too. A version that was tried and undone has names, but never ran.
- **A person reads the words that were valid when it happened.** Renaming "See health notes" to "See profile" changes later entries only.
- **An id is never used for something else.** Once something was stored or recorded under it, Core refuses a kind that comes back with another
  class or record class, and a task that comes back with another effect. What was removed keeps its id, and removing the module changes nothing in this.

### 9. How far each promise goes

| | What |
| --- | --- |
| **Refused by Core** | A release without a declared task, kind or permission. An answer whose cover names a person or a kind without a saved entry. A file whose cover leaves out somebody whom its record names. A route that doesn't say what it gives. A table that is neither in the map nor said to be about nobody. A record class with sealed and readable links, with two kinds of sealed links, or with a kind of a lower class than its sealed link. An opening or a search without the permission for what the record's existence says. A manifest that contradicts itself. Search over what may not be searched, or in a record class with a sealed link |
| **Tested by the test kit** | An answer that holds somebody its cover leaves out. A grant or an audit record that leads to a sealed link. A value in a log, an error, a live update or a temporary file. A record that the map doesn't find, or that is left after erasing. An answer without `no-store` |
| **Shown as the module's word** | That a kind's class fits what it says, and what a record's existence says. Purposes, what a service learns and keeps, whether people appear in content, whether records are about children, that a table or a readable column says nothing about anybody |
| **Not promised** | That whoever has the whole database can't work out something sensitive about anybody from words, times and numbers (§3) |
| **Not possible while modules run in Core's process** (0084) | To notice a harmful module that opens a connection it doesn't list, or names the wrong person |

- **A name can be misleading.** Core can't tell that "See profile" opens a health note. The kind's class and the review are what helps, and for
  first-party modules the pull request.
- Nothing here makes it easier to install a module, whatever it says about itself (0154 §5).

### 10. Which manifest version, and what older modules do

- **It comes with `data`,** in one manifest version, so that no module changes its manifest twice: version 11 if no released Core reads that
  yet, otherwise 12. Version 11 is planned for 0.2.15 without it, so 12 is likely.
- **Older versions load as before.** They have no call that opens protected information, so there is nothing to record. The Dashboard says
  about them "doesn't say whether it knows anything about people", and never "knows nothing".
- **A module that has held information about people can't become silent again.** Once Core's mark for its first record is set (0154 §5), Core
  doesn't start a version of it with an older manifest, whether as an update or by going back. Until then a church can go back to such a
  version.
- **An update that fails leaves no mark, because nothing happened that would need one.** Core refuses every call for protected information until all
  modules have started and the change is decided (0143 §6): storing, changing, opening, giving out, destroying, and asking for a token.
  Such work belongs in a job, which begins when the door is open. An upgrade step begins after the decision too (0155 §7). So an undo never
  takes back a record, an entry or something that has already left, and the version before starts with the marks there were. These calls are
  refused at every start, not only after an update, and not held until the door opens. So an author finds it the first time.
- **After a restore, the old backup isn't the only witness.** Before any module starts, Core brings together the marks, the maps and the names from
  everything that survived and can be verified: the restored database, the copy off the server, and what was saved before the restore
  (0155 §11). A mark in any of them counts, and so does the fuller map.

  | What survived says about a module | Its version with an older manifest |
  | --- | --- |
  | There is a mark, in any of it | **Isn't started** |
  | No mark, but the last version known to have run named a kind | **Isn't started.** Nothing proves that its first record wasn't among what was lost |
  | The histories contradict each other, or one that should be there can't be read | **Isn't started** if any of them says one of these two. Until it is settled nothing protected is opened anyway (0155 §11) |
  | None of this, as with Signage | Starts, also while something can't be read |

  - What ran stands in Core's own list (§8). If what survived has a version's names and doesn't say whether it ran, it counts as if it had.
  - **Why the last line is safe:** the restored database has nothing that such a module could have stored as a kind since, and files without
    a row stay closed (§3).
  - **What can't be known** is said: a module may have named its first kind only in the time that was lost, with no trace anywhere. The restore's
    report lists every module that started because nothing was found. When a copy turns up later, it is compared, and a module that it
    contradicts is stopped in that version.
  - A module that isn't started keeps its data and stops no other. The church installs a version that says what it holds.
  - The exceptions for setup are over after a restore in every case (0154 §5). That is about people giving themselves access, not about which
    version starts.
- 0157 adds functions for a copy, an erasure and a restriction. They are code and not in the manifest. From the release that has them, Core
  doesn't start a module that has kinds and lacks them.
- **No real person's information goes in because of this.** The four gates (0154 §16) stay.

## What is built, in which order

| Slice of task 53 | From this decision |
| --- | --- |
| 53a | The manifest version, every check of §1 to §4, §6 and §7, and the review of §8 |
| 51 or 53b | What waits to be destroyed is sealed |
| 53b | Sealed links: the token as the key's subject, written with the value |
| 53c | The table of names with permissions and classes, which version ran, entries for openings that took two permissions, and the entries' own request number. The marks and the maps go into the copy with them, and one function brings together what survived a restore. The copy itself comes with Stage 2.5b |
| 53d | §2 and §5 in the calls, both kinds where a record's existence is sensitive (§3), the refusal until the door is open, the refusal of grants, and the test kit. The first release with any call has 53c too |
| 53e | §4 in the search: what a hit says, and its permissions |
| 54 | Files: `files`, the comparison before delivery, and the test with a removed module |
| 48a | What the map is for (0157). Finding a household's members with the module gone means opening that field for everybody, which is slow and rare |

Signage, Announcements and Calendar move to the version at their own next occasion, each in a small pull request. The template gets one
example: a record with one encrypted field, one task, and an answer with its cover.

## What has to be shown

- For every rule above that says "refuses", a manifest or a module that breaks it is refused, with a message that names the place.
- An answer about Anna and Ben with an entry for Anna doesn't leave. Nor does one that rests on an entry for `use`, on another request's, or on
  another kind's. A route declared `"none"` can't open anything to show.
- A module is removed, and Core finds every record of an invented person by the map alone, as many as the module found itself.
- A module with a table that it doesn't name, and an update that leaves one out, are refused before they are offered. If such a version gets
  as far as its start, it is undone.
- **Whatever fails, the version before starts again:** after an update that changed only the map, and after one whose start tries to store and to
  open something protected, itself or through another module. That one leaves no mark, no entry and no record.
- **The first record is lost with the server, and an earlier backup is restored:** once after the mark was copied, once when only the kind's name
  was, and once with nothing copied. In the first two the version with the older manifest isn't started. In the third it is, and the
  report names it. Signage starts in all three. Then the same with two copies that contradict each other, and with one that can't be
  read at first and turns up later, after an update that was undone, and after going back before there was a record.
- An update that only changes a kind's permission shows that, with who could read it from then on.
- **Nothing leads from a sealed link to whose it is.** An invented person has such links in two tables and two fields of one record class, in a
  second record class, under a record's key, and later with a file. They have ordinary records with a readable id in another record class of
  the same module, an Account, a grant, an erasure that waits for a legal hold, and a conversion that is half done. They also changed one of
  these records themselves. The test takes the whole dump and the names of the files, starts at each of these links, and follows every equal
  value from row to row, except those that §3 says everybody shares. It may reach a group and its leader. It never reaches this person's id,
  name, address or Account. It does find that the records of one record class belong together, and not that the two classes do.
- **What the words and times give away is tried, and not assumed.** An invented church, a large one and one of forty people, with months of
  ordinary use and names that mean something: a recovery group, a grief group with three members, pastoral notes, tasks like "See who is in
  the recovery group". The same people are on teams, at events and in the history. Whoever tries has the dump, the names of the files and the
  modules' packages, and nothing else.
  - Everything readable in a row that belongs to a sealed link is listed with what it says, the words included. The list is what §3 names. Anything
    new in it fails the test until §3's list is decided again.
  - By equal values and words alone, nobody is named.
  - Then times, order, numbers and sizes are used too, and it is counted for how many people the attempt finds that something sensitive is kept,
    and for how many what kind. **Zero isn't expected.** The method and the numbers stand in the guide for authors, and are made again
    whenever the list changes.
- A record class with one sealed and one readable link is refused, and so is one with two kinds of sealed links, and making one sealed that
  has stored something.
- **A harmless field beside a sensitive link.** A recovery group's record class has a phone number, in the table with the link and in one that is part
  of it. Declared `personal` it is refused, and so is `search` on it with any class. Declared `sensitive`, somebody who may read it, but not
  who is in the group, gets it by no way: not by opening, by a token, by a file or by a capability. With both permissions the entry names both
  kinds, and an answer whose cover names only the phone number doesn't leave. From the entry and the table of names it can be told later which
  two permissions were asked for, also after an update that changed one.
- **A search in an ordinary record class whose link has a permission of its own:** without that permission the search is refused, in the same way
  whether the number exists or not. With it, the entry names both kinds for everybody found.
- Erasing that person with the module gone destroys exactly their keys, and nobody else's.
- **A module with files is removed** (task 54). Core finds every one of a person's files by the map, also one about three people, also after going back to a
  version with a smaller map. Each ends or stays as its record and a legal hold say. A file without a row, a cover that forgets one of the three,
  and a file restored without its database row are delivered to nobody.
- A module comes back with one kind renamed, one with another class and one task with another effect: the history reads as before, and the last
  two are refused. An upgrade step's entries have their names too.
- After a restore, an entry that came back from the copy still has its names.
- A module that has held a record isn't started in a version with an older manifest.
- Any other module of version 8 to 11 starts and works as before, and the Dashboard doesn't say that it knows nothing about people.

## Consequences

- A module author writes more, once: a kind for each sort of information, a task for each use, a map. In return Core records, refuses and
  answers requests by itself.
- **Roster and People declare differently from what they planned:** the permission stands on the kind, and "who is on which team" is a
  kind with a map.
- A pastoral module can't leave readable links from notes to people. Finding them by token costs an extra column. It decides by itself who
  sees something for belonging to such a group, and can't use grants for that. Nothing in such a record class can be searched by Core, not
  even a phone number, and everything in it is at least `sensitive`. A person's ordinary phone number stays in People.
- The church sees one page for each module with what it knows about people, why, for how long, and who else gets it. That is also what
  its privacy notice is put together from. The church reviews it. Ekklesia doesn't claim that it is complete.

## Alternatives

- **A privacy file beside the manifest.** Rejected: a second list that would disagree with the first, and that Core couldn't use to refuse.
- **Class and permission on each field.** Task 53's first form. Rejected: information that isn't a field would have neither, and an entry would
  say "phone number, mobile number, second number" where a person wants "contact details".
- **A free text for what a task does.** Rejected: Core couldn't choose the right word, and "sent to" would depend on somebody's wording.
- **Give the entries themselves as the cover.** Rejected: easier to get right by accident, so it would hide a forgotten person.
- **Routes in the manifest.** Rejected: they are registered in code today, a second list could disagree, and a church can't judge forty routes.
  It can judge kinds and tasks.
- **Scan content for names.** Rejected: 0154 §3. It would be wrong often, and a promise that can't be kept.
- **Leave every link readable,** as 0081 has it. Rejected for `sensitive` ones: the link is the information.
- **Let a church allow such a link by an exception,** as for a field. That was the first draft. Rejected: it costs more than sealing always.
- **Seal the words too:** module, kind and task in the entries about sensitive information, and the names of groups. Not now, because it would hide
  little. The class has to stay readable for the periods. The module's own row from the same moment stands in a table whose name says what it
  is, and that name can't be sealed. A group's name is often on the church's website. So the limit is stated instead (§3). It comes back if the
  attempt above, the review from outside or the lawyer shows that it is needed.
- **Several kinds of sealed links in one record class,** all of which an opening would then take. Rejected: the entry would say about Anna what is
  only true of whoever wrote the note.
- **Decide about search by the field's class alone.** An earlier draft. Rejected: in a recovery group's records a hit on a harmless field says the
  sensitive thing.
- **Let a module store protected information while it starts, and forget the mark if the update fails.** An earlier draft. Rejected: then an entry
  or something sent could outlive the record that it was about.
- **After a restore, believe only the restored database's marks.** An earlier draft. Rejected: an old backup can't know what came after it.
- **Raise a kind's class under the same id.** Rejected: its keys and the periods of its entries hang on the class, and going back to the
  version before would be refused.
- **Show a kind's present name in old entries.** Rejected: an update could then make a history look harmless.

## For the maintainer

Approving this decision also approves one rule that is stricter than 0081: **a link that says something sensitive about a person never
stands readable** (§3). It costs a pastoral or groups module some work, and nothing that exists today.

It has a limit. Whoever has the whole database can't read whom such a link is about. But by comparing times and names they can work out for some
people that something sensitive is kept about them, and what kind of thing, such as that they are in the recovery group. The text of a note
stays encrypted.
