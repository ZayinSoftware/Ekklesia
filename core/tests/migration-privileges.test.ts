import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  applyModuleMigrations,
  type MigrationDatabase,
  type MigrationDatabaseSession,
  type MigrationPrivilegePlan,
  MigrationRunnerError,
  type MigrationTransaction,
  type SchemaObject,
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

/** Signage with this many migrations, and other modules installed beside it with none. */
function aggregate(pending: number, beside: readonly string[] = []): ModuleMigrationAggregate {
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
      ...beside.map((moduleId) => Object.freeze({ migrations: Object.freeze([]), moduleId })),
    ]),
  });
}

type Failure = "module-roles" | "reach" | "reconcile" | "role";

function database(
  options: {
    /** What the migrations add to the schema, beside the one table that was there before. */
    readonly added?: readonly SchemaObject[];
    readonly failure?: Failure;
    readonly withoutPrivileges?: boolean;
  } = {},
) {
  const events: string[] = [];
  const present: SchemaObject[] = [
    { described: "already_there", kind: "relation", name: "already_there" },
  ];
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
              present.push(...(options.added ?? []));
            },
            insertAppliedMigration: async () => {
              events.push("history:insert");
            },
            ...(options.added === undefined
              ? {}
              : { readSchemaObjects: async () => Object.freeze([...present]) }),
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
                assertModuleRoles: async (received) => {
                  events.push(`module-roles:${received.databaseName}`);
                  if (options.failure === "module-roles") {
                    throw Object.assign(new Error("role ekklesia_tables_signage is not there"), {
                      code: "POSTGRES_MIGRATION_MODULE_ROLES_MISSING",
                    });
                  }
                },
                findModuleRoleProblems: async (_received, moduleId) => {
                  events.push(`reach:${moduleId}`);
                  return options.failure === "reach"
                    ? [
                        `The owner of module ${moduleId}'s tables may UPDATE on table other_records.`,
                      ]
                    : [];
                },
                asModule: async (_received, moduleId, run) => {
                  events.push(`as:${moduleId}`);
                  await run();
                  events.push("as:end");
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
  it("checks the roles first, migrates as the module, then reconciles, all in one transaction", async () => {
    const { db, events } = database();
    const result = await applyModuleMigrations({
      aggregate: aggregate(1),
      database: db,
      privileges: plan,
    });
    expect(events).toEqual([
      "begin",
      "role:ekklesia_owner",
      "module-roles:ekklesia",
      "history:ensure",
      "reach:signage",
      "as:signage",
      "sql",
      "history:insert",
      "as:end",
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
      "module-roles:ekklesia",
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

  it("runs nothing while a module's database roles are missing, and says to provision (ADR 0153 §6)", async () => {
    for (const pending of [0, 2]) {
      const { db, events } = database({ failure: "module-roles" });
      expect(
        await codeOf(
          applyModuleMigrations({ aggregate: aggregate(pending), database: db, privileges: plan }),
        ),
      ).toBe("MIGRATION_MODULE_ROLES_MISSING");
      expect(events).toEqual(["begin", "role:ekklesia_owner", "module-roles:ekklesia", "rollback"]);
    }
  });

  it("runs none of a module's SQL while its role may do more than it should, and says what (ADR 0153 §5)", async () => {
    const { db, events } = database({ failure: "reach" });
    const applying = applyModuleMigrations({
      aggregate: aggregate(2),
      database: db,
      privileges: plan,
    });
    await expect(applying).rejects.toMatchObject({
      code: "MIGRATION_MODULE_ROLES_MISSING",
      details: ["The owner of module signage's tables may UPDATE on table other_records."],
      message: expect.stringMatching(
        /Provision the database roles again .* Module: signage\. Found: The owner of module signage's tables may UPDATE/u,
      ),
      moduleId: "signage",
    });
    expect(events).toEqual([
      "begin",
      "role:ekklesia_owner",
      "module-roles:ekklesia",
      "history:ensure",
      "reach:signage",
      "rollback",
    ]);
  });

  it("runs a module's migrations as the only role there is in single-role mode", async () => {
    const { db, events } = database();
    await applyModuleMigrations({ aggregate: aggregate(1), database: db });
    expect(events).toEqual(["begin", "history:ensure", "sql", "history:insert", "commit"]);
  });

  it("runs all of one module's migrations as that module, once", async () => {
    const { db, events } = database();
    await applyModuleMigrations({ aggregate: aggregate(3), database: db, privileges: plan });
    expect(events.filter((event) => event.startsWith("as:"))).toEqual(["as:signage", "as:end"]);
    expect(events.filter((event) => event === "sql")).toHaveLength(3);
  });

  it("refuses what a module's migration adds under any name but the module's own", async () => {
    const added = async (objects: readonly SchemaObject[], privileges = true) => {
      const { db, events } = database({ added: objects });
      try {
        await applyModuleMigrations({
          aggregate: aggregate(1, ["calendar"]),
          database: db,
          ...(privileges ? { privileges: plan } : {}),
        });
        return "applied";
      } catch (error) {
        expect(events.at(-1)).toBe("rollback");
        expect(error).toMatchObject({ code: "MIGRATION_OBJECTS_NOT_ALLOWED", moduleId: "signage" });
        return (error as MigrationRunnerError).details;
      }
    };
    const table = (name: string): SchemaObject => ({ described: name, kind: "relation", name });
    expect(await added([table("signage_records")])).toBe("applied");
    // What was there before is not this module's doing.
    expect(await added([table("already_there")])).toBe("applied");
    // Another module's name, one that begins like this module's, and nobody's.
    for (const name of ["calendar_records", "signagery_records", "records"]) {
      expect(await added([table(name)])).toEqual([
        `Relation public.${name} does not carry the module's own prefix, signage_.`,
      ]);
    }
    expect(
      await added([{ described: "lower(character varying)", kind: "function", name: "lower" }]),
    ).toEqual([
      "Function public.lower(character varying) does not carry the module's own prefix, signage_.",
    ]);
    // The rule is the same where one role owns everything.
    expect(await added([table("calendar_records")], false)).toEqual([
      "Relation public.calendar_records does not carry the module's own prefix, signage_.",
    ]);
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
