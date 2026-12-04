import { pathToFileURL } from "node:url";
import {
  writeSecurityAuditGapAcknowledgement,
  writeSecurityAuditGapClassification,
} from "../audit/checkpoint-file.js";
import { isSecurityAuditError } from "../audit/errors.js";
import { readSecurityAuditHostEvidence, SECURITY_AUDIT_DIR_ENV } from "../audit/host-evidence.js";
import {
  acknowledgeSecurityAuditGap,
  SECURITY_AUDIT_GAP_REASONS,
  type SecurityAuditGapReason,
} from "../audit/operations.js";
import { loadSuppliedEvidence } from "../audit/supplied-evidence.js";
import { createValidatedPostgresPool } from "../database/index.js";
import { loadHostConfiguration } from "../host/index.js";
import {
  AuditCommandUsageError,
  operatingSystemUser,
  parseAuditArguments,
  requireOperatorLabel,
  singleValue,
} from "./audit-arguments.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";
import {
  resolveSealerConnection,
  type SealerConnection,
  SealerConnectionError,
  verifySealerSession,
} from "./sealer-connection.js";

/**
 * `pnpm audit:acknowledge-gap -- --record <id> --reason <code> --operator <label>` (ADR 0080 §6,
 * *After restoring a backup*; plan task 12). Names one `audit.restore.detected` record, from Doctor or
 * `pnpm audit:verify`, and records `audit.gap.acknowledge` for it. The reason is one of
 * `restored-from-backup`, `investigated`, or `other`: free text waits for sealed justifications
 * (ADR 0081, task 52).
 *
 * It must run where the audit directory is writable (the reference deployment's `audit` service): it
 * records the acknowledgement in the database **and** marks it on the host, and the worker resumes
 * only when both exist, because a database row alone could be written by anything holding the
 * database role.
 *
 * It **erases nothing.** The restore record, the retained checkpoint files, and the missing range
 * stay; `pnpm audit:verify` keeps reporting the range as *problem found*. What it changes: the audit
 * worker resumes checkpoints from the database's head (keeping the old file under `retained/`).
 *
 * **`restored-from-backup` asserts an expected truncation** (ADR 0102 §15, slice S8a), so it is
 * refused, recording nothing, unless this host's checkpoint file shows one: every checkpoint at or
 * before the database's head when the restore was found matches it, and no signature fails against a
 * trusted key. `investigated` and `other` are still accepted for any gap, so the worker resumes. Doctor
 * downgrades an acknowledged gap to a warning only for the expected truncation; anything else stays a
 * failure, shown as acknowledged but unresolved.
 *
 * A gap `pnpm audit:verify` recorded from a file it was given (`--anchors`) names that file's newest
 * checkpoint, which may be on no file on this host, after a restore onto a rebuilt one. Give the same
 * files here with `--anchors`, and the public key with `--public-key`, as `audit:verify` takes them.
 */

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let recordId: string;
  let reason: SecurityAuditGapReason;
  let label: string;
  let anchorPaths: readonly string[];
  let publicKeyPaths: readonly string[];
  try {
    const parsed = parseAuditArguments(argv, {
      values: ["--record", "--reason", "--operator"],
      multi: ["--anchors", "--public-key"],
    });
    anchorPaths = parsed.values.get("--anchors") ?? [];
    publicKeyPaths = parsed.values.get("--public-key") ?? [];
    label = requireOperatorLabel(parsed);
    const record = singleValue(parsed, "--record")?.toLowerCase();
    if (record === undefined) {
      throw new AuditCommandUsageError(
        "--record <id> is required: the audit.restore.detected record.",
      );
    }
    const given = singleValue(parsed, "--reason");
    if (given === undefined || !(SECURITY_AUDIT_GAP_REASONS as readonly string[]).includes(given)) {
      throw new AuditCommandUsageError(
        `--reason is required: one of ${SECURITY_AUDIT_GAP_REASONS.join(", ")}.`,
      );
    }
    recordId = record;
    reason = given as SecurityAuditGapReason;
  } catch (error) {
    if (error instanceof AuditCommandUsageError) {
      console.error(error.message);
      console.error(
        "Usage: pnpm audit:acknowledge-gap -- --record <id> --reason restored-from-backup|investigated|other --operator <label> [--anchors <file>… --public-key <file>…]",
      );
      return 64;
    }
    throw error;
  }
  // The audit service's own connection (ADR 0084 P4): the sealer role's, or DATABASE_URL in
  // single-role mode. The host marker it writes next needs that service's audit directory anyway.
  let connection: SealerConnection;
  try {
    connection = resolveSealerConnection(process.env);
  } catch (error) {
    console.error(
      error instanceof SealerConnectionError
        ? error.message
        : "The audit service's database connection is not configured correctly.",
    );
    return 1;
  }
  const databaseUrl = connection.databaseUrl;
  const transport = resolveExecutableDatabaseTransport(databaseUrl);
  const { pool, close } = createValidatedPostgresPool(databaseUrl, {
    connectionTimeoutMs: 10_000,
    operationTimeoutMs: 60_000,
    transport,
  });
  try {
    // The session, not the URL, decides which role writes the acknowledgement (ADR 0084 P4).
    const session = await pool.connect();
    try {
      await verifySealerSession(
        { query: (text, values) => session.query(text, values) },
        connection,
      );
    } catch (error) {
      if (error instanceof SealerConnectionError) {
        console.error(error.message);
        return 1;
      }
      throw error;
    } finally {
      session.release();
    }
    // The host's anchors and trusted keys, and any given, which restored-from-backup is checked
    // against.
    const host = await readSecurityAuditHostEvidence(loadHostConfiguration(process.env).audit);
    const supplied = await loadSuppliedEvidence({
      anchorPaths,
      publicKeyPaths,
      auditDirectory: process.env[SECURITY_AUDIT_DIR_ENV]?.trim() || undefined,
    });
    for (const problem of supplied.problems) {
      console.error(`  Not used: ${problem.label} (${problem.code}).`);
    }
    const directory = loadHostConfiguration(process.env).audit.directory?.trim() || undefined;
    const result = await acknowledgeSecurityAuditGap(pool, {
      recordId,
      reason,
      operator: { label, systemUser: operatingSystemUser() },
      evidence: {
        anchors: [...host.anchors, ...supplied.anchors],
        trustedKeys: [...host.trustedKeys, ...supplied.trustedKeys],
      },
      // What the acknowledgement was checked against is recorded where only the audit service
      // writes, before the acknowledgement commits: if it cannot be, nothing is recorded, so a
      // disagreement found here can never go unrecorded while an earlier match stands.
      beforeCommit: async ({ acknowledgementId, classification }) => {
        if (classification === null || classification.result === "unclassifiable") {
          return;
        }
        if (directory === undefined) {
          throw new Error("no audit directory");
        }
        await writeSecurityAuditGapClassification(directory, {
          recordId,
          acknowledgementId,
          reason,
          result: classification.result,
          anchor: classification.anchor,
          databaseHead: classification.databaseHead,
          compared: classification.result === "disagrees" ? 0 : classification.compared,
          comparedThrough:
            classification.result === "disagrees" ? null : classification.comparedThrough,
        });
      },
    });
    console.log(`Recorded audit.gap.acknowledge ${result.acknowledgementId} for ${recordId}.`);
    if (directory === undefined) {
      console.log(
        "  EKKLESIA_AUDIT_DIR is not set here, so no acknowledgement was marked on the audit worker's host. The worker resumes only when both exist: run this command again in the audit service (docker compose run --rm --no-deps audit …).",
      );
      return 1;
    }
    try {
      await writeSecurityAuditGapAcknowledgement(directory, recordId, {
        reason,
        acknowledgementId: result.acknowledgementId,
      });
    } catch {
      console.error(
        "  The acknowledgement could not be marked in the audit directory, so the worker will not resume. Run this command in the audit service, where the directory is writable.",
      );
      return 1;
    }
    console.log(
      "  Marked on this host as well. Nothing was erased: the missing range stays reported by pnpm audit:verify. The audit worker resumes checkpoints from the database's head on its next pass.",
    );
    const classification = result.classification;
    if (classification === null || classification.result === "unclassifiable") {
      console.log(
        "  Not checked against the gap's anchor: no file here or given is that anchor. Doctor reports the gap as acknowledged but unresolved until an acknowledgement is checked (give the file with --anchors).",
      );
      return 0;
    }
    if (classification.result === "matches") {
      console.log(
        `  Checked: the anchor matches the database at ${classification.compared} checkpoint(s) through sequence ${classification.comparedThrough ?? "?"}, at or before the head ${classification.databaseHead}; what it holds after the head is the expected truncation.`,
      );
    } else if (classification.result === "no-overlap") {
      console.log(
        `  Checked: the anchor holds nothing at or before the head ${classification.databaseHead}, so no disagreement was observed, but no matching history was verified either. Every finding it gives lies after the head: the expected truncation.`,
      );
    } else {
      console.log(
        "  Checked: the anchor disagrees with the database, so Doctor keeps reporting the gap as acknowledged but unresolved:",
      );
      for (const detail of classification.reasons) {
        console.log(`    ${detail}`);
      }
    }
    return 0;
  } catch (error) {
    console.error(
      isSecurityAuditError(error) ? error.message : "The gap could not be acknowledged.",
    );
    if (isSecurityAuditError(error)) {
      for (const detail of error.details) {
        console.error(`  ${detail}`);
      }
    }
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
