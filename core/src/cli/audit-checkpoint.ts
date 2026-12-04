import { pathToFileURL } from "node:url";
import {
  formatSecurityAuditPrintedAnchor,
  formatSecurityAuditPrintedKey,
} from "../audit/checkpoint-format.js";
import { isSecurityAuditError, SecurityAuditError } from "../audit/errors.js";
import { readSecurityAuditHostEvidence } from "../audit/host-evidence.js";
import { checkpointFromRow, SECURITY_AUDIT_CHECKPOINT_COLUMNS } from "../audit/verify.js";
import { createValidatedPostgresPool } from "../database/index.js";
import { loadHostConfiguration } from "../host/index.js";
import { AuditCommandUsageError, parseAuditArguments } from "./audit-arguments.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";

/**
 * `pnpm audit:checkpoint [-- --print]` (ADR 0080 §6, *Anchors*; plan task 12): shows the newest
 * checkpoint. With `--print`, prints it as reference lines to keep **off this server** (on paper, or
 * in a message stored elsewhere): the printed reference anchor, independent of the database and the
 * host for as long as it is kept apart from both. Typed back in later, it is an `--anchors` input.
 *
 * Read-only: it records nothing and needs no signing key. The public key line comes from this
 * server's public key file when one is configured.
 */

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let print: boolean;
  try {
    print = parseAuditArguments(argv, { booleans: ["--print"] }).booleans.has("--print");
  } catch (error) {
    if (error instanceof AuditCommandUsageError) {
      console.error(error.message);
      console.error("Usage: pnpm audit:checkpoint [-- --print]");
      return 64;
    }
    throw error;
  }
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
    const rows = await pool
      .query<Parameters<typeof checkpointFromRow>[0] & { installation_id: string }>(
        `SELECT ${SECURITY_AUDIT_CHECKPOINT_COLUMNS},
                (SELECT installation_id::text FROM "ekklesia_core_installation" WHERE id = 'singleton') AS installation_id
           FROM "ekklesia_core_security_audit_checkpoint" AS c ORDER BY c.number DESC LIMIT 1`,
      )
      .catch(() => {
        throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
      });
    const row = rows.rows[0];
    const checkpoint = row === undefined ? undefined : checkpointFromRow(row);
    if (row === undefined || checkpoint === undefined) {
      console.log("No checkpoint has been recorded yet. Is the audit worker running?");
      return 1;
    }
    const host = await readSecurityAuditHostEvidence(loadHostConfiguration(process.env).audit);
    if (print) {
      console.log("# Ekklesia security audit checkpoint reference. Keep it off this server.");
      console.log(
        "# Check it later with: pnpm audit:verify -- --anchors <a file holding these lines>",
      );
      console.log(formatSecurityAuditPrintedAnchor(row.installation_id, checkpoint));
      if (host.publicKey.status === "ok") {
        console.log(
          formatSecurityAuditPrintedKey({
            keyId: host.publicKey.keyId,
            publicKey: host.publicKey.rawPublicKey.toString("base64"),
          }),
        );
      }
      return 0;
    }
    console.log("Newest security audit checkpoint");
    console.log(`  Installation: ${row.installation_id}`);
    console.log(`  Sequence:     ${checkpoint.seq}`);
    console.log(`  Link hash:    ${checkpoint.linkHash}`);
    console.log(`  Made:         ${checkpoint.at}`);
    console.log(
      `  Signed:       ${checkpoint.keyId === null ? "no (no signing key is configured in the audit worker)" : `by key ${checkpoint.keyId}`}`,
    );
    console.log("  Print it to keep off this server: pnpm audit:checkpoint -- --print");
    return 0;
  } catch (error) {
    console.error(
      isSecurityAuditError(error) ? error.message : "The checkpoint could not be read.",
    );
    return 1;
  } finally {
    await close().catch(() => undefined);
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
