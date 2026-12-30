import { createHash, randomBytes } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { formatLedgerLines, LEDGER_HEADER, type LedgerEntry } from "./ledger-format.js";
import {
  assertEncryptionKeyDirectory,
  EncryptionKeyFileError,
  isPrivate,
  parseEncryptionKeyDirectory,
  ROOT_KEY_FILE_MODE,
  syncDirectory,
} from "./root-key-file.js";

/**
 * The destroyed-key ledger's primary copy (ADR 0081 §9): `destroyed-keys.ledger`, beside the root key
 * in the host's key directory, so that no restore of the database takes it back in time.
 *
 * - **Append-only.** An entry is written after the last one and flushed to disk before the key it
 *   names is erased. The file is never shortened, except to drop a last line whose writing was cut
 *   short, on whose account nothing was destroyed.
 * - **Never deleted.** A file that is damaged or altered, or that an operator replaces, is kept beside
 *   the new one under a dated name.
 * - **One writer at a time.** The caller holds the ledger's database lock (`ledger-store.ts`).
 * - **Nothing is written after what nobody checked.** Whoever appends says what was verified, by its
 *   hash, and the file is read and compared again before a byte is written.
 */
export const LEDGER_FILE = "destroyed-keys.ledger";
/** Room for more than a million entries. */
export const LEDGER_FILE_MAX_BYTES = 512 * 1024 * 1024;

/** What a ledger's file holds, not checked yet (`parseLedger`). A ledger is ASCII, and every byte is
 * one character here, so any other content fails to parse. */
export type LedgerFileRead =
  | { readonly state: "missing" }
  | { readonly state: "present"; readonly text: string };

const MISSING = Object.freeze({ state: "missing" } as const);

/** What was verified of a ledger's file: its first `bytes` bytes, by their SHA-256. A length alone would
 * not show that something in it changed. */
export interface LedgerFileMark {
  readonly bytes: number;
  readonly digest: string;
}

function markOf(...parts: readonly Buffer[]): LedgerFileMark {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return Object.freeze({
    bytes: parts.reduce((sum, part) => sum + part.length, 0),
    digest: hash.digest("hex"),
  });
}

/** The mark of a text `read` gave, or of its first `bytes` bytes. */
export function ledgerFileMark(text: string, bytes = text.length): LedgerFileMark {
  return markOf(Buffer.from(text.slice(0, bytes), "latin1"));
}

/** Reads one ledger file. `any` accepts a file another user owns: a copy an operator supplies, which
 * only its seals vouch for. */
export async function readLedgerFile(
  file: string,
  options: { readonly any?: boolean } = {},
): Promise<LedgerFileRead> {
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT") return MISSING;
    throw new EncryptionKeyFileError(
      code === "ELOOP" ? "ENCRYPTION_LEDGER_UNSAFE" : "ENCRYPTION_LEDGER_UNREADABLE",
    );
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || (options.any !== true && !isPrivate(stat))) {
      throw new EncryptionKeyFileError("ENCRYPTION_LEDGER_UNSAFE");
    }
    // No ledger is that long, so it is as damaged as one that is empty.
    const text = stat.size > LEDGER_FILE_MAX_BYTES ? "" : await handle.readFile("latin1");
    return Object.freeze({ state: "present", text });
  } catch (error) {
    throw error instanceof EncryptionKeyFileError
      ? error
      : new EncryptionKeyFileError("ENCRYPTION_LEDGER_UNREADABLE");
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export interface LedgerFile {
  read(): Promise<LedgerFileRead>;
  /**
   * Writes `entries` after what was `verified` of the file and flushes them to disk. Whatever follows
   * that is a line whose writing was cut short. Refuses, and writes nothing, when the file does not hold
   * exactly what was verified any more. Returns the mark of the whole new file.
   */
  append(verified: LedgerFileMark, entries: readonly LedgerEntry[]): Promise<LedgerFileMark>;
  /** Puts a new file in place, whole or not at all, keeping any file it replaces under a dated name.
   * Returns its mark. */
  replace(entries: readonly LedgerEntry[], now: Date): Promise<LedgerFileMark>;
}

/** `directory` is the deployment's setting: a bad one is refused when the file is used, not here. */
export function createLedgerFile(directory: string): LedgerFile {
  const file = path.join(directory, LEDGER_FILE);
  const checkDirectory = () => assertEncryptionKeyDirectory(parseEncryptionKeyDirectory(directory));

  const writing = async <T>(work: () => Promise<T>): Promise<T> => {
    await checkDirectory();
    try {
      return await work();
    } catch (error) {
      throw error instanceof EncryptionKeyFileError
        ? error
        : new EncryptionKeyFileError("ENCRYPTION_LEDGER_UNWRITABLE");
    }
  };

  return Object.freeze({
    async read(): Promise<LedgerFileRead> {
      await checkDirectory();
      return readLedgerFile(file);
    },

    append: (verified: LedgerFileMark, entries: readonly LedgerEntry[]) =>
      writing(async () => {
        const { bytes } = verified;
        const handle = await fs.open(file, constants.O_RDWR | constants.O_NOFOLLOW);
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || !isPrivate(stat) || stat.size > LEDGER_FILE_MAX_BYTES) {
            throw new EncryptionKeyFileError("ENCRYPTION_LEDGER_UNSAFE");
          }
          const held = await handle.readFile();
          const before = held.subarray(0, bytes);
          const found = markOf(before);
          if (found.bytes !== bytes || found.digest !== verified.digest) {
            throw new EncryptionKeyFileError("ENCRYPTION_LEDGER_CHANGED");
          }
          if (held.length > bytes) await handle.truncate(bytes);
          const lines = Buffer.from(formatLedgerLines(entries), "latin1");
          let written = 0;
          while (written < lines.length) {
            const { bytesWritten } = await handle.write(
              lines,
              written,
              lines.length - written,
              bytes + written,
            );
            written += bytesWritten;
          }
          await handle.sync();
          return markOf(before, lines);
        } finally {
          await handle.close().catch(() => undefined);
        }
      }),

    replace: (entries: readonly LedgerEntry[], now: Date) =>
      writing(async () => {
        const temporary = path.join(
          directory,
          `.${LEDGER_FILE}.${randomBytes(8).toString("hex")}.tmp`,
        );
        const content = Buffer.from(`${LEDGER_HEADER}${formatLedgerLines(entries)}`, "latin1");
        const handle = await fs.open(
          temporary,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
          ROOT_KEY_FILE_MODE,
        );
        try {
          await handle.chmod(ROOT_KEY_FILE_MODE);
          await handle.writeFile(content);
          await handle.sync();
        } catch (error) {
          await fs.unlink(temporary).catch(() => undefined);
          throw error;
        } finally {
          await handle.close().catch(() => undefined);
        }
        const stamp = now.toISOString().replace(/[-:]|[.][0-9]+/gu, "");
        const kept = path.join(
          directory,
          `destroyed-keys-${stamp}-${randomBytes(2).toString("hex")}.kept`,
        );
        // A second name for the old file first: a crash between the two leaves both.
        await fs.link(file, kept).catch((error: unknown) => {
          if ((error as { code?: unknown }).code !== "ENOENT") throw error;
        });
        await fs.rename(temporary, file);
        await syncDirectory(directory);
        return markOf(content);
      }),
  });
}
