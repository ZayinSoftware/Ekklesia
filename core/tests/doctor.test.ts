import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type ModuleManifest, parseModuleManifest, parsePermissionId } from "@ekklesia/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SecurityAuditDiagnosis } from "../src/audit/diagnosis.js";
import { createPermissionRegistry, PermissionRegistryError } from "../src/authorization/index.js";
import {
  type DoctorCheck,
  type DoctorDependencies,
  type DoctorOptions,
  deriveDoctorResult,
  diagnoseEkklesia,
  doctorExitCode,
  type InstallationReportReading,
  type StorageEncryptionLocation,
  storageEncryptionSummary,
} from "../src/diagnostics/index.js";
import { type EncryptionDiagnosis, NO_ENCRYPTION_SETUP } from "../src/encryption/index.js";
import type { EventLogDiagnosis } from "../src/events/log.js";
import {
  type MigrationDatabase,
  type MigrationDatabaseSession,
  type MigrationPlanResult,
  MigrationRunnerError,
  planModuleMigrations,
} from "../src/migrations/index.js";
import type {
  DiscoveredModule,
  DiscoveredModuleMigration,
  ModuleMigrationAggregate,
  ModuleSchemaAggregate,
} from "../src/modules/index.js";
import { composeObservedPermissions, ModuleDiscoveryError } from "../src/modules/index.js";
import {
  composePlatformPermissionRegistry,
  ModulePermissionCompositionError,
} from "../src/modules/permissions.js";
import { PASSWORD_LIST_PIN } from "../src/password-list/index.js";
import { HEALTHY_SECURITY_AUDIT_DIAGNOSIS } from "./fixtures/security-audit-results.js";
import { healthyDatabaseRoleDiagnosis } from "./support/database-role-diagnosis-fixture.js";

const checksumA = "a".repeat(64);
const checksumB = "b".repeat(64);
const checksumC = "c".repeat(64);

function discoveredModule(
  id: string,
  version = "0.1.0",
  database?: { readonly abi: 1 },
): DiscoveredModule {
  return {
    contributions: [],
    directory: `/unpublished/${id}`,
    entrypoints: { server: `/unpublished/${id}/server.js` },
    manifest: {
      capabilities: [],
      compatibility: { moduleSdk: "^0.1.0", platform: "^0.1.0" },
      configuration: [],
      ...(database ? { database } : {}),
      dependencies: {
        capabilities: { optional: {}, required: {} },
        modules: { optional: {}, required: {} },
      },
      entrypoints: { server: "./dist/server.js" },
      id,
      manifestVersion: 8,
      name: `${id} module`,
      permissions: [],
      storage: { buckets: [] },
      version,
    } as unknown as ModuleManifest,
    manifestPath: `/unpublished/${id}/ekklesia.module.json`,
    packageName: `@test/${id}`,
  };
}

function migration(
  moduleId: string,
  tag: string,
  checksum: string,
  approvalRequired = false,
): DiscoveredModuleMigration {
  const index = Number(tag.slice(0, tag.indexOf("_")));
  return Object.freeze({
    approvalRequired,
    breakpoints: true,
    checksum,
    destructive: Object.freeze(
      approvalRequired
        ? { mode: "approval-required" as const, reason: "Operator review is required." }
        : { mode: "none" as const },
    ),
    file: `${tag}.sql`,
    identity: `${moduleId}:${tag}`,
    index,
    moduleId,
    sql: "SELECT 1;",
    tag,
    timestamp: index + 1,
  });
}

function migrationAggregate(
  migrations: readonly DiscoveredModuleMigration[] = [],
  modules: readonly DiscoveredModule[] = [],
): ModuleMigrationAggregate {
  const moduleIds = [...new Set(migrations.map((entry) => entry.moduleId))];
  return Object.freeze({
    discoveredModules: Object.freeze([...modules]),
    migrations: Object.freeze([...migrations]),
    modules: Object.freeze(
      moduleIds.map((moduleId) =>
        Object.freeze({
          migrations: Object.freeze(migrations.filter((entry) => entry.moduleId === moduleId)),
          moduleId,
        }),
      ),
    ),
  });
}

function schemaAggregate(modules: readonly DiscoveredModule[] = []): ModuleSchemaAggregate {
  return Object.freeze({
    discoveredModules: Object.freeze([...modules]),
    drizzleSchema: Object.freeze({}),
    modules: Object.freeze([]),
    tables: Object.freeze([]),
  });
}

function emptyDatabase(): MigrationDatabase {
  return Object.freeze({
    openSession: vi.fn().mockRejectedValue(new Error("unused database")),
  });
}

function plan(
  entries: MigrationPlanResult["entries"] = [],
  retained: MigrationPlanResult["retained"] = [],
): MigrationPlanResult {
  const appliedCount = entries.filter((entry) => entry.status === "applied").length;
  const approvalRequiredCount = entries.filter(
    (entry) => entry.status === "approval-blocked",
  ).length;
  return Object.freeze({
    appliedCount,
    approvalRequiredCount,
    entries: Object.freeze([...entries]),
    pendingCount: entries.length - appliedCount,
    retained: Object.freeze([...retained]),
  });
}

/** A clean, fully sealed security audit, as the real reader reports one (ADR 0080 slice 1). */
const healthyEventLog: EventLogDiagnosis = Object.freeze({
  installed: true,
  events: 3,
  streams: 2,
  consumers: 0,
  deferredStreams: 0,
  deliveryStatePresent: true,
  restoreDetected: false,
  rebaselines: 0,
  protectionProblems: Object.freeze([]),
  delivery: Object.freeze({
    installed: true,
    deliveryStatePresent: true,
    restoreDetected: false,
    rebaselines: 0,
    oldestTransactionSeconds: null,
    consumers: Object.freeze([]),
  }),
});

const NOTHING_ENCRYPTED: EncryptionDiagnosis = Object.freeze({
  damagedDomains: Object.freeze([]),
  dataKeys: 0,
  domainKeys: 0,
  root: Object.freeze({ state: "none" as const }),
  setup: NO_ENCRYPTION_SETUP,
});

const healthySecurityAudit: SecurityAuditDiagnosis = HEALTHY_SECURITY_AUDIT_DIAGNOSIS;

function dependencies(overrides: Partial<DoctorDependencies> = {}): DoctorDependencies {
  return {
    composePermissions: vi.fn((modules: readonly DiscoveredModule[]) =>
      createPermissionRegistry(
        modules.flatMap((discovered) => [...discovered.manifest.permissions]),
      ),
    ),
    checkModuleSignIns: vi.fn(async () => Object.freeze([])),
    createMigrationDatabase: vi.fn(() => emptyDatabase()),
    discoverMigrations: vi.fn(async () => migrationAggregate()),
    discoverModules: vi.fn(async () => Object.freeze([])),
    discoverSchemas: vi.fn(async () => schemaAggregate()),
    planMigrations: vi.fn(async () => plan()),
    probeMail: vi.fn(async () => undefined),
    probeStorage: vi.fn(async () => undefined),
    readModuleConfiguration: vi.fn(async () => Object.freeze({ records: Object.freeze([]) })),
    readDatabaseRoles: vi.fn(async () => healthyDatabaseRoleDiagnosis()),
    readModuleInventory: vi.fn(async () => undefined),
    readModuleLifecycle: vi.fn(async () => Object.freeze({ modules: Object.freeze([]) })),
    readSecurityAudit: vi.fn(async () => healthySecurityAudit),
    readEventLog: vi.fn(async () => healthyEventLog),
    // No root key and no activation, as on every production installation (plan task 50).
    readEncryption: vi.fn(async () => NOTHING_ENCRYPTED),
    // Nothing waits for review (task 19d), as on a fresh installation.
    readPermissionReview: vi.fn(async () => Object.freeze([])),
    readAccountIdentifiers: vi.fn(async () =>
      Object.freeze({
        accounts: 2,
        encoding: "UTF8",
        capture: Object.freeze({ state: "not-applicable" as const }),
        confusable: Object.freeze({ accounts: 0, counted: true as const, groups: 0 }),
        olderModulesMishandle: 0,
        outsideContract: 0,
        outsideCreationRule: 0,
        scan: "complete" as const,
      }),
    ),
    runtimeSatisfies: vi.fn(() => true),
    ...overrides,
  };
}

function options(databaseUrl?: string): DoctorOptions {
  return {
    ...(databaseUrl === undefined ? {} : { databaseUrl }),
    coreMigrationsDirectory: "/not-rendered/core/drizzle",
    moduleDiscovery: {
      moduleSdkVersion: "0.1.0",
      modulesDirectory: "/not-rendered/modules",
      platformVersion: "0.1.0",
    },
    runtimeRange: ">=24.11.0 <25",
    runtimeVersion: "24.15.0",
  };
}

function check(
  report: Awaited<ReturnType<typeof diagnoseEkklesia>>,
  id: DoctorCheck["id"],
): DoctorCheck {
  const found = report.checks.find((candidate) => candidate.id === id);
  if (!found) {
    throw new Error(`Missing test check ${id}.`);
  }
  return found;
}

function planEntry(
  identity: string,
  checksum: string,
  status: "applied" | "approval-blocked" | "pending",
): MigrationPlanResult["entries"][number] {
  const [moduleId = "", tag = ""] = identity.split(":");
  return Object.freeze({
    approvalRequired: status === "approval-blocked",
    checksum,
    identity,
    index: Number(tag.slice(0, tag.indexOf("_"))),
    moduleId,
    status,
    tag,
  });
}

describe("Ekklesia Doctor outbound email reporting", () => {
  const mailConfiguration = {
    fromAddress: "noreply@example.org",
    fromName: "Ekklesia",
    host: "smtp.example.org",
    password: "sup3r-secret-relay-password",
    security: "starttls",
    username: "relay@example.org",
  };

  it("reports an installation with no SMTP host as complete rather than degraded", async () => {
    const services = dependencies();

    const report = await diagnoseEkklesia(options(), services);
    const mailCheck = check(report, "outbound-email.configuration");

    expect(mailCheck.status).toBe("skipped");
    expect(mailCheck.summary).toBe("Outbound email not configured");
    // Nothing sends email yet, so an absent provider must not make a deployment read as broken.
    expect(report.result).not.toBe("not-ready");
    expect(services.probeMail).not.toHaveBeenCalled();
  });

  it("reports a reachable provider without ever naming a credential", async () => {
    const services = dependencies();

    const report = await diagnoseEkklesia({ ...options(), mailConfiguration }, services);
    const mailCheck = check(report, "outbound-email.configuration");

    expect(mailCheck.status).toBe("pass");
    const rendered = mailCheck.details.join(" ");
    expect(rendered).toContain("smtp.example.org:587");
    expect(rendered).toContain("starttls");
    expect(rendered).toContain("authenticated");
    expect(rendered).not.toContain("sup3r-secret-relay-password");
    expect(rendered).not.toContain("relay@example.org");
    // Honest about what a connection proves: it did not send anything, and deliverability is not
    // something this check can establish.
    expect(rendered).toMatch(/did not|without sending/iu);
  });

  it("warns rather than failing when a configured relay does not answer", async () => {
    const services = dependencies({
      probeMail: vi.fn(async () => {
        throw new Error("connection refused to smtp.example.org with sup3r-secret-relay-password");
      }),
    });

    const report = await diagnoseEkklesia({ ...options(), mailConfiguration }, services);
    const mailCheck = check(report, "outbound-email.configuration");

    // A warning, never a failure: the configuration is valid and nothing depends on mail yet.
    expect(mailCheck.status).toBe("warning");
    expect(report.result).not.toBe("not-ready");
    // The thrown value carried a credential; none of it reaches the report.
    expect(mailCheck.details.join(" ")).not.toContain("sup3r-secret-relay-password");
  });

  it("fails a malformed configuration with a sanitized code and probes nothing", async () => {
    const services = dependencies();

    const report = await diagnoseEkklesia(
      { ...options(), mailConfiguration: { ...mailConfiguration, port: "not-a-port" } },
      services,
    );
    const mailCheck = check(report, "outbound-email.configuration");

    expect(mailCheck.status).toBe("failure");
    const rendered = mailCheck.details.join(" ");
    expect(rendered).toContain("MAIL_PORT_INVALID");
    expect(rendered).not.toContain("sup3r-secret-relay-password");
    // A configuration this broken is never connected to.
    expect(services.probeMail).not.toHaveBeenCalled();
  });

  it("refuses plaintext SMTP when the deployment validates as production", async () => {
    const services = dependencies();

    const report = await diagnoseEkklesia(
      {
        ...options(),
        databaseEnvironment: "production",
        mailConfiguration: { ...mailConfiguration, security: "plaintext" },
      },
      services,
    );

    expect(check(report, "outbound-email.configuration").details.join(" ")).toContain(
      "MAIL_SECURITY_INSECURE_IN_PRODUCTION",
    );
  });
});

describe("Ekklesia Doctor diagnostics", () => {
  it("publishes a healthy deterministic static report without database configuration", async () => {
    const people = discoveredModule("people");
    const calendar = discoveredModule("calendar", "0.2.0", { abi: 1 });
    const inventory = migrationAggregate(
      [migration("people", "0000_initial", checksumA)],
      [people, calendar],
    );
    const services = dependencies({
      discoverMigrations: vi.fn(async () => inventory),
      discoverModules: vi.fn(async () => Object.freeze([people, calendar])),
      discoverSchemas: vi.fn(async () => schemaAggregate([people, calendar])),
    });

    const report = await diagnoseEkklesia(options(), services);

    expect(report.checks.map((entry) => entry.id)).toEqual([
      "platform.build",
      "platform.runtime",
      "platform.update",
      "modules.discovery",
      "modules.dependencies",
      "modules.compatibility",
      "modules.permissions",
      "modules.lifecycle",
      "modules.configuration",
      "schemas.discovery",
      "migrations.discovery",
      "database.transport",
      "postgresql.connection",
      "postgresql.plan",
      "postgresql.encoding",
      "database.roles",
      "database.modules",
      "database.privileges",
      "database.owner-rights",
      "identity.configuration",
      "identity.client-address",
      "identity.password-list",
      "identity.breach-check",
      "accounts.identifiers",
      "object-storage.integration",
      "object-storage.bindings",
      "outbound-email.configuration",
      "security.encryption",
      "encryption.provider",
      "encryption.keys",
      "encryption.kit",
      "storage.encryption",
      "backup.storage",
      "backup.recent",
      "network.remote-proxy",
      "network.managed-proxy",
      "certificates.internal",
      "certificates.public",
      "audit.store",
      "audit.capture",
      "audit.sealing",
      "audit.integrity",
      "audit.checkpoints",
      "audit.anchors",
      "audit.privileges",
      "audit.worker",
      "audit.inventory",
      "events.log",
      "events.delivery",
      "permissions.review",
    ]);
    expect(check(report, "modules.discovery").details).toEqual(["people 0.1.0", "calendar 0.2.0"]);
    expect(check(report, "modules.dependencies").details).toEqual(["Order: people → calendar"]);
    expect(check(report, "schemas.discovery")).toMatchObject({ status: "pass" });
    expect(check(report, "modules.permissions")).toMatchObject({
      details: ["0 permissions registered", "Core: 11 classified permissions (11 internal)"],
      status: "pass",
    });
    expect(check(report, "migrations.discovery").details).toEqual([
      "1 migration · checksums valid",
      "people:0000_initial · aaaaaaaaaaaa",
    ]);
    expect(JSON.stringify(report)).not.toContain(checksumA);
    expect(report.result).toBe("ready-with-warnings");
    expect(doctorExitCode(report)).toBe(0);
    expect(services.createMigrationDatabase).not.toHaveBeenCalled();
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.checks)).toBe(true);
    expect(report.checks.every(Object.isFrozen)).toBe(true);
    expect(report.checks.every((entry) => Object.isFrozen(entry.details))).toBe(true);
  });

  it("derives aggregate results and exit codes with failure precedence", () => {
    const pass = { details: [], id: "platform.runtime", status: "pass", summary: "pass" } as const;
    const warning = { ...pass, status: "warning" } as const;
    const skipped = { ...pass, status: "skipped" } as const;
    const failure = { ...pass, status: "failure" } as const;

    expect(deriveDoctorResult([pass])).toBe("ready");
    expect(deriveDoctorResult([pass, warning])).toBe("ready-with-warnings");
    expect(deriveDoctorResult([pass, skipped])).toBe("ready-with-warnings");
    expect(deriveDoctorResult([warning, failure])).toBe("not-ready");
    expect(doctorExitCode({ checks: [pass], result: "ready" })).toBe(0);
    expect(doctorExitCode({ checks: [warning], result: "ready-with-warnings" })).toBe(0);
    expect(doctorExitCode({ checks: [failure], result: "not-ready" })).toBe(1);
  });

  it("uses the configured production planner seam with finite timeouts", async () => {
    const createMigrationDatabase = vi.fn(() => emptyDatabase());
    const planMigrations = vi.fn(async () => plan());
    const report = await diagnoseEkklesia(
      options("postgresql://not-rendered.invalid/ekklesia"),
      dependencies({ createMigrationDatabase, planMigrations }),
    );

    // Doctor's own read-only connection carries the same validated transport policy every other
    // executable uses — it defaults to certificate-verified TLS, exactly like production.
    expect(createMigrationDatabase).toHaveBeenCalledWith(
      "postgresql://not-rendered.invalid/ekklesia",
      {
        connectionTimeoutMs: 10_000,
        operationTimeoutMs: 10_000,
        transport: { mode: "verify-full" },
      },
    );
    expect(planMigrations).toHaveBeenCalledOnce();
    expect(check(report, "postgresql.connection")).toMatchObject({
      status: "pass",
      summary: "Connection established",
    });
    expect(check(report, "postgresql.plan")).toMatchObject({
      details: ["0 applied · 0 pending · 0 approval-blocked"],
      status: "pass",
    });
  });

  it("fails a database that isn't UTF-8, and skips the Account identifier count rather than trust it (ADR 0100, step 273a)", async () => {
    const readAccountIdentifiers = vi.fn(async () =>
      Object.freeze({ encoding: "SQL_ASCII", scan: "not-utf8" as const }),
    );
    const report = await diagnoseEkklesia(
      options("postgresql://not-rendered.invalid/ekklesia"),
      dependencies({ readAccountIdentifiers }),
    );

    expect(readAccountIdentifiers).toHaveBeenCalledOnce();
    expect(check(report, "postgresql.encoding")).toMatchObject({
      status: "failure",
      summary: "Database encoding is not UTF-8",
    });
    expect(check(report, "postgresql.encoding")?.details.join(" ")).toMatch(/never converts/u);
    expect(check(report, "accounts.identifiers")).toMatchObject({
      status: "skipped",
      summary: "Account identifiers skipped",
    });
    expect(check(report, "accounts.identifiers")?.details.join(" ")).toMatch(
      /can't be established reliably/u,
    );
    expect(report.result).toBe("not-ready");
  });

  it("uses the read-only planner for a fresh database and closes without mutation", async () => {
    const pending = migration("people", "0000_initial", checksumA);
    const aggregate = migrationAggregate([pending], [discoveredModule("people")]);
    const session: MigrationDatabaseSession = {
      acquireMigrationLock: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
      readAppliedMigrations: vi.fn().mockResolvedValue(Object.freeze([])),
      releaseMigrationLock: vi.fn(),
      transaction: vi.fn(),
    };
    const database: MigrationDatabase = Object.freeze({
      openSession: vi.fn().mockResolvedValue(session),
    });
    const report = await diagnoseEkklesia(
      options("postgresql://not-rendered.invalid/ekklesia"),
      dependencies({
        createMigrationDatabase: vi.fn(() => database),
        discoverMigrations: vi.fn(async () => aggregate),
        planMigrations: planModuleMigrations,
      }),
    );

    expect(session.readAppliedMigrations).toHaveBeenCalledOnce();
    expect(session.close).toHaveBeenCalledOnce();
    expect(session.acquireMigrationLock).not.toHaveBeenCalled();
    expect(session.releaseMigrationLock).not.toHaveBeenCalled();
    expect(session.transaction).not.toHaveBeenCalled();
    expect(check(report, "postgresql.plan")).toMatchObject({
      status: "warning",
      summary: "1 migration requires attention",
    });
  });

  it("reports applied, pending, and approval-blocked entries in plan order", async () => {
    const entries = Object.freeze([
      planEntry("people:0000_initial", checksumA, "applied"),
      planEntry("people:0001_add_email", checksumB, "pending"),
      planEntry("people:0002_remove_old", checksumC, "approval-blocked"),
    ]);
    const report = await diagnoseEkklesia(
      options("postgresql://not-rendered.invalid/ekklesia"),
      dependencies({ planMigrations: vi.fn(async () => plan(entries)) }),
    );

    expect(check(report, "postgresql.plan")).toEqual({
      details: [
        "1 applied · 1 pending · 1 approval-blocked",
        "applied · people:0000_initial · aaaaaaaaaaaa",
        "pending · people:0001_add_email · bbbbbbbbbbbb",
        "approval-blocked · people:0002_remove_old · cccccccccccc",
      ],
      id: "postgresql.plan",
      status: "warning",
      summary: "2 migrations require attention",
    });
  });

  it("tells the protection checks how many of this release's Core migrations are pending (#44)", async () => {
    // The state between pulling a new image and applying its migrations: one Core migration that
    // replaces protections, and a module's own, which never counts.
    const entries = Object.freeze([
      planEntry("core:0023_grant_capture", checksumA, "applied"),
      planEntry("core:0024_account_identifier_alignment", checksumB, "pending"),
      planEntry("people:0001_add_email", checksumC, "pending"),
    ]);
    const problems = Object.freeze([
      Object.freeze({
        kind: "trigger-missing",
        trigger: "ekklesia_core_user_identifier_creation_rule",
      }),
    ]);
    const changedLog = Object.freeze({ ...healthyEventLog, protectionProblems: problems });
    const changedAudit = Object.freeze({
      ...healthySecurityAudit,
      integrity: Object.freeze({ ...healthySecurityAudit.integrity, ok: false, problems }),
    }) as SecurityAuditDiagnosis;
    const diagnose = (planned: MigrationPlanResult["entries"]) =>
      diagnoseEkklesia(
        options("postgresql://not-rendered.invalid/ekklesia"),
        dependencies({
          planMigrations: vi.fn(async () => plan(planned)),
          readEventLog: vi.fn(async () => changedLog),
          readSecurityAudit: vi.fn(async () => changedAudit),
        }),
      );

    const behind = await diagnose(entries);
    expect(check(behind, "events.log")).toMatchObject({
      status: "failure",
      summary: "Event log protections differ from this release: migrations pending",
    });
    expect(check(behind, "audit.capture")).toMatchObject({
      status: "failure",
      summary: "Audit protections differ from this release: migrations pending",
    });
    for (const id of ["events.log", "audit.capture"] as const) {
      expect(check(behind, id).details).toContain(
        "This database is behind this release: 1 Core migration is not applied yet (postgresql.plan). A release's migrations replace and add protections like these, so until they are applied this release cannot tell an upgrade from a change.",
      );
    }
    // Still not ready: the release cannot vouch for these protections until Doctor runs again.
    expect(behind.result).toBe("not-ready");

    // Only a module's migration pending: the database is not behind Core, so a difference is a change.
    const current = await diagnose(
      entries.filter((entry) => entry.moduleId !== "core" || entry.status === "applied"),
    );
    expect(check(current, "events.log").summary).toBe("Event log protections changed");
    expect(check(current, "audit.capture").summary).toBe("Audit protections changed");
  });

  it("fails a configured connection without attempting a plan result", async () => {
    const report = await diagnoseEkklesia(
      options("postgresql://not-rendered.invalid/ekklesia"),
      dependencies({
        planMigrations: vi
          .fn()
          .mockRejectedValue(new MigrationRunnerError("MIGRATION_CONNECTION_FAILED")),
      }),
    );

    expect(check(report, "postgresql.connection").status).toBe("failure");
    expect(check(report, "postgresql.plan").status).toBe("skipped");
    expect(report.result).toBe("not-ready");
    expect(doctorExitCode(report)).toBe(1);
  });

  it("reports invalid history as a planning failure after connectivity succeeds", async () => {
    const report = await diagnoseEkklesia(
      options("postgresql://not-rendered.invalid/ekklesia"),
      dependencies({
        planMigrations: vi
          .fn()
          .mockRejectedValue(
            new MigrationRunnerError("MIGRATION_HISTORY_INVALID", "never-render-this"),
          ),
      }),
    );

    expect(check(report, "postgresql.connection").status).toBe("pass");
    expect(check(report, "postgresql.plan")).toMatchObject({
      details: ["Applied migration history is invalid."],
      status: "failure",
    });
    expect(JSON.stringify(report)).not.toContain("never-render-this");
  });

  it("skips every dependent check after atomic module discovery fails", async () => {
    const hostile =
      "postgresql://admin:password@host.invalid/db SELECT secret FROM x /home/operator/.env";
    const discoverSchemas = vi.fn();
    const discoverMigrations = vi.fn();
    const createMigrationDatabase = vi.fn();
    const report = await diagnoseEkklesia(
      options("postgresql://not-rendered.invalid/ekklesia"),
      dependencies({
        createMigrationDatabase,
        discoverMigrations,
        discoverModules: vi.fn().mockRejectedValue(new Error(hostile)),
        discoverSchemas,
      }),
    );

    expect(check(report, "modules.discovery").status).toBe("failure");
    for (const id of [
      "modules.dependencies",
      "modules.compatibility",
      "modules.permissions",
      "schemas.discovery",
      "migrations.discovery",
      "postgresql.connection",
      "postgresql.plan",
    ] as const) {
      expect(check(report, id).status).toBe("skipped");
    }
    expect(check(report, "platform.runtime").status).toBe("pass");
    expect(check(report, "object-storage.integration").status).toBe("skipped");
    expect(discoverSchemas).not.toHaveBeenCalled();
    expect(discoverMigrations).not.toHaveBeenCalled();
    expect(createMigrationDatabase).not.toHaveBeenCalled();
    expect(JSON.stringify(report)).not.toContain(hostile);
    // The hostile message's credential fragment. The report may say "password" itself (the
    // common-password list's check, ADR 0101 §4), but never this.
    expect(JSON.stringify(report)).not.toContain(":password@");
  });

  it("passes permission composition with a safe declaration count when modules are installed", async () => {
    const calendar = discoveredModule("calendar");
    const report = await diagnoseEkklesia(
      options(),
      dependencies({
        composePermissions: vi.fn(() =>
          createPermissionRegistry([
            {
              baseline: "restricted",
              description: "Read calendar events.",
              id: parsePermissionId("calendar.events.read"),
            },
          ]),
        ),
        discoverModules: vi.fn(async () => Object.freeze([calendar])),
      }),
    );

    expect(check(report, "modules.permissions")).toMatchObject({
      details: ["1 permission registered", "Core: 11 classified permissions (11 internal)"],
      status: "pass",
    });
  });

  it("reuses the already-discovered module list rather than rediscovering modules for permission composition", async () => {
    const calendar = discoveredModule("calendar");
    const composePermissions = vi.fn(() => createPermissionRegistry([]));
    const discoverModules = vi.fn(async () => Object.freeze([calendar]));
    await diagnoseEkklesia(options(), dependencies({ composePermissions, discoverModules }));

    expect(discoverModules).toHaveBeenCalledOnce();
    expect(composePermissions).toHaveBeenCalledOnce();
    expect(composePermissions).toHaveBeenCalledWith([calendar]);
  });

  it("fails permission composition when a module claims the reserved core.* namespace, distinctly from a generic duplicate", async () => {
    const report = await diagnoseEkklesia(
      options(),
      dependencies({
        composePermissions: vi.fn(() => {
          throw new ModulePermissionCompositionError("core", "core.rogue.permission");
        }),
      }),
    );

    expect(check(report, "modules.permissions")).toMatchObject({
      details: [
        'Module "core" declared permission "core.rogue.permission" in the reserved core.* namespace.',
      ],
      status: "failure",
    });
    expect(report.result).toBe("not-ready");
  });

  it("fails permission composition on a generic duplicate declaration, distinctly from a reserved-namespace violation", async () => {
    const report = await diagnoseEkklesia(
      options(),
      dependencies({
        composePermissions: vi.fn(() => {
          throw new PermissionRegistryError("calendar.events.read");
        }),
      }),
    );

    expect(check(report, "modules.permissions")).toMatchObject({
      details: ['Permission "calendar.events.read" is declared more than once.'],
      status: "failure",
    });
    expect(report.result).toBe("not-ready");
  });

  it("sanitizes an unexpected permission-composition exception to a fixed generic detail", async () => {
    const hostile = "postgresql://admin:password@host.invalid/db /home/operator/.env";
    const report = await diagnoseEkklesia(
      options(),
      dependencies({
        composePermissions: vi.fn(() => {
          throw new Error(hostile);
        }),
      }),
    );

    expect(check(report, "modules.permissions")).toMatchObject({
      details: ["The installed permission declarations could not be composed safely."],
      status: "failure",
    });
    expect(JSON.stringify(report)).not.toContain(hostile);
  });

  it("continues independent schema, migration, and PostgreSQL checks after permission composition fails", async () => {
    const planMigrations = vi.fn(async () => plan());
    const report = await diagnoseEkklesia(
      options("postgresql://not-rendered.invalid/ekklesia"),
      dependencies({
        composePermissions: vi.fn(() => {
          throw new PermissionRegistryError("calendar.events.read");
        }),
        planMigrations,
      }),
    );

    expect(check(report, "modules.permissions").status).toBe("failure");
    expect(check(report, "schemas.discovery").status).toBe("pass");
    expect(check(report, "migrations.discovery").status).toBe("pass");
    expect(check(report, "postgresql.connection").status).toBe("pass");
    expect(planMigrations).toHaveBeenCalledOnce();
  });

  it("continues independent migration and PostgreSQL checks after schema failure", async () => {
    const planMigrations = vi.fn(async () => plan());
    const report = await diagnoseEkklesia(
      options("postgresql://not-rendered.invalid/ekklesia"),
      dependencies({
        discoverSchemas: vi.fn().mockRejectedValue(new Error("hostile schema detail")),
        planMigrations,
      }),
    );

    expect(check(report, "schemas.discovery").status).toBe("failure");
    expect(check(report, "migrations.discovery").status).toBe("pass");
    expect(check(report, "postgresql.connection").status).toBe("pass");
    expect(planMigrations).toHaveBeenCalledOnce();
    expect(JSON.stringify(report)).not.toContain("hostile schema detail");
  });

  it("sanitizes an unexpected configured-database exception", async () => {
    const hostile =
      "postgresql://root:hunter2@private.invalid:5432/db -- DROP TABLE x; /srv/secret/.env";
    const report = await diagnoseEkklesia(
      options("postgresql://also-secret.invalid/ekklesia"),
      dependencies({ planMigrations: vi.fn().mockRejectedValue(new Error(hostile)) }),
    );
    const serialized = JSON.stringify(report);

    expect(check(report, "postgresql.connection").status).toBe("failure");
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("private.invalid");
    expect(serialized).not.toContain("DROP TABLE");
    expect(serialized).not.toContain("/srv/secret");
    expect(serialized).not.toContain("also-secret.invalid");
  });

  it("skips the storage check, without probing, when no provider is configured", async () => {
    const services = dependencies();
    const report = await diagnoseEkklesia(options(), services);

    expect(check(report, "object-storage.integration")).toEqual({
      details: [
        "No S3_ENDPOINT is set. This is a complete deployment unless a module requires storage.",
      ],
      id: "object-storage.integration",
      status: "skipped",
      summary: "Object storage not configured",
    });
    expect(services.probeStorage).not.toHaveBeenCalled();
  });

  it("continues static discovery when runtime validation fails", async () => {
    const services = dependencies({ runtimeSatisfies: vi.fn(() => false) });
    const report = await diagnoseEkklesia(options(), services);

    expect(check(report, "platform.runtime").status).toBe("failure");
    expect(check(report, "modules.discovery").status).toBe("pass");
    expect(services.discoverSchemas).toHaveBeenCalledOnce();
    expect(services.discoverMigrations).toHaveBeenCalledOnce();
  });

  it("skips identity configuration (not a failure) when none of it is set", async () => {
    const report = await diagnoseEkklesia(options(), dependencies());

    const identity = check(report, "identity.configuration");
    expect(identity.status).toBe("skipped");
    expect(identity.details[0]).toContain("Core identity schema defines 4 tables");
    expect(report.result).toBe("ready-with-warnings");
    expect(doctorExitCode(report)).toBe(0);
  });

  it("passes identity configuration when a valid secret, base URL, and trusted origins are provided", async () => {
    const report = await diagnoseEkklesia(
      {
        ...options(),
        identityConfiguration: {
          baseUrl: "https://identity.example.test",
          environment: "production",
          secret: "correct-horse-battery-staple-0123456789",
          trustedOrigins: ["https://identity.example.test"],
        },
      },
      dependencies(),
    );

    const identity = check(report, "identity.configuration");
    expect(identity.status).toBe("pass");
    expect(report.result).toBe("ready-with-warnings"); // PostgreSQL is still skipped in this fixture
  });

  describe("Dashboard and API topology (ADR 0045)", () => {
    const secret = "correct-horse-battery-staple-0123456789";
    async function identityCheck(identity: {
      readonly baseUrl: string;
      readonly dashboardOrigin?: string;
      readonly environment?: "development" | "production";
      readonly trustedOrigins: readonly string[];
    }) {
      const report = await diagnoseEkklesia(
        {
          ...options(),
          identityConfiguration: { environment: "production", secret, ...identity },
        },
        dependencies(),
      );
      return { check: check(report, "identity.configuration"), report };
    }

    it("reports the same-origin topology when no Dashboard origin is set", async () => {
      const { check: identity } = await identityCheck({
        baseUrl: "https://ekklesia.example.test",
        trustedOrigins: ["https://ekklesia.example.test"],
      });
      expect(identity.status).toBe("pass");
      expect(identity.details).toContain(
        "Topology: same-origin (the Dashboard is served from the API's origin).",
      );
    });

    it("reports the split topology for sibling hostnames without printing either", async () => {
      const { check: identity, report } = await identityCheck({
        baseUrl: "https://api.example.test",
        dashboardOrigin: "https://dash.example.test",
        trustedOrigins: ["https://dash.example.test"],
      });
      expect(identity.status).toBe("pass");
      expect(identity.details).toContain(
        "Topology: split (the Dashboard and the API are on separate origins).",
      );
      expect(JSON.stringify(report)).not.toContain("dash.example.test");
      expect(JSON.stringify(report)).not.toContain("api.example.test");
    });

    it.each([
      ["different registrable domains", "https://dash.example.test", "https://api.example.org"],
      ["two IP addresses", "https://10.0.0.2", "https://10.0.0.1"],
      ["a parent that is only a top-level domain", "https://dash.test", "https://api.test"],
    ])("warns, without failing, when split hostnames may not share a site: %s", async (_case, dashboardOrigin, baseUrl) => {
      const { check: identity, report } = await identityCheck({
        baseUrl,
        dashboardOrigin,
        trustedOrigins: [dashboardOrigin],
      });
      expect(identity.status).toBe("warning");
      expect(identity.details.join("\n")).toContain("not siblings under one parent domain");
      expect(doctorExitCode(report)).toBe(0);
    });

    it("treats another port on the same host as the same site (split development)", async () => {
      const { check: identity } = await identityCheck({
        baseUrl: "http://localhost:3000",
        dashboardOrigin: "http://localhost:5173",
        environment: "development",
        trustedOrigins: ["http://localhost:5173"],
      });
      expect(identity.status).toBe("pass");
    });

    it("fails, as the API's startup would, for a Dashboard origin the API does not trust", async () => {
      const { check: identity, report } = await identityCheck({
        baseUrl: "https://api.example.test",
        dashboardOrigin: "https://dash.example.test",
        trustedOrigins: ["https://other.example.test"],
      });
      expect(identity.status).toBe("failure");
      expect(identity.details.some((detail) => detail.includes("DASHBOARD_ORIGIN_UNTRUSTED"))).toBe(
        true,
      );
      expect(doctorExitCode(report)).toBe(1);
    });
  });

  it("fails identity configuration for an invalid secret without leaking it", async () => {
    const hostileSecret = "s3cr3t-do-not-log";
    const report = await diagnoseEkklesia(
      {
        ...options(),
        identityConfiguration: {
          baseUrl: "https://identity.example.test",
          environment: "production",
          secret: hostileSecret,
          trustedOrigins: ["https://identity.example.test"],
        },
      },
      dependencies(),
    );

    const identity = check(report, "identity.configuration");
    expect(identity.status).toBe("failure");
    expect(identity.details.some((detail) => detail.includes("SECRET_TOO_SHORT"))).toBe(true);
    expect(report.result).toBe("not-ready");
    expect(doctorExitCode(report)).toBe(1);
    expect(JSON.stringify(report)).not.toContain(hostileSecret);
  });

  it("passes identity configuration and reports public signup disabled by default", async () => {
    const report = await diagnoseEkklesia(
      {
        ...options(),
        identityConfiguration: {
          baseUrl: "https://identity.example.test",
          environment: "production",
          secret: "correct-horse-battery-staple-0123456789",
          trustedOrigins: ["https://identity.example.test"],
        },
      },
      dependencies(),
    );

    const identity = check(report, "identity.configuration");
    expect(identity.status).toBe("pass");
    expect(identity.details.some((detail) => detail.includes("disabled (safe default)"))).toBe(
      true,
    );
  });

  it("reports public signup as explicitly enabled when configured in development", async () => {
    const report = await diagnoseEkklesia(
      {
        ...options(),
        identityConfiguration: {
          baseUrl: "http://localhost:3000",
          environment: "development",
          publicSignupEnabled: "true",
          secret: "correct-horse-battery-staple-0123456789",
          trustedOrigins: ["http://localhost:3000"],
        },
      },
      dependencies(),
    );

    const identity = check(report, "identity.configuration");
    expect(identity.status).toBe("pass");
    expect(identity.details.some((detail) => detail.includes("explicitly ENABLED"))).toBe(true);
  });

  it("blocks readiness — not merely warns — when production configuration enables public signup", async () => {
    const report = await diagnoseEkklesia(
      {
        ...options(),
        identityConfiguration: {
          baseUrl: "https://identity.example.test",
          environment: "production",
          publicSignupEnabled: "true",
          secret: "correct-horse-battery-staple-0123456789",
          trustedOrigins: ["https://identity.example.test"],
        },
      },
      dependencies(),
    );

    const identity = check(report, "identity.configuration");
    expect(identity.status).toBe("failure");
    expect(
      identity.details.some((detail) => detail.includes("PUBLIC_SIGNUP_UNSUPPORTED_IN_PRODUCTION")),
    ).toBe(true);
    expect(report.result).toBe("not-ready");
    expect(doctorExitCode(report)).toBe(1);
  });

  it("fails identity configuration for a misspelled public-signup value, never silently disabling or enabling it", async () => {
    const report = await diagnoseEkklesia(
      {
        ...options(),
        identityConfiguration: {
          baseUrl: "https://identity.example.test",
          environment: "production",
          publicSignupEnabled: "yes",
          secret: "correct-horse-battery-staple-0123456789",
          trustedOrigins: ["https://identity.example.test"],
        },
      },
      dependencies(),
    );

    const identity = check(report, "identity.configuration");
    expect(identity.status).toBe("failure");
    expect(
      identity.details.some((detail) => detail.includes("PUBLIC_SIGNUP_ENABLED_INVALID")),
    ).toBe(true);
    expect(report.result).toBe("not-ready");
  });

  it("passes database transport by default, reporting verified TLS without revealing any connection detail", async () => {
    const report = await diagnoseEkklesia(
      { ...options("postgresql://admin:hunter2@db.internal.example:5432/ekklesia") },
      dependencies(),
    );

    const transport = check(report, "database.transport");
    expect(transport.status).toBe("pass");
    expect(transport.summary).toBe("Database TLS verified");
    const rendered = JSON.stringify(transport);
    expect(rendered).not.toContain("hunter2");
    expect(rendered).not.toContain("db.internal.example");
    expect(rendered).not.toContain("postgresql://");
  });

  it("blocks readiness when a production deployment would reach PostgreSQL without verified TLS", async () => {
    for (const [label, extra] of [
      ["explicit production plaintext", { databaseTransport: { mode: "disable" } }],
      [
        "connection-string downgrade",
        { databaseUrl: "postgresql://db.example.test/ekklesia?sslmode=disable" },
      ],
      ["malformed mode", { databaseTransport: { mode: "require" } }],
    ] as const) {
      const report = await diagnoseEkklesia(
        { ...options("postgresql://db.example.test/ekklesia"), ...extra },
        dependencies(),
      );

      const transport = check(report, "database.transport");
      expect(transport.status, `expected ${label} to block readiness`).toBe("failure");
      expect(transport.summary).toBe("Database transport unsafe");
      expect(report.result).toBe("not-ready");
      expect(doctorExitCode(report)).toBe(1);
    }
  });

  it("passes development plaintext only when development is explicitly selected", async () => {
    const report = await diagnoseEkklesia(
      {
        ...options("postgresql://127.0.0.1:5432/ekklesia"),
        databaseEnvironment: "development",
      },
      dependencies(),
    );

    const transport = check(report, "database.transport");
    expect(transport.status).toBe("pass");
    expect(transport.summary).toContain("disabled");
  });

  describe("the breach check (ADR 0101 §6, §7)", () => {
    it("passes when off, the default, and probes nothing", async () => {
      const probe = vi.fn(async () => "reachable" as const);
      const report = await diagnoseEkklesia(
        options(),
        dependencies({ probePasswordBreachCheck: probe }),
      );
      const breach = check(report, "identity.breach-check");
      expect(breach.status).toBe("pass");
      expect(breach.summary).toBe("Breach check off");
      expect(probe).not.toHaveBeenCalled();
    });

    it("passes when the service answers its fixed-prefix probe, naming the service but never its address", async () => {
      const probe = vi.fn(async () => "reachable" as const);
      const report = await diagnoseEkklesia(
        { ...options(), passwordBreachCheck: "https://range.church.example/pwned" },
        dependencies({ probePasswordBreachCheck: probe }),
      );
      const breach = check(report, "identity.breach-check");
      expect(breach.status).toBe("pass");
      expect(breach.details.join(" ")).toContain("a local range server answered");
      expect(JSON.stringify(report)).not.toContain("range.church.example");
      expect(probe).toHaveBeenCalledTimes(1);
    });

    it.each([
      "timeout",
      "unavailable",
      "invalid-response",
    ] as const)("warns, without failing the installation, when the probe ends %s", async (result) => {
      const report = await diagnoseEkklesia(
        { ...options(), passwordBreachCheck: "haveibeenpwned" },
        dependencies({ probePasswordBreachCheck: async () => result }),
      );
      const breach = check(report, "identity.breach-check");
      expect(breach.status).toBe("warning");
      expect(breach.details[0]).toBe(
        `Have I Been Pwned didn't answer a range request (${result}).`,
      );
    });

    it("warns rather than crashing when the probe throws", async () => {
      const report = await diagnoseEkklesia(
        { ...options(), passwordBreachCheck: "haveibeenpwned" },
        dependencies({
          probePasswordBreachCheck: async () => {
            throw new Error("raw socket error at https://api.pwnedpasswords.com/range/00000");
          },
        }),
      );
      expect(check(report, "identity.breach-check").status).toBe("warning");
      expect(JSON.stringify(report)).not.toContain("raw socket error");
    });

    it("fails on a malformed setting, never showing its value", async () => {
      const report = await diagnoseEkklesia(
        { ...options(), passwordBreachCheck: "https://operator:secret-value@range.church.example" },
        dependencies(),
      );
      const breach = check(report, "identity.breach-check");
      expect(breach.status).toBe("failure");
      expect(breach.details[0]).toMatch(/^\[PASSWORD_BREACH_CHECK_INVALID\]/u);
      expect(JSON.stringify(report)).not.toMatch(/secret-value|operator|range\.church/u);
      expect(report.result).toBe("not-ready");
    });
  });

  describe("the common-password list (ADR 0101 §4)", () => {
    it("passes with the bundled list: present, readable, and exactly the pinned list", async () => {
      const list = check(
        await diagnoseEkklesia(options(), dependencies()),
        "identity.password-list",
      );
      expect(list.status).toBe("pass");
      expect(list.summary).toBe("Common-password list intact");
      expect(list.details[0]).toContain(
        `${PASSWORD_LIST_PIN.entries.toLocaleString("en-US")} entries`,
      );
    });

    it.each([
      ["missing", "The common-password list is missing."],
      ["unreadable", "The common-password list couldn't be read."],
      ["damaged", "The common-password list doesn't match the version this release expects."],
    ] as const)("fails, and makes the installation not ready, when the list is %s", async (failure, detail) => {
      const report = await diagnoseEkklesia(
        options(),
        dependencies({ readPasswordList: () => ({ failure, state: "failed" }) }),
      );
      const list = check(report, "identity.password-list");
      expect(list.status).toBe("failure");
      expect(list.details).toEqual([
        `[PASSWORD_LIST_UNAVAILABLE] ${detail}`,
        "Setting or resetting a password is refused until it is restored; sign-in is unaffected.",
        "Restore the release's own files (redeploy or reinstall this release), then restart the API.",
      ]);
      expect(report.result).toBe("not-ready");
    });

    it("reports a reader that throws as unreadable, rather than failing the whole report", async () => {
      const report = await diagnoseEkklesia(
        options(),
        dependencies({
          readPasswordList: () => {
            throw new Error("EACCES: permission denied, open '/opt/ekklesia/core/data/x.bin'");
          },
        }),
      );
      const list = check(report, "identity.password-list");
      expect(list.status).toBe("failure");
      expect(list.details.join(" ")).toContain("couldn't be read");
      expect(JSON.stringify(report)).not.toMatch(/EACCES|\/opt\/ekklesia/u);
    });
  });

  it("passes client-address configuration with direct mode when nothing is configured", async () => {
    const report = await diagnoseEkklesia(options(), dependencies());

    const clientAddress = check(report, "identity.client-address");
    expect(clientAddress.status).toBe("pass");
    expect(clientAddress.summary).toContain("Direct");
    expect(report.result).toBe("ready-with-warnings");
  });

  it("says whose client-address configuration it checked: this process's, not a running API's", async () => {
    for (const clientAddress of [
      undefined,
      { header: "x-forwarded-for", mode: "trusted-proxy" as const, trustedProxies: ["10.0.0.1"] },
      { header: "x-forwarded-for", mode: "trusted-proxy" as const, trustedProxies: ["bad"] },
    ]) {
      const report = await diagnoseEkklesia(
        { ...options(), ...(clientAddress ? { clientAddress } : {}) },
        dependencies(),
      );
      const details = check(report, "identity.client-address").details;
      expect(details.some((detail) => detail.includes("environment Doctor runs with"))).toBe(true);
    }
  });

  it("passes client-address configuration with an explicitly configured trusted-proxy mode", async () => {
    const report = await diagnoseEkklesia(
      {
        ...options(),
        clientAddress: {
          header: "x-forwarded-for",
          mode: "trusted-proxy",
          trustedProxies: ["10.0.0.1", "10.0.0.2"],
        },
      },
      dependencies(),
    );

    const clientAddress = check(report, "identity.client-address");
    expect(clientAddress.status).toBe("pass");
    expect(clientAddress.summary).toContain("Trusted-proxy");
    expect(clientAddress.details.some((detail) => detail.includes("x-forwarded-for"))).toBe(true);
  });

  it("fails client-address configuration for an invalid trusted-proxy entry without leaking it", async () => {
    const hostileEntry = "not-an-ip-secret-value";
    const report = await diagnoseEkklesia(
      {
        ...options(),
        clientAddress: {
          header: "x-forwarded-for",
          mode: "trusted-proxy",
          trustedProxies: [hostileEntry],
        },
      },
      dependencies(),
    );

    const clientAddress = check(report, "identity.client-address");
    expect(clientAddress.status).toBe("failure");
    expect(
      clientAddress.details.some((detail) =>
        detail.includes("CLIENT_ADDRESS_TRUSTED_PROXY_INVALID"),
      ),
    ).toBe(true);
    expect(JSON.stringify(report)).not.toContain(hostileEntry);
    expect(report.result).toBe("not-ready");
  });

  it("fails client-address configuration for an incomplete trusted-proxy mode (missing header)", async () => {
    const report = await diagnoseEkklesia(
      {
        ...options(),
        clientAddress: { mode: "trusted-proxy", trustedProxies: ["10.0.0.1"] },
      },
      dependencies(),
    );

    const clientAddress = check(report, "identity.client-address");
    expect(clientAddress.status).toBe("failure");
    expect(report.result).toBe("not-ready");
  });

  it("never constructs a migration database or Better Auth merely to check identity configuration", async () => {
    const services = dependencies();
    await diagnoseEkklesia(
      {
        ...options(),
        identityConfiguration: {
          baseUrl: "https://identity.example.test",
          secret: "correct-horse-battery-staple-0123456789",
          trustedOrigins: ["https://identity.example.test"],
        },
      },
      services,
    );

    expect(services.createMigrationDatabase).not.toHaveBeenCalled();
  });
});

const databaseUrl = "postgresql://not-rendered.invalid/ekklesia";

describe("Ekklesia Doctor — modules' database logins (ADR 0153)", () => {
  const services = (refused: readonly string[]) =>
    dependencies({
      checkModuleSignIns: vi.fn(async () => refused),
      discoverModules: vi.fn(async () => Object.freeze([discoveredModule("calendar")])),
      readDatabaseRoles: vi.fn(async () => healthyDatabaseRoleDiagnosis("ekklesia", ["calendar"])),
    });
  const runtimeUrl = "postgresql://ekklesia_runtime:not-rendered@example.test:5432/ekklesia";
  const moduleDatabaseSecret = "0123456789abcdef".repeat(4);

  it("signs in once as each installed module, and names one the database refuses", async () => {
    const tried = services(["calendar"]);
    const report = await diagnoseEkklesia({ ...options(runtimeUrl), moduleDatabaseSecret }, tried);
    expect(tried.checkModuleSignIns).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "logins" }),
      ["calendar"],
      expect.anything(),
    );
    const modules = check(report, "database.modules");
    expect(modules.status).toBe("failure");
    expect(modules.details).toContain("Module calendar could not sign in to the database.");
    expect(JSON.stringify(report)).not.toContain(moduleDatabaseSecret);
  });

  it("tries nothing without the secret, and says so", async () => {
    const untried = services([]);
    const report = await diagnoseEkklesia(options(runtimeUrl), untried);
    expect(untried.checkModuleSignIns).not.toHaveBeenCalled();
    expect(check(report, "database.modules").details).toContain(
      "EKKLESIA_MODULE_DATABASE_SECRET is not set, so no module can sign in.",
    );
  });
});

describe("Ekklesia Doctor — module lifecycle", () => {
  /** A discovered module double with a real required-dependency edge, so blocking is exercised
   * through the same resolver production uses rather than a hand-written eligibility record. */
  function dependentModule(id: string, requires: string): DiscoveredModule {
    const base = discoveredModule(id);
    return {
      ...base,
      manifest: {
        ...base.manifest,
        dependencies: {
          capabilities: { optional: {}, required: {} },
          modules: { optional: {}, required: { [requires]: "^0.1.0" } },
        },
      } as unknown as ModuleManifest,
    };
  }

  it("skips the check, rather than guessing a default, when DATABASE_URL is not configured", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () => Object.freeze([discoveredModule("calendar")])),
    });

    const report = await diagnoseEkklesia(options(), services);

    expect(check(report, "modules.lifecycle").status).toBe("skipped");
    expect(check(report, "modules.lifecycle").details).toEqual(["DATABASE_URL is not configured."]);
    // Configuration lives in PostgreSQL; reporting "everything is enabled" without reading it would
    // be a guess an operator could act on.
    expect(services.readModuleLifecycle).not.toHaveBeenCalled();
  });

  it("skips the check when discovery itself failed", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () => {
        throw new Error("broken inventory");
      }),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);

    expect(check(report, "modules.lifecycle").status).toBe("skipped");
    expect(check(report, "modules.lifecycle").details).toEqual([
      "Complete module discovery is required.",
    ]);
  });

  it("passes and lists each module when everything enabled can run", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () =>
        Object.freeze([discoveredModule("storage"), discoveredModule("calendar", "0.2.0")]),
      ),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);

    expect(check(report, "modules.lifecycle").status).toBe("pass");
    expect(check(report, "modules.lifecycle").details).toEqual([
      "2 eligible · 0 disabled · 0 blocked",
      "storage 0.1.0 · enabled",
      "calendar 0.2.0 · enabled",
    ]);
  });

  it("still passes when a module is deliberately disabled — a decision is not a problem", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () => Object.freeze([discoveredModule("calendar")])),
      readModuleLifecycle: vi.fn(async () =>
        Object.freeze({ modules: Object.freeze([{ enabled: false, moduleId: "calendar" }]) }),
      ),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);

    expect(check(report, "modules.lifecycle").status).toBe("pass");
    expect(check(report, "modules.lifecycle").details).toEqual([
      "0 eligible · 1 disabled · 0 blocked",
      "calendar 0.1.0 · disabled",
    ]);
  });

  it("distinguishes the platform default from a decision somebody made", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () => Object.freeze([discoveredModule("calendar")])),
      readModuleLifecycle: vi.fn(async () => Object.freeze({ modules: Object.freeze([]) })),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);

    // Nothing stored: the module is enabled by the platform default, and the detail says so.
    expect(check(report, "modules.lifecycle").details).toContain("calendar 0.1.0 · enabled");
  });

  it("warns when an enabled module cannot run, naming the dependency an operator must act on", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () =>
        Object.freeze([discoveredModule("storage"), dependentModule("announcements", "storage")]),
      ),
      readDatabaseRoles: vi.fn(async () =>
        healthyDatabaseRoleDiagnosis("ekklesia", ["announcements", "storage"]),
      ),
      readModuleLifecycle: vi.fn(async () =>
        Object.freeze({ modules: Object.freeze([{ enabled: false, moduleId: "storage" }]) }),
      ),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);
    const lifecycle = check(report, "modules.lifecycle");

    // An enabled module that cannot run is the anomaly worth surfacing — and it is exactly the
    // question an operator would otherwise take to the logs.
    expect(lifecycle.status).toBe("warning");
    expect(lifecycle.summary).toBe("1 enabled module cannot run");
    expect(lifecycle.details).toEqual([
      "0 eligible · 1 disabled · 1 blocked",
      "storage 0.1.0 · disabled",
      "announcements 0.1.0 · blocked · required_dependency_disabled · storage",
    ]);
    expect(report.result).toBe("ready-with-warnings");
  });

  it("fails safely, without a driver detail, when the configuration cannot be read", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () => Object.freeze([discoveredModule("calendar")])),
      readModuleLifecycle: vi.fn(async () => {
        throw new Error("connect ECONNREFUSED 192.0.2.10:5432 password=hunter2");
      }),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);
    const lifecycle = check(report, "modules.lifecycle");

    expect(lifecycle.status).toBe("failure");
    expect(lifecycle.details).toEqual([
      "The stored module enablement configuration could not be read safely.",
    ]);
    expect(JSON.stringify(lifecycle)).not.toContain("hunter2");
    expect(JSON.stringify(lifecycle)).not.toContain("192.0.2.10");
  });

  it("reads with finite timeouts and the same validated transport policy every executable uses", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () => Object.freeze([discoveredModule("calendar")])),
    });

    await diagnoseEkklesia(options(databaseUrl), services);

    expect(services.readModuleLifecycle).toHaveBeenCalledWith(
      databaseUrl,
      expect.objectContaining({
        connectionTimeoutMs: 10_000,
        operationTimeoutMs: 10_000,
        transport: expect.objectContaining({ mode: "verify-full" }),
      }),
    );
  });

  it("still reports lifecycle when an unrelated check fails, and never blocks on one", async () => {
    const services = dependencies({
      composePermissions: vi.fn(() => {
        throw new Error("composition exploded");
      }),
      discoverModules: vi.fn(async () => Object.freeze([discoveredModule("calendar")])),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);

    expect(check(report, "modules.permissions").status).toBe("failure");
    expect(check(report, "modules.lifecycle").status).toBe("pass");
  });
});

describe("Ekklesia Doctor — module configuration", () => {
  function configuringModule(
    id: string,
    configuration: readonly Record<string, unknown>[],
  ): DiscoveredModule {
    const base = discoveredModule(id);
    return {
      ...base,
      manifest: { ...base.manifest, configuration } as unknown as ModuleManifest,
    };
  }

  it("skips the check, rather than guessing, when DATABASE_URL is not configured", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () => Object.freeze([discoveredModule("announcements")])),
    });

    const report = await diagnoseEkklesia(options(), services);

    expect(check(report, "modules.configuration").status).toBe("skipped");
    expect(services.readModuleConfiguration).not.toHaveBeenCalled();
  });

  it("passes and says so plainly when a module declares no configuration", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () => Object.freeze([discoveredModule("calendar")])),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);

    expect(check(report, "modules.configuration").status).toBe("pass");
    expect(check(report, "modules.configuration").details).toEqual([
      "0 modules declaring configuration · 0 blocked",
      "calendar 0.1.0 · no configuration declared",
    ]);
  });

  it("passes with a key count when configuration is satisfied, and prints no value", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () =>
        Object.freeze([
          configuringModule("announcements", [
            { key: "slideSeconds", type: "integer", default: 7, required: false },
            { key: "bucket", type: "string", required: true },
          ]),
        ]),
      ),
      readModuleConfiguration: vi.fn(async () =>
        Object.freeze({
          records: Object.freeze([
            { key: "bucket", moduleId: "announcements", value: "very-specific-bucket-name" },
          ]),
        }),
      ),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);
    const configuration = check(report, "modules.configuration");

    expect(configuration.status).toBe("pass");
    expect(configuration.details).toEqual([
      "1 module declaring configuration · 0 blocked",
      "announcements 0.1.0 · 2 keys declared · valid",
    ]);
    // Counts and keys, never values: `pnpm doctor` output gets pasted into chat.
    expect(JSON.stringify(configuration)).not.toContain("very-specific-bucket-name");
  });

  it("warns and names the offending key when required configuration is missing", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () =>
        Object.freeze([
          configuringModule("announcements", [{ key: "bucket", type: "string", required: true }]),
        ]),
      ),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);
    const configuration = check(report, "modules.configuration");

    expect(configuration.status).toBe("warning");
    expect(configuration.summary).toBe("1 module cannot run with its current configuration");
    expect(configuration.details).toEqual([
      "1 module declaring configuration · 1 blocked",
      "announcements 0.1.0 · 1 key declared · configuration_missing · bucket",
    ]);
  });

  it("names a missing secret's key and never its value", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () =>
        Object.freeze([
          configuringModule("announcements", [
            { key: "storageCredential", type: "secret", required: true },
          ]),
        ]),
      ),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);

    expect(check(report, "modules.configuration").details).toContain(
      "announcements 0.1.0 · 1 key declared · secret_missing · storageCredential",
    );
  });

  it("reports a supplied secret as satisfied, without printing it", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () =>
        Object.freeze([
          configuringModule("announcements", [
            { key: "storageCredential", type: "secret", required: true },
          ]),
        ]),
      ),
    });

    const report = await diagnoseEkklesia(
      {
        ...options(databaseUrl),
        moduleSecrets: { get: () => "super-secret-value" },
      },
      services,
    );
    const configuration = check(report, "modules.configuration");

    expect(configuration.status).toBe("pass");
    expect(JSON.stringify(configuration)).not.toContain("super-secret-value");
  });

  it("does not evaluate a disabled module's configuration, and says so", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () =>
        Object.freeze([
          configuringModule("announcements", [{ key: "bucket", type: "string", required: true }]),
        ]),
      ),
      readModuleLifecycle: vi.fn(async () =>
        Object.freeze({ modules: Object.freeze([{ enabled: false, moduleId: "announcements" }]) }),
      ),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);
    const configuration = check(report, "modules.configuration");

    // Claiming it is valid would assert something nothing checked; claiming it is broken would be
    // noise about a module nobody asked to run.
    expect(configuration.status).toBe("pass");
    expect(configuration.details).toContain(
      "announcements 0.1.0 · 1 key declared · not evaluated (disabled)",
    );
  });

  it("fails safely, without a driver detail, when the configuration cannot be read", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () => Object.freeze([discoveredModule("announcements")])),
      readModuleConfiguration: vi.fn(async () => {
        throw new Error("connect ECONNREFUSED 192.0.2.10:5432 password=hunter2");
      }),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);
    const configuration = check(report, "modules.configuration");

    expect(configuration.status).toBe("failure");
    expect(JSON.stringify(configuration)).not.toContain("hunter2");
    expect(JSON.stringify(configuration)).not.toContain("192.0.2.10");
  });

  it("agrees with the lifecycle check, because both come from one resolution", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () =>
        Object.freeze([
          configuringModule("announcements", [{ key: "bucket", type: "string", required: true }]),
        ]),
      ),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);

    // Doctor can never report a module as runnable that startup would block, or the reverse.
    expect(check(report, "modules.lifecycle").status).toBe("warning");
    expect(check(report, "modules.configuration").status).toBe("warning");
    expect(check(report, "modules.lifecycle").details).toContain(
      "announcements 0.1.0 · blocked · configuration_missing · bucket",
    );
  });
});

describe("Ekklesia Doctor — object storage", () => {
  const storageConfig = {
    accessKey: "AKIAEXAMPLEACCESSID",
    bucketPrefix: "ekklesia",
    deliveryEndpoint: "https://storage.example.test",
    endpoint: "https://storage.example.test",
    forcePathStyle: true,
    region: "us-east-1",
    secretKey: "sk-example-secret-material",
  } as const;

  function storingModule(id: string, buckets: readonly string[]): DiscoveredModule {
    const base = discoveredModule(id);
    return {
      ...base,
      manifest: {
        ...base.manifest,
        storage: { buckets: buckets.map((bucketId) => ({ id: bucketId })) },
      } as unknown as ModuleManifest,
    };
  }

  it("does not probe, and stays healthy, when no provider is configured and nothing needs one", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () => Object.freeze([discoveredModule("calendar")])),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);

    expect(services.probeStorage).not.toHaveBeenCalled();
    expect(check(report, "object-storage.integration").status).toBe("skipped");
    // The load-bearing assertion: an installation whose modules need no object storage is not
    // unhealthy for lacking a provider.
    expect(check(report, "object-storage.bindings").status).toBe("pass");
    expect(check(report, "object-storage.bindings").details).toEqual([
      "0 modules declare a logical storage bucket.",
    ]);
  });

  it("fails the bindings check when a module requires storage and none is configured", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () =>
        Object.freeze([storingModule("announcements", ["announcement-assets"])]),
      ),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);
    const bindings = check(report, "object-storage.bindings");

    expect(bindings.status).toBe("failure");
    expect(bindings.details[0]).toContain("Configure an S3-compatible Ekklesia storage provider");
    expect(bindings.details).toContain(
      "announcements · announcement-assets · unbound (no storage provider configured)",
    );
    // And the lifecycle check agrees, because both come from one resolution.
    expect(check(report, "modules.lifecycle").details).toContain(
      "announcements 0.1.0 · blocked · storage_unavailable · announcement-assets",
    );
  });

  it("resolves and lists every binding when a provider is configured", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () =>
        Object.freeze([storingModule("announcements", ["announcement-assets"])]),
      ),
    });

    const report = await diagnoseEkklesia(
      { ...options(databaseUrl), storageConfiguration: storageConfig },
      services,
    );
    const bindings = check(report, "object-storage.bindings");

    expect(bindings.status).toBe("pass");
    // The physical bucket is named here deliberately: Doctor is an operator tool, and someone
    // debugging a permissions problem needs to know which bucket to look at. It is still never
    // reachable from module-facing code.
    expect(bindings.details[0]).toMatch(
      /^announcements · announcement-assets → ekklesia-announcements--announcement-assets-[0-9a-f]{12}$/u,
    );
  });

  it("probes a configured provider and reports it reachable, without printing a credential", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () => Object.freeze([discoveredModule("calendar")])),
    });

    const report = await diagnoseEkklesia(
      { ...options(databaseUrl), storageConfiguration: storageConfig },
      services,
    );
    const integration = check(report, "object-storage.integration");

    expect(services.probeStorage).toHaveBeenCalledWith(storageConfig);
    expect(integration.status).toBe("pass");
    expect(integration.details[0]).toContain("https://storage.example.test");
    const serialized = JSON.stringify(integration);
    expect(serialized).not.toContain("AKIAEXAMPLEACCESSID");
    expect(serialized).not.toContain("sk-example-secret-material");
  });

  it("warns rather than fails when a configured provider is unreachable", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () => Object.freeze([discoveredModule("calendar")])),
      readDatabaseRoles: vi.fn(async () => healthyDatabaseRoleDiagnosis("ekklesia", ["calendar"])),
      probeStorage: vi.fn(async () => {
        throw new Error("connect ECONNREFUSED 192.0.2.10:8333 accessKey=AKIAEXAMPLEACCESSID");
      }),
    });

    const report = await diagnoseEkklesia(
      { ...options(databaseUrl), storageConfiguration: storageConfig },
      services,
    );
    const integration = check(report, "object-storage.integration");

    // A warning, never a failure. A momentary network blip must not make the whole platform read as
    // NOT READY, and it must never look like a module problem (ADR 0030).
    expect(integration.status).toBe("warning");
    expect(report.result).not.toBe("not-ready");
    expect(integration.details).toContain(
      "The configured storage service did not respond. Modules already running are unaffected.",
    );
    const serialized = JSON.stringify(integration);
    expect(serialized).not.toContain("AKIAEXAMPLEACCESSID");
    expect(serialized).not.toContain("192.0.2.10");
  });

  it("still resolves bindings when the provider is unreachable, because binding is not health", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () =>
        Object.freeze([storingModule("announcements", ["announcement-assets"])]),
      ),
      probeStorage: vi.fn(async () => {
        throw new Error("unreachable");
      }),
    });

    const report = await diagnoseEkklesia(
      { ...options(databaseUrl), storageConfiguration: storageConfig },
      services,
    );

    expect(check(report, "object-storage.integration").status).toBe("warning");
    // The module is still eligible: a configured-but-briefly-unreachable provider is an operational
    // condition, not a lifecycle state.
    expect(check(report, "object-storage.bindings").status).toBe("pass");
    expect(check(report, "modules.lifecycle").details).toContain("announcements 0.1.0 · enabled");
  });

  it("skips bindings when discovery itself failed", async () => {
    const services = dependencies({
      discoverModules: vi.fn(async () => {
        throw new Error("broken inventory");
      }),
    });

    const report = await diagnoseEkklesia(options(databaseUrl), services);

    expect(check(report, "object-storage.bindings").status).toBe("skipped");
  });
});

/**
 * A browser contribution whose target capability nobody provides is otherwise silent: the manifest
 * is valid, the artifact exists, and the screen renders nothing with no error anywhere (ADR 0041).
 * Doctor names it.
 */
describe("Doctor reports declared browser contributions", () => {
  function contributing(
    id: string,
    contribution: { capability: string; capabilityRange: string },
  ): DiscoveredModule {
    const base = discoveredModule(id);
    return {
      ...base,
      contributions: [
        {
          artifactPath: `/unpublished/${id}/contributions/slide.js`,
          capability: contribution.capability,
          capabilityRange: contribution.capabilityRange,
          id: `${id}.slide`,
          version: "1.0.0",
        },
      ],
    };
  }

  function providing(id: string, capability: { id: string; version: string }): DiscoveredModule {
    const base = discoveredModule(id);
    return {
      ...base,
      manifest: { ...base.manifest, capabilities: [capability] } as DiscoveredModule["manifest"],
    };
  }

  async function detailsFor(modules: readonly DiscoveredModule[]): Promise<readonly string[]> {
    const report = await diagnoseEkklesia(
      options(),
      dependencies({
        discoverModules: vi.fn(async () => Object.freeze([...modules])),
        discoverSchemas: vi.fn(async () => schemaAggregate(modules)),
      }),
    );
    return check(report, "modules.discovery").details;
  }

  it("names what a module runs without because it doesn't fit it (ADR 0176 §5)", async () => {
    const calendar = {
      ...discoveredModule("calendar"),
      linksOff: [
        { id: "people", kind: "module", range: "^2.0.0", version: "0.1.0" },
        { id: "people.records", kind: "capability", range: "^2.0.0", version: "1.0.0" },
      ],
    } as const;
    expect(await detailsFor([discoveredModule("people"), calendar])).toEqual([
      "people 0.1.0",
      "calendar 0.1.0 · runs without people 0.1.0, which isn't ^2.0.0 · runs without people.records 1.0.0, which isn't ^2.0.0",
    ]);
  });

  it("says nothing extra for a module that contributes nothing", async () => {
    expect(await detailsFor([discoveredModule("people")])).toEqual(["people 0.1.0"]);
  });

  it("reports a contribution whose provider satisfies its declared range", async () => {
    const details = await detailsFor([
      providing("signage", { id: "signage.slide-renderer", version: "1.2.0" }),
      contributing("announcements", {
        capability: "signage.slide-renderer",
        capabilityRange: "^1.0.0",
      }),
    ]);

    expect(details).toEqual([
      "signage 0.1.0",
      "announcements 0.1.0 · 1 browser contribution (1 with a compatible provider)",
    ]);
  });

  it("reports a contribution nobody provides, and one outside its range, as unmatched", async () => {
    expect(
      await detailsFor([
        contributing("announcements", {
          capability: "signage.slide-renderer",
          capabilityRange: "^1.0.0",
        }),
      ]),
    ).toEqual(["announcements 0.1.0 · 1 browser contribution (0 with a compatible provider)"]);

    expect(
      await detailsFor([
        providing("signage", { id: "signage.slide-renderer", version: "3.0.0" }),
        contributing("announcements", {
          capability: "signage.slide-renderer",
          capabilityRange: "^1.0.0",
        }),
      ]),
    ).toEqual([
      "signage 0.1.0",
      "announcements 0.1.0 · 1 browser contribution (0 with a compatible provider)",
    ]);
  });
});

describe("Doctor with installation-owned module storage (ADR 0048)", () => {
  const platformCoreMigrations = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "drizzle",
  );
  const temporaryDirectories: string[] = [];

  afterEach(async () => {
    await Promise.all(
      temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
    );
  });

  it("finds Core's migrations where the platform is installed, not beside the modules", async () => {
    // A modules directory far from the platform, as the image mounts /var/lib/ekklesia/modules. Its
    // parent has no `core/drizzle`, so a Doctor that still derived Core's migrations from the
    // modules directory would fail migration discovery here.
    const external = await mkdtemp(path.join(tmpdir(), "ekklesia-external-modules-"));
    temporaryDirectories.push(external);
    const report = await diagnoseEkklesia({
      coreMigrationsDirectory: platformCoreMigrations,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: external,
        modulesDirectoryRequired: true,
        platformVersion: "0.1.0",
      },
      runtimeRange: ">=24.11.0 <25",
      runtimeVersion: "24.15.0",
    });

    expect(check(report, "modules.discovery").status).toBe("pass");
    const migrations = check(report, "migrations.discovery");
    expect(migrations.status).toBe("pass");
    expect(migrations.details.some((detail) => detail.startsWith("core:0000_"))).toBe(true);
    expect(JSON.stringify(report)).not.toContain(external);
  });

  it("reports an unusable configured modules directory as a discovery failure, naming no path", async () => {
    const report = await diagnoseEkklesia({
      coreMigrationsDirectory: platformCoreMigrations,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: "relative/private-mount-3c9d",
        modulesDirectoryRequired: true,
        platformVersion: "0.1.0",
      },
      runtimeRange: ">=24.11.0 <25",
      runtimeVersion: "24.15.0",
    });

    const discovery = check(report, "modules.discovery");
    expect(discovery.status).toBe("failure");
    expect(discovery.details).toEqual(["The configured modules directory is not usable."]);
    expect(check(report, "migrations.discovery").status).toBe("skipped");
    expect(JSON.stringify(report)).not.toContain("private-mount-3c9d");
  });

  it("reports a configured modules directory that does not exist, naming no path", async () => {
    const parent = await mkdtemp(path.join(tmpdir(), "ekklesia-missing-modules-"));
    temporaryDirectories.push(parent);
    const report = await diagnoseEkklesia({
      coreMigrationsDirectory: platformCoreMigrations,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: path.join(parent, "absent"),
        modulesDirectoryRequired: true,
        platformVersion: "0.1.0",
      },
      runtimeRange: ">=24.11.0 <25",
      runtimeVersion: "24.15.0",
    });

    const discovery = check(report, "modules.discovery");
    expect(discovery.status).toBe("failure");
    expect(discovery.details).toEqual(["The configured modules directory could not be read."]);
    expect(JSON.stringify(report)).not.toContain(parent);
  });

  it("reports an absent module's retained history without blocking readiness", async () => {
    const report = await diagnoseEkklesia(
      options("postgres://doctor@db.example.org/ekklesia"),
      dependencies({
        planMigrations: vi.fn(async () =>
          plan(
            [planEntry("core:0000_identity_core_tables", "a".repeat(64), "applied")],
            [Object.freeze({ appliedCount: 2, moduleId: "calendar" })],
          ),
        ),
      }),
    );

    const planCheck = check(report, "postgresql.plan");
    expect(planCheck.status).toBe("pass");
    expect(planCheck.details).toContain(
      "retained · calendar · 2 applied migrations kept; the module is not installed",
    );
  });

  it("passes Core's own migration directory to migration discovery", async () => {
    const discoverMigrations = vi.fn(async () => migrationAggregate());
    await diagnoseEkklesia(options(), dependencies({ discoverMigrations }));
    expect(discoverMigrations).toHaveBeenCalledWith({
      coreMigrationsDirectory: "/not-rendered/core/drizzle",
      moduleDiscovery: options().moduleDiscovery,
    });
  });
});

describe("Ekklesia Doctor: permission classification and encryption (Stage 2 plan task 5)", () => {
  function discoveredFrom(input: Record<string, unknown>, display?: string): DiscoveredModule {
    const manifest = parseModuleManifest(input);
    return {
      contributions: [],
      directory: `/unpublished/${manifest.id}`,
      entrypoints: {
        server: `/unpublished/${manifest.id}/server.js`,
        ...(display
          ? {
              display: {
                artifactPath: `/unpublished/${manifest.id}/display.js`,
                permission: parsePermissionId(display),
              },
            }
          : {}),
      },
      manifest,
      manifestPath: `/unpublished/${manifest.id}/ekklesia.module.json`,
      packageName: `@test/${manifest.id}`,
    };
  }

  const signage = discoveredFrom(
    {
      manifestVersion: 9,
      id: "signage",
      name: "Signage",
      version: "0.2.0",
      compatibility: { platform: "^0.2.6", moduleSdk: "^0.2.6" },
      permissions: [
        { id: "signage.view", baseline: "restricted", description: "View signage." },
        { id: "signage.display.view", baseline: "restricted", description: "Show a display." },
      ],
      entrypoints: {
        server: "./dist/server/index.js",
        display: { artifact: "./dist/display/index.js", permission: "signage.display.view" },
      },
    },
    "signage.display.view",
  );
  const people = discoveredFrom({
    manifestVersion: 10,
    id: "people",
    name: "People",
    version: "1.0.0",
    compatibility: { platform: ">=0.2.10 <0.3.0", moduleSdk: ">=0.2.10 <0.3.0" },
    permissions: [
      {
        id: "people.records.read",
        baseline: "restricted",
        description: "Read records.",
        protection: "internal",
      },
      {
        id: "people.directory.view",
        baseline: "authenticated",
        description: "See the directory.",
        protection: "public",
      },
    ],
    entrypoints: { server: "./dist/server/index.js" },
  });

  it("lists unclassified and classified permissions, and each unclassified display permission", async () => {
    const report = await diagnoseEkklesia(
      options(),
      dependencies({
        composePermissions: composePlatformPermissionRegistry,
        discoverModules: vi.fn(async () => Object.freeze([signage, people])),
      }),
    );

    expect(check(report, "modules.permissions")).toEqual({
      details: [
        "15 permissions registered",
        "Core: 11 classified permissions (11 internal)",
        "signage: 2 unclassified permissions (manifest version 8 or 9), treated as sensitive wherever access would widen",
        "people: 2 classified permissions (1 internal, 1 public)",
        "signage.display.view: unclassified display permission",
      ],
      id: "modules.permissions",
      status: "pass",
      summary: "Permission registry composed",
    });
  });

  it("reports encryption as not activated, and protected levels as refused, without a warning", async () => {
    const services = dependencies();
    const report = await diagnoseEkklesia(
      {
        ...options("postgresql://not-rendered.invalid/ekklesia"),
        encryptionKeyDirectory: "/not-rendered/keys",
      },
      services,
    );

    expect(services.readEncryption).toHaveBeenCalledWith(
      "postgresql://not-rendered.invalid/ekklesia",
      expect.objectContaining({ transport: { mode: "verify-full" } }),
      "/not-rendered/keys",
    );
    for (const id of ["encryption.provider", "encryption.keys", "encryption.kit"] as const) {
      expect(check(report, id).status).toBe("pass");
    }
    expect(JSON.stringify(report)).not.toContain("not-rendered/keys");

    expect(check(report, "security.encryption")).toEqual({
      details: [
        "Encryption is activated in a later release. Until then this installation stores no encrypted data, and workflows that need it are unavailable.",
        "Protected levels (sensitive, safeguarding) cannot be used while the platform owner role exists. Modules that declare one are refused.",
      ],
      id: "security.encryption",
      status: "pass",
      summary: "Encryption not activated",
    });
  });

  describe("storage.encryption, from the installer's last recorded inspection (ADR 0102 §16)", () => {
    function recorded(docker: Omit<StorageEncryptionLocation, "id">): InstallationReportReading {
      const locations: StorageEncryptionLocation[] = [
        { id: "docker", ...docker },
        { id: "configuration", result: "detected", detail: "dm-crypt" },
        { id: "data", result: "detected", detail: "dm-crypt" },
        { id: "audit-key", result: "detected", detail: "dm-crypt" },
        { id: "swap", result: "detected", detail: "swap-off" },
        { id: "backup-share", result: "cannot-be-confirmed", detail: "not-configured" },
      ];
      return {
        kind: "read",
        report: {
          storageEncryption: {
            detectedAt: "2026-12-04T03:00:00Z",
            locations,
            summary: storageEncryptionSummary(locations),
          },
          version: 1,
        },
      };
    }

    it("reads the report the configuration names, and passes when every location is confirmed", async () => {
      const readInstallationReport = vi.fn(async () =>
        recorded({ result: "detected", detail: "dm-crypt" }),
      );
      const report = await diagnoseEkklesia(
        { ...options(), installationReportFile: "/run/ekklesia/installation-report.json" },
        dependencies({ readInstallationReport }),
      );
      expect(readInstallationReport).toHaveBeenCalledWith("/run/ekklesia/installation-report.json");
      expect(check(report, "storage.encryption").status).toBe("pass");
    });

    it("makes an unconfirmed or unencrypted location a warning, never a failure", async () => {
      for (const docker of [
        { result: "cannot-be-confirmed", detail: "virtual-machine" },
        { result: "not-encrypted", detail: "no-encryption-layer" },
      ] as const) {
        const report = await diagnoseEkklesia(
          { ...options(), installationReportFile: "/run/ekklesia/installation-report.json" },
          dependencies({ readInstallationReport: vi.fn(async () => recorded(docker)) }),
        );
        expect(check(report, "storage.encryption").status).toBe("warning");
        expect(report.result).not.toBe("not-ready");
        expect(doctorExitCode(report)).toBe(0);
      }
    });

    it("is skipped without a report, and reads none", async () => {
      const report = await diagnoseEkklesia(options(), dependencies());
      expect(check(report, "storage.encryption")).toMatchObject({
        status: "skipped",
        summary: "Storage encryption not recorded",
      });
    });

    it("reports a reader that fails unexpectedly as a warning, naming nothing it said", async () => {
      const report = await diagnoseEkklesia(
        { ...options(), installationReportFile: "/run/ekklesia/installation-report.json" },
        dependencies({
          readInstallationReport: vi.fn(async () => {
            throw new Error("EACCES: permission denied, open '/private/mount-5d2f/report.json'");
          }),
        }),
      );
      expect(check(report, "storage.encryption").status).toBe("warning");
      expect(check(report, "network.remote-proxy").status).toBe("skipped");
      expect(JSON.stringify(report)).not.toContain("mount-5d2f");
    });

    it("reads the proxy on another machine from the same report, once, and never fails on it", async () => {
      const base = recorded({ result: "detected", detail: "dm-crypt" });
      const readInstallationReport = vi.fn(async () =>
        base.kind === "read"
          ? {
              ...base,
              report: {
                ...base.report,
                remoteProxy: {
                  checkedAt: "2026-12-07T10:00:00Z",
                  hold: null,
                  listener: "closed" as const,
                  verification: "unverified" as const,
                  verifiedAt: null,
                },
              },
            }
          : base,
      );
      const report = await diagnoseEkklesia(
        { ...options(), installationReportFile: "/run/ekklesia/installation-report.json" },
        dependencies({ readInstallationReport }),
      );
      expect(readInstallationReport).toHaveBeenCalledTimes(1);
      expect(check(report, "storage.encryption").status).toBe("pass");
      expect(check(report, "network.remote-proxy")).toMatchObject({
        status: "warning",
        summary: "Proxy on another machine: client address unverified; the listener stays closed",
      });
      expect(doctorExitCode(report)).toBe(0);
    });
  });

  describe("certificates.internal, from the installer's last reading of its certificates (ADR 0112 §8)", () => {
    const day = 86_400_000;
    function at(days: number): string {
      return `${new Date(Date.now() + days * day).toISOString().slice(0, 19)}Z`;
    }
    function recorded(caDays: number): InstallationReportReading {
      return {
        kind: "read",
        report: {
          certificates: {
            authority: {
              notAfter: at(caDays),
              notBefore: at(-100),
              rotation: "none",
              state: "valid",
            },
            inspectedAt: at(0),
            servers: [
              { id: "postgres", notAfter: at(700), notBefore: at(-100), state: "valid" },
              { id: "object-storage", notAfter: at(700), notBefore: at(-100), state: "valid" },
            ],
          },
          version: 1,
        },
      };
    }

    it("reads the report once for every check that uses it, and passes on valid certificates", async () => {
      const readInstallationReport = vi.fn(async () => recorded(3000));
      const report = await diagnoseEkklesia(
        { ...options(), installationReportFile: "/run/ekklesia/installation-report.json" },
        dependencies({ readInstallationReport }),
      );
      expect(readInstallationReport).toHaveBeenCalledTimes(1);
      expect(check(report, "certificates.internal").status).toBe("pass");
    });

    it("makes a CA with less than 3 months left NOT READY, and one with less than 12 months a warning", async () => {
      const soon = await diagnoseEkklesia(
        { ...options(), installationReportFile: "/run/ekklesia/installation-report.json" },
        dependencies({ readInstallationReport: vi.fn(async () => recorded(60)) }),
      );
      expect(check(soon, "certificates.internal").status).toBe("failure");
      expect(soon.result).toBe("not-ready");
      expect(doctorExitCode(soon)).toBe(1);

      const later = await diagnoseEkklesia(
        { ...options(), installationReportFile: "/run/ekklesia/installation-report.json" },
        dependencies({ readInstallationReport: vi.fn(async () => recorded(200)) }),
      );
      expect(check(later, "certificates.internal").status).toBe("warning");
      expect(later.result).not.toBe("not-ready");
    });

    it("is skipped without a report", async () => {
      const report = await diagnoseEkklesia(options(), dependencies());
      expect(check(report, "certificates.internal")).toMatchObject({
        status: "skipped",
        summary: "Internal certificates not recorded",
      });
    });

    it("reports a reader that fails unexpectedly as a warning, naming nothing it said", async () => {
      const report = await diagnoseEkklesia(
        { ...options(), installationReportFile: "/run/ekklesia/installation-report.json" },
        dependencies({
          readInstallationReport: vi.fn(async () => {
            throw new Error("EACCES: permission denied, open '/private/mount-5d2f/report.json'");
          }),
        }),
      );
      expect(check(report, "certificates.internal").status).toBe("warning");
      expect(JSON.stringify(report)).not.toContain("mount-5d2f");
    });
  });

  it("explains a protected-level refusal at discovery without naming the module's files", async () => {
    const report = await diagnoseEkklesia(
      options(),
      dependencies({
        discoverModules: vi.fn(async () => {
          throw new ModuleDiscoveryError([
            {
              code: "MODULE_PROTECTION_LEVEL_UNAVAILABLE",
              message: 'Permission people.notes.view is declared "sensitive".',
              moduleDirectory: "people-private-dir",
              moduleId: "people",
              path: "permissions.0.protection",
            },
          ]);
        }),
      }),
    );

    const discovery = check(report, "modules.discovery");
    expect(discovery.status).toBe("failure");
    expect(discovery.details).toEqual([
      "An installed module declares a protected level (sensitive or safeguarding), which this platform cannot use yet. Run pnpm modules:validate to see which.",
    ]);
    expect(JSON.stringify(report)).not.toContain("people-private-dir");
  });
});

describe("Ekklesia Doctor: module compatibility with the next release (Stage 2 plan task 2)", () => {
  const releasedSignage = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "packages/contracts/tests/fixtures/released-v9-signage-0.2.0.module.json",
  );
  async function installed(overrides: Record<string, unknown> = {}): Promise<DiscoveredModule> {
    const { readFile } = await import("node:fs/promises");
    const manifest = parseModuleManifest({
      ...(JSON.parse(await readFile(releasedSignage, "utf8")) as Record<string, unknown>),
      ...overrides,
    });
    return {
      contributions: [],
      directory: `/unpublished/${manifest.id}`,
      entrypoints: { server: `/unpublished/${manifest.id}/server.js` },
      manifest,
      manifestPath: `/unpublished/${manifest.id}/ekklesia.module.json`,
      packageName: `@test/${manifest.id}`,
    };
  }
  const at = (platformVersion: string): DoctorOptions => ({
    ...options(),
    moduleDiscovery: {
      moduleSdkVersion: platformVersion,
      modulesDirectory: "/unpublished",
      platformVersion,
    },
  });

  it("names the released Signage 0.2.0 as not supporting 0.3.0, and still passes", async () => {
    const signage = await installed();
    const report = await diagnoseEkklesia(
      at("0.2.10"),
      dependencies({ discoverModules: vi.fn(async () => Object.freeze([signage])) }),
    );
    expect(check(report, "modules.compatibility")).toEqual({
      details: [
        "signage 0.2.0 requires platform ^0.2.6, which excludes 0.3.0: install a release of signage that supports 0.3.0 before upgrading to it",
      ],
      id: "modules.compatibility",
      status: "pass",
      summary: "1 installed module does not support 0.3.0",
    });
  });

  it("passes quietly for a module that already supports the next minor", async () => {
    const signage = await installed({
      compatibility: { moduleSdk: ">=0.2.6 <0.4.0", platform: ">=0.2.6 <0.4.0" },
    });
    const report = await diagnoseEkklesia(
      at("0.2.10"),
      dependencies({ discoverModules: vi.fn(async () => Object.freeze([signage])) }),
    );
    expect(check(report, "modules.compatibility")).toMatchObject({
      details: ["1 module admits 0.3.0."],
      status: "pass",
      summary: "Every installed module supports 0.3.0",
    });
  });

  it("names a manifest 9 range that claims platforms too old to read manifest 9", async () => {
    const wide = await installed({ compatibility: { moduleSdk: "^0.2.0", platform: "^0.2.0" } });
    const report = await diagnoseEkklesia(
      at("0.2.10"),
      dependencies({ discoverModules: vi.fn(async () => Object.freeze([wide])) }),
    );
    expect(check(report, "modules.compatibility").details).toContain(
      "signage 0.2.0 declares platform ^0.2.0, but manifest version 9 is read only from 0.2.6",
    );
  });

  it("explains a module that does not support the running platform, naming no path", async () => {
    const report = await diagnoseEkklesia(
      at("0.3.0"),
      dependencies({
        discoverModules: vi.fn(async () => {
          throw new ModuleDiscoveryError([
            {
              code: "MODULE_PLATFORM_INCOMPATIBLE",
              message:
                "signage 0.2.0 (manifest version 9) requires platform ^0.2.6; this platform is 0.3.0.",
              moduleDirectory: "signage-private-dir",
              moduleId: "signage",
              path: "compatibility.platform",
            },
          ]);
        }),
      }),
    );
    expect(check(report, "modules.discovery")).toMatchObject({
      details: [
        "An installed module does not support this platform version, so the platform cannot start. Run pnpm modules:validate to see which and what it requires, then install a compatible release of it or remove it from module storage (its data is kept). Disabling it does not help.",
      ],
      status: "failure",
    });
    expect(check(report, "modules.compatibility").status).toBe("skipped");
    expect(JSON.stringify(report)).not.toContain("signage-private-dir");
  });
});

describe("permissions.review (task 19d, ADR 0097 design §10)", () => {
  const databaseUrl = "postgresql://not-rendered.invalid/ekklesia";
  const waiting = (permission: string, kind: "dormant" | "returned" | "expansion") =>
    ({
      hostActions: kind === "returned" ? ["reactivate"] : [],
      kind,
      moduleId: permission.split(".")[0] ?? null,
      permission,
    }) as never;

  /** A manifest-10 module declaring one scope type, so installed and running types differ. */
  function scopedModule(id: string): DiscoveredModule {
    const base = discoveredModule(id);
    return {
      ...base,
      manifest: {
        ...base.manifest,
        manifestVersion: 10,
        scopeTypes: [{ description: `One ${id}.`, id: `${id}.area`, name: `${id} area` }],
      } as unknown as ModuleManifest,
    };
  }

  it("passes with information whenever the records are read, and never changes readiness", async () => {
    const quiet = await diagnoseEkklesia(options(databaseUrl), dependencies());
    const busy = await diagnoseEkklesia(
      options(databaseUrl),
      dependencies({
        readPermissionReview: vi.fn(async () =>
          Object.freeze([
            waiting("example.boards.edit", "dormant"),
            waiting("signage.publish", "returned"),
            waiting("example.boards.view", "expansion"),
          ]),
        ),
      }),
    );
    expect(check(quiet, "permissions.review")).toMatchObject({
      status: "pass",
      summary: "Permission review: nothing waiting",
    });
    expect(check(busy, "permissions.review")).toMatchObject({
      status: "pass",
      summary: "Permission review: 3 waiting (information only)",
    });
    // An intended removal is not a fault: the result is exactly what it is with nothing waiting.
    expect(busy.result).toBe(quiet.result);
    expect(doctorExitCode(busy)).toBe(doctorExitCode(quiet));
    expect(busy.checks.filter((entry) => entry.id !== "permissions.review")).toEqual(
      quiet.checks.filter((entry) => entry.id !== "permissions.review"),
    );
  });

  it("is skipped, sanitized, when the records can't be read: never a pass, and never zero", async () => {
    const report = await diagnoseEkklesia(
      options(databaseUrl),
      dependencies({
        readPermissionReview: vi.fn(async () => {
          throw new Error(
            'select * from "ekklesia_core_permission_record" failed for postgresql://user:secret@db/x',
          );
        }),
      }),
    );
    const review = check(report, "permissions.review");
    expect(review).toEqual({
      details: [
        "The permission records could not be read safely, so what waits for review is unknown.",
      ],
      id: "permissions.review",
      status: "skipped",
      summary: "Permission review skipped",
    });
    expect(JSON.stringify(review)).not.toMatch(/select|secret|postgresql|ekklesia_core/iu);
    const quiet = await diagnoseEkklesia(options(databaseUrl), dependencies());
    expect(report.result).toBe(quiet.result);
  });

  it("reads nothing without a database connection", async () => {
    const readPermissionReview = vi.fn(async () => Object.freeze([]));
    const report = await diagnoseEkklesia(options(), dependencies({ readPermissionReview }));
    expect(readPermissionReview).not.toHaveBeenCalled();
    expect(check(report, "permissions.review")).toMatchObject({
      details: ["A successful PostgreSQL connection is required."],
      status: "skipped",
    });
  });

  it("computes the review against the API's own input: every installed module, and the running ones' scope types", async () => {
    const readPermissionReview = vi.fn(async () => Object.freeze([]));
    const modules = [scopedModule("boards"), scopedModule("rooms")];
    await diagnoseEkklesia(
      options(databaseUrl),
      dependencies({
        discoverModules: vi.fn(async () => Object.freeze(modules)),
        readModuleLifecycle: vi.fn(async () =>
          Object.freeze({ modules: Object.freeze([{ enabled: false, moduleId: "rooms" }]) }),
        ),
        readPermissionReview,
      }),
    );
    expect(readPermissionReview).toHaveBeenCalledOnce();
    const [url, pool, input] = readPermissionReview.mock.calls[0] as unknown as [
      string,
      { readonly transport: unknown },
      {
        readonly observed: unknown;
        readonly installedModules: ReadonlySet<string>;
        readonly scopeTypeOwners: ReadonlySet<string>;
        readonly declaredScopeTypes: ReadonlySet<string>;
      },
    ];
    expect(url).toBe(databaseUrl);
    expect(pool.transport).toBeDefined();
    expect(input.observed).toEqual(composeObservedPermissions(modules));
    expect([...input.installedModules].sort()).toEqual(
      modules.map((module) => module.manifest.id).sort(),
    );
    // Installed, enabled or not, own their types; only the running module's are declared.
    expect([...input.scopeTypeOwners].sort()).toEqual(["boards.area", "rooms.area"]);
    expect([...input.declaredScopeTypes]).toEqual(["boards.area"]);
  });

  it("is skipped when module discovery fails, as every database check is, and reads nothing", async () => {
    const readPermissionReview = vi.fn(async () => Object.freeze([]));
    const report = await diagnoseEkklesia(
      options(databaseUrl),
      dependencies({
        discoverModules: vi.fn(async () => {
          throw new ModuleDiscoveryError("MODULE_DISCOVERY_FAILED" as never);
        }),
        readPermissionReview,
      }),
    );
    expect(readPermissionReview).not.toHaveBeenCalled();
    expect(check(report, "permissions.review").status).toBe("skipped");
  });

  it("links on an explicit, accepted Dashboard origin, and relatively otherwise, split origins included", async () => {
    const identity = {
      baseUrl: "https://api.example.org",
      environment: "production" as const,
      secret: "correct-horse-battery-staple-0123456789",
      trustedOrigins: ["https://dash.example.org"],
    };
    const services = () =>
      dependencies({
        readPermissionReview: vi.fn(async () =>
          Object.freeze([waiting("example.boards.edit", "dormant")]),
        ),
      });
    const line = async (identityConfiguration: DoctorOptions["identityConfiguration"]) =>
      check(
        await diagnoseEkklesia({ ...options(databaseUrl), identityConfiguration }, services()),
        "permissions.review",
      ).details[1];
    expect(await line({ ...identity, dashboardOrigin: "https://dash.example.org" })).toMatch(
      / — https:\/\/dash\.example\.org\/settings\/access\/review\/example\.boards\.edit$/u,
    );
    // Not configured: never the API's base URL, which the identity configuration defaults it to.
    expect(await line(identity)).toMatch(/ — \/settings\/access\/review\/example\.boards\.edit$/u);
    expect(await line(identity)).not.toContain("api.example.org");
    // Configured but not accepted by the API: relative too, and identity reports the fault itself.
    expect(await line({ ...identity, dashboardOrigin: "https://elsewhere.example.org" })).toMatch(
      / — \/settings\/access\/review\/example\.boards\.edit$/u,
    );
    expect(await line(undefined)).toMatch(/ — \/settings\/access\/review\/example\.boards\.edit$/u);
  });
});
