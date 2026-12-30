import { z } from "zod";
import { permissionIdSchema, scopeTypeIdSchema } from "./identifiers.js";
import type { EkklesiaUserId } from "./identity.js";
import { parseEkklesiaUserId } from "./identity.js";

/**
 * Opaque at the type level via Zod's nominal `.brand()`, exactly like `EkklesiaUserId` and
 * `PermissionId`: a plain `string` is not assignable to `GrantId` without passing through
 * `parseGrantId`/`safeParseGrantId`. Callers must still treat the *value* as opaque — nothing
 * outside Core's store may construct one, derive meaning from it, or depend on its internals.
 *
 * The accepted shape is deliberately narrow: exactly the canonical lowercase hyphenated text form
 * PostgreSQL emits for the UUID-backed `id` column (`8-4-4-4-12` lowercase hexadecimal). A looser
 * "any short string" rule meant a malformed path parameter passed validation and only failed later,
 * inside PostgreSQL's own UUID comparison — turning a request-validation problem into an
 * indistinguishable infrastructure failure. There is deliberately **no** `.trim()`: whitespace
 * padding is a malformed identifier, not something to silently repair, and normalizing it here
 * would let two spellings of the same id reach the store. Uppercase is likewise rejected rather
 * than folded, so exactly one spelling of any grant is ever valid.
 */
export const grantIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u)
  .brand<"GrantId">();

export type GrantId = z.infer<typeof grantIdSchema>;

export function parseGrantId(input: unknown): GrantId {
  return grantIdSchema.parse(input);
}

export function safeParseGrantId(input: unknown): z.ZodSafeParseResult<GrantId> {
  return grantIdSchema.safeParse(input);
}

/**
 * A generic, Core-opaque resource scope narrowing a grant or an authorization check to one
 * resource (for example a specific calendar event or media item). Core never interprets the
 * value beyond exact string equality — the owning module defines what a scope string means, if
 * anything. Not branded: unlike a permission or a grant, a scope carries no identity of its own
 * within Core; it is simply an opaque comparison key.
 */
export const authorizationScopeSchema = z.string().trim().min(1).max(256);

export type AuthorizationScope = z.infer<typeof authorizationScopeSchema>;

export function parseAuthorizationScope(input: unknown): AuthorizationScope {
  return authorizationScopeSchema.parse(input);
}

export function safeParseAuthorizationScope(
  input: unknown,
): z.ZodSafeParseResult<AuthorizationScope> {
  return authorizationScopeSchema.safeParse(input);
}

/**
 * Every permission declaration has exactly one baseline. `public` allows any principal, anonymous
 * or authenticated. `authenticated` requires a valid authenticated principal and nothing more.
 * `restricted` requires an active matching grant or platform-owner authority — baseline alone
 * never satisfies it.
 */
export const permissionBaselineSchema = z.enum(["public", "authenticated", "restricted"]);

export type PermissionBaseline = z.infer<typeof permissionBaselineSchema>;

/**
 * The one authoritative shape of a *registered* permission declaration — what both Core's
 * authorization registry (`core/src/authorization/permissions.ts`) and a module manifest's
 * `permissions` array parse into, so a permission a module declares and a permission Core's
 * registry enforces are provably the same structure, never two independently maintained
 * interfaces that could quietly drift apart. `.strict()` rejects any property beyond these three —
 * there is no room for a module or a future caller to smuggle extra, unvalidated metadata into a
 * declaration Core treats as trusted.
 *
 * This schema says nothing about *registration*: parsing a value into a `PermissionDeclaration`
 * only proves it is shaped correctly, not that any registry has accepted it. Registration remains
 * exclusively `PermissionRegistry`'s responsibility (`core/src/authorization/permissions.ts`) —
 * built by composing exactly the declarations a trusted caller supplies, Core's own plus every
 * discovered module's.
 */
export const permissionDeclarationSchema = z
  .object({
    id: permissionIdSchema,
    baseline: permissionBaselineSchema,
    /** Operator/audit-facing text only. Authorization never reads, parses, or otherwise
     * interprets this value — changing it can never change what a permission allows. */
    description: z.string().trim().min(1).max(240),
  })
  .strict();

export type PermissionDeclarationInput = z.input<typeof permissionDeclarationSchema>;
export type PermissionDeclaration = z.output<typeof permissionDeclarationSchema>;

export function parsePermissionDeclaration(input: unknown): PermissionDeclaration {
  return permissionDeclarationSchema.parse(input);
}

export function safeParsePermissionDeclaration(
  input: unknown,
): z.ZodSafeParseResult<PermissionDeclaration> {
  return permissionDeclarationSchema.safeParse(input);
}

/**
 * The four protection levels of ADR 0078 §1, in increasing order. A level says how protected the
 * content behind a permission (or held in a bucket) is. It never grants anything: who holds a
 * permission is decided by grants and roles alone, and a level only adds validation and, from later
 * Stage 2 work, granting rules. `sensitive` and `safeguarding` are **protected**.
 */
export const PROTECTION_LEVELS = Object.freeze([
  "public",
  "internal",
  "sensitive",
  "safeguarding",
] as const);

export const protectionLevelSchema = z.enum(PROTECTION_LEVELS);

export type ProtectionLevel = z.infer<typeof protectionLevelSchema>;

/** The levels ADR 0078 calls protected. */
export const PROTECTED_PROTECTION_LEVELS = Object.freeze(["sensitive", "safeguarding"] as const);

export function isProtectedLevel(level: ProtectionLevel): boolean {
  return level === "sensitive" || level === "safeguarding";
}

/** Orders levels so that a lower number is less protected: `public` 0 to `safeguarding` 3. */
export function protectionLevelRank(level: ProtectionLevel): number {
  return PROTECTION_LEVELS.indexOf(level);
}

/**
 * The purpose recorded with every assignment, grant, or approved request that yields a
 * `safeguarding` permission (ADR 0078 §6). Free text, required where it applies, and audited. It is
 * shown in explanations and reviews, and **never** changes an authorization decision.
 */
export const authorizationPurposeSchema = z.string().trim().min(1).max(240);

export type AuthorizationPurpose = z.infer<typeof authorizationPurposeSchema>;

/**
 * A permission as manifest version 10 declares it: today's three fields, plus the metadata of
 * ADR 0076 §2 and ADR 0078 §1. **Declaring metadata grants nothing.**
 *
 * - `protection` is required: every version 10 permission is classified.
 * - `scopes` lists the scope types the permission may be held at. Empty means unscoped only, which
 *   is what every permission declared today means.
 * - `implies` lists permissions that holding this one includes, at the same scope. Whether each
 *   target exists, belongs to the module, accepts the scopes, is no more protected, and forms no
 *   cycle needs the whole manifest, so the manifest checks it.
 * - `relationshipGrantable` lets the owning module create and remove relationship grants of it
 *   (ADR 0076 §4). Off unless declared.
 *
 * A protected permission must have the `restricted` baseline (ADR 0078 §1), so that nobody holds
 * protected access by baseline alone.
 *
 * This is deliberately a separate schema from `permissionDeclarationSchema`, which stays the strict
 * three-field shape Core's registry holds: Core registers a version 10 permission's `id`, `baseline`,
 * and `description` only, so its metadata never reaches an authorization decision before the task
 * that defines its effect.
 */
export const classifiedPermissionDeclarationSchema = z
  .object({
    id: permissionIdSchema,
    baseline: permissionBaselineSchema,
    description: z.string().trim().min(1).max(240),
    protection: protectionLevelSchema,
    scopes: z.array(scopeTypeIdSchema).default(() => []),
    implies: z.array(permissionIdSchema).default(() => []),
    relationshipGrantable: z.boolean().default(false),
  })
  .strict();

export type ClassifiedPermissionDeclarationInput = z.input<
  typeof classifiedPermissionDeclarationSchema
>;
export type ClassifiedPermissionDeclaration = z.output<
  typeof classifiedPermissionDeclarationSchema
>;

/** The box a permission fills in its row of the role matrix (ADR 0128 §2). */
export const PERMISSION_ACCESS_LEVELS = Object.freeze(["read", "write"] as const);

export const permissionAccessSchema = z.enum(PERMISSION_ACCESS_LEVELS);

export type PermissionAccess = z.infer<typeof permissionAccessSchema>;

export const PERMISSION_LABEL_MAX_LENGTH = 24;

/**
 * The short, plain name of the matrix row a permission sits in ("Timelines"). A person reads it, so
 * it is one line of visible text.
 */
export const permissionLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(PERMISSION_LABEL_MAX_LENGTH)
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u, {
    message: "A permission label must be one line of visible text.",
  });

/**
 * A permission as manifest version 11 declares it: version 10's declaration, plus where it sits in
 * the matrix a role is edited as (ADR 0128 §2). Both fields are required and are **presentation
 * only**: like `description`, authorization never reads them. Which permissions share a row, and that
 * a row's write implies its read, needs the whole manifest, so the manifest checks it.
 */
export const placedPermissionDeclarationSchema = classifiedPermissionDeclarationSchema
  .extend({
    label: permissionLabelSchema,
    access: permissionAccessSchema,
  })
  .strict();

export type PlacedPermissionDeclaration = z.output<typeof placedPermissionDeclarationSchema>;

/**
 * Distinguishes a grant an operator/system created directly (`explicit`) from one a module
 * created as a side effect of its own business operation, attributed to some source the module
 * understands (`relationship`) — for example adding a person to a volunteer roster. Core never
 * interprets which relationship produced the grant; it only records the distinction and an
 * opaque source reference for audit purposes.
 */
export const grantSourceKindSchema = z.enum(["explicit", "relationship"]);

export type GrantSourceKind = z.infer<typeof grantSourceKindSchema>;

/** A Core-opaque reference to whatever produced a `relationship` grant (or, optionally, extra
 * context for an `explicit` one) — for example a module-defined identifier. Never interpreted by
 * Core, never a foreign key into another module's tables. */
export const grantSourceRefSchema = z.string().trim().min(1).max(256);

export type GrantSourceRef = z.infer<typeof grantSourceRefSchema>;

const authorizationActorTypeSchema = z.enum(["user", "system"]);

export type AuthorizationActorType = z.infer<typeof authorizationActorTypeSchema>;

export interface AuthorizationUserActor {
  readonly type: "user";
  readonly userId: EkklesiaUserId;
}

export interface AuthorizationSystemActor {
  readonly type: "system";
}

/**
 * Who performed a security-relevant authorization mutation (a grant or platform-owner change).
 * Mirrors `EkklesiaPrincipal`'s discriminated-union style. `system` covers Core-internal or
 * automated actions with no specific human actor (for example a future bootstrap command run by
 * an operator with no prior Ekklesia identity); it never means "unauthenticated" or "anonymous
 * caller" — every mutating call site chooses this deliberately.
 */
export type AuthorizationActor = AuthorizationUserActor | AuthorizationSystemActor;

export const SYSTEM_ACTOR: AuthorizationSystemActor = Object.freeze({ type: "system" });

export function createUserActor(userId: unknown): AuthorizationUserActor {
  return Object.freeze({ type: "user", userId: parseEkklesiaUserId(userId) });
}

export function isUserActor(actor: AuthorizationActor): actor is AuthorizationUserActor {
  return actor.type === "user";
}

/**
 * The only public result of an authorization check. Deliberately minimal and frozen: it never
 * carries a reason, a matched grant, a permission echo, or any other detail a caller could use to
 * infer another user's grants or Core's internal evaluation path. `AUTHORIZATION_ALLOWED` and
 * `AUTHORIZATION_DENIED` are the only two values ever produced.
 */
export interface AuthorizationDecision {
  readonly allowed: boolean;
}

export const AUTHORIZATION_ALLOWED: AuthorizationDecision = Object.freeze({ allowed: true });
export const AUTHORIZATION_DENIED: AuthorizationDecision = Object.freeze({ allowed: false });

export function isAuthorizationAllowed(decision: AuthorizationDecision): boolean {
  return decision.allowed;
}
