import {
  gapEntry,
  type LedgerEntry,
  type LedgerHead,
  type LedgerKeyEntry,
  ledgerEntryFollows,
  ledgerHead,
  nextKeyEntry,
} from "./ledger-format.js";

/**
 * Comparing the copies of the destroyed-key ledger (ADR 0081 §9, *Integrity and rollback
 * protection*). Pure: it reads and writes nothing.
 *
 * Entries are only ever appended and key ids are never reused, so the longest copy is always the
 * safest one. What must never happen is trusting a copy that forgot a destruction, because the key
 * could then come back from a backup.
 */

/** One whole copy, as it was read. `supplied` is one an operator gave: the key-set backup's, or one
 * kept elsewhere. Only `database` is restored together with the database. */
export interface LedgerCopy {
  readonly name: "primary" | "database" | "supplied";
  readonly state: "verified" | "missing" | "damaged";
  /** Verified entries, from the first on. Empty unless `state` is `verified`. */
  readonly entries: readonly LedgerEntry[];
}

export type LedgerProblem =
  /** No copy outside the database can be read, so nothing shows whether the database was restored. */
  | "missing"
  /** A known destruction is in no copy: the ledger was rolled back, or its newer part is missing. */
  | "behind"
  /** Two copies disagree about an entry. */
  | "forked";

export interface LedgerFinding {
  /** Undefined when the copies agree and reach every known head. */
  readonly problem: LedgerProblem | undefined;
  /** The longest chain the copies support. */
  readonly chain: readonly LedgerEntry[];
  /** Destroyed keys a copy or the audit names and `chain` does not, on a problem. */
  readonly unlisted: readonly LedgerKeyEntry[];
  /** The newest entry known to exist past the end of `chain`. */
  readonly missingThrough: LedgerHead | undefined;
}

export interface LedgerEvidence {
  readonly copies: readonly LedgerCopy[];
  /**
   * The entries the audit's `encryption.key.destroy` records carry, in any order. Older ones may have
   * been pruned, so they are evidence of single entries and never a whole copy.
   */
  readonly audit: readonly LedgerKeyEntry[];
  /** Heads an operator holds, from outside this host. */
  readonly heads: readonly LedgerHead[];
}

function agreesAt(chain: ReadonlyMap<number, LedgerEntry>, head: LedgerHead): boolean {
  return chain.get(head.seq)?.hash === head.hash;
}

/** An accepted gap covers what it says was lost, for good. */
function coveredByGap(chain: readonly LedgerEntry[], seq: number): boolean {
  return chain.some(
    (entry) => entry.kind === "gap" && entry.missingFrom <= seq && seq <= entry.missingThrough,
  );
}

export function compareLedgerCopies(evidence: LedgerEvidence): LedgerFinding {
  const verified = evidence.copies.filter((copy) => copy.state === "verified");
  const longest = verified.reduce<readonly LedgerEntry[]>(
    (found, copy) => (ledgerHead(copy.entries).seq > ledgerHead(found).seq ? copy.entries : found),
    [],
  );
  const chain: LedgerEntry[] = [...longest];

  // The audit can hold entries that every copy lost: added while they follow on, one by one.
  const bySeqInAudit = [...evidence.audit].sort((a, b) => a.seq - b.seq);
  for (const entry of bySeqInAudit) {
    if (ledgerEntryFollows(ledgerHead(chain), entry)) chain.push(entry);
  }

  const bySeq = new Map(chain.map((entry) => [entry.seq, entry]));
  const listed = new Set(chain.flatMap((entry) => (entry.kind === "key" ? [entry.keyId] : [])));
  const known = [...verified.flatMap((copy) => copy.entries), ...evidence.audit].filter(
    (entry): entry is LedgerKeyEntry => entry.kind === "key",
  );
  const unlisted = [
    ...new Map(
      known.filter((entry) => !listed.has(entry.keyId)).map((entry) => [entry.keyId, entry]),
    ).values(),
  ];

  const end = ledgerHead(chain);
  // A copy's last hash covers all of its entries, so comparing that one compares the whole copy.
  const copyHeads = verified.map((copy) => ledgerHead(copy.entries)).filter((head) => head.seq > 0);
  // An entry the audit names and the chain lists at another place was entered again when an operator
  // accepted a fork or a gap: it is not a disagreement any more.
  const auditHeads = evidence.audit.filter((entry) => !listed.has(entry.keyId));
  const heads: readonly LedgerHead[] = [...copyHeads, ...auditHeads, ...evidence.heads];
  const past = heads.filter((head) => head.seq > end.seq);
  const forked = heads.some(
    (head) => head.seq <= end.seq && !agreesAt(bySeq, head) && !coveredByGap(chain, head.seq),
  );
  const missingThrough = past.reduce<LedgerHead | undefined>(
    (found, head) => (found === undefined || head.seq > found.seq ? head : found),
    undefined,
  );
  const independent = verified.some((copy) => copy.name !== "database");

  const problem: LedgerProblem | undefined = forked
    ? "forked"
    : missingThrough !== undefined || unlisted.length > 0
      ? "behind"
      : independent
        ? undefined
        : "missing";
  return Object.freeze({
    chain: Object.freeze(chain),
    missingThrough:
      missingThrough === undefined
        ? undefined
        : Object.freeze({ hash: missingThrough.hash, seq: missingThrough.seq }),
    problem,
    unlisted: Object.freeze(unlisted),
  });
}

/**
 * The chain to go on with once an operator accepts that nothing better exists: every entry any copy
 * has is applied, and what is known to be missing is written down as a gap.
 */
export function acceptLedgerGap(finding: LedgerFinding, at: string): readonly LedgerEntry[] {
  const chain: LedgerEntry[] = [...finding.chain];
  if (finding.missingThrough !== undefined) {
    chain.push(gapEntry(ledgerHead(chain), finding.missingThrough, at));
  }
  for (const entry of finding.unlisted) {
    chain.push(nextKeyEntry(ledgerHead(chain), entry, entry.at));
  }
  return Object.freeze(chain);
}
