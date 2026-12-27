/**
 * Whether `value` is an error of this name with one of these codes, from **any** copy of this
 * package. A module's browser artifact bundles its own `@ekklesia/module-ui-sdk`, so the host's
 * instance of a class and the module's class are different objects. An error class the host throws
 * into module code answers `instanceof` with this, in its `Symbol.hasInstance` (issue #30).
 */
export function isErrorOf(value: unknown, name: string, codes: object): boolean {
  if (!(value instanceof Error) || value.name !== name) {
    return false;
  }
  const { code } = value as { readonly code?: unknown };
  return typeof code === "string" && Object.hasOwn(codes, code);
}
