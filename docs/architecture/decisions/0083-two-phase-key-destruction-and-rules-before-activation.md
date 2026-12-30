# 0083: Key destruction is two-phase, and workflows that need encryption wait for its activation

- Status: Accepted
- Amended by [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) (2026-12-28), once it is built:
  activation also needs the entries' copy off the server, and a drill that recovered entries from it.
- Amended by [0168](0168-the-list-of-destroyed-keys-shows-who-wrote-it.md) (2026-12-30): §1, step 2: the second
  look at holds is a decision, saved before the ledger's entry; and nothing new is encrypted for what was
  deleted, also not by a process that still holds the key.
- Date: 2026-11-12
- Amends:
  - [0081](0081-encryption-keys-deletion-and-retention.md) §9, *Ordering*: key destruction is two-phase
    (§1 below).
  - [0077](0077-administrative-authority-without-a-permanent-owner.md) §6, item 4; [0080](0080-security-audit.md)
    §4 and §5; and [0078](0078-protected-content-and-emergency-access.md) §2: each narrowed **before
    encryption is activated** (§2 below). After activation, each applies as written.
- Implements: decisions D4 and D5 of the [Stage 2 implementation plan](../../development/stage-2-implementation-plan.md)
  (task 49), both approved.

## Context

**Key destruction can outrun a deletion that fails.** ADR 0081 §9's *Ordering* passes the hold check,
appends the destroyed-key ledger entry and flushes it, and only then commits the transaction that
destroys the key. A crash in between errs toward erasure. But the destroying transaction is the
deletion's own, and it can still **fail or roll back** after the entry is appended, for an unrelated
constraint, a conflict, or a legal hold placed concurrently. The entry then names a key the deletion
never finished with, and the next reconciliation destroys it anyway (§9 step 4): data whose deletion
did not happen becomes unreadable for ever.

**Encryption is built in Stage 2 but activated in Stage 2.5.** ADR 0081 requires personal and
protected data, and protected audit text, to be encrypted. Stage 2 builds the cryptographic core, the
key hierarchy, and every encrypted domain, with encryption **on in development and test**. But
production activation needs what Stage 2.5 provides: the recovery kit, a key-set backup destination,
and a signing key (plan task 50's activation guard). Until then, nothing in production may write that
data in plaintext, even temporarily, because a value sealed later cannot remove the plaintext copies
already in backups.

Three accepted ADRs describe behaviour that needs encryption without saying what happens before it
exists:

| ADR | Requires | Needs |
| --- | --- | --- |
| 0077 §6, item 4 | A free-text recovery reason, stored in the audit record | `core:audit.justification` (ADR 0081) |
| 0080 §4 and §5 | A failed sign-in for an address with no Account recorded as the address's **keyed hash** | The pseudonymization key, held in the key hierarchy (ADR 0081 §10) |
| 0078 §2 | Protected levels usable "from the cutover release onward" | Protected content and justifications sealed (ADR 0081) |

## Decision

### 1. Key destruction is two-phase (amends ADR 0081 §9, *Ordering*)

1. **Inside the deletion's transaction:** the hold check passes under the hold registry's lock, and the
   key is marked **destruction pending**, with the deletion's id. Nothing is appended to the ledger and
   nothing is erased. If the transaction fails or rolls back, nothing is pending, and the data stays
   readable.
2. **After it commits, a worker:** checks holds again, appends the ledger entry to the primary file and
   flushes it, then erases the key's material. A hold found now stops it, and the key stays **pending,
   held** until the hold is released.
3. **Reconciliation** completes any destruction that is pending, whose deletion committed, and that no
   hold covers, so a crash between steps leaves only work to finish, never a destroyed key for a
   deletion that did not happen.

**Restore safety is unchanged.** A backup that holds a key marked pending, or a key the ledger lists,
destroys it again before anything reads encrypted data (ADR 0081 §9's reconciliation). The ledger, its
copies, and its rollback and fork checks stand as written. Only the order of *append, then commit* is
replaced by *mark in the transaction, then append and erase after it commits*.

### 2. Before activation (amends ADRs 0077, 0078, and 0080 for that period only)

**Activation** is the record Stage 2.5's activation command writes, read through Core's one
"encryption active" check (plan task 5; task 50 replaces its constant answer). Until it exists, in
production, and **only** there:

| Workflow | Before activation | After activation |
| --- | --- | --- |
| **Recovery reason** (ADR 0077 §6, item 4) | A required reason **category**: administrator unavailable, credentials lost, administrator departed, installation transferred, or other. **No free text.** Recovery itself is never blocked. | The category, plus the free-text reason, sealed under `core:audit.justification` |
| **Failed sign-in for an address with no Account** (ADR 0080 §4 and §5) | Recorded **without** any form of the address: the reason class, the client network, and the client kind only. A failed sign-in for an address that has an Account records the Account id, as ADR 0080 says. | The address's keyed hash, as ADR 0080 says |
| **Protected levels** (ADR 0078 §2) | Module discovery refuses `sensitive` and `safeguarding` on a permission, bucket, or audit action, even after the cutover | Usable, as ADR 0078 says |

**Never retrofitted.** A record or value written before activation is not rewritten afterwards: a
failed sign-in recorded without an address hash stays that way, and a recovery recorded with a category
only does not gain a reason. Records are append-only (ADR 0080 §6).

**Development and test** run with encryption on, so every workflow is exercised as it will run after
activation. Each gated workflow also has a test that it behaves as above in production before
activation.

**Workflows that are refused, not narrowed.** These follow from ADR 0081 itself, and are listed here so
that one place says what waits for activation: invitations and their addresses (ADR 0079), public
registration and its post-registration steps, access requests, emergency access, and custodian
appointment (ADR 0078), free text on legal holds (ADR 0081; structured fields only before activation),
encrypted buckets, protected exports, and the module protection API. Each is refused in production
before activation, with a message that says it needs encryption to be set up, and `pnpm doctor`
names the restriction.

## Alternatives

- **Keep ADR 0081's ordering and roll back the ledger entry on failure.** Rejected: the ledger is
  append-only by design, and its copies outside the database cannot be withdrawn atomically with a
  database rollback.
- **Store the restricted values in plaintext until activation, then seal them.** Rejected: plaintext
  copies survive in backups, logs, and replicas; sealing later cannot reach them (ADR 0081).
- **Leave failed sign-ins for unknown addresses unrecorded until activation.** Rejected: the attempts
  still matter for alerts and abuse review. Grouping them by network, without the address, keeps that
  signal without storing personal data in a form ADR 0081 forbids.

## Consequences

- A deletion's keys are destroyed shortly **after** it commits, not within it. Between the two, the key
  is pending: no new value is sealed with it, and reconciliation finishes the job after a crash.
- Before activation, failures against unknown addresses can be grouped by network and reason, not by
  address. Correlation across invitation and sign-in records (ADR 0080 §4) waits for activation.
- Before activation, an administrator recording a recovery gives a category; the narrative belongs in
  the church's own records.
- Protected module permissions cannot be enabled in production before activation, even once the owner
  bypass is retired. No module declares one today.
