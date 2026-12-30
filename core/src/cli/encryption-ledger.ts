import { pathToFileURL } from "node:url";
import { readLedger } from "../encryption/ledger.js";
import { createLedgerFile, readLedgerFile } from "../encryption/ledger-file.js";
import {
  formatLedgerHead,
  isLedgerText,
  type LedgerHead,
  ledgerHead,
  parseLedgerHead,
} from "../encryption/ledger-format.js";
import { openLedgerSeals } from "../encryption/ledger-key.js";
import type { LedgerCopy } from "../encryption/ledger-reconcile.js";
import { createLocalKeyProvider, localKeyProviderFor } from "../encryption/local-provider.js";
import { createServiceKeyring } from "../encryption/service.js";
import {
  AuditCommandUsageError,
  operatingSystemUser,
  type ParsedAuditArguments,
  parseAuditArguments,
  requireOperatorLabel,
} from "./audit-arguments.js";
import {
  connectForKeys,
  type EncryptionCommandHost,
  encryptionKeyDirectory,
  runEncryptionCommand,
  withEncryptionPool,
} from "./encryption-command.js";

/**
 * `pnpm encryption:ledger -- <command>` (ADR 0081 §9; plan task 51): the ledger of destroyed keys, which
 * keeps a restored backup from bringing back what was deleted.
 *
 * - `show [--copy <file> …]`: each copy, and whether they agree. Changes nothing.
 * - `reconcile --operator <label> [--copy <file> …] [--head <number:hash> …]`: makes every copy hold the
 *   longest verified one, and destroys listed keys that are still here. The API does the same at every
 *   start; this adds copies and heads kept elsewhere.
 * - `reconcile … --accept-gap`: when no better copy exists, goes on with every entry there is. Recorded
 *   as `encryption.ledger.gap-accepted`. **What was destroyed and is in no copy may become readable
 *   again** in a restored database, so those deletions have to be repeated.
 */
const usage =
  "Usage: pnpm encryption:ledger -- show [--copy <file> …] | reconcile --operator <label> [--copy <file> …] [--head <number:hash> …] [--accept-gap]";

async function suppliedCopies(parsed: ParsedAuditArguments): Promise<readonly string[]> {
  const copies: string[] = [];
  for (const file of parsed.values.get("--copy") ?? []) {
    const read = await readLedgerFile(file, { any: true });
    if (read.state === "missing") throw new AuditCommandUsageError("A copy given does not exist.");
    if (!isLedgerText(read.text)) {
      throw new AuditCommandUsageError(
        "A copy given is damaged, or is not a ledger of destroyed keys.",
      );
    }
    copies.push(read.text);
  }
  return copies;
}

function givenHeads(parsed: ParsedAuditArguments): readonly LedgerHead[] {
  return (parsed.values.get("--head") ?? []).map((text) => {
    const head = parseLedgerHead(text);
    if (head === undefined) {
      throw new AuditCommandUsageError("A head is a number, a colon, and 64 hexadecimal digits.");
    }
    return head;
  });
}

function describeCopy(name: string, { entries, state }: LedgerCopy): string {
  const written =
    entries.length === 0
      ? "no entry yet"
      : `${entries.length} ${entries.length === 1 ? "entry" : "entries"}, newest ${formatLedgerHead(ledgerHead(entries))}`;
  if (state === "verified") return `${name}: ${written}`;
  return state === "altered"
    ? `${name}: altered. This installation wrote ${entries.length === 0 ? "none of it" : `only the first ${written}`}`
    : `${name}: ${state}`;
}

async function show(host: EncryptionCommandHost, args: readonly string[]): Promise<void> {
  const parsed = parseAuditArguments(args, { multi: ["--copy"] });
  const given = await suppliedCopies(parsed);
  const directory = encryptionKeyDirectory(host);
  await withEncryptionPool(host, async (pool) => {
    const seals = await openLedgerSeals(pool, createLocalKeyProvider(directory));
    const { audit, database, finding, primary, supplied } = await readLedger(
      pool,
      createLedgerFile(directory),
      seals,
      { supplied: given },
    );
    console.log(describeCopy("Key directory", primary));
    console.log(describeCopy("Database", database));
    for (const copy of supplied) console.log(describeCopy("Copy given", copy));
    const { length } = audit.entries;
    console.log(
      `Audit: ${length} destroyed ${length === 1 ? "key" : "keys"} recorded${audit.unsealed === 0 ? "" : `, and ${audit.unsealed} not by this installation`}`,
    );
    console.log(
      finding.problem === undefined ? "The copies agree." : `Not trusted: ${finding.problem}.`,
    );
  });
}

async function reconcile(host: EncryptionCommandHost, args: readonly string[]): Promise<void> {
  const parsed = parseAuditArguments(args, {
    booleans: ["--accept-gap"],
    multi: ["--copy", "--head"],
    values: ["--operator"],
  });
  const operator = { label: requireOperatorLabel(parsed), systemUser: operatingSystemUser() };
  const directory = encryptionKeyDirectory(host);
  const supplied = await suppliedCopies(parsed);
  const heads = givenHeads(parsed);
  const keyring = createServiceKeyring({
    connect: connectForKeys(host),
    environment: host.environment,
    ledger: createLedgerFile(directory),
    provider: localKeyProviderFor(directory),
  });
  const result = await keyring.reconcileLedger({
    heads,
    supplied,
    ...(parsed.booleans.has("--accept-gap") ? { accept: operator } : {}),
  });
  if (result.accepted !== undefined) {
    console.log(
      `Accepted (${result.accepted}), and recorded. Repeat the deletions made in the part that is missing.`,
    );
    if (result.missing !== undefined) {
      const { from, through } = result.missing;
      console.log(
        from === through
          ? `Entry ${from} is in no copy.`
          : `Entries ${from} to ${through} are in no copy.`,
      );
    }
  }
  if (result.altered.length > 0) {
    console.log(
      "A copy held an entry this installation did not write. It was left out, no key was destroyed because of it, and that is recorded.",
    );
  }
  console.log(
    result.head.seq === 0
      ? "The ledger has no entry yet."
      : `The ledger's newest entry is ${formatLedgerHead(result.head)}. Keep it with your copy of the ledger.`,
  );
  if (result.keysErased > 0) {
    console.log(
      `${result.keysErased} ${result.keysErased === 1 ? "key was" : "keys were"} destroyed again.`,
    );
  }
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const [command, ...args] = argv.filter((argument) => argument !== "--");
  return runEncryptionCommand(usage, "The ledger command failed.", async (host) => {
    if (command === "show") return show(host, args);
    if (command === "reconcile") return reconcile(host, args);
    throw new AuditCommandUsageError("Name a command: show or reconcile.");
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
