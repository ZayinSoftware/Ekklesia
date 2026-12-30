import { pathToFileURL } from "node:url";
import { createLocalKeyProvider } from "../encryption/local-provider.js";
import { type CreateRootKeyInput, createRootKey, rotateRootKey } from "../encryption/root-key.js";
import { rootKeyFileName } from "../encryption/root-key-file.js";
import {
  AuditCommandUsageError,
  operatingSystemUser,
  parseAuditArguments,
  requireOperatorLabel,
} from "./audit-arguments.js";
import {
  type EncryptionCommandHost,
  encryptionKeyDirectory,
  runEncryptionCommand,
  withEncryptionPool,
} from "./encryption-command.js";

/**
 * `pnpm encryption:root-key -- <command>` (ADR 0081 §4 and §9; plan tasks 50 and 51). The root key is a
 * host secret: this command runs on the host, never through the API, and never prints the key.
 *
 * - `create --operator <label>`: makes the installation's first root key in the directory
 *   `EKKLESIA_ENCRYPTION_KEY_DIR` names, records its version and fingerprint in the database, starts
 *   the ledger of destroyed keys beside it, and records `encryption.root.create`. **In production it is
 *   refused** until two recovery-kit copies, a key-set backup destination, and an audit signing key are
 *   recorded, which only Stage 2.5b's activation will do. It never makes one in place of a missing key.
 * - `rotate --operator <label>`: makes a new root key, wraps every domain key again under it, and
 *   records `encryption.root.rotate`. The last one's file stays: backups need it.
 * - `show`: prints the version and fingerprint of each root key file. Touches no database.
 */
const usage =
  "Usage: pnpm encryption:root-key -- create --operator <label> | rotate --operator <label> | show";

async function show(host: EncryptionCommandHost): Promise<void> {
  const held = await createLocalKeyProvider(encryptionKeyDirectory(host)).describe();
  if (held.length === 0) {
    console.log("No root key in the key directory.");
  }
  for (const { fingerprint, version } of held) {
    console.log(`Version ${version}: ${fingerprint}`);
  }
}

function changing<T>(
  host: EncryptionCommandHost,
  args: readonly string[],
  change: (input: CreateRootKeyInput) => Promise<T>,
): Promise<T> {
  const label = requireOperatorLabel(parseAuditArguments(args, { values: ["--operator"] }));
  const directory = encryptionKeyDirectory(host);
  return withEncryptionPool(host, (pool) =>
    change({
      directory,
      environment: host.environment,
      operator: { label, systemUser: operatingSystemUser() },
      pool,
    }),
  );
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const [command, ...args] = argv.filter((argument) => argument !== "--");
  return runEncryptionCommand(usage, "The root key command failed.", async (host) => {
    if (command === "show") {
      parseAuditArguments(args, {});
      await show(host);
    } else if (command === "create") {
      const created = await changing(host, args, createRootKey);
      console.log(
        created.fileCreated
          ? "Root key created."
          : "Root key recorded: its file was already in the key directory.",
      );
      console.log(`  Version ${created.version}: ${created.fingerprint}`);
      console.log(
        `  File: ${rootKeyFileName(created.version)}. Keep a copy of it away from this server and from the database's backups. Without it, nothing encrypted can be read again.`,
      );
    } else if (command === "rotate") {
      const rotated = await changing(host, args, rotateRootKey);
      console.log(
        `Root key rotated. ${rotated.domainKeys} domain ${rotated.domainKeys === 1 ? "key is" : "keys are"} wrapped by the new one.`,
      );
      console.log(`  Version ${rotated.version}: ${rotated.fingerprint}`);
      console.log(
        `  File: ${rootKeyFileName(rotated.version)}. Keep a copy of it as you do of the last one. Keep ${rootKeyFileName(rotated.previousVersion)} too: backups made before now can be read only with it.`,
      );
    } else {
      throw new AuditCommandUsageError("Name a command: create, rotate, or show.");
    }
  });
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
