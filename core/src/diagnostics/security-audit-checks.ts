import { describeSecurityAuditAnchorIndependence } from "../audit/assurance.js";
import type { SecurityAuditDiagnosis } from "../audit/diagnosis.js";
import { describeSecurityAuditIntegrityProblem } from "../audit/integrity.js";
import { securityAuditFindingIsExpectedTruncation } from "../audit/restore-classification.js";
import type {
  BackupAnchors,
  BackupProtectionRecord,
  InstallationReportReading,
} from "./installation-report.js";
import {
  CLEAN_RECHECK_LIMIT,
  databaseBehindRelease,
  databaseBehindReleaseLine,
  EXPECTED_UPGRADE_DIFFERENCE_LINE,
  type ReleaseMigrationState,
} from "./release-migrations.js";

/**
 * `pnpm doctor`'s security audit checks (ADR 0080 §10; Stage 2 implementation plan, tasks 8 and 12).
 * Counts, ages, sequence numbers, fingerprints, and trigger and function names only: never a
 * record's content. None of them needs outbound email: without it, the digest anchor is simply
 * absent, and the assurance reported is lower (ADR 0080 §6).
 *
 * The limits ADR 0080 states are reported as facts on a passing check, never hidden and never
 * turned into a warning every installation would carry: the shared database role (§6 layer 3; ADR 0084
 * separates it in phases), modules' direct inserts (§11). `audit.anchors` passes only with off-host
 * anchors the installer reports (ADR 0102 §14, slice S7), and says *reported*, never more.
 */

/**
 * The off-host anchors as the installer's uploader last reported them (ADR 0102 §14; slice S7), from
 * the installation report, and the operator's record of the share's deletion protection (ADR 0102
 * §13, ADR 0103), when there is one. Doctor never reads the anchors repository.
 */
export interface SecurityAuditOffHostAnchors {
  readonly anchors: BackupAnchors;
  readonly deletionProtection?: BackupProtectionRecord | undefined;
}

/** The off-host anchors a usable report gives, with the deletion protection's record when an operator
 * confirmed it; none for no report, an unusable one, backups not configured, or no copy tried yet. */
export function securityAuditOffHostAnchors(
  reading: InstallationReportReading | undefined,
): SecurityAuditOffHostAnchors | undefined {
  if (reading?.kind !== "read") return undefined;
  const backups = reading.report.backups;
  if (backups?.destination !== "share" || backups.anchors === undefined) return undefined;
  const protection = backups.protections.find((entry) => entry.id === "deletion-protection");
  return Object.freeze({
    anchors: backups.anchors,
    ...(protection?.state === "operator-confirmed" && protection.record !== undefined
      ? { deletionProtection: protection.record }
      : {}),
  });
}

/** A checkpoint not copied off the host this long after it was made: the uploader, every 5 minutes
 * (decision B4), has fallen behind. */
export const SECURITY_AUDIT_ANCHOR_BEHIND_SECONDS = 30 * 60;

export type SecurityAuditCheckId =
  | "audit.store"
  | "audit.capture"
  | "audit.sealing"
  | "audit.integrity"
  | "audit.checkpoints"
  | "audit.anchors"
  | "audit.privileges"
  | "audit.worker"
  | "audit.inventory";
export type SecurityAuditCheckStatus = "failure" | "pass" | "skipped" | "warning";

export interface SecurityAuditCheck {
  readonly id: SecurityAuditCheckId;
  readonly status: SecurityAuditCheckStatus;
  readonly summary: string;
  readonly details: readonly string[];
}

/** Records waiting longer than this mean the sealer is not keeping up, or not running. */
export const SECURITY_AUDIT_SEALING_WARNING_SECONDS = 300;
/** A newest checkpoint older than a day and an hour means the audit worker is not checkpointing. */
export const SECURITY_AUDIT_CHECKPOINT_STALE_SECONDS = 25 * 3_600;
/** Links left uncheckpointed this long, past the 15-minute interval, are reported. */
export const SECURITY_AUDIT_CHECKPOINT_BEHIND_SECONDS = 20 * 60;

function check(
  id: SecurityAuditCheckId,
  status: SecurityAuditCheckStatus,
  summary: string,
  details: readonly string[] = [],
): SecurityAuditCheck {
  return Object.freeze({ details: Object.freeze([...details]), id, status, summary });
}

function age(seconds: number): string {
  if (seconds < 120) {
    return `${seconds} s`;
  }
  if (seconds < 7_200) {
    return `${Math.floor(seconds / 60)} min`;
  }
  return `${Math.floor(seconds / 3_600)} h`;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function skippedSecurityAuditChecks(detail: string): readonly SecurityAuditCheck[] {
  return Object.freeze([
    check("audit.store", "skipped", "Security audit skipped", [detail]),
    check("audit.capture", "skipped", "Audit protections skipped", [detail]),
    check("audit.sealing", "skipped", "Audit sealing skipped", [detail]),
    check("audit.integrity", "skipped", "Audit chain skipped", [detail]),
    check("audit.checkpoints", "skipped", "Audit checkpoints skipped", [detail]),
    check("audit.anchors", "skipped", "Audit anchors skipped", [detail]),
    check("audit.privileges", "skipped", "Audit privileges skipped", [detail]),
    check("audit.worker", "skipped", "Audit worker skipped", [detail]),
  ]);
}

export function unavailableSecurityAuditChecks(): readonly SecurityAuditCheck[] {
  return Object.freeze([
    check("audit.store", "failure", "Security audit unavailable", [
      "The security audit store could not be read safely.",
    ]),
    ...skippedSecurityAuditChecks("The security audit store could not be read.").slice(1),
  ]);
}

/**
 * Doctor's audit checks. `release` is what Doctor's own migration plan says about the database
 * against this release (#44); without it, every difference from this release is a changed protection.
 * `offHost` is what the installer's report says about the off-host anchor copies
 * (`securityAuditOffHostAnchors`); without it, the anchors check sees only this server's file.
 */
export function securityAuditChecks(
  diagnosis: SecurityAuditDiagnosis,
  release?: ReleaseMigrationState,
  offHost?: SecurityAuditOffHostAnchors,
): readonly SecurityAuditCheck[] {
  if (!diagnosis.installed) {
    return Object.freeze([
      check("audit.store", "warning", "Security audit not installed", [
        "Apply migrations to create it. Until then, grant changes cannot be recorded and fail.",
      ]),
      ...skippedSecurityAuditChecks("The security audit store is not installed.").slice(1),
    ]);
  }

  const store =
    diagnosis.legacyNotImported > 0
      ? check("audit.store", "failure", "Authorization records outside the security audit", [
          `${plural(diagnosis.legacyNotImported, "record")} in the frozen authorization audit table ${diagnosis.legacyNotImported === 1 ? "was" : "were"} written after the import and ${diagnosis.legacyNotImported === 1 ? "is" : "are"} not in the security audit.`,
          "This happens only if the freeze was bypassed, for example by an earlier release after a rollback onto the migrated database, which is not supported. They are not imported automatically. Keep the table as it is.",
        ])
      : check("audit.store", "pass", "Security audit store installed", [
          `${plural(diagnosis.records, "record")} · ${plural(diagnosis.links, "link")} sealed`,
          diagnosis.privileges !== null &&
          !diagnosis.privileges.ownsAudit &&
          !diagnosis.privileges.insertRecords &&
          !diagnosis.privileges.changeRecords
            ? "Append-only: the role the API uses appends only through the definer append function, and cannot insert, change, or delete a record directly (ADR 0084 P2)."
            : "Append-only through the application: the role the API uses can still insert records directly, and in single-role mode, as a superuser, change them too (audit.privileges says which; ADR 0084).",
          "Modules share that role, so one could append a forged record through the append function; it would be sealed as genuine.",
        ]);

  const integrity = diagnosis.integrity;
  // A database behind this release differs from it exactly as a changed one would (#44): the checks
  // keep their failure and name every object, and say which it may be. Applying the migrations first
  // is only for a difference known to be the upgrade's: they replace the evidence of anything else.
  const behind = databaseBehindRelease(release);
  const boundaryLine = `Boundary records in the last 24 h: ${diagnosis.boundary.suppressed} held back by flood bounds · ${diagnosis.boundary.lost} lost`;
  const protections = `${integrity?.triggersChecked ?? 0} triggers and ${integrity?.functionsChecked ?? 0} functions as this release installs them · nothing else acting on ${integrity?.tablesChecked ?? 0} protected tables`;
  let capture: SecurityAuditCheck;
  if (integrity !== null && !integrity.ok && release !== undefined && behind) {
    capture = check(
      "audit.capture",
      "failure",
      "Audit protections differ from this release: migrations pending",
      [
        ...integrity.problems.map(describeSecurityAuditIntegrityProblem),
        databaseBehindReleaseLine(release),
        EXPECTED_UPGRADE_DIFFERENCE_LINE,
        `Otherwise, or if you can't tell, preserve the database as it is first, before applying anything: the migrations replace these objects, and with them the evidence of what they were. Then restore the objects from the release's migrations, not from this database. ${CLEAN_RECHECK_LIMIT} Sealing has stopped until they match this release.`,
      ],
    );
  } else if (integrity !== null && !integrity.ok) {
    capture = check("audit.capture", "failure", "Audit protections changed", [
      ...integrity.problems.map(describeSecurityAuditIntegrityProblem),
      "Sealing has stopped until they are restored as this release installs them. Preserve the database as it is, and restore the objects from the release's migrations, not from this database.",
    ]);
  } else if (diagnosis.boundary.lost > 0) {
    capture = check("audit.capture", "warning", "Audit records were lost", [
      protections,
      boundaryLine,
      "Failed sign-ins and refusals are written best effort; these could not be written while the database was unreachable.",
    ]);
  } else {
    capture = check("audit.capture", "pass", "Audit protections in place", [
      protections,
      boundaryLine,
    ]);
  }

  let sealing: SecurityAuditCheck;
  const waiting = diagnosis.unsealed;
  if (!diagnosis.sealerPresent) {
    sealing = check("audit.sealing", "failure", "Sealer state missing", [
      "The sealer's one row is gone, so restore detection cannot run, and every audited change, sign-ins included, is refused until it is restored (#219).",
      "Preserve the database as it is. Restore the row only from a backup or the release's migration, never by hand.",
    ]);
  } else if (diagnosis.restoreDetected) {
    sealing = check("audit.sealing", "failure", "Sealing stopped: restore detected", [
      "The database appears to have been restored onto another PostgreSQL cluster.",
      `Records are still written and kept; ${plural(waiting.count, "record")} wait unsealed. The sealer seals them in one sweep and re-baselines on its next pass while the API runs, and records audit.restore.detected.`,
      "Before reopening, verify the audit with every anchor you kept: pnpm audit:verify -- --anchors ….",
    ]);
  } else if (integrity !== null && !integrity.ok) {
    sealing = check("audit.sealing", "warning", "Sealing stopped", [
      behind
        ? "An audit protection differs from this release while its migrations are pending (see audit.capture)."
        : "An audit protection changed (see audit.capture).",
      `${plural(waiting.count, "record")} wait unsealed.`,
    ]);
  } else if (
    waiting.oldestAgeSeconds !== null &&
    waiting.oldestAgeSeconds > SECURITY_AUDIT_SEALING_WARNING_SECONDS
  ) {
    sealing = check("audit.sealing", "warning", "Sealing behind", [
      `${plural(waiting.count, "record")} waiting, the oldest for ${age(waiting.oldestAgeSeconds)}.`,
      "The audit worker seals records every few seconds while it runs (in single-role mode, the API may seal them too). Check that it is running and holds the sealer's claim (audit.worker).",
    ]);
  } else {
    sealing = check("audit.sealing", "pass", "Sealing current", [
      waiting.count === 0
        ? "Every committed record is sealed."
        : `${plural(waiting.count, "record")} waiting, the oldest for ${age(waiting.oldestAgeSeconds ?? 0)}.`,
    ]);
  }

  const verification = diagnosis.verification;
  let chain: SecurityAuditCheck;
  if (verification === null) {
    chain = check("audit.integrity", "skipped", "Audit chain not checked");
  } else if (verification === "too-large") {
    chain = check("audit.integrity", "skipped", "Audit chain not checked here", [
      "The chain is too long to recompute during Doctor. Run pnpm audit:verify.",
    ]);
  } else if (
    verification.counts.altered +
      verification.counts.missing +
      verification.counts["removed-or-reordered"] >
    0
  ) {
    const { altered, missing } = verification.counts;
    const broken = verification.counts["removed-or-reordered"];
    chain = check("audit.integrity", "failure", "Problem found in the audit chain", [
      `${altered} altered · ${missing} missing · ${broken} removed or reordered`,
      `First at sequence ${verification.findings
        .filter((finding) => finding.evidence === "chain")
        .map((finding) => finding.fromSeq)
        .slice(0, 5)
        .join(", ")}.`,
      "Run pnpm audit:verify for the full report. Preserve the database as it is.",
    ]);
  } else {
    const {
      assignmentsWithoutCreation,
      devicesWithoutPairing,
      grantsWithoutCreation,
      modulesWithoutDecision,
      ownersWithoutGrant,
      permissionRecordsWithoutRegistration,
      rolesWithoutCreation,
    } = verification.inconsistent;
    const chainLines = [
      verification.head === null
        ? "No record has been sealed yet."
        : `Recomputed through sequence ${verification.head}.`,
      "Whether anything is missing from its end is audit.anchors' question: a chain that recomputes may still be incomplete.",
    ];
    const inconsistentLine = `${plural(grantsWithoutCreation, "grant")}, ${plural(ownersWithoutGrant, "active owner")}, ${plural(devicesWithoutPairing, "active device")}, ${plural(modulesWithoutDecision, "module decision")}, ${plural(rolesWithoutCreation, "role")}, ${plural(assignmentsWithoutCreation, "role assignment")}, and ${plural(permissionRecordsWithoutRegistration, "permission record")} have no record of their creation. Records may have been removed before sealing, or the rows written outside Core. Run pnpm audit:verify.`;
    const inconsistent =
      grantsWithoutCreation +
        ownersWithoutGrant +
        devicesWithoutPairing +
        modulesWithoutDecision +
        rolesWithoutCreation +
        assignmentsWithoutCreation +
        permissionRecordsWithoutRegistration >
      0;
    // What migration 0017 counted as older than its records (ADR 0086 §5): reported, never hidden.
    const { baseline } = verification;
    const baselineLines =
      baseline.devices + baseline.moduleDecisions > 0
        ? [
            `${plural(baseline.devices, "device")} and ${plural(baseline.moduleDecisions, "module decision")} predate their records and are not counted (baselined by migration 0017).`,
          ]
        : [];
    const baselineProblem =
      "The consistency baseline does not match the sealed record migration 0017 wrote: it was changed, or recorded more than once. The consistency check cannot be relied on. Preserve the database as it is.";
    if (integrity !== null && !integrity.ok) {
      // A chain that recomputes says nothing about records a changed protection let through
      // unwritten, or let be changed before sealing (#189): never a plain pass here.
      chain = check("audit.integrity", "warning", "Audit chain cannot be relied on", [
        ...chainLines,
        behind
          ? `An audit protection differs from this release while its migrations are pending (see audit.capture). Unless the difference is known to be the upgrade's, records may have been dropped, or changed before they were sealed, and the chain cannot show it. ${CLEAN_RECHECK_LIMIT}`
          : "An audit protection changed (see audit.capture): records may have been dropped, or changed before they were sealed, and the chain cannot show it.",
        ...(baseline.matches ? [] : [baselineProblem]),
        ...(inconsistent ? [inconsistentLine] : ["Run pnpm audit:verify."]),
      ]);
    } else if (!baseline.matches) {
      chain = check("audit.integrity", "warning", "Consistency baseline changed", [
        ...chainLines,
        baselineProblem,
        ...(inconsistent ? [inconsistentLine] : []),
      ]);
    } else if (inconsistent) {
      chain = check(
        "audit.integrity",
        "warning",
        "Security state without a record of its creation",
        [...chainLines, inconsistentLine, ...baselineLines],
      );
    } else {
      chain = check("audit.integrity", "pass", "No problem found in the audit chain", [
        ...chainLines,
        ...baselineLines,
      ]);
    }
  }
  return Object.freeze([
    store,
    capture,
    sealing,
    chain,
    checkpointsCheck(diagnosis),
    anchorsCheck(diagnosis, offHost),
    privilegesCheck(diagnosis),
    workerCheck(diagnosis),
  ]);
}

const short = (keyId: string) => `${keyId.slice(0, 16)}…`;

/**
 * `audit.checkpoints` (ADR 0080 §10): passes when the newest checkpoint is signed by this server's
 * key, recent, and the checkpoint file agrees with the database. Reduced assurance (unsigned, no key
 * to check against, no file, a stale or lagging worker, an acknowledged gap) warns. An anchor ahead
 * of, or disagreeing with, the database (a restore gap or a rewrite) not yet acknowledged, and a
 * signature that fails against a trusted key, fail. An acknowledgement covers only an expected
 * truncation (ADR 0102 §15): anchor findings after the head the database had when the restore was
 * found warn; findings at or before it fail as an acknowledged but unresolved gap.
 */
function checkpointsCheck(diagnosis: SecurityAuditDiagnosis): SecurityAuditCheck {
  const failures: string[] = [];
  const warnings: string[] = [];
  const verification =
    diagnosis.verification !== null && diagnosis.verification !== "too-large"
      ? diagnosis.verification
      : null;
  const host = diagnosis.host;
  const newest = diagnosis.checkpoints.newest;
  const anchorGaps = diagnosis.restoreGaps.filter((gap) => gap.evidence === "anchor");
  // An acknowledgement counts only with its marker on the audit worker's host, which nothing holding
  // just the database role can write. Without a host directory there is no host file to stall on.
  // The marker must name one of the gap's own acknowledgement records, so a row forged in the
  // database neither counts nor lends its reason.
  const confirmed = (gap: (typeof anchorGaps)[number]) => {
    if (host === null || !host.configured) {
      return gap.acknowledgements[0];
    }
    const marker = host.acknowledged.get(gap.recordId);
    return gap.acknowledgements.find((entry) => entry.id === marker);
  };
  const open = anchorGaps.filter((gap) => gap.acknowledgements.length === 0);
  const databaseOnly = anchorGaps.filter(
    (gap) => gap.acknowledgements.length > 0 && confirmed(gap) === undefined,
  );
  const acknowledged = anchorGaps.filter((gap) => confirmed(gap) !== undefined);
  // Each acknowledgement covers its own anchor only: a later contradiction is a new failure. Its
  // anchor is the file whose newest checkpoint is the one the restore record names, by sequence, time
  // and link hash: links written after a restore reuse the lost sequence numbers, so a later file can
  // end at the same sequence. And it covers only an expected truncation (ADR 0102 §15, slice S8a): a
  // finding after the head the database had when the restore was found. Decided by position, never
  // by the finding's kind (`restore-classification.ts`).
  const anchorKey = (
    checkpoint:
      | { readonly seq: string; readonly at: string; readonly linkHash: string }
      | null
      | undefined,
  ) =>
    checkpoint === null || checkpoint === undefined
      ? ""
      : `${checkpoint.seq}@${checkpoint.at}#${checkpoint.linkHash.slice(0, 16)}`;
  const gapKey = (gap: (typeof anchorGaps)[number]) =>
    gap.anchorSeq === null || gap.anchorAt === null || !gap.anchorLink
      ? ""
      : `${gap.anchorSeq}@${gap.anchorAt}#${gap.anchorLink}`;
  const covering = new Map(
    acknowledged.flatMap((gap) => (gapKey(gap) === "" ? [] : [[gapKey(gap), gap]])),
  );

  for (const gap of open) {
    failures.push(
      `Records are missing after a restore: an anchor reaches sequence ${gap.anchorSeq ?? "?"}${gap.anchorAt === null ? "" : ` (made ${gap.anchorAt})`}, beyond the database's head ${gap.databaseHead ?? "?"} (audit.restore.detected ${gap.recordId}). That is a lower bound; what those records said is not known. Checkpoints are stopped until it is acknowledged, in the audit service: docker compose run --rm --no-deps audit node core/dist/cli/audit-acknowledge-gap.js --record ${gap.recordId} --reason … --operator ….`,
    );
  }
  for (const gap of databaseOnly) {
    failures.push(
      `audit.restore.detected ${gap.recordId} is acknowledged in the database only. Anyone holding the database role could write that row, so it counts for nothing until the acknowledgement is also made where the audit directory is writable (the audit service).`,
    );
  }
  if (diagnosis.fileComparison === "ahead" || diagnosis.fileComparison === "disagrees") {
    const fileNewest = host?.file?.status === "ok" ? host.file.file.checkpoints.at(-1) : undefined;
    const fileGap = covering.get(anchorKey(fileNewest));
    // The verification's findings for the file decide when it has any: every one of them is counted
    // on its anchor's report, listed or not (#59).
    const fileFindings = verification?.anchors.find(
      (anchor) => anchor.kind === "host-checkpoint-file",
    )?.findings;
    const decided = fileFindings !== undefined && fileFindings.starts.length > 0;
    const line =
      diagnosis.fileComparison === "ahead"
        ? "This server's checkpoint file reaches beyond the database's head: links it covers are not in the database (a restore gap, or a rewrite)."
        : "This server's checkpoint file disagrees with the database at a link it covers: the chain was rewritten, or the database restored from an older backup.";
    if (fileGap === undefined) {
      failures.push(line);
    } else if (!decided) {
      // Covered, with no finding listed for the file: the comparison is of its newest checkpoint,
      // classified by the same positional rule.
      if (securityAuditFindingIsExpectedTruncation(fileNewest?.seq ?? "", fileGap.databaseHead)) {
        warnings.push(line);
      } else {
        failures.push(
          `${line} That link is at or before the database's head when the restore was found, so the restore gap is acknowledged but unresolved: an acknowledgement covers only an expected truncation (ADR 0102 §15).`,
        );
      }
    }
  }
  if (verification !== null) {
    if (
      verification.checkpoints.invalid > 0 ||
      verification.anchors.some((anchor) => anchor.status === "invalid-signature")
    ) {
      failures.push(
        `${plural(verification.checkpoints.invalid, "checkpoint")} or anchors have a signature that fails against a trusted key. Run pnpm audit:verify.`,
      );
    }
    // Classified from every finding each anchor showed, never from the findings the report lists:
    // an anchor finding is one per lost checkpoint, and a restore from a backup a day old can lose
    // more than the listing holds (#59). Each is decided by where it starts, as before.
    let expected = 0;
    let unresolved = 0;
    let uncovered = 0;
    let fromAnchors = 0;
    for (const anchor of verification.anchors) {
      const starts = anchor.findings.starts;
      fromAnchors += starts.length;
      if (starts.length === 0) {
        continue;
      }
      const gap = covering.get(anchorKey(anchor.newest));
      for (const fromSeq of starts) {
        if (gap === undefined) {
          uncovered += 1;
        } else if (securityAuditFindingIsExpectedTruncation(fromSeq, gap.databaseHead)) {
          expected += 1;
        } else {
          unresolved += 1;
        }
      }
    }
    // The rest came from the store's own checkpoints, which no acknowledgement covers.
    const anchored = verification.counts.rewritten + verification.counts.truncated;
    uncovered += Math.max(0, anchored - fromAnchors);
    if (expected > 0) {
      warnings.push(
        `${plural(expected, "finding")} from anchors remain after an acknowledged restore gap: links lost after the database's head when the restore was found, the expected truncation. Acknowledging changes no evidence: pnpm audit:verify still reports the range.`,
      );
    }
    if (unresolved > 0) {
      failures.push(
        `${plural(unresolved, "finding")} from anchors disagree with the database at or before its head when the restore was found: the restored history is not the history the anchors saw. The restore gap is acknowledged but unresolved: an acknowledgement covers only an expected truncation (ADR 0102 §15). Run pnpm audit:verify.`,
      );
    }
    if (uncovered > 0) {
      failures.push(
        `${plural(uncovered, "finding")} from checkpoints or anchors no acknowledgement covers: links rewritten or missing. Run pnpm audit:verify.`,
      );
    }
  }
  // Each acknowledged gap: Doctor classifies it itself only when its anchor is on this server and the
  // chain was verified here. Otherwise only a classification checked when an acknowledgement was made,
  // recorded on this host beside the marker and bound to that acknowledgement and to the anchor the
  // record names, can make it a warning. A reason or time in the database is never enough: an
  // acknowledgement made before this release, or with no anchor file to compare, stays unresolved
  // until one is checked.
  //
  // What is recorded against a gap is read whatever acknowledgement it names, so a disagreement, a
  // classification that cannot be read, or one that names another anchor or head fails the gap.
  // Doctor reads every restore record, every acknowledgement of each, and every file in the audit
  // directory's `acknowledged/` (#59), so a later acknowledgement's checked match counts too. When
  // the directory cannot be read at all, none counts as checked; when the records read are fewer
  // than the audit holds, the rest count as unresolved.
  const classifications = host?.classifications;
  if (classifications?.unavailable === true) {
    failures.push(
      "The audit directory's acknowledgement records cannot be read, so a recorded disagreement could go unread: no acknowledgement counts as checked. Check the directory's permissions and that it is a directory.",
    );
  }
  const unusable = classifications?.unavailable === true;
  if (diagnosis.restoreRecordCount > diagnosis.restoreGaps.length) {
    failures.push(
      `The audit holds ${plural(diagnosis.restoreRecordCount, "restore record")}, and Doctor read ${diagnosis.restoreGaps.length} (one was added while it read): the others cannot be checked here, so they count as unresolved. Run Doctor again.`,
    );
  }
  const onThisServer = new Set(
    (host?.anchors ?? []).map((anchor) => anchorKey(anchor.file.checkpoints.at(-1))),
  );
  for (const gap of acknowledged) {
    const reason = confirmed(gap)?.reason ?? "other";
    const ids = new Set(gap.acknowledgements.map((entry) => entry.id));
    const recorded = classifications?.byRecord.get(gap.recordId) ?? [];
    const bound = (record: (typeof recorded)[number]) =>
      record.databaseHead === gap.databaseHead &&
      gapKey(gap) !== "" &&
      anchorKey(record.anchor) === gapKey(gap);
    const missing = `links through sequence ${gap.anchorSeq ?? "?"} existed beyond head ${gap.databaseHead ?? "?"}, and remain missing`;
    if (recorded.some((record) => record.result === "disagrees")) {
      failures.push(
        `audit.restore.detected ${gap.recordId} is acknowledged but unresolved: when it was acknowledged, its anchor disagreed with the database at or before head ${gap.databaseHead ?? "?"}, so it is not an expected truncation (ADR 0102 §15).`,
      );
      continue;
    }
    if ((classifications?.unreadable.get(gap.recordId) ?? 0) > 0) {
      failures.push(
        `audit.restore.detected ${gap.recordId} is acknowledged but unresolved: a classification recorded for it on this server cannot be read, and it might record a disagreement.`,
      );
      continue;
    }
    if (recorded.some((record) => !bound(record))) {
      failures.push(
        `audit.restore.detected ${gap.recordId} is acknowledged but unresolved: a classification recorded for it names another anchor or head than its restore record, so none of them counts.`,
      );
      continue;
    }
    const checked = unusable ? [] : recorded.filter((record) => ids.has(record.acknowledgementId));
    const matched = checked.find((record) => record.result === "matches");
    const noOverlap = checked.find((record) => record.result === "no-overlap");
    const checkedNote =
      matched !== undefined
        ? `; checked when acknowledged: its anchor matched the database at ${plural(matched.compared, "checkpoint")} through sequence ${matched.comparedThrough ?? "?"}`
        : noOverlap !== undefined
          ? "; checked when acknowledged: its anchor holds nothing at or before the head, so no disagreement was observed, but no matching history was verified"
          : "";
    const seen = gapKey(gap) !== "" && onThisServer.has(gapKey(gap));
    if (seen && verification !== null) {
      // Classified above, by position, from its anchor's findings.
      warnings.push(
        `Acknowledged restore gap (audit.restore.detected ${gap.recordId}, ${reason}${checkedNote}): ${missing}.`,
      );
      continue;
    }
    const why = !seen
      ? "the anchor it names is on no checkpoint file on this server"
      : "the chain was not verified here";
    if (checkedNote !== "") {
      warnings.push(
        `Acknowledged restore gap (audit.restore.detected ${gap.recordId}, ${reason}${checkedNote}): ${missing}. Doctor cannot classify it again here: ${why}.`,
      );
      continue;
    }
    failures.push(
      `audit.restore.detected ${gap.recordId} is acknowledged (${reason}) but unresolved: Doctor cannot classify it here (${why}), and no acknowledgement of it was checked against its anchor (one made before this release, or with no anchor file to compare). Acknowledge it again in the audit service, giving the anchor file with --anchors, to classify it (ADR 0102 §15).`,
    );
  }

  if (diagnosis.checkpoints.count === 0 || newest === null) {
    warnings.push(
      diagnosis.head === null
        ? "No checkpoint yet: nothing is sealed."
        : "No checkpoint yet. Is the audit worker running (the `audit` service)?",
    );
  } else {
    if (newest.keyId === null) {
      warnings.push(
        "The newest checkpoint is unsigned: the audit worker has no signing key. Unsigned checkpoints prove nothing against anyone who can write the database. Create one with pnpm audit:signing-key -- create.",
      );
    } else if (host === null || host.publicKey.status === "not-configured") {
      warnings.push(
        `The newest checkpoint is signed by key ${short(newest.keyId)}, but no public key is configured here (EKKLESIA_AUDIT_PUBLIC_KEY_FILE), so its signature cannot be checked.`,
      );
    } else if (host.publicKey.status === "invalid") {
      warnings.push(
        `The configured public key cannot be read (${host.publicKey.code}), so signatures cannot be checked.`,
      );
    } else if (host.publicKey.keyId !== newest.keyId) {
      warnings.push(
        `The newest checkpoint is signed by key ${short(newest.keyId)}, which is not this server's public key (${short(host.publicKey.keyId)}). A key named only by the database is never trusted.`,
      );
    }
    const age = diagnosis.checkpoints.newestAgeSeconds ?? 0;
    if (age > SECURITY_AUDIT_CHECKPOINT_STALE_SECONDS) {
      warnings.push(
        `The newest checkpoint is ${Math.floor(age / 3_600)} h old: the audit worker is not running, or cannot checkpoint.`,
      );
    } else if (
      diagnosis.head !== null &&
      BigInt(diagnosis.head) > BigInt(newest.seq) &&
      age > SECURITY_AUDIT_CHECKPOINT_BEHIND_SECONDS
    ) {
      warnings.push(
        `Links after sequence ${newest.seq} have waited ${Math.floor(age / 60)} min for a checkpoint (normally at most 15): is the audit worker running?`,
      );
    }
  }
  // The suspect-key marker (ADR 0080 A8's necessary part; slice S12-2). A recorded suspect key whose
  // evidence was applied is a note on a pass: the recovery it belongs to is complete. A marker that
  // cannot be read, or a signing key in use that is recorded as suspect, fails.
  const notes: string[] = [];
  const marker = host?.suspectKeys;
  if (marker?.status === "unreadable") {
    failures.push(
      `This server's suspect-key marker cannot be read (${marker.code}), so a signing key recorded as suspect would be relied on. Restore it from the audit directory's backup, or make it again in the audit service (pnpm audit:suspect-key).`,
    );
  }
  if (marker?.status === "ok") {
    const suspect = new Set(marker.file.keys.map((key) => key.keyId));
    if (host?.publicKey.status === "ok" && suspect.has(host.publicKey.keyId)) {
      failures.push(
        `This server's signing key ${short(host.publicKey.keyId)} is recorded as suspect: every checkpoint it signs from now on proves nothing. Replace the signing key.`,
      );
    }
    if (verification?.suspectKeys.marker === "other-installation") {
      warnings.push(
        "This server's suspect-key marker belongs to another installation, so it was not applied.",
      );
    }
    for (const key of marker.file.keys) {
      const applied = verification?.suspectKeys.keys.find((entry) => entry.keyId === key.keyId);
      notes.push(
        applied === undefined
          ? `Signing key ${short(key.keyId)} is recorded as suspect from ${key.from} (audit.signing-key.suspect ${key.recordId}); ${plural(key.held.length, "checkpoint")} of it, held by evidence from before then, may be relied on. The chain was not verified here.`
          : `Signing key ${short(key.keyId)} is recorded as suspect from ${key.from} (audit.signing-key.suspect ${key.recordId}): ${plural(applied.relied, "checkpoint")} of it relied on, each held by evidence from before then; ${applied.notRelied === 1 ? "1 other it signed proves" : `${applied.notRelied} others it signed prove`} nothing.`,
      );
    }
  }
  if (verification !== null && marker !== undefined && marker.status !== "unreadable") {
    const named = new Set(
      marker.status === "ok" ? marker.file.keys.map((key) => key.recordId) : [],
    );
    for (const record of verification.suspectRecords) {
      if (!named.has(record.recordId)) {
        warnings.push(
          `audit.signing-key.suspect ${record.recordId} is in the database, but this server's suspect-key marker does not name it. A record in the database alone counts for nothing, so key ${record.keyId === null ? "?" : short(record.keyId)} is relied on as any trusted key. Make the marker in the audit service (pnpm audit:suspect-key) if the key is suspect.`,
        );
      }
    }
  }
  switch (diagnosis.fileComparison) {
    case "not-configured":
      warnings.push(
        "No checkpoint file is readable here (EKKLESIA_AUDIT_DIR is not set), so it cannot be compared with the database.",
      );
      break;
    case "missing":
      warnings.push("The checkpoint file does not exist yet. The audit worker writes it.");
      break;
    case "unreadable":
      warnings.push(
        `The checkpoint file cannot be read (${host?.file?.status === "unreadable" ? host.file.code : "unreadable"}). The audit worker keeps it under retained/ and starts a new one.`,
      );
      break;
    case "other-installation":
      warnings.push("The checkpoint file belongs to another installation.");
      break;
    case "behind":
      warnings.push(
        "The checkpoint file is behind the database (a checkpoint committed and the file not yet replaced); the audit worker copies it across on its next pass.",
      );
      break;
    default:
      break;
  }

  if (failures.length > 0) {
    return check("audit.checkpoints", "failure", "Audit evidence contradicts the database", [
      ...failures,
      ...warnings,
      ...notes,
      "Preserve the database and the audit directory as they are. Run pnpm audit:verify with every anchor you hold.",
    ]);
  }
  if (warnings.length > 0) {
    return check("audit.checkpoints", "warning", "Audit checkpoints give reduced assurance", [
      ...warnings,
      ...notes,
    ]);
  }
  return check("audit.checkpoints", "pass", "Audit checkpoints signed and current", [
    `Newest at sequence ${newest?.seq ?? "?"}, ${Math.floor((diagnosis.checkpoints.newestAgeSeconds ?? 0) / 60)} min ago, signed by this server's key ${short(newest?.keyId ?? "")}.`,
    "The checkpoint file agrees with the database.",
    ...notes,
  ]);
}

/**
 * `audit.anchors` (ADR 0080 §10; ADR 0102 §14). Never a failure: reduced assurance is reported, and
 * never stops the platform.
 *
 * With off-host anchors reported (slice S7): **pass** once the newest checkpoint, or one made within
 * {@link SECURITY_AUDIT_ANCHOR_BEHIND_SECONDS}, is in the last copy and the operator has confirmed the
 * share's deletion protection, so the copies are independent of this server; **warning** while no
 * copy is made, the uploader is behind, or that protection is unconfirmed. Either way it says
 * *reported*: Doctor never reads the repository, and the copies are verified only at a restore and in
 * drills (`audit:verify --anchors`).
 *
 * Without them, it cannot pass: Doctor sees only this server's checkpoint file, which is never
 * independent of the host.
 */
function anchorsCheck(
  diagnosis: SecurityAuditDiagnosis,
  offHost: SecurityAuditOffHostAnchors | undefined,
): SecurityAuditCheck {
  if (offHost !== undefined) return offHostAnchorsCheck(diagnosis, offHost);
  const verification =
    diagnosis.verification !== null && diagnosis.verification !== "too-large"
      ? diagnosis.verification
      : null;
  const advice = [
    "Doctor sees only anchors on this server. Keep one off it, apart from database backups: pnpm audit:checkpoint -- --print (on paper), or pnpm audit:export. Check them with pnpm audit:verify -- --anchors ….",
    "No email is needed: without it there is no digest anchor, and assurance is lower, but nothing stops (ADR 0080 §6).",
  ];
  const fileAnchor = verification?.anchors.find((anchor) => anchor.kind === "host-checkpoint-file");
  const verified = verification?.assurance.verifiedThrough ?? null;
  if (verified !== null) {
    return check(
      "audit.anchors",
      "warning",
      "Only this server's checkpoint file anchors the audit",
      [
        `Verified through sequence ${verified.seq}, against ${verified.anchor} made ${verified.anchorAt}: ${describeSecurityAuditAnchorIndependence(verified.kind)}.`,
        `Completeness after ${verified.anchorAt} cannot be established, and nothing here shows the history before it against someone who controls this server.`,
        ...advice,
      ],
    );
  }
  if (fileAnchor !== undefined || diagnosis.fileComparison === "matches") {
    return check("audit.anchors", "warning", "No anchor establishes completeness", [
      "This server's checkpoint file exists, but no checkpoint in it is signed by a trusted key and matches the chain, so completeness cannot be established for any of the history.",
      ...advice,
    ]);
  }
  return check("audit.anchors", "warning", "No anchor", [
    "No checkpoint file is readable here, so completeness cannot be established for any of the history.",
    ...advice,
  ]);
}

const OFF_HOST_REPORTED =
  "As the installer's anchors uploader reported it: Doctor does not read the anchors repository. The copies are verified at a restore and in drills: pnpm audit:verify -- --anchors ….";
const OFF_HOST_DATABASE =
  "Independent of the database: the anchors repository is never in a database backup, and is never restored into the audit directory.";
const OFF_HOST_WHY =
  "`sudo deploy/ekklesia-install status` on the host says why the last copy failed.";

function offHostAnchorsCheck(
  diagnosis: SecurityAuditDiagnosis,
  offHost: SecurityAuditOffHostAnchors,
): SecurityAuditCheck {
  const { lastAttempt, lastCopy } = offHost.anchors;
  const failed = lastAttempt.result === "failed";
  const failure = failed ? [`The last copy, tried ${lastAttempt.at}, failed. ${OFF_HOST_WHY}`] : [];
  if (lastCopy === undefined) {
    return check("audit.anchors", "warning", "No off-host anchor copied yet", [
      ...failure,
      "The audit's checkpoints reach the anchors repository on the backup share once the uploader has made its first copy, within 5 minutes of a checkpoint.",
      OFF_HOST_REPORTED,
    ]);
  }
  const newest = diagnosis.checkpoints.newest;
  const through = lastCopy.through;
  const copied =
    through === undefined
      ? `Copied ${lastCopy.at}, before the first checkpoint.`
      : `Copied through checkpoint sequence ${through}, ${lastCopy.at}, to the anchors repository on the backup share.`;
  const behind =
    newest !== null &&
    (through === undefined || BigInt(newest.seq) > BigInt(through)) &&
    (diagnosis.checkpoints.newestAgeSeconds ?? 0) > SECURITY_AUDIT_ANCHOR_BEHIND_SECONDS;
  if (behind) {
    return check("audit.anchors", "warning", "Off-host anchors are behind", [
      `The newest checkpoint, sequence ${newest?.seq ?? "?"}, is ${Math.floor((diagnosis.checkpoints.newestAgeSeconds ?? 0) / 60)} min old and not yet copied off this server.`,
      copied,
      ...failure,
      OFF_HOST_REPORTED,
    ]);
  }
  const protection = offHost.deletionProtection;
  if (protection === undefined) {
    return check(
      "audit.anchors",
      "warning",
      "Off-host anchors reported; their independence of this server is unconfirmed",
      [
        copied,
        ...failure,
        "Root on this server can delete the share's contents. The copies are independent of this server only with the storage's deletion protection, which no operator has confirmed: sudo deploy/ekklesia-install confirm backup-storage --protection deletion-protection … (ADR 0102 §13, ADR 0103).",
        OFF_HOST_DATABASE,
        OFF_HOST_REPORTED,
      ],
    );
  }
  return check(
    "audit.anchors",
    "pass",
    through === undefined
      ? "Off-host anchors reported"
      : `Off-host anchors reported through sequence ${through}`,
    [
      copied,
      ...failure,
      `Independent of this server through the storage's deletion protection, confirmed by ${protection.by} ${protection.recordedAt}: reported, never verified (ADR 0103).`,
      OFF_HOST_DATABASE,
      OFF_HOST_REPORTED,
    ],
  );
}

/**
 * `audit.privileges` (ADR 0080 §10, ADR 0084 §5 and §6): what the role this process connects as, the
 * one the API uses, can do to the audit, probed with PostgreSQL's privilege functions, `EXECUTE` on
 * the sealer's definers included, since a callable definer is a second route to the same change.
 *
 * - **Pass** once that role can modify no audit table and call none of the sealer's functions: the
 *   converted installation of ADR 0084 P4.
 * - **Warning** in single-role mode, which stays supported until activation (D6).
 * - **Failure** when a superuser connects to a converted installation (recovery mode, ADR 0084 §7),
 *   and when the role holds any audit write or sealer function this release does not grant it:
 *   `database.privileges` names each grant.
 */
function privilegesCheck(diagnosis: SecurityAuditDiagnosis): SecurityAuditCheck {
  const custody =
    "The checkpoint signing key is mounted only into the audit worker, which loads no module code; the API never opens it. So code in the API process cannot sign a checkpoint, though it can still append a forged record through the append function, which is sealed as genuine (ADR 0080 §11).";
  const privileges = diagnosis.privileges;
  if (privileges === null) {
    return check("audit.privileges", "skipped", "Audit privileges not checked", [
      "The audit's tables could not be probed.",
    ]);
  }
  if (privileges.ownsAudit && privileges.converted) {
    return check(
      "audit.privileges",
      "failure",
      "This process connects as the audit's owner on a converted installation",
      [
        "This installation was converted to the database roles, but this process connects as the owner role or a superuser, either of which can change or delete records, links, and checkpoints and disable the audit's protections. A superuser here is recovery mode (ADR 0084 §7), never a way to run; the owner's credential belongs to migrations alone.",
        "End it: point DATABASE_URL back at the runtime role, provision again if the roles need repair, and restart. The audit worker keeps its own sealer role throughout.",
        custody,
      ],
    );
  }
  if (privileges.ownsAudit) {
    return check("audit.privileges", "warning", "The API's database role owns the audit", [
      "One database role (single-role mode, or a superuser): it can change or delete records, links, and checkpoints, and disable or replace the audit's triggers and functions. The audit is append-only through the application only (ADR 0080 §6). Provision the owner, runtime, and sealer roles (database.roles).",
      custody,
    ]);
  }
  const wider = [
    ...(privileges.insertRecords
      ? ["insert audit records directly, skipping the append function's validation"]
      : []),
    ...(privileges.changeRecords ? ["change or delete audit records"] : []),
    ...(privileges.updateRestoreMarker ? ["set or clear the restore marker"] : []),
    ...(privileges.insertLinks ? ["insert or change chain links"] : []),
    ...(privileges.updateSealerProgress ? ["move the sealer's progress"] : []),
    ...(privileges.changeCheckpoints ? ["write checkpoints directly"] : []),
    ...(privileges.callSealerFunctions
      ? ["call the re-baseline or the audit worker's claim or checkpoint function"]
      : []),
  ];
  if (wider.length > 0) {
    return check("audit.privileges", "failure", "The API's database role can write the audit", [
      `It can ${wider.join("; ")}. This release grants none of these to the API's role: sealing and checkpoints are the audit worker's alone (ADR 0084 P4).`,
      "An earlier release's provisioning grants some of them. Run this release's provisioning or pnpm migrations:apply to reconcile the grants (database.privileges names each).",
      custody,
    ]);
  }
  return check("audit.privileges", "pass", "The API's database role can modify no audit table", [
    "It reads the audit and appends through the definer append function only. It cannot insert a link, move the sealer's progress, re-baseline, or record a checkpoint, directly or through a function (ADR 0084 P4).",
    custody,
  ]);
}

const holderLine = (label: string, holder: { readonly role: string | null } | null) =>
  holder === null
    ? `No process holds the ${label}'s claim.`
    : `The ${label}'s claim is held by ${holder.role ?? "a session whose role is not visible"}.`;

/**
 * `audit.worker` (ADR 0084 §6, P4): who holds the sealer's and the audit worker's claims, read from
 * `pg_locks`. Both should be held by the sealer role, or, in single-role mode, by the one role. A
 * claim nobody holds means the worker is stopped or cannot connect (a warning: records are still
 * written, and wait unsealed or uncheckpointed). A claim held by another role is a failure: in a
 * converted installation that is the API's credential, an earlier release's in-process sealer, or a
 * session holding the lock to stall sealing. Holding a claim says the worker is running, not that
 * it is keeping up: `audit.sealing` and `audit.checkpoints` say that.
 */
function workerCheck(diagnosis: SecurityAuditDiagnosis): SecurityAuditCheck {
  const workers = diagnosis.workers;
  if (workers === null) {
    return check("audit.worker", "skipped", "Audit worker not checked", [
      "The audit's claims could not be read.",
    ]);
  }
  const expected = workers.sessionOwnsAudit ? workers.sessionRole : workers.sealerRole;
  const lines = [
    holderLine("sealer", workers.sealer),
    holderLine("audit worker", workers.checkpointer),
  ];
  const claims: readonly (readonly [string, { readonly role: string | null } | null])[] = [
    ["sealer", workers.sealer],
    ["audit worker", workers.checkpointer],
  ];
  const foreign = claims.flatMap(([label, holder]) =>
    holder !== null && holder.role !== expected ? [[label, holder] as const] : [],
  );
  if (foreign.length > 0) {
    return check("audit.worker", "failure", "An audit claim is held by an unexpected role", [
      ...lines,
      `Only ${expected} may hold them${workers.sessionOwnsAudit ? " (single-role mode)" : " (ADR 0084 P4)"}. ${foreign.map(([label, holder]) => `The ${label}'s holder, ${holder.role ?? "an unknown role"}, cannot seal or checkpoint with this release's grants, so it only stalls the work while it holds the claim.`).join(" ")}`,
      "Stop whatever holds it: an earlier release's API during a partial rollout or rollback, or another process using that credential. The audit worker takes the claim over once it is free.",
    ]);
  }
  if (workers.sealer === null || workers.checkpointer === null) {
    return check("audit.worker", "warning", "The audit worker is not running", [
      ...lines,
      workers.sessionOwnsAudit
        ? "Single-role mode: the API seals while it runs, and the audit worker (the audit service) checkpoints. Start it."
        : `The audit worker (the audit service, as ${workers.sealerRole}) seals the chain and records checkpoints. Start it, and check its log and its credential (EKKLESIA_SEALER_DATABASE_URL). Records are still written, and wait for it.`,
    ]);
  }
  return check("audit.worker", "pass", "The audit worker holds its claims", [
    ...lines,
    "Holding a claim says the worker is running; audit.sealing and audit.checkpoints say whether it keeps up.",
  ]);
}

/** A module's state as Doctor resolves it itself, with its own configuration and secrets. */
export type DoctorModuleState =
  | { readonly kind: "runnable" }
  | { readonly kind: "disabled" }
  | { readonly kind: "blocked"; readonly reason: string };

/**
 * `audit.inventory` (ADR 0086 §3): whether the recorded module inventory matches what is installed
 * now. It compares presence and version, and, where Doctor can judge it, blocked versus runnable:
 * not for a disabled module (the inventory keeps its last enabled state, ADR 0086 §2), and not for
 * a module Doctor sees blocked only by a missing secret, because Doctor may not hold the API's
 * secrets. A difference means a change the API has not recorded yet. A pass means only that the
 * inventory matches now: never that every past change was recorded, because a state that appeared
 * and disappeared between recorded reconciliations leaves nothing to compare. This is a best-effort
 * observation, separate from the audit chain's verified integrity (`audit.integrity`).
 */
export function moduleInventoryCheck(
  input:
    | { readonly kind: "skipped"; readonly detail: string }
    | {
        readonly kind: "compared";
        readonly installed: readonly {
          readonly moduleId: string;
          readonly version: string;
          /** Doctor's own resolution, when eligibility could be resolved. */
          readonly state?: DoctorModuleState;
        }[];
        readonly recorded: readonly {
          readonly moduleId: string;
          readonly version: string;
          readonly blockedReason?: string | null;
        }[];
      },
): SecurityAuditCheck {
  if (input.kind === "skipped") {
    return check("audit.inventory", "skipped", "Module inventory not checked", [input.detail]);
  }
  const recorded = new Map(input.recorded.map((row) => [row.moduleId, row]));
  const installed = new Map(input.installed.map((module) => [module.moduleId, module]));
  let notCompared = 0;
  const differences = [...new Set([...recorded.keys(), ...installed.keys()])]
    .sort()
    .flatMap((moduleId) => {
      const was = recorded.get(moduleId);
      const is = installed.get(moduleId);
      if (was === undefined) {
        return [`${moduleId}: installed, not yet recorded`];
      }
      if (is === undefined) {
        return [`${moduleId}: recorded, no longer installed`];
      }
      if (was.version !== is.version) {
        return [`${moduleId}: recorded at a different version`];
      }
      const state = is.state;
      if (
        state === undefined ||
        state.kind === "disabled" ||
        (state.kind === "blocked" && state.reason === "secret_missing") ||
        was.blockedReason === undefined
      ) {
        notCompared += 1;
        return [];
      }
      const now = state.kind === "blocked" ? state.reason : null;
      if (now === was.blockedReason) {
        return [];
      }
      return [
        now === null
          ? `${moduleId}: recorded as blocked, runnable now (Doctor's own view)`
          : was.blockedReason === null
            ? `${moduleId}: recorded as runnable, blocked now (Doctor's own view)`
            : `${moduleId}: recorded as blocked for another reason (Doctor's own view)`,
      ];
    });
  const limits = [
    "A pass means the inventory matches what is installed now, not that every past change was recorded: a state that came and went between recorded reconciliations leaves nothing to compare.",
    `Blocked or runnable is compared only where Doctor can judge it: not for disabled modules, nor where Doctor sees a module blocked by a missing secret (it may not hold the API's secrets)${notCompared > 0 ? `; ${notCompared} module${notCompared === 1 ? "" : "s"} not compared` : ""}.`,
  ];
  if (differences.length === 0) {
    return check("audit.inventory", "pass", "Module inventory is current", [
      `${input.installed.length} installed module${input.installed.length === 1 ? "" : "s"}, as recorded.`,
      ...limits,
    ]);
  }
  return check("audit.inventory", "warning", "Module inventory not current", [
    ...differences,
    "These changes are not in the security audit yet. The API retries while it runs, and a restart records them; until then they are unrecorded.",
    "Doctor cannot tell a failed reconciliation from an API that has not started since the change.",
    ...limits,
  ]);
}
