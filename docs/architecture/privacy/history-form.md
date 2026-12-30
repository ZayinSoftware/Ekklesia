# The form of an entry whose names end

The exact form behind [ADR 0157 §12](../decisions/0157-a-person-asks-once-and-every-module-answers.md#12-the-history-entries-stay-names-end), for slice 43a.
**Proposed with that ADR. Nothing of it is built.** It was checked against the 109 actions that Core records in what is written so far, and on
PostgreSQL 18.4. A field can still move from one side to the other while 43a is built, if the three conditions hold as before. After its release it can't:
each form that was ever used has to be verifiable for good.

| The maintainer's condition | What keeps it |
| --- | --- |
| By itself, under one fixed rule. Nobody can choose an entry | The period is chained when the entry is made. The function that ends names takes no argument |
| A legal hold stops it | Names under a hold stay where they are. The function reads the register of holds itself |
| The event can still be verified | The chain covers only *what happened*, with one digest over *who*. Nothing in it ever changes |

## What happened: chained, for good

`id`, form 2, `source`, `moduleId`, `category`, `action`, `actionVersion`, `outcome`, `reasonCode`, `authority`, `permissionId`, `protectionLevel`,
`occurredAt`, `retentionClass`, `retentionPeriod`, `idempotencyKey`, and:

- **who, as a kind only:** `actor.kind`, so an Account, a device, a module, the system or an operator. `actor.id` only for a module, the system or
  the database, which is a program's name;
- **what it was done to, as a kind only:** `target.kind`. `target.id` only for a role, a permission, a module, its configuration, the installation and the
  audit;
- **`metadata`:** numbers, yes or no, fixed words, and names of things in the software, such as versions, checksums, keys, tasks and kinds;
- **`people`,** how many, and **`kinds`,** all kinds of information together, without who had which;
- **`who`,** the digest, or nothing if there is nothing on the other side.

## Who: beside it, ends as a whole

`actor.id` for an Account, a device or an operator, `actor.reference`, `actor.roles`, `actorSessionId`, `operatorLabel`, `operatorSystemUser`,
`subjectAccountId`, `clientNetwork`, `clientKind`, `scope` (it can be a team's id), `correlationId`, `causedBy`, `target.id` for an Account, a grant, an
assignment, an invitation, a request, a device or a pairing, every field of `metadata` that the action marks as leading to somebody, each person's
reference with their kinds, and `random`, 122 random bits.

- **Which side a field is on isn't the caller's choice.** The database function has the fixed fields and the kinds of target built in. For `metadata` the
  action says it, and a test fails for an identifier without an answer. The same test looks at how an action makes its `idempotencyKey`, because that
  stays: it never has an id in it that leads to somebody.
- **What a module records itself** (no module can yet): every id counts as leading to somebody.
- **One pointer stays:** the `causedBy` of `audit.gap.acknowledge`. It says which restore was acknowledged, and signing goes on only with it. It leads to
  an entry about the audit, made by the system, and to nobody.

## The digest

`SHA-256(UTF-8("ekklesia.security-audit.who.v1\n" + list))`. The list is the JSON of `[[field, value], …]`, both always text, ordered by the field's bytes,
without spaces. A field without a value is left out. There is one pair for each field above, `metadata.<name>` for each one marked, and
`about.<reference>` with the kinds, ordered and joined by commas, for each person.

The database computes it when the entry is written, and the verifier does in TypeScript. **Tried:** all 1,112,063 characters that PostgreSQL can hold are
written alike on both sides, and 2,000 invented lists gave the same digest.

## Where it stands

Two tables beside the entry: one row for each entry, and one for each person it is about. **Each has one part for each period:** 90 days, 1, 3, 7 and 10
years, and *not decided*. No statistics are kept of these columns. The API's login reads them and writes nothing; only the function that appends does.

When names end, the function deletes what is due, and at night that one part is written anew, the way the two tables of keys already go (0167 §10). Until
that is done they count as *pending*, like an erasure (0157 §8). What is under a hold isn't deleted. **Tried** with 3.65 million entries of ten years, 462 MB:

| | |
| --- | --- |
| Ending one month, 30,000 entries | 0.7 s |
| Writing the part anew | 2.2 s. After that the ended names are in no file, and the others are still there |
| Meanwhile recording something with another period | 0.09 s |
| Meanwhile recording something with the same period | It waited 1.7 s. An opening waits 10 s at most |

A church that records ten times as much would wait ten times as long. So before the names end anywhere, it is measured again with that many (task 43).

A part for each month would be emptied faster, and would mean some 350 parts for each table.

## What the verifier says

| The entry's names | Its digest | Result |
| --- | --- | --- |
| Are there | Fits | Good |
| Are there | Doesn't fit, or there is none | **Altered** |
| Are missing | There is one, its group has ended by the confirmed time, and no hold covers it | *Names ended* |
| Are missing | There is one, anything else | **Altered** |
| Are there | Its group has ended, and there is no hold | Normal until the next run, for example after a restore. After that a finding |
| Are missing | There is none | Names nobody |

The months' statements of [0155 §10](../decisions/0155-every-opening-is-recorded-and-people-can-see-it.md) count the entries that have a digest. So one that
lost its names before its group ended makes the number wrong at the next check, and at the latest when the group ends.

**Form 1,** which the released versions write, is verified as today. Nobody can end anything in it.

## Core's own rows

Who created a role, gave a permission or approved a device stands in the row of that role, permission or device as well, today without any period. So the
same run empties those columns when the names of the entry that says the same have ended ([0157
§12](../decisions/0157-a-person-asks-once-and-every-module-answers.md#12-the-history-entries-stay-names-end)).

## What is built when

- **43a:** the two tables, the function that appends, form 2, the verifier, the export, the check that the function itself wasn't changed, the rights, all
  actions, the few places that read names back, tests. Nothing ends yet.
- **53c** then adds only the actions about openings, the directories and the recorder.
- **43,** after the register of holds (47): the function that ends names, the months' statements, the confirmed time, and Core's own rows.
