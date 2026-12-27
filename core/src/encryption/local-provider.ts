import { encryptionKey } from "./cipher.js";
import { unwrapKey, wrapKey } from "./key-wrapping.js";
import { createLedgerFile, type LedgerFile } from "./ledger-file.js";
import type { EncryptionKeyProvider, RootKeyVersion } from "./provider.js";
import {
  parseEncryptionKeyDirectory,
  readRootKeyFile,
  rootKeyFingerprint,
  rootKeyVersions,
} from "./root-key-file.js";

/**
 * The local key provider (ADR 0081 §4), the default: the root key is a file on this host. The file is
 * read each time it is needed, which is rarely, because unwrapped domain keys are cached for a few
 * minutes. So a removed or replaced file is noticed, and the root key is not kept in memory between
 * uses.
 */
export function createLocalKeyProvider(directorySetting: string): EncryptionKeyProvider {
  const withRootKey = async <T>(
    version: number,
    use: (key: ReturnType<typeof encryptionKey>) => T,
  ): Promise<T> => {
    const bytes = await readRootKeyFile(parseEncryptionKeyDirectory(directorySetting), version);
    try {
      return use(encryptionKey(bytes));
    } finally {
      bytes.fill(0);
    }
  };
  return Object.freeze({
    kind: "local" as const,
    async describe(only?: number): Promise<readonly RootKeyVersion[]> {
      const directory = parseEncryptionKeyDirectory(directorySetting);
      const described: RootKeyVersion[] = [];
      for (const version of await rootKeyVersions(directory)) {
        if (only !== undefined && version !== only) continue;
        const bytes = await readRootKeyFile(directory, version);
        try {
          described.push(Object.freeze({ fingerprint: rootKeyFingerprint(bytes), version }));
        } finally {
          bytes.fill(0);
        }
      }
      return Object.freeze(described);
    },
    wrap: (version: number, key: Uint8Array, aad: Uint8Array) =>
      withRootKey(version, (root) => wrapKey(root, key, aad)),
    unwrap: (version: number, wrapped: string, aad: Uint8Array) =>
      withRootKey(version, (root) => unwrapKey(root, wrapped, aad)),
  });
}

/** The ledger's file for the same setting. */
export function ledgerFileFor(configured: string | undefined): LedgerFile | undefined {
  return configured === undefined || configured.trim() === ""
    ? undefined
    : createLedgerFile(configured);
}

/** The provider for a deployment's raw `EKKLESIA_ENCRYPTION_KEY_DIR`: none when it is unset or blank. */
export function localKeyProviderFor(
  configured: string | undefined,
): EncryptionKeyProvider | undefined {
  return configured === undefined || configured.trim() === ""
    ? undefined
    : createLocalKeyProvider(configured);
}
