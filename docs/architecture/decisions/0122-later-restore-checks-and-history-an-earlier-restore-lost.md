# 0122: A later restore check compares history an earlier, acknowledged restore lost only through that restore's head

- Status: **Proposed**. It answers issue #230, found by the compromise-recovery host test (pull
  request #227). The maintainer decides it.
- Date: 2026-12-14
- Slice: [0102](0102-stage-2-5a-installation-and-operational-setup.md)'s S8a (the restore
  classification), needed by S8-4 (takeover), S9-3 (rollback of a migrated installation) and S12
  (recovery procedures).
- Amends: [0102](0102-stage-2-5a-installation-and-operational-setup.md) §15, steps 6 and 7 and the
  table *Expected truncation, and everything else*: which anchors copies a restore check compares, and
  through which sequence number. The text of 0102 is unchanged.

## Context

**A restore is checked against every anchors copy** (0102 §15 step 6). The anchors repository is
append-only, and no prune is ever given it (0102 §11, §14), so it keeps every copy any host of the
installation made.

**A takeover leaves the old host's later copies behind.** Restore a run with head *H* onto a new host,
and the old host's copies made after that run hold checkpoints past *H*: links the restore lost. The
takeover's own check finds them ahead of the restored database, classifies them as the expected
truncation, and the operator acknowledges it (step 8). The new host then continues in the same
repositories (0102 §15, *takeover*).

**The new host writes its own history at the same sequence numbers.** Once its head passes the old
host's newest checkpoint, those checkpoints name links the database holds differently. Every later
restore check that reads the old host's copies then finds them "disagreeing at or before the head"
and stops, isolated, with no acknowledgement offered. A planned migration or a disaster takeover
therefore blocks every later restore of that installation: the next disaster recovery, a proof
restore, and a rollback of a migrated installation (S9-3). It fails closed, but on a common,
legitimate history.

**Issue #230 weighed three ways out.**
1. Exempt only what the earlier restore acknowledged, using what the restored database records about
   it.
2. Tell copies apart by the host that made them. A copy's host is only what the copy says.
3. Move the old host's copies aside at the takeover. The append-only server makes that a share-side
   operation, which the design avoids, and it would hide evidence from every later check.

This ADR takes option 1, with the safeguards the review of #230 asked for (§2 to §4).

## Decision

### 1. What changes

A restore check compares an anchors copy that holds **only history an earlier, acknowledged restore
lost** through that restore's head, not its own. Everything the copy shows **at or before** that
head still counts exactly as before. Every other copy is compared whole, as before. The report names
each such copy and the head it was compared through:

```
  <copy> holds history an earlier restore lost and acknowledged: it is compared through sequence <H>, that restore's head (ADR 0122).
```

Nothing else in 0102 §15 changes: the classifications, the stop for a disagreement at or before a
restore's own head, the refusal to acknowledge one, and Doctor's verdicts.

### 2. Which earlier restores count

The restored database is the only record a later host has of earlier restores. It holds, for each:
- the **`audit.restore.detected` record** with anchor evidence: the head it found, and the newest
  checkpoint of the anchor that showed it, by sequence, time and the first 16 hex digits of its link
  hash. Its idempotency key names that checkpoint, and keys are unique, so **no second record can name
  the same checkpoint**. A record whose key does not name exactly the checkpoint its metadata names is
  not read;
- an **`audit.gap.acknowledge`** caused by it, with the reason `restored-from-backup`, which
  `audit:acknowledge-gap` refuses unless that anchor classified as the expected truncation (0102 §15,
  S8a). A restore without one, or acknowledged only as `investigated` or `other`, exempts nothing.

**These rows are the database's word, and anything holding the database role could append one**
(`docs/development/security-audit.md`, *Restores*). Doctor does not trust them alone either. They are
used only as far as the signed copies bear them out:
- **Order.** A restore keeps every record up to its head. So a restore recorded **after** another
  can't have a head **before** that one's: the earlier record would have been lost. Such a record is
  not a restore, and exempts nothing. A record appended now therefore can never reach back past the
  newest real restore's head, where a disagreement the operator had to investigate would be.
- A record whose head is not before its own sequence number exempts nothing.
- **Attestation.** A copy outside the exempted ones must verify the restored chain, under a trusted
  key, through both records. The audit worker never signs over a chain that contradicts a checkpoint
  it signed, so a chain rewritten to hold such records is never attested.

### 3. Which copies are the history that restore lost

The restore's **own anchor** is the set of copies whose newest checkpoint is the one its record names.
Every one of them must:
- be this installation's, with a status that compares its checkpoints;
- hold every checkpoint after the restore's head under a trusted key, judged as the verification
  judged it: a key the verification trusted, from the keys given or a copy's own signing keys; a
  suspect key's checkpoint only where the suspect-key marker holds it;
- hold **the same checkpoints** after that head, every field equal (sequence, time, whole link hash,
  key and signature);
- **match the restored chain at none of them.** History a restore lost differs from the links that
  replaced it. A copy that matches there holds this chain's history, not a lost one.

Otherwise the restore exempts nothing, and its absence among the copies read exempts nothing either.

A copy is that restore's **lost history** when it holds a checkpoint after the head and every one it
holds after the head is one its own anchor holds there. A copy that holds anything else after the
head (a later checkpoint, another branch, a forged one) is compared whole. With several restores,
lowest head first, a copy belongs to one at most.

### 4. Why this exempts nothing real

Each exempted finding is a checkpoint, made by this installation's trusted key, that differs from the
restored chain after an earlier restore's head, and that is one of the checkpoints held by the copy
that restore found ahead of it. That is what the restore lost, and what its operator acknowledged as
lost. A disagreement at or before any restore's head, a checkpoint that no restore's own anchor holds,
a copy that mixes histories, an unsigned or forged checkpoint, or a restore record the signed copies
do not bear out, still stops the check.

### 5. A known limit

A checkpoint file keeps its newest 256 checkpoints. If more than that were made between a backup and
the takeover that restored it, the old host's earlier copies hold checkpoints that the takeover's own
anchor no longer does. Those copies are compared whole, and a later restore check stops, as before
this ADR: fail closed. Lifting that would need evidence the copies do not carry. It is left to a later
decision.

### 6. Where it applies

`audit-verify --restore-check` applies it, and through it every restore and the weekly restore check
(`deploy/ekklesia-install`). It decides the exempt copies before it records this restore's gaps, and
records no gap for them: a copy of an earlier restore's lost history that is still ahead of the
restored head shows that restore's gap, recorded and acknowledged then, not this one's. A restore
then acknowledges only its own gaps, and the installer never meets a `verified` or `unanchored-tail`
verdict that names a gap. Doctor's `audit.checkpoints` and `audit:acknowledge-gap` are unchanged. A
compromise recovery that starts new repositories (S12-5) leaves no old copies in them, so it never
needs this.

## Consequences

- A migrated or taken-over installation can be restored again, and checked weekly, without an
  investigation that has nothing to find.
- A restore check now reads the restored database's restore records, with one query, and judges
  signatures a second time for the copies it exempts.
- The rule is code in `core/src/audit/restore-check.ts` (`securityAuditAbandonedBranches`) and
  `core/src/audit/restore-classification.ts` (`readSecurityAuditRecordedRestores`), with a regression
  test per rule in `core/tests/security-audit-checkpoints.test.ts` and an end-to-end check against a
  real database in `core/tests/security-audit-checkpoints.integration.ts`. The host test of compromise
  recovery (#227, section 17) exercises it after a real takeover.

## Alternatives considered

- **Tell copies apart by their host** (option 2): it trusts what a copy says about itself.
- **Move the old copies aside** (option 3): a share-side operation the append-only design avoids, and
  it hides evidence from every later check.
- **Exempt copies by the detected record alone, without the order rule:** a record appended to the
  database could claim an earlier head and hide a disagreement the operator had to investigate.
- **Accept the stop and have the maintainer decide each case** (0102 §15's exit for a stopped
  restore): every takeover would turn into a stopped restore later, so it would not be an exception.
