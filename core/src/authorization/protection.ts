import type { PermissionId, ProtectionLevel } from "@ekklesia/contracts";
import { OWNER_BYPASS_IN_FORCE } from "./evaluator.js";
import {
  CORE_ACCOUNT_SELF_MANAGE,
  CORE_ACCOUNTS_DISPLAY_NAMES_READ,
  CORE_AUTHORIZATION_ACCESS_INSPECT,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  CORE_AUTHORIZATION_ROLES_MANAGE,
  CORE_DASHBOARD_NAVIGATION_MANAGE,
  CORE_DEVICES_MANAGE,
  CORE_MODULES_CONFIGURATION_MANAGE,
  CORE_MODULES_LIFECYCLE_MANAGE,
  CORE_MODULES_UI_READ,
} from "./permissions.js";

/**
 * Protection levels on this platform (ADR 0078 §1, Stage 2 implementation plan task 5 and decision D5).
 *
 * **A level never grants anything.** Who holds a permission is decided by grants (and, later, roles)
 * alone. Core reads a level only to refuse what it cannot yet protect.
 */

/**
 * Core classifies its own permissions (ADR 0078 §1): every one is `internal`. None is protected, so no
 * administrative permission can yield protected content (§2). A Core permission added later must be
 * classified here, and `authorization-protection.test.ts` fails until it is.
 */
export const CORE_PERMISSION_PROTECTION: ReadonlyMap<PermissionId, ProtectionLevel> = new Map<
  PermissionId,
  ProtectionLevel
>([
  [CORE_AUTHORIZATION_GRANTS_MANAGE, "internal"],
  // Task 17a (ADR 0091): administrative, so `internal` like grants.manage (ADR 0078 §2).
  [CORE_AUTHORIZATION_ROLES_MANAGE, "internal"],
  [CORE_AUTHORIZATION_ROLES_ASSIGN, "internal"],
  // Task 17b (ADR 0092): administrative, so `internal`.
  [CORE_AUTHORIZATION_ACCESS_INSPECT, "internal"],
  [CORE_MODULES_UI_READ, "internal"],
  [CORE_DASHBOARD_NAVIGATION_MANAGE, "internal"],
  [CORE_MODULES_LIFECYCLE_MANAGE, "internal"],
  [CORE_MODULES_CONFIGURATION_MANAGE, "internal"],
  [CORE_DEVICES_MANAGE, "internal"],
  [CORE_ACCOUNT_SELF_MANAGE, "internal"],
  // ADR 0078 §1 names it: `internal`.
  [CORE_ACCOUNTS_DISPLAY_NAMES_READ, "internal"],
]);

/**
 * Why a protected level (`sensitive` or `safeguarding`) cannot be used:
 *
 * - `owner-bypass`: the owner path is still in force, so every platform owner would hold every
 *   protected permission without a grant (ADR 0078: "Protected levels cannot exist while the owner
 *   bypass does"). Lifted by task 27b.
 * - `encryption-inactive`: in production, protected content needs encryption, which is not
 *   activated (D5). Lifted by Stage 2.5's activation.
 */
export type ProtectedLevelRefusalReason = "owner-bypass" | "encryption-inactive";

export type ProtectionEnvironment = "development" | "production";

export interface ProtectedLevelConditions {
  readonly ownerBypass: boolean;
  readonly encryptionActive: boolean;
  readonly environment: ProtectionEnvironment;
}

/**
 * The rule itself, over explicit conditions: why protected levels are refused, or `undefined` when
 * they may be used. The owner bypass refuses them everywhere. Inactive encryption refuses them in
 * production only, because development and test run with encryption on (task 50).
 */
export function protectedLevelRefusalFor(
  conditions: ProtectedLevelConditions,
): ProtectedLevelRefusalReason | undefined {
  if (conditions.ownerBypass) return "owner-bypass";
  if (conditions.environment === "production" && !conditions.encryptionActive) {
    return "encryption-inactive";
  }
  return undefined;
}

/**
 * Why this installation refuses protected levels, or `undefined` when it accepts them. An unknown
 * environment is production, and encryption nobody checked is inactive, so nothing is relaxed by
 * omission. In this release the owner bypass is in force, so the answer is always `owner-bypass`.
 *
 * `encryptionActive` is Core's one activation check (`encryption/activation.ts`), read from the
 * database. Module discovery runs before the database is read and passes nothing, which refuses;
 * task 27b, which retires the owner bypass, passes the answer where the refusal is then decided by it.
 */
export function protectedLevelRefusal(
  environment: ProtectionEnvironment = "production",
  encryptionActive = false,
): ProtectedLevelRefusalReason | undefined {
  return protectedLevelRefusalFor({
    encryptionActive,
    environment,
    ownerBypass: OWNER_BYPASS_IN_FORCE,
  });
}

/** The operator-facing explanation of a refusal: fixed wording, no value from any manifest. */
export const PROTECTED_LEVEL_REFUSAL_MESSAGES: Readonly<
  Record<ProtectedLevelRefusalReason, string>
> = Object.freeze({
  "encryption-inactive":
    "Protected levels (sensitive, safeguarding) need encryption, which is not activated on this installation.",
  "owner-bypass":
    "Protected levels (sensitive, safeguarding) cannot be used while the platform owner role exists.",
});
