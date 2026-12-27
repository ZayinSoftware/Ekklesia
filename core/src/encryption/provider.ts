import type { EncryptionUnavailableReason } from "./errors.js";

/**
 * How Core talks to the root key (ADR 0081 §4), wherever it is kept: a file on this host today,
 * an external key service later, through the same interface.
 *
 * Creating a root key is deliberately **not** here. It is a host command (`root-key.ts`), which the
 * API never imports, so nothing in the API process can make a key to stand in for a missing one.
 */
export type EncryptionKeyProviderKind = "local";

export interface RootKeyVersion {
  readonly version: number;
  /** SHA-256 over the root key under its own label, in hex: names the key without revealing it. */
  readonly fingerprint: string;
}

export interface EncryptionKeyProvider {
  readonly kind: EncryptionKeyProviderKind;
  /** Every root key version this provider holds now, oldest first, or only the one named. Naming the
   * one that matters keeps a damaged older version, which only old backups need, from hiding it. */
  describe(only?: number): Promise<readonly RootKeyVersion[]>;
  /** Encrypts a key under a root version, bound to `aad`. */
  wrap(rootVersion: number, key: Uint8Array, aad: Uint8Array): Promise<string>;
  /** The key `wrap` was given, or an error. The caller fills it with zeros. */
  unwrap(rootVersion: number, wrapped: string, aad: Uint8Array): Promise<Buffer>;
}

/** What went wrong at the provider: a fixed code, and the reason encrypted data is then
 * unavailable. Never a path, a file's content, or a system message. */
export abstract class EncryptionProviderError extends Error {
  abstract readonly code: string;
  abstract readonly unavailable: EncryptionUnavailableReason;
}
