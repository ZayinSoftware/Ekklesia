import {
  AUTHORIZATION_ALLOWED,
  AUTHORIZATION_DENIED,
  type AuthorizationDecision,
  type AuthorizationScope,
  type EkklesiaPrincipal,
  type EkklesiaUserId,
  isAuthenticatedPrincipal,
  isDevicePrincipal,
  type PermissionBaseline,
  type PermissionId,
  permissionBaselineSchema,
  safeParseAuthorizationScope,
  safeParsePermissionId,
} from "@ekklesia/contracts";
import {
  holdersOf,
  managementScopeTypes,
  NO_DECLARED_SCOPE_TYPES,
  reviewedScopeTypesOf,
  scopeType,
} from "./holders.js";
import type { ScopeTypeAcceptance } from "./permissions.js";
import type {
  AuthorizationAssignmentFact,
  AuthorizationDevicePort,
  AuthorizationFacts,
  AuthorizationFactsPort,
  AuthorizationGrantFact,
  AuthorizationPermissionRecordFact,
} from "./ports.js";

export type AuthorizationEvaluationErrorCode = "AUTHORIZATION_EVALUATION_FAILED";

/** Never carries the underlying port error, database error, cause, stack, or any other internal
 * detail — defense in depth on top of whatever sanitization the injected ports themselves already
 * perform (`core/src/authorization/store.ts` already sanitizes), exactly like
 * `core/src/identity/runtime.ts`'s `resolvePrincipal` re-sanitizes on top of Better Auth's own
 * error handling rather than trusting it exclusively. */
export class AuthorizationEvaluationError extends Error {
  readonly code: AuthorizationEvaluationErrorCode;

  constructor() {
    super("The authorization decision could not be evaluated.");
    this.name = "AuthorizationEvaluationError";
    this.code = "AUTHORIZATION_EVALUATION_FAILED";
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

/** At most this many candidate scopes per check (ADR 0076 §5). More is a malformed request. */
export const AUTHORIZATION_MAX_CANDIDATE_SCOPES = 16;

/** How far back an explanation looks for sources that ended (ADR 0076 §8's near misses). */
export const AUTHORIZATION_NEAR_MISS_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export interface AuthorizeRequest {
  readonly principal: EkklesiaPrincipal;
  /** Validated internally via the branded `PermissionId` schema *before any baseline can return an
   * allowed decision* — a malformed or unrecognizable value denies rather than throwing. Whether the
   * permission is registered is the caller's question, against the `PermissionRegistry`
   * (`core/src/authorization/permissions.ts`); whether its record is active is the evaluator's. */
  readonly permission: unknown;
  /** The registry's declared baseline. Validated against the known set; anything else denies. The
   * evaluator applies the stricter of it and the record's **approved** baseline (ADR 0090 §2). */
  readonly baseline: unknown;
  /** Optional candidate scopes (ADR 0076 §5): at most 16, each a valid `AuthorizationScope`
   * (`<scope-type>:<id>`, 1 to 256 characters). A source matches if it is unscoped or its scope
   * equals one of them. Absent or empty means an unscoped check, which only unscoped sources
   * satisfy. Anything malformed denies. */
  readonly scopes?: readonly unknown[];
}

/** Why a check was denied, or `allowed`. An explanation never says less than this (ADR 0090 §5). */
export type AuthorizationOutcome =
  | "allowed"
  | "invalid-request"
  | "not-signed-in"
  | "device-not-held"
  | "deactivated"
  | "no-record"
  | "dormant"
  | "pending-review"
  | "no-source";

export type AuthorizationSourceKind =
  | "baseline"
  | "platform-owner"
  | "device"
  | "role"
  | "grant"
  | "relationship-grant";

/** One source of an explanation (ADR 0076 §8): authorization metadata only. A relationship grant's
 * `sourceRef` is never read. */
export interface AuthorizationExplainedSource {
  readonly kind: AuthorizationSourceKind;
  readonly roleId?: string;
  /** The role's name, for the viewer an endpoint decides may see it (task 17). */
  readonly roleName?: string;
  readonly assignmentId?: string;
  readonly grantId?: string;
  /** The source's scope, or null for unscoped. */
  readonly scope: AuthorizationScope | null;
  /** ISO-8601, or null when it never expires. */
  readonly expiresAt: string | null;
  /** Present when the source yields the permission by implication: "included because you hold X". */
  readonly includedBy?: PermissionId;
}

export type AuthorizationNearMissReason =
  | "expired"
  | "revoked"
  | "role-archived"
  | "other-scope"
  | "scope-type-not-accepted"
  /** A relationship grant of a permission whose approved declaration does not let its module create
   * them (ADR 0096 §7): preserved, but it gives nothing until an administrator approves that. */
  | "relationship-not-approved"
  /** The permission is dormant or pending review: this source would give it once it is recovered
   * (ADR 0092). Explanation only; it never authorizes. */
  | "permission-suspended";

/** A source that would have counted but does not: ended within 30 days, or at another scope. */
export interface AuthorizationNearMiss extends AuthorizationExplainedSource {
  readonly why: AuthorizationNearMissReason;
}

/** The decision with its reasons (ADR 0076 §8), produced by the same procedure as `authorize`. */
export interface AuthorizationExplanation {
  readonly allowed: boolean;
  readonly outcome: AuthorizationOutcome;
  readonly permission: PermissionId | null;
  /** The baseline the decision applied: the stricter of the registry's and the approved one. */
  readonly baseline: PermissionBaseline | null;
  readonly sources: readonly AuthorizationExplainedSource[];
  readonly nearMisses: readonly AuthorizationNearMiss[];
}

/**
 * Where a principal holds a permission (ADR 0076 §7, ADR 0094), decided by the same procedure as
 * `authorize`:
 * - `all`: every check allows, unscoped or at any scope (an unscoped source, a baseline, the owner
 *   bypass);
 * - `unscoped`: an unscoped check allows and a scoped one never does: a device's own permission,
 *   which is unscoped only (ADR 0090 §4);
 * - `scopes`: only scoped sources give it, at exactly these scopes;
 * - `none`.
 *
 * So `authorize` with candidate scopes allows exactly when the holding is `all`, or is `unscoped`
 * and there are none, or is `scopes` and shares one of them.
 */
export type AuthorizationHolding =
  | { readonly kind: "all" }
  | { readonly kind: "unscoped" }
  | { readonly kind: "scopes"; readonly scopes: readonly AuthorizationScope[] }
  | { readonly kind: "none" };

export interface AuthorizationEvaluator {
  authorize(request: AuthorizeRequest): Promise<AuthorizationDecision>;
  /** Several checks for one principal, from one read of its facts. In request order. */
  authorizeMany(
    principal: EkklesiaPrincipal,
    requests: readonly Omit<AuthorizeRequest, "principal">[],
  ): Promise<readonly AuthorizationDecision[]>;
  /** The same decision as `authorize`, with its sources, near misses, and reason. */
  explain(request: AuthorizeRequest): Promise<AuthorizationExplanation>;
  /** Several explanations for one principal, from one read of its facts. In request order. */
  explainMany(
    principal: EkklesiaPrincipal,
    requests: readonly Omit<AuthorizeRequest, "principal">[],
  ): Promise<readonly AuthorizationExplanation[]>;
  /** Where the principal holds each permission, from one read of its facts. In request order. A
   * request's `scopes` are ignored: every scope the principal's sources carry is considered. */
  holdingsMany(
    principal: EkklesiaPrincipal,
    requests: readonly Omit<AuthorizeRequest, "principal" | "scopes">[],
  ): Promise<readonly AuthorizationHolding[]>;
  /**
   * Several explanations, each at every scope the principal's sources carry, from one read of its
   * facts (ADR 0095 §4): what `holdingsMany` reads its holdings off, with the sources, so a caller can
   * count only some kinds of them (a delegator's delegable sources). In request order; a request's
   * `scopes` are ignored.
   */
  explainEveryScopeMany(
    principal: EkklesiaPrincipal,
    requests: readonly Omit<AuthorizeRequest, "principal" | "scopes">[],
  ): Promise<readonly AuthorizationExplanation[]>;
}

/**
 * Whether this evaluator lets a platform owner pass every registered permission without a source
 * (the owner bypass). True until ADR 0077's cutover retires the owner path (Stage 2
 * implementation plan, task 27b), which sets this to false in the same change that removes the
 * bypass. While it is true, a protected permission (ADR 0078) could be exercised by any owner, so
 * module discovery refuses protected levels (`protectedLevelRefusal`, `./protection.ts`).
 */
export const OWNER_BYPASS_IN_FORCE = true;

export interface CreateAuthorizationEvaluatorOptions {
  /** The permission records and the Account's sources, status, and owner row, in one snapshot. */
  readonly facts: AuthorizationFactsPort;
  /** Device authority. Optional so a deployment with no device support composes; when it is absent a
   * device principal simply has no permissions and is denied. */
  readonly devices?: AuthorizationDevicePort;
  /** Injectable clock so expiration evaluation is deterministic and testable. Defaults to the
   * real wall clock; production composition must leave this unset. */
  readonly now?: () => Date;
  /**
   * The scope types the running modules declare (ADR 0095 §3): the two management permissions
   * accept each of them **once it is reviewed** (approved by an active record of its owning module,
   * read with every decision's facts). Empty by default, under which they accept none.
   */
  readonly declaredScopeTypes?: ReadonlySet<string>;
  /**
   * The scope types the installed modules declare, enabled or not (ADR 0076 §2, ADR 0028): a source
   * at a type no installed module declares is inert, whatever the permission's approved declaration
   * names, until its owner is installed again. Absent: owners are not checked.
   */
  readonly installedScopeTypes?: ReadonlySet<string>;
}

const baselineRank: Readonly<Record<PermissionBaseline, number>> = Object.freeze({
  authenticated: 1,
  public: 0,
  restricted: 2,
});

function stricter(left: PermissionBaseline, right: PermissionBaseline): PermissionBaseline {
  return baselineRank[left] >= baselineRank[right] ? left : right;
}

interface ParsedRequest {
  readonly permission: PermissionId;
  readonly baseline: PermissionBaseline;
  readonly scopes: readonly AuthorizationScope[];
}

/** Shape validation of one request. `undefined` is a malformed request, which denies. */
function parseRequest(request: Omit<AuthorizeRequest, "principal">): ParsedRequest | undefined {
  const baseline = permissionBaselineSchema.safeParse(request.baseline);
  if (!baseline.success) {
    return undefined;
  }
  const permission = safeParsePermissionId(request.permission);
  if (!permission.success) {
    return undefined;
  }
  const raw = request.scopes ?? [];
  if (!Array.isArray(raw) || raw.length > AUTHORIZATION_MAX_CANDIDATE_SCOPES) {
    return undefined;
  }
  const scopes = new Set<AuthorizationScope>();
  for (const value of raw) {
    const parsed = safeParseAuthorizationScope(value);
    if (!parsed.success) {
      return undefined;
    }
    scopes.add(parsed.data);
  }
  return Object.freeze({
    baseline: baseline.data,
    permission: permission.data,
    scopes: Object.freeze([...scopes]),
  });
}

function explanation(
  outcome: AuthorizationOutcome,
  parsed: ParsedRequest | undefined,
  baseline: PermissionBaseline | null,
  sources: readonly AuthorizationExplainedSource[] = [],
  nearMisses: readonly AuthorizationNearMiss[] = [],
): AuthorizationExplanation {
  return Object.freeze({
    allowed: outcome === "allowed",
    baseline,
    nearMisses: Object.freeze(nearMisses.map((entry) => Object.freeze(entry))),
    outcome,
    permission: parsed?.permission ?? null,
    sources: Object.freeze(sources.map((entry) => Object.freeze(entry))),
  });
}

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

type Candidate = {
  readonly source: AuthorizationExplainedSource;
  readonly scope: AuthorizationScope | null;
  /** Why it does not count regardless of scope, when it has ended. */
  readonly ended: "expired" | "revoked" | "role-archived" | undefined;
  /** The permission it is held through, as the source names it. */
  readonly through: PermissionId;
};

function grantCandidate(grant: AuthorizationGrantFact, now: Date): Candidate {
  const ended =
    grant.revokedAt !== null
      ? ("revoked" as const)
      : grant.expiresAt !== null && grant.expiresAt.getTime() <= now.getTime()
        ? ("expired" as const)
        : undefined;
  return {
    ended,
    scope: grant.scope,
    source: {
      expiresAt: iso(grant.expiresAt),
      grantId: grant.id,
      kind: grant.sourceKind === "relationship" ? "relationship-grant" : "grant",
      scope: grant.scope,
    },
    through: grant.permissionId,
  };
}

function assignmentCandidates(assignment: AuthorizationAssignmentFact, now: Date): Candidate[] {
  const ended =
    assignment.revokedAt !== null
      ? ("revoked" as const)
      : assignment.expiresAt !== null && assignment.expiresAt.getTime() <= now.getTime()
        ? ("expired" as const)
        : assignment.roleArchivedAt !== null
          ? ("role-archived" as const)
          : undefined;
  return assignment.permissionIds.map((permissionId) => ({
    ended,
    scope: assignment.scope,
    source: {
      assignmentId: assignment.id,
      expiresAt: iso(assignment.expiresAt),
      kind: "role" as const,
      roleId: assignment.roleId,
      roleName: assignment.roleName,
      scope: assignment.scope,
    },
    through: permissionId,
  }));
}

/**
 * Every grant and assignment of the Account, judged for one permission at the request's candidate
 * scopes by the **approved** declarations (ADR 0076 §2, §5, §11): a source that counts, or a near miss
 * with its reason, in the facts' order. One procedure for a decision and for the explanation of a
 * suspended permission, so the two cannot disagree about which sources would count.
 *
 * Reasons, in precedence: `scope-type-not-accepted` (the permission, or the path to it, does not
 * accept the source's scope type), then `relationship-not-approved` (a relationship grant of a
 * permission whose approved declaration does not allow them, ADR 0096 §7), then the source's ending
 * (`expired`, `revoked`, `role-archived`), then `other-scope`. With `targetSuspended`, the permission's own state is set
 * aside and nothing else (ADR 0092 §4).
 */
function classifySources(
  record: AuthorizationPermissionRecordFact,
  records: ReadonlyMap<string, AuthorizationPermissionRecordFact>,
  facts: AuthorizationFacts,
  scopes: readonly AuthorizationScope[],
  now: Date,
  targetSuspended: boolean,
  acceptance: ScopeTypeAcceptance,
): { sources: AuthorizationExplainedSource[]; nearMisses: AuthorizationNearMiss[] } {
  const unscopedHolders = holdersOf(record, records, undefined, targetSuspended, false, acceptance);
  const scopedHolders = new Map<string, ReadonlyMap<string, PermissionId | undefined>>();
  const holdersAt = (type: string) => {
    let holders = scopedHolders.get(type);
    if (holders === undefined) {
      holders = holdersOf(record, records, type, targetSuspended, false, acceptance);
      scopedHolders.set(type, holders);
    }
    return holders;
  };
  const candidates = [
    ...facts.grants.map((grant) => grantCandidate(grant, now)),
    ...facts.assignments.flatMap((assignment) => assignmentCandidates(assignment, now)),
  ];
  const sources: AuthorizationExplainedSource[] = [];
  const nearMisses: AuthorizationNearMiss[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const holders =
      candidate.scope === null ? unscopedHolders : holdersAt(scopeType(candidate.scope));
    const through = candidate.through as string;
    if (!holders.has(through)) {
      // Not this permission, or at a scope type its approved declaration (or the path to it) does
      // not accept: a near miss only when it would otherwise have yielded the permission.
      if (candidate.scope !== null && unscopedHolders.has(through)) {
        const includedBy = unscopedHolders.get(through);
        nearMisses.push({
          ...candidate.source,
          ...(includedBy === undefined ? {} : { includedBy }),
          why: "scope-type-not-accepted",
        });
      }
      continue;
    }
    const includedBy = holders.get(through);
    const source =
      includedBy === undefined ? candidate.source : { ...candidate.source, includedBy };
    // A relationship grant counts only while its own permission's approved declaration lets the
    // module create them; a missing record or value is not approval (ADR 0096 §7). What it implies
    // follows it, and it is never delegable, whatever it yields (ADR 0076 §6).
    if (
      candidate.source.kind === "relationship-grant" &&
      records.get(through)?.approvedRelationshipGrantable !== true
    ) {
      nearMisses.push({ ...source, why: "relationship-not-approved" });
      continue;
    }
    if (candidate.ended !== undefined) {
      nearMisses.push({ ...source, why: candidate.ended });
      continue;
    }
    if (candidate.scope !== null && !scopes.includes(candidate.scope)) {
      nearMisses.push({ ...source, why: "other-scope" });
      continue;
    }
    const key = JSON.stringify(source);
    if (!seen.has(key)) {
      seen.add(key);
      sources.push(source);
    }
  }
  return { nearMisses, sources };
}

/**
 * What a suspended permission's holder would hold again once it is recovered **as approved**
 * (ADR 0092 §4): the sources that would count for this request, as `permission-suspended` near
 * misses, and the rest with their own reasons, judged exactly as a decision is. Never a source: the
 * decision is the record's. The operator's recovery can narrow the approved declaration further
 * (ADR 0089, the intersection with the running registry); an explanation cannot know that.
 */
function suspendedSources(
  record: AuthorizationPermissionRecordFact,
  records: ReadonlyMap<string, AuthorizationPermissionRecordFact>,
  facts: AuthorizationFacts,
  scopes: readonly AuthorizationScope[],
  now: Date,
  acceptance: ScopeTypeAcceptance,
): AuthorizationNearMiss[] {
  const { sources, nearMisses } = classifySources(
    record,
    records,
    facts,
    scopes,
    now,
    true,
    acceptance,
  );
  return [
    ...sources.map((source) => ({ ...source, why: "permission-suspended" as const })),
    ...nearMisses,
  ];
}

/** Every scope the Account's sources carry, in one sorted list: a holding's candidates. */
function scopesIn(facts: AuthorizationFacts): readonly AuthorizationScope[] {
  const scopes = new Set<AuthorizationScope>();
  for (const grant of facts.grants) {
    if (grant.scope !== null) scopes.add(grant.scope);
  }
  for (const assignment of facts.assignments) {
    if (assignment.scope !== null) scopes.add(assignment.scope);
  }
  return Object.freeze([...scopes].sort());
}

/** A holding, read off an explanation whose candidates were every scope the sources carry. */
function holdingOf(result: AuthorizationExplanation): AuthorizationHolding {
  if (!result.allowed) {
    return Object.freeze({ kind: "none" as const });
  }
  // A device's own permission satisfies unscoped checks only (ADR 0090 §4).
  if (result.sources.some((source) => source.kind === "device")) {
    return Object.freeze({ kind: "unscoped" as const });
  }
  // A baseline, the owner bypass, and an unscoped source have no scope: everywhere.
  if (result.sources.some((source) => source.scope === null)) {
    return Object.freeze({ kind: "all" as const });
  }
  return Object.freeze({
    kind: "scopes" as const,
    scopes: Object.freeze(
      [...new Set(result.sources.map((source) => source.scope as AuthorizationScope))].sort(),
    ),
  });
}

/**
 * ADR 0076 §5 for one parsed check of a signed-in Account, against facts read for it, in ADR 0090's
 * order. Pure: the same facts and clock always give the same explanation.
 */
function decideForAccount(
  parsed: ParsedRequest,
  facts: AuthorizationFacts,
  now: Date,
  acceptance: ScopeTypeAcceptance,
): AuthorizationExplanation {
  const records = new Map(facts.records.map((record) => [record.permissionId as string, record]));
  const record = records.get(parsed.permission);
  const approved = record === undefined ? null : stricter(parsed.baseline, record.approvedBaseline);

  // Account state (§5 step 3): a deactivated Account is denied everything but `public`, and the
  // bypass never applies to it.
  if (facts.deactivated) {
    return record?.state === "active" && approved === "public"
      ? explanation("allowed", parsed, approved, [
          { expiresAt: null, kind: "baseline", scope: null },
        ])
      : explanation("deactivated", parsed, approved);
  }
  // The transitional owner bypass (§5 step 6, ADR 0090 §3): every registered permission, whatever
  // its record says, exactly as before records existed, until task 27b.
  if (OWNER_BYPASS_IN_FORCE && facts.platformOwner) {
    return explanation("allowed", parsed, approved, [
      { expiresAt: null, kind: "platform-owner", scope: null },
    ]);
  }
  // The record (ADR 0087 §3, ADR 0090 §1): none, dormant, or pending review authorizes nobody.
  if (record === undefined || approved === null) {
    return explanation("no-record", parsed, null);
  }
  if (record.state === "dormant" || record.state === "pending_review") {
    return explanation(
      record.state === "dormant" ? "dormant" : "pending-review",
      parsed,
      approved,
      [],
      suspendedSources(record, records, facts, parsed.scopes, now, acceptance),
    );
  }
  if (approved !== "restricted") {
    return explanation("allowed", parsed, approved, [
      { expiresAt: null, kind: "baseline", scope: null },
    ]);
  }

  // Active sources (§5 steps 4 and 5): every grant and assignment of the permission or of one that
  // implies it, by the approved declarations, matched against the candidate scopes.
  const { sources, nearMisses } = classifySources(
    record,
    records,
    facts,
    parsed.scopes,
    now,
    false,
    acceptance,
  );
  return explanation(
    sources.length > 0 ? "allowed" : "no-source",
    parsed,
    approved,
    sources,
    nearMisses,
  );
}

/**
 * Core's Hono-independent, deny-by-default authorization evaluator (ADR 0076 §5, ADR 0090). It is
 * the only place Ekklesia decides whether a principal may exercise a permission, and it never
 * trusts anything the caller supplies beyond `principal`/`permission`/`baseline`/`scopes` — there
 * is no field for a caller to assert "I am the owner" or "I already have this grant." Every fact is
 * re-read from the injected port for every call, and nothing is cached beyond one call.
 *
 * `authorize`, `authorizeMany`, and `explain` are one procedure: each decision is the explanation's
 * `allowed`. A genuine infrastructure failure from a port (for example a database outage) is never
 * a decision: it propagates as a thrown, sanitized `AuthorizationEvaluationError`. Only a malformed
 * permission, baseline, or scope — a deterministic input problem — resolves to `denied` without
 * throwing.
 */
export function createAuthorizationEvaluator(
  options: CreateAuthorizationEvaluatorOptions,
): AuthorizationEvaluator {
  const clock = options.now ?? (() => new Date());
  const declaredScopeTypes = options.declaredScopeTypes ?? NO_DECLARED_SCOPE_TYPES;
  /** The scope types that count for one snapshot: the management permissions' declared and
   * reviewed ones (ADR 0095 §3), and owners checked against the installed modules (ADR 0076 §2). */
  const acceptedFor = new WeakMap<AuthorizationFacts, ScopeTypeAcceptance>();
  const accepted = (facts: AuthorizationFacts): ScopeTypeAcceptance => {
    let acceptance = acceptedFor.get(facts);
    if (acceptance === undefined) {
      acceptance = Object.freeze({
        management: managementScopeTypes(
          declaredScopeTypes,
          facts.reviewedScopeTypes ?? reviewedScopeTypesOf(facts.records),
        ),
        ...(options.installedScopeTypes === undefined
          ? {}
          : { installed: options.installedScopeTypes }),
      });
      acceptedFor.set(facts, acceptance);
    }
    return acceptance;
  };

  async function readFacts(
    userId: EkklesiaUserId | null,
    permissions: readonly PermissionId[],
    now: Date,
  ): Promise<AuthorizationFacts> {
    try {
      return await options.facts.readAuthorizationFacts({
        endedSince: new Date(now.getTime() - AUTHORIZATION_NEAR_MISS_WINDOW_MS),
        now,
        permissions: [...new Set(permissions)],
        userId,
      });
    } catch {
      throw new AuthorizationEvaluationError();
    }
  }

  async function devicePermission(
    deviceId: Parameters<AuthorizationDevicePort["hasActivePermission"]>[0],
    permission: PermissionId,
  ): Promise<boolean> {
    if (options.devices === undefined) {
      return false;
    }
    try {
      return await options.devices.hasActivePermission(deviceId, permission);
    } catch {
      throw new AuthorizationEvaluationError();
    }
  }

  /**
   * Every request of one principal, explained, from at most one read of its facts. With `everyScope`
   * (holdings), an Account's requests take every scope its sources carry as candidates, instead of
   * their own: the explanation's sources are then exactly where it holds each permission.
   */
  async function explainAll(
    principal: EkklesiaPrincipal,
    requests: readonly Omit<AuthorizeRequest, "principal">[],
    everyScope = false,
  ): Promise<AuthorizationExplanation[]> {
    const parsed = requests.map(parseRequest);
    const results: (AuthorizationExplanation | undefined)[] = parsed.map((entry) =>
      entry === undefined ? explanation("invalid-request", undefined, null) : undefined,
    );

    // Devices are decided exactly as before records existed (ADR 0036, ADR 0090 §4): `public`
    // allows, `authenticated` never does, and `restricted` only by the device's own permission,
    // unscoped. Records, roles, and grants never apply to a device.
    if (isDevicePrincipal(principal)) {
      for (const [index, entry] of parsed.entries()) {
        if (entry === undefined) continue;
        if (entry.baseline === "public") {
          results[index] = explanation("allowed", entry, "public", [
            { expiresAt: null, kind: "baseline", scope: null },
          ]);
        } else if (
          entry.baseline === "restricted" &&
          entry.scopes.length === 0 &&
          (await devicePermission(principal.deviceId, entry.permission))
        ) {
          results[index] = explanation("allowed", entry, "restricted", [
            { expiresAt: null, kind: "device", scope: null },
          ]);
        } else {
          results[index] = explanation("device-not-held", entry, entry.baseline);
        }
      }
      return results as AuthorizationExplanation[];
    }

    const signedIn = isAuthenticatedPrincipal(principal);
    // Nobody signed in: only a `public` permission can allow, and only if its record is active with
    // a `public` approved baseline. Anything stricter by the registry is denied without a read.
    const needed = parsed.filter(
      (entry): entry is ParsedRequest =>
        entry !== undefined && (signedIn || entry.baseline === "public"),
    );
    // One clock reading for the read and the decision.
    const now = clock();
    const facts =
      needed.length === 0
        ? undefined
        : await readFacts(
            signedIn ? principal.userId : null,
            needed.map((entry) => entry.permission),
            now,
          );
    for (const [index, entry] of parsed.entries()) {
      if (entry === undefined) continue;
      if (!signedIn) {
        if (entry.baseline !== "public" || facts === undefined) {
          results[index] = explanation("not-signed-in", entry, entry.baseline);
          continue;
        }
        const record = facts.records.find((row) => row.permissionId === entry.permission);
        results[index] =
          record === undefined
            ? explanation("no-record", entry, null)
            : record.state === "dormant"
              ? explanation("dormant", entry, record.approvedBaseline)
              : record.state === "pending_review"
                ? explanation("pending-review", entry, record.approvedBaseline)
                : record.approvedBaseline === "public"
                  ? explanation("allowed", entry, "public", [
                      { expiresAt: null, kind: "baseline", scope: null },
                    ])
                  : explanation(
                      "not-signed-in",
                      entry,
                      stricter("public", record.approvedBaseline),
                    );
        continue;
      }
      results[index] = decideForAccount(
        everyScope ? { ...entry, scopes: scopesIn(facts as AuthorizationFacts) } : entry,
        facts as AuthorizationFacts,
        now,
        accepted(facts as AuthorizationFacts),
      );
    }
    return results as AuthorizationExplanation[];
  }

  const evaluator: AuthorizationEvaluator = {
    authorize: async (request: AuthorizeRequest): Promise<AuthorizationDecision> => {
      const [result] = await explainAll(request.principal, [request]);
      return result?.allowed === true ? AUTHORIZATION_ALLOWED : AUTHORIZATION_DENIED;
    },
    authorizeMany: async (principal, requests) =>
      Object.freeze(
        (await explainAll(principal, requests)).map((result) =>
          result.allowed ? AUTHORIZATION_ALLOWED : AUTHORIZATION_DENIED,
        ),
      ),
    explain: async (request: AuthorizeRequest): Promise<AuthorizationExplanation> => {
      const [result] = await explainAll(request.principal, [request]);
      return result as AuthorizationExplanation;
    },
    explainMany: async (principal, requests) =>
      Object.freeze(await explainAll(principal, requests)),
    holdingsMany: async (principal, requests) =>
      Object.freeze(
        (
          await explainAll(
            principal,
            requests.map((request) => ({
              baseline: request.baseline,
              permission: request.permission,
            })),
            true,
          )
        ).map(holdingOf),
      ),
    explainEveryScopeMany: async (principal, requests) =>
      Object.freeze(
        await explainAll(
          principal,
          requests.map((request) => ({
            baseline: request.baseline,
            permission: request.permission,
          })),
          true,
        ),
      ),
  };
  return Object.freeze(evaluator);
}
