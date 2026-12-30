import {
  type AuthorizationScope,
  type EkklesiaPrincipal,
  MODULE_SCOPE_DIRECTORY_TIMEOUT_MS,
  MODULE_SCOPE_LABEL_MAX_LENGTH,
  MODULE_SCOPE_LABEL_MAX_SCOPES,
  MODULE_SCOPE_WITHIN_MAX_SCOPES,
  type ModuleRequestAuthorization,
} from "@ekklesia/contracts";
import { SCOPE_COVERAGE_MAX_PARENTS, type ScopeContainment } from "@ekklesia/core/authorization";
import type { DiscoveredModule, RegisteredScopeDirectory } from "@ekklesia/core/modules";

/**
 * The running modules' scope directories, asked for one request at a time (ADR 0095 §1, §2).
 *
 * - **Bounded per request:** every call one request makes runs under one deadline,
 *   {@link MODULE_SCOPE_DIRECTORY_TIMEOUT_MS} from the start of the request's first question, and at
 *   most {@link SCOPE_CONTAINMENT_MAX_QUESTIONS} containment questions are asked; each is asked once.
 * - **Fails closed:** a thrown error, a rejection, a timeout, or anything malformed hides a label or
 *   confirms no containment.
 * - **Contained:** a module's rejection, early or late, never reaches the process.
 * - **Logged sparingly:** the module and the scope type only, once per request and outcome; never a
 *   scope or a label.
 *
 * A call that times out is abandoned, not cancelled: it keeps running in the module until it ends.
 */

/** At most this many containment questions in one request. More confirm nothing. */
export const SCOPE_CONTAINMENT_MAX_QUESTIONS = 64;

/** At most this many `within` pages in one request, each of at most 100 scopes. */
export const SCOPE_WITHIN_MAX_PAGES = 32;

/**
 * What lies within some parents, as the directories enumerate it (ADR 0095 §5), computed from the
 * parents and the directories alone: nothing about anyone else is read. Either every scope a decision
 * could find within them, or unavailable: never part of it.
 */
export type ScopeCovering =
  | {
      readonly available: true;
      /** Scopes the directories list strictly within the parents. */
      readonly scopes: readonly string[];
    }
  | { readonly available: false };

const COVERAGE_UNAVAILABLE: ScopeCovering = Object.freeze({ available: false });

/**
 * What became of one scope's label (ADR 0095 §7), kept apart internally and never shown as such:
 * - `shown`: the owning module shows it to this viewer;
 * - `hidden`: the owning module answered that the viewer may not know it;
 * - `missing`: no running module provides a directory for its type;
 * - `unavailable`: the directory failed, timed out, answered malformed, or was not asked (past the
 *   per-type limit).
 *
 * Only `shown` carries a label. Every other outcome is shown to anyone as hidden, never as the
 * scope's id.
 */
export type ScopeLabelOutcome =
  | { readonly kind: "shown"; readonly label: string }
  | { readonly kind: "hidden" | "missing" | "unavailable" };

const HIDDEN: ScopeLabelOutcome = Object.freeze({ kind: "hidden" });
const MISSING: ScopeLabelOutcome = Object.freeze({ kind: "missing" });
const UNAVAILABLE: ScopeLabelOutcome = Object.freeze({ kind: "unavailable" });

/** Only the labels a viewer may see, from a session's outcomes. */
export function shownLabels(
  outcomes: ReadonlyMap<string, ScopeLabelOutcome>,
): ReadonlyMap<string, string> {
  const shown = new Map<string, string>();
  for (const [scope, outcome] of outcomes) {
    if (outcome.kind === "shown") shown.set(scope, outcome.label);
  }
  return shown;
}

export interface ScopeDirectorySession extends ScopeContainment {
  /**
   * Everything a decision could find within these parents, for a listing (ADR 0095 §5): what the
   * directories' `within` enumerates, each relationship then **confirmed** by the same directory's
   * `contains`. Bounded by {@link SCOPE_WITHIN_MAX_PAGES} pages, {@link SCOPE_CONTAINMENT_MAX_QUESTIONS}
   * questions (one per enumerated parent and scope not already answered; a delegate's own scopes need
   * none), and the request's deadline. Unavailable, never partial, when a hierarchical directory
   * (one with `contains`) that may claim them cannot list it all (no `within`, a bound, a failure, a
   * timeout, or a malformed page), or when any confirmation is not an explicit `true`. A type with
   * more claimable parents than a decision asks about ({@link SCOPE_COVERAGE_MAX_PARENTS}) is not
   * enumerated, as a decision asks nothing then.
   */
  covering(parents: readonly AuthorizationScope[]): Promise<ScopeCovering>;
  /**
   * Each asked scope's label outcome for the viewer. Asked once per scope type, for at most
   * {@link MODULE_SCOPE_LABEL_MAX_SCOPES} scopes of it. Never throws. Containment never reads it.
   */
  labels(
    viewer: EkklesiaPrincipal,
    scopes: readonly AuthorizationScope[],
  ): Promise<ReadonlyMap<string, ScopeLabelOutcome>>;
}

export interface ScopeDirectoryAccess {
  /** One request's directory calls. */
  begin(): ScopeDirectorySession;
}

/** What a running module declares that containment claims depend on (ADR 0095 §2). */
export interface ScopeDirectoryModule {
  readonly id: string;
  readonly scopeTypes: readonly string[];
  /** The modules it depends on, required or optional. */
  readonly dependencies: readonly string[];
}

export interface CreateScopeDirectoryAccessOptions {
  readonly directories: ReadonlyMap<string, RegisteredScopeDirectory>;
  /** The running modules: only their scope types have an owner. */
  readonly modules: readonly ScopeDirectoryModule[];
  /** Each running module's runtime services, the same object its handlers receive. */
  readonly services: ReadonlyMap<string, unknown>;
  /** 0094's request-bound authorization for a module's own permissions, bound to the viewer. */
  readonly authorizationFor: (
    moduleId: string,
    viewer: EkklesiaPrincipal,
  ) => ModuleRequestAuthorization;
  readonly log?: (line: string) => void;
  /** Test-only narrowing of the deadline; production leaves it unset. */
  readonly timeoutMs?: number;
}

/** The running modules' scope-directory facts, from their manifests (version 10 and later). */
export function scopeDirectoryModules(
  modules: readonly {
    readonly linksOff?: DiscoveredModule["linksOff"];
    readonly manifest: {
      readonly id: string;
      readonly manifestVersion: number;
      readonly dependencies?: {
        readonly modules?: {
          readonly required?: Readonly<Record<string, unknown>>;
          readonly optional?: Readonly<Record<string, unknown>>;
        };
      };
    };
  }[],
): readonly ScopeDirectoryModule[] {
  return Object.freeze(
    modules.map((module) => {
      const manifest = module.manifest as typeof module.manifest & {
        readonly scopeTypes?: readonly { readonly id: string }[];
      };
      // One that is there in a version this module doesn't fit is, for it, not there (ADR 0176 §5).
      const off = new Set(module.linksOff?.map(({ id, kind }) => `${kind} ${id}`));
      return Object.freeze({
        dependencies: Object.freeze([
          ...Object.keys(manifest.dependencies?.modules?.required ?? {}),
          ...Object.keys(manifest.dependencies?.modules?.optional ?? {}).filter(
            (id) => !off.has(`module ${id}`),
          ),
        ]),
        id: manifest.id,
        scopeTypes: Object.freeze(
          manifest.manifestVersion >= 10 ? (manifest.scopeTypes ?? []).map((type) => type.id) : [],
        ),
      });
    }),
  );
}

/** Scope types declared by the running modules: the management permissions accept each (§3). */
export function declaredScopeTypesOf(
  modules: readonly ScopeDirectoryModule[],
): ReadonlySet<string> {
  return new Set(modules.flatMap((module) => module.scopeTypes));
}

const TIMED_OUT = Symbol("timed-out");
type Outcome = { readonly value: unknown } | "failed" | typeof TIMED_OUT;

function typeOf(scope: string): string {
  const at = scope.indexOf(":");
  return at < 0 ? "" : scope.slice(0, at);
}

// Plain text: no control characters, and no bidirectional overrides or isolates.
const UNSAFE_LABEL = /[\p{Cc}‪-‮⁦-⁩]/u;

/**
 * One item of a module's answer: exactly `{ label }` (1 to 120 characters of plain text) is shown,
 * exactly `{ hidden: true }` is hidden, and anything else is unavailable (a malformed answer).
 */
function labelOutcomeOf(answer: unknown): ScopeLabelOutcome {
  if (typeof answer !== "object" || answer === null || Array.isArray(answer)) return UNAVAILABLE;
  const keys = Object.keys(answer);
  if (keys.length === 1 && keys[0] === "hidden") {
    return (answer as { readonly hidden: unknown }).hidden === true ? HIDDEN : UNAVAILABLE;
  }
  if (keys.length !== 1 || keys[0] !== "label") return UNAVAILABLE;
  const label = (answer as { readonly label: unknown }).label;
  if (
    typeof label !== "string" ||
    label.trim().length === 0 ||
    UNSAFE_LABEL.test(label) ||
    [...label].length > MODULE_SCOPE_LABEL_MAX_LENGTH
  ) {
    return UNAVAILABLE;
  }
  return Object.freeze({ kind: "shown" as const, label });
}

/** Whether the directory has `contains` (a flat scope type has none). Read defensively. */
function hasContains(registered: RegisteredScopeDirectory): boolean {
  try {
    return typeof registered.directory.contains === "function";
  } catch {
    return false;
  }
}

/** Whether the directory can list what lies within a parent. Read defensively. */
function hasWithin(registered: RegisteredScopeDirectory): boolean {
  try {
    return typeof registered.directory.within === "function";
  } catch {
    return false;
  }
}

/** One `within` page, or undefined when it is malformed: at most `limit` scopes, each exactly of
 * `type` with an identifier, none repeated, and `more` a boolean. Read defensively. */
/**
 * One `within` page, validated (ADR 0095 §1): exactly `{ scopes, more }`, at most `limit` scopes, each
 * a well-formed scope of the directory's own type, never the parent, and none given before for this
 * parent (`seen`, across pages). `more` with no scope is no progress. Anything else is `undefined`.
 * The order is the module's own; Core only passes the last scope back as `after`.
 */
function withinPageOf(
  answer: unknown,
  type: string,
  parent: string,
  seen: ReadonlySet<string>,
  limit: number,
): { readonly scopes: readonly string[]; readonly more: boolean } | undefined {
  try {
    if (typeof answer !== "object" || answer === null || Array.isArray(answer)) return undefined;
    const keys = Object.keys(answer);
    if (keys.length !== 2 || !keys.includes("scopes") || !keys.includes("more")) return undefined;
    const { scopes, more } = answer as { readonly scopes?: unknown; readonly more?: unknown };
    if (!Array.isArray(scopes) || scopes.length > limit || typeof more !== "boolean") {
      return undefined;
    }
    if (more && scopes.length === 0) return undefined;
    const prefix = `${type}:`;
    const page = new Set<string>();
    for (const scope of scopes) {
      if (
        typeof scope !== "string" ||
        !scope.startsWith(prefix) ||
        scope.length === prefix.length ||
        scope.length > 256 ||
        scope.trim() !== scope ||
        scope === parent ||
        page.has(scope) ||
        seen.has(scope)
      ) {
        return undefined;
      }
      page.add(scope);
    }
    return { more, scopes: [...page] };
  } catch {
    return undefined;
  }
}

export function createScopeDirectoryAccess(
  options: CreateScopeDirectoryAccessOptions,
): ScopeDirectoryAccess {
  const owners = new Map<string, string>();
  for (const module of options.modules) {
    for (const type of module.scopeTypes) owners.set(type, module.id);
  }
  const dependencies = new Map(
    options.modules.map((module) => [module.id, new Set(module.dependencies)] as const),
  );
  const timeoutMs = options.timeoutMs ?? MODULE_SCOPE_DIRECTORY_TIMEOUT_MS;

  /** §2: the child's owner may confirm a parent of its own type, or of a module it depends on. */
  const mayClaim = (childType: string, parentType: string): boolean => {
    const childOwner = owners.get(childType);
    const parentOwner = owners.get(parentType);
    if (childOwner === undefined || parentOwner === undefined) return false;
    return childOwner === parentOwner || (dependencies.get(childOwner)?.has(parentOwner) ?? false);
  };

  const begin = (): ScopeDirectorySession => {
    let deadline: Promise<typeof TIMED_OUT> | undefined;
    let startedAt: number | undefined;
    // Set when the deadline's timer fires. Node runs timers on the event loop's cached time, which
    // can be a little behind `Date.now()`, so once the timer has fired the deadline has passed,
    // whatever the clock says (#112).
    let expired = false;
    let questions = 0;
    // "yes", "no", or "unknown": not asked (the budget), failed, or past the deadline.
    const answers = new Map<string, Promise<"yes" | "no" | "unknown">>();
    let withinPages = 0;
    const logged = new Set<string>();

    const until = (): Promise<typeof TIMED_OUT> => {
      if (deadline === undefined) {
        startedAt = Date.now();
        deadline = new Promise((resolve) => {
          const timer = setTimeout(() => {
            expired = true;
            resolve(TIMED_OUT);
          }, timeoutMs);
          timer.unref?.();
        });
      }
      return deadline;
    };

    /** One module call under the request's deadline. Never rejects; a late rejection is handled. */
    const bounded = (call: () => unknown): Promise<Outcome> => {
      const timedOut = until();
      // Past the deadline by either measure: the timer has fired, or the clock has reached it before
      // the timer could run.
      if (expired || (startedAt !== undefined && Date.now() - startedAt >= timeoutMs)) {
        return Promise.resolve(TIMED_OUT);
      }
      let pending: Promise<unknown>;
      try {
        pending = Promise.resolve(call());
      } catch {
        return Promise.resolve("failed");
      }
      const settled = pending.then(
        (value): Outcome => ({ value }),
        (): Outcome => "failed",
      );
      return Promise.race([settled, timedOut]);
    };

    const note = (moduleId: string, scopeType: string, call: string, outcome: string): void => {
      const key = `${moduleId}\u0000${scopeType}\u0000${call}\u0000${outcome}`;
      if (logged.has(key)) return;
      logged.add(key);
      try {
        options.log?.(
          `Scope directory: module ${moduleId}, scope type ${scopeType}: ${call} ${outcome}.`,
        );
      } catch {
        // Logging never changes an answer.
      }
    };

    const ask = (registered: RegisteredScopeDirectory, parent: string, child: string) => {
      const key = `${parent}\u0000${child}`;
      const known = answers.get(key);
      if (known !== undefined) return known;
      let answer: Promise<"yes" | "no" | "unknown">;
      if (questions >= SCOPE_CONTAINMENT_MAX_QUESTIONS) {
        answer = Promise.resolve("unknown");
      } else {
        questions += 1;
        const request = Object.freeze({
          child,
          parent,
          services: options.services.get(registered.moduleId),
        });
        answer = bounded(() => registered.directory.contains?.(request as never)).then(
          (outcome) => {
            if (outcome === TIMED_OUT || outcome === "failed") {
              note(
                registered.moduleId,
                registered.scopeType,
                "contains",
                outcome === TIMED_OUT ? "timed out" : "failed",
              );
              return "unknown" as const;
            }
            return outcome.value === true ? ("yes" as const) : ("no" as const);
          },
        );
      }
      answers.set(key, answer);
      return answer;
    };

    /** Every parent's answer about `child`; unclaimable parents answer "no" without a question. */
    const answersFor = async (
      child: AuthorizationScope,
      parents: readonly AuthorizationScope[],
    ) => {
      const registered = options.directories.get(typeOf(child));
      if (registered === undefined || !hasContains(registered)) {
        return parents.map(() => "no" as const);
      }
      const childType = typeOf(child);
      return Promise.all(
        parents.map((parent) =>
          mayClaim(childType, typeOf(parent))
            ? ask(registered, parent, child)
            : Promise.resolve("no" as const),
        ),
      );
    };

    const session: ScopeDirectorySession = {
      mayClaim,
      confirm: async (child, parents) => {
        const answered = await answersFor(child, parents);
        return Object.freeze(parents.filter((_parent, index) => answered[index] === "yes"));
      },
      covering: async (requested) => {
        const parents = [...new Set(requested)].sort();
        const own = new Set<string>(parents);
        // Every relationship `within` enumerates, each to be confirmed by the same directory's
        // `contains` before its scope counts. A delegate's own scope is covered exactly, and needs
        // no question.
        const enumerated: {
          readonly registered: RegisteredScopeDirectory;
          readonly parent: string;
          readonly scope: string;
        }[] = [];
        /** Questions the confirmation still needs: pairs this request has not already answered. */
        const unanswered = () =>
          enumerated.filter((pair) => !answers.has(`${pair.parent}\u0000${pair.scope}`)).length;
        for (const [type, registered] of options.directories) {
          const claimable = parents.filter((parent) => mayClaim(type, typeOf(parent)));
          // Flat (no `contains`): nothing lies within anything, so equality is all there is. More
          // claimable parents than a decision asks about: a decision asks nothing, and neither does
          // this (ADR 0095 §4).
          if (
            claimable.length === 0 ||
            !hasContains(registered) ||
            claimable.length > SCOPE_COVERAGE_MAX_PARENTS
          ) {
            continue;
          }
          // Hierarchical, but cannot list what lies within: not known, and never guessed from what
          // anyone holds.
          if (!hasWithin(registered)) {
            note(registered.moduleId, type, "within", "not provided");
            return COVERAGE_UNAVAILABLE;
          }
          for (const parent of claimable) {
            // Every scope this parent's enumeration has given: a repeat, on any page, is no
            // progress.
            const seen = new Set<string>();
            let after: string | undefined;
            for (;;) {
              if (withinPages >= SCOPE_WITHIN_MAX_PAGES) {
                note(registered.moduleId, type, "within", "exceeded the page budget");
                return COVERAGE_UNAVAILABLE;
              }
              withinPages += 1;
              const request = Object.freeze({
                ...(after === undefined ? {} : { after }),
                limit: MODULE_SCOPE_WITHIN_MAX_SCOPES,
                parent,
                services: options.services.get(registered.moduleId),
              });
              const outcome = await bounded(() => registered.directory.within?.(request as never));
              if (outcome === TIMED_OUT || outcome === "failed") {
                note(
                  registered.moduleId,
                  type,
                  "within",
                  outcome === TIMED_OUT ? "timed out" : "failed",
                );
                return COVERAGE_UNAVAILABLE;
              }
              const page = withinPageOf(
                outcome.value,
                type,
                parent,
                seen,
                MODULE_SCOPE_WITHIN_MAX_SCOPES,
              );
              if (page === undefined) {
                note(registered.moduleId, type, "within", "answered malformed");
                return COVERAGE_UNAVAILABLE;
              }
              for (const scope of page.scopes) {
                seen.add(scope);
                if (!own.has(scope)) enumerated.push({ parent, registered, scope });
              }
              // More to confirm than the budget allows: unavailable now, before asking any of it.
              if (questions + unanswered() > SCOPE_CONTAINMENT_MAX_QUESTIONS) {
                note(registered.moduleId, type, "contains", "exceeded the question budget");
                return COVERAGE_UNAVAILABLE;
              }
              if (!page.more) break;
              after = page.scopes.at(-1);
            }
          }
        }
        // `within` proposes; `contains` decides (ADR 0095 §5). Every enumerated relationship is
        // confirmed by the owning directory, under the request's one budget and deadline, reusing
        // any answer this request already has. Only an explicit `true` confirms; a refusal, a
        // malformed answer, a failure, or a timeout makes the coverage unavailable, never partial.
        const confirmed = await Promise.all(
          enumerated.map((pair) => ask(pair.registered, pair.parent, pair.scope)),
        );
        const refused = confirmed.findIndex((answer) => answer !== "yes");
        if (refused !== -1) {
          const pair = enumerated[refused];
          if (pair !== undefined && confirmed[refused] === "no") {
            note(
              pair.registered.moduleId,
              pair.registered.scopeType,
              "contains",
              "refused what within listed",
            );
          }
          return COVERAGE_UNAVAILABLE;
        }
        return Object.freeze({
          available: true as const,
          scopes: Object.freeze([...new Set(enumerated.map((pair) => pair.scope))].sort()),
        });
      },
      labels: async (viewer, scopes) => {
        const outcomes = new Map<string, ScopeLabelOutcome>();
        const byType = new Map<string, AuthorizationScope[]>();
        for (const scope of [...new Set(scopes)].sort()) {
          const type = typeOf(scope);
          const list = byType.get(type) ?? [];
          // Past the per-type limit, a scope is not asked about: unavailable, so hidden.
          if (list.length < MODULE_SCOPE_LABEL_MAX_SCOPES) list.push(scope);
          else outcomes.set(scope, UNAVAILABLE);
          byType.set(type, list);
        }
        const settle = (list: readonly string[], outcome: ScopeLabelOutcome) => {
          for (const scope of list) outcomes.set(scope, outcome);
        };
        await Promise.all(
          [...byType].map(async ([type, list]) => {
            const registered = options.directories.get(type);
            // No running module provides a directory for the type (removed, disabled, or none).
            if (registered === undefined) return settle(list, MISSING);
            let authorization: ModuleRequestAuthorization;
            try {
              authorization = options.authorizationFor(registered.moduleId, viewer);
            } catch {
              return settle(list, UNAVAILABLE);
            }
            const request = Object.freeze({
              authorization,
              scopes: Object.freeze([...list]),
              services: options.services.get(registered.moduleId),
              viewer,
            });
            const outcome = await bounded(() => registered.directory.labels(request as never));
            if (outcome === TIMED_OUT || outcome === "failed") {
              note(
                registered.moduleId,
                type,
                "labels",
                outcome === TIMED_OUT ? "timed out" : "failed",
              );
              return settle(list, UNAVAILABLE);
            }
            // The module's answer is read defensively: anything that throws while reading it makes
            // every label of this type unavailable.
            const read = new Map<string, ScopeLabelOutcome>();
            try {
              const answer = outcome.value;
              if (!Array.isArray(answer) || answer.length !== list.length) {
                note(registered.moduleId, type, "labels", "answered malformed");
                return settle(list, UNAVAILABLE);
              }
              list.forEach((scope, index) => {
                read.set(scope, labelOutcomeOf(answer[index]));
              });
            } catch {
              note(registered.moduleId, type, "labels", "answered malformed");
              return settle(list, UNAVAILABLE);
            }
            for (const [scope, label] of read) outcomes.set(scope, label);
            return undefined;
          }),
        );
        return outcomes;
      },
    };
    return Object.freeze(session);
  };

  return Object.freeze({ begin });
}

/** No running module provides a directory: only equal and unscoped sources cover, and no label. */
export const NO_SCOPE_DIRECTORY_ACCESS: ScopeDirectoryAccess = Object.freeze({
  begin: (): ScopeDirectorySession =>
    Object.freeze({
      confirm: async () => Object.freeze([]),
      covering: async () => Object.freeze({ available: true as const, scopes: Object.freeze([]) }),
      labels: async (_viewer: EkklesiaPrincipal, scopes: readonly AuthorizationScope[]) =>
        new Map<string, ScopeLabelOutcome>(scopes.map((scope) => [scope, MISSING])),
      mayClaim: () => false,
    }),
});
