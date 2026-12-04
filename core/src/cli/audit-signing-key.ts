import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { formatSecurityAuditPrintedKey } from "../audit/checkpoint-format.js";
import { isSecurityAuditError } from "../audit/errors.js";
import {
  SECURITY_AUDIT_PUBLIC_KEY_ENV,
  SECURITY_AUDIT_SIGNING_KEY_ENV,
} from "../audit/host-evidence.js";
import { registerSecurityAuditSigningKey } from "../audit/operations.js";
import {
  createSecurityAuditSigningKey,
  isSecurityAuditSigningKeyError,
  loadSecurityAuditPublicKey,
  loadSecurityAuditSigningKey,
} from "../audit/signing-key.js";
import { createValidatedPostgresPool } from "../database/index.js";
import {
  AuditCommandUsageError,
  operatingSystemUser,
  parseAuditArguments,
  requireOperatorLabel,
  singleValue,
} from "./audit-arguments.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";

/**
 * `pnpm audit:signing-key -- <command>` (ADR 0080 §6 and §10; plan task 12). The key is a host
 * secret: these commands run on the host, or in the audit worker's container, never through the API.
 *
 * - `create --out <path>`: generates an Ed25519 key. The private key is written to `<path>` with mode
 *   600, created exclusively (never over an existing file); the public key to `<path>.pub`, mode 644.
 *   Prints the fingerprint and the public key, nothing secret. Touches no database. Keep the private
 *   key out of every database backup; Stage 2.5's recovery kit will hold its escrow copy (ADR 0081
 *   §9), which this release does not provide.
 * - `show [--key <path> | --public-key <path>]`: prints the fingerprint and the public key line to
 *   keep on paper or in the recovery kit. Defaults to `EKKLESIA_AUDIT_SIGNING_KEY_FILE`, then
 *   `EKKLESIA_AUDIT_PUBLIC_KEY_FILE`.
 * - `register --operator <label> [--key <path> | --public-key <path>]`: records
 *   `audit.signing-key.register` with the fingerprint and public key. **Informational**: no verifier
 *   ever trusts a key because the database names it (ADR 0080 §6).
 *
 * Rotation, escrow, and compromise response are A8's (ADR 0081 §9) and are not implemented.
 */

const usage =
  "Usage: pnpm audit:signing-key -- create --out <path> | show [--key <path> | --public-key <path>] | register --operator <label> [--key <path> | --public-key <path>]";

async function publicHalf(
  parsed: ReturnType<typeof parseAuditArguments>,
): Promise<{ keyId: string; publicKey: string; rawPublicKey: Buffer }> {
  const keyPath = singleValue(parsed, "--key");
  const publicKeyPath = singleValue(parsed, "--public-key");
  if (keyPath !== undefined && publicKeyPath !== undefined) {
    throw new AuditCommandUsageError("Give --key or --public-key, not both.");
  }
  if (publicKeyPath !== undefined) {
    return loadSecurityAuditPublicKey(publicKeyPath);
  }
  const privatePath = keyPath ?? process.env[SECURITY_AUDIT_SIGNING_KEY_ENV]?.trim();
  if (privatePath !== undefined && privatePath !== "") {
    const key = await loadSecurityAuditSigningKey(privatePath);
    return { keyId: key.keyId, publicKey: key.publicKey, rawPublicKey: key.rawPublicKey };
  }
  const configuredPublic = process.env[SECURITY_AUDIT_PUBLIC_KEY_ENV]?.trim();
  if (configuredPublic !== undefined && configuredPublic !== "") {
    return loadSecurityAuditPublicKey(configuredPublic);
  }
  throw new AuditCommandUsageError(
    `No key: give --key or --public-key, or set ${SECURITY_AUDIT_SIGNING_KEY_ENV} or ${SECURITY_AUDIT_PUBLIC_KEY_ENV}.`,
  );
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const args = argv.filter((argument) => argument !== "--");
  const command = args[0];
  try {
    if (command === "create") {
      const parsed = parseAuditArguments(args.slice(1), { values: ["--out"] });
      const out = singleValue(parsed, "--out");
      if (out === undefined) {
        throw new AuditCommandUsageError("--out <path> is required.");
      }
      const created = await createSecurityAuditSigningKey(resolve(out));
      console.log("Audit signing key created.");
      console.log(`  Fingerprint: ${created.keyId}`);
      console.log(`  Private key: the file you named (mode 600). Keep it out of database backups.`);
      console.log(`  Public key:  the same name with .pub (mode 644).`);
      console.log("  Keep this line off this server (on paper, or in the recovery kit):");
      console.log(`  ${formatSecurityAuditPrintedKey(created)}`);
      return 0;
    }
    if (command === "show") {
      const parsed = parseAuditArguments(args.slice(1), { values: ["--key", "--public-key"] });
      const key = await publicHalf(parsed);
      console.log(`Fingerprint: ${key.keyId}`);
      console.log(formatSecurityAuditPrintedKey(key));
      return 0;
    }
    if (command === "register") {
      const parsed = parseAuditArguments(args.slice(1), {
        values: ["--key", "--public-key", "--operator"],
      });
      const label = requireOperatorLabel(parsed);
      const key = await publicHalf(parsed);
      const databaseUrl = process.env.DATABASE_URL;
      if (typeof databaseUrl !== "string" || databaseUrl.trim() === "") {
        console.error("DATABASE_URL is not configured.");
        return 1;
      }
      const transport = resolveExecutableDatabaseTransport(databaseUrl);
      const { pool, close } = createValidatedPostgresPool(databaseUrl, {
        connectionTimeoutMs: 10_000,
        operationTimeoutMs: 60_000,
        transport,
      });
      try {
        const recordId = await registerSecurityAuditSigningKey(pool, {
          keyId: key.keyId,
          rawPublicKey: key.rawPublicKey,
          operator: { label, systemUser: operatingSystemUser() },
        });
        console.log(`Recorded audit.signing-key.register ${recordId} for key ${key.keyId}.`);
        console.log(
          "  This record is informational: verification trusts a key only from this server's key files, the command line, or an anchor, never because the database names it.",
        );
        return 0;
      } finally {
        await close().catch(() => undefined);
      }
    }
    throw new AuditCommandUsageError("Name a command: create, show, or register.");
  } catch (error) {
    if (error instanceof AuditCommandUsageError) {
      console.error(error.message);
      console.error(usage);
      return 64;
    }
    if (isSecurityAuditSigningKeyError(error) || isSecurityAuditError(error)) {
      console.error(`${error.message} (${error.code})`);
      return 1;
    }
    console.error("The signing key command failed.");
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
