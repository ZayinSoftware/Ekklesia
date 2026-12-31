import { afterEach, describe, expect, it } from "vitest";
import {
  buildIdentity,
  type DoctorDependencies,
  diagnoseEkklesia,
  formatDoctorReport,
  RENDERED_DOCTOR_CHECK_IDS,
} from "../src/diagnostics/index.js";
import type { MigrationDatabase } from "../src/migrations/index.js";
import type { ModuleMigrationAggregate, ModuleSchemaAggregate } from "../src/modules/index.js";
import { composePlatformPermissionRegistry } from "../src/modules/permissions.js";

const originalNoColor = process.env.NO_COLOR;

afterEach(() => {
  if (originalNoColor === undefined) {
    delete process.env.NO_COLOR;
  } else {
    process.env.NO_COLOR = originalNoColor;
  }
});

function zeroSchemaAggregate(): ModuleSchemaAggregate {
  return Object.freeze({
    discoveredModules: Object.freeze([]),
    drizzleSchema: Object.freeze({}),
    modules: Object.freeze([]),
    tables: Object.freeze([]),
  });
}

function zeroMigrationAggregate(): ModuleMigrationAggregate {
  return Object.freeze({
    discoveredModules: Object.freeze([]),
    migrations: Object.freeze([]),
    modules: Object.freeze([]),
  });
}

function noConfigurationDependencies(): DoctorDependencies {
  return {
    composePermissions: composePlatformPermissionRegistry,
    checkModuleSignIns: async () => {
      throw new Error("no module may sign in");
    },
    createMigrationDatabase: () => {
      throw new Error("database must not be constructed");
    },
    discoverMigrations: async () => zeroMigrationAggregate(),
    discoverModules: async () => Object.freeze([]),
    discoverSchemas: async () => zeroSchemaAggregate(),
    planMigrations: async () => {
      throw new Error("database must not be planned");
    },
    probeMail: async () => {
      throw new Error("mail must not be probed");
    },
    probeStorage: async () => {
      throw new Error("storage must not be probed");
    },
    readModuleConfiguration: async () => {
      throw new Error("module configuration must not be read");
    },
    readModuleInventory: async () => {
      throw new Error("the module inventory must not be read");
    },
    readModuleLifecycle: async () => {
      throw new Error("module lifecycle configuration must not be read");
    },
    readDatabaseRoles: async () => {
      throw new Error("the database's roles must not be read");
    },
    readEncryption: async () => {
      throw new Error("encryption must not be read");
    },
    readSecurityAudit: async () => {
      throw new Error("the security audit must not be read");
    },
    readEventLog: async () => {
      throw new Error("the event log must not be read");
    },
    readAccountIdentifiers: async () => {
      throw new Error("the Account identifiers must not be read");
    },
    readPermissionReview: async () => {
      throw new Error("the permission records must not be read");
    },
    runtimeSatisfies: () => true,
  };
}

describe("Ekklesia Doctor terminal report", () => {
  it("renders the real zero-module and no-database shape exactly", async () => {
    const report = await diagnoseEkklesia(
      {
        coreMigrationsDirectory: "/not-rendered/core/drizzle",
        moduleDiscovery: {
          moduleSdkVersion: "0.1.0",
          modulesDirectory: "/not-rendered/modules",
          platformVersion: "0.1.0",
        },
        runtimeRange: ">=24.11.0 <25",
        runtimeVersion: "24.15.0",
        build: buildIdentity("0.1.0", "a".repeat(40)),
      },
      noConfigurationDependencies(),
    );

    expect(formatDoctorReport(report).join("\n")).toBe(`Ekklesia Doctor

Platform
  ✓ Release 0.1.0
    Platform version 0.1.0, revision aaaaaaaaaaaa.
  ✓ Runtime version supported
    Active Node.js satisfies the declared supported range.
  ○ Updates not reported

Modules
  ✓ Module discovery complete
    0 modules installed
  ✓ Dependency graph valid
    Dependency order is empty.
  ✓ No installed module limits an upgrade to 0.2.0
    0 modules installed.
  ✓ Permission registry composed
    11 permissions registered
    Core: 11 classified permissions (11 internal)
  ○ Module lifecycle skipped
    DATABASE_URL is not configured.
  ○ Module configuration skipped
    DATABASE_URL is not configured.

Data definitions
  ✓ Schemas validated
    0 modules · 0 tables
  ✓ Migrations validated
    0 migrations · checksums valid

PostgreSQL
  ✓ Database TLS verified
    TLS required with certificate and hostname verification.
  ○ Connection check skipped
    DATABASE_URL is not configured.
  ○ Migration plan skipped
    A validated migration inventory and configured PostgreSQL connection are required.
  ○ Database encoding skipped
    A successful PostgreSQL connection is required.

Database roles
  ○ Database roles skipped
    A successful PostgreSQL connection is required.
  ○ Modules' database logins skipped
    A successful PostgreSQL connection is required.
  ○ Database privileges skipped
    A successful PostgreSQL connection is required.
  ○ Owner-rights objects skipped
    A successful PostgreSQL connection is required.

Identity
  ○ Identity configuration skipped
    Core identity schema defines 4 tables (ekklesia_core_account, ekklesia_core_session, ekklesia_core_user, ekklesia_core_verification).
    Identity runtime configuration (signing key, base URL, trusted origins) is not set.
  ✓ Direct client-address mode
    Trusts only the actual immediate socket peer for rate limiting; no forwarded header is trusted.
    Checked: the environment Doctor runs with. In the reference deployment \`migrate\` is given the API's client-address values; a running API's own value is shown by \`docker compose exec api printenv EKKLESIA_CLIENT_ADDRESS_MODE\`.
  ✓ Common-password list intact
    1,000,000 entries, exactly the list this release pins (Pwned Passwords (Have I Been Pwned), SHA-1 range data, walked 2026-11-30).
    Checked offline: nothing is fetched to check a password against it.
  ✓ Breach check off
    The default: nothing about a password leaves this installation (ADR 0101 §6). The local policy always applies.
  ○ Account identifiers skipped
    A successful PostgreSQL connection is required.

Object storage
  ○ Object storage not configured
    No S3_ENDPOINT is set. This is a complete deployment unless a module requires storage.
  ✓ No module requires object storage
    0 modules declare a logical storage bucket.

Outbound email
  ○ Outbound email not configured
    No EKKLESIA_SMTP_HOST is set. The platform runs and the bootstrap owner can sign in, but email verification and account recovery cannot deliver.

Proxy on another machine
  ○ Proxy on another machine not recorded
    No installation report is configured (EKKLESIA_INSTALLATION_REPORT_FILE).

Managed proxy
  ○ Managed proxy not recorded
    No installation report is configured (EKKLESIA_INSTALLATION_REPORT_FILE).

Security
  ○ Encryption not checked
    A successful PostgreSQL connection is required.
    Protected levels (sensitive, safeguarding) cannot be used while the platform owner role exists. Modules that declare one are refused.
  ○ Root key not checked
    A successful PostgreSQL connection is required.
  ○ Encryption keys not checked
    A successful PostgreSQL connection is required.
  ○ Recovery kit not checked
    A successful PostgreSQL connection is required.
  ○ Storage encryption not recorded
    No installation report is configured (EKKLESIA_INSTALLATION_REPORT_FILE). The installer writes one when it inspects the host; a manual deployment has none.
    Doctor does not examine the host's storage itself.

Backups
  ○ Backup storage not recorded
    No installation report is configured (EKKLESIA_INSTALLATION_REPORT_FILE). The installer writes one with the backup destination it configured; a manual deployment has none.
  ○ Backup runs not recorded
    No installation report is configured (EKKLESIA_INSTALLATION_REPORT_FILE). The installer writes one with every backup run it makes; a manual deployment has none.

Certificates
  ○ Internal certificates not recorded
    No installation report is configured (EKKLESIA_INSTALLATION_REPORT_FILE). The installer records its certificates there; a manual deployment manages its own.
  ○ Public certificates not recorded
    No installation report is configured (EKKLESIA_INSTALLATION_REPORT_FILE).

Security audit
  ○ Security audit skipped
    A successful PostgreSQL connection is required.
  ○ Audit protections skipped
    A successful PostgreSQL connection is required.
  ○ Audit sealing skipped
    A successful PostgreSQL connection is required.
  ○ Audit chain skipped
    A successful PostgreSQL connection is required.
  ○ Audit checkpoints skipped
    A successful PostgreSQL connection is required.
  ○ Audit anchors skipped
    A successful PostgreSQL connection is required.
  ○ Audit privileges skipped
    A successful PostgreSQL connection is required.
  ○ Audit worker skipped
    A successful PostgreSQL connection is required.
  ○ Module inventory not checked
    A successful PostgreSQL connection is required.

Account events
  ○ Event log skipped
    A successful PostgreSQL connection is required.
  ○ Event delivery skipped
    A successful PostgreSQL connection is required.

Permission review
  ○ Permission review skipped
    A successful PostgreSQL connection is required.

Result: READY WITH WARNINGS`);
  });

  it("renders every check the report contains, so none can silently affect the result", async () => {
    const report = await diagnoseEkklesia(
      {
        coreMigrationsDirectory: "/not-rendered/core/drizzle",
        moduleDiscovery: {
          moduleSdkVersion: "0.1.0",
          modulesDirectory: "/not-rendered/modules",
          platformVersion: "0.1.0",
        },
        runtimeRange: ">=24.11.0 <25",
        runtimeVersion: "24.15.0",
      },
      noConfigurationDependencies(),
    );

    // `outbound-email.configuration` was computed, counted toward the overall result, and never
    // printed — so a rejected SMTP setting turned an operator's report NOT READY with nothing on
    // screen saying why. Asserting the two sets against each other is what keeps a future check
    // from repeating it.
    expect([...RENDERED_DOCTOR_CHECK_IDS].sort()).toEqual(
      report.checks.map((entry) => entry.id).sort(),
    );
    expect(new Set(RENDERED_DOCTOR_CHECK_IDS).size).toBe(RENDERED_DOCTOR_CHECK_IDS.length);
  });

  it("does not depend on NO_COLOR or terminal interactivity", async () => {
    const report = await diagnoseEkklesia(
      {
        coreMigrationsDirectory: "/not-rendered/core/drizzle",
        moduleDiscovery: {
          moduleSdkVersion: "0.1.0",
          modulesDirectory: "/not-rendered/modules",
          platformVersion: "0.1.0",
        },
        runtimeRange: ">=24.11.0 <25",
        runtimeVersion: "24.15.0",
      },
      noConfigurationDependencies(),
    );
    const baseline = formatDoctorReport(report);
    const originalIsTtyDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");

    try {
      process.env.NO_COLOR = "1";
      Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
      const interactiveWithoutColor = formatDoctorReport(report);
      process.env.NO_COLOR = "";
      Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: false });
      const nonInteractive = formatDoctorReport(report);

      expect(interactiveWithoutColor).toEqual(baseline);
      expect(nonInteractive).toEqual(baseline);
      expect(interactiveWithoutColor.some((line) => line.includes("\u001B"))).toBe(false);
      expect(Object.isFrozen(interactiveWithoutColor)).toBe(true);
    } finally {
      if (originalIsTtyDescriptor) {
        Object.defineProperty(process.stdout, "isTTY", originalIsTtyDescriptor);
      } else {
        delete (process.stdout as { isTTY?: boolean }).isTTY;
      }
    }
  });

  it("never renders secrets from a hostile database exception", async () => {
    const hostile =
      "postgresql://admin:secret@host.invalid/db SELECT password FROM users /home/me/.env";
    const database = Object.freeze({}) as MigrationDatabase;
    const dependencies: DoctorDependencies = {
      ...noConfigurationDependencies(),
      createMigrationDatabase: () => database,
      planMigrations: async () => {
        throw new Error(hostile);
      },
    };
    const report = await diagnoseEkklesia(
      {
        databaseUrl: "postgresql://another:secret@host.invalid/db",
        coreMigrationsDirectory: "/not-rendered/core/drizzle",
        moduleDiscovery: {
          moduleSdkVersion: "0.1.0",
          modulesDirectory: "/not-rendered/modules",
          platformVersion: "0.1.0",
        },
        runtimeRange: ">=24.11.0 <25",
        runtimeVersion: "24.15.0",
      },
      dependencies,
    );
    const output = formatDoctorReport(report).join("\n");

    for (const forbidden of [
      "admin",
      "secret",
      "host.invalid",
      "SELECT",
      // The hostile message's own fragment. The report may say "password" itself (the
      // common-password list's check, ADR 0101 §4), but never this.
      "password FROM",
      "/home/me",
      "postgresql://",
    ]) {
      expect(output).not.toContain(forbidden);
    }
  });
});
