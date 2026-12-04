import {
  type AuthorizationScope,
  createAuthenticatedPrincipal,
  type EkklesiaUserId,
  type PermissionBaseline,
  type PermissionId,
} from "@ekklesia/contracts";
import { sql } from "drizzle-orm";
import {
  appendSecurityAuditRecord,
  type SecurityAuditRequestContext,
  securityAuditContextFields,
} from "../audit/writer.js";
import { requireExactAccountId } from "../identity/account-identifier.js";
import type { AuthorizationDrizzleDatabase } from "./database.js";
import {
  AuthorizationEvaluationError,
  type AuthorizationEvaluator,
  type AuthorizationExplainedSource,
  type AuthorizationExplanation,
  type AuthorizationNearMissReason,
  type AuthorizationOutcome,
} from "./evaluator.js";
import { type PermissionRecord, readPermissionRecords } from "./permission-records.js";
import type { PermissionRegistry } from "./permissions.js";

/**
 * Effective access and explanations (ADR 0076 §8, ADR 0092; Stage 2 plan, task 17b).
 *
 * Every answer is the evaluator's own explanation (`explainMany`, one read of the Account's facts),
 * so what is shown can never disagree with what is decided. It is then shaped for its viewer:
 *
 * - **The Account itself** sees its own roles, grants, and expiries, with their scopes as stored.
 * - **An inspector** (`core.authorization.access.inspect`) sees the same, but every scope as its
 *   label when the module that owns the scope type shows it to the inspector, and as *a scope you
 *   can't view* otherwise: never a raw scope id (ADR 0095 §7). Each inspection of another Account is
 *   recorded (`access.inspect`) before it is answered, and before any label is asked; one that cannot
 *   be recorded is not answered.
 *
 * Authorization metadata only: never resource contents, another module's data, or a relationship
 * grant's source reference (the evaluator never reads one).
 */

/**
 * How a scope is shown (ADR 0095 §7): unscoped; as stored, with its label when the owning module shows
 * it (to the Account itself); and to anyone else, its label when the owning module shows it to them,
 * or hidden.
 */
export type AccessScopeView =
  | null
  | { readonly id: AuthorizationScope; readonly label?: string }
  | { readonly label: string }
  | { readonly hidden: true };

/**
 * Labels for the viewer, by scope (ADR 0095 §7): only the scopes the owning module shows them. Bound
 * to the viewer by the caller. Never decides anything; a failure only hides labels.
 */
export type AccessScopeLabeler = (
  scopes: readonly AuthorizationScope[],
) => Promise<ReadonlyMap<string, string>>;

const NO_LABELS: ReadonlyMap<string, string> = new Map();

export interface AccessSourceView {
  readonly kind: AuthorizationExplainedSource["kind"];
  readonly roleId?: string;
  readonly roleName?: string;
  readonly assignmentId?: string;
  readonly grantId?: string;
  /** "Included because you hold X": the permission this source holds, which implies this one. */
  readonly includedBy?: PermissionId;
  readonly scope: AccessScopeView;
  /** ISO-8601, or null for never. */
  readonly expiresAt: string | null;
}

export interface AccessNearMissView extends AccessSourceView {
  readonly why: AuthorizationNearMissReason;
}

export interface PermissionAccessView {
  readonly permission: PermissionId;
  /** The registry's description, or the last approved one of a permission no longer registered. */
  readonly description: string | null;
  /** Whether the running registry declares it (a dormant permission's module may be gone). */
  readonly registered: boolean;
  readonly allowed: boolean;
  readonly outcome: AuthorizationOutcome;
  readonly baseline: PermissionBaseline | null;
  readonly sources: readonly AccessSourceView[];
  readonly nearMisses: readonly AccessNearMissView[];
}

export interface EffectiveAccessView {
  readonly userId: EkklesiaUserId;
  /** A deactivated Account holds nothing but `public` permissions (ADR 0088). */
  readonly deactivated: boolean;
  /**
   * Every permission the Account can use, and every one it holds a source of that does not count
   * now (held only at a scope, recently ended, or suspended), in permission-id order.
   */
  readonly permissions: readonly PermissionAccessView[];
}

export type AccessViewer = "self" | "inspector";

function scopeView(
  scope: AuthorizationScope | null,
  viewer: AccessViewer,
  labels: ReadonlyMap<string, string>,
): AccessScopeView {
  if (scope === null) return null;
  const label = labels.get(scope);
  if (viewer === "self") {
    return Object.freeze({ id: scope, ...(label === undefined ? {} : { label }) });
  }
  return label === undefined ? Object.freeze({ hidden: true as const }) : Object.freeze({ label });
}

function sourceView(
  source: AuthorizationExplainedSource,
  viewer: AccessViewer,
  labels: ReadonlyMap<string, string>,
): AccessSourceView {
  return Object.freeze({
    kind: source.kind,
    ...(source.roleId === undefined ? {} : { roleId: source.roleId }),
    ...(source.roleName === undefined ? {} : { roleName: source.roleName }),
    ...(source.assignmentId === undefined ? {} : { assignmentId: source.assignmentId }),
    ...(source.grantId === undefined ? {} : { grantId: source.grantId }),
    ...(source.includedBy === undefined ? {} : { includedBy: source.includedBy }),
    expiresAt: source.expiresAt,
    scope: scopeView(source.scope, viewer, labels),
  });
}

/** One explanation, shaped for its viewer, with the labels the viewer may know. Pure. */
export function viewOfExplanation(
  explanation: AuthorizationExplanation,
  viewer: AccessViewer,
  described: { readonly description: string | null; readonly registered: boolean },
  labels: ReadonlyMap<string, string> = NO_LABELS,
): PermissionAccessView {
  return Object.freeze({
    allowed: explanation.allowed,
    baseline: explanation.baseline,
    description: described.description,
    nearMisses: Object.freeze(
      explanation.nearMisses.map((entry) =>
        Object.freeze({ ...sourceView(entry, viewer, labels), why: entry.why }),
      ),
    ),
    outcome: explanation.outcome,
    permission: explanation.permission as PermissionId,
    registered: described.registered,
    sources: Object.freeze(explanation.sources.map((entry) => sourceView(entry, viewer, labels))),
  });
}

export type AccessInspectionErrorCode =
  /** No such Account: nothing to inspect, and nothing is recorded. */
  | "ACCESS_INSPECTION_ACCOUNT_NOT_FOUND"
  /** An inspector named a scope: an inspector's explanation is unscoped, so a hidden scope cannot be
   * confirmed by guessing its id (ADR 0095 §7). */
  | "ACCESS_INSPECTION_SCOPE_NOT_ALLOWED"
  /** The `access.inspect` record could not be written, so nothing is answered (ADR 0092). */
  | "ACCESS_INSPECTION_NOT_RECORDED";

const messages: Record<AccessInspectionErrorCode, string> = {
  ACCESS_INSPECTION_ACCOUNT_NOT_FOUND: "The account was not found.",
  ACCESS_INSPECTION_NOT_RECORDED:
    "The inspection could not be recorded, so it was not answered. Try again later.",
  ACCESS_INSPECTION_SCOPE_NOT_ALLOWED: "An inspection of another account cannot name a scope yet.",
};

export class AccessInspectionError extends Error {
  readonly code: AccessInspectionErrorCode;

  constructor(code: AccessInspectionErrorCode) {
    super(messages[code]);
    this.name = "AccessInspectionError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export interface AccessInspectionInput {
  /** Who is looking. */
  readonly viewer: EkklesiaUserId;
  /** Whose access. The same Account is the self view: unredacted and unrecorded. */
  readonly subject: EkklesiaUserId;
  /** The request, for the `access.inspect` record. */
  readonly audit?: SecurityAuditRequestContext;
  /** The viewer's scope labels (ADR 0095 §7), asked once per answer, after its record. Absent: no
   * labels, and an inspector sees every scope hidden. */
  readonly labels?: AccessScopeLabeler;
}

export interface AccessInspection {
  effectiveAccess(input: AccessInspectionInput): Promise<EffectiveAccessView>;
  explain(
    input: AccessInspectionInput & {
      readonly permission: PermissionId;
      /** The Account itself only (ADR 0095 §7). */
      readonly scope?: AuthorizationScope;
    },
  ): Promise<PermissionAccessView>;
}

export interface CreateAccessInspectionOptions {
  readonly db: AuthorizationDrizzleDatabase;
  readonly evaluator: Pick<AuthorizationEvaluator, "explainMany">;
  /** The composed registry: each permission's baseline and description. */
  readonly registry: PermissionRegistry;
}

/**
 * Who may call this is the routes' rule: the Account itself through `core.account.self.manage`, and
 * anyone else through `core.authorization.access.inspect`. A read failure throws the evaluator's
 * sanitized `AuthorizationEvaluationError`; it is never an empty answer.
 */
export function createAccessInspection(options: CreateAccessInspectionOptions): AccessInspection {
  const describe = (permission: string, records: ReadonlyMap<string, PermissionRecord>) => {
    const declared = options.registry.get(permission);
    return {
      baseline: (declared?.baseline ??
        records.get(permission)?.approved.baseline ??
        "restricted") as PermissionBaseline,
      described: {
        description: declared?.description ?? records.get(permission)?.approved.description ?? null,
        registered: declared !== undefined,
      },
    };
  };

  async function records(): Promise<ReadonlyMap<string, PermissionRecord>> {
    try {
      return new Map((await readPermissionRecords(options.db)).map((r) => [r.permissionId, r]));
    } catch {
      throw new AuthorizationEvaluationError();
    }
  }

  /** The inspection of another Account, recorded before it is answered (fail closed). */
  async function record(
    input: AccessInspectionInput,
    view: "effective-access" | "explanation",
    permission?: PermissionId,
  ): Promise<void> {
    if (input.viewer === input.subject) {
      return;
    }
    try {
      await options.db.transaction(async (tx) => {
        await appendSecurityAuditRecord(tx, {
          action: "access.inspect",
          actor: { id: input.viewer, kind: "account" },
          ...securityAuditContextFields(input.audit),
          metadata: { view },
          ...(permission === undefined ? {} : { permissionId: permission }),
          subjectAccountId: input.subject,
          targetId: input.subject,
        });
      });
    } catch {
      throw new AccessInspectionError("ACCESS_INSPECTION_NOT_RECORDED");
    }
  }

  const viewerOf = (input: AccessInspectionInput): AccessViewer =>
    input.viewer === input.subject ? "self" : "inspector";

  /** The labels of every scope the answer shows, asked once. A failure only hides them. */
  async function labelsFor(
    input: AccessInspectionInput,
    explanations: readonly AuthorizationExplanation[],
  ): Promise<ReadonlyMap<string, string>> {
    if (input.labels === undefined) return NO_LABELS;
    const scopes = new Set<AuthorizationScope>();
    for (const explanation of explanations) {
      for (const entry of [...explanation.sources, ...explanation.nearMisses]) {
        if (entry.scope !== null) scopes.add(entry.scope);
      }
    }
    if (scopes.size === 0) return NO_LABELS;
    try {
      const labels = await input.labels([...scopes].sort());
      return labels instanceof Map ? labels : NO_LABELS;
    } catch {
      return NO_LABELS;
    }
  }

  /** Another Account must exist to be inspected; the signed-in Account always does. Both are taken
   * exactly (ADR 0100 §2, step 273a): the principal inspected is built from the subject as given, so
   * a value Core can't handle exactly is a fault here, never another Account's access. */
  async function assertSubject(input: AccessInspectionInput): Promise<void> {
    requireExactAccountId(input.subject);
    requireExactAccountId(input.viewer);
    if (input.viewer === input.subject) {
      return;
    }
    let found: boolean;
    try {
      const result = await options.db.execute(
        sql`SELECT 1 FROM "ekklesia_core_user" WHERE "id" = ${input.subject}`,
      );
      found = result.rows.length > 0;
    } catch {
      throw new AuthorizationEvaluationError();
    }
    if (!found) {
      throw new AccessInspectionError("ACCESS_INSPECTION_ACCOUNT_NOT_FOUND");
    }
  }

  const inspection: AccessInspection = {
    effectiveAccess: async (input) => {
      await assertSubject(input);
      const recorded = await records();
      // Registered and recorded: a dormant permission's module is usually gone from the registry,
      // and its preserved sources are exactly what an inspector needs to see.
      const ids = [
        ...new Set([
          ...options.registry.declarations.map((declaration) => declaration.id as string),
          ...recorded.keys(),
        ]),
      ].sort();
      const explanations = await options.evaluator.explainMany(
        createAuthenticatedPrincipal(input.subject),
        ids.map((permission) => ({
          baseline: describe(permission, recorded).baseline,
          permission,
        })),
      );
      const viewer = viewerOf(input);
      const shown = explanations.filter((entry) => entry.allowed || entry.nearMisses.length > 0);
      await record(input, "effective-access");
      const labels = await labelsFor(input, shown);
      const permissions = shown.map((entry) =>
        viewOfExplanation(
          entry,
          viewer,
          describe(entry.permission as string, recorded).described,
          labels,
        ),
      );
      return Object.freeze({
        deactivated: explanations.some((entry) => entry.outcome === "deactivated"),
        permissions: Object.freeze(permissions),
        userId: input.subject,
      });
    },

    explain: async (input) => {
      const viewer = viewerOf(input);
      if (viewer === "inspector" && input.scope !== undefined) {
        throw new AccessInspectionError("ACCESS_INSPECTION_SCOPE_NOT_ALLOWED");
      }
      await assertSubject(input);
      const recorded = await records();
      const { baseline, described } = describe(input.permission, recorded);
      const [explanation] = await options.evaluator.explainMany(
        createAuthenticatedPrincipal(input.subject),
        [
          {
            baseline,
            permission: input.permission,
            ...(input.scope === undefined ? {} : { scopes: [input.scope] }),
          },
        ],
      );
      if (explanation === undefined) {
        throw new AuthorizationEvaluationError();
      }
      await record(input, "explanation", input.permission);
      return viewOfExplanation(
        explanation,
        viewer,
        described,
        await labelsFor(input, [explanation]),
      );
    },
  };
  return Object.freeze(inspection);
}
