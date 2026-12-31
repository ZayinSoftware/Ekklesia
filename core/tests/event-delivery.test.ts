import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  EXPECTED_EVENT_DELIVERY_FUNCTIONS,
  SECURITY_AUDIT_FUNCTION_DIGEST_SQL,
} from "../src/audit/integrity.js";
import { EventCommandUsageError, parseEventCommand } from "../src/cli/events.js";
import { formatEventDeliveryList } from "../src/cli/events-report.js";
import { CORE_FUNCTION_MANIFEST } from "../src/database/privileges.js";
import { eventLogChecks } from "../src/diagnostics/event-log-checks.js";
import {
  EVENT_DELIVERY_LIMITS,
  EventDeliveryError,
  eventDeliveryErrorFrom,
} from "../src/events/delivery.js";
import { startEventDispatcher } from "../src/events/dispatcher.js";
import type { EventLogDiagnosis } from "../src/events/log.js";
import type { EventConsumerView, EventDeliveryOverview } from "../src/events/operations.js";

/**
 * The dispatcher's delivery transitions and operator surfaces without a database (ADR 0085 §4–§5;
 * plan task 11): migration 0014 agrees with the release's constants and with the shared reader,
 * errors map to fixed codes, and the CLI and Doctor report states with sanitized codes and never a
 * payload. Their behaviour against PostgreSQL, as the runtime role, is
 * `event-delivery-transitions.integration.ts` and `event-dispatcher.integration.ts`.
 */

const coreRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migration = () => readFile(path.join(coreRoot, "drizzle", "0014_event_delivery.sql"), "utf8");

interface CreatedFunction {
  readonly name: string;
  readonly header: string;
  readonly body: string;
}

async function createdFunctions(): Promise<CreatedFunction[]> {
  const sql = await migration();
  return [...sql.matchAll(/CREATE FUNCTION "([a-z_]+)"\(([^$]*?)\$\$([\s\S]*?)\$\$;/gu)].map(
    (match) => ({ name: match[1] as string, header: match[2] as string, body: match[3] as string }),
  );
}

describe("migration 0014's delivery functions", () => {
  it("creates exactly the functions the protection check expects, and records each digest", async () => {
    const sql = await migration();
    const names = (await createdFunctions()).map((fn) => fn.name).sort();
    expect(names).toEqual(
      EXPECTED_EVENT_DELIVERY_FUNCTIONS.map((expected) => expected.signature.split("(")[0]).sort(),
    );
    expect(sql).toContain(SECURITY_AUDIT_FUNCTION_DIGEST_SQL.replaceAll("\\n", "\\n"));
    for (const expected of EXPECTED_EVENT_DELIVERY_FUNCTIONS) {
      expect(expected.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(sql).toContain(`('${expected.signature}')`);
    }
  });

  it("makes every transition a SECURITY DEFINER with a fixed search path, and every helper neither", async () => {
    for (const fn of await createdFunctions()) {
      expect(fn.header, fn.name).toContain("SET search_path = pg_catalog, public, pg_temp");
      const signature = Object.keys(CORE_FUNCTION_MANIFEST).find((key) =>
        key.startsWith(`${fn.name}(`),
      );
      const entry = CORE_FUNCTION_MANIFEST[signature as string];
      expect(entry, fn.name).toBeDefined();
      expect(fn.header.includes("SECURITY DEFINER"), fn.name).toBe(entry?.securityDefiner);
      // A definer is callable by the runtime role; a helper never is.
      expect(entry?.runtimeExecute, fn.name).toBe(entry?.securityDefiner);
    }
  });

  it("accepts no snapshot or transaction id from a caller (ADR 0085 §4.2)", async () => {
    // The callable transitions; the owner-only helpers they call receive stored values.
    for (const fn of (await createdFunctions()).filter((created) =>
      created.header.includes("SECURITY DEFINER"),
    )) {
      const parameters = fn.header.slice(0, fn.header.indexOf(")"));
      expect(parameters, fn.name).not.toMatch(/pg_snapshot|xid8/u);
    }
  });

  it("finds the window's next event with the shared reader's own predicate and order", async () => {
    const next = (await createdFunctions()).find((fn) => fn.name === "ekklesia_core_event_next");
    const reader = await readFile(path.join(coreRoot, "src", "events", "window.ts"), "utf8");
    // The reader's predicate, with its parameters ($1 done, $2 target) and quoted xid column…
    for (const line of [
      "${xid} >= pg_snapshot_xmin($1::pg_snapshot)",
      "${xid} < pg_snapshot_xmax($2::pg_snapshot)",
      "pg_visible_in_snapshot(${xid}, $2::pg_snapshot)",
      "NOT pg_visible_in_snapshot(${xid}, $1::pg_snapshot)",
    ]) {
      expect(reader).toContain(line);
      // …is the function's, with the consumer's stored done and target in their place.
      expect(next?.body).toContain(
        line
          .replaceAll("${xid}", 'e."xid"')
          .replaceAll("$1::pg_snapshot", "c.done_snapshot")
          .replaceAll("$2::pg_snapshot", "c.target_snapshot"),
      );
    }
    expect(next?.body).toContain('ORDER BY e."stream", e."stream_version"');
    expect(next?.body).toContain('(e."stream", e."stream_version") >');
  });

  it("enforces ADR 0085 §5's bounds and schedule in the transitions themselves", async () => {
    const byName = new Map((await createdFunctions()).map((fn) => [fn.name, fn.body]));
    expect(byName.get("ekklesia_core_event_backoff")).toContain("interval '30 seconds'");
    expect(byName.get("ekklesia_core_event_backoff")).toContain("interval '1 hour'");
    expect(byName.get("ekklesia_core_event_backoff")).toContain("(0.8 + random() * 0.4)");
    expect(byName.get("ekklesia_core_event_defer")).toContain(
      `deferred_count >= ${EVENT_DELIVERY_LIMITS.deferredStreamsPerConsumer}`,
    );
    expect(byName.get("ekklesia_core_event_defer")).toContain(
      `failures >= ${EVENT_DELIVERY_LIMITS.consecutiveFailuresToPause}`,
    );
    expect(byName.get("ekklesia_core_event_extend_deferral")).toContain(
      `+ 1 > ${EVENT_DELIVERY_LIMITS.versionsPerDeferredStream}`,
    );
    expect(byName.get("ekklesia_core_event_replay_failure")).toContain(
      `attempt >= ${EVENT_DELIVERY_LIMITS.parkAfterAttempts}`,
    );
    expect(byName.get("ekklesia_core_event_replay_failure")).toContain("interval '24 hours'");
    expect(byName.get("ekklesia_core_event_prune")).toContain("interval '90 days'");
    expect(EVENT_DELIVERY_LIMITS).toMatchObject({
      initialRetryMs: 30_000,
      maximumRetryMs: 3_600_000,
      parkAfterAttempts: 12,
      parkAfterMs: 86_400_000,
      deferredStreamsPerConsumer: 100,
      versionsPerDeferredStream: 100,
      consecutiveFailuresToPause: 5,
      concurrentConsumers: 4,
    });
  });

  it("writes the audit record inside every operator transition, the re-baseline, and every conversion", async () => {
    const byName = new Map((await createdFunctions()).map((fn) => [fn.name, fn.body]));
    for (const [name, action] of [
      ["ekklesia_core_event_operator_skip", "events.stream.skip"],
      ["ekklesia_core_event_operator_retry", "events.stream.retry"],
      ["ekklesia_core_event_operator_pause", "events.consumer.pause"],
      ["ekklesia_core_event_operator_resume", "events.consumer.resume"],
      ["ekklesia_core_event_operator_reconcile", "events.consumer.reconcile"],
      ["ekklesia_core_event_rebaseline", "events.rebaseline"],
      ["ekklesia_core_event_convert", "events.consumer.convert"],
    ] as const) {
      expect(byName.get(name), name).toContain('"public"."ekklesia_core_event_audit"(');
      expect(byName.get(name), name).toContain(`'${action}'`);
    }
    expect(byName.get("ekklesia_core_event_audit")).toContain(
      '"public"."ekklesia_core_security_audit_append"(envelope)',
    );
  });
});

describe("delivery errors", () => {
  it("map each SQLSTATE the functions raise to a fixed code and message, and anything else to a query failure", () => {
    expect(eventDeliveryErrorFrom({ code: "E1F01", message: "raw" }).code).toBe(
      "EVENT_DELIVERY_FENCED",
    );
    expect(eventDeliveryErrorFrom({ code: "E1A01" }).code).toBe("EVENT_DELIVERY_AUDIT_REQUIRED");
    const leaked = eventDeliveryErrorFrom(
      Object.assign(new Error("connection to 10.0.0.1 failed, password=secret"), { code: "08006" }),
    );
    expect(leaked.code).toBe("EVENT_DELIVERY_QUERY_FAILED");
    expect(JSON.stringify({ message: leaked.message, stack: leaked.stack })).not.toMatch(
      /10\.0\.0\.1|secret/u,
    );
    expect(new EventDeliveryError("EVENT_DELIVERY_NOT_NEXT").stack).toBe(
      `EventDeliveryError: ${new EventDeliveryError("EVENT_DELIVERY_NOT_NEXT").message}`,
    );
  });
});

describe("pnpm events:* arguments", () => {
  it("parses each command, with pnpm's separator, defaulting the subscription", () => {
    expect(
      parseEventCommand([
        "skip",
        "--",
        "--module",
        "example",
        "--stream",
        "account:a",
        "--version",
        "7",
        "--operator",
        "Sam",
      ]),
    ).toEqual({
      name: "skip",
      moduleId: "example",
      subscriptionId: "account-events",
      stream: "account:a",
      version: 7,
      operatorLabel: "Sam",
      streams: false,
    });
    expect(parseEventCommand(["list", "--streams"])).toMatchObject({ name: "list", streams: true });
    expect(
      parseEventCommand(["rebaseline", "--reason", "restore", "--operator", "Sam"]),
    ).toMatchObject({ name: "rebaseline", reason: "restore" });
  });

  it("fails closed: a change needs an operator label, the consumer, and for a skip the exact version", () => {
    for (const argv of [
      ["pause", "--module", "example"],
      ["skip", "--module", "example", "--stream", "account:a", "--operator", "Sam"],
      [
        "skip",
        "--module",
        "example",
        "--stream",
        "account:a",
        "--version",
        "0",
        "--operator",
        "Sam",
      ],
      ["retry", "--module", "example", "--operator", "Sam"],
      ["resume", "--operator", "Sam"],
      ["rebaseline", "--reason", "because", "--operator", "Sam"],
      ["rebaseline", "--reason", "restore-detected", "--operator", "Sam"],
      ["delete", "--module", "example"],
      ["pause", "--module", "example", "--module", "other", "--operator", "Sam"],
      ["pause", "--module", "example", "--force", "--operator", "Sam"],
    ]) {
      expect(() => parseEventCommand(argv), argv.join(" ")).toThrow(EventCommandUsageError);
    }
  });
});

const consumer = (overrides: Partial<EventConsumerView> = {}): EventConsumerView =>
  Object.freeze({
    id: 1,
    moduleId: "example",
    subscriptionId: "account-events",
    state: "delivering",
    pauseReason: null,
    pausedState: null,
    since: "2031-01-01T00:00:00.000Z",
    expired: false,
    reconcileRequested: false,
    reconcileAttempts: 0,
    consecutiveFailures: 0,
    nextAttemptAt: null,
    lastErrorCode: null,
    lag: 0,
    deferred: Object.freeze({ retrying: 0, parked: 0, "reconciliation-required": 0 }),
    ...overrides,
  });

const overview = (
  consumers: EventConsumerView[],
  overrides: Partial<EventDeliveryOverview> = {},
): EventDeliveryOverview =>
  Object.freeze({
    installed: true,
    deliveryStatePresent: true,
    restoreDetected: false,
    rebaselines: 0,
    oldestTransactionSeconds: 3,
    consumers: Object.freeze(consumers),
    ...overrides,
  });

const diagnosis = (delivery: EventDeliveryOverview | null): EventLogDiagnosis =>
  Object.freeze({
    installed: true,
    events: 4,
    streams: 2,
    consumers: delivery?.consumers.length ?? 0,
    deferredStreams: 0,
    deliveryStatePresent: true,
    restoreDetected: delivery?.restoreDetected ?? false,
    rebaselines: 0,
    protectionProblems: Object.freeze([]),
    delivery,
  });

const deliveryCheck = (value: EventLogDiagnosis) =>
  eventLogChecks(value).find((check) => check.id === "events.delivery");

describe("pnpm events:retry and events:skip name an Account's stream exactly (ADR 0100 §8, step 273c)", () => {
  const base = ["--module", "m", "--operator", "Sam"];
  it("takes --stream literally, never decoded", () => {
    for (const stream of ["account:ada", "account:Lg", "account:YWRh", "account:a%2Fb"]) {
      expect(parseEventCommand(["retry", ...base, "--stream", stream]).stream).toBe(stream);
    }
  });

  it("takes --stream-account-encoded as the Account's encoded form, decoded strictly", () => {
    for (const [encoded, accountId] of [
      ["Lg", "."],
      ["Okxn", ":Lg"],
      ["77u_YQ", "\ufeffa"],
      ["wqBh", "\u00a0a"],
    ] as const) {
      expect(
        parseEventCommand(["retry", ...base, "--stream-account-encoded", encoded]).stream,
      ).toBe(`account:${accountId}`);
      expect(
        parseEventCommand(["skip", ...base, "--stream-account-encoded", encoded, "--version", "3"]),
      ).toMatchObject({ stream: `account:${accountId}`, version: 3 });
    }
  });

  it("refuses both options, either twice, a value that isn't canonical, or one for another command", () => {
    for (const argv of [
      ["retry", ...base, "--stream", "account:a", "--stream-account-encoded", "Lg"],
      ["retry", ...base, "--stream-account-encoded", "Lg", "--stream", "account:."],
      ["retry", ...base, "--stream-account-encoded", "Lg", "--stream-account-encoded", "Lg"],
      ["retry", ...base, "--stream-account-encoded", "Lh"],
      ["retry", ...base, "--stream-account-encoded", "Lg=="],
      ["retry", ...base, "--stream-account-encoded", "77u/YQ"],
      ["retry", ...base, "--stream-account-encoded", "YWRh"],
      ["retry", ...base, "--stream-account-encoded", "A".repeat(684)],
      ["retry", ...base, "--stream-account-encoded", "%4Cg"],
      ["pause", ...base, "--stream-account-encoded", "Lg"],
      ["list", "--stream-account-encoded", "Lg"],
      ["retry", ...base],
    ]) {
      expect(() => parseEventCommand(argv), argv.join(" ")).toThrow(EventCommandUsageError);
    }
  });

  it("lists the encoded option beside a stream whose Account isn't plain, and only there, shown safely", () => {
    const stream = (name: string) =>
      Object.freeze({
        stream: name,
        fromVersion: 1,
        throughVersion: 1,
        state: "parked" as const,
        since: "2031-01-02T00:00:00.000Z",
        attempts: 12,
        firstFailureAt: "2031-01-01T00:00:00.000Z",
        nextAttemptAt: null,
        lastErrorCode: null,
      });
    const lines = formatEventDeliveryList(
      overview([consumer({ deferred: { retrying: 0, parked: 3, "reconciliation-required": 0 } })]),
      new Map([[1, [stream("account:ada"), stream("account:."), stream("account:\u00a0a")]]]),
    );
    expect(lines.slice(-3)).toEqual([
      "    account:ada: parked since 2031-01-02T00:00:00.000Z · version 1 owed · 12 attempt(s)",
      "    account:.: parked since 2031-01-02T00:00:00.000Z · version 1 owed · 12 attempt(s) · --stream-account-encoded Lg",
      "    account:[U+00A0]a: parked since 2031-01-02T00:00:00.000Z · version 1 owed · 12 attempt(s) · --stream-account-encoded wqBh",
    ]);
  });
});

describe("Doctor's events.delivery (ADR 0085 §5)", () => {
  it("passes while every consumer delivers or reconciles within its budget", () => {
    const check = deliveryCheck(diagnosis(overview([consumer({ lag: 12 })])));
    expect(check?.status).toBe("pass");
    expect(check?.details[0]).toBe(
      "example/account-events: delivering since 2031-01-01T00:00:00.000Z · about 12 event(s) behind",
    );
  });

  it("warns, with since when and sanitized codes, for a parked stream, a pause, an expiry, or a reconciler past its budget", () => {
    for (const state of [
      consumer({ deferred: { retrying: 0, parked: 1, "reconciliation-required": 0 } }),
      consumer({ state: "paused", pauseReason: "failing", lastErrorCode: "handler-failed" }),
      consumer({ state: "paused", pauseReason: "deferred-limit" }),
      consumer({ state: "paused", pauseReason: "operator" }),
      consumer({ expired: true }),
      consumer({ state: "reconciling", reconcileAttempts: 12, lag: null }),
    ]) {
      const check = deliveryCheck(diagnosis(overview([state])));
      expect(check?.status, JSON.stringify(state)).toBe("warning");
      expect(check?.details.join("\n")).toContain("since 2031-01-01T00:00:00.000Z");
    }
  });

  it("fails for a detected restore, and never makes a failing module a failure of the platform", () => {
    expect(deliveryCheck(diagnosis(overview([], { restoreDetected: true })))?.status).toBe(
      "failure",
    );
    const failing = deliveryCheck(
      diagnosis(
        overview([
          consumer({ state: "paused", pauseReason: "failing" }),
          consumer({
            id: 2,
            moduleId: "other",
            deferred: { retrying: 3, parked: 9, "reconciliation-required": 2 },
          }),
        ]),
      ),
    );
    expect(failing?.status).toBe("warning");
  });

  it("never shows a stream, an Account identifier, or a payload, and states the shared-role limit", () => {
    const check = deliveryCheck(
      diagnosis(
        overview([
          consumer({ deferred: { retrying: 1, parked: 1, "reconciliation-required": 1 } }),
        ]),
      ),
    );
    const text = JSON.stringify(check);
    expect(text).not.toMatch(/account:|accountId|payload/u);
    expect(text).toContain("An acknowledgement is not evidence that a handler ran");
  });

  it("is skipped without the log, and warns while delivery is not yet installed", () => {
    expect(deliveryCheck({ ...diagnosis(null), installed: false })?.status).toBe("skipped");
    expect(deliveryCheck(diagnosis(null))?.status).toBe("warning");
  });
});

describe("pnpm events:list's report", () => {
  it("lists states and deferred streams by name for the operator, with no payload or message", () => {
    const lines = formatEventDeliveryList(
      overview([
        consumer({
          state: "paused",
          pauseReason: "failing",
          lastErrorCode: "handler-deadline",
          deferred: { retrying: 0, parked: 1, "reconciliation-required": 0 },
        }),
      ]),
      new Map([
        [
          1,
          [
            Object.freeze({
              stream: "account:ada",
              fromVersion: 3,
              throughVersion: 5,
              state: "parked" as const,
              since: "2031-01-02T00:00:00.000Z",
              attempts: 12,
              firstFailureAt: "2031-01-01T00:00:00.000Z",
              nextAttemptAt: null,
              lastErrorCode: "handler-failed",
            }),
          ],
        ],
      ]),
    );
    expect(lines).toEqual([
      "Event delivery",
      "  Re-baselines so far: 0.",
      "  example/account-events: paused (failing) since 2031-01-01T00:00:00.000Z · lag 0 event(s) · deferred 0 retrying, 1 parked, 0 awaiting reconciliation · last error handler-deadline",
      "    account:ada: parked since 2031-01-02T00:00:00.000Z · versions 3–5 owed · 12 attempt(s) · last error handler-failed",
    ]);
  });
});

describe("the dispatcher's PostgreSQL feature floor (ADR 0075 §3)", () => {
  it("refuses to deliver on a server below PostgreSQL 13, with a sanitized line, at its seam", async () => {
    // A server reporting 12: simulated at the seam, because no unsupported server runs in CI.
    const statements: string[] = [];
    const client = {
      query: async (text: string) => {
        statements.push(text);
        if (text.includes("server_version_num")) {
          return { rows: [{ version: "120022" }], rowCount: 1, command: "SELECT" };
        }
        return { rows: [], rowCount: 0, command: text.startsWith("COMMIT") ? "COMMIT" : "OK" };
      },
      release: () => undefined,
    };
    const pool = { connect: async () => client } as never;
    const lines: string[] = [];
    const dispatcher = startEventDispatcher({
      pool,
      connect: async () => {
        throw new Error("No claim may be attempted below the floor.");
      },
      subscriptions: [],
      executorFor: () => {
        throw new Error("No handler may run below the floor.");
      },
      moduleAccess: "logins",
      intervalMs: 3_600_000,
      log: (line) => lines.push(line),
    });
    await expect(dispatcher.passNow()).rejects.toMatchObject({
      code: "SNAPSHOT_READER_POSTGRES_UNSUPPORTED",
    });
    expect(lines).toEqual([
      "Event delivery failed and will retry (SNAPSHOT_READER_POSTGRES_UNSUPPORTED).",
    ]);
    expect(statements.some((text) => text.includes("ekklesia_core_event_"))).toBe(false);
    await dispatcher.stop();
  });
});
