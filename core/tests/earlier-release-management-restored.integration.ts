import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { EkklesiaUserId, PermissionId } from "@ekklesia/contracts";
import { createUserActor, parsePermissionId } from "@ekklesia/contracts";
import { Client, type Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { checkSecurityAuditIntegrity, verifySecurityAudit } from "../src/audit/index.js";
import {
  resolveSecurityAuditStore,
  SECURITY_AUDIT_SEALER_IDENTITY,
  SECURITY_AUDIT_SEALER_LOCK_KEY,
  sealSecurityAudit,
} from "../src/audit/sealer.js";
import {
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_PERMISSION_DECLARATIONS,
  createAuthorizationDrizzleView,
  createAuthorizationStore,
  normalizedSet,
  type ObservedPermission,
  reactivatePermissionRecords,
  reconcilePermissionRecords,
} from "../src/authorization/index.js";
import {
  createValidatedPostgresClient,
  createValidatedPostgresPool,
} from "../src/database/index.js";
import { claimSnapshotReader } from "../src/events/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
  sealerUrlFor,
} from "./support/restricted-database.js";

/**
 * This release's new audit action and held permissions (ADR 0095 §3; review of #254) against the
 * release before it, which shares this release's migrations: the earlier release's own built code,
 * loaded from `EKKLESIA_EARLIER_CORE_DIST` (its `core/dist`), seals and verifies a chain this release
 * wrote, with a `permission.management.restored` record and a held permission's records in it, and
 * its start keeps the held type pending. No migration exists for the absence of one to prove
 * anything: this proves the earlier verifier, sealer, and protection check read the records.
 * Skipped when the variable is unset; run it by building the earlier commit in a worktree
 * (docs/development/security-audit.md, *Upgrade and rollback*).
 */

const earlier = process.env.EKKLESIA_EARLIER_CORE_DIST;
/**
 * Historical since migration 0023 (ADR 0096 §9): this suite's earlier build had every Core migration
 * this release had, and this release's permission-record code now needs 0023, which that build does
 * not know. So it skips itself here. `pnpm test:historical-compatibility` runs it as it was: from the
 * last `main` before 0023 (`0d8fd13`), against a build of `9f52c9b`
 * (scripts/historical-compatibility.sh). `earlier-release-0023.integration.ts` is the current
 * earlier-release evidence.
 */
const historical = existsSync(
  fileURLToPath(new URL("../drizzle/0023_relationship_grants.sql", import.meta.url)),
);
/**
 * The earlier build this test is about: a release with migration 0022 and without this release's
 * restoration record. `EKKLESIA_EARLIER_CORE_DIST` names one build, so each earlier-release test
 * runs only against the build it was written for.
 */
const earlierFits =
  earlier !== undefined &&
  existsSync(path.join(earlier, "..", "drizzle", "0022_permission_declaration_accept.sql")) &&
  !existsSync(path.join(earlier, "authorization", "management-restoration.js")) &&
  !historical;
const here = path.dirname(fileURLToPath(import.meta.url));
const tracked = new Set<string>();

// biome-ignore lint/suspicious/noExplicitAny: the earlier release's modules are loaded at run time
type Loaded = Record<string, any>;
const load = async (relative: string): Promise<Loaded> =>
  (await import(pathToFileURL(path.join(earlier ?? "", relative)).href)) as Loaded;

afterAll(async () => {
  for (const name of tracked) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

async function query<T>(url: string, text: string, values: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function seal(
  pool: Pool,
  sealerUrl: string,
  modules: {
    readonly sealSecurityAudit: Loaded["sealSecurityAudit"];
    readonly claim: Loaded["claimSnapshotReader"];
    readonly resolve: Loaded["resolveSecurityAuditStore"];
    readonly identity: unknown;
    readonly key: unknown;
    readonly clientFor: (url: string) => Client;
  },
): Promise<unknown> {
  const store = await modules.resolve(pool);
  const claim = await modules.claim({
    connect: async () => {
      const client = modules.clientFor(sealerUrl);
      await client.connect();
      return client;
    },
    cursor: store.cursor,
    identity: modules.identity,
    key: modules.key,
    kind: "audit-sealer",
  });
  if (claim === undefined) {
    return { status: "not-claimed" };
  }
  try {
    const sealer = new (await import("pg")).Pool({ connectionString: sealerUrl });
    try {
      return await modules.sealSecurityAudit({ claim, pool: sealer, store });
    } catch (error) {
      return { error: (error as { code?: string }).code ?? "error" };
    } finally {
      await sealer.end();
    }
  } finally {
    await claim.release();
  }
}

const P = (id: string): PermissionId => parsePermissionId(id);
const READ = P("people.read");
const EXTRA = P("people.extra");
const sam = "u_sam" as EkklesiaUserId;
const team = new Set(["people.team"]);

const core: readonly ObservedPermission[] = CORE_PERMISSION_DECLARATIONS.map((declaration) => ({
  declaration: {
    baseline: declaration.baseline,
    description: declaration.description,
    implies: [],
    moduleVersion: null,
    scopes: [],
  },
  moduleId: null,
  permissionId: declaration.id,
}));
const people = (ids: readonly PermissionId[]): readonly ObservedPermission[] => [
  ...core,
  ...ids.map((permissionId) => ({
    declaration: {
      baseline: "restricted" as const,
      description: `${permissionId}.`,
      implies: [],
      moduleVersion: "1.0.0",
      scopes: normalizedSet(["people.team"]),
    },
    moduleId: "people",
    permissionId,
  })),
];

describe.skipIf(!earlierFits)(
  "the release before against this release's restoration and held records",
  () => {
    it("seals and verifies them, keeps the held type pending at its start, and this release continues", async () => {
      const report: Record<string, unknown> = {};
      const name = `ekk_earlierrestored_${process.pid}_${randomBytes(3).toString("hex")}`;
      tracked.add(name);
      const url = (await createRestrictedDatabase(name)).runtimeUrl;
      const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-earlier-restored-"));
      try {
        await applyModuleMigrations({
          aggregate: await discoverAllMigrations({
            coreMigrationsDirectory: path.join(here, "..", "drizzle"),
            moduleDiscovery: {
              moduleSdkVersion: "0.1.0",
              modulesDirectory: modules,
              platformVersion: "0.1.0",
            },
          }),
          database: createPostgresMigrationDatabase(ownerUrlFor(url)),
          privileges: privilegesFor(url),
        });
      } finally {
        await rm(modules, { force: true, recursive: true });
      }
      await assertRestrictedRuntime(url);
      await query(
        url,
        `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
         VALUES ($1, 'Member', 'sam@example.test', true, now(), now())`,
        [sam],
      );
      const pool = createValidatedPostgresPool(url);
      const db = createAuthorizationDrizzleView(pool.pool);
      let starts = 0;
      const start = (observed: readonly ObservedPermission[]) => {
        starts += 1;
        return reconcilePermissionRecords(db, {
          actor: { kind: "system" },
          audit: { correlationId: `startup-${starts}` },
          observed,
        });
      };
      try {
        // This release: management at people.team, the module removed and returned with a new
        // permission (held: permission.registered, then permission.declaration.expanded), and the
        // host operator's reactivation (permission.reactivate, then permission.management.restored).
        await start(people([READ]));
        await createAuthorizationStore(db, { declaredScopeTypes: team }).createGrant({
          actor: createUserActor("u_admin"),
          permission: CORE_AUTHORIZATION_GRANTS_MANAGE,
          scope: "people.team:youth" as never,
          sourceKind: "explicit",
          userId: sam,
        });
        await start(core);
        await start(people([READ, EXTRA]));
        {
          const owner = new Client({ connectionString: ownerUrlFor(url) });
          await owner.connect();
          try {
            await reactivatePermissionRecords(owner, {
              declaredScopeTypes: team,
              observed: people([READ, EXTRA]),
              selection: { permissionIds: [READ] },
            });
          } finally {
            await owner.end();
          }
        }
        const actions = async () =>
          (
            await query<{ action: string; n: string }>(
              url,
              `SELECT action, count(*)::text AS n FROM ekklesia_core_security_audit
              WHERE action IN ('permission.management.restored', 'permission.declaration.expanded',
                               'database.change.unattributed')
              GROUP BY action ORDER BY action`,
            )
          ).map((row) => [row.action, row.n]);
        report.actions = await actions();
        const extra = async () =>
          (
            await query<{ state: string; approved: string[]; pending: string[] | null }>(
              url,
              `SELECT state, approved_scopes AS approved, pending_scopes AS pending
               FROM ekklesia_core_permission_record WHERE permission_id = $1`,
              [EXTRA],
            )
          )[0];
        report.heldBefore = await extra();

        // The earlier release: its protection check, sealer, and verifier over that chain.
        const old = {
          audit: await load("audit/index.js"),
          authorization: await load("authorization/index.js"),
          database: await load("database/index.js"),
          events: await load("events/index.js"),
          sealer: await load("audit/sealer.js"),
        };
        const oldIntegrity = await old.audit.checkSecurityAuditIntegrity(pool.pool);
        report.oldIntegrity = { ok: oldIntegrity.ok, problems: oldIntegrity.problems };
        report.oldSeal = await seal(pool.pool, sealerUrlFor(url), {
          claim: old.events.claimSnapshotReader,
          clientFor: (target) => old.database.createValidatedPostgresClient(target),
          identity: old.sealer.SECURITY_AUDIT_SEALER_IDENTITY,
          key: old.sealer.SECURITY_AUDIT_SEALER_LOCK_KEY,
          resolve: old.sealer.resolveSecurityAuditStore,
          sealSecurityAudit: old.sealer.sealSecurityAudit,
        });
        const oldVerification = await old.audit.verifySecurityAudit(pool.pool);
        report.oldVerification = {
          consistent: Object.values(oldVerification.inconsistent as Record<string, number>).every(
            (count) => count === 0,
          ),
          counts: oldVerification.counts,
          unsealed: oldVerification.unsealed.count,
        };
        // Its start, with the module installed: it approves nothing pending.
        await old.authorization.reconcilePermissionRecords(
          old.authorization.createAuthorizationDrizzleView(pool.pool),
          {
            actor: { kind: "system" },
            audit: { correlationId: "startup-earlier" },
            observed: people([READ, EXTRA]),
          },
        );
        report.heldAfterOld = await extra();

        // This release again: it starts, seals what the earlier one wrote, and verifies it all.
        await start(people([READ, EXTRA]));
        report.heldAfterForward = await extra();
        const integrity = await checkSecurityAuditIntegrity(pool.pool);
        report.integrity = { ok: integrity.ok, problems: integrity.problems };
        report.currentSeal = await seal(pool.pool, sealerUrlFor(url), {
          claim: claimSnapshotReader,
          clientFor: (target) => createValidatedPostgresClient(target),
          identity: SECURITY_AUDIT_SEALER_IDENTITY,
          key: SECURITY_AUDIT_SEALER_LOCK_KEY,
          resolve: resolveSecurityAuditStore,
          sealSecurityAudit,
        });
        const verification = await verifySecurityAudit(pool.pool);
        report.verification = {
          consistent: Object.values(verification.inconsistent).every((count) => count === 0),
          counts: verification.counts,
          unsealed: verification.unsealed.count,
        };
        report.actionsAfter = await actions();
        if (process.env.EKKLESIA_EARLIER_REPORT !== undefined) {
          await writeFile(process.env.EKKLESIA_EARLIER_REPORT, JSON.stringify(report, null, 2));
        }

        const intact = {
          altered: 0,
          missing: 0,
          "removed-or-reordered": 0,
          rewritten: 0,
          truncated: 0,
        };
        expect(report.actions).toEqual([
          ["permission.declaration.expanded", "1"],
          ["permission.management.restored", "1"],
        ]);
        expect(report.heldBefore).toEqual({
          approved: [],
          pending: ["people.team"],
          state: "active",
        });
        // The same migrations: the earlier protection check knows every function, and seals.
        expect(report.oldIntegrity).toEqual({ ok: true, problems: [] });
        expect(report.oldSeal).toMatchObject({ status: "sealed" });
        expect(report.oldVerification).toEqual({ consistent: true, counts: intact, unsealed: 0 });
        // It approves nothing pending: the held type stays held.
        expect(report.heldAfterOld).toEqual(report.heldBefore);
        expect(report.heldAfterForward).toEqual(report.heldBefore);
        expect(report.integrity).toEqual({ ok: true, problems: [] });
        expect(report.verification).toEqual({ consistent: true, counts: intact, unsealed: 0 });
        // Nothing either release wrote is unattributed.
        expect(report.actionsAfter).toEqual(report.actions);
      } finally {
        await pool.close();
      }
    });
  },
);
