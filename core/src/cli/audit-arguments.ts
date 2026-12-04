import { userInfo } from "node:os";

/**
 * Argument parsing for the audit commands (plan task 12). Pure, and imports nothing from Ekklesia,
 * so the standalone verifier can use it. Strict: an unknown flag, a missing value, or an extra
 * positional argument is a usage error, never ignored. A `--` separator (which `pnpm` passes through)
 * is skipped. A multi-value flag takes every following argument up to the next flag:
 * `--anchors a.json b.txt`.
 */

export class AuditCommandUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuditCommandUsageError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

export interface AuditArgumentSpec {
  readonly values?: readonly string[];
  readonly multi?: readonly string[];
  readonly booleans?: readonly string[];
  /** How many positional arguments are allowed. */
  readonly positional?: number;
}

export interface ParsedAuditArguments {
  readonly values: ReadonlyMap<string, readonly string[]>;
  readonly booleans: ReadonlySet<string>;
  readonly positional: readonly string[];
}

export function parseAuditArguments(
  argv: readonly string[],
  spec: AuditArgumentSpec,
): ParsedAuditArguments {
  const valueFlags = new Set(spec.values ?? []);
  const multiFlags = new Set(spec.multi ?? []);
  const booleanFlags = new Set(spec.booleans ?? []);
  const values = new Map<string, string[]>();
  const booleans = new Set<string>();
  const positional: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] as string;
    if (argument === "--") {
      continue;
    }
    if (!argument.startsWith("--")) {
      positional.push(argument);
      continue;
    }
    if (booleanFlags.has(argument)) {
      booleans.add(argument);
      continue;
    }
    if (valueFlags.has(argument)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new AuditCommandUsageError(`${argument} needs a value.`);
      }
      if (values.has(argument)) {
        throw new AuditCommandUsageError(`${argument} may be given once.`);
      }
      values.set(argument, [value]);
      index += 1;
      continue;
    }
    if (multiFlags.has(argument)) {
      const collected = values.get(argument) ?? [];
      let next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new AuditCommandUsageError(`${argument} needs at least one value.`);
      }
      while (next !== undefined && !next.startsWith("--")) {
        collected.push(next);
        index += 1;
        next = argv[index + 1];
      }
      values.set(argument, collected);
      continue;
    }
    throw new AuditCommandUsageError(`Unknown option ${argument.slice(0, 40)}.`);
  }
  if (positional.length > (spec.positional ?? 0)) {
    throw new AuditCommandUsageError("Too many arguments.");
  }
  return Object.freeze({ values, booleans, positional: Object.freeze(positional) });
}

export function singleValue(parsed: ParsedAuditArguments, flag: string): string | undefined {
  return parsed.values.get(flag)?.[0];
}

/** The operator label, required: who is acting, recorded as given and never verified. */
export function requireOperatorLabel(parsed: ParsedAuditArguments): string {
  const label = singleValue(parsed, "--operator")?.trim();
  if (label === undefined || label.length === 0 || label.length > 200) {
    throw new AuditCommandUsageError(
      "--operator <label> is required: who is acting (recorded as given, not verified).",
    );
  }
  return label;
}

/** The operating-system user, recorded beside the label (unverified, ADR 0080 §2). */
export function operatingSystemUser(): string | undefined {
  try {
    const name = userInfo().username;
    return typeof name === "string" && name.length > 0 && name.length <= 200 ? name : undefined;
  } catch {
    return undefined;
  }
}
