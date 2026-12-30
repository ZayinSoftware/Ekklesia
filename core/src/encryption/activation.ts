/**
 * Core's one "is encryption active?" check (Stage 2 implementation plan, decision D5; task 50).
 *
 * ADR 0081 requires that personal and protected data, and protected audit text, be encrypted. In
 * production that may start only once the church can recover its keys: two recovery-kit copies, a
 * key-set backup, and an audit signing key. The activation record, one row in
 * `ekklesia_core_encryption_setup`, says that all of it is in place, and the database refuses a
 * record without them. Every workflow that would store such data asks this check, and is refused
 * until it says active.
 *
 * - **Production**: active only when the record says so. **Nothing in this release writes it**:
 *   Stage 2.5b's activation command does, as the owner role, which the API never holds. So encryption
 *   is not active on any production installation today.
 * - **Development**: active without a record, so what depends on encryption can be built and tested.
 *   An environment nobody named is production.
 *
 * Active means "may be used", not "has a key": a root key is made separately, by a host command.
 *
 * This file imports nothing, because the authorization rules read it.
 */
export type EncryptionEnvironment = "development" | "production";

/** What the setup row holds; all of it is what an installation without the row has. */
export interface EncryptionSetup {
  readonly recoveryKitCopies: number;
  readonly keySetBackupRecorded: boolean;
  readonly signingKeyRecorded: boolean;
  readonly activated: boolean;
}

export const NO_ENCRYPTION_SETUP: EncryptionSetup = Object.freeze({
  activated: false,
  keySetBackupRecorded: false,
  recoveryKitCopies: 0,
  signingKeyRecorded: false,
});

export type EncryptionActivation =
  | { readonly active: true; readonly basis: "development" | "recorded" }
  | { readonly active: false; readonly reason: "not-activated" };

const DEVELOPMENT: EncryptionActivation = Object.freeze({ active: true, basis: "development" });
const RECORDED: EncryptionActivation = Object.freeze({ active: true, basis: "recorded" });
const INACTIVE: EncryptionActivation = Object.freeze({ active: false, reason: "not-activated" });

/** Whether encryption is active, from the environment and the setup row, both given. */
export function encryptionActivationFor(
  environment: EncryptionEnvironment,
  setup: EncryptionSetup = NO_ENCRYPTION_SETUP,
): EncryptionActivation {
  if (environment === "development") return DEVELOPMENT;
  return setup.activated ? RECORDED : INACTIVE;
}

export const RECOVERY_KIT_COPIES_REQUIRED = 2;

/** What production still needs before a root key may be created (ADR 0081 §4, plan M8). */
export type RootKeyPrerequisite = "recovery-kit-copies" | "key-set-backup" | "signing-key";

/**
 * The activation guard: what is missing before this installation may have a root key. Empty means it
 * may. Development needs nothing.
 */
export function missingRootKeyPrerequisites(
  environment: EncryptionEnvironment,
  setup: EncryptionSetup,
): readonly RootKeyPrerequisite[] {
  if (environment === "development") return Object.freeze([]);
  const missing: RootKeyPrerequisite[] = [];
  if (setup.recoveryKitCopies < RECOVERY_KIT_COPIES_REQUIRED) missing.push("recovery-kit-copies");
  if (!setup.keySetBackupRecorded) missing.push("key-set-backup");
  if (!setup.signingKeyRecorded) missing.push("signing-key");
  return Object.freeze(missing);
}
