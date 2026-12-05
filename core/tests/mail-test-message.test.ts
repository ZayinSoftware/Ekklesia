import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createDashboardMailProvider,
  type DashboardMailAuthorization,
  DashboardMailStoreError,
  MAIL_TEST_MESSAGE,
  type MailTransitionPool,
  sendMailTestMessage,
} from "../src/mail/index.js";

/**
 * The owner's test message (ADR 0107 §5) against Dashboard mail's real provider, with a store and a
 * database stood in: which revision an attempt is recorded for, which revision it is sent with, and
 * the records' durability. The real store and real records are `mail-test-message.integration.ts`.
 */

const OWNER = { accountId: "mail-owner" } as const;
const SETTINGS = Object.freeze({
  fromAddress: "office@example.org",
  host: "relay.example.org",
  port: 587,
  security: "starttls" as const,
});

/** A database stand-in: answers the durable append's statements and keeps each record's envelope. */
function fakePool(
  options: {
    readonly fsync?: "on" | "off";
    readonly afterAttempt?: () => void | Promise<void>;
  } = {},
) {
  const records: Record<string, unknown>[] = [];
  const statements: string[] = [];
  const pool: MailTransitionPool = {
    async connect() {
      let attempt = false;
      return {
        async query(text: string, values?: unknown[]) {
          statements.push(text.replace(/\s+/gu, " ").trim());
          if (text.includes("current_setting('fsync')")) {
            return { rows: [{ fsync: options.fsync ?? "on" }] };
          }
          if (text.includes("ekklesia_core_security_audit_append")) {
            const envelope = JSON.parse(String(values?.[0])) as Record<string, unknown>;
            records.push(envelope);
            attempt = envelope.action === "settings.mail.test";
            return { rows: [{ id: randomUUID() }] };
          }
          if (text === "COMMIT" && attempt) {
            attempt = false;
            await options.afterAttempt?.();
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  return { pool, records, statements };
}

/** A store whose authorized revision the test moves, as a change or a clear would. */
function movableStore(initial: DashboardMailAuthorization) {
  let current = initial;
  return {
    authorize: vi.fn(async () => current),
    move(next: DashboardMailAuthorization) {
      current = next;
    },
  };
}

function usable(revision: string, host: string = SETTINGS.host): DashboardMailAuthorization {
  return { config: { ...SETTINGS, host }, revision, usable: true };
}

/** Stops the exchange at name resolution, after the gate let it through, recording which host. */
function stoppingLookup() {
  return vi.fn(async (_host: string) => {
    throw Object.assign(new Error("stop here"), { code: "ENOTFOUND" });
  });
}

describe("the test message's settings revision", () => {
  it("is sent with exactly the revision its attempt was recorded for", async () => {
    const revision = randomUUID();
    const store = movableStore(usable(revision));
    const lookup = stoppingLookup();
    const provider = createDashboardMailProvider({ internalHosts: [], lookup, store });
    const { pool, records } = fakePool();

    const outcome = await sendMailTestMessage({
      actor: OWNER,
      pool,
      sender: { provider, revision, source: "dashboard" },
      to: "owner@example.org",
    });

    // The gate let it through to the relay's name: it would have connected with this revision.
    expect(lookup).toHaveBeenCalledWith(SETTINGS.host);
    expect(records[0]).toMatchObject({
      action: "settings.mail.test",
      metadata: { revision, source: "dashboard" },
    });
    expect(outcome.result).not.toBe("accepted");
    expect(outcome.code).not.toBe("MAIL_SETTINGS_CHANGED");
  });

  it("is not sent when the settings change between the recorded attempt and the send", async () => {
    const recorded = randomUUID();
    const store = movableStore(usable(recorded));
    const lookup = stoppingLookup();
    const provider = createDashboardMailProvider({ internalHosts: [], lookup, store });
    const { pool, records } = fakePool({
      // Another change lands after the attempt commits: a newer revision, to another relay.
      afterAttempt: () => store.move(usable(randomUUID(), "other-relay.example.org")),
    });

    const outcome = await sendMailTestMessage({
      actor: OWNER,
      pool,
      sender: { provider, revision: recorded, source: "dashboard" },
      to: "owner@example.org",
    });

    expect(outcome).toEqual({
      attemptId: expect.any(String),
      code: "MAIL_SETTINGS_CHANGED",
      result: "not-sent",
    });
    // Neither relay was approached: the newer revision was never silently used.
    expect(lookup).not.toHaveBeenCalled();
    expect(records.map((record) => [record.action, record.metadata])).toEqual([
      [
        "settings.mail.test",
        { attemptId: outcome.attemptId, revision: recorded, source: "dashboard" },
      ],
      [
        "settings.mail.test.result",
        { attemptId: outcome.attemptId, code: "MAIL_SETTINGS_CHANGED", result: "not-sent" },
      ],
    ]);
    expect(records[1]).toMatchObject({ outcome: "failed", reasonCode: "not-sent" });
  });

  it("is not sent when the settings are cleared between the recorded attempt and the send", async () => {
    const recorded = randomUUID();
    const store = movableStore(usable(recorded));
    const lookup = stoppingLookup();
    const provider = createDashboardMailProvider({ internalHosts: [], lookup, store });
    const { pool, records } = fakePool({
      afterAttempt: () => store.move({ reason: "not-configured", usable: false }),
    });

    const outcome = await sendMailTestMessage({
      actor: OWNER,
      pool,
      sender: { provider, revision: recorded, source: "dashboard" },
      to: "owner@example.org",
    });

    expect(outcome).toMatchObject({ code: "MAIL_NOT_CONFIGURED", result: "not-sent" });
    expect(lookup).not.toHaveBeenCalled();
    expect(records[0]).toMatchObject({ metadata: { revision: recorded } });
  });

  it("never asks the gate for a different revision than the one it was given", async () => {
    const recorded = randomUUID();
    const store = movableStore(usable(recorded));
    const provider = createDashboardMailProvider({
      internalHosts: [],
      lookup: stoppingLookup(),
      store,
    });
    const message = {
      ...MAIL_TEST_MESSAGE,
      to: ["owner@example.org"],
    } as unknown as Parameters<typeof provider.sendAtRevision>[0];
    const failure = await provider
      .sendAtRevision(message, randomUUID())
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "MAIL_SETTINGS_CHANGED" });
  });
});

describe("the test message's records", () => {
  it("are appended through the settings' own durable append", async () => {
    const { pool, statements } = fakePool();
    await sendMailTestMessage({
      actor: OWNER,
      pool,
      sender: { provider: { send: async () => ({}) }, source: "host" },
      to: "owner@example.org",
    });
    const durable = [
      "BEGIN",
      "SET LOCAL synchronous_commit TO on",
      "SELECT current_setting('fsync') AS fsync",
    ];
    // Two records, each in its own durable transaction, refused unless fsync is on.
    expect(statements.filter((text) => text === "BEGIN")).toHaveLength(2);
    expect(statements.slice(0, 3)).toEqual(durable);
    expect(statements.filter((text) => text === "COMMIT")).toHaveLength(2);
  });

  it("refuses when PostgreSQL runs with fsync off, sending and recording nothing", async () => {
    const { pool, records, statements } = fakePool({ fsync: "off" });
    const send = vi.fn(async () => ({}));
    const failure = await sendMailTestMessage({
      actor: OWNER,
      pool,
      sender: { provider: { send }, source: "host" },
      to: "owner@example.org",
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DashboardMailStoreError);
    expect(failure).toMatchObject({ code: "MAIL_AUDIT_NOT_DURABLE" });
    expect(send).not.toHaveBeenCalled();
    expect(records).toEqual([]);
    expect(statements).toContain("ROLLBACK");
  });

  it("names acceptance by the relay as `accepted`, never as delivery", async () => {
    const { pool, records } = fakePool();
    const outcome = await sendMailTestMessage({
      actor: OWNER,
      pool,
      sender: { provider: { send: async () => ({ messageId: "<m@relay>" }) }, source: "host" },
      to: "owner@example.org",
    });
    expect(outcome).toEqual({ attemptId: expect.any(String), result: "accepted" });
    expect(records[1]).toMatchObject({
      action: "settings.mail.test.result",
      metadata: { code: "none", result: "accepted" },
    });
    expect(JSON.stringify(records)).not.toMatch(/deliver/iu);
  });
});
