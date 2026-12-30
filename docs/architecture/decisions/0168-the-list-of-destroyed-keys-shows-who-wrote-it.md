# 0168: The list of destroyed keys shows who wrote it, and a destruction is decided once

- Status: Accepted on the maintainer's approval of the pull request that adds it (Stage 2 task 51); Proposed
  until then.
- Date: 2026-12-30
- Decides what [0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md) §8 asks for before task 51.
- Amends:
  - [0081](0081-encryption-keys-deletion-and-retention.md) §9, *The destroyed-key ledger* and *Integrity and
    rollback protection*: every entry carries a seal (§1), only entries whose seal verifies count, and the
    copies are compared again while Core runs, not only when it starts (§2);
  - [0083](0083-two-phase-key-destruction-and-rules-before-activation.md) §1, step 2: the second look at
    legal holds becomes a decision that is saved by itself, before the ledger's entry (§3); and nothing new
    is encrypted for deleted data, also not by a process that still holds the key (§4).
- Leaves unchanged: where the copies are, that the longest one wins, that a lost, shortened or forked ledger
  makes encrypted data unavailable until an operator acts (0081 §9), and that nothing is destroyed for a
  deletion that did not commit (0083 §1).

## Context

Deleting somebody's data destroys their key, and the ledger lists every destroyed key. Core acts on that
list: whatever stands in it is destroyed again after a restore, before anything is read. So the list has to be
right in both directions. **An entry that is missing** can bring back data that was deleted. 0081 §9 covers that
with a chain of hashes, several copies, and heads kept elsewhere. **An entry that does not belong there** would
destroy data that nobody deleted. A chain of hashes shows that entries follow one another, and not who wrote
them.

0083 §1 looks at legal holds twice: in the deletion, and again before the key goes. The registry of holds
comes later (task 47). Whoever places a hold must get a true answer: it is in time, or it is too late. That
needs one moment after which a destruction can't be stopped any more, and that both sides can see.

Task 51 is the first code that writes the ledger, and no installation has one yet. Its format is read for
years, so this is decided before it is merged.

## Decision

### 1. Every entry is sealed

- Each entry carries a **seal**: an HMAC-SHA-256 of the entry's hash, under a key that only the ledger uses.
  The hash covers the whole entry and the hash of the one before, so the seal does too.
- **The ledger's key is an ordinary stored key** (0081 §3): in Core's own domain `core:encryption.destructions`,
  wrapped by that domain's key, which the root key wraps. It is made in the same step as the first root key. So
  every backup of a database that holds an encrypted value holds it too, and it opens with the same recovery
  kit. There is nothing more to keep.
- It is wrapped again whenever a key above it changes. It is never replaced or destroyed, and it does nothing
  but seal and check entries.
- The audit's record of a destroyed key carries the seal as well.

### 2. Only what this installation wrote counts

An entry whose seal doesn't verify is **not from this installation**. It is never applied, nothing is
destroyed for it, and nothing after it in that copy counts either. The copy is **altered**. That is recorded in
the audit (`encryption.ledger.altered`), with which copy and the last entry that counts.

| Altered | Then |
| --- | --- |
| The host's own file | Encrypted data is unavailable (`ledger-altered`) until an operator gives a good copy, or accepts that there is none. Core writes that file alone, and flushes every entry, so this never happens in ordinary use |
| The database's copy | It is replaced from the host's file, and Doctor says so until then. That copy was never authoritative (0081 §9) |
| A copy an operator gives | It is left out, and the command says so |
| An audit record | It counts for nothing, and Doctor says how many there are |

- **An operator's acceptance applies no entry without a seal** (0081 §9's "applies every entry it has" means
  every entry this installation wrote).
- **Without the ledger's key, no entry can be checked.** Then the ledger reads as lost (`ledger-missing`), as
  when its file is. No process makes a new key by itself. Accepting the loss, on the host and recorded, makes
  one and starts a new ledger.
- **Nothing is believed only because it was verified once.** Core reads the host's file and the database's
  copy again, whole, right before it enters a key, and at least every five minutes while it runs. If either
  isn't, byte for byte, what it verified before, everything is compared anew, as at a start. Until the
  copies can be trusted again, no key is destroyed and nothing encrypted is read.
- **Only verified entries say that a key was destroyed.** Where a value's key is missing from the database,
  Core says "destroyed" on the word of such an entry for that very key and its domain, and otherwise that the
  key is missing. What a row in the database's copy says by itself counts for nothing.
- A seal says who wrote an entry. It doesn't say that the list is **complete**. For that, 0081 §9's rules stay
  as they are: the copies outside the database, and a head kept elsewhere. Whatever brings a database back uses
  both, and trusts no copy because of where it came from.

### 3. A destruction is decided once

After the deletion has committed (0083 §1, step 2):

1. **Decide.** In a transaction of its own, under the hold registry's lock, Core looks at the holds again. If one
   covers the data, the destruction waits, as before. If none does, it saves on the request and on each key
   that the destruction is decided.
2. **Destroy.** Only then does it write the ledger's entries, flush them, and erase the keys. A process that
   stops in between is followed by one that goes on from here, and doesn't ask again.

**Placing a hold** takes the same lock and asks, in the transaction that saves the hold, what it can still keep:

| Answer | When | Then |
| --- | --- | --- |
| In time | Every key that protects the data is there, and none is being destroyed | The hold counts, and the keys stay |
| Partly | The destruction of some was decided, as of one record of a person | The hold keeps the rest, and whoever places it is told what it doesn't |
| Too late | The destruction of all of them was decided | The hold keeps nothing, and whoever places it is told so |
| Missing | No key protects the data: it was destroyed, or there never was one | The same. The hold may count only for what the data's owner finds in that same transaction, readable or under a key shared by the domain |

- So there is never both a hold that was accepted and a key that is gone, however long ago it went.
- Core can't tell why a key is missing, and doesn't pretend to. Nothing it keeps says whose a destroyed key was.
- **After a restore** the ledger is applied first, and only then is the question answered. A key that a backup
  brought back is no key that a hold can keep.
- Task 47's registry has to do this, and may not merge without the tests for it.

**The decision is the one place where something else can still stop a destruction.** A rule that wants
somebody's agreement before data is destroyed for good asks there, and not later.
[0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md) §8 names the governance decision (0162) as
the first that may add one. This decision adds none.

### 4. Nothing new is encrypted past a deletion

- **From the moment a deletion commits, nothing new is encrypted for what it covers**, in any process. A process
  may hold the key in memory, and uses of it that it reserved before. So before every use of a key that belongs
  to one person, one record, or one file, it asks the database whether a deletion covers it and whether the key
  still exists.
- **This goes on for at least an hour after the keys are destroyed**, which is far longer than a request runs or a key
  stays in memory. So nobody who was still working with the data makes a new key for it. For that long, the
  deletion's row keeps the keyed token that such a request is recognized by, and nothing else about the data.
- After that hour the same id can be written about anew, under a new key. A church may erase what it noted
  about somebody who stays, and note something later. The old key stays destroyed.
- What was encrypted just before the deletion committed, and stored just after, is under a key that the
  deletion destroys.
- Keys that a whole domain shares belong to nobody's deletion, and are not asked about.

### 5. What this does not do

- Whatever runs inside the API's process can use the installation's keys (0081 §12), and so can make a seal.
- After a break-in in which the root key may have been read, a seal made since then proves nothing. How the
  ledger goes on with a new key, and the entries before it stay valid, is decided in Stage 2.5b, before encryption
  is activated.
- Somebody who can write to the server can still make encrypted data **unavailable**, by damaging the ledger as
  by deleting any other file. The rules above choose that over destroying a key by mistake.

## Consequences

- An entry is 65 characters longer. An installation has two more keys from the beginning, and a process keeps
  them in memory while it works with others.
- A restored database that is older than the ledger is mended as before, because its copy of the ledger's key
  is the same one.
- A ledger from another installation is noticed as such.
- A backup from before the first root key has no ledger's key. After restoring one, an operator starts the
  ledger again. Nothing in such a database is encrypted.
- A backup from before the loss of the ledger's key was accepted (§2) holds the key from before that. It reads
  the newer ledger as altered, and starting again there would leave out every destruction since. So a restore must
  never offer a moment from before the ledger was started again.
- Destroying a key takes one more transaction, and reads the whole ledger again. It still ends within the
  worker's next pass.
- Encrypting something for one person or record takes a question to the database each time, some
  milliseconds. Values that are encrypted together are asked about together. Reading takes none.

## Alternatives considered

- **Sign entries with the audit's signing key (0080).** It would let anyone check an entry without the root
  key. Not chosen: that key comes with Stage 2.5, is replaced at times, and a ledger would then depend on two
  things that can be lost instead of one.
- **Derive the ledger's key from the root key.** Nothing more would be stored. Not chosen: replacing the root
  key would leave every older entry unreadable, or need them all to be sealed again.
- **Ask an operator before keys are destroyed again after a restore.** Not chosen: until somebody answers, either
  deleted data is readable, or nothing is.
- **Look at the holds once more after the ledger's entry.** Not chosen: entries are never taken back, so a hold
  found then would come too late anyway, and could no longer be told so.
- **Refuse new values for a deleted id for good.** Not chosen: the token would then have to stay for ever, and
  would show whoever holds the keys that this very person was deleted. It would also refuse what is written
  rightly later about somebody who stayed.
- **Keep who a hold came too late for.** A hold could then be told "destroyed" instead of "missing". Not
  chosen for the same reason: the list says what was destroyed, and never whose it was.
- **Keep the check and the erasure in one transaction.** The file isn't part of a transaction. A hold placed
  after the entry was flushed would be accepted, and the next start would destroy the key.
