import type { Client, Pool } from "pg";
import { createValidatedPostgresClient, createValidatedPostgresPool } from "../database/index.js";
import type { RootKeyPrerequisite } from "../encryption/activation.js";
import { type EncryptionUnavailableReason, isEncryptionError } from "../encryption/errors.js";
import { RootKeyCreationError } from "../encryption/root-key-error.js";
import {
  ENCRYPTION_KEY_DIRECTORY_ENV,
  isEncryptionKeyFileError,
  parseEncryptionKeyDirectory,
} from "../encryption/root-key-file.js";
import { type HostConfiguration, loadHostConfiguration } from "../host/index.js";
import { AuditCommandUsageError } from "./audit-arguments.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";

/**
 * What the encryption host commands share (ADR 0081 §4 and §9). Each runs on the host, never through
 * the API, and prints no key, no path it was not given, and no driver's message.
 */

export type EncryptionCommandHost = Pick<
  HostConfiguration,
  "databaseUrl" | "encryptionKeyDirectory" | "environment"
>;

export function encryptionKeyDirectory(host: EncryptionCommandHost): string {
  const configured = host.encryptionKeyDirectory;
  if (configured === undefined || configured === "") {
    throw new AuditCommandUsageError(`${ENCRYPTION_KEY_DIRECTORY_ENV} is not set.`);
  }
  return parseEncryptionKeyDirectory(configured);
}

class DatabaseNotConfiguredError extends Error {}

function databaseUrl(host: EncryptionCommandHost): string {
  if (host.databaseUrl === undefined || host.databaseUrl.trim() === "") {
    throw new DatabaseNotConfiguredError("DATABASE_URL is not configured.");
  }
  return host.databaseUrl;
}

const TIMEOUTS = Object.freeze({ connectionTimeoutMs: 10_000, operationTimeoutMs: 60_000 });

export async function withEncryptionPool<T>(
  host: EncryptionCommandHost,
  work: (pool: Pool) => Promise<T>,
): Promise<T> {
  const url = databaseUrl(host);
  const { close, pool } = createValidatedPostgresPool(url, {
    ...TIMEOUTS,
    transport: resolveExecutableDatabaseTransport(url),
  });
  try {
    return await work(pool);
  } finally {
    await close().catch(() => undefined);
  }
}

/** Opens the connection key work runs on, as the API does. */
export function connectForKeys(host: EncryptionCommandHost): () => Promise<Client> {
  const url = databaseUrl(host);
  return async () => {
    const client = createValidatedPostgresClient(url, {
      ...TIMEOUTS,
      transport: resolveExecutableDatabaseTransport(url),
    });
    client.on("error", () => undefined);
    await client.connect();
    return client;
  };
}

const PREREQUISITES: Readonly<Record<RootKeyPrerequisite, string>> = Object.freeze({
  "key-set-backup": "a backup destination for the key set",
  "recovery-kit-copies": "two copies of the recovery kit",
  "signing-key": "an audit signing key",
});

/** What an operator can do about it. The others are named by their reason, and Doctor says more. */
const REASONS: Readonly<Partial<Record<EncryptionUnavailableReason, string>>> = Object.freeze({
  database: "The database could not be read or changed.",
  "ledger-behind": "A key is known to have been destroyed that no copy of the ledger lists.",
  "ledger-forked": "Two copies of the ledger disagree about what was destroyed.",
  "ledger-missing": "No copy of the ledger outside the database can be read.",
  "no-root-key": "This installation has no root key.",
  "not-activated": "Encryption is not activated on this installation.",
});

/** Runs one command, and turns every failure into a fixed line and an exit code. */
export async function runEncryptionCommand(
  usage: string,
  failed: string,
  work: (host: EncryptionCommandHost) => Promise<void>,
): Promise<number> {
  try {
    await work(loadHostConfiguration(process.env));
    return 0;
  } catch (error) {
    if (error instanceof AuditCommandUsageError) {
      console.error(error.message);
      console.error(usage);
      return 64;
    }
    if (error instanceof DatabaseNotConfiguredError) {
      console.error(error.message);
    } else if (error instanceof RootKeyCreationError || isEncryptionKeyFileError(error)) {
      console.error(`${error.message} (${error.code})`);
      if (error instanceof RootKeyCreationError && error.missing.length > 0) {
        console.error(
          `Not recorded yet: ${error.missing.map((entry) => PREREQUISITES[entry]).join("; ")}. A later release's setup records them.`,
        );
      }
    } else if (isEncryptionError(error)) {
      const { reason } = error;
      console.error(
        reason === undefined
          ? `${error.message} (${error.code})`
          : `${REASONS[reason] ?? "Encrypted data is unavailable."} (${reason}) Run Doctor for what to do.`,
      );
    } else {
      console.error(failed);
    }
    return 1;
  }
}
