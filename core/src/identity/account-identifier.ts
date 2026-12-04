import { type EkklesiaUserId, isEkklesiaUserId } from "@ekklesia/contracts";

/**
 * **Account identifiers in Core** (ADR 0100). Every boundary validates an Account identifier with the
 * published contract's one predicate, `isEkklesiaUserId` (step 273b): a string, well-formed, without
 * U+0000, of 1 to 128 code points, used exactly as given. Nothing is trimmed, normalized, or replaced,
 * so a value either addresses exactly the Account supplied or is refused.
 *
 * This file holds what Core adds around that contract:
 * - **a sanitized refusal** for identifiers Core produced or stored (`requireExactAccountId`), where a
 *   value outside the contract is a fault, never a request to weigh;
 * - **the creation rule** for new identifiers (decision 3), which never applies to an existing one;
 * - **the pre-273b contract's handling**, for Doctor and the module upgrade procedure: which valid
 *   identifiers a module built before 273b would trim or refuse.
 *
 * A valid identifier is not thereby safe in a URL path segment or a shell argument. Those carry it by
 * their own rules (`apps/api/src/account-identifiers.ts`, `core/src/cli/exact-arguments.ts`).
 */

/** A value Core can't handle exactly: refused, never transformed. Carries no part of the value. */
export class AccountIdentifierNotExactError extends Error {
  readonly code = "ACCOUNT_IDENTIFIER_NOT_EXACT" as const;

  constructor() {
    super("The Account identifier can't be handled exactly, so it was refused.");
    this.name = "AccountIdentifierNotExactError";
  }
}

/** The identifier itself, or a throw. For values Core produced or stored, where anything outside the
 * contract is a fault, never a request to weigh. */
export function requireExactAccountId(value: unknown): EkklesiaUserId {
  if (!isEkklesiaUserId(value)) {
    throw new AccountIdentifierNotExactError();
  }
  return value;
}

/**
 * **The creation rule** (ADR 0100 decision 3): `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`, ASCII.
 *
 * It applies only where an identifier is created or imported, never to an existing one: every
 * identifier the contract accepts stays fully supported. A new identifier that meets it is safe in a
 * URL path segment, in a shell argument (it never starts with `-`), and as a file name, and is never
 * `.` or `..`. Better Auth's generated identifiers (32 ASCII letters and digits) meet it. The database
 * enforces it from 273e.
 */
export const ACCOUNT_ID_CREATION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

/** Whether a **new** identifier meets the creation rule. Never ask this of an existing Account. */
export function meetsAccountIdCreationRule(value: unknown): value is EkklesiaUserId {
  return typeof value === "string" && ACCOUNT_ID_CREATION_PATTERN.test(value);
}

/**
 * Whether a module built against the contract **before 273b** mishandles this valid identifier.
 *
 * That contract (`z.string().trim().min(1).max(128)`, published through 0.2.10) trimmed JavaScript's
 * whitespace from both ends and counted UTF-16 units. So it changed an identifier with whitespace at
 * an end into another identifier, and refused one of more than 128 UTF-16 units (65 to 128 astral
 * characters). These are the only valid identifiers older and newer module builds handle differently
 * (ADR 0100 design §9), so Doctor counts them for the upgrade procedure, even though Core itself now
 * handles them exactly.
 */
export function olderModuleContractsMishandle(value: EkklesiaUserId): boolean {
  const trimmed = value.trim();
  return trimmed !== value || trimmed.length === 0 || trimmed.length > 128;
}

/**
 * The characters a terminal line shows as their code points (ADR 0099 decision 7): controls,
 * format characters (bidirectional controls among them), every space and separator, private-use and
 * unassigned code points, and every other default-ignorable character. The shell applies the same
 * rule (`surfaces/shell/src/visible-identifier.ts`).
 */
const HIDDEN_IN_DISPLAY = /[\p{Cc}\p{Cf}\p{Z}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}]/u;

/**
 * An identifier for a line of terminal output, so that an escape or a bidirectional control can't
 * act on the terminal or mislead the eye: each hidden character as `[U+XXXX]`. Display only, never
 * the identifier: a command names an Account by the identifier itself, or by its encoded form.
 */
export function accountIdentifierForDisplay(value: string): string {
  let shown = "";
  for (const character of value) {
    shown += HIDDEN_IN_DISPLAY.test(character)
      ? `[U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}]`
      : character;
  }
  return shown;
}
