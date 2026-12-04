/**
 * Permission, scope-type, and module ids: `@ekklesia/contracts`' identifier grammars
 * (`permissionIdSchema`, `scopeTypeIdSchema`, `moduleIdSchema`), which the shell may not import
 * (ADR 0024). An `apps/api` test holds them equal.
 *
 * A file of its own, free of every browser global and every import, because the route table
 * (`dashboard-routes.ts`, which `apps/api` also reads) and the access protocol both read it. Every id
 * it accepts begins with a lowercase letter and holds only `a-z`, `0-9`, `.` and `-`, so it is the
 * same text percent-encoded or not, can never be read as an option, and needs no shell quoting
 * (ADR 0097 design §3.17).
 */

const NAMESPACED_IDENTIFIER =
  /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)+$/u;

/** `@ekklesia/contracts`' local identifier grammar, a module id's (`moduleIdSchema`). */
const LOCAL_IDENTIFIER = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

/** A module id, by the contract's grammar and length (1–64). It holds no `.` and no `:`. */
export function isModuleId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 64 &&
    LOCAL_IDENTIFIER.test(value)
  );
}

/** A permission id, by the contract's grammar and length (3–160). */
export function isPermissionId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 3 &&
    value.length <= 160 &&
    NAMESPACED_IDENTIFIER.test(value)
  );
}

/** A scope-type id, by the contract's grammar and length (3–96). */
export function isScopeTypeId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 3 &&
    value.length <= 96 &&
    NAMESPACED_IDENTIFIER.test(value)
  );
}
