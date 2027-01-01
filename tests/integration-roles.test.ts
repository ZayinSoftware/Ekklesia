import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The PostgreSQL integration suites run as the roles an installation runs as (ADR 0084, phase P1a):
 * migrations as the owner role, everything else as the runtime role. A suite that passed only
 * because it still connected as the cluster's superuser would hide exactly the privilege a runtime
 * path is missing, so this test holds the arrangement in place:
 *
 * - every suite is classified below, and a new suite cannot be added without a classification;
 * - a runtime suite uses the restricted harness and proves, at run time, that its connection is a
 *   restricted runtime role (`assertRestrictedRuntime`);
 * - only the harness, the integration script, and the suites named as exceptions, each with its
 *   reason, ever name the administrator's variable;
 * - the historical upgrade suites (phase P1b) are runtime suites too: the harness restores the old
 *   installation with the administrator's authority, but the upgraded Core runs as the roles;
 * - the API's copy of the harness stays identical to Core's apart from its imports.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative: string) => readFile(path.join(root, relative), "utf8");

type Classification =
  | { readonly kind: "runtime" }
  | { readonly kind: "owner"; readonly reason: string }
  | { readonly kind: "single-role"; readonly reason: string }
  | { readonly kind: "no-database"; readonly reason: string };

const runtime = { kind: "runtime" } as const;

const suites: Readonly<Record<string, Classification>> = {
  "core/tests/postgres-migration.integration.ts": {
    kind: "owner",
    reason: "The migration runner's own mechanics; every migration connects as the owner role.",
  },
  "core/tests/migration-runner-safety.integration.ts": {
    kind: "owner",
    reason:
      "The migration runner's safety checks (ADR 0084 P3); every migration connects as the owner role.",
  },
  "core/tests/database-roles.integration.ts": runtime,
  "core/tests/database-conversion.integration.ts": runtime,
  "core/tests/database-pool.integration.ts": runtime,
  "core/tests/database-tls.integration.ts": {
    kind: "single-role",
    reason:
      "Transport only: the connection is refused at the TLS handshake, before any role matters.",
  },
  "core/tests/authorization-store.integration.ts": runtime,
  "core/tests/authorization-bootstrap.integration.ts": runtime,
  "core/tests/security-audit.integration.ts": runtime,
  "core/tests/security-audit-capture.integration.ts": runtime,
  "core/tests/device-module-capture.integration.ts": runtime,
  "core/tests/rooms-and-device-names.integration.ts": runtime,
  "core/tests/role-permission-records.integration.ts": runtime,
  "core/tests/suspended-permissions.integration.ts": runtime,
  "core/tests/access-inspection.integration.ts": runtime,
  "core/tests/permission-review.integration.ts": runtime,
  "core/tests/authorization-facts.integration.ts": runtime,
  "core/tests/account-status.integration.ts": runtime,
  "core/tests/account-recovery.integration.ts": runtime,
  "core/tests/owner-password-reset.integration.ts": runtime,
  "core/tests/kept-session.integration.ts": runtime,
  "core/tests/platform-update-audit.integration.ts": runtime,
  "core/tests/account-directory.integration.ts": runtime,
  "core/tests/account-audit-identifiers.integration.ts": runtime,
  "core/tests/account-identifier-alignment.integration.ts": runtime,
  "core/tests/account-identifier-diagnosis.integration.ts": runtime,
  "core/tests/account-identifier-restore.integration.ts": runtime,
  "core/tests/backup-role.integration.ts": runtime,
  "core/tests/host-commands-exact.integration.ts": runtime,
  "core/tests/permission-recovery.integration.ts": runtime,
  "core/tests/relationship-grants.integration.ts": runtime,
  "core/tests/module-transaction-functions.integration.ts": runtime,
  "core/tests/module-logins.integration.ts": runtime,
  "core/tests/module-migrations-as-module.integration.ts": runtime,
  "core/tests/earlier-release-0017.integration.ts": runtime,
  "core/tests/earlier-release-0018.integration.ts": runtime,
  "core/tests/earlier-release-0019.integration.ts": runtime,
  "core/tests/earlier-release-0020.integration.ts": runtime,
  "core/tests/earlier-release-0021.integration.ts": runtime,
  "core/tests/earlier-release-0022.integration.ts": runtime,
  "core/tests/earlier-release-0023.integration.ts": runtime,
  "core/tests/earlier-release-0024.integration.ts": runtime,
  "core/tests/earlier-release-0025.integration.ts": runtime,
  "core/tests/earlier-release-0029.integration.ts": runtime,
  "core/tests/earlier-release-0032.integration.ts": runtime,
  "core/tests/earlier-release-account-reads.integration.ts": runtime,
  "core/tests/earlier-release-management-restored.integration.ts": runtime,
  "core/tests/security-audit-integrity.integration.ts": runtime,
  "core/tests/security-audit-checkpoints.integration.ts": runtime,
  "core/tests/security-audit-privileges.integration.ts": runtime,
  "core/tests/security-audit-worker.integration.ts": runtime,
  "core/tests/security-audit-restore.integration.ts": runtime,
  "core/tests/security-audit-suspect-key.integration.ts": runtime,
  "core/tests/dashboard-store.integration.ts": runtime,
  "core/tests/account-store.integration.ts": runtime,
  "core/tests/installation-store.integration.ts": runtime,
  "core/tests/encryption-keys.integration.ts": runtime,
  "core/tests/module-lifecycle-store.integration.ts": runtime,
  "core/tests/module-configuration-store.integration.ts": runtime,
  "core/tests/mail-transitions.integration.ts": runtime,
  "core/tests/module-storage.integration.ts": {
    kind: "no-database",
    reason: "Object storage only.",
  },
  "core/tests/module-storage-traversal.integration.ts": {
    kind: "no-database",
    reason: "Object storage only.",
  },
  "core/tests/backup-storage-roundtrip.integration.ts": {
    kind: "no-database",
    reason: "Object storage only.",
  },
  "core/tests/module-delivery.integration.ts": {
    kind: "no-database",
    reason: "Object storage only.",
  },
  "core/tests/module-database-abi.integration.ts": runtime,
  "core/tests/module-tables.integration.ts": {
    kind: "single-role",
    reason:
      "The host's own script (ADR 0143), on a server of its own that it reaches as the installer does, over the container's socket.",
  },
  "core/tests/identity-transaction-adapter.integration.ts": runtime,
  "core/tests/snapshot-reader.integration.ts": runtime,
  "core/tests/snapshot-reader-functions.integration.ts": runtime,
  "core/tests/event-log.integration.ts": runtime,
  "core/tests/event-delivery-transitions.integration.ts": runtime,
  "core/tests/event-dispatcher.integration.ts": runtime,
  "core/tests/event-template.integration.ts": runtime,
  "core/tests/event-restore.integration.ts": runtime,
  "apps/api/tests/api-http.integration.ts": runtime,
  "apps/api/tests/initial-owner.integration.ts": runtime,
  "apps/api/tests/owner-password-reset.integration.ts": runtime,
  "apps/api/tests/device-pairing.integration.ts": runtime,
  "apps/api/tests/email-verification.integration.ts": runtime,
  "apps/api/tests/installation-mail.integration.ts": runtime,
  "apps/api/tests/installation-http.integration.ts": runtime,
  "apps/api/tests/encryption-startup.integration.ts": runtime,
  "apps/api/tests/auth-audit.integration.ts": runtime,
  "apps/api/tests/password-policy.integration.ts": runtime,
  "apps/api/tests/recovery-credentials.integration.ts": runtime,
  "apps/api/tests/identity-upgrade-compatibility.integration.ts": runtime,
  "apps/api/tests/upgrade-0.2.8.integration.ts": runtime,
  "apps/api/tests/permission-records-startup.integration.ts": runtime,
  "apps/api/tests/module-start-failure.integration.ts": runtime,
  "apps/api/tests/module-changes-undecided.integration.ts": runtime,
  "apps/api/tests/module-scoped-routes.integration.ts": runtime,
  "apps/api/tests/module-relationship-grants.integration.ts": runtime,
  "apps/api/tests/scoped-delegation.integration.ts": runtime,
  "core/tests/scoped-management.integration.ts": runtime,
  "core/tests/management-recovery-impact.integration.ts": runtime,
  "core/tests/cross-module-scope-types.integration.ts": runtime,
  "apps/api/tests/database-roles-conversion.integration.ts": runtime,
  "apps/api/tests/module-compatibility.integration.ts": runtime,
  "apps/api/tests/module-database.integration.ts": runtime,
};

const ADMIN_VARIABLE = "EKKLESIA_TEST_POSTGRES_ADMIN_URL";

async function configuredSuites(): Promise<string[]> {
  const config = await read("vitest.migrations.integration.config.ts");
  return [...config.matchAll(/"([^"]+\.integration\.ts)"/gu)].map((match) => match[1] as string);
}

describe("PostgreSQL integration suites under the owner and runtime roles (ADR 0084, P1a)", () => {
  it("classifies every configured suite, and configures every classified one", async () => {
    expect((await configuredSuites()).sort()).toEqual(Object.keys(suites).sort());
  });

  it("runs every runtime suite through the restricted harness, which proves its role at run time", async () => {
    for (const [suite, classification] of Object.entries(suites)) {
      const source = await read(suite);
      if (classification.kind === "runtime") {
        // Directly, or through the event dispatcher's harness, which itself proves the role.
        const harness = source.includes("./support/event-installation.js")
          ? await read("core/tests/support/event-installation.ts")
          : source;
        expect(harness, suite).toMatch(/\.\/(support\/)?restricted-database\.js/u);
        expect(harness, suite).toMatch(/assertRestrictedRuntime\(/u);
      }
      if (classification.kind === "owner") {
        expect(source, suite).toContain(".ownerUrl");
      }
    }
  });

  it("names the administrator's variable only in the harness, the script, and the stated exceptions", async () => {
    const allowed = new Set([
      "core/tests/support/restricted-database.ts",
      "apps/api/tests/support/restricted-database.ts",
      ...Object.entries(suites)
        .filter(([, classification]) => classification.kind === "single-role")
        .map(([suite]) => suite),
    ]);
    for (const suite of Object.keys(suites)) {
      if (!allowed.has(suite)) {
        expect(await read(suite), suite).not.toContain(ADMIN_VARIABLE);
      }
    }
    expect(await read("scripts/test-migrations-integration.sh")).toContain(`${ADMIN_VARIABLE}=`);
    expect(await read("scripts/test-migrations-integration.sh")).not.toContain(
      "EKKLESIA_MIGRATION_TEST_DATABASE_URL",
    );
  });

  it("keeps the API's harness identical to Core's apart from imports and its opening note", async () => {
    const strip = (source: string) =>
      source
        .replace(/^import[\s\S]*?;\n(?=\n)/mu, "")
        .replace(/^\/\*\*\n \* The API integration suites' copy[\s\S]*?\n \*\n/mu, "/**\n");
    const core = strip(await read("core/tests/support/restricted-database.ts"));
    const api = strip(await read("apps/api/tests/support/restricted-database.ts"));
    expect(api.slice(api.indexOf("/**"))).toBe(core.slice(core.indexOf("/**")));
  });
});
