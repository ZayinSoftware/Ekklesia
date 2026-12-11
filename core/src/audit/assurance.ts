import { securityAuditGenesisHash, securityAuditLinkHash } from "./canonical.js";
import {
  compareSecurityAuditCheckpoints,
  type SecurityAuditAnchorFile,
  type SecurityAuditCheckpoint,
  type SecurityAuditSigningKeyPublic,
  securityAuditSigningKeyId,
  verifySecurityAuditCheckpointSignature,
} from "./checkpoint-format.js";
import {
  type SecurityAuditSuspectKeysFile,
  securityAuditCheckpointIdentity,
} from "./suspect-keys.js";

/**
 * ADR 0080 §6's verification, as one pure engine (Stage 2 implementation plan, task 12): the chain,
 * the store's own checkpoints, the anchors, the trusted keys, and the assurance state. `pnpm
 * audit:verify` feeds it the database; the standalone verifier feeds it an export. Neither can make
 * it claim more than the evidence shows:
 *
 * - **The chain** is recomputed link by link, from the installation's genesis: *altered*, *missing*,
 *   and *removed or reordered* are found exactly as in task 8.
 * - **A checkpoint's signature counts only against a trusted key**: one whose public key came from
 *   the host (its configured key, or its public key file), from the command line, or from a
 *   checkpoint file or printed reference the operator supplied. A key the store itself names (an
 *   export's `signingKeys`, also when the export is given as an anchor, or an
 *   `audit.signing-key.register` record) is a **candidate**, trusted only if its fingerprint was
 *   supplied independently. A signature that fails against a trusted key is *rewritten*; one by an
 *   untrusted key, and an unsigned checkpoint, prove nothing.
 * - **Only an anchor establishes completeness.** The store's own checkpoints, however well signed,
 *   live where the records live, and whoever removes the newest records removes them too. A history is
 *   *verified* through N only where an anchor, signed by a trusted key, matches link N and nothing
 *   before N is wrong. The report names that anchor's kind and what it is, and is not, independent
 *   of. After N, and wherever no anchor reaches, completeness **cannot be established**.
 * - **An anchor ahead of the head** is *truncated*: links up to at least that sequence number existed
 *   and are not here. That is a lower bound, never an inventory. An anchor that disagrees with a
 *   link it covers is *rewritten*.
 * - **A key recorded as suspect** (the host's suspect-key marker, ADR 0080 A8's necessary part,
 *   slice S12-2): a valid signature by it is relied on only where the marker holds that exact
 *   checkpoint, which evidence from before the suspected exposure held. Any other is *signed by a
 *   suspect key* and proves nothing, as an untrusted key's does; its timestamp never decides.
 */

export type SecurityAuditAnchorKind =
  | "host-checkpoint-file"
  | "host-retained-checkpoint-file"
  | "checkpoint-file-copy"
  | "export"
  | "printed-reference";

export interface SecurityAuditAnchorIndependence {
  /** Always conditional: no software can tell whether a copy was restored with the database. */
  readonly database: "unless-restored-with-the-database";
  readonly host: "no" | "only-if-kept-off-this-server";
}

/**
 * What each kind of anchor is independent of (ADR 0080 §6, *Anchors*). The host's own checkpoint
 * file is never independent of the host, and is independent of the database only if it was not
 * restored from the same backup, which nothing here can know.
 */
export function securityAuditAnchorIndependence(
  kind: SecurityAuditAnchorKind,
): SecurityAuditAnchorIndependence {
  const host =
    kind === "host-checkpoint-file" || kind === "host-retained-checkpoint-file"
      ? "no"
      : "only-if-kept-off-this-server";
  return Object.freeze({ database: "unless-restored-with-the-database", host });
}

export function describeSecurityAuditAnchorIndependence(kind: SecurityAuditAnchorKind): string {
  return securityAuditAnchorIndependence(kind).host === "no"
    ? "on this server only: independent of the database unless it was restored from the same backup, and never independent of this server"
    : "independent of the database unless it came from the same backup, and of this server only if it was kept off it";
}

export interface SecurityAuditAnchor {
  /** A sanitized label for reports (a file's base name, never a full path). */
  readonly label: string;
  readonly kind: SecurityAuditAnchorKind;
  readonly file: SecurityAuditAnchorFile;
}

export type SecurityAuditTrustSource =
  | "host-signing-key"
  | "host-public-key-file"
  | "command-line"
  | "anchor";

export interface SecurityAuditTrustedKey {
  readonly keyId: string;
  /** The raw 32-byte public key. */
  readonly publicKey: Buffer;
  readonly source: SecurityAuditTrustSource;
  readonly label: string;
}

export type SecurityAuditFindingKind =
  | "altered"
  | "missing"
  | "removed-or-reordered"
  | "rewritten"
  | "truncated";

export interface SecurityAuditFinding {
  readonly kind: SecurityAuditFindingKind;
  /** Decimal text; equal to `throughSeq` for a single link. */
  readonly fromSeq: string;
  readonly throughSeq: string;
  /** What showed it: the chain itself, the store's own checkpoints, or the named anchor. */
  readonly evidence: "chain" | "checkpoint" | "anchor";
  readonly anchor?: string;
  /** For *truncated*: the newest anchor's time, after which nothing is known. */
  readonly anchorAt?: string;
}

export type SecurityAuditAssuranceState =
  | "verified"
  | "problem-found"
  | "completeness-cannot-be-established";

export type SecurityAuditSignatureStatus =
  | "unsigned"
  | "untrusted-key"
  | "suspect-key"
  | "valid"
  | "invalid";

export interface SecurityAuditAnchorReport {
  readonly label: string;
  readonly kind: SecurityAuditAnchorKind;
  readonly independence: SecurityAuditAnchorIndependence;
  readonly status:
    | "matches"
    | "ahead"
    | "disagrees"
    | "other-installation"
    | "unsigned"
    | "untrusted-key"
    | "suspect-key"
    | "invalid-signature"
    | "empty";
  readonly checkpoints: number;
  /** The newest checkpoint the anchor carries. */
  readonly newest: SecurityAuditCheckpoint | null;
  readonly newestSeq: string | null;
  readonly newestAt: string | null;
  /** The newest of its checkpoints that matches the chain and is signed by a trusted key. */
  readonly verifiesThrough: string | null;
  /** Every finding this anchor showed (#59), counted whatever the report lists: */
  readonly findings: SecurityAuditAnchorFindings;
}

/**
 * The *rewritten* and *truncated* findings one anchor showed, all of them. `findings` on the chain
 * report lists at most `SECURITY_AUDIT_FINDINGS_LISTED`, and an anchor finding is one per checkpoint,
 * so a restore that lost a day of checkpoints can list fewer than it found. These are bounded by the
 * anchor's own checkpoints, which the verifier already holds, never by the listing, and are enough to
 * classify every one of them by position against a head (ADR 0102 §15) without listing them.
 */
export interface SecurityAuditAnchorFindings {
  readonly rewritten: number;
  readonly truncated: number;
  /** Where each of them starts (its `fromSeq`), one per finding, in ascending order. */
  readonly starts: readonly string[];
}

const NO_ANCHOR_FINDINGS: SecurityAuditAnchorFindings = Object.freeze({
  rewritten: 0,
  truncated: 0,
  starts: Object.freeze([]),
});

export interface SecurityAuditCheckpointSummary {
  readonly total: number;
  readonly valid: number;
  readonly invalid: number;
  readonly untrustedKey: number;
  /** Valid signatures by a key recorded as suspect that its marker does not hold: not relied on. */
  readonly suspectKey: number;
  readonly unsigned: number;
  readonly newest: SecurityAuditCheckpoint | null;
  /** The newest store checkpoint with a valid signature by a trusted key: *signed through*, which
   * shows integrity up to it, never completeness. */
  readonly signedThrough: string | null;
}

export interface SecurityAuditAssurance {
  readonly state: SecurityAuditAssuranceState;
  /** Through which link an anchor establishes integrity and completeness, if any. */
  readonly verifiedThrough: {
    readonly seq: string;
    readonly anchor: string;
    readonly kind: SecurityAuditAnchorKind;
    readonly anchorAt: string;
    readonly independence: SecurityAuditAnchorIndependence;
  } | null;
  /** Each stretch of history and its state, in order. */
  readonly stretches: readonly {
    readonly fromSeq: string;
    readonly throughSeq: string;
    readonly state: SecurityAuditAssuranceState;
  }[];
}

export interface SecurityAuditChainReport {
  readonly head: string | null;
  readonly headLinkHash: string | null;
  readonly linksChecked: number;
  readonly counts: Readonly<Record<SecurityAuditFindingKind, number>>;
  /** The first findings, merged into ranges, at most `SECURITY_AUDIT_FINDINGS_LISTED`. */
  readonly findings: readonly SecurityAuditFinding[];
  readonly checkpoints: SecurityAuditCheckpointSummary;
  readonly anchors: readonly SecurityAuditAnchorReport[];
  readonly trustedKeys: readonly {
    readonly keyId: string;
    readonly sources: readonly string[];
  }[];
  /** The suspect-key marker as applied: each key it names, and how many distinct checkpoints of that
   * key this verification relied on (the marker held them) and did not. */
  readonly suspectKeys: {
    readonly marker: "none" | "applied" | "other-installation";
    readonly keys: readonly SecurityAuditSuspectKeyReport[];
  };
  readonly assurance: SecurityAuditAssurance;
}

export interface SecurityAuditSuspectKeyReport {
  readonly keyId: string;
  readonly from: string;
  readonly recordId: string;
  readonly held: number;
  readonly relied: number;
  readonly notRelied: number;
}

export const SECURITY_AUDIT_FINDINGS_LISTED = 100;

export interface SecurityAuditLinkInput {
  readonly seq: bigint;
  readonly recordHash: Buffer;
  readonly prevLinkHash: Buffer;
  readonly linkHash: Buffer;
  /** The hash of the record the link names, recomputed, or null when the record is absent. */
  readonly recomputedRecordHash: Buffer | null;
}

export interface SecurityAuditVerifierOptions {
  readonly installationId: string;
  /** The store's own checkpoints: the database's, or an export's. */
  readonly checkpoints: readonly SecurityAuditCheckpoint[];
  readonly anchors: readonly SecurityAuditAnchor[];
  readonly trustedKeys: readonly SecurityAuditTrustedKey[];
  /** Fingerprints trusted without their key (typed in from a printout or the recovery kit). */
  readonly trustedFingerprints?: readonly { readonly keyId: string; readonly label: string }[];
  /** Keys the store names, trusted only if a trusted fingerprint matches. */
  readonly candidateKeys?: readonly SecurityAuditSigningKeyPublic[];
  /** The host's suspect-key marker, never the database's: applied only for this installation. */
  readonly suspectKeys?: SecurityAuditSuspectKeysFile;
}

const hex = (buffer: Buffer) => buffer.toString("hex");

/** One anchor's findings while it is compared (`SecurityAuditAnchorFindings`). */
interface AnchorTally {
  rewritten: number;
  truncated: number;
  readonly starts: bigint[];
}

/**
 * The streaming verifier: feed every link in ascending `seq` order with `link`, then call `finish`.
 * Memory is bounded by the number of checkpoints and anchors, never by the history's length.
 */
export class SecurityAuditChainVerifier {
  readonly #options: SecurityAuditVerifierOptions;
  readonly #trusted = new Map<string, { publicKey: Buffer; sources: string[] }>();
  readonly #referenced = new Set<string>();
  readonly #suspect = new Map<
    string,
    {
      readonly from: string;
      readonly recordId: string;
      readonly held: ReadonlySet<string>;
      readonly relied: Set<string>;
      readonly notRelied: Set<string>;
    }
  >();
  readonly #linkHashAt = new Map<string, string>();
  readonly #counts: Record<SecurityAuditFindingKind, number> = {
    altered: 0,
    missing: 0,
    "removed-or-reordered": 0,
    rewritten: 0,
    truncated: 0,
  };
  readonly #findings: SecurityAuditFinding[] = [];
  #firstProblemSeq: bigint | null = null;
  #previous: Buffer;
  #expected = 1n;
  #head: bigint | null = null;
  #headLinkHash: string | null = null;
  #linksChecked = 0;
  #finished = false;

  constructor(options: SecurityAuditVerifierOptions) {
    this.#options = options;
    this.#previous = securityAuditGenesisHash(options.installationId);
    const trust = (keyId: string, publicKey: Buffer, source: string) => {
      if (securityAuditSigningKeyId(publicKey) !== keyId) {
        return;
      }
      const entry = this.#trusted.get(keyId);
      if (entry === undefined) {
        this.#trusted.set(keyId, { publicKey, sources: [source] });
      } else if (!entry.sources.includes(source)) {
        entry.sources.push(source);
      }
    };
    for (const key of options.trustedKeys) {
      trust(key.keyId, key.publicKey, `${key.source}:${key.label}`);
    }
    for (const anchor of options.anchors) {
      // An export names the keys the database named when it was made, an
      // `audit.signing-key.register` row's among them: never a source of trust. A checkpoint file's
      // keys come from the audit worker that held the key, and a printed key line from the operator.
      if (anchor.file.installationId !== options.installationId || anchor.kind === "export") {
        continue;
      }
      for (const key of anchor.file.signingKeys) {
        trust(key.keyId, Buffer.from(key.publicKey, "base64"), `anchor:${anchor.label}`);
      }
    }
    const fingerprints = new Map(
      (options.trustedFingerprints ?? []).map((entry) => [entry.keyId, entry.label]),
    );
    for (const candidate of options.candidateKeys ?? []) {
      const label = fingerprints.get(candidate.keyId);
      if (label !== undefined) {
        trust(candidate.keyId, Buffer.from(candidate.publicKey, "base64"), `fingerprint:${label}`);
      }
    }
    if (options.suspectKeys?.installationId === options.installationId) {
      for (const key of options.suspectKeys.keys) {
        this.#suspect.set(key.keyId, {
          from: key.from,
          recordId: key.recordId,
          held: new Set(key.held.map(securityAuditCheckpointIdentity)),
          relied: new Set(),
          notRelied: new Set(),
        });
      }
    }
    for (const checkpoint of options.checkpoints) {
      this.#referenced.add(checkpoint.seq);
    }
    for (const anchor of options.anchors) {
      for (const checkpoint of anchor.file.checkpoints) {
        this.#referenced.add(checkpoint.seq);
      }
    }
  }

  #find(finding: SecurityAuditFinding, tally?: AnchorTally): void {
    if (tally !== undefined && (finding.kind === "rewritten" || finding.kind === "truncated")) {
      tally[finding.kind] += 1;
      tally.starts.push(BigInt(finding.fromSeq));
    }
    this.#counts[finding.kind] += 1;
    const from = BigInt(finding.fromSeq);
    if (this.#firstProblemSeq === null || from < this.#firstProblemSeq) {
      this.#firstProblemSeq = from;
    }
    const last = this.#findings[this.#findings.length - 1];
    if (
      last !== undefined &&
      finding.evidence === "chain" &&
      last.evidence === "chain" &&
      last.kind === finding.kind &&
      BigInt(last.throughSeq) + 1n === from
    ) {
      this.#findings[this.#findings.length - 1] = { ...last, throughSeq: finding.throughSeq };
      return;
    }
    if (this.#findings.length < SECURITY_AUDIT_FINDINGS_LISTED) {
      this.#findings.push(finding);
    }
  }

  /** One link, in ascending `seq` order. */
  link(link: SecurityAuditLinkInput): void {
    if (this.#finished) {
      throw new Error("The verifier has finished.");
    }
    const seq = link.seq.toString();
    // One break is reported once: the chain continues from the stored link, not the recomputed one.
    if (link.seq !== this.#expected || !link.prevLinkHash.equals(this.#previous)) {
      this.#find({
        kind: "removed-or-reordered",
        fromSeq: seq,
        throughSeq: seq,
        evidence: "chain",
      });
    } else if (
      !securityAuditLinkHash(link.prevLinkHash, link.seq, link.recordHash).equals(link.linkHash)
    ) {
      this.#find({
        kind: "removed-or-reordered",
        fromSeq: seq,
        throughSeq: seq,
        evidence: "chain",
      });
    }
    if (link.recomputedRecordHash === null) {
      this.#find({ kind: "missing", fromSeq: seq, throughSeq: seq, evidence: "chain" });
    } else if (!link.recomputedRecordHash.equals(link.recordHash)) {
      this.#find({ kind: "altered", fromSeq: seq, throughSeq: seq, evidence: "chain" });
    }
    if (this.#referenced.has(seq)) {
      this.#linkHashAt.set(seq, hex(link.linkHash));
    }
    this.#previous = link.linkHash;
    this.#expected = link.seq + 1n;
    this.#head = link.seq;
    this.#headLinkHash = hex(link.linkHash);
    this.#linksChecked += 1;
  }

  #signature(checkpoint: SecurityAuditCheckpoint): SecurityAuditSignatureStatus {
    if (checkpoint.keyId === null) {
      return "unsigned";
    }
    const key = this.#trusted.get(checkpoint.keyId);
    if (key === undefined) {
      return "untrusted-key";
    }
    if (
      !verifySecurityAuditCheckpointSignature(
        this.#options.installationId,
        checkpoint,
        key.publicKey,
      )
    ) {
      return "invalid";
    }
    // A suspect key's signature counts only where the marker holds the checkpoint, every field equal.
    const suspect = this.#suspect.get(checkpoint.keyId);
    if (suspect === undefined) {
      return "valid";
    }
    const identity = securityAuditCheckpointIdentity(checkpoint);
    if (suspect.held.has(identity)) {
      suspect.relied.add(identity);
      return "valid";
    }
    suspect.notRelied.add(identity);
    return "suspect-key";
  }

  /** Compares one checkpoint with the chain; returns whether it matches a link it covers. */
  #compare(
    checkpoint: SecurityAuditCheckpoint,
    evidence: "checkpoint" | "anchor",
    anchor?: SecurityAuditAnchor,
    tally?: AnchorTally,
  ): "matches" | "ahead" | "disagrees" {
    const seq = BigInt(checkpoint.seq);
    const label = anchor === undefined ? {} : { anchor: anchor.label };
    if (this.#head === null || seq > this.#head) {
      const from = this.#head === null ? 1n : this.#head + 1n;
      this.#find(
        {
          kind: "truncated",
          fromSeq: from.toString(),
          throughSeq: checkpoint.seq,
          evidence,
          anchorAt: checkpoint.at,
          ...label,
        },
        tally,
      );
      return "ahead";
    }
    if (this.#linkHashAt.get(checkpoint.seq) !== checkpoint.linkHash) {
      this.#find(
        {
          kind: "rewritten",
          fromSeq: checkpoint.seq,
          throughSeq: checkpoint.seq,
          evidence,
          ...label,
        },
        tally,
      );
      return "disagrees";
    }
    return "matches";
  }

  finish(): SecurityAuditChainReport {
    this.#finished = true;
    const installationId = this.#options.installationId;

    // The store's own checkpoints: integrity at most, never completeness.
    const summary = {
      total: 0,
      valid: 0,
      invalid: 0,
      untrustedKey: 0,
      suspectKey: 0,
      unsigned: 0,
    };
    let newest: SecurityAuditCheckpoint | null = null;
    let signedThrough: bigint | null = null;
    for (const checkpoint of [...this.#options.checkpoints].sort(compareSecurityAuditCheckpoints)) {
      summary.total += 1;
      newest = checkpoint;
      const status = this.#signature(checkpoint);
      if (status === "valid") {
        summary.valid += 1;
      } else if (status === "invalid") {
        summary.invalid += 1;
        this.#find({
          kind: "rewritten",
          fromSeq: checkpoint.seq,
          throughSeq: checkpoint.seq,
          evidence: "checkpoint",
        });
      } else if (status === "untrusted-key") {
        summary.untrustedKey += 1;
      } else if (status === "suspect-key") {
        summary.suspectKey += 1;
      } else {
        summary.unsigned += 1;
      }
      const compared = this.#compare(checkpoint, "checkpoint");
      if (compared === "matches" && status === "valid") {
        const seq = BigInt(checkpoint.seq);
        signedThrough = signedThrough === null || seq > signedThrough ? seq : signedThrough;
      }
    }

    // The anchors: the only evidence of completeness.
    const anchorReports: SecurityAuditAnchorReport[] = [];
    let verified: {
      seq: bigint;
      anchor: SecurityAuditAnchor;
      at: string;
    } | null = null;
    const candidates: { seq: bigint; anchor: SecurityAuditAnchor; at: string }[] = [];
    for (const anchor of this.#options.anchors) {
      const checkpoints = [...anchor.file.checkpoints].sort(compareSecurityAuditCheckpoints);
      const newestOfAnchor = checkpoints[checkpoints.length - 1] ?? null;
      const base = {
        label: anchor.label,
        kind: anchor.kind,
        independence: securityAuditAnchorIndependence(anchor.kind),
        checkpoints: checkpoints.length,
        newest: newestOfAnchor,
        newestSeq: newestOfAnchor?.seq ?? null,
        newestAt: newestOfAnchor?.at ?? null,
      };
      if (anchor.file.installationId !== installationId) {
        anchorReports.push(
          Object.freeze({
            ...base,
            status: "other-installation",
            verifiesThrough: null,
            findings: NO_ANCHOR_FINDINGS,
          }),
        );
        continue;
      }
      if (newestOfAnchor === null) {
        anchorReports.push(
          Object.freeze({
            ...base,
            status: "empty",
            verifiesThrough: null,
            findings: NO_ANCHOR_FINDINGS,
          }),
        );
        continue;
      }
      const tally: AnchorTally = { rewritten: 0, truncated: 0, starts: [] };
      let ahead = false;
      let disagrees = false;
      let invalid = false;
      let anySigned = false;
      let anyTrusted = false;
      let anyValid = false;
      let through: bigint | null = null;
      for (const checkpoint of checkpoints) {
        const status = this.#signature(checkpoint);
        anySigned ||= status !== "unsigned";
        anyTrusted ||= status === "valid" || status === "invalid" || status === "suspect-key";
        anyValid ||= status === "valid";
        if (status === "invalid") {
          invalid = true;
          this.#find(
            {
              kind: "rewritten",
              fromSeq: checkpoint.seq,
              throughSeq: checkpoint.seq,
              evidence: "anchor",
              anchor: anchor.label,
            },
            tally,
          );
        }
        const compared = this.#compare(checkpoint, "anchor", anchor, tally);
        ahead ||= compared === "ahead";
        disagrees ||= compared === "disagrees";
        if (compared === "matches" && status === "valid") {
          const seq = BigInt(checkpoint.seq);
          if (through === null || seq > through) {
            through = seq;
          }
          candidates.push({ seq, anchor, at: checkpoint.at });
        }
      }
      const status: SecurityAuditAnchorReport["status"] = invalid
        ? "invalid-signature"
        : ahead
          ? "ahead"
          : disagrees
            ? "disagrees"
            : !anySigned
              ? "unsigned"
              : !anyTrusted
                ? "untrusted-key"
                : !anyValid
                  ? "suspect-key"
                  : "matches";
      anchorReports.push(
        Object.freeze({
          ...base,
          status,
          verifiesThrough: through === null ? null : through.toString(),
          findings: Object.freeze({
            rewritten: tally.rewritten,
            truncated: tally.truncated,
            starts: Object.freeze(
              [...tally.starts]
                .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
                .map((seq) => seq.toString()),
            ),
          }),
        }),
      );
    }

    // Verified through the newest matching, trusted anchor with nothing wrong at or before it.
    for (const candidate of candidates) {
      if (this.#firstProblemSeq !== null && this.#firstProblemSeq <= candidate.seq) {
        continue;
      }
      if (
        verified === null ||
        candidate.seq > verified.seq ||
        (candidate.seq === verified.seq &&
          securityAuditAnchorIndependence(candidate.anchor.kind).host !== "no" &&
          securityAuditAnchorIndependence(verified.anchor.kind).host === "no")
      ) {
        verified = candidate;
      }
    }

    const problems = Object.values(this.#counts).reduce((sum, count) => sum + count, 0);
    const head = this.#head;
    const stretches: {
      fromSeq: string;
      throughSeq: string;
      state: SecurityAuditAssuranceState;
    }[] = [];
    if (head !== null) {
      let cursor = 1n;
      if (verified !== null) {
        stretches.push({
          fromSeq: "1",
          throughSeq: verified.seq.toString(),
          state: "verified",
        });
        cursor = verified.seq + 1n;
      }
      if (this.#firstProblemSeq !== null && this.#firstProblemSeq <= head) {
        const problemFrom = this.#firstProblemSeq < cursor ? cursor : this.#firstProblemSeq;
        if (problemFrom > cursor) {
          stretches.push({
            fromSeq: cursor.toString(),
            throughSeq: (problemFrom - 1n).toString(),
            state: "completeness-cannot-be-established",
          });
        }
        stretches.push({
          fromSeq: problemFrom.toString(),
          throughSeq: head.toString(),
          state: "problem-found",
        });
      } else if (cursor <= head) {
        stretches.push({
          fromSeq: cursor.toString(),
          throughSeq: head.toString(),
          state: "completeness-cannot-be-established",
        });
      }
    }
    // The whole history's state: never better than its weakest stretch.
    const state: SecurityAuditAssuranceState =
      problems > 0
        ? "problem-found"
        : verified !== null && head !== null && verified.seq === head
          ? "verified"
          : "completeness-cannot-be-established";

    return Object.freeze({
      head: head === null ? null : head.toString(),
      headLinkHash: this.#headLinkHash,
      linksChecked: this.#linksChecked,
      counts: Object.freeze({ ...this.#counts }),
      findings: Object.freeze(this.#findings.map((finding) => Object.freeze({ ...finding }))),
      checkpoints: Object.freeze({
        ...summary,
        newest,
        signedThrough: signedThrough === null ? null : signedThrough.toString(),
      }),
      anchors: Object.freeze(anchorReports),
      trustedKeys: Object.freeze(
        [...this.#trusted].map(([keyId, entry]) =>
          Object.freeze({ keyId, sources: Object.freeze([...entry.sources]) }),
        ),
      ),
      suspectKeys: Object.freeze({
        marker:
          this.#options.suspectKeys === undefined
            ? "none"
            : this.#options.suspectKeys.installationId === installationId
              ? "applied"
              : "other-installation",
        keys: Object.freeze(
          [...this.#suspect].map(([keyId, entry]) =>
            Object.freeze({
              keyId,
              from: entry.from,
              recordId: entry.recordId,
              held: entry.held.size,
              relied: entry.relied.size,
              notRelied: entry.notRelied.size,
            }),
          ),
        ),
      }),
      assurance: Object.freeze({
        state,
        verifiedThrough:
          verified === null
            ? null
            : Object.freeze({
                seq: verified.seq.toString(),
                anchor: verified.anchor.label,
                kind: verified.anchor.kind,
                anchorAt: verified.at,
                independence: securityAuditAnchorIndependence(verified.anchor.kind),
              }),
        stretches: Object.freeze(stretches.map((stretch) => Object.freeze(stretch))),
      }),
    });
  }
}
