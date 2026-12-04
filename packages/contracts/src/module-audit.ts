import { z } from "zod";
import { protectionLevelSchema } from "./authorization.js";
import { auditActionIdSchema } from "./identifiers.js";

/**
 * The security-audit actions a module declares (ADR 0080 §11), in manifest version 10.
 *
 * **Declaration only.** Recording is a later Stage 2 task (46): Core loads and keeps these
 * declarations, and records nothing for them yet. A declaration names the records a module **may submit**. It never
 * chooses who is recorded as having acted or where a record comes from: Core binds the source, the
 * module id, the category (`module`), and the actor itself when it builds the module's audit
 * service, so none of them can be declared here. Undeclared actions are refused at recording time.
 */

/** The most metadata keys one action may declare (ADR 0080 §11). */
export const AUDIT_ACTION_METADATA_MAX_KEYS = 16;

/** The longest string metadata value an action may carry (ADR 0080 §11). Enforced at recording. */
export const AUDIT_METADATA_STRING_MAX_LENGTH = 200;

/** The longest justification an action that declares one may carry (ADR 0080 §2, §11). */
export const AUDIT_JUSTIFICATION_MAX_LENGTH = 1000;

/** The largest serialized metadata object (ADR 0080 §11). Enforced at recording. */
export const AUDIT_METADATA_MAX_BYTES = 2048;

/**
 * The kinds of value metadata may hold. ADR 0080 §2 allows identifiers, enumerations, counts, and
 * booleans only, never free text: a justification, where declared, is the only free text a record
 * carries.
 */
export const AUDIT_METADATA_VALUE_KINDS = Object.freeze([
  "identifier",
  "enum",
  "count",
  "boolean",
] as const);

export type AuditMetadataValueKind = (typeof AUDIT_METADATA_VALUE_KINDS)[number];

const enumValueSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u, "Must be a lowercase kebab-case value.");

/**
 * One metadata field. `values` lists an `enum` field's permitted values, and belongs to no other
 * kind; the manifest checks that pairing so it can name the field.
 */
export const auditMetadataFieldDeclarationSchema = z
  .object({
    type: z.enum(AUDIT_METADATA_VALUE_KINDS),
    values: z.array(enumValueSchema).optional(),
  })
  .strict();

/**
 * A metadata key: camelCase, short. The record envelope's own fields (actor, source, and the rest)
 * are not metadata keys; they live outside `metadata`, so a key can never stand in for one.
 */
const auditMetadataKeySchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z][a-zA-Z0-9]*$/u, "Must be a camelCase metadata key.");

/**
 * One action a module may record. `id` is the full action name and must begin with the module's id.
 * `version` is the version of its metadata schema (the record's `actionVersion`). `protection` is the
 * level of what the action concerns, which decides its retention and who may read it.
 * `justification` says whether the action carries a free-text justification.
 */
export const moduleAuditActionDeclarationSchema = z
  .object({
    id: auditActionIdSchema,
    description: z.string().trim().min(1).max(240),
    version: z.number().int().min(1).default(1),
    protection: protectionLevelSchema,
    justification: z.boolean().default(false),
    metadata: z
      .record(auditMetadataKeySchema, auditMetadataFieldDeclarationSchema)
      .default(() => ({})),
  })
  .strict();

/** What a module declares about the security audit: the actions it may submit. */
export const moduleAuditDeclarationSchema = z
  .object({
    actions: z.array(moduleAuditActionDeclarationSchema).default(() => []),
  })
  .strict()
  .default(() => ({ actions: [] }));

export type AuditMetadataFieldDeclaration = z.output<typeof auditMetadataFieldDeclarationSchema>;
export type ModuleAuditActionDeclaration = z.output<typeof moduleAuditActionDeclarationSchema>;
export type ModuleAuditDeclaration = z.output<typeof moduleAuditDeclarationSchema>;
