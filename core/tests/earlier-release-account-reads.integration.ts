import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client, Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { recordAccountRead } from "../src/account/directory.js";
import { appendSecurityAuditRecordWith, verifySecurityAudit } from "../src/audit/index.js";
import {
  resolveSecurityAuditStore,
  SECURITY_AUDIT_SEALER_IDENTITY,
  SECURITY_AUDIT_SEALER_LOCK_KEY,
  sealSecurityAudit,
} from "../src/audit/sealer.js";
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
 * Task 19a's two service actions, `account.lookup` and `account.directory.read` (ADR 0097 §2–§3),
 * against the release before them: that release's own built code, loaded from
 * `EKKLESIA_EARLIER_CORE_DIST` (its `core/dist`), seals and verifies a chain this release wrote them
 * into. 19a adds no migration, no capture function, and no privilege, so the earlier release's
 * protection check passes too (ADR 0097 §16).
 *
 * Skipped unless the variable names a build that fits: one with migration 0023 whose action catalog
 * does not know `account.lookup` (the release before 19a, `8e72493`). Run it by building that commit
 * in a worktree and pointing the variable at its `core/dist` (docs/development/testing.md,
 * *Historical compatibility*).
 */

const earlier = process.env.EKKLESIA_EARLIER_CORE_DIST;
const earlierActions = earlier === undefined ? "" : path.join(earlier, "audit", "actions.js");
const earlierFits =
  earlier !== undefined &&
  existsSync(path.join(earlier, "..", "drizzle", "0023_relationship_grants.sql")) &&
  existsSync(earlierActions) &&
  !readFileSync(earlierActions, "utf8").includes('"account.lookup"');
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
  if (claim === undefined) return { status: "not-claimed" };
  try {
    const sealer = new Pool({ connectionString: sealerUrl });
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

describe.skipIf(!earlierFits)("the release before 19a against a chain with 19a's records", () => {
  it("passes its protection check, seals every account.lookup and account.directory.read record, and verifies the chain intact", async () => {
    const name = `ekk_earlier19a_${process.pid}_${randomBytes(3).toString("hex")}`;
    tracked.add(name);
    const database = await createRestrictedDatabase(name);
    const url = database.runtimeUrl;
    const modulesDirectory = await mkdtemp(path.join(tmpdir(), "ekklesia-19a-no-modules-"));
    try {
      const migrations = await discoverAllMigrations({
        coreMigrationsDirectory: path.join(here, "..", "drizzle"),
        moduleDiscovery: {
          moduleSdkVersion: "0.1.0",
          modulesDirectory,
          platformVersion: "0.1.0",
        },
      });
      await applyModuleMigrations({
        aggregate: migrations,
        database: createPostgresMigrationDatabase(ownerUrlFor(url)),
        operatorRun: { correlationId: "cli-19a-1" },
        privileges: privilegesFor(url),
      });
    } finally {
      await rm(modulesDirectory, { force: true, recursive: true });
    }
    await assertRestrictedRuntime(url);

    // Two Accounts, as Better Auth writes them, through the runtime role.
    const runtime = new Client({ connectionString: url });
    await runtime.connect();
    try {
      for (const id of ["u_owner", "u_member"]) {
        await runtime.query(
          `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
             VALUES ($1, 'Member', $2, true, now(), now())`,
          [id, `${id}@example.test`],
        );
      }
      // ADR 0088 §3 in full: the runtime role still cannot change an Account's status.
      await expect(
        runtime.query("INSERT INTO ekklesia_core_account_status (user_id) VALUES ('u_member')"),
      ).rejects.toMatchObject({ code: "42501" });

      // Every refused shape, as the routes' boundary recorder writes it (ADR 0097 §2–§3).
      for (const [action, reasonCode] of [
        ["account.lookup", "not-permitted"],
        ["account.lookup", "rate-limited"],
        ["account.directory.read", "not-permitted"],
        ["account.directory.read", "rate-limited"],
      ] as const) {
        await runtime.query("BEGIN");
        await appendSecurityAuditRecordWith(runtime, {
          action,
          actor: { id: "u_member", kind: "account" },
          correlationId: `refused-${action}-${reasonCode}`,
          outcome: "refused",
          reasonCode,
        });
        await runtime.query("COMMIT");
      }
    } finally {
      await runtime.end();
    }
    // Every succeeded shape, through the routes' own recorder, as the runtime role.
    const pool = createValidatedPostgresPool(url);
    try {
      const reads = new Pool({ connectionString: url });
      try {
        for (const record of [
          { found: true, kind: "lookup" },
          { found: false, kind: "lookup" },
          { kind: "list", returned: 2, searched: true, statusFiltered: true },
          { kind: "list", returned: 0, searched: false, statusFiltered: false },
          { account: "u_member", kind: "detail" },
          { kind: "detail" },
        ] as const) {
          await recordAccountRead(reads, {
            actor: "u_owner" as never,
            audit: { correlationId: `read-${randomBytes(3).toString("hex")}` },
            record: record as never,
          });
        }
      } finally {
        await reads.end();
      }

      const rows = (
        await pool.pool.query<{
          action: string;
          outcome: string;
          reason_code: string | null;
          metadata: Record<string, unknown>;
          subject_account_id: string | null;
          target_id: string | null;
          row: string;
        }>(
          `SELECT action, outcome, reason_code, metadata, subject_account_id, target_id,
                  row_to_json(a)::text AS row
             FROM ekklesia_core_security_audit AS a
            WHERE action IN ('account.lookup', 'account.directory.read')
            ORDER BY position`,
        )
      ).rows;
      expect(rows).toHaveLength(10);
      // Never an address, any part of one, or a search text, in any column of any record.
      for (const row of rows) expect(row.row).not.toContain("@example.test");
      const shapes = rows.map((row) => ({
        action: row.action,
        metadata: row.metadata,
        outcome: row.outcome,
        reason: row.reason_code,
        subject: row.subject_account_id,
        target: row.target_id,
      }));
      expect(shapes).toEqual(
        expect.arrayContaining([
          {
            action: "account.lookup",
            metadata: { found: true },
            outcome: "succeeded",
            reason: null,
            subject: null,
            target: null,
          },
          {
            action: "account.directory.read",
            metadata: { operation: "list", returned: 2, searched: true, statusFiltered: true },
            outcome: "succeeded",
            reason: null,
            subject: null,
            target: null,
          },
          {
            action: "account.directory.read",
            metadata: { found: true, operation: "detail" },
            outcome: "succeeded",
            reason: null,
            subject: "u_member",
            target: "u_member",
          },
          {
            action: "account.directory.read",
            metadata: { found: false, operation: "detail" },
            outcome: "succeeded",
            reason: null,
            subject: null,
            target: null,
          },
          {
            action: "account.lookup",
            metadata: {},
            outcome: "refused",
            reason: "rate-limited",
            subject: null,
            target: null,
          },
        ]),
      );

      const old = {
        audit: await load("audit/index.js"),
        database: await load("database/index.js"),
        events: await load("events/index.js"),
        sealer: await load("audit/sealer.js"),
      };
      // The earlier release's protection check: 19a changed no function, so it passes.
      const oldIntegrity = await old.audit.checkSecurityAuditIntegrity(pool.pool);
      expect({ ok: oldIntegrity.ok, problems: oldIntegrity.problems }).toEqual({
        ok: true,
        problems: [],
      });
      // Its sealer seals every record, the new actions included: a record is sealed by its hash.
      const oldSeal = (await seal(pool.pool, sealerUrlFor(url), {
        claim: old.events.claimSnapshotReader,
        clientFor: (target) => old.database.createValidatedPostgresClient(target),
        identity: old.sealer.SECURITY_AUDIT_SEALER_IDENTITY,
        key: old.sealer.SECURITY_AUDIT_SEALER_LOCK_KEY,
        resolve: old.sealer.resolveSecurityAuditStore,
        sealSecurityAudit: old.sealer.sealSecurityAudit,
      })) as { readonly status?: string; readonly sealed?: number };
      expect(oldSeal.status).toBe("sealed");
      expect(oldSeal.sealed).toBeGreaterThanOrEqual(10);
      // Its verifier finds the chain intact and everything sealed.
      const oldVerification = await old.audit.verifySecurityAudit(pool.pool);
      expect(oldVerification.counts).toEqual({
        altered: 0,
        missing: 0,
        "removed-or-reordered": 0,
        rewritten: 0,
        truncated: 0,
      });
      expect(oldVerification.unsealed.count).toBe(0);

      // And this release agrees, after its own sealer has nothing left to do.
      const currentSeal = (await seal(pool.pool, sealerUrlFor(url), {
        claim: claimSnapshotReader,
        clientFor: (target) => createValidatedPostgresClient(target),
        identity: SECURITY_AUDIT_SEALER_IDENTITY,
        key: SECURITY_AUDIT_SEALER_LOCK_KEY,
        resolve: resolveSecurityAuditStore,
        sealSecurityAudit,
      })) as { readonly status?: string };
      expect(currentSeal.status).toBe("idle");
      const verification = await verifySecurityAudit(pool.pool);
      expect(verification.counts).toEqual({
        altered: 0,
        missing: 0,
        "removed-or-reordered": 0,
        rewritten: 0,
        truncated: 0,
      });
      expect(Object.values(verification.inconsistent).every((count) => count === 0)).toBe(true);
      expect(verification.unsealed.count).toBe(0);
    } finally {
      await pool.close();
    }
  }, 240_000);
});
