/**
 * Core's one "is encryption active?" check (Stage 2 implementation plan, decision D5).
 *
 * ADR 0081 requires that personal and protected data, and protected audit text, be encrypted. Stage 2
 * builds that encryption, but it may be **activated** in production only once Stage 2.5 provides key
 * recovery and backups. Every workflow that would store such data asks this one check, and is refused
 * in production until it says active.
 *
 * **Encryption is never active in this release.** No key exists, and nothing here can create one or
 * report one. Task 50 (the cryptographic core) replaces this constant answer with the activation
 * record that Stage 2.5's activation command writes. Until then, every caller gets `inactive`, so a
 * workflow that depends on encryption fails closed everywhere.
 */

/** Why encryption is not active. `not-built`: this release has no encryption at all. */
export type EncryptionInactiveReason = "not-built";

export type EncryptionActivation =
  | { readonly active: true }
  | { readonly active: false; readonly reason: EncryptionInactiveReason };

const INACTIVE: EncryptionActivation = Object.freeze({ active: false, reason: "not-built" });

/** Whether encryption is active on this installation. Always inactive in this release. */
export function encryptionActivation(): EncryptionActivation {
  return INACTIVE;
}
