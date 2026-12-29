# 0156: Modules say what they know about people, and what they do with it

- Status: Accepted on the maintainer's approval of the pull request that adds it. Not built. The maintainer asked for it first on
  2026-12-28 (21:40 UTC), before any release gives modules calls for protected information.
- Date: 2026-12-28.
- Carries out [0154](0154-privacy-is-a-property-of-the-platform.md) §3 and §14, and what
  [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §1, §3, §6 and §11 leave to a module's declaration.
- **Amends,** each once the part it belongs to is built:

  | Decision | What changes |
  | --- | --- |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §5 | A field names its **kind** of information. The class and the reading permission move from the field to the kind |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §8 | A record class also says where its records stand and whom they are about, and whether they can be about children |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §1, §3 | "Metadata stays visible" ends for one thing: a link that by itself says something `sensitive` or `safeguarding` about a person. A key's record then knows the person by a token, not by their id (§3) |
  | [0094](0094-module-runtime-authorization.md) | A route, a capability and a file also state what they give out (§5) |
  | [0143](0143-modules-are-installed-from-the-dashboard.md) §9 | The review shows more (§8), and `externalConnections` says more (§6) |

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
    "partOf": { "table": "roster_team_member", "column": "member_id" }          // belongs to a record above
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
- **What may stand readable:** ids, links, times, states and numbers that queries need, as 0081 §1 has it. A readable name, text or
  address isn't one of these. It is a field with an exception (0081 §5).
- **A link that says something `sensitive` by itself is sealed.** "Is in the recovery group", or "there is a pastoral note
  about this person", says it all without any text. 0081 leaves such links readable, so a stolen backup would show them.
  - **That a row exists is information too,** so `about` names its kind. Where that kind is `sensitive` or `safeguarding`, Core refuses a
    readable column. `about` then names a sealed field, and the module finds its rows by the field's lookup token.
  - **Nor does it stand elsewhere:** the key's own record holds the token instead of the person's id, and the directory of 0155 §4 has it
    sealed.
  - **What a stolen database still shows:** that some unknown person has three such records. Tokens are made for each field (0081 §5), so they
    lead to no other table.
  - **There is no exception.** With one, a module would need two queries for everything it finds by the link, and each change of mind
    would need every key of that class again.
  - A `sensitive` field that is empty for most people shows by that who has one. So it is sealed for everybody, also when it is empty,
    or stands in a record of its own. Core can't see this. The test kit looks for it.
- `children: true` is refused until the safeguarding design (#202) is accepted. Leaving it `false` and storing children all the same is
  a defect. Core can't see it.

### 4. Which fields Core may search

`"search": true` on a field lets Core's own search open it in memory (0155 §1). Core refuses it unless

- its kind is `personal`. `sensitive` and `safeguarding` information never enters that memory;
- it stands under the key of a person, so that each hit is somebody who can be named in the entry;
- it stands in one column, and
- its records aren't about children.

The review shows it, because it is an exception to 0081 §12.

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
- **A person reads the words that were valid when it happened.** Renaming "See health notes" to "See profile" changes later entries only.
- **An id is never used for something else.** Once something was stored or recorded under it, Core refuses a kind that comes back with another
  class or record class, and a task that comes back with another effect. What was removed keeps its id, and removing the module changes nothing in this.

### 9. How far each promise goes

| | What |
| --- | --- |
| **Refused by Core** | A release without a declared task, kind or permission. An answer whose cover names a person or a kind without a saved entry. A route that doesn't say what it gives. A table that is neither in the map nor said to be about nobody. A manifest that contradicts itself. Search over what may not be searched |
| **Tested by the test kit** | An answer that holds somebody its cover leaves out. A value in a log, an error, a live update or a temporary file. A record that the map doesn't find, or that is left after erasing. An answer without `no-store` |
| **Shown as the module's word** | Purposes, what a service learns and keeps, whether people appear in content, whether records are about children, that a table or a readable column says nothing about anybody |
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
  version. For this rule only:
  - **the mark counts once the change during which it was set is decided.** A module may write its own tables as it starts (0143 §6), so it
    can store its first record there, and then its start or another module's fails. The undo brings back the old tables, which hold
    nothing new, and the old version has to start. An upgrade step begins only after the decision (0155 §7);
  - **after a restore, the module's own mark in the restored database counts.** That a restored installation is never new (0154 §5) ends the
    exceptions for setup, and says nothing about one module. Otherwise Signage couldn't start after any restore.

  The exceptions of 0154 §5 stay over in both cases.
- 0157 adds functions for a copy, an erasure and a restriction. They are code and not in the manifest. From the release that has them, Core
  doesn't start a module that has kinds and lacks them.
- **No real person's information goes in because of this.** The four gates (0154 §16) stay.

## What is built, in which order

| Slice of task 53 | From this decision |
| --- | --- |
| 53a | The manifest version, every check of §1 to §4, §6 and §7, and the review of §8 |
| 53b | Sealed links: the token as the key's subject, and written with the value |
| 53c | The table of names |
| 53d | §2 and §5 in the calls, and the test kit. The first release with any call has 53c too |
| 53e | §4 in the search |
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
- **Whatever fails, the version before starts again:** after an update that changed only the map, after one whose start stored the first
  record, and after a restore with modules that declare nothing.
- An update that only changes a kind's permission shows that, with who could read it from then on.
- A dump of the whole database, with a `sensitive` link in it, shows nowhere whom it is about: not in the module's tables, the keys' records,
  the directory or the entries, and not by putting them together.
- A module comes back with one kind renamed, one with another class and one task with another effect: the history reads as before, and the last
  two are refused. An upgrade step's entries have their names too.
- After a restore, an entry that came back from the copy still has its names.
- A module that has held a record isn't started in a version with an older manifest, and its setup exceptions don't come back.
- Any other module of version 8 to 11 starts and works as before, and the Dashboard doesn't say that it knows nothing about people.

## Consequences

- A module author writes more, once: a kind for each sort of information, a task for each use, a map. In return Core records, refuses and
  answers requests by itself.
- **Roster and People declare differently from what they planned:** the permission stands on the kind, and "who is on which team" is a
  kind with a map.
- A pastoral module can't leave readable links from notes to people. Finding them by token costs an extra column.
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
- **Raise a kind's class under the same id.** Rejected: its keys and the periods of its entries hang on the class, and going back to the
  version before would be refused.
- **Show a kind's present name in old entries.** Rejected: an update could then make a history look harmless.

## For the maintainer

Approving this decision also approves one rule that is stricter than 0081: **a link that says something sensitive about a person never
stands readable** (§3). It costs a pastoral or groups module some work, and nothing that exists today.
