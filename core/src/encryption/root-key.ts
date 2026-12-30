import { randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import type { Pool, PoolClient } from "pg";
import type { SecurityAuditOperator } from "../audit/operations.js";
import { appendSecurityAuditRecordWith } from "../audit/writer.js";
import { type EncryptionEnvironment, missingRootKeyPrerequisites } from "./activation.js";
import { recordEncryptionKeyCreated } from "./audit.js";
import { encryptionKey, generateKeyBytes } from "./cipher.js";
import { DESTRUCTION_DOMAIN, LEDGER_FIELD } from "./destruction-seal.js";
import { makeDomainKey, makeLookupKey, openStoredDomainKey } from "./domain-key.js";
import { keyCheckVerifies, wrappingAad } from "./key-wrapping.js";
import { createLedgerFile } from "./ledger-file.js";
import { createLocalKeyProvider } from "./local-provider.js";
import type { EncryptionKeyProvider } from "./provider.js";
import { RootKeyCreationError } from "./root-key-error.js";
import {
  assertEncryptionKeyDirectory,
  EncryptionKeyFileError,
  formatRootKeyFile,
  ROOT_KEY_FILE_MODE,
  readRootKeyFile,
  rootKeyFileName,
  rootKeyFingerprint,
  rootKeyVersions,
  syncDirectory,
} from "./root-key-file.js";
import {
  insertKey,
  insertRootKey,
  lockActiveRootKey,
  lockDomainKeys,
  readEncryptionSetup,
  readRootKeys,
  replaceKeyWrapping,
  retireKey,
  type StoredKey,
  type StoredRootKey,
} from "./store.js";

/**
 * Creating the root key (ADR 0081 §4: "host command only"; plan M8's activation guard).
 *
 * **Only `pnpm encryption:root-key` imports this file.** The API must never be able to make a root
 * key: one made to stand in for a missing key would orphan everything already encrypted. A test reads
 * the API's imports and fails if this file is among them, and `encryption/index.ts` does not export
 * it.
 *
 * It creates the installation's **first** root key, once, and rotates it (§9). For both:
 *
 * - **The activation guard.** Outside development it is refused until two recovery-kit copies, a
 *   key-set backup destination, and an audit signing key are recorded, which no release does yet.
 * - **A root key is never replaced because it is missing.** Creating refuses once the database names a
 *   root key, and rotating needs the present one: it wraps every domain key again under the new one, in
 *   one transaction. If a file is gone, the way back is the file, from its copy.
 * - **The last root key's file stays.** Backups taken before the rotation can be read only with it.
 * - **The file comes first.** It is written, flushed, and read back before the database names it, so
 *   the database never names a key that was not kept. If the command stops between the two, the file
 *   is unused, and running it again records that same key.
 */

/** PostgreSQL's two-key advisory space, distinct from every other Core lock: one creation at a time. */
export const ROOT_KEY_LOCK_NAMESPACE = 1_500_000_015;
export const ROOT_KEY_LOCK_KEY = 1;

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
async function writeRootKeyFile(
  directory: string,
  version: number,
  key: Uint8Array,
): Promise<void> {
  const file = path.join(directory, rootKeyFileName(version));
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
    await handle.writeFile(formatRootKeyFile(version, key), "utf8");
    await handle.sync();
    await syncDirectory(directory);
  } catch {
    await fs.unlink(file).catch(() => undefined);
    throw new EncryptionKeyFileError("ENCRYPTION_ROOT_KEY_UNWRITABLE");
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** The key file to record: the one an interrupted run left, or a new one. No version but `version`,
 * and those the database already names, may be there. */
async function prepareRootKeyFile(
  directory: string,
  version: number,
): Promise<{ readonly fingerprint: string; readonly fileCreated: boolean }> {
  const versions = await rootKeyVersions(directory);
  if (versions.some((held) => held > version)) {
    throw new RootKeyCreationError("ENCRYPTION_ROOT_KEY_FOUND_ANOTHER");
  }
  const fileCreated = !versions.includes(version);
  if (fileCreated) {
    const key = generateKeyBytes();
    try {
      await writeRootKeyFile(directory, version, key);
    } finally {
      key.fill(0);
    }
  }
  const stored = await readRootKeyFile(directory, version);
  try {
    return { fileCreated, fingerprint: rootKeyFingerprint(stored) };
  } finally {
    stored.fill(0);
  }
}

/** One creation or rotation at a time, and only where a root key may be made. */
async function assertRootKeyAllowed(
  client: PoolClient,
  environment: EncryptionEnvironment,
): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock($1::integer, $2::integer)", [
    ROOT_KEY_LOCK_NAMESPACE,
    ROOT_KEY_LOCK_KEY,
  ]);
  const missing = missingRootKeyPrerequisites(environment, await readEncryptionSetup(client));
  if (missing.length > 0) {
    throw new RootKeyCreationError("ENCRYPTION_ROOT_KEY_NOT_ALLOWED", missing);
  }
}

function operatorFields(operator: SecurityAuditOperator) {
  return {
    actor: { kind: "operator" },
    authority: "operator",
    correlationId: `cli-${randomUUID()}`,
    operatorLabel: { label: operator.label, systemUser: operator.systemUser },
  } as const;
}

/** The key that seals the ledger's entries (ADR 0168 §1), made before anything can be encrypted, so that
 * no backup holds an encrypted value and not this key. */
async function makeLedgerKey(
  client: PoolClient,
  root: StoredRootKey,
  provider: EncryptionKeyProvider,
): Promise<void> {
  const domainKey = await makeDomainKey(DESTRUCTION_DOMAIN, 1, root, provider);
  const lookupKey = makeLookupKey(DESTRUCTION_DOMAIN, LEDGER_FIELD, {
    id: domainKey.id,
    key: await openStoredDomainKey(domainKey, root, provider),
  });
  for (const key of [domainKey, lookupKey]) {
    await insertKey(client, key);
    await recordEncryptionKeyCreated(client, DESTRUCTION_DOMAIN, key);
  }
}

async function createInTransaction(
  client: PoolClient,
  input: CreateRootKeyInput,
): Promise<CreatedRootKey> {
  await assertRootKeyAllowed(client, input.environment);
  if ((await readRootKeys(client)).length > 0) {
    throw new RootKeyCreationError("ENCRYPTION_ROOT_KEY_EXISTS");
  }
  const { fingerprint, fileCreated } = await prepareRootKeyFile(input.directory, FIRST_VERSION);
  // The ledger of destroyed keys starts with the first root key. From then on, its absence means it
  // was lost (ADR 0081 §9).
  const ledger = createLedgerFile(input.directory);
  if ((await ledger.read()).state === "missing") await ledger.replace([], new Date());
  const root: StoredRootKey = {
    fingerprint,
    id: randomUUID(),
    provider: "local",
    version: FIRST_VERSION,
  };
  await insertRootKey(client, root);
  await appendSecurityAuditRecordWith(client, {
    action: "encryption.root.create",
    ...operatorFields(input.operator),
    metadata: { fingerprint, provider: "local", version: FIRST_VERSION },
  });
  await makeLedgerKey(client, root, createLocalKeyProvider(input.directory));
  return Object.freeze({ fileCreated, fingerprint, version: FIRST_VERSION });
}

export interface RotatedRootKey extends CreatedRootKey {
  readonly previousVersion: number;
  /** How many domain keys were wrapped again. */
  readonly domainKeys: number;
}

/** A domain key's bytes, if it is wrapped by the present root key and its check value verifies. */
async function openForRotation(
  provider: EncryptionKeyProvider,
  root: StoredRootKey,
  stored: StoredKey,
): Promise<Buffer> {
  try {
    if (stored.wrappedBy === root.id && stored.checkValue !== undefined) {
      const bytes = await provider.unwrap(root.version, stored.wrappedKey, wrappingAad(stored));
      if (keyCheckVerifies(encryptionKey(bytes), stored.id, stored.checkValue)) return bytes;
      bytes.fill(0);
    }
  } catch {
    // The reason is in the row or the file, and Doctor names which.
  }
  throw new RootKeyCreationError("ENCRYPTION_ROOT_KEY_UNUSABLE");
}

async function rotateInTransaction(
  client: PoolClient,
  input: CreateRootKeyInput,
): Promise<RotatedRootKey> {
  await assertRootKeyAllowed(client, input.environment);
  const provider = createLocalKeyProvider(input.directory);
  const current = (await readRootKeys(client)).at(-1);
  if (current === undefined) {
    throw new RootKeyCreationError("ENCRYPTION_ROOT_KEY_ABSENT");
  }
  // Waits for whoever is making a domain key under it, and lets nobody else start.
  await lockActiveRootKey(client, current.id, "UPDATE");
  const [held] = await provider.describe(current.version);
  if (held === undefined) {
    throw new EncryptionKeyFileError("ENCRYPTION_ROOT_KEY_MISSING");
  }
  if (held.fingerprint !== current.fingerprint) {
    throw new RootKeyCreationError("ENCRYPTION_ROOT_KEY_UNUSABLE");
  }
  const domainKeys = await lockDomainKeys(client);
  const version = current.version + 1;
  const opened: Buffer[] = [];
  let next: StoredRootKey & { readonly fileCreated: boolean };
  try {
    // Every one is opened and checked before a new root key's file is made.
    for (const stored of domainKeys) opened.push(await openForRotation(provider, current, stored));
    const { fingerprint, fileCreated } = await prepareRootKeyFile(input.directory, version);
    next = { fileCreated, fingerprint, id: randomUUID(), provider: "local", version };
    await retireKey(client, current.id);
    await insertRootKey(client, next);
    for (const [index, stored] of domainKeys.entries()) {
      const aad = wrappingAad({ ...stored, wrappedBy: next.id });
      await replaceKeyWrapping(client, {
        id: stored.id,
        wrappedBy: next.id,
        wrappedKey: await provider.wrap(version, opened[index] as Buffer, aad),
      });
    }
  } finally {
    for (const bytes of opened) bytes.fill(0);
  }
  const { fileCreated, fingerprint } = next;
  await appendSecurityAuditRecordWith(client, {
    action: "encryption.root.rotate",
    ...operatorFields(input.operator),
    metadata: {
      domainKeys: domainKeys.length,
      fingerprint,
      previousVersion: current.version,
      provider: "local",
      version,
    },
  });
  return Object.freeze({
    domainKeys: domainKeys.length,
    fileCreated,
    fingerprint,
    previousVersion: current.version,
    version,
  });
}

/** Runs one of the two in a transaction. Every failure is a `RootKeyCreationError` or an
 * `EncryptionKeyFileError`: a fixed code, no path, no key. */
async function changingRootKey<T>(
  input: CreateRootKeyInput,
  change: (client: PoolClient, input: CreateRootKeyInput) => Promise<T>,
): Promise<T> {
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
    const changed = await change(client, input);
    await client.query("COMMIT");
    return changed;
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

/** Creates the first root key. */
export function createRootKey(input: CreateRootKeyInput): Promise<CreatedRootKey> {
  return changingRootKey(input, createInTransaction);
}

/**
 * Makes a new root key and wraps every domain key again under it, or changes nothing (ADR 0081 §9). A
 * running API goes on: it notices the new version when it next opens a domain key.
 */
export function rotateRootKey(input: CreateRootKeyInput): Promise<RotatedRootKey> {
  return changingRootKey(input, rotateInTransaction);
}
