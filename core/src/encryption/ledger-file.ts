import { randomBytes } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import {
  formatLedgerLines,
  LEDGER_HEADER,
  LedgerDamagedError,
  type LedgerEntry,
  parseLedger,
} from "./ledger-format.js";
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
 * - **Never deleted.** A file that does not verify, or that an operator replaces, is kept beside the
 *   new one under a dated name.
 * - **One writer at a time.** The caller holds the ledger's database lock (`ledger-store.ts`).
 */
export const LEDGER_FILE = "destroyed-keys.ledger";
/** Room for more than a million entries. */
export const LEDGER_FILE_MAX_BYTES = 512 * 1024 * 1024;

export type LedgerFileRead =
  | { readonly state: "missing" }
  | { readonly state: "damaged" }
  | {
      readonly state: "verified";
      readonly entries: readonly LedgerEntry[];
      /** How many bytes are whole lines, and how many the file has. */
      readonly bytes: number;
      readonly size: number;
    };

const MISSING = Object.freeze({ state: "missing" } as const);
const DAMAGED = Object.freeze({ state: "damaged" } as const);

/** Reads and verifies one ledger file. `any` accepts a file another user owns: a copy an operator
 * supplies, which only its chain vouches for. */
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
    if (stat.size > LEDGER_FILE_MAX_BYTES) return DAMAGED;
    // Latin-1 maps every byte to one character: a ledger is ASCII, and anything else fails to parse.
    const content = await handle.readFile("latin1");
    return Object.freeze({ ...parseLedger(content), size: content.length, state: "verified" });
  } catch (error) {
    if (error instanceof LedgerDamagedError) return DAMAGED;
    throw error instanceof EncryptionKeyFileError
      ? error
      : new EncryptionKeyFileError("ENCRYPTION_LEDGER_UNREADABLE");
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export interface LedgerFile {
  read(): Promise<LedgerFileRead>;
  /** The file's size now, or `undefined` when there is none. */
  size(): Promise<number | undefined>;
  /**
   * Writes `entries` after the first `bytes` bytes and flushes them to disk, returning the new size.
   * `bytes` is what `read` verified: whatever follows is a line whose writing was cut short.
   */
  append(bytes: number, entries: readonly LedgerEntry[]): Promise<number>;
  /** Puts a new file in place, whole or not at all, keeping any file it replaces under a dated name.
   * Returns its size. */
  replace(entries: readonly LedgerEntry[], now: Date): Promise<number>;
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

    async size(): Promise<number | undefined> {
      try {
        return (await fs.lstat(file)).size;
      } catch (error) {
        if ((error as { code?: unknown }).code === "ENOENT") return undefined;
        throw new EncryptionKeyFileError("ENCRYPTION_LEDGER_UNREADABLE");
      }
    },

    append: (bytes: number, entries: readonly LedgerEntry[]) =>
      writing(async () => {
        const handle = await fs.open(file, constants.O_WRONLY | constants.O_NOFOLLOW);
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || !isPrivate(stat) || stat.size < bytes) {
            throw new EncryptionKeyFileError("ENCRYPTION_LEDGER_UNSAFE");
          }
          if (stat.size > bytes) await handle.truncate(bytes);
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
          return bytes + lines.length;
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
        return content.length;
      }),
  });
}
