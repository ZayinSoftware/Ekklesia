import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { appendSecurityAuditRecord, type SecurityAuditRecordInput } from "../src/audit/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  createPlatformUpdateRequests,
  createPlatformUpdateResults,
  platformUpdateResultKey,
  readOpenPlatformUpdates,
} from "../src/platform-update/index.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";

/**
 * Which updates the security audit has as asked for, and no end of (ADR 0152 §2), against real PostgreSQL as the
 * runtime role: what the next API finds of one whose request was recorded and never made.
 */

const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const name = `ekk_update_audit_${process.pid}_${randomBytes(3).toString("hex")}`;
let modules: string;
let pool: Pool;

beforeAll(async () => {
  modules = await mkdtemp(path.join(tmpdir(), "ekklesia-update-audit-"));
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  await applyModuleMigrations({
    aggregate: await discoverAllMigrations({
      coreMigrationsDirectory: path.join(repositoryRoot, "core", "drizzle"),
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: modules,
        platformVersion: "0.1.0",
      },
    }),
    database: createPostgresMigrationDatabase(ownerUrlFor(url)),
    privileges: privilegesFor(url),
  });
  await assertRestrictedRuntime(url);
  pool = new Pool({ connectionString: url, max: 1 });
  pool.on("error", () => undefined);
}, 120_000);

afterAll(async () => {
  await pool?.end().catch(() => undefined);
  await dropRestrictedDatabase(name).catch(() => undefined);
  await rm(modules, { force: true, recursive: true });
}, 120_000);

const plan = (letter: string) => letter.repeat(32);
const OWNER = { actor: { id: "u_ada", kind: "account" } } as const;
const SYSTEM = { actor: { kind: "system" } } as const;

it("finds each update that was asked for and has no end, and the next API ends it once", async () => {
  const db = drizzle(pool);
  const record = (input: SecurityAuditRecordInput) =>
    db.transaction((tx) => appendSecurityAuditRecord(tx, input));
  const request = (change: "at" | "cancel" | "now", planId: string) =>
    record({
      ...OWNER,
      action: "platform.update.request",
      metadata: {
        change,
        planId,
        version: "0.2.16",
        ...(change === "cancel" ? {} : { offerSha256: "a".repeat(64) }),
        ...(change === "at" ? { at: "2026-12-31T09:00:00.000Z" } : {}),
      },
    });
  const result = (planId: string) =>
    record({
      ...SYSTEM,
      action: "platform.update.result",
      idempotencyKey: platformUpdateResultKey(planId),
      metadata: { planId },
    });

  expect(await readOpenPlatformUpdates(db)).toEqual([]);
  await record({ ...OWNER, action: "platform.update.look" });
  // One that ended; one now and one at a moment that did not; a cancel is no update of its own.
  await request("now", plan("1"));
  await request("at", plan("2"));
  await request("now", plan("3"));
  await request("cancel", plan("2"));
  await result(plan("1"));
  expect(await readOpenPlatformUpdates(db)).toEqual([plan("2"), plan("3")]);

  // The server has nothing of either, and says so.
  const directory = await mkdtemp(path.join(modules, "server-"));
  await mkdir(path.join(directory, "asked"));
  await mkdir(path.join(directory, "told"));
  const requests = createPlatformUpdateRequests(directory);
  const state = async () => ({ ended: [], plan: null, running: null }) as never;
  for (let start = 0; start < 2; start += 1) {
    const results = createPlatformUpdateResults({
      open: () => readOpenPlatformUpdates(db),
      record,
      requests: { ...requests, state },
    });
    results.follow();
    await expect.poll(() => readOpenPlatformUpdates(db)).toEqual([]);
    await results.stop();
  }
  const { rows } = await pool.query(
    `SELECT metadata ->> 'planId' AS plan, outcome, reason_code, actor_kind
       FROM ekklesia_core_security_audit WHERE action = 'platform.update.result' ORDER BY position`,
  );
  const unknown = { actor_kind: "system", outcome: "failed", reason_code: "unknown" };
  expect(rows).toEqual([
    { actor_kind: "system", outcome: "succeeded", plan: plan("1"), reason_code: null },
    { ...unknown, plan: plan("2") },
    { ...unknown, plan: plan("3") },
  ]);
});
