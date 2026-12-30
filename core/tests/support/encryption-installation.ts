import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client, type Pool } from "pg";
import { expect } from "vitest";
import {
  createValidatedPostgresClient,
  createValidatedPostgresPool,
} from "../../src/database/index.js";
import type { EncryptionEnvironment } from "../../src/encryption/activation.js";
import {
  createEncryptionService,
  createLocalKeyProvider,
  type EncryptionService,
  type EncryptionServiceOptions,
  type HoldCheck,
  isEncryptionError,
  Protected,
  type Shredded,
} from "../../src/encryption/index.js";
import type { Keyring, KeyringLimits } from "../../src/encryption/keyring.js";
import { createLedgerFile } from "../../src/encryption/ledger-file.js";
import { createRootKey } from "../../src/encryption/root-key.js";
import { RootKeyCreationError } from "../../src/encryption/root-key-error.js";
import { isEncryptionKeyFileError } from "../../src/encryption/root-key-file.js";
import { createServiceKeyring } from "../../src/encryption/service.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../../src/migrations/index.js";
import {
  adminDatabaseUrl,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  migrationPrivileges,
  type RestrictedDatabase,
} from "./restricted-database.js";

/** What the encryption integration suites share: an installation with a real, migrated database and a
 * key directory of its own. Each suite calls `removeEncryptionInstallations` when it ends. */

const here = path.dirname(fileURLToPath(import.meta.url));
const databases = new Set<string>();
const directories = new Set<string>();
const closers = new Set<() => Promise<void>>();

export const operator = { label: "test operator", systemUser: "tester" };

export async function removeEncryptionInstallations(): Promise<void> {
  for (const close of closers) await close().catch(() => undefined);
  for (const name of databases) await dropRestrictedDatabase(name).catch(() => undefined);
  for (const directory of directories) await rm(directory, { force: true, recursive: true });
}

export async function privateDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-encryption-"));
  await chmod(directory, 0o700);
  directories.add(directory);
  return directory;
}

async function migrate(database: RestrictedDatabase): Promise<void> {
  const aggregate = await discoverAllMigrations({
    coreMigrationsDirectory: path.join(here, "..", "..", "drizzle"),
    moduleDiscovery: {
      moduleSdkVersion: "0.1.0",
      modulesDirectory: await privateDirectory(),
      platformVersion: "0.1.0",
    },
  });
  expect(aggregate.migrations.map((migration) => migration.identity)).toContain(
    "core:0029_encryption_key_lifecycle",
  );
  await applyModuleMigrations({
    aggregate,
    database: createPostgresMigrationDatabase(database.ownerUrl),
    privileges: migrationPrivileges(database),
  });
  await assertRestrictedRuntime(database.runtimeUrl);
}

export function poolFor(url: string): Pool {
  const { close, pool } = createValidatedPostgresPool(url);
  closers.add(close);
  return pool;
}

/** Opens the connection key work runs on, as the API does. */
export function connectTo(url: string, opened: (client: Client) => void = () => undefined) {
  return async () => {
    const client = createValidatedPostgresClient(url);
    // A test that stops the server, or ends another process's connection, must not end this one.
    client.on("error", () => undefined);
    opened(client);
    await client.connect();
    return client;
  };
}

export async function query<T>(url: string, text: string, values: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** The statement's outcome: `ok`, or the SQLSTATE it was refused with. */
export async function attempt(url: string, text: string, values: unknown[] = []): Promise<string> {
  try {
    await query(url, text, values);
    return "ok";
  } catch (error) {
    return (error as { code?: string }).code ?? "error";
  }
}

export interface ServiceChoices {
  readonly environment?: EncryptionEnvironment;
  readonly directory?: string | null;
  readonly limits?: Partial<KeyringLimits>;
  readonly now?: () => number;
  readonly holds?: HoldCheck;
  readonly records?: unknown[];
  /** Told of each connection that key work opens (`stoppable`). */
  readonly opened?: (client: Client) => void;
}

export interface Installation {
  readonly database: RestrictedDatabase;
  readonly directory: string;
  readonly pool: Pool;
  /** A service as a separate process would have it: its own memory, the same database and files. */
  service(choices?: ServiceChoices): EncryptionService;
  /** What the host commands work with. */
  keyring(choices?: ServiceChoices): Keyring;
}

/** An installation on `database`, with the key directory `directory`. */
export function installationOn(database: RestrictedDatabase, directory: string): Installation {
  const options = (given: ServiceChoices): EncryptionServiceOptions => ({
    connect: connectTo(database.runtimeUrl, given.opened),
    environment: given.environment ?? "development",
    ledger: given.directory === null ? undefined : createLedgerFile(given.directory ?? directory),
    provider:
      given.directory === null ? undefined : createLocalKeyProvider(given.directory ?? directory),
    ...(given.holds === undefined ? {} : { holds: given.holds }),
    ...(given.limits === undefined ? {} : { limits: given.limits }),
    ...(given.now === undefined ? {} : { now: given.now }),
    ...(given.records === undefined
      ? {}
      : { recorder: { record: ({ input }) => given.records?.push(input) } }),
  });
  return {
    database,
    directory,
    keyring: (given = {}) => createServiceKeyring(options(given)),
    pool: poolFor(database.runtimeUrl),
    service: (given = {}) => createEncryptionService(options(given)),
  };
}

export async function installation(
  options: { readonly root?: boolean } = {},
): Promise<Installation> {
  const name = `encryption_${randomBytes(6).toString("hex")}`;
  databases.add(name);
  const database = await createRestrictedDatabase(name);
  await migrate(database);
  const site = installationOn(database, await privateDirectory());
  if (options.root !== false) {
    const { directory, pool } = site;
    await createRootKey({ directory, environment: "development", operator, pool });
  }
  return site;
}

/** What a call was refused with, or `accepted`. */
export async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "accepted";
  } catch (error) {
    if (isEncryptionError(error)) {
      return error.reason === undefined ? error.code : `${error.code} ${error.reason}`;
    }
    if (error instanceof RootKeyCreationError || isEncryptionKeyFileError(error)) return error.code;
    throw error;
  }
}

/** The opened value, or `shredded`. */
export async function opened(promise: Promise<Protected<string> | Shredded>): Promise<string> {
  const value = await promise;
  return value instanceof Protected ? value.reveal() : "shredded";
}

export const keyRows = (url: string) =>
  query<{
    id: string;
    purpose: string;
    domain: string | null;
    version: number;
    state: string;
    uses_reserved: string;
  }>(
    url,
    `SELECT id, purpose, domain, version, state, uses_reserved
       FROM ekklesia_core_key ORDER BY purpose, domain, version`,
  );

export const auditRecords = (url: string) =>
  query<{ action: string; metadata: Record<string, unknown>; actor_kind: string }>(
    url,
    `SELECT action, metadata, actor_kind FROM ekklesia_core_security_audit
      WHERE action LIKE 'encryption.%' ORDER BY position`,
  );

export function keyRef(envelope: string): string {
  return envelope.split(".")[1] as string;
}

export interface DatabaseBackup {
  /** Puts the whole database back as it was, as restoring a backup does. */
  restore(): Promise<void>;
}

/** Copies an installation's whole database, its audit included. Every connection to it is closed. */
export async function backUpDatabase(site: Installation): Promise<DatabaseBackup> {
  const { name } = site.database;
  const backup = `${name}_backup${randomBytes(3).toString("hex")}`;
  databases.add(backup);
  const copy = (from: string, to: string) =>
    query(adminDatabaseUrl(), `CREATE DATABASE "${to}" TEMPLATE "${from}"`);
  await query(
    adminDatabaseUrl(),
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1",
    [name],
  );
  await copy(name, backup);
  return {
    restore: async () => {
      await query(adminDatabaseUrl(), `DROP DATABASE "${name}" WITH (FORCE)`);
      await copy(backup, name);
    },
  };
}
