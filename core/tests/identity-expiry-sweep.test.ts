import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IdentityDrizzleDatabase } from "../src/identity/database.js";
import {
  IDENTITY_EXPIRY_SWEEP_INTERVAL_MS,
  startIdentityExpirySweep,
} from "../src/identity/expiry-sweep.js";
import { ekklesiaCoreSession, ekklesiaCoreVerification } from "../src/identity/schema.js";

/**
 * When the sweep runs, what it says, and how it stops (ADR 0081 §1). What it deletes, and what it
 * leaves, is proven against PostgreSQL through the running API in
 * `apps/api/tests/upgrade-0.2.8.integration.ts`.
 */

const secretDetail = "connect ECONNREFUSED postgres://user:hunter2@db.internal/ekklesia";

function fakeDatabase() {
  const deleted: unknown[] = [];
  let answer: () => Promise<void> = async () => undefined;
  const db = {
    delete: (table: unknown) => ({
      where: async () => {
        deleted.push(table);
        await answer();
      },
    }),
  };
  return {
    db: db as unknown as IdentityDrizzleDatabase,
    deleted,
    answerWith: (next: () => Promise<void>) => {
      answer = next;
    },
  };
}

const onePass = [ekklesiaCoreSession, ekklesiaCoreVerification];

describe("the sweep of expired sessions and verification rows", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs when it starts and then every hour, well within the day a row may stay", async () => {
    const { db, deleted } = fakeDatabase();
    const log = vi.fn();
    const sweep = startIdentityExpirySweep({ db, log });
    await vi.advanceTimersByTimeAsync(0);
    expect(deleted).toEqual(onePass);

    await vi.advanceTimersByTimeAsync(IDENTITY_EXPIRY_SWEEP_INTERVAL_MS);
    expect(deleted).toEqual([...onePass, ...onePass]);
    expect(IDENTITY_EXPIRY_SWEEP_INTERVAL_MS).toBeLessThan(24 * 60 * 60 * 1_000);
    expect(log).not.toHaveBeenCalled();
    await sweep.stop();
  });

  it("keeps trying after a failure, and says so once, without the error, and once when it recovers", async () => {
    const { db, deleted, answerWith } = fakeDatabase();
    const lines: string[] = [];
    answerWith(async () => {
      throw new Error(secretDetail);
    });
    const sweep = startIdentityExpirySweep({ db, log: (line) => lines.push(line) });
    await vi.advanceTimersByTimeAsync(2 * IDENTITY_EXPIRY_SWEEP_INTERVAL_MS);
    expect(deleted).toHaveLength(3);
    expect(lines).toEqual([
      "Deleting expired sessions and sign-in links failed and will be tried again. They are still refused.",
    ]);

    answerWith(async () => undefined);
    await vi.advanceTimersByTimeAsync(2 * IDENTITY_EXPIRY_SWEEP_INTERVAL_MS);
    expect(lines.slice(1)).toEqual(["Expired sessions and sign-in links are being deleted again."]);
    await sweep.stop();
  });

  it("stops: waits for the pass in flight, and starts no other", async () => {
    const { db, deleted, answerWith } = fakeDatabase();
    let finish: () => void = () => undefined;
    answerWith(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const sweep = startIdentityExpirySweep({ db, log: vi.fn() });
    let stopped = false;
    const stopping = sweep.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);

    answerWith(async () => undefined);
    finish();
    await stopping;
    expect(deleted).toEqual(onePass);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(3 * IDENTITY_EXPIRY_SWEEP_INTERVAL_MS);
    expect(deleted).toEqual(onePass);
    await sweep.stop();
  });
});
