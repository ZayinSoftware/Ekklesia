import { randomBytes } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createValidatedPostgresPool } from "../src/database/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  createAccountStatusLookup,
  createModuleDatabaseExecutor,
  type EventDispatcher,
  type StartedModuleRuntime,
  startAccountEventDispatcher,
  startModuleRuntime,
} from "../src/modules/index.js";
import {
  adminUrlFor,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  moduleUrlFor,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";

/**
 * Plan task 11's acceptance: the template module's worked example, as built and installed, loaded
 * by the module runtime and delivered to by the dispatcher, as the runtime role on real PostgreSQL
 * (ADR 0075 §3; ADR 0085 §6). It consumes `core.account.created` exactly once across a restart and
 * across a restore onto a fresh cluster; its `deleted` handler removes nothing until the status lookup
 * reports `absent`.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const templateModule = path.join(repositoryRoot, "templates", "module");
const versions = { moduleSdkVersion: "0.2.15", platformVersion: "0.2.15" } as const;

let name: string;
let runtimeUrl: string;
let modulesDirectory: string;
let scratch: string;

async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "ekklesia-event-template-"));
  modulesDirectory = path.join(scratch, "modules");
  await mkdir(path.join(modulesDirectory, "example"), { recursive: true });
  for (const entry of ["package.json", "ekklesia.module.json", "drizzle", "dist"]) {
    await cp(path.join(templateModule, entry), path.join(modulesDirectory, "example", entry), {
      recursive: true,
    });
  }
  // The built entrypoint imports the module's own dependencies (the SDK, its database adapter): an
  // installed package bundles them (ADR 0049); this copy borrows the workspace's.
  await symlink(
    path.join(templateModule, "node_modules"),
    path.join(modulesDirectory, "example", "node_modules"),
  );
  name = `ekk_template_${process.pid}_${randomBytes(3).toString("hex")}`;
  runtimeUrl = (await createRestrictedDatabase(name, ["example_"])).runtimeUrl;
  const aggregate = await discoverAllMigrations({
    coreMigrationsDirectory,
    moduleDiscovery: { ...versions, modulesDirectory, modulesDirectoryRequired: true },
  });
  await applyModuleMigrations({
    aggregate,
    database: createPostgresMigrationDatabase(ownerUrlFor(runtimeUrl)),
    privileges: privilegesFor(runtimeUrl, ["example_"]),
  });
  await assertRestrictedRuntime(runtimeUrl);
}, 120_000);

afterAll(async () => {
  await dropRestrictedDatabase(name).catch(() => undefined);
  await rm(scratch, { recursive: true, force: true });
}, 120_000);

interface Installation {
  readonly runtime: StartedModuleRuntime;
  readonly dispatcher: EventDispatcher;
  drain(): Promise<void>;
  stop(): Promise<void>;
}

/** One API process's worth of the template: its runtime and the dispatcher, over Core's pool and the module's. */
async function startInstallation(): Promise<Installation> {
  const { pool, close } = createValidatedPostgresPool(runtimeUrl);
  const own = createValidatedPostgresPool(moduleUrlFor(runtimeUrl, "example"));
  const runtime = await startModuleRuntime({
    ...versions,
    accountStatus: createAccountStatusLookup(pool),
    modulesDirectory,
    services: new Map([
      [
        "example",
        Object.freeze({
          database: createModuleDatabaseExecutor(own.pool, { moduleId: "example" }),
        }),
      ],
    ]),
  });
  const dispatcher = startAccountEventDispatcher({
    pool,
    connect: () => connect(runtimeUrl),
    subscriptions: runtime.accountEventSubscriptions,
    executorFor: (moduleId) =>
      createModuleDatabaseExecutor(own.pool, { moduleId: moduleId as "example" }),
    moduleAccess: "logins",
    intervalMs: 3_600_000,
    maintenanceIntervalMs: 3_600_000,
    log: () => undefined,
  });
  return {
    runtime,
    dispatcher,
    async drain() {
      for (let index = 0; index < 20; index += 1) {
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
    async stop() {
      await dispatcher.stop();
      await runtime.stop();
      await own.close();
      await close();
    },
  };
}

async function query<Row>(
  text: string,
  values: unknown[] = [],
  url: string = runtimeUrl,
): Promise<Row[]> {
  const client = await connect(url);
  try {
    return (await client.query(text, values)).rows as Row[];
  } finally {
    await client.end();
  }
}

const links = async () =>
  (
    await query<{ account_id: string }>(
      "SELECT account_id FROM example_account_links ORDER BY 1",
      [],
      moduleUrlFor(runtimeUrl, "example"),
    )
  ).map((row) => row.account_id);
const handledCreated = async (accountId: string) =>
  Number(
    (
      await query<{ n: string }>(
        `SELECT count(*)::text AS n FROM example_handled_account_events AS h
           JOIN ekklesia_core_event AS e ON e.id = h.event_id
          WHERE e.stream = $1 AND e.type = 'core.account.created'`,
        [`account:${accountId}`],
        // The module's table and Core's together, which only the superuser reads (ADR 0153).
        adminUrlFor(runtimeUrl),
      )
    )[0]?.n,
  );

describe("the template module's account events worked example (plan task 11)", () => {
  it("consumes created exactly once across a restart and a fresh-cluster restore, and removes only absent Accounts", async () => {
    let installation = await startInstallation();
    expect(installation.runtime.accountEventSubscriptions.map((s) => s.moduleId)).toEqual([
      "example",
    ]);
    await installation.drain();

    await query(
      "INSERT INTO ekklesia_core_user (id, name, email) VALUES ('ada', 'Ada', 'ada@example.org')",
    );
    await installation.drain();
    expect(await links()).toEqual(["ada"]);
    expect(await handledCreated("ada")).toBe(1);

    // A restart: a new process, a new runtime and dispatcher. Nothing is delivered twice.
    await installation.stop();
    installation = await startInstallation();
    await installation.drain();
    expect(await handledCreated("ada")).toBe(1);
    expect(await links()).toEqual(["ada"]);

    // A restore onto a fresh cluster, as it leaves the log: committed ids far ahead of this cluster.
    const owner = await connect(ownerUrlFor(runtimeUrl));
    try {
      await owner.query(
        "UPDATE ekklesia_core_event SET xid = (pg_current_xact_id()::text::bigint + 1000000)::text::xid8",
      );
    } finally {
      await owner.end();
    }
    await installation.drain();
    // Re-baselined, reconciled, and still exactly one delivery of Ada's `created`.
    expect(await handledCreated("ada")).toBe(1);
    expect(await links()).toEqual(["ada"]);
    await query(
      "INSERT INTO ekklesia_core_user (id, name, email) VALUES ('grace', 'Grace', 'grace@example.org')",
    );
    await installation.drain();
    expect(await handledCreated("grace")).toBe(1);
    expect(await links()).toEqual(["ada", "grace"]);

    // `deleted` removes the link only because the Account is now absent.
    await query("DELETE FROM ekklesia_core_user WHERE id = 'ada'");
    await installation.drain();
    expect(await links()).toEqual(["grace"]);
    await installation.stop();
  });
});
