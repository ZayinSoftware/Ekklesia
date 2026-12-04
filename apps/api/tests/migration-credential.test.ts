import { describe, expect, it } from "vitest";
import { ApiEnvironmentError, readConfigFromEnvironment } from "../src/server.js";

/**
 * The API never holds the owner role's credential (ADR 0084 §6): it loads module code, and the owner
 * role can alter the schema and the audit's protections. Only the migration commands read
 * `EKKLESIA_MIGRATION_DATABASE_URL`; an API started with it refuses, naming the variable and never
 * its value.
 */

const ownerUrl = "postgresql://ekklesia_owner:owner-secret-password@127.0.0.1:5432/ekklesia";

function environment(overrides: Readonly<Record<string, string | undefined>> = {}) {
  return {
    DATABASE_URL: "postgresql://ekklesia_runtime:runtime-secret-password@127.0.0.1:5432/ekklesia",
    EKKLESIA_IDENTITY_BASE_URL: "http://127.0.0.1:3000",
    EKKLESIA_IDENTITY_SECRET: "b7QwZ2rTn4Xs9LmVpKdF6yHc3JgEuNaW",
    EKKLESIA_IDENTITY_TRUSTED_ORIGINS: "http://127.0.0.1:3000",
    NODE_ENV: "development",
    ...overrides,
  };
}

describe("the owner role's credential and the API", () => {
  it("starts with the runtime role's URL alone", () => {
    expect(readConfigFromEnvironment(environment()).input.databaseUrl).toContain(
      "ekklesia_runtime",
    );
  });

  it("refuses to start with the migration credential in its environment, without echoing it", () => {
    let caught: unknown;
    try {
      readConfigFromEnvironment(environment({ EKKLESIA_MIGRATION_DATABASE_URL: ownerUrl }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiEnvironmentError);
    const message = (caught as Error).message;
    expect(message).toContain("EKKLESIA_MIGRATION_DATABASE_URL");
    expect(message).not.toContain("owner-secret-password");
    expect(message).not.toContain("postgresql://");
    expect((caught as Error).stack).not.toContain("owner-secret-password");
  });

  it("treats a set-but-blank variable as absent", () => {
    expect(() =>
      readConfigFromEnvironment(environment({ EKKLESIA_MIGRATION_DATABASE_URL: "  " })),
    ).not.toThrow();
  });
});

describe("the sealer role's credential and the API (ADR 0084 P4)", () => {
  it("refuses to start with the audit worker's credential in its environment, without echoing it", () => {
    let caught: unknown;
    try {
      readConfigFromEnvironment(
        environment({
          EKKLESIA_SEALER_DATABASE_URL:
            "postgresql://ekklesia_sealer:sealer-secret-password@127.0.0.1:5432/ekklesia",
        }),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiEnvironmentError);
    const message = (caught as Error).message;
    expect(message).toContain("EKKLESIA_SEALER_DATABASE_URL");
    expect(message).not.toContain("sealer-secret-password");
    expect(message).not.toContain("postgresql://");
  });
});

describe("the backup role's credential and the API (ADR 0102 §6)", () => {
  it("refuses to start with the backup role's credential in its environment, without echoing it", () => {
    let caught: unknown;
    try {
      readConfigFromEnvironment(
        environment({
          EKKLESIA_BACKUP_DATABASE_URL:
            "postgresql://ekklesia_backup:backup-secret-password@127.0.0.1:5432/ekklesia",
        }),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiEnvironmentError);
    const message = (caught as Error).message;
    expect(message).toContain("EKKLESIA_BACKUP_DATABASE_URL");
    expect(message).not.toContain("backup-secret-password");
    expect(message).not.toContain("postgresql://");
  });
});
