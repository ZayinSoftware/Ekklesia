import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { SECURITY_AUDIT_PUBLIC_KEY_FILE } from "../audit/checkpoint-file.js";
import {
  compareSecurityAuditCheckpoints,
  formatSecurityAuditCheckpointTime,
  type SecurityAuditCheckpoint,
  securityAuditSigningKeyId,
  verifySecurityAuditCheckpointSignature,
} from "../audit/checkpoint-format.js";
import { isSecurityAuditError } from "../audit/errors.js";
import { readSecurityAuditHostEvidence, SECURITY_AUDIT_DIR_ENV } from "../audit/host-evidence.js";
import { recordSecurityAuditSuspectKey } from "../audit/operations.js";
import { loadSecurityAuditPublicKey } from "../audit/signing-key.js";
import { loadSuppliedEvidence } from "../audit/supplied-evidence.js";
import {
  readSecurityAuditSuspectKeys,
  SECURITY_AUDIT_SUSPECT_KEY_MAX_HELD,
  SECURITY_AUDIT_SUSPECT_KEYS_MAX_KEYS,
  type SecurityAuditSuspectKey,
  securityAuditCheckpointIdentity,
  writeSecurityAuditSuspectKeys,
} from "../audit/suspect-keys.js";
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
 * `pnpm audit:suspect-key -- --key <fingerprint> --from <time> --evidence <file>… --operator <label>`
 * (ADR 0080 A8's necessary part, as ADR 0102 §15 and decision C2 decide it; slice S12-2). Records a
 * signing key's suspected exposure from a time *T*, after it was replaced in a compromise recovery.
 *
 * **The evidence** is independently retained copies of the key's checkpoints from before *T*, which
 * the key's holder could not have written: the anchors copies in a backup share snapshot taken
 * before *T* (or the offsite copy's version from before *T*), a printed reference, or an export a
 * reviewer kept.
 * Each is read here once, through one descriptor, and its SHA-256 taken from the very bytes that
 * were parsed; every checkpoint of the key in it is checked against the key's public half. One with a failing signature, or one made at or after *T* (so the file is not
 * from before *T*, or *T* is wrong), refuses the whole command, recording nothing. Without evidence,
 * none of the key's checkpoints is relied on.
 *
 * It runs **in the audit service**, which alone writes the audit directory: it appends
 * `audit.signing-key.suspect`, and before that commits writes the marker, `suspect-keys.json`, which is
 * what `pnpm audit:verify` and Doctor apply. The marker is read again, merged and replaced under a
 * lock the record's transaction holds to commit, so overlapping runs never lose an entry. A record in
 * the database alone counts for nothing. It
 * refuses the key this server signs with: replace the key first. Marking a key again replaces its
 * entry, with the new evidence.
 */

const usage =
  "Usage: pnpm audit:suspect-key -- --key <fingerprint> --from <time> --operator <label> [--evidence <file>…] [--public-key <file>…]";

/** The key's public half, raw, from the first source here that carries it. */
function rawPublicKey(
  keyId: string,
  sources: readonly { readonly keyId: string; readonly publicKey: Buffer }[],
): Buffer | undefined {
  return sources.find(
    (source) => source.keyId === keyId && securityAuditSigningKeyId(source.publicKey) === keyId,
  )?.publicKey;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let keyId: string;
  let from: string;
  let label: string;
  let evidencePaths: readonly string[];
  let publicKeyPaths: readonly string[];
  try {
    const parsed = parseAuditArguments(argv, {
      values: ["--key", "--from", "--operator"],
      multi: ["--evidence", "--public-key"],
    });
    label = requireOperatorLabel(parsed);
    evidencePaths = parsed.values.get("--evidence") ?? [];
    publicKeyPaths = parsed.values.get("--public-key") ?? [];
    const key = singleValue(parsed, "--key")?.replace(/[\s:]/gu, "").toLowerCase();
    if (key === undefined || !/^[0-9a-f]{64}$/u.test(key)) {
      throw new AuditCommandUsageError(
        "--key <fingerprint> is required: the replaced signing key's 64-character fingerprint.",
      );
    }
    const given = singleValue(parsed, "--from");
    const time = given === undefined ? Number.NaN : Date.parse(given);
    if (
      given === undefined ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/u.test(given) ||
      Number.isNaN(time)
    ) {
      throw new AuditCommandUsageError(
        "--from <time> is required: when the key's exposure is first suspected, as an ISO 8601 time with its zone (2026-12-01T09:30Z, say).",
      );
    }
    if (time > Date.now()) {
      throw new AuditCommandUsageError("--from is in the future.");
    }
    keyId = key;
    from = formatSecurityAuditCheckpointTime(new Date(time));
  } catch (error) {
    if (error instanceof AuditCommandUsageError) {
      console.error(error.message);
      console.error(usage);
      return 64;
    }
    throw error;
  }

  const configuration = loadHostConfiguration(process.env).audit;
  const directory = configuration.directory?.trim() || undefined;
  if (directory === undefined) {
    console.error(
      "EKKLESIA_AUDIT_DIR is not set here, so the marker cannot be written. Run this command in the audit service (docker compose run --rm --no-deps audit node core/dist/cli/audit-suspect-key.js …). Nothing was recorded.",
    );
    return 1;
  }
  const host = await readSecurityAuditHostEvidence(configuration);
  if (host.suspectKeys.status === "unreadable") {
    console.error(
      `The audit directory's suspect-key marker cannot be read (${host.suspectKeys.code}); writing a new one would lose what it holds. Restore it from the audit directory's backup first. Nothing was recorded.`,
    );
    return 1;
  }
  // The key this server signs with is never marked: every checkpoint from now on would prove nothing.
  const inUse = new Set<string>();
  if (host.publicKey.status === "ok") {
    inUse.add(host.publicKey.keyId);
  }
  try {
    inUse.add(
      (await loadSecurityAuditPublicKey(join(directory, SECURITY_AUDIT_PUBLIC_KEY_FILE))).keyId,
    );
  } catch {
    // No public key beside the checkpoint file: the worker has not signed with a key here.
  }
  if (inUse.has(keyId)) {
    console.error(
      `Key ${keyId} is the key this server signs with. Replace the signing key first, so that the audit worker signs only with the new one; then mark the old one. Nothing was recorded.`,
    );
    return 1;
  }

  const supplied = await loadSuppliedEvidence({
    anchorPaths: evidencePaths,
    // Each file's digest, from the one pass that parses it: an export is read to its end for it.
    digests: true,
    publicKeyPaths,
    auditDirectory: directory,
  });
  if (supplied.problems.length > 0) {
    for (const problem of supplied.problems) {
      console.error(`  Cannot be used: ${problem.label} (${problem.code}).`);
    }
    console.error(
      "Every evidence file and public key given must be readable. Nothing was recorded.",
    );
    return 1;
  }
  const publicKey = rawPublicKey(keyId, [
    ...supplied.trustedKeys.map((key) => ({ keyId: key.keyId, publicKey: key.publicKey })),
    ...[...host.anchors, ...supplied.anchors].flatMap((anchor) =>
      anchor.file.signingKeys.map((key) => ({
        keyId: key.keyId,
        publicKey: Buffer.from(key.publicKey, "base64"),
      })),
    ),
  ]);
  if (publicKey === undefined) {
    console.error(
      `Key ${keyId}'s public half is in no checkpoint file here or given, so its checkpoints cannot be checked. Give it with --public-key (the audit directory's signing-key.pub from before the key was replaced, say). Nothing was recorded.`,
    );
    return 1;
  }

  const connection = ((): SealerConnection | undefined => {
    try {
      return resolveSealerConnection(process.env);
    } catch (error) {
      console.error(
        error instanceof SealerConnectionError
          ? error.message
          : "The audit service's database connection is not configured correctly.",
      );
      return undefined;
    }
  })();
  if (connection === undefined) {
    return 1;
  }
  const transport = resolveExecutableDatabaseTransport(connection.databaseUrl);
  const { pool, close } = createValidatedPostgresPool(connection.databaseUrl, {
    connectionTimeoutMs: 10_000,
    operationTimeoutMs: 60_000,
    transport,
  });
  try {
    const session = await pool.connect();
    let installationId: string | undefined;
    try {
      await verifySealerSession(
        { query: (text, values) => session.query(text, values) },
        connection,
      );
      const row = await session.query<{ id: string }>(
        `SELECT installation_id::text AS id FROM "ekklesia_core_installation" WHERE id = 'singleton'`,
      );
      installationId = row.rows[0]?.id;
    } catch (error) {
      if (error instanceof SealerConnectionError) {
        console.error(error.message);
        return 1;
      }
      throw error;
    } finally {
      session.release();
    }
    if (installationId === undefined) {
      console.error("The installation's identity could not be read. Nothing was recorded.");
      return 1;
    }
    const existing = host.suspectKeys.status === "ok" ? host.suspectKeys.file : undefined;
    if (existing !== undefined && existing.installationId !== installationId) {
      console.error(
        "The audit directory's suspect-key marker belongs to another installation. Nothing was recorded.",
      );
      return 1;
    }

    // Each evidence file: its digest, and every checkpoint of the key it holds, checked.
    const held = new Map<string, SecurityAuditCheckpoint>();
    const evidence: { label: string; sha256: string; checkpoints: number }[] = [];
    for (const [index, anchor] of supplied.anchors.entries()) {
      // The digest of the very bytes this evidence was parsed from: the path is not read again.
      const sha256 = supplied.anchorDigests?.[index];
      if (sha256 === undefined) {
        console.error(`${anchor.label} could not be read. Nothing was recorded.`);
        return 1;
      }
      if (anchor.file.installationId !== installationId) {
        console.error(`${anchor.label} belongs to another installation. Nothing was recorded.`);
        return 1;
      }
      const mine = anchor.file.checkpoints.filter((checkpoint) => checkpoint.keyId === keyId);
      for (const checkpoint of mine) {
        if (!verifySecurityAuditCheckpointSignature(installationId, checkpoint, publicKey)) {
          console.error(
            `${anchor.label} holds a checkpoint at sequence ${checkpoint.seq} whose signature fails against key ${keyId}: it is not evidence of that key's checkpoints. Nothing was recorded.`,
          );
          return 1;
        }
        if (checkpoint.at >= from) {
          console.error(
            `${anchor.label} holds a checkpoint of the key made at ${checkpoint.at}, not before ${from}: the file was not kept from before then, or the time is wrong. Nothing was recorded.`,
          );
          return 1;
        }
        held.set(securityAuditCheckpointIdentity(checkpoint), checkpoint);
      }
      evidence.push({ label: anchor.label, sha256, checkpoints: mine.length });
    }
    if (evidence.length > 16) {
      console.error("At most 16 evidence files can be given. Nothing was recorded.");
      return 1;
    }
    if (held.size > SECURITY_AUDIT_SUSPECT_KEY_MAX_HELD) {
      console.error(
        `The evidence holds more than ${SECURITY_AUDIT_SUSPECT_KEY_MAX_HELD} of the key's checkpoints. Nothing was recorded.`,
      );
      return 1;
    }
    const tooMany = `The marker already names ${SECURITY_AUDIT_SUSPECT_KEYS_MAX_KEYS} keys. Nothing was recorded.`;
    if (
      (existing?.keys ?? []).filter((key) => key.keyId !== keyId).length + 1 >
      SECURITY_AUDIT_SUSPECT_KEYS_MAX_KEYS
    ) {
      console.error(tooMany);
      return 1;
    }
    const heldCheckpoints = [...held.values()].sort(compareSecurityAuditCheckpoints);
    let replaced: SecurityAuditSuspectKey | undefined;
    let refusal: string | undefined;
    let recordId: string;
    try {
      recordId = await recordSecurityAuditSuspectKey(pool, {
        keyId,
        from,
        evidence: evidence.length,
        held: heldCheckpoints.length,
        operator: { label, systemUser: operatingSystemUser() },
        // The marker, on this host, before the record commits: if it cannot be written, nothing is.
        // This runs under the marker's lock, held to commit: the marker is read again here, as it
        // is now, and this key's entry merged into it, so another run's entry is never lost.
        beforeCommit: async (id) => {
          const current = await readSecurityAuditSuspectKeys(directory);
          if (current.status === "unreadable") {
            refusal = `The audit directory's suspect-key marker cannot be read (${current.code}); writing a new one would lose what it holds. Restore it from the audit directory's backup first. Nothing was recorded.`;
            throw new Error(refusal);
          }
          const marker = current.status === "ok" ? current.file : undefined;
          if (marker !== undefined && marker.installationId !== installationId) {
            refusal =
              "The audit directory's suspect-key marker belongs to another installation. Nothing was recorded.";
            throw new Error(refusal);
          }
          const others = (marker?.keys ?? []).filter((key) => key.keyId !== keyId);
          if (others.length + 1 > SECURITY_AUDIT_SUSPECT_KEYS_MAX_KEYS) {
            refusal = tooMany;
            throw new Error(refusal);
          }
          replaced = marker?.keys.find((key) => key.keyId === keyId);
          const entry: SecurityAuditSuspectKey = {
            keyId,
            from,
            recordId: id,
            markedAt: formatSecurityAuditCheckpointTime(new Date()),
            evidence,
            held: heldCheckpoints,
          };
          await writeSecurityAuditSuspectKeys(directory, {
            installationId,
            keys: [...others, entry],
          });
        },
      });
    } catch (error) {
      if (refusal !== undefined) {
        console.error(refusal);
        return 1;
      }
      throw error;
    }
    console.log(
      `Recorded audit.signing-key.suspect ${recordId} for key ${keyId}, suspected exposed from ${from}.`,
    );
    console.log(
      `  Marked on this host (${SECURITY_AUDIT_DIR_ENV}/suspect-keys.json)${replaced === undefined ? "" : `, replacing the marker of audit.signing-key.suspect ${replaced.recordId}`}.`,
    );
    for (const file of evidence) {
      console.log(
        `  Evidence ${file.label} (SHA-256 ${file.sha256}): ${file.checkpoints} of the key's checkpoints.`,
      );
    }
    console.log(
      heldCheckpoints.length === 0
        ? "  No checkpoint of the key is held by evidence: none of them is relied on from now on."
        : `  ${heldCheckpoints.length} of the key's checkpoints are held by evidence from before then: pnpm audit:verify and Doctor rely on those alone. Any other the key signed proves nothing, whatever time it carries.`,
    );
    return 0;
  } catch (error) {
    console.error(
      isSecurityAuditError(error) ? error.message : "The suspect key could not be recorded.",
    );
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
