import { constants } from "node:fs";
import { lstat, open, readdir, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { MAIL_DOCUMENT_MAX_BYTES } from "./document.js";

/**
 * The mail directory's rules (ADR 0102 §10 hardening; ADR 0107, D2 and D8).
 *
 * The directory is owned by the API's user with mode 700, and holds at most three entries, each a
 * regular file owned by that user, mode 600, with one link and at most 16 KiB:
 *
 * - `mail.json`, the active document;
 * - `mail.json.pending`, one staged change;
 * - `.mail.json.next`, the temporary file every write passes through.
 *
 * Anything else is a fault, named by a fixed code and never by its content. Every read opens the file
 * with `O_NOFOLLOW` and checks it again through `fstat` on the open descriptor, so swapping a file
 * between the check and the read cannot redirect it.
 */

export const MAIL_DOCUMENT_FILE = "mail.json";
export const MAIL_PENDING_FILE = "mail.json.pending";
export const MAIL_NEXT_FILE = ".mail.json.next";
export const MAIL_DIRECTORY_ENTRIES = Object.freeze([
  MAIL_DOCUMENT_FILE,
  MAIL_PENDING_FILE,
  MAIL_NEXT_FILE,
] as const);
export type MailDirectoryEntry = (typeof MAIL_DIRECTORY_ENTRIES)[number];

export const MAIL_DIRECTORY_MODE = 0o700;
export const MAIL_FILE_MODE = 0o600;

/** Faults that stop the API from starting: unsafe files, never their content (ADR 0107, D3). */
export type MailDirectoryFaultCode =
  | "MAIL_DIRECTORY_PATH_INVALID"
  | "MAIL_DIRECTORY_MISSING"
  | "MAIL_DIRECTORY_NOT_DIRECTORY"
  | "MAIL_DIRECTORY_OWNER"
  | "MAIL_DIRECTORY_MODE"
  | "MAIL_DIRECTORY_UNEXPECTED_ENTRY"
  | "MAIL_DIRECTORY_UNREADABLE"
  | "MAIL_FILE_NOT_REGULAR"
  | "MAIL_FILE_OWNER"
  | "MAIL_FILE_MODE"
  | "MAIL_FILE_LINKS"
  | "MAIL_FILE_TOO_LARGE";

const faultMessages: Readonly<Record<MailDirectoryFaultCode, string>> = Object.freeze({
  MAIL_DIRECTORY_MISSING: "The mail directory does not exist.",
  MAIL_DIRECTORY_MODE: "The mail directory's mode is not 700.",
  MAIL_DIRECTORY_NOT_DIRECTORY: "The mail directory is not a directory.",
  MAIL_DIRECTORY_OWNER: "The mail directory is not owned by the API's user.",
  MAIL_DIRECTORY_PATH_INVALID:
    "EKKLESIA_MAIL_DIR must be an absolute, normalized path with no trailing slash.",
  MAIL_DIRECTORY_UNEXPECTED_ENTRY: "The mail directory holds an entry it should not.",
  MAIL_DIRECTORY_UNREADABLE: "The mail directory could not be read.",
  MAIL_FILE_LINKS: "A file in the mail directory has more than one link.",
  MAIL_FILE_MODE: "A file in the mail directory does not have mode 600.",
  MAIL_FILE_NOT_REGULAR: "An entry in the mail directory is not a regular file.",
  MAIL_FILE_OWNER: "A file in the mail directory is not owned by the API's user.",
  MAIL_FILE_TOO_LARGE: "A file in the mail directory is too large.",
});

/** A fixed code and message: no path, no name beyond the code's own words, no content. */
export class MailDirectoryError extends Error {
  readonly code: MailDirectoryFaultCode;

  constructor(code: MailDirectoryFaultCode) {
    super(faultMessages[code]);
    this.name = "MailDirectoryError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

/** The variable that names the mail directory inside the container (ADR 0107). */
export const MAIL_DIRECTORY_ENV = "EKKLESIA_MAIL_DIR";

/**
 * `EKKLESIA_MAIL_DIR`, validated: `undefined` when unset (Dashboard mail is not offered), otherwise an
 * absolute, already-normalized path. Anything else is refused rather than repaired, so the directory
 * the API checks is exactly the one the deployment named.
 */
export function resolveMailDirectorySetting(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    value.length === 0 ||
    value.length > 4096 ||
    !path.isAbsolute(value) ||
    path.normalize(value) !== value ||
    (value.length > 1 && value.endsWith("/")) ||
    value === "/" ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new MailDirectoryError("MAIL_DIRECTORY_PATH_INVALID");
  }
  return value;
}

export type MailDirectoryInspection =
  /** Holds nothing, and isn't prepared yet: the one state the startup exception covers (D8). */
  | { readonly kind: "uninitialized" }
  | { readonly kind: "fault"; readonly code: MailDirectoryFaultCode }
  | {
      readonly kind: "ready";
      readonly entries: Readonly<Record<MailDirectoryEntry, boolean>>;
      /** When `.mail.json.next` was last modified, if it exists: Doctor tells a write in progress from
       * a leftover by its age. */
      readonly nextModifiedAtMs?: number;
    };

export interface MailDirectoryOptions {
  /** The user the API runs as. Defaults to this process's. */
  readonly uid?: number;
}

function processUid(): number {
  return typeof process.getuid === "function" ? process.getuid() : -1;
}

function fileFault(
  stats: { isFile(): boolean; uid: number; mode: number; nlink: number; size: number },
  uid: number,
): MailDirectoryFaultCode | undefined {
  if (!stats.isFile()) {
    return "MAIL_FILE_NOT_REGULAR";
  }
  if (stats.uid !== uid) {
    return "MAIL_FILE_OWNER";
  }
  if ((stats.mode & 0o7777) !== MAIL_FILE_MODE) {
    return "MAIL_FILE_MODE";
  }
  if (stats.nlink !== 1) {
    return "MAIL_FILE_LINKS";
  }
  if (stats.size > MAIL_DOCUMENT_MAX_BYTES) {
    return "MAIL_FILE_TOO_LARGE";
  }
  return undefined;
}

/**
 * Inspects the directory without changing anything. Run at startup, on every read, and by Doctor.
 *
 * An empty directory that isn't yet owned by the API's user with mode 700 is `uninitialized`: Compose
 * creates exactly that when an upgrade skipped the installer (D8). It holds nothing, so the API may
 * start, but Dashboard mail stays off until it passes every check. The moment it holds anything, the
 * owner and mode rules apply in full.
 */
export async function inspectMailDirectory(
  directory: string,
  options: MailDirectoryOptions = {},
): Promise<MailDirectoryInspection> {
  const uid = options.uid ?? processUid();
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(directory);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      code: code === "ENOENT" ? "MAIL_DIRECTORY_MISSING" : "MAIL_DIRECTORY_UNREADABLE",
      kind: "fault",
    };
  }
  if (!stats.isDirectory()) {
    return { code: "MAIL_DIRECTORY_NOT_DIRECTORY", kind: "fault" };
  }
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    // An unreadable directory that may hold something: never treated as empty.
    return { code: "MAIL_DIRECTORY_UNREADABLE", kind: "fault" };
  }
  const prepared = stats.uid === uid && (stats.mode & 0o7777) === MAIL_DIRECTORY_MODE;
  if (names.length === 0 && !prepared) {
    return { kind: "uninitialized" };
  }
  if (stats.uid !== uid) {
    return { code: "MAIL_DIRECTORY_OWNER", kind: "fault" };
  }
  if ((stats.mode & 0o7777) !== MAIL_DIRECTORY_MODE) {
    return { code: "MAIL_DIRECTORY_MODE", kind: "fault" };
  }
  const entries: Record<MailDirectoryEntry, boolean> = {
    ".mail.json.next": false,
    "mail.json": false,
    "mail.json.pending": false,
  };
  let nextModifiedAtMs: number | undefined;
  for (const name of names) {
    if (!(MAIL_DIRECTORY_ENTRIES as readonly string[]).includes(name)) {
      return { code: "MAIL_DIRECTORY_UNEXPECTED_ENTRY", kind: "fault" };
    }
    let entry: Awaited<ReturnType<typeof lstat>>;
    try {
      entry = await lstat(path.join(directory, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        // Renamed or removed between listing and looking: a write finishing, not a fault.
        continue;
      }
      return { code: "MAIL_DIRECTORY_UNREADABLE", kind: "fault" };
    }
    const fault = fileFault(entry, uid);
    if (fault !== undefined) {
      return { code: fault, kind: "fault" };
    }
    entries[name as MailDirectoryEntry] = true;
    if (name === MAIL_NEXT_FILE) {
      nextModifiedAtMs = entry.mtimeMs;
    }
  }
  return {
    entries: Object.freeze(entries),
    kind: "ready",
    ...(nextModifiedAtMs === undefined ? {} : { nextModifiedAtMs }),
  };
}

/**
 * Reads one entry, or returns `undefined` when it doesn't exist. Opened with `O_NOFOLLOW` (a symbolic
 * link fails to open) and `O_NONBLOCK` (a FIFO can't stall the read), then checked through `fstat` on
 * the open descriptor before a byte is read.
 */
export async function readMailFile(
  directory: string,
  name: MailDirectoryEntry,
  options: MailDirectoryOptions = {},
): Promise<string | undefined> {
  const uid = options.uid ?? processUid();
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(
      path.join(directory, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return undefined;
    }
    if (code === "ELOOP") {
      throw new MailDirectoryError("MAIL_FILE_NOT_REGULAR");
    }
    throw new MailDirectoryError("MAIL_DIRECTORY_UNREADABLE");
  }
  try {
    const stats = await handle.stat();
    const fault = fileFault(stats, uid);
    if (fault !== undefined) {
      throw new MailDirectoryError(fault);
    }
    const buffer = Buffer.alloc(MAIL_DOCUMENT_MAX_BYTES + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) {
        break;
      }
      length += bytesRead;
      if (length > MAIL_DOCUMENT_MAX_BYTES) {
        throw new MailDirectoryError("MAIL_FILE_TOO_LARGE");
      }
    }
    return buffer.subarray(0, length).toString("utf8");
  } catch (error) {
    if (error instanceof MailDirectoryError) {
      throw error;
    }
    throw new MailDirectoryError("MAIL_DIRECTORY_UNREADABLE");
  } finally {
    await handle.close();
  }
}

/** Syncs the directory itself, so a rename or removal in it survives a machine crash. */
export async function syncMailDirectory(directory: string): Promise<void> {
  const handle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Writes one entry atomically: `.mail.json.next` is created exclusively with mode 600, written, synced,
 * renamed over `name`, and the directory synced. A crash leaves the old file or the new one, and at
 * worst a `.mail.json.next` that startup removes after its checks (D2). A failed write removes its own
 * temporary file before it reports the failure.
 */
export async function writeMailFile(
  directory: string,
  name: typeof MAIL_DOCUMENT_FILE | typeof MAIL_PENDING_FILE,
  contents: string,
  hooks: { readonly afterTemporarySynced?: () => Promise<void> } = {},
): Promise<void> {
  const next = path.join(directory, MAIL_NEXT_FILE);
  const handle = await open(
    next,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    MAIL_FILE_MODE,
  );
  let renamed = false;
  try {
    try {
      // The mode is set on the descriptor too, whatever the process umask made of it.
      await handle.chmod(MAIL_FILE_MODE);
      await handle.writeFile(contents, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await hooks.afterTemporarySynced?.();
    await rename(next, path.join(directory, name));
    renamed = true;
    await syncMailDirectory(directory);
  } catch (error) {
    if (!renamed) {
      await unlink(next).catch(() => undefined);
    }
    throw error;
  }
}

/**
 * Removes exactly one expected entry, and only after checking it is a regular file this user owns,
 * mode 600, with one link (Joey's D2 clarification: no broader cleanup). Returns whether it removed
 * anything; refuses, with the fault, an entry that fails a check.
 */
export async function removeMailFile(
  directory: string,
  name: MailDirectoryEntry,
  options: MailDirectoryOptions = {},
): Promise<boolean> {
  const uid = options.uid ?? processUid();
  const target = path.join(directory, name);
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw new MailDirectoryError("MAIL_DIRECTORY_UNREADABLE");
  }
  const fault = fileFault({ ...stats, isFile: () => stats.isFile(), size: 0 }, uid);
  if (fault !== undefined) {
    throw new MailDirectoryError(fault);
  }
  await unlink(target);
  await syncMailDirectory(directory);
  return true;
}
