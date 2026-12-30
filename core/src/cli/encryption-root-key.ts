import { pathToFileURL } from "node:url";
import { createValidatedPostgresPool } from "../database/index.js";
import type { RootKeyPrerequisite } from "../encryption/activation.js";
import { createLocalKeyProvider } from "../encryption/local-provider.js";
import { createRootKey, RootKeyCreationError } from "../encryption/root-key.js";
import {
  ENCRYPTION_KEY_DIRECTORY_ENV,
  isEncryptionKeyFileError,
  parseEncryptionKeyDirectory,
  rootKeyFileName,
} from "../encryption/root-key-file.js";
import { loadHostConfiguration } from "../host/index.js";
import {
  AuditCommandUsageError,
  operatingSystemUser,
  parseAuditArguments,
  requireOperatorLabel,
} from "./audit-arguments.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";

/**
 * `pnpm encryption:root-key -- <command>` (ADR 0081 §4; plan task 50). The root key is a host secret:
 * this command runs on the host, never through the API, and never prints the key.
 *
 * - `create --operator <label>`: makes the installation's first root key in the directory
 *   `EKKLESIA_ENCRYPTION_KEY_DIR` names, records its version and fingerprint in the database, and
 *   records `encryption.root.create`. **In production it is refused** until two recovery-kit copies,
 *   a key-set backup destination, and an audit signing key are recorded, which only Stage 2.5b's
 *   activation will do. It never makes a second key, or one in place of a missing one.
 * - `show`: prints the version and fingerprint of each root key file. Touches no database.
 */
const usage = "Usage: pnpm encryption:root-key -- create --operator <label> | show";

const PREREQUISITES: Readonly<Record<RootKeyPrerequisite, string>> = Object.freeze({
  "key-set-backup": "a backup destination for the key set",
  "recovery-kit-copies": "two copies of the recovery kit",
  "signing-key": "an audit signing key",
});

function keyDirectory(configured: string | undefined): string {
  if (configured === undefined || configured === "") {
    throw new AuditCommandUsageError(`${ENCRYPTION_KEY_DIRECTORY_ENV} is not set.`);
  }
  return parseEncryptionKeyDirectory(configured);
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const args = argv.filter((argument) => argument !== "--");
  const command = args[0];
  try {
    const host = loadHostConfiguration(process.env);
    if (command === "show") {
      parseAuditArguments(args.slice(1), {});
      const held = await createLocalKeyProvider(
        keyDirectory(host.encryptionKeyDirectory),
      ).describe();
      if (held.length === 0) {
        console.log("No root key in the key directory.");
      }
      for (const { fingerprint, version } of held) {
        console.log(`Version ${version}: ${fingerprint}`);
      }
      return 0;
    }
    if (command === "create") {
      const label = requireOperatorLabel(
        parseAuditArguments(args.slice(1), { values: ["--operator"] }),
      );
      const directory = keyDirectory(host.encryptionKeyDirectory);
      const { databaseUrl } = host;
      if (databaseUrl === undefined || databaseUrl.trim() === "") {
        console.error("DATABASE_URL is not configured.");
        return 1;
      }
      const { close, pool } = createValidatedPostgresPool(databaseUrl, {
        connectionTimeoutMs: 10_000,
        operationTimeoutMs: 60_000,
        transport: resolveExecutableDatabaseTransport(databaseUrl),
      });
      try {
        const created = await createRootKey({
          directory,
          environment: host.environment,
          operator: { label, systemUser: operatingSystemUser() },
          pool,
        });
        console.log(
          created.fileCreated
            ? "Root key created."
            : "Root key recorded: its file was already in the key directory.",
        );
        console.log(`  Version ${created.version}: ${created.fingerprint}`);
        console.log(
          `  File: ${rootKeyFileName(created.version)}. Keep a copy of it away from this server and from the database's backups. Without it, nothing encrypted can be read again.`,
        );
        return 0;
      } finally {
        await close().catch(() => undefined);
      }
    }
    throw new AuditCommandUsageError("Name a command: create or show.");
  } catch (error) {
    if (error instanceof AuditCommandUsageError) {
      console.error(error.message);
      console.error(usage);
      return 64;
    }
    if (error instanceof RootKeyCreationError || isEncryptionKeyFileError(error)) {
      console.error(`${error.message} (${error.code})`);
      if (error instanceof RootKeyCreationError && error.missing.length > 0) {
        console.error(
          `Not recorded yet: ${error.missing.map((entry) => PREREQUISITES[entry]).join("; ")}. A later release's setup records them.`,
        );
      }
      return 1;
    }
    console.error("The root key command failed.");
    return 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      process.exitCode = 1;
    },
  );
}
