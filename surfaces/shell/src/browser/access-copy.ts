import type {
  AccessFailure,
  HostAccessNearMiss,
  HostAccessScope,
  HostAccessSource,
} from "../access-protocol.js";
import { visibleIdentifierText } from "../visible-identifier.js";
import { endDate, whenPhrase } from "./access-time.js";

/**
 * The plain words of Your access, Roles & Access, and an Account's access (ADR 0097 design §3.12,
 * §3.13). One table each, so every page says the same thing, and a test holds every evaluator value
 * and refusal code to its copy.
 *
 * **No product name** (DESIGN.md §2.1, design §8 P14). The design's quoted copy writes "Ekklesia"
 * where the installation's name goes. The shell has no installation name yet (branding is not built,
 * ADR 0046), so these say "this Dashboard" or nothing instead, and a test checks that no page renders
 * "Ekklesia".
 */

/** Who the copy is about: the signed-in Account itself, or another Account an inspector views. */
export type AccessVoice = "you" | "they";

export interface CopyContext {
  readonly voice: AccessVoice;
  /** A permission's description, from the listing or the catalog, by id. */
  readonly describe: (permissionId: string) => string | undefined;
  readonly now: Date;
  readonly timeZone: string;
  /** The reader's locale; the browser's when absent. */
  readonly locale?: string;
}

const SUBJECT: Readonly<Record<AccessVoice, { readonly your: string; readonly you: string }>> =
  Object.freeze({
    they: { you: "they", your: "their" },
    you: { you: "you", your: "your" },
  });

function capitalize(text: string): string {
  return text === "" ? text : `${text[0]?.toUpperCase() ?? ""}${text.slice(1)}`;
}

/** A permission's name for a sentence: its description, or a neutral fallback, never its id
 * (DESIGN.md §10.1). */
export function permissionLabel(
  permissionId: string,
  describe: (permissionId: string) => string | undefined,
): string {
  return describe(permissionId) ?? "a permission that isn't installed now";
}

// ----- Scopes -----------------------------------------------------------------------------------

/**
 * Where a source applies (design §3.13). The Account sees its own scope's label, or "one … area" with
 * its stored id kept for Technical details; an inspector sees a label, or that it can't view it. A
 * raw scope is never in a sentence (design §8 P8).
 */
export function scopePhrase(scope: HostAccessScope, voice: AccessVoice): string | undefined {
  switch (scope.kind) {
    case "none":
      return undefined;
    case "labelled":
      return `Only in ${isolate(scope.label)}`;
    case "own":
      return scope.label === undefined
        ? `Only in one ${scopeTypeOf(scope.id)} area`
        : `Only in ${isolate(scope.label)}`;
    case "hidden":
      return voice === "you"
        ? "Only in an area whose name isn't shown"
        : "Only in a scope you can't view";
  }
}

/** The type part of a stored scope (`example.board` of `example.board:7f3…`), for the Account's own
 * unlabelled holding. */
export function scopeTypeOf(scope: string): string {
  const colon = scope.indexOf(":");
  return colon < 0 ? scope : scope.slice(0, colon);
}

/** A management row's scope (design §3.5): its label, or neutral words. Never the raw scope. */
export function managedScopePhrase(row: {
  readonly scope: string | null;
  readonly scopeLabel?: string;
}): string {
  if (row.scope === null) {
    return "Everywhere";
  }
  return row.scopeLabel === undefined
    ? "In an area whose name you can't see"
    : `In ${row.scopeLabel}`;
}

/**
 * A name, label, address, or description set into a sentence, isolated from the sentence's own
 * direction (U+2068 FIRST STRONG ISOLATE … U+2069 POP DIRECTIONAL ISOLATE): a right-to-left name keeps
 * its punctuation and the words around it in place. The text-only counterpart of `<bdi>`, for copy
 * that must be a string (a dialog description, an accessible name, a confirmation label).
 */
export function isolate(text: string): string {
  return `\u2068${text}\u2069`;
}

// ----- Sources and outcomes (design §3.13) -------------------------------------------------------

/** The evaluator's source kinds, each with its copy. A kind without copy fails a test. */
export const SOURCE_KINDS = Object.freeze([
  "role",
  "grant",
  "relationship-grant",
  "baseline",
  "platform-owner",
  "device",
] as const);

/** "From your role «Media team»", "Given to you directly", and so on. */
export function sourceText(
  source: HostAccessSource & { readonly baseline?: string | null },
  context: CopyContext,
): string {
  const subject = SUBJECT[context.voice];
  const base = (() => {
    if (source.includedBy !== undefined) {
      return `Included because ${subject.you} can ${lowerFirst(permissionLabel(source.includedBy, context.describe))}`;
    }
    switch (source.kind) {
      case "role":
        return source.roleName === undefined
          ? `From ${subject.your} role`
          : `From ${subject.your} role ${isolate(source.roleName)}`;
      case "grant":
        return `Given to ${subject.you === "you" ? "you" : "them"} directly`;
      case "relationship-grant":
        return `Given to ${subject.you === "you" ? "you" : "them"} automatically by a module`;
      case "baseline":
        return source.baseline === "public" ? "Everyone can" : "Everyone who is signed in can";
      case "platform-owner":
        return "As a platform owner";
      case "device":
        return "As a paired display";
      default:
        return "From a source this page can't describe";
    }
  })();
  return base;
}

function lowerFirst(text: string): string {
  return text === "" ? text : `${text[0]?.toLowerCase() ?? ""}${text.slice(1)}`;
}

/** ", ends «date»", with the time when it is today or tomorrow. */
export function endsText(expiresAt: Date | null, context: CopyContext): string | undefined {
  return expiresAt === null
    ? undefined
    : `ends ${whenPhrase(expiresAt, context.now, context.timeZone, context.locale)}`;
}

/** The evaluator's outcomes, each with its copy. */
export const OUTCOMES = Object.freeze([
  "allowed",
  "no-source",
  "dormant",
  "pending-review",
  "deactivated",
  "no-record",
  "not-signed-in",
  "device-not-held",
  "invalid-request",
] as const);

/** Why an Account cannot use a permission, by the evaluator's outcome (design §3.13). */
export function outcomeText(outcome: string, voice: AccessVoice): string {
  const subject = SUBJECT[voice];
  switch (outcome) {
    case "allowed":
      return `${capitalize(subject.you)} can do this.`;
    case "no-source":
      return `Nothing gives ${voice === "you" ? "you" : "them"} this.`;
    case "dormant":
      return "Switched off: the module it belongs to was removed.";
    case "pending-review":
      return "Waiting for review: its module came back, and an administrator hasn't decided yet.";
    case "deactivated":
      return "This Account is deactivated, so it can do only what everyone can.";
    case "no-record":
      return "This isn't something this Dashboard recognizes.";
    default:
      return "This can't be explained here.";
  }
}

/** The near-miss reasons, each with its copy. */
export const NEAR_MISS_REASONS = Object.freeze([
  "expired",
  "revoked",
  "role-archived",
  "other-scope",
  "scope-type-not-accepted",
  "relationship-not-approved",
  "permission-suspended",
] as const);

/**
 * A source that does not count now (design §3.13). In a **listing**, an `other-scope` near miss is a
 * holding at that scope (§1.5), shown among what the Account can do by {@link scopePhrase}, so it
 * never reaches here. In an **explanation** at a scope, it is "held elsewhere, not here".
 */
export function nearMissText(
  nearMiss: HostAccessNearMiss,
  context: CopyContext,
  where: "listing" | "explanation",
): string {
  const subject = SUBJECT[context.voice];
  switch (nearMiss.why) {
    case "expired":
      return nearMiss.expiresAt === null
        ? "Ended: it was given only until then"
        : `Ended ${endDate(nearMiss.expiresAt, context.now, context.timeZone, context.locale)}: it was given only until then`;
    case "revoked":
      return "Removed recently";
    case "role-archived":
      return nearMiss.roleName === undefined
        ? "Its role is archived"
        : `The role ${isolate(nearMiss.roleName)} is archived`;
    case "other-scope": {
      const phrase = scopePhrase(nearMiss.scope, context.voice);
      const place = phrase?.replace(/^Only in /u, "") ?? "another area";
      return where === "explanation"
        ? `${capitalize(subject.you)} have it only in ${place}, not here`
        : `Only in ${place}`;
    }
    case "scope-type-not-accepted":
      return "No longer applies: it can't be limited to that kind of area any more";
    case "relationship-not-approved":
      return "Waiting for an administrator to approve automatic access from its module";
    case "permission-suspended":
      return "Would apply again if the permission is restored";
    default:
      return "Doesn't count now, for a reason this page can't describe";
  }
}

// ----- Refusals, coverage, and failures (design §3.12) --------------------------------------------

export interface RefusalSubject {
  /** A permission's description, by id. */
  readonly describe?: (permissionId: string) => string | undefined;
  /** The Account the change was for, as the page names it. */
  readonly accountName?: string;
  /** The scope type a role or grant was asked at, for "one «type»". */
  readonly scopeType?: string;
  /** The permission a page already knows the change was about. */
  readonly permission?: string;
}

/** The codes that each have their own message. Anything else gets a general one. */
export const PHRASED_CODES = Object.freeze([
  "AUTHORIZATION_DELEGATION_REFUSED",
  "ROLE_PERMISSION_NOT_ACTIVE",
  "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED",
  "ROLE_ASSIGNMENT_ALREADY_EXISTS",
  "AUTHORIZATION_GRANT_ALREADY_EXISTS",
  "ROLE_PERMISSION_SCOPE_NOT_ACCEPTED",
  "AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED",
  "ROLE_ARCHIVED",
  "ROLE_NOT_ARCHIVED",
  "ROLE_SCOPE_TYPE_IN_USE",
  "ROLE_PERMISSION_ALREADY_PRESENT",
  "ROLE_PERMISSION_NOT_PRESENT",
  "ROLE_NAME_INVALID",
  "ROLE_DESCRIPTION_INVALID",
  "AUTHORIZATION_EVALUATION_FAILED",
  "PRINCIPAL_RESOLUTION_FAILED",
  "CROSS_SITE_REQUEST_REFUSED",
  "UNTRUSTED_ORIGIN",
  "AUTHORIZATION_DENIED",
  "SCOPE_COVERAGE_UNAVAILABLE",
  "INVALID_REQUEST",
  "ACCESS_INSPECTION_NOT_RECORDED",
  "PERMISSION_REVIEW_NOT_FOUND",
  "PERMISSION_REVIEW_NOT_SUSPENDED",
  "PERMISSION_REVIEW_FAILED",
  "HOST_RESPONSE_INVALID",
] as const);

/** The delegation reasons' messages (ADR 0091 §7). Each keeps its own message: a gate's generic
 * denial never stands in for one (design §3.12). */
export function delegationText(failure: AccessFailure, subject: RefusalSubject): string {
  const named =
    failure.permission === undefined
      ? undefined
      : (subject.describe?.(failure.permission) ?? undefined);
  switch (failure.reason) {
    case "not-permitted":
      return "You can't manage this here. It's outside what you manage.";
    case "not-held":
      return named === undefined
        ? "You can only give access you have yourself, and you don't have all of this here."
        : `You can only give access you have yourself. You don't have “${isolate(named)}” here.`;
    case "held-too-briefly":
      return named === undefined
        ? "Your own access ends sooner than this. Choose an earlier end, or ask someone whose access lasts longer."
        : `Your own access to “${isolate(named)}” ends sooner than this. Choose an earlier end, or ask someone whose access lasts longer.`;
    case "administrative-scoped":
      return "Managing access can only be given by someone who has it everywhere, not only in one area.";
    case "not-peer":
      return "This includes managing access you don't have everywhere, so you can't remove it. Ask an administrator who does.";
    default:
      return "You can't make this change.";
  }
}

/**
 * The message for a refused or failed change or read, in the panel or dialog where it happened
 * (design §3.12). The technical code is the page's "Details", never the message. A `403
 * AUTHORIZATION_DENIED` naming a permission is phrased by the page once its description resolves
 * (§3.16); here it is the generic message.
 */
export function refusalText(failure: AccessFailure, subject: RefusalSubject = {}): string {
  const permission = failure.permission ?? subject.permission;
  const named = permission === undefined ? undefined : subject.describe?.(permission);
  const thing = named === undefined ? "This permission" : `“${isolate(named)}”`;
  switch (failure.code) {
    case "AUTHORIZATION_DELEGATION_REFUSED":
      return delegationText(failure, subject);
    case "ROLE_PERMISSION_NOT_ACTIVE":
    case "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED":
      return `${thing} is waiting for review, so it can't be given now.`;
    case "ROLE_ASSIGNMENT_ALREADY_EXISTS":
      return `${subject.accountName === undefined ? "This Account" : isolate(subject.accountName)} already has this role here.`;
    case "AUTHORIZATION_GRANT_ALREADY_EXISTS":
      return `${subject.accountName === undefined ? "This Account" : isolate(subject.accountName)} already has this access here.`;
    case "ROLE_PERMISSION_SCOPE_NOT_ACCEPTED":
      return subject.scopeType === undefined
        ? `${thing} can't apply in one area of that kind, so it can't be in this role.`
        : `${thing} can't apply in one ${subject.scopeType}, so it can't be in this role.`;
    case "AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED":
      return subject.scopeType === undefined
        ? `${thing} can't apply in one area of that kind.`
        : `${thing} can't apply in one ${subject.scopeType}.`;
    case "ROLE_ARCHIVED":
      return "This role is archived. Unarchive it first.";
    case "ROLE_NOT_ARCHIVED":
      return "This role isn't archived.";
    case "ROLE_SCOPE_TYPE_IN_USE":
      return "Someone has this role, so where it applies can't change. Remove its assignments first, or create a new role.";
    case "ROLE_PERMISSION_ALREADY_PRESENT":
      return `${thing} is already in this role.`;
    case "ROLE_PERMISSION_NOT_PRESENT":
      return `${thing} is no longer in this role.`;
    case "ROLE_NAME_INVALID":
      return "Enter a name of 1 to 80 characters, with no spaces at the start or end.";
    case "ROLE_DESCRIPTION_INVALID":
      return "The description can be at most 500 characters.";
    case "AUTHORIZATION_EVALUATION_FAILED":
    case "PRINCIPAL_RESOLUTION_FAILED":
      return "Couldn't check access just now. Nothing was changed. Try again.";
    case "CROSS_SITE_REQUEST_REFUSED":
    case "UNTRUSTED_ORIGIN":
      return "This page must be opened from this Dashboard itself. Open Settings and try again.";
    case "AUTHORIZATION_DENIED":
      return "You don't have permission to do this.";
    case "SCOPE_COVERAGE_UNAVAILABLE":
      return "The areas you manage can't be worked out right now, so none can be chosen. Try again later.";
    case "INVALID_REQUEST":
      return "This wasn't accepted. Check what you entered, and try again.";
    case "ACCESS_INSPECTION_NOT_RECORDED":
      return "This couldn't be shown, because viewing someone's access couldn't be recorded. Viewing someone's access is always recorded. Try again later. If it keeps happening, ask your host operator to check the security audit.";
    // Permission review (task 19d). Keeping a permission switched off changes nobody's access, so
    // a refused or failed attempt changed nothing either.
    case "PERMISSION_REVIEW_NOT_FOUND":
      return "This permission no longer waits for review. It may already have been decided on the server.";
    case "PERMISSION_REVIEW_NOT_SUSPENDED":
      return "It isn't switched off any more, so there's nothing to keep switched off. It may have been turned back on on the server.";
    case "PERMISSION_REVIEW_FAILED":
      return "The permission review couldn't be read or recorded just now. Nothing was changed. Try again.";
    case "HOST_RESPONSE_INVALID":
      return "The answer couldn't be read. Reload the page, and try again.";
    default:
      return failure.status === 0
        ? "Couldn't reach the server. Check your connection, and try again."
        : "Something went wrong. Reload the page to see what changed, then try again.";
  }
}

/** Whether a failure means "this no longer exists, or it's outside what you manage" (design
 * §3.12): a change by id answered `404`. One message for both, because the server answers both
 * alike (ADR 0095 §5). */
export function isGoneOrOutside(failure: AccessFailure): boolean {
  return failure.status === 404;
}

export const GONE_OR_OUTSIDE =
  "This no longer exists, or it's outside what you manage. The list has been reloaded.";

/** The technical lines a refusal's "Details" may show (design §8 P13): the code, the request id,
 * and the reason and permission, nothing else. */
export function failureDetails(failure: AccessFailure): string {
  return [
    `Code: ${failure.code}`,
    failure.reason === undefined ? undefined : `Reason: ${failure.reason}`,
    failure.permission === undefined ? undefined : `Permission: ${failure.permission}`,
    failure.requestId === undefined ? undefined : `Request: ${failure.requestId}`,
  ]
    .filter((line) => line !== undefined)
    .join("\n");
}

// ----- Accounts (ADR 0097 §4) ----------------------------------------------------------------------

/** "An Account · «first 8 characters»", for a viewer who may not read names (ADR 0097 §4). */
export function neutralAccountLabel(accountId: string): string {
  // Its start, shown safely (ADR 0099 decision 7): a hidden character as its code point, never raw.
  return `An Account · ${visibleIdentifierText(Array.from(accountId).slice(0, 8).join(""))}`;
}
