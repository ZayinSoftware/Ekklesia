import { createHash, type Hash } from "node:crypto";
import type { SecurityAuditOperator } from "../audit/operations.js";
import { recordLedgerAltered, recordLedgerGapAccepted, recordLedgerReconciled } from "./audit.js";
import { encryptionUnavailable } from "./errors.js";
import {
  type LedgerFile,
  type LedgerFileMark,
  type LedgerFileRead,
  ledgerFileMark,
} from "./ledger-file.js";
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
  digestLedgerCopy,
  eraseKeys,
  lockLedger,
  readAuditedDestructions,
  readLedgerCopy,
  readLedgerCopyDigest,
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
 * **What was verified once is not believed for ever.** The copies are read again before every entry, and
 * whenever the keyring looks at the root key again, which is every few minutes. If a byte differs from
 * what this process verified, everything is compared anew before anything else happens.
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

/** The host's copy. */
export interface PrimaryLedgerCopy extends LedgerCopy {
  /** The part of the file that is entries this installation wrote. */
  readonly file: LedgerFileMark;
  /** The whole file, whatever is in it. */
  readonly whole: LedgerFileMark;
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
  const text = read.state === "missing" ? "" : read.text;
  const { bytes, entries, state } =
    read.state === "present" && seals.usable ? parseLedger(text, seals) : NOTHING_READ;
  return Object.freeze({
    entries,
    file: ledgerFileMark(text, bytes),
    name: "primary",
    state: read.state === "missing" ? "missing" : state,
    whole: ledgerFileMark(text),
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
  /** Whether the file and the database's copy hold, byte for byte, what this process verified last. */
  isUnchanged(db: EncryptionQueryable): Promise<boolean>;
  /** Erases every key that the verified entries list and that is still here: what a restored backup
   * brought back (ADR 0081 §9, step 4). Once after each comparison: until the next, nothing is new. */
  eraseListed(db: EncryptionQueryable): Promise<readonly string[]>;
  /**
   * Enters `keys` in the ledger file, flushed to disk, and in the database's copy, and returns their
   * entries. A key that is already listed is not entered twice: its first entry is returned. The
   * caller's transaction holds the ledger's lock. Copies that changed since they were verified are
   * compared anew first, and nothing is entered when they cannot be trusted.
   */
  enter(db: EncryptionQueryable, keys: readonly DestroyedKey[]): Promise<readonly LedgerKeyEntry[]>;
  /** The destroyed keys, by the entries this process verified and nothing else. What it returns stays
   * what it was, whatever is compared meanwhile. Throws while nothing is verified. */
  destroyed(): ReadonlyMap<string, DestroyedIdentity>;
}

/** What an entry says a destroyed key was. */
export type DestroyedIdentity = Pick<DestroyedKey, "dataClass" | "domain" | "owner" | "purpose">;

export interface KeyLedgerOptions {
  readonly file: LedgerFile;
  /** The ledger's own seals, with the key opened on `db` (ADR 0168 §1). */
  readonly seals: (db: EncryptionQueryable) => Promise<LedgerSeals>;
  /** Told when the ledger cannot be trusted. */
  readonly onProblem?: (finding: LedgerFinding & { readonly problem: LedgerProblem }) => void;
  readonly now?: () => number;
}

/** What this process verified last, and what shows whether any of it changed since. */
interface VerifiedLedger {
  readonly head: LedgerHead;
  /** The file up to the end of its last entry: the next one is written there. */
  readonly file: LedgerFileMark;
  /** The whole file. It can end with a line whose writing was cut short, which counts for nothing. */
  readonly whole: LedgerFileMark;
  /** The digest of the database's copy, ready to go on with. */
  readonly copy: Hash;
  readonly destroyed: Map<string, DestroyedIdentity>;
}

export function createKeyLedger(options: KeyLedgerOptions): KeyLedger {
  const { file } = options;
  const now = options.now ?? (() => Date.now());
  let verified: VerifiedLedger | undefined;
  /** Whether a comparison may have found entries that nothing was erased for yet. */
  let mayListMore = false;

  /** One object for each kind of key: a ledger has many entries, and few of these. */
  const identities = new Map<string, DestroyedIdentity>();
  const addDestroyed = (
    destroyed: Map<string, DestroyedIdentity>,
    entries: readonly LedgerEntry[],
  ): Map<string, DestroyedIdentity> => {
    for (const entry of entries) {
      if (entry.kind !== "key") continue;
      const { dataClass, domain, owner, purpose } = entry;
      const name = `${purpose} ${owner} ${domain} ${dataClass}`;
      const identity = identities.get(name) ?? Object.freeze({ dataClass, domain, owner, purpose });
      identities.set(name, identity);
      destroyed.set(entry.keyId, identity);
    }
    return destroyed;
  };

  const isUnchanged = async (db: EncryptionQueryable): Promise<boolean> => {
    if (verified === undefined) return false;
    const read = await file.read();
    if (read.state === "missing") return false;
    const { bytes, digest } = ledgerFileMark(read.text);
    return (
      bytes === verified.whole.bytes &&
      digest === verified.whole.digest &&
      (await readLedgerCopyDigest(db)) === verified.copy.copy().digest("hex")
    );
  };

  /** Compares everything, mends the copies, and remembers what was verified. The caller's transaction
   * holds the ledger's lock. */
  const compare = async (
    db: EncryptionQueryable,
    seals: LedgerSeals,
    input: LedgerEvidenceInput & { readonly accept?: SecurityAuditOperator },
  ): Promise<LedgerReconciliation> => {
    verified = undefined;
    const { database, finding, primary } = await readLedger(db, file, seals, input);
    const { problem } = finding;
    if (problem !== undefined && input.accept === undefined) {
      options.onProblem?.({ ...finding, problem });
      throw encryptionUnavailable(`ledger-${problem}`);
    }
    const time = new Date(now());
    const chain =
      problem === undefined ? finding.chain : acceptLedgerGap(finding, time.toISOString(), seals);

    // The file first, flushed: it is never behind the database's copy.
    const inFile = heldPart(chain, primary);
    const fileRepaired = inFile !== chain.length;
    let written: LedgerFileMark | undefined;
    if (inFile === undefined) {
      written = await file.replace(chain, time);
    } else if (fileRepaired) {
      written = await file.append(primary.file, chain.slice(inFile));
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
    mayListMore = true;
    verified = {
      copy: digestLedgerCopy(createHash("sha256"), chain),
      destroyed: addDestroyed(new Map(), chain),
      file: written ?? primary.file,
      head,
      whole: written ?? primary.whole,
    };
    return Object.freeze({
      accepted: problem,
      altered: finding.altered,
      databaseRepaired,
      fileRepaired,
      head,
      missing:
        finding.missingThrough === undefined
          ? undefined
          : { from: ledgerHead(finding.chain).seq + 1, through: finding.missingThrough.seq },
    });
  };

  return Object.freeze({
    isUnchanged,

    reconcile: (
      db: EncryptionQueryable,
      input: LedgerEvidenceInput & { readonly accept?: SecurityAuditOperator } = {},
    ) =>
      inKeyTransaction(db, async () => {
        await lockLedger(db);
        return compare(db, await options.seals(db), input);
      }),

    async eraseListed(db: EncryptionQueryable): Promise<readonly string[]> {
      if (verified === undefined || !mayListMore) return [];
      const { destroyed, head } = verified;
      const erased = await inKeyTransaction(db, async () => {
        await lockLedger(db);
        // By what was verified, never by what the database's copy says by now.
        const ids = await eraseKeys(db, [...destroyed.keys()]);
        if (ids.length > 0) {
          await recordLedgerReconciled(db, {
            databaseRepaired: false,
            fileRepaired: false,
            head,
            keysErased: ids.length,
          });
        }
        return ids;
      });
      mayListMore = false;
      return erased;
    },

    async enter(
      db: EncryptionQueryable,
      keys: readonly DestroyedKey[],
    ): Promise<readonly LedgerKeyEntry[]> {
      if (keys.length === 0) return [];
      const seals = await options.seals(db);
      // Another process may have entered keys, and somebody else may have changed anything.
      if (!(await isUnchanged(db))) await compare(db, seals, {});
      const current = verified;
      if (current === undefined) throw encryptionUnavailable("ledger-missing");
      // One may have stopped between entering a key and erasing it.
      const entered = new Map(
        keys.some(({ keyId }) => current.destroyed.has(keyId))
          ? primaryCopy(await file.read(), seals).entries.flatMap((entry) =>
              entry.kind === "key" ? [[entry.keyId, entry] as const] : [],
            )
          : [],
      );
      const at = new Date(now()).toISOString();
      const added: LedgerKeyEntry[] = [];
      let { head } = current;
      const result = keys.map((key) => {
        const listed = entered.get(key.keyId);
        if (listed !== undefined) return listed;
        const entry = nextKeyEntry(head, key, at, seals);
        head = entry;
        added.push(entry);
        return entry;
      });
      if (added.length > 0) {
        // It is read once more here, and must still be what was verified.
        const mark = await file.append(current.file, added);
        await appendLedgerCopy(db, added);
        verified = {
          copy: digestLedgerCopy(current.copy, added),
          destroyed: addDestroyed(current.destroyed, added),
          file: mark,
          head: ledgerHead(added),
          whole: mark,
        };
      }
      return Object.freeze(result);
    },

    destroyed(): ReadonlyMap<string, DestroyedIdentity> {
      if (verified === undefined) throw encryptionUnavailable("ledger-missing");
      return verified.destroyed;
    },
  });
}
