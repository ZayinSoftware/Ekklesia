import { exact, invalid } from "./installation-protocol.js";

/**
 * The values that the server's answers about modules and about the platform's own update are made of, each
 * read strictly: what isn't one makes the whole answer an invalid one.
 */

/** A module by name, as a person knows it. */
export interface NamedModule {
  readonly id: string;
  readonly name: string;
}

export function text(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > 1024) {
    throw invalid();
  }
  return value;
}

export function flag(value: unknown): boolean {
  if (typeof value !== "boolean") {
    throw invalid();
  }
  return value;
}

export function webAddress(value: unknown): string {
  const address = text(value);
  if (!URL.canParse(address) || new URL(address).protocol !== "https:") {
    throw invalid();
  }
  return address;
}

export function time(value: unknown): string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    throw invalid();
  }
  return value;
}

export function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw invalid();
  }
  return value;
}

export function oneOf<T extends string>(values: readonly T[], value: unknown): T {
  const known = values.find((candidate) => candidate === value);
  if (known === undefined) {
    throw invalid();
  }
  return known;
}

export function orNull<T>(parse: (value: unknown) => T, value: unknown): T | null {
  return value === null ? null : parse(value);
}

export function list<T>(parse: (value: unknown) => T, value: unknown): readonly T[] {
  if (!Array.isArray(value)) {
    throw invalid();
  }
  return Object.freeze(value.map(parse));
}

export function parseNamed(value: unknown): NamedModule {
  const { id, name } = exact(value, ["id", "name"]);
  return Object.freeze({ id: text(id), name: text(name) });
}
