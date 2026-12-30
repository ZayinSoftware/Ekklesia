import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { recordReencryption } from "./audit.js";
import { assertEncryptionField, type EncryptionDomain } from "./domains.js";
import type { EncryptionService, KeyScope } from "./service.js";
import { type EncryptionQueryable, inKeyTransaction } from "./store.js";

/**
 * Re-encryption jobs (ADR 0081 §7 and §9): after a domain's keys were replaced, a job moves one
 * field's stored values from the old keys to the new ones, in batches, while the installation runs.
 *
 * - **Resumable.** The place reached is saved in the transaction that replaces a batch. A job stopped
 *   at any point goes on from its last batch, and a value that already uses its current key is left
 *   as it is, so none is encrypted twice.
 * - **Nothing is lost to a writer.** A value is replaced only while it is still the one that was read.
 *   Whoever changed it since already used the current key.
 * - **The old keys stay**, retired: backups taken before the job still need them (§9).
 *
 * Another process may still write under the old key for as long as it keeps a key in memory, five
 * minutes. So run the job, or run it again, at least that long after the rotation.
 *
 * Nothing starts one yet: no installation has anything encrypted.
 */

/** One stored value, as its owner's table holds it. */
export interface StoredEnvelope {
  /** Where the value stands in the source's own fixed order: the job reads on after it. */
  readonly position: string;
  readonly recordId: string;
  readonly envelope: string;
  readonly scope?: KeyScope;
}

/** How a job reaches one field's values. Its owner provides it: only the owner knows its tables. */
export interface ReencryptionSource {
  readonly domain: EncryptionDomain;
  readonly field: string;
  /** Up to `limit` values after `position`, in order; from the start when it is `undefined`. Fewer than
   * `limit` means these are the last. */
  read(
    db: EncryptionQueryable,
    position: string | undefined,
    limit: number,
  ): Promise<readonly StoredEnvelope[]>;
  /** Puts `replacement` in the value's place **only if it is still `value.envelope`**, and returns
   * whether it was. */
  replace(db: EncryptionQueryable, value: StoredEnvelope, replacement: string): Promise<boolean>;
}

export interface ReencryptionProgress {
  readonly examined: number;
  readonly reencrypted: number;
  readonly completed: boolean;
}

export interface ReencryptionOptions {
  readonly pool: { connect(): Promise<PoolClient> };
  readonly service: Pick<EncryptionService, "reseal">;
  readonly source: ReencryptionSource;
  readonly batchSize?: number;
  /** Stops between two batches. The next run goes on from there. */
  readonly signal?: AbortSignal;
}

export const REENCRYPTION_BATCH = 100;

interface Job {
  readonly id: string;
  readonly position: string | undefined;
  readonly examined: number;
  readonly reencrypted: number;
}

const JOB_MATCH =
  "owner = $1 AND domain = $2 AND data_class = $3 AND field_id = $4 AND completed_at IS NULL";

/** The field's unfinished job, or a new one, holding its row until the transaction ends. */
async function lockJob(db: EncryptionQueryable, source: ReencryptionSource): Promise<Job> {
  const { domain, field } = source;
  const place = [domain.owner, domain.id, domain.dataClass, field];
  const id = randomUUID();
  const { rowCount } = await db.query(
    "INSERT INTO ekklesia_core_reencryption_job (id, owner, domain, data_class, field_id) VALUES ($5, $1, $2, $3, $4) ON CONFLICT DO NOTHING",
    [...place, id],
  );
  if (rowCount === 1) {
    await recordReencryption(db, "encryption.reencrypt.start", {
      domain,
      examined: 0,
      field,
      id,
      reencrypted: 0,
    });
  }
  const { rows } = await db.query(
    `SELECT id, position, examined, reencrypted FROM ekklesia_core_reencryption_job WHERE ${JOB_MATCH} FOR UPDATE`,
    place,
  );
  const row = rows[0];
  // Another process completed it between the two statements: the next batch starts a new one.
  if (row === undefined) return lockJob(db, source);
  return {
    examined: Number(row.examined),
    id: row.id as string,
    position: (row.position as string | null) ?? undefined,
    reencrypted: Number(row.reencrypted),
  };
}

async function runBatch(
  db: EncryptionQueryable,
  options: ReencryptionOptions,
  limit: number,
): Promise<ReencryptionProgress> {
  const { service, source } = options;
  const { domain, field } = source;
  const job = await lockJob(db, source);
  const values = await source.read(db, job.position, limit);
  const results = await service.reseal(values.map((value) => ({ ...value, domain, field })));
  let reencrypted = job.reencrypted;
  for (const [index, result] of results.entries()) {
    if (
      result.state === "resealed" &&
      (await source.replace(db, values[index] as StoredEnvelope, result.envelope))
    ) {
      reencrypted += 1;
    }
  }
  const examined = job.examined + values.length;
  const completed = values.length < limit;
  await db.query(
    "UPDATE ekklesia_core_reencryption_job SET position = $2, examined = $3, reencrypted = $4, completed_at = CASE WHEN $5 THEN now() END WHERE id = $1",
    [
      job.id,
      completed ? null : (values.at(-1)?.position ?? null),
      examined,
      reencrypted,
      completed,
    ],
  );
  if (completed) {
    await recordReencryption(db, "encryption.reencrypt.complete", {
      domain,
      examined,
      field,
      id: job.id,
      reencrypted,
    });
  }
  return Object.freeze({ completed, examined, reencrypted });
}

/** Starts the field's job, or goes on with an unfinished one, until it is done or `signal` stops it. */
export async function runReencryption(options: ReencryptionOptions): Promise<ReencryptionProgress> {
  assertEncryptionField(options.source.field);
  const limit = options.batchSize ?? REENCRYPTION_BATCH;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) {
    throw new RangeError("A re-encryption batch holds 1 to 1,000 values.");
  }
  for (;;) {
    const client = await options.pool.connect();
    let failure: Error | undefined;
    let progress: ReencryptionProgress;
    try {
      progress = await inKeyTransaction(client, () => runBatch(client, options, limit));
    } catch (error) {
      failure = error instanceof Error ? error : new Error("The batch failed.");
      throw error;
    } finally {
      // A connection a batch failed on is closed, not returned to the pool.
      client.release(failure);
    }
    if (progress.completed || options.signal?.aborted === true) return progress;
  }
}
