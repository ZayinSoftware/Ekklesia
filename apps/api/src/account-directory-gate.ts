import {
  type EkklesiaPrincipal,
  isAuthenticatedPrincipal,
  type PermissionId,
} from "@ekklesia/contracts";
import type {
  AuthorizationEvaluator,
  AuthorizationPlatformOwnerPort,
  PermissionRegistry,
} from "@ekklesia/core/authorization";

/**
 * Who may read the administrative Account directory (ADR 0097 §2): one swappable authority.
 *
 * Today it is the platform owner, through the bypass, as for Settings → General, Branding, and System.
 * Task 21's delegable Settings permissions replace **only this value**: the directory and detail
 * routes, and the Settings response's `accounts` section, all decide through
 * {@link admitsAccountDirectory} with it, the Account service (`core/src/account/directory.ts`) takes
 * no authority, and the Dashboard never asks whether the viewer is an owner.
 */
export type AccountDirectoryAuthority = PermissionId | "platform-owner";

export const ACCOUNT_DIRECTORY_AUTHORITY: AccountDirectoryAuthority = "platform-owner";

export interface AccountDirectoryGateOptions {
  readonly authority: AccountDirectoryAuthority;
  readonly evaluator: AuthorizationEvaluator;
  readonly registry: PermissionRegistry;
  readonly platformOwners: AuthorizationPlatformOwnerPort;
}

/** Whether the directory's authority admits this principal. Throws on an evaluation failure, which
 * the caller answers as a sanitized `503`, never as a refusal. */
export async function admitsAccountDirectory(
  principal: EkklesiaPrincipal,
  options: AccountDirectoryGateOptions,
): Promise<boolean> {
  if (!isAuthenticatedPrincipal(principal)) return false;
  if (options.authority === "platform-owner") {
    return options.platformOwners.isActivePlatformOwner(principal.userId);
  }
  const declaration = options.registry.get(options.authority);
  if (declaration === undefined) return false;
  return (
    await options.evaluator.authorize({
      baseline: declaration.baseline,
      permission: declaration.id,
      principal,
    })
  ).allowed;
}
