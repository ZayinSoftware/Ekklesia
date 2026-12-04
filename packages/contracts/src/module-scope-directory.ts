import type { EkklesiaPrincipal } from "./identity.js";
import type { ModuleRequestAuthorization } from "./module-authorization.js";
import type { ModuleRuntimeServices } from "./module-database.js";
import type { ModuleDatabaseExecutor } from "./module-database-abi.js";

/**
 * A module's scope directory (ADR 0076 §6, §8; ADR 0095): for each scope type it declares, what a
 * scope is called and whether a viewer may know it (`labels`), and what lies within what
 * (`contains`). Core asks it when it explains access and when it decides a scoped delegation; Core
 * stores no hierarchy and no label.
 *
 * Every call is bounded (one {@link MODULE_SCOPE_DIRECTORY_TIMEOUT_MS} deadline per request), and
 * fails closed: an error, a rejection, a timeout, or a malformed answer hides a label or confirms no
 * containment. It is never a way to give access.
 */

type Awaitable<T> = T | PromiseLike<T>;

/** At most this many scopes in one `labels` call. */
export const MODULE_SCOPE_LABEL_MAX_SCOPES = 100;

/** A label's most characters: plain text, no control characters. */
export const MODULE_SCOPE_LABEL_MAX_LENGTH = 120;

/** One request's whole budget for directory calls, in milliseconds. */
export const MODULE_SCOPE_DIRECTORY_TIMEOUT_MS = 2000;

/** At most this many scopes in one `within` page. */
export const MODULE_SCOPE_WITHIN_MAX_SCOPES = 100;

/** A scope's label for a viewer, or that the viewer may not know it. */
export type ModuleScopeLabel = { readonly label: string } | { readonly hidden: true };

export interface ModuleScopeLabelRequest<Database = ModuleDatabaseExecutor> {
  /** Scopes of this directory's type, `<type>:<id>`, at most {@link MODULE_SCOPE_LABEL_MAX_SCOPES}. */
  readonly scopes: readonly string[];
  /** Whom the labels are for. */
  readonly viewer: EkklesiaPrincipal;
  /** 0094's `check`, `require`, and `filter`, bound to the viewer, on this module's own permissions:
   * to decide from Core's evaluator whether the viewer may know a scope. */
  readonly authorization: ModuleRequestAuthorization;
  /** This module's runtime services, the same object its handlers receive. */
  readonly services: ModuleRuntimeServices<Database>;
}

export interface ModuleScopeContainsRequest<Database = ModuleDatabaseExecutor> {
  /** A scope of this module's own types, or of a module it depends on. */
  readonly parent: string;
  /** A scope of this directory's type. */
  readonly child: string;
  readonly services: ModuleRuntimeServices<Database>;
}

export interface ModuleScopeWithinRequest<Database = ModuleDatabaseExecutor> {
  /** A scope of this module's own types, or of a module it depends on. */
  readonly parent: string;
  /** The last scope of the previous page, to continue after it; absent for the first page. */
  readonly after?: string;
  /** At most this many scopes, {@link MODULE_SCOPE_WITHIN_MAX_SCOPES} or fewer. */
  readonly limit: number;
  readonly services: ModuleRuntimeServices<Database>;
}

export interface ModuleScopeWithinPage {
  /**
   * Scopes of this directory's type that lie strictly within `parent`, at most `limit`, continuing
   * after `after` in the module's own stable order. Never `parent`, and never a scope an earlier page
   * of this enumeration gave.
   */
  readonly scopes: readonly string[];
  /** Whether more follow this page. A page with `more` gives at least one scope. */
  readonly more: boolean;
}

export interface ModuleScopeDirectory<Database = ModuleDatabaseExecutor> {
  /**
   * One answer per scope, in the order asked: `{ label }` when the viewer may know the scope, from
   * this module's own data, and `{ hidden: true }` otherwise. Anything else is read as hidden, item by
   * item; a wrong number of answers hides them all.
   */
  labels(request: ModuleScopeLabelRequest<Database>): Awaitable<readonly ModuleScopeLabel[]>;
  /**
   * Whether `child` lies within `parent`, from this module's own data. Only exactly `true` confirms.
   * Omit it for a flat scope type: then only equal scopes cover each other.
   */
  contains?(request: ModuleScopeContainsRequest<Database>): Awaitable<boolean>;
  /**
   * Every scope of this type that lies strictly within `parent`, page by page, in a stable order of
   * the module's choosing: **exactly** the scopes `child` other than `parent` for which `contains`
   * confirms `{ parent, child }`, no more and no fewer. Answer both from the same data, so they
   * cannot disagree, and test that they agree (the template's tests show how).
   *
   * Core uses it only to list what a manager of `parent` covers, from the manager's own scopes alone,
   * so a listing never depends on what else the person shown holds (ADR 0095 §5). It is candidate
   * enumeration: Core asks `contains` about every scope it lists (one question per parent and
   * scope, within the request's budget) before the scope counts, and a refusal makes the listing
   * unavailable. That catches a `within` that lists too much; nothing catches one that lists too
   * little, so completeness is yours to test. Changes are still decided by `contains`. Optional,
   * and only beside `contains`: registration refuses it alone.
   *
   * A hierarchical type (one with `contains`) should provide it. Without it, or when it fails, times
   * out, answers malformed (another type, `parent`, a repeat, more than `limit`, extra keys, or
   * `more` with nothing), lists a scope `contains` does not confirm, or needs more pages or
   * confirmations than Core's budgets, a manager whose scopes this module may claim is told the
   * listing's coverage is unavailable; nothing is guessed from the person's holdings.
   */
  within?(request: ModuleScopeWithinRequest<Database>): Awaitable<ModuleScopeWithinPage>;
}

/**
 * `context.scopes` during `register`, present only for a module whose manifest (version 10)
 * declares scope types (ADR 0095 §1). One directory per declared type, at most once.
 */
export interface ModuleScopeDirectoryRegistrar<Database = ModuleDatabaseExecutor> {
  directory(scopeType: string, directory: ModuleScopeDirectory<Database>): void;
}
