import { moduleIdSchema, semanticVersionSchema } from "@ekklesia/contracts";

/**
 * Reading what this server's installer tells the platform: small JSON documents that
 * `deploy/ekklesia-install` writes as root and the API reads (ADR 0143 §3, ADR 0152 §2).
 *
 * **Strict.** Each document is read whole or not at all: an unknown key, a wrong format, or a value
 * outside its rule, and it is unreadable.
 */
export class Unreadable extends Error {}

export type Read<T> = (value: unknown) => T;

export function unreadable(): never {
  throw new Unreadable();
}

export function matching(pattern: RegExp): Read<string> {
  return (value) => (typeof value === "string" && pattern.test(value) ? value : unreadable());
}

/** One of the manifest contract's own rules, so a value means here what it means there. */
export function contract(schema: {
  safeParse(value: unknown): { readonly success: boolean };
}): Read<string> {
  return (value) =>
    typeof value === "string" && schema.safeParse(value).success ? value : unreadable();
}

export function oneOf<const T extends string>(values: readonly T[]): Read<T> {
  return (value) => values.find((candidate) => candidate === value) ?? unreadable();
}

export function words(maximum: number): Read<string> {
  return (value) =>
    typeof value === "string" &&
    value.trim() === value &&
    value.length > 0 &&
    value.length <= maximum
      ? value
      : unreadable();
}

export function nullable<T>(read: Read<T>): Read<T | null> {
  return (value) => (value === null ? null : read(value));
}

export function listOf<T>(read: Read<T>): Read<readonly T[]> {
  return (value) => (Array.isArray(value) ? value.map(read) : unreadable());
}

/** An object with exactly these keys, and any of the optional ones. */
export function record(
  value: unknown,
  keys: readonly string[],
  optional: readonly string[] = [],
): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    unreadable();
  }
  const present = Object.keys(value);
  if (
    keys.some((key) => !present.includes(key)) ||
    present.some((key) => !keys.includes(key) && !optional.includes(key))
  ) {
    unreadable();
  }
  return value as Readonly<Record<string, unknown>>;
}

export const flag: Read<boolean> = (value) => (typeof value === "boolean" ? value : unreadable());
/** A SHA-256. */
export const digest = matching(/^[0-9a-f]{64}$/u);
/** A moment as the installer writes one: RFC 3339 in UTC, to the second. */
export const instant = matching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u);
/** What a request, and a planned update, is called: 32 characters nobody can guess. */
export const REQUEST_ID = /^[0-9a-f]{32}$/u;
export const requestId = matching(REQUEST_ID);
export const moduleId = contract(moduleIdSchema);
export const version = contract(semanticVersionSchema);

const MIGRATION = /^[a-z][a-z0-9-]*:[A-Za-z0-9_-]{1,200}$/u;

/** A migration a person approves with an offer: this one, with exactly these bytes. */
export interface OfferedMigration {
  readonly id: string;
  readonly sha256: string;
}

export const offeredMigration: Read<OfferedMigration> = (value) => {
  const given = record(value, ["id", "sha256"]);
  return { id: matching(MIGRATION)(given.id), sha256: digest(given.sha256) };
};

/** The document in `text`, or `undefined` when it isn't whole and valid, or is longer than `maximum`. */
export function readDocument<T>(text: string, maximum: number, read: Read<T>): T | undefined {
  try {
    return text.length > maximum ? undefined : read(JSON.parse(text));
  } catch (error) {
    if (error instanceof Unreadable || error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  }
}
