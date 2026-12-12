import { decodeEkklesiaUserId } from "@ekklesia/contracts";

/**
 * How the host commands that change an Account read the Account from their arguments (ADR 0100 §8,
 * step 273c): by exactly one option, literal or encoded, never both and never twice, so that two
 * values can't disagree about which Account is meant.
 *
 * - **A literal option** (`--account`, `--user-id`) takes the identifier itself, exactly as given,
 *   and never decodes it, whatever it looks like.
 * - **An encoded option** (`--account-encoded`, `--user-id-encoded`) takes the identifier's encoded
 *   form, canonical unpadded base64url of its UTF-8 bytes, as an Account's Dashboard address shows it
 *   after `~/`, and decodes it strictly, once. A value that isn't one identifier's encoded form names
 *   none.
 *
 * Pure, so each rule is tested without a process or a database, and every refusal comes before any
 * connection is made. The universal U+FFFD refusal (`exact-arguments.ts`) runs before these.
 */

export type ArgumentsResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string };

const refuse = (message: string) => Object.freeze({ message, ok: false as const });

export const ACCOUNT_STATUS_USAGE =
  "Usage: pnpm accounts:deactivate -- --account <account-id>  |  pnpm accounts:reactivate -- --account <account-id>  (or --account-encoded <encoded> instead of --account)";

export interface AccountStatusArguments {
  readonly mode: "deactivate" | "reactivate";
  readonly accountId: string;
}

/** `accounts:deactivate` and `accounts:reactivate`: one mode flag, and one Account, named once. */
export function parseAccountStatusArguments(
  argv: readonly string[],
): ArgumentsResult<AccountStatusArguments> {
  let literal: string | undefined;
  let encoded: string | undefined;
  let named = 0;
  let mode: AccountStatusArguments["mode"] | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--account" || flag === "--account-encoded") {
      named += 1;
      const value = argv[index + 1];
      if (flag === "--account") literal = value;
      else encoded = value;
      index += 1;
    } else if (flag === "--deactivate" || flag === "--reactivate") {
      if (mode !== undefined) return refuse(ACCOUNT_STATUS_USAGE);
      mode = flag === "--deactivate" ? "deactivate" : "reactivate";
    } else if (flag !== "--") {
      return refuse(ACCOUNT_STATUS_USAGE);
    }
  }
  if (mode === undefined || named !== 1) {
    return refuse(ACCOUNT_STATUS_USAGE);
  }
  if (encoded !== undefined) {
    const accountId = decodeEkklesiaUserId(encoded);
    return accountId === undefined
      ? refuse(
          "--account-encoded isn't an Account identifier's encoded form, so no Account was chosen. No changes were made.",
        )
      : Object.freeze({ ok: true as const, value: Object.freeze({ accountId, mode }) });
  }
  if (literal === undefined || literal.length === 0) {
    return refuse(ACCOUNT_STATUS_USAGE);
  }
  return Object.freeze({ ok: true as const, value: Object.freeze({ accountId: literal, mode }) });
}

export const BOOTSTRAP_USAGE =
  "Usage: pnpm authorization:bootstrap-owner -- --user-id <id> --confirm-user-id <same-id>  |  -- --user-id-encoded <encoded> --confirm-user-id-encoded <same-encoded>";

const LITERAL_FLAGS = ["--user-id", "--confirm-user-id"] as const;
const ENCODED_FLAGS = ["--user-id-encoded", "--confirm-user-id-encoded"] as const;

export interface BootstrapArguments {
  /** The identifier itself: given literally, or decoded from the encoded pair. */
  readonly userId: string;
  /** Whether the encoded pair named it. */
  readonly encoded: boolean;
}

/**
 * `authorization:bootstrap-owner`: the literal pair or the encoded pair, never mixed, each flag
 * once, and no other option, so nothing typed is silently ignored. Both values must match exactly
 * as typed (an identifier has one encoded form, so two spellings never name one Account), and are
 * then read once.
 */
export function parseBootstrapArguments(
  argv: readonly string[],
): ArgumentsResult<BootstrapArguments> {
  const values = new Map<string, string | undefined>();
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index] as string;
    if (flag === "--") continue;
    const known =
      (LITERAL_FLAGS as readonly string[]).includes(flag) ||
      (ENCODED_FLAGS as readonly string[]).includes(flag);
    if (!known || values.has(flag)) return refuse(BOOTSTRAP_USAGE);
    values.set(flag, argv[index + 1]);
    index += 1;
  }
  const literal = LITERAL_FLAGS.filter((flag) => values.has(flag)).length;
  const encodedCount = ENCODED_FLAGS.filter((flag) => values.has(flag)).length;
  if (!((literal === 2 && encodedCount === 0) || (literal === 0 && encodedCount === 2))) {
    return refuse(BOOTSTRAP_USAGE);
  }
  const encoded = encodedCount === 2;
  const [first, second] = encoded ? ENCODED_FLAGS : LITERAL_FLAGS;
  const userId = values.get(first);
  const confirmUserId = values.get(second);
  if (userId === undefined || confirmUserId === undefined) return refuse(BOOTSTRAP_USAGE);
  // Deliberately not "infer the first user" or "select by signup order": the operator names the
  // exact identifier twice, and both must match exactly, before anything else is attempted.
  if (userId !== confirmUserId) {
    return refuse(
      encoded
        ? "--user-id-encoded and --confirm-user-id-encoded must match exactly. No changes were made."
        : "--user-id and --confirm-user-id must match exactly. No changes were made.",
    );
  }
  if (!encoded) {
    return Object.freeze({ ok: true as const, value: Object.freeze({ encoded, userId }) });
  }
  const decoded = decodeEkklesiaUserId(userId);
  return decoded === undefined
    ? refuse(
        "--user-id-encoded isn't an Account identifier's encoded form, so no Account was chosen. No changes were made.",
      )
    : Object.freeze({ ok: true as const, value: Object.freeze({ encoded, userId: decoded }) });
}

export const ACCOUNT_RECOVERY_USAGE =
  "Usage: pnpm accounts:end-every-session -- --reason recovery  |  pnpm accounts:invalidate-passwords -- --reason recovery";

export interface AccountRecoveryArguments {
  readonly mode: "end-every-session" | "invalidate-passwords";
  readonly reason: "recovery";
}

/**
 * `accounts:end-every-session` and `accounts:invalidate-passwords` (ADR 0102 §15): one mode flag and
 * `--reason recovery`, each exactly once. They change every Account, so nothing names one, and the
 * reason is required: no default runs either by accident.
 */
export function parseAccountRecoveryArguments(
  argv: readonly string[],
): ArgumentsResult<AccountRecoveryArguments> {
  let mode: AccountRecoveryArguments["mode"] | undefined;
  let reason: string | undefined;
  let reasons = 0;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--end-every-session" || flag === "--invalidate-passwords") {
      if (mode !== undefined) return refuse(ACCOUNT_RECOVERY_USAGE);
      mode = flag === "--end-every-session" ? "end-every-session" : "invalidate-passwords";
    } else if (flag === "--reason") {
      reasons += 1;
      reason = argv[index + 1];
      index += 1;
    } else if (flag !== "--") {
      return refuse(ACCOUNT_RECOVERY_USAGE);
    }
  }
  if (mode === undefined || reasons !== 1 || reason !== "recovery") {
    return refuse(ACCOUNT_RECOVERY_USAGE);
  }
  return Object.freeze({ ok: true as const, value: Object.freeze({ mode, reason }) });
}
