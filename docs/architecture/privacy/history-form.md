# How names end and events stay

The exact form behind [ADR 0157 §12](../decisions/0157-a-person-asks-once-and-every-module-answers.md#12-the-history-entries-stay-names-end), for slices
43a and 43. **Accepted with that ADR. Nothing of it is built.** It builds on the months' statements that
[0155 §10](../decisions/0155-every-opening-is-recorded-and-people-can-see-it.md) already has, and on the form of an entry as Core writes it today. What an entry's
line keeps can still change while 43a is built. After the first month was closed it can't: each form that was ever used has to be verifiable for good.

| The maintainer's condition | What keeps it |
| --- | --- |
| By itself, under one fixed rule. Nobody can choose an entry | The period is chained when the entry is made. The function that ends entries takes no argument |
| A legal hold stops it | What a hold covers stays whole. The function reads the register of holds itself |
| The event can still be verified | Its line is in the month's list, which was sealed while every name was still there |
| A short period doesn't show through a long one | An entry has one period. The exact time and the order end with it |
| It can be shown that names ended by the rule, and not early | Two statements, one from when the month closed and one from when it ended. Missing without the second is a finding, on every later day too |

## An entry

As today ([0080](../decisions/0080-security-audit.md) §2 and §6): one record, whole, hashed and linked. New is only:

- **`retentionPeriod`,** so that the entry itself says when it ends;
- **`random`,** 122 random bits. Today's entries have the same in their `id`, which goes with them;
- **`shownLike`,** the strictest class of all the kinds that its task *may* open or change by the manifest of that moment, whatever it did open. A kind that 0162 marks counts as `sensitive`. It says who may read the entry in full (below), and nothing about how long it is kept. It ends with the entry and isn't in its line;
- **one period for each entry.** What is opened in one go and falls under two periods, such as a household and a pastoral note, is written as two entries.
  - They are saved together or not at all.
  - Each has the kinds, the people and their number that fall under its own period, and names only the permission, the roles and the way that these kinds
    needed. Nothing in it says that there is another, but for the number of the request that both carry until they end.
  - The same goes for a change, for a refusal, and for an answer that was lost.

**Who reads an entry in full goes by its task, and not by what was opened** ([0080 §9](../decisions/0080-security-audit.md)). Otherwise the split would tell what it is meant to hide. Of a household and a pastoral note, the first entry would stand there in full, "14:05, this pastor, Anna", and beside it one that is redacted: so Anna has a note. And an entry about Bob in full, from the same page, would say that he has none. So:

- every entry of a task that may open something `sensitive` is redacted for whoever reads the audit without the permission for it, whether there was something or not. Those of a task that may open something under `safeguarding` aren't shown to them at all;
- what they see of it is who, when, how it ended, and `shownLike`: "something from a page that can open sensitive information". Not the permission, its level or
  the `retentionClass`, which 0080 §9 shows of other entries. Of Anna's opening these would name the notes, and of Bob's not;
- to them the entries of one opening are **one,** with one time, also in counts and exports;
  - *a known limit:* a page that asks twice makes two openings. For Anna there are two entries then, and for Bob one, because the second question opened
    nothing. Core can't know that they belong together, and guessing would hide openings that really were two. So whoever reads redacted can see that
    somebody had something at 14:05, and never whom. 0080 §9 promises no more than that;
- a person sees the entries about themselves as before (0155 §8).

*The price:* administrators see fewer openings with names in them. Whoever needs those has the permission for it.

**An entry that names nobody, and leads to none that ends,** never ends and stays whole: that Core found another version of a module when it started, a
checkpoint, a statement. One that names nobody but has the number of a request or a pointer, such as "this answer was lost" or the result of a module's
update, ends together with what it belongs to. Otherwise it would keep the time that the other one lost.

- *A known limit:* what Core found at that start still has its time. With the line "somebody asked for an update of this module in this month" it mostly
  tells when that was. It leads to nobody by itself, and there are few administrators in any month.

## Its line

One function of Core's makes it from the entry, always the same way:

- the **month**, and no day or time;
- **for whatever is about people's information,** so an opening, a change, a refusal, an answer that was lost, and a person's request with what came of it:
  `source`, `category`, `action`, `actionVersion`, `outcome`, `reasonCode`, `retentionClass`, `retentionPeriod`, what it was for in general (shown, exported,
  sent), whether it was about **one person, up to ten, or more,** and `actor.kind`. **This list is everything.** The rules below about who, what it was done to and
  `metadata` add nothing to it, and a test compares the line with exactly these fields. If the action's own name has the module in it, the line has Core's word
  for it: opened, changed, refused;
  - So there is nothing in it that leads to a module: neither its id, nor the `kinds`, because one module declares each of them and Core keeps the list of
    whose they are (0156 §1), nor a target, which is the module, nor a task, a step, a permission, or the number of a module's own words. How sensitive it
    was stays: `retentionClass` says `personal` or `sensitive`;
  - few people have a module or a task, the longer entry of the same moment has the same one, and the entries about permissions say who that was;
- **for everything else,** the same and what follows. First `moduleId`, `authority`, `permissionId` and `protectionLevel`;
- **who, as a kind only** (from here on again only for everything else)**:** `actor.kind`, so an Account, a device, a module, the system or an operator. `actor.id` only for a module, the system or
  the database, which is a program's name;
- **what it was done to, as a kind only:** `target.kind`. `target.id` only for a role, a permission, a module, its configuration, the installation and the
  audit;
- **`metadata`:** numbers, yes or no, fixed words, and names of things in the software, such as versions and checksums. The action says which fields these
  are, and a test fails for one without an answer. What a module records itself (no module can yet): every id counts as leading to somebody.

**Not in it, and gone with the entry:** the exact time, `id`, `random`, `idempotencyKey`, `correlationId`, `causedBy`, every Account, reference, session,
network, scope and role of whoever acted, and every free text. Also whatever says the time or the place in the order in another way: when a role or a
permission runs out, the numbers that two steps of one change share (`requestId`, `attemptId`, `changeId`, `jobId`, `pairingRequestId`, `revision` and
`fromRevision`), and how far the chain was when somebody exported it. One pointer stays: that of `audit.gap.acknowledge`, which says which restore was
acknowledged. It leads to an entry that names nobody.

## The month's list

**When a month closes,** Core makes the lines of all its entries, for each period apart. It sorts them by their bytes, and equal ones stand once with their
number. Then it seals the statement of 0155 §10, with for each period: how many entries, and
`SHA-256(UTF-8("ekklesia.security-audit.month.v1\n" + list))`. The next signed checkpoint covers it. List and statement go to every place.

- The list says nothing about the order, and no line has the number of its entry. That is on purpose.
- As long as an entry is there, its line can be made again and compared. Afterwards the list is checked against its sum.
- Sign-ins end after 90 days, by the day (0155 §10). Their lines have the month too, because it has always closed before the first of them ends.

## How a group ends

A group is one month and one period. This runs by itself, each night, and every step can be repeated if the server dies in between:

1. **Is it due?** Its month's statement is signed and in every place, and the period is over by the confirmed time (0155 §11).
2. **Is it all there?** The entries that are there and those that ended before make the number of the first statement. **If one is missing, that goes into
   the second statement and stays a finding for good.** It doesn't become right because the period is over by now.
3. **What a hold covers** stays in the database as it is. In the places it is written anew, under a new key, and read back from each.
4. **In one transaction:** the other entries go, their links lose the id, the class and the times, and the second statement is sealed: which group, how many
   ended, how many stay and for which holds, how many were missing, and by which confirmed time.
5. **Only when that statement is in every place** is the group's old key destroyed, which is an entry in the ledger of destroyed keys (0083).
6. **At night the part of the table is written anew** (below). Until then, and until no backup has the old key any more, the names count as *pending* and not
   as gone (0157 §8).

When a hold is released, the same runs once more for what it covered.

**One key for a group can't do both,** and that is why no. 3 is there: a copy in a place can't be altered. If the key is destroyed, the held entries are
lost there too. If it is kept, the others can still be read. In no copy do due and held entries share a key after their group has ended.

**After a restore from an older backup** the entries are there again. The statements in the places say which groups had ended, and they end again, before
anybody can sign in, without asking. The old keys are on the list of destroyed ones.

## What the verifier says

| What it looks at | Must be true | Otherwise |
| --- | --- | --- |
| An entry that is there | Its hash fits its link, and its line is in the month's list | **Altered** |
| A month's list | Its sum and its number are those of the first statement | **Altered** |
| A group, on any day | Entries that are there, and those that ended by a second statement, make the number of the first | **Missing before its time.** Also when the group's day has passed: only a statement ends anything |
| A second statement | The checkpoint that covers it is later than the month's end and the period. Each hold in it is in the register. It says "none missing" | **Ended too early,** or **something was gone before** |
| Cleared links of a month | As many as ended by the statements | **Missing** |
| A hold | It says how many entries of each group it covers, and they are there | **Missing** |

## Where it stands

The entries and the list of whom each is about are divided into one part for each period: 90 days, 1, 3, 7 and 10 years, and *not decided*. No statistics
are kept of the columns with ids. The API's login reads them and writes nothing; only the function that appends does.

A step that is repeated after a crash is still recorded once. PostgreSQL can keep `idempotencyKey` unique only within one part, and a repeated step can have
another period by then. So for an entry with such a key the function takes a lock on the key and looks in every part first. Few entries have one. **An entry
that is one of two for the same opening has none, or its period is part of it.** Otherwise the second would be taken for a repetition and dropped.

**Tried** with 3.65 million invented entries of ten years, for a table that held only the names (462 MB):

| | |
| --- | --- |
| Ending one month, 30,000 entries | 0.7 s |
| Writing the part anew | 2.2 s. After that the ended names are in no file, and the others are still there |
| Meanwhile recording something with another period | 0.09 s |
| Meanwhile recording something with the same period | It waited 1.7 s. An opening waits 10 s at most |

With whole entries the parts are larger, so before anything ends it is measured again, also with ten times as many (task 43).

## Entries that exist already

**Form 1,** which the released versions write, ends the same way, by the periods that 0080 §8 names as its defaults. Its `id` is random and part of what was
hashed. So once the id is gone from the entry, from its link and from every pointer, nobody can try names against the hash that stays. An export that
somebody made earlier has whatever was in it then.

## Core's own rows

Who created a role, gave a permission or approved a device stands in the row of that role, permission or device as well, today without any period. So the
same run empties those columns when the entry that says the same has ended ([0157
§12](../decisions/0157-a-person-asks-once-and-every-module-answers.md#12-the-history-entries-stay-names-end)).

## What Core itself reads back

Some of Core's code asks old entries for something that is still in force: mail for its last change of the settings, the signer for registered keys and
acknowledged restores, the verifier for when each role and device was made. Once entries end, each of these gets a row of its own, and the history only
says that it happened ([#468](https://github.com/ZayinSoftware/Ekklesia/issues/468)). Otherwise an installation would stop sending mail seven years after its
last change. That comes with 43, before anything ends.

## What is built when

- **43a,** before the first opening is recorded: the three new fields, one period for each entry, what each action's line keeps, tests. Nothing ends yet, and
  no month is closed.
- **53c** then adds only the actions about openings, the directories and what records them.
- **44** then shows entries by `shownLike`.
- **43,** after the register of holds (47): the parts of the tables, the lists, both statements, the function that ends a group, the keys in the places, the
  verifier, the confirmed time, Core's own rows, and what Core reads back.

## What was tried

A [small program](../decisions/0157-a-person-asks-once-and-every-module-answers.md#what-was-tried) with an invented church went through all of it: a group with
holds on some of its entries, one hold released and then the other, the server killed after each of 90 steps and then going on or being restored from an
older backup, and nine ways of cheating. ADR 0157 has the results. Two more programs guess names from what is kept, one entry beside another and everything together. Both stay in the repository's tests with 43a, and every later change of a line or of a period has to pass them.
