import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type ModuleId, moduleTablePrefix } from "@ekklesia/contracts";
import { Client, type Pool, type QueryResultRow } from "pg";
import {
  createValidatedPostgresPool,
  MODULE_POOL_CONNECTIONS,
  moduleLoginRoleName,
  type PostgresPoolHandle,
  sqlIdentifier,
} from "../../src/database/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../../src/migrations/index.js";
import { asAccountsCreatedBefore0024 } from "./legacy-accounts.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  type DatabaseLocale,
  dropRestrictedDatabase,
  moduleUrlFor,
  ownerUrlFor,
  privilegesFor,
} from "./restricted-database.js";

/**
 * The event dispatcher's integration harness (plan task 11): a database provisioned as an
 * installation is (ADR 0084), Core's migrations applied as the owner role, and connections as the
 * runtime role and as each test module's own login (ADR 0153), as the API makes them. `owner` is for the few setup steps a test states
 * need it (backdating a clock, simulating a restore).
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "drizzle",
);
const trackedDatabases = new Set<string>();
let databaseCounter = 0;

export class EventHarnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EventHarnessError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

export async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

export async function rows<Row extends QueryResultRow>(
  client: Client | Pool,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  return (await client.query<Row>(text, values)).rows;
}

export async function errorOf(work: () => Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await work();
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new EventHarnessError("Expected the operation to fail.");
}

async function applyCoreMigrations(
  url: string,
  modulePrefixes: readonly string[],
  through?: string,
): Promise<void> {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-delivery-no-modules-"));
  try {
    const discovered = await discoverAllMigrations({
      coreMigrationsDirectory,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: modules,
        platformVersion: "0.1.0",
      },
    });
    const end =
      through === undefined
        ? discovered.migrations.length
        : discovered.migrations.findIndex((m) => m.moduleId === "core" && m.tag === through) + 1;
    if (end <= 0) {
      throw new EventHarnessError("No such Core migration.");
    }
    const aggregate = { ...discovered, migrations: discovered.migrations.slice(0, end) };
    await applyModuleMigrations({
      aggregate,
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url, modulePrefixes),
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
}

/** `url`, `pool`, `runtime`, and `second` are the runtime role; `owner` is the owner role. */
export interface EventInstallation {
  readonly url: string;
  /** The database's name, for a superuser connection a test makes itself. */
  readonly name: string;
  readonly pool: Pool;
  readonly runtime: Client;
  readonly second: Client;
  readonly owner: Client;
  /** One module's own pool, signed in as that module, as the API makes one (ADR 0153 §3). */
  modulePool(moduleId: string): Pool;
  /** Gives every test module's login the rights on these tables that it has on its own. */
  grantToModules(tables: readonly string[]): Promise<void>;
  close(): Promise<void>;
}

/**
 * `throughMigration` stops at that Core migration, for a test about an installation that hasn't
 * applied a later one yet (an earlier release's database, which this release's Doctor still reads).
 */
export async function eventInstallation(
  label: string,
  locale: DatabaseLocale = "cluster-default",
  options: {
    readonly throughMigration?: string;
    /** The test modules, which each get a login. */
    readonly modules?: readonly string[];
  } = {},
): Promise<EventInstallation> {
  databaseCounter += 1;
  const name = `ekk_delivery_${process.pid}_${databaseCounter}_${label}_${randomBytes(3).toString("hex")}`;
  trackedDatabases.add(name);
  const modules = options.modules ?? [];
  const prefixes = modules.map((id) => moduleTablePrefix(id as ModuleId));
  const url = (await createRestrictedDatabase(name, prefixes, locale)).runtimeUrl;
  await applyCoreMigrations(url, prefixes, options.throughMigration);
  await assertRestrictedRuntime(url);
  const { pool, close } = createValidatedPostgresPool(url);
  const runtime = await connect(url);
  const second = await connect(url);
  const owner = await connect(ownerUrlFor(url));
  const modulePools = new Map<string, PostgresPoolHandle>();
  return {
    url,
    name,
    pool,
    runtime,
    second,
    owner,
    modulePool: (moduleId) => {
      let own = modulePools.get(moduleId);
      if (own === undefined) {
        own = createValidatedPostgresPool(moduleUrlFor(url, moduleId), {
          maxConnections: MODULE_POOL_CONNECTIONS,
        });
        modulePools.set(moduleId, own);
      }
      return own.pool;
    },
    grantToModules: async (tables) => {
      const logins = modules.map((id) => sqlIdentifier(moduleLoginRoleName(name, id)));
      await owner.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ${tables.join(", ")} TO ${logins.join(", ")}`,
      );
    },
    close: async () => {
      for (const own of modulePools.values()) {
        await own.close();
      }
      for (const client of [runtime, second, owner]) {
        await client.end().catch(() => undefined);
      }
      await close();
      await dropRestrictedDatabase(name);
      trackedDatabases.delete(name);
    },
  };
}

/** Drops every database a suite left behind, for its `afterAll`. */
export async function dropEventInstallations(): Promise<void> {
  for (const name of [...trackedDatabases]) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}

/** Creates an Account by plain SQL, as the runtime role: its `created` event, in its own stream. */
export async function insertUser(client: Client | Pool, id: string): Promise<void> {
  await client.query("INSERT INTO ekklesia_core_user (id, name, email) VALUES ($1, $2, $3)", [
    id,
    `Name ${id}`,
    `${id}@example.org`,
  ]);
}

/** Creates an Account an earlier release could create, outside migration 0024's creation rule, as
 * `insertUser` does: that one trigger is lifted for this insert only (`./legacy-accounts.ts`). */
export async function insertLegacyUser(install: EventInstallation, id: string): Promise<void> {
  await asAccountsCreatedBefore0024(install.owner, (client) => insertUser(client as Client, id));
}

/** Changes an Account's name: one `identity-changed` event, the stream's next version. */
export async function renameUser(client: Client | Pool, id: string, name: string): Promise<void> {
  await client.query("UPDATE ekklesia_core_user SET name = $2 WHERE id = $1", [id, name]);
}

export async function deleteUser(client: Client | Pool, id: string): Promise<void> {
  await client.query("DELETE FROM ekklesia_core_user WHERE id = $1", [id]);
}

/** Waits until `blocked`'s backend waits on a lock, observed from another connection of the same
 * role (PostgreSQL shows a session's wait only to its own role and to privileged roles). */
export async function waitUntilBlocked(observer: Client | Pool, blocked: Client): Promise<void> {
  const pid = (blocked as unknown as { processID: number }).processID;
  for (let attempt = 0; attempt < 400; attempt += 1) {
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
  throw new EventHarnessError("The connection never waited on a lock.");
}

/** Security audit records of the given actions, oldest first: what a test may assert about. */
export async function auditRecords(
  client: Client | Pool,
  actions: readonly string[],
): Promise<
  {
    action: string;
    actor_kind: string;
    target_kind: string | null;
    target_id: string | null;
    subject_account_id: string | null;
    operator_label: string | null;
    metadata: Record<string, unknown>;
  }[]
> {
  return rows(
    client,
    `SELECT action, actor_kind, target_kind, target_id, subject_account_id, operator_label, metadata
       FROM ekklesia_core_security_audit WHERE action = ANY($1::text[]) ORDER BY occurred_at, id`,
    [actions],
  );
}
