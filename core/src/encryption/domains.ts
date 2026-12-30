import { moduleIdSchema } from "@ekklesia/contracts";
import { EncryptionError } from "./errors.js";

/**
 * Key domains (ADR 0081 §3): (`owner`, `domain id`, `data class`). Each has its own keys, so a key
 * from one domain opens nothing in another.
 *
 * - The owner is `core`, or `module:<id>`. Core builds a module's owner from the id it bound; a
 *   module never names one.
 * - The class is `personal`, `sensitive`, or `safeguarding`. There is no domain for `public` or
 *   `operational` data, which platform encryption never covers (ADR 0081 §1).
 *
 * **No domain can hold end-to-end keys (ADR 0081 §11, ADR 0078 §8).** The installation can always
 * recover what platform encryption seals, so an end-to-end key kept in a domain would be escrow. Two
 * things prevent it: every platform key is generated here and none is ever taken from a caller, and
 * the names below are refused for a domain, whoever its owner is.
 */
export const ENCRYPTED_DATA_CLASSES = Object.freeze([
  "personal",
  "sensitive",
  "safeguarding",
] as const);
export type EncryptedDataClass = (typeof ENCRYPTED_DATA_CLASSES)[number];

export interface EncryptionDomain {
  readonly owner: string;
  /** Without its owner: `audit.justification`, `person.contact`. */
  readonly id: string;
  readonly dataClass: EncryptedDataClass;
}

/** Words no segment of a domain id may be, or start with: they name end-to-end key material. */
const END_TO_END_NAMES = Object.freeze(["chat", "e2e", "e2ee", "end-to-end", "mls"] as const);

/** Whose data a key protects: exactly one person, household, or Account. The owner declares the types
 * (People has `person` and `household`; Core has `account`) and chooses the ids, which are opaque. */
export interface EncryptionSubject {
  readonly type: string;
  readonly id: string;
}

const subjectTypePattern = /^[a-z][a-z0-9-]{0,49}$/u;
const dottedIdPattern = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/u;
const DOTTED_ID_MAX_LENGTH = 100;
const RECORD_ID_MAX_LENGTH = 200;

function invalid(): never {
  throw new EncryptionError("ENCRYPTION_INPUT_INVALID");
}

function dottedId(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > DOTTED_ID_MAX_LENGTH ||
    !dottedIdPattern.test(value)
  ) {
    invalid();
  }
  return value;
}

function namesEndToEndKeys(id: string): boolean {
  return id
    .split(".")
    .some((segment) =>
      END_TO_END_NAMES.some((name) => segment === name || segment.startsWith(`${name}-`)),
    );
}

function domainOf(owner: string, id: unknown, dataClass: unknown): EncryptionDomain {
  const checked = dottedId(id);
  if (
    namesEndToEndKeys(checked) ||
    !(ENCRYPTED_DATA_CLASSES as readonly unknown[]).includes(dataClass)
  ) {
    invalid();
  }
  return Object.freeze({ owner, id: checked, dataClass: dataClass as EncryptedDataClass });
}

/** A domain of Core's own. Nothing that handles a module's input may call this. */
export function coreEncryptionDomain(id: string, dataClass: EncryptedDataClass): EncryptionDomain {
  return domainOf("core", id, dataClass);
}

/** A module's domain, for the module id Core bound. */
export function moduleEncryptionDomain(
  moduleId: string,
  id: string,
  dataClass: EncryptedDataClass,
): EncryptionDomain {
  if (!moduleIdSchema.safeParse(moduleId).success) {
    invalid();
  }
  return domainOf(`module:${moduleId}`, id, dataClass);
}

/** The one spelling of a domain, for maps, messages, and audit records: `core:audit.justification`.
 * It names a kind of data, never a person or a record. */
export function encryptionDomainName(domain: Pick<EncryptionDomain, "owner" | "id">): string {
  return `${domain.owner}:${domain.id}`;
}

export function assertEncryptionField(field: unknown): asserts field is string {
  dottedId(field);
}

export function assertEncryptionSubject(subject: unknown): asserts subject is EncryptionSubject {
  const given = subject as Partial<EncryptionSubject> | null | undefined;
  if (typeof given?.type !== "string" || !subjectTypePattern.test(given.type)) {
    invalid();
  }
  assertEncryptionRecordId(given.id);
}

/** A record's, object's, or subject's id: text the owner chose, bounded, well-formed, without U+0000.
 * It is never trimmed or changed, so the id that sealed a value is exactly the id that opens it. */
export function assertEncryptionRecordId(recordId: unknown): asserts recordId is string {
  if (
    typeof recordId !== "string" ||
    recordId.length === 0 ||
    recordId.length > RECORD_ID_MAX_LENGTH ||
    recordId.includes("\u0000") ||
    !recordId.isWellFormed()
  ) {
    invalid();
  }
}
