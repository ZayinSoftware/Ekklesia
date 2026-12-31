import { describe, expect, it } from "vitest";
import {
  assertApplyConnection,
  databaseNameFromUrl,
  resolveMigrationConnection,
} from "../src/cli/migration-command-support.js";
import {
  ProvisioningConfigurationError,
  readProvisioningEnvironment,
} from "../src/cli/provisioning-environment.js";
import { MigrationRunnerError } from "../src/migrations/index.js";
import type { ModuleMigrationAggregate } from "../src/modules/index.js";

const runtime = "postgresql://ekklesia_runtime:runtime-password-012345@127.0.0.1:5432/ekklesia";
const owner = "postgresql://ekklesia_owner:owner-password-0123456789@127.0.0.1:5432/ekklesia";
const sealer = "postgresql://ekklesia_sealer:sealer-password-0123456789@127.0.0.1:5432/ekklesia";
const moduleSecret = "0123456789abcdef".repeat(4);

function failure(environment: Record<string, string | undefined>): string {
  try {
    readProvisioningEnvironment(environment);
  } catch (error) {
    expect(error).toBeInstanceOf(ProvisioningConfigurationError);
    const message = (error as Error).message;
    // A message names variables and roles, never a password or a whole URL.
    expect(message).not.toMatch(/password-0|postgresql:\/\//u);
    return message;
  }
  throw new Error("Expected provisioning configuration to be refused.");
}

describe("provisioning configuration (ADR 0084, P1a and P4)", () => {
  it("takes every value from the three URLs and the secret for modules' logins", () => {
    expect(
      readProvisioningEnvironment({
        DATABASE_URL: runtime,
        EKKLESIA_MIGRATION_DATABASE_URL: owner,
        EKKLESIA_MODULE_DATABASE_SECRET: moduleSecret,
        EKKLESIA_SEALER_DATABASE_URL: sealer,
      }),
    ).toEqual({
      databaseName: "ekklesia",
      moduleDatabaseSecret: moduleSecret,
      ownerPassword: "owner-password-0123456789",
      runtimePassword: "runtime-password-012345",
      sealerPassword: "sealer-password-0123456789",
    });
  });

  it("refuses a missing URL, a role other than the derived one, a shared password, or another server", () => {
    expect(failure({ DATABASE_URL: runtime })).toBe("EKKLESIA_MIGRATION_DATABASE_URL is not set.");
    expect(failure({ DATABASE_URL: owner, EKKLESIA_MIGRATION_DATABASE_URL: owner })).toBe(
      "DATABASE_URL must connect as the runtime role ekklesia_runtime.",
    );
    expect(failure({ DATABASE_URL: runtime, EKKLESIA_MIGRATION_DATABASE_URL: runtime })).toBe(
      "EKKLESIA_MIGRATION_DATABASE_URL must connect as the owner role ekklesia_owner.",
    );
    expect(
      failure({
        DATABASE_URL: runtime,
        EKKLESIA_MIGRATION_DATABASE_URL: owner.replace(
          "owner-password-0123456789",
          "runtime-password-012345",
        ),
      }),
    ).toBe("The runtime and owner roles must not share a password.");
    expect(
      failure({
        DATABASE_URL: runtime,
        EKKLESIA_MIGRATION_DATABASE_URL: owner.replace("127.0.0.1", "10.0.0.9"),
      }),
    ).toBe(
      "DATABASE_URL and EKKLESIA_MIGRATION_DATABASE_URL must name the same server and database.",
    );
    expect(
      failure({
        DATABASE_URL: runtime.replace("runtime-password-012345", "short"),
        EKKLESIA_MIGRATION_DATABASE_URL: owner,
      }),
    ).toBe("EKKLESIA_SEALER_DATABASE_URL is not set.");
  });

  it("refuses a missing, wrongly named, shared, or foreign sealer URL (P4)", () => {
    const both = { DATABASE_URL: runtime, EKKLESIA_MIGRATION_DATABASE_URL: owner };
    expect(failure(both)).toBe("EKKLESIA_SEALER_DATABASE_URL is not set.");
    expect(failure({ ...both, EKKLESIA_SEALER_DATABASE_URL: runtime })).toBe(
      "EKKLESIA_SEALER_DATABASE_URL must connect as the sealer role ekklesia_sealer.",
    );
    expect(
      failure({
        ...both,
        EKKLESIA_SEALER_DATABASE_URL: sealer.replace(
          "sealer-password-0123456789",
          "owner-password-0123456789",
        ),
      }),
    ).toBe("The sealer role must not share a password with the runtime or the owner role.");
    expect(
      failure({ ...both, EKKLESIA_SEALER_DATABASE_URL: sealer.replace("127.0.0.1", "10.0.0.9") }),
    ).toBe("DATABASE_URL and EKKLESIA_SEALER_DATABASE_URL must name the same server and database.");
    expect(
      failure({
        DATABASE_URL: runtime.replace("runtime-password-012345", "short"),
        EKKLESIA_MIGRATION_DATABASE_URL: owner,
        EKKLESIA_SEALER_DATABASE_URL: sealer,
      }),
    ).toBe("The password in DATABASE_URL must be 16 to 1024 printable ASCII characters.");
  });

  it("refuses a missing or malformed secret for modules' logins, without repeating it (ADR 0153)", () => {
    const three = {
      DATABASE_URL: runtime,
      EKKLESIA_MIGRATION_DATABASE_URL: owner,
      EKKLESIA_SEALER_DATABASE_URL: sealer,
    };
    for (const missing of [undefined, "", "  "]) {
      expect(failure({ ...three, EKKLESIA_MODULE_DATABASE_SECRET: missing })).toBe(
        "EKKLESIA_MODULE_DATABASE_SECRET is not set.",
      );
    }
    for (const malformed of [
      moduleSecret.toUpperCase(),
      moduleSecret.slice(1),
      `${moduleSecret}0`,
      ` ${moduleSecret}`,
      "a password somebody chose",
    ]) {
      expect(failure({ ...three, EKKLESIA_MODULE_DATABASE_SECRET: malformed })).toBe(
        "EKKLESIA_MODULE_DATABASE_SECRET must be 64 lowercase hexadecimal digits.",
      );
    }
  });
});

describe("the backup role's credential (ADR 0102 §6, slice S1a)", () => {
  const three = {
    DATABASE_URL: runtime,
    EKKLESIA_MIGRATION_DATABASE_URL: owner,
    EKKLESIA_MODULE_DATABASE_SECRET: moduleSecret,
    EKKLESIA_SEALER_DATABASE_URL: sealer,
  };
  const backup = "postgresql://ekklesia_backup:backup-password-0123456789@127.0.0.1:5432/ekklesia";

  it("is optional: without it, provisioning has no backup password, and creates no backup role", () => {
    expect(readProvisioningEnvironment(three)).not.toHaveProperty("backupPassword");
    expect(
      readProvisioningEnvironment({ ...three, EKKLESIA_BACKUP_DATABASE_URL: "  " }),
    ).not.toHaveProperty("backupPassword");
  });

  it("takes the backup password from its URL", () => {
    expect(
      readProvisioningEnvironment({ ...three, EKKLESIA_BACKUP_DATABASE_URL: backup }),
    ).toMatchObject({ backupPassword: "backup-password-0123456789" });
  });

  it("refuses a wrongly named, shared, foreign, or weak backup URL", () => {
    expect(failure({ ...three, EKKLESIA_BACKUP_DATABASE_URL: runtime })).toBe(
      "EKKLESIA_BACKUP_DATABASE_URL must connect as the backup role ekklesia_backup.",
    );
    for (const shared of [
      "runtime-password-012345",
      "owner-password-0123456789",
      "sealer-password-0123456789",
    ]) {
      expect(
        failure({
          ...three,
          EKKLESIA_BACKUP_DATABASE_URL: backup.replace("backup-password-0123456789", shared),
        }),
      ).toBe("The backup role must not share a password with any other role.");
    }
    expect(
      failure({ ...three, EKKLESIA_BACKUP_DATABASE_URL: backup.replace("127.0.0.1", "10.0.0.9") }),
    ).toBe("DATABASE_URL and EKKLESIA_BACKUP_DATABASE_URL must name the same server and database.");
    expect(
      failure({
        ...three,
        EKKLESIA_BACKUP_DATABASE_URL: backup.replace("backup-password-0123456789", "short"),
      }),
    ).toBe(
      "The password in EKKLESIA_BACKUP_DATABASE_URL must be 16 to 1024 printable ASCII characters.",
    );
  });
});

describe("which connection the migration commands use", () => {
  const aggregate = Object.freeze({
    discoveredModules: Object.freeze([{ manifest: { id: "signage" } }]),
    migrations: Object.freeze([]),
    modules: Object.freeze([]),
  }) as unknown as ModuleMigrationAggregate;

  it("uses the owner's URL, and plans grants for the derived runtime role, in split-role mode", () => {
    expect(
      resolveMigrationConnection(aggregate, {
        DATABASE_URL: runtime,
        EKKLESIA_MIGRATION_DATABASE_URL: owner,
      }),
    ).toEqual({
      databaseUrl: owner,
      privileges: {
        databaseName: "ekklesia",
        modulePrefixes: ["signage_"],
        ownerRole: "ekklesia_owner",
        runtimeRole: "ekklesia_runtime",
        sealerRole: "ekklesia_sealer",
      },
    });
  });

  it("uses DATABASE_URL and grants nothing in single-role mode, never as a fallback", () => {
    expect(resolveMigrationConnection(aggregate, { DATABASE_URL: runtime })).toEqual({
      databaseUrl: runtime,
    });
    expect(() =>
      resolveMigrationConnection(aggregate, {
        DATABASE_URL: runtime,
        EKKLESIA_MIGRATION_DATABASE_URL: "not a url",
      }),
    ).toThrow(MigrationRunnerError);
  });

  it("decodes a database name from its URL", () => {
    expect(databaseNameFromUrl("postgresql://u:p@h:5432/church%20db")).toBe("church db");
  });
});

describe("migrations:apply never runs as the runtime role (ADR 0084, P1b)", () => {
  const aggregate = Object.freeze({
    discoveredModules: Object.freeze([]),
    migrations: Object.freeze([]),
    modules: Object.freeze([]),
  }) as unknown as ModuleMigrationAggregate;

  it("refuses single-role mode when DATABASE_URL is the derived runtime role", () => {
    const connection = resolveMigrationConnection(aggregate, { DATABASE_URL: runtime });
    expect(() => assertApplyConnection(connection)).toThrow(
      expect.objectContaining({ code: "MIGRATION_ROLE_INVALID" }),
    );
  });

  it("allows the owner's connection, and a legacy single-role superuser", () => {
    expect(() =>
      assertApplyConnection(
        resolveMigrationConnection(aggregate, {
          DATABASE_URL: runtime,
          EKKLESIA_MIGRATION_DATABASE_URL: owner,
        }),
      ),
    ).not.toThrow();
    expect(() =>
      assertApplyConnection(
        resolveMigrationConnection(aggregate, {
          DATABASE_URL: "postgresql://ekklesia:superuser-password@postgres:5432/ekklesia",
        }),
      ),
    ).not.toThrow();
  });
});
