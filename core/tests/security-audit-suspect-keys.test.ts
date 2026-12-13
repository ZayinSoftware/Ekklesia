import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type SecurityAuditAnchor,
  SecurityAuditChainVerifier,
  type SecurityAuditTrustedKey,
} from "../src/audit/assurance.js";
import {
  formatSecurityAuditAnchors,
  formatSecurityAuditCheckpoints,
} from "../src/audit/assurance-report.js";
import {
  canonicalJson,
  securityAuditCanonicalRecordHash,
  securityAuditGenesisHash,
  securityAuditLinkHash,
} from "../src/audit/canonical.js";
import { removeStaleSecurityAuditTemporaryFiles } from "../src/audit/checkpoint-file.js";
import {
  type SecurityAuditCheckpoint,
  securityAuditRawPublicKey,
  securityAuditSigningKeyId,
  signSecurityAuditCheckpoint,
} from "../src/audit/checkpoint-format.js";
import {
  parseSecurityAuditSuspectKeysFile,
  readSecurityAuditSuspectKeys,
  SECURITY_AUDIT_SUSPECT_KEYS_FILE,
  SECURITY_AUDIT_SUSPECT_KEYS_FORMAT,
  type SecurityAuditSuspectKey,
  type SecurityAuditSuspectKeysFile,
  serializeSecurityAuditSuspectKeysFile,
  writeSecurityAuditSuspectKeys,
} from "../src/audit/suspect-keys.js";
import { formatSecurityAuditSuspectRecords } from "../src/cli/audit-report.js";
import { securityAuditChecks } from "../src/diagnostics/security-audit-checks.js";
import {
  CLEAN_SECURITY_AUDIT_VERIFICATION,
  HEALTHY_SECURITY_AUDIT_DIAGNOSIS,
} from "./fixtures/security-audit-results.js";

/**
 * The suspect-key marker (ADR 0080 A8's necessary part, as ADR 0102 §15 and decision C2 decide it;
 * slice S12-2), without a database: its file, and the rule verification applies with it. A
 * checkpoint signed by a suspect key counts only where the marker holds that exact checkpoint; its own
 * timestamp never decides, so a forged early one is refused. The chains are built as the sealer
 * builds them and every signature is real. The command itself, against PostgreSQL, is in
 * security-audit-suspect-key.integration.ts.
 */

const installationId = "3f0b8a2e-6c1d-4e5f-9a7b-1c2d3e4f5a6b";
const recordId = "7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const scratch: string[] = [];

afterEach(async () => {
  for (const directory of scratch.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-suspect-"));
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

interface Link {
  readonly seq: bigint;
  readonly recordHash: Buffer;
  readonly prevLinkHash: Buffer;
  readonly linkHash: Buffer;
}

function chain(count: number): Link[] {
  let previous = securityAuditGenesisHash(installationId);
  return Array.from({ length: count }, (_, index) => {
    const seq = BigInt(index + 1);
    const recordHash = securityAuditCanonicalRecordHash(
      JSON.parse(canonicalJson({ id: `record-${index + 1}`, action: "grant.create" })),
    );
    const linkHash = securityAuditLinkHash(previous, seq, recordHash);
    const link = { seq, recordHash, prevLinkHash: previous, linkHash };
    previous = linkHash;
    return link;
  });
}

function checkpointAt(
  links: readonly Link[],
  seq: number,
  key: Key,
  at: string,
): SecurityAuditCheckpoint {
  const link = links[seq - 1];
  if (link === undefined) {
    throw new Error("no such link");
  }
  return signSecurityAuditCheckpoint(
    installationId,
    { seq: String(seq), linkHash: link.linkHash.toString("hex"), at },
    key,
  );
}

/** The host's checkpoint file: it keeps every key the worker signed with, old and new. */
function hostFile(
  checkpoints: readonly SecurityAuditCheckpoint[],
  keys: readonly Key[],
): SecurityAuditAnchor {
  return {
    label: "this server's checkpoints.json",
    kind: "host-checkpoint-file",
    file: {
      installationId,
      signingKeys: keys.map((key) => ({ keyId: key.keyId, publicKey: key.publicKey })),
      checkpoints,
    },
  };
}

const trusted = (key: Key): SecurityAuditTrustedKey => ({
  keyId: key.keyId,
  publicKey: key.raw,
  source: "host-public-key-file",
  label: "this server's public key file",
});

function marker(
  key: Key,
  held: readonly SecurityAuditCheckpoint[],
  from = "2026-11-16T10:03:00.000000Z",
  id = installationId,
): SecurityAuditSuspectKeysFile {
  return {
    installationId: id,
    keys: [
      {
        keyId: key.keyId,
        from,
        recordId,
        markedAt: "2026-12-08T06:00:00.000000Z",
        evidence: [{ label: "checkpoints.json", sha256: "e".repeat(64), checkpoints: held.length }],
        held,
      },
    ],
  };
}

function verify(
  links: readonly Link[],
  options: {
    checkpoints: readonly SecurityAuditCheckpoint[];
    anchors: readonly SecurityAuditAnchor[];
    trustedKeys?: readonly SecurityAuditTrustedKey[];
    suspectKeys?: SecurityAuditSuspectKeysFile;
  },
) {
  const verifier = new SecurityAuditChainVerifier({
    installationId,
    checkpoints: options.checkpoints,
    anchors: options.anchors,
    trustedKeys: options.trustedKeys ?? [],
    ...(options.suspectKeys === undefined ? {} : { suspectKeys: options.suspectKeys }),
  });
  for (const link of links) {
    verifier.link({ ...link, recomputedRecordHash: link.recordHash });
  }
  return verifier.finish();
}

describe("the suspect-key marker's file", () => {
  const key = newKey();
  const links = chain(4);
  const held = [
    checkpointAt(links, 2, key, "2026-11-16T10:02:00.000000Z"),
    checkpointAt(links, 4, key, "2026-11-16T10:02:30.000000Z"),
  ];

  it("serializes and parses back exactly, and refuses anything it would not write", () => {
    const file = marker(key, held);
    const text = serializeSecurityAuditSuspectKeysFile(file);
    expect(parseSecurityAuditSuspectKeysFile(text)).toEqual(file);
    const json = JSON.parse(text) as {
      format: string;
      keys: (Record<string, unknown> & { held: Record<string, unknown>[] })[];
    };
    expect(json.format).toBe(SECURITY_AUDIT_SUSPECT_KEYS_FORMAT);
    const entry = json.keys[0] as Record<string, unknown> & { held: Record<string, unknown>[] };
    const other = newKey();
    for (const changed of [
      { ...json, extra: 1 },
      { ...json, format: "ekklesia.security-audit.suspect-keys.v2" },
      { ...json, installationId: "not-an-installation" },
      // Twice the same key.
      { ...json, keys: [entry, entry] },
      { ...json, keys: [{ ...entry, extra: true }] },
      { ...json, keys: [{ ...entry, keyId: "A".repeat(64) }] },
      // T as typed, not as a checkpoint's time is written.
      { ...json, keys: [{ ...entry, from: "2026-11-16T10:03Z" }] },
      { ...json, keys: [{ ...entry, recordId: "1" }] },
      // A held checkpoint of another key, twice the same one, or out of order.
      {
        ...json,
        keys: [{ ...entry, held: [checkpointAt(links, 3, other, "2026-11-16T10:00:00.000000Z")] }],
      },
      { ...json, keys: [{ ...entry, held: [entry.held[0], entry.held[0]] }] },
      { ...json, keys: [{ ...entry, held: [entry.held[1], entry.held[0]] }] },
      {
        ...json,
        keys: [{ ...entry, evidence: [{ label: "../x y", sha256: "e", checkpoints: 1 }] }],
      },
    ]) {
      expect(() => parseSecurityAuditSuspectKeysFile(JSON.stringify(changed))).toThrow();
    }
    expect(() => parseSecurityAuditSuspectKeysFile("{")).toThrow();
    expect(() => parseSecurityAuditSuspectKeysFile(" ".repeat(4_194_305))).toThrow();
  });

  it("is read without following a link, and reported, never thrown, when it cannot be", async () => {
    expect(await readSecurityAuditSuspectKeys(undefined)).toEqual({ status: "not-configured" });
    const directory = await temporaryDirectory();
    expect(await readSecurityAuditSuspectKeys(directory)).toEqual({ status: "missing" });
    await writeSecurityAuditSuspectKeys(directory, marker(key, held));
    const read = await readSecurityAuditSuspectKeys(directory);
    expect(read.status === "ok" ? read.file.keys[0]?.held : undefined).toEqual(held);
    // Written atomically: no temporary file is left beside it.
    expect(await readdir(directory)).toEqual([SECURITY_AUDIT_SUSPECT_KEYS_FILE]);

    await writeFile(path.join(directory, SECURITY_AUDIT_SUSPECT_KEYS_FILE), "{}");
    expect(await readSecurityAuditSuspectKeys(directory)).toEqual({
      status: "unreadable",
      code: "suspect-keys-invalid",
    });
    const elsewhere = await temporaryDirectory();
    await writeSecurityAuditSuspectKeys(elsewhere, marker(key, held));
    await rm(path.join(directory, SECURITY_AUDIT_SUSPECT_KEYS_FILE));
    await symlink(
      path.join(elsewhere, SECURITY_AUDIT_SUSPECT_KEYS_FILE),
      path.join(directory, SECURITY_AUDIT_SUSPECT_KEYS_FILE),
    );
    expect(await readSecurityAuditSuspectKeys(directory)).toEqual({
      status: "unreadable",
      code: "symbolic-link",
    });
  });

  it("has a temporary file a crash left removed on the worker's next start", async () => {
    const directory = await temporaryDirectory();
    const left = `.${SECURITY_AUDIT_SUSPECT_KEYS_FILE}.123.${"0".repeat(16)}.tmp`;
    await writeFile(path.join(directory, left), "{");
    expect(await removeStaleSecurityAuditTemporaryFiles(directory)).toBe(1);
    expect(await readdir(directory)).toEqual([]);
  });
});

describe("verification with a suspect key", () => {
  const old = newKey();
  const replacement = newKey();
  const links = chain(6);
  // Before T (10:03): the old key's genuine checkpoint at 2, which the pre-T evidence holds.
  const genuine = checkpointAt(links, 2, old, "2026-11-16T10:02:00.000000Z");
  // After T, the key's holder signs link 4 with a time before T. Its timestamp never decides.
  const forged = checkpointAt(links, 4, old, "2026-11-16T10:01:00.000000Z");
  const renewed = checkpointAt(links, 6, replacement, "2026-11-16T11:00:00.000000Z");

  it("relies on the suspect key's checkpoints only where the marker holds them, every field equal", () => {
    const anchors = [hostFile([genuine, forged], [old])];
    // Without the marker, both are relied on: the old key is trusted from the host's file.
    const before = verify(links.slice(0, 4), { checkpoints: [genuine, forged], anchors });
    expect(before.checkpoints.valid).toBe(2);
    expect(before.assurance.verifiedThrough?.seq).toBe("4");

    const after = verify(links.slice(0, 4), {
      checkpoints: [genuine, forged],
      anchors,
      suspectKeys: marker(old, [genuine]),
    });
    expect(after.checkpoints).toMatchObject({ valid: 1, suspectKey: 1, signedThrough: "2" });
    expect(after.anchors[0]?.status).toBe("matches");
    expect(after.anchors[0]?.verifiesThrough).toBe("2");
    expect(after.assurance.state).toBe("completeness-cannot-be-established");
    expect(after.assurance.verifiedThrough?.seq).toBe("2");
    expect(after.assurance.stretches).toEqual([
      { fromSeq: "1", throughSeq: "2", state: "verified" },
      { fromSeq: "3", throughSeq: "4", state: "completeness-cannot-be-established" },
    ]);
    // Counted once each, however many places carry them.
    expect(after.suspectKeys).toEqual({
      marker: "applied",
      keys: [
        {
          keyId: old.keyId,
          from: "2026-11-16T10:03:00.000000Z",
          recordId,
          held: 1,
          relied: 1,
          notRelied: 1,
        },
      ],
    });
    // The forgery is not a finding: it matches the chain. It only proves nothing.
    expect(Object.values(after.counts).every((count) => count === 0)).toBe(true);
  });

  it("refuses the forged early timestamp even when evidence holds the same link at another time", () => {
    // The evidence held link 4 as the worker signed it then; the forgery re-signs it with another time.
    const signedThen = checkpointAt(links, 4, old, "2026-11-16T10:02:30.000000Z");
    const result = verify(links.slice(0, 4), {
      checkpoints: [forged],
      anchors: [hostFile([forged], [old])],
      suspectKeys: marker(old, [genuine, signedThen]),
    });
    expect(result.checkpoints).toMatchObject({ valid: 0, suspectKey: 1, signedThrough: null });
    expect(result.anchors[0]?.status).toBe("suspect-key");
    expect(result.assurance.verifiedThrough).toBeNull();
    expect(formatSecurityAuditAnchors(result).join("\n")).toContain(
      "is signed by a key recorded as suspect, at checkpoints no evidence from before its exposure holds, so it was not relied on",
    );
  });

  it("verifies through the replacement key's checkpoints, the old key's kept in the file as evidence", () => {
    const result = verify(links, {
      checkpoints: [genuine, forged, renewed],
      anchors: [hostFile([genuine, forged, renewed], [old, replacement])],
      trustedKeys: [trusted(replacement)],
      suspectKeys: marker(old, [genuine]),
    });
    expect(result.checkpoints).toMatchObject({ valid: 2, suspectKey: 1, signedThrough: "6" });
    expect(result.assurance.state).toBe("verified");
    expect(result.assurance.verifiedThrough?.seq).toBe("6");
    const lines = formatSecurityAuditCheckpoints(result).join("\n");
    expect(lines).toContain(
      "1 of them signed by a key recorded as suspect, and not held by the evidence its marker records: not relied on (below).",
    );
    expect(lines).toContain(
      `Key ${old.keyId}, suspected exposed from 2026-11-16T10:03:00.000000Z (audit.signing-key.suspect ${recordId}): 1 of its checkpoints relied on, each held by evidence from before then (1 held in all); 1 other it signed proves nothing. A checkpoint's own time never decides.`,
    );
  });

  it("still finds a suspect key's failing signature, and ignores a marker of another installation", () => {
    const broken = { ...genuine, signature: forged.signature };
    const failing = verify(links.slice(0, 4), {
      checkpoints: [broken],
      anchors: [hostFile([], [old])],
      suspectKeys: marker(old, [genuine]),
    });
    expect(failing.checkpoints.invalid).toBe(1);
    expect(failing.assurance.state).toBe("problem-found");

    const foreign = verify(links.slice(0, 4), {
      checkpoints: [genuine, forged],
      anchors: [hostFile([genuine, forged], [old])],
      suspectKeys: marker(old, [genuine], undefined, "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"),
    });
    expect(foreign.suspectKeys).toEqual({ marker: "other-installation", keys: [] });
    expect(foreign.checkpoints.valid).toBe(2);
    expect(formatSecurityAuditCheckpoints(foreign).join("\n")).toContain(
      "this server's suspect-key marker belongs to another installation, and was not used",
    );
  });
});

describe("Doctor and audit:verify with the marker", () => {
  const base = HEALTHY_SECURITY_AUDIT_DIAGNOSIS;
  const checkpoints = (diagnosis: unknown) =>
    securityAuditChecks(diagnosis as never).find((check) => check.id === "audit.checkpoints");
  const old = "1".repeat(64);
  const entry: SecurityAuditSuspectKey = {
    keyId: old,
    from: "2026-11-16T10:03:00.000000Z",
    recordId,
    markedAt: "2026-12-08T06:00:00.000000Z",
    evidence: [],
    held: [],
  };
  const file = { installationId: CLEAN_SECURITY_AUDIT_VERIFICATION.installationId, keys: [entry] };
  const applied = {
    ...CLEAN_SECURITY_AUDIT_VERIFICATION,
    suspectKeys: {
      marker: "applied",
      keys: [{ keyId: old, from: entry.from, recordId, held: 3, relied: 2, notRelied: 5 }],
    },
    suspectRecords: [{ recordId, keyId: old }],
  };

  it("passes with a note once a suspect key's marker is applied", () => {
    const check = checkpoints({
      ...base,
      host: { ...base.host, suspectKeys: { status: "ok", file } },
      verification: applied,
    });
    expect(check?.status).toBe("pass");
    expect(check?.details).toContain(
      `Signing key ${old.slice(0, 16)}… is recorded as suspect from 2026-11-16T10:03:00.000000Z (audit.signing-key.suspect ${recordId}): 2 checkpoints of it relied on, each held by evidence from before then; 5 others it signed prove nothing.`,
    );
  });

  it("fails when the marker cannot be read, or names the key this server signs with", () => {
    const unreadable = checkpoints({
      ...base,
      host: { ...base.host, suspectKeys: { status: "unreadable", code: "symbolic-link" } },
    });
    expect(unreadable?.status).toBe("failure");
    expect(unreadable?.details.join(" ")).toContain(
      "This server's suspect-key marker cannot be read (symbolic-link)",
    );
    const inUse = base.host?.publicKey.status === "ok" ? base.host.publicKey.keyId : "";
    const marked = checkpoints({
      ...base,
      host: {
        ...base.host,
        suspectKeys: { status: "ok", file: { ...file, keys: [{ ...entry, keyId: inUse }] } },
      },
    });
    expect(marked?.status).toBe("failure");
    expect(marked?.details.join(" ")).toContain(
      "is recorded as suspect: every checkpoint it signs",
    );
  });

  it("warns that a suspect record in the database alone counts for nothing", () => {
    const check = checkpoints({
      ...base,
      verification: {
        ...CLEAN_SECURITY_AUDIT_VERIFICATION,
        suspectRecords: [{ recordId, keyId: old }],
      },
    });
    expect(check?.status).toBe("warning");
    expect(check?.details.join(" ")).toContain(
      `audit.signing-key.suspect ${recordId} is in the database, but this server's suspect-key marker does not name it.`,
    );
    const lines = formatSecurityAuditSuspectRecords(
      { ...CLEAN_SECURITY_AUDIT_VERIFICATION, suspectRecords: [{ recordId, keyId: old }] },
      { status: "missing" },
    );
    expect(lines).toEqual([
      `  Suspect keys: audit.signing-key.suspect ${recordId} (key ${old}) is in the database, but this server's suspect-key marker does not name it. A record in the database alone counts for nothing: that key's checkpoints were relied on as any trusted key's. Make the marker in the audit service (pnpm audit:suspect-key) if the key is suspect.`,
    ]);
    expect(formatSecurityAuditSuspectRecords(applied as never, { status: "ok", file })).toEqual([]);
  });
});
