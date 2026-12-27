/**
 * Whether `value` is an error of this name with one of these codes, from **any** copy of this
 * package. An installed module bundles its own `@ekklesia/contracts` (ADR 0049), so Core's instance
 * of a class and a module's class are different objects. An error class that crosses between them
 * answers `instanceof` with this, in its `Symbol.hasInstance`, so the check a module author writes
 * holds in an installed module exactly as it does in the module's own tests (issue #30).
 */
export function isErrorOf(value: unknown, name: string, codes: readonly string[]): boolean {
  if (!(value instanceof Error) || value.name !== name) {
    return false;
  }
  const { code } = value as { readonly code?: unknown };
  return typeof code === "string" && codes.includes(code);
}
