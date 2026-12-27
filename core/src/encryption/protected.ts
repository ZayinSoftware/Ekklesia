import { inspect } from "node:util";

/** What a protected value prints as, everywhere (ADR 0081 §5 and §12). */
export const PROTECTED_PLACEHOLDER = "[protected]";

/**
 * A decrypted value (ADR 0081 §5). Turned into text in any way, by `String`, a template, JSON,
 * `console`, or an error's message, it prints `[protected]`, so it does not reach a log or a response
 * by accident. `reveal()` returns the value, and is called only where the value is deliberately used.
 *
 * It prevents accidents by cooperating code. It is not a boundary: code in this process can always
 * call `reveal()` (ADR 0081 §12).
 */
export class Protected<T> {
  readonly #value: T;

  constructor(value: T) {
    this.#value = value;
    Object.freeze(this);
  }

  /** The value itself. Never pass it to a log, an error, or an unauthorized response. */
  reveal(): T {
    return this.#value;
  }

  toString(): string {
    return PROTECTED_PLACEHOLDER;
  }

  toJSON(): string {
    return PROTECTED_PLACEHOLDER;
  }

  toLocaleString(): string {
    return PROTECTED_PLACEHOLDER;
  }

  [Symbol.toPrimitive](): string {
    return PROTECTED_PLACEHOLDER;
  }

  [inspect.custom](): string {
    return PROTECTED_PLACEHOLDER;
  }
}

/** What opening a value gives when its key was destroyed: it was deliberately erased, which is neither
 * a fault nor a missing value (ADR 0081 §3 and §5). */
export const SHREDDED = Object.freeze({ shredded: true } as const);
export type Shredded = typeof SHREDDED;
