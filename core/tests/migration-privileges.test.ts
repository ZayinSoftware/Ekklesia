import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  applyModuleMigrations,
  type MigrationDatabase,
  type MigrationDatabaseSession,
  type MigrationPrivilegePlan,
  MigrationRunnerError,
  type MigrationTransaction,
} from "../src/migrations/runner.js";
import type { ModuleMigrationAggregate } from "../src/modules/migration-discovery.js";

/**
 * The runner's split-role mode (ADR 0084, phase P1a): it confirms its connection is the owner role
 * before anything else, reconciles grants after the last migration in the same transaction, does so
 * even when nothing is pending, and reports each failure with its own sanitized code. A failure at
 * any step commits nothing.
 */

const plan: MigrationPrivilegePlan = Object.freeze({
  databaseName: "ekklesia",
  modulePrefixes: Object.freeze(["signage_"]),
  ownerRole: "ekklesia_owner",
  runtimeRole: "ekklesia_runtime",
  sealerRole: "ekklesia_sealer",
});

function aggregate(pending: number): ModuleMigrationAggregate {
  const migrations = Array.from({ length: pending }, (_, index) => {
    const sql = `SELECT ${index};\n`;
    const tag = `${index.toString().padStart(4, "0")}_change`;
    return Object.freeze({
      approvalRequired: false,
      breakpoints: true,
      checksum: createHash("sha256").update(sql).digest("hex"),
      destructive: Object.freeze({ mode: "none" as const }),
      file: `${tag}.sql`,
      identity: `signage:${tag}`,
      index,
      moduleId: "signage",
      sql,
      tag,
      timestamp: 1_700_000_000_000 + index,
    });
  });
  return Object.freeze({
    discoveredModules: Object.freeze([]),
    migrations: Object.freeze(migrations),
    modules: Object.freeze([
      Object.freeze({ migrations: Object.freeze(migrations), moduleId: "signage" }),
    ]),
  });
}

type Failure = "role" | "reconcile";

function database(
  options: { readonly failure?: Failure; readonly withoutPrivileges?: boolean } = {},
) {
  const events: string[] = [];
  const db: MigrationDatabase = {
    async openSession(): Promise<MigrationDatabaseSession> {
      return {
        acquireMigrationLock: async () => true,
        close: async () => undefined,
        readAppliedMigrations: async () => Object.freeze([]),
        releaseMigrationLock: async () => undefined,
        async transaction<T>(operation: (transaction: MigrationTransaction) => Promise<T>) {
          events.push("begin");
          const base = {
            ensureHistoryTable: async () => {
              events.push("history:ensure");
            },
            executeMigrationSql: async () => {
              events.push("sql");
            },
            insertAppliedMigration: async () => {
              events.push("history:insert");
            },
          };
          const transaction: MigrationTransaction = options.withoutPrivileges
            ? base
            : {
                ...base,
                assertMigrationRole: async (received) => {
                  events.push(`role:${received.ownerRole}`);
                  if (options.failure === "role") {
                    throw new Error(
                      "postgresql://ekklesia_owner:secret@db/ekklesia is a superuser",
                    );
                  }
                },
                reconcilePrivileges: async (received) => {
                  events.push(
                    `reconcile:${received.runtimeRole}:${received.modulePrefixes.join(",")}`,
                  );
                  if (options.failure === "reconcile") {
                    throw new Error('permission denied for table "ekklesia_core_user"');
                  }
                },
              };
          try {
            const result = await operation(transaction);
            events.push("commit");
            return result;
          } catch (error) {
            events.push("rollback");
            throw error;
          }
        },
      };
    },
  };
  return { db, events };
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    expect(error).toBeInstanceOf(MigrationRunnerError);
    expect((error as Error).message).not.toMatch(
      /secret|postgresql:|permission denied|ekklesia_core_user/u,
    );
    return (error as MigrationRunnerError).code;
  }
  throw new Error("Expected the apply to fail.");
}

describe("split-role migration apply (ADR 0084)", () => {
  it("checks the role first, migrates, then reconciles, all in one transaction", async () => {
    const { db, events } = database();
    const result = await applyModuleMigrations({
      aggregate: aggregate(1),
      database: db,
      privileges: plan,
    });
    expect(events).toEqual([
      "begin",
      "role:ekklesia_owner",
      "history:ensure",
      "sql",
      "history:insert",
      "reconcile:ekklesia_runtime:signage_",
      "commit",
    ]);
    expect(result).toMatchObject({
      appliedCount: 1,
      noOp: false,
      privilegesReconciledFor: "ekklesia_runtime",
    });
  });

  it("reconciles even when nothing is pending, so applying again repairs drift", async () => {
    const { db, events } = database();
    const result = await applyModuleMigrations({
      aggregate: aggregate(0),
      database: db,
      privileges: plan,
    });
    expect(events).toEqual([
      "begin",
      "role:ekklesia_owner",
      "reconcile:ekklesia_runtime:signage_",
      "commit",
    ]);
    expect(result).toMatchObject({
      appliedCount: 0,
      noOp: true,
      privilegesReconciledFor: "ekklesia_runtime",
    });
  });

  it("opens no transaction and grants nothing in single-role mode", async () => {
    const { db, events } = database();
    const result = await applyModuleMigrations({ aggregate: aggregate(0), database: db });
    expect(events).toEqual([]);
    expect(result.noOp).toBe(true);
    expect(result).not.toHaveProperty("privilegesReconciledFor");
  });

  it("refuses to run any migration as the wrong role", async () => {
    const { db, events } = database({ failure: "role" });
    expect(
      await codeOf(
        applyModuleMigrations({ aggregate: aggregate(2), database: db, privileges: plan }),
      ),
    ).toBe("MIGRATION_ROLE_INVALID");
    expect(events).toEqual(["begin", "role:ekklesia_owner", "rollback"]);
  });

  it("commits no migration when the grants cannot be reconciled", async () => {
    const { db, events } = database({ failure: "reconcile" });
    expect(
      await codeOf(
        applyModuleMigrations({ aggregate: aggregate(1), database: db, privileges: plan }),
      ),
    ).toBe("MIGRATION_PRIVILEGES_FAILED");
    expect(events.at(-1)).toBe("rollback");
    expect(events).not.toContain("commit");
  });

  it("refuses split-role mode on a database that cannot reconcile at all", async () => {
    const { db } = database({ withoutPrivileges: true });
    expect(
      await codeOf(
        applyModuleMigrations({ aggregate: aggregate(1), database: db, privileges: plan }),
      ),
    ).toBe("MIGRATION_CONFIGURATION_INVALID");
  });
});
