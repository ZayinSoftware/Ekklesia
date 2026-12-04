import {
  type AuthorizationScope,
  type EkklesiaPrincipal,
  MODULE_AUTHORIZATION_FILTER_MAX_ITEMS,
  MODULE_AUTHORIZATION_MAX_SCOPES,
  ModuleAuthorizationDeniedError,
  ModuleAuthorizationUsageError,
  type ModuleRequestAuthorization,
  type ModuleRouteScopeDeclaration,
  safeParseAuthorizationScope,
} from "@ekklesia/contracts";
import type {
  AuthorizationEvaluator,
  AuthorizationHolding,
  PermissionRegistry,
} from "@ekklesia/core/authorization";

/**
 * Module runtime authorization (ADR 0076 §7, ADR 0094): what a scoped route gate decides, and the
 * `check`, `require`, and `filter` a handler receives, bound to its request's principal. Every answer
 * is Core's one evaluator's, read afresh for each call; nothing is cached between calls.
 */

/** Each module's own permissions and the scope types each accepts (manifest version 10's `scopes`;
 * none for a version 8 or 9 permission). Composed from the discovered modules at startup. */
export type ModulePermissionScopeTypes = ReadonlyMap<
  string,
  ReadonlyMap<string, readonly string[]>
>;

/**
 * Each module's own permissions with the scope types each accepts, from the running modules'
 * manifests: version 10's `scopes`, and none for a version 8 or 9 permission. The same declarations
 * the runtime checked route scopes against at registration.
 */
export function modulePermissionScopeTypes(
  modules: readonly {
    readonly manifest: { readonly id: string; readonly permissions: readonly object[] };
  }[],
): ModulePermissionScopeTypes {
  return new Map(
    modules.map((module) => [
      module.manifest.id,
      new Map(
        module.manifest.permissions.map((declaration) => {
          const { id, scopes } = declaration as { readonly id: string; readonly scopes?: unknown };
          return [
            id,
            Array.isArray(scopes) ? Object.freeze(scopes.map(String)) : Object.freeze([]),
          ] as const;
        }),
      ),
    ]),
  );
}

/**
 * What the handler context's authorization reports back to its route, for ADR 0094 §5's guard. One
 * per request: nothing is shared between requests.
 */
export interface ModuleAuthorizationUse {
  /**
   * Whether a **valid** `check`, `require`, or `filter` has **completed** its evaluation: its
   * arguments passed every rule, and the evaluator answered. A call still pending, a malformed one,
   * and one whose evaluation failed never set it. What the handler did with the answer is the
   * module's, and is not judged.
   */
  completed: boolean;
}

/**
 * The candidate scope a `param` route checks: `<type>:<path parameter>`, exactly. A value that is
 * missing, or does not make exactly a valid scope (too long, or changed by the scope grammar), gives
 * no candidate, and the gate denies: it never falls back to an unscoped check.
 */
export function routeScopeCandidate(
  scope: Exclude<ModuleRouteScopeDeclaration, string>,
  params: Readonly<Record<string, string>>,
): AuthorizationScope | undefined {
  const value = Object.hasOwn(params, scope.param) ? params[scope.param] : undefined;
  if (value === undefined || value.length === 0) {
    return undefined;
  }
  const candidate = `${scope.type}:${value}`;
  const parsed = safeParseAuthorizationScope(candidate);
  return parsed.success && parsed.data === candidate ? parsed.data : undefined;
}

/** Whether a holding allows any of `scopes` (or, with none, an unscoped check), as `authorize` would. */
export function holdingAllows(holding: AuthorizationHolding, scopes: readonly string[]): boolean {
  switch (holding.kind) {
    case "all":
      return true;
    case "unscoped":
      return scopes.length === 0;
    case "scopes":
      return scopes.some((scope) => holding.scopes.includes(scope as AuthorizationScope));
    default:
      return false;
  }
}

export interface CreateModuleRequestAuthorizationOptions {
  readonly evaluator: AuthorizationEvaluator;
  readonly registry: PermissionRegistry;
  readonly principal: EkklesiaPrincipal;
  /** This module's own permissions and the scope types each accepts. */
  readonly permissions: ReadonlyMap<string, readonly string[]>;
  /** A development installation throws a usage error where a production one denies. */
  readonly environment: "development" | "production";
  readonly use: ModuleAuthorizationUse;
}

/**
 * The handler context's `authorization` (ADR 0094 §4). A permission must be one this module declares
 * and the registry holds; each scope must be a valid resource scope (`resourceScopes`), of a type the
 * permission's declaration accepts, at most {@link MODULE_AUTHORIZATION_MAX_SCOPES} at once; and
 * `options` must be absent or exactly `{ scopes? }`. Anything else is a usage mistake: `check`
 * answers `false`, and `require` and `filter` throw `ModuleAuthorizationUsageError` on a development
 * installation and deny on a production one. A usage mistake never counts toward the guard.
 *
 * Every promise it returns already has a handler attached, so a call the module starts and never
 * awaits cannot become an unhandled rejection in the API process; a module that awaits it still
 * receives its rejection. An evaluation failure propagates to the module; uncaught, the route answers
 * it with `503`.
 */
export function createModuleRequestAuthorization(
  options: CreateModuleRequestAuthorizationOptions,
): ModuleRequestAuthorization {
  const declarationOf = (permission: unknown) => {
    if (typeof permission !== "string" || !options.permissions.has(permission)) {
      return undefined;
    }
    return options.registry.get(permission);
  };
  /**
   * A resource's scopes, if `scopes` is a list of at most 16, each exactly a valid scope with a
   * non-empty identifier, of a type the permission accepts; `undefined` otherwise. A list is
   * required: an absent `scopes` option is resolved by `optionScopes` before this.
   */
  const resourceScopes = (permission: string, scopes: unknown): readonly string[] | undefined => {
    if (!Array.isArray(scopes) || scopes.length > MODULE_AUTHORIZATION_MAX_SCOPES) return undefined;
    const accepted = options.permissions.get(permission) ?? [];
    for (const scope of scopes) {
      if (typeof scope !== "string") return undefined;
      const parsed = safeParseAuthorizationScope(scope);
      const at = scope.indexOf(":");
      // A typed resource scope: an accepted type, a colon, and an identifier that is not empty.
      // The identifier is otherwise opaque (spaces and further colons included), and the stored
      // scope grammar is not narrowed (ADR 0094 §4).
      if (!parsed.success || parsed.data !== scope || at < 1 || at === scope.length - 1) {
        return undefined;
      }
      if (!accepted.includes(scope.slice(0, at))) return undefined;
    }
    return scopes as readonly string[];
  };
  /** `check` and `require`'s options: absent, or exactly `{ scopes? }` with a valid list. An
   * omitted `scopes` asks about the permission unscoped, as an explicitly empty list does. */
  const optionScopes = (permission: string, given: unknown): readonly string[] | undefined => {
    if (given === undefined) return [];
    if (typeof given !== "object" || given === null || Array.isArray(given)) return undefined;
    if (Object.keys(given).some((key) => key !== "scopes")) return undefined;
    const scopes = (given as { readonly scopes?: unknown }).scopes;
    return scopes === undefined ? [] : resourceScopes(permission, scopes);
  };
  const misuse = (): never => {
    throw options.environment === "development"
      ? new ModuleAuthorizationUsageError()
      : new ModuleAuthorizationDeniedError();
  };
  /** Marks a valid evaluation completed, only once the evaluator has answered. */
  const completed = <Value>(value: Value): Value => {
    options.use.completed = true;
    return value;
  };
  /** The module receives `work` itself; the attached handler only keeps a detached rejection from
   * being unhandled. */
  const observed = <Value>(work: Promise<Value>): Promise<Value> => {
    work.catch(() => undefined);
    return work;
  };
  const decide = async (permission: unknown, given: unknown): Promise<boolean | "invalid"> => {
    const declaration = declarationOf(permission);
    if (declaration === undefined) return "invalid";
    const scopes = optionScopes(declaration.id, given);
    if (scopes === undefined) return "invalid";
    const decision = await options.evaluator.authorize({
      baseline: declaration.baseline,
      permission: declaration.id,
      principal: options.principal,
      scopes,
    });
    return completed(decision.allowed);
  };

  const authorization: ModuleRequestAuthorization = {
    check: (permission, checkOptions) =>
      observed(
        (async () => {
          const result = await decide(permission, checkOptions);
          return result === true;
        })(),
      ),
    filter: (permission, items, scopesOf) =>
      observed(
        (async () => {
          const declaration = declarationOf(permission);
          if (
            declaration === undefined ||
            !Array.isArray(items) ||
            items.length > MODULE_AUTHORIZATION_FILTER_MAX_ITEMS ||
            typeof scopesOf !== "function"
          ) {
            return options.environment === "development" ? misuse() : [];
          }
          // The callback must return a list: `undefined`, `null`, or anything else is a mistake,
          // never an unscoped item. In production such an item is excluded, and the call, being
          // mistaken, does not count toward the guard.
          const itemScopes = items.map((item) => resourceScopes(declaration.id, scopesOf(item)));
          const mistaken = itemScopes.some((scopes) => scopes === undefined);
          if (mistaken && options.environment === "development") {
            misuse();
          }
          const settled = <Kept>(kept: Kept): Kept => (mistaken ? kept : completed(kept));
          if (items.length === 0) {
            // Nothing to decide, and nothing to read: a valid call over an empty list completes.
            return settled([]);
          }
          // One evaluation for the whole list: where the principal holds the permission, then each
          // item against it, which is exactly what `authorize` would decide for it (ADR 0094 §3).
          const [holding] = await options.evaluator.holdingsMany(options.principal, [
            { baseline: declaration.baseline, permission: declaration.id },
          ]);
          return settled(
            items.filter((_, index) => {
              const scopes = itemScopes[index];
              return (
                scopes !== undefined && holding !== undefined && holdingAllows(holding, scopes)
              );
            }),
          );
        })(),
      ),
    require: (permission, requireOptions) =>
      observed(
        (async () => {
          const result = await decide(permission, requireOptions);
          if (result === "invalid") {
            misuse();
          }
          if (result !== true) {
            throw new ModuleAuthorizationDeniedError();
          }
        })(),
      ),
  };
  return Object.freeze(authorization);
}
