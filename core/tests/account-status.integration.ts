import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ACCOUNT_LOOKUP_MAX_IDENTIFIERS,
  AccountLookupError,
  createAuthenticatedPrincipal,
  createDevicePrincipal,
  ANONYMOUS_PRINCIPAL,
  type EkklesiaUserId,
  parseEkklesiaUserId,
  SYSTEM_ACTOR,
} from "@ekklesia/contracts";
import { Client, type Pool, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import {
  AccountStatusError,
  createAccountDisplayNameResolver,
  deactivateAccount,
  reactivateAccount,
} from "../src/account/index.js";
import { verifySecurityAudit } from "../src/audit/index.js";
import {
  CORE_ACCOUNTS_DISPLAY_NAMES_READ,
  createAuthorizationDrizzleView,
  createAuthorizationEvaluator,
  createAuthorizationFactsReader,
  createAuthorizationStore,
  reconcilePermissionRecords,
} from "../src/authorization/index.js";
import { composeObservedPermissions } from "../src/modules/index.js";
import { createValidatedPostgresPool } from "../src/database/index.js";
import { createAccountStatusLookup } from "../src/events/account-status.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  adminUrlFor,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";

/**
 * ADR 0088 against real PostgreSQL: account status, its enforcement at session creation under
 * concurrency, the last-owner rule, its events and audit records, and the module lookups. The
 * runtime role stands for the API and modules; the owner role for the operator's command, which is
 * the only writer of status (ADR 0088 §3).
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const tracked = new Set<string>();
let counter = 0;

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

async function migrate(url: string, upTo = Number.MAX_SAFE_INTEGER): Promise<void> {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-account-status-"));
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
      aggregate: { ...aggregate, migrations: aggregate.migrations.slice(0, upTo) },
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url),
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
}

afterAll(async () => {
  for (const name of tracked) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

interface Installation {
  readonly url: string;
  readonly pool: Pool;
  /** The runtime role, as the API and every module are. */
  readonly runtime: Client;
  /** The owner role, as the operator's command is. */
  readonly owner: Client;
  close(): Promise<void>;
}

async function installation(
  label: string,
  before?: (runtime: Client) => Promise<void>,
): Promise<Installation> {
  counter += 1;
  const name = `ekk_status_${process.pid}_${counter}_${label}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  const restricted = await createRestrictedDatabase(name);
  const url = restricted.runtimeUrl;
  if (before !== undefined) {
    // Everything up to 0018, as an installation that predates account status.
    await migrate(url, 19);
    const runtime = await connect(url);
    try {
      await before(runtime);
    } finally {
      await runtime.end().catch(() => undefined);
    }
  }
  await migrate(url);
  await assertRestrictedRuntime(url);
  const { pool, close } = createValidatedPostgresPool(url);
  const runtime = await connect(url);
  const owner = await connect(ownerUrlFor(url));
  return {
    close: async () => {
      await runtime.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
      await close();
      await dropRestrictedDatabase(name);
      tracked.delete(name);
    },
    owner,
    pool,
    runtime,
    url,
  };
}

const operator = { kind: "operator" } as const;

async function seedUser(client: Client, id: string): Promise<EkklesiaUserId> {
  await client.query(
    `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
       VALUES ($1, $2, $3, true, now(), now())`,
    [id, `Name of ${id}`, `${id}@example.test`],
  );
  return parseEkklesiaUserId(id);
}

async function seedSession(client: Client, userId: string, token: string): Promise<void> {
  await client.query(
    `INSERT INTO ekklesia_core_session (id, expires_at, token, created_at, updated_at, user_id)
       VALUES ($1, now() + interval '1 day', $2, now(), now(), $3)`,
    [`s_${token}`, token, userId],
  );
}

async function sessions(client: Client, userId: string): Promise<number> {
  const [row] = await rows<{ n: string }>(
    client,
    "SELECT count(*)::text AS n FROM ekklesia_core_session WHERE user_id = $1",
    [userId],
  );
  return Number(row?.n);
}

async function events(client: Client, userId: string): Promise<string[]> {
  return (
    await rows<{ type: string; stream_version: string }>(
      client,
      "SELECT type, stream_version::text FROM ekklesia_core_event WHERE stream = $1 ORDER BY stream_version",
      [`account:${userId}`],
    )
  ).map((row) => row.type);
}

interface Record {
  readonly action: string;
  readonly actor_kind: string;
  readonly subject_account_id: string | null;
  readonly target_id: string | null;
  readonly correlation_id: string | null;
  readonly metadata: Readonly<globalThis.Record<string, unknown>>;
}

async function records(client: Client, after = 0): Promise<Record[]> {
  return rows<Record>(
    client,
    `SELECT action, actor_kind, subject_account_id, target_id, correlation_id, metadata
       FROM ekklesia_core_security_audit WHERE position > $1 ORDER BY position`,
    [after],
  );
}

async function head(client: Client): Promise<number> {
  const [row] = await rows<{ head: string | null }>(
    client,
    "SELECT max(position)::text AS head FROM ekklesia_core_security_audit",
  );
  return Number(row?.head ?? "0");
}

async function statusError(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AccountStatusError) {
      return error.code;
    }
    throw error;
  }
  throw new Error("expected an AccountStatusError");
}

/** Waits until `pid` is blocked on a lock: the deterministic step of a race (no timing). */
async function waitUntilBlocked(observer: Client, pid: number): Promise<void> {
  for (let tries = 0; tries < 400; tries += 1) {
    const [row] = await rows<{ waiting: boolean }>(
      observer,
      "SELECT wait_event_type = 'Lock' AS waiting FROM pg_stat_activity WHERE pid = $1",
      [pid],
    );
    if (row?.waiting === true) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("the transaction never blocked");
}

async function pidOf(client: Client): Promise<number> {
  const [row] = await rows<{ pid: number }>(client, "SELECT pg_backend_pid() AS pid");
  return Number(row?.pid);
}

describe.sequential("account status (ADR 0074, ADR 0088)", () => {
  it("keeps every existing Account active through the migration, with nothing to migrate", async () => {
    const audit = await installation("upgrade", async (runtime) => {
      await seedUser(runtime, "u_before");
    });
    try {
      expect(await rows(audit.owner, "SELECT * FROM ekklesia_core_account_status")).toEqual([]);
      const lookup = createAccountStatusLookup(audit.pool);
      expect(await lookup.status([parseEkklesiaUserId("u_before")])).toEqual([
        { accountId: "u_before", status: "active" },
      ]);
    } finally {
      await audit.close();
    }
  });

  it("deactivates and reactivates with one event and its records each time, and a repeat writes nothing", async () => {
    const audit = await installation("transitions");
    try {
      const ada = await seedUser(audit.runtime, "u_ada");
      await seedSession(audit.runtime, ada, "t1");
      await seedSession(audit.runtime, ada, "t2");
      const start = await head(audit.owner);

      expect(
        await deactivateAccount(audit.owner, {
          accountId: ada,
          actor: operator,
          correlationId: "cli-1",
        }),
      ).toEqual({ changed: true, sessionsEnded: 2 });
      expect(await sessions(audit.runtime, ada)).toBe(0);
      // A repeat is a no-op: no event, no record.
      const afterFirst = await head(audit.owner);
      expect(await deactivateAccount(audit.owner, { accountId: ada, actor: operator })).toEqual({
        changed: false,
        sessionsEnded: 0,
      });
      expect(await head(audit.owner)).toBe(afterFirst);

      expect(
        await reactivateAccount(audit.owner, {
          accountId: ada,
          actor: operator,
          correlationId: "cli-2",
        }),
      ).toEqual({ changed: true, sessionsEnded: 0 });
      const afterReactivation = await head(audit.owner);
      expect(await reactivateAccount(audit.owner, { accountId: ada, actor: operator })).toEqual({
        changed: false,
        sessionsEnded: 0,
      });
      expect(await head(audit.owner)).toBe(afterReactivation);
      // No session came back.
      expect(await sessions(audit.runtime, ada)).toBe(0);

      expect(await events(audit.runtime, ada)).toEqual([
        "core.account.created",
        "core.account.deactivated",
        "core.account.reactivated",
      ]);
      const payloads = await rows<{ payload: unknown }>(
        audit.runtime,
        "SELECT payload FROM ekklesia_core_event WHERE stream = $1 AND type <> 'core.account.created' ORDER BY stream_version",
        [`account:${ada}`],
      );
      expect(payloads.map((row) => row.payload)).toEqual([{ accountId: ada }, { accountId: ada }]);
      expect(
        (await records(audit.owner, start)).map((record) => [
          record.action,
          record.actor_kind,
          record.subject_account_id,
          record.target_id,
          record.correlation_id,
          record.metadata,
        ]),
      ).toEqual([
        ["account.deactivated", "operator", ada, ada, "cli-1", {}],
        [
          "account.sessions.end",
          "operator",
          ada,
          ada,
          "cli-1",
          { reason: "deactivated", sessions: 2 },
        ],
        ["account.reactivated", "operator", ada, ada, "cli-2", {}],
      ]);
      const everything = JSON.stringify(
        await rows(audit.owner, "SELECT * FROM ekklesia_core_security_audit"),
      );
      expect(everything).not.toContain("Name of u_ada");
      expect(everything).not.toContain("u_ada@example.test");
      // Nothing about the changes went unrecorded.
      expect(
        (await records(audit.owner, start)).filter(
          (record) => record.action === "database.change.unattributed",
        ),
      ).toEqual([]);
      // The Account, its sign-in email, and its name are untouched.
      expect(
        await rows(audit.runtime, "SELECT id, name, email FROM ekklesia_core_user WHERE id = $1", [
          ada,
        ]),
      ).toEqual([{ email: "u_ada@example.test", id: ada, name: "Name of u_ada" }]);
    } finally {
      await audit.close();
    }
  });

  it("refuses an unknown or malformed Account, and writes nothing", async () => {
    const audit = await installation("unknown");
    try {
      const start = await head(audit.owner);
      expect(
        await statusError(deactivateAccount(audit.owner, { accountId: "nobody", actor: operator })),
      ).toBe("ACCOUNT_STATUS_ACCOUNT_NOT_FOUND");
      // Not trimmed (ADR 0100, step 273b): " padded " is its own identifier, of no Account here.
      expect(
        await statusError(
          deactivateAccount(audit.owner, { accountId: " padded ", actor: operator }),
        ),
      ).toBe("ACCOUNT_STATUS_ACCOUNT_NOT_FOUND");
      // Outside the Account identifier contract: refused before any query.
      for (const accountId of [
        "",
        "a".repeat(129),
        `a${String.fromCharCode(0)}b`,
        `a${String.fromCharCode(0xd800)}b`,
      ]) {
        expect(
          await statusError(deactivateAccount(audit.owner, { accountId, actor: operator })),
          JSON.stringify(accountId),
        ).toBe("ACCOUNT_STATUS_ACCOUNT_INVALID");
      }
      expect(await head(audit.owner)).toBe(start);
    } finally {
      await audit.close();
    }
  });

  it("gives the runtime role no write on status, refuses TRUNCATE and identifier changes, and captures direct SQL", async () => {
    const audit = await installation("sql");
    try {
      const grace = await seedUser(audit.runtime, "u_grace");
      // The shared role a module's SQL runs as cannot deactivate or reactivate anyone.
      for (const statement of [
        `INSERT INTO ekklesia_core_account_status (user_id) VALUES ('${grace}')`,
        `DELETE FROM ekklesia_core_account_status`,
        `UPDATE ekklesia_core_account_status SET deactivated_at = now()`,
        `TRUNCATE ekklesia_core_account_status`,
      ]) {
        await expect(audit.runtime.query(statement), statement).rejects.toMatchObject({
          code: "42501",
        });
      }
      // A direct change by the owner (a tool): its event is genuine, and the audit records it as
      // unattributed, by Account only.
      const start = await head(audit.owner);
      await audit.owner.query(
        `INSERT INTO ekklesia_core_account_status (user_id) VALUES ('${grace}')`,
      );
      await audit.owner.query(
        `UPDATE ekklesia_core_account_status SET deactivated_at = now() - interval '1 day'`,
      );
      await expect(
        audit.owner.query(`UPDATE ekklesia_core_account_status SET user_id = 'u_other'`),
      ).rejects.toBeTruthy();
      await expect(audit.owner.query("TRUNCATE ekklesia_core_account_status")).rejects.toBeTruthy();
      await expect(audit.owner.query("TRUNCATE ekklesia_core_user CASCADE")).rejects.toBeTruthy();
      await audit.owner.query(
        `DELETE FROM ekklesia_core_account_status WHERE user_id = '${grace}'`,
      );
      expect(await events(audit.runtime, grace)).toEqual([
        "core.account.created",
        "core.account.deactivated",
        "core.account.reactivated",
      ]);
      expect(
        (await records(audit.owner, start))
          .filter((record) => record.action === "database.change.unattributed")
          .map((record) => record.metadata),
      ).toEqual([
        { key: grace, operation: "insert", table: "ekklesia_core_account_status" },
        { key: grace, operation: "update", table: "ekklesia_core_account_status" },
        { key: grace, operation: "delete", table: "ekklesia_core_account_status" },
      ]);
    } finally {
      await audit.close();
    }
  });

  it("leaves neither the change, its event, nor its record after a rollback", async () => {
    const audit = await installation("rollback");
    try {
      const lin = await seedUser(audit.runtime, "u_lin");
      const start = await head(audit.owner);
      await audit.owner.query("BEGIN");
      await audit.owner.query(
        `INSERT INTO ekklesia_core_account_status (user_id) VALUES ('${lin}')`,
      );
      await audit.owner.query("ROLLBACK");
      expect(await events(audit.runtime, lin)).toEqual(["core.account.created"]);
      expect(await head(audit.owner)).toBe(start);
      const [stream] = await rows<{ last_version: string }>(
        audit.runtime,
        "SELECT last_version::text FROM ekklesia_core_event_stream WHERE stream = $1",
        [`account:${lin}`],
      );
      // No gap in the stream: the rolled-back version was never taken.
      expect(stream?.last_version).toBe("1");
    } finally {
      await audit.close();
    }
  });

  it("deletes a deactivated Account with exactly one deleted event, no reactivated, and nothing unattributed for its status", async () => {
    const audit = await installation("deletion");
    try {
      const mo = await seedUser(audit.runtime, "u_mo");
      await deactivateAccount(audit.owner, { accountId: mo, actor: operator });
      const start = await head(audit.owner);
      await audit.runtime.query("DELETE FROM ekklesia_core_user WHERE id = $1", [mo]);
      expect(await events(audit.runtime, mo)).toEqual([
        "core.account.created",
        "core.account.deactivated",
        "core.account.deleted",
      ]);
      const after = await records(audit.owner, start);
      expect(
        after.filter(
          (record) =>
            record.action === "database.change.unattributed" &&
            (record.metadata as { table?: string }).table === "ekklesia_core_account_status",
        ),
      ).toEqual([]);
      expect(after.map((record) => record.action)).toContain("account.deleted");
      expect(await rows(audit.owner, "SELECT * FROM ekklesia_core_account_status")).toEqual([]);
    } finally {
      await audit.close();
    }
  });

  it("refuses a new session for a deactivated Account", async () => {
    const audit = await installation("session-refusal");
    try {
      const kim = await seedUser(audit.runtime, "u_kim");
      await deactivateAccount(audit.owner, { accountId: kim, actor: operator });
      await expect(seedSession(audit.runtime, kim, "late")).rejects.toMatchObject({
        code: "EKD01",
      });
      expect(await sessions(audit.runtime, kim)).toBe(0);
      // Active again, it may sign in afresh.
      await reactivateAccount(audit.owner, { accountId: kim, actor: operator });
      await seedSession(audit.runtime, kim, "fresh");
      expect(await sessions(audit.runtime, kim)).toBe(1);
    } finally {
      await audit.close();
    }
  });

  it("leaves no session for a deactivated Account when a direct status insert races a session insert, in either order (review of #243)", async () => {
    const audit = await installation("direct-race");
    const sessionConnection = await connect(audit.url);
    const observer = await connect(adminUrlFor(audit.url));
    try {
      /** Waits until `pid` waits on a lock, or `pending` settles first: either way, with no timing. */
      const blockedOrSettled = async (pid: number, pending: Promise<unknown>) => {
        let settled = false;
        void pending.then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        for (let tries = 0; tries < 400 && !settled; tries += 1) {
          const [row] = await rows<{ waiting: boolean }>(
            observer,
            "SELECT wait_event_type = 'Lock' AS waiting FROM pg_stat_activity WHERE pid = $1",
            [pid],
          );
          if (row?.waiting === true) {
            return "blocked";
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return settled ? "settled" : "neither";
      };
      const ownerPid = await pidOf(audit.owner);
      const sessionPid = await pidOf(sessionConnection);

      // Order 1: the session insert first, left open; then a direct status insert by the owner.
      const one = await seedUser(audit.runtime, "u_direct_one");
      await sessionConnection.query("BEGIN");
      await seedSession(sessionConnection, one, "direct-1");
      const deactivating = audit.owner
        .query(`INSERT INTO ekklesia_core_account_status (user_id) VALUES ('${one}')`)
        .then(() => "inserted");
      const firstStep = await blockedOrSettled(ownerPid, deactivating);
      await sessionConnection.query("COMMIT");
      await deactivating;
      const orderOne = { sessions: await sessions(audit.runtime, one), statusInsert: firstStep };

      // Order 2: a direct status insert first, left open; then a session insert.
      const two = await seedUser(audit.runtime, "u_direct_two");
      await audit.owner.query("BEGIN");
      await audit.owner.query(
        `INSERT INTO ekklesia_core_account_status (user_id) VALUES ('${two}')`,
      );
      await sessionConnection.query("BEGIN");
      const inserting = seedSession(sessionConnection, two, "direct-2").then(
        () => "inserted",
        (error: { code?: string }) => error.code ?? "error",
      );
      const secondStep = await blockedOrSettled(sessionPid, inserting);
      await audit.owner.query("COMMIT");
      const outcome = await inserting;
      await sessionConnection.query(outcome === "inserted" ? "COMMIT" : "ROLLBACK");
      const orderTwo = {
        sessionInsert: secondStep,
        outcome,
        sessions: await sessions(audit.runtime, two),
      };
      // In both orders: no session remains for the deactivated Account. In order 1 the status insert
      // waited for the open session, then ended it; in order 2 the session insert waited for the open
      // deactivation, then was refused.
      expect({ orderOne, orderTwo }).toEqual({
        orderOne: { sessions: 0, statusInsert: "blocked" },
        orderTwo: { outcome: "EKD01", sessionInsert: "blocked", sessions: 0 },
      });
      // Each deactivation still has exactly its one event.
      expect(await events(audit.runtime, one)).toEqual([
        "core.account.created",
        "core.account.deactivated",
      ]);
      expect(await events(audit.runtime, two)).toEqual([
        "core.account.created",
        "core.account.deactivated",
      ]);
    } finally {
      await sessionConnection.end().catch(() => undefined);
      await observer.end().catch(() => undefined);
      await audit.close();
    }
  });

  it("serializes an Account's deletion with its deactivation in either order, with no deadlock and truthful events", async () => {
    const audit = await installation("delete-race");
    const deleter = await connect(audit.url);
    const observer = await connect(adminUrlFor(audit.url));
    try {
      // Deactivation first: the deletion waits for it, then removes the Account and its status row.
      const first = await seedUser(audit.runtime, "u_del_first");
      await audit.owner.query("BEGIN");
      await audit.owner.query(
        `INSERT INTO ekklesia_core_account_status (user_id) VALUES ('${first}')`,
      );
      const deleterPid = await pidOf(deleter);
      const deleting = deleter.query("DELETE FROM ekklesia_core_user WHERE id = $1", [first]);
      await waitUntilBlocked(observer, deleterPid);
      await audit.owner.query("COMMIT");
      await deleting;
      expect(await events(audit.runtime, first)).toEqual([
        "core.account.created",
        "core.account.deactivated",
        "core.account.deleted",
      ]);
      expect(await rows(audit.owner, "SELECT * FROM ekklesia_core_account_status")).toEqual([]);

      // Deletion first: the deactivation waits for it, then fails on the vanished Account, and
      // writes nothing.
      const second = await seedUser(audit.runtime, "u_del_second");
      await deleter.query("BEGIN");
      await deleter.query("DELETE FROM ekklesia_core_user WHERE id = $1", [second]);
      const ownerPid = await pidOf(audit.owner);
      const deactivating = audit.owner
        .query(`INSERT INTO ekklesia_core_account_status (user_id) VALUES ('${second}')`)
        .then(
          () => "inserted",
          (error: { code?: string }) => error.code ?? "error",
        );
      await waitUntilBlocked(observer, ownerPid);
      await deleter.query("COMMIT");
      expect(await deactivating).toBe("23503");
      expect(await events(audit.runtime, second)).toEqual([
        "core.account.created",
        "core.account.deleted",
      ]);
    } finally {
      await deleter.end().catch(() => undefined);
      await observer.end().catch(() => undefined);
      await audit.close();
    }
  });

  it("refuses a session insert or a status insert outside READ COMMITTED, where a lock wait would not refresh the view", async () => {
    const audit = await installation("isolation");
    try {
      const iso = await seedUser(audit.runtime, "u_iso");
      await audit.runtime.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await expect(seedSession(audit.runtime, iso, "rr")).rejects.toBeTruthy();
      await audit.runtime.query("ROLLBACK");
      await audit.owner.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      await expect(
        audit.owner.query(`INSERT INTO ekklesia_core_account_status (user_id) VALUES ('${iso}')`),
      ).rejects.toBeTruthy();
      await audit.owner.query("ROLLBACK");
      expect(await events(audit.runtime, iso)).toEqual(["core.account.created"]);
      expect(await sessions(audit.runtime, iso)).toBe(0);
    } finally {
      await audit.close();
    }
  });

  it("leaves no session behind when sign-in and deactivation race, in either order (ADR 0088 §4)", async () => {
    const audit = await installation("race");
    const signIn = await connect(audit.url);
    // The cluster admin: pg_stat_activity shows another role's wait state only to it.
    const observer = await connect(adminUrlFor(audit.url));
    try {
      // Deactivation first: its transaction holds the Account's row; the sign-in's session insert
      // waits, then sees the committed status and is refused.
      const first = await seedUser(audit.runtime, "u_first");
      await audit.owner.query("BEGIN");
      await audit.owner.query("SELECT id FROM ekklesia_core_user WHERE id = $1 FOR UPDATE", [
        first,
      ]);
      await audit.owner.query(
        `INSERT INTO ekklesia_core_account_status (user_id) VALUES ('${first}')`,
      );
      await audit.owner.query("DELETE FROM ekklesia_core_session WHERE user_id = $1", [first]);
      await signIn.query("BEGIN");
      const signInPid = await pidOf(signIn);
      const inserting = seedSession(signIn, first, "racing-1").then(
        () => "inserted",
        (error: { code?: string }) => error.code ?? "error",
      );
      await waitUntilBlocked(observer, signInPid);
      await audit.owner.query("COMMIT");
      expect(await inserting).toBe("EKD01");
      await signIn.query("ROLLBACK");
      expect(await sessions(audit.runtime, first)).toBe(0);

      // Sign-in first: its insert holds the row's key-share lock until it commits; the
      // deactivation waits, then deletes the session it finds.
      const second = await seedUser(audit.runtime, "u_second");
      const ownerPid = await pidOf(audit.owner);
      await signIn.query("BEGIN");
      await seedSession(signIn, second, "racing-2");
      const deactivating = deactivateAccount(audit.owner, { accountId: second, actor: operator });
      await waitUntilBlocked(observer, ownerPid);
      await signIn.query("COMMIT");
      expect(await deactivating).toEqual({ changed: true, sessionsEnded: 1 });
      expect(await sessions(audit.runtime, second)).toBe(0);
    } finally {
      await signIn.end().catch(() => undefined);
      await observer.end().catch(() => undefined);
      await audit.close();
    }
  });

  it("never deactivates the last active platform owner, even concurrently (ADR 0088 §7)", async () => {
    const audit = await installation("owners");
    const other = await connect(ownerUrlFor(audit.url));
    try {
      const store = createAuthorizationStore(createAuthorizationDrizzleView(audit.pool));
      const solo = await seedUser(audit.runtime, "u_solo");
      await store.grantPlatformOwner(solo, SYSTEM_ACTOR);
      // A single owner.
      expect(
        await statusError(deactivateAccount(audit.owner, { accountId: solo, actor: operator })),
      ).toBe("ACCOUNT_STATUS_LAST_ACTIVE_OWNER");
      // A second owner: one of them may go, not both.
      const pair = await seedUser(audit.runtime, "u_pair");
      await store.grantPlatformOwner(pair, SYSTEM_ACTOR);
      expect(
        (await deactivateAccount(audit.owner, { accountId: pair, actor: operator })).changed,
      ).toBe(true);
      expect(
        await statusError(deactivateAccount(audit.owner, { accountId: solo, actor: operator })),
      ).toBe("ACCOUNT_STATUS_LAST_ACTIVE_OWNER");
      // A revoked owner row does not count as an active owner.
      const revoked = await seedUser(audit.runtime, "u_revoked");
      await store.grantPlatformOwner(revoked, SYSTEM_ACTOR);
      await store.revokePlatformOwner(revoked, SYSTEM_ACTOR);
      expect(
        await statusError(deactivateAccount(audit.owner, { accountId: solo, actor: operator })),
      ).toBe("ACCOUNT_STATUS_LAST_ACTIVE_OWNER");
      // Reactivating the deactivated owner makes it active again; then either may go.
      await reactivateAccount(audit.owner, { accountId: pair, actor: operator });

      // Concurrently: both remaining owners at once. Exactly one succeeds.
      const settled = await Promise.allSettled([
        deactivateAccount(audit.owner, { accountId: solo, actor: operator }),
        deactivateAccount(other, { accountId: pair, actor: operator }),
      ]);
      expect(settled.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      const refused = settled.find(
        (result) => result.status === "rejected",
      ) as PromiseRejectedResult;
      expect((refused.reason as AccountStatusError).code).toBe("ACCOUNT_STATUS_LAST_ACTIVE_OWNER");
      const [active] = await rows<{ n: string }>(
        audit.runtime,
        `SELECT count(*)::text AS n FROM ekklesia_core_platform_owner o
          WHERE o.revoked_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM ekklesia_core_account_status s WHERE s.user_id = o.user_id)`,
      );
      expect(active?.n).toBe("1");
      // A non-owner is never held back by the rule, with or without an owner.
      const member = await seedUser(audit.runtime, "u_member");
      expect(
        (await deactivateAccount(audit.owner, { accountId: member, actor: operator })).changed,
      ).toBe(true);
    } finally {
      await other.end().catch(() => undefined);
      await audit.close();
    }
  });

  it("serializes two owner deactivations on the owner rows, deterministically", async () => {
    const audit = await installation("owners-ordered");
    const other = await connect(ownerUrlFor(audit.url));
    // The cluster admin: pg_stat_activity shows another role's wait state only to it.
    const observer = await connect(adminUrlFor(audit.url));
    try {
      const store = createAuthorizationStore(createAuthorizationDrizzleView(audit.pool));
      const a = await seedUser(audit.runtime, "u_a");
      const b = await seedUser(audit.runtime, "u_b");
      await store.grantPlatformOwner(a, SYSTEM_ACTOR);
      await store.grantPlatformOwner(b, SYSTEM_ACTOR);
      // The first holds every owner row, as its deactivation does, and has deactivated A.
      await audit.owner.query("BEGIN");
      await audit.owner.query("SELECT id FROM ekklesia_core_user WHERE id = $1 FOR UPDATE", [a]);
      await audit.owner.query(
        "SELECT user_id FROM ekklesia_core_platform_owner WHERE revoked_at IS NULL ORDER BY user_id FOR UPDATE",
      );
      await audit.owner.query(`INSERT INTO ekklesia_core_account_status (user_id) VALUES ('${a}')`);
      // The second waits on those rows.
      const otherPid = await pidOf(other);
      const second = deactivateAccount(other, { accountId: b, actor: operator }).then(
        () => "deactivated",
        (error: AccountStatusError) => error.code,
      );
      await waitUntilBlocked(observer, otherPid);
      await audit.owner.query("COMMIT");
      // Counting again after the first committed, it would leave no active owner.
      expect(await second).toBe("ACCOUNT_STATUS_LAST_ACTIVE_OWNER");
    } finally {
      await other.end().catch(() => undefined);
      await observer.end().catch(() => undefined);
      await audit.close();
    }
  });

  it("reports active, deactivated, and absent, in batches of at most 100", async () => {
    const audit = await installation("lookup");
    try {
      const on = await seedUser(audit.runtime, "u_on");
      const off = await seedUser(audit.runtime, "u_off");
      await deactivateAccount(audit.owner, { accountId: off, actor: operator });
      const lookup = createAccountStatusLookup(audit.pool);
      expect(await lookup.status([on, off, parseEkklesiaUserId("u_never"), on])).toEqual([
        { accountId: on, status: "active" },
        { accountId: off, status: "deactivated" },
        { accountId: "u_never", status: "absent" },
        { accountId: on, status: "active" },
      ]);
      const tooMany = Array.from({ length: ACCOUNT_LOOKUP_MAX_IDENTIFIERS + 1 }, (_, index) =>
        parseEkklesiaUserId(`u_${index}`),
      );
      await expect(lookup.status(tooMany)).rejects.toMatchObject({
        code: "ACCOUNT_LOOKUP_TOO_MANY_IDENTIFIERS",
      });
      // Inside a handler's transaction it reads that transaction's state.
      const client = await audit.pool.connect();
      try {
        await client.query("BEGIN");
        const inTransaction = createAccountStatusLookup(client);
        expect((await inTransaction.status([off]))[0]?.status).toBe("deactivated");
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    } finally {
      await audit.close();
    }
  });

  it("resolves display names only for a principal who may see them, and nothing for anyone else (ADR 0088 §8)", async () => {
    const audit = await installation("names");
    try {
      const view = createAuthorizationDrizzleView(audit.pool);
      const store = createAuthorizationStore(view);
      // An API start records Core's permissions; the evaluator reads them (ADR 0090).
      await reconcilePermissionRecords(view, {
        actor: { kind: "system" },
        observed: composeObservedPermissions([]),
      });
      const evaluator = createAuthorizationEvaluator({
        facts: createAuthorizationFactsReader(view),
      });
      const owner = await seedUser(audit.runtime, "u_owner");
      const viewer = await seedUser(audit.runtime, "u_viewer");
      const plain = await seedUser(audit.runtime, "u_plain");
      const gone = await seedUser(audit.runtime, "u_gone");
      await deactivateAccount(audit.owner, { accountId: gone, actor: operator });
      await store.grantPlatformOwner(owner, SYSTEM_ACTOR);
      await store.createGrant({
        actor: SYSTEM_ACTOR,
        permission: CORE_ACCOUNTS_DISPLAY_NAMES_READ,
        sourceKind: "explicit",
        userId: viewer,
      });
      const resolver = (
        principal: Parameters<typeof createAccountDisplayNameResolver>[0]["principal"],
        declared = true,
      ) =>
        createAccountDisplayNameResolver({ declared, evaluator, principal, queryable: audit.pool });
      const asked = [plain, gone, parseEkklesiaUserId("u_unknown")];
      const expected = [
        { accountId: plain, displayName: "Name of u_plain" },
        { accountId: gone, displayName: "Name of u_gone" },
        { accountId: "u_unknown", displayName: null },
      ];
      // Allowed: an explicit grant, and the owner bypass (until task 27b).
      expect(await resolver(createAuthenticatedPrincipal(viewer)).displayNames(asked)).toEqual(
        expected,
      );
      expect(await resolver(createAuthenticatedPrincipal(owner)).displayNames(asked)).toEqual(
        expected,
      );
      expect(JSON.stringify(expected)).not.toContain("@example.test");
      // Denied: no permission, anonymous, a device, an undeclared module: nothing at all.
      const denied = async (promise: Promise<unknown>) => {
        const error = await promise.catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(AccountLookupError);
        expect((error as AccountLookupError).code).toBe("ACCOUNT_DISPLAY_NAMES_DENIED");
      };
      await denied(resolver(createAuthenticatedPrincipal(plain)).displayNames(asked));
      await denied(resolver(ANONYMOUS_PRINCIPAL).displayNames(asked));
      await denied(
        resolver(createDevicePrincipal("00000000-0000-4000-8000-000000000001")).displayNames(asked),
      );
      await denied(resolver(createAuthenticatedPrincipal(viewer), false).displayNames(asked));
      // More than 100 identifiers: refused before anything is read.
      const tooMany = Array.from({ length: ACCOUNT_LOOKUP_MAX_IDENTIFIERS + 1 }, (_, index) =>
        parseEkklesiaUserId(`u_${index}`),
      );
      await expect(
        resolver(createAuthenticatedPrincipal(viewer)).displayNames(tooMany),
      ).rejects.toMatchObject({
        code: "ACCOUNT_LOOKUP_TOO_MANY_IDENTIFIERS",
      });
      // Nothing ever went unrecorded or inconsistent along the way.
      expect((await verifySecurityAudit(audit.pool)).inconsistent).toMatchObject({
        grantsWithoutCreation: 0,
        ownersWithoutGrant: 0,
      });
    } finally {
      await audit.close();
    }
  });
});
