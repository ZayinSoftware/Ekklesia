import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  AUDIT_WORKER_STALE_MS,
  createAuditWorkerStatusWriter,
  evaluateAuditWorkerReadiness,
  isHealthyAuditWorkerOutcome,
  readAuditWorkerStatus,
} from "../src/audit/worker-status.js";
import { resolveSealerConnection, SealerConnectionError } from "../src/cli/sealer-connection.js";

/**
 * The audit worker's credential and health (ADR 0084 §6, P4). Its connection is the sealer role's,
 * or `DATABASE_URL` in single-role mode, never the API's or the owner's, and never one as a fallback
 * for another. Its readiness is unhealthy while either job has stopped, however alive the process is.
 */

const sealer = "postgresql://ekklesia_sealer:sealer-password-0123456789@postgres:5432/ekklesia";
const runtime = "postgresql://ekklesia_runtime:runtime-password-012345@postgres:5432/ekklesia";
const owner = "postgresql://ekklesia_owner:owner-password-0123456789@postgres:5432/ekklesia";
const superuser = "postgresql://ekklesia:superuser-password-01234@postgres:5432/ekklesia";

function refusal(environment: Record<string, string | undefined>): string {
  try {
    resolveSealerConnection(environment);
  } catch (error) {
    expect(error).toBeInstanceOf(SealerConnectionError);
    const message = (error as Error).message;
    // A message names variables and roles, never a password or a whole URL.
    expect(message).not.toMatch(/password-0|postgresql:\/\//u);
    return message;
  }
  throw new Error("Expected the connection to be refused.");
}

describe("the audit worker's connection (ADR 0084 P4)", () => {
  it("uses the sealer role's URL, and ignores DATABASE_URL beside it", () => {
    expect(
      resolveSealerConnection({ EKKLESIA_SEALER_DATABASE_URL: sealer, DATABASE_URL: runtime }),
    ).toEqual({ databaseUrl: sealer, mode: "sealer" });
  });

  it("refuses a sealer URL that names another role, and never falls back to DATABASE_URL", () => {
    expect(refusal({ EKKLESIA_SEALER_DATABASE_URL: runtime, DATABASE_URL: superuser })).toBe(
      "EKKLESIA_SEALER_DATABASE_URL must connect as the sealer role ekklesia_sealer, derived from database ekklesia (ADR 0084 D2).",
    );
    expect(refusal({ EKKLESIA_SEALER_DATABASE_URL: "not a url", DATABASE_URL: superuser })).toBe(
      "EKKLESIA_SEALER_DATABASE_URL is not a valid PostgreSQL URL.",
    );
  });

  it("uses DATABASE_URL only in single-role mode, refusing a converted installation's roles", () => {
    expect(resolveSealerConnection({ DATABASE_URL: superuser })).toEqual({
      databaseUrl: superuser,
      mode: "single-role",
    });
    for (const url of [runtime, owner, sealer]) {
      expect(refusal({ DATABASE_URL: url })).toContain(
        "a role of an installation converted to the database roles",
      );
    }
    expect(refusal({})).toBe(
      "Neither EKKLESIA_SEALER_DATABASE_URL nor DATABASE_URL is configured.",
    );
  });

  it("refuses a URL that names its user in a query parameter, or names none (P4 review)", () => {
    // `pg` lets ?user= replace the name before the @, and an empty name falls back to PGUSER: the
    // URL alone cannot be trusted to name the role, so these are refused before connecting.
    expect(refusal({ EKKLESIA_SEALER_DATABASE_URL: `${sealer}?user=ekklesia_owner` })).toBe(
      "EKKLESIA_SEALER_DATABASE_URL names its user in a query parameter. Put the user name before the @, once.",
    );
    expect(
      refusal({
        DATABASE_URL:
          "postgresql://:runtime-password-012345@postgres:5432/ekklesia?user=ekklesia_runtime",
      }),
    ).toBe(
      "DATABASE_URL names its user in a query parameter. Put the user name before the @, once.",
    );
    expect(refusal({ DATABASE_URL: "postgresql://postgres:5432/ekklesia" })).toBe(
      "DATABASE_URL names no user. Put the user name before the @.",
    );
  });

  it("refuses to run beside the owner's credential", () => {
    expect(
      refusal({ EKKLESIA_SEALER_DATABASE_URL: sealer, EKKLESIA_MIGRATION_DATABASE_URL: owner }),
    ).toContain("never holds the owner role's credential");
  });
});

describe("the audit worker's readiness (ADR 0084 P4)", () => {
  const now = new Date("2026-11-17T12:00:00.000Z");
  const at = (msAgo: number) => new Date(now.getTime() - msAgo).toISOString();
  const status = (
    sealerOutcome: string | null,
    checkpointerOutcome: string | null,
    ago = 1_000,
  ) => ({
    version: 1 as const,
    stopping: false,
    sealer: sealerOutcome === null ? null : { outcome: sealerOutcome, at: at(ago) },
    checkpointer:
      checkpointerOutcome === null ? null : { outcome: checkpointerOutcome, at: at(ago) },
  });

  it("is ready while both jobs pass, standby included", () => {
    for (const [sealerOutcome, checkpointerOutcome] of [
      ["sealed", "checkpointed"],
      ["idle", "idle"],
      ["rebaselined", "checkpointed"],
      ["not-held", "not-held"],
    ] as const) {
      expect(evaluateAuditWorkerReadiness(status(sealerOutcome, checkpointerOutcome), now)).toEqual(
        { ready: true, reasons: [] },
      );
    }
  });

  it("is not ready, naming the job, when either stopped, however alive the process", () => {
    for (const outcome of ["integrity-failed", "restore-detected", "store-missing", "error:X_Y"]) {
      expect(evaluateAuditWorkerReadiness(status(outcome, "checkpointed"), now)).toEqual({
        ready: false,
        reasons: [`sealing: stopped (${outcome}).`],
      });
    }
    for (const outcome of ["restore-gap", "chain-problem", "integrity-failed"]) {
      expect(evaluateAuditWorkerReadiness(status("sealed", outcome), now).reasons).toEqual([
        `checkpoints: stopped (${outcome}).`,
      ]);
    }
    expect(isHealthyAuditWorkerOutcome("sealer", "checkpointed")).toBe(false);
  });

  it("is not ready when a job has not passed recently, has not passed yet, or the worker stops", () => {
    expect(
      evaluateAuditWorkerReadiness(
        status("sealed", "checkpointed", AUDIT_WORKER_STALE_MS.sealer + 1),
        now,
      ).reasons,
    ).toEqual(["sealing: no pass has finished recently."]);
    expect(evaluateAuditWorkerReadiness(status(null, "idle"), now).reasons).toEqual([
      "sealing: no pass has finished yet.",
    ]);
    expect(
      evaluateAuditWorkerReadiness({ ...status("idle", "idle"), stopping: true }, now).ready,
    ).toBe(false);
    expect(evaluateAuditWorkerReadiness(null, now).ready).toBe(false);
  });

  const directories: string[] = [];
  afterAll(async () => {
    for (const directory of directories) {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("round-trips the status file, and rejects one it did not write", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-worker-status-"));
    directories.push(directory);
    const file = path.join(directory, "status");
    const writer = createAuditWorkerStatusWriter(file, () => now);
    writer.record("sealer", "sealed");
    writer.record("checkpointer", "error:SECURITY_AUDIT_CHECKPOINT_FAILED");
    expect(readAuditWorkerStatus(file)).toEqual({
      version: 1,
      sealer: { outcome: "sealed", at: now.toISOString() },
      checkpointer: { outcome: "error:SECURITY_AUDIT_CHECKPOINT_FAILED", at: now.toISOString() },
      stopping: false,
    });
    writer.stopping();
    expect(readAuditWorkerStatus(file)?.stopping).toBe(true);
    expect(readAuditWorkerStatus(path.join(directory, "absent"))).toBeNull();
  });
});
