import { setTimeout } from "node:timers/promises";
import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  type EkklesiaPrincipal,
} from "@ekklesia/contracts";
import { buildSecurityAuditEnvelope, type SecurityAuditRecordInput } from "@ekklesia/core/audit";
import type { BackupRequests, BackupRequestState } from "@ekklesia/core/backup";
import {
  BACKUP_PROTECTIONS,
  type InstallationReportReading,
  parseInstallationReport,
} from "@ekklesia/core/diagnostics";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  createInstallationBackupRoutes,
  INSTALLATION_BACKUP_PATH,
} from "../src/installation-backup-routes.js";

/**
 * "Back up now" (ADR 0167 §13): a platform owner's alone, recorded before the server is asked, and one
 * request for as long as one waits or a backup is under way.
 */

const NOW = Date.parse("2027-06-03T12:00:00Z");
const origin = "https://church.example.test";

const runtime: EkklesiaIdentityRuntime = {
  handleAuthRequest: async () => new Response(null, { status: 404 }),
  resolvePrincipal: async (headers): Promise<EkklesiaPrincipal> => {
    const who = /session=(u_[a-z]+)/u.exec(headers.get("cookie") ?? "")?.[1];
    return who === undefined ? ANONYMOUS_PRINCIPAL : createAuthenticatedPrincipal(who);
  },
};

const report = (runs: Record<string, unknown>): InstallationReportReading =>
  parseInstallationReport({
    backups: {
      destination: "share",
      protections: BACKUP_PROTECTIONS.map((id) => ({ id, state: "unverified" })),
      runs: { stagingLeft: false, warnAfterHours: 26, ...runs },
    },
    format: "ekklesia-installation-report",
    version: 1,
  });

function harness(
  server: {
    readonly askFails?: boolean;
    /** The server takes the request as soon as it is made, and begins. */
    readonly beginsAtOnce?: boolean;
    readonly listens?: boolean;
    readonly recordFails?: boolean;
    /** How long recording takes, in milliseconds. */
    readonly recordTakes?: number;
    readonly report?: InstallationReportReading;
    readonly state?: BackupRequestState;
  } = {},
) {
  /** Everything that happened, in order. */
  const happened: string[] = [];
  let state: BackupRequestState = server.state ?? { state: "none" };
  let told = server.report ?? report({});
  const requests: BackupRequests = {
    ask: async () => {
      if (server.askFails) throw new Error("ENOSPC: /run/ekklesia/backup-requests/asked");
      happened.push("asked");
      if (server.beginsAtOnce) {
        told = report({ startedAt: "2027-06-03T12:00:00Z" });
      } else {
        state = { since: "2027-06-03T12:00:00Z", state: "waiting" };
      }
    },
    listens: async () => server.listens ?? true,
    state: async () => state,
  };
  const app = new Hono();
  app.route(
    "/",
    createInstallationBackupRoutes({
      backup: {
        now: () => new Date(NOW),
        readInstallationReport: async () => told,
        record: async (record: SecurityAuditRecordInput) => {
          if (server.recordTakes) await setTimeout(server.recordTakes);
          if (server.recordFails) throw new Error("postgres://runtime:s3cret@db.internal");
          // The writer's own validation: an action it doesn't know, or a field, would throw here.
          buildSecurityAuditEnvelope(record);
          happened.push(`recorded ${record.action} ${record.actor.id}`);
        },
        requests,
      },
      platformOwners: { isActivePlatformOwner: async (userId) => userId === "u_owner" },
      runtime,
      trustedOrigins: new Set([origin]),
    }),
  );
  return {
    happened,
    press: async (who = "u_owner", headers: Readonly<Record<string, string>> = {}) => {
      const response = await app.request(INSTALLATION_BACKUP_PATH, {
        headers: { cookie: `session=${who}`, origin, ...headers },
        method: "POST",
      });
      expect(response.headers.get("cache-control")).toBe("no-store");
      return { body: (await response.json()) as unknown, status: response.status };
    },
  };
}

const waiting = { body: { state: "waiting" }, status: 202 };

describe("Back up now", () => {
  it("records it, then asks the server, and asks once however often it is pressed", async () => {
    const { happened, press } = harness();
    expect(await press()).toEqual(waiting);
    expect(await press()).toEqual(waiting);
    expect(happened).toEqual(["recorded settings.backup.run u_owner", "asked"]);
  });

  it("asks once when several press at the same moment, also if the server begins at once", async () => {
    for (const beginsAtOnce of [false, true]) {
      const { happened, press } = harness({ beginsAtOnce, recordTakes: 20 });
      const answers = await Promise.all([press(), press(), press()]);
      const others = beginsAtOnce ? { body: { state: "running" }, status: 202 } : waiting;
      expect(answers).toEqual([waiting, others, others]);
      expect(happened).toEqual(["recorded settings.backup.run u_owner", "asked"]);
    }
  });

  it("lets the next one ask when the one before it failed", async () => {
    let fails = true;
    const { happened, press } = harness({
      get recordFails() {
        const now = fails;
        fails = false;
        return now;
      },
    });
    const [first, second] = await Promise.all([press(), press()]);
    expect(first.status).toBe(503);
    expect(second).toEqual(waiting);
    expect(happened).toEqual(["recorded settings.backup.run u_owner", "asked"]);
  });

  it("asks again after one was refused, or has ended", async () => {
    for (const server of [
      { state: { reason: "no-kit", state: "refused" } },
      {
        report: report({
          last: {
            completedAt: "2027-06-03T11:00:00Z",
            result: "failed",
            run: "20270603T105000Z-0123abcd",
          },
        }),
      },
      { report: Object.freeze({ kind: "unreadable" as const }) },
    ] as const) {
      const { happened, press } = harness(server as Parameters<typeof harness>[0]);
      expect(await press()).toEqual(waiting);
      expect(happened).toHaveLength(2);
    }
  });

  it("is the backup that is under way, whatever started it", async () => {
    const { happened, press } = harness({ report: report({ startedAt: "2027-06-03T11:58:00Z" }) });
    expect(await press()).toEqual({ body: { state: "running" }, status: 202 });
    expect(happened).toEqual([]);
  });

  it("is a platform owner's alone, from the Dashboard itself", async () => {
    const { happened, press } = harness();
    for (const who of ["", "u_member"]) {
      expect(await press(who)).toEqual({ body: { code: "AUTHORIZATION_DENIED" }, status: 403 });
    }
    expect((await press("u_owner", { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await press("u_owner", { origin: "https://else.example.test" })).status).toBe(403);
    expect(happened).toEqual([]);
  });

  it("is refused where no server listens", async () => {
    const { happened, press } = harness({ listens: false });
    expect(await press()).toEqual({ body: { code: "BACKUP_UNAVAILABLE" }, status: 409 });
    expect(happened).toEqual([]);
  });

  it("asks nothing that can't be recorded, and says nothing about why either failed", async () => {
    const failed = { body: { code: "BACKUP_REQUEST_FAILED" }, status: 503 };
    const unrecorded = harness({ recordFails: true });
    expect(await unrecorded.press()).toEqual(failed);
    expect(unrecorded.happened).toEqual([]);
    expect(await harness({ askFails: true }).press()).toEqual(failed);
  });
});
