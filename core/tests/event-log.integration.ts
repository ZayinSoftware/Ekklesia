import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, type Pool, type QueryResultRow } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkSecurityAuditIntegrity,
  describeSecurityAuditIntegrityProblem,
  isEventLogIntegrityProblem,
} from "../src/audit/index.js";
import {
  CORE_FUNCTION_MANIFEST,
  createValidatedPostgresPool,
  readDatabaseRoleDiagnosis,
} from "../src/database/index.js";
import { databaseRoleChecks } from "../src/diagnostics/database-role-checks.js";
import { eventLogChecks } from "../src/diagnostics/event-log-checks.js";
import { verifySnapshotCursor, verifySnapshotSource } from "../src/events/index.js";
import {
  EVENT_CONSUMER_CURSOR,
  EVENT_LOG_SOURCE,
  readEventLogDiagnosis,
} from "../src/events/log.js";
import {
  createBootstrapIdentityCreator,
  createIdentityDrizzleDatabase,
} from "../src/identity/index.js";
import { identityAdapterSchema } from "../src/identity/schema.js";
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
} from "./support/restricted-database.js";
import { asAccountsCreatedBefore0024 } from "./support/legacy-accounts.js";

/** The password policy's installation context (ADR 0101 §10), stated explicitly: none configured. */
const NO_INSTALLATION_CONTEXT = {
  churchName: { state: "not-configured" },
  domains: { state: "not-configured" },
} as const;

/**
 * The platform event log's storage against real PostgreSQL (ADR 0075 slice 2, as amended by ADR 0085
 * §2 and §3; Stage 2 implementation plan, task 10). Every database is provisioned as an installation
 * is (ADR 0084): migrations run as the owner role, and every change and every probe here runs as the
 * runtime role, unless a test says it is the owner's. Account changes are made the ways an
 * installation makes them: Better Auth's own sign-up, update, and deletion, Core's bootstrap command,
 * and plain SQL.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const trackedDatabases = new Set<string>();
let databaseCounter = 0;

class HarnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HarnessError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

async function rows<Row extends QueryResultRow>(
  client: Client | Pool,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  return (await client.query<Row>(text, values)).rows;
}

async function errorOf(work: () => Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await work();
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new HarnessError("Expected the operation to fail.");
}

/**
 * `COPY … FROM STDIN` through node-postgres's own submittable protocol: the statement is sent, the
 * rows follow as one chunk when the server asks for them, and the result is the server's row count.
 */
function copyFrom(client: Client, text: string, data: string): Promise<number> {
  return new Promise((resolve, reject) => {
    let count = 0;
    let failure: unknown;
    const submittable = {
      submit(connection: { query(text: string): void }) {
        connection.query(text);
      },
      handleCopyInResponse(connection: {
        sendCopyFromChunk(chunk: Buffer): void;
        endCopyFrom(): void;
      }) {
        connection.sendCopyFromChunk(Buffer.from(data, "utf8"));
        connection.endCopyFrom();
      },
      handleCommandComplete(message: { text: string }) {
        count = Number(message.text.split(" ")[1]);
      },
      handleError(error: unknown) {
        failure = error;
      },
      handleReadyForQuery() {
        if (failure === undefined) {
          resolve(count);
        } else {
          reject(failure);
        }
      },
      handleRowDescription() {},
      handleDataRow() {},
      handleEmptyQuery() {},
      handlePortalSuspended() {},
    };
    client.query(submittable as never);
  });
}

async function applyCoreMigrations(url: string): Promise<void> {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-events-no-modules-"));
  try {
    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: modules,
        platformVersion: "0.1.0",
      },
    });
    await applyModuleMigrations({
      aggregate,
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url),
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
}

afterAll(async () => {
  for (const name of [...trackedDatabases]) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

/** `url`, `pool`, `runtime`, and `second` are the runtime role; `owner` is the owner role. */
interface Installation {
  readonly url: string;
  readonly pool: Pool;
  readonly runtime: Client;
  readonly second: Client;
  readonly owner: Client;
  close(): Promise<void>;
}

async function installation(label: string): Promise<Installation> {
  databaseCounter += 1;
  const name = `ekk_events_${process.pid}_${databaseCounter}_${label}_${randomBytes(3).toString("hex")}`;
  trackedDatabases.add(name);
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  await applyCoreMigrations(url);
  await assertRestrictedRuntime(url);
  const { pool, close } = createValidatedPostgresPool(url);
  const runtime = await connect(url);
  const second = await connect(url);
  const owner = await connect(ownerUrlFor(url));
  return {
    url,
    pool,
    runtime,
    second,
    owner,
    close: async () => {
      for (const client of [runtime, second, owner]) {
        await client.end().catch(() => undefined);
      }
      await close();
      await dropRestrictedDatabase(name);
      trackedDatabases.delete(name);
    },
  };
}

interface StoredEvent {
  readonly id: string;
  readonly stream: string;
  readonly stream_version: string;
  readonly xid: string;
  readonly type: string;
  readonly version: number;
  readonly payload: Record<string, unknown>;
}

async function events(client: Client | Pool, stream?: string): Promise<StoredEvent[]> {
  return rows<StoredEvent>(
    client,
    `SELECT e.id::text, e.stream, e.stream_version::text, e.xid::text, e.type, e.version, e.payload
       FROM ekklesia_core_event AS e
      WHERE $1::text IS NULL OR e.stream = $1
      ORDER BY e.stream, e.stream_version`,
    [stream ?? null],
  );
}

async function eventCount(client: Client | Pool): Promise<number> {
  return Number(
    (await rows<{ n: string }>(client, "SELECT count(*)::text AS n FROM ekklesia_core_event"))[0]
      ?.n,
  );
}

const typesOf = (list: readonly StoredEvent[]) => list.map((event) => event.type);
const versionsOf = (list: readonly StoredEvent[]) =>
  list.map((event) => Number(event.stream_version));

async function insertUser(client: Client, id: string, email = `${id}@example.org`): Promise<void> {
  await client.query("INSERT INTO ekklesia_core_user (id, name, email) VALUES ($1, $2, $3)", [
    id,
    `Name ${id}`,
    email,
  ]);
}

/** Better Auth, in this process, over the runtime role's pool: its own sign-up, update, and delete. */
function betterAuthOver(pool: Pool) {
  return betterAuth({
    baseURL: "http://127.0.0.1:3000",
    database: drizzleAdapter(drizzle(pool, { schema: identityAdapterSchema }), {
      provider: "pg",
      schema: identityAdapterSchema,
    }),
    emailAndPassword: { autoSignIn: false, disableSignUp: false, enabled: true },
    logger: { disabled: true },
    secret: "event-log-integration-secret-0123456789abc",
  });
}

async function userIdFor(client: Client | Pool, email: string): Promise<string> {
  const found = await rows<{ id: string }>(
    client,
    "SELECT id FROM ekklesia_core_user WHERE email = $1",
    [email],
  );
  if (found[0] === undefined) {
    throw new HarnessError("The user was not created.");
  }
  return found[0].id;
}

/** Waits until `client`'s backend is blocked on a lock, read from another runtime connection. */
async function waitUntilBlocked(observer: Client, blocked: Client): Promise<void> {
  const pid = (blocked as unknown as { processID: number }).processID;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const state = await rows<{ wait: string | null }>(
      observer,
      "SELECT wait_event_type AS wait FROM pg_stat_activity WHERE pid = $1",
      [pid],
    );
    if (state[0]?.wait === "Lock") {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new HarnessError("The second transaction never waited for the stream.");
}

describe("an event exists if and only if its change committed (ADR 0075 §5, slice 2)", () => {
  let install: Installation;
  beforeAll(async () => {
    install = await installation("iff");
  }, 120_000);
  afterAll(async () => install?.close());

  it("records Better Auth's sign-up, its update of the name, email, and verification, and its deletion", async () => {
    const auth = betterAuthOver(install.pool);
    await auth.api.signUpEmail({
      body: { email: "grace@example.org", name: "Grace", password: "a passphrase long enough" },
    });
    const id = await userIdFor(install.runtime, "grace@example.org");
    const context = await auth.$context;
    await context.internalAdapter.updateUser(id, { name: "Grace H." });
    await context.internalAdapter.updateUser(id, {
      email: "grace.h@example.org",
      emailVerified: true,
    });
    await context.internalAdapter.updateUser(id, { image: "https://example.org/g.png" });
    await context.internalAdapter.deleteUser(id);

    const stream = await events(install.runtime, `account:${id}`);
    expect(typesOf(stream)).toEqual([
      "core.account.created",
      "core.account.identity-changed",
      "core.account.identity-changed",
      "core.account.deleted",
    ]);
    expect(versionsOf(stream)).toEqual([1, 2, 3, 4]);
    expect(stream.map((event) => event.payload)).toEqual([
      { accountId: id },
      { accountId: id, changed: ["display-name"] },
      { accountId: id, changed: ["sign-in-email", "email-verification"] },
      { accountId: id },
    ]);
    expect(stream.every((event) => event.version === 1)).toBe(true);
    // No name, email, or image ever reaches the log.
    const text = JSON.stringify(await events(install.runtime));
    for (const secret of ["Grace", "grace@", "grace.h@", "example.org/g.png"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("records an Account created by Core's bootstrap command", async () => {
    const identity = createIdentityDrizzleDatabase(install.url, {});
    try {
      await createBootstrapIdentityCreator(
        identity.db,
        NO_INSTALLATION_CONTEXT,
      )({
        email: "initial@example.org",
        name: "Initial Administrator",
        password: "a passphrase long enough",
      });
    } finally {
      await identity.close();
    }
    const id = await userIdFor(install.runtime, "initial@example.org");
    expect(typesOf(await events(install.runtime, `account:${id}`))).toEqual([
      "core.account.created",
    ]);
  });

  it("records direct SQL, and an update that touches no identity field appends nothing", async () => {
    await insertUser(install.runtime, "sql-1");
    await install.runtime.query(
      "UPDATE ekklesia_core_user SET updated_at = now() + interval '1 second' WHERE id = 'sql-1'",
    );
    await install.runtime.query("UPDATE ekklesia_core_user SET name = name WHERE id = 'sql-1'");
    await install.runtime.query(
      "UPDATE ekklesia_core_user SET email_verified = true WHERE id = 'sql-1'",
    );
    await install.runtime.query("DELETE FROM ekklesia_core_user WHERE id = 'sql-1'");
    const stream = await events(install.runtime, "account:sql-1");
    expect(typesOf(stream)).toEqual([
      "core.account.created",
      "core.account.identity-changed",
      "core.account.deleted",
    ]);
    expect(stream[1]?.payload).toEqual({ accountId: "sql-1", changed: ["email-verification"] });
  });

  it("appends nothing for a change that rolls back, and leaves no gap in the stream's versions", async () => {
    await insertUser(install.runtime, "rollback-1");
    const before = await eventCount(install.runtime);

    await install.runtime.query("BEGIN");
    await install.runtime.query(
      "UPDATE ekklesia_core_user SET name = 'Rolled' WHERE id = 'rollback-1'",
    );
    expect(versionsOf(await events(install.runtime, "account:rollback-1"))).toEqual([1, 2]);
    await install.runtime.query("ROLLBACK");

    await install.runtime.query("BEGIN");
    await insertUser(install.runtime, "rollback-2");
    await install.runtime.query("ROLLBACK");

    expect(await eventCount(install.runtime)).toBe(before);
    expect(await events(install.runtime, "account:rollback-2")).toEqual([]);
    const heads = await rows<{ stream: string; last_version: string }>(
      install.runtime,
      "SELECT stream, last_version::text FROM ekklesia_core_event_stream WHERE stream LIKE 'account:rollback-%' ORDER BY stream",
    );
    expect(heads).toEqual([{ stream: "account:rollback-1", last_version: "1" }]);

    await install.runtime.query(
      "UPDATE ekklesia_core_user SET name = 'Kept' WHERE id = 'rollback-1'",
    );
    expect(versionsOf(await events(install.runtime, "account:rollback-1"))).toEqual([1, 2]);
  });

  it("writes each event's transaction id, a fresh id, and the transaction's time", async () => {
    await install.runtime.query("BEGIN");
    await insertUser(install.runtime, "xid-1");
    const [own] = await rows<{ xid: string; now: string }>(
      install.runtime,
      "SELECT pg_current_xact_id()::text AS xid, now()::text AS now",
    );
    await install.runtime.query("COMMIT");
    const [event] = await rows<{ xid: string; occurred_at: string; id: string }>(
      install.runtime,
      "SELECT xid::text, occurred_at::text, id::text FROM ekklesia_core_event WHERE stream = 'account:xid-1'",
    );
    expect(event?.xid).toBe(own?.xid);
    expect(event?.occurred_at).toBe(own?.now);
    expect(event?.id).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it("refuses an Account change whose identifier is not a valid account reference, so no change commits without its event", async () => {
    // From migration 0024 a new identifier outside the creation rule is refused before the capture
    // sees it (ADR 0100 §3). The capture's own refusal is shown with the creation rule lifted, as for
    // an Account created before 0024: 129 code points, outside the contract.
    const outside = await errorOf(() => insertUser(install.runtime, " padded"));
    expect(outside.message).toBe(
      "ekklesia accounts: a new Account identifier must be a letter or digit, then up to 127 letters, digits, underscores, or hyphens",
    );
    const tooLong = "p".repeat(129);
    const error = await errorOf(() =>
      asAccountsCreatedBefore0024(install.owner, (client) => insertUser(client as Client, tooLong)),
    );
    expect(error.message).toContain("not a valid account reference");
    expect(
      await rows(install.runtime, "SELECT 1 FROM ekklesia_core_user WHERE id IN (' padded', $1)", [
        tooLong,
      ]),
    ).toEqual([]);
  });
});

describe("bulk paths that fire row triggers write one event per changed row (ADR 0085 §3.4)", () => {
  let install: Installation;
  beforeAll(async () => {
    install = await installation("bulk");
  }, 120_000);
  afterAll(async () => install?.close());

  it("COPY … FROM STDIN", async () => {
    const copied = await copyFrom(
      install.runtime,
      "COPY ekklesia_core_user (id, name, email) FROM STDIN",
      "copy-1\tOne\tcopy-1@example.org\ncopy-2\tTwo\tcopy-2@example.org\ncopy-3\tThree\tcopy-3@example.org\n",
    );
    expect(copied).toBe(3);
    for (const id of ["copy-1", "copy-2", "copy-3"]) {
      expect(typesOf(await events(install.runtime, `account:${id}`))).toEqual([
        "core.account.created",
      ]);
    }
  });

  it("multi-row INSERT, UPDATE, and DELETE", async () => {
    await install.runtime.query(
      `INSERT INTO ekklesia_core_user (id, name, email)
       VALUES ('multi-1', 'A', 'multi-1@example.org'), ('multi-2', 'B', 'multi-2@example.org'),
              ('multi-3', 'C', 'multi-3@example.org')`,
    );
    const updated = await install.runtime.query(
      "UPDATE ekklesia_core_user SET name = name || '!' WHERE id LIKE 'multi-%'",
    );
    const deleted = await install.runtime.query(
      "DELETE FROM ekklesia_core_user WHERE id LIKE 'multi-%'",
    );
    expect([updated.rowCount, deleted.rowCount]).toEqual([3, 3]);
    for (const id of ["multi-1", "multi-2", "multi-3"]) {
      expect(typesOf(await events(install.runtime, `account:${id}`))).toEqual([
        "core.account.created",
        "core.account.identity-changed",
        "core.account.deleted",
      ]);
    }
  });

  it("INSERT … ON CONFLICT, both DO UPDATE and DO NOTHING", async () => {
    await insertUser(install.runtime, "upsert-1");
    await install.runtime.query(
      `INSERT INTO ekklesia_core_user (id, name, email)
       VALUES ('upsert-1', 'Renamed', 'upsert-1@example.org'), ('upsert-2', 'New', 'upsert-2@example.org')
       ON CONFLICT (id) DO UPDATE SET name = excluded.name`,
    );
    await install.runtime.query(
      `INSERT INTO ekklesia_core_user (id, name, email)
       VALUES ('upsert-1', 'Ignored', 'upsert-1@example.org') ON CONFLICT DO NOTHING`,
    );
    expect(typesOf(await events(install.runtime, "account:upsert-1"))).toEqual([
      "core.account.created",
      "core.account.identity-changed",
    ]);
    expect(typesOf(await events(install.runtime, "account:upsert-2"))).toEqual([
      "core.account.created",
    ]);
  });

  it("MERGE, inserting, updating, and deleting", async () => {
    await insertUser(install.runtime, "merge-1");
    await insertUser(install.runtime, "merge-2");
    await install.runtime.query(
      `MERGE INTO ekklesia_core_user AS u
       USING (VALUES ('merge-1', 'update', 'Merged'), ('merge-2', 'delete', NULL),
                     ('merge-3', 'insert', 'Inserted')) AS s(id, action, name)
          ON u.id = s.id
        WHEN MATCHED AND s.action = 'update' THEN UPDATE SET name = s.name
        WHEN MATCHED AND s.action = 'delete' THEN DELETE
        WHEN NOT MATCHED THEN INSERT (id, name, email) VALUES (s.id, s.name, s.id || '@example.org')`,
    );
    expect(typesOf(await events(install.runtime, "account:merge-1"))).toEqual([
      "core.account.created",
      "core.account.identity-changed",
    ]);
    expect(typesOf(await events(install.runtime, "account:merge-2"))).toEqual([
      "core.account.created",
      "core.account.deleted",
    ]);
    expect(typesOf(await events(install.runtime, "account:merge-3"))).toEqual([
      "core.account.created",
    ]);
  });
});

describe("ordering within a stream (ADR 0075 §3, *Ordering*)", () => {
  let install: Installation;
  beforeAll(async () => {
    install = await installation("order");
  }, 120_000);
  afterAll(async () => install?.close());

  it("makes a second transaction on the same stream wait, then take the next version in commit order, though its transaction id is smaller", async () => {
    await insertUser(install.runtime, "contended");
    const observer = await connect(install.url);
    try {
      // The second transaction takes its id first, so it holds the smaller one.
      await install.second.query("BEGIN");
      const [early] = await rows<{ xid: string }>(
        install.second,
        "SELECT pg_current_xact_id()::text AS xid",
      );
      await install.runtime.query("BEGIN");
      await install.runtime.query(
        "UPDATE ekklesia_core_user SET name = 'First' WHERE id = 'contended'",
      );
      const waiting = install.second.query(
        "UPDATE ekklesia_core_user SET name = 'Second' WHERE id = 'contended'",
      );
      await waitUntilBlocked(observer, install.second);
      await install.runtime.query("COMMIT");
      await waiting;
      await install.second.query("COMMIT");

      const stream = await events(install.runtime, "account:contended");
      expect(versionsOf(stream)).toEqual([1, 2, 3]);
      expect(stream[2]?.xid).toBe(early?.xid);
      expect(BigInt(stream[2]?.xid ?? "0")).toBeLessThan(BigInt(stream[1]?.xid ?? "0"));
    } finally {
      await observer.end().catch(() => undefined);
    }
  });

  it("gives a waiting transaction the version a rolled-back one would have had: no gap", async () => {
    await insertUser(install.runtime, "contended-rollback");
    const observer = await connect(install.url);
    try {
      await install.runtime.query("BEGIN");
      await install.runtime.query(
        "UPDATE ekklesia_core_user SET name = 'Abandoned' WHERE id = 'contended-rollback'",
      );
      const waiting = install.second.query(
        "UPDATE ekklesia_core_user SET name = 'Kept' WHERE id = 'contended-rollback'",
      );
      await waitUntilBlocked(observer, install.second);
      await install.runtime.query("ROLLBACK");
      await waiting;
      const stream = await events(install.runtime, "account:contended-rollback");
      expect(versionsOf(stream)).toEqual([1, 2]);
      expect(stream[1]?.payload).toEqual({
        accountId: "contended-rollback",
        changed: ["display-name"],
      });
    } finally {
      await observer.end().catch(() => undefined);
    }
  });

  it("keeps every stream gap-free under concurrent writers on several Accounts", async () => {
    const ids = Array.from({ length: 4 }, (_, index) => `busy-${index}`);
    for (const id of ids) {
      await insertUser(install.runtime, id);
    }
    const clients = await Promise.all(Array.from({ length: 4 }, () => connect(install.url)));
    try {
      await Promise.all(
        clients.map(async (client, worker) => {
          for (let round = 0; round < 10; round += 1) {
            const id = ids[(worker + round) % ids.length] as string;
            await client.query("UPDATE ekklesia_core_user SET name = $2 WHERE id = $1", [
              id,
              `w${worker}r${round}`,
            ]);
          }
        }),
      );
    } finally {
      await Promise.all(clients.map((client) => client.end().catch(() => undefined)));
    }
    let total = 0;
    for (const id of ids) {
      const versions = versionsOf(await events(install.runtime, `account:${id}`));
      expect(versions).toEqual(versions.map((_, index) => index + 1));
      total += versions.length - 1;
    }
    expect(total).toBe(40);
  });
});

describe("the runtime role cannot append, change, or remove events or delivery state (ADR 0085 §2)", () => {
  let install: Installation;
  beforeAll(async () => {
    install = await installation("forge");
    await insertUser(install.runtime, "victim");
  }, 120_000);
  afterAll(async () => install?.close());

  const statements: Readonly<Record<string, readonly string[]>> = {
    ekklesia_core_event: [
      `INSERT INTO ekklesia_core_event (id, stream, stream_version, xid, type, version, occurred_at, payload)
       VALUES (gen_random_uuid(), 'account:victim', 2, pg_current_xact_id(), 'core.account.deleted', 1, now(), '{"accountId":"victim"}')`,
      "UPDATE ekklesia_core_event SET type = 'core.account.deleted'",
      "DELETE FROM ekklesia_core_event",
      "TRUNCATE ekklesia_core_event",
    ],
    ekklesia_core_event_stream: [
      "INSERT INTO ekklesia_core_event_stream (stream, last_version) VALUES ('account:forged', 1)",
      "UPDATE ekklesia_core_event_stream SET last_version = last_version + 1",
      "DELETE FROM ekklesia_core_event_stream",
      "TRUNCATE ekklesia_core_event_stream",
    ],
    ekklesia_core_event_consumer: [
      "INSERT INTO ekklesia_core_event_consumer (module_id, subscription_id) VALUES ('people', 'accounts')",
      "UPDATE ekklesia_core_event_consumer SET generation = generation + 1",
      "DELETE FROM ekklesia_core_event_consumer",
      "TRUNCATE ekklesia_core_event_consumer",
    ],
    ekklesia_core_event_deferred_stream: [
      `INSERT INTO ekklesia_core_event_deferred_stream (consumer_id, stream, from_version, through_version, state, first_failure_at)
       VALUES (1, 'account:victim', 1, 1, 'parked', now())`,
      "UPDATE ekklesia_core_event_deferred_stream SET state = 'parked'",
      "DELETE FROM ekklesia_core_event_deferred_stream",
      "TRUNCATE ekklesia_core_event_deferred_stream",
    ],
    ekklesia_core_event_delivery: [
      "INSERT INTO ekklesia_core_event_delivery (id) VALUES ('singleton')",
      "UPDATE ekklesia_core_event_delivery SET restore_detected_at = NULL, latest_snapshot = NULL",
      "DELETE FROM ekklesia_core_event_delivery",
      "TRUNCATE ekklesia_core_event_delivery",
    ],
  };

  for (const [table, list] of Object.entries(statements)) {
    it(`refuses INSERT, UPDATE, DELETE, and TRUNCATE on ${table} with 42501`, async () => {
      const before = await events(install.runtime);
      for (const statement of list) {
        const error = await errorOf(() => install.runtime.query(statement));
        expect(error.code, statement).toBe("42501");
      }
      expect(await events(install.runtime)).toEqual(before);
    });
  }

  it("keeps every table readable, as ADR 0075's privacy rules assume", async () => {
    for (const table of Object.keys(statements)) {
      await expect(install.runtime.query(`SELECT * FROM ${table} LIMIT 1`)).resolves.toBeDefined();
    }
  });

  it("refuses a direct call of every event function: no EXECUTE for the runtime role, and trigger-only for the owner", async () => {
    for (const name of [
      "ekklesia_core_event_capture_user",
      "ekklesia_core_event_refuse_truncate",
      "ekklesia_core_event_refuse_identifier_change",
    ]) {
      const error = await errorOf(() => install.runtime.query(`SELECT ${name}()`));
      expect(error.code, name).toBe("42501");
    }
    const owner = await errorOf(() =>
      install.owner.query("SELECT ekklesia_core_event_capture_user()"),
    );
    expect(owner.message).toContain("trigger functions can only be called as triggers");
  });

  it("cannot create a trigger with the capture function, or change how triggers fire", async () => {
    const created = await errorOf(() =>
      install.runtime.query(
        `CREATE TRIGGER forged AFTER INSERT ON ekklesia_core_user
           FOR EACH ROW EXECUTE FUNCTION ekklesia_core_event_capture_user()`,
      ),
    );
    expect(created.code).toBe("42501");
    const replica = await errorOf(() =>
      install.runtime.query("SET session_replication_role = replica"),
    );
    expect(replica.code).toBe("42501");
    const ownerRole = (
      await rows<{ owner: string }>(install.owner, "SELECT current_user AS owner")
    )[0]?.owner;
    const owner = await errorOf(() =>
      install.runtime.query("SELECT set_config('role', $1, true)", [ownerRole]),
    );
    expect(owner.code).toBe("42501");
  });

  it("refuses the capture function anywhere but its own trigger: another table, or another trigger name, fails the statement and appends nothing", async () => {
    await install.owner.query(
      `CREATE TABLE test_lookalike (id text PRIMARY KEY, name text, email text, email_verified boolean);
       CREATE TRIGGER ekklesia_core_user_event_capture AFTER INSERT ON test_lookalike
         FOR EACH ROW EXECUTE FUNCTION ekklesia_core_event_capture_user()`,
    );
    const before = await eventCount(install.owner);
    const elsewhere = await errorOf(() =>
      install.owner.query(
        "INSERT INTO test_lookalike VALUES ('victim', 'x', 'x@example.org', false)",
      ),
    );
    expect(elsewhere.message).toContain("captured only by Core's own trigger");

    await install.owner.query("BEGIN");
    await install.owner.query(
      `CREATE TRIGGER renamed_capture AFTER INSERT ON ekklesia_core_user
         FOR EACH ROW EXECUTE FUNCTION ekklesia_core_event_capture_user()`,
    );
    const renamed = await errorOf(() =>
      install.owner.query(
        "INSERT INTO ekklesia_core_user (id, name, email) VALUES ('renamed', 'R', 'renamed@example.org')",
      ),
    );
    expect(renamed.message).toContain("captured only by Core's own trigger");
    await install.owner.query("ROLLBACK");
    await install.owner.query("DROP TABLE test_lookalike");
    expect(await eventCount(install.owner)).toBe(before);
  });
});

describe("changes the row triggers do not see are refused (ADR 0085 §3)", () => {
  let install: Installation;
  beforeAll(async () => {
    install = await installation("refuse");
    await insertUser(install.runtime, "kept-1");
    await insertUser(install.runtime, "kept-2");
  }, 120_000);
  afterAll(async () => install?.close());

  async function unchanged(): Promise<void> {
    expect(
      (
        await rows<{ id: string }>(install.runtime, "SELECT id FROM ekklesia_core_user ORDER BY id")
      ).map((row) => row.id),
    ).toEqual(["kept-1", "kept-2"]);
    expect(await eventCount(install.runtime)).toBe(2);
  }

  const forms = [
    "TRUNCATE ekklesia_core_user",
    "TRUNCATE ekklesia_core_user CASCADE",
    "TRUNCATE ekklesia_core_session, ekklesia_core_user CASCADE",
    "TRUNCATE ONLY ekklesia_core_user CASCADE",
  ];

  it("refuses TRUNCATE of the Account table in every form with 42501 as the runtime role", async () => {
    for (const statement of forms) {
      const error = await errorOf(() => install.runtime.query(statement));
      expect(error.code, statement).toBe("42501");
    }
    await unchanged();
  });

  it("refuses it by the trigger as the owner, through CASCADE and a list included", async () => {
    for (const statement of forms.slice(1)) {
      const error = await errorOf(() => install.owner.query(statement));
      expect(error.message, statement).toContain("TRUNCATE of ekklesia_core_user is refused");
    }
    // Without CASCADE the referencing tables refuse first; either way nothing changes.
    await errorOf(() => install.owner.query(forms[0] as string));
    await unchanged();
  });

  it("refuses TRUNCATE of every event-log table as the owner", async () => {
    for (const table of [
      "ekklesia_core_event",
      "ekklesia_core_event_stream",
      "ekklesia_core_event_consumer",
      "ekklesia_core_event_deferred_stream",
      "ekklesia_core_event_delivery",
    ]) {
      const error = await errorOf(() => install.owner.query(`TRUNCATE ${table} CASCADE`));
      expect(error.message, table).toContain("is refused");
    }
    await unchanged();
  });

  it("refuses a change of an Account's identifier, as the runtime role and as the owner", async () => {
    for (const client of [install.runtime, install.owner]) {
      const error = await errorOf(() =>
        client.query("UPDATE ekklesia_core_user SET id = 'renamed' WHERE id = 'kept-1'"),
      );
      expect(error.message).toContain("identifier never changes");
    }
    await unchanged();
  });
});

describe("the protection check covers the event log (ADR 0085 §2.6, #189)", () => {
  let install: Installation;
  beforeAll(async () => {
    install = await installation("protect");
  }, 120_000);
  afterAll(async () => install?.close());

  it("passes on a clean installation, with the audit's capture triggers and the event triggers side by side", async () => {
    const integrity = await checkSecurityAuditIntegrity(install.pool);
    expect(integrity.problems).toEqual([]);
    expect(integrity.ok).toBe(true);
    const [check] = eventLogChecks(await readEventLogDiagnosis(install.pool));
    expect(check?.status).toBe("pass");
  });

  async function problemsAfter(tamper: string): Promise<string[]> {
    await install.owner.query("BEGIN");
    try {
      await install.owner.query(tamper);
      const integrity = await checkSecurityAuditIntegrity(install.owner);
      expect(integrity.ok).toBe(false);
      return integrity.problems
        .filter(isEventLogIntegrityProblem)
        .map(describeSecurityAuditIntegrityProblem);
    } finally {
      await install.owner.query("ROLLBACK");
    }
  }

  it("fails on a disabled or merely ENABLEd capture trigger, and on a missing refusal", async () => {
    expect(
      await problemsAfter(
        "ALTER TABLE ekklesia_core_user DISABLE TRIGGER ekklesia_core_user_event_capture",
      ),
    ).toEqual(["Trigger ekklesia_core_user_event_capture is disabled or no longer ENABLE ALWAYS."]);
    expect(
      await problemsAfter(
        "ALTER TABLE ekklesia_core_user ENABLE TRIGGER ekklesia_core_user_refuse_identifier_change",
      ),
    ).toEqual([
      "Trigger ekklesia_core_user_refuse_identifier_change is disabled or no longer ENABLE ALWAYS.",
    ]);
    expect(
      await problemsAfter(
        "DROP TRIGGER ekklesia_core_event_stream_refuse_truncate ON ekklesia_core_event_stream",
      ),
    ).toEqual(["Trigger ekklesia_core_event_stream_refuse_truncate is missing."]);
  });

  it("fails on an altered capture function, including one that is no longer a definer", async () => {
    const original = (
      await rows<{ src: string }>(
        install.owner,
        "SELECT prosrc AS src FROM pg_proc WHERE proname = 'ekklesia_core_event_capture_user'",
      )
    )[0]?.src as string;
    expect(
      await problemsAfter(
        `CREATE OR REPLACE FUNCTION ekklesia_core_event_capture_user() RETURNS trigger
         LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
         AS $body$ BEGIN RETURN NULL; END; $body$`,
      ),
    ).toEqual([
      "Function ekklesia_core_event_capture_user() no longer matches this release's definition.",
    ]);
    expect(
      await problemsAfter(
        `CREATE OR REPLACE FUNCTION ekklesia_core_event_capture_user() RETURNS trigger
         LANGUAGE plpgsql SECURITY INVOKER AS $body$${original}$body$`,
      ),
    ).toContain(
      "Function ekklesia_core_event_capture_user() no longer matches this release's definition.",
    );
  });

  it("fails on an unexpected trigger on an event-log table", async () => {
    expect(
      await problemsAfter(
        `CREATE TRIGGER sneaky BEFORE INSERT ON ekklesia_core_event
           FOR EACH ROW EXECUTE FUNCTION ekklesia_core_event_refuse_identifier_change()`,
      ),
    ).toEqual(["Table ekklesia_core_event has a trigger the release does not install: sneaky."]);
  });

  it("makes Doctor fail, sanitized, while capture is off, and shows why: changes made then left no event", async () => {
    await install.owner.query(
      "ALTER TABLE ekklesia_core_user DISABLE TRIGGER ekklesia_core_user_event_capture",
    );
    try {
      await insertUser(install.runtime, "unseen");
      expect(await events(install.runtime, "account:unseen")).toEqual([]);
      const [check] = eventLogChecks(await readEventLogDiagnosis(install.pool));
      expect(check?.status).toBe("failure");
      expect(check?.summary).toBe("Event log protections changed");
      const text = check?.details.join("\n") ?? "";
      expect(text).toContain("ekklesia_core_user_event_capture");
      expect(text).not.toMatch(/SELECT |ALTER TABLE|unseen|postgres(ql)?:\/\//u);
    } finally {
      await install.owner.query(
        "ALTER TABLE ekklesia_core_user ENABLE ALWAYS TRIGGER ekklesia_core_user_event_capture",
      );
    }
    expect((await checkSecurityAuditIntegrity(install.pool)).ok).toBe(true);
  });

  it("is checked exactly by Doctor's privilege comparison: every new object as the manifest says", async () => {
    const [roles, privileges, ownerRights] = databaseRoleChecks(
      await readDatabaseRoleDiagnosis(install.url, {
        connectionTimeoutMs: 10_000,
        operationTimeoutMs: 30_000,
      }),
      { migrationCredentialInEnvironment: false, modulePrefixes: [] },
    );
    expect([roles?.status, privileges?.status, ownerRights?.status]).toEqual([
      "pass",
      "pass",
      "pass",
    ]);
    const grants = await rows<{ object: string; privilege: string }>(
      install.owner,
      `SELECT c.relname AS object, a.privilege_type AS privilege
         FROM pg_class c, aclexplode(c.relacl) a
        WHERE c.relname LIKE 'ekklesia_core_event%' AND c.relkind = 'r'
          AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)
        ORDER BY 1, 2`,
      [(await rows<{ user: string }>(install.runtime, "SELECT current_user AS user"))[0]?.user],
    );
    expect(new Set(grants.map((grant) => grant.privilege))).toEqual(new Set(["SELECT"]));
    // The log, the heads, consumers, deferred streams, the delivery row, and retention snapshots.
    expect(grants).toHaveLength(6);
    const executable = await rows<{ name: string }>(
      install.runtime,
      `SELECT p.proname AS name FROM pg_proc p
        WHERE p.proname LIKE 'ekklesia_core_event_%' AND has_function_privilege(p.oid, 'EXECUTE')
        ORDER BY 1`,
    );
    // Only the delivery transitions (task 11, ADR 0085 §4.2): never the capture function, a
    // refusal, or a helper the transitions call.
    expect(executable.map((row) => row.name)).toEqual(
      Object.entries(CORE_FUNCTION_MANIFEST)
        .filter(
          ([signature, entry]) =>
            signature.startsWith("ekklesia_core_event_") && entry.runtimeExecute,
        )
        .map(([signature]) => signature.slice(0, signature.indexOf("(")))
        .sort(),
    );
    expect(executable.map((row) => row.name)).not.toContain("ekklesia_core_event_capture_user");
  });
});

describe("restore check A (ADR 0075 §3), embedded in the capture function", () => {
  let install: Installation;
  beforeAll(async () => {
    install = await installation("restore");
  }, 120_000);
  afterAll(async () => install?.close());

  it("never fires on the cluster that recorded the snapshot", async () => {
    await install.owner.query(
      "UPDATE ekklesia_core_event_delivery SET latest_snapshot = pg_current_snapshot()",
    );
    await insertUser(install.runtime, "after-snapshot");
    const [state] = await rows<{ restored: boolean }>(
      install.runtime,
      "SELECT restore_detected_at IS NOT NULL AS restored FROM ekklesia_core_event_delivery",
    );
    expect(state?.restored).toBe(false);
  });

  it("sets the durable marker when the appending transaction is visible in the latest snapshot, and the Account change still commits", async () => {
    // A snapshot from a cluster far ahead of this one: every transaction here is visible in it.
    await install.owner.query(
      "UPDATE ekklesia_core_event_delivery SET latest_snapshot = '3:9000000000:'::pg_snapshot",
    );
    await insertUser(install.runtime, "restored");
    expect(typesOf(await events(install.runtime, "account:restored"))).toEqual([
      "core.account.created",
    ]);
    const [state] = await rows<{ restored: boolean }>(
      install.runtime,
      "SELECT restore_detected_at IS NOT NULL AS restored FROM ekklesia_core_event_delivery",
    );
    expect(state?.restored).toBe(true);
    const [check] = eventLogChecks(await readEventLogDiagnosis(install.pool));
    expect(check?.status).toBe("failure");
    expect(check?.summary).toBe("Event log: restore detected");
  });
});

describe("what an event proves, and coexistence with the security audit (ADR 0085 §2.7)", () => {
  let install: Installation;
  beforeAll(async () => {
    install = await installation("limit");
  }, 120_000);
  afterAll(async () => install?.close());

  it("records a genuine deleted event for a direct DELETE by the runtime role, and the audit records the deletion too", async () => {
    await insertUser(install.runtime, "shared-role");
    const deleted = await install.runtime.query(
      "DELETE FROM ekklesia_core_user WHERE id = 'shared-role'",
    );
    expect(deleted.rowCount).toBe(1);
    expect(typesOf(await events(install.runtime, "account:shared-role"))).toEqual([
      "core.account.created",
      "core.account.deleted",
    ]);
    const audit = await rows<{ action: string; actor_kind: string }>(
      install.runtime,
      `SELECT action, actor_kind FROM ekklesia_core_security_audit
        WHERE subject_account_id = 'shared-role' ORDER BY position`,
    );
    expect(audit).toEqual([
      { action: "account.created", actor_kind: "database" },
      { action: "account.deleted", actor_kind: "database" },
    ]);
    expect((await checkSecurityAuditIntegrity(install.pool)).ok).toBe(true);
  });

  it("matches the snapshot reader's definitions, so the dispatcher reads it through the one reader", async () => {
    const client = await install.pool.connect();
    try {
      await verifySnapshotSource(client, EVENT_LOG_SOURCE);
      await verifySnapshotCursor(client, EVENT_CONSUMER_CURSOR);
    } finally {
      client.release();
    }
  });

  it("accumulates events with no consumer: no consumer, deferred stream, or snapshot is written", async () => {
    const [state] = await rows<{
      consumers: string;
      deferred: string;
      latest: string | null;
      rebaselines: string;
    }>(
      install.runtime,
      `SELECT (SELECT count(*) FROM ekklesia_core_event_consumer)::text AS consumers,
              (SELECT count(*) FROM ekklesia_core_event_deferred_stream)::text AS deferred,
              d.latest_snapshot::text AS latest, d.rebaseline_count::text AS rebaselines
         FROM ekklesia_core_event_delivery d`,
    );
    expect(state).toEqual({ consumers: "0", deferred: "0", latest: null, rebaselines: "0" });
  });
});

describe("the delivery state must exist: a missing row fails closed, and is never recreated", () => {
  let install: Installation;
  beforeAll(async () => {
    install = await installation("delivery");
  }, 120_000);
  afterAll(async () => install?.close());

  async function deliveryRows(): Promise<{ latest: string | null; restored: boolean }[]> {
    return rows<{ latest: string | null; restored: boolean }>(
      install.runtime,
      `SELECT latest_snapshot::text AS latest, restore_detected_at IS NOT NULL AS restored
         FROM ekklesia_core_event_delivery`,
    );
  }

  it("starts with the one row present and no snapshot, and appends normally", async () => {
    expect(await deliveryRows()).toEqual([{ latest: null, restored: false }]);
    await insertUser(install.runtime, "first-run");
    expect(typesOf(await events(install.runtime, "account:first-run"))).toEqual([
      "core.account.created",
    ]);
    expect(await deliveryRows()).toEqual([{ latest: null, restored: false }]);
    const [check] = eventLogChecks(await readEventLogDiagnosis(install.pool));
    expect(check?.status).toBe("pass");
  });

  it("refuses every Account change that would append, leaving nothing, while the row is missing, and Doctor fails", async () => {
    await install.owner.query("DELETE FROM ekklesia_core_event_delivery");
    try {
      const before = await eventCount(install.runtime);
      for (const change of [
        () => insertUser(install.runtime, "while-missing"),
        () =>
          install.runtime.query(
            "UPDATE ekklesia_core_user SET name = 'Renamed' WHERE id = 'first-run'",
          ),
        () => install.runtime.query("DELETE FROM ekklesia_core_user WHERE id = 'first-run'"),
      ]) {
        const error = await errorOf(change);
        expect(error.message).toContain("the delivery state is missing");
      }
      expect(
        await rows(install.runtime, "SELECT 1 FROM ekklesia_core_user WHERE id = 'while-missing'"),
      ).toEqual([]);
      expect(
        await rows<{ name: string }>(
          install.runtime,
          "SELECT name FROM ekklesia_core_user WHERE id = 'first-run'",
        ),
      ).toEqual([{ name: "Name first-run" }]);
      expect(await eventCount(install.runtime)).toBe(before);
      expect(
        await rows(
          install.runtime,
          "SELECT 1 FROM ekklesia_core_event_stream WHERE stream = 'account:while-missing'",
        ),
      ).toEqual([]);
      // Nothing recreated the row.
      expect(await deliveryRows()).toEqual([]);

      // A change that records no event still succeeds: there is nothing to protect.
      const touched = await install.runtime.query(
        "UPDATE ekklesia_core_user SET updated_at = now() WHERE id = 'first-run'",
      );
      expect(touched.rowCount).toBe(1);

      const [check] = eventLogChecks(await readEventLogDiagnosis(install.pool));
      expect(check?.status).toBe("failure");
      expect(check?.summary).toBe("Event log delivery state missing");
      expect(check?.details.join("\n")).not.toMatch(/SELECT |DELETE |postgres(ql)?:\/\//u);
    } finally {
      await install.owner.query(
        "INSERT INTO ekklesia_core_event_delivery (id) VALUES ('singleton')",
      );
    }
  });

  it("appends again once the row is restored", async () => {
    await insertUser(install.runtime, "after-restore");
    expect(typesOf(await events(install.runtime, "account:after-restore"))).toEqual([
      "core.account.created",
    ]);
    const [check] = eventLogChecks(await readEventLogDiagnosis(install.pool));
    expect(check?.status).toBe("pass");
  });
});
