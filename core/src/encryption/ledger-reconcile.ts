import {
  gapEntry,
  type LedgerEntry,
  type LedgerHead,
  type LedgerKeyEntry,
  type LedgerSeals,
  type LedgerTextState,
  ledgerEntryFollows,
  ledgerHead,
  nextKeyEntry,
} from "./ledger-format.js";

/**
 * Comparing the copies of the destroyed-key ledger (ADR 0081 §9, *Integrity and rollback
 * protection*; ADR 0168 §2). Pure: it reads and writes nothing.
 *
 * Two things must never happen: trusting a copy that forgot a destruction, because the key could then
 * come back from a backup; and destroying a key because of an entry this installation did not write. So
 * only entries whose seal verified get here, and among those the longest chain is the safest one:
 * entries are only ever appended, and key ids are never reused.
 */

/** One whole copy, as it was read. `supplied` is one an operator gave: the key-set backup's, or one
 * kept elsewhere. Only `database` is restored together with the database. */
export interface LedgerCopy {
  readonly name: "primary" | "database" | "supplied";
  readonly state: LedgerTextState | "missing";
  /** The entries this installation wrote, from the first on, up to whatever is damaged or altered. */
  readonly entries: readonly LedgerEntry[];
}

export type LedgerProblem =
  /** No copy outside the database can be read, so nothing shows whether the database was restored. */
  | "missing"
  /** The host's copy holds an entry this installation did not write, and no other copy outside the
   * database can stand in for it. */
  | "altered"
  /** A known destruction is in no copy: the ledger was rolled back, or its newer part is missing. */
  | "behind"
  /** Two copies disagree about an entry. */
  | "forked";

export interface LedgerFinding {
  /** Undefined when the copies agree and reach every known head. An altered copy is then left out. */
  readonly problem: LedgerProblem | undefined;
  /** The longest chain the copies support. */
  readonly chain: readonly LedgerEntry[];
  /** Destroyed keys a copy or the audit names and `chain` does not, on a problem. */
  readonly unlisted: readonly LedgerKeyEntry[];
  /** The newest entry known to exist past the end of `chain`. */
  readonly missingThrough: LedgerHead | undefined;
  /** The copies that hold an entry this installation did not write. */
  readonly altered: readonly LedgerCopy["name"][];
}

export interface LedgerEvidence {
  readonly copies: readonly LedgerCopy[];
  /**
   * The entries the audit's `encryption.key.destroy` records carry, in any order, each with a seal that
   * verified. Older ones may have been pruned, so they are evidence of single entries and never a whole
   * copy.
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
  const { copies } = evidence;
  const longest = copies.reduce<readonly LedgerEntry[]>(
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
  const known = [...copies.flatMap((copy) => copy.entries), ...evidence.audit].filter(
    (entry): entry is LedgerKeyEntry => entry.kind === "key",
  );
  const unlisted = [
    ...new Map(
      known.filter((entry) => !listed.has(entry.keyId)).map((entry) => [entry.keyId, entry]),
    ).values(),
  ];

  const end = ledgerHead(chain);
  // A copy's last hash covers all of its entries, so comparing that one compares the whole copy.
  const copyHeads = copies.map((copy) => ledgerHead(copy.entries)).filter((head) => head.seq > 0);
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
  const independent = copies.some((copy) => copy.name !== "database" && copy.state === "verified");
  const altered = copies.flatMap((copy) => (copy.state === "altered" ? [copy.name] : []));

  const problem: LedgerProblem | undefined = forked
    ? "forked"
    : missingThrough !== undefined || unlisted.length > 0
      ? "behind"
      : independent
        ? undefined
        : altered.includes("primary")
          ? "altered"
          : "missing";
  return Object.freeze({
    altered: Object.freeze(altered),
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
 * The chain to go on with once an operator accepts that nothing better exists: every entry of
 * this installation's that any copy has is applied, and what is known to be missing is written down as a gap.
 */
export function acceptLedgerGap(
  finding: LedgerFinding,
  at: string,
  seals: LedgerSeals,
): readonly LedgerEntry[] {
  const chain: LedgerEntry[] = [...finding.chain];
  if (finding.missingThrough !== undefined) {
    chain.push(gapEntry(ledgerHead(chain), finding.missingThrough, at, seals));
  }
  for (const entry of finding.unlisted) {
    chain.push(nextKeyEntry(ledgerHead(chain), entry, entry.at, seals));
  }
  return Object.freeze(chain);
}
