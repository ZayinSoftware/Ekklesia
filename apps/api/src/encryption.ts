import {
  createEncryptionService,
  type EncryptionEnvironment,
  type EncryptionFailureRecorder,
  type EncryptionKeyCheck,
  type EncryptionService,
  type EncryptionServiceOptions,
  localKeyProviderFor,
} from "@ekklesia/core/encryption";

/**
 * Platform encryption in this process (ADR 0081; plan task 50): Core's service over a connection of
 * its own, and the root key's file, when the deployment names its directory. Nothing uses it yet.
 */
export function composeEncryption(options: {
  readonly environment: EncryptionEnvironment;
  /** The deployment's raw `EKKLESIA_ENCRYPTION_KEY_DIR`. A bad path is a key that cannot be read, not
   * a reason to refuse to start. */
  readonly keyDirectory: string | undefined;
  readonly connect: EncryptionServiceOptions["connect"];
  readonly recorder: EncryptionFailureRecorder;
}): EncryptionService {
  return createEncryptionService({
    connect: options.connect,
    environment: options.environment,
    provider: localKeyProviderFor(options.keyDirectory),
    recorder: options.recorder,
  });
}

/** The one line the API logs about encryption when it starts: fixed text, and a fixed reason or a
 * count. Doctor names the damaged domains. */
export function encryptionStatusLine(checked: EncryptionKeyCheck): string {
  if (checked.state === "available") {
    const damaged = checked.damagedDomains.length;
    return damaged === 0
      ? "Encryption is available: the root key is in place, and every domain's key verifies (ADR 0081)."
      : `[ENCRYPTION_KEY_DAMAGED] The root key is in place, but the keys of ${damaged} encryption domain${damaged === 1 ? "" : "s"} are damaged, and that data cannot be read or written. Everything else works. Run Doctor.`;
  }
  if (checked.reason === "not-activated") {
    return "Encryption is not activated, and nothing is encrypted (ADR 0081).";
  }
  if (checked.reason === "no-root-key") {
    return "Encryption has no root key, and nothing is encrypted (ADR 0081).";
  }
  return `[ENCRYPTION_UNAVAILABLE] Encrypted data cannot be read or written (${checked.reason}). Everything else works. Run Doctor.`;
}
