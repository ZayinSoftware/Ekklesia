import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createValidatedPostgresPool } from "../src/database/index.js";
import {
  createDashboardMailProvider,
  createDashboardMailStore,
  type DashboardMailStore,
  MAIL_DOCUMENT_FILE,
  MAIL_PENDING_FILE,
  type MailChangeRequest,
  MailDirectoryError,
  type MailPendingChange,
  type MailTransitionPool,
  type MailTransitionStep,
  parseMailDocument,
  sendMailTestMessage,
  serializeMailDocument,
  serializeMailPendingChange,
} from "../src/mail/index.js";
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

/**
 * Dashboard mail's transition protocol (ADR 0107, D3) against real PostgreSQL, as the runtime role.
 *
 * What only a database can prove: that the intent and the result commit durably and once per change;
 * that the send gate trusts nothing but a committed intent, a committed applied result and no pending
 * change; that a crash at every boundary of a change (a real SIGKILL of a separate process, with its
 * connection dropped) is recovered to exactly one outcome; that PostgreSQL's transaction status is
 * asked only of the database that issued the id and only ever proves an abort; and that a restored or
 * replaced database can't confirm settings it never recorded.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const coreMigrationsDirectory = path.join(here, "..", "drizzle");
const childScript = path.join(here, "support", "mail-transition-child.mjs");
const trackedDatabases = new Set<string>();
const trackedDirectories = new Set<string>();

const OWNER = { accountId: "mail-owner" } as const;
const SETTINGS = Object.freeze({
  fromAddress: "office@example.org",
  host: "relay.example.org",
  port: 587,
  security: "starttls" as const,
  username: "office@example.org",
});

function configure(
  expectedRevision: string | null,
  password = "relay-secret-1",
): MailChangeRequest {
  return {
    actor: OWNER,
    expectedRevision,
    password: { set: password },
    settings: SETTINGS,
  };
}

async function createDatabase(
  label: string,
): Promise<{ readonly name: string; readonly url: string }> {
  const name = `ekk_mail_${process.pid}_${label}_${randomBytes(4).toString("hex")}`;
  trackedDatabases.add(name);
  const database = await createRestrictedDatabase(name);
  const emptyModules = await mkdtemp(path.join(tmpdir(), "ekklesia-mail-no-modules-"));
  try {
    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: emptyModules,
        platformVersion: "0.1.0",
      },
    });
    await applyModuleMigrations({
      aggregate,
      database: createPostgresMigrationDatabase(ownerUrlFor(database.runtimeUrl)),
      privileges: privilegesFor(database.runtimeUrl),
    });
    await assertRestrictedRuntime(database.runtimeUrl);
  } finally {
    await rm(emptyModules, { force: true, recursive: true });
  }
  return { name, url: database.runtimeUrl };
}

async function mailDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-mail-"));
  trackedDirectories.add(directory);
  await chmod(directory, 0o700);
  return directory;
}

async function query<T extends Record<string, unknown>>(
  url: string,
  text: string,
  values: unknown[] = [],
): Promise<T[]> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end().catch(() => undefined);
  }
}

interface MailRecord extends Record<string, unknown> {
  readonly action: string;
  readonly outcome: string;
  readonly reason_code: string | null;
  readonly change_id: string;
  readonly kind: string;
}

async function mailRecords(url: string): Promise<MailRecord[]> {
  return query<MailRecord>(
    url,
    `SELECT action, outcome, reason_code, metadata ->> 'changeId' AS change_id, metadata ->> 'kind' AS kind
       FROM ekklesia_core_security_audit
      WHERE source = 'core' AND action IN ('settings.mail.update', 'settings.mail.update.result')
      ORDER BY position`,
  );
}

async function exists(directory: string, name: string): Promise<boolean> {
  try {
    await readFile(path.join(directory, name));
    return true;
  } catch {
    return false;
  }
}

/** Runs one change in a separate process and kills it with SIGKILL at `step`. */
async function crashAt(
  directory: string,
  url: string,
  step: MailTransitionStep,
  request: MailChangeRequest,
): Promise<void> {
  const child = spawn("node", [childScript, directory, url, step, JSON.stringify(request)], {
    env: { PATH: process.env.PATH ?? "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`The change never reached ${step}: ${output}`));
    }, 30_000);
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.includes(`at:${step}`)) {
        clearTimeout(timer);
        child.kill("SIGKILL");
        resolve();
      } else if (output.includes("done") || output.includes("failed:")) {
        clearTimeout(timer);
        reject(new Error(`The change finished before ${step}: ${output}`));
      }
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
    } else {
      child.on("exit", () => resolve());
    }
  });
}

/** Reconciles until nothing is pending, as the API's retry timer would. */
async function settle(store: DashboardMailStore): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const state = await store.reconcile();
    if (state.status !== "pending") {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("The pending change never settled.");
}

let pools: { close: () => Promise<void> }[] = [];

function storeFor(
  directory: string,
  url: string,
  hooks?: { readonly at?: (step: MailTransitionStep) => void | Promise<void> },
): DashboardMailStore {
  const created = createValidatedPostgresPool(url);
  pools.push(created);
  const store = createDashboardMailStore({
    directory,
    pool: created.pool,
    retryInitialMs: 60_000,
    transitionWaitMs: 250,
    ...(hooks === undefined ? {} : { hooks }),
  });
  stores.push(store);
  return store;
}
const stores: DashboardMailStore[] = [];

afterAll(async () => {
  for (const store of stores) {
    store.stop();
  }
  for (const pool of pools) {
    await pool.close().catch(() => undefined);
  }
  pools = [];
  for (const name of [...trackedDatabases]) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
  for (const directory of [...trackedDirectories]) {
    await rm(directory, { force: true, recursive: true });
  }
}, 120_000);

describe.sequential("Dashboard mail's transition protocol (ADR 0107, D3)", () => {
  let database: { readonly name: string; readonly url: string };

  beforeAll(async () => {
    database = await createDatabase("protocol");
  }, 120_000);

  it("configures, updates, and clears, each with exactly one intent and one applied result", async () => {
    const directory = await mailDirectory();
    const store = storeFor(directory, database.url);
    await store.start();
    expect(await store.authorize()).toEqual({ reason: "not-configured", usable: false });

    const configured = await store.change(configure(null));
    expect(configured.status).toBe("applied");
    const revision = configured.status === "applied" ? configured.revision : null;
    const authorized = await store.authorize();
    expect(authorized.usable).toBe(true);
    expect(authorized.usable && authorized.revision).toBe(revision);
    expect(authorized.usable && authorized.config.password).toBe("relay-secret-1");
    expect(await exists(directory, MAIL_PENDING_FILE)).toBe(false);

    // A stale revision and a change that names none are refused, with nothing written.
    await expect(store.change(configure(null))).rejects.toMatchObject({
      code: "MAIL_REVISION_STALE",
    });

    const updated = await store.change({
      actor: OWNER,
      expectedRevision: revision,
      password: { keep: true },
      settings: { ...SETTINGS, port: 465, security: "implicit-tls" },
    });
    expect(updated.status).toBe("applied");
    const kept = await store.authorize();
    expect(kept.usable && kept.config.password).toBe("relay-secret-1");
    expect(kept.usable && kept.config.port).toBe(465);

    const cleared = await store.change({
      actor: OWNER,
      expectedRevision: updated.status === "applied" ? updated.revision : null,
      password: { keep: true },
      settings: null,
    });
    expect(cleared).toEqual({ revision: null, status: "applied" });
    expect(await exists(directory, MAIL_DOCUMENT_FILE)).toBe(false);
    expect(await store.authorize()).toEqual({ reason: "not-configured", usable: false });

    const records = (await mailRecords(database.url)).filter((record) =>
      [revision, updated.status === "applied" ? updated.revision : ""].includes(record.change_id),
    );
    expect(records.map((record) => [record.action, record.outcome, record.kind])).toEqual([
      ["settings.mail.update", "succeeded", "configure"],
      ["settings.mail.update.result", "succeeded", "configure"],
      ["settings.mail.update", "succeeded", "update"],
      ["settings.mail.update.result", "succeeded", "update"],
    ]);
    // Neither record carries the relay, the address, or the password.
    const raw = await query(
      database.url,
      "SELECT row_to_json(a)::text AS text FROM ekklesia_core_security_audit a WHERE action LIKE 'settings.mail.%'",
    );
    for (const row of raw) {
      expect(String(row.text)).not.toMatch(/relay\.example\.org|office@example\.org|relay-secret/u);
    }
  });

  it("never authorizes settings this database's records don't confirm, and confirms them when saved", async () => {
    const directory = await mailDirectory();
    const store = storeFor(directory, database.url);
    // As after a restore of the files without the matching database, or onto a replaced database.
    const foreign = randomUUID();
    await writeFile(
      path.join(directory, MAIL_DOCUMENT_FILE),
      serializeMailDocument({
        revision: foreign,
        settings: { ...SETTINGS, password: "relay-secret-1" },
      }),
      { mode: 0o600 },
    );
    expect(await store.authorize()).toEqual({ reason: "unconfirmed", usable: false });
    expect((await store.describe()).status).toBe("unconfirmed");

    const confirmed = await store.change({
      actor: OWNER,
      expectedRevision: foreign,
      password: { keep: true },
      settings: SETTINGS,
    });
    expect(confirmed.status).toBe("applied");
    const records = await mailRecords(database.url);
    expect(records.at(-1)).toMatchObject({ kind: "confirm", outcome: "succeeded" });
    expect((await store.authorize()).usable).toBe(true);
  });

  it("refuses unsafe files at startup, and starts with mail off for an uninitialized directory", async () => {
    const directory = await mailDirectory();
    await writeFile(path.join(directory, MAIL_DOCUMENT_FILE), "{}", { mode: 0o644 });
    await chmod(path.join(directory, MAIL_DOCUMENT_FILE), 0o644);
    await expect(storeFor(directory, database.url).start()).rejects.toBeInstanceOf(
      MailDirectoryError,
    );

    const empty = await mailDirectory();
    await chmod(empty, 0o755);
    const state = await storeFor(empty, database.url).start();
    expect(state.status).toBe("not-set-up");
  });

  it.each([
    ["staged", "abandoned"],
    ["intent-inserted", "abandoned"],
    ["intent-xid-saved", "abandoned"],
    ["intent-committed", "applied"],
    ["applied", "applied"],
    ["result-inserted", "applied"],
    ["result-committed", "applied"],
    ["resolving", "applied"],
  ] as const)(
    "recovers a crash at %s to exactly one outcome: %s",
    async (step, outcome) => {
      const directory = await mailDirectory();
      const first = storeFor(directory, database.url);
      const before = await first.change(configure(null, "first-secret"));
      const fromRevision = before.status === "applied" ? before.revision : null;

      await crashAt(directory, database.url, step, configure(fromRevision, "second-secret"));
      expect(await exists(directory, MAIL_PENDING_FILE)).toBe(true);
      // While it is pending, nothing is sent, whichever settings are on disk.
      const restarted = storeFor(directory, database.url);
      const pending = await restarted.describe();
      if (pending.status === "pending") {
        expect(await restarted.authorize()).toMatchObject({ usable: false });
      }

      await restarted.start();
      await settle(restarted);
      // A second run, as after an interrupted one, changes nothing.
      await restarted.reconcile();

      const authorized = await restarted.authorize();
      expect(authorized.usable).toBe(true);
      expect(authorized.usable && authorized.config.password).toBe(
        outcome === "applied" ? "second-secret" : "first-secret",
      );
      const document = parseMailDocument(
        await readFile(path.join(directory, MAIL_DOCUMENT_FILE), "utf8"),
      );
      const change = (await mailRecords(database.url)).filter(
        (record) => record.change_id !== fromRevision && record.change_id === document.revision,
      );
      if (outcome === "applied") {
        expect(change.map((record) => [record.action, record.outcome])).toEqual([
          ["settings.mail.update", "succeeded"],
          ["settings.mail.update.result", "succeeded"],
        ]);
      } else {
        expect(document.revision).toBe(fromRevision);
      }
      // Every change this test made has at most one intent and exactly one result.
      const all = await mailRecords(database.url);
      const results = new Map<string, number>();
      for (const record of all) {
        if (record.action === "settings.mail.update.result") {
          results.set(record.change_id, (results.get(record.change_id) ?? 0) + 1);
        }
      }
      expect([...results.values()].every((count) => count === 1)).toBe(true);
      const abandoned = all.filter(
        (record) => record.action === "settings.mail.update.result" && record.outcome === "failed",
      );
      for (const record of abandoned) {
        expect(record.reason_code).toMatch(/^(intent-not-committed|discarded)$/u);
        // An abandoned change never has an applied result as well.
        expect(
          all.some(
            (other) =>
              other.change_id === record.change_id &&
              other.action === "settings.mail.update.result" &&
              other.outcome === "succeeded",
          ),
        ).toBe(false);
      }
      expect(await exists(directory, MAIL_PENDING_FILE)).toBe(false);
    },
    60_000,
  );

  it("settles an error after COMMIT from the records, as for a lost acknowledgement", async () => {
    const directory = await mailDirectory();
    let thrown = false;
    const store = storeFor(directory, database.url, {
      at: (step) => {
        if (step === "intent-committed" && !thrown) {
          thrown = true;
          throw new Error("The acknowledgement was lost.");
        }
      },
    });
    const result = await store.change(configure(null));
    expect(result.status).toBe("applied");
    expect((await store.authorize()).usable).toBe(true);
  });

  describe("PostgreSQL's transaction status, as supporting evidence only", () => {
    async function identity(url: string) {
      const [row] = await query<{ system_identifier: string; timeline: number; oid: string }>(
        url,
        `SELECT (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier,
                (SELECT timeline_id FROM pg_control_checkpoint()) AS timeline,
                (SELECT oid FROM pg_database WHERE datname = current_database())::text AS oid`,
      );
      return {
        databaseOid: Number(row?.oid),
        systemIdentifier: String(row?.system_identifier),
        timeline: Number(row?.timeline),
      };
    }

    async function xidOf(url: string, finish: "COMMIT" | "ROLLBACK"): Promise<string> {
      const client = new Client({ connectionString: url });
      await client.connect();
      try {
        await client.query("BEGIN");
        const { rows } = await client.query("SELECT pg_current_xact_id()::text AS xid");
        await client.query(finish);
        return String(rows[0]?.xid);
      } finally {
        await client.end();
      }
    }

    async function stagePending(
      directory: string,
      change: Omit<MailPendingChange, "changeId" | "kind" | "target" | "fromRevision">,
    ): Promise<string> {
      const changeId = randomUUID();
      await writeFile(
        path.join(directory, MAIL_PENDING_FILE),
        serializeMailPendingChange({
          changeId,
          fromRevision: null,
          kind: "configure",
          target: { ...SETTINGS, password: "staged-secret" },
          ...change,
        }),
        { mode: 0o600 },
      );
      return changeId;
    }

    it("abandons a change whose transaction this database says aborted", async () => {
      const directory = await mailDirectory();
      const store = storeFor(directory, database.url);
      const changeId = await stagePending(directory, {
        database: await identity(database.url),
        intentXid: await xidOf(database.url, "ROLLBACK"),
      });
      await store.start();
      expect((await store.describe()).status).toBe("not-configured");
      expect((await mailRecords(database.url)).filter((r) => r.change_id === changeId)).toEqual([
        expect.objectContaining({ outcome: "failed", reason_code: "intent-not-committed" }),
      ]);
    });

    it("keeps mail off for a committed transaction with no record, until the owner discards it", async () => {
      const directory = await mailDirectory();
      const store = storeFor(directory, database.url);
      const changeId = await stagePending(directory, {
        database: await identity(database.url),
        intentXid: await xidOf(database.url, "COMMIT"),
      });
      // A reader that hasn't reconciled (Doctor) never calls it unresolved on a guess.
      expect(await store.describe()).toMatchObject({ pending: { changeId, state: "unexamined" } });
      const state = await store.start();
      expect(state).toMatchObject({
        pending: { changeId, state: "unresolved" },
        status: "pending",
      });
      expect(await store.authorize()).toEqual({ reason: "pending", usable: false });

      await store.discard({ actor: OWNER, changeId });
      expect((await store.describe()).status).toBe("not-configured");
      expect((await mailRecords(database.url)).filter((r) => r.change_id === changeId)).toEqual([
        expect.objectContaining({ outcome: "failed", reason_code: "discarded" }),
      ]);
    });

    it("never asks another database about an id, nor trusts one it never issued", async () => {
      for (const change of [
        // Another cluster's identity: the id means nothing here.
        {
          database: { ...(await identity(database.url)), systemIdentifier: "1" },
          intentXid: await xidOf(database.url, "ROLLBACK"),
        },
        // Another database in the same cluster.
        {
          database: { ...(await identity(database.url)), databaseOid: 1 },
          intentXid: await xidOf(database.url, "ROLLBACK"),
        },
        // An id from the future, and an id with no identity saved beside it.
        { database: await identity(database.url), intentXid: "9007199254740000" },
        { intentXid: await xidOf(database.url, "ROLLBACK") },
      ]) {
        const directory = await mailDirectory();
        const store = storeFor(directory, database.url);
        const changeId = await stagePending(directory, change);
        expect(await store.start(), JSON.stringify(change)).toMatchObject({
          pending: { changeId, state: "unresolved" },
        });
        expect(await mailRecords(database.url)).not.toContainEqual(
          expect.objectContaining({ change_id: changeId }),
        );
      }
    });

    it("keeps mail off when the files match neither side of a recorded intent", async () => {
      const directory = await mailDirectory();
      const store = storeFor(directory, database.url);
      const applied = await store.change(configure(null, "first-secret"));
      const revision = applied.status === "applied" ? applied.revision : null;
      // The intent commits, then the process dies; meanwhile mail.json is replaced by a third copy.
      await crashAt(directory, database.url, "intent-committed", configure(revision, "second"));
      const third = randomUUID();
      await writeFile(
        path.join(directory, MAIL_DOCUMENT_FILE),
        serializeMailDocument({ revision: third, settings: { ...SETTINGS, password: "third" } }),
        { mode: 0o600 },
      );
      const restarted = storeFor(directory, database.url);
      const state = await restarted.start();
      expect(state).toMatchObject({ pending: { state: "unresolved" }, status: "pending" });
      expect(await restarted.authorize()).toEqual({ reason: "pending", usable: false });

      // The owner discards it. The discarded change never authorizes anything, and the third copy,
      // which no record confirms, doesn't either until the owner saves it.
      await restarted.discard({
        actor: OWNER,
        changeId: state.pending?.changeId ?? null,
      });
      expect(await restarted.authorize()).toEqual({ reason: "unconfirmed", usable: false });
      const records = (await mailRecords(database.url)).filter(
        (record) => record.change_id === state.pending?.changeId,
      );
      expect(records.map((record) => [record.action, record.outcome, record.reason_code])).toEqual([
        ["settings.mail.update", "succeeded", null],
        ["settings.mail.update.result", "failed", "discarded"],
      ]);
    }, 60_000);
  });

  it("holds a send while this process's own change is under way", async () => {
    const directory = await mailDirectory();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached: () => void = () => undefined;
    const atApplied = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const store = storeFor(directory, database.url, {
      at: async (step) => {
        if (step === "applied") {
          reached();
          await gate;
        }
      },
    });
    const change = store.change(configure(null));
    await atApplied;
    // The document is already at the target, but the result isn't committed: no send.
    expect(await store.authorize()).toEqual({ reason: "pending", usable: false });
    release();
    expect((await change).status).toBe("applied");
    expect((await store.authorize()).usable).toBe(true);
  });
});

describe("the test message against the real store (S5b)", () => {
  let database: { readonly name: string; readonly url: string };

  beforeAll(async () => {
    database = await createDatabase("test_message");
  }, 120_000);

  /**
   * The records' pool, with `between` run once the attempt's transaction has committed and before
   * the send: the window in which another change or a clear can land.
   */
  function recordsPool(between?: () => Promise<void>): MailTransitionPool {
    const created = createValidatedPostgresPool(database.url);
    pools.push(created);
    return {
      async connect() {
        const client = await created.pool.connect();
        let attempt = false;
        return {
          async query(text: string, values?: unknown[]) {
            const result = await client.query(text, values);
            if (text.includes("ekklesia_core_security_audit_append")) {
              const envelope = JSON.parse(String(values?.[0])) as { action?: string };
              attempt = envelope.action === "settings.mail.test";
            } else if (text === "COMMIT" && attempt) {
              attempt = false;
              await between?.();
            }
            return result;
          },
          release: (destroy?: boolean | Error) => client.release(destroy),
        };
      },
    };
  }

  /** Stops the exchange at the relay's name, after the gate let it through: no relay is reached. */
  function stoppingLookup() {
    return vi.fn(async (_host: string) => {
      throw Object.assign(new Error("stop here"), { code: "ENOTFOUND" });
    });
  }

  async function testRecords(attemptId: string) {
    return query<{ action: string; metadata: Record<string, unknown>; outcome: string }>(
      database.url,
      `SELECT action, metadata, outcome
         FROM ekklesia_core_security_audit
        WHERE source = 'core' AND metadata ->> 'attemptId' = $1
        ORDER BY position`,
      [attemptId],
    );
  }

  /** Configured, as the route would find it: the revision the gate authorizes now. */
  async function configured() {
    const directory = await mailDirectory();
    const store = storeFor(directory, database.url);
    await store.start();
    await store.change(configure(null));
    const authorization = await store.authorize();
    if (!authorization.usable) {
      throw new Error("Expected usable mail settings.");
    }
    return { revision: authorization.revision, store };
  }

  it("is sent with the revision its attempt names", async () => {
    const { revision, store } = await configured();
    const lookup = stoppingLookup();
    const outcome = await sendMailTestMessage({
      actor: OWNER,
      pool: recordsPool(),
      sender: {
        provider: createDashboardMailProvider({ internalHosts: [], lookup, store }),
        revision,
        source: "dashboard",
      },
      to: "owner@example.org",
    });
    // The gate let that revision through: the exchange got as far as the relay's name.
    expect(lookup).toHaveBeenCalledWith(SETTINGS.host);
    expect(outcome.code).not.toBe("MAIL_SETTINGS_CHANGED");
    const records = await testRecords(outcome.attemptId);
    expect(records.map((record) => record.action)).toEqual([
      "settings.mail.test",
      "settings.mail.test.result",
    ]);
    expect(records[0]?.metadata).toMatchObject({ revision, source: "dashboard" });
  });

  it("is not sent when a change lands between the recorded attempt and the send", async () => {
    const { revision, store } = await configured();
    const lookup = stoppingLookup();
    let changedTo: string | null = null;
    const outcome = await sendMailTestMessage({
      actor: OWNER,
      pool: recordsPool(async () => {
        const changed = await store.change({
          actor: OWNER,
          expectedRevision: revision,
          password: { keep: true },
          settings: { ...SETTINGS, host: "other-relay.example.org" },
        });
        changedTo = changed.status === "applied" ? changed.revision : null;
      }),
      sender: {
        provider: createDashboardMailProvider({ internalHosts: [], lookup, store }),
        revision,
        source: "dashboard",
      },
      to: "owner@example.org",
    });

    expect(changedTo).not.toBeNull();
    expect(changedTo).not.toBe(revision);
    // The newer revision, now the one the gate authorizes, was not used: no relay was approached.
    expect((await store.authorize()).usable).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
    expect(outcome).toEqual({
      attemptId: expect.any(String),
      code: "MAIL_SETTINGS_CHANGED",
      result: "not-sent",
    });
    const records = await testRecords(outcome.attemptId);
    expect(records.map((record) => [record.action, record.outcome, record.metadata])).toEqual([
      [
        "settings.mail.test",
        "succeeded",
        { attemptId: outcome.attemptId, revision, source: "dashboard" },
      ],
      [
        "settings.mail.test.result",
        "failed",
        { attemptId: outcome.attemptId, code: "MAIL_SETTINGS_CHANGED", result: "not-sent" },
      ],
    ]);
    // The change committed in between, after the attempt and before its result.
    const positions = await query<{ action: string }>(
      database.url,
      `SELECT action FROM ekklesia_core_security_audit
        WHERE source = 'core'
          AND (metadata ->> 'attemptId' = $1 OR metadata ->> 'changeId' = $2)
        ORDER BY position`,
      [outcome.attemptId, changedTo],
    );
    expect(positions.map((row) => row.action)).toEqual([
      "settings.mail.test",
      "settings.mail.update",
      "settings.mail.update.result",
      "settings.mail.test.result",
    ]);
  });

  it("is not sent when the settings are cleared between the recorded attempt and the send", async () => {
    const { revision, store } = await configured();
    const lookup = stoppingLookup();
    const outcome = await sendMailTestMessage({
      actor: OWNER,
      pool: recordsPool(async () => {
        await store.change({
          actor: OWNER,
          expectedRevision: revision,
          password: { keep: true },
          settings: null,
        });
      }),
      sender: {
        provider: createDashboardMailProvider({ internalHosts: [], lookup, store }),
        revision,
        source: "dashboard",
      },
      to: "owner@example.org",
    });

    expect(await store.authorize()).toEqual({ reason: "not-configured", usable: false });
    expect(lookup).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ code: "MAIL_NOT_CONFIGURED", result: "not-sent" });
    const records = await testRecords(outcome.attemptId);
    expect(records.map((record) => [record.action, record.outcome, record.metadata])).toEqual([
      [
        "settings.mail.test",
        "succeeded",
        { attemptId: outcome.attemptId, revision, source: "dashboard" },
      ],
      [
        "settings.mail.test.result",
        "failed",
        { attemptId: outcome.attemptId, code: "MAIL_NOT_CONFIGURED", result: "not-sent" },
      ],
    ]);
  });
});
