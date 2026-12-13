import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ACCOUNT_EVENT_TYPES, ACCOUNT_IDENTITY_CHANGES } from "@ekklesia/contracts";
import { describe, expect, it } from "vitest";
import {
  describeSecurityAuditIntegrityProblem,
  EVENT_LOG_FUNCTIONS,
  EVENT_LOG_TABLES,
  EXPECTED_EVENT_LOG_FUNCTIONS,
  EXPECTED_EVENT_LOG_TRIGGERS,
  EXPECTED_SECURITY_AUDIT_TRIGGERS,
  isEventLogIntegrityProblem,
  SECURITY_AUDIT_FUNCTION_DIGEST_SQL,
  SECURITY_AUDIT_INTEGRITY_EXPECTATIONS,
  SECURITY_AUDIT_PROTECTED_TABLES,
  securityAuditTriggerType,
} from "../src/audit/index.js";
import {
  CORE_FUNCTION_MANIFEST,
  CORE_TABLE_MANIFEST,
  CORE_TRIGGER_MANIFEST,
} from "../src/database/privileges.js";
import { eventLogChecks, skippedEventLogChecks } from "../src/diagnostics/event-log-checks.js";
import { RESTORE_CHECK_A_EXPRESSION } from "../src/events/index.js";
import {
  accountEventStream,
  EVENT_CONSUMER_CURSOR,
  EVENT_LOG_SOURCE,
  type EventLogDiagnosis,
  EventLogDiagnosisError,
} from "../src/events/log.js";

/**
 * The event log's storage (ADR 0075 slice 2, as amended by ADR 0085 §2 and §3; Stage 2 plan, task 10)
 * without a database: migration 0013 agrees with the release's constants, the manifest, and the
 * contracts, and Doctor's check reports what it must and nothing more. The behaviour against real
 * PostgreSQL, under the owner and runtime roles, is `event-log.integration.ts`.
 */

const coreRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migration = () => readFile(path.join(coreRoot, "drizzle", "0013_event_log.sql"), "utf8");
const accountStatusMigration = () =>
  readFile(path.join(coreRoot, "drizzle", "0019_account_status.sql"), "utf8");
const identifierAlignmentMigration = () =>
  readFile(path.join(coreRoot, "drizzle", "0024_account_identifier_alignment.sql"), "utf8");
/** The event log's migrations: 0013 (storage), 0014 (delivery, plan task 11), 0019, which adds the
 * account-status table as Core's second Account table (ADR 0088 §5), and 0024, which adds the
 * creation rule beside the identifier refusal and replaces both capture functions (ADR 0100 §8). */
const eventMigrations = async () =>
  `${await migration()}\n${await readFile(path.join(coreRoot, "drizzle", "0014_event_delivery.sql"), "utf8")}\n${await accountStatusMigration()}\n${await identifierAlignmentMigration()}`;
/** The creation rule's function (migration 0024): checked with the event log's identifier refusal. */
const CREATION_RULE = "ekklesia_core_account_identifier_creation_rule";
/** A trigger is the event log's when it runs one of its functions; 0019 also creates the audit's. */
const isEventTrigger = (match: RegExpExecArray) =>
  (match[9] as string).startsWith("ekklesia_core_event_") || match[9] === CREATION_RULE;
const captureFunction = async () => {
  const sql = await migration();
  const start = sql.indexOf('CREATE FUNCTION "ekklesia_core_event_capture_user"');
  return sql.slice(start, sql.indexOf("$$;", start));
};

const created = (sql: string) =>
  new Map(
    [
      ...sql.matchAll(
        /CREATE (CONSTRAINT )?TRIGGER "([a-z_]+)" (BEFORE|AFTER) ([A-Z ]+?) ON "([a-z_]+)"\s+(DEFERRABLE INITIALLY DEFERRED )?FOR EACH (ROW|STATEMENT) (?:WHEN \((.*?)\)\s+)?EXECUTE FUNCTION "([a-z_]+)"\(\);/gu,
      ),
    ].map((match) => [match[2] as string, match]),
  );

describe("migrations 0013 and 0014 agree with the release's constants", () => {
  it("creates exactly the expected event triggers, each as defined, and sets each ENABLE ALWAYS", async () => {
    const sql = await eventMigrations();
    const triggers = new Map([...created(sql)].filter(([, match]) => isEventTrigger(match)));
    expect([...triggers.keys()].sort()).toEqual(
      EXPECTED_EVENT_LOG_TRIGGERS.map((trigger) => trigger.name).sort(),
    );
    for (const trigger of EXPECTED_EVENT_LOG_TRIGGERS) {
      const match = triggers.get(trigger.name) as RegExpExecArray;
      expect(match[5], trigger.name).toBe(trigger.table);
      expect(match[3], trigger.name).toBe(trigger.timing);
      expect((match[4] as string).split(" OR ").sort(), trigger.name).toEqual(
        [...trigger.events].sort(),
      );
      expect(match[7], trigger.name).toBe(trigger.level);
      expect(match[1] === undefined && match[6] === undefined, trigger.name).toBe(true);
      expect(match[8], trigger.name).toBeUndefined();
      expect(match[9], trigger.name).toBe(trigger.functionName);
      expect(sql).toContain(
        `ALTER TABLE "${trigger.table}" ENABLE ALWAYS TRIGGER "${trigger.name}"`,
      );
    }
  });

  it("refuses TRUNCATE on the Account table and on every event-log table, and they are exactly the tables 0013 and 0014 create", async () => {
    const sql = await eventMigrations();
    const tables = [...sql.matchAll(/CREATE TABLE "([a-z_]+)"/gu)].map((match) => match[1]);
    expect([...tables].sort()).toEqual(
      [...EVENT_LOG_TABLES, "ekklesia_core_account_status"].sort(),
    );
    const truncateRefused = EXPECTED_EVENT_LOG_TRIGGERS.filter((t) =>
      t.events.includes("TRUNCATE"),
    ).map((t) => t.table);
    expect(truncateRefused.sort()).toEqual(
      ["ekklesia_core_user", "ekklesia_core_account_status", ...EVENT_LOG_TABLES].sort(),
    );
  });

  it("states a released digest for every function 0013, 0019, and 0024 create for the event log, recorded with the checker's expression", async () => {
    const sql = `${await migration()}\n${await accountStatusMigration()}\n${await identifierAlignmentMigration()}`;
    const functions = [
      ...sql.matchAll(
        /CREATE FUNCTION "(ekklesia_core_event_[a-z_]+|ekklesia_core_account_identifier_creation_rule)"\(\)/gu,
      ),
    ].map((match) => `${match[1]}()`);
    expect([...functions].sort()).toEqual(
      EXPECTED_EVENT_LOG_FUNCTIONS.map((expected) => expected.signature).sort(),
    );
    expect(sql).toContain(SECURITY_AUDIT_FUNCTION_DIGEST_SQL.replaceAll("\\n", "\\n"));
    for (const expected of EXPECTED_EVENT_LOG_FUNCTIONS) {
      expect(expected.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(sql).toContain(`('${expected.signature}')`);
      expect(expected.volatility).toBe("v");
    }
  });

  it("checks the event log's protections in the same set as the audit's, which share ekklesia_core_user", () => {
    expect(SECURITY_AUDIT_INTEGRITY_EXPECTATIONS.triggers).toEqual([
      ...EXPECTED_SECURITY_AUDIT_TRIGGERS,
      ...EXPECTED_EVENT_LOG_TRIGGERS,
    ]);
    expect(SECURITY_AUDIT_INTEGRITY_EXPECTATIONS.functions.map((f) => f.signature)).toEqual(
      expect.arrayContaining([...EVENT_LOG_FUNCTIONS]),
    );
    for (const table of [
      ...EVENT_LOG_TABLES,
      "ekklesia_core_user",
      "ekklesia_core_account_status",
    ]) {
      expect(SECURITY_AUDIT_PROTECTED_TABLES).toContain(table);
    }
    const byName = new Map(EXPECTED_EVENT_LOG_TRIGGERS.map((t) => [t.name, t]));
    const type = (name: string) =>
      securityAuditTriggerType(byName.get(name) as (typeof EXPECTED_EVENT_LOG_TRIGGERS)[0]);
    // Read from pg_trigger.tgtype on a migrated PostgreSQL 18 database.
    expect(type("ekklesia_core_user_event_capture")).toBe(29);
    expect(type("ekklesia_core_user_refuse_identifier_change")).toBe(19);
    expect(type("ekklesia_core_user_identifier_creation_rule")).toBe(7);
    expect(type("ekklesia_core_user_refuse_truncate")).toBe(34);
  });
});

describe("the capture function (ADR 0085 §2)", () => {
  it("is a SECURITY DEFINER trigger function with the fixed search path", async () => {
    const header = (await captureFunction()).split("AS $$")[0] as string;
    expect(header).toContain("RETURNS trigger");
    expect(header).toContain(
      "LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp",
    );
  });

  it("checks where it fired: the Account table, its own trigger name, AFTER, ROW, and an expected operation", async () => {
    const body = await captureFunction();
    expect(body).toContain("TG_RELID IS DISTINCT FROM 'public.ekklesia_core_user'::regclass");
    expect(body).toContain("TG_NAME IS DISTINCT FROM 'ekklesia_core_user_event_capture'");
    expect(body).toContain("TG_WHEN IS DISTINCT FROM 'AFTER'");
    expect(body).toContain("TG_LEVEL IS DISTINCT FROM 'ROW'");
    expect(body).toContain("TG_OP NOT IN ('INSERT', 'UPDATE', 'DELETE')");
  });

  it("embeds restore check A exactly as the shared reader defines it", async () => {
    expect(await captureFunction()).toContain(RESTORE_CHECK_A_EXPRESSION);
  });

  it("refuses to append when the delivery row is missing, and never recreates it", async () => {
    const body = await captureFunction();
    const read = body.indexOf(
      'FROM "public"."ekklesia_core_event_delivery" AS d WHERE d.id = \'singleton\';',
    );
    const notFound = body.indexOf("IF NOT FOUND THEN");
    expect(read).toBeGreaterThan(0);
    expect(notFound).toBeGreaterThan(read);
    expect(notFound).toBeLessThan(body.indexOf(RESTORE_CHECK_A_EXPRESSION));
    expect(body).toContain("the delivery state is missing");
    expect(body).not.toMatch(/INSERT INTO "public"\."ekklesia_core_event_delivery"/u);
  });

  it("emits only the contract's event types, and names changes only as the contract does", async () => {
    const body = await captureFunction();
    const emitted = [...body.matchAll(/'(core\.account\.[a-z-]+)'/gu)].map((match) => match[1]);
    for (const type of emitted) {
      expect(ACCOUNT_EVENT_TYPES).toContain(type);
    }
    expect(new Set(emitted)).toEqual(
      new Set(["core.account.created", "core.account.identity-changed", "core.account.deleted"]),
    );
    for (const change of ACCOUNT_IDENTITY_CHANGES) {
      expect(body).toContain(`'${change}'`);
    }
  });

  it("copies no column value but the Account's identifier: never a name, an email, or an image", async () => {
    const body = await captureFunction();
    expect(body).not.toMatch(/'(name|email|image)',\s*(NEW|OLD)\./u);
    expect(body).not.toMatch(/to_jsonb\((NEW|OLD)\)/u);
  });

  it("is the only producer: 0013 creates no callable append function", async () => {
    const sql = await migration();
    for (const match of sql.matchAll(/CREATE FUNCTION "[a-z_]+"\(([^)]*)\) RETURNS ([a-z]+)/gu)) {
      expect(match[1]).toBe("");
      expect(match[2]).toBe("trigger");
    }
  });
});

describe("the privilege manifest (ADR 0085 §2.5)", () => {
  it("gives the runtime role SELECT only on every event-log table", () => {
    for (const table of EVENT_LOG_TABLES) {
      expect(CORE_TABLE_MANIFEST[table]?.runtime, table).toEqual(["SELECT"]);
    }
  });

  it("grants EXECUTE on no capture or refusal function, and records the capture function as the definer", () => {
    for (const { signature } of EXPECTED_EVENT_LOG_FUNCTIONS) {
      expect(CORE_FUNCTION_MANIFEST[signature]?.runtimeExecute, signature).toBe(false);
    }
    expect(CORE_FUNCTION_MANIFEST["ekklesia_core_event_capture_user()"]?.securityDefiner).toBe(
      true,
    );
  });

  it("lists every event trigger", () => {
    for (const trigger of EXPECTED_EVENT_LOG_TRIGGERS) {
      expect(CORE_TRIGGER_MANIFEST).toContain(`${trigger.table}.${trigger.name}`);
    }
  });
});

describe("the reader's definitions", () => {
  it("read the log in (stream, stream_version) order and claim consumers by id, through Core's functions", () => {
    expect(EVENT_LOG_SOURCE.keyColumns).toEqual([
      { name: "stream", type: "text" },
      { name: "stream_version", type: "bigint" },
    ]);
    expect(EVENT_LOG_SOURCE.xidColumn).toBe("xid");
    expect(EVENT_CONSUMER_CURSOR.identityColumns).toEqual(["id"]);
    expect(EVENT_CONSUMER_CURSOR.transitions).toEqual({
      claim: "ekklesia_core_event_claim",
      fence: "ekklesia_core_event_fence",
      beginWindow: "ekklesia_core_event_begin_window",
      advanceWindow: "ekklesia_core_event_acknowledge",
      completeWindow: "ekklesia_core_event_complete_window",
    });
    expect(accountEventStream("abc")).toBe("account:abc");
  });
});

describe("Doctor's events.log", () => {
  const healthy: EventLogDiagnosis = Object.freeze({
    installed: true,
    events: 4,
    streams: 2,
    consumers: 0,
    deferredStreams: 0,
    deliveryStatePresent: true,
    restoreDetected: false,
    rebaselines: 0,
    protectionProblems: Object.freeze([]),
    delivery: Object.freeze({
      installed: true,
      deliveryStatePresent: true,
      restoreDetected: false,
      rebaselines: 0,
      oldestTransactionSeconds: null,
      consumers: Object.freeze([]),
    }),
  });

  it("passes with counts and states the shared-role limit as a fact", () => {
    const [check] = eventLogChecks(healthy);
    expect(check?.status).toBe("pass");
    expect(check?.details[0]).toMatch(/^4 events in 2 streams/u);
    expect(check?.details.join(" ")).toContain("not that Core authorized it");
  });

  it("fails on a changed protection, naming it, and on a detected restore", () => {
    const changed = eventLogChecks({
      ...healthy,
      protectionProblems: [
        { kind: "trigger-not-always", trigger: "ekklesia_core_user_event_capture" },
      ],
    })[0];
    expect(changed?.status).toBe("failure");
    expect(changed?.details[0]).toContain("ekklesia_core_user_event_capture");
    expect(eventLogChecks({ ...healthy, restoreDetected: true })[0]?.status).toBe("failure");
  });

  it("says a database behind this release may explain a difference, keeping the failure and every name (#44)", () => {
    const problems = [
      { kind: "function-changed", function: "ekklesia_core_user_event_capture()" },
      { kind: "trigger-missing", trigger: "ekklesia_core_user_identifier_creation_rule" },
    ] as const;
    const behind = eventLogChecks(
      { ...healthy, protectionProblems: problems },
      { pendingCoreMigrations: 1 },
    )[0];
    expect(behind?.status).toBe("failure");
    expect(behind?.summary).toBe(
      "Event log protections differ from this release: migrations pending",
    );
    expect(behind?.details.slice(0, 2)).toEqual(
      problems.map(describeSecurityAuditIntegrityProblem),
    );
    expect(behind?.details[2]).toBe(
      "This database is behind this release: 1 Core migration is not applied yet (postgresql.plan). A release's migrations replace and add protections like these, so until they are applied this release cannot tell an upgrade from a change.",
    );
    // Applying the migrations first is only for a difference known to be the upgrade's.
    expect(behind?.details[3]).toBe(
      "If every difference above is one the pending migrations make (this database is being upgraded, the earlier release's Doctor found its protections in place just before, and this release's notes name these objects), apply them, then run Doctor again.",
    );
    // Anything else keeps the full guidance, preserving first, before anything is applied; and a
    // clean recheck never stands in for reconciling (review of #160).
    expect(behind?.details[4]).toBe(
      "Otherwise, or if you can't tell: Account changes made while capture was changed produced no events, and nothing can tell which. Preserve the database as it is first, before applying anything: the migrations replace these objects, and with them the evidence of what they were. Then restore the objects from the release's migrations, not from this database, and have every consumer reconcile (ADR 0085 §2.6). Doctor passing after the migrations shows only that the protections now match this release, not that nothing went uncaptured while they differed.",
    );
    expect(behind?.details).toHaveLength(5);
    expect(
      eventLogChecks({ ...healthy, protectionProblems: problems }, { pendingCoreMigrations: 3 })[0]
        ?.details[2],
    ).toMatch(/^This database is behind this release: 3 Core migrations are not applied yet/u);

    // A current database, or one Doctor could not plan, keeps the tampering wording unchanged.
    for (const release of [undefined, { pendingCoreMigrations: 0 }]) {
      const changed = eventLogChecks({ ...healthy, protectionProblems: problems }, release)[0];
      expect(changed?.summary).toBe("Event log protections changed");
      expect(changed?.details.join(" ")).not.toContain("behind this release");
    }
    // Pending migrations never touch a log whose protections match.
    expect(eventLogChecks(healthy, { pendingCoreMigrations: 2 })[0]?.status).toBe("pass");
    // Nor do they hide a missing delivery row behind them.
    expect(
      eventLogChecks({ ...healthy, deliveryStatePresent: false }, { pendingCoreMigrations: 2 })[0]
        ?.summary,
    ).toBe("Event log delivery state missing");
  });

  it("fails when the delivery row is missing, and never suggests recreating it blindly", () => {
    const [check] = eventLogChecks({ ...healthy, deliveryStatePresent: false });
    expect(check?.status).toBe("failure");
    expect(check?.summary).toBe("Event log delivery state missing");
    expect(check?.details.join(" ")).toContain("Do not recreate it empty without investigating");
    // A missing row with a changed protection still names the protection first.
    expect(
      eventLogChecks({
        ...healthy,
        deliveryStatePresent: false,
        protectionProblems: [
          { kind: "trigger-missing", trigger: "ekklesia_core_user_event_capture" },
        ],
      })[0]?.summary,
    ).toBe("Event log protections changed");
  });

  it("warns when the log is not installed, and skips without a database", () => {
    expect(eventLogChecks({ ...healthy, installed: false })[0]?.status).toBe("warning");
    expect(skippedEventLogChecks("No database.")[0]?.status).toBe("skipped");
  });

  it("classifies only the event log's own protections as its problems", () => {
    expect(
      isEventLogIntegrityProblem({
        kind: "trigger-missing",
        trigger: "ekklesia_core_user_refuse_truncate",
      }),
    ).toBe(true);
    expect(
      isEventLogIntegrityProblem({
        kind: "function-changed",
        function: "ekklesia_core_event_capture_user()",
      }),
    ).toBe(true);
    expect(
      isEventLogIntegrityProblem({
        kind: "trigger-unexpected",
        table: "ekklesia_core_event_stream",
        trigger: "x",
      }),
    ).toBe(true);
    expect(
      isEventLogIntegrityProblem({
        kind: "trigger-missing",
        trigger: "ekklesia_core_user_audit_capture",
      }),
    ).toBe(false);
    expect(
      isEventLogIntegrityProblem({
        kind: "trigger-unexpected",
        table: "ekklesia_core_user",
        trigger: "x",
      }),
    ).toBe(false);
  });

  it("never reports anything it read: no payload, stream, or identifier, and a sanitized error", () => {
    const text = JSON.stringify(eventLogChecks(healthy));
    expect(text).not.toMatch(/account:|accountId|payload/u);
    const error = new EventLogDiagnosisError();
    expect(error.message).toBe("The event log could not be read safely.");
    expect(error.stack).toBe("EventLogDiagnosisError: The event log could not be read safely.");
    expect(error).not.toHaveProperty("cause");
  });
});
