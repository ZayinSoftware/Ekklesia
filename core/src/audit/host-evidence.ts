import { basename, isAbsolute, join, relative, resolve } from "node:path";
import type {
  SecurityAuditAnchor,
  SecurityAuditAnchorKind,
  SecurityAuditTrustedKey,
} from "./assurance.js";
import {
  readRetainedSecurityAuditCheckpointFiles,
  readSecurityAuditAnchorFile,
  readSecurityAuditGapAcknowledgements,
  readSecurityAuditGapClassifications,
  SECURITY_AUDIT_CHECKPOINT_FILE,
  type SecurityAuditAnchorFileRead,
  type SecurityAuditGapClassificationsRead,
  type SecurityAuditRetainedFile,
} from "./checkpoint-file.js";
import { isSecurityAuditSigningKeyError, loadSecurityAuditPublicKey } from "./signing-key.js";
import { readSecurityAuditSuspectKeys, type SecurityAuditSuspectKeysRead } from "./suspect-keys.js";

/**
 * The evidence a host holds outside the database (ADR 0080 §6), as Doctor and `pnpm audit:verify`
 * read it. Both run where module code may load (`migrate`), so they read **public** material only:
 *
 * - `EKKLESIA_AUDIT_DIR`: the audit data directory, mounted read-only for them. Its checkpoint file,
 *   and every file the worker retained, are anchors **on this server only**.
 * - `EKKLESIA_AUDIT_PUBLIC_KEY_FILE`: the signing key's public half, created beside the private key.
 *   It is trusted because it came from the host, never from the database.
 * - The audit directory's `suspect-keys.json`: the keys recorded as suspected exposed, applied to
 *   every verification here (slice S12-2).
 *
 * Both come from `loadHostConfiguration` (`HostAuditEvidenceInput`); this module reads no environment.
 * The private key (`EKKLESIA_AUDIT_SIGNING_KEY_FILE`) is read only by the audit worker, never here.
 */

export const SECURITY_AUDIT_DIR_ENV = "EKKLESIA_AUDIT_DIR";
export const SECURITY_AUDIT_PUBLIC_KEY_ENV = "EKKLESIA_AUDIT_PUBLIC_KEY_FILE";
export const SECURITY_AUDIT_SIGNING_KEY_ENV = "EKKLESIA_AUDIT_SIGNING_KEY_FILE";

export type SecurityAuditPublicKeyStatus =
  | { readonly status: "not-configured" }
  | { readonly status: "invalid"; readonly code: string }
  | { readonly status: "ok"; readonly keyId: string; readonly rawPublicKey: Buffer };

export interface SecurityAuditHostEvidence {
  /** Whether `EKKLESIA_AUDIT_DIR` is set. */
  readonly configured: boolean;
  /** The checkpoint file, or null when no directory is configured. */
  readonly file: SecurityAuditAnchorFileRead | null;
  readonly retained: readonly SecurityAuditRetainedFile[];
  readonly publicKey: SecurityAuditPublicKeyStatus;
  /** The anchors the readable files give. */
  readonly anchors: readonly SecurityAuditAnchor[];
  /** The keys trusted from the host: its public key file. */
  readonly trustedKeys: readonly SecurityAuditTrustedKey[];
  /** Restore records acknowledged on this host (`acknowledged/`), each with the acknowledgement
   * record its marker names. */
  readonly acknowledged: ReadonlyMap<string, string | null>;
  /** Classifications recorded on this host when acknowledgements were made (ADR 0102 §15): what
   * tells Doctor an acknowledgement was checked, and what it found. */
  readonly classifications: SecurityAuditGapClassificationsRead;
  /** The suspect-key marker (`suspect-keys.json`, slice S12-2): which signing keys are suspected
   * exposed, and their checkpoints that evidence from before then held. */
  readonly suspectKeys: SecurityAuditSuspectKeysRead;
}

function configuredPath(value: string | undefined): string | undefined {
  if (typeof value !== "string" || value.trim() === "") {
    return undefined;
  }
  return resolve(value.trim());
}

/** Reads the host's evidence. Never throws for a file's condition; each is reported as found. */
export async function readSecurityAuditHostEvidence(input: {
  readonly directory?: string | undefined;
  readonly publicKeyFile?: string | undefined;
}): Promise<SecurityAuditHostEvidence> {
  const directory = configuredPath(input.directory);
  const publicKeyPath = configuredPath(input.publicKeyFile);

  let publicKey: SecurityAuditPublicKeyStatus = Object.freeze({ status: "not-configured" });
  if (publicKeyPath !== undefined) {
    try {
      const loaded = await loadSecurityAuditPublicKey(publicKeyPath);
      publicKey = Object.freeze({
        status: "ok",
        keyId: loaded.keyId,
        rawPublicKey: loaded.rawPublicKey,
      });
    } catch (error) {
      publicKey = Object.freeze({
        status: "invalid",
        code: isSecurityAuditSigningKeyError(error) ? error.code : "AUDIT_PUBLIC_KEY_INVALID",
      });
    }
  }
  const trustedKeys: SecurityAuditTrustedKey[] =
    publicKey.status === "ok"
      ? [
          {
            keyId: publicKey.keyId,
            publicKey: publicKey.rawPublicKey,
            source: "host-public-key-file",
            label: "this server's public key file",
          },
        ]
      : [];

  if (directory === undefined) {
    return Object.freeze({
      configured: false,
      file: null,
      retained: Object.freeze([]),
      publicKey,
      anchors: Object.freeze([]),
      trustedKeys: Object.freeze(trustedKeys),
      acknowledged: new Map<string, string | null>(),
      classifications: {
        byRecord: new Map(),
        unreadable: new Map(),
        truncated: false,
        unavailable: false,
      },
      suspectKeys: Object.freeze({ status: "not-configured" }),
    });
  }
  const file = await readSecurityAuditAnchorFile(join(directory, SECURITY_AUDIT_CHECKPOINT_FILE));
  const retained = await readRetainedSecurityAuditCheckpointFiles(directory);
  const anchors: SecurityAuditAnchor[] = [];
  if (file.status === "ok") {
    anchors.push({
      label: `this server's ${SECURITY_AUDIT_CHECKPOINT_FILE}`,
      kind: "host-checkpoint-file",
      file: file.file,
    });
  }
  for (const entry of retained) {
    if (entry.read.status === "ok") {
      anchors.push({
        label: `retained/${entry.name}`,
        kind: "host-retained-checkpoint-file",
        file: entry.read.file,
      });
    }
  }
  return Object.freeze({
    configured: true,
    file,
    retained,
    publicKey,
    anchors: Object.freeze(anchors),
    trustedKeys: Object.freeze(trustedKeys),
    acknowledged: await readSecurityAuditGapAcknowledgements(directory),
    classifications: await readSecurityAuditGapClassifications(directory),
    suspectKeys: await readSecurityAuditSuspectKeys(directory),
  });
}

/**
 * The kind of an anchor an operator supplied with `--anchors`, by its content and where it lies: a
 * file inside the host's audit directory is the host's own, never independent of the host.
 */
export function suppliedAnchorKind(
  path: string,
  content: "anchor-file" | "export" | "printed",
  auditDirectory: string | undefined,
): SecurityAuditAnchorKind {
  if (auditDirectory !== undefined) {
    const inside = relative(resolve(auditDirectory), resolve(path));
    if (inside !== "" && !inside.startsWith("..") && !isAbsolute(inside)) {
      return inside.startsWith("retained")
        ? "host-retained-checkpoint-file"
        : "host-checkpoint-file";
    }
  }
  return content === "export"
    ? "export"
    : content === "printed"
      ? "printed-reference"
      : "checkpoint-file-copy";
}

/** A label for a supplied file: its base name only, never a full path (sanitized for reports). */
export function suppliedAnchorLabel(path: string): string {
  return basename(path)
    .slice(0, 80)
    .replace(/[^A-Za-z0-9._-]/gu, "?");
}
