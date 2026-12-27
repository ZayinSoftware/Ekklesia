import type { SecurityAuditOperator } from "../audit/operations.js";
import { recordLedgerGapAccepted, recordLedgerReconciled } from "./audit.js";
import { encryptionUnavailable } from "./errors.js";
import type { LedgerFile, LedgerFileRead } from "./ledger-file.js";
import {
  type DestroyedKey,
  type LedgerEntry,
  type LedgerHead,
  type LedgerKeyEntry,
  ledgerHead,
  nextKeyEntry,
} from "./ledger-format.js";
import {
  acceptLedgerGap,
  compareLedgerCopies,
  type LedgerCopy,
  type LedgerFinding,
  type LedgerProblem,
} from "./ledger-reconcile.js";
import {
  appendLedgerCopy,
  eraseListedKeys,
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
 */
export interface LedgerEvidenceInput {
  /** Copies an operator gives: from the key-set backup, or kept elsewhere. */
  readonly supplied?: readonly LedgerCopy[];
  /** The newest heads an operator holds from outside this host. */
  readonly heads?: readonly LedgerHead[];
}

export interface LedgerReading {
  readonly file: LedgerFileRead;
  readonly database: LedgerCopy;
  readonly finding: LedgerFinding;
}

/** The copies and the audit's evidence, compared. Changes nothing. */
export async function readLedger(
  db: EncryptionQueryable,
  file: LedgerFile,
  input: LedgerEvidenceInput = {},
): Promise<LedgerReading> {
  const read = await file.read();
  const primary: LedgerCopy = {
    entries: read.state === "verified" ? read.entries : [],
    name: "primary",
    state: read.state,
  };
  const database = await readLedgerCopy(db);
  const finding = compareLedgerCopies({
    audit: await readAuditedDestructions(db),
    copies: [primary, database, ...(input.supplied ?? [])],
    heads: input.heads ?? [],
  });
  return Object.freeze({ database, file: read, finding });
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
  /** Erases every key that is listed and still here: what a restored backup brought back. */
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
  const readVerified = async (): Promise<{
    readonly entries: readonly LedgerEntry[];
    readonly state: VerifiedFile;
  }> => {
    const read = await file.read();
    if (read.state !== "verified") throw encryptionUnavailable("ledger-missing");
    const { bytes, entries } = read;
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
        const { database, file: primary, finding } = await readLedger(db, file, input);
        const { problem } = finding;
        if (problem !== undefined && input.accept === undefined) {
          verified = undefined;
          options.onProblem?.({ ...finding, problem });
          throw encryptionUnavailable(`ledger-${problem}`);
        }
        const time = new Date(now());
        const chain =
          problem === undefined ? finding.chain : acceptLedgerGap(finding, time.toISOString());

        // The file first, flushed: it is never behind the database's copy.
        const inFile = primary.state === "verified" ? heldPart(chain, primary) : undefined;
        const fileRepaired = inFile !== chain.length;
        let bytes = primary.state === "verified" ? primary.bytes : 0;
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
        const erased = await eraseListedKeys(db);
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
      let current = verified;
      let entries: readonly LedgerEntry[] = [];
      // Another process may have added entries, and one may have stopped between entering a key and
      // erasing it. Then the file is read again, whole, and the database's copy caught up with it.
      if (
        current === undefined ||
        (await file.size()) !== current.bytes ||
        keys.some((key) => current?.keyIds.has(key.keyId))
      ) {
        ({ entries, state: current } = await readVerified());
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
        const entry = nextKeyEntry(head, key, at);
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
