import { randomBytes } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { PasswordBreachChecker } from "../password-breach/index.js";
import type { IdentityDrizzleDatabase } from "./database.js";
import { passwordPolicyEmailAndPasswordOptions } from "./password-enforcement.js";
import {
  PASSWORD_REFUSAL_MESSAGES,
  type PasswordInstallationContext,
  type PasswordRefusalCode,
} from "./password-policy.js";
import { identityVerificationOptions } from "./reset-token.js";
import { identityAdapterSchema } from "./schema.js";
import { identityTelemetryOptions } from "./telemetry.js";

/**
 * Creates a first credential identity **through Better Auth's own sign-up path**, for the
 * operator-invoked initial-owner bootstrap and nothing else.
 *
 * ## Why this is not `createIdentityRuntime`
 *
 * The server runtime deliberately refuses to create accounts: `disableSignUp` is derived from
 * `IdentityConfig.publicSignupEnabled`, which production cannot enable at all
 * (`PUBLIC_SIGNUP_UNSUPPORTED_IN_PRODUCTION`). That is correct and is not relaxed here — calling
 * `auth.api.signUpEmail` on the server's own instance is refused with
 * `EMAIL_PASSWORD_SIGN_UP_DISABLED`, which was verified against the pinned release rather than
 * assumed. So a fresh production installation has no way to create the one identity it needs.
 *
 * This is that way, and its safety comes from *where it can be invoked*, not from a weaker policy:
 * it is an in-process library call reachable only by an operator who already holds the database
 * credentials, it serves no HTTP route, and it is mounted nowhere. Nothing in `apps/api` imports
 * it. Public signup remains disabled in every environment.
 *
 * ## Why the library path rather than writing rows
 *
 * Hashing, salting, email normalization, and the `user`/`account` pair are all Better Auth's, applied
 * exactly as they are for a browser sign-up. The password policy (ADR 0101) is the same seam every
 * Core instance uses, so this path can never accept a password the browser would refuse. Hand-writing a user row
 * and a password hash would be a second, divergent identity implementation — and the failure mode
 * is an account that exists but cannot sign in.
 *
 * ## Prerequisites this deliberately does not have
 *
 * No `baseURL`, no trusted origins, and no configured identity secret. All three were tested
 * against the pinned release: sign-up succeeds without them, and the resulting account signs in
 * through a *separately constructed* instance carrying a different secret — password hashes are
 * salted per account and independent of the secret. That matters operationally, because it means an
 * operator can create the first owner on a freshly provisioned server before DNS, TLS, or the
 * public origin exist. The ephemeral secret below exists only so the instance is explicitly
 * configured rather than silently defaulted; this instance never mints a session, so nothing is
 * ever signed with it and it is discarded when the process exits.
 */
export type BootstrapIdentityErrorCode =
  | "BOOTSTRAP_IDENTITY_CREATION_FAILED"
  | "BOOTSTRAP_IDENTITY_EMAIL_INVALID"
  | "BOOTSTRAP_IDENTITY_PASSWORD_CHECK_FAILED"
  | "BOOTSTRAP_IDENTITY_PASSWORD_COMMON"
  | "BOOTSTRAP_IDENTITY_PASSWORD_COMPROMISED"
  | "BOOTSTRAP_IDENTITY_PASSWORD_PREDICTABLE"
  | "BOOTSTRAP_IDENTITY_PASSWORD_TOO_LONG"
  | "BOOTSTRAP_IDENTITY_PASSWORD_TOO_SHORT";

const bootstrapIdentityMessages: Readonly<Record<BootstrapIdentityErrorCode, string>> =
  Object.freeze({
    BOOTSTRAP_IDENTITY_CREATION_FAILED: "The initial identity could not be created.",
    BOOTSTRAP_IDENTITY_EMAIL_INVALID: "The email address is not a valid address.",
    BOOTSTRAP_IDENTITY_PASSWORD_CHECK_FAILED: "The password couldn't be checked. Try again.",
    BOOTSTRAP_IDENTITY_PASSWORD_COMMON: PASSWORD_REFUSAL_MESSAGES.PASSWORD_COMMON,
    BOOTSTRAP_IDENTITY_PASSWORD_COMPROMISED: PASSWORD_REFUSAL_MESSAGES.PASSWORD_COMPROMISED,
    BOOTSTRAP_IDENTITY_PASSWORD_PREDICTABLE: PASSWORD_REFUSAL_MESSAGES.PASSWORD_PREDICTABLE,
    BOOTSTRAP_IDENTITY_PASSWORD_TOO_LONG: PASSWORD_REFUSAL_MESSAGES.PASSWORD_TOO_LONG,
    BOOTSTRAP_IDENTITY_PASSWORD_TOO_SHORT: PASSWORD_REFUSAL_MESSAGES.PASSWORD_TOO_SHORT,
  });

/** The policy's refusal codes (ADR 0101 §8), and the generic failure, as this creator's codes. */
const POLICY_CODES: Readonly<
  Record<PasswordRefusalCode | "PASSWORD_CHECK_FAILED", BootstrapIdentityErrorCode>
> = Object.freeze({
  PASSWORD_CHECK_FAILED: "BOOTSTRAP_IDENTITY_PASSWORD_CHECK_FAILED",
  PASSWORD_COMMON: "BOOTSTRAP_IDENTITY_PASSWORD_COMMON",
  PASSWORD_COMPROMISED: "BOOTSTRAP_IDENTITY_PASSWORD_COMPROMISED",
  PASSWORD_PREDICTABLE: "BOOTSTRAP_IDENTITY_PASSWORD_PREDICTABLE",
  PASSWORD_TOO_LONG: "BOOTSTRAP_IDENTITY_PASSWORD_TOO_LONG",
  PASSWORD_TOO_SHORT: "BOOTSTRAP_IDENTITY_PASSWORD_TOO_SHORT",
});

/** Never carries the password, the email, a hash, a Better Auth response body, or a cause. */
export class BootstrapIdentityError extends Error {
  readonly code: BootstrapIdentityErrorCode;

  constructor(code: BootstrapIdentityErrorCode) {
    super(bootstrapIdentityMessages[code]);
    this.name = "BootstrapIdentityError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export interface BootstrapIdentityInput {
  readonly email: string;
  readonly password: string;
  readonly name: string;
}

/** Creates one credential identity. Resolving says only that the identity system reported success —
 * never that a row exists, which the caller must confirm for itself (see `createInitialPlatformOwner`). */
export type BootstrapIdentityCreator = (input: BootstrapIdentityInput) => Promise<void>;

/** Better Auth reports failures as an `APIError` carrying a `body.code`. Only the codes that are
 * genuinely the operator's to act on are distinguished; everything else collapses into the generic
 * creation failure so no library internal, response body, or cause is ever surfaced. */
function translateBootstrapIdentityError(error: unknown): BootstrapIdentityError {
  const code = (error as { body?: { code?: unknown } } | null)?.body?.code;
  if (typeof code === "string" && Object.hasOwn(POLICY_CODES, code)) {
    return new BootstrapIdentityError(POLICY_CODES[code as keyof typeof POLICY_CODES]);
  }
  if (code === "VALIDATION_ERROR") {
    return new BootstrapIdentityError("BOOTSTRAP_IDENTITY_EMAIL_INVALID");
  }
  return new BootstrapIdentityError("BOOTSTRAP_IDENTITY_CREATION_FAILED");
}

/**
 * `installation` is required, so a caller always states the installation's context (ADR 0101 §10):
 * each source present, or not configured. The host command reads the origins it has; a church name
 * is not stored yet.
 */
export function createBootstrapIdentityCreator(
  db: IdentityDrizzleDatabase,
  installation: PasswordInstallationContext,
  /**
   * The breach checker, when the operator turned the check on (ADR 0101 §6). The host command's
   * early check makes the requests, and its handoff, carried into this creation, stops the seam
   * from asking again; without one, the seam checks for itself.
   */
  options: { readonly breachChecker?: PasswordBreachChecker } = {},
): BootstrapIdentityCreator {
  const auth = betterAuth({
    database: drizzleAdapter(db, { provider: "pg", schema: identityAdapterSchema }),
    emailAndPassword: {
      // No session is minted here. The operator signs in through the ordinary browser transport
      // afterwards, which is also what proves the account really works.
      autoSignIn: false,
      // Enabled on *this* instance only. See the note above: this object serves no HTTP route.
      disableSignUp: false,
      enabled: true,
      // The identical policy `createIdentityRuntime` enforces (ADR 0101 §2), from the one builder,
      // so the CLI can never accept a password the browser would refuse, or refuse one it would
      // accept. No refusal hook: the host command prints what it refuses.
      ...passwordPolicyEmailAndPasswordOptions({
        installation,
        ...(options.breachChecker === undefined ? {} : { breachChecker: options.breachChecker }),
      }),
    },
    logger: {
      // Better Auth's own log call sites interpolate raw input and exceptions; during account
      // creation that input includes a password. Nothing it wants to log is ever emitted.
      disabled: true,
    },
    secret: randomBytes(32).toString("base64url"),
    telemetry: identityTelemetryOptions(),
    // As every Core instance (ADR 0121), though this one writes no verification row.
    verification: identityVerificationOptions(),
  });

  return async (input: BootstrapIdentityInput): Promise<void> => {
    try {
      await auth.api.signUpEmail({
        body: { email: input.email, name: input.name, password: input.password },
      });
    } catch (error) {
      throw translateBootstrapIdentityError(error);
    }
  };
}
