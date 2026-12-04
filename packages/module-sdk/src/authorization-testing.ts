import {
  MODULE_AUTHORIZATION_FILTER_MAX_ITEMS,
  MODULE_AUTHORIZATION_MAX_SCOPES,
  ModuleAuthorizationDeniedError,
  ModuleAuthorizationUsageError,
  type ModuleRequestAuthorization,
} from "@ekklesia/contracts";

/**
 * A stand-in for `context.authorization`, for a module's own tests (ADR 0094 §5). Core answers a
 * route declared `scope: "in-handler"` with a `500` when its handler returns success without having
 * **completed** a valid authorization operation. Until the module CI harness (ADR 0047) checks that
 * for every module, a module proves it in its own tests with this recorder:
 *
 * ```ts
 * const recorder = createModuleAuthorizationRecorder({ "notes.read": ["notes.board:1"] });
 * const response = await handler(request, { ...context, authorization: recorder.authorization });
 * // Read straight after the handler answered, as Core does.
 * expect(response.status < 400 && !recorder.qualified()).toBe(false);
 * ```
 *
 * It behaves as Core does, as far as a test can:
 * - **It answers later.** A decision completes only after the current task: a handler that forgets
 *   to `await` a call, and answers at once, returns before it completes, and `qualified()` is then
 *   `false`, exactly as Core's guard would refuse it. A handler that awaits something else slower
 *   first can let a detached call complete in the meantime, here as in Core: the guard catches a
 *   call still pending when the handler answers, not every missing `await`.
 * - **It contains detached calls**, as Core does: one never awaited cannot become an unhandled
 *   rejection.
 * - **It validates like Core:** options absent or exactly `{ scopes? }`; at most 16 scopes, each
 *   `<type>:<identifier>` with a non-empty identifier; a `filter` callback that returns a list; at
 *   most 500 items. A mistake is recorded as invalid and never completes: `check` answers `false`,
 *   and `require` and `filter` throw `ModuleAuthorizationUsageError`, as a development installation
 *   does.
 * - **It decides** for a principal holding exactly `holdings`: `"all"` (unscoped) matches anything,
 *   a list of scopes matches only those, and a permission not listed is not held.
 *
 * It does not know your manifest: it does not check that a permission or scope type is declared.
 * It never reads a database, and is for tests only.
 */
export interface ModuleAuthorizationRecorder {
  readonly authorization: ModuleRequestAuthorization;
  /** Every call, in order. Each entry is updated when its decision completes. */
  readonly calls: readonly ModuleAuthorizationRecordedCall[];
  /** Whether a valid operation has completed so far: what Core's `in-handler` guard asks of a
   * success. Read it straight after the handler answers. */
  qualified(): boolean;
}

export interface ModuleAuthorizationRecordedCall {
  readonly method: "check" | "require" | "filter";
  readonly permission: string;
  /** Whether its arguments passed Core's rules. An invalid call never completes. */
  readonly valid: boolean;
  /** Whether its decision has completed. */
  readonly completed: boolean;
  /** Once completed: `check` and `require`, whether it was held; `filter`, how many items were
   * kept. */
  readonly result?: boolean | number;
}

interface MutableCall {
  method: ModuleAuthorizationRecordedCall["method"];
  permission: string;
  valid: boolean;
  completed: boolean;
  result?: boolean | number;
}

/** After the current task, so a decision is never complete before an un-awaited handler returns. */
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** `<type>:<identifier>`, with a non-empty identifier: a resource scope's shape, as Core checks it
 * (Core also checks the type is one the permission accepts). */
function resourceScopes(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length > MODULE_AUTHORIZATION_MAX_SCOPES) return undefined;
  for (const scope of value) {
    if (typeof scope !== "string" || scope.trim() !== scope || scope.length > 256) return undefined;
    const at = scope.indexOf(":");
    if (at < 1 || at === scope.length - 1) return undefined;
  }
  return value as readonly string[];
}

function optionScopes(given: unknown): readonly string[] | undefined {
  if (given === undefined) return [];
  if (typeof given !== "object" || given === null || Array.isArray(given)) return undefined;
  if (Object.keys(given).some((key) => key !== "scopes")) return undefined;
  const scopes = (given as { readonly scopes?: unknown }).scopes;
  return scopes === undefined ? [] : resourceScopes(scopes);
}

export function createModuleAuthorizationRecorder(
  holdings: Readonly<Record<string, "all" | readonly string[]>>,
): ModuleAuthorizationRecorder {
  const calls: MutableCall[] = [];
  const holds = (permission: string, scopes: readonly string[]): boolean => {
    const held = Object.hasOwn(holdings, permission) ? holdings[permission] : undefined;
    if (held === undefined) return false;
    if (held === "all") return true;
    return scopes.some((scope) => held.includes(scope));
  };
  const record = (method: MutableCall["method"], permission: unknown, valid: boolean) => {
    const call: MutableCall = {
      completed: false,
      method,
      permission: String(permission),
      valid: valid && typeof permission === "string",
    };
    calls.push(call);
    return call;
  };
  const complete = <Value extends boolean | number>(call: MutableCall, result: Value): Value => {
    call.completed = true;
    call.result = result;
    return result;
  };

  /** As Core does: a call the handler never awaits cannot become an unhandled rejection. */
  const observed = <Value>(work: Promise<Value>): Promise<Value> => {
    work.catch(() => undefined);
    return work;
  };
  const methods: ModuleRequestAuthorization = {
    check: async (permission, options) => {
      const scopes = optionScopes(options);
      const call = record("check", permission, scopes !== undefined);
      if (!call.valid || scopes === undefined) return false;
      await nextTask();
      return complete(call, holds(permission, scopes));
    },
    filter: async (permission, items, scopesOf) => {
      const call = record(
        "filter",
        permission,
        Array.isArray(items) &&
          items.length <= MODULE_AUTHORIZATION_FILTER_MAX_ITEMS &&
          typeof scopesOf === "function",
      );
      if (!call.valid) throw new ModuleAuthorizationUsageError();
      const itemScopes = items.map((item) => resourceScopes(scopesOf(item)));
      if (itemScopes.some((scopes) => scopes === undefined)) {
        call.valid = false;
        throw new ModuleAuthorizationUsageError();
      }
      await nextTask();
      const kept = items.filter((_, index) =>
        holds(permission, itemScopes[index] as readonly string[]),
      );
      complete(call, kept.length);
      return kept;
    },
    require: async (permission, options) => {
      const scopes = optionScopes(options);
      const call = record("require", permission, scopes !== undefined);
      if (!call.valid || scopes === undefined) throw new ModuleAuthorizationUsageError();
      await nextTask();
      if (!complete(call, holds(permission, scopes))) {
        throw new ModuleAuthorizationDeniedError();
      }
    },
  };
  const authorization: ModuleRequestAuthorization = {
    check: (permission, options) => observed(methods.check(permission, options)),
    filter: (permission, items, scopesOf) => observed(methods.filter(permission, items, scopesOf)),
    require: (permission, options) => observed(methods.require(permission, options)),
  };
  return Object.freeze({
    authorization: Object.freeze(authorization),
    calls,
    qualified: () => calls.some((call) => call.valid && call.completed),
  });
}
