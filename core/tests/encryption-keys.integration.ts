import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client, type Pool, type PoolClient } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createValidatedPostgresClient,
  createValidatedPostgresPool,
} from "../src/database/index.js";
import type { EncryptionEnvironment } from "../src/encryption/activation.js";
import { encryptionKey } from "../src/encryption/cipher.js";
import { diagnoseEncryption } from "../src/encryption/diagnosis.js";
import {
  coreEncryptionDomain,
  createEncryptionService,
  createLocalKeyProvider,
  type EncryptionService,
  isEncryptionError,
  moduleEncryptionDomain,
} from "../src/encryption/index.js";
import { unwrapKey, wrappingAad } from "../src/encryption/key-wrapping.js";
import { createKeyring, KEYRING_LIMITS, type KeyringLimits } from "../src/encryption/keyring.js";
import { createRootKey, RootKeyCreationError } from "../src/encryption/root-key.js";
import { formatRootKeyFile, rootKeyFingerprint } from "../src/encryption/root-key-file.js";
import { readRootKeys, readStoredKeys } from "../src/encryption/store.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  migrationPrivileges,
  type RestrictedDatabase,
} from "./support/restricted-database.js";

/**
 * Platform encryption's keys against real PostgreSQL (ADR 0081, migration 0028; plan task 50): what
 * only a database, and several processes, can prove. A value sealed by one process opens in another
 * and nowhere but its own place; processes writing at once never put more uses under a data key than
 * its limit, and a killed process's reserved uses stay spent; a missing or wrong root key makes
 * encrypted data unavailable and is never replaced; a root key is refused outside development until
 * its prerequisites are recorded; and no statement PostgreSQL ran carries a key or a value.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const databases = new Set<string>();
const directories = new Set<string>();
const closers = new Set<() => Promise<void>>();

const operator = { label: "test operator", systemUser: "tester" };
const notes = coreEncryptionDomain("audit.notes", "sensitive");
const contact = moduleEncryptionDomain("people", "person.contact", "personal");

async function migrate(database: RestrictedDatabase): Promise<void> {
  const modules = await keyDirectory();
  const aggregate = await discoverAllMigrations({
    coreMigrationsDirectory: path.join(here, "..", "drizzle"),
    moduleDiscovery: {
      moduleSdkVersion: "0.1.0",
      modulesDirectory: modules,
      platformVersion: "0.1.0",
    },
  });
  expect(aggregate.migrations.map((migration) => migration.identity)).toContain(
    "core:0028_encryption_keys",
  );
  await applyModuleMigrations({
    aggregate,
    database: createPostgresMigrationDatabase(database.ownerUrl),
    privileges: migrationPrivileges(database),
  });
  await assertRestrictedRuntime(database.runtimeUrl);
}

async function keyDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-encryption-"));
  await chmod(directory, 0o700);
  directories.add(directory);
  return directory;
}

function poolFor(url: string): Pool {
  const { close, pool } = createValidatedPostgresPool(url);
  closers.add(close);
  return pool;
}

/** Opens the connection key work runs on, as the API does. */
function connectTo(url: string, opened: (client: Client) => void = () => undefined) {
  return async () => {
    const client = createValidatedPostgresClient(url);
    opened(client);
    await client.connect();
    return client;
  };
}

async function query<T>(url: string, text: string, values: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** The statement's outcome: `ok`, or the SQLSTATE it was refused with. */
async function attempt(url: string, text: string, values: unknown[] = []): Promise<string> {
  try {
    await query(url, text, values);
    return "ok";
  } catch (error) {
    return (error as { code?: string }).code ?? "error";
  }
}

interface Installation {
  readonly database: RestrictedDatabase;
  readonly directory: string;
  readonly pool: Pool;
  /** A service as a separate process would have it: its own memory, the same database and files. */
  service(options?: {
    readonly environment?: EncryptionEnvironment;
    readonly directory?: string | null;
    readonly limits?: Partial<KeyringLimits>;
    readonly now?: () => number;
    readonly records?: unknown[];
  }): EncryptionService;
}

async function installation(options: { readonly root?: boolean } = {}): Promise<Installation> {
  const name = `encryption_${randomBytes(6).toString("hex")}`;
  databases.add(name);
  const database = await createRestrictedDatabase(name);
  await migrate(database);
  const directory = await keyDirectory();
  const pool = poolFor(database.runtimeUrl);
  if (options.root !== false) {
    await createRootKey({ directory, environment: "development", operator, pool });
  }
  return {
    database,
    directory,
    pool,
    service: (given = {}) =>
      createEncryptionService({
        connect: connectTo(database.runtimeUrl),
        environment: given.environment ?? "development",
        provider:
          given.directory === null
            ? undefined
            : createLocalKeyProvider(given.directory ?? directory),
        ...(given.limits === undefined ? {} : { limits: given.limits }),
        ...(given.now === undefined ? {} : { now: given.now }),
        ...(given.records === undefined
          ? {}
          : { recorder: { record: ({ input }) => given.records?.push(input) } }),
      }),
  };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "accepted";
  } catch (error) {
    if (isEncryptionError(error)) {
      return error.reason === undefined ? error.code : `${error.code} ${error.reason}`;
    }
    if (error instanceof RootKeyCreationError) return error.code;
    throw error;
  }
}

const keyRows = (url: string) =>
  query<{
    id: string;
    purpose: string;
    domain: string | null;
    version: number;
    state: string;
    uses_reserved: string;
  }>(
    url,
    `SELECT id, purpose, domain, version, state, uses_reserved
       FROM ekklesia_core_key ORDER BY purpose, domain, version`,
  );

const auditRecords = (url: string) =>
  query<{ action: string; metadata: Record<string, unknown>; actor_kind: string }>(
    url,
    `SELECT action, metadata, actor_kind FROM ekklesia_core_security_audit
      WHERE action LIKE 'encryption.%' ORDER BY position`,
  );

function keyRef(envelope: string): string {
  return envelope.split(".")[1] as string;
}

afterAll(async () => {
  for (const close of closers) await close().catch(() => undefined);
  for (const name of databases) await dropRestrictedDatabase(name).catch(() => undefined);
  for (const directory of directories) await rm(directory, { force: true, recursive: true });
}, 120_000);

describe.sequential("sealing and opening across processes", () => {
  let site: Installation;
  const value = "Zoë's note · 佐藤 · 👩‍👩‍👧";

  beforeAll(async () => {
    site = await installation();
  }, 120_000);

  it("opens in another process what one process sealed, and only from its own place", async () => {
    const place = { domain: notes, field: "justification", recordId: "42" };
    const envelope = await site.service().seal({ ...place, value });
    const other = site.service();
    expect((await other.open({ ...place, envelope })).reveal()).toBe(value);

    expect(await refusal(other.open({ ...place, envelope, recordId: "43" }))).toBe(
      "INTEGRITY_FAILURE",
    );
    expect(await refusal(other.open({ ...place, envelope, field: "summary" }))).toBe(
      "INTEGRITY_FAILURE",
    );
    // Another module's domain, the same domain under another class, and a module of the same name.
    for (const domain of [
      contact,
      coreEncryptionDomain("audit.notes", "safeguarding"),
      moduleEncryptionDomain("core", "audit.notes", "sensitive"),
    ]) {
      expect(await refusal(other.open({ ...place, domain, envelope }))).toBe("INTEGRITY_FAILURE");
    }
    expect(
      await refusal(
        other.open({ ...place, envelope: envelope.replace(keyRef(envelope), randomUUID()) }),
      ),
    ).toBe("ENCRYPTION_KEY_MISSING");
    expect(await refusal(other.open({ ...place, envelope: value }))).toBe(
      "ENCRYPTION_NOT_AN_ENVELOPE",
    );
  });

  it("gives each domain keys of its own, recorded without a key, a value, or a person", async () => {
    await site.service().seal({ domain: contact, field: "phone", recordId: "p1", value });
    const rows = await keyRows(site.database.runtimeUrl);
    expect(
      rows.map(({ purpose, domain, version, state }) => [purpose, domain, version, state]),
    ).toEqual([
      ["data", "audit.notes", 1, "active"],
      ["data", "person.contact", 1, "active"],
      ["domain", "audit.notes", 1, "active"],
      ["domain", "person.contact", 1, "active"],
      ["root", null, 1, "active"],
    ]);
    const records = await auditRecords(site.database.runtimeUrl);
    expect(records.map(({ action, actor_kind }) => [action, actor_kind])).toEqual([
      ["encryption.root.create", "operator"],
      ["encryption.key.create", "system"],
      ["encryption.key.create", "system"],
      ["encryption.key.create", "system"],
      ["encryption.key.create", "system"],
    ]);
    expect(records.at(-1)?.metadata).toEqual({
      dataClass: "personal",
      domain: "module:people:person.contact",
      keyId: rows[1]?.id,
      purpose: "data",
      version: 1,
    });
  });

  it("makes one key when many processes use a new domain at the same moment", async () => {
    const domain = coreEncryptionDomain("race", "personal");
    const services = Array.from({ length: 6 }, () => site.service());
    const sealed = await Promise.all(
      services.map((service, index) =>
        service.seal({ domain, field: "note", recordId: `${index}`, value }),
      ),
    );
    expect(new Set(sealed.map(keyRef)).size).toBe(1);
    expect(
      (await keyRows(site.database.runtimeUrl))
        .filter((row) => row.domain === "race")
        .map(({ purpose, uses_reserved }) => [purpose, uses_reserved]),
    ).toEqual([
      ["data", String(6 * 128)],
      ["domain", "0"],
    ]);
  });

  it("never waits for its caller's connections, nor returns uses when its caller rolls back", async () => {
    const domain = coreEncryptionDomain("nested", "personal");
    const service = site.service({ limits: { block: 1, maxUses: 1 << 10 } });
    // Every connection of the pool is held, each inside a transaction that then seals a value.
    const size = site.pool.options.max;
    const held = await Promise.all(Array.from({ length: size }, () => site.pool.connect()));
    const sealed = await Promise.all(
      held.map(async (client, index) => {
        await client.query("BEGIN");
        const envelope = await service.seal({
          domain,
          field: "note",
          recordId: `${index}`,
          value,
        });
        await client.query("ROLLBACK");
        client.release();
        return envelope;
      }),
    );
    expect(new Set(sealed.map(keyRef)).size).toBe(1);
    const [data] = (await keyRows(site.database.runtimeUrl)).filter(
      (row) => row.domain === "nested" && row.purpose === "data",
    );
    expect(data?.uses_reserved).toBe(String(size));
    // And none of it stays connected once there is nothing to do.
    await expect
      .poll(async () => {
        const [{ n }] = (await query<{ n: number }>(
          site.database.adminUrl,
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid()",
        )) as [{ n: number }];
        return n;
      })
      .toBeLessThanOrEqual(size);
  });

  it("reports several integrity failures in one domain, once, without naming a record", async () => {
    const records: unknown[] = [];
    const service = site.service({ records });
    const place = { domain: notes, field: "justification", recordId: "42" };
    const envelope = await service.seal({ ...place, value });
    for (let index = 0; index < 9; index += 1) {
      await refusal(service.open({ ...place, envelope, recordId: `other-${index}` }));
    }
    expect(records).toEqual([
      {
        action: "encryption.integrity.failure",
        actor: { kind: "system" },
        metadata: { domain: "core:audit.notes", failures: 5 },
        outcome: "failed",
        reasonCode: "repeated",
      },
    ]);
  });

  it("lets the runtime role neither delete a key nor record what activation needs", async () => {
    const { adminUrl, runtimeUrl } = site.database;
    expect(await attempt(runtimeUrl, "DELETE FROM ekklesia_core_key")).toBe("42501");
    expect(await attempt(runtimeUrl, "TRUNCATE ekklesia_core_key")).toBe("42501");
    const setup =
      "INSERT INTO ekklesia_core_encryption_setup (recovery_kit_copies, key_set_backup_recorded_at, signing_key_recorded_at, activated_at) VALUES ($1, $2, $3, now())";
    expect(await attempt(runtimeUrl, setup, [2, "now", "now"])).toBe("42501");
    // Even its owner cannot record an activation that lacks one of the three.
    for (const missing of [
      [1, "now", "now"],
      [2, null, "now"],
      [2, "now", null],
    ]) {
      expect(await attempt(adminUrl, setup, missing)).toBe("23514");
    }
  });

  it("has no place for an end-to-end key: no purpose, class, or shape admits one", async () => {
    const { runtimeUrl } = site.database;
    const insert =
      "INSERT INTO ekklesia_core_key (id, purpose, owner, domain, data_class, version, algorithm, wrapped_by, wrapped_key) SELECT gen_random_uuid(), $1, 'core', 'devices', $2, 1, 'aes-256-gcm', id, $3 FROM ekklesia_core_key WHERE purpose = 'root'";
    const wrapped = `ekw1.${"A".repeat(16)}.${"A".repeat(64)}`;
    for (const values of [
      ["e2e", "sensitive", wrapped],
      ["chat", "sensitive", wrapped],
      ["data", "end-to-end", wrapped],
      // A bare 32-byte key, or any other text, is not a wrapped key.
      ["data", "sensitive", randomBytes(32).toString("base64url")],
      ["data", "sensitive", "ekw1.short.short"],
    ]) {
      expect(await attempt(runtimeUrl, insert, values), values.join(" ")).toBe("23514");
    }
  });
});

describe.sequential("no key and no value reaches PostgreSQL", () => {
  it("finds none in the server's own log of every statement and its parameters", async () => {
    const site = await installation({ root: false });
    const { adminUrl, name, runtimeUrl } = site.database;
    // PostgreSQL's statement log, with each statement's bound values, sent to the connection that ran
    // it as well as to the server's log.
    await query(adminUrl, `ALTER DATABASE "${name}" SET log_statement = 'all'`);
    await query(adminUrl, `ALTER DATABASE "${name}" SET client_min_messages = 'log'`);
    const log: string[] = [];
    const listen = (client: Client | PoolClient): void => {
      client.on("notice", (notice) => log.push(`${notice.message}\n${notice.detail ?? ""}`));
    };
    const pool = poolFor(runtimeUrl);
    pool.on("connect", listen);

    await createRootKey({ directory: site.directory, environment: "development", operator, pool });
    const provider = createLocalKeyProvider(site.directory);
    const service = createEncryptionService({
      connect: connectTo(runtimeUrl, listen),
      environment: "development",
      limits: { block: 2, maxUses: 4 },
      provider,
    });
    const secrets: string[] = [];
    const envelopes: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      const value = `plaintext-${randomBytes(12).toString("hex")}`;
      const place = { domain: notes, field: "justification", recordId: `record-${index}` };
      const envelope = await service.seal({ ...place, value });
      expect((await service.open({ ...place, envelope })).reveal()).toBe(value);
      secrets.push(value);
      envelopes.push(envelope);
    }
    // A caller stores the envelope, never the value: this one statement shows the log sees both the
    // text and the values of what runs, so finding nothing below means something.
    await pool.query("SELECT $1::text AS stored", [envelopes[0]]);
    const statements = log.join("\n");
    expect(statements).toContain(envelopes[0]);
    expect(statements).toContain("INSERT INTO ekklesia_core_key");
    expect(statements).toContain("encryption.root.create");

    // Every key there is, unwrapped here as the service does it.
    const [root] = await readRootKeys(pool);
    if (root === undefined) throw new Error("No root key was recorded.");
    const file = await readFile(path.join(site.directory, "root-1.key"), "utf8");
    const rootText = /^key: (.+)$/mu.exec(file)?.[1];
    if (rootText === undefined) throw new Error("The key file's form changed.");
    const keys: Buffer[] = [Buffer.from(rootText, "base64url")];
    expect(rootKeyFingerprint(keys[0] as Buffer)).toBe(root.fingerprint);
    const domainKeys = new Map<string, Buffer>();
    for (const stored of await readStoredKeys(pool)) {
      if (stored.purpose === "domain") {
        const bytes = await provider.unwrap(root.version, stored.wrappedKey, wrappingAad(stored));
        domainKeys.set(stored.id, bytes);
        keys.push(bytes);
      } else {
        const parent = domainKeys.get(stored.wrappedBy) as Buffer;
        keys.push(unwrapKey(encryptionKey(parent), stored.wrappedKey, wrappingAad(stored)));
      }
    }
    // The root key, the domain key, and three data keys of four uses each.
    expect(keys).toHaveLength(5);
    const everything = log.join("\n");
    const row = (
      await query<{ all: string }>(
        adminUrl,
        "SELECT string_agg(k::text, ' ') AS all FROM ekklesia_core_key k",
      )
    )[0]?.all;
    for (const key of keys) {
      for (const encoding of ["hex", "base64", "base64url", "latin1"] as const) {
        const text = key.toString(encoding);
        expect(everything.includes(text)).toBe(false);
        expect(everything.toLowerCase().includes(text.toLowerCase())).toBe(false);
        expect(row?.includes(text)).toBe(false);
      }
    }
    for (const secret of secrets) {
      expect(everything.includes(secret)).toBe(false);
    }
  }, 120_000);
});

describe.sequential("a root key that is missing or wrong", () => {
  let site: Installation;
  let envelope: string;
  const place = { domain: notes, field: "justification", recordId: "42" };
  const file = () => path.join(site.directory, "root-1.key");

  beforeAll(async () => {
    site = await installation();
    envelope = await site.service().seal({ ...place, value: "kept" });
  }, 120_000);

  it("makes encrypted data unavailable, says which, and never makes another key", async () => {
    const before = await keyRows(site.database.runtimeUrl);
    const kept = `${file()}.kept`;
    await rename(file(), kept);

    const cases: [string, Installation["service"] extends (o?: infer O) => unknown ? O : never][] =
      [
        ["root-missing", {}],
        ["not-configured", { directory: null }],
        ["provider-unavailable", { directory: path.join(site.directory, "gone") }],
      ];
    const tryAll = async (reason: string, options: (typeof cases)[number][1]) => {
      const records: unknown[] = [];
      const service = site.service({ ...options, records });
      expect(await service.status()).toEqual({ reason, state: "unavailable" });
      const expected = `ENCRYPTION_UNAVAILABLE ${reason}`;
      expect(await refusal(service.open({ ...place, envelope }))).toBe(expected);
      expect(await refusal(service.seal({ ...place, value: "new" }))).toBe(expected);
      // A domain that has no key yet gets none either.
      expect(await refusal(service.seal({ ...place, domain: contact, value: "new" }))).toBe(
        expected,
      );
      expect(records).toEqual([
        {
          action: "encryption.key.unavailable",
          actor: { kind: "system" },
          outcome: "failed",
          reasonCode: reason,
        },
      ]);
    };
    for (const [reason, options] of cases) await tryAll(reason, options);

    // Another key in its place, whole and well formed.
    await writeFile(file(), formatRootKeyFile(1, randomBytes(32)), { mode: 0o600 });
    await tryAll("root-mismatch", {});
    // The command refuses to make one, with the file there and with it gone.
    const again = () =>
      refusal(
        createRootKey({
          directory: site.directory,
          environment: "development",
          operator,
          pool: site.pool,
        }),
      );
    expect(await again()).toBe("ENCRYPTION_ROOT_KEY_EXISTS");
    await rm(file());
    expect(await again()).toBe("ENCRYPTION_ROOT_KEY_EXISTS");
    expect(await readdir(site.directory)).toEqual(["root-1.key.kept"]);
    expect(await keyRows(site.database.runtimeUrl)).toEqual(before);

    await rename(kept, file());
    expect((await site.service().open({ ...place, envelope })).reveal()).toBe("kept");
  });

  it("works again once the key is back, without a restart", async () => {
    let clock = Date.now();
    const service = site.service({ now: () => clock });
    const kept = `${file()}.kept`;
    await rename(file(), kept);
    expect(await service.status()).toEqual({ reason: "root-missing", state: "unavailable" });
    await rename(kept, file());
    // Remembered for ten seconds, so a broken setup is not tried again on every call.
    expect(await service.status()).toEqual({ reason: "root-missing", state: "unavailable" });
    clock += 10_001;
    expect(await service.status()).toEqual({ state: "available" });
    expect((await service.open({ ...place, envelope })).reveal()).toBe("kept");
  });

  it("finds a changed or damaged stored key, which nothing replaces", async () => {
    const provider = createLocalKeyProvider(site.directory);
    expect(await diagnoseEncryption(site.pool, provider)).toMatchObject({
      damagedDomains: [],
      dataKeys: 1,
      domainKeys: 1,
      root: { state: "held", version: 1 },
    });
    await site.service().seal({ ...place, domain: contact, value: "x" });
    const { adminUrl } = site.database;
    // One domain's wrapped key put in another domain's row.
    await query(
      adminUrl,
      `UPDATE ekklesia_core_key SET wrapped_key =
         (SELECT wrapped_key FROM ekklesia_core_key WHERE purpose = 'domain' AND domain = 'audit.notes')
        WHERE purpose = 'domain' AND domain = 'person.contact'`,
    );
    expect(await diagnoseEncryption(site.pool, provider)).toMatchObject({
      damagedDomains: ["module:people:person.contact"],
      dataKeys: 2,
      domainKeys: 2,
    });
    const before = await keyRows(site.database.runtimeUrl);
    // Found when a process starts, before anyone needs it, and recorded once.
    const records: unknown[] = [];
    const service = site.service({ records });
    expect(await service.checkKeys()).toEqual({
      damagedDomains: ["module:people:person.contact"],
      state: "available",
    });
    expect(await service.status()).toEqual({ state: "available" });
    expect(await refusal(service.seal({ ...place, domain: contact, value: "y" }))).toBe(
      "ENCRYPTION_UNAVAILABLE key-corrupt",
    );
    expect(records).toEqual([
      {
        action: "encryption.key.unavailable",
        actor: { kind: "system" },
        outcome: "failed",
        reasonCode: "key-corrupt",
      },
    ]);
    expect((await keyRows(site.database.runtimeUrl)).map(({ id }) => id)).toEqual(
      before.map(({ id }) => id),
    );
    // The other domain is not touched by it.
    expect((await service.open({ ...place, envelope })).reveal()).toBe("kept");
  });
});

describe.sequential("unwrapped keys in memory (ADR 0081 §4)", () => {
  let site: Installation;
  let connections: number;

  beforeAll(async () => {
    site = await installation();
  }, 120_000);
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A process's keys, by a clock the test moves. Its work in the database is real. */
  const keyringWith = (limits: Partial<KeyringLimits> = {}) => {
    connections = 0;
    vi.useFakeTimers({ toFake: ["Date", "clearTimeout", "setTimeout"] });
    return createKeyring({
      connect: connectTo(site.database.runtimeUrl, () => (connections += 1)),
      environment: "development",
      limits,
      provider: createLocalKeyProvider(site.directory),
    });
  };
  const reservedIn = async (domain: string) =>
    Number(
      (await keyRows(site.database.runtimeUrl)).find(
        (row) => row.purpose === "data" && row.domain === domain,
      )?.uses_reserved,
    );

  it("leave on time from a domain nobody uses again, with the uses reserved under them", async () => {
    const keyring = keyringWith();
    await keyring.encryptingKey(notes);
    expect(keyring.held()).toEqual({ keys: 2, reservations: 1 });
    vi.advanceTimersByTime(KEYRING_LIMITS.keyLifetimeMs - 1_000);
    expect(keyring.held()).toEqual({ keys: 2, reservations: 1 });
    vi.advanceTimersByTime(1_000);
    expect(keyring.held()).toEqual({ keys: 0, reservations: 0 });
    // The 127 uses left are spent, not given back or used later.
    const before = await reservedIn("audit.notes");
    await keyring.encryptingKey(notes);
    expect(await reservedIn("audit.notes")).toBe(before + KEYRING_LIMITS.block);
  });

  it("are bounded when a process writes to many domains", async () => {
    const keyring = keyringWith({ cachedDataKeys: 3 });
    const domains = Array.from({ length: 12 }, (_, index) =>
      coreEncryptionDomain(`many.d${index}`, "personal"),
    );
    for (const domain of domains) {
      await keyring.encryptingKey(domain);
      const { keys, reservations } = keyring.held();
      expect(keys).toBeLessThanOrEqual(6);
      expect(reservations).toBeLessThanOrEqual(3);
    }
    // The first one's key left, and what was left of its block with it.
    expect(await reservedIn("many.d0")).toBe(KEYRING_LIMITS.block);
    await keyring.encryptingKey(domains[0] as (typeof domains)[0]);
    expect(await reservedIn("many.d0")).toBe(2 * KEYRING_LIMITS.block);
    // All at once, more domains than fit still each get a key.
    const all = await Promise.all(domains.map((domain) => keyring.encryptingKey(domain)));
    expect(new Set(all.map(({ id }) => id)).size).toBe(domains.length);
    expect(keyring.held().reservations).toBeLessThanOrEqual(3);
  });

  it("encrypt no longer than they may be kept, whatever uses are left", async () => {
    const first = keyringWith();
    const { id } = await first.encryptingKey(notes);
    const keyring = keyringWith();
    await keyring.decryptingKey(notes, id);
    vi.advanceTimersByTime(KEYRING_LIMITS.keyLifetimeMs - 1_000);
    // A block reserved just before the key's own time is up does not make it last longer.
    await keyring.encryptingKey(notes);
    const used = connections;
    await keyring.encryptingKey(notes);
    expect(connections).toBe(used);
    vi.advanceTimersByTime(2_000);
    const file = path.join(site.directory, "root-1.key");
    await rename(file, `${file}.kept`);
    expect(await refusal(keyring.encryptingKey(notes))).toBe("ENCRYPTION_UNAVAILABLE root-missing");
    expect(keyring.held()).toEqual({ keys: 0, reservations: 0 });
    await rename(`${file}.kept`, file);
  });

  it("are not kept by the check of every domain at startup", async () => {
    const keyring = keyringWith();
    expect(await keyring.damagedDomains()).toEqual([]);
    expect(keyring.held()).toEqual({ keys: 0, reservations: 0 });
  });
});

describe.sequential("a data key's limit (ADR 0081 §2)", () => {
  const rotation = coreEncryptionDomain("rotation", "sensitive");
  const limits = { block: 4, maxUses: 12 };
  let site: Installation;

  const child = (prefix: string, count: number, hold = false) => {
    const spawned = spawn(
      process.execPath,
      [
        path.join(here, "support", "encryption-child.mjs"),
        site.database.runtimeUrl,
        site.directory,
        prefix,
        String(count),
        JSON.stringify(limits),
        ...(hold ? ["hold"] : []),
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const line = new Promise<[string, string][]>((resolve, reject) => {
      let output = "";
      let errors = "";
      spawned.stderr.on("data", (chunk) => (errors += chunk));
      spawned.stdout.on("data", (chunk) => {
        output += chunk;
        if (!output.includes("\n")) return;
        if (output.startsWith("[")) resolve(JSON.parse(output.split("\n")[0] as string));
        else reject(new Error(`The sealing process failed: ${output}${errors}`));
      });
      spawned.on("exit", () => reject(new Error(`The sealing process ended: ${errors}`)));
    });
    return { line, process: spawned };
  };

  beforeAll(async () => {
    site = await installation();
  }, 120_000);

  it("holds with several processes encrypting at once, each key rotated in time", async () => {
    const sealed = (
      await Promise.all(Array.from({ length: 5 }, (_, index) => child(`process-${index}`, 30).line))
    ).flat();
    expect(sealed).toHaveLength(150);

    const used = new Map<string, number>();
    for (const [, envelope] of sealed) {
      used.set(keyRef(envelope), (used.get(keyRef(envelope)) ?? 0) + 1);
    }
    const rows = (await keyRows(site.database.runtimeUrl)).filter((row) => row.purpose === "data");
    // Every key was used at most as often as it was counted, and counted at most to its limit.
    expect(Math.max(...used.values())).toBeLessThanOrEqual(limits.maxUses);
    for (const row of rows) {
      expect(Number(row.uses_reserved)).toBeLessThanOrEqual(limits.maxUses);
      expect(used.get(row.id) ?? 0).toBeLessThanOrEqual(Number(row.uses_reserved));
    }
    expect(rows.length).toBeGreaterThanOrEqual(150 / limits.maxUses);
    expect(rows.map((row) => row.version)).toEqual(rows.map((_, index) => index + 1));
    expect(rows.filter((row) => row.state === "active").map((row) => row.version)).toEqual([
      rows.length,
    ]);
    // No nonce twice, under any key.
    expect(new Set(sealed.map(([, envelope]) => envelope.split(".")[2])).size).toBe(150);
    // A retired key still opens what it sealed.
    const reader = site.service({ limits });
    for (const [recordId, envelope] of sealed) {
      expect(
        (await reader.open({ domain: rotation, envelope, field: "note", recordId })).reveal(),
      ).toBe(`value ${recordId}`);
    }
    expect(
      (await auditRecords(site.database.runtimeUrl)).filter(
        (record) => record.action === "encryption.key.rotate",
      ),
    ).toHaveLength(rows.length - 1);
  }, 120_000);

  it("counts a killed process's reserved uses as spent", async () => {
    const domain = rotation;
    await query(
      site.database.adminUrl,
      "UPDATE ekklesia_core_key SET state = 'retired', retired_at = now() WHERE purpose = 'data' AND state = 'active'",
    );
    const held = child("killed", 1, true);
    const [[, envelope]] = (await held.line) as [[string, string]];
    const reserved = async () =>
      (await keyRows(site.database.runtimeUrl)).find((row) => row.id === keyRef(envelope));
    expect(await reserved()).toMatchObject({ state: "active", uses_reserved: "4" });
    const ended = new Promise((resolve) => held.process.once("exit", resolve));
    held.process.kill("SIGKILL");
    await ended;

    // It used one of its four. The other three are never handed out again.
    const next = site.service({ limits });
    for (let index = 0; index < 8; index += 1) {
      const sealed = await next.seal({ domain, field: "note", recordId: `${index}`, value: "x" });
      expect(keyRef(sealed)).toBe(keyRef(envelope));
    }
    expect(await reserved()).toMatchObject({ state: "active", uses_reserved: "12" });
    const after = await next.seal({ domain, field: "note", recordId: "9", value: "x" });
    expect(keyRef(after)).not.toBe(keyRef(envelope));
    expect(await reserved()).toMatchObject({ state: "retired", uses_reserved: "12" });
  }, 60_000);

  it("replaces a data key after a year, and still opens what the old one sealed", async () => {
    const service = site.service();
    const place = { domain: contact, field: "phone", recordId: "p1" };
    const old = await service.seal({ ...place, value: "555 0100" });
    await query(
      site.database.adminUrl,
      "UPDATE ekklesia_core_key SET created_at = now() - interval '366 days' WHERE id = $1",
      [keyRef(old)],
    );
    const fresh = site.service();
    const renewed = await fresh.seal({ ...place, value: "555 0100" });
    expect(keyRef(renewed)).not.toBe(keyRef(old));
    expect((await fresh.open({ ...place, envelope: old })).reveal()).toBe("555 0100");
  });
});

describe.sequential("creating the root key", () => {
  let site: Installation;
  const create = (environment: EncryptionEnvironment = "development") =>
    createRootKey({ directory: site.directory, environment, operator, pool: site.pool });

  beforeAll(async () => {
    site = await installation({ root: false });
  }, 120_000);

  it("is refused outside development, and nothing is written, until all three are recorded", async () => {
    const seal = () =>
      site
        .service({ environment: "production" })
        .seal({ domain: notes, field: "note", recordId: "1", value: "x" });
    expect(await refusal(seal())).toBe("ENCRYPTION_UNAVAILABLE not-activated");
    let caught: unknown;
    await create("production").catch((error: unknown) => (caught = error));
    expect(caught).toMatchObject({
      code: "ENCRYPTION_ROOT_KEY_NOT_ALLOWED",
      missing: ["recovery-kit-copies", "key-set-backup", "signing-key"],
    });
    expect(await readdir(site.directory)).toEqual([]);

    const { adminUrl } = site.database;
    await query(
      adminUrl,
      "INSERT INTO ekklesia_core_encryption_setup (recovery_kit_copies, key_set_backup_recorded_at) VALUES (2, now())",
    );
    await create("production").catch((error: unknown) => (caught = error));
    expect(caught).toMatchObject({ missing: ["signing-key"] });
    expect(await keyRows(site.database.runtimeUrl)).toEqual([]);
    expect(await readdir(site.directory)).toEqual([]);

    // A development service on the same database has no root key either, and makes none.
    expect(await site.service().status()).toEqual({ reason: "no-root-key", state: "unavailable" });
    await query(adminUrl, "DELETE FROM ekklesia_core_encryption_setup");
  });

  it("keeps the file of an interrupted run, and records that same key", async () => {
    const key = randomBytes(32);
    await writeFile(path.join(site.directory, "root-2.key"), formatRootKeyFile(2, key), {
      mode: 0o600,
    });
    expect(await refusal(create())).toBe("ENCRYPTION_ROOT_KEY_FOUND_ANOTHER");
    await rm(path.join(site.directory, "root-2.key"));

    await writeFile(path.join(site.directory, "root-1.key"), formatRootKeyFile(1, key), {
      mode: 0o600,
    });
    // Several at once: one records it, and the others are told there is one.
    const outcomes = await Promise.all([create(), create(), create()].map((p) => refusal(p)));
    expect(outcomes.sort()).toEqual([
      "ENCRYPTION_ROOT_KEY_EXISTS",
      "ENCRYPTION_ROOT_KEY_EXISTS",
      "accepted",
    ]);
    const fingerprint = rootKeyFingerprint(key);
    expect(await readRootKeys(site.pool)).toMatchObject([{ fingerprint, version: 1 }]);
    expect(await auditRecords(site.database.runtimeUrl)).toEqual([
      {
        action: "encryption.root.create",
        actor_kind: "operator",
        metadata: { fingerprint, provider: "local", version: 1 },
      },
    ]);
    expect(await readdir(site.directory)).toEqual(["root-1.key"]);
  });

  it("stays unavailable in production with a root key, until activation is recorded", async () => {
    const service = () => site.service({ environment: "production" });
    expect(await service().status()).toEqual({ reason: "not-activated", state: "unavailable" });
    await query(
      site.database.adminUrl,
      "INSERT INTO ekklesia_core_encryption_setup (recovery_kit_copies, key_set_backup_recorded_at, signing_key_recorded_at, activated_at) VALUES (2, now(), now(), now())",
    );
    expect(await service().status()).toEqual({ state: "available" });
  });

  it("works as the host's command, which prints no key and no path", async () => {
    const other = await installation({ root: false });
    const run = (args: string[], env: Record<string, string> = {}) =>
      new Promise<{ code: number | null; output: string }>((resolve) => {
        const spawned = spawn(
          process.execPath,
          [path.join(here, "..", "dist", "cli", "encryption-root-key.js"), ...args],
          {
            env: {
              DATABASE_URL: other.database.runtimeUrl,
              EKKLESIA_ENCRYPTION_KEY_DIR: other.directory,
              NODE_ENV: "development",
              PATH: process.env.PATH ?? "",
              ...env,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let output = "";
        spawned.stdout.on("data", (chunk) => (output += chunk));
        spawned.stderr.on("data", (chunk) => (output += chunk));
        spawned.on("close", (code) => resolve({ code, output }));
      });

    expect((await run(["create"])).code).toBe(64);
    expect((await run([])).code).toBe(64);
    expect(await run(["show"])).toEqual({
      code: 0,
      output: "No root key in the key directory.\n",
    });
    const production = await run(["create", "--operator", "ops"], { NODE_ENV: "production" });
    expect(production.code).toBe(1);
    expect(await readdir(other.directory)).toEqual([]);

    const created = await run(["--", "create", "--operator", "ops"]);
    expect(created.output).toContain("Root key created.");
    expect(created.code).toBe(0);
    const [root] = await readRootKeys(other.pool);
    expect(created.output).toContain(root?.fingerprint);
    expect(await run(["show"])).toEqual({ code: 0, output: `Version 1: ${root?.fingerprint}\n` });
    const again = await run(["create", "--operator", "ops"]);
    expect(again.code).toBe(1);
    expect(again.output).toContain("ENCRYPTION_ROOT_KEY_EXISTS");

    const file = await readFile(path.join(other.directory, "root-1.key"), "utf8");
    const key = /^key: (.+)$/mu.exec(file)?.[1] as string;
    for (const { output } of [created, again, production]) {
      expect(output).not.toContain(key);
      expect(output).not.toContain(other.directory);
      expect(output).not.toContain(other.database.name);
    }
  }, 120_000);
});
