import { recordEncryptionKeyDestroyed } from "./audit.js";
import {
  assertEncryptionRecordId,
  assertEncryptionSubject,
  type EncryptionDomain,
} from "./domains.js";
import { EncryptionError } from "./errors.js";
import type { HoldCheck } from "./holds.js";
import type { KeyLedger } from "./ledger.js";
import {
  completeDestruction,
  type DestructionTarget,
  decideDestruction,
  eraseKeys,
  holdDestruction,
  forgetDeletions,
  insertDestruction,
  lockHolds,
  lockLedger,
  lockPendingDestruction,
  type PendingDestruction,
  readKeysToDestroy,
  readPendingDestructions,
  type StoredDestruction,
} from "./ledger-store.js";
import { type EncryptionQueryable, inKeyTransaction, readActiveDomainKey } from "./store.js";

/**
 * Destroying keys, in two phases (ADR 0083 §1), so that a key is never destroyed for a deletion that
 * did not happen, or for data a legal hold covers:
 *
 * 1. **In the deletion's own transaction**, the hold check passes and the destruction is asked for, in a
 *    row that says nothing readable of whose it is (`destruction-seal.ts`). Nothing is entered in the
 *    ledger and nothing is erased. If the deletion rolls back, nothing is pending, and the data stays
 *    readable.
 * 2. **After it commits**, holds are checked again, and the destruction is **decided**, in a transaction
 *    of its own that holds the hold registry's lock (ADR 0168 §3). Then each key is entered in the ledger
 *    file, which is flushed to disk, and only then is its material erased.
 *
 * Deciding is the one point of no return, and it comes before the ledger. So a hold is either there in
 * time, and nothing was entered, or its placing finds the decision (`readHoldCoverage`) and says that it
 * came too late. Never both a hold that was accepted and a key that is gone. Both take the hold registry's
 * lock here, in Core, whatever a registry does itself.
 *
 * A crash between any two steps leaves work to finish, which the next pass does, here or in any other
 * process, and at the next start before anything encrypted is read.
 */
export interface DestructionRequest {
  /** The deletion's own id: opaque, never whose data it is. */
  readonly deletionId: string;
  readonly domain: EncryptionDomain;
  readonly target: DestructionTarget;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function assertDestructionTarget(target: DestructionTarget): void {
  if (target.kind === "subject") {
    assertEncryptionSubject(target.subject);
  } else {
    assertEncryptionRecordId(target.recordId);
  }
}

export function assertDestructionRequest({ deletionId, target }: DestructionRequest): void {
  if (typeof deletionId !== "string" || !uuidPattern.test(deletionId)) {
    throw new EncryptionError("ENCRYPTION_INPUT_INVALID");
  }
  assertDestructionTarget(target);
}

/** Phase one, on the deletion's own connection, inside its transaction. `stored` is the request, sealed
 * before this: once the hold registry is locked, nothing here waits for a key. */
export async function requestKeyDestruction(
  transaction: EncryptionQueryable,
  holds: HoldCheck,
  { domain, target }: DestructionRequest,
  stored: StoredDestruction,
): Promise<void> {
  await lockHolds(transaction);
  if (await holds.covers(transaction, { domain, target })) {
    throw new EncryptionError("ENCRYPTION_DESTRUCTION_HELD");
  }
  await insertDestruction(transaction, stored);
}

export interface DestructionPass {
  /** The keys erased by this pass. */
  readonly destroyed: readonly string[];
  /** How many deletions a legal hold keeps waiting. */
  readonly held: number;
}

/** What finishing destructions needs of the keyring. */
export interface KeyDestructionTools {
  readonly ledger: KeyLedger;
  readonly holds: HoldCheck;
  /** What a stored request is about, opened on the connection it was read on. */
  open(db: EncryptionQueryable, stored: StoredDestruction): Promise<DestructionRequest>;
  /**
   * How long finishing one deletion waits for a lock. A deletion that names several things holds the
   * hold registry's lock while it waits for a key, and keys are opened on the connection this runs on.
   * PostgreSQL cannot see that the two wait for each other, so this one gives way; the next pass goes on.
   */
  readonly lockTimeoutMs: number;
}

type DestructionStep = "decided" | "held" | "done";

/** Runs one step of finishing a deletion: one process at a time, so that each key is entered in the
 * ledger once. `undefined` when another process finished it. */
function inDestruction<T>(
  db: EncryptionQueryable,
  { lockTimeoutMs, open }: KeyDestructionTools,
  id: string,
  step: (request: DestructionRequest, stored: PendingDestruction) => Promise<T>,
): Promise<T | undefined> {
  return inKeyTransaction(db, async () => {
    await db.query("SELECT set_config('lock_timeout', $1, true)", [`${lockTimeoutMs}ms`]);
    await lockLedger(db);
    const stored = await lockPendingDestruction(db, id);
    return stored === undefined ? undefined : step(await open(db, stored), stored);
  });
}

/** Whether the keys may go: asked once for each deletion, and answered for good. */
async function decideOne(
  db: EncryptionQueryable,
  tools: KeyDestructionTools,
  id: string,
): Promise<DestructionStep> {
  const step = await inDestruction<DestructionStep>(db, tools, id, async (request, stored) => {
    if (stored.decided) return "decided";
    const { domain, target } = request;
    await lockHolds(db);
    if (await tools.holds.covers(db, { domain, target })) {
      await holdDestruction(db, id);
      return "held";
    }
    // Making a key in this domain waits for this lock, and then finds the destruction and refuses. So
    // no key of this subject or record can be made after the ones read here.
    await readActiveDomainKey(db, domain, { lock: true });
    const keys = await readKeysToDestroy(db, request);
    await decideDestruction(
      db,
      id,
      keys.map((key) => key.id),
    );
    return "decided";
  });
  return step ?? "done";
}

async function completeOne(
  db: EncryptionQueryable,
  tools: KeyDestructionTools,
  id: string,
): Promise<{ readonly destroyed: readonly string[]; readonly held: boolean }> {
  const decision = await decideOne(db, tools, id);
  if (decision !== "decided") return { destroyed: [], held: decision === "held" };
  const erased = await inDestruction(db, tools, id, async ({ domain, target }) => {
    const keys = await readKeysToDestroy(db, { domain, target });
    const entries = await tools.ledger.enter(
      db,
      keys.map((key) => ({
        dataClass: domain.dataClass,
        domain: domain.id,
        keyId: key.id,
        owner: domain.owner,
        purpose: key.purpose,
      })),
    );
    const destroyed = await eraseKeys(
      db,
      keys.map((key) => key.id),
    );
    for (const entry of entries) {
      await recordEncryptionKeyDestroyed(db, entry);
    }
    await completeDestruction(db, id, destroyed.length);
    return destroyed;
  });
  return { destroyed: erased ?? [], held: false };
}

/** Phase two, for every deletion that has committed. Each is decided and completed by itself. */
export async function completeKeyDestructions(
  db: EncryptionQueryable,
  tools: KeyDestructionTools,
): Promise<DestructionPass> {
  const destroyed: string[] = [];
  let held = 0;
  for (const id of await readPendingDestructions(db)) {
    const result = await completeOne(db, tools, id);
    destroyed.push(...result.destroyed);
    if (result.held) held += 1;
  }
  await forgetDeletions(db);
  return Object.freeze({ destroyed: Object.freeze(destroyed), held });
}
