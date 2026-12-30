import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Client, PoolClient } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { EncryptionEnvironment } from "../src/encryption/activation.js";
import { encryptionKey } from "../src/encryption/cipher.js";
import { diagnoseEncryption } from "../src/encryption/diagnosis.js";
import {
  coreEncryptionDomain,
  type EncryptionDomain,
  createEncryptionService,
  createLocalKeyProvider,
  moduleEncryptionDomain,
} from "../src/encryption/index.js";
import { unwrapKey, wrappingAad } from "../src/encryption/key-wrapping.js";
import { KEYRING_LIMITS, type KeyringLimits } from "../src/encryption/keyring.js";
import { createLedgerFile, LEDGER_FILE } from "../src/encryption/ledger-file.js";
import { createRootKey } from "../src/encryption/root-key.js";
import { formatRootKeyFile, rootKeyFingerprint } from "../src/encryption/root-key-file.js";
import { createServiceKeyring } from "../src/encryption/service.js";
import { type KeyTarget, readRootKeys, readStoredKeys } from "../src/encryption/store.js";
import {
  attempt,
  auditRecords,
  connectTo,
  type Installation,
  installation,
  keyRef,
  keyRows,
  opened,
  operator,
  poolFor,
  query,
  refusal,
  removeEncryptionInstallations,
  type ServiceChoices,
} from "./support/encryption-installation.js";

/**
 * Platform encryption's keys against real PostgreSQL (ADR 0081, migrations 0028 and 0029; plan task 50): what
 * only a database, and several processes, can prove. A value sealed by one process opens in another
 * and nowhere but its own place; processes writing at once never put more uses under a data key than
 * its limit, and a killed process's reserved uses stay spent; a missing or wrong root key makes
 * encrypted data unavailable and is never replaced; a root key is refused outside development until
 * its prerequisites are recorded; and no statement PostgreSQL ran carries a key or a value.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const notes = coreEncryptionDomain("audit.notes", "sensitive");
const contact = moduleEncryptionDomain("people", "person.contact", "personal");

afterAll(removeEncryptionInstallations, 120_000);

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
    expect(await opened(other.open({ ...place, envelope }))).toBe(value);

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
      ["domain", "encryption.destructions", 1, "active"],
      ["domain", "person.contact", 1, "active"],
      // The ledger's own key, made with the root key (ADR 0168 §1).
      ["lookup", "encryption.destructions", 1, "active"],
      ["root", null, 1, "active"],
    ]);
    const records = await auditRecords(site.database.runtimeUrl);
    expect(records.map(({ action, actor_kind }) => [action, actor_kind])).toEqual([
      ["encryption.root.create", "operator"],
      ...Array.from({ length: 6 }, () => ["encryption.key.create", "system"]),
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
      ledger: createLedgerFile(site.directory),
      limits: { block: 2, maxUses: 4 },
      provider,
    });
    const secrets: string[] = [];
    const envelopes: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      const value = `plaintext-${randomBytes(12).toString("hex")}`;
      const place = { domain: notes, field: "justification", recordId: `record-${index}` };
      const envelope = await service.seal({ ...place, value });
      expect(await opened(service.open({ ...place, envelope }))).toBe(value);
      secrets.push(value);
      envelopes.push(envelope);
    }
    // What belongs to one person, the tokens it is found by, and a rotation of all their keys.
    const rosa = { kind: "subject", subject: { id: "rosa", type: "person" } } as const;
    for (const scope of [rosa, { ...rosa, kind: "record" }] as const) {
      const value = `plaintext-${randomBytes(12).toString("hex")}`;
      const place = { domain: notes, field: "summary", recordId: scope.kind };
      const envelope = await service.seal({ ...place, scope, value });
      expect(await opened(service.open({ ...place, envelope }))).toBe(value);
      await service.lookupToken({ domain: notes, field: "summary", value });
      secrets.push(value);
    }
    await createServiceKeyring({
      connect: connectTo(runtimeUrl, listen),
      environment: "development",
      ledger: createLedgerFile(site.directory),
      provider,
    }).rotateDomain(notes, { operator, replaceKeys: true });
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
    const byId = new Map<string, Buffer>();
    // Each comes after the key that wraps it.
    for (const stored of await readStoredKeys(pool)) {
      const bytes =
        stored.purpose === "domain"
          ? await provider.unwrap(root.version, stored.wrappedKey, wrappingAad(stored))
          : unwrapKey(
              encryptionKey(byId.get(stored.wrappedBy) as Buffer),
              stored.wrappedKey,
              wrappingAad(stored),
            );
      byId.set(stored.id, bytes);
      keys.push(bytes);
    }
    // The root key, two versions of the domain key, three data keys of four uses each, and Rosa's own
    // key, her record's, and the field's lookup key. The ledger of destroyed keys has two of its own.
    expect(keys).toHaveLength(11);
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

    const cases: [string, ServiceChoices][] = [
      ["root-missing", {}],
      ["not-configured", { directory: null }],
      ["provider-unavailable", { directory: path.join(site.directory, "gone") }],
    ];
    const tryAll = async (reason: string, options: ServiceChoices) => {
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
    expect((await readdir(site.directory)).sort()).toEqual([LEDGER_FILE, "root-1.key.kept"]);
    expect(await keyRows(site.database.runtimeUrl)).toEqual(before);

    await rename(kept, file());
    expect(await opened(site.service().open({ ...place, envelope }))).toBe("kept");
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
    expect(await opened(service.open({ ...place, envelope }))).toBe("kept");
  });

  it("finds a changed or damaged stored key, which nothing replaces", async () => {
    const diagnose = () =>
      diagnoseEncryption(
        site.pool,
        createLocalKeyProvider(site.directory),
        createLedgerFile(site.directory),
      );
    expect(await diagnose()).toMatchObject({
      damagedDomains: [],
      dataKeys: 2,
      domainKeys: 2,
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
    expect(await diagnose()).toMatchObject({
      damagedDomains: ["module:people:person.contact"],
      dataKeys: 3,
      domainKeys: 3,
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
    expect(await opened(service.open({ ...place, envelope }))).toBe("kept");
  });
});

describe.sequential("unwrapped keys in memory (ADR 0081 §4)", () => {
  let site: Installation;
  let connections: number;
  const shared = { purpose: "data" } as const;
  /** The ledger's own key and the one above it: every process opens them first (ADR 0168 §1). */
  const forLedger = 2;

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
    const keyring = createServiceKeyring({
      connect: connectTo(site.database.runtimeUrl, () => (connections += 1)),
      environment: "development",
      ledger: createLedgerFile(site.directory),
      limits,
      provider: createLocalKeyProvider(site.directory),
    });
    /** Encrypts one value for `target` and says which key that was. */
    const use = (domain: EncryptionDomain, target: KeyTarget) =>
      keyring.encrypt(domain, target, ({ id }) => id);
    return { ...keyring, use };
  };
  const reservedIn = async (domain: string) =>
    Number(
      (await keyRows(site.database.runtimeUrl)).find(
        (row) => row.purpose === "data" && row.domain === domain,
      )?.uses_reserved,
    );

  it("leave on time from a domain nobody uses again, with the uses reserved under them", async () => {
    const keyring = keyringWith();
    await keyring.use(notes, shared);
    expect(keyring.held()).toEqual({ keys: forLedger + 2, reservations: 1 });
    vi.advanceTimersByTime(KEYRING_LIMITS.keyLifetimeMs - 1_000);
    expect(keyring.held()).toEqual({ keys: forLedger + 2, reservations: 1 });
    vi.advanceTimersByTime(1_000);
    expect(keyring.held()).toEqual({ keys: 0, reservations: 0 });
    // The 127 uses left are spent, not given back or used later.
    const before = await reservedIn("audit.notes");
    await keyring.use(notes, shared);
    expect(await reservedIn("audit.notes")).toBe(before + KEYRING_LIMITS.block);
  });

  it("are bounded when a process writes to many domains", async () => {
    const keyring = keyringWith({ cachedDataKeys: 3 });
    const domains = Array.from({ length: 12 }, (_, index) =>
      coreEncryptionDomain(`many.d${index}`, "personal"),
    );
    for (const domain of domains) {
      await keyring.use(domain, shared);
      const { keys, reservations } = keyring.held();
      expect(keys).toBeLessThanOrEqual(forLedger + 6);
      expect(reservations).toBeLessThanOrEqual(3);
    }
    // The first one's key left, and what was left of its block with it.
    expect(await reservedIn("many.d0")).toBe(KEYRING_LIMITS.block);
    await keyring.use(domains[0] as (typeof domains)[0], shared);
    expect(await reservedIn("many.d0")).toBe(2 * KEYRING_LIMITS.block);
    // All at once, more domains than fit still each get a key.
    const all = await Promise.all(domains.map((domain) => keyring.use(domain, shared)));
    expect(new Set(all).size).toBe(domains.length);
    expect(keyring.held().reservations).toBeLessThanOrEqual(3);
  });

  it("are bounded when every record has a key of its own, under its subject's", async () => {
    const keyring = keyringWith({ cachedDataKeys: 4 });
    const seal = (index: number) =>
      keyring.use(contact, {
        purpose: "record",
        recordId: `r${index}`,
        subject: { id: `p${index % 3}`, type: "person" },
      });
    for (let index = 0; index < 10; index += 1) await seal(index);
    await keyring.lookupKey(contact, "email");
    // The domain's key, the lookup key, and four of the records' and subjects'.
    expect(keyring.held().keys).toBe(forLedger + 6);
    expect(keyring.held().reservations).toBeLessThanOrEqual(4);
    // Each use asks whether the person or the record was deleted, and reserves nothing more.
    const reserved = async () =>
      (await keyRows(site.database.runtimeUrl))
        .map((row) => `${row.id} ${row.uses_reserved}`)
        .sort();
    const before = await reserved();
    const id = await seal(9);
    expect(await seal(9)).toBe(id);
    expect(await reserved()).toEqual(before);
    vi.advanceTimersByTime(KEYRING_LIMITS.keyLifetimeMs);
    expect(keyring.held()).toEqual({ keys: 0, reservations: 0 });
  });

  it("encrypt no longer than they may be kept, whatever uses are left", async () => {
    const first = keyringWith();
    const id = await first.use(notes, shared);
    const keyring = keyringWith();
    await keyring.decryptingKey(notes, id);
    vi.advanceTimersByTime(KEYRING_LIMITS.keyLifetimeMs - 1_000);
    // A block reserved just before the key's own time is up does not make it last longer.
    await keyring.use(notes, shared);
    const used = connections;
    await keyring.use(notes, shared);
    expect(connections).toBe(used);
    vi.advanceTimersByTime(2_000);
    const file = path.join(site.directory, "root-1.key");
    await rename(file, `${file}.kept`);
    expect(await refusal(keyring.use(notes, shared))).toBe("ENCRYPTION_UNAVAILABLE root-missing");
    expect(keyring.held()).toEqual({ keys: 0, reservations: 0 });
    await rename(`${file}.kept`, file);
  });

  it("are not kept by the check of every domain at startup", async () => {
    const keyring = keyringWith();
    expect(await keyring.damagedDomains()).toEqual([]);
    expect(keyring.held()).toEqual({ keys: forLedger, reservations: 0 });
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
        await opened(reader.open({ domain: rotation, envelope, field: "note", recordId })),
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
    expect(await opened(fresh.open({ ...place, envelope: old }))).toBe("555 0100");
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
    const records = await auditRecords(site.database.runtimeUrl);
    expect(records[0]).toEqual({
      action: "encryption.root.create",
      actor_kind: "operator",
      metadata: { fingerprint, provider: "local", version: 1 },
    });
    // With it the ledger's own key, once, and nothing else.
    expect(records.slice(1).map(({ action, metadata }) => [action, metadata])).toEqual(
      ["domain", "lookup"].map((purpose) => [
        "encryption.key.create",
        expect.objectContaining({ domain: "core:encryption.destructions", purpose }),
      ]),
    );
    expect((await readdir(site.directory)).sort()).toEqual([LEDGER_FILE, "root-1.key"]);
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

  it("works as the host's commands, which print no key and no path", async () => {
    const other = await installation({ root: false });
    const run = (
      args: string[],
      env: Record<string, string> = {},
      command = "encryption-root-key.js",
    ) =>
      new Promise<{ code: number | null; output: string }>((resolve) => {
        const spawned = spawn(
          process.execPath,
          [path.join(here, "..", "dist", "cli", command), ...args],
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

    await other.service().seal({ domain: notes, field: "note", recordId: "1", value: "x" });
    const rotated = await run(["rotate", "--operator", "ops"]);
    expect(rotated.output).toContain("Root key rotated. 2 domain keys are wrapped by the new one.");
    expect(rotated.output).toContain("Keep root-1.key too");
    expect(rotated.code).toBe(0);
    expect(await other.service().status()).toEqual({ state: "available" });

    const domainKey = "encryption-domain-key.js";
    expect((await run(["rotate", "--operator", "ops"], {}, domainKey)).code).toBe(64);
    expect(
      (await run(["rotate", "--domain", "notes", "--operator", "x"], {}, domainKey)).code,
    ).toBe(64);
    const domainRotated = await run(
      ["rotate", "--domain", "core:audit.notes", "--replace-keys", "--operator", "ops"],
      {},
      domainKey,
    );
    expect(domainRotated).toEqual({
      code: 0,
      output: "core:audit.notes (sensitive) has domain key version 2. 1 key was wrapped again.\n",
    });
    const none = await run(["rotate", "--domain", "core:none", "--operator", "ops"], {}, domainKey);
    expect(none).toEqual({
      code: 0,
      output: "That domain has no key yet, so there is nothing to rotate.\n",
    });

    const file = await readFile(path.join(other.directory, "root-1.key"), "utf8");
    const key = /^key: (.+)$/mu.exec(file)?.[1] as string;
    for (const { output } of [created, again, production, rotated, domainRotated]) {
      expect(output).not.toContain(key);
      expect(output).not.toContain(other.directory);
      expect(output).not.toContain(other.database.name);
    }
  }, 120_000);
});
