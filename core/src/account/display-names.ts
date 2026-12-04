import {
  ACCOUNT_LOOKUP_MAX_IDENTIFIERS,
  type AccountDisplayNameResult,
  AccountLookupError,
  type EkklesiaPrincipal,
  type EkklesiaUserId,
  isEkklesiaUserId,
  type ModuleAccountDisplayNames,
} from "@ekklesia/contracts";
import type { AuthorizationEvaluator } from "../authorization/evaluator.js";
import { CORE_ACCOUNTS_DISPLAY_NAMES_READ } from "../authorization/permissions.js";

/**
 * The display-name resolver (ADR 0075 §2, ADR 0088 §8): built per request, bound to that request's
 * principal, for a module route whose manifest declares `account.displayNames`. It takes identifiers
 * only, never a principal, so a module cannot resolve names on anyone else's behalf.
 *
 * Every call checks, in order, and runs no query until all pass:
 * 1. the module's declaration, again (defense in depth: the resolver exists only for a module that
 *    declares it);
 * 2. at most 100 identifiers;
 * 3. the principal: an authenticated human only, never anonymous or a device;
 * 4. `core.accounts.display-names.read`, through Core's evaluator, deny by default.
 *
 * A denial is `ACCOUNT_DISPLAY_NAMES_DENIED`, with no result at all. An identifier Core does not know
 * gets `null`, without saying whether it ever existed. A deactivated Account's name is returned: it
 * still exists, and the name is how its history is shown. Never an email, a verification state, a
 * credential, or a Person.
 */

export interface DisplayNameQueryable {
  query<Row extends Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ readonly rows: Row[] }>;
}

export interface CreateAccountDisplayNameResolverOptions {
  readonly queryable: DisplayNameQueryable;
  readonly evaluator: AuthorizationEvaluator;
  readonly principal: EkklesiaPrincipal;
  /** Whether the module's manifest declares `account.displayNames`. */
  readonly declared: boolean;
}

export function createAccountDisplayNameResolver(
  options: CreateAccountDisplayNameResolverOptions,
): ModuleAccountDisplayNames {
  return Object.freeze({
    async displayNames(
      accountIds: readonly EkklesiaUserId[],
    ): Promise<readonly AccountDisplayNameResult[]> {
      if (!options.declared) {
        throw new AccountLookupError("ACCOUNT_DISPLAY_NAMES_DENIED");
      }
      if (!Array.isArray(accountIds) || accountIds.some((id) => typeof id !== "string")) {
        throw new TypeError("An account lookup takes an array of account identifiers.");
      }
      // Every value is matched exactly (ADR 0100 §2), never skipped: a skipped value would read as an
      // Account with no name. A value outside the identifier contract names no Account, so the lookup
      // is refused rather than answered.
      if (accountIds.some((id) => !isEkklesiaUserId(id))) {
        throw new TypeError("An account lookup takes Account identifiers, exactly as given.");
      }
      if (accountIds.length > ACCOUNT_LOOKUP_MAX_IDENTIFIERS) {
        throw new AccountLookupError("ACCOUNT_LOOKUP_TOO_MANY_IDENTIFIERS");
      }
      if (options.principal.kind !== "authenticated") {
        throw new AccountLookupError("ACCOUNT_DISPLAY_NAMES_DENIED");
      }
      const decision = await options.evaluator.authorize({
        baseline: "restricted",
        permission: CORE_ACCOUNTS_DISPLAY_NAMES_READ,
        principal: options.principal,
      });
      if (!decision.allowed) {
        throw new AccountLookupError("ACCOUNT_DISPLAY_NAMES_DENIED");
      }
      const candidates = [...new Set(accountIds)];
      const names = new Map<string, string>();
      if (candidates.length > 0) {
        const result = await options.queryable.query<{ id: string; name: string }>(
          "SELECT id, name FROM ekklesia_core_user WHERE id = ANY($1::text[])",
          [candidates],
        );
        for (const row of result.rows) {
          names.set(row.id, row.name);
        }
      }
      return Object.freeze(
        accountIds.map((accountId) =>
          Object.freeze({ accountId, displayName: names.get(accountId) ?? null }),
        ),
      );
    },
  });
}
