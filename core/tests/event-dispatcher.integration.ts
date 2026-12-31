import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AccountEvent,
  AccountEventHandler,
  AccountEventHandlerContext,
  AccountEventType,
  AccountReconciler,
  AccountReconcilerContext,
  AccountReconciliationScope,
  EkklesiaUserId,
  ModuleDatabaseExecutor,
} from "@ekklesia/contracts";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deactivateAccount, reactivateAccount } from "../src/account/index.js";
import { type EventDispatcher, startEventDispatcher } from "../src/events/dispatcher.js";
import { createModuleDatabaseExecutor } from "../src/modules/database-abi.js";
import type { AccountEventSubscription } from "../src/modules/runtime.js";
import {
  auditRecords,
  connect,
  deleteUser,
  dropEventInstallations,
  type EventInstallation,
  eventInstallation,
  insertLegacyUser,
  insertUser,
  renameUser,
  rows,
  waitUntilBlocked,
} from "./support/event-installation.js";

/**
 * The event dispatcher against real PostgreSQL, as the runtime role and each module's own login (ADR 0075 slice 3's concurrency
 * tests, as amended by ADR 0085; plan task 11). Each test controls commit order explicitly with
 * connections it steps itself, never with timing, and drives the dispatcher one pass at a time with
 * an injected clock. A small in-process "probe" module records every delivery in its own table, in
 * the handler's transaction, so a delivery that committed is visible and one that rolled back is not.
 */

afterAll(dropEventInstallations);

type Behaviour = (
  event: AccountEvent,
  transaction: ModuleDatabaseExecutor,
  context: AccountEventHandlerContext,
) => Promise<void> | void;

interface Probe {
  readonly subscription: AccountEventSubscription;
  /** What the next handler call does after recording the event; replace it per test. */
  behaviour: Behaviour;
  reconcileBehaviour: (
    scope: AccountReconciliationScope,
    context: AccountReconcilerContext,
  ) => Promise<void> | void;
  readonly reconciliations: AccountReconciliationScope[];
}

/** The built host commands, run as an operator runs them (`pnpm build` first). */
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/cli");

const ALL_TYPES: readonly AccountEventType[] = [
  "core.account.created",
  "core.account.identity-changed",
  "core.account.deleted",
];

async function createProbeTables(install: EventInstallation): Promise<void> {
  await install.owner.query(`
    CREATE TABLE IF NOT EXISTS probe_seen (
      module_id text NOT NULL, event_id uuid NOT NULL, stream text NOT NULL,
      version bigint NOT NULL, type text NOT NULL, PRIMARY KEY (module_id, event_id));
    CREATE TABLE IF NOT EXISTS probe_member (
      module_id text NOT NULL, account_id text NOT NULL, PRIMARY KEY (module_id, account_id));`);
  await install.grantToModules(["probe_seen", "probe_member"]);
}

function probe(moduleId: string, types: readonly AccountEventType[] = ALL_TYPES): Probe {
  const state: Probe = {
    behaviour: () => undefined,
    reconcileBehaviour: () => undefined,
    reconciliations: [],
    subscription: undefined as unknown as AccountEventSubscription,
  };
  const handler: AccountEventHandler<AccountEventType> = async (event, transaction, context) => {
    await transaction.query({
      text: "INSERT INTO probe_seen (module_id, event_id, stream, version, type) VALUES ($1, $2, $3, $4, $5)",
      values: [moduleId, event.id, event.stream, event.streamVersion, event.type],
    });
    await state.behaviour(event, transaction, context);
  };
  const reconciler: AccountReconciler = async (scope, context) => {
    state.reconciliations.push(scope);
    await state.reconcileBehaviour(scope, context);
  };
  (state as { subscription: AccountEventSubscription }).subscription = Object.freeze({
    moduleId: moduleId as AccountEventSubscription["moduleId"],
    subscriptionId: "account-events",
    versions: new Map(types.map((type) => [type, 1] as const)),
    handlers: new Map(types.map((type) => [type, handler] as const)),
    reconciler,
  });
  return state;
}

interface Running {
  readonly dispatcher: EventDispatcher;
  /** The injected clock; tests move it. */
  now: Date;
  readonly lines: string[];
  /** Passes until one does nothing, or the limit. */
  drain(limit?: number): Promise<void>;
  stop(): Promise<void>;
}

function run(
  install: EventInstallation,
  probes: readonly Probe[],
  options: {
    readonly handlerDeadlineMs?: number;
    readonly reconcilerDeadlineMs?: number;
    readonly turnBudget?: number;
  } = {},
): Running {
  const executors = new Map<string, ModuleDatabaseExecutor>();
  const lines: string[] = [];
  const state = { now: new Date("2031-01-01T00:00:00.000Z") };
  const dispatcher = startEventDispatcher({
    pool: install.pool,
    connect: () => connect(install.url),
    subscriptions: probes.map((entry) => entry.subscription),
    executorFor: (moduleId) => {
      let executor = executors.get(moduleId);
      if (executor === undefined) {
        executor = createModuleDatabaseExecutor(install.modulePool(moduleId), {
          moduleId: moduleId as AccountEventSubscription["moduleId"],
        });
        executors.set(moduleId, executor);
      }
      return executor;
    },
    moduleAccess: "logins",
    clock: () => state.now,
    intervalMs: 3_600_000,
    maintenanceIntervalMs: 3_600_000,
    log: (line) => lines.push(line),
    ...(options.reconcilerDeadlineMs === undefined
      ? {}
      : { reconcilerDeadlineMs: options.reconcilerDeadlineMs }),
    ...(options.handlerDeadlineMs === undefined
      ? {}
      : { handlerDeadlineMs: options.handlerDeadlineMs }),
    ...(options.turnBudget === undefined ? {} : { turnBudget: options.turnBudget }),
  });
  const running: Running = {
    dispatcher,
    get now() {
      return state.now;
    },
    set now(value: Date) {
      state.now = value;
    },
    lines,
    async drain(limit = 20) {
      for (let index = 0; index < limit; index += 1) {
        const pass = await dispatcher.passNow();
        if (
          pass.delivered === 0 &&
          pass.deferred === 0 &&
          pass.reconciled === 0 &&
          !pass.restoreDetected
        ) {
          return;
        }
      }
    },
    stop: () => dispatcher.stop(),
  };
  return running;
}

async function seen(
  client: Client,
  moduleId: string,
): Promise<{ stream: string; version: number; type: string }[]> {
  return (
    await rows<{ stream: string; version: string; type: string }>(
      client,
      "SELECT stream, version::text, type FROM probe_seen WHERE module_id = $1 ORDER BY stream, version",
      [moduleId],
    )
  ).map((row) => ({ stream: row.stream, version: Number(row.version), type: row.type }));
}

const keys = (list: readonly { stream: string; version: number }[]) =>
  list.map((entry) => `${entry.stream.slice("account:".length)}:${entry.version}`);

async function consumer(client: Client, moduleId: string) {
  return (
    await rows<{ id: number; state: string; pause_reason: string | null }>(
      client,
      "SELECT id, state, pause_reason FROM ekklesia_core_event_consumer WHERE module_id = $1",
      [moduleId],
    )
  )[0];
}

async function deferred(client: Client, moduleId: string) {
  return rows<{ stream: string; from_version: string; through_version: string; state: string }>(
    client,
    `SELECT s.stream, s.from_version::text, s.through_version::text, s.state
       FROM ekklesia_core_event_deferred_stream AS s
       JOIN ekklesia_core_event_consumer AS c ON c.id = s.consumer_id
      WHERE c.module_id = $1 ORDER BY s.stream`,
    [moduleId],
  );
}

describe("delivery, reconciliation, and independent consumers (ADR 0075 §3)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("dispatch", "cluster-default", {
      modules: ["alpha", "steady", "broken", "deletions", "status", "inspect"],
    });
    await createProbeTables(install);
  }, 120_000);
  afterAll(async () => install?.close());

  it("a new consumer reconciles before its first event, never receives created for earlier Accounts, then receives each later event once", async () => {
    await insertUser(install.runtime, "before-1");
    const alpha = probe("alpha");
    const dispatching = run(install, [alpha]);
    await dispatching.drain();
    expect(alpha.reconciliations).toEqual([{ kind: "all" }]);
    expect(await seen(install.owner, "alpha")).toEqual([]);

    await insertUser(install.runtime, "after-1");
    await renameUser(install.runtime, "after-1", "Renamed");
    await deleteUser(install.runtime, "after-1");
    await dispatching.drain();
    expect(await seen(install.owner, "alpha")).toEqual([
      { stream: "account:after-1", version: 1, type: "core.account.created" },
      { stream: "account:after-1", version: 2, type: "core.account.identity-changed" },
      { stream: "account:after-1", version: 3, type: "core.account.deleted" },
    ]);
    // A further pass delivers nothing again.
    await dispatching.drain();
    expect(await seen(install.owner, "alpha")).toHaveLength(3);
    await dispatching.stop();
  });

  it("delivers to several consumers independently: one module's failures never delay another's", async () => {
    const steady = probe("steady");
    const broken = probe("broken");
    const dispatching = run(install, [steady, broken]);
    await dispatching.drain();
    broken.behaviour = () => {
      throw new Error("always fails");
    };
    for (const id of ["ind-a", "ind-b", "ind-c"]) {
      await insertUser(install.runtime, id);
    }
    await dispatching.drain();
    expect(keys(await seen(install.owner, "steady"))).toEqual(["ind-a:1", "ind-b:1", "ind-c:1"]);
    // The failing consumer's handler effects rolled back: it recorded nothing, and owes three streams.
    expect(await seen(install.owner, "broken")).toEqual([]);
    expect((await deferred(install.runtime, "broken")).map((row) => row.stream)).toEqual([
      "account:ind-a",
      "account:ind-b",
      "account:ind-c",
    ]);
    await dispatching.stop();
  });

  it("delivers only the types a module consumes, and acknowledges the rest without a handler", async () => {
    const deletions = probe("deletions", ["core.account.deleted"]);
    const dispatching = run(install, [deletions]);
    await dispatching.drain();
    await insertUser(install.runtime, "types-a");
    await deleteUser(install.runtime, "types-a");
    await dispatching.drain();
    expect(await seen(install.owner, "deletions")).toEqual([
      { stream: "account:types-a", version: 2, type: "core.account.deleted" },
    ]);
    await dispatching.stop();
  });

  it("delivers deactivated and reactivated in stream order, and the lookup in the handler answers the status (ADR 0088 §5, §8)", async () => {
    const status = probe("status", [
      "core.account.created",
      "core.account.deactivated",
      "core.account.reactivated",
    ]);
    const dispatching = run(install, [status]);
    await dispatching.drain();
    const answers: [string, string][] = [];
    status.behaviour = async (event, _transaction, context) => {
      const [answer] = await context.accounts.status([event.payload.accountId]);
      answers.push([event.type, answer?.status ?? "missing"]);
    };
    await insertUser(install.runtime, "status-a");
    await dispatching.drain();
    const operator = { kind: "operator" } as const;
    await deactivateAccount(install.owner, { accountId: "status-a", actor: operator });
    await dispatching.drain();
    await reactivateAccount(install.owner, { accountId: "status-a", actor: operator });
    await dispatching.drain();
    expect(await seen(install.owner, "status")).toEqual([
      { stream: "account:status-a", version: 1, type: "core.account.created" },
      { stream: "account:status-a", version: 2, type: "core.account.deactivated" },
      { stream: "account:status-a", version: 3, type: "core.account.reactivated" },
    ]);
    expect(answers).toEqual([
      ["core.account.created", "active"],
      ["core.account.deactivated", "deactivated"],
      ["core.account.reactivated", "active"],
    ]);
    await dispatching.stop();
  });

  it("gives handlers only the status lookup, run in the handler's own transaction, and nothing about delivery state", async () => {
    const inspect = probe("inspect");
    const dispatching = run(install, [inspect]);
    await dispatching.drain();
    const observed: { contextKeys: string[]; executorKeys: string[]; statuses: unknown }[] = [];
    inspect.behaviour = async (event, transaction, context) => {
      const accountId = event.payload.accountId;
      observed.push({
        contextKeys: Object.keys(context),
        executorKeys: Object.keys(transaction),
        statuses: await context.accounts.status([accountId, "never-existed" as EkklesiaUserId]),
      });
      await expect(
        context.accounts.status(
          Array.from({ length: 101 }, (_, index) => `x-${index}` as EkklesiaUserId),
        ),
      ).rejects.toMatchObject({ code: "ACCOUNT_LOOKUP_TOO_MANY_IDENTIFIERS" });
    };
    await insertUser(install.runtime, "inspect-a");
    await dispatching.drain();
    expect(observed).toEqual([
      {
        contextKeys: ["accounts"],
        executorKeys: ["abiVersion", "query", "transaction"],
        statuses: [
          { accountId: "inspect-a", status: "active" },
          { accountId: "never-existed", status: "absent" },
        ],
      },
    ]);
    await dispatching.stop();
  });
});

describe("ordering across out-of-order commits (ADR 0075 slice 3)", () => {
  let install: EventInstallation;
  let ordered: Probe;
  let dispatching: Running;
  beforeAll(async () => {
    install = await eventInstallation("order", "cluster-default", { modules: ["ordered"] });
    await createProbeTables(install);
    ordered = probe("ordered");
    dispatching = run(install, [ordered]);
    await dispatching.drain();
  }, 120_000);
  afterAll(async () => {
    await dispatching?.stop();
    await install?.close();
  });

  it("out-of-order commit by position: a lower position committed late is delivered once, in the next window", async () => {
    const t1 = install.runtime;
    const t2 = install.second;
    await t1.query("BEGIN");
    await insertUser(t1, "pos-t1");
    await t2.query("BEGIN");
    await insertUser(t2, "pos-t2");
    await t2.query("COMMIT");
    await dispatching.drain();
    expect(keys(await seen(install.owner, "ordered")).filter((k) => k.startsWith("pos-"))).toEqual([
      "pos-t2:1",
    ]);
    await t1.query("COMMIT");
    await dispatching.drain();
    await dispatching.drain();
    expect(keys(await seen(install.owner, "ordered")).filter((k) => k.startsWith("pos-"))).toEqual([
      "pos-t1:1",
      "pos-t2:1",
    ]);
  });

  it("out-of-order commit by transaction id: an older transaction appending later is not passed by", async () => {
    const t1 = install.runtime;
    const t2 = install.second;
    // T2 takes its transaction id first, then appends after T1, at a higher position.
    await t2.query("BEGIN");
    await t2.query("SELECT pg_current_xact_id()");
    await t1.query("BEGIN");
    await insertUser(t1, "xid-t1");
    await insertUser(t2, "xid-t2");
    await t2.query("COMMIT");
    await dispatching.drain();
    await t1.query("COMMIT");
    await dispatching.drain();
    expect(keys(await seen(install.owner, "ordered")).filter((k) => k.startsWith("xid-"))).toEqual([
      "xid-t1:1",
      "xid-t2:1",
    ]);
  });

  it("same-stream contention: the waiting transaction, even with the smaller id, takes the next version, delivered in order", async () => {
    await insertUser(install.runtime, "contend");
    await dispatching.drain();
    const waiting = install.second;
    const first = install.runtime;
    await waiting.query("BEGIN");
    await waiting.query("SELECT pg_current_xact_id()");
    await first.query("BEGIN");
    await renameUser(first, "contend", "First");
    const blocked = renameUser(waiting, "contend", "Second");
    await waitUntilBlocked(install.pool, waiting);
    await dispatching.drain();
    await first.query("COMMIT");
    await blocked;
    await waiting.query("COMMIT");
    await dispatching.drain();
    const versions = (await seen(install.owner, "ordered"))
      .filter((entry) => entry.stream === "account:contend")
      .map((entry) => entry.version);
    expect(versions).toEqual([1, 2, 3]);
  });

  it("a rolled-back append leaves no version gap and no delivery", async () => {
    await install.runtime.query("BEGIN");
    await insertUser(install.runtime, "rolled");
    await install.runtime.query("ROLLBACK");
    await insertUser(install.runtime, "rolled");
    await dispatching.drain();
    expect(
      keys(await seen(install.owner, "ordered")).filter((k) => k.startsWith("rolled")),
    ).toEqual(["rolled:1"]);
  });

  it("a long-running open transaction does not delay other transactions' events", async () => {
    const long = install.second;
    await long.query("BEGIN");
    await insertUser(long, "long-open");
    await insertUser(install.runtime, "long-other");
    await dispatching.drain();
    expect(keys(await seen(install.owner, "ordered"))).toContain("long-other:1");
    expect(keys(await seen(install.owner, "ordered"))).not.toContain("long-open:1");
    await long.query("COMMIT");
    await dispatching.drain();
    expect(keys(await seen(install.owner, "ordered"))).toContain("long-open:1");
  });
});

describe("failures, deferral, replay, and the consumer-wide pause (ADR 0075 §3; ADR 0085 §5)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("defer", "cluster-default", {
      modules: ["example", "flaky", "slow"],
    });
    await createProbeTables(install);
  }, 120_000);
  afterAll(async () => install?.close());

  it("the deferral example: A fails, B succeeds, A's next version is held; the replay delivers A in order and B never waits", async () => {
    const example = probe("example");
    const dispatching = run(install, [example]);
    await dispatching.drain();
    await insertUser(install.runtime, "a");
    await insertUser(install.runtime, "b");
    await dispatching.drain();
    let failA = true;
    example.behaviour = (event) => {
      if (failA && event.stream === "account:a") {
        throw new Error("A fails");
      }
    };
    await renameUser(install.runtime, "a", "A v2");
    await renameUser(install.runtime, "b", "B v2");
    await renameUser(install.runtime, "a", "A v3");
    await dispatching.drain();
    expect(await deferred(install.runtime, "example")).toEqual([
      { stream: "account:a", from_version: "2", through_version: "3", state: "retrying" },
    ]);
    expect(keys(await seen(install.owner, "example"))).toEqual(["a:1", "b:1", "b:2"]);

    // Not before the retry is due; then in version order, and the row is gone.
    failA = false;
    await dispatching.drain();
    expect(await deferred(install.runtime, "example")).toHaveLength(1);
    dispatching.now = new Date(dispatching.now.getTime() + 60_000);
    await dispatching.drain();
    expect(await deferred(install.runtime, "example")).toEqual([]);
    expect(keys(await seen(install.owner, "example"))).toEqual(["a:1", "a:2", "a:3", "b:1", "b:2"]);
    // A's later events flow normally again.
    await renameUser(install.runtime, "a", "A v4");
    await dispatching.drain();
    expect(keys(await seen(install.owner, "example"))).toContain("a:4");
    await dispatching.stop();
  });

  it("the consumer-wide pause trips on five consecutive failures in different streams, with four deferred rows, and resumes at the same event", async () => {
    const flaky = probe("flaky");
    const dispatching = run(install, [flaky]);
    await dispatching.drain();
    let failing = true;
    flaky.behaviour = () => {
      if (failing) {
        throw new Error("module-wide fault");
      }
    };
    for (let index = 1; index <= 7; index += 1) {
      await insertUser(install.runtime, `flaky-${index}`);
    }
    await dispatching.drain();
    expect(await consumer(install.runtime, "flaky")).toMatchObject({
      state: "paused",
      pause_reason: "failing",
    });
    expect(await deferred(install.runtime, "flaky")).toHaveLength(4);
    expect(dispatching.lines.some((line) => line.includes("is paused (failing)"))).toBe(true);

    failing = false;
    dispatching.now = new Date(dispatching.now.getTime() + 3_600_000);
    await dispatching.drain();
    expect(await consumer(install.runtime, "flaky")).toMatchObject({ state: "delivering" });
    expect(await deferred(install.runtime, "flaky")).toEqual([]);
    expect(keys(await seen(install.owner, "flaky"))).toEqual(
      Array.from({ length: 7 }, (_, index) => `flaky-${index + 1}:1`),
    );
    await dispatching.stop();
  });

  it("a handler past its deadline rolls back, defers, and is retried; nothing it did is committed", async () => {
    const slow = probe("slow");
    const dispatching = run(install, [slow], { handlerDeadlineMs: 200 });
    await dispatching.drain();
    let hang = true;
    slow.behaviour = async () => {
      if (hang) {
        await new Promise(() => undefined);
      }
    };
    await insertUser(install.runtime, "slow-a");
    await dispatching.drain();
    expect(await seen(install.owner, "slow")).toEqual([]);
    const [row] = await rows<{ last_error_code: string }>(
      install.runtime,
      `SELECT s.last_error_code FROM ekklesia_core_event_deferred_stream AS s
         JOIN ekklesia_core_event_consumer AS c ON c.id = s.consumer_id WHERE c.module_id = 'slow'`,
    );
    expect(row?.last_error_code).toBe("handler-deadline");
    hang = false;
    dispatching.now = new Date(dispatching.now.getTime() + 60_000);
    await dispatching.drain();
    expect(keys(await seen(install.owner, "slow"))).toEqual(["slow-a:1"]);
    await dispatching.stop();
  });
});

describe("crashes, restarts, and two dispatchers (ADR 0075 slice 3)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("crash", "cluster-default", {
      modules: [
        "resume",
        "fragile",
        "shared",
        "cap-0",
        "cap-1",
        "cap-2",
        "cap-3",
        "cap-4",
        "cap-5",
        "quiet",
      ],
    });
    await createProbeTables(install);
  }, 120_000);
  afterAll(async () => install?.close());

  it("crash mid-window: a new process resumes the same window from its key, losing nothing and repeating nothing committed", async () => {
    const first = probe("resume");
    const before = run(install, [first], { turnBudget: 1 });
    await before.drain(1);
    for (const id of ["mid-a", "mid-b", "mid-c"]) {
      await insertUser(install.runtime, id);
    }
    // One event per turn: the first process handles one, then "crashes" (stops, its claim gone).
    await before.dispatcher.passNow();
    await before.stop();
    expect(keys(await seen(install.owner, "resume"))).toEqual(["mid-a:1"]);

    const second = probe("resume");
    const after = run(install, [second]);
    await after.drain();
    // Each exactly once: the committed one is not repeated, and the rest arrive in order.
    expect(keys(await seen(install.owner, "resume"))).toEqual(["mid-a:1", "mid-b:1", "mid-c:1"]);
    await after.stop();
  });

  it("a crash after the handler's work but before its commit loses the work, and the event is delivered again", async () => {
    const fragile = probe("fragile");
    const dispatching = run(install, [fragile], { handlerDeadlineMs: 300 });
    await dispatching.drain();
    let crash = true;
    fragile.behaviour = async () => {
      if (crash) {
        // The work is done (the event is recorded) but the process "dies" before it commits: its
        // connection is cut, so the transaction rolls back on the server.
        await new Promise(() => undefined);
      }
    };
    await insertUser(install.runtime, "fragile-a");
    await dispatching.drain();
    expect(await seen(install.owner, "fragile")).toEqual([]);
    crash = false;
    dispatching.now = new Date(dispatching.now.getTime() + 60_000);
    await dispatching.drain();
    expect(keys(await seen(install.owner, "fragile"))).toEqual(["fragile-a:1"]);
    await dispatching.stop();
  });

  it("two dispatchers: only one claims a consumer; a stale holder cannot commit, and its handler's effects roll back", async () => {
    const shared = probe("shared");
    const one = run(install, [shared]);
    const two = run(install, [probe("shared")]);
    await one.drain();
    await two.drain();
    await insertUser(install.runtime, "both-a");
    // Hold dispatcher one inside its handler, then let dispatcher two try: the claim is held.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered: () => void = () => undefined;
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    shared.behaviour = async () => {
      entered();
      await held;
    };
    const firstPass = one.dispatcher.passNow();
    await inside;
    const secondPass = await two.dispatcher.passNow();
    expect(secondPass.delivered).toBe(0);
    // A superseding claim (the claim's lock lost, as when its connection drops) fences the holder.
    await install.pool.query(
      `SELECT pg_terminate_backend(l.pid) FROM pg_locks AS l
        WHERE l.locktype = 'advisory' AND l.classid = 1500000011::oid
          AND l.objid = (SELECT id FROM ekklesia_core_event_consumer WHERE module_id = 'shared')::oid`,
    );
    await two.drain();
    release();
    await firstPass;
    // Delivered exactly once, by the second dispatcher; the first's effects rolled back.
    expect(keys(await seen(install.owner, "shared"))).toEqual(["both-a:1"]);
    await one.stop();
    await two.stop();
  });

  it("delivers to at most four consumers at once, each claim on its own connection", async () => {
    const six = Array.from({ length: 6 }, (_, index) => probe(`cap-${index}`));
    const dispatching = run(install, six);
    await dispatching.drain();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let inside = 0;
    for (const entry of six) {
      entry.behaviour = async () => {
        inside += 1;
        await held;
      };
    }
    await insertUser(install.runtime, "cap-a");
    const pass = dispatching.dispatcher.passNow();
    const claimsHeld = async () =>
      Number(
        (
          await rows<{ n: string }>(
            install.owner,
            "SELECT count(*)::text AS n FROM pg_locks WHERE locktype = 'advisory' AND classid = 1500000011::oid AND granted",
          )
        )[0]?.n,
      );
    for (let attempt = 0; attempt < 200 && inside < 4; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    // Four handlers are running; the other two consumers wait their turn, unclaimed.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(inside).toBe(4);
    expect(await claimsHeld()).toBe(4);
    release();
    await pass;
    await dispatching.drain();
    for (let index = 0; index < 6; index += 1) {
      expect(keys(await seen(install.owner, `cap-${index}`))).toContain("cap-a:1");
    }
    expect(await claimsHeld()).toBe(0);
    await dispatching.stop();
  });

  it("runs retention even when no module consumes events", async () => {
    await install.owner.query("DELETE FROM ekklesia_core_event_retention_snapshot");
    const idle = run(install, []);
    await idle.dispatcher.passNow();
    expect(
      await rows(install.runtime, "SELECT 1 FROM ekklesia_core_event_retention_snapshot"),
    ).toHaveLength(1);
    await idle.stop();
  });

  it("normal operation across restarts never sets the restore marker", async () => {
    for (let restart = 0; restart < 3; restart += 1) {
      const dispatching = run(install, [probe("quiet")]);
      await insertUser(install.runtime, `quiet-${restart}`);
      await dispatching.drain();
      await dispatching.stop();
    }
    const [delivery] = await rows<{ restored: boolean }>(
      install.runtime,
      "SELECT restore_detected_at IS NOT NULL AS restored FROM ekklesia_core_event_delivery",
    );
    expect(delivery?.restored).toBe(false);
  });
});

describe("expiry, restore, and re-baseline through the dispatcher (ADR 0075 §3)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("expiry", "cluster-default", {
      modules: ["lagging", "restored"],
    });
    await createProbeTables(install);
  }, 120_000);
  afterAll(async () => install?.close());

  it("an expired consumer completes reconciliation before any newer event; events committed while it reconciles arrive afterwards", async () => {
    const lagging = probe("lagging");
    const dispatching = run(install, [lagging]);
    await dispatching.drain();
    await insertUser(install.runtime, "exp-old");
    // Retention passes the consumer by: a snapshot recorded now, then aged past the window, pruned.
    // The dispatcher recorded its own when it started, so that one is removed first (as the owner,
    // a test shortcut), and this test's is the newest.
    await install.owner.query("DELETE FROM ekklesia_core_event_retention_snapshot");
    await rows(install.runtime, "SELECT ekklesia_core_event_record_retention_snapshot()");
    await install.owner.query(
      "UPDATE ekklesia_core_event_retention_snapshot SET recorded_at = now() - interval '91 days'",
    );
    await rows(install.runtime, "SELECT ekklesia_core_event_prune(1000)");
    let during: Promise<void> | undefined;
    lagging.reconcileBehaviour = () => {
      during ??= insertUser(install.second, "exp-during");
      return during;
    };
    lagging.reconciliations.length = 0;
    await dispatching.drain();
    expect(lagging.reconciliations).toEqual([{ kind: "all" }]);
    // The pruned event was never delivered: reconciliation covers it. The one committed while the
    // reconciler ran arrives afterwards.
    expect(keys(await seen(install.owner, "lagging"))).toEqual(["exp-during:1"]);
    await dispatching.stop();
  });

  it("a restore onto another cluster stops delivery, re-baselines automatically, reconciles every consumer, and loses no later event", async () => {
    const restored = probe("restored");
    const dispatching = run(install, [restored]);
    await dispatching.drain();
    await insertUser(install.runtime, "pre-restore");
    // As a logical restore onto a fresh cluster leaves it: restored ids far ahead of this cluster's.
    await install.owner.query(
      "UPDATE ekklesia_core_event SET xid = (pg_current_xact_id()::text::bigint + 1000000)::text::xid8 WHERE stream = 'account:pre-restore'",
    );
    restored.reconciliations.length = 0;
    await dispatching.drain();
    expect(dispatching.lines.some((line) => line.includes("re-baselined"))).toBe(true);
    expect(restored.reconciliations).toEqual([{ kind: "all" }]);
    await insertUser(install.runtime, "post-restore");
    await dispatching.drain();
    // No restored event is delivered; the post-restore one is.
    expect(keys(await seen(install.owner, "restored"))).toEqual(["post-restore:1"]);
    const [record] = await auditRecords(install.runtime, ["events.rebaseline"]);
    expect(record).toMatchObject({
      actor_kind: "system",
      metadata: { reason: "restore-detected" },
    });
    await dispatching.stop();
  });
});

describe("handlers act on current status, not on the event (ADR 0085 §6)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("status", "cluster-default", { modules: ["careful"] });
    await createProbeTables(install);
  }, 120_000);
  afterAll(async () => install?.close());

  /** ADR 0085 §6.2's standard pattern, as the template module implements it. */
  function statusConfirming(moduleId: string): Probe {
    const entry = probe(moduleId);
    entry.behaviour = async (event, transaction, context) => {
      const accountId = event.payload.accountId;
      const [status] = await context.accounts.status([accountId]);
      if (event.type === "core.account.created" && status?.status === "active") {
        await transaction.query({
          text: "INSERT INTO probe_member (module_id, account_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
          values: [moduleId, accountId],
        });
      }
      if (event.type === "core.account.deleted" && status?.status === "absent") {
        await transaction.query({
          text: "DELETE FROM probe_member WHERE module_id = $1 AND account_id = $2",
          values: [moduleId, accountId],
        });
      }
    };
    return entry;
  }

  async function members(moduleId: string): Promise<string[]> {
    return (
      await rows<{ account_id: string }>(
        install.owner,
        "SELECT account_id FROM probe_member WHERE module_id = $1 ORDER BY account_id",
        [moduleId],
      )
    ).map((row) => row.account_id);
  }

  it("a stale created does not link an Account that is already gone, and deleted removes only once absent", async () => {
    const careful = statusConfirming("careful");
    const dispatching = run(install, [careful]);
    await dispatching.drain();
    await insertUser(install.runtime, "keep");
    await insertUser(install.runtime, "gone");
    await deleteUser(install.runtime, "gone");
    await dispatching.drain();
    // `gone`'s created arrived after it was deleted: the status said absent, so nothing linked it.
    expect(await members("careful")).toEqual(["keep"]);
    await deleteUser(install.runtime, "keep");
    await dispatching.drain();
    expect(await members("careful")).toEqual([]);
  });
});

describe("missing and corrupted delivery state fail closed (ADR 0075 §3; plan task 11)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("corrupt", "cluster-default", {
      modules: ["strict", "waiting", "damaged", "healthy"],
    });
    await createProbeTables(install);
  }, 120_000);
  afterAll(async () => install?.close());

  it("defers an event whose stored payload no longer matches its schema, without calling the handler", async () => {
    const strict = probe("strict");
    const dispatching = run(install, [strict]);
    await dispatching.drain();
    let called = 0;
    strict.behaviour = () => {
      called += 1;
    };
    await install.owner.query("BEGIN");
    await install.owner.query(
      "INSERT INTO ekklesia_core_user (id, name, email) VALUES ('corrupt-a', 'A', 'corrupt-a@example.org')",
    );
    // Corrupted after capture, as only the owner or a superuser could.
    await install.owner.query(
      `UPDATE ekklesia_core_event SET payload = '{"accountId":"corrupt-a","name":"Leaked"}'
        WHERE stream = 'account:corrupt-a'`,
    );
    await install.owner.query("COMMIT");
    await dispatching.drain();
    expect(called).toBe(0);
    const [row] = await rows<{ last_error_code: string }>(
      install.runtime,
      `SELECT s.last_error_code FROM ekklesia_core_event_deferred_stream AS s
         JOIN ekklesia_core_event_consumer AS c ON c.id = s.consumer_id WHERE c.module_id = 'strict'`,
    );
    expect(row?.last_error_code).toBe("payload-invalid");
    await dispatching.stop();
  });

  it("delivers nothing while the delivery row is missing, never recreates it, and resumes once it is restored", async () => {
    const waiting = probe("waiting");
    const dispatching = run(install, [waiting]);
    await dispatching.drain();
    const [saved] = await rows<Record<string, unknown>>(
      install.owner,
      "SELECT latest_snapshot::text AS latest, rebaseline_count FROM ekklesia_core_event_delivery",
    );
    await install.owner.query("DELETE FROM ekklesia_core_event_delivery");
    // An Account change that would append is refused (task 10), so nothing is lost meanwhile.
    await expect(insertUser(install.runtime, "missing-a")).rejects.toBeTruthy();
    await dispatching.drain();
    expect(await rows(install.runtime, "SELECT 1 FROM ekklesia_core_event_delivery")).toEqual([]);
    await install.owner.query(
      "INSERT INTO ekklesia_core_event_delivery (id, latest_snapshot, rebaseline_count) VALUES ('singleton', $1::pg_snapshot, $2)",
      [saved?.latest, saved?.rebaseline_count],
    );
    await insertUser(install.runtime, "missing-a");
    await dispatching.drain();
    expect(keys(await seen(install.owner, "waiting"))).toEqual(["missing-a:1"]);
    await dispatching.stop();
  });

  it("stops one consumer whose cursor is corrupted, and only that one", async () => {
    const damaged = probe("damaged");
    const healthy = probe("healthy");
    const dispatching = run(install, [damaged, healthy]);
    await dispatching.drain();
    await install.owner.query(
      `UPDATE ekklesia_core_event_consumer SET window_key = '"not a key"'::jsonb,
              target_snapshot = pg_current_snapshot() WHERE module_id = 'damaged'`,
    );
    await insertUser(install.runtime, "damage-a");
    await dispatching.drain();
    expect(keys(await seen(install.owner, "healthy"))).toContain("damage-a:1");
    expect(await seen(install.owner, "damaged")).toEqual([]);
    expect(
      dispatching.lines.some((line) => line.includes("damaged/account-events: delivery failed")),
    ).toBe(true);
    await dispatching.stop();
  });
});

describe("a reconciler past its deadline, or whose claim was lost, can change nothing (ADR 0020, ADR 0075 §3)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("stale", "cluster-default", {
      modules: [
        "overdue",
        "holding",
        "handover",
        "read-only-rec",
        "open-handover",
        "steady-rec",
        "hung-rec",
        "scoped",
      ],
    });
    await createProbeTables(install);
  }, 120_000);
  afterAll(async () => install?.close());

  /** A gate a test opens when it chooses; the stale reconciler waits on it. */
  function gate() {
    let open: () => void = () => undefined;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { open, opened };
  }

  async function members(moduleId: string): Promise<string[]> {
    return (
      await rows<{ account_id: string }>(
        install.owner,
        "SELECT account_id FROM probe_member WHERE module_id = $1 ORDER BY account_id",
        [moduleId],
      )
    ).map((row) => row.account_id);
  }

  const write = (database: ModuleDatabaseExecutor, moduleId: string, value: string) =>
    database.query({
      text: "INSERT INTO probe_member (module_id, account_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      values: [moduleId, value],
    });

  it("a timed-out reconciliation's later writes are refused, after a retry has reconciled and newer events were delivered", async () => {
    const overdue = probe("overdue");
    const stale = gate();
    let staleWrite: Promise<unknown> | undefined;
    overdue.reconcileBehaviour = async (_scope, { database }) => {
      if (staleWrite === undefined) {
        // The first attempt overruns its deadline, then tries to write when the test lets it.
        staleWrite = stale.opened.then(() => write(database, "overdue", "stale-after-deadline"));
        await staleWrite;
      }
    };
    const dispatching = run(install, [overdue], { reconcilerDeadlineMs: 200 });
    await dispatching.drain();
    expect(await consumer(install.runtime, "overdue")).toMatchObject({ state: "reconciling" });
    // The retry is due, and succeeds; delivery resumes with a newer event.
    dispatching.now = new Date(dispatching.now.getTime() + 3_600_000);
    await dispatching.drain();
    expect(await consumer(install.runtime, "overdue")).toMatchObject({ state: "delivering" });
    await insertUser(install.runtime, "overdue-a");
    await dispatching.drain();
    expect(keys(await seen(install.owner, "overdue"))).toEqual(["overdue-a:1"]);
    // Now the overdue work tries to write.
    stale.open();
    await expect(staleWrite).rejects.toBeTruthy();
    expect(await members("overdue")).toEqual([]);
    await dispatching.stop();
  });

  it("a transaction a reconciler holds open past its deadline is rolled back, never committed later", async () => {
    const holding = probe("holding");
    const stale = gate();
    let held: Promise<unknown> | undefined;
    holding.reconcileBehaviour = async (_scope, { database }) => {
      if (held === undefined) {
        held = database.transaction(async (transaction) => {
          await write(transaction as unknown as ModuleDatabaseExecutor, "holding", "in-flight");
          await stale.opened;
        });
        await held;
      }
    };
    const dispatching = run(install, [holding], { reconcilerDeadlineMs: 200 });
    await dispatching.drain();
    expect(await consumer(install.runtime, "holding")).toMatchObject({ state: "reconciling" });
    stale.open();
    await held?.catch(() => undefined);
    expect(await members("holding")).toEqual([]);
    await dispatching.stop();
  });

  it("a reconciliation whose claim was lost can write nothing once another dispatcher has reconciled and delivered", async () => {
    const first = probe("handover");
    const second = probe("handover");
    const stale = gate();
    let entered: () => void = () => undefined;
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let staleWrite: Promise<unknown> | undefined;
    first.reconcileBehaviour = async (_scope, { database }) => {
      entered();
      staleWrite = stale.opened.then(() => write(database, "handover", "stale-after-claim-loss"));
      await staleWrite;
    };
    const one = run(install, [first], { reconcilerDeadlineMs: 60_000 });
    const two = run(install, [second]);
    const firstPass = one.dispatcher.passNow();
    await inside;
    // The first dispatcher's claim is lost, as when its connection drops.
    await install.pool.query(
      `SELECT pg_terminate_backend(l.pid) FROM pg_locks AS l
        WHERE l.locktype = 'advisory' AND l.classid = 1500000011::oid
          AND l.objid = (SELECT id FROM ekklesia_core_event_consumer WHERE module_id = 'handover')::oid`,
    );
    await two.drain();
    expect(await consumer(install.runtime, "handover")).toMatchObject({ state: "delivering" });
    await insertUser(install.runtime, "handover-a");
    await two.drain();
    expect(keys(await seen(install.owner, "handover"))).toEqual(["handover-a:1"]);
    stale.open();
    await expect(staleWrite).rejects.toBeTruthy();
    await firstPass.catch(() => undefined);
    expect(await members("handover")).toEqual([]);
    expect(await consumer(install.runtime, "handover")).toMatchObject({ state: "delivering" });
    await one.stop();
    await two.stop();
  });

  it("lets a reconciler read in a read-only transaction and write in another", async () => {
    const reader = probe("read-only-rec");
    reader.reconcileBehaviour = async (_scope, { database }) => {
      const held = await database.transaction(
        (transaction) =>
          transaction.query({
            text: "SELECT count(*)::int AS n FROM probe_member WHERE module_id = $1",
            values: ["read-only-rec"],
          }),
        { readOnly: true },
      );
      expect(held.rows).toHaveLength(1);
      await write(database, "read-only-rec", "after-read");
    };
    const dispatching = run(install, [reader]);
    await dispatching.drain();
    expect(await consumer(install.runtime, "read-only-rec")).toMatchObject({ state: "delivering" });
    expect(await members("read-only-rec")).toEqual(["after-read"]);
    await dispatching.stop();
  });

  it("a stale reconciler inside an open transaction neither delays the next claim nor commits after it", async () => {
    const first = probe("open-handover");
    const second = probe("open-handover");
    const stale = gate();
    let entered: () => void = () => undefined;
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let staleTransaction: Promise<unknown> | undefined;
    first.reconcileBehaviour = async (_scope, { database }) => {
      staleTransaction = database.transaction(async (transaction) => {
        await write(
          transaction as unknown as ModuleDatabaseExecutor,
          "open-handover",
          "stale-open",
        );
        entered();
        await stale.opened;
      });
      await staleTransaction;
    };
    const one = run(install, [first], { reconcilerDeadlineMs: 60_000 });
    const two = run(install, [second]);
    const firstPass = one.dispatcher.passNow();
    await inside;
    await install.pool.query(
      `SELECT pg_terminate_backend(l.pid) FROM pg_locks AS l
        WHERE l.locktype = 'advisory' AND l.classid = 1500000011::oid
          AND l.objid = (SELECT id FROM ekklesia_core_event_consumer WHERE module_id = 'open-handover')::oid`,
    );
    // The new claim, its reconciliation, and a delivery complete while the stale transaction is open.
    const started = Date.now();
    await two.drain();
    await insertUser(install.runtime, "open-handover-a");
    await two.drain();
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(keys(await seen(install.owner, "open-handover"))).toEqual(["open-handover-a:1"]);
    stale.open();
    await expect(staleTransaction).rejects.toBeTruthy();
    await firstPass.catch(() => undefined);
    expect(await members("open-handover")).toEqual([]);
    await one.stop();
    await two.stop();
  }, 60_000);

  it("commits a reconciler's writes made in time, and does not wait out a hung one when the dispatcher stops", async () => {
    const steady = probe("steady-rec");
    steady.reconcileBehaviour = async (_scope, { database }) => {
      await write(database, "steady-rec", "reconciled");
    };
    const dispatching = run(install, [steady]);
    await dispatching.drain();
    expect(await members("steady-rec")).toEqual(["reconciled"]);

    const hung = probe("hung-rec");
    hung.reconcileBehaviour = () => new Promise(() => undefined);
    // The production deadline (5 minutes): stopping must not wait for it.
    const stopping = run(install, [hung]);
    const pass = stopping.dispatcher.passNow();
    for (let attempt = 0; attempt < 100 && hung.reconciliations.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const started = Date.now();
    await stopping.stop();
    await pass.catch(() => undefined);
    expect(Date.now() - started).toBeLessThan(10_000);
    const [row] = await rows<{ state: string; reconcile_attempts: number }>(
      install.runtime,
      "SELECT state, reconcile_attempts FROM ekklesia_core_event_consumer WHERE module_id = 'hung-rec'",
    );
    expect(row).toEqual({ state: "reconciling", reconcile_attempts: 1 });
    await dispatching.stop();
  });

  it("a timed-out reconciliation of one Account's stream writes nothing after its retry and that stream's later delivery", async () => {
    const scoped = probe("scoped");
    const dispatching = run(install, [scoped], { reconcilerDeadlineMs: 200 });
    await dispatching.drain();
    // A stream awaiting reconciliation: deferred once, then (as the version bound or the ceiling
    // would) converted. The owner stands in for those transitions here.
    scoped.behaviour = (event) => {
      if (event.stream === "account:scoped-a") {
        throw new Error("fails once");
      }
    };
    await insertUser(install.runtime, "scoped-a");
    await dispatching.drain();
    scoped.behaviour = () => undefined;
    await install.owner.query(
      `UPDATE ekklesia_core_event_deferred_stream SET state = 'reconciliation-required',
              attempts = 0, next_attempt_at = now() - interval '1 day'
        WHERE stream = 'account:scoped-a'`,
    );
    const stale = gate();
    let staleWrite: Promise<unknown> | undefined;
    scoped.reconcileBehaviour = async (scope, { database }) => {
      if (scope.kind === "account" && staleWrite === undefined) {
        staleWrite = stale.opened.then(() => write(database, "scoped", "stale-stream"));
        await staleWrite;
      }
    };
    await dispatching.drain();
    const [row] = await rows<{ attempts: number }>(
      install.runtime,
      "SELECT attempts FROM ekklesia_core_event_deferred_stream WHERE stream = 'account:scoped-a'",
    );
    expect(row?.attempts).toBe(1);
    // The retry succeeds; the stream is released and its later events delivered.
    dispatching.now = new Date(dispatching.now.getTime() + 3_600_000);
    await install.owner.query(
      "UPDATE ekklesia_core_event_deferred_stream SET next_attempt_at = now() - interval '1 day' WHERE stream = 'account:scoped-a'",
    );
    await dispatching.drain();
    await renameUser(install.runtime, "scoped-a", "Later");
    await dispatching.drain();
    expect(keys(await seen(install.owner, "scoped"))).toContain("scoped-a:2");
    stale.open();
    await expect(staleWrite).rejects.toBeTruthy();
    expect(await members("scoped")).toEqual([]);
    await dispatching.stop();
  });
});

describe("Account events name their Account exactly (ADR 0100, steps 273a and 273b)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("exact-ids", "cluster-default", {
      modules: [
        "exact-stored",
        "exact-later",
        "exact-pause",
        "exact-mismatch",
        "exact-parked",
        "exact-rec",
      ],
    });
    await createProbeTables(install);
  }, 120_000);
  afterAll(async () => install?.close());

  // Built from code points: U+00A0 followed by the name. The contract before 273b trimmed it.
  const lookalike = (name: string) => `${String.fromCodePoint(0xa0)}${name}`;
  const lastErrors = async (moduleId: string) =>
    rows<{ stream: string; last_error_code: string; state: string }>(
      install.runtime,
      `SELECT s.stream, s.last_error_code, s.state FROM ekklesia_core_event_deferred_stream AS s
         JOIN ekklesia_core_event_consumer AS c ON c.id = s.consumer_id
        WHERE c.module_id = $1 ORDER BY s.stream`,
      [moduleId],
    );

  it("delivers every event for an identifier the old contract trimmed exactly as stored, apart from the Account it was trimmed to (273b)", async () => {
    const exact = probe("exact-stored");
    const received: string[] = [];
    exact.behaviour = (event) => {
      received.push((event.payload as { readonly accountId: string }).accountId);
    };
    const dispatching = run(install, [exact]);
    await dispatching.drain();
    const ids = [
      "exact-a",
      lookalike("exact-a"),
      `${String.fromCodePoint(0xfeff)}exact-a`,
      String.fromCodePoint(0x1f464).repeat(128),
    ];
    for (const id of ids) {
      await insertLegacyUser(install, id);
    }
    await dispatching.drain();
    // The regression: the lookalike's event was delivered with accountId `exact-a` (#273). 273a
    // deferred it; 273b delivers it as itself.
    expect([...received].sort()).toEqual([...ids].sort());
    expect(received.filter((id) => id === "exact-a")).toHaveLength(1);
    expect(await lastErrors("exact-stored")).toEqual([]);
    expect(await consumer(install.runtime, "exact-stored")).toMatchObject({ state: "delivering" });
    await dispatching.stop();
  });

  it("a deferred stream that isn't parked yet is delivered exactly, and only once, when its retry is due (273b)", async () => {
    // What an upgrade from 273a finds: such an Account's stream deferred and retrying, its obligation
    // owed. The deferral is made by the dispatcher itself (a failing handler), never by editing rows.
    const later = probe("exact-later");
    const received: string[] = [];
    let failing = true;
    later.behaviour = (event) => {
      if (failing) throw new Error("not yet");
      received.push((event.payload as { readonly accountId: string }).accountId);
    };
    const dispatching = run(install, [later]);
    await dispatching.drain();
    const id = lookalike("exact-later-a");
    await insertLegacyUser(install, id);
    await dispatching.drain();
    expect(await lastErrors("exact-later")).toEqual([
      { last_error_code: "handler-failed", state: "retrying", stream: `account:${id}` },
    ]);
    failing = false;
    // Not before it is due.
    await dispatching.drain();
    expect(received).toEqual([]);
    dispatching.now = new Date(dispatching.now.getTime() + 3_600_000);
    await dispatching.drain();
    expect(received).toEqual([id]);
    expect(await lastErrors("exact-later")).toEqual([]);
    expect(keys(await seen(install.owner, "exact-later"))).toEqual([`${id}:1`]);
    await dispatching.drain();
    expect(received).toEqual([id]);
    await dispatching.stop();
  });

  it("a consumer paused by five failures in a row resumes on its own once the event it stopped at succeeds, with no operator (273b)", async () => {
    // 273a's documented limit: five deferred events in a row paused the consumer, and the same event
    // paused it again until an operator resumed it. Once that event delivers, as it does from 273b,
    // the pause ends on its own when its backoff does, and every event is delivered exactly.
    const paused = probe("exact-pause");
    const received: string[] = [];
    let failing = true;
    paused.behaviour = (event) => {
      if (failing) throw new Error("not yet");
      received.push((event.payload as { readonly accountId: string }).accountId);
    };
    const dispatching = run(install, [paused]);
    await dispatching.drain();
    const ids = Array.from({ length: 5 }, (_, index) => lookalike(`exact-pause-${index + 1}`));
    for (const id of ids) {
      await insertLegacyUser(install, id);
    }
    await dispatching.drain();
    expect(await consumer(install.runtime, "exact-pause")).toMatchObject({
      pause_reason: "failing",
      state: "paused",
    });
    await insertUser(install.runtime, "exact-pause-plain");
    failing = false;
    dispatching.now = new Date(dispatching.now.getTime() + 3_600_000);
    await dispatching.drain();
    dispatching.now = new Date(dispatching.now.getTime() + 3_600_000);
    await dispatching.drain();
    expect(await consumer(install.runtime, "exact-pause")).toMatchObject({ state: "delivering" });
    expect([...received].sort()).toEqual([...ids, "exact-pause-plain"].sort());
    expect(await lastErrors("exact-pause")).toEqual([]);
    await dispatching.stop();
  });

  it("defers an event whose payload names a different Account than its stream, rather than deliver either", async () => {
    // Corrupted after capture, as only the owner or a superuser could: the stream names one Account,
    // the payload another. Neither is delivered as the event's Account.
    const mismatch = probe("exact-mismatch");
    const received: string[] = [];
    mismatch.behaviour = (event) => {
      received.push((event.payload as { readonly accountId: string }).accountId);
    };
    const dispatching = run(install, [mismatch]);
    await dispatching.drain();
    await install.owner.query("BEGIN");
    await insertUser(install.owner, "exact-mismatch-a");
    await install.owner.query(
      `UPDATE ekklesia_core_event SET payload = '{"accountId":"exact-mismatch-b"}'
        WHERE stream = 'account:exact-mismatch-a'`,
    );
    await install.owner.query("COMMIT");
    await dispatching.drain();
    expect(received).toEqual([]);
    expect(await lastErrors("exact-mismatch")).toEqual([
      { last_error_code: "payload-invalid", state: "retrying", stream: "account:exact-mismatch-a" },
    ]);
    await dispatching.stop();
  });

  it("lets an operator retry and skip the parked streams of Accounts outside the writer's shared rule, exactly, each recorded, and no other stream (#267)", async () => {
    // Before #267 each operation's record named the stream's Account, which the writer refused, so
    // both failed with SECURITY_AUDIT_RECORD_INVALID and the streams stayed parked.
    const parked = probe("exact-parked");
    parked.behaviour = () => {
      throw new Error("park it");
    };
    const dispatching = run(install, [parked]);
    await dispatching.drain();
    const retried = lookalike("exact-parked-a");
    const skipped = "-imported o'brien $id";
    // The plain Account the old contract trimmed `retried` to: its stream must stay as it is.
    const twin = "exact-parked-a";
    await insertLegacyUser(install, retried);
    await insertLegacyUser(install, skipped);
    await insertUser(install.runtime, twin);
    await dispatching.drain();
    const streams = [retried, skipped, twin].map((id) => `account:${id}`);
    await install.owner.query(
      "UPDATE ekklesia_core_event_deferred_stream SET state = 'parked', next_attempt_at = NULL WHERE stream = ANY($1::text[])",
      [streams],
    );
    // Sorted here, by UTF-16 units, so the order never depends on the database's collation.
    const state = async () =>
      (
        await rows<{ stream: string; state: string; attempts: number }>(
          install.runtime,
          "SELECT stream, state, attempts FROM ekklesia_core_event_deferred_stream WHERE stream = ANY($1::text[])",
          [streams],
        )
      ).sort((a, b) => (a.stream < b.stream ? -1 : 1));
    const seen = async (stream: string) =>
      rows<{ version: string }>(
        install.owner,
        "SELECT version::text FROM probe_seen WHERE module_id = 'exact-parked' AND stream = $1",
        [stream],
      );
    const reference = { moduleId: "exact-parked", subscriptionId: "account-events" };

    // Through the host's own built command, naming each stream by its encoded option (ADR 0100 §8),
    // as `events:list -- --streams` shows it: neither identifier is plain.
    const events = (args: readonly string[]) =>
      spawnSync("node", [path.join(dist, "events.js"), ...args], {
        encoding: "utf8",
        env: { DATABASE_URL: install.url, NODE_ENV: "development", PATH: process.env.PATH ?? "" },
      });
    const encoded = (id: string) => Buffer.from(id, "utf8").toString("base64url");
    const common = ["--module", reference.moduleId, "--subscription", reference.subscriptionId];
    const retry = events([
      "retry",
      ...common,
      "--stream-account-encoded",
      encoded(retried),
      "--operator",
      "267",
    ]);
    expect(retry.status, retry.stderr).toBe(0);
    expect(retry.stdout).toContain(
      "The parked stream will be retried now, with a fresh retry budget.",
    );
    const skip = events([
      "skip",
      ...common,
      "--stream-account-encoded",
      encoded(skipped),
      "--version",
      "1",
      "--operator",
      "267",
    ]);
    expect(skip.status, skip.stderr).toBe(0);
    expect(skip.stdout).toContain("Skipped version 1 only.");
    // Neither command prints an identifier.
    expect(`${retry.stdout}${skip.stdout}`).not.toMatch(/imported|exact-parked-a/u);
    // The retried stream has a fresh budget; the skipped one is past its event; the twin is parked.
    expect(await state()).toEqual(
      [
        { attempts: 0, state: "retrying", stream: `account:${retried}` },
        { attempts: expect.any(Number), state: "parked", stream: `account:${twin}` },
      ].sort((a, b) => (a.stream < b.stream ? -1 : 1)),
    );
    // Delivered once the handler works: the retried stream's event reaches the module; the skipped
    // one never does (its obligation is left undone, as the record says); the twin stays owed.
    parked.behaviour = () => undefined;
    dispatching.now = new Date(dispatching.now.getTime() + 3_600_000);
    await dispatching.drain();
    expect(await seen(`account:${retried}`)).toEqual([{ version: "1" }]);
    expect(await seen(`account:${skipped}`)).toEqual([]);
    expect(await seen(`account:${twin}`)).toEqual([]);
    expect((await state()).map((row) => [row.stream, row.state])).toEqual([
      [`account:${twin}`, "parked"],
    ]);
    expect(
      (await auditRecords(install.runtime, ["events.stream.retry", "events.stream.skip"])).map(
        (record) => [
          record.action,
          record.subject_account_id,
          record.target_id,
          record.operator_label,
          record.metadata,
        ],
      ),
    ).toEqual([
      [
        "events.stream.retry",
        retried,
        "exact-parked",
        "267",
        { subscription: "account-events", version: 1 },
      ],
      [
        "events.stream.skip",
        skipped,
        "exact-parked",
        "267",
        { subscription: "account-events", version: 1 },
      ],
    ]);
    await dispatching.stop();
  });

  it("hands a module's reconciler exactly the stream's Account, an identifier the old contract trimmed included (273b)", async () => {
    const reconciling = probe("exact-rec");
    let failing = true;
    reconciling.behaviour = () => {
      if (failing) throw new Error("defer it");
    };
    const dispatching = run(install, [reconciling]);
    await dispatching.drain();
    const id = lookalike("exact-rec-a");
    await insertLegacyUser(install, id);
    await dispatching.drain();
    failing = false;
    // The stream needs reconciling, as the dispatcher's own conversion would leave it.
    await install.owner.query(
      `UPDATE ekklesia_core_event_deferred_stream SET state = 'reconciliation-required',
              attempts = 0, next_attempt_at = now() - interval '1 day'
        WHERE stream = $1`,
      [`account:${id}`],
    );
    await dispatching.drain();
    expect(reconciling.reconciliations.filter((scope) => scope.kind === "account")).toEqual([
      { accountId: id, kind: "account" },
    ]);
    expect(await lastErrors("exact-rec")).toEqual([]);
    await dispatching.stop();
  });
});
