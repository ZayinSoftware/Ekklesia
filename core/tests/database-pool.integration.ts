import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Client, type PoolClient } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createAuthorizationDrizzleDatabase } from "../src/authorization/database.js";
import { createValidatedPostgresPool } from "../src/database/index.js";
import { createIdentityDrizzleDatabase } from "../src/identity/database.js";
import {
  adminDatabaseUrl,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  type RestrictedDatabase,
} from "./support/restricted-database.js";

/**
 * A pooled connection the server ends while a caller holds it (#229), on real PostgreSQL.
 *
 * pg's pool listens for errors only on the clients it holds idle. A client a caller has checked out,
 * for a transaction, has no listener, and pg reports the end of its connection as an 'error' event
 * on it: when the backend ends between two queries, and again when it ends during one, after the
 * query has already failed. With no listener, either is an uncaught exception, and one database
 * restart during a transaction (the audit worker's every pass, the API's every Drizzle transaction)
 * would crash the process. Each of Core's three pools must turn it into a failed query instead, and
 * go on serving.
 */

let database: RestrictedDatabase;
let admin: Client;
const uncaught: unknown[] = [];
const record = (error: unknown) => {
  uncaught.push(error);
};

beforeAll(async () => {
  database = await createRestrictedDatabase(
    `ekk_pool_${process.pid}_${randomBytes(3).toString("hex")}`,
  );
  // The pools connect as the runtime role, as the API and the audit worker's runtime paths do.
  await assertRestrictedRuntime(database.runtimeUrl);
  admin = new Client({ connectionString: adminDatabaseUrl() });
  admin.on("error", () => undefined);
  await admin.connect();
  process.on("uncaughtException", record);
}, 60_000);

afterAll(async () => {
  process.off("uncaughtException", record);
  await admin?.end().catch(() => undefined);
  if (database !== undefined) {
    await dropRestrictedDatabase(database.name);
  }
}, 120_000);

afterEach(() => {
  uncaught.length = 0;
});

/** Ends `pid`'s session from outside, as a restart does, and waits until its client has heard it. */
async function terminate(pid: number): Promise<void> {
  await admin.query("SELECT pg_terminate_backend($1)", [pid]);
  const deadline = Date.now() + 10_000;
  for (;;) {
    const left = await admin.query("SELECT 1 FROM pg_stat_activity WHERE pid = $1", [pid]);
    if (left.rowCount === 0) {
      break;
    }
    if (Date.now() > deadline) {
      throw new Error("The session did not end.");
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // The client hears the server's message and then its socket closing: give both time to arrive.
  await new Promise((resolve) => setTimeout(resolve, 300));
}

const settled = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    () => "rejected",
  );

/** How a caller holds a connection for a transaction, through each of Core's pools. */
interface Holder {
  readonly label: string;
  /** Runs `work` in a transaction on one held connection, as the production code does. */
  transaction(work: (query: (text: string) => Promise<unknown>) => Promise<void>): Promise<void>;
  /** An ordinary statement afterwards. */
  select(): Promise<unknown>;
  close(): Promise<void>;
}

function validatedPool(): Holder {
  const handle = createValidatedPostgresPool(database.runtimeUrl);
  return {
    label: "the validated pool (the audit worker's, Doctor's, the operator commands')",
    // The shape of the audit worker's own transactions (core/src/audit/checkpointer.ts): BEGIN, the
    // work, then ROLLBACK when it fails, before the client is released and discarded.
    async transaction(work) {
      const client: PoolClient = await handle.pool.connect();
      let destroy = false;
      try {
        await client.query("BEGIN");
        await work((text) => client.query(text));
        await client.query("COMMIT");
      } catch (error) {
        destroy = true;
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release(destroy);
      }
    },
    select: () => handle.pool.query("SELECT 1"),
    close: handle.close,
  };
}

function drizzleHolder<Schema extends Record<string, unknown>>(
  label: string,
  handle: { readonly db: NodePgDatabase<Schema>; close(): Promise<void> },
): Holder {
  return {
    label,
    transaction: (work: (query: (text: string) => Promise<unknown>) => Promise<void>) =>
      handle.db.transaction(async (tx) => work((text) => tx.execute(sql.raw(text)))),
    select: () => handle.db.execute(sql`SELECT 1`),
    close: handle.close,
  };
}

const holders: [string, () => Holder][] = [
  ["the validated pool", validatedPool],
  [
    "the identity database",
    () =>
      drizzleHolder(
        "the identity database (the API's sign-in and accounts)",
        createIdentityDrizzleDatabase(database.runtimeUrl),
      ),
  ],
  [
    "the authorization database",
    () =>
      drizzleHolder(
        "the authorization database (the API's permission checks)",
        createAuthorizationDrizzleDatabase(database.runtimeUrl),
      ),
  ],
];

const backendOf = async (query: (text: string) => Promise<unknown>) => {
  const result = (await query("SELECT pg_backend_pid() AS pid")) as {
    rows: { pid: number }[];
  };
  const pid = result.rows[0]?.pid;
  if (typeof pid !== "number") {
    throw new Error("No backend.");
  }
  return pid;
};

describe("a connection the server ends while a caller holds it fails that caller's transaction, never the process (#229)", () => {
  for (const [name, make] of holders) {
    it(`${name}: ended between two statements of a transaction`, async () => {
      const holder = make();
      try {
        const outcome = await settled(
          holder.transaction(async (query) => {
            await terminate(await backendOf(query));
            await query("SELECT 1");
          }),
        );
        expect(outcome).toBe("rejected");
        expect(uncaught).toEqual([]);
        // The pool discarded that connection and serves the next caller on a new one.
        expect(await settled(holder.select())).toBe("resolved");
      } finally {
        await holder.close();
      }
    });

    it(`${name}: ended during a statement, which the caller then tries to roll back`, async () => {
      const holder = make();
      try {
        const outcome = await settled(
          holder.transaction(async (query) => {
            const pid = await backendOf(query);
            const sleeping = query("SELECT pg_sleep(30)");
            const ended = terminate(pid);
            await Promise.allSettled([sleeping, ended]);
            await sleeping;
          }),
        );
        expect(outcome).toBe("rejected");
        // Give the socket's close, which follows the failed statement, time to arrive.
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(uncaught).toEqual([]);
        expect(await settled(holder.select())).toBe("resolved");
      } finally {
        await holder.close();
      }
    });
  }
});
