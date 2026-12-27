import { pathToFileURL } from "node:url";
import type { EncryptedDataClass } from "../encryption/domains.js";
import { ledgerFileFor, localKeyProviderFor } from "../encryption/local-provider.js";
import { createServiceKeyring } from "../encryption/service.js";
import { readDomainClasses } from "../encryption/store.js";
import {
  AuditCommandUsageError,
  operatingSystemUser,
  parseAuditArguments,
  requireOperatorLabel,
  singleValue,
} from "./audit-arguments.js";
import {
  connectForKeys,
  encryptionKeyDirectory,
  runEncryptionCommand,
  withEncryptionPool,
} from "./encryption-command.js";

/**
 * `pnpm encryption:domain-key -- rotate --domain <owner:domain> --operator <label> [--replace-keys]`
 * (ADR 0081 §3 and §9; plan task 51). Gives a key domain a new domain key and wraps the domain's keys
 * again under it, while the installation runs. No stored value changes.
 *
 * `--replace-keys`, after a suspected compromise, also stops using every key that encrypts there, so
 * that what is written from now on gets a new one. What is stored keeps its old key until a
 * re-encryption job moves it.
 *
 * Interrupted, it is run again: it then finishes, and starts no second rotation.
 */
const usage =
  "Usage: pnpm encryption:domain-key -- rotate --domain <owner:domain> --operator <label> [--replace-keys]";

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const [command, ...args] = argv.filter((argument) => argument !== "--");
  return runEncryptionCommand(usage, "The domain key command failed.", async (host) => {
    if (command !== "rotate") {
      throw new AuditCommandUsageError("Name a command: rotate.");
    }
    const parsed = parseAuditArguments(args, {
      booleans: ["--replace-keys"],
      values: ["--domain", "--operator"],
    });
    const operator = { label: requireOperatorLabel(parsed), systemUser: operatingSystemUser() };
    const name = singleValue(parsed, "--domain") ?? "";
    const separator = name.lastIndexOf(":");
    if (separator < 1) {
      throw new AuditCommandUsageError("Name the domain: --domain core:audit.justification.");
    }
    const owner = name.slice(0, separator);
    const id = name.slice(separator + 1);
    const directory = encryptionKeyDirectory(host);
    const keyring = createServiceKeyring({
      connect: connectForKeys(host),
      environment: host.environment,
      ledger: ledgerFileFor(directory),
      provider: localKeyProviderFor(directory),
    });
    await keyring.assertAvailable();
    const classes: readonly EncryptedDataClass[] = await withEncryptionPool(host, (pool) =>
      readDomainClasses(pool, owner, id),
    );
    if (classes.length === 0) {
      console.log("That domain has no key yet, so there is nothing to rotate.");
    }
    for (const dataClass of classes) {
      const rotated = await keyring.rotateDomain(
        { dataClass, id, owner },
        { operator, replaceKeys: parsed.booleans.has("--replace-keys") },
      );
      const wrapped = `${rotated.rewrapped} ${rotated.rewrapped === 1 ? "key was" : "keys were"} wrapped again.`;
      console.log(
        rotated.version === undefined
          ? `An earlier rotation of ${name} (${dataClass}) was finished. ${wrapped} Run the command again to rotate it now.`
          : `${name} (${dataClass}) has domain key version ${rotated.version}. ${wrapped}`,
      );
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
