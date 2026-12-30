import { describe, expect, it, vi } from "vitest";
import { createKeyConnection } from "../src/encryption/key-connection.js";

function fakeDatabase() {
  const opened: { ended: boolean }[] = [];
  return {
    connect: vi.fn(async () => {
      const state = { ended: false };
      opened.push(state);
      return {
        end: async () => {
          state.ended = true;
        },
        query: async () => {
          if (state.ended) throw new Error("ended");
          return { rowCount: 0, rows: [] };
        },
      };
    }),
    opened,
  };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

describe("the connection platform encryption's key work runs on (ADR 0081 §2, ADR 0016)", () => {
  it("opens for work, does one piece at a time on one connection, and closes", async () => {
    const database = fakeDatabase();
    const connection = createKeyConnection(database.connect);
    expect(database.connect).not.toHaveBeenCalled();
    let active = 0;
    let most = 0;
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        connection.run(async (db) => {
          active += 1;
          most = Math.max(most, active);
          await db.query("SELECT 1");
          await settled();
          active -= 1;
          return index;
        }),
      ),
    );
    expect(results).toEqual(Array.from({ length: 20 }, (_, index) => index));
    expect(most).toBe(1);
    await settled();
    expect(database.opened).toEqual([{ ended: true }]);

    await connection.run((db) => db.query("SELECT 1"));
    await settled();
    expect(database.opened).toEqual([{ ended: true }, { ended: true }]);
  });

  it("gives the next piece of work a new connection after one failed", async () => {
    const database = fakeDatabase();
    const connection = createKeyConnection(database.connect);
    const failure = new Error("lost");
    const outcomes = await Promise.allSettled([
      connection.run(async () => {
        throw failure;
      }),
      connection.run(async (db) => {
        await db.query("SELECT 1");
        return "done";
      }),
    ]);
    expect(outcomes).toEqual([
      { reason: failure, status: "rejected" },
      { status: "fulfilled", value: "done" },
    ]);
    expect(database.opened).toHaveLength(2);
  });

  it("fails everyone waiting at once when it cannot connect, and tries again later", async () => {
    const database = fakeDatabase();
    const failure = new Error("refused");
    database.connect.mockRejectedValueOnce(failure);
    const connection = createKeyConnection(database.connect);
    const work = vi.fn(async () => "done");
    const outcomes = await Promise.allSettled([
      connection.run(work),
      connection.run(work),
      connection.run(work),
    ]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["rejected", "rejected", "rejected"]);
    expect(database.connect).toHaveBeenCalledTimes(1);
    expect(work).not.toHaveBeenCalled();
    expect(await connection.run(work)).toBe("done");
  });

  it("takes work that arrives while it is closing", async () => {
    const database = fakeDatabase();
    const connection = createKeyConnection(database.connect);
    const first = connection.run(async () => "first");
    const second = first.then(() => connection.run(async () => "second"));
    expect(await second).toBe("second");
  });
});
