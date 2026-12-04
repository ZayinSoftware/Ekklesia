import { createReadStream } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  formatSecurityAuditAnchors,
  formatSecurityAuditAssurance,
  formatSecurityAuditCheckpoints,
  formatSecurityAuditFindings,
} from "../audit/assurance-report.js";
import { SecurityAuditFormatError } from "../audit/checkpoint-format.js";
import { readSecurityAuditExportLines } from "../audit/export-lines.js";
import { verifySecurityAuditExport } from "../audit/export-verify.js";
import { loadSuppliedEvidence } from "../audit/supplied-evidence.js";
import { AuditCommandUsageError, parseAuditArguments } from "./audit-arguments.js";

/**
 * The standalone verifier (ADR 0080 §6 and slice 3; plan task 12):
 *
 * ```
 * node core/dist/cli/audit-verify-export.js <export.jsonl> \
 *   [--anchors <file>…] [--public-key <file>…] [--trusted-key <fingerprint>…]
 * ```
 *
 * It verifies an export (`pnpm audit:export`) with **no** running Ekklesia service, no database, no
 * credential, no signing key, and no environment: its whole import graph is this file, the audit's
 * pure format and verification modules, and Node's own (a test holds it to that). Copy those files
 * anywhere with Node 24 and it runs the same.
 *
 * It trusts no key the export names. Give it the installation's public key (`--public-key`), its
 * fingerprint from the recovery kit or a printout (`--trusted-key`), or an anchor that carries one.
 * It reports *verified* only through the newest anchor that matches, and says what that anchor is
 * independent of. Exit status: 0 verified, 2 completeness cannot be established, 1 problem found (or
 * an export or anchor that cannot be read), 64 usage.
 */

const exportWords: Readonly<Record<string, string>> = Object.freeze({
  "no-end-line":
    "the export has no end line: it was cut short, and what it omits cannot be verified",
  "end-counts-differ":
    "the end line's counts differ from what the export holds: lines were removed",
  "head-not-reached": "the links do not reach the head the header names",
  "lines-out-of-order": "lines are out of the fixed order",
  "line-after-end": "lines follow the end line",
});

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let parsed: ReturnType<typeof parseAuditArguments>;
  try {
    parsed = parseAuditArguments(argv, {
      multi: ["--anchors", "--public-key", "--trusted-key"],
      positional: 1,
    });
    if (parsed.positional.length !== 1) {
      throw new AuditCommandUsageError("Name one export file.");
    }
  } catch (error) {
    if (error instanceof AuditCommandUsageError) {
      console.error(error.message);
      console.error(
        "Usage: audit-verify-export <export.jsonl> [--anchors <file>…] [--public-key <file>…] [--trusted-key <fingerprint>…]",
      );
      return 64;
    }
    throw error;
  }
  const exportPath = parsed.positional[0] as string;
  const supplied = await loadSuppliedEvidence({
    anchorPaths: parsed.values.get("--anchors") ?? [],
    publicKeyPaths: parsed.values.get("--public-key") ?? [],
    fingerprints: parsed.values.get("--trusted-key") ?? [],
  });
  // Read as bytes and split on LF alone (#274): U+2028 and U+2029 never end a record.
  const stream = createReadStream(exportPath);
  let result: Awaited<ReturnType<typeof verifySecurityAuditExport>>;
  try {
    result = await verifySecurityAuditExport(readSecurityAuditExportLines(stream), supplied);
  } catch (error) {
    console.error(
      error instanceof SecurityAuditFormatError
        ? `The export cannot be verified: ${error.message}`
        : "The export cannot be read.",
    );
    return 1;
  } finally {
    stream.destroy();
  }

  const output = [
    "Security audit export verification",
    `  Installation ${result.header.installationId}, exported ${result.header.exportedAt}.`,
    result.head === null
      ? "  Chain: empty."
      : `  Chain: ${result.linksChecked} links recomputed, through sequence ${result.head}.`,
  ];
  const findings = formatSecurityAuditFindings(result);
  output.push(
    ...(findings.length > 0
      ? findings
      : ["  Result: no problem found in the chain, its checkpoints, or the anchors given."]),
  );
  for (const problem of result.exportProblems) {
    output.push(`  Export: PROBLEM. ${exportWords[problem] ?? problem}.`);
  }
  output.push(...formatSecurityAuditCheckpoints(result));
  output.push(...formatSecurityAuditAnchors(result));
  for (const problem of supplied.problems) {
    output.push(`  Not used: ${problem.label} (${problem.code}).`);
  }
  output.push(...formatSecurityAuditAssurance(result));
  for (const line of output) {
    console.log(line);
  }
  if (result.assurance.state === "problem-found" || supplied.problems.length > 0) {
    return 1;
  }
  return result.assurance.state === "verified" ? 0 : 2;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      console.error("The export could not be verified.");
      process.exitCode = 1;
    },
  );
}
