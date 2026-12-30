import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IdentityDrizzleDatabase } from "../src/identity/database.js";
import {
  IDENTITY_EXPIRY_SWEEP_INTERVAL_MS,
  startIdentityExpirySweep,
} from "../src/identity/expiry-sweep.js";
import { ekklesiaCoreSession, ekklesiaCoreVerification } from "../src/identity/schema.js";

/**
 * When the sweep runs, what it says, and how it stops (ADR 0081 §1). What it deletes and reduces, and
 * what it leaves, is proven against PostgreSQL through the running API in
 * `apps/api/tests/upgrade-0.2.8.integration.ts`.
 */

const secretDetail = "connect ECONNREFUSED postgres://user:hunter2@db.internal/ekklesia";

function fakeDatabase() {
  const done: unknown[] = [];
  let answer: () => Promise<void> = async () => undefined;
  const db = {
    delete: (table: unknown) => ({
      where: async () => {
        done.push(table);
        await answer();
      },
    }),
    execute: async () => {
      done.push("reduced");
      await answer();
    },
  };
  return {
    db: db as unknown as IdentityDrizzleDatabase,
    done,
    answerWith: (next: () => Promise<void>) => {
      answer = next;
    },
  };
}

const onePass = [ekklesiaCoreSession, ekklesiaCoreVerification, "reduced"];

describe("the sweep of stored sign-ins", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs when it starts and then every hour, well within the day a row may stay", async () => {
    const { db, done } = fakeDatabase();
    const log = vi.fn();
    const sweep = startIdentityExpirySweep({ db, log });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toEqual(onePass);

    await vi.advanceTimersByTimeAsync(IDENTITY_EXPIRY_SWEEP_INTERVAL_MS);
    expect(done).toEqual([...onePass, ...onePass]);
    expect(IDENTITY_EXPIRY_SWEEP_INTERVAL_MS).toBeLessThan(24 * 60 * 60 * 1_000);
    expect(log).not.toHaveBeenCalled();
    await sweep.stop();
  });

  it("keeps trying after a failure, and says so once, without the error, and once when it recovers", async () => {
    const { db, done, answerWith } = fakeDatabase();
    const lines: string[] = [];
    answerWith(async () => {
      throw new Error(secretDetail);
    });
    const sweep = startIdentityExpirySweep({ db, log: (line) => lines.push(line) });
    await vi.advanceTimersByTimeAsync(2 * IDENTITY_EXPIRY_SWEEP_INTERVAL_MS);
    expect(done).toHaveLength(3);
    expect(lines).toEqual([
      "Cleaning up stored sign-ins failed and will be tried again. Expired sessions and sign-in links are still refused.",
    ]);

    answerWith(async () => undefined);
    await vi.advanceTimersByTimeAsync(2 * IDENTITY_EXPIRY_SWEEP_INTERVAL_MS);
    expect(lines.slice(1)).toEqual(["Stored sign-ins are being cleaned up again."]);
    await sweep.stop();
  });

  it("stops: waits for the pass in flight, and starts no other", async () => {
    const { db, done, answerWith } = fakeDatabase();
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
    expect(done).toEqual(onePass);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(3 * IDENTITY_EXPIRY_SWEEP_INTERVAL_MS);
    expect(done).toEqual(onePass);
    await sweep.stop();
  });
});
