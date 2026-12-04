import { z } from "zod";

import { isEkklesiaUserIdString } from "./account-identifier-transport.js";

export {
  decodeEkklesiaUserId,
  EKKLESIA_USER_ID_MAX_CODE_POINTS,
  type EkklesiaUserIdReference,
  ekklesiaUserIdReference,
  encodeEkklesiaUserId,
  isPlainEkklesiaUserId,
} from "./account-identifier-transport.js";

/** {@link isEkklesiaUserId}'s rule, as a plain boolean, so that the schema below can refine by it.
 * It lives beside the URL form's codec, in a file `@ekklesia/module-ui-sdk` holds byte for byte. */
function satisfiesAccountIdentifierRule(value: unknown): boolean {
  return isEkklesiaUserIdString(value);
}

/**
 * The Account identifier: a refinement by {@link isEkklesiaUserId}, never a transform. A value it
 * accepts comes back unchanged, as the same string.
 *
 * Opaque at the type level via Zod's nominal `.brand()`: a plain `string` is not assignable to
 * `EkklesiaUserId` without passing through `parseEkklesiaUserId`/`safeParseEkklesiaUserId`. The
 * brand exists only in the type system — it adds no runtime tag, wrapper, or field, so a value
 * still serializes (JSON.stringify, string concatenation, equality) as a plain opaque string.
 * Ekklesia does not assume any particular format (in particular, not UUID): Better Auth generates
 * 32 ASCII letters and digits, and Core creates no identifier outside its creation rule (ADR 0100
 * decision 3), but an existing identifier is accepted whenever it satisfies this contract.
 */
export const ekklesiaUserIdSchema = z
  .string()
  .refine((value) => satisfiesAccountIdentifierRule(value), {
    message:
      "An Account identifier is 1 to 128 code points of well-formed text, without U+0000, used exactly as given.",
  })
  .brand<"EkklesiaUserId">();

export type EkklesiaUserId = z.infer<typeof ekklesiaUserIdSchema>;

/**
 * Whether `value` is an Account identifier (ADR 0100 decision 1): exactly when it is a string,
 * well-formed (no lone surrogate), holding no U+0000, of 1 to 128 **code points**.
 *
 * Account identifiers are opaque and immutable. Nothing about them is trimmed, normalized,
 * case-folded, or otherwise interpreted: two identifiers are the same Account only when they are the
 * same string (`===`). A value with whitespace at an end, such as U+00A0 followed by `a`, is its own
 * identifier, never `a`. The rule is exactly what PostgreSQL text can hold within the Account table's
 * length, whatever the database's locale.
 *
 * A valid identifier is not thereby safe in a URL path segment or a shell argument: those carry it
 * by their own rules.
 */
export function isEkklesiaUserId(value: unknown): value is EkklesiaUserId {
  return satisfiesAccountIdentifierRule(value);
}

/** The identifier itself, unchanged, or a throw. */
export function parseEkklesiaUserId(input: unknown): EkklesiaUserId {
  return ekklesiaUserIdSchema.parse(input);
}

/** The identifier itself, unchanged, or a failure. */
export function safeParseEkklesiaUserId(input: unknown): z.ZodSafeParseResult<EkklesiaUserId> {
  return ekklesiaUserIdSchema.safeParse(input);
}

/**
 * A managed display device: a TV, signage player, or confidence monitor that the platform paired
 * and can revoke.
 *
 * It is deliberately **not** a user. A device has no email, no password, no session that a person
 * signs into, and no row in the user table — representing one as a fake user would make every
 * "is this a person?" question in the platform unanswerable, and would quietly hand a screen in a
 * hallway whatever a signed-in human is allowed to do.
 *
 * A device principal carries only the permissions explicitly granted to that device. It satisfies
 * no `authenticated` baseline: "unattended screen in the foyer" is not "a person is signed in",
 * and every route gated only by "someone is logged in" would otherwise open to it (ADR 0036).
 */
export const ekklesiaDeviceIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u)
  .brand<"EkklesiaDeviceId">();

export type EkklesiaDeviceId = z.infer<typeof ekklesiaDeviceIdSchema>;

export function parseEkklesiaDeviceId(input: unknown): EkklesiaDeviceId {
  return ekklesiaDeviceIdSchema.parse(input);
}

export function safeParseEkklesiaDeviceId(input: unknown): z.ZodSafeParseResult<EkklesiaDeviceId> {
  return ekklesiaDeviceIdSchema.safeParse(input);
}

export interface EkklesiaAnonymousPrincipal {
  readonly kind: "anonymous";
}

export interface EkklesiaAuthenticatedPrincipal {
  readonly kind: "authenticated";
  readonly userId: EkklesiaUserId;
}

export interface EkklesiaDevicePrincipal {
  readonly kind: "device";
  readonly deviceId: EkklesiaDeviceId;
}

/**
 * The three principal classes Ekklesia recognizes. They are deliberately a closed union rather than
 * "authenticated or not": code that means *a person* must be able to say so, and code that merely
 * needs *some* caller must not accidentally accept a device.
 */
export type EkklesiaPrincipal =
  | EkklesiaAnonymousPrincipal
  | EkklesiaAuthenticatedPrincipal
  | EkklesiaDevicePrincipal;

export const ANONYMOUS_PRINCIPAL: EkklesiaAnonymousPrincipal = Object.freeze({
  kind: "anonymous",
});

export function createAuthenticatedPrincipal(userId: unknown): EkklesiaAuthenticatedPrincipal {
  return Object.freeze({
    kind: "authenticated",
    userId: parseEkklesiaUserId(userId),
  });
}

export function createDevicePrincipal(deviceId: unknown): EkklesiaDevicePrincipal {
  return Object.freeze({
    deviceId: parseEkklesiaDeviceId(deviceId),
    kind: "device",
  });
}

export function isAnonymousPrincipal(
  principal: EkklesiaPrincipal,
): principal is EkklesiaAnonymousPrincipal {
  return principal.kind === "anonymous";
}

/**
 * Whether this principal is a signed-in **person**.
 *
 * A device principal deliberately returns `false`. Every existing caller of this predicate means
 * "a human is authenticated here" — the Dashboard shell, the `authenticated` permission baseline,
 * the grants API — and each of them would be wrong about a screen on a wall.
 */
export function isAuthenticatedPrincipal(
  principal: EkklesiaPrincipal,
): principal is EkklesiaAuthenticatedPrincipal {
  return principal.kind === "authenticated";
}

export function isDevicePrincipal(
  principal: EkklesiaPrincipal,
): principal is EkklesiaDevicePrincipal {
  return principal.kind === "device";
}
