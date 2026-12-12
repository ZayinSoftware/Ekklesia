import {
  formatSecurityAuditAnchors,
  formatSecurityAuditAssurance,
  formatSecurityAuditCheckpoints,
  formatSecurityAuditFindings,
} from "../audit/assurance-report.js";
import {
  describeSecurityAuditIntegrityProblem,
  type SecurityAuditIntegrityProblem,
  type SecurityAuditVerification,
} from "../audit/index.js";
import type { SecurityAuditSuspectKeysRead } from "../audit/suspect-keys.js";

/**
 * `pnpm audit:verify`'s report: sequence numbers, counts, fingerprints, anchor names, and trigger and
 * function names only, never a record's content. It states the assurance plainly (ADR 0080 §6), and
 * never says *verified* without an anchor that matches, naming what that anchor is independent of: a
 * chain that recomputes may still be incomplete.
 */

/** One line per changed protection; the same sentence Doctor uses. */
export function formatIntegrityProblem(problem: SecurityAuditIntegrityProblem): string {
  return describeSecurityAuditIntegrityProblem(problem);
}

export function securityAuditVerificationFailed(result: SecurityAuditVerification): boolean {
  return (
    result.assurance.state === "problem-found" ||
    !result.integrity.ok ||
    result.restoreDetected ||
    result.legacyNotImported > 0
  );
}

export function formatSecurityAuditVerification(result: SecurityAuditVerification): string[] {
  const lines = ["Security audit verification"];
  lines.push(
    result.head === null
      ? "  Chain: empty. No record has been sealed yet."
      : `  Chain: ${result.linksChecked} links recomputed, through sequence ${result.head}.`,
  );
  const findings = formatSecurityAuditFindings(result);
  if (findings.length > 0) {
    lines.push(...findings);
  } else if (result.integrity.ok) {
    lines.push("  Result: no problem found in the chain, its checkpoints, or the anchors given.");
  } else {
    // A chain that recomputes says nothing about records a changed protection let through
    // unwritten, or let be changed before they were sealed (#189).
    lines.push(
      "  Result: no problem found in the chain, but it cannot be relied on: an audit protection changed (below), so records may have been dropped, or changed before they were sealed.",
    );
  }
  lines.push(...formatSecurityAuditCheckpoints(result));
  lines.push(...formatSecurityAuditAnchors(result));
  lines.push(
    result.unsealed.count === 0
      ? "  Unsealed: none."
      : `  Unsealed: ${result.unsealed.count} committed records are not sealed yet (oldest written ${result.unsealed.oldestOccurredAt ?? "at an unknown time"}).`,
  );
  if (result.integrity.ok) {
    lines.push(
      `  Protections: ${result.integrity.triggersChecked} triggers and ${result.integrity.functionsChecked} functions are as this release installs them, with nothing else acting on the ${result.integrity.tablesChecked} protected tables.`,
    );
  } else {
    lines.push("  Protections: CRITICAL. Sealing and checkpoints have stopped.");
    for (const problem of result.integrity.problems) {
      lines.push(`    ${formatIntegrityProblem(problem)}`);
    }
  }
  if (result.legacyNotImported > 0) {
    lines.push(
      `  Legacy: PROBLEM. ${result.legacyNotImported} record(s) in the frozen authorization audit table were written after the import and are not in the security audit. This happens only if the freeze was bypassed, for example by an earlier release after a rollback onto the migrated database, which is not supported. They are not imported automatically; keep the table as it is.`,
    );
  }
  if (result.restoreDetected) {
    lines.push(
      "  Restore: CRITICAL. The database appears to have been restored onto another PostgreSQL cluster, and the sealer has not re-baselined yet (it does so on its next pass while the API runs). Records are still written and wait unsealed.",
    );
  }
  for (const gap of result.restoreGaps) {
    const what =
      gap.evidence === "cluster"
        ? "a restore onto another PostgreSQL cluster (the sealer re-baselined)"
        : `an anchor reaching sequence ${gap.anchorSeq ?? "?"}${gap.anchorAt === null ? "" : ` (made ${gap.anchorAt})`} beyond the database's head ${gap.databaseHead ?? "?"}: at least those links are missing, and what their records said is not known here`;
    lines.push(
      `  Restore recorded ${gap.occurredAt} (record ${gap.recordId}): ${what}. ${gap.acknowledgements.length === 0 ? (gap.evidence === "anchor" ? "NOT acknowledged: pnpm audit:acknowledge-gap, in the audit service." : "") : `Acknowledged in the database ${gap.acknowledgements.length} time(s), first ${gap.acknowledgements[0]?.at ?? "?"}; an acknowledgement counts only where a marker on the audit worker's host names it (Doctor's audit.checkpoints says whether one does). Acknowledging changes no evidence, and the range stays reported.`}`.trimEnd(),
    );
  }
  lines.push(...formatSecurityAuditAssurance(result));
  return lines;
}

/**
 * Each `audit.signing-key.suspect` record this server's marker does not name (slice S12-2). Such a
 * record counts for nothing, since anyone holding the database role could write one; the key's
 * checkpoints are relied on as any trusted key's until the marker is made in the audit service.
 */
export function formatSecurityAuditSuspectRecords(
  result: SecurityAuditVerification,
  marker: SecurityAuditSuspectKeysRead,
): string[] {
  const named = new Set(
    marker.status === "ok" && marker.file.installationId === result.installationId
      ? marker.file.keys.map((key) => key.recordId)
      : [],
  );
  const lines: string[] = [];
  for (const record of result.suspectRecords) {
    if (named.has(record.recordId)) {
      continue;
    }
    const where =
      marker.status === "not-configured"
        ? "no audit directory is readable here (EKKLESIA_AUDIT_DIR), so no marker was read"
        : "this server's suspect-key marker does not name it";
    lines.push(
      `  Suspect keys: audit.signing-key.suspect ${record.recordId} (key ${record.keyId ?? "?"}) is in the database, but ${where}. A record in the database alone counts for nothing: that key's checkpoints were relied on as any trusted key's. Make the marker in the audit service (pnpm audit:suspect-key) if the key is suspect.`,
    );
  }
  return lines;
}
