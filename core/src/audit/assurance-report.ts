import {
  describeSecurityAuditAnchorIndependence,
  securityAuditAnchorIndependence,
  type SecurityAuditAnchorReport,
  type SecurityAuditChainReport,
  type SecurityAuditFinding,
} from "./assurance.js";

/**
 * The plain-language report of a verification's checkpoints, anchors, findings, and assurance,
 * shared by `pnpm audit:verify` and the standalone verifier. Pure (no I/O). Sequence numbers, counts,
 * fingerprints, and anchor base names only: never a record's content or a full path. It never says
 * *verified* without naming the anchor and what it is, and is not, independent of (ADR 0080 §6).
 */

const findingWords: Readonly<Record<SecurityAuditFinding["kind"], string>> = Object.freeze({
  altered: "altered: the record no longer matches its link",
  missing: "missing: the link's record is absent",
  "removed-or-reordered": "removed or reordered: the chain breaks here",
  rewritten: "rewritten: a checkpoint or anchor disagrees with the chain, or its signature fails",
  truncated: "truncated: links up to at least this sequence number existed and are not here",
});

function range(finding: SecurityAuditFinding): string {
  return finding.fromSeq === finding.throughSeq
    ? `sequence ${finding.fromSeq}`
    : `sequences ${finding.fromSeq}–${finding.throughSeq}`;
}

function source(finding: SecurityAuditFinding): string {
  if (finding.evidence === "anchor") {
    return ` (anchor ${finding.anchor ?? "?"}${finding.anchorAt === undefined ? "" : `, made ${finding.anchorAt}`})`;
  }
  if (finding.evidence === "checkpoint") {
    return " (the store's own checkpoint)";
  }
  return "";
}

export function formatSecurityAuditFindings(report: SecurityAuditChainReport): string[] {
  const counts = report.counts;
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  if (total === 0) {
    return [];
  }
  const lines = [
    `  Result: PROBLEM FOUND. ${counts.altered} altered, ${counts.missing} missing, ${counts["removed-or-reordered"]} removed or reordered, ${counts.rewritten} rewritten, ${counts.truncated} truncated.`,
  ];
  for (const finding of report.findings) {
    lines.push(`    ${range(finding)}: ${findingWords[finding.kind]}${source(finding)}`);
  }
  if (report.findings.length < total) {
    lines.push("    … and more; the counts above are complete.");
  }
  if (counts.truncated > 0) {
    lines.push(
      "    A truncated range is a lower bound: those links existed, and their records' contents are not known here unless an export holding them survives. More may have followed.",
    );
  }
  return lines;
}

export function formatSecurityAuditCheckpoints(report: SecurityAuditChainReport): string[] {
  const summary = report.checkpoints;
  if (summary.total === 0) {
    return [
      "  Checkpoints: none. Nothing signed covers this history (is the audit worker running?).",
    ];
  }
  const lines = [
    `  Checkpoints: ${summary.total} (${summary.valid} signed by a trusted key, ${summary.untrustedKey} signed by a key not independently trusted, ${summary.unsigned} unsigned, ${summary.invalid} with a failing signature).`,
  ];
  if (summary.newest !== null) {
    lines.push(
      `    Newest: sequence ${summary.newest.seq} at ${summary.newest.at}, ${summary.newest.keyId === null ? "unsigned" : `key ${summary.newest.keyId}`}.`,
    );
  }
  lines.push(
    summary.signedThrough === null
      ? "    No checkpoint signed by a trusted key matches the chain: signed integrity is not established."
      : `    Signed integrity through sequence ${summary.signedThrough}: a trusted key's signature shows those links were not altered. Checkpoints kept only in the database cannot show that nothing was removed after them.`,
  );
  if (summary.untrustedKey > 0) {
    lines.push(
      "    A key named only by the database or the export is never trusted for that reason. Supply its fingerprint from somewhere independent (--trusted-key) if it is genuine.",
    );
  }
  if (summary.suspectKey > 0) {
    lines.push(
      `    ${summary.suspectKey} of them signed by a key recorded as suspect, and not held by the evidence its marker records: not relied on (below).`,
    );
  }
  lines.push(...formatSecurityAuditSuspectKeys(report));
  if (report.trustedKeys.length === 0) {
    lines.push(
      "    No trusted key was given: supply the public key (--public-key), a fingerprint (--trusted-key), or an anchor that carries one.",
    );
  }
  return lines;
}

/**
 * The suspect-key marker as applied (ADR 0080 A8's necessary part; slice S12-2): each key it names,
 * from when, and how many of its checkpoints were relied on because evidence from before then held
 * them. Nothing when there is no marker.
 */
export function formatSecurityAuditSuspectKeys(report: SecurityAuditChainReport): string[] {
  const suspect = report.suspectKeys;
  if (suspect.marker === "other-installation") {
    return [
      "  Suspect keys: this server's suspect-key marker belongs to another installation, and was not used.",
    ];
  }
  if (suspect.keys.length === 0) {
    return [];
  }
  const lines = [
    "  Suspect keys (this server's marker; a record in the database alone counts for nothing):",
  ];
  for (const key of suspect.keys) {
    lines.push(
      `    Key ${key.keyId}, suspected exposed from ${key.from} (audit.signing-key.suspect ${key.recordId}): ${key.relied} of its checkpoints relied on, each held by evidence from before then (${key.held} held in all); ${key.notRelied === 1 ? "1 other it signed proves" : `${key.notRelied} others it signed prove`} nothing. A checkpoint's own time never decides.`,
    );
  }
  return lines;
}

const anchorStatus: Readonly<Record<SecurityAuditAnchorReport["status"], string>> = Object.freeze({
  matches: "matches the chain",
  ahead: "is AHEAD of the chain: links it covers are not here",
  disagrees: "DISAGREES with the chain",
  "other-installation": "belongs to another installation, and was not used",
  unsigned: "is unsigned, so it cannot establish anything against someone who can write it",
  "untrusted-key": "is signed by a key that is not trusted, so it was not relied on",
  "suspect-key":
    "is signed by a key recorded as suspect, at checkpoints no evidence from before its exposure holds, so it was not relied on",
  "invalid-signature": "has a signature that FAILS against a trusted key",
  empty: "holds no checkpoint",
});

export function formatSecurityAuditAnchors(report: SecurityAuditChainReport): string[] {
  if (report.anchors.length === 0) {
    return [
      "  Anchors: none. Nothing kept outside the database was supplied, so nothing shows that records were not removed from the end of the history.",
    ];
  }
  const lines = ["  Anchors:"];
  for (const anchor of report.anchors) {
    lines.push(
      `    ${anchor.label} (${anchor.kind}): ${anchor.checkpoints} checkpoint(s), newest ${anchor.newestSeq ?? "none"}${anchor.newestAt === null ? "" : ` at ${anchor.newestAt}`}; ${anchorStatus[anchor.status]}${anchor.verifiesThrough === null ? "" : `, verifies through sequence ${anchor.verifiesThrough}`}.`,
      `      It is ${describeSecurityAuditAnchorIndependence(anchor.kind)}.`,
    );
  }
  return lines;
}

export function formatSecurityAuditAssurance(report: SecurityAuditChainReport): string[] {
  const lines: string[] = [];
  const verified = report.assurance.verifiedThrough;
  switch (report.assurance.state) {
    case "problem-found":
      lines.push("  Assurance: PROBLEM FOUND.");
      break;
    case "verified":
      lines.push(
        verified !== null && securityAuditAnchorIndependence(verified.kind).host === "no"
          ? "  Assurance: verified, against a copy on this server only."
          : `  Assurance: verified, against ${verified?.anchor ?? "an anchor"}, independent of this server only if it was kept off it.`,
      );
      break;
    case "completeness-cannot-be-established":
      lines.push("  Assurance: completeness cannot be established.");
      break;
  }
  for (const stretch of report.assurance.stretches) {
    const span =
      stretch.fromSeq === stretch.throughSeq
        ? `sequence ${stretch.fromSeq}`
        : `sequences ${stretch.fromSeq}–${stretch.throughSeq}`;
    const words =
      stretch.state === "verified"
        ? "verified"
        : stretch.state === "problem-found"
          ? "problem found"
          : "completeness cannot be established";
    lines.push(`    ${span}: ${words}.`);
  }
  if (verified !== null) {
    lines.push(
      `    Verified through sequence ${verified.seq}, anchored by ${verified.anchor} (${verified.kind}) made ${verified.anchorAt}: ${describeSecurityAuditAnchorIndependence(verified.kind)}.`,
    );
  } else {
    lines.push(
      "    No anchor signed by a trusted key matches the chain, so nothing kept outside the database shows that records were not removed or rewritten. The history may verify internally and still be incomplete.",
    );
  }
  if (report.head !== null && (verified === null || verified.seq !== report.head)) {
    lines.push(
      "    After the newest matching anchor, completeness cannot be established. That is normal for a short time; keep anchors off this server (pnpm audit:checkpoint -- --print, or pnpm audit:export).",
    );
  }
  return lines;
}
