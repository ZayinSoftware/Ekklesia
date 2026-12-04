import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  BOUNDARY_ACTION_LIMIT,
  BOUNDARY_NETWORK_LIMIT,
  BOUNDARY_NETWORK_WINDOW_SECONDS,
  BOUNDARY_QUEUE_LIMIT,
  createSecurityAuditBoundaryRecorder,
} from "../src/audit/boundary.js";
import type { SecurityAuditQueryable, SecurityAuditRecordInput } from "../src/audit/writer.js";

/**
 * The boundary recorder's bounds and accounting (ADR 0080 §5), against a fake pool and a fake clock.
 * The PostgreSQL integration suites prove the records themselves; this proves the arithmetic.
 */

interface FakePool extends SecurityAuditQueryable {
  readonly written: Record<string, unknown>[];
  failing: boolean;
  gate?: Promise<void> | undefined;
}

function fakePool(): FakePool {
  const pool: FakePool = {
    written: [],
    failing: false,
    async query(_text: string, values?: unknown[]) {
      if (pool.gate !== undefined) {
        await pool.gate;
      }
      if (pool.failing) {
        throw new Error("connection refused at 10.0.0.5:5432 password=secret");
      }
      pool.written.push(JSON.parse(String(values?.[0])) as Record<string, unknown>);
      return { rows: [{ id: randomUUID() }] };
    },
  };
  return pool;
}

const failedSignIn = (address: string, extra: Partial<SecurityAuditRecordInput> = {}) => ({
  input: {
    action: "auth.signin.failed" as const,
    actor: { kind: "anonymous" as const },
    client: { address },
    outcome: "failed" as const,
    reasonCode: "invalid-credentials",
    ...extra,
  },
});

function written(pool: FakePool, action: string): Record<string, unknown>[] {
  return pool.written.filter((record) => record.action === action);
}

describe("the boundary recorder", () => {
  it("returns at once and writes after the caller has moved on", async () => {
    const pool = fakePool();
    const recorder = createSecurityAuditBoundaryRecorder({ pool, summaryIntervalMs: 0 });
    recorder.record(failedSignIn("192.0.2.1"));
    // Nothing yet: the write waits for a later macrotask.
    expect(pool.written).toHaveLength(0);
    await recorder.flush();
    expect(written(pool, "auth.signin.failed")).toHaveLength(1);
    // The network, never the address.
    expect(pool.written[0]?.clientNetwork).toBe("192.0.2.0/24");
    expect(JSON.stringify(pool.written)).not.toContain("192.0.2.1");
    await recorder.stop();
  });

  it("bounds records per client network and window, and records how many it held back", async () => {
    const pool = fakePool();
    let clock = Date.UTC(2026, 10, 12, 10, 0, 0);
    const recorder = createSecurityAuditBoundaryRecorder({
      now: () => clock,
      pool,
      summaryIntervalMs: 0,
    });
    // Many addresses in one /24 count as one network.
    for (let index = 0; index < BOUNDARY_NETWORK_LIMIT + 7; index += 1) {
      recorder.record(failedSignIn(`198.51.100.${index}`));
    }
    // Another network is not held back by the first.
    recorder.record(failedSignIn("203.0.113.9"));
    await recorder.flush();
    expect(written(pool, "auth.signin.failed")).toHaveLength(BOUNDARY_NETWORK_LIMIT + 1);
    // The window has not ended, so no summary yet.
    expect(written(pool, "audit.records.suppressed")).toHaveLength(0);

    // The next window: the summary for the last one, and the network may record again.
    clock += 600_000;
    recorder.record(failedSignIn("198.51.100.1"));
    await recorder.flush();
    expect(written(pool, "audit.records.suppressed")).toEqual([
      expect.objectContaining({
        actor: { kind: "system" },
        metadata: {
          forAction: "auth.signin.failed",
          lost: 0,
          suppressed: 7,
          windowSeconds: 600,
        },
      }),
    ]);
    expect(written(pool, "auth.signin.failed")).toHaveLength(BOUNDARY_NETWORK_LIMIT + 2);
    await recorder.stop();
  });

  it("bounds records per action across networks", async () => {
    const pool = fakePool();
    const recorder = createSecurityAuditBoundaryRecorder({ pool, summaryIntervalMs: 0 });
    // Spread across networks so only the per-action bound applies; flushed in batches so the queue
    // bound never does.
    for (let index = 0; index < BOUNDARY_ACTION_LIMIT + 3; index += 1) {
      recorder.record(failedSignIn(`10.${Math.floor(index / 256)}.${index % 256}.1`));
      if (index % 100 === 99) {
        await recorder.flush();
      }
    }
    await recorder.stop();
    expect(written(pool, "auth.signin.failed")).toHaveLength(BOUNDARY_ACTION_LIMIT);
    expect(written(pool, "audit.records.suppressed")[0]?.metadata).toMatchObject({ suppressed: 3 });
  });

  it("holds back records beyond the queue bound instead of growing without limit", async () => {
    const pool = fakePool();
    let open: () => void = () => undefined;
    pool.gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const recorder = createSecurityAuditBoundaryRecorder({ pool, summaryIntervalMs: 0 });
    // Each from its own network, so only the queue bound applies.
    for (let index = 0; index < BOUNDARY_QUEUE_LIMIT + 5; index += 1) {
      recorder.record({
        input: {
          action: "auth.token.refused",
          actor: { kind: "anonymous" },
          client: { address: `10.${index}.0.1` },
          metadata: { purpose: "password-reset" },
          outcome: "refused",
          reasonCode: "invalid",
        },
      });
    }
    pool.gate = undefined;
    open();
    await recorder.stop();
    expect(written(pool, "auth.token.refused")).toHaveLength(BOUNDARY_QUEUE_LIMIT);
    expect(written(pool, "audit.records.suppressed")[0]?.metadata).toMatchObject({
      forAction: "auth.token.refused",
      suppressed: 5,
    });
  });

  it("counts records lost while the store is down, logs one sanitized line, and reports them once it is back", async () => {
    const pool = fakePool();
    const lines: string[] = [];
    const recorder = createSecurityAuditBoundaryRecorder({
      log: (line) => lines.push(line),
      pool,
      summaryIntervalMs: 0,
    });
    pool.failing = true;
    recorder.record(failedSignIn("192.0.2.1"));
    recorder.record(failedSignIn("192.0.2.2"));
    await recorder.flush();
    expect(pool.written).toHaveLength(0);
    // One line for the outage, naming nothing about the database or the error.
    expect(lines).toHaveLength(1);
    expect(lines.join("\n")).not.toMatch(/10\.0\.0\.5|password|secret|refused at/u);

    pool.failing = false;
    await recorder.stop();
    expect(written(pool, "audit.records.suppressed")[0]?.metadata).toMatchObject({
      forAction: "auth.signin.failed",
      lost: 2,
      suppressed: 0,
    });
    expect(lines).toHaveLength(2);
  });

  it("looks up what it can only learn later off the response path, and only for records it admits", async () => {
    const pool = fakePool();
    const recorder = createSecurityAuditBoundaryRecorder({ pool, summaryIntervalMs: 0 });
    let lookups = 0;
    for (let index = 0; index < BOUNDARY_NETWORK_LIMIT + 4; index += 1) {
      recorder.record({
        ...failedSignIn("192.0.2.1"),
        complete: async () => {
          lookups += 1;
          return { subjectAccountId: "account-1", targetId: "account-1" };
        },
      });
    }
    // Not even the lookup has run yet.
    expect(lookups).toBe(0);
    await recorder.stop();
    expect(lookups).toBe(BOUNDARY_NETWORK_LIMIT);
    expect(written(pool, "auth.signin.failed")[0]).toMatchObject({
      subjectAccountId: "account-1",
      target: { kind: "account", id: "account-1" },
    });
  });

  it("writes the record without its lookup when the lookup fails, and never throws to the caller", async () => {
    const pool = fakePool();
    const recorder = createSecurityAuditBoundaryRecorder({ pool, summaryIntervalMs: 0 });
    expect(() =>
      recorder.record({
        ...failedSignIn("192.0.2.1"),
        complete: async () => {
          throw new Error("identity database down");
        },
      }),
    ).not.toThrow();
    // An input the writer refuses is not written, and not thrown.
    expect(() =>
      recorder.record({
        input: { action: "auth.signout", actor: { kind: "anonymous" } },
      }),
    ).not.toThrow();
    await recorder.stop();
    expect(written(pool, "auth.signin.failed")[0]).not.toHaveProperty("subjectAccountId");
    expect(written(pool, "auth.signout")).toHaveLength(0);
    // Refused, not lost to an outage (#267): no suppression record counts it as lost.
    expect(
      written(pool, "audit.records.suppressed").find(
        (record) => (record.metadata as { forAction: string }).forAction === "auth.signout",
      ),
    ).toBeUndefined();
  });

  it("tells a refused record from an outage: it is logged as refused, never counted as lost, and never starts or ends an outage (#267)", async () => {
    const pool = fakePool();
    const lines: string[] = [];
    const recorder = createSecurityAuditBoundaryRecorder({
      log: (line) => lines.push(line),
      pool,
      summaryIntervalMs: 0,
    });
    const queries = () => pool.written.length;
    // A record the writer refuses: an Account field longer than any Account identifier, and one
    // holding U+0000. Neither reaches the database.
    const refusedSignOut = (id: string) => ({
      input: {
        action: "auth.signout" as const,
        actor: { id, kind: "account" as const },
        client: { address: "192.0.2.9" },
        subjectAccountId: id,
        targetId: id,
      },
    });
    recorder.record(refusedSignOut(`secret-name-${"x".repeat(129)}`));
    recorder.record(refusedSignOut("a\u0000secret-name"));
    await recorder.flush();
    expect(queries()).toBe(0);
    expect(lines).toEqual([
      "A security audit boundary record (auth.signout) was refused: it doesn't match its action's schema, so it was not written. The database is not at fault. 1 refused since this process started.",
      "A security audit boundary record (auth.signout) was refused: it doesn't match its action's schema, so it was not written. The database is not at fault. 2 refused since this process started.",
    ]);
    // Never a value of the record, nor the client's address.
    expect(lines.join("\n")).not.toMatch(/secret-name|xxxx|192\.0\.2/u);

    // During an outage, a refusal neither ends it nor is counted with what it lost.
    pool.failing = true;
    recorder.record(failedSignIn("192.0.2.1"));
    await recorder.flush();
    recorder.record(refusedSignOut("a\u0000b"));
    await recorder.flush();
    expect(lines.slice(2)).toEqual([
      "Security audit boundary records could not be written; they are counted until writing works again.",
      "A security audit boundary record (auth.signout) was refused: it doesn't match its action's schema, so it was not written. The database is not at fault. 3 refused since this process started.",
    ]);
    // Writing works again: the outage ends with the next record that is written.
    pool.failing = false;
    recorder.record(failedSignIn("192.0.2.2"));
    await recorder.stop();
    expect(lines.slice(4)).toEqual(["Security audit boundary records are being written again."]);
    const summaries = written(pool, "audit.records.suppressed").map((record) => record.metadata);
    expect(summaries).toEqual([
      { forAction: "auth.signin.failed", lost: 1, suppressed: 0, windowSeconds: 600 },
    ]);
    // A refused record of an unknown action is named as unknown, never by what it claims.
    const unknown: string[] = [];
    const other = createSecurityAuditBoundaryRecorder({
      log: (line) => unknown.push(line),
      pool: fakePool(),
      summaryIntervalMs: 0,
    });
    other.record({ input: { action: "secret.name" as never, actor: { kind: "system" } } });
    await other.stop();
    expect(unknown).toEqual([
      "A security audit boundary record (a record of an unknown action) was refused: it doesn't match its action's schema, so it was not written. The database is not at fault. 1 refused since this process started.",
    ]);
  });

  it("drops a suppression summary the writer refuses, logging it once, rather than refusing it again every pass (#267)", async () => {
    const pool = fakePool();
    const lines: string[] = [];
    let clock = 0;
    const recorder = createSecurityAuditBoundaryRecorder({
      log: (line) => lines.push(line),
      now: () => clock,
      pool,
      summaryIntervalMs: 0,
    });
    // An action name that is no identifier: its records are refused, and a summary naming it in
    // `forAction` is refused too. One more than the flood bound is held back, so a summary is owed.
    for (let index = 0; index <= BOUNDARY_NETWORK_LIMIT; index += 1) {
      recorder.record({
        input: {
          action: "not an action" as never,
          actor: { kind: "system" },
          client: { address: "192.0.2.1" },
        },
      });
    }
    await recorder.flush();
    // The window ends: its summary is attempted, refused, and the window dropped; later passes and
    // the final one have nothing left to try.
    clock += BOUNDARY_NETWORK_WINDOW_SECONDS * 1000 + 1;
    await recorder.flush();
    await recorder.flush();
    await recorder.stop();
    expect(pool.written).toEqual([]);
    expect(lines.filter((line) => line.includes("(audit.records.suppressed)"))).toHaveLength(1);
    expect(lines.filter((line) => line.includes("could not be written"))).toEqual([]);
  });

  it("writes the boundary records of Accounts outside the writer's shared rule exactly, as written, never lost (#267)", async () => {
    const pool = fakePool();
    const lines: string[] = [];
    const recorder = createSecurityAuditBoundaryRecorder({
      log: (line) => lines.push(line),
      pool,
      summaryIntervalMs: 0,
    });
    const ids = ["-imported o'brien $id", "\u00a0a", "a\u202eb", "\u{1F464}".repeat(128)];
    for (const id of ids) {
      recorder.record({
        input: {
          action: "auth.signout",
          actor: { id, kind: "account" },
          actorSessionId: "session-1",
          subjectAccountId: id,
          targetId: id,
        },
      });
      recorder.record({
        ...failedSignIn("192.0.2.1"),
        complete: async () => ({ subjectAccountId: id, targetId: id }),
      });
    }
    await recorder.stop();
    expect(lines).toEqual([]);
    expect(
      written(pool, "auth.signout").map((record) => [
        (record.actor as { id: string }).id,
        record.subjectAccountId,
        (record.target as { id: string }).id,
      ]),
    ).toEqual(ids.map((id) => [id, id, id]));
    expect(written(pool, "auth.signin.failed").map((record) => record.subjectAccountId)).toEqual(
      ids,
    );
    expect(written(pool, "audit.records.suppressed")).toEqual([]);
  });
});
