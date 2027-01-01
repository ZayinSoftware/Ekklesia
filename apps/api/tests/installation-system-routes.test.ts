import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  type EkklesiaPrincipal,
  EMPTY_MODULE_SECRET_SOURCE,
  parseModuleManifest,
} from "@ekklesia/contracts";
import type { BackupRequests } from "@ekklesia/core/backup";
import {
  BACKUP_PROTECTIONS,
  buildIdentity,
  type InstallationReportReading,
  readInstallationReportFile,
} from "@ekklesia/core/diagnostics";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import type { DiscoveredModule, ModuleLifecycleStore } from "@ekklesia/core/modules";
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";
import {
  createInstallationSystemRoutes,
  INSTALLATION_SYSTEM_PATH,
} from "../src/installation-system-routes.js";
import { createInMemoryModuleConfigurationStore } from "./support/in-memory-module-configuration.js";
import {
  createInMemoryModuleLifecycleStore,
  moduleLifecycleSnapshotFor,
} from "./support/in-memory-module-lifecycle.js";

/**
 * Settings → System over HTTP (ADR 0130): the platform owner's alone, read-only, and made of fixed
 * states, dates, versions and module names. The installer's report is read afresh on each request,
 * from a real file through Core's own reader.
 */

const OWNER = "u_owner";
const SECRET = "postgres://runtime:s3cret@db.internal/ekklesia";
const NOW = new Date("2027-06-03T12:00:00Z");
const DAY = 86_400_000;

function at(days: number): string {
  return `${new Date(NOW.getTime() + days * DAY).toISOString().slice(0, 19)}Z`;
}

const principals: Readonly<Record<string, EkklesiaPrincipal>> = {
  anonymous: ANONYMOUS_PRINCIPAL,
  member: createAuthenticatedPrincipal("u_member"),
  owner: createAuthenticatedPrincipal(OWNER),
};

const runtime: EkklesiaIdentityRuntime = {
  handleAuthRequest: async () => new Response(null, { status: 404 }),
  resolvePrincipal: async (headers) => {
    const who = /session=([a-z_]+)/u.exec(headers.get("cookie") ?? "")?.[1] ?? "anonymous";
    return principals[who] ?? ANONYMOUS_PRINCIPAL;
  },
};

const platformOwners = { isActivePlatformOwner: async (userId: string) => userId === OWNER };

function discovered(id: string, name: string, version: string): DiscoveredModule {
  const manifest = parseModuleManifest({
    capabilities: [],
    compatibility: { moduleSdk: "^0.2.0", platform: "^0.2.0" },
    entrypoints: { server: "./dist/server/index.js" },
    id,
    manifestVersion: 8,
    name,
    permissions: [],
    version,
  });
  return {
    contributions: [],
    directory: `/modules/${id}`,
    entrypoints: { server: `/modules/${id}/dist/server/index.js` },
    manifest,
    manifestPath: `/modules/${id}/ekklesia.module.json`,
    packageName: `@test/${id}`,
  };
}

const MODULES = [
  discovered("signage", "Signage", "0.3.0"),
  discovered("announcements", "Announcements", "1.2.0"),
];

const work = await mkdtemp(path.join(tmpdir(), "ekklesia-system-"));
afterAll(() => rm(work, { force: true, recursive: true }));

async function reportFile(report: unknown): Promise<string> {
  const file = path.join(work, `report-${Math.random().toString(16).slice(2)}.json`);
  await writeFile(file, JSON.stringify(report));
  return file;
}

const GOOD_REPORT = {
  format: "ekklesia-installation-report",
  version: 1,
  backups: {
    destination: "share",
    transport: { state: "encrypted", checkedAt: at(-1) },
    runs: {
      warnAfterHours: 26,
      last: { run: "20270603T020000Z-0000000a", result: "succeeded", completedAt: at(-0.4) },
      lastSuccess: { run: "20270603T020000Z-0000000a", completedAt: at(-0.4) },
      stagingLeft: false,
      checkSchedule: "sun 04:30",
      checkScheduledAt: at(-2),
    },
    protections: BACKUP_PROTECTIONS.map((id) => ({ id, state: "unverified" })),
  },
  certificates: {
    inspectedAt: at(0),
    authority: { state: "valid", notBefore: at(-30), notAfter: at(3000), rotation: "none" },
    servers: [
      { id: "postgres", state: "valid", notBefore: at(-30), notAfter: at(80) },
      { id: "object-storage", state: "valid", notBefore: at(-30), notAfter: at(795) },
    ],
  },
};

function harness(
  options: {
    readonly report?: () => Promise<InstallationReportReading>;
    readonly backupRequests?: Pick<BackupRequests, "listens" | "state">;
    readonly setup?: boolean;
    readonly store?: ModuleLifecycleStore;
    readonly version?: string;
    readonly revision?: string;
  } = {},
) {
  const app = new Hono();
  app.route(
    "/",
    createInstallationSystemRoutes({
      backupRequests: options.backupRequests ?? {
        listens: async () => false,
        state: async () => ({ state: "none" }),
      },
      build: buildIdentity(options.version ?? "0.2.11", options.revision),
      moduleConfiguration: {
        secrets: EMPTY_MODULE_SECRET_SOURCE,
        store: createInMemoryModuleConfigurationStore(),
      },
      moduleLifecycle: {
        snapshot: moduleLifecycleSnapshotFor(MODULES),
        store: options.store ?? createInMemoryModuleLifecycleStore(),
      },
      moduleStorage: { providerConfigured: false },
      now: () => NOW,
      platformOwners,
      readInstallationReport:
        options.report ?? (async () => Object.freeze({ kind: "not-configured" as const })),
      runtime,
      setup: { listens: async () => options.setup ?? false },
    }),
  );
  return async (who = "owner", headers: Record<string, string> = {}) => {
    const response = await app.request(INSTALLATION_SYSTEM_PATH, {
      headers: { cookie: `session=${who}`, ...headers },
    });
    const text = await response.text();
    return {
      body: text === "" ? undefined : (JSON.parse(text) as Record<string, unknown>),
      headers: response.headers,
      status: response.status,
      text,
    };
  };
}

describe("Settings → System is the platform owner's alone (ADR 0130)", () => {
  it("refuses anyone else, saying nothing about the installation", async () => {
    const get = harness();
    for (const who of ["anonymous", "member"]) {
      const response = await get(who);
      expect(response.status).toBe(403);
      expect(response.body).toEqual({ code: "AUTHORIZATION_DENIED" });
      expect(response.text).not.toContain("0.2.11");
    }
  });

  it("refuses a cross-site request before reading anything", async () => {
    const get = harness({
      report: async () => {
        throw new Error("must not be read");
      },
    });
    const response = await get("owner", { "sec-fetch-site": "cross-site" });
    expect(response.status).toBe(403);
  });

  it("is never stored by a cache", async () => {
    const response = await harness()();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("what Settings → System shows (ADR 0130)", () => {
  it("names a release's version, each module by its own name, and says what isn't reported", async () => {
    const response = await harness()();
    expect(response.body).toEqual({
      backupNow: { offered: false },
      backups: { state: "not-reported" },
      certificates: { state: "not-reported" },
      channel: "release",
      modules: [
        {
          id: "announcements",
          name: "Announcements",
          restartRequired: false,
          state: "running",
          version: "1.2.0",
        },
        {
          id: "signage",
          name: "Signage",
          restartRequired: false,
          state: "running",
          version: "0.3.0",
        },
      ],
      setup: false,
      version: "0.2.11",
    });
  });

  it("says when this server can open the guided setup from here (ADR 0135 §8)", async () => {
    expect((await harness({ setup: true })()).body).toMatchObject({ setup: true });
  });

  it("says what became of a backup that was asked for, until one begins (ADR 0167 §13)", async () => {
    const since = at(0);
    for (const [state, backupNow] of [
      [{ state: "none" }, { offered: true }],
      [
        { since, state: "waiting" },
        { offered: true, waitingSince: since },
      ],
      [
        { reason: "no-kit", state: "refused" },
        { offered: true, refused: "no-kit" },
      ],
    ] as const) {
      const backupRequests = { listens: async () => true, state: async () => state };
      expect((await harness({ backupRequests })()).body).toMatchObject({ backupNow });
    }
    // The report says that a backup is under way before the request for it is gone: read the other way
    // round, there would be a moment with neither.
    const read: string[] = [];
    await harness({
      backupRequests: {
        listens: async () => true,
        state: async () => {
          read.push("request");
          return { state: "none" };
        },
      },
      report: async () => {
        read.push("report");
        return { kind: "not-configured" };
      },
    })();
    expect(read).toEqual(["request", "report"]);
  });

  it("never shows a development build as a release", async () => {
    const response = await harness({
      revision: "0123456789abcdef0123456789abcdef01234567",
      version: "0.2.0-development",
    })();
    expect(response.body?.channel).toBe("development");
    expect(response.body?.version).toBe("0.2.0-development+0123456789ab");
  });

  it("says a module turned off since this process started needs a restart", async () => {
    const store = createInMemoryModuleLifecycleStore([{ enabled: false, moduleId: "signage" }]);
    const response = await harness({ store })();
    expect(response.body?.modules).toContainEqual({
      id: "signage",
      name: "Signage",
      restartRequired: true,
      state: "running",
      version: "0.3.0",
    });
  });

  it("reads the report from its file on every request, through Doctor's own checks", async () => {
    let file = await reportFile(GOOD_REPORT);
    const get = harness({ report: () => readInstallationReportFile(file) });
    expect((await get()).body).toMatchObject({
      backups: { lastSuccessAt: at(-0.4), state: "first-running" },
      certificates: { state: "ok", validUntil: at(80) },
    });
    file = await reportFile({ ...GOOD_REPORT, certificates: undefined, backups: undefined });
    expect((await get()).body).toMatchObject({
      backups: { state: "not-set-up" },
      certificates: { state: "not-reported" },
    });
  });

  it("needs attention for a report that can't be used, or a reader that fails, never a pass", async () => {
    const file = await reportFile({ format: "something-else" });
    const unusable = await harness({ report: () => readInstallationReportFile(file) })();
    expect(unusable.body).toMatchObject({
      backups: { state: "unreadable" },
      certificates: { state: "attention" },
    });
    const failing = await harness({
      report: async () => {
        throw new Error(`could not read ${SECRET}`);
      },
    })();
    expect(failing.status).toBe(200);
    expect(failing.body).toMatchObject({
      backups: { state: "unreadable" },
      certificates: { state: "attention" },
    });
    expect(failing.text).not.toContain("s3cret");
  });

  it("answers 503 with a code alone when the module configuration can't be read", async () => {
    const store: ModuleLifecycleStore = {
      readConfiguration: async () => {
        throw new Error(`database unavailable: ${SECRET}`);
      },
      setEnabled: async () => {
        throw new Error("unused");
      },
    };
    const response = await harness({ store })();
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ code: "INSTALLATION_SYSTEM_READ_FAILED" });
    expect(response.text).not.toContain("s3cret");
  });

  it("carries no path, run identifier or word of Doctor's", async () => {
    const file = await reportFile(GOOD_REPORT);
    const response = await harness({ report: () => readInstallationReportFile(file) })();
    expect(response.text).not.toContain(work);
    expect(response.text).not.toContain("20270603T020000Z");
    expect(response.text).not.toMatch(/Doctor|days left|installer/iu);
  });
});
