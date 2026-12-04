/**
 * How a module decides, inside its own request handler, whether the request's principal may act on a
 * particular resource (ADR 0076 §7, ADR 0094). Core implements it on every module route's handler
 * context, bound to that request's principal: a module passes permissions and scopes, never a
 * principal, and every call is decided by Core's one evaluator, from a fresh read.
 *
 * - **Own namespace only.** A module checks the permissions its own manifest declares, at scope types
 *   those declarations accept (`scopes`, manifest version 10).
 * - **Unknown denies, strictly.** An undeclared permission, options other than absent or exactly
 *   `{ scopes? }`, a scope of a type the permission does not accept or with an empty identifier
 *   (`calendar.event:`), and a `filter` callback that does not return a list never allow: `check`
 *   returns `false`; `require` and `filter` throw {@link ModuleAuthorizationUsageError} on a
 *   development installation, so the mistake is seen, and deny on a production one.
 * - **Await every call.** On a route declared `scope: "in-handler"`, Core refuses a success unless a
 *   valid call has **completed** first. A call still pending, a mistaken one, or one whose evaluation
 *   failed does not count. It is a misuse detector, not a transaction: authorize before changing
 *   anything.
 * - **Candidate scopes come from the module's own stored record of the resource**, loaded
 *   server-side, never from a request body, query string, or header. The one exception is a route
 *   declared `scope: { param, type }`, whose path parameter identifies the resource it serves.
 * - **Existence is the module's to protect.** When a resource is missing or the principal may not
 *   view it, a module answers the same way (normally `404`), so a denial cannot be used to probe.
 */

/** At most this many candidate scopes in one `check` or `require`, and for one item of `filter`. */
export const MODULE_AUTHORIZATION_MAX_SCOPES = 16;

/** At most this many items in one `filter` call: a list endpoint pages. */
export const MODULE_AUTHORIZATION_FILTER_MAX_ITEMS = 500;

export interface ModuleAuthorizationOptions {
  /**
   * The resource's scopes, from the module's own stored record: the scope it belongs to and the
   * containers the module records for it, each `<scope-type>:<id>`. Absent or empty asks whether the
   * principal holds the permission unscoped (everywhere).
   */
  readonly scopes?: readonly string[];
}

export interface ModuleRequestAuthorization {
  /** Whether the principal holds `permission` unscoped, or at one of `options.scopes`. Never throws
   * for a bad argument: anything unknown or malformed is `false`. */
  check(permission: string, options?: ModuleAuthorizationOptions): Promise<boolean>;
  /** As `check`, but throws {@link ModuleAuthorizationDeniedError} when it is not held, which Core
   * answers with its standard `403` unless the handler catches it. A completed denial still counts as
   * a completed operation. */
  require(permission: string, options?: ModuleAuthorizationOptions): Promise<void>;
  /**
   * The items the principal may act on, in their order, from **one** evaluation for the whole list.
   * `scopesOf(item)` must return the item's scopes from the module's own record of it, as a list:
   * `[]` for an item with none, which is kept only for a principal who holds the permission unscoped.
   * At most {@link MODULE_AUTHORIZATION_FILTER_MAX_ITEMS} items, and
   * {@link MODULE_AUTHORIZATION_MAX_SCOPES} scopes per item. An empty list completes without a read.
   */
  filter<Item>(
    permission: string,
    items: readonly Item[],
    scopesOf: (item: Item) => readonly string[],
  ): Promise<Item[]>;
}

/**
 * Whether `value` is an error of this name and code, from **any** copy of this package. An installed
 * module bundles its own `@ekklesia/contracts` (ADR 0049), so Core's instance of a class and a
 * module's class are different objects; these errors cross between them, and `instanceof` must still
 * hold (issue #250).
 */
function isErrorOf(value: unknown, name: string, code: string): boolean {
  return (
    value instanceof Error &&
    value.name === name &&
    (value as { readonly code?: unknown }).code === code
  );
}

/**
 * Thrown by `require` when the principal does not hold the permission at the given scopes. Core
 * answers it with the same `403` as a route gate's denial (`AUTHORIZATION_DENIED`). A handler that
 * must not reveal whether a resource exists catches it, or uses `check`, and answers as it does for a
 * missing resource. `instanceof` holds across copies of this package.
 */
export class ModuleAuthorizationDeniedError extends Error {
  readonly code = "AUTHORIZATION_DENIED" as const;

  static override [Symbol.hasInstance](value: unknown): boolean {
    return isErrorOf(value, "ModuleAuthorizationDeniedError", "AUTHORIZATION_DENIED");
  }

  constructor() {
    super("The request's principal does not hold the required permission at this resource.");
    this.name = "ModuleAuthorizationDeniedError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

/**
 * A programming mistake in a call to `require` or `filter` (an undeclared permission, a scope type the
 * permission does not accept, a malformed scope, too many scopes or items), thrown on a development
 * installation only. It names no permission, scope, or value. `instanceof` holds across copies of
 * this package.
 */
export class ModuleAuthorizationUsageError extends Error {
  readonly code = "MODULE_AUTHORIZATION_USAGE" as const;

  static override [Symbol.hasInstance](value: unknown): boolean {
    return isErrorOf(value, "ModuleAuthorizationUsageError", "MODULE_AUTHORIZATION_USAGE");
  }

  constructor() {
    super(
      "A module authorization call named a permission this module does not declare, a scope type it does not accept, a malformed scope, or too many scopes or items.",
    );
    this.name = "ModuleAuthorizationUsageError";
    this.stack = `${this.name}: ${this.message}`;
  }
}
