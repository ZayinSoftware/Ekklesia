import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { NEWEST_CORE_MIGRATION_TAG } from "../src/migrations/core-source.js";
import {
  type AppliedMigrationRecord,
  applyModuleMigrations,
  type MigrationDatabase,
  type MigrationDatabaseSession,
  type MigrationPrivilegePlan,
  type MigrationProtectionCheck,
  MigrationRunnerError,
  type MigrationTransaction,
} from "../src/migrations/runner.js";
import type { DiscoveredModule } from "../src/modules/discovery.js";
import type {
  DiscoveredModuleMigration,
  ModuleMigrationAggregate,
} from "../src/modules/migration-discovery.js";

/**
 * Database trust boundaries P3, as the runner orchestrates it: the Core-object guard and the allow
 * list around each module's migrations, an object already present named as such, and the
 * protections checked before commit. The PostgreSQL side is `migration-runner-safety.integration.ts`.
 */

function migration(
  moduleId: string,
  index: number,
  tagOverride?: string,
): DiscoveredModuleMigration {
  const tag = tagOverride ?? `${index.toString().padStart(4, "0")}_change`;
  const sql = `SELECT ${index};\n`;
  return Object.freeze({
    approvalRequired: false,
    breakpoints: true,
    checksum: createHash("sha256").update(sql).digest("hex"),
    destructive: Object.freeze({ mode: "none" as const }),
    file: `${tag}.sql`,
    identity: `${moduleId}:${tag}`,
    index,
    moduleId,
    sql,
    tag,
    timestamp: 1_700_000_000_000 + index,
  });
}

function inventory(
  modules: readonly {
    readonly id: string;
    readonly migrations: readonly DiscoveredModuleMigration[];
  }[],
  options: { readonly pendingCore?: number } = {},
): ModuleMigrationAggregate {
  const frozen = modules.map((module) =>
    Object.freeze({ migrations: Object.freeze([...module.migrations]), moduleId: module.id }),
  );
  let migrations = frozen.flatMap((module) => module.migrations);
  if (options.pendingCore !== undefined) {
    // A caller that applies Core only partway, to reach an earlier release's state.
    const core = frozen.find((module) => module.moduleId === "core")?.migrations ?? [];
    const keep = new Set(core.slice(0, options.pendingCore).map((m) => m.identity));
    migrations = migrations.filter((m) => m.moduleId !== "core" || keep.has(m.identity));
  }
  return Object.freeze({
    discoveredModules: Object.freeze(
      modules
        .filter((module) => module.id !== "core")
        .map((module) => ({ manifest: { id: module.id } }) as unknown as DiscoveredModule),
    ),
    migrations: Object.freeze(migrations),
    modules: Object.freeze(frozen),
  });
}

interface SafetyScript {
  /** The digest each `readCoreObjectState` call returns, in order. */
  readonly states?: readonly string[];
  /** The findings each `findDisallowedModuleObjects` call returns, in order. */
  readonly findings?: readonly (readonly string[])[];
  readonly protectionProblems?: readonly string[];
  /** What every `findDeferrableModuleTriggers` call returns, unless `deferrableByCall` is given. */
  readonly deferrable?: readonly string[];
  /** What each `findDeferrableModuleTriggers` call returns, in order; empty once used up. */
  readonly deferrableByCall?: readonly (readonly string[])[];
  readonly throwIn?: "state" | "findings" | "protections" | "execute-lost";
}

class ScriptedDatabase implements MigrationDatabase {
  readonly events: string[] = [];
  readonly protectionInputs: MigrationProtectionCheck[] = [];
  readonly prefixInputs: (readonly string[])[] = [];
  committed = false;

  constructor(
    readonly script: SafetyScript = {},
    readonly appliedBefore: readonly DiscoveredModuleMigration[] = [],
  ) {}

  async openSession(): Promise<MigrationDatabaseSession> {
    const events = this.events;
    const script = this.script;
    const states = [...(script.states ?? [])];
    const findings = [...(script.findings ?? [])];
    const deferrableByCall = [...(script.deferrableByCall ?? [])];
    return {
      acquireMigrationLock: async () => true,
      close: async () => undefined,
      readAppliedMigrations: async (): Promise<readonly AppliedMigrationRecord[]> =>
        this.appliedBefore.map((applied, order) => ({
          appliedAt: "2026-12-01T00:00:00.000Z",
          appliedOrder: order + 1,
          checksum: applied.checksum,
          identity: applied.identity,
          index: applied.index,
          moduleId: applied.moduleId,
          tag: applied.tag,
        })),
      releaseMigrationLock: async () => undefined,
      transaction: async <T>(operation: (transaction: MigrationTransaction) => Promise<T>) => {
        const transaction: MigrationTransaction = {
          ensureHistoryTable: async () => {
            events.push("history:ensure");
          },
          executeMigrationSql: async (sql) => {
            events.push(`execute:${sql.trim()}`);
            if (script.throwIn === "execute-lost") {
              throw Object.assign(new Error("hostile driver detail: COMMIT; DROP TABLE x"), {
                code: "POSTGRES_MIGRATION_TRANSACTION_LOST",
              });
            }
          },
          insertAppliedMigration: async (insert) => {
            events.push(`history:${insert.identity}`);
          },
          assertMigrationRole: async () => {
            events.push("role");
          },
          assertModuleRoles: async () => {
            events.push("module-roles");
          },
          findModuleRoleProblems: async () => [],
          asModule: async (_plan, moduleId, run) => {
            events.push(`as:${moduleId}`);
            await run();
            events.push("as:end");
          },
          reconcilePrivileges: async () => {
            events.push("reconcile");
          },
          findDeferrableModuleTriggers: async () => {
            events.push("guard:deferrable");
            return script.deferrableByCall === undefined
              ? (script.deferrable ?? [])
              : (deferrableByCall.shift() ?? []);
          },
          readCoreObjectState: async () => {
            events.push("guard:state");
            if (script.throwIn === "state") {
              throw new Error("hostile catalog detail");
            }
            return states.shift() ?? "unchanged";
          },
          findDisallowedModuleObjects: async (prefixes) => {
            events.push("guard:allow-list");
            this.prefixInputs.push(prefixes);
            if (script.throwIn === "findings") {
              throw new Error("hostile catalog detail");
            }
            return findings.shift() ?? [];
          },
          verifyProtections: async (input) => {
            events.push("protections");
            this.protectionInputs.push(input);
            if (script.throwIn === "protections") {
              throw new Error("hostile catalog detail");
            }
            return script.protectionProblems ?? [];
          },
        };
        events.push("begin");
        try {
          const result = await operation(transaction);
          this.committed = true;
          events.push("commit");
          return result;
        } catch (error) {
          events.push("rollback");
          // The PostgreSQL implementation reports anything thrown inside as its own failure.
          throw Object.assign(new Error("The migration transaction failed."), {
            code: (error as { code?: string }).code ?? "POSTGRES_MIGRATION_TRANSACTION_FAILED",
          });
        }
      },
    };
  }
}

const privileges: MigrationPrivilegePlan = Object.freeze({
  databaseName: "ekklesia",
  modulePrefixes: Object.freeze(["calendar_", "signage_"]),
  ownerRole: "ekklesia_owner",
  runtimeRole: "ekklesia_runtime",
  sealerRole: "ekklesia_sealer",
});

async function refusal(work: Promise<unknown>): Promise<MigrationRunnerError> {
  try {
    await work;
  } catch (error) {
    expect(error).toBeInstanceOf(MigrationRunnerError);
    return error as MigrationRunnerError;
  }
  throw new Error("Expected the run to be refused.");
}

// Core ends at this release's newest migration, as `pnpm migrations:apply` always presents it.
const core = [migration("core", 0), migration("core", 1, NEWEST_CORE_MIGRATION_TAG)];
const calendar = [migration("calendar", 0)];
const signage = [migration("signage", 0), migration("signage", 1)];

describe("the Core-object guard and the allow list (P3)", () => {
  it("reads Core's state around each module's migrations, never around Core's own, with the allow list's baseline after Core's, and the deferrable-trigger check before the first module, after each, and last before commit", async () => {
    const database = new ScriptedDatabase();
    await applyModuleMigrations({
      aggregate: inventory([
        { id: "core", migrations: core },
        { id: "calendar", migrations: calendar },
        { id: "signage", migrations: signage },
      ]),
      database,
    });
    expect(database.events).toEqual([
      "begin",
      "history:ensure",
      "execute:SELECT 0;",
      "history:core:0000_change",
      "execute:SELECT 1;",
      `history:core:${NEWEST_CORE_MIGRATION_TAG}`,
      "guard:deferrable",
      "guard:allow-list",
      "guard:state",
      "execute:SELECT 0;",
      "history:calendar:0000_change",
      "guard:state",
      "guard:allow-list",
      "guard:deferrable",
      "guard:state",
      "execute:SELECT 0;",
      "history:signage:0000_change",
      "execute:SELECT 1;",
      "history:signage:0001_change",
      "guard:state",
      "guard:allow-list",
      "guard:deferrable",
      "protections",
      "guard:deferrable",
      "commit",
    ]);
    // The allow list judges function names by the inventory's module prefixes.
    expect(database.prefixInputs[0]).toEqual(["calendar_", "signage_"]);
    expect(database.committed).toBe(true);
  });

  it("names the module whose migrations left a deferrable trigger", async () => {
    const finding =
      "Deferrable constraint trigger calendar_late on calendar_events: it would run at commit, after the migration's checks.";
    // None before the modules run; one after calendar's migrations.
    const database = new ScriptedDatabase({
      deferrableByCall: [[], [finding]],
      findings: [[], []],
    });
    const error = await refusal(
      applyModuleMigrations({
        aggregate: inventory([
          { id: "core", migrations: core },
          { id: "calendar", migrations: calendar },
        ]),
        database,
      }),
    );
    expect(error.code).toBe("MIGRATION_OBJECTS_NOT_ALLOWED");
    expect(error.moduleId).toBe("calendar");
    expect(error.details).toEqual([finding]);
    expect(database.committed).toBe(false);
  });

  it("refuses a deferrable trigger already there before any module's migrations run, naming none and running none", async () => {
    const finding =
      "Deferrable constraint trigger calendar_late on calendar_events: it would run at commit, after the migration's checks.";
    const database = new ScriptedDatabase({ deferrable: [finding] }, [...core]);
    const error = await refusal(
      applyModuleMigrations({
        aggregate: inventory([
          { id: "core", migrations: core },
          { id: "calendar", migrations: calendar },
        ]),
        database,
      }),
    );
    expect(error.code).toBe("MIGRATION_OBJECTS_NOT_ALLOWED");
    expect(error.moduleId).toBeUndefined();
    expect(database.events.filter((event) => event.startsWith("execute:"))).toEqual([]);
    expect(database.committed).toBe(false);
  });

  it("runs neither the Core-object guard nor the allow list when only Core's migrations are pending, but still checks for deferrable triggers last", async () => {
    const database = new ScriptedDatabase();
    await applyModuleMigrations({
      aggregate: inventory([{ id: "core", migrations: core }]),
      database,
    });
    expect(database.events.filter((event) => event.startsWith("guard:"))).toEqual([
      "guard:deferrable",
    ]);
    expect(database.events.slice(-2)).toEqual(["guard:deferrable", "commit"]);
  });

  it.each([
    ["only Core's migrations are pending", "core-only"],
    ["nothing is pending and only the privileges are reconciled", "reconcile-only"],
  ])("refuses a deferrable trigger that isn't Core's when %s, naming no module", async (_label, kind) => {
    const finding =
      "Deferrable constraint trigger calendar_late on calendar_events: it would run at commit, after the migration's checks.";
    // The module's migrations applied earlier; Core's too, unless this run applies them.
    const database = new ScriptedDatabase(
      { deferrable: [finding] },
      kind === "reconcile-only" ? [...core, ...calendar] : [...calendar],
    );
    const error = await refusal(
      applyModuleMigrations({
        aggregate: inventory([
          { id: "core", migrations: core },
          { id: "calendar", migrations: calendar },
        ]),
        database,
        ...(kind === "reconcile-only" ? { privileges } : {}),
      }),
    );
    expect(database.events.filter((event) => event.startsWith("execute:")).length).toBe(
      kind === "core-only" ? core.length : 0,
    );
    expect(database.events.filter((event) => event.startsWith("guard:"))).toEqual([
      "guard:deferrable",
    ]);
    expect(error.code).toBe("MIGRATION_OBJECTS_NOT_ALLOWED");
    expect(error.moduleId).toBeUndefined();
    expect(error.details).toEqual([finding]);
    expect(database.committed).toBe(false);
  });

  it("refuses a module that changed Core's objects, names it, and commits nothing", async () => {
    const database = new ScriptedDatabase({ states: ["before", "before", "before", "after"] });
    const error = await refusal(
      applyModuleMigrations({
        aggregate: inventory([
          { id: "core", migrations: core },
          { id: "calendar", migrations: calendar },
          { id: "signage", migrations: signage },
        ]),
        database,
      }),
    );
    expect(error.code).toBe("MIGRATION_CORE_OBJECTS_CHANGED");
    expect(error.moduleId).toBe("signage");
    expect(error.message).toContain("Module: signage.");
    expect(database.committed).toBe(false);
    expect(database.events.at(-1)).toBe("rollback");
  });

  it("says whose migration it was in the words that the installer reads", () => {
    // update_modules_not_migrated in deploy/ekklesia-install, which tests/installer-update-modules.test.ts has read them.
    const said = (context: ConstructorParameters<typeof MigrationRunnerError>[1]) =>
      new MigrationRunnerError("MIGRATION_EXECUTION_FAILED", context).message;
    expect(said("calendar:0002_more")).toBe(
      "Migration execution failed. Migration: calendar:0002_more.",
    );
    expect(said({ moduleId: "signage" })).toBe("Migration execution failed. Module: signage.");
  });

  it("refuses an object no module may create, names the module and the objects, bounded", async () => {
    const found = [
      "Function calendar_elevate(): runs with its owner's privileges (SECURITY DEFINER).",
      "Rule calendar_records.calendar_hide: a rule can run its action as the table's owner.",
      "View calendar_view: not security_invoker.",
      "Operator public.===: not an object kind a module may create.",
    ];
    const database = new ScriptedDatabase({ findings: [[], found] });
    const error = await refusal(
      applyModuleMigrations({
        aggregate: inventory([
          { id: "core", migrations: core },
          { id: "calendar", migrations: calendar },
        ]),
        database,
      }),
    );
    expect(error.code).toBe("MIGRATION_OBJECTS_NOT_ALLOWED");
    expect(error.moduleId).toBe("calendar");
    expect(error.details).toEqual(found);
    expect(error.message).toContain(found[0]);
    expect(error.message).toContain("… and 1 more.");
    expect(error.message).not.toContain(found[3]);
    expect(database.committed).toBe(false);
  });

  it("refuses only what the run added: an object already present is Doctor's to report (ADR 0084 §4)", async () => {
    const legacy = "View legacy_view: not security_invoker.";
    const added =
      "Function public.calendar_elevate(): runs with its owner's privileges (SECURITY DEFINER).";
    const quiet = new ScriptedDatabase({ findings: [[legacy], [legacy]] });
    await applyModuleMigrations({
      aggregate: inventory([
        { id: "core", migrations: core },
        { id: "calendar", migrations: calendar },
      ]),
      database: quiet,
    });
    expect(quiet.committed).toBe(true);

    const refusedRun = new ScriptedDatabase({ findings: [[legacy], [legacy, added]] });
    const error = await refusal(
      applyModuleMigrations({
        aggregate: inventory([
          { id: "core", migrations: core },
          { id: "calendar", migrations: calendar },
        ]),
        database: refusedRun,
      }),
    );
    expect(error.code).toBe("MIGRATION_OBJECTS_NOT_ALLOWED");
    expect(error.details).toEqual([added]);
  });

  it.each([
    ["state", "readCoreObjectState"],
    ["findings", "findDisallowedModuleObjects"],
    ["protections", "verifyProtections"],
  ] as const)("stops the run, sanitized, when a check can't complete (%s)", async (throwIn, _method) => {
    const database = new ScriptedDatabase({ throwIn });
    const error = await refusal(
      applyModuleMigrations({
        aggregate: inventory([
          { id: "core", migrations: core },
          { id: "calendar", migrations: calendar },
        ]),
        database,
        privileges,
      }),
    );
    expect(error.code).toBe("MIGRATION_SAFETY_CHECK_FAILED");
    expect(`${error.message} ${error.stack}`).not.toContain("hostile");
    expect(database.committed).toBe(false);
  });
});

describe("transaction control (P3)", () => {
  it("reports a migration that left the transaction, naming it, never the driver's text", async () => {
    const database = new ScriptedDatabase({ throwIn: "execute-lost" });
    const error = await refusal(
      applyModuleMigrations({
        aggregate: inventory([
          { id: "core", migrations: core },
          { id: "calendar", migrations: calendar },
        ]),
        database,
      }),
    );
    expect(error.code).toBe("MIGRATION_TRANSACTION_LOST");
    expect(error.migrationIdentity).toBe("core:0000_change");
    expect(`${error.message} ${error.stack}`).not.toContain("DROP TABLE");
  });
});

describe("protections intact at commit (P3)", () => {
  it("checks the audit's integrity and the grants after reconciliation, and rolls back on a problem", async () => {
    const database = new ScriptedDatabase({
      protectionProblems: ["trigger-disabled ekklesia_core_security_audit.refuse_update"],
    });
    const error = await refusal(
      applyModuleMigrations({
        aggregate: inventory([
          { id: "core", migrations: core },
          { id: "calendar", migrations: calendar },
        ]),
        database,
        privileges,
      }),
    );
    expect(error.code).toBe("MIGRATION_PROTECTIONS_FAILED");
    expect(error.details).toEqual(["trigger-disabled ekklesia_core_security_audit.refuse_update"]);
    expect(database.events.slice(-3)).toEqual(["reconcile", "protections", "rollback"]);
    expect(database.protectionInputs).toEqual([
      { modulePrefixes: privileges.modulePrefixes, privileges },
    ]);
    expect(database.committed).toBe(false);
  });

  it("checks integrity, without grants, in single-role mode", async () => {
    const database = new ScriptedDatabase();
    await applyModuleMigrations({
      aggregate: inventory([{ id: "core", migrations: core }]),
      database,
    });
    expect(database.protectionInputs).toEqual([{ modulePrefixes: [] }]);
  });

  it("checks nothing before commit when the run leaves an earlier release's Core, decided by the inventory", async () => {
    const database = new ScriptedDatabase();
    await applyModuleMigrations({
      aggregate: inventory([{ id: "core", migrations: core }], { pendingCore: 1 }),
      database,
      privileges,
    });
    // The checks describe this release's Core; a test reaching an earlier release's state has none.
    expect(database.events).not.toContain("protections");
    expect(database.committed).toBe(true);
  });

  it("checks before commit when this release's newest Core migration was applied in an earlier run", async () => {
    const database = new ScriptedDatabase({}, core);
    await applyModuleMigrations({
      aggregate: inventory([
        { id: "core", migrations: core },
        { id: "calendar", migrations: calendar },
      ]),
      database,
    });
    expect(database.protectionInputs).toEqual([{ modulePrefixes: ["calendar_"] }]);
  });

  it("checks nothing before commit for a module-only inventory in single-role mode", async () => {
    const database = new ScriptedDatabase();
    await applyModuleMigrations({
      aggregate: inventory([{ id: "calendar", migrations: calendar }]),
      database,
    });
    expect(database.events).not.toContain("protections");
    expect(database.committed).toBe(true);
  });
});
