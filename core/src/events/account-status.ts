import {
  ACCOUNT_LOOKUP_MAX_IDENTIFIERS,
  AccountLookupError,
  type AccountStatusResult,
  type EkklesiaUserId,
  isEkklesiaUserId,
  type ModuleAccountStatusLookup,
  type ModuleId,
} from "@ekklesia/contracts";
import type { ModuleAccessKind } from "../database/module-roles.js";

/**
 * The account status lookup (ADR 0075 §2; ADR 0085 §6.4), for modules that declare account events:
 * `active`, `deactivated`, or `absent` per identifier, at most 100 per call, one result for every
 * identifier asked about, in the order asked. `deactivated` is an Account with a row in
 * `ekklesia_core_account_status` (ADR 0088 §2, plan task 15).
 *
 * `absent` never says whether an identifier was ever valid, and identifiers are never reused, so it
 * is final (ADR 0075 §1). The lookup only reads, on whatever transaction it is given:
 *
 * - **On Core's own connection,** it reads Core's Account tables.
 * - **In a handler's transaction** (`inModuleTransaction`), it asks a database function (ADR 0153 §4;
 *   migration 0030), because that connection is the module's. It runs there (ADR 0085 §6.3) so that it
 *   sees the state the handler's effects will commit against.
 */

export interface AccountStatusQueryable {
  query<Row extends Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ readonly rows: Row[] }>;
}

interface StatusRow extends Record<string, unknown> {
  readonly id: string;
  readonly deactivated: boolean;
}

export function createAccountStatusLookup(
  queryable: AccountStatusQueryable,
  inModuleTransaction?: { readonly moduleId: ModuleId; readonly access: ModuleAccessKind },
): ModuleAccountStatusLookup {
  const read = (candidates: readonly string[]) => {
    if (inModuleTransaction === undefined) {
      return queryable.query<StatusRow>(
        `SELECT u.id,
                  EXISTS (SELECT 1 FROM ekklesia_core_account_status AS s WHERE s.user_id = u.id) AS deactivated
             FROM ekklesia_core_user AS u WHERE u.id = ANY($1::text[])`,
        [candidates],
      );
    }
    return inModuleTransaction.access === "logins"
      ? queryable.query<StatusRow>(
          `SELECT account_id AS id, deactivated
             FROM public.ekklesia_core_module_account_status($1::text[])`,
          [candidates],
        )
      : queryable.query<StatusRow>(
          `SELECT account_id AS id, deactivated
             FROM public.ekklesia_core_module_account_status_as($1::text, $2::text[])`,
          [inModuleTransaction.moduleId, candidates],
        );
  };
  return Object.freeze({
    async status(accountIds: readonly EkklesiaUserId[]): Promise<readonly AccountStatusResult[]> {
      if (!Array.isArray(accountIds) || accountIds.some((id) => typeof id !== "string")) {
        throw new TypeError("An account lookup takes an array of account identifiers.");
      }
      if (accountIds.length > ACCOUNT_LOOKUP_MAX_IDENTIFIERS) {
        throw new AccountLookupError("ACCOUNT_LOOKUP_TOO_MANY_IDENTIFIERS");
      }
      // Every value is matched exactly (ADR 0100 §2), never skipped: `absent` is final (ADR 0085), so
      // a skipped value would tell a module to remove an Account that exists. A value outside the
      // identifier contract is refused instead, never answered `absent`.
      if (accountIds.some((id) => !isEkklesiaUserId(id))) {
        throw new TypeError("An account lookup takes Account identifiers, exactly as given.");
      }
      const candidates = [...new Set(accountIds)];
      const present = new Map<string, boolean>();
      if (candidates.length > 0) {
        const result = await read(candidates);
        for (const row of result.rows) {
          present.set(row.id, row.deactivated === true);
        }
      }
      return Object.freeze(
        accountIds.map((accountId) =>
          Object.freeze({
            accountId,
            status: !present.has(accountId)
              ? "absent"
              : present.get(accountId) === true
                ? "deactivated"
                : "active",
          } as const),
        ),
      );
    },
  });
}
