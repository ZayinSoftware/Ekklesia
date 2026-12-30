# 0168: The list of destroyed keys shows who wrote it, and a destruction is decided once

- Status: Accepted on the maintainer's approval of the pull request that adds it (Stage 2 task 51); Proposed
  until then.
- Date: 2026-12-30
- Decides what [0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md) §8 asks for before task 51.
- Amends:
  - [0081](0081-encryption-keys-deletion-and-retention.md) §9, *The destroyed-key ledger* and *Integrity and
    rollback protection*: every entry carries a seal (§1), and only entries whose seal verifies count (§2);
  - [0083](0083-two-phase-key-destruction-and-rules-before-activation.md) §1, step 2: the second look at
    legal holds becomes a decision that is saved by itself, before the ledger's entry (§3).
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

**Placing a hold** takes the same lock and asks for the same data whether its destruction was decided. If it was, the
hold comes too late for that data, and whoever places it is told so. If it wasn't, the hold counts, and the
key stays. So there is never both a hold that was accepted and a key that is gone. Task 47's registry has to do
this, and may not merge without the tests for it.

**The decision is the one place where something else can still stop a destruction.** A rule that wants
somebody's agreement before data is destroyed for good asks there, and not later.
[0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md) §8 names the governance decision (0162) as
the first that may add one. This decision adds none.

### 4. What this does not do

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
- Destroying a key takes one more transaction. It still ends within the worker's next pass.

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
- **Keep the check and the erasure in one transaction.** The file isn't part of a transaction. A hold placed
  after the entry was flushed would be accepted, and the next start would destroy the key.
