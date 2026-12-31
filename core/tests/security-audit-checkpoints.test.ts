import { generateKeyPairSync, type KeyObject } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  describeSecurityAuditAnchorIndependence,
  SECURITY_AUDIT_FINDINGS_LISTED,
  type SecurityAuditAnchor,
  SecurityAuditChainVerifier,
  type SecurityAuditTrustedKey,
  securityAuditAnchorIndependence,
} from "../src/audit/assurance.js";
import { formatSecurityAuditAssurance } from "../src/audit/assurance-report.js";
import {
  canonicalJson,
  securityAuditCanonicalRecordHash,
  securityAuditGenesisHash,
  securityAuditLinkHash,
} from "../src/audit/canonical.js";
import {
  readRetainedSecurityAuditCheckpointFiles,
  readSecurityAuditAnchorFile,
  readSecurityAuditGapAcknowledgements,
  readSecurityAuditGapClassifications,
  removeStaleSecurityAuditTemporaryFiles,
  retainSecurityAuditCheckpointFile,
  SECURITY_AUDIT_CHECKPOINT_FILE,
  writeSecurityAuditCheckpointFile,
  writeSecurityAuditGapAcknowledgement,
  writeSecurityAuditGapClassification,
} from "../src/audit/checkpoint-file.js";
import {
  formatSecurityAuditPrintedAnchor,
  formatSecurityAuditPrintedKey,
  parseSecurityAuditAnchorFile,
  parseSecurityAuditCheckpoint,
  parseSecurityAuditPrintedAnchors,
  SECURITY_AUDIT_ANCHOR_FILE_MAX_BYTES,
  type SecurityAuditCheckpoint,
  securityAuditCheckpointMessage,
  securityAuditRawPublicKey,
  securityAuditSigningKeyId,
  serializeSecurityAuditAnchorFile,
  signSecurityAuditCheckpoint,
  verifySecurityAuditCheckpointSignature,
} from "../src/audit/checkpoint-format.js";
import { serializeSecurityAuditExportLine } from "../src/audit/export-format.js";
import { verifySecurityAuditExport } from "../src/audit/export-verify.js";
import {
  classifySecurityAuditRestore,
  formatSecurityAuditRestoreCheck,
  securityAuditAbandonedBranches,
} from "../src/audit/restore-check.js";
import {
  classifySecurityAuditGap,
  type SecurityAuditRecordedRestore,
  securityAuditFindingIsExpectedTruncation,
  securityAuditGapDisagreements,
} from "../src/audit/restore-classification.js";
import {
  createSecurityAuditSigningKey,
  loadSecurityAuditPublicKey,
  loadSecurityAuditSigningKey,
} from "../src/audit/signing-key.js";
import type { SecurityAuditSuspectKeysFile } from "../src/audit/suspect-keys.js";
import { securityAuditChecks } from "../src/diagnostics/security-audit-checks.js";
import {
  CLEAN_SECURITY_AUDIT_VERIFICATION,
  HEALTHY_SECURITY_AUDIT_DIAGNOSIS,
} from "./fixtures/security-audit-results.js";

/**
 * Checkpoints, anchors, the export, and the standalone verifier, without a database (ADR 0080 §6 and
 * slice 3; Stage 2 implementation plan, task 12). The chains here are built exactly as the sealer
 * builds them, from canonical records, so every attack is a real recomputation, not a mocked flag.
 */

const coreRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installationId = "3f0b8a2e-6c1d-4e5f-9a7b-1c2d3e4f5a6b";
const otherInstallation = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const scratch: string[] = [];

afterEach(async () => {
  for (const directory of scratch.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-checkpoints-"));
  scratch.push(directory);
  return directory;
}

interface Key {
  readonly privateKey: KeyObject;
  readonly keyId: string;
  readonly publicKey: string;
  readonly raw: Buffer;
}

function newKey(): Key {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = securityAuditRawPublicKey(publicKey);
  return {
    privateKey,
    keyId: securityAuditSigningKeyId(raw),
    publicKey: raw.toString("base64"),
    raw,
  };
}

const trusted = (key: Key, label = "host"): SecurityAuditTrustedKey => ({
  keyId: key.keyId,
  publicKey: key.raw,
  source: "host-public-key-file",
  label,
});

interface Link {
  readonly seq: bigint;
  readonly record: Record<string, unknown> | null;
  readonly recordHash: Buffer;
  readonly prevLinkHash: Buffer;
  readonly linkHash: Buffer;
}

function record(index: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    envelopeVersion: 1,
    imported: false,
    source: "core",
    category: "authorization",
    action: "grant.create",
    actionVersion: 1,
    outcome: "succeeded",
    actor: { kind: "account", id: `user-${index}` },
    metadata: {},
    retentionClass: "administrative",
    occurredAt: `2026-11-16T10:00:${String(index % 60).padStart(2, "0")}.000000Z`,
    ...overrides,
  };
}

/** A chain built exactly as the sealer builds one: canonical record → record hash → link hash. */
function chain(records: readonly Record<string, unknown>[], id = installationId): Link[] {
  let previous = securityAuditGenesisHash(id);
  return records.map((entry, index) => {
    const seq = BigInt(index + 1);
    const recordHash = securityAuditCanonicalRecordHash(JSON.parse(canonicalJson(entry)));
    const linkHash = securityAuditLinkHash(previous, seq, recordHash);
    const link = { seq, record: entry, recordHash, prevLinkHash: previous, linkHash };
    previous = linkHash;
    return link;
  });
}

const records = (count: number) => Array.from({ length: count }, (_, index) => record(index + 1));

function checkpointAt(
  links: readonly Link[],
  seq: number,
  key: Key | null,
  at = `2026-11-16T10:${String(seq).padStart(2, "0")}:00.000000Z`,
  id = installationId,
): SecurityAuditCheckpoint {
  const link = links[seq - 1];
  if (link === undefined) {
    throw new Error("no such link");
  }
  const fields = { seq: String(seq), linkHash: link.linkHash.toString("hex"), at };
  return key === null
    ? { ...fields, keyId: null, signature: null }
    : signSecurityAuditCheckpoint(id, fields, key);
}

function anchor(
  checkpoints: readonly SecurityAuditCheckpoint[],
  kind: SecurityAuditAnchor["kind"] = "checkpoint-file-copy",
  keys: readonly Key[] = [],
  label = "copy.json",
  id = installationId,
): SecurityAuditAnchor {
  return {
    label,
    kind,
    file: {
      installationId: id,
      signingKeys: keys.map((key) => ({ keyId: key.keyId, publicKey: key.publicKey })),
      checkpoints,
    },
  };
}

function verify(
  links: readonly Link[],
  options: {
    checkpoints?: readonly SecurityAuditCheckpoint[];
    anchors?: readonly SecurityAuditAnchor[];
    trustedKeys?: readonly SecurityAuditTrustedKey[];
    candidateKeys?: readonly Key[];
    fingerprints?: readonly string[];
    suspectKeys?: SecurityAuditSuspectKeysFile;
  } = {},
) {
  const verifier = new SecurityAuditChainVerifier({
    installationId,
    ...(options.suspectKeys === undefined ? {} : { suspectKeys: options.suspectKeys }),
    checkpoints: options.checkpoints ?? [],
    anchors: options.anchors ?? [],
    trustedKeys: options.trustedKeys ?? [],
    candidateKeys: (options.candidateKeys ?? []).map((key) => ({
      keyId: key.keyId,
      publicKey: key.publicKey,
    })),
    trustedFingerprints: (options.fingerprints ?? []).map((keyId) => ({ keyId, label: "kit" })),
  });
  for (const link of links) {
    verifier.link({
      seq: link.seq,
      recordHash: link.recordHash,
      prevLinkHash: link.prevLinkHash,
      linkHash: link.linkHash,
      recomputedRecordHash:
        link.record === null
          ? null
          : securityAuditCanonicalRecordHash(JSON.parse(canonicalJson(link.record))),
    });
  }
  return verifier.finish();
}

describe("the checkpoint format", () => {
  it("signs exactly the installation, sequence, link hash, time, and key, as canonical JSON", () => {
    const message = securityAuditCheckpointMessage(installationId, {
      seq: "42",
      linkHash: "ab".repeat(32),
      at: "2026-11-16T10:15:00.000000Z",
      keyId: "cd".repeat(32),
    });
    // A published format: these bytes never change without a new version string.
    expect(message.toString("utf8")).toBe(
      `{"at":"2026-11-16T10:15:00.000000Z","format":"ekklesia.security-audit.checkpoint.v1","installationId":"${installationId}","keyId":"${"cd".repeat(32)}","linkHash":"${"ab".repeat(32)}","seq":"42"}`,
    );
  });

  it("verifies a signature only under the key it names, and over every bound field", () => {
    const key = newKey();
    const other = newKey();
    const links = chain(records(3));
    const signed = checkpointAt(links, 3, key);
    expect(verifySecurityAuditCheckpointSignature(installationId, signed, key.raw)).toBe(true);
    expect(verifySecurityAuditCheckpointSignature(installationId, signed, other.raw)).toBe(false);
    expect(verifySecurityAuditCheckpointSignature(otherInstallation, signed, key.raw)).toBe(false);
    for (const tampered of [
      { ...signed, seq: "2" },
      { ...signed, linkHash: "00".repeat(32) },
      { ...signed, at: "2026-11-16T10:03:00.000001Z" },
      // The same signature presented under another key id fails too: the key is bound.
      { ...signed, keyId: other.keyId },
    ]) {
      expect(verifySecurityAuditCheckpointSignature(installationId, tampered, key.raw)).toBe(false);
    }
    expect(
      verifySecurityAuditCheckpointSignature(
        installationId,
        { ...signed, keyId: null, signature: null },
        key.raw,
      ),
    ).toBe(false);
  });

  it("names a key by the SHA-256 of its raw public key", () => {
    const key = newKey();
    expect(key.keyId).toMatch(/^[0-9a-f]{64}$/u);
    expect(key.raw).toHaveLength(32);
  });

  it("refuses malformed checkpoints and anchor files, and bounds their size", () => {
    for (const bad of [
      { seq: "0", linkHash: "a".repeat(64), at: "2026-11-16T10:00:00.000000Z" },
      { seq: "1", linkHash: "A".repeat(64), at: "2026-11-16T10:00:00.000000Z" },
      { seq: "1", linkHash: "a".repeat(64), at: "2026-11-16T10:00:00Z" },
      { seq: "1", linkHash: "a".repeat(64), at: "2026-11-16T10:00:00.000000Z", keyId: "x" },
      { seq: "1", linkHash: "a".repeat(64), at: "2026-11-16T10:00:00.000000Z", extra: 1 },
    ]) {
      expect(() => parseSecurityAuditCheckpoint(bad)).toThrow();
    }
    expect(() => parseSecurityAuditAnchorFile("{")).toThrow();
    expect(() =>
      parseSecurityAuditAnchorFile(" ".repeat(SECURITY_AUDIT_ANCHOR_FILE_MAX_BYTES + 1)),
    ).toThrow(/too-large/u);
    expect(() =>
      parseSecurityAuditAnchorFile(
        JSON.stringify({ format: "other", installationId, signingKeys: [], checkpoints: [] }),
      ),
    ).toThrow(/anchor-file-format/u);
  });

  it("refuses a key whose fingerprint is not its own", () => {
    const key = newKey();
    const other = newKey();
    expect(() =>
      parseSecurityAuditAnchorFile(
        JSON.stringify({
          format: "ekklesia.security-audit.anchors.v1",
          installationId,
          signingKeys: [{ keyId: other.keyId, publicKey: key.publicKey }],
          checkpoints: [],
        }),
      ),
    ).toThrow(/key-fingerprint-mismatch/u);
  });

  it("round-trips an anchor file and printed references", () => {
    const key = newKey();
    const links = chain(records(4));
    const file = {
      installationId,
      signingKeys: [{ keyId: key.keyId, publicKey: key.publicKey }],
      checkpoints: [checkpointAt(links, 2, key), checkpointAt(links, 4, key)],
    };
    expect(parseSecurityAuditAnchorFile(serializeSecurityAuditAnchorFile(file))).toEqual(file);
    const printed = [
      "# kept on paper",
      formatSecurityAuditPrintedAnchor(
        installationId,
        file.checkpoints[1] as SecurityAuditCheckpoint,
      ),
      formatSecurityAuditPrintedKey(file.signingKeys[0] as (typeof file.signingKeys)[0]),
      "",
    ].join("\n");
    expect(parseSecurityAuditPrintedAnchors(printed)).toEqual({
      installationId,
      signingKeys: file.signingKeys,
      checkpoints: [file.checkpoints[1]],
    });
  });
});

describe("what verification can establish (ADR 0080 slice 3)", () => {
  const key = newKey();

  it("is verified only through an anchor signed by a trusted key that matches, and says what it is independent of", () => {
    const links = chain(records(5));
    const report = verify(links, {
      checkpoints: [checkpointAt(links, 5, key)],
      anchors: [anchor([checkpointAt(links, 5, key)])],
      trustedKeys: [trusted(key)],
    });
    expect(report.assurance.state).toBe("verified");
    expect(report.assurance.verifiedThrough).toMatchObject({
      seq: "5",
      kind: "checkpoint-file-copy",
    });
    expect(formatSecurityAuditAssurance(report).join("\n")).toContain(
      "independent of the database unless it came from the same backup, and of this server only if it was kept off it",
    );
  });

  it("reports the tail after the newest anchor as completeness cannot be established", () => {
    const links = chain(records(8));
    const report = verify(links, {
      anchors: [anchor([checkpointAt(links, 5, key)])],
      trustedKeys: [trusted(key)],
    });
    expect(report.assurance.state).toBe("completeness-cannot-be-established");
    expect(report.assurance.stretches).toEqual([
      { fromSeq: "1", throughSeq: "5", state: "verified" },
      { fromSeq: "6", throughSeq: "8", state: "completeness-cannot-be-established" },
    ]);
  });

  it("fails a chain rewritten in the database, every hash recomputed, against a signed checkpoint", () => {
    const original = chain(records(6));
    const surviving = checkpointAt(original, 6, key);
    const rewrittenRecords = records(6);
    rewrittenRecords[2] = record(3, { actor: { kind: "account", id: "someone-else" } });
    const rewritten = chain(rewrittenRecords);
    // The rewritten chain is internally perfect: nothing in it alone shows the change.
    const alone = verify(rewritten);
    expect(alone.counts).toMatchObject({ altered: 0, missing: 0, "removed-or-reordered": 0 });
    expect(alone.assurance.state).toBe("completeness-cannot-be-established");
    // Against the signed checkpoint the database kept, or one an anchor kept, it fails.
    for (const evidence of [{ checkpoints: [surviving] }, { anchors: [anchor([surviving])] }]) {
      const report = verify(rewritten, { ...evidence, trustedKeys: [trusted(key)] });
      expect(report.counts.rewritten).toBe(1);
      expect(report.findings[0]).toMatchObject({ kind: "rewritten", fromSeq: "6" });
      expect(report.assurance.state).toBe("problem-found");
    }
  });

  it("never trusts a signing key registered by a database write, and fails a chain re-signed with it", () => {
    const attacker = newKey();
    const original = chain(records(4));
    const rewrittenRecords = records(4);
    rewrittenRecords[0] = record(1, { outcome: "succeeded", actor: { kind: "system" } });
    const rewritten = chain(rewrittenRecords);
    const forged = checkpointAt(rewritten, 4, attacker);
    // The attacker's key is named by the store (an `audit.signing-key.register` row, or an export).
    const forgedOnly = verify(rewritten, {
      checkpoints: [forged],
      candidateKeys: [attacker],
      trustedKeys: [trusted(key)],
    });
    expect(forgedOnly.checkpoints).toMatchObject({ untrustedKey: 1, valid: 0 });
    expect(forgedOnly.assurance.verifiedThrough).toBeNull();
    expect(forgedOnly.assurance.state).not.toBe("verified");
    expect(forgedOnly.trustedKeys.map((entry) => entry.keyId)).toEqual([key.keyId]);
    // An anchor the attacker could not reach exposes the rewrite.
    const anchored = verify(rewritten, {
      checkpoints: [forged],
      candidateKeys: [attacker],
      anchors: [anchor([checkpointAt(original, 4, key)], "export", [key])],
    });
    expect(anchored.assurance.state).toBe("problem-found");
    expect(anchored.counts.rewritten).toBeGreaterThan(0);
    // Only a fingerprint supplied from outside makes a named key trusted.
    expect(
      verify(rewritten, {
        checkpoints: [forged],
        candidateKeys: [attacker],
        fingerprints: [attacker.keyId],
      }).checkpoints.valid,
    ).toBe(1);
  });

  it("reports deleting the newest records and checkpoints as incomplete without an anchor, and as truncated with one", () => {
    const full = chain(records(10));
    const remaining = full.slice(0, 6);
    const kept = [checkpointAt(full, 3, key)];
    const withoutAnchor = verify(remaining, { checkpoints: kept, trustedKeys: [trusted(key)] });
    expect(withoutAnchor.counts).toMatchObject({ truncated: 0, rewritten: 0 });
    expect(withoutAnchor.assurance.state).toBe("completeness-cannot-be-established");
    expect(withoutAnchor.checkpoints.signedThrough).toBe("3");
    expect(withoutAnchor.assurance.verifiedThrough).toBeNull();

    const withAnchor = verify(remaining, {
      checkpoints: kept,
      anchors: [anchor([checkpointAt(full, 10, key, "2026-11-16T11:00:00.000000Z")])],
      trustedKeys: [trusted(key)],
    });
    expect(withAnchor.assurance.state).toBe("problem-found");
    // A lower bound: links 7 through at least 10 existed, made by 11:00.
    expect(withAnchor.findings).toEqual([
      {
        kind: "truncated",
        fromSeq: "7",
        throughSeq: "10",
        evidence: "anchor",
        anchor: "copy.json",
        anchorAt: "2026-11-16T11:00:00.000000Z",
      },
    ]);
    expect(withAnchor.anchors[0]?.status).toBe("ahead");
  });

  it("counts every finding on its anchor's report, past the findings it lists (#59)", () => {
    // A day of checkpoints lost by a restore: an anchor with 250 checkpoints beyond a head of 6.
    const full = chain(records(260));
    const remaining = full.slice(0, 6);
    const at = (seq: number) =>
      `2026-11-16T${String(10 + Math.floor(seq / 60)).padStart(2, "0")}:${String(seq % 60).padStart(2, "0")}:00.000000Z`;
    const lost = Array.from({ length: 250 }, (_, index) =>
      checkpointAt(full, index + 7, key, at(index + 7)),
    );
    const report = verify(remaining, {
      anchors: [anchor([checkpointAt(full, 4, key, at(4)), ...lost])],
      trustedKeys: [trusted(key)],
    });
    expect(report.counts.truncated).toBe(250);
    expect(report.findings.length).toBeLessThanOrEqual(SECURITY_AUDIT_FINDINGS_LISTED);
    expect(report.anchors[0]?.findings).toMatchObject({ rewritten: 0, truncated: 250 });
    // Every truncated finding starts after the head, at 7.
    expect(report.anchors[0]?.findings.starts).toEqual(Array.from({ length: 250 }, () => "7"));

    // New links written after the restore reuse the lost numbers: those checkpoints now disagree
    // (rewritten), each from its own sequence, all after 6; the rest are still ahead.
    const rewrittenChain = chain([
      ...records(6),
      ...Array.from({ length: 100 }, (_, index) =>
        record(index + 7, { metadata: { after: "restore" } }),
      ),
    ]);
    const later = verify(rewrittenChain, {
      anchors: [anchor([checkpointAt(full, 4, key, at(4)), ...lost])],
      trustedKeys: [trusted(key)],
    });
    expect(later.anchors[0]?.findings).toMatchObject({ rewritten: 100, truncated: 150 });
    // Each rewritten one starts at its own checkpoint (7 to 106), each truncated one after the
    // new head (107).
    expect(later.anchors[0]?.findings.starts).toEqual([
      ...Array.from({ length: 100 }, (_, index) => String(7 + index)),
      ...Array.from({ length: 150 }, () => "107"),
    ]);
    expect(later.counts.rewritten + later.counts.truncated).toBe(250);

    // A disagreement at or before the head is counted with the rest, and is the lowest.
    const other = chain(records(3).map((entry) => ({ ...entry, metadata: { other: true } })));
    const disagreeing = verify(remaining, {
      anchors: [anchor([checkpointAt(other, 3, key, at(3)), ...lost])],
      trustedKeys: [trusted(key)],
    });
    expect(disagreeing.anchors[0]?.findings).toMatchObject({ rewritten: 1, truncated: 250 });
    expect(disagreeing.anchors[0]?.findings.starts[0]).toBe("3");
    expect(disagreeing.anchors[0]?.findings.starts).toHaveLength(251);
    // An anchor of another installation, and an empty one, count nothing.
    const none = verify(remaining, {
      anchors: [anchor([], "checkpoint-file-copy", [], "empty.json")],
      trustedKeys: [trusted(key)],
    });
    expect(none.anchors[0]?.findings).toEqual({ rewritten: 0, truncated: 0, starts: [] });
  });

  it("never establishes signed integrity or completeness with unsigned checkpoints", () => {
    const links = chain(records(3));
    const report = verify(links, {
      checkpoints: [checkpointAt(links, 3, null)],
      anchors: [anchor([checkpointAt(links, 3, null)], "host-checkpoint-file")],
      trustedKeys: [trusted(key)],
    });
    expect(report.checkpoints).toMatchObject({ unsigned: 1, signedThrough: null });
    expect(report.anchors[0]?.status).toBe("unsigned");
    expect(report.assurance.state).toBe("completeness-cannot-be-established");
  });

  it("shows a trusted signature found only in the database as integrity, never completeness", () => {
    const links = chain(records(4));
    const report = verify(links, {
      checkpoints: [checkpointAt(links, 4, key)],
      trustedKeys: [trusted(key)],
    });
    expect(report.checkpoints.signedThrough).toBe("4");
    expect(report.assurance.state).toBe("completeness-cannot-be-established");
  });

  it("fails a signature that does not verify under a trusted key", () => {
    const links = chain(records(2));
    const good = checkpointAt(links, 2, key);
    const broken = { ...good, at: "2026-11-16T10:59:59.000000Z" };
    const report = verify(links, { checkpoints: [broken], trustedKeys: [trusted(key)] });
    expect(report.checkpoints.invalid).toBe(1);
    expect(report.assurance.state).toBe("problem-found");
  });

  it("ignores another installation's anchor, and never splices a chain across installations", () => {
    const links = chain(records(3));
    const foreign = chain(records(3), otherInstallation);
    const report = verify(links, {
      anchors: [
        anchor(
          [checkpointAt(foreign, 3, key, undefined, otherInstallation)],
          "export",
          [key],
          "f",
          otherInstallation,
        ),
      ],
    });
    expect(report.anchors[0]?.status).toBe("other-installation");
    expect(verify(foreign).counts["removed-or-reordered"]).toBe(1);
  });

  it("describes each anchor kind by what it is independent of, never the host file as off-host", () => {
    expect(securityAuditAnchorIndependence("host-checkpoint-file").host).toBe("no");
    expect(securityAuditAnchorIndependence("host-retained-checkpoint-file").host).toBe("no");
    for (const kind of ["checkpoint-file-copy", "export", "printed-reference"] as const) {
      expect(securityAuditAnchorIndependence(kind).host).toBe("only-if-kept-off-this-server");
    }
    for (const kind of [
      "host-checkpoint-file",
      "host-retained-checkpoint-file",
      "checkpoint-file-copy",
      "export",
      "printed-reference",
    ] as const) {
      // Nothing can know whether a copy was restored with the database: always conditional.
      expect(securityAuditAnchorIndependence(kind).database).toBe(
        "unless-restored-with-the-database",
      );
    }
    expect(describeSecurityAuditAnchorIndependence("host-checkpoint-file")).toContain(
      "never independent of this server",
    );
    // Verified against the host's own file is said so, never as independent of the host.
    const links = chain(records(2));
    const report = verify(links, {
      anchors: [anchor([checkpointAt(links, 2, key)], "host-checkpoint-file")],
      trustedKeys: [trusted(key)],
    });
    expect(report.assurance.state).toBe("verified");
    expect(formatSecurityAuditAssurance(report).join("\n")).toContain(
      "  Assurance: verified, against a copy on this server only.",
    );
    expect(formatSecurityAuditAssurance(report).join("\n")).toContain(
      "on this server only: independent of the database unless it was restored from the same backup, and never independent of this server",
    );
  });
});

async function* exportLines(
  links: readonly Link[],
  options: {
    checkpoints?: readonly SecurityAuditCheckpoint[];
    keys?: readonly Key[];
    head?: string | null;
    end?: boolean;
  } = {},
) {
  const checkpoints = options.checkpoints ?? [];
  const keys = options.keys ?? [];
  yield serializeSecurityAuditExportLine({
    type: "header",
    installationId,
    exportedAt: "2026-11-16T12:00:00.000Z",
    head: options.head === undefined ? (links.at(-1)?.seq.toString() ?? null) : options.head,
  });
  for (const key of keys) {
    yield serializeSecurityAuditExportLine({
      type: "signing-key",
      keyId: key.keyId,
      publicKey: key.publicKey,
    });
  }
  for (const checkpoint of checkpoints) {
    yield serializeSecurityAuditExportLine({ type: "checkpoint", ...checkpoint });
  }
  for (const link of links) {
    yield serializeSecurityAuditExportLine({
      type: "link",
      seq: link.seq.toString(),
      recordId: String(link.record?.id ?? "00000000-0000-4000-8000-000000000000"),
      retentionClass: "administrative",
      occurredAt: "2026-11-16T10:00:00.000000Z",
      sealedAt: "2026-11-16T10:00:01.000000Z",
      recordHash: link.recordHash.toString("hex"),
      prevLinkHash: link.prevLinkHash.toString("hex"),
      linkHash: link.linkHash.toString("hex"),
      record: link.record,
    });
  }
  if (options.end !== false) {
    yield serializeSecurityAuditExportLine({
      type: "end",
      links: links.length,
      checkpoints: checkpoints.length,
      signingKeys: keys.length,
    });
  }
}

describe("keys an export names, even as an anchor", () => {
  it("never trusts a key a database registration put in an export given with --anchors", async () => {
    const { loadSuppliedEvidence } = await import("../src/audit/supplied-evidence.js");
    const attacker = newKey();
    const links = chain(records(3));
    const directory = await temporaryDirectory();
    const file = path.join(directory, "export.jsonl");
    let text = "";
    for await (const line of exportLines(links, {
      checkpoints: [checkpointAt(links, 3, attacker)],
      keys: [attacker],
    })) {
      text += line;
    }
    await writeFile(file, text);
    const supplied = await loadSuppliedEvidence({ anchorPaths: [file] });
    expect(supplied.anchors[0]?.kind).toBe("export");
    expect(supplied.anchors[0]?.file.signingKeys).toEqual([]);
    // Even handed to the engine directly, an export's keys donate no trust.
    const report = verify(links, {
      anchors: [anchor([checkpointAt(links, 3, attacker)], "export", [attacker])],
    });
    expect(report.trustedKeys).toEqual([]);
    expect(report.anchors[0]?.status).toBe("untrusted-key");
    expect(report.assurance.verifiedThrough).toBeNull();
  });
});

describe("the export and the standalone verification", () => {
  const key = newKey();

  it("verifies a genuine export, trusting its key only through a fingerprint given independently", async () => {
    const links = chain(records(5));
    const checkpoints = [checkpointAt(links, 5, key)];
    const withoutTrust = await verifySecurityAuditExport(
      exportLines(links, { checkpoints, keys: [key] }),
    );
    expect(withoutTrust.checkpoints).toMatchObject({ untrustedKey: 1, valid: 0 });
    expect(withoutTrust.assurance.state).toBe("completeness-cannot-be-established");

    const report = await verifySecurityAuditExport(
      exportLines(links, { checkpoints, keys: [key] }),
      {
        trustedFingerprints: [{ keyId: key.keyId, label: "recovery kit" }],
        anchors: [anchor([checkpointAt(links, 5, key)], "printed-reference")],
      },
    );
    expect(report.exportProblems).toEqual([]);
    expect(report.assurance.state).toBe("verified");
  });

  it("finds each kind of tampering in an export", async () => {
    const links = chain(records(6));
    const checkpoints = [checkpointAt(links, 6, key)];
    const evidence = { trustedKeys: [trusted(key)] };

    const altered = links.map((link) =>
      link.seq === 3n ? { ...link, record: { ...link.record, outcome: "refused" } } : link,
    );
    expect(
      (await verifySecurityAuditExport(exportLines(altered, { checkpoints }), evidence)).counts
        .altered,
    ).toBe(1);

    const withoutLine = links.filter((link) => link.seq !== 4n);
    const removed = await verifySecurityAuditExport(
      exportLines(withoutLine, { checkpoints }),
      evidence,
    );
    expect(removed.counts["removed-or-reordered"]).toBeGreaterThan(0);
    expect(removed.assurance.state).toBe("problem-found");

    const cut = await verifySecurityAuditExport(
      exportLines(links.slice(0, 4), { checkpoints, end: false, head: "6" }),
      evidence,
    );
    expect(cut.exportProblems).toEqual(expect.arrayContaining(["no-end-line", "head-not-reached"]));
    expect(cut.counts.truncated).toBe(1);
    expect(cut.assurance.state).toBe("problem-found");

    const recordless = links.map((link) => (link.seq === 2n ? { ...link, record: null } : link));
    expect(
      (await verifySecurityAuditExport(exportLines(recordless, { checkpoints }), evidence)).counts
        .missing,
    ).toBe(1);
  });

  it("refuses an export that does not parse, never partly trusting it", async () => {
    await expect(verifySecurityAuditExport(["not json\n"])).rejects.toThrow();
    await expect(
      verifySecurityAuditExport([
        serializeSecurityAuditExportLine({ type: "end", links: 0, checkpoints: 0, signingKeys: 0 }),
      ]),
    ).rejects.toThrow(/export-header-missing/u);
  });
});

describe("a restore gap's classification, recorded on the host (ADR 0102 §15)", () => {
  const recordId = "11111111-2222-4333-8444-555555555555";
  const first = "99999999-2222-4333-8444-555555555555";
  const second = "77777777-2222-4333-8444-555555555555";
  const record = (acknowledgementId: string, result: "matches" | "no-overlap" | "disagrees") => ({
    recordId,
    acknowledgementId,
    reason: "restored-from-backup",
    result,
    anchor: { seq: "10", at: "2026-11-16T11:00:00.000000Z", linkHash: "c".repeat(64) },
    databaseHead: 6,
    compared: result === "matches" ? 2 : 0,
    comparedThrough: result === "matches" ? "4" : null,
  });

  it("keeps one per acknowledgement, never replaced, beside a marker the worker reads as before", async () => {
    const directory = await temporaryDirectory();
    await writeSecurityAuditGapAcknowledgement(directory, recordId, {
      reason: "investigated",
      acknowledgementId: first,
    });
    await writeSecurityAuditGapClassification(directory, record(first, "disagrees"));
    // A later acknowledgement reclassifies with its own file; the first stays as it was.
    await writeSecurityAuditGapClassification(directory, record(second, "matches"));
    await writeSecurityAuditGapClassification(directory, record(first, "matches"));
    const found = await readSecurityAuditGapClassifications(directory);
    expect(
      (found.byRecord.get(recordId) ?? [])
        .map((entry) => `${entry.acknowledgementId}:${entry.result}`)
        .sort(),
    ).toEqual([`${second}:matches`, `${first}:disagrees`]);
    expect(found.unreadable.size).toBe(0);
    expect(found.byRecord.get(recordId)?.find((entry) => entry.result === "matches")).toMatchObject(
      {
        compared: 2,
        comparedThrough: "4",
        anchor: { seq: "10", linkHash: "c".repeat(64) },
      },
    );
    // The marker the worker reads is unchanged, and still names the first acknowledgement.
    expect(await readSecurityAuditGapAcknowledgements(directory)).toEqual(
      new Map([[recordId, first]]),
    );
  });

  it("tells an absent directory, which holds nothing yet, from one it cannot read", async () => {
    const absent = await temporaryDirectory();
    expect(await readSecurityAuditGapClassifications(absent)).toMatchObject({
      unavailable: false,
    });
    // Not a directory: unexpected, whoever reads it (root included), so it fails closed.
    const notDirectory = await temporaryDirectory();
    await writeFile(path.join(notDirectory, "acknowledged"), "not a directory");
    const read = await readSecurityAuditGapClassifications(notDirectory);
    expect(read.unavailable).toBe(true);
    expect(read.byRecord.size).toBe(0);
    // Without permission to list it: the same, where the test does not run as root.
    if (process.getuid?.() !== 0) {
      const locked = await temporaryDirectory();
      await mkdir(path.join(locked, "acknowledged"));
      await chmod(path.join(locked, "acknowledged"), 0o000);
      try {
        expect((await readSecurityAuditGapClassifications(locked)).unavailable).toBe(true);
      } finally {
        await chmod(path.join(locked, "acknowledged"), 0o755);
      }
    }
  });

  it("reads every file, however many: a disagreement or a marker past the first thousand still counts (#59)", async () => {
    const directory = await temporaryDirectory();
    const target = path.join(directory, "acknowledged");
    await mkdir(target, { recursive: true });
    // 1 000 files was where the reader used to stop; well past it, every one is read.
    const files = 1_500;
    const id = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    const other = (index: number) => `11111111-0000-4000-8000-${String(index).padStart(12, "0")}`;
    await Promise.all(
      Array.from({ length: files }, (_, index) =>
        writeFile(path.join(target, `${recordId}.${id(index)}.json`), "{}"),
      ),
    );
    await writeSecurityAuditGapClassification(directory, record(second, "disagrees"));
    await Promise.all(
      Array.from({ length: files }, (_, index) =>
        writeSecurityAuditGapAcknowledgement(directory, other(index), {
          reason: "investigated",
          acknowledgementId: first,
        }),
      ),
    );
    await writeSecurityAuditGapAcknowledgement(directory, recordId, {
      reason: "investigated",
      acknowledgementId: second,
    });
    const found = await readSecurityAuditGapClassifications(directory);
    expect(found.unreadable.get(recordId)).toBe(files);
    expect(found.byRecord.get(recordId)?.map((entry) => entry.result)).toEqual(["disagrees"]);
    const markers = await readSecurityAuditGapAcknowledgements(directory);
    expect(markers.size).toBe(files + 1);
    expect(markers.get(recordId)).toBe(second);
  });

  it("counts a file that does not parse, or whose content names another record or acknowledgement, as unreadable", async () => {
    const directory = await temporaryDirectory();
    const target = path.join(directory, "acknowledged");
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, `${recordId}.${first}.json`), "{not json");
    await writeFile(
      path.join(target, `${recordId}.${second}.json`),
      JSON.stringify({ version: 1, ...record(first, "matches"), at: "2026-12-01T00:00:00.000Z" }),
    );
    await writeFile(
      path.join(target, `${recordId}.${"55555555-2222-4333-8444-555555555555"}.json`),
      JSON.stringify({
        version: 1,
        ...record("55555555-2222-4333-8444-555555555555", "matches"),
        result: "verified",
        at: "2026-12-01T00:00:00.000Z",
      }),
    );
    const read = await readSecurityAuditGapClassifications(directory);
    expect(read.byRecord.get(recordId)).toBeUndefined();
    // Never silently dropped: Doctor counts each against the gap, since it might be a disagreement.
    expect(read.unreadable.get(recordId)).toBe(3);
    await expect(
      writeSecurityAuditGapClassification(directory, {
        ...record(first, "matches"),
        recordId: "x",
      }),
    ).rejects.toThrow();
  });
});

describe("the checkpoint file on the host", () => {
  const key = newKey();
  const links = chain(records(3));
  const file = () => ({
    installationId,
    signingKeys: [{ keyId: key.keyId, publicKey: key.publicKey }],
    checkpoints: [checkpointAt(links, 3, key)],
  });

  it("is replaced atomically, leaving no temporary file behind", async () => {
    const directory = await temporaryDirectory();
    await writeSecurityAuditCheckpointFile(directory, file());
    expect(await readdir(directory)).toEqual([SECURITY_AUDIT_CHECKPOINT_FILE]);
    expect(
      await readSecurityAuditAnchorFile(path.join(directory, SECURITY_AUDIT_CHECKPOINT_FILE)),
    ).toEqual({ status: "ok", file: file() });
  });

  it("removes a partly written temporary file a crash left, and nothing else", async () => {
    const directory = await temporaryDirectory();
    await writeSecurityAuditCheckpointFile(directory, file());
    await writeFile(path.join(directory, ".checkpoints.json.4242.0123456789abcdef.tmp"), '{"form');
    await writeFile(path.join(directory, "notes.txt"), "keep");
    expect(await removeStaleSecurityAuditTemporaryFiles(directory)).toBe(1);
    expect((await readdir(directory)).sort()).toEqual([
      SECURITY_AUDIT_CHECKPOINT_FILE,
      "notes.txt",
    ]);
  });

  it("reports a missing, corrupted, oversized, or linked file, and never throws for one", async () => {
    const directory = await temporaryDirectory();
    const target = path.join(directory, SECURITY_AUDIT_CHECKPOINT_FILE);
    expect(await readSecurityAuditAnchorFile(target)).toEqual({ status: "missing" });
    await writeFile(target, '{"format":"ekklesia.security-audit.anchors.v1","installationId":');
    expect(await readSecurityAuditAnchorFile(target)).toMatchObject({ status: "unreadable" });
    await writeFile(target, " ".repeat(SECURITY_AUDIT_ANCHOR_FILE_MAX_BYTES + 10));
    expect(await readSecurityAuditAnchorFile(target)).toEqual({
      status: "unreadable",
      code: "too-large",
    });
    await rm(target);
    const elsewhere = path.join(directory, "elsewhere.json");
    await writeFile(elsewhere, serializeSecurityAuditAnchorFile(file()));
    await symlink(elsewhere, target);
    expect(await readSecurityAuditAnchorFile(target)).toEqual({
      status: "unreadable",
      code: "symbolic-link",
    });
  });

  it("retains a file under a dated name, never replacing anything already retained", async () => {
    const directory = await temporaryDirectory();
    const now = new Date("2026-11-16T12:34:56.000Z");
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await writeSecurityAuditCheckpointFile(directory, file());
      await retainSecurityAuditCheckpointFile(directory, "restore-gap", now);
    }
    expect(await retainSecurityAuditCheckpointFile(directory, "restore-gap", now)).toBeNull();
    const retained = await readRetainedSecurityAuditCheckpointFiles(directory);
    expect(retained.map((entry) => entry.name).sort()).toEqual([
      "checkpoints-restore-gap-20261116T123456Z-1.json",
      "checkpoints-restore-gap-20261116T123456Z.json",
    ]);
    expect(retained.every((entry) => entry.read.status === "ok")).toBe(true);
  });
});

describe("the signing key's host file", () => {
  it("is created exclusively, mode 600, with its public key beside it, and loads", async () => {
    const directory = await temporaryDirectory();
    const keyPath = path.join(directory, "signing-key.pem");
    const created = await createSecurityAuditSigningKey(keyPath);
    expect((await stat(keyPath)).mode & 0o777).toBe(0o600);
    expect((await stat(`${keyPath}.pub`)).mode & 0o777).toBe(0o644);
    const loaded = await loadSecurityAuditSigningKey(keyPath);
    expect(loaded.keyId).toBe(created.keyId);
    expect((await loadSecurityAuditPublicKey(`${keyPath}.pub`)).keyId).toBe(created.keyId);
    // Neither the result nor the public file carries the private key.
    expect(JSON.stringify(created)).not.toMatch(/PRIVATE/u);
    expect(await readFile(`${keyPath}.pub`, "utf8")).not.toMatch(/PRIVATE/u);
    await expect(createSecurityAuditSigningKey(keyPath)).rejects.toMatchObject({
      code: "AUDIT_SIGNING_KEY_EXISTS",
    });
  });

  it("refuses a key readable by others, a link, a directory, a non-Ed25519 key, an oversized file, and a missing one", async () => {
    const directory = await temporaryDirectory();
    const keyPath = path.join(directory, "signing-key.pem");
    await createSecurityAuditSigningKey(keyPath);
    await chmod(keyPath, 0o640);
    await expect(loadSecurityAuditSigningKey(keyPath)).rejects.toMatchObject({
      code: "AUDIT_SIGNING_KEY_UNSAFE_PERMISSIONS",
    });
    await chmod(keyPath, 0o400);
    await expect(loadSecurityAuditSigningKey(keyPath)).resolves.toBeDefined();

    const link = path.join(directory, "link.pem");
    await symlink(keyPath, link);
    await expect(loadSecurityAuditSigningKey(link)).rejects.toMatchObject({
      code: "AUDIT_SIGNING_KEY_NOT_A_FILE",
    });
    await expect(loadSecurityAuditSigningKey(directory)).rejects.toMatchObject({
      code: "AUDIT_SIGNING_KEY_NOT_A_FILE",
    });

    const rsa = path.join(directory, "rsa.pem");
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    await writeFile(rsa, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
    await expect(loadSecurityAuditSigningKey(rsa)).rejects.toMatchObject({
      code: "AUDIT_SIGNING_KEY_INVALID",
    });

    const large = path.join(directory, "large.pem");
    await writeFile(large, "x".repeat(9_000), { mode: 0o600 });
    await expect(loadSecurityAuditSigningKey(large)).rejects.toMatchObject({
      code: "AUDIT_SIGNING_KEY_TOO_LARGE",
    });
    await expect(
      loadSecurityAuditSigningKey(path.join(directory, "none.pem")),
    ).rejects.toMatchObject({
      code: "AUDIT_SIGNING_KEY_MISSING",
    });
    // A refusal names a fixed code, never the path or the content.
    const error = await loadSecurityAuditSigningKey(rsa).catch((caught: Error) => caught);
    expect(String((error as Error).message)).not.toContain(directory);
    expect((await lstat(keyPath)).isFile()).toBe(true);
  });
});

/** Every module a source file imports, transitively, within `core/src`, and every package. */
async function importClosure(
  entry: string,
): Promise<{ files: Set<string>; packages: Set<string> }> {
  const files = new Set<string>();
  const packages = new Set<string>();
  const pending = [entry];
  while (pending.length > 0) {
    const file = pending.pop() as string;
    if (files.has(file)) {
      continue;
    }
    files.add(file);
    const source = await readFile(file, "utf8");
    // Type-only imports are erased when compiled, so they load nothing at run time.
    for (const match of source.matchAll(
      /(?:^|\n)\s*(import|export)\s(?!type\s)[^;]*?from\s+"([^"]+)"/gu,
    )) {
      const specifier = match[2] as string;
      if (specifier.startsWith(".")) {
        pending.push(path.resolve(path.dirname(file), specifier.replace(/\.js$/u, ".ts")));
      } else {
        packages.add(specifier);
      }
    }
  }
  return { files, packages };
}

describe("where the key and the verifier can and cannot reach (#197)", () => {
  it("runs the standalone verifier with Node's own modules alone: no database, no Ekklesia package", async () => {
    const { files, packages } = await importClosure(
      path.join(coreRoot, "src", "cli", "audit-verify-export.ts"),
    );
    expect([...packages].every((name) => name.startsWith("node:"))).toBe(true);
    const relative = [...files]
      .map((file) => path.relative(path.join(coreRoot, "src"), file))
      .sort();
    expect(relative).toEqual([
      "audit/assurance-report.ts",
      "audit/assurance.ts",
      "audit/canonical.ts",
      "audit/checkpoint-file.ts",
      "audit/checkpoint-format.ts",
      "audit/export-format.ts",
      "audit/export-lines.ts",
      "audit/export-verify.ts",
      "audit/host-evidence.ts",
      "audit/signing-key.ts",
      "audit/supplied-evidence.ts",
      // The suspect-key marker's rule and file (slice S12-2): Node's own modules alone.
      "audit/suspect-keys.ts",
      "cli/audit-arguments.ts",
      "cli/audit-verify-export.ts",
    ]);
  });

  it("keeps the audit worker away from module code, the API, and every other secret", async () => {
    const { files, packages } = await importClosure(
      path.join(coreRoot, "src", "cli", "audit-worker.ts"),
    );
    const relative = [...files].map((file) => path.relative(path.join(coreRoot, "src"), file));
    // Host configuration names module secrets through this one file: pure name derivation, no
    // discovery, no loader, no installed module (ADR 0084 §6: the worker "loads no module code").
    expect(relative.filter((file) => file.startsWith("modules/"))).toEqual([
      "modules/configuration.ts",
    ]);
    const configuration = await readFile(
      path.join(coreRoot, "src", "modules", "configuration.ts"),
      "utf8",
    );
    expect(configuration).not.toMatch(/\bimport\(|node:fs|readdir|discoverModules/u);
    expect(relative.filter((file) => /identity|storage|mail|authorization\//u.test(file))).toEqual(
      [],
    );
    expect(
      [...packages].filter((name) => /better-auth|@ekklesia\/module|aws|nodemailer/u.test(name)),
    ).toEqual([]);
  });

  it("never lets the API open the signing key, or name where it is", async () => {
    const apiSources = path.join(coreRoot, "..", "apps", "api", "src");
    for (const entry of await readdir(apiSources, { recursive: true })) {
      if (!String(entry).endsWith(".ts")) {
        continue;
      }
      const source = await readFile(path.join(apiSources, String(entry)), "utf8");
      expect(source, String(entry)).not.toMatch(
        /signing-key|EKKLESIA_AUDIT_SIGNING_KEY_FILE|startSecurityAuditCheckpointer|checkpointer/u,
      );
    }
    // Nor can it through Core's public audit surface: the loader is not exported there.
    const audit = await import("../src/audit/index.js");
    expect(audit).not.toHaveProperty("loadSecurityAuditSigningKey");
    expect(audit).not.toHaveProperty("createSecurityAuditSigningKey");
    const host = await readFile(path.join(coreRoot, "src", "host", "configuration.ts"), "utf8");
    expect(host).not.toContain("EKKLESIA_AUDIT_SIGNING_KEY_FILE");
  });
});

describe("a restore's evidence, classified by position (ADR 0102 §15, slice S8a)", () => {
  const key = newKey();
  const original = chain(records(10));
  const lostAt = "2026-11-16T11:00:00.000000Z";
  // The host's file when the restore happened: checkpoints at 4 and 8, and 10, the anchor.
  const hostFile = () =>
    anchor(
      [
        checkpointAt(original, 4, key),
        checkpointAt(original, 8, key),
        checkpointAt(original, 10, key, lostAt),
      ],
      "host-retained-checkpoint-file",
      [],
      "retained/checkpoints-restore-gap-x.json",
    );
  // Restored to 6; new links then reuse 7 onward with other records.
  const grown = (count: number) =>
    chain([
      ...records(6),
      ...Array.from({ length: count }, (_, index) =>
        record(index + 7, { actor: { kind: "account", id: "after-the-restore" } }),
      ),
    ]);

  it("decides by position: a lost checkpoint's kind changes once the chain grows past it", () => {
    const evidence = { anchors: [hostFile()], trustedKeys: [trusted(key)] };
    const before = verify(grown(0), evidence).findings;
    const after = verify(grown(6), evidence).findings;
    expect(before.map((finding) => finding.kind)).toEqual(["truncated", "truncated"]);
    expect(after.map((finding) => finding.kind)).toEqual(["rewritten", "rewritten"]);
    // A kind-based rule would call the same lost range a rewrite; position calls it what it is.
    for (const finding of [...before, ...after]) {
      expect(securityAuditFindingIsExpectedTruncation(finding.fromSeq, 6)).toBe(true);
    }
    // A history that differs at or before the head is not.
    const differs = records(10);
    differs[3] = record(4, { actor: { kind: "account", id: "someone-else" } });
    const disagreement = verify(chain(differs), evidence).findings;
    expect(disagreement[0]).toMatchObject({ kind: "rewritten", fromSeq: "4" });
    expect(securityAuditFindingIsExpectedTruncation("4", 6)).toBe(false);
  });

  it("calls nothing an expected truncation without a head, or at it", () => {
    expect(securityAuditFindingIsExpectedTruncation("7", 6)).toBe(true);
    expect(securityAuditFindingIsExpectedTruncation("6", 6)).toBe(false);
    expect(securityAuditFindingIsExpectedTruncation("7", null)).toBe(false);
    expect(securityAuditFindingIsExpectedTruncation("", 6)).toBe(false);
    expect(securityAuditFindingIsExpectedTruncation("7a", 6)).toBe(false);
    expect(securityAuditFindingIsExpectedTruncation("12345678901234567890", 6)).toBe(false);
  });

  /** A client holding the restored database's links, recording every statement it is sent. */
  const restored = (links: readonly Link[], id = installationId) => {
    const statements: string[] = [];
    const client = {
      query: async (text: string, values?: readonly unknown[]) => {
        statements.push(text);
        if (text.includes("ekklesia_core_installation")) {
          return { rows: [{ id }] };
        }
        const wanted = new Set((values?.[0] as string[] | undefined) ?? []);
        return {
          rows: links
            .filter((link) => wanted.has(link.seq.toString()))
            .map((link) => ({ seq: link.seq.toString(), link_hash: link.linkHash })),
        };
      },
    };
    return { client: client as never, statements };
  };
  const facts = {
    evidence: "anchor",
    anchorSeq: 10,
    anchorAt: lostAt,
    anchorLink: (original[9] as Link).linkHash.toString("hex").slice(0, 16),
    databaseHead: 6,
  };
  const evidence = () => ({ anchors: [hostFile()], trustedKeys: [trusted(key)] });

  it("accepts a restore whose history the anchor saw, and reads only the link and installation tables", async () => {
    const { client, statements } = restored(grown(6));
    expect(await securityAuditGapDisagreements(client, facts, evidence())).toEqual([]);
    expect(statements.join(" ")).not.toMatch(
      /ekklesia_core_(grant|account|role|device|module|security_audit")/u,
    );
  });

  it("refuses a history that differs at or before the head", async () => {
    const differs = records(6);
    differs[3] = record(4, { actor: { kind: "account", id: "someone-else" } });
    const reasons = await securityAuditGapDisagreements(
      restored(chain(differs)).client,
      facts,
      evidence(),
    );
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain(
      "1 checkpoint(s) in retained/checkpoints-restore-gap-x.json disagree",
    );
    expect(reasons[0]).toContain("sequence 6");
    // A link removed at or before the head disagrees too.
    expect(
      await securityAuditGapDisagreements(restored(original.slice(0, 3)).client, facts, evidence()),
    ).toHaveLength(1);
  });

  it("refuses another installation's file, and a signature that fails against a trusted key", async () => {
    expect(
      await securityAuditGapDisagreements(
        restored(grown(0), otherInstallation).client,
        facts,
        evidence(),
      ),
    ).toEqual(["retained/checkpoints-restore-gap-x.json belongs to another installation."]);
    const forged = hostFile();
    const damaged = {
      ...forged,
      file: {
        ...forged.file,
        checkpoints: forged.file.checkpoints.map((checkpoint, index) =>
          index === 2 ? { ...checkpoint, at: "2026-11-16T11:00:00.000001Z" } : checkpoint,
        ),
      },
    };
    const reasons = await securityAuditGapDisagreements(
      restored(grown(0)).client,
      { ...facts, anchorAt: "2026-11-16T11:00:00.000001Z" },
      { anchors: [damaged], trustedKeys: [trusted(key)] },
    );
    expect(reasons).toEqual([
      "1 checkpoint(s) in retained/checkpoints-restore-gap-x.json have a signature that fails against a trusted key: forged or damaged evidence.",
    ]);
  });

  it("fails closed without a head, an anchor time, host evidence, or the gap's own file", async () => {
    const { client } = restored(grown(0));
    for (const missing of [
      { databaseHead: null },
      { anchorSeq: null },
      { anchorAt: null },
      { anchorLink: null },
    ]) {
      expect(
        await securityAuditGapDisagreements(client, { ...facts, ...missing }, evidence()),
      ).toHaveLength(1);
    }
    expect(await securityAuditGapDisagreements(client, facts, undefined)).toHaveLength(1);
    // A file ending at the same sequence but made at another time is not the gap's anchor.
    const later = await securityAuditGapDisagreements(
      client,
      { ...facts, anchorAt: "2026-11-17T09:00:00.000000Z" },
      evidence(),
    );
    expect(later).toHaveLength(1);
    expect(later[0]).toContain("No checkpoint file here or given ends at the gap's anchor");
    expect(later[0]).toContain("give that file again with --anchors");
    // A cluster gap names no anchor: nothing here can contradict it.
    expect(
      await securityAuditGapDisagreements(client, { ...facts, evidence: "cluster" }, undefined),
    ).toEqual([]);
  });

  it("finds the gap's anchor among the files given, as on a host rebuilt without its audit directory", async () => {
    const given = { ...hostFile(), label: "kept.json", kind: "checkpoint-file-copy" as const };
    const { client } = restored(grown(0));
    expect(
      await securityAuditGapDisagreements(client, facts, {
        anchors: [given],
        trustedKeys: [trusted(key)],
      }),
    ).toEqual([]);
    const differs = records(6);
    differs[3] = record(4, { actor: { kind: "account", id: "someone-else" } });
    const reasons = await securityAuditGapDisagreements(restored(chain(differs)).client, facts, {
      anchors: [given],
      trustedKeys: [trusted(key)],
    });
    expect(reasons).toEqual([
      "1 checkpoint(s) in kept.json disagree with the database at or before sequence 6, its head when the restore was found: the restored history is not the history the anchor saw.",
    ]);
  });

  it("classifies: matches, with what was compared; no overlap, which verifies no history; disagrees; or unclassifiable", async () => {
    const matched = await classifySecurityAuditGap(restored(grown(6)).client, facts, evidence());
    expect(matched).toMatchObject({
      result: "matches",
      compared: 1,
      comparedThrough: "4",
      databaseHead: 6,
      anchor: { seq: "10", at: lostAt },
    });
    const beyond = anchor(
      [checkpointAt(original, 8, key), checkpointAt(original, 10, key, lostAt)],
      "host-checkpoint-file",
      [],
      "this server's checkpoints.json",
    );
    expect(
      await classifySecurityAuditGap(restored(grown(0)).client, facts, {
        anchors: [beyond],
        trustedKeys: [trusted(key)],
      }),
    ).toMatchObject({ result: "no-overlap", compared: 0, comparedThrough: null });
    const differs = records(6);
    differs[3] = record(4, { actor: { kind: "account", id: "someone-else" } });
    expect(
      await classifySecurityAuditGap(restored(chain(differs)).client, facts, evidence()),
    ).toMatchObject({ result: "disagrees", databaseHead: 6, anchor: { seq: "10" } });
    expect(
      await classifySecurityAuditGap(restored(grown(0)).client, facts, undefined),
    ).toMatchObject({ result: "unclassifiable" });
    // A file ending at the same sequence and time, with another link hash, is not the anchor.
    expect(
      await classifySecurityAuditGap(
        restored(grown(0)).client,
        { ...facts, anchorLink: "0".repeat(16) },
        evidence(),
      ),
    ).toMatchObject({ result: "unclassifiable" });
  });

  it("accepts a file holding nothing at or before the head: every finding it gives lies after it", async () => {
    const beyond = anchor(
      [checkpointAt(original, 8, key), checkpointAt(original, 10, key, lostAt)],
      "host-checkpoint-file",
      [],
      "this server's checkpoints.json",
    );
    const { client, statements } = restored(grown(0));
    expect(
      await securityAuditGapDisagreements(client, facts, {
        anchors: [beyond],
        trustedKeys: [trusted(key)],
      }),
    ).toEqual([]);
    expect(statements.some((text) => text.includes("ekklesia_core_security_audit_link"))).toBe(
      false,
    );
  });
});

describe("Doctor's audit.checkpoints and audit.anchors (ADR 0080 §10)", () => {
  const base = HEALTHY_SECURITY_AUDIT_DIAGNOSIS;
  const checkpoints = (diagnosis: unknown) =>
    securityAuditChecks(diagnosis as never).find((check) => check.id === "audit.checkpoints");
  const anchors = (diagnosis: unknown) =>
    securityAuditChecks(diagnosis as never).find((check) => check.id === "audit.anchors");
  const gap = {
    recordId: "11111111-2222-4333-8444-555555555555",
    occurredAt: "2026-11-16T12:00:00Z",
    evidence: "anchor" as const,
    databaseHead: 6,
    anchorSeq: 10,
    anchorAt: "2026-11-16T11:00:00.000000Z",
    anchorLink: "c".repeat(16),
    acknowledged: null,
    acknowledgements: [],
  };

  it("passes only signed, recent checkpoints whose file agrees with the database", () => {
    expect(checkpoints(base)?.status).toBe("pass");
  });

  it("warns for unsigned checkpoints, no public key, no file, no checkpoint, or a stale worker", () => {
    const newest = base.checkpoints.newest;
    for (const reduced of [
      {
        ...base,
        checkpoints: { ...base.checkpoints, newest: { ...newest, keyId: null, signature: null } },
      },
      { ...base, host: { ...base.host, publicKey: { status: "not-configured" } } },
      { ...base, fileComparison: "not-configured" },
      { ...base, fileComparison: "missing" },
      { ...base, fileComparison: "behind" },
      { ...base, checkpoints: { count: 0, newest: null, newestAgeSeconds: null } },
      { ...base, checkpoints: { ...base.checkpoints, newestAgeSeconds: 30 * 3_600 } },
    ]) {
      expect(checkpoints(reduced)?.status).toBe("warning");
    }
  });

  it("fails for an anchor ahead of the database, an open restore gap, or a failing signature", () => {
    expect(checkpoints({ ...base, fileComparison: "ahead" })?.status).toBe("failure");
    expect(checkpoints({ ...base, fileComparison: "disagrees" })?.status).toBe("failure");
    const open = checkpoints({ ...base, restoreGaps: [gap] });
    expect(open?.status).toBe("failure");
    expect(open?.details.join(" ")).toContain(`--record ${gap.recordId}`);
    expect(open?.details.join(" ")).toContain("That is a lower bound");
    expect(
      checkpoints({
        ...base,
        verification: {
          ...CLEAN_SECURITY_AUDIT_VERIFICATION,
          checkpoints: { ...CLEAN_SECURITY_AUDIT_VERIFICATION.checkpoints, invalid: 1 },
        },
      })?.status,
    ).toBe("failure");
  });

  const ackId = "99999999-2222-4333-8444-555555555555";
  const hostFileAt = (seq: string, acknowledged: readonly string[] = []) => {
    const file = {
      installationId: CLEAN_SECURITY_AUDIT_VERIFICATION.installationId,
      signingKeys: [],
      checkpoints: [
        {
          seq,
          linkHash: "c".repeat(64),
          at: "2026-11-16T11:00:00.000000Z",
          keyId: null,
          signature: null,
        },
      ],
    };
    return {
      ...base.host,
      acknowledged: new Map(acknowledged.map((recordId) => [recordId, ackId])),
      file: { status: "ok", file },
      // The file is on this server: Doctor can classify a gap it is the anchor of.
      anchors: [{ label: "this server's checkpoints.json", kind: "host-checkpoint-file", file }],
    };
  };
  const ackedGap = {
    ...gap,
    acknowledged: { at: "2026-11-16T13:00:00Z", reason: "restored-from-backup" },
    acknowledgements: [{ id: ackId, at: "2026-11-16T13:00:00Z", reason: "restored-from-backup" }],
  };

  it("counts an acknowledgement written only in the database for nothing", () => {
    const check = checkpoints({
      ...base,
      host: hostFileAt("10"),
      restoreGaps: [ackedGap],
      fileComparison: "ahead",
    });
    expect(check?.status).toBe("failure");
    expect(check?.details.join(" ")).toContain("acknowledged in the database only");
  });

  it("fails a new contradiction after an old acknowledgement: each covers its own anchor only", () => {
    const marked = [gap.recordId];
    expect(
      checkpoints({
        ...base,
        host: hostFileAt("10", marked),
        restoreGaps: [ackedGap],
        fileComparison: "ahead",
      })?.status,
    ).toBe("warning");
    // The file now names a later anchor the acknowledgement never covered.
    expect(
      checkpoints({
        ...base,
        host: hostFileAt("14", marked),
        restoreGaps: [ackedGap],
        fileComparison: "disagrees",
      })?.status,
    ).toBe("failure");
    const findingFrom = (anchorLabel: string, newestSeq: string) => ({
      ...base,
      host: hostFileAt("10", marked),
      restoreGaps: [ackedGap],
      verification: {
        ...CLEAN_SECURITY_AUDIT_VERIFICATION,
        counts: { ...CLEAN_SECURITY_AUDIT_VERIFICATION.counts, truncated: 1 },
        findings: [
          {
            kind: "truncated",
            fromSeq: "7",
            throughSeq: newestSeq,
            evidence: "anchor",
            anchor: anchorLabel,
          },
        ],
        anchors: [
          {
            label: anchorLabel,
            newestSeq,
            newestAt: gap.anchorAt,
            newest: { seq: newestSeq, at: gap.anchorAt, linkHash: "c".repeat(64) },
            findings: { rewritten: 0, truncated: 1, starts: ["7"] },
          },
        ],
      },
    });
    expect(checkpoints(findingFrom("retained/checkpoints-restore-gap-x.json", "10"))?.status).toBe(
      "warning",
    );
    expect(checkpoints(findingFrom("kept.json", "12"))?.status).toBe("failure");
  });

  describe("an acknowledgement covers only an expected truncation, by position (ADR 0102 §15)", () => {
    const marked = [gap.recordId];
    const retained = "retained/checkpoints-restore-gap-x.json";
    type Finding = { kind: string; fromSeq: string; throughSeq?: string };
    const withFindings = (
      findings: readonly Finding[],
      options: {
        label?: string;
        newestAt?: string | null;
        counts?: { rewritten: number; truncated: number };
        /** The anchor's own count of its findings, when it found more than the report lists. */
        anchorFindings?: { rewritten: number; truncated: number; starts: readonly string[] };
        restore?: Readonly<Record<string, unknown>>;
        fileComparison?: string;
      } = {},
    ) => {
      const label = options.label ?? retained;
      const listed = (kind: string) => findings.filter((finding) => finding.kind === kind).length;
      return {
        ...base,
        host: hostFileAt("10", marked),
        restoreGaps: [{ ...ackedGap, ...options.restore }],
        ...(options.fileComparison === undefined ? {} : { fileComparison: options.fileComparison }),
        verification: {
          ...CLEAN_SECURITY_AUDIT_VERIFICATION,
          counts: {
            ...CLEAN_SECURITY_AUDIT_VERIFICATION.counts,
            ...(options.counts ??
              (options.anchorFindings === undefined
                ? { rewritten: listed("rewritten"), truncated: listed("truncated") }
                : {
                    rewritten: options.anchorFindings.rewritten,
                    truncated: options.anchorFindings.truncated,
                  })),
          },
          findings: findings.map((finding) => ({
            throughSeq: finding.fromSeq,
            ...finding,
            evidence: "anchor",
            anchor: label,
          })),
          anchors: [
            {
              label,
              kind: label.startsWith("retained/")
                ? "host-retained-checkpoint-file"
                : "host-checkpoint-file",
              newestSeq: "10",
              newestAt: options.newestAt === undefined ? gap.anchorAt : options.newestAt,
              newest:
                options.newestAt === null
                  ? null
                  : {
                      seq: "10",
                      at: options.newestAt === undefined ? gap.anchorAt : options.newestAt,
                      linkHash: "c".repeat(64),
                    },
              findings: options.anchorFindings ?? {
                rewritten: listed("rewritten"),
                truncated: listed("truncated"),
                starts: findings
                  .map((finding) => BigInt(finding.fromSeq))
                  .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
                  .map(String),
              },
            },
          ],
        },
      };
    };

    it("warns for findings after the database's head when the restore was found, whatever their kind", () => {
      // The lost range first reads as truncated, then as rewritten once new links reuse its sequence
      // numbers: both lie after head 6, so both are the expected truncation.
      for (const findings of [
        [{ kind: "truncated", fromSeq: "7", throughSeq: "10" }],
        [{ kind: "rewritten", fromSeq: "8" }],
        [
          { kind: "rewritten", fromSeq: "8" },
          { kind: "truncated", fromSeq: "9", throughSeq: "10" },
        ],
      ]) {
        const check = checkpoints(withFindings(findings));
        expect(check?.status).toBe("warning");
        expect(check?.details.join(" ")).toContain("the expected truncation");
        expect(check?.details.join(" ")).not.toContain("unresolved");
      }
    });

    it("fails a finding at or before that head: acknowledged, but unresolved", () => {
      for (const fromSeq of ["5", "6", "1"]) {
        const check = checkpoints(withFindings([{ kind: "rewritten", fromSeq }]));
        expect(check?.status).toBe("failure");
        expect(check?.details.join(" ")).toContain("acknowledged but unresolved");
      }
      // Truncated below the recorded head: links the restored database had are gone again.
      expect(
        checkpoints(withFindings([{ kind: "truncated", fromSeq: "5", throughSeq: "10" }]))?.status,
      ).toBe("failure");
      // One disagreement fails, beside findings that are the expected truncation.
      expect(
        checkpoints(
          withFindings([
            { kind: "rewritten", fromSeq: "4" },
            { kind: "rewritten", fromSeq: "8" },
          ]),
        )?.status,
      ).toBe("failure");
    });

    it("fails when the restore record names no head", () => {
      const check = checkpoints(
        withFindings([{ kind: "truncated", fromSeq: "7" }], { restore: { databaseHead: null } }),
      );
      expect(check?.status).toBe("failure");
      expect(check?.details.join(" ")).toContain("acknowledged but unresolved");
    });

    it("covers a file only when its newest checkpoint is the record's, by sequence and time", () => {
      // The live file, before the worker retains it: the acknowledged anchor itself.
      expect(
        checkpoints(
          withFindings([{ kind: "truncated", fromSeq: "7", throughSeq: "10" }], {
            label: "this server's checkpoints.json",
          }),
        )?.status,
      ).toBe("warning");
      // A later file that ends at the same sequence, as links written after a restore reuse it: not
      // the acknowledged anchor, so a rewrite after the head is no expected truncation.
      for (const label of ["this server's checkpoints.json", retained]) {
        const check = checkpoints(
          withFindings([{ kind: "rewritten", fromSeq: "8" }], {
            label,
            newestAt: "2026-11-17T09:00:00.000000Z",
          }),
        );
        expect(check?.status).toBe("failure");
        expect(check?.details.join(" ")).toContain("no acknowledgement covers");
      }
      expect(
        checkpoints(withFindings([{ kind: "rewritten", fromSeq: "8" }], { newestAt: null }))
          ?.status,
      ).toBe("failure");
    });

    it("classifies every finding an anchor showed, listed or not (#59)", () => {
      // A restore from a backup a day old loses more checkpoints than the report lists: 150 found,
      // 1 listed. All after head 6, so all of them are the expected truncation.
      const pastHead = (count: number) =>
        Array.from({ length: count }, (_, index) => String(7 + index));
      const many = checkpoints(
        withFindings([{ kind: "truncated", fromSeq: "7", throughSeq: "10" }], {
          anchorFindings: { rewritten: 120, truncated: 30, starts: pastHead(150) },
        }),
      );
      expect(many?.status).toBe("warning");
      expect(many?.details.join(" ")).toContain("150 findings from anchors remain");
      // One unlisted finding at or before the head leaves the gap unresolved, though every listed
      // finding is after it; the rest are still counted as the expected truncation.
      const hidden = checkpoints(
        withFindings([{ kind: "truncated", fromSeq: "7", throughSeq: "10" }], {
          anchorFindings: { rewritten: 121, truncated: 30, starts: ["6", ...pastHead(150)] },
        }),
      );
      expect(hidden?.status).toBe("failure");
      expect(hidden?.details.join(" ")).toContain("acknowledged but unresolved");
      expect(hidden?.details.join(" ")).toContain("1 finding from anchors disagree");
      expect(hidden?.details.join(" ")).toContain("150 findings from anchors remain");
    });

    it("fails findings the anchors do not account for: the store's own checkpoints, which nothing covers", () => {
      const check = checkpoints(
        withFindings([{ kind: "truncated", fromSeq: "7" }], {
          counts: { rewritten: 0, truncated: 3 },
        }),
      );
      expect(check?.status).toBe("failure");
      expect(check?.details.join(" ")).toContain("2 findings from checkpoints or anchors");
    });

    describe("what Doctor cannot classify itself: only a checked acknowledgement, recorded on the host", () => {
      const legacyAt = "2026-11-16T13:00:00Z";
      const checkedId = "77777777-2222-4333-8444-555555555555";
      const acknowledgedAs = (reason: string, extra: readonly string[] = []) => ({
        ...ackedGap,
        acknowledged: { at: legacyAt, reason },
        acknowledgements: [
          { id: ackId, at: legacyAt, reason },
          ...extra.map((id) => ({
            id,
            at: "2026-12-01T13:00:00Z",
            reason: "restored-from-backup",
          })),
        ],
      });
      const read = (records: readonly unknown[], extra: Record<string, unknown> = {}) => ({
        byRecord: new Map([[gap.recordId, records]]),
        unreadable: new Map(),
        ...extra,
      });
      const classification = (overrides: Record<string, unknown> = {}) => ({
        recordId: gap.recordId,
        acknowledgementId: checkedId,
        reason: "restored-from-backup",
        result: "matches",
        anchor: { seq: "10", at: gap.anchorAt, linkHash: "c".repeat(64) },
        databaseHead: 6,
        compared: 2,
        comparedThrough: "4",
        at: "2026-12-01T13:00:00.000Z",
        ...overrides,
      });
      // The anchor is a kept file, not on this server (a host rebuilt without its audit directory).
      const elsewhere = (records: readonly unknown[] = []) => ({
        ...hostFileAt("3", marked),
        anchors: [],
        classifications: read(records),
      });
      const verdict = (restore: unknown, host: unknown, extra: Record<string, unknown> = {}) =>
        checkpoints({ ...base, fileComparison: "missing", host, restoreGaps: [restore], ...extra });

      it("fails an older acknowledgement whose anchor is unavailable, restored-from-backup or not", () => {
        for (const reason of ["restored-from-backup", "investigated", "other"]) {
          const check = verdict(acknowledgedAs(reason), elsewhere());
          expect(check?.status).toBe("failure");
          expect(check?.details.join(" ")).toContain(`acknowledged (${reason}) but unresolved`);
          expect(check?.details.join(" ")).toContain("on no checkpoint file on this server");
          expect(check?.details.join(" ")).toContain("no acknowledgement of it was checked");
        }
      });

      it("warns for a newly checked acknowledgement of an external anchor, and says what was checked", () => {
        const matched = verdict(
          acknowledgedAs("restored-from-backup", [checkedId]),
          elsewhere([classification()]),
        );
        expect(matched?.status).toBe("warning");
        expect(matched?.details.join(" ")).toContain(
          "checked when acknowledged: its anchor matched the database at 2 checkpoints through sequence 4",
        );
        // Reclassified: the older acknowledgement keeps the marker; the checked one is its own.
        expect(
          verdict(acknowledgedAs("investigated", [checkedId]), elsewhere([classification()]))
            ?.status,
        ).toBe("warning");
        // No overlap: no disagreement observed, and said not to verify matching history.
        const noOverlap = verdict(
          acknowledgedAs("restored-from-backup", [checkedId]),
          elsewhere([classification({ result: "no-overlap", compared: 0, comparedThrough: null })]),
        );
        expect(noOverlap?.status).toBe("warning");
        expect(noOverlap?.details.join(" ")).toContain("no matching history was verified");
        expect(noOverlap?.details.join(" ")).not.toContain("matched the database");
      });

      it("counts a classification only bound to one of the gap's acknowledgements and to its anchor", () => {
        for (const unbound of [
          classification(), // names an acknowledgement the gap does not have
          classification({
            acknowledgementId: ackId,
            anchor: { seq: "10", at: "2026-11-17T09:00:00.000000Z", linkHash: "c".repeat(64) },
          }),
          classification({
            acknowledgementId: ackId,
            anchor: { seq: "10", at: gap.anchorAt, linkHash: "d".repeat(64) },
          }),
          classification({
            acknowledgementId: ackId,
            anchor: { seq: "9", at: gap.anchorAt, linkHash: "c".repeat(64) },
          }),
          classification({ acknowledgementId: ackId, databaseHead: 5 }),
        ]) {
          expect(
            verdict(acknowledgedAs("restored-from-backup"), elsewhere([unbound]))?.status,
          ).toBe("failure");
        }
        // The record must name the anchor's link hash at all.
        expect(
          verdict(
            { ...acknowledgedAs("restored-from-backup"), anchorLink: null },
            elsewhere([classification({ acknowledgementId: ackId })]),
          )?.status,
        ).toBe("failure");
      });

      it("fails a checked disagreement, whatever else is known", () => {
        const disagreed = classification({
          acknowledgementId: ackId,
          result: "disagrees",
          compared: 0,
          comparedThrough: null,
        });
        expect(verdict(acknowledgedAs("investigated"), elsewhere([disagreed]))?.status).toBe(
          "failure",
        );
        // On this server, with findings that are all the expected truncation: still a failure.
        const seen = checkpoints({
          ...withFindings([{ kind: "truncated", fromSeq: "7", throughSeq: "10" }]),
          host: {
            ...hostFileAt("10", marked),
            classifications: read([disagreed]),
          },
        });
        expect(seen?.status).toBe("failure");
        expect(seen?.details.join(" ")).toContain("its anchor disagreed with the database");
        // And a checked match never hides one recorded beside it.
        expect(
          verdict(
            acknowledgedAs("restored-from-backup", [checkedId]),
            elsewhere([classification(), { ...disagreed }]),
          )?.status,
        ).toBe("failure");
      });

      it("never lets unavailable or skipped verification downgrade an unchecked acknowledgement", () => {
        for (const verification of [null, "too-large"]) {
          // The anchor is on this server, but the chain was not verified here.
          const unchecked = checkpoints({
            ...base,
            host: hostFileAt("10", marked),
            restoreGaps: [ackedGap],
            fileComparison: "ahead",
            verification,
          });
          expect(unchecked?.status).toBe("failure");
          expect(unchecked?.details.join(" ")).toContain("the chain was not verified here");
          // Checked when acknowledged: a warning, saying Doctor could not classify it again.
          const checked = checkpoints({
            ...base,
            host: {
              ...hostFileAt("10", marked),
              classifications: read([classification({ acknowledgementId: ackId })]),
            },
            restoreGaps: [ackedGap],
            fileComparison: "ahead",
            verification,
          });
          expect(checked?.status).toBe("warning");
          expect(checked?.details.join(" ")).toContain("Doctor cannot classify it again here");
        }
      });

      it("reads a recorded disagreement whatever acknowledgement it names: no limit hides it", () => {
        // A match bound to an acknowledgement Doctor lists, and a disagreement recorded later for
        // one beyond the ten it reads: the disagreement still fails the gap.
        const beyond = "55555555-2222-4333-8444-555555555555";
        const later = classification({
          acknowledgementId: beyond,
          result: "disagrees",
          compared: 0,
          comparedThrough: null,
        });
        const check = verdict(
          acknowledgedAs("restored-from-backup", [checkedId]),
          elsewhere([classification(), later]),
        );
        expect(check?.status).toBe("failure");
        expect(check?.details.join(" ")).toContain("its anchor disagreed with the database");
        // A match for an acknowledgement Doctor does not list downgrades nothing.
        expect(
          verdict(
            acknowledgedAs("restored-from-backup"),
            elsewhere([classification({ acknowledgementId: beyond })]),
          )?.status,
        ).toBe("failure");
      });

      it("fails a gap with a classification it cannot read, beside a match", () => {
        const check = verdict(acknowledgedAs("restored-from-backup", [checkedId]), {
          ...elsewhere(),
          classifications: read([classification()], {
            unreadable: new Map([[gap.recordId, 1]]),
          }),
        });
        expect(check?.status).toBe("failure");
        expect(check?.details.join(" ")).toContain(
          "cannot be read, and it might record a disagreement",
        );
      });

      it("counts nothing as checked when the acknowledgement records cannot be read at all", () => {
        const check = verdict(acknowledgedAs("restored-from-backup", [checkedId]), {
          ...elsewhere(),
          classifications: read([classification()], { unavailable: true }),
        });
        expect(check?.status).toBe("failure");
        expect(check?.details.join(" ")).toContain(
          "acknowledgement records cannot be read, so a recorded disagreement could go unread",
        );
        // The bound match beside it downgrades nothing.
        expect(check?.details.join(" ")).toContain("no acknowledgement of it was checked");
        expect(check?.details.join(" ")).not.toContain("checked when acknowledged");
      });

      it("fails when the audit holds more restore records than it read: one recorded while it read", () => {
        const check = verdict(
          acknowledgedAs("restored-from-backup", [checkedId]),
          elsewhere([classification()]),
          { restoreRecordCount: 51 },
        );
        expect(check?.status).toBe("failure");
        expect(check?.details.join(" ")).toContain(
          "The audit holds 51 restore records, and Doctor read 1",
        );
      });

      it("still fails a signature that fails against a trusted key, checked or not", () => {
        const check = checkpoints({
          ...withFindings([{ kind: "truncated", fromSeq: "7", throughSeq: "10" }]),
          host: {
            ...hostFileAt("10", marked),
            classifications: read([classification({ acknowledgementId: ackId })]),
          },
          verification: {
            ...withFindings([{ kind: "truncated", fromSeq: "7", throughSeq: "10" }]).verification,
            checkpoints: { ...CLEAN_SECURITY_AUDIT_VERIFICATION.checkpoints, invalid: 1 },
          },
        });
        expect(check?.status).toBe("failure");
        expect(check?.details.join(" ")).toContain("signature that fails against a trusted key");
      });
    });

    it("classifies the file comparison by its newest checkpoint when no finding is listed for it", () => {
      for (const fileComparison of ["ahead", "disagrees"]) {
        expect(
          checkpoints({
            ...base,
            host: hostFileAt("10", marked),
            restoreGaps: [ackedGap],
            fileComparison,
          })?.status,
        ).toBe("warning");
        // The worker records a gap for a newest link that differs, even one the database reaches.
        const rewrittenAnchor = checkpoints({
          ...base,
          host: hostFileAt("10", marked),
          restoreGaps: [{ ...ackedGap, databaseHead: 12 }],
          fileComparison,
        });
        expect(rewrittenAnchor?.status).toBe("failure");
        expect(rewrittenAnchor?.details.join(" ")).toContain("acknowledged but unresolved");
      }
      // A verification that lists nothing for the file leaves the comparison to decide.
      expect(
        checkpoints({
          ...withFindings([]),
          restoreGaps: [{ ...ackedGap, databaseHead: 12 }],
          fileComparison: "disagrees",
        })?.status,
      ).toBe("failure");
      // One that does decides, and the comparison adds no second line.
      const decided = checkpoints(
        withFindings([{ kind: "rewritten", fromSeq: "8" }], {
          label: "this server's checkpoints.json",
          fileComparison: "disagrees",
        }),
      );
      expect(decided?.status).toBe("warning");
      expect(decided?.details.join(" ")).not.toContain("checkpoint file disagrees");
    });
  });

  it("warns, and never passes, once a gap is acknowledged: the missing range stays reported", () => {
    const acknowledged = {
      ...base,
      host: hostFileAt("10", [gap.recordId]),
      restoreGaps: [ackedGap],
      fileComparison: "ahead",
    };
    const check = checkpoints(acknowledged);
    expect(check?.status).toBe("warning");
    expect(check?.details.join(" ")).toContain("remain missing");
  });

  it("never passes audit.anchors in this release, and never needs email", () => {
    const verified = {
      ...base,
      verification: {
        ...CLEAN_SECURITY_AUDIT_VERIFICATION,
        assurance: {
          state: "verified",
          verifiedThrough: {
            seq: "3",
            anchor: "this server's checkpoints.json",
            kind: "host-checkpoint-file",
            anchorAt: "2026-11-16T10:00:00.000000Z",
            independence: securityAuditAnchorIndependence("host-checkpoint-file"),
          },
          stretches: [],
        },
      },
    };
    for (const diagnosis of [base, verified, { ...base, fileComparison: "not-configured" }]) {
      expect(anchors(diagnosis)?.status).toBe("warning");
    }
    const text = anchors(verified)?.details.join(" ") ?? "";
    expect(text).toContain("never independent of this server");
    expect(text).toContain("No email is needed");
  });
});

describe("a restored database, checked against the anchors kept off the server (ADR 0102 §15, slice S7)", () => {
  const key = newKey();
  const original = chain(records(10));
  const sound = { integrityOk: true, legacyNotImported: 0, unusableEvidence: 0 };
  // The anchors repository: copies of the checkpoint file as it was at 4, at 8, and at 10.
  const copies = (links: readonly Link[] = original, through = 10, signer: Key | null = key) =>
    [4, 8, 10]
      .filter((seq) => seq <= through)
      .map((_, index, all) =>
        anchor(
          all.slice(0, index + 1).map((at) => checkpointAt(links, at, signer)),
          "checkpoint-file-copy",
          [],
          `anchors/${index + 1}.json`,
        ),
      );
  const check = (
    links: readonly Link[],
    anchors: ReturnType<typeof copies>,
    state = sound,
    options: { checkpoints?: Parameters<typeof checkpointAt>[] } = {},
  ) =>
    classifySecurityAuditRestore(
      verify(links, {
        anchors,
        trustedKeys: [trusted(key)],
        checkpoints: (options.checkpoints ?? []).map((args) => checkpointAt(...args)),
      }),
      state,
    );
  const lastLine = (result: ReturnType<typeof check>) =>
    formatSecurityAuditRestoreCheck(result).at(-1);

  it("verifies a restore the anchors reach no further than: a quiesced restore point", () => {
    const result = check(original, copies());
    expect(result).toMatchObject({
      result: "verified",
      head: "10",
      verifiedThrough: "10",
      reasons: [],
    });
    expect(lastLine(result)).toBe("Restore check: verified");
  });

  it("calls links an anchor saw after the restored head an expected truncation, naming the range", () => {
    const result = check(chain(records(6)), copies());
    expect(result).toMatchObject({
      result: "expected-truncation",
      head: "6",
      verifiedThrough: "4",
      truncatedThrough: "10",
      anchors: 3,
    });
    const text = formatSecurityAuditRestoreCheck(result).join("\n");
    expect(text).toContain("links 7 to 10");
    expect(lastLine(result)).toBe("Restore check: expected-truncation");
  });

  it("reports links after the newest anchor as an unanchored tail, never as verified", () => {
    const result = check(original, copies(original, 8));
    expect(result).toMatchObject({ result: "unanchored-tail", head: "10", verifiedThrough: "8" });
    expect(lastLine(result)).toBe("Restore check: unanchored-tail");
  });

  it("treats an empty restored chain as having lost everything an anchor holds", () => {
    const result = check([], copies());
    expect(result).toMatchObject({
      result: "expected-truncation",
      head: null,
      truncatedThrough: "10",
    });
  });

  it("stops where an anchor disagrees at or before the head, even when it also reaches beyond it", () => {
    const differs = records(10);
    differs[3] = record(4, { actor: { kind: "account", id: "someone-else" } });
    const rewritten = check(chain(differs), copies());
    expect(rewritten.result).toBe("stop");
    expect(rewritten.reasons.join(" ")).toContain("at or before sequence 10");
    // Restored to 6 with link 4 changed: every anchor is *ahead*, and still the history differs.
    const behind = check(chain(differs.slice(0, 6)), copies());
    expect(behind.result).toBe("stop");
    expect(behind.reasons.join(" ")).toContain("at or before sequence 6, its head");
    expect(behind.truncatedThrough).toBeNull();
    expect(lastLine(behind)).toBe("Restore check: stop");
  });

  it("stops on a signature that fails, a key nobody trusts, no signature, or another installation", () => {
    const forged = copies();
    const last = forged[2] as (typeof forged)[number];
    const checkpoints = [...last.file.checkpoints];
    const newest = checkpoints[2] as (typeof checkpoints)[number];
    const signature = Buffer.from(newest.signature ?? "", "base64");
    signature[0] = (signature[0] ?? 0) ^ 1;
    checkpoints[2] = { ...newest, signature: signature.toString("base64") };
    forged[2] = { ...last, file: { ...last.file, checkpoints } };
    expect(check(original, forged).reasons.join(" ")).toContain("fails against a trusted key");
    expect(check(original, copies(original, 10, newKey())).reasons.join(" ")).toContain(
      "signed by no trusted key",
    );
    expect(check(original, copies(original, 10, null)).reasons.join(" ")).toContain(
      "signed by no trusted key",
    );
    const elsewhere = copies().map((copy) => ({
      ...copy,
      file: { ...copy.file, installationId: "00000000-0000-4000-8000-000000000000" },
    }));
    const other = check(original, elsewhere);
    expect(other.result).toBe("stop");
    expect(other.reasons.join(" ")).toContain("belongs to another installation");
  });

  it("stops without an anchor that holds a checkpoint, or with one given that could not be used", () => {
    expect(check(original, []).reasons).toEqual([
      "No anchor was given: a restore is checked against the anchors kept off the server.",
    ]);
    const empty = [anchor([], "checkpoint-file-copy", [], "anchors/empty.json")];
    expect(check(original, empty).reasons.join(" ")).toContain(
      "No anchor given holds a checkpoint",
    );
    expect(check(original, copies(), { ...sound, unusableEvidence: 1 }).result).toBe("stop");
  });

  it("stops on a changed protection, a legacy record outside the audit, or a chain that does not recompute", () => {
    expect(check(original, copies(), { ...sound, integrityOk: false }).result).toBe("stop");
    expect(check(original, copies(), { ...sound, legacyNotImported: 2 }).result).toBe("stop");
    const altered = chain(records(10)).map((link, index) =>
      index === 2 ? { ...link, record: record(3, { outcome: "denied" }) } : link,
    );
    const result = check(altered, copies());
    expect(result.result).toBe("stop");
    expect(result.reasons.join(" ")).toContain("The restored chain itself shows");
  });

  it("stops when the restored database's own checkpoints name a link its chain lacks", () => {
    const result = check(chain(records(6)), copies(original, 4), sound, {
      checkpoints: [[original, 10, key]],
    });
    expect(result.result).toBe("stop");
    expect(result.reasons.join(" ")).toContain("own checkpoints disagree with its chain");
  });
});

describe("a later restore check, over history an earlier acknowledged restore abandoned (ADR 0122)", () => {
  const key = newKey();
  // The old host: a backup at head 6, then links 7 to 11 and checkpoints at 8 and 10 the restore lost.
  const old = chain(records(11));
  // The new host, restored at head 6: its own links 7 to 14 reuse those numbers. The restore's own
  // records (detected at 7, acknowledged at 8) are among them.
  const taken = chain([
    ...records(6),
    ...Array.from({ length: 8 }, (_, index) =>
      record(index + 7, { action: "grant.revoke", actor: { kind: "account", id: "new-host" } }),
    ),
  ]);
  const signed = (links: readonly Link[], seq: number) => checkpointAt(links, seq, key);
  // The anchors repository: the old host's copies at 4, 8 and 10, then the new host's own.
  const oldCopies = [
    anchor([signed(old, 4)], "checkpoint-file-copy", [], "anchors/1.json"),
    anchor([signed(old, 4), signed(old, 8)], "checkpoint-file-copy", [], "anchors/2.json"),
    anchor(
      [signed(old, 4), signed(old, 8), signed(old, 10)],
      "checkpoint-file-copy",
      [],
      "anchors/3.json",
    ),
  ];
  const newCopy = anchor(
    [signed(taken, 4), signed(taken, 12), signed(taken, 14)],
    "checkpoint-file-copy",
    [],
    "anchors/4.json",
  );
  // The takeover's gap: head 6, its anchor the old host's newest checkpoint, detected at 7 and
  // acknowledged at 8.
  const gap: SecurityAuditRecordedRestore = {
    detectedSeq: 7,
    databaseHead: 6,
    anchorSeq: 10,
    anchorAt: signed(old, 10).at,
    anchorLink: signed(old, 10).linkHash.slice(0, 16),
    acknowledgedSeq: 8,
  };
  const sound = { integrityOk: true, legacyNotImported: 0, unusableEvidence: 0 };
  const check = (
    anchors: readonly SecurityAuditAnchor[],
    gaps: readonly SecurityAuditRecordedRestore[] = [gap],
    links: readonly Link[] = taken,
  ) => {
    const report = verify(links, { anchors, trustedKeys: [trusted(key)] });
    return classifySecurityAuditRestore(report, {
      ...sound,
      abandonedBranches: securityAuditAbandonedBranches(anchors, report, gaps, {
        publicKeys: [trusted(key)],
      }),
    });
  };
  const disagreement = (result: ReturnType<typeof check>) =>
    result.reasons.filter((reason) => reason.includes("disagree with the restored database"));

  it("compares the old host's copies of the lost history only through the earlier restore's head", () => {
    const result = check([...oldCopies, newCopy]);
    expect(result).toMatchObject({
      result: "verified",
      head: "14",
      verifiedThrough: "14",
      reasons: [],
      abandoned: [
        { label: "anchors/2.json", through: "6" },
        { label: "anchors/3.json", through: "6" },
      ],
    });
    const text = formatSecurityAuditRestoreCheck(result).join("\n");
    expect(text).toContain(
      "anchors/3.json holds history an earlier restore lost and acknowledged: it is compared through sequence 6, that restore's head (ADR 0122).",
    );
    expect(text.split("\n").at(-1)).toBe("Restore check: verified");
    // Without the acknowledged gap, the same evidence stops, as it always did.
    const without = check([...oldCopies, newCopy], []);
    expect(without.result).toBe("stop");
    expect(disagreement(without)).toHaveLength(2);
    expect(without.abandoned).toEqual([]);
  });

  it("exempts a lost history that still reaches past the later check's head", () => {
    // The new host is backed up at head 9, before its history passes the old host's checkpoint at 10.
    const early = chain(taken.slice(0, 9).map((link) => link.record as Record<string, unknown>));
    const copy = anchor(
      [signed(early, 4), signed(early, 8)],
      "checkpoint-file-copy",
      [],
      "anchors/4.json",
    );
    const result = check([...oldCopies, copy], [gap], early);
    expect(result).toMatchObject({
      result: "unanchored-tail",
      head: "9",
      verifiedThrough: "8",
      truncatedThrough: null,
      abandoned: [
        { label: "anchors/2.json", through: "6" },
        { label: "anchors/3.json", through: "6" },
      ],
    });
    expect(check([...oldCopies, copy], [], early).result).toBe("stop");
  });

  it("exempts each copy a restore recorded, one record per copy ahead of it, all at its head", () => {
    // The takeover's check recorded a gap for each copy ahead of head 6: the one ending at 8 (detected
    // at 7) and the one ending at 10 (detected at 8), each acknowledged in turn.
    const atEight: SecurityAuditRecordedRestore = {
      detectedSeq: 7,
      databaseHead: 6,
      anchorSeq: 8,
      anchorAt: signed(old, 8).at,
      anchorLink: signed(old, 8).linkHash.slice(0, 16),
      acknowledgedSeq: 9,
    };
    const atTen: SecurityAuditRecordedRestore = { ...gap, detectedSeq: 8, acknowledgedSeq: 10 };
    const result = check([...oldCopies, newCopy], [atEight, atTen]);
    expect(result).toMatchObject({
      result: "verified",
      abandoned: [
        { label: "anchors/2.json", through: "6" },
        { label: "anchors/3.json", through: "6" },
      ],
    });
    // Either record alone exempts the copies its own anchor holds.
    expect(check([...oldCopies, newCopy], [atEight]).abandoned).toEqual([
      { label: "anchors/2.json", through: "6" },
    ]);
  });

  it("exempts nothing when the gap's own anchor is not among the copies read", () => {
    const result = check(
      [oldCopies[0], oldCopies[1], newCopy].filter((copy) => copy !== undefined),
    );
    expect(result.result).toBe("stop");
    expect(disagreement(result)).toEqual([
      expect.stringContaining("anchors/2.json disagree with the restored database"),
    ]);
  });

  it("never exempts a copy that reuses the anchor's sequence with another link, or goes past it", () => {
    const forged = anchor(
      [signed(old, 4), checkpointAt(taken, 10, key, signed(old, 10).at)],
      "checkpoint-file-copy",
      [],
      "anchors/forged.json",
    );
    // Same sequence and time, another link: not the gap's branch. It agrees with the new host, so
    // what stops is that it is not what the acknowledged anchor holds only if it disagrees: here it
    // is the new host's own link, so it is compared whole and agrees.
    expect(check([...oldCopies, newCopy, forged]).result).toBe("verified");
    const forgedOld = anchor(
      [signed(old, 4), checkpointAt(old, 9, key, signed(old, 10).at)],
      "checkpoint-file-copy",
      [],
      "anchors/other-branch.json",
    );
    const other = check([...oldCopies, newCopy, forgedOld]);
    expect(other.result).toBe("stop");
    expect(disagreement(other)).toEqual([
      expect.stringContaining("anchors/other-branch.json disagree"),
    ]);
    const past = anchor(
      [signed(old, 4), signed(old, 8), signed(old, 10), signed(old, 11)],
      "checkpoint-file-copy",
      [],
      "anchors/past.json",
    );
    const beyond = check([...oldCopies, newCopy, past]);
    expect(beyond.result).toBe("stop");
    expect(disagreement(beyond)).toEqual([expect.stringContaining("anchors/past.json disagree")]);
  });

  it("never exempts a copy that mixes the abandoned history with another", () => {
    const mixed = anchor(
      [signed(old, 4), signed(old, 8), signed(taken, 12)],
      "checkpoint-file-copy",
      [],
      "anchors/mixed.json",
    );
    const result = check([...oldCopies, newCopy, mixed]);
    expect(result.result).toBe("stop");
    expect(disagreement(result)).toEqual([expect.stringContaining("anchors/mixed.json disagree")]);
  });

  it("still stops where a copy in the abandoned branch disagrees at or before the earlier head", () => {
    const early = anchor(
      [checkpointAt(old, 5, key, signed(old, 4).at), signed(old, 8), signed(old, 10)].map(
        (checkpoint, index) =>
          index === 0 ? { ...signed(taken, 5), linkHash: "00".repeat(32) } : checkpoint,
      ),
      "checkpoint-file-copy",
      [],
      "anchors/early.json",
    );
    const result = check([...oldCopies, newCopy, early]);
    expect(result.result).toBe("stop");
    expect(result.reasons.join(" ")).toContain("anchors/early.json");
  });

  it("exempts nothing that no copy outside the branch attests: the gap's records past every anchor", () => {
    const unattested = check([...oldCopies, newCopy], [{ ...gap, acknowledgedSeq: 15 }]);
    expect(unattested.result).toBe("stop");
    expect(disagreement(unattested)).toHaveLength(2);
    // The old host's copies alone attest nothing past head 6.
    const alone = check(oldCopies);
    expect(alone.result).toBe("stop");
  });

  it("exempts nothing for a copy whose signatures do not hold under a trusted key", () => {
    const unsigned = anchor(
      [signed(old, 4), checkpointAt(old, 8, null), checkpointAt(old, 10, null)],
      "checkpoint-file-copy",
      [],
      "anchors/unsigned.json",
    );
    const result = check([...oldCopies, newCopy, unsigned]);
    expect(result.result).toBe("stop");
    expect(result.reasons.join(" ")).toContain("anchors/unsigned.json");
    expect(result.abandoned.map((entry) => entry.label)).not.toContain("anchors/unsigned.json");
  });

  it("trusts the keys the verification trusted, a copy's own signing keys among them", () => {
    const own = (copy: SecurityAuditAnchor) => ({
      ...copy,
      file: { ...copy.file, signingKeys: [{ keyId: key.keyId, publicKey: key.publicKey }] },
    });
    const anchors = [...oldCopies, newCopy].map(own);
    const report = verify(taken, { anchors });
    expect(report.trustedKeys.map((entry) => entry.keyId)).toEqual([key.keyId]);
    const branches = securityAuditAbandonedBranches(anchors, report, [gap]);
    expect([...branches]).toEqual([
      [1, 6n],
      [2, 6n],
    ]);
    // A key the verification did not trust is not trusted here, whatever bytes are offered: the new
    // host's own key attests the gap, the old host's is offered but was never trusted.
    const fresh = newKey();
    const renewed = anchor(
      [
        checkpointAt(taken, 4, fresh),
        checkpointAt(taken, 12, fresh),
        checkpointAt(taken, 14, fresh),
      ],
      "checkpoint-file-copy",
      [],
      "anchors/4.json",
    );
    const untrusted = verify(taken, {
      anchors: [...oldCopies, renewed],
      trustedKeys: [trusted(fresh)],
    });
    expect(
      securityAuditAbandonedBranches([...oldCopies, renewed], untrusted, [gap], {
        publicKeys: [trusted(key), trusted(fresh)],
      }).size,
    ).toBe(0);
    expect(
      securityAuditAbandonedBranches(
        [...oldCopies, renewed],
        verify(taken, {
          anchors: [...oldCopies, renewed],
          trustedKeys: [trusted(fresh), trusted(key)],
        }),
        [gap],
        { publicKeys: [trusted(key), trusted(fresh)] },
      ).size,
    ).toBe(2);
  });

  it("exempts nothing for a restore recorded after another whose head is past its own", () => {
    // The takeover found its gap at head 6 and was acknowledged only as investigated. A record
    // appended later claims a restore at head 5, named at the old host's copy ending at 8: no restore
    // could have recorded it, since one at head 5 would have lost the record at 7.
    const investigated = { ...gap, acknowledgedSeq: null };
    const claimed: SecurityAuditRecordedRestore = {
      detectedSeq: 13,
      databaseHead: 5,
      anchorSeq: 8,
      anchorAt: signed(old, 8).at,
      anchorLink: signed(old, 8).linkHash.slice(0, 16),
      acknowledgedSeq: 14,
    };
    const report = verify(taken, { anchors: [...oldCopies, newCopy], trustedKeys: [trusted(key)] });
    const branches = (restores: readonly SecurityAuditRecordedRestore[]) =>
      securityAuditAbandonedBranches([...oldCopies, newCopy], report, restores, {
        publicKeys: [trusted(key)],
      });
    expect([...branches([claimed])]).toEqual([[1, 5n]]);
    expect(branches([investigated, claimed]).size).toBe(0);
    // An unacknowledged restore exempts nothing of its own.
    expect(branches([investigated]).size).toBe(0);
  });

  it("exempts nothing for a gap whose head is not before its own records", () => {
    const report = verify(taken, { anchors: [...oldCopies, newCopy], trustedKeys: [trusted(key)] });
    const branches = (claimed: SecurityAuditRecordedRestore) =>
      securityAuditAbandonedBranches([...oldCopies, newCopy], report, [claimed], {
        publicKeys: [trusted(key)],
      });
    expect(branches({ ...gap, databaseHead: 7, detectedSeq: 8 }).size).toBe(2);
    expect(branches({ ...gap, databaseHead: 7 }).size).toBe(0);
    expect(branches({ ...gap, databaseHead: 8 }).size).toBe(0);
  });

  it("exempts nothing when the copies that end at the gap's anchor differ after its head", () => {
    // A copy ending at the old host's anchor, with the new host's checkpoint at 9 before it: it
    // would make the new host's own copies look like lost history.
    const spliced = anchor(
      [signed(old, 4), signed(taken, 9), signed(old, 10)],
      "checkpoint-file-copy",
      [],
      "anchors/spliced.json",
    );
    const newer = anchor(
      [signed(taken, 4), signed(taken, 9)],
      "checkpoint-file-copy",
      [],
      "anchors/9.json",
    );
    const result = check([...oldCopies, newCopy, newer, spliced]);
    expect(result.result).toBe("stop");
    expect(result.abandoned).toEqual([]);
    // Alone, without the copy the restore read, it still holds a checkpoint the restored chain has:
    // lost history never does.
    const alone = check(
      [oldCopies[0], oldCopies[1], newCopy, newer, spliced].flatMap((copy) =>
        copy === undefined ? [] : [copy],
      ),
    );
    expect(alone.result).toBe("stop");
    expect(alone.abandoned).toEqual([]);
  });

  it("holds a suspect key's checkpoint only where the suspect-key marker holds it", () => {
    const fresh = newKey();
    const renewed = anchor(
      [
        checkpointAt(taken, 4, fresh),
        checkpointAt(taken, 12, fresh),
        checkpointAt(taken, 14, fresh),
      ],
      "checkpoint-file-copy",
      [],
      "anchors/4.json",
    );
    const anchors = [...oldCopies, renewed];
    const marker = (held: readonly SecurityAuditCheckpoint[]): SecurityAuditSuspectKeysFile => ({
      installationId,
      keys: [
        {
          keyId: key.keyId,
          from: "2026-11-16T10:09:00.000000Z",
          recordId: "11111111-2222-4333-8444-555555555555",
          markedAt: "2026-11-16T11:00:00.000000Z",
          evidence: [],
          held,
        },
      ],
    });
    const classify = (suspectKeys: SecurityAuditSuspectKeysFile) => {
      const trustedKeys = [trusted(key), trusted(fresh)];
      const report = verify(taken, { anchors, trustedKeys, suspectKeys });
      return classifySecurityAuditRestore(report, {
        ...sound,
        abandonedBranches: securityAuditAbandonedBranches(anchors, report, [gap], {
          publicKeys: trustedKeys,
          suspectKeys,
        }),
      });
    };
    const all = [signed(old, 4), signed(old, 8), signed(old, 10)];
    expect(classify(marker(all))).toMatchObject({
      result: "verified",
      abandoned: [
        { label: "anchors/2.json", through: "6" },
        { label: "anchors/3.json", through: "6" },
      ],
    });
    // The marker does not hold the anchor's own checkpoint: nothing is exempt.
    const without = classify(marker(all.slice(0, 2)));
    expect(without.result).toBe("stop");
    expect(without.abandoned).toEqual([]);
  });

  it("gives each copy to one gap at most, the one whose branch it matches whole", () => {
    // A second takeover, restored at head 12 of the new host, lost its 14: a later host again.
    const later = chain([
      ...taken.slice(0, 12).map((link) => link.record as Record<string, unknown>),
      ...Array.from({ length: 6 }, (_, index) =>
        record(index + 13, { action: "grant.create", actor: { kind: "account", id: "later" } }),
      ),
    ]);
    const second = {
      databaseHead: 12,
      anchorSeq: 14,
      anchorAt: signed(taken, 14).at,
      anchorLink: signed(taken, 14).linkHash.slice(0, 16),
      detectedSeq: 13,
      acknowledgedSeq: 14,
    };
    const latest = anchor(
      [signed(later, 4), signed(later, 12), signed(later, 16), signed(later, 18)],
      "checkpoint-file-copy",
      [],
      "anchors/5.json",
    );
    const result = check([...oldCopies, newCopy, latest], [second, gap], later);
    expect(result).toMatchObject({
      result: "verified",
      head: "18",
      abandoned: [
        { label: "anchors/2.json", through: "6" },
        { label: "anchors/3.json", through: "6" },
        { label: "anchors/4.json", through: "12" },
      ],
    });
    // A copy that holds both lost histories past 6 is neither's branch.
    const both = anchor(
      [signed(old, 4), signed(old, 8), signed(taken, 14)],
      "checkpoint-file-copy",
      [],
      "anchors/both.json",
    );
    expect(check([...oldCopies, newCopy, latest, both], [second, gap], later).result).toBe("stop");
  });
});
