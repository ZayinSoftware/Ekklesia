import { randomBytes } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import { join } from "node:path";
import {
  parseSecurityAuditAnchorFile,
  parseSecurityAuditPrintedAnchors,
  SECURITY_AUDIT_ANCHOR_FILE_MAX_BYTES,
  SECURITY_AUDIT_ANCHORS_FORMAT,
  SECURITY_AUDIT_PRINTED_ANCHOR,
  SECURITY_AUDIT_PRINTED_KEY,
  type SecurityAuditAnchorFile,
  SecurityAuditFormatError,
  serializeSecurityAuditAnchorFile,
} from "./checkpoint-format.js";

/**
 * The host's checkpoint file (ADR 0080 §6, *Anchors*), in the audit data directory
 * (`EKKLESIA_AUDIT_DIR`), which belongs outside the database's backup set.
 *
 * There is no transaction across PostgreSQL and the filesystem, so the order is fixed instead:
 * **the checkpoint commits in the database first, then the file is replaced.** A crash between the
 * two leaves the file one checkpoint behind, and the worker's next pass copies the missing,
 * verified checkpoints across. A file *ahead* of the database therefore never comes from a crash: it
 * is evidence that the database lost history, and it is kept.
 *
 * - **Atomic replacement.** A new file is written beside the old one under a unique temporary name,
 *   synced, renamed over it, and the directory synced. A reader sees the old file or the new one,
 *   never a part. A temporary file left by a crash is removed on the next start: the database
 *   already holds what it held.
 * - **Never overwritten with older evidence.** The worker writes only a file whose newest checkpoint
 *   is at least as new as the one on disk, and never replaces a file that disagrees with the
 *   database: such a file is **retained**, moved into `retained/` under a dated name, and Ekklesia
 *   never deletes anything there. Doctor and `pnpm audit:verify` keep reading retained files.
 * - **Bounded parsing.** A file is read through one descriptor opened without following a symbolic
 *   link, must be a regular file of at most 1 MiB, and must parse strictly.
 */

export const SECURITY_AUDIT_CHECKPOINT_FILE = "checkpoints.json";
/** The signing key's public half, which the audit worker writes beside the checkpoint file so that
 * Doctor and verification, which never see the private key's directory, can check signatures. */
export const SECURITY_AUDIT_PUBLIC_KEY_FILE = "signing-key.pub";
export const SECURITY_AUDIT_RETAINED_DIRECTORY = "retained";
/** The most retained files read back, newest first. */
export const SECURITY_AUDIT_RETAINED_FILES_READ = 64;

const temporaryPattern = /^\.(?:checkpoints\.json|signing-key\.pub)\.\d+\.[0-9a-f]{16}\.tmp$/u;
const retainedPattern =
  /^checkpoints-(restore-gap|unreadable|divergent)-\d{8}T\d{6}Z(?:-\d{1,3})?\.json$/u;

export type SecurityAuditAnchorFileRead =
  | { readonly status: "missing" }
  | { readonly status: "unreadable"; readonly code: string }
  | { readonly status: "ok"; readonly file: SecurityAuditAnchorFile };

/**
 * Reads one anchor input: an anchor file, or printed reference lines. Never throws for the file's
 * content or condition; a fixed code says what was wrong.
 */
export async function readSecurityAuditAnchorFile(
  path: string,
): Promise<SecurityAuditAnchorFileRead> {
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT") {
      return Object.freeze({ status: "missing" });
    }
    return Object.freeze({
      status: "unreadable",
      code: code === "ELOOP" ? "symbolic-link" : "cannot-open",
    });
  }
  let text: string;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      return Object.freeze({ status: "unreadable", code: "not-a-file" });
    }
    if (stat.size > SECURITY_AUDIT_ANCHOR_FILE_MAX_BYTES) {
      return Object.freeze({ status: "unreadable", code: "too-large" });
    }
    const buffer = Buffer.alloc(SECURITY_AUDIT_ANCHOR_FILE_MAX_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > SECURITY_AUDIT_ANCHOR_FILE_MAX_BYTES) {
      return Object.freeze({ status: "unreadable", code: "too-large" });
    }
    text = buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return Object.freeze({ status: "unreadable", code: "cannot-read" });
  } finally {
    await handle.close().catch(() => undefined);
  }
  try {
    const trimmed = text.trimStart();
    const file =
      trimmed.startsWith(SECURITY_AUDIT_PRINTED_ANCHOR) ||
      trimmed.startsWith(SECURITY_AUDIT_PRINTED_KEY) ||
      trimmed.startsWith("#")
        ? parseSecurityAuditPrintedAnchors(text)
        : parseSecurityAuditAnchorFile(text);
    return Object.freeze({ status: "ok", file });
  } catch (error) {
    return Object.freeze({
      status: "unreadable",
      code: error instanceof SecurityAuditFormatError ? error.code : "malformed",
    });
  }
}

async function syncDirectory(directory: string): Promise<void> {
  const handle = await fs.open(directory, constants.O_RDONLY);
  try {
    await handle.sync();
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** Removes temporary files a crash left behind. Never touches anything else. */
export async function removeStaleSecurityAuditTemporaryFiles(directory: string): Promise<number> {
  let entries: string[];
  try {
    entries = await fs.readdir(directory);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const entry of entries) {
    if (temporaryPattern.test(entry)) {
      await fs.unlink(join(directory, entry)).catch(() => undefined);
      removed += 1;
    }
  }
  return removed;
}

/**
 * Replaces the checkpoint file atomically with `file`, which must already have been checked to be
 * newer than, and consistent with, what the file held.
 */
export async function writeSecurityAuditCheckpointFile(
  directory: string,
  file: SecurityAuditAnchorFile,
): Promise<void> {
  const text = serializeSecurityAuditAnchorFile(file);
  const temporary = join(
    directory,
    `.${SECURITY_AUDIT_CHECKPOINT_FILE}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
  );
  const handle = await fs.open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o644,
  );
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await fs.unlink(temporary).catch(() => undefined);
    throw error;
  }
  await handle.close();
  try {
    await fs.rename(temporary, join(directory, SECURITY_AUDIT_CHECKPOINT_FILE));
  } catch (error) {
    await fs.unlink(temporary).catch(() => undefined);
    throw error;
  }
  await syncDirectory(directory);
}

/**
 * Writes the public key file atomically, unless it already holds exactly `pem`. Public material only:
 * the private key never reaches this directory.
 */
export async function writeSecurityAuditPublicKeyFile(
  directory: string,
  pem: string,
): Promise<void> {
  const target = join(directory, SECURITY_AUDIT_PUBLIC_KEY_FILE);
  try {
    if ((await fs.readFile(target, "utf8")) === pem) {
      return;
    }
  } catch {
    // Absent or unreadable: written below.
  }
  const temporary = join(
    directory,
    `.${SECURITY_AUDIT_PUBLIC_KEY_FILE}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
  );
  const handle = await fs.open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o644,
  );
  try {
    await handle.writeFile(pem, "utf8");
    await handle.sync();
  } finally {
    await handle.close().catch(() => undefined);
  }
  try {
    await fs.rename(temporary, target);
  } catch (error) {
    await fs.unlink(temporary).catch(() => undefined);
    throw error;
  }
  await syncDirectory(directory);
}

/** Where acknowledged restore gaps are marked on the host, one file per `audit.restore.detected`. */
export const SECURITY_AUDIT_ACKNOWLEDGED_DIRECTORY = "acknowledged";
/** The most marker files, and separately the most classification files, read from it. */
export const SECURITY_AUDIT_ACKNOWLEDGED_FILES_READ = 1_000;
const acknowledgementPattern =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/u;

/**
 * Marks a restore gap acknowledged **on this host** (`acknowledged/<record id>.json`). The audit worker
 * resumes checkpoints after a gap only when both this marker and the database's
 * `audit.gap.acknowledge` exist: a database row alone could be written by anyone holding the
 * database role, and a marker here only by someone who can write the audit directory, which the API
 * cannot. Created exclusively; an existing marker is kept.
 */
export async function writeSecurityAuditGapAcknowledgement(
  directory: string,
  recordId: string,
  content: { readonly reason: string; readonly acknowledgementId: string },
): Promise<void> {
  if (!acknowledgementPattern.test(`${recordId}.json`)) {
    throw new SecurityAuditFormatError("record-id-invalid");
  }
  const target = join(directory, SECURITY_AUDIT_ACKNOWLEDGED_DIRECTORY);
  await fs.mkdir(target, { recursive: true, mode: 0o755 });
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(
      join(target, `${recordId}.json`),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o644,
    );
  } catch (error) {
    if ((error as { code?: unknown }).code === "EEXIST") {
      return;
    }
    throw error;
  }
  try {
    await handle.writeFile(
      `${JSON.stringify({ recordId, reason: content.reason, acknowledgementId: content.acknowledgementId, at: new Date().toISOString() })}\n`,
      "utf8",
    );
    await handle.sync();
  } finally {
    await handle.close().catch(() => undefined);
  }
  await syncDirectory(target);
}

/**
 * The restore records acknowledged on this host, each with the `audit.gap.acknowledge` record its
 * marker names (at most 1 000 markers, each at most 4 KiB, are read). A marker that does not parse
 * names no record, and so acknowledges nothing.
 */
export async function readSecurityAuditGapAcknowledgements(
  directory: string,
): Promise<ReadonlyMap<string, string | null>> {
  const target = join(directory, SECURITY_AUDIT_ACKNOWLEDGED_DIRECTORY);
  let entries: string[];
  try {
    entries = await fs.readdir(target);
  } catch {
    return new Map();
  }
  const markers = new Map<string, string | null>();
  for (const entry of entries
    .filter((name) => acknowledgementPattern.test(name))
    .slice(0, SECURITY_AUDIT_ACKNOWLEDGED_FILES_READ)) {
    const match = acknowledgementPattern.exec(entry);
    if (match?.[1] === undefined) {
      continue;
    }
    let acknowledgementId: string | null = null;
    try {
      const handle = await fs.open(join(target, entry), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const buffer = Buffer.alloc(4_096);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const parsed = JSON.parse(buffer.subarray(0, bytesRead).toString("utf8")) as {
          acknowledgementId?: unknown;
        };
        if (
          typeof parsed.acknowledgementId === "string" &&
          acknowledgementPattern.test(`${parsed.acknowledgementId}.json`)
        ) {
          acknowledgementId = parsed.acknowledgementId;
        }
      } finally {
        await handle.close().catch(() => undefined);
      }
    } catch {
      acknowledgementId = null;
    }
    markers.set(match[1], acknowledgementId);
  }
  return markers;
}

/**
 * A restore gap's classification, recorded on this host for one acknowledgement (ADR 0102 §15,
 * slice S8a): `acknowledged/<record id>.<acknowledgement id>.json`. It is what tells Doctor that an
 * acknowledgement **was checked** against the gap's anchor, which a database reason or time alone
 * cannot: only someone who can write the audit directory, which the API cannot, can write it.
 * Written by `audit:acknowledge-gap` beside the marker, created exclusively, never replaced; each
 * acknowledgement has its own, so a later one can reclassify a gap. The worker never reads it.
 */
export interface SecurityAuditGapClassificationRecord {
  readonly recordId: string;
  readonly acknowledgementId: string;
  readonly reason: string;
  readonly result: "matches" | "no-overlap" | "disagrees";
  /** The anchor's newest checkpoint: the one the restore record names. */
  readonly anchor: { readonly seq: string; readonly at: string; readonly linkHash: string };
  readonly databaseHead: number;
  /** Checkpoints at or before the head compared with the database (`matches` only). */
  readonly compared: number;
  readonly comparedThrough: string | null;
  readonly at: string;
}

const classificationPattern =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/u;
const classificationResults = new Set(["matches", "no-overlap", "disagrees"]);

/** Records a gap's classification for one acknowledgement. Created exclusively; one already there
 * is kept. */
export async function writeSecurityAuditGapClassification(
  directory: string,
  record: Omit<SecurityAuditGapClassificationRecord, "at">,
): Promise<void> {
  const name = `${record.recordId}.${record.acknowledgementId}.json`;
  if (!classificationPattern.test(name) || !classificationResults.has(record.result)) {
    throw new SecurityAuditFormatError("record-id-invalid");
  }
  const target = join(directory, SECURITY_AUDIT_ACKNOWLEDGED_DIRECTORY);
  await fs.mkdir(target, { recursive: true, mode: 0o755 });
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(
      join(target, name),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o644,
    );
  } catch (error) {
    if ((error as { code?: unknown }).code === "EEXIST") {
      return;
    }
    throw error;
  }
  try {
    await handle.writeFile(
      `${JSON.stringify({ version: 1, ...record, at: new Date().toISOString() })}\n`,
      "utf8",
    );
    await handle.sync();
  } finally {
    await handle.close().catch(() => undefined);
  }
  await syncDirectory(target);
}

function parseClassification(
  text: string,
  recordId: string,
  acknowledgementId: string,
): SecurityAuditGapClassificationRecord | undefined {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const anchor = parsed.anchor as Record<string, unknown> | null | undefined;
  const count = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  if (
    parsed.version !== 1 ||
    parsed.recordId !== recordId ||
    parsed.acknowledgementId !== acknowledgementId ||
    typeof parsed.reason !== "string" ||
    !/^[a-z-]{1,40}$/u.test(parsed.reason) ||
    typeof parsed.result !== "string" ||
    !classificationResults.has(parsed.result) ||
    typeof anchor !== "object" ||
    anchor === null ||
    typeof anchor.seq !== "string" ||
    !/^[0-9]{1,19}$/u.test(anchor.seq) ||
    typeof anchor.at !== "string" ||
    !/^[0-9T:.Z-]{1,40}$/u.test(anchor.at) ||
    typeof anchor.linkHash !== "string" ||
    !/^[0-9a-f]{64}$/u.test(anchor.linkHash) ||
    !count(parsed.databaseHead) ||
    !count(parsed.compared) ||
    !(
      parsed.comparedThrough === null ||
      (typeof parsed.comparedThrough === "string" && /^[0-9]{1,19}$/u.test(parsed.comparedThrough))
    ) ||
    typeof parsed.at !== "string" ||
    !/^[0-9T:.Z-]{1,40}$/u.test(parsed.at)
  ) {
    return undefined;
  }
  return Object.freeze({
    recordId,
    acknowledgementId,
    reason: parsed.reason,
    result: parsed.result as SecurityAuditGapClassificationRecord["result"],
    anchor: Object.freeze({ seq: anchor.seq, at: anchor.at, linkHash: anchor.linkHash }),
    databaseHead: parsed.databaseHead as number,
    compared: parsed.compared as number,
    comparedThrough: parsed.comparedThrough as string | null,
    at: parsed.at,
  });
}

/** The classifications recorded on this host, as Doctor reads them. */
export interface SecurityAuditGapClassificationsRead {
  /** By restore record: every classification that parsed and names, in its content, the record and
   * acknowledgement its file name does. */
  readonly byRecord: ReadonlyMap<string, readonly SecurityAuditGapClassificationRecord[]>;
  /** By restore record: how many of its classification files could not be read or did not parse.
   * Such a file might record a disagreement, so Doctor counts it against the gap. */
  readonly unreadable: ReadonlyMap<string, number>;
  /** More marker or classification files exist than are read: one left unread might record a
   * disagreement, so none may count as checked. */
  readonly truncated: boolean;
  /** The directory exists but could not be listed (permissions, not a directory, an I/O error): what
   * it holds is unknown, so none may count as checked. An absent directory is not this: it simply
   * holds nothing yet. */
  readonly unavailable: boolean;
}

/**
 * The classifications recorded on this host (at most `SECURITY_AUDIT_ACKNOWLEDGED_FILES_READ` files,
 * each at most 4 KiB). It never filters by acknowledgement: which of a gap's acknowledgements count
 * is Doctor's to decide, and a recorded disagreement must reach it whatever acknowledgement names it.
 */
export async function readSecurityAuditGapClassifications(
  directory: string,
): Promise<SecurityAuditGapClassificationsRead> {
  const target = join(directory, SECURITY_AUDIT_ACKNOWLEDGED_DIRECTORY);
  let entries: string[];
  try {
    entries = await fs.readdir(target);
  } catch (error) {
    // Absent: no acknowledgement was ever marked here. Anything else is unexpected, and fails closed.
    const absent = (error as { code?: unknown }).code === "ENOENT";
    return { byRecord: new Map(), unreadable: new Map(), truncated: false, unavailable: !absent };
  }
  const named = entries.filter((name) => classificationPattern.test(name));
  const markers = entries.filter((name) => acknowledgementPattern.test(name)).length;
  const found = new Map<string, SecurityAuditGapClassificationRecord[]>();
  const unreadable = new Map<string, number>();
  for (const entry of named.slice(0, SECURITY_AUDIT_ACKNOWLEDGED_FILES_READ)) {
    const match = classificationPattern.exec(entry);
    if (match?.[1] === undefined || match[2] === undefined) {
      continue;
    }
    let record: SecurityAuditGapClassificationRecord | undefined;
    try {
      const handle = await fs.open(join(target, entry), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const buffer = Buffer.alloc(4_096);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        record = parseClassification(
          buffer.subarray(0, bytesRead).toString("utf8"),
          match[1],
          match[2],
        );
      } finally {
        await handle.close().catch(() => undefined);
      }
    } catch {
      record = undefined;
    }
    if (record === undefined) {
      unreadable.set(match[1], (unreadable.get(match[1]) ?? 0) + 1);
    } else {
      found.set(match[1], [...(found.get(match[1]) ?? []), record]);
    }
  }
  return {
    byRecord: found,
    unreadable,
    truncated:
      named.length > SECURITY_AUDIT_ACKNOWLEDGED_FILES_READ ||
      markers > SECURITY_AUDIT_ACKNOWLEDGED_FILES_READ,
    unavailable: false,
  };
}

const compactTime = (date: Date) =>
  date
    .toISOString()
    .replace(/[-:]/gu, "")
    .replace(/\.\d{3}Z$/u, "Z");

/**
 * Moves the current checkpoint file into `retained/`, under a dated name that says why. Nothing is
 * deleted or overwritten: a name already taken gets a numeric suffix. Returns the retained file's
 * base name, or null when there was no file to retain.
 */
export async function retainSecurityAuditCheckpointFile(
  directory: string,
  reason: "restore-gap" | "unreadable" | "divergent",
  now: Date = new Date(),
): Promise<string | null> {
  const source = join(directory, SECURITY_AUDIT_CHECKPOINT_FILE);
  try {
    await fs.lstat(source);
  } catch {
    return null;
  }
  const retained = join(directory, SECURITY_AUDIT_RETAINED_DIRECTORY);
  await fs.mkdir(retained, { recursive: true, mode: 0o755 });
  const stem = `checkpoints-${reason}-${compactTime(now)}`;
  for (let attempt = 0; attempt < 1_000; attempt += 1) {
    const name = attempt === 0 ? `${stem}.json` : `${stem}-${attempt}.json`;
    const target = join(retained, name);
    try {
      // `link` refuses an existing name, so nothing retained is ever replaced; the unlink then
      // removes only the current file's other name.
      await fs.link(source, target);
    } catch (error) {
      if ((error as { code?: unknown }).code === "EEXIST") {
        continue;
      }
      throw error;
    }
    await fs.unlink(source);
    await syncDirectory(retained);
    await syncDirectory(directory);
    return name;
  }
  throw new Error("No name is free for the retained checkpoint file.");
}

export interface SecurityAuditRetainedFile {
  readonly name: string;
  readonly read: SecurityAuditAnchorFileRead;
}

/** The retained files, newest name first, at most `SECURITY_AUDIT_RETAINED_FILES_READ`. */
export async function readRetainedSecurityAuditCheckpointFiles(
  directory: string,
): Promise<readonly SecurityAuditRetainedFile[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(join(directory, SECURITY_AUDIT_RETAINED_DIRECTORY));
  } catch {
    return [];
  }
  const names = entries
    .filter((entry) => retainedPattern.test(entry))
    .sort()
    .reverse()
    .slice(0, SECURITY_AUDIT_RETAINED_FILES_READ);
  const files: SecurityAuditRetainedFile[] = [];
  for (const name of names) {
    files.push(
      Object.freeze({
        name,
        read: await readSecurityAuditAnchorFile(
          join(directory, SECURITY_AUDIT_RETAINED_DIRECTORY, name),
        ),
      }),
    );
  }
  return Object.freeze(files);
}

/** Whether `text` looks like an anchor file rather than an export or printed lines. */
export function looksLikeSecurityAuditAnchorFile(text: string): boolean {
  return text.trimStart().startsWith("{") && text.includes(SECURITY_AUDIT_ANCHORS_FORMAT);
}
