# Platform encryption

How Core encrypts personal and protected data before it is stored, as
[ADR 0081](../architecture/decisions/0081-encryption-keys-deletion-and-retention.md) decides and
[ADR 0083](../architecture/decisions/0083-two-phase-key-destruction-and-rules-before-activation.md)
amends. This page says what exists. The ADRs say why, and they win where the two differ.

> **Built, and dormant.** The cryptographic core, and the keys, rotation, and destruction around it,
> exist (ADR 0081's first two slices; Stage 2 plan tasks 50 and 51). **Nothing is encrypted with it
> yet**, no module can use it, and no production installation can turn it on: activation comes with
> Stage 2.5b. Core's own encrypted data comes with task 52; the service modules use with task 53;
> encrypted files with task 54. Until then, no documentation or interface may say that Ekklesia
> encrypts anything (`security.md`).

It protects data **at rest**: in a database dump, in a backup, and from someone who holds only the
database's credentials. It does not protect data from code running in the API, installed modules
included, or from the host's administrator, and it is **not** end-to-end encryption.

## The pieces

| Piece | Where |
| --- | --- |
| The service: `seal`, `open`, `lookupToken`, `reseal`, destruction, and `checkKeys` | `core/src/encryption/service.ts`, exported from `@ekklesia/core/encryption` |
| Which data: the domains and their classes | `core/src/encryption/domains.ts` |
| The stored form of a value | `core/src/encryption/envelope.ts` |
| Keys in use: unwrapping, limits, rotation | `core/src/encryption/keyring.ts` |
| Which unwrapped keys are in memory, and for how long | `core/src/encryption/key-cache.ts` |
| Every SQL statement about keys | `core/src/encryption/store.ts`, `ledger-store.ts`; tables in `schema.ts`, migrations 0028 and 0029 |
| The root key's file, and the provider that reads it | `core/src/encryption/root-key-file.ts`, `local-provider.ts` |
| Creating and rotating the root key | `core/src/encryption/root-key.ts`, `pnpm encryption:root-key` |
| Tokens to find a value by | `core/src/encryption/lookup.ts` |
| Moving stored values to new keys | `core/src/encryption/reencryption.ts` |
| Destroying keys, and finishing what was interrupted | `core/src/encryption/destruction.ts`, `destruction-worker.ts`; how a request waits, sealed, in `destruction-seal.ts` |
| The ledger of destroyed keys | `core/src/encryption/ledger.ts`; its format in `ledger-format.ts`, its file in `ledger-file.ts`, comparing copies in `ledger-reconcile.ts` |
| Whether a legal hold keeps a key | `core/src/encryption/holds.ts`, a stub until plan task 47 |
| Whether it may be used at all | `core/src/encryption/activation.ts` |
| `Protected<T>` and the log guard | `core/src/encryption/protected.ts`, `log-redaction.ts` |
| Doctor's checks | `core/src/diagnostics/encryption-checks.ts` |

Node's own `crypto` does the cryptography: AES-256-GCM, with a random 96-bit nonce and a 128-bit tag.
Nothing here implements a primitive.

## Sealing and opening a value

```ts
const notes = coreEncryptionDomain("audit.justification", "sensitive");

const envelope = await encryption.seal({
  domain: notes,
  field: "justification", // a stable logical id, never a column's name
  recordId: record.id,
  value: "…",
});
// store the envelope

const value = await encryption.open({ domain: notes, envelope, field: "justification", recordId: record.id });
if (value === SHREDDED) {
  // deliberately erased: say so, it is no error
} else {
  value.reveal(); // the only way to read it
}
```

- **An envelope belongs to its place.** It opens only for the owner, field, record, and key it was
  sealed for. Moved to another record, field, or module, or changed in any byte, it fails with
  `INTEGRITY_FAILURE`. A record's id must therefore exist before its values are sealed, and a value
  copied to another record is sealed again.
- **Opening is not authorizing.** The service checks no permission. The caller must already have
  decided that this person may read this record.
- **`open` returns `Protected<string>`, or `SHREDDED`** when the value's key was destroyed. A
  `Protected` prints as `[protected]` through `String`, templates,
  JSON, `console`, and errors. Call `reveal` at the last moment, and never keep its result.
- **Never put a value to be encrypted in SQL**, a log line, an error, or an audit record. Seal it
  first. The integration suite reads PostgreSQL's own statement log to hold Core to this.
- **A value may be empty and may hold any Unicode**, up to 4 MiB. Text that is not well-formed Unicode
  is refused, because PostgreSQL and JavaScript would store it differently.

Every failure is an `EncryptionError` with a fixed code and message, and never the value, the
envelope, a key, or the driver's error:

| Code | Meaning |
| --- | --- |
| `ENCRYPTION_UNAVAILABLE` | Encrypted data cannot be read or written now; `reason` says why (below). Refuse the action. Never store the value in plaintext instead. |
| `INTEGRITY_FAILURE` | The value was changed, moved, or does not belong here. Never show or replace it silently. |
| `ENCRYPTION_KEY_MISSING` | The envelope names a key that does not exist, and that was not destroyed. |
| `ENCRYPTION_KEY_DESTROYED` | Asked to encrypt something new for a person or record whose deletion has committed. |
| `ENCRYPTION_DESTRUCTION_HELD` | A legal hold covers the data, so its deletion must not go on. |
| `ENCRYPTION_DESTRUCTION_UNAVAILABLE` | This installation cannot check legal holds yet, so it destroys no key: every production installation until plan task 47. |
| `ENCRYPTION_NOT_AN_ENVELOPE` | The stored text is not an encrypted value. |
| `ENCRYPTION_INPUT_INVALID` | The caller gave a field, record id, domain, or value the service does not take. |

Five integrity failures in one domain within ten minutes write one `encryption.integrity.failure`
audit record.

### Whose value it is

`scope` says what the value belongs to, and so what deleting that thing makes unreadable everywhere,
backups included:

| `scope` | Key | Use it for |
| --- | --- | --- |
| none, or `{ kind: "domain" }` | the domain's shared data key | the church's own data. Deleting a record deletes its row, and nothing else |
| `{ kind: "subject", subject }` | one for that person, household, or Account | data about **exactly one** of them |
| `{ kind: "record" }` | one for that record | a record to be erased by itself |
| `{ kind: "record", subject }` | one for that record, under the subject's key | a record about exactly one subject, erased with the subject or by itself |
| `{ kind: "object" }`, with or without a subject | one for that stored object | files (plan task 54) |

**Never give a note about two people one person's scope.** Deleting that person would destroy the
other's data. `subject` is `{ type: "person", id }`: an opaque id, never a name or an address.

### Finding a value without decrypting it

```ts
const token = await encryption.lookupToken({ domain: contact, field: "email", value: address });
// store it beside the envelope, and compare tokens
```

The same value gives the same token in one field, and another in every other field. Case, Unicode forms,
and white space around it do not count; what else is the same (the spaces in a phone number) is the
caller's to decide first. A token shows that two rows hold the same value, and whoever holds the key can
test a guess. So a token is deleted with its row, and nothing may be looked up that a person would not
expect to be found by. A lookup key makes tokens and never encrypts.

## Domains

A **domain** is one kind of data with one owner: `core:audit.justification`, or
`module:people:person.contact`. Each has keys of its own, so one domain's keys never open another's
data. Its class is `personal`, `sensitive`, or `safeguarding`; the other classes are never encrypted.

**There is no domain for Chat's keys, or any end-to-end key** (ADR 0081 §11). The service accepts no key
from a caller, the names Chat would use (`chat`, `mls`, `e2e`, `e2ee`, `end-to-end`) are refused for
every owner, and the key table's checks admit no other purpose or class. Tests hold all three.

## Keys

```
root key (a file on the host)
  └─ domain key (one for each domain; stored, wrapped by the root key)
       ├─ data key ─ the domain's shared key
       ├─ subject key ─ one person's, household's, or Account's
       │    └─ record or object key, for what belongs to that subject alone
       ├─ record or object key, for what belongs to nobody or to several
       └─ lookup key ─ one field's tokens; encrypts nothing
```

- **The database holds wrapped keys only**, in `ekklesia_core_key`. The root key is never there: only
  its version and its fingerprint.
- **A key encrypts at most 2³⁰ values**, and is replaced by a new one at that limit. The domain's shared
  data key is also replaced after a year. The old one stays, to open what it sealed. Each process
  reserves uses in blocks of 128, by one conditional `UPDATE`, so any number of processes stay within
  the limit together. Uses a process reserved and did not spend, because it stopped, are never given out
  again.
- **Key work runs on a connection of its own** (`key-connection.ts`), opened only while there is key
  work to do, never one from the API's pool and never inside the caller's transaction. So it is safe
  to seal a value inside a transaction, and a caller's rollback returns no spent use.
- **Unwrapped keys stay in memory for at most five minutes**, and at most 500 domain
  keys, 500 lookup keys, and 500 others, the least recently used leaving first. A timer drops each one on
  time, also in a domain nobody uses again. The key cache is the only thing that keeps a key: a reserved
  block only names its key, so it ends when that key leaves memory, and its unused uses stay spent. The
  root key is read from its file each time it is needed, and not kept.
- **No key is ever made to replace one that is missing or damaged.** A new key could not open what the
  old one sealed, and would hide that it is lost.

### The root key's file

`EKKLESIA_ENCRYPTION_KEY_DIR` names the directory, which must be an absolute path, belong to the user
the API runs as, and have mode `700`. The file is `root-1.key`, with mode `600` or `400`: four lines of
text that hold the format, the version, the key, and a checksum. A link, a file others can read, or a
damaged file is refused.

Its command runs on the host. It never prints the key:

```bash
pnpm encryption:root-key -- create --operator "<name>"   # the first root key, once
pnpm encryption:root-key -- rotate --operator "<name>"   # a new one in its place
pnpm encryption:root-key -- show                         # each file's version and fingerprint
```

- `create` writes the file, reads it back, and only then records the version and fingerprint in the
  database, with an `encryption.root.create` audit record. If it is interrupted in between, run it
  again: it records the key already written. It also starts the ledger of destroyed keys (below).
- It refuses when the database already names a root key, whether or not the file is still there.
- **The API cannot make one.** `root-key.ts` is not exported, and a test follows every import of the
  API, Doctor, and the other commands to show none of them reaches it.

**Without the root key's file, nothing encrypted can ever be read again.** Keep a copy away from the
server, and never in the same place as the database's backups: together they open everything.

### Changing keys

| Change | How | What changes |
| --- | --- | --- |
| Data, subject, record, and object keys | By themselves, at their limit | What is written next. What is stored keeps its key |
| A domain key | `pnpm encryption:domain-key -- rotate --domain <owner:domain> --operator "<name>"` | The domain's keys are wrapped again, in batches. No stored value changes |
| A domain key that may be known | The same, with `--replace-keys` | Also stops using every key that encrypts there. Then re-encrypt, as below |
| The root key | `pnpm encryption:root-key -- rotate --operator "<name>"` | Every domain key is wrapped again, in one transaction |

- **The API goes on running through all of them.** It notices a new key when it next needs one, and
  opens what the old ones sealed.
- **A rotation cut short is finished by running it again.** It then starts no second one.
- **Nothing is thrown away.** `root-1.key` stays beside `root-2.key`, and an old domain key stays in its
  table, because a backup from before can be read only with them. Removing them waits for Stage 2.5b,
  when Core knows which backups still exist.
- `rotate` first opens every key it is about to wrap again. If one does not open, it changes nothing and
  makes no file.

**Re-encrypting** moves one field's stored values to the keys now in use. The owner of the table gives
`runReencryption` a `ReencryptionSource`: how to read its values in a fixed order, and how to replace
one only if it is still the value that was read. The job saves its place with every batch, so one that
stopped goes on from there, and a value already moved is left as it is. Another process may use a key it
holds in memory for up to five minutes, so run the job at least that long after `--replace-keys`.
Nothing starts one yet.

## Destroying a key

Deleting what a key belongs to makes every copy of the data unreadable, in every backup. It takes two
steps (ADR 0083 §1):

```ts
await transaction(async (tx) => {
  // delete the rows …
  await encryption.requestDestruction(tx, {
    deletionId, // a UUID made for this deletion; never whose data it is
    domain: contact,
    target: { kind: "subject", subject: { type: "person", id } },
  });
});
await encryption.completeDestructions();
```

1. **In the deletion's own transaction** the request is sealed, checks legal holds, and is stored. If the
   deletion rolls back, nothing happened and everything stays readable. While encryption is unavailable
   the request is refused, and the deletion with it: try it again later.
2. **After it commits**, `completeDestructions` checks the holds again and saves the **decision**, in a
   transaction of its own. Then it enters each key in the ledger, flushes the ledger's file to disk, and only
   then erases the key. Its row stays as a tombstone that names no person and no record.

If the process stops anywhere in between, the API's worker finishes within a minute, and any process
finishes at its first use of a key, before it reads anything.

**From the moment the deletion commits, nothing new is encrypted for what was deleted** (ADR 0168 §4), in any
process: `ENCRYPTION_KEY_DESTROYED`. So sealing something for one person, record, or object asks the database
each time, also when the key is in memory, and asks **after** the value was encrypted: a deletion can commit
at any moment before that. What was encrypted for nothing is thrown away. That takes some milliseconds. Seal
the values of one form together, with `Promise.all`: they are asked about in one statement. The refusal lasts for at least an hour
after the keys are gone, so that nobody still at work with the data makes a new key for it. After that, the
same id can be written about anew.

**A legal hold is in time until the decision, and never after it** (ADR 0168 §3). Whoever places one asks
`holdCoverage` for all of the same data at once, in the transaction that saves the hold. It takes the hold
registry's lock, which every destruction is decided under, and says for each thing what the hold can still
keep:

| Answer | Meaning |
| --- | --- |
| `what-remains` | Every key that still exists for it stays until the hold is released. **It says nothing about what was destroyed before** |
| `partly` | Some of those keys: the destruction of the others was decided. Say so |
| `too-late` | None: the destruction of all of them was decided. Say so |
| `missing` | No key for it exists: it was destroyed, or there never was one. The hold may count only for what the data's owner finds in the same transaction, unencrypted or under the domain's shared key |

- **Ask for each record that the hold names, beside the person.** The answer for a person is about the keys that
  are there, and doesn't show that one of their records is gone. A record under its person's key has none of
  its own, and says `missing`: there the person's answer counts.
- Never tell anybody that a hold covers everything. It covers what is there now.
- It reads the ledger again each time. It is refused while encrypted data is unavailable, because then nobody can
  tell, and in a transaction that isn't `READ COMMITTED`.

The registry is plan task 47; until then only the tests place holds.

**What waits says nothing of whose it is.** A hold can keep a request for years, in every backup. Its row
shows that something waits, since when, and whether it is held; what is to be destroyed and the
deletion's id are sealed, under a key of Core's own. A token takes the place of the target, so that the
same thing is asked for once and gets no new key. What was sealed goes with the keys; the token follows
about an hour later. If a row was changed, or its key is damaged, nobody can say whose keys must go: then
nothing encrypted is read (`key-corrupt`).

**PostgreSQL's own statistics hold none of it.** `ANALYZE` copies sample values of each column into a
table that only a superuser can clear, and a copy of the database's files contains it. So a column with
a wrapped key, a sealed value, a token, or whose key it is has `SET STATISTICS 0` from the migration that
creates it or brings destruction. A new column of that kind needs it too: a test looks for `sealed_…`
and `wrapped_…`, and for the `token` beside one.

A subject's destruction covers that subject's keys **in one domain**: a deletion asks once for each
domain that holds data about them. Another API process may keep a destroyed key in its memory for up to
five minutes, and can read with it for that long, but never encrypt.

### The ledger of destroyed keys

A backup from before a deletion still holds the key. So every destroyed key is listed in a ledger that
is not restored with the database: `destroyed-keys.ledger`, beside the root key. It is text, one entry
on each line, and names a key and its domain, never whose it was. Each entry carries the hash of the one
before, so none can be changed or left out unnoticed, and a **seal**, so that Core knows its own entries (ADR
0168). The seal is made with a key of the ledger's own, which `encryption:root-key create` makes with the root
key. It is stored and wrapped like every other key. There is nothing more to keep safe.

**Core destroys nothing for an entry without its seal.** The copy that holds one is *altered*: what follows the
entry counts for nothing, and it is recorded.

It has other copies: a table in the database, the audit's `encryption.key.destroy` records, each of
which holds a whole entry, and any copy an operator keeps. **Before a process reads anything encrypted,
it compares them:**

| Found | Then |
| --- | --- |
| They agree, or some are shorter | Each is brought up to the longest, and every listed key that is still in the database is erased again |
| `ledger-missing`: the file is lost or damaged | Encrypted data is unavailable. The database's own copy proves nothing after a restore |
| `ledger-behind`: a destruction is known that no copy lists | Encrypted data is unavailable |
| `ledger-forked`: two copies disagree | Encrypted data is unavailable |
| `ledger-altered`: the file holds an entry this installation did not write | Encrypted data is unavailable |
| The database's copy, or an audit record, holds such an entry | It is left out. The copy is replaced, and Doctor warns |

**It does so again while it runs.** Right before it enters a key, and whenever it looks at the root key
again, which is at least every five minutes while it is used, it reads the file and the database's copy once
more. If a byte differs from what it verified, it compares everything anew before it goes on. So a file that
is lost or changed under a running API makes encrypted data unavailable within minutes, and no key is
destroyed on its word.

Where a value's key has no row in the database, `open` says `SHREDDED` only when an entry that this process
verified lists that very key, and `ENCRYPTION_KEY_MISSING` otherwise.

An operator goes on from the four that have a name, on the host:

```bash
pnpm encryption:ledger -- show                                             # each copy, and whether they agree
pnpm encryption:ledger -- reconcile --copy <file> --operator "<name>"      # with a newer copy
pnpm encryption:ledger -- reconcile --accept-gap --operator "<name>"       # when there is none
```

`--accept-gap` keeps every destruction that any copy names, writes down that some are missing, with an
audit record, and prints which entries those are, where that is known. **Data whose destruction is in no
copy may then be readable again**, so repeat those deletions. `--head <number:hash>`, the newest entry
as `reconcile` prints it, lets an operator hold the ledger to a point they wrote down elsewhere.

- **Keep a copy of the file with the copy of the root key**, and a newer one after deletions.
- The API writes the file, so its directory must be writable by the user it runs as.
- Never edit or delete it. A file that has to be replaced is kept beside the new one, as
  `destroyed-keys-….kept`.
- A key directory from before the ledger existed has none, which reads as lost. In a development
  installation, run `reconcile --accept-gap` once.
- The same goes for a restored database from before the first root key: it holds no key for the ledger, so the
  file's entries can't be checked. Nothing in it is encrypted.
- Without the ledger's key, the ledger reads as lost. Only `reconcile --accept-gap` makes a new one. Don't
  restore a backup from before that: its older key can't check the newer entries, so keys destroyed since would
  come back.

## Activation

Outside development, encryption is used only on an installation whose `ekklesia_core_encryption_setup`
row says it is activated. No release writes that row yet, the runtime role cannot, and the database
refuses an activation without two copies of the recovery kit, a backup destination for the key set, and
an audit signing key. The root key command refuses, in production, until the same three are recorded.

Only `NODE_ENV=development` counts as development. Everything else, including unset and `test`, is
production here.

`encryptionActivationFor(environment, setup)` is the one place that decides this. Reasons for
`ENCRYPTION_UNAVAILABLE`:

| `reason` | Meaning |
| --- | --- |
| `not-activated` | Expected on every production installation today. |
| `no-root-key` | Development, before the root key command ran. |
| `not-configured` | A root key is recorded, and `EKKLESIA_ENCRYPTION_KEY_DIR` is not set. |
| `root-missing` | The directory holds no file for the recorded version. |
| `root-mismatch` | The file holds another key than the recorded one. |
| `provider-unavailable` | The directory or file is missing, unsafe, damaged, or unreadable. |
| `key-corrupt` | A stored key does not open. Its domain is unavailable; the others work, unless it is `core:encryption.destructions`, which the ledger needs. |
| `ledger-missing`, `ledger-behind`, `ledger-forked`, `ledger-altered` | The ledger of destroyed keys cannot be trusted (above). |
| `database` | The key table could not be read or changed. |

**None of these stops the API.** It starts, serves everything that needs no encryption, logs one line,
and, for the ones that mean a recorded key cannot be used, writes one `encryption.key.unavailable`
or `encryption.ledger.*` audit record. It looks again after ten seconds, so putting a file back, or
mending the ledger, needs no restart.

**At startup the API also tries every domain's key against its check value** (`checkKeys`), which reads
nobody's data. With a sound root key and a damaged domain it logs `[ENCRYPTION_KEY_DAMAGED]` with how
many domains are affected, and writes the same audit record with the reason `key-corrupt`. Only those
domains are unavailable. Doctor names them.

## In development

```bash
mkdir -m 700 -p ~/.ekklesia-dev-keys
# in .env:
#   NODE_ENV=development
#   EKKLESIA_ENCRYPTION_KEY_DIR=/home/you/.ekklesia-dev-keys
pnpm encryption:root-key -- create --operator dev
```

Never commit the file or copy it anywhere real data is. A development database whose key is lost has
lost what it encrypted: make a new database.

## Logs

The API's process guards its standard output and error (`guardLogStream`): any envelope or lookup token
in a line, whoever wrote it, is replaced by `[protected]`, also when several writes carry it between
them. The guard holds no output back, so nothing is lost when the process stops. If a prefix such as
`ekx1.` is itself cut, the characters of it that were already written stay (`ek[protected]`): they are
the same in every envelope. It is a safety net for ciphertext, not for plaintext: a plaintext value in a
log line looks like any other text, which is why `open` returns `Protected`.

## Doctor

| Check | Says |
| --- | --- |
| `security.encryption` | Whether encryption is activated, and whether protected levels may be used |
| `encryption.provider` | Whether this host holds the recorded root key, and what to do if it does not |
| `encryption.keys` | Whether every stored key opens and its check value verifies. Nobody's data is decrypted |
| `encryption.ledger` | Whether the copies of the ledger agree, whether anything but this installation wrote to one, and whether a deletion has waited more than an hour for its keys to be destroyed |
| `encryption.kit` | Whether two copies of the recovery kit are recorded |

## Audit records

`encryption.root.create` and `.rotate`; `encryption.key.create`, `.rotate`, `.destroy`, and
`.unavailable`; `encryption.reencrypt.start` and `.complete`; `encryption.ledger.reconcile`,
`.rollback`, `.fork`, `.altered`, and `.gap-accepted`; and `encryption.integrity.failure`, in the `platform`
category ([security-audit.md](security-audit.md)). What changes a key is recorded in the transaction
that changes it. They name a key's id, its domain, and its version, never a key, a value, or whose data
it is. A subject's, record's, or object's key is recorded only when it is destroyed. Reading an
encrypted value is not recorded here: the read of the record itself is, where the feature that owns it
decides so.

## Changing this

The stored formats (`ekx1.`, `ekw1.`, `ekt1.`, the root key's file, the ledger, and what waits to be
destroyed) are read for years.
**Never change what one of them means.** A new format gets a new prefix, and the old one stays readable.
The unit tests write the first format out by hand, so that a change to it fails.

Evidence, in `core/tests/`: `encryption-*.test.ts` for the formats, `Protected`, the key file, the
ledger, activation, and Doctor; `encryption-keys.integration.ts` for keys on a real database, with
several processes at once and one killed; `encryption-rotation.integration.ts` for changing keys at
every level, interrupted and finished; `encryption-destruction.integration.ts` for deletions, processes
killed in the middle of one, restored backups, a ledger that is lost, old, or forked, and a deletion that
commits at each point of encrypting something;
`encryption-ledger.integration.ts` for entries somebody else wrote, in every copy, and for holds placed while a key
is being destroyed. And `apps/api/tests/encryption-startup.integration.ts` for the API without its key or its ledger.
