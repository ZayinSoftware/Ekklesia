import { pathToFileURL } from "node:url";
import type { Pool } from "pg";
import { recordSecurityAuditAnchorGap } from "../audit/checkpointer.js";
import { readSecurityAuditHostEvidence, SECURITY_AUDIT_DIR_ENV } from "../audit/host-evidence.js";
import {
  classifySecurityAuditRestore,
  formatSecurityAuditRestoreCheck,
  isSecurityAuditError,
  readSecurityAuditRecordedRestores,
  recordSecurityAuditVerificationFailure,
  type SecurityAuditVerification,
  securityAuditAbandonedBranches,
  verifySecurityAudit,
} from "../audit/index.js";
import { loadSuppliedEvidence } from "../audit/supplied-evidence.js";
import { createValidatedPostgresPool } from "../database/index.js";
import { loadHostConfiguration } from "../host/index.js";
import {
  AuditCommandUsageError,
  operatingSystemUser,
  parseAuditArguments,
} from "./audit-arguments.js";
import {
  formatSecurityAuditSuspectRecords,
  formatSecurityAuditVerification,
  securityAuditVerificationFailed,
} from "./audit-report.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";

/**
 * `pnpm audit:verify [-- --anchors <file>… --public-key <file>… --trusted-key <fingerprint>…]`
 * (ADR 0080 §6): recomputes the chain against `DATABASE_URL`, checks the database's checkpoints and
 * every anchor, and reports what it found, by sequence number, with the assurance it can establish.
 *
 * - **Anchors** are this server's checkpoint file and the files it retained (`EKKLESIA_AUDIT_DIR`),
 *   plus each `--anchors` file: a copy of a checkpoint file, an export, or printed reference lines.
 *   Each is reported with what it is, and is not, independent of.
 * - **Trusted keys** are this server's public key file (`EKKLESIA_AUDIT_PUBLIC_KEY_FILE`), each
 *   `--public-key`, the keys anchors carry, and any key the database names whose fingerprint was given
 *   with `--trusted-key`. A key the database names is never trusted for that reason alone.
 *
 * Exits 1 when a problem is found, a protection has changed, a restore is pending, or an anchor could
 * not be read. Every failed verification writes one `audit.verify.failed` record (counts only), and an
 * anchor reaching beyond the database's head writes `audit.restore.detected` once. Neither stops the
 * platform: the evidence must be preserved, not overwritten (ADR 0080 §6). A successful verification
 * writes nothing.
 *
 * **`--restore-check`** (ADR 0102 §15, steps 6 and 7; the weekly restore check, slice S7): a restored
 * database, checked against the anchors kept off the server. Only the `--anchors` files count as
 * anchors: this server's checkpoint file and retained files are left out, so the result says what the
 * off-host evidence shows. Its public key file is still trusted. The report closes with §15's
 * classification (`classifySecurityAuditRestore`), its last line `Restore check: <result>`, and the
 * exit status is the classification's: 0 to proceed (`verified`, `expected-truncation`,
 * `unanchored-tail`), 1 to stop. It records what a verification records, and names each restore gap
 * it recorded (`Restore gap recorded: audit.restore.detected <id>, …`), which a restore acknowledges
 * (step 8, slice S8-3); a gap it could not record makes it exit 1 whatever the classification. An
 * anchor holding only history an earlier, acknowledged restore lost is compared through that
 * restore's head and records no gap (ADR 0122).
 */

async function recordFailure(pool: Pool, result: SecurityAuditVerification): Promise<void> {
  try {
    await recordSecurityAuditVerificationFailure(pool, result, {
      systemUser: operatingSystemUser(),
    });
  } catch {
    console.error("The failed verification could not be recorded in the security audit.");
  }
}

/** A restore gap {@link recordGaps} recorded, or found already recorded: its record and its anchor. */
interface RecordedGap {
  readonly id: string;
  readonly label: string;
}

/**
 * Records `audit.restore.detected` for each anchor that reaches beyond the head. Idempotent: an anchor
 * already recorded gives its existing record. Returns what was recorded, and how many could not be.
 */
async function recordGaps(
  pool: Pool,
  result: SecurityAuditVerification,
  abandoned: ReadonlyMap<number, bigint> = new Map(),
): Promise<{ readonly recorded: readonly RecordedGap[]; readonly failed: number }> {
  const recorded: RecordedGap[] = [];
  let failed = 0;
  // An anchor holding only history an earlier, acknowledged restore lost (ADR 0122) shows that
  // restore's gap, recorded and acknowledged then, never this restore's.
  const ahead = result.anchors.filter(
    (anchor, index) => anchor.status === "ahead" && anchor.newest !== null && !abandoned.has(index),
  );
  if (ahead.length === 0) {
    return { recorded, failed };
  }
  const client = await pool.connect();
  try {
    for (const report of ahead) {
      if (report.newest === null) {
        continue;
      }
      await client.query("BEGIN");
      try {
        const id = await recordSecurityAuditAnchorGap(client, report.newest, {
          databaseHead: result.head === null ? null : BigInt(result.head),
          consistentThrough:
            report.verifiesThrough === null ? null : BigInt(report.verifiesThrough),
          anchorKind: report.kind,
        });
        await client.query("COMMIT");
        recorded.push({ id, label: report.label });
      } catch {
        await client.query("ROLLBACK").catch(() => undefined);
        console.error("A detected restore gap could not be recorded in the security audit.");
        failed += 1;
      }
    }
  } finally {
    client.release();
  }
  return { recorded, failed };
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  let parsed: ReturnType<typeof parseAuditArguments>;
  try {
    parsed = parseAuditArguments(argv, {
      multi: ["--anchors", "--public-key", "--trusted-key"],
      booleans: ["--restore-check"],
    });
  } catch (error) {
    if (error instanceof AuditCommandUsageError) {
      console.error(error.message);
      console.error(
        "Usage: pnpm audit:verify [-- [--restore-check] --anchors <file>… --public-key <file>… --trusted-key <fingerprint>…]",
      );
      process.exitCode = 64;
      return;
    }
    throw error;
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (typeof databaseUrl !== "string" || databaseUrl.trim() === "") {
    console.error("DATABASE_URL is not configured.");
    process.exitCode = 1;
    return;
  }
  const restoreCheck = parsed.booleans.has("--restore-check");
  const host = await readSecurityAuditHostEvidence(loadHostConfiguration(process.env).audit);
  const supplied = await loadSuppliedEvidence({
    anchorPaths: parsed.values.get("--anchors") ?? [],
    publicKeyPaths: parsed.values.get("--public-key") ?? [],
    fingerprints: parsed.values.get("--trusted-key") ?? [],
    auditDirectory: process.env[SECURITY_AUDIT_DIR_ENV]?.trim() || undefined,
  });
  const transport = resolveExecutableDatabaseTransport(databaseUrl);
  const { pool, close } = createValidatedPostgresPool(databaseUrl, {
    connectionTimeoutMs: 10_000,
    operationTimeoutMs: 300_000,
    transport,
  });
  try {
    const result = await verifySecurityAudit(pool, {
      anchors: restoreCheck ? supplied.anchors : [...host.anchors, ...supplied.anchors],
      trustedKeys: [...host.trustedKeys, ...supplied.trustedKeys],
      trustedFingerprints: supplied.trustedFingerprints,
      ...(host.suspectKeys.status === "ok" ? { suspectKeyMarker: host.suspectKeys.file } : {}),
    });
    for (const line of formatSecurityAuditVerification(result)) {
      console.log(line);
    }
    for (const problem of supplied.problems) {
      console.log(`  Not used: ${problem.label} (${problem.code}).`);
    }
    if (host.file?.status === "unreadable") {
      console.log(`  Not used: this server's checkpoint file (${host.file.code}).`);
    }
    if (host.publicKey.status === "invalid") {
      console.log(`  Not used: this server's public key file (${host.publicKey.code}).`);
    }
    // A marker that cannot be read would leave a suspect key's every checkpoint relied on: that is a
    // failure, never a quiet return to trusting it.
    const markerUnreadable = host.suspectKeys.status === "unreadable";
    if (host.suspectKeys.status === "unreadable") {
      console.log(
        `  Suspect keys: PROBLEM. This server's suspect-key marker cannot be read (${host.suspectKeys.code}), so a key recorded as suspect would be relied on. Nothing was verified against it; restore the file from the audit directory's backup or make the marker again (pnpm audit:suspect-key).`,
      );
    }
    for (const line of formatSecurityAuditSuspectRecords(result, host.suspectKeys)) {
      console.log(line);
    }
    // The history an earlier, acknowledged restore abandoned, which this restore's anchors may still
    // hold (ADR 0122): compared only through that restore's head, and never a gap of this restore's.
    // Read before this restore's own gaps are recorded, so that only earlier restores count.
    const abandonedBranches = restoreCheck
      ? securityAuditAbandonedBranches(
          supplied.anchors,
          result,
          await readSecurityAuditRecordedRestores(pool),
          {
            publicKeys: [...host.trustedKeys, ...supplied.trustedKeys],
            ...(host.suspectKeys.status === "ok" ? { suspectKeys: host.suspectKeys.file } : {}),
          },
        )
      : new Map<number, bigint>();
    const gaps = await recordGaps(pool, result, abandonedBranches);
    if (securityAuditVerificationFailed(result)) {
      await recordFailure(pool, result);
    }
    if (restoreCheck) {
      // Each gap by its record, which a restore acknowledges (ADR 0102 §15 step 8): one it could not
      // record could never be acknowledged, so the check cannot pass without it.
      for (const gap of gaps.recorded) {
        console.log(`  Restore gap recorded: audit.restore.detected ${gap.id}, for ${gap.label}.`);
      }
      if (gaps.failed > 0) {
        console.log(
          `  ${gaps.failed} restore gap(s) could not be recorded, so they could not be acknowledged: run the check again.`,
        );
      }
      const check = classifySecurityAuditRestore(result, {
        integrityOk: result.integrity.ok,
        legacyNotImported: result.legacyNotImported,
        unusableEvidence: supplied.problems.length,
        abandonedBranches,
      });
      for (const line of formatSecurityAuditRestoreCheck(check)) {
        console.log(line);
      }
      // An unreadable suspect-key marker fails a restore check as it fails any verification.
      process.exitCode = check.result === "stop" || gaps.failed > 0 || markerUnreadable ? 1 : 0;
    } else if (
      securityAuditVerificationFailed(result) ||
      supplied.problems.length > 0 ||
      markerUnreadable
    ) {
      process.exitCode = 1;
    }
  } finally {
    await close().catch(() => undefined);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(
      isSecurityAuditError(error)
        ? error.message
        : "The security audit could not be verified. Check DATABASE_URL and that migrations are applied.",
    );
    process.exitCode = 1;
  });
}
