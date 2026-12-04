import type {
  ModuleBlockedReason,
  ModuleBlockingDependency,
  ModuleConfiguration,
  ModuleEnablementRecord,
  ModuleRuntimeState,
} from "@ekklesia/contracts";
import type { ModuleConfigurationInput } from "./configuration.js";
import { resolveModuleConfigurationFor } from "./configuration.js";
import type { DiscoveredModule } from "./discovery.js";

/**
 * The complete stored enablement configuration: only the modules somebody explicitly decided
 * about. A module with no record here is not "missing" — it is at its default, and the default is
 * enabled (see `resolveModuleEligibility`).
 */
export interface ModuleLifecycleConfiguration {
  readonly modules: readonly ModuleEnablementRecord[];
}

/** How a module's configured state was arrived at. `explicit` distinguishes "an administrator chose
 * this" from "nobody has decided, so the platform default applies", which is exactly the difference
 * an operator needs when they are wondering whether a module is deliberately off. */
export interface ModuleConfiguredState {
  readonly enabled: boolean;
  readonly explicit: boolean;
}

/**
 * One module's resolved eligibility: what configuration says, and whether the dependency graph
 * permits it to start.
 *
 * `eligible` is the single fact runtime composition consumes. Everything else on this record exists
 * to explain it.
 */
export interface ModuleEligibility {
  readonly moduleId: string;
  readonly version: string;
  readonly configured: ModuleConfiguredState;
  readonly eligible: boolean;
  /**
   * Present exactly when the module is configured enabled but not eligible. A disabled module is
   * not "blocked" — it is doing what it was told.
   *
   * A discriminated pair rather than one shape with optional halves: a dependency reason always
   * names a dependency and a configuration reason always names a key, so neither can be
   * accidentally omitted and no consumer has to handle a `blocked` record that explains nothing.
   */
  readonly blocked?: ModuleBlockedDetail;
}

/** A block caused by the dependency graph: some module this one *requires* cannot run. */
export interface ModuleDependencyBlockedDetail {
  readonly reason: "required_dependency_disabled" | "required_dependency_blocked";
  readonly dependency: ModuleBlockingDependency;
}

/** A block caused by this module's own configuration (ADR 0029), naming the offending key — never
 * the value, which for a secret is a credential and for anything else is operator-entered text. */
export interface ModuleConfigurationBlockedDetail {
  readonly reason: "configuration_missing" | "configuration_invalid" | "secret_missing";
  readonly configurationKey: string;
}

/** A block caused by unsatisfiable object-storage requirements (ADR 0030), naming the **logical**
 * bucket the module declared — never an endpoint, a credential, or a physical bucket name. */
export interface ModuleStorageBlockedDetail {
  readonly reason: "storage_unavailable";
  readonly storageBucketId: string;
}

export type ModuleBlockedDetail =
  | ModuleDependencyBlockedDetail
  | ModuleConfigurationBlockedDetail
  | ModuleStorageBlockedDetail;

/** Narrows a block to the dependency variant. Exported so every consumer discriminates the same
 * way — a bare `"dependency" in detail` repeated at each call site is how one of them eventually
 * gets it wrong as variants are added. */
export function isDependencyBlockedDetail(
  detail: ModuleBlockedDetail,
): detail is ModuleDependencyBlockedDetail {
  return (
    detail.reason === "required_dependency_disabled" ||
    detail.reason === "required_dependency_blocked"
  );
}

export function isStorageBlockedDetail(
  detail: ModuleBlockedDetail,
): detail is ModuleStorageBlockedDetail {
  return detail.reason === "storage_unavailable";
}

export function isConfigurationBlockedDetail(
  detail: ModuleBlockedDetail,
): detail is ModuleConfigurationBlockedDetail {
  return (
    detail.reason === "configuration_missing" ||
    detail.reason === "configuration_invalid" ||
    detail.reason === "secret_missing"
  );
}

/**
 * Whether this host can bind the logical object-storage buckets modules declare (ADR 0030).
 *
 * A boolean, deliberately, and resolved without touching the network: eligibility must stay a pure,
 * synchronous function, and it must never depend on whether the storage service happened to answer a
 * probe during boot. A configured provider that is temporarily unreachable is an operational
 * condition a module retries through, not an administrative state change — which is the distinction
 * the real Announcements product already relies on, since its slideshow survives its object store
 * going away.
 */
export interface ModuleStorageAvailability {
  readonly providerConfigured: boolean;
}

export interface ModuleEligibilityResolution {
  /**
   * The modules the platform may start, **in the exact discovery order they were given**. Filtered,
   * never re-sorted: discovery already produced a topological order, and blocking propagates along
   * the same edges, so removing an ineligible module can never leave a module ahead of a required
   * dependency it still has.
   */
  readonly eligibleModules: readonly DiscoveredModule[];
  /** Every discovered module, in discovery order, eligible or not. This is the explanation surface;
   * `eligibleModules` is the executable one. */
  readonly entries: readonly ModuleEligibility[];
  /**
   * The frozen configuration snapshot for each **eligible** module, keyed by module id (ADR 0029).
   *
   * Produced by the same pass that decided eligibility, so a module's configuration is validated
   * exactly once and the value that made it eligible is the identical value it later receives —
   * never revalidated, and never re-read from the database, between those two moments. An
   * ineligible module has no entry: there is nothing to hand a module that is not going to start.
   */
  readonly configurations: ReadonlyMap<string, ModuleConfiguration>;
}

interface MutableEligibility {
  readonly moduleId: string;
  readonly version: string;
  readonly configured: ModuleConfiguredState;
  eligible: boolean;
  blocked?: ModuleBlockedDetail;
}

function frozenEligibility(entry: MutableEligibility): ModuleEligibility {
  return Object.freeze({
    configured: Object.freeze({ ...entry.configured }),
    eligible: entry.eligible,
    moduleId: entry.moduleId,
    version: entry.version,
    ...(entry.blocked
      ? {
          blocked:
            "dependency" in entry.blocked
              ? Object.freeze({
                  dependency: Object.freeze({ ...entry.blocked.dependency }),
                  reason: entry.blocked.reason,
                })
              : "storageBucketId" in entry.blocked
                ? Object.freeze({
                    reason: entry.blocked.reason,
                    storageBucketId: entry.blocked.storageBucketId,
                  })
                : Object.freeze({
                    configurationKey: entry.blocked.configurationKey,
                    reason: entry.blocked.reason,
                  }),
        }
      : {}),
  });
}

/**
 * Resolves which of the already-discovered modules the platform may actually start.
 *
 * Pure and synchronous, exactly like `resolveDashboardNavigation`: no database, no filesystem, no
 * clock, no module code. It is handed the discovered inventory and the stored configuration and
 * returns what to start plus why anything else is not starting, so every rule below is testable
 * without PostgreSQL.
 *
 * ## The rules, exactly
 *
 * - **A module with no stored record is enabled.** This is the platform's default policy, chosen
 *   so that deploying a module is sufficient to run it — the behavior every earlier phase already
 *   had — and so that discovering a module never requires an initialization write. It mirrors
 *   ADR 0027's rule that a module with no Dashboard placement is still visible.
 * - **An explicit record always wins over the default,** in both directions. A stored
 *   `enabled: true` is indistinguishable in effect from no record at all, and is retained anyway
 *   so an administrator can see that somebody decided.
 * - **A stored record for a module that is not installed is ignored, not an error.** It is
 *   retained by the store for the same reason a Dashboard placement is: redeploying the module
 *   restores the decision instead of silently resetting it.
 * - **A disabled module blocks every module that *requires* it,** transitively, and the block
 *   names the dependency rather than silently re-enabling it. Administrator intent is never
 *   overridden.
 * - **An optional dependency never blocks anything.** A module that declares an optional
 *   dependency has already accepted that it may be absent — discovery permits an optional
 *   dependency to not be installed at all — and "disabled" is the same situation arriving a
 *   different way. The dependent starts, and `context.capabilities.resolve(...)` simply returns
 *   `undefined`, exactly as it does when the provider was never installed.
 * - **A required *capability* dependency blocks exactly like a required module dependency**,
 *   because it is one: the capability's only provider is a module, and if that module does not
 *   run, nothing registers the capability.
 * - **A missing, incompatible, duplicated, or cyclic dependency is not represented here at all.**
 *   Discovery rejects all four before this function is ever reached, so there is no eligibility
 *   state for them and no second place where the dependency graph is validated.
 *
 * ## What this function structurally cannot do
 *
 * It never reads a manifest field beyond identity, version, and the declared dependency maps;
 * never imports or evaluates module code; never writes; and never enables anything. Disabling a
 * dependency can only ever *remove* modules from the eligible set.
 */
export function resolveModuleEligibility(
  discoveredModules: readonly DiscoveredModule[],
  configuration: ModuleLifecycleConfiguration,
  moduleConfiguration: ModuleConfigurationInput = { settings: { records: [] } },
  storage: ModuleStorageAvailability = { providerConfigured: false },
): ModuleEligibilityResolution {
  const configuredByModuleId = new Map(
    configuration.modules.map((record) => [record.moduleId, record.enabled] as const),
  );

  const entries = new Map<string, MutableEligibility>();
  for (const discovered of discoveredModules) {
    const moduleId = discovered.manifest.id;
    const stored = configuredByModuleId.get(moduleId);
    const enabled = stored ?? true;
    entries.set(moduleId, {
      configured: { enabled, explicit: stored !== undefined },
      eligible: enabled,
      moduleId,
      version: discovered.manifest.version,
    });
  }

  // A module that declares logical object-storage buckets needs a host provider to bind them to. The
  // check is deliberately about *binding availability*, not provider health: it asks whether this
  // deployment has storage configured at all, never whether the service answered just now
  // (ADR 0030). Runs before the dependency pass so a storage-blocked module propagates to its
  // required dependents through exactly the existing mechanism rather than a second one.
  for (const discovered of discoveredModules) {
    const entry = entries.get(discovered.manifest.id);
    if (!entry?.eligible) {
      continue;
    }
    const declaredBucket = discovered.manifest.storage.buckets[0];
    if (declaredBucket !== undefined && !storage.providerConfigured) {
      entry.eligible = false;
      entry.blocked = {
        reason: "storage_unavailable",
        storageBucketId: declaredBucket.id,
      };
    }
  }

  // Validate each enabled module's own configuration before the dependency pass, so a module
  // blocked by its own configuration propagates to its required dependents through exactly the
  // existing mechanism rather than a second one. Runs only for modules that are still eligible: a
  // disabled module's configuration is not evaluated at all, because it is not going to start and
  // reporting a configuration problem for something nobody asked to run would be noise.
  const configurations = new Map<string, ModuleConfiguration>();
  for (const discovered of discoveredModules) {
    const entry = entries.get(discovered.manifest.id);
    if (!entry?.eligible) {
      continue;
    }
    const resolved = resolveModuleConfigurationFor(discovered.manifest, moduleConfiguration);
    if (resolved.issue) {
      entry.eligible = false;
      entry.blocked = {
        configurationKey: resolved.issue.key,
        reason: resolved.issue.reason,
      };
      continue;
    }
    if (resolved.configuration) {
      configurations.set(discovered.manifest.id, resolved.configuration);
    }
  }

  // The provider of each capability, taken from the same manifests discovery already validated.
  // A capability has exactly one provider in a valid inventory (discovery rejects a duplicate
  // module id, and a manifest may only declare capabilities inside its own namespace).
  const capabilityProviders = new Map<string, string>();
  for (const discovered of discoveredModules) {
    for (const declaration of discovered.manifest.capabilities) {
      capabilityProviders.set(declaration.id, discovered.manifest.id);
    }
  }

  // One pass in discovery order is sufficient and is what makes transitive blocking deterministic:
  // discovery hands back a topological order, so every required dependency of a module has already
  // been resolved by the time that module is examined.
  for (const discovered of discoveredModules) {
    const entry = entries.get(discovered.manifest.id);
    if (!entry?.eligible) {
      continue;
    }

    const requiredEdges: readonly ModuleBlockingDependency[] = Object.freeze([
      ...Object.keys(discovered.manifest.dependencies.modules.required).map(
        (dependencyId): ModuleBlockingDependency => ({
          kind: "module",
          moduleId: dependencyId,
        }),
      ),
      ...Object.keys(discovered.manifest.dependencies.capabilities.required).flatMap(
        (capabilityId): readonly ModuleBlockingDependency[] => {
          const providerId = capabilityProviders.get(capabilityId);
          // Unreachable through real discovery, which rejects a required capability nothing
          // provides. Skipping rather than inventing a state keeps this function from having an
          // opinion discovery already owns.
          return providerId === undefined
            ? []
            : [{ capabilityId, kind: "capability", moduleId: providerId }];
        },
      ),
    ]);

    for (const dependency of requiredEdges) {
      const provider = entries.get(dependency.moduleId);
      if (!provider || provider.eligible) {
        continue;
      }
      entry.eligible = false;
      entry.blocked = {
        dependency,
        reason: provider.configured.enabled
          ? "required_dependency_blocked"
          : "required_dependency_disabled",
      };
      break;
    }
  }

  const resolvedEntries = Object.freeze(
    discoveredModules.map((discovered) => {
      const entry = entries.get(discovered.manifest.id);
      if (!entry) {
        throw new Error("Internal lifecycle error: a discovered module was not indexed.");
      }
      return frozenEligibility(entry);
    }),
  );
  const eligibleIds = new Set(
    resolvedEntries.filter((entry) => entry.eligible).map((entry) => entry.moduleId),
  );

  // A module whose own configuration resolved may still have lost eligibility in the dependency
  // pass above. Dropping its snapshot here keeps one invariant true: this map contains exactly the
  // modules that are going to start.
  for (const moduleId of [...configurations.keys()]) {
    if (!eligibleIds.has(moduleId)) {
      configurations.delete(moduleId);
    }
  }

  return Object.freeze({
    configurations: configurations as ReadonlyMap<string, ModuleConfiguration>,
    eligibleModules: Object.freeze(
      discoveredModules.filter((discovered) => eligibleIds.has(discovered.manifest.id)),
    ),
    entries: resolvedEntries,
  });
}

/**
 * What one module looks like to an operator: the decision, what this process actually did, and
 * whether the two currently disagree.
 */
export interface ModuleLifecycleView {
  readonly moduleId: string;
  readonly version: string;
  readonly configured: ModuleConfiguredState;
  readonly runtime: {
    readonly state: ModuleRuntimeState;
    readonly reason?: ModuleBlockedReason;
    /** Present for a dependency reason. */
    readonly dependency?: ModuleBlockingDependency;
    /** Present for a configuration reason (ADR 0029) — the offending key, never its value. */
    readonly configurationKey?: string;
    /** Present for a storage reason (ADR 0030) — the logical bucket the module declared, never an
     * endpoint, a credential, or a physical bucket name. */
    readonly storageBucketId?: string;
  };
  /**
   * `true` when applying the *current* configuration would produce a different running set than
   * this process actually has. Computed by re-resolving eligibility against live configuration and
   * comparing with what the runtime really started — never by assuming the two agree.
   *
   * It is deliberately symmetric and transitive: disabling a module that others require marks those
   * dependents too, because they really will stop on the next restart.
   */
  readonly restartRequired: boolean;
}

export interface ModuleLifecycleSnapshot {
  /** The exact discovered inventory this process booted from. Never re-discovered afterwards: this
   * process runs the modules it found at startup, and reporting anything else would describe a
   * platform that is not running. */
  readonly discoveredModules: readonly DiscoveredModule[];
  /** The eligibility this process resolved at boot, which is what explains a module that is not
   * running right now. */
  readonly eligibility: readonly ModuleEligibility[];
  /** The module ids the runtime reports it actually started (`StartedModuleRuntime.modules`), not
   * the ids this process predicted it would start. Under the preserved all-or-nothing startup model
   * these are the same set; reading the runtime's own answer is what keeps that an observation
   * rather than an assumption. */
  readonly startedModuleIds: readonly string[];
}

/**
 * Composes the operator-facing read model from the boot snapshot plus the configuration as it
 * stands *now*.
 *
 * The two inputs are deliberately from different moments, because the honest answer is: "here is
 * what this process is doing, here is what you have since asked for, and here is whether those
 * differ." Collapsing them would either hide a pending change or claim a change already took
 * effect. Ekklesia does not hot-load or hot-unload a module (ADR 0015, unchanged), so a
 * configuration change is only ever applied by the next restart.
 */
export function resolveModuleLifecycleView(
  snapshot: ModuleLifecycleSnapshot,
  configuration: ModuleLifecycleConfiguration,
  moduleConfiguration: ModuleConfigurationInput = { settings: { records: [] } },
  storage: ModuleStorageAvailability = { providerConfigured: false },
): readonly ModuleLifecycleView[] {
  const started = new Set(snapshot.startedModuleIds);
  const bootEligibility = new Map(
    snapshot.eligibility.map((entry) => [entry.moduleId, entry] as const),
  );
  // Re-resolved against *both* live axes: enablement and module configuration. Since ADR 0029 a
  // module's own configuration can decide eligibility, so correcting a missing required value must
  // show up as a pending restart exactly like re-enabling a module does. Passing only the
  // enablement half here would have quietly reported `restartRequired: false` for a module the next
  // boot really will start.
  const pending = resolveModuleEligibility(
    snapshot.discoveredModules,
    configuration,
    moduleConfiguration,
    storage,
  );
  const wouldRun = new Set(pending.eligibleModules.map((module) => module.manifest.id));

  return Object.freeze(
    pending.entries.map((current) => {
      const boot = bootEligibility.get(current.moduleId);
      const isRunning = started.has(current.moduleId);
      const runtime = isRunning
        ? { state: "running" as const }
        : boot === undefined || !boot.configured.enabled
          ? { state: "disabled" as const }
          : boot.blocked
            ? "dependency" in boot.blocked
              ? {
                  dependency: boot.blocked.dependency,
                  reason: boot.blocked.reason,
                  state: "blocked" as const,
                }
              : "storageBucketId" in boot.blocked
                ? {
                    reason: boot.blocked.reason,
                    state: "blocked" as const,
                    storageBucketId: boot.blocked.storageBucketId,
                  }
                : {
                    configurationKey: boot.blocked.configurationKey,
                    reason: boot.blocked.reason,
                    state: "blocked" as const,
                  }
            : // Enabled and unblocked at boot, yet not started: unreachable while startup stays
              // all-or-nothing, and reported as blocked-by-nothing rather than as `running`, so a
              // future change to startup atomicity can never make this silently claim success.
              { state: "blocked" as const };
      return Object.freeze({
        configured: current.configured,
        moduleId: current.moduleId,
        restartRequired: wouldRun.has(current.moduleId) !== isRunning,
        runtime: Object.freeze(runtime),
        version: current.version,
      });
    }),
  );
}
