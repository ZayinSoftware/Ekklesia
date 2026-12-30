import { randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import type { Pool, PoolClient } from "pg";
import type { SecurityAuditOperator } from "../audit/operations.js";
import { appendSecurityAuditRecordWith } from "../audit/writer.js";
import {
  type EncryptionEnvironment,
  missingRootKeyPrerequisites,
  type RootKeyPrerequisite,
} from "./activation.js";
import { generateKeyBytes } from "./cipher.js";
import {
  assertEncryptionKeyDirectory,
  EncryptionKeyFileError,
  formatRootKeyFile,
  ROOT_KEY_FILE_MODE,
  readRootKeyFile,
  rootKeyFileName,
  rootKeyFingerprint,
  rootKeyVersions,
} from "./root-key-file.js";
import { insertRootKey, readEncryptionSetup, readRootKeys } from "./store.js";

/**
 * Creating the root key (ADR 0081 §4: "host command only"; plan M8's activation guard).
 *
 * **Only `pnpm encryption:root-key` imports this file.** The API must never be able to make a root
 * key: one made to stand in for a missing key would orphan everything already encrypted. A test reads
 * the API's imports and fails if this file is among them, and `encryption/index.ts` does not export
 * it.
 *
 * It creates the installation's **first** root key, once:
 *
 * - **The activation guard.** Outside development it is refused until two recovery-kit copies, a
 *   key-set backup destination, and an audit signing key are recorded, which no release does yet.
 * - **A database that names a root key gets no other.** If the key's file is gone, the way back is the
 *   file, from its copy; this command refuses.
 * - **The file comes first.** It is written, flushed, and read back before the database names it, so
 *   the database never names a key that was not kept. If the command stops between the two, the file
 *   is unused, and running it again records that same key.
 */

/** PostgreSQL's two-key advisory space, distinct from every other Core lock: one creation at a time. */
export const ROOT_KEY_LOCK_NAMESPACE = 1_500_000_015;
export const ROOT_KEY_LOCK_KEY = 1;

export type RootKeyCreationErrorCode =
  | "ENCRYPTION_ROOT_KEY_NOT_ALLOWED"
  | "ENCRYPTION_ROOT_KEY_EXISTS"
  | "ENCRYPTION_ROOT_KEY_FOUND_ANOTHER"
  | "ENCRYPTION_ROOT_KEY_UNRECORDED";

const messages: Readonly<Record<RootKeyCreationErrorCode, string>> = Object.freeze({
  ENCRYPTION_ROOT_KEY_EXISTS:
    "This installation already has a root key, and must keep it: another could not read what is encrypted. If its file is missing, put it back from its copy.",
  ENCRYPTION_ROOT_KEY_FOUND_ANOTHER:
    "The key directory holds a root key version this command did not expect. Nothing was changed.",
  ENCRYPTION_ROOT_KEY_NOT_ALLOWED: "This installation may not have a root key yet.",
  ENCRYPTION_ROOT_KEY_UNRECORDED:
    "The root key could not be recorded in the database. A key file already written was kept: run the command again to record that same key.",
});

export class RootKeyCreationError extends Error {
  readonly code: RootKeyCreationErrorCode;
  /** What is missing, only on `ENCRYPTION_ROOT_KEY_NOT_ALLOWED`. */
  readonly missing: readonly RootKeyPrerequisite[];

  constructor(code: RootKeyCreationErrorCode, missing: readonly RootKeyPrerequisite[] = []) {
    super(messages[code]);
    this.name = "RootKeyCreationError";
    this.code = code;
    this.missing = Object.freeze([...missing]);
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export interface CreateRootKeyInput {
  readonly pool: Pool;
  readonly directory: string;
  readonly environment: EncryptionEnvironment;
  readonly operator: SecurityAuditOperator;
}

export interface CreatedRootKey {
  readonly version: number;
  readonly fingerprint: string;
  /** False when a file left by an earlier, interrupted run was recorded instead of a new one. */
  readonly fileCreated: boolean;
}

const FIRST_VERSION = 1;

/** Writes a new key's file: exclusively, never over another, private to this user, and flushed. A
 * file only partly written is removed again: nothing names it. */
async function writeRootKeyFile(directory: string, key: Uint8Array): Promise<void> {
  const file = path.join(directory, rootKeyFileName(FIRST_VERSION));
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(
      file,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      ROOT_KEY_FILE_MODE,
    );
  } catch {
    throw new EncryptionKeyFileError("ENCRYPTION_ROOT_KEY_UNWRITABLE");
  }
  try {
    await handle.chmod(ROOT_KEY_FILE_MODE);
    await handle.writeFile(formatRootKeyFile(FIRST_VERSION, key), "utf8");
    await handle.sync();
    const parent = await fs.open(directory, constants.O_RDONLY | constants.O_DIRECTORY);
    await parent.sync().finally(() => parent.close());
  } catch {
    await fs.unlink(file).catch(() => undefined);
    throw new EncryptionKeyFileError("ENCRYPTION_ROOT_KEY_UNWRITABLE");
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** The key file to record: the one an interrupted run left, or a new one. */
async function prepareRootKeyFile(
  directory: string,
): Promise<{ readonly fingerprint: string; readonly fileCreated: boolean }> {
  const versions = await rootKeyVersions(directory);
  if (versions.some((version) => version !== FIRST_VERSION)) {
    throw new RootKeyCreationError("ENCRYPTION_ROOT_KEY_FOUND_ANOTHER");
  }
  const fileCreated = versions.length === 0;
  if (fileCreated) {
    const key = generateKeyBytes();
    try {
      await writeRootKeyFile(directory, key);
    } finally {
      key.fill(0);
    }
  }
  const stored = await readRootKeyFile(directory, FIRST_VERSION);
  try {
    return { fileCreated, fingerprint: rootKeyFingerprint(stored) };
  } finally {
    stored.fill(0);
  }
}

async function createInTransaction(
  client: PoolClient,
  input: CreateRootKeyInput,
): Promise<CreatedRootKey> {
  await client.query("SELECT pg_advisory_xact_lock($1::integer, $2::integer)", [
    ROOT_KEY_LOCK_NAMESPACE,
    ROOT_KEY_LOCK_KEY,
  ]);
  const missing = missingRootKeyPrerequisites(input.environment, await readEncryptionSetup(client));
  if (missing.length > 0) {
    throw new RootKeyCreationError("ENCRYPTION_ROOT_KEY_NOT_ALLOWED", missing);
  }
  if ((await readRootKeys(client)).length > 0) {
    throw new RootKeyCreationError("ENCRYPTION_ROOT_KEY_EXISTS");
  }
  const { fingerprint, fileCreated } = await prepareRootKeyFile(input.directory);
  await insertRootKey(client, {
    fingerprint,
    id: randomUUID(),
    provider: "local",
    version: FIRST_VERSION,
  });
  await appendSecurityAuditRecordWith(client, {
    action: "encryption.root.create",
    actor: { kind: "operator" },
    authority: "operator",
    correlationId: `cli-${randomUUID()}`,
    metadata: { fingerprint, provider: "local", version: FIRST_VERSION },
    operatorLabel: { label: input.operator.label, systemUser: input.operator.systemUser },
  });
  return Object.freeze({ fileCreated, fingerprint, version: FIRST_VERSION });
}

/** Creates the first root key. Every failure is a `RootKeyCreationError` or an
 * `EncryptionKeyFileError`: a fixed code, no path, no key. */
export async function createRootKey(input: CreateRootKeyInput): Promise<CreatedRootKey> {
  await assertEncryptionKeyDirectory(input.directory);
  let client: PoolClient;
  try {
    client = await input.pool.connect();
  } catch {
    throw new RootKeyCreationError("ENCRYPTION_ROOT_KEY_UNRECORDED");
  }
  let broken = false;
  try {
    await client.query("BEGIN");
    const created = await createInTransaction(client, input);
    await client.query("COMMIT");
    return created;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {
      broken = true;
    });
    throw error instanceof RootKeyCreationError || error instanceof EncryptionKeyFileError
      ? error
      : new RootKeyCreationError("ENCRYPTION_ROOT_KEY_UNRECORDED");
  } finally {
    client.release(broken);
  }
}
