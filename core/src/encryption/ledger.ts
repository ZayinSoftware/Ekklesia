import type { SecurityAuditOperator } from "../audit/operations.js";
import { recordLedgerAltered, recordLedgerGapAccepted, recordLedgerReconciled } from "./audit.js";
import { encryptionUnavailable } from "./errors.js";
import type { LedgerFile, LedgerFileRead } from "./ledger-file.js";
import {
  type DestroyedKey,
  type LedgerEntry,
  type LedgerHead,
  type LedgerKeyEntry,
  type LedgerSeals,
  ledgerHead,
  nextKeyEntry,
  parseLedger,
} from "./ledger-format.js";
import {
  acceptLedgerGap,
  compareLedgerCopies,
  type LedgerCopy,
  type LedgerFinding,
  type LedgerProblem,
} from "./ledger-reconcile.js";
import {
  type AuditedDestructions,
  appendLedgerCopy,
  eraseKeys,
  lockLedger,
  readAuditedDestructions,
  readLedgerCopy,
  readLedgerCopyLength,
  replaceLedgerCopy,
} from "./ledger-store.js";
import { type EncryptionQueryable, inKeyTransaction } from "./store.js";

/**
 * The destroyed-key ledger as this process uses it (ADR 0081 §9): its copies compared and made to
 * match before anything encrypted is read, and entries added before a key is erased.
 *
 * **It fails closed.** While the copies disagree, or none outside the database can be read, or a known
 * destruction is in none of them, encrypted data stays unavailable: serving it could bring back what
 * was deliberately destroyed. Only an operator, by a recorded host command, goes on from there.
 *
 * **It never destroys a key for an entry it did not write** (ADR 0168 §2). A copy with one is altered:
 * what follows it counts for nothing, and that it was found is recorded. The host's own copy is never
 * altered by accident, so there it is a reason to stop as well.
 */
export interface LedgerEvidenceInput {
  /** Copies an operator gives, as text: from the key-set backup, or kept elsewhere. */
  readonly supplied?: readonly string[];
  /** The newest heads an operator holds from outside this host. */
  readonly heads?: readonly LedgerHead[];
}

/** The host's copy, and how many of its bytes are entries this installation wrote. */
export interface PrimaryLedgerCopy extends LedgerCopy {
  readonly bytes: number;
}

export interface LedgerReading {
  readonly primary: PrimaryLedgerCopy;
  readonly database: LedgerCopy;
  readonly supplied: readonly LedgerCopy[];
  readonly audit: AuditedDestructions;
  readonly finding: LedgerFinding;
}

/** What a copy is when the ledger's own key cannot be used: nothing in it shows who wrote it. */
const NOTHING_READ = Object.freeze({
  bytes: 0,
  entries: Object.freeze([]),
  state: "damaged" as const,
});

function primaryCopy(read: LedgerFileRead, seals: LedgerSeals): PrimaryLedgerCopy {
  if (read.state === "missing") {
    return Object.freeze({ ...NOTHING_READ, name: "primary", state: "missing" });
  }
  return Object.freeze({
    ...(seals.usable ? parseLedger(read.text, seals) : NOTHING_READ),
    name: "primary",
  });
}

/** The copies and the audit's evidence, compared. Changes nothing. */
export async function readLedger(
  db: EncryptionQueryable,
  file: LedgerFile,
  seals: LedgerSeals,
  input: LedgerEvidenceInput = {},
): Promise<LedgerReading> {
  const primary = primaryCopy(await file.read(), seals);
  const database = seals.usable
    ? await readLedgerCopy(db, seals)
    : Object.freeze({ entries: Object.freeze([]), name: "database", state: "damaged" } as const);
  const supplied = (input.supplied ?? []).map((text): LedgerCopy => {
    const { entries, state } = seals.usable ? parseLedger(text, seals) : NOTHING_READ;
    return Object.freeze({ entries, name: "supplied", state });
  });
  const audit = await readAuditedDestructions(db, seals);
  const finding = compareLedgerCopies({
    audit: audit.entries,
    copies: [primary, database, ...supplied],
    heads: input.heads ?? [],
  });
  return Object.freeze({ audit, database, finding, primary, supplied: Object.freeze(supplied) });
}

/** How many of `chain`'s entries a copy already holds, or `undefined` when the chain does not go on
 * from it and it must be replaced. */
function heldPart(
  chain: readonly LedgerEntry[],
  copy: Pick<LedgerCopy, "entries" | "state">,
): number | undefined {
  const { length } = copy.entries;
  if (copy.state !== "verified") return undefined;
  return length === 0 || chain[length - 1]?.hash === copy.entries.at(-1)?.hash ? length : undefined;
}

export interface LedgerReconciliation {
  readonly head: LedgerHead;
  readonly fileRepaired: boolean;
  readonly databaseRepaired: boolean;
  /** Set when an operator's acceptance was needed and used. */
  readonly accepted: LedgerProblem | undefined;
  /** With `accepted`: the entries known to exist that no copy has, when that is known. */
  readonly missing: { readonly from: number; readonly through: number } | undefined;
  /** The copies that held an entry this installation did not write. Nothing was destroyed for one. */
  readonly altered: LedgerFinding["altered"];
}

export interface KeyLedger {
  /**
   * Compares the copies and makes each hold the longest chain (ADR 0081 §9, steps 1 to 4). Throws
   * `ENCRYPTION_UNAVAILABLE` when they cannot be trusted, unless `accept` names the operator who
   * accepts that.
   */
  reconcile(
    db: EncryptionQueryable,
    input?: LedgerEvidenceInput & { readonly accept?: SecurityAuditOperator },
  ): Promise<LedgerReconciliation>;
  /** Erases every key that the entries verified by `reconcile` list and that is still here: what a
   * restored backup brought back (ADR 0081 §9, step 4). */
  eraseListed(db: EncryptionQueryable): Promise<readonly string[]>;
  /**
   * Enters `keys` in the ledger file, flushed to disk, and in the database's copy, and returns their
   * entries. A key that is already listed is not entered twice: its first entry is returned. The
   * caller's transaction holds the ledger's lock.
   */
  enter(db: EncryptionQueryable, keys: readonly DestroyedKey[]): Promise<readonly LedgerKeyEntry[]>;
}

export interface KeyLedgerOptions {
  readonly file: LedgerFile;
  /** The ledger's own seals, with the key opened on `db` (ADR 0168 §1). */
  readonly seals: (db: EncryptionQueryable) => Promise<LedgerSeals>;
  /** Told when the ledger cannot be trusted. */
  readonly onProblem?: (finding: LedgerFinding & { readonly problem: LedgerProblem }) => void;
  readonly now?: () => number;
}

/** What this process last verified of the file. */
interface VerifiedFile {
  readonly bytes: number;
  readonly head: LedgerHead;
  readonly keyIds: Set<string>;
}

function keyIdsOf(entries: readonly LedgerEntry[]): Set<string> {
  return new Set(entries.flatMap((entry) => (entry.kind === "key" ? [entry.keyId] : [])));
}

export function createKeyLedger(options: KeyLedgerOptions): KeyLedger {
  const { file } = options;
  const now = options.now ?? (() => Date.now());
  let verified: VerifiedFile | undefined;

  /** The file's entries, which must be a whole chain that goes on from what was verified before. */
  const readVerified = async (
    seals: LedgerSeals,
  ): Promise<{
    readonly entries: readonly LedgerEntry[];
    readonly state: VerifiedFile;
  }> => {
    const { bytes, entries, state } = primaryCopy(await file.read(), seals);
    if (state !== "verified") {
      throw encryptionUnavailable(state === "altered" ? "ledger-altered" : "ledger-missing");
    }
    const before = verified?.head;
    if (
      before !== undefined &&
      before.seq > 0 &&
      !entries.some((entry) => entry.seq === before.seq && entry.hash === before.hash)
    ) {
      throw encryptionUnavailable("ledger-behind");
    }
    return { entries, state: { bytes, head: ledgerHead(entries), keyIds: keyIdsOf(entries) } };
  };

  return Object.freeze({
    reconcile: (
      db: EncryptionQueryable,
      input: LedgerEvidenceInput & { readonly accept?: SecurityAuditOperator } = {},
    ) =>
      inKeyTransaction(db, async () => {
        await lockLedger(db);
        const seals = await options.seals(db);
        const { database, finding, primary } = await readLedger(db, file, seals, input);
        const { problem } = finding;
        if (problem !== undefined && input.accept === undefined) {
          verified = undefined;
          options.onProblem?.({ ...finding, problem });
          throw encryptionUnavailable(`ledger-${problem}`);
        }
        const time = new Date(now());
        const chain =
          problem === undefined
            ? finding.chain
            : acceptLedgerGap(finding, time.toISOString(), seals);

        // The file first, flushed: it is never behind the database's copy.
        const inFile = heldPart(chain, primary);
        const fileRepaired = inFile !== chain.length;
        let { bytes } = primary;
        if (inFile === undefined) {
          bytes = await file.replace(chain, time);
        } else if (fileRepaired) {
          bytes = await file.append(bytes, chain.slice(inFile));
        }
        const inDatabase = heldPart(chain, database);
        const databaseRepaired = inDatabase !== chain.length;
        if (inDatabase === undefined) {
          await replaceLedgerCopy(db, chain);
        } else {
          await appendLedgerCopy(db, chain.slice(inDatabase));
        }

        const head = ledgerHead(chain);
        for (const copy of finding.altered) await recordLedgerAltered(db, copy, head);
        if (problem !== undefined && input.accept !== undefined) {
          await recordLedgerGapAccepted(
            db,
            {
              before: ledgerHead(finding.chain),
              head,
              missingThrough: finding.missingThrough,
              problem,
            },
            input.accept,
          );
        } else if (fileRepaired || databaseRepaired) {
          await recordLedgerReconciled(db, { databaseRepaired, fileRepaired, head, keysErased: 0 });
        }
        verified = { bytes, head, keyIds: keyIdsOf(chain) };
        return Object.freeze({
          accepted: problem,
          altered: finding.altered,
          databaseRepaired,
          fileRepaired,
          head,
          missing:
            finding.missingThrough === undefined
              ? undefined
              : {
                  from: ledgerHead(finding.chain).seq + 1,
                  through: finding.missingThrough.seq,
                },
        });
      }),

    eraseListed: (db: EncryptionQueryable) =>
      inKeyTransaction(db, async () => {
        await lockLedger(db);
        // By what was verified, never by what the database's copy says by now.
        const erased = await eraseKeys(db, [...(verified?.keyIds ?? [])]);
        if (erased.length > 0) {
          await recordLedgerReconciled(db, {
            databaseRepaired: false,
            fileRepaired: false,
            head: verified?.head ?? ledgerHead([]),
            keysErased: erased.length,
          });
        }
        return erased;
      }),

    async enter(
      db: EncryptionQueryable,
      keys: readonly DestroyedKey[],
    ): Promise<readonly LedgerKeyEntry[]> {
      if (keys.length === 0) return [];
      const seals = await options.seals(db);
      let current = verified;
      let entries: readonly LedgerEntry[] = [];
      // Another process may have added entries, and one may have stopped between entering a key and
      // erasing it. Then the file is read again, whole, and the database's copy caught up with it.
      if (
        current === undefined ||
        (await file.size()) !== current.bytes ||
        keys.some((key) => current?.keyIds.has(key.keyId))
      ) {
        ({ entries, state: current } = await readVerified(seals));
        const copied = await readLedgerCopyLength(db);
        await appendLedgerCopy(
          db,
          entries.filter((entry) => entry.seq > copied),
        );
      }
      const at = new Date(now()).toISOString();
      const added: LedgerKeyEntry[] = [];
      let { head } = current;
      const result = keys.map((key) => {
        const listed = entries.find(
          (entry): entry is LedgerKeyEntry => entry.kind === "key" && entry.keyId === key.keyId,
        );
        if (listed !== undefined) return listed;
        const entry = nextKeyEntry(head, key, at, seals);
        head = entry;
        added.push(entry);
        return entry;
      });
      if (added.length > 0) {
        const bytes = await file.append(current.bytes, added);
        for (const entry of added) current.keyIds.add(entry.keyId);
        current = { bytes, head: ledgerHead(added), keyIds: current.keyIds };
        await appendLedgerCopy(db, added);
      }
      verified = current;
      return Object.freeze(result);
    },
  });
}
