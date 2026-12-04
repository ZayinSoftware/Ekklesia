import { z } from "zod";

const localIdentifierPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const namespacedIdentifierPattern =
  /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)+$/u;

export const moduleIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(localIdentifierPattern, "Must be a lowercase kebab-case module identifier.");

export const capabilityIdSchema = z
  .string()
  .min(3)
  .max(160)
  .regex(namespacedIdentifierPattern, "Must be a lowercase dot-namespaced capability identifier.");

/**
 * Opaque at the type level via Zod's nominal `.brand()`, exactly like `EkklesiaUserId`: a plain
 * `string` is not assignable to `PermissionId` without passing through
 * `parsePermissionId`/`safeParsePermissionId`. The brand adds no runtime tag or wrapper — a value
 * still serializes as a plain string. This is the one permission-identifier type shared by module
 * manifest declarations (`moduleManifestSchema`'s `permissions` array) and Core's authorization
 * evaluator, so a permission a module declares and a permission Core evaluates are provably the
 * same identifier space. Namespacing (the required `.`-segments) is purely a naming convention for
 * readability and collision-avoidance — it never implies hierarchy or inheritance during
 * evaluation, and wildcard segments are not part of this format at all.
 */
export const permissionIdSchema = z
  .string()
  .min(3)
  .max(160)
  .regex(namespacedIdentifierPattern, "Must be a lowercase dot-namespaced permission identifier.")
  .brand<"PermissionId">();

/**
 * A **scope type**: a namespaced kind of boundary a permission can be held at, such as
 * `people.ministry` (ADR 0076 §1). The first segment names the module that owns it, exactly as for
 * permissions and capabilities. A concrete scope is `<scope-type>:<opaque-id>` and is at most 256
 * characters (`authorizationScopeSchema`), so a scope type is capped well below that, leaving the
 * owning module at least 159 characters for its own opaque id.
 */
export const scopeTypeIdSchema = z
  .string()
  .min(3)
  .max(96)
  .regex(namespacedIdentifierPattern, "Must be a lowercase dot-namespaced scope type identifier.");

/**
 * The stable identifier of a **role template** a module ships (ADR 0076 §3), namespaced by its
 * module so that a newer template version can be matched to the role an administrator created
 * from an older one.
 */
export const roleTemplateIdSchema = z
  .string()
  .min(3)
  .max(160)
  .regex(
    namespacedIdentifierPattern,
    "Must be a lowercase dot-namespaced role template identifier.",
  );

/** A post-registration step a module offers (ADR 0075 §6), namespaced by its module. */
export const postRegistrationStepIdSchema = z
  .string()
  .min(3)
  .max(120)
  .regex(namespacedIdentifierPattern, "Must be a lowercase dot-namespaced step identifier.");

/**
 * A security-audit action a module declares (ADR 0080 §11). The full, namespaced action name: a
 * module's record always carries `<module-id>.<name>`, so the id must begin with the module's id.
 */
export const auditActionIdSchema = z
  .string()
  .min(3)
  .max(120)
  .regex(
    namespacedIdentifierPattern,
    "Must be a lowercase dot-namespaced audit action identifier.",
  );

/** The module that owns a namespaced identifier: everything before its first `.`. */
export function namespaceOwnerOf(identifier: string): string {
  const separator = identifier.indexOf(".");
  return separator === -1 ? identifier : identifier.slice(0, separator);
}

export const logicalBucketIdSchema = z
  .string()
  .min(1)
  .max(48)
  .regex(localIdentifierPattern, "Must be a lowercase kebab-case logical bucket identifier.");

export const packageRelativePathSchema = z.string().superRefine((value, context) => {
  if (!value.startsWith("./")) {
    context.addIssue({
      code: "custom",
      message: "Must begin with ./ and remain inside the module package.",
    });
    return;
  }

  if (value.includes("\\") || value.includes("\0") || value.includes("?") || value.includes("#")) {
    context.addIssue({
      code: "custom",
      message: "Must be a portable package-relative path without URLs, queries, or fragments.",
    });
  }

  const segments = value.slice(2).split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    context.addIssue({
      code: "custom",
      message: "Must not contain empty, current-directory, or parent-directory segments.",
    });
  }
});

export type ModuleId = z.infer<typeof moduleIdSchema>;
export type CapabilityId = z.infer<typeof capabilityIdSchema>;
export type PermissionId = z.infer<typeof permissionIdSchema>;
export type LogicalBucketId = z.infer<typeof logicalBucketIdSchema>;
export type ScopeTypeId = z.infer<typeof scopeTypeIdSchema>;
export type RoleTemplateId = z.infer<typeof roleTemplateIdSchema>;
export type PostRegistrationStepId = z.infer<typeof postRegistrationStepIdSchema>;
export type AuditActionId = z.infer<typeof auditActionIdSchema>;
export type PackageRelativePath = z.infer<typeof packageRelativePathSchema>;

export function parsePermissionId(input: unknown): PermissionId {
  return permissionIdSchema.parse(input);
}

export function safeParsePermissionId(input: unknown): z.ZodSafeParseResult<PermissionId> {
  return permissionIdSchema.safeParse(input);
}
