# Platform encryption

How Core encrypts personal and protected data before it is stored, as
[ADR 0081](../architecture/decisions/0081-encryption-keys-deletion-and-retention.md) decides and
[ADR 0083](../architecture/decisions/0083-two-phase-key-destruction-and-rules-before-activation.md)
amends. This page says what exists. The ADRs say why, and they win where the two differ.

> **Built, and dormant.** The cryptographic core exists (ADR 0081's first slice; Stage 2 plan task 50).
> **Nothing is encrypted with it yet**, no module can use it, and no production installation can turn
> it on: activation comes with Stage 2.5b. Key hierarchy below the data key, rotation of the root and
> domain keys, destruction, and lookup tokens come with task 51; Core's own encrypted data with task
> 52; the service modules use with task 53; encrypted files with task 54. Until then, no
> documentation or interface may say that Ekklesia encrypts anything (`security.md`).

It protects data **at rest**: in a database dump, in a backup, and from someone who holds only the
database's credentials. It does not protect data from code running in the API, installed modules
included, or from the host's administrator, and it is **not** end-to-end encryption.

## The pieces

| Piece | Where |
| --- | --- |
| The service: `seal`, `open`, `status`, `checkKeys` | `core/src/encryption/service.ts`, exported from `@ekklesia/core/encryption` |
| Which data: the domains and their classes | `core/src/encryption/domains.ts` |
| The stored form of a value | `core/src/encryption/envelope.ts` |
| Keys in use: unwrapping, limits, rotation of data keys | `core/src/encryption/keyring.ts` |
| Which unwrapped keys are in memory, and for how long | `core/src/encryption/key-cache.ts` |
| Every SQL statement about keys | `core/src/encryption/store.ts`; tables in `schema.ts`, migration 0028 |
| The root key's file, and the provider that reads it | `core/src/encryption/root-key-file.ts`, `local-provider.ts` |
| Creating the root key | `core/src/encryption/root-key.ts`, `pnpm encryption:root-key` |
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
value.reveal(); // the only way to read it
```

- **An envelope belongs to its place.** It opens only for the owner, field, record, and key it was
  sealed for. Moved to another record, field, or module, or changed in any byte, it fails with
  `INTEGRITY_FAILURE`. A record's id must therefore exist before its values are sealed, and a value
  copied to another record is sealed again.
- **Opening is not authorizing.** The service checks no permission. The caller must already have
  decided that this person may read this record.
- **`open` returns `Protected<string>`**, which prints as `[protected]` through `String`, templates,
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
| `ENCRYPTION_KEY_MISSING` | The envelope names a key that does not exist. |
| `ENCRYPTION_NOT_AN_ENVELOPE` | The stored text is not an encrypted value. |
| `ENCRYPTION_INPUT_INVALID` | The caller gave a field, record id, domain, or value the service does not take. |

Five integrity failures in one domain within ten minutes write one `encryption.integrity.failure`
audit record.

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
       └─ data key (stored, wrapped by its domain key) ─ encrypts values
```

- **The database holds wrapped keys only**, in `ekklesia_core_key`. The root key is never there: only
  its version and its fingerprint.
- **A data key encrypts at most 2³⁰ values**, and is replaced by a new one at that limit or after a
  year. The old one stays, to open what it sealed. Each process reserves uses in blocks of 128, by one
  conditional `UPDATE`, so any number of processes stay within the limit together. Uses a process
  reserved and did not spend, because it stopped, are never given out again.
- **Key work runs on a connection of its own** (`key-connection.ts`), opened only while there is key
  work to do, never one from the API's pool and never inside the caller's transaction. So it is safe
  to seal a value inside a transaction, and a caller's rollback returns no spent use.
- **Unwrapped keys stay in memory for at most five minutes**, and at most 500 domain keys and 500 data
  keys, the least recently used leaving first. A timer drops each one on time, also in a domain nobody
  uses again. The key cache is the only thing that keeps a key: a reserved block only names its data key,
  so it ends when that key leaves memory, and its unused uses stay spent. The root key is read from its
  file each time it is needed, and not kept.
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
pnpm encryption:root-key -- show                         # each file's version and fingerprint
```

- `create` writes the file, reads it back, and only then records the version and fingerprint in the
  database, with an `encryption.root.create` audit record. If it is interrupted in between, run it
  again: it records the key already written.
- It refuses when the database already names a root key, whether or not the file is still there.
- **The API cannot make one.** `root-key.ts` is not exported, and a test follows every import of the
  API, Doctor, and the audit worker to show none of them reaches it.

**Without the root key's file, nothing encrypted can ever be read again.** Keep a copy away from the
server, and never in the same place as the database's backups: together they open everything.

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
| `key-corrupt` | A stored key does not open. Its domain is unavailable; the others work. |
| `database` | The key table could not be read. |

**None of these stops the API.** It starts, serves everything that needs no encryption, logs one line,
and, for the ones that mean a recorded key cannot be used, writes one `encryption.key.unavailable`
audit record. It looks again after ten seconds, so putting the file back needs no restart.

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

The API's process guards its standard output and error (`guardLogStream`): any envelope in a line,
whoever wrote it, is replaced by `[protected]`, also when several writes carry it between them. The guard
holds no output back, so nothing is lost when the process stops. If the prefix `ekx1.` itself is cut, the
characters of it that were already written stay (`ek[protected]`): they are the same in every envelope.
It is a safety net for ciphertext, not for plaintext: a plaintext value in a log line looks like any
other text, which is why `open` returns `Protected`.

## Doctor

| Check | Says |
| --- | --- |
| `security.encryption` | Whether encryption is activated, and whether protected levels may be used |
| `encryption.provider` | Whether this host holds the recorded root key, and what to do if it does not |
| `encryption.keys` | Whether every stored key opens and its check value verifies. Nobody's data is decrypted |
| `encryption.kit` | Whether two copies of the recovery kit are recorded |

## Audit records

`encryption.root.create`, `encryption.key.create`, `encryption.key.rotate`,
`encryption.key.unavailable`, and `encryption.integrity.failure`, in the `platform` category
([security-audit.md](security-audit.md)). A key's record commits with the key. They name a key's id, its
domain, and its version, never a key, a value, or whose data it is. Reading an encrypted value is not
recorded here: the read of the record itself is, where the feature that owns it decides so.

## Changing this

The stored formats (`ekx1.`, `ekw1.`, and the root key's file) are read for years. **Never change what
one of them means.** A new format gets a new prefix, and the old one stays readable. The unit tests
write the first format out by hand, so that a change to it fails.

Evidence: `core/tests/encryption-*.test.ts` for the formats, `Protected`, the key file, activation, and
Doctor; `core/tests/encryption-keys.integration.ts` for keys on a real database, with several processes
at once and one killed; `apps/api/tests/encryption-startup.integration.ts` for the API without its key.
