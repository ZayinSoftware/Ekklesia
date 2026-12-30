import { randomUUID } from "node:crypto";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  coreEncryptionDomain,
  type EncryptionService,
  type EncryptionSubject,
  moduleEncryptionDomain,
  type OpenInput,
  type ReencryptionSource,
  runReencryption,
} from "../src/encryption/index.js";
import type { EncryptionKeyClient } from "../src/encryption/key-connection.js";
import { createLedgerFile, LEDGER_FILE } from "../src/encryption/ledger-file.js";
import { createLocalKeyProvider } from "../src/encryption/local-provider.js";
import { rotateRootKey } from "../src/encryption/root-key.js";
import { formatRootKeyFile, rootKeyFingerprint } from "../src/encryption/root-key-file.js";
import { createServiceKeyring } from "../src/encryption/service.js";
import { readRootKeys, readStoredKeys } from "../src/encryption/store.js";
import {
  auditRecords,
  connectTo,
  type Installation,
  installation,
  keyRef,
  keyRows,
  opened,
  operator,
  query,
  refusal,
  removeEncryptionInstallations,
} from "./support/encryption-installation.js";

/**
 * Keys below a domain, and changing keys at every level, against real PostgreSQL (ADR 0081 §3, §5, and
 * §9; migration 0029; plan task 51). A person's, a record's, and an object's key open only what is
 * theirs; a lookup key encrypts nothing; rotating the root key, a domain key, or the keys that encrypt
 * loses nothing, and what was cut short is finished and never done twice.
 */

const contact = moduleEncryptionDomain("people", "person.contact", "personal");
const notes = coreEncryptionDomain("audit.notes", "sensitive");
const person = (id: string): EncryptionSubject => ({ id, type: "person" });

afterAll(removeEncryptionInstallations, 120_000);

const purposesOf = async (site: Installation) =>
  (
    await query<{ purpose: string; parent: string; state: string }>(
      site.database.adminUrl,
      `SELECT key.purpose, parent.purpose AS parent, key.state
         FROM ekklesia_core_key AS key JOIN ekklesia_core_key AS parent ON parent.id = key.wrapped_by
        ORDER BY key.created_at, key.id`,
    )
  ).map(({ parent, purpose, state }) => `${purpose} under ${parent}: ${state}`);

describe.sequential("keys of one person, one record, and one object (ADR 0081 §3)", () => {
  let site: Installation;

  beforeAll(async () => {
    site = await installation();
  }, 120_000);

  it("gives each its own key, where the value says it belongs, and opens it in another process", async () => {
    const service = site.service();
    const place = { domain: contact, field: "phone" };
    const values = [
      { ...place, recordId: "a", scope: { kind: "subject", subject: person("ada") } },
      { ...place, recordId: "b", scope: { kind: "subject", subject: person("ben") } },
      { ...place, recordId: "c", scope: { kind: "record" } },
      { ...place, recordId: "d", scope: { kind: "record", subject: person("ada") } },
      { ...place, recordId: "e", scope: { kind: "object" } },
      { ...place, recordId: "f" },
    ] as const;
    const sealed: string[] = [];
    for (const value of values)
      sealed.push(await service.seal({ ...value, value: value.recordId }));
    expect(new Set(sealed.map(keyRef)).size).toBe(values.length);
    // Ada's second value, in another field, uses the key she already has.
    const again = await service.seal({ ...values[0], field: "email", value: "x" });
    expect(keyRef(again)).toBe(keyRef(sealed[0] as string));

    expect((await purposesOf(site)).sort()).toEqual(
      [
        "data under domain: active",
        "domain under root: active",
        // The ledger's own key, and the one above it.
        "domain under root: active",
        "lookup under domain: active",
        "object under domain: active",
        "record under domain: active",
        "record under subject: active",
        "subject under domain: active",
        "subject under domain: active",
      ].sort(),
    );
    const other = site.service();
    for (const [index, value] of values.entries()) {
      const envelope = sealed[index] as string;
      expect(await opened(other.open({ ...value, envelope }))).toBe(value.recordId);
      expect(await refusal(other.open({ ...value, envelope, recordId: "z" }))).toBe(
        "INTEGRITY_FAILURE",
      );
      expect(await refusal(other.open({ ...value, domain: notes, envelope }))).toBe(
        "INTEGRITY_FAILURE",
      );
    }
  });

  it("refuses a record given to another person than the one its key is under", async () => {
    const record = (kind: "record", subject?: EncryptionSubject) =>
      site.service().seal({
        domain: contact,
        field: "phone",
        recordId: "d",
        scope: { kind, ...(subject === undefined ? {} : { subject }) },
        value: "x",
      });
    expect(await refusal(record("record", person("ada")))).toBe("accepted");
    expect(await refusal(record("record", person("ben")))).toBe("ENCRYPTION_INPUT_INVALID");
    expect(await refusal(record("record"))).toBe("ENCRYPTION_INPUT_INVALID");
    for (const subject of [person(""), { id: "x", type: "Person" }, { id: "\u0000", type: "x" }]) {
      expect(await refusal(record("record", subject))).toBe("ENCRYPTION_INPUT_INVALID");
    }
  });

  it("does not open a key whose row was given to someone else", async () => {
    const place = { domain: contact, field: "phone", recordId: "moved" };
    const envelope = await site
      .service()
      .seal({ ...place, scope: { kind: "subject", subject: person("cat") }, value: "x" });
    const rename = (to: string) =>
      query(site.database.adminUrl, "UPDATE ekklesia_core_key SET subject_id = $2 WHERE id = $1", [
        keyRef(envelope),
        to,
      ]);
    await rename("dan");
    expect(await refusal(site.service().open({ ...place, envelope }))).toBe(
      "ENCRYPTION_UNAVAILABLE key-corrupt",
    );
    await rename("cat");
    expect(await opened(site.service().open({ ...place, envelope }))).toBe("x");
  });
});

describe.sequential("finding a value by equality (ADR 0081 §5)", () => {
  let site: Installation;
  const email = { domain: contact, field: "email" };

  beforeAll(async () => {
    site = await installation();
  }, 120_000);

  it("makes one key for each field, once, and the same token in every process", async () => {
    const tokens = await Promise.all(
      ["ada@example.org", " Ada@Example.ORG", "ada@example.org", "ada@example.org"].map((value) =>
        site.service().lookupToken({ ...email, value }),
      ),
    );
    expect(new Set(tokens).size).toBe(1);
    const service = site.service();
    const token = tokens[0] as string;
    expect(token).toMatch(/^ekt1\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/u);
    expect(await service.lookupToken({ ...email, value: "ben@example.org" })).not.toBe(token);
    expect(
      await service.lookupToken({ ...email, field: "phone", value: "ada@example.org" }),
    ).not.toBe(token);
    const lookup = await query<{ algorithm: string; field_id: string; uses_reserved: string }>(
      site.database.adminUrl,
      "SELECT algorithm, field_id, uses_reserved FROM ekklesia_core_key WHERE purpose = 'lookup' AND domain = 'person.contact' ORDER BY field_id",
    );
    expect(lookup).toEqual([
      { algorithm: "hmac-sha-256", field_id: "email", uses_reserved: "0" },
      { algorithm: "hmac-sha-256", field_id: "phone", uses_reserved: "0" },
    ]);
  });

  it("never encrypts or decrypts with a lookup key", async () => {
    const service = site.service();
    const token = await service.lookupToken({ ...email, value: "ada@example.org" });
    const envelope = await service.seal({ ...email, recordId: "1", value: "x" });
    expect(keyRef(envelope)).not.toBe(keyRef(token));
    // An envelope that names the lookup key, in this process and in one that never used it.
    const forged = envelope.replace(keyRef(envelope), keyRef(token));
    for (const reader of [service, site.service()]) {
      expect(await refusal(reader.open({ ...email, envelope: forged, recordId: "1" }))).toBe(
        "INTEGRITY_FAILURE",
      );
    }
    // And the database admits no use of one.
    expect(
      await query(
        site.database.adminUrl,
        "UPDATE ekklesia_core_key SET uses_reserved = 1 WHERE purpose = 'lookup'",
      ).then(
        () => "ok",
        (error: { code?: string }) => error.code,
      ),
    ).toBe("23514");
  });

  it("keeps its token when the domain key is rotated, or its other keys are replaced", async () => {
    const token = await site.service().lookupToken({ ...email, value: "ada@example.org" });
    await site.keyring().rotateDomain(contact, { operator, replaceKeys: true });
    expect(await site.service().lookupToken({ ...email, value: "ada@example.org" })).toBe(token);
  });
});

/** Values of every kind, sealed, and a check that a new process still opens each. */
async function sealEveryKind(
  service: EncryptionService,
  count = 3,
): Promise<readonly (OpenInput & { readonly value: string })[]> {
  const values: (OpenInput & { readonly value: string })[] = [];
  for (let index = 0; index < count; index += 1) {
    for (const [domain, scope] of [
      [contact, { kind: "subject", subject: person(`p${index}`) }],
      [contact, { kind: "record", subject: person(`p${index}`) }],
      [contact, { kind: "record" }],
      [contact, undefined],
      [notes, undefined],
    ] as const) {
      const place = {
        domain,
        field: "text",
        recordId: randomUUID(),
        ...(scope === undefined ? {} : { scope }),
      };
      const value = `value ${values.length}`;
      values.push({ ...place, envelope: await service.seal({ ...place, value }), value });
    }
  }
  return values;
}

async function expectAllOpen(
  service: EncryptionService,
  values: Awaited<ReturnType<typeof sealEveryKind>>,
): Promise<void> {
  for (const { value, ...place } of values) {
    expect(await opened(service.open(place))).toBe(value);
  }
}

describe.sequential("rotating the root key (ADR 0081 §9)", () => {
  let site: Installation;
  let values: Awaited<ReturnType<typeof sealEveryKind>>;
  let running: EncryptionService;
  const rotate = () =>
    rotateRootKey({
      directory: site.directory,
      environment: "development",
      operator,
      pool: site.pool,
    });

  beforeAll(async () => {
    site = await installation();
    running = site.service();
    values = await sealEveryKind(running);
  }, 120_000);

  it("wraps every domain key again, and leaves every other key and value as it was", async () => {
    const others = () =>
      query(
        site.database.adminUrl,
        "SELECT id, version, wrapped_by, wrapped_key FROM ekklesia_core_key WHERE purpose NOT IN ('root', 'domain') ORDER BY id",
      );
    const before = await others();
    const rotated = await rotate();
    expect(rotated).toMatchObject({
      domainKeys: 3,
      fileCreated: true,
      previousVersion: 1,
      version: 2,
    });
    expect(await others()).toEqual(before);
    expect((await readdir(site.directory)).sort()).toEqual([
      LEDGER_FILE,
      "root-1.key",
      "root-2.key",
    ]);
    expect((await purposesOf(site)).filter((line) => line.startsWith("domain"))).toEqual([
      "domain under root: active",
      "domain under root: active",
      "domain under root: active",
    ]);
    expect(await readRootKeys(site.pool)).toMatchObject([
      { version: 1 },
      { fingerprint: rotated.fingerprint, version: 2 },
    ]);
    await expectAllOpen(site.service(), values);
    expect((await auditRecords(site.database.runtimeUrl)).at(-1)).toMatchObject({
      action: "encryption.root.rotate",
      actor_kind: "operator",
      metadata: {
        domainKeys: 3,
        fingerprint: rotated.fingerprint,
        previousVersion: 1,
        version: 2,
      },
    });
  });

  it("is noticed by a process that was already running, for what it has and what it makes", async () => {
    await expectAllOpen(running, values);
    // A domain this process never used needs a key of its own, under the new root key.
    const domain = coreEncryptionDomain("later", "personal");
    const place = { domain, field: "text", recordId: "1" };
    const envelope = await running.seal({ ...place, value: "x" });
    expect(await opened(site.service().open({ ...place, envelope }))).toBe("x");
    // The old root key's file is no longer needed for anything stored now.
    const old = path.join(site.directory, "root-1.key");
    const content = await readFile(old, "utf8");
    await rm(old);
    await expectAllOpen(site.service(), values);
    await writeFile(old, content, { mode: 0o600 });
  });

  it("changes nothing, and makes no file, while the present root key or a domain key does not open", async () => {
    const damage = (sql: string) => query(site.database.adminUrl, sql);
    const [before] = await query<{ wrapped_key: string }>(
      site.database.adminUrl,
      "SELECT wrapped_key FROM ekklesia_core_key WHERE purpose = 'domain' AND domain = 'audit.notes'",
    );
    await damage(
      "UPDATE ekklesia_core_key SET wrapped_key = (SELECT wrapped_key FROM ekklesia_core_key WHERE purpose = 'domain' AND domain = 'later') WHERE purpose = 'domain' AND domain = 'audit.notes'",
    );
    const files = await readdir(site.directory);
    const rows = await keyRows(site.database.runtimeUrl);
    expect(await refusal(rotate())).toBe("ENCRYPTION_ROOT_KEY_UNUSABLE");
    await damage(
      `UPDATE ekklesia_core_key SET wrapped_key = '${before?.wrapped_key}' WHERE purpose = 'domain' AND domain = 'audit.notes'`,
    );
    const current = path.join(site.directory, "root-2.key");
    const content = await readFile(current, "utf8");
    await rm(current);
    expect(await refusal(rotate())).toBe("ENCRYPTION_ROOT_KEY_MISSING");
    await writeFile(current, formatRootKeyFile(2, Buffer.alloc(32, 1)), { mode: 0o600 });
    expect(await refusal(rotate())).toBe("ENCRYPTION_ROOT_KEY_UNUSABLE");
    await writeFile(current, content, { mode: 0o600 });
    expect(await readdir(site.directory)).toEqual(files);
    expect(await keyRows(site.database.runtimeUrl)).toEqual(rows);
    await expectAllOpen(site.service(), values);
  });

  it("finishes a rotation that stopped after its file was written, with that same key", async () => {
    const key = Buffer.alloc(32, 9);
    await writeFile(path.join(site.directory, "root-3.key"), formatRootKeyFile(3, key), {
      mode: 0o600,
    });
    // Until then the present key is still the one in use.
    await expectAllOpen(site.service(), values);
    expect(await rotate()).toMatchObject({
      fileCreated: false,
      fingerprint: rootKeyFingerprint(key),
      version: 3,
    });
    await expectAllOpen(site.service(), values);
  });

  it("is refused outside development until the root key's prerequisites are recorded", async () => {
    const { directory, pool } = site;
    expect(
      await refusal(rotateRootKey({ directory, environment: "production", operator, pool })),
    ).toBe("ENCRYPTION_ROOT_KEY_NOT_ALLOWED");
  });
});

describe.sequential("rotating a domain key (ADR 0081 §3 and §9)", () => {
  let site: Installation;
  let values: Awaited<ReturnType<typeof sealEveryKind>>;
  let running: EncryptionService;

  beforeAll(async () => {
    site = await installation();
    running = site.service();
    values = await sealEveryKind(running, 4);
    await running.lookupToken({ domain: contact, field: "email", value: "ada@example.org" });
  }, 120_000);

  /** Which version of the domain key wraps how many of the domain's keys. */
  const wrappedBy = async () =>
    Object.fromEntries(
      (
        await query<{ version: number; n: number }>(
          site.database.adminUrl,
          `SELECT parent.version, count(*)::int AS n FROM ekklesia_core_key AS key
             JOIN ekklesia_core_key AS parent ON parent.id = key.wrapped_by
            WHERE parent.purpose = 'domain' AND parent.domain = 'person.contact'
            GROUP BY parent.version ORDER BY parent.version`,
        )
      ).map(({ n, version }) => [version, n]),
    );

  it("wraps the domain's keys again, and changes no value and no other domain", async () => {
    // 4 people, 4 records of nobody's, one shared key, one lookup key. A person's record is under the
    // person's key, which stays.
    expect(await wrappedBy()).toEqual({ 1: 10 });
    const others = () =>
      query(
        site.database.adminUrl,
        "SELECT id, state, wrapped_key FROM ekklesia_core_key WHERE domain = 'audit.notes' OR wrapped_by IN (SELECT id FROM ekklesia_core_key WHERE purpose = 'subject') ORDER BY id",
      );
    const before = await others();
    expect(
      await site
        .keyring({ limits: { rewrapBatch: 3 } })
        .rotateDomain(contact, { operator, replaceKeys: false }),
    ).toEqual({ rewrapped: 10, version: 2 });
    expect(await wrappedBy()).toEqual({ 2: 10 });
    expect(await others()).toEqual(before);
    await expectAllOpen(site.service(), values);
    await expectAllOpen(running, values);
    expect(
      (await auditRecords(site.database.runtimeUrl)).filter(
        ({ action }) => action === "encryption.key.rotate",
      ),
    ).toMatchObject([{ actor_kind: "operator", metadata: { purpose: "domain", version: 2 } }]);
  });

  it("is finished, never repeated, when it was cut short", async () => {
    // The connection ends just before the third batch, as when the process or the server stops.
    let batches = 0;
    const cutShort = createServiceKeyring({
      connect: async () => {
        const client = await connectTo(site.database.runtimeUrl)();
        return {
          end: () => client.end(),
          query: async (text: string, params?: unknown[]) => {
            if (text.includes("LIMIT $4 FOR UPDATE") && ++batches === 4) {
              await client.end();
            }
            return client.query(text, params);
          },
        } satisfies EncryptionKeyClient;
      },
      environment: "development",
      ledger: createLedgerFile(site.directory),
      limits: { rewrapBatch: 3 },
      provider: createLocalKeyProvider(site.directory),
    });
    expect(await refusal(cutShort.rotateDomain(contact, { operator, replaceKeys: false }))).toBe(
      "ENCRYPTION_UNAVAILABLE database",
    );
    // The first batch found nothing left of an earlier rotation; then two of three each were done.
    expect(await wrappedBy()).toEqual({ 2: 4, 3: 6 });
    // Meanwhile everything opens, and new keys go under the new domain key.
    await expectAllOpen(site.service(), values);
    const place = { domain: contact, field: "text", recordId: "new" };
    await site.service().seal({ ...place, scope: { kind: "record" }, value: "x" });
    expect(await wrappedBy()).toEqual({ 2: 4, 3: 7 });

    expect(await site.keyring().rotateDomain(contact, { operator, replaceKeys: false })).toEqual({
      rewrapped: 4,
      version: undefined,
    });
    expect(await wrappedBy()).toEqual({ 3: 11 });
    await expectAllOpen(site.service(), values);
  });

  it("does nothing to a domain without a key", async () => {
    const before = await keyRows(site.database.runtimeUrl);
    expect(
      await site
        .keyring()
        .rotateDomain(coreEncryptionDomain("unused", "personal"), { operator, replaceKeys: true }),
    ).toEqual({ rewrapped: 0, version: undefined });
    expect(await keyRows(site.database.runtimeUrl)).toEqual(before);
  });
});

describe.sequential("replacing a domain's keys and re-encrypting (ADR 0081 §9)", () => {
  let site: Installation;
  const total = 47;

  /** Stands for a module's own table, which only its owner knows how to read and change. */
  const source = (
    onReplace: (recordId: string) => Promise<void> | void = () => undefined,
  ): ReencryptionSource => ({
    domain: contact,
    field: "text",
    read: async (db, position, limit) =>
      (
        await db.query(
          "SELECT id, person, body FROM test_note WHERE id > $1 ORDER BY id LIMIT $2",
          [position ?? "", limit],
        )
      ).rows.map((row) => ({
        envelope: row.body as string,
        position: row.id as string,
        recordId: row.id as string,
        ...(row.person === null
          ? {}
          : { scope: { kind: "subject" as const, subject: person(row.person as string) } }),
      })),
    replace: async (db, value, replacement) => {
      await onReplace(value.recordId);
      const { rowCount } = await db.query(
        "UPDATE test_note SET body = $3 WHERE id = $1 AND body = $2",
        [value.recordId, value.envelope, replacement],
      );
      return rowCount === 1;
    },
  });

  const stored = async () =>
    new Map(
      (
        await query<{ id: string; person: string | null; body: string }>(
          site.database.adminUrl,
          "SELECT id, person, body FROM test_note ORDER BY id",
        )
      ).map((row) => [row.id, row]),
    );

  const expectWhole = async () => {
    const reader = site.service();
    for (const { body, id } of (await stored()).values()) {
      expect(
        await opened(reader.open({ domain: contact, envelope: body, field: "text", recordId: id })),
      ).toMatch(new RegExp(`^(text|newer) of ${id}$`, "u"));
    }
  };

  const activeKeys = async () =>
    new Set(
      (await readStoredKeys(site.pool))
        .filter((key) => key.state === "active" && key.domain === contact.id)
        .map(({ id }) => id),
    );

  beforeAll(async () => {
    site = await installation();
    await query(
      site.database.adminUrl,
      `CREATE TABLE test_note (id text PRIMARY KEY, person text, body text NOT NULL);
       GRANT SELECT, INSERT, UPDATE ON test_note TO "${site.database.roles.runtime}"`,
    );
    const service = site.service();
    for (let index = 0; index < total; index += 1) {
      const id = `note-${String(index).padStart(3, "0")}`;
      const who = index % 3 === 0 ? `p${index % 6}` : null;
      const body = await service.seal({
        domain: contact,
        field: "text",
        recordId: id,
        value: `text of ${id}`,
        ...(who === null ? {} : { scope: { kind: "subject", subject: person(who) } }),
      });
      await query(site.database.runtimeUrl, "INSERT INTO test_note VALUES ($1, $2, $3)", [
        id,
        who,
        body,
      ]);
    }
  }, 120_000);

  it("stops using every key that encrypts, at once, and still opens what they sealed", async () => {
    const before = await activeKeys();
    await site.keyring().rotateDomain(contact, { operator, replaceKeys: true });
    const after = await activeKeys();
    // The root key is not listed; the one key still active is the new domain key.
    expect([...after].filter((id) => before.has(id))).toEqual([]);
    expect(after.size).toBe(1);
    await expectWhole();
    const envelope = await site
      .service()
      .seal({ domain: contact, field: "text", recordId: "x", value: "x" });
    expect(before.has(keyRef(envelope))).toBe(false);
  });

  it("moves every value to its new key, across two interruptions, and none twice", async () => {
    const before = await stored();
    // It stops between two batches, as when the service is stopped.
    const stopping = new AbortController();
    const first = await runReencryption({
      batchSize: 10,
      pool: site.pool,
      service: site.service(),
      signal: stopping.signal,
      source: source((id) => {
        if (id === "note-015") stopping.abort();
      }),
    });
    expect(first).toEqual({ completed: false, examined: 20, reencrypted: 20 });
    const halfway = await stored();
    // And in the middle of a batch, as when the process is killed.
    await expect(
      runReencryption({
        batchSize: 10,
        pool: site.pool,
        service: site.service(),
        source: source((id) => {
          if (id === "note-035") throw new Error("stopped");
        }),
      }),
    ).rejects.toThrow("stopped");
    const third = await stored();
    for (const [id, { body }] of third) {
      // The two whole batches of before are as they were, the third is done, the fourth undone.
      const index = Number(id.slice(-3));
      expect(body === halfway.get(id)?.body, id).toBe(index < 20 || index >= 30);
      expect(body === before.get(id)?.body, id).toBe(index >= 30);
    }
    await expectWhole();

    // Someone changes a value while the last run goes on: theirs stands.
    const service = site.service();
    const newer = await service.seal({
      domain: contact,
      field: "text",
      recordId: "note-041",
      value: "newer of note-041",
    });
    const done = await runReencryption({
      batchSize: 10,
      pool: site.pool,
      service,
      source: source(async (id) => {
        if (id === "note-041") {
          await query(site.database.runtimeUrl, "UPDATE test_note SET body = $2 WHERE id = $1", [
            id,
            newer,
          ]);
        }
      }),
    });
    expect(done).toEqual({ completed: true, examined: total, reencrypted: total - 1 });
    const after = await stored();
    expect(after.get("note-041")?.body).toBe(newer);
    const active = await activeKeys();
    for (const { body, id } of after.values()) expect(active.has(keyRef(body)), id).toBe(true);
    // Nobody's values share a key with anyone else's, as before.
    const keysOf = (who: string | null) =>
      new Set(
        [...after.values()].filter((row) => row.person === who).map((row) => keyRef(row.body)),
      );
    expect(keysOf("p0").size).toBe(1);
    expect(keysOf("p3").size).toBe(1);
    expect(new Set([...keysOf("p0"), ...keysOf("p3"), ...keysOf(null)]).size).toBe(3);
    await expectWhole();
  });

  it("changes nothing when it is run again, and records each job without a record's name", async () => {
    const before = await stored();
    expect(
      await runReencryption({ pool: site.pool, service: site.service(), source: source() }),
    ).toEqual({ completed: true, examined: total, reencrypted: 0 });
    expect(await stored()).toEqual(before);
    const records = (await auditRecords(site.database.runtimeUrl)).filter(({ action }) =>
      action.startsWith("encryption.reencrypt"),
    );
    expect(records.map(({ action, metadata }) => [action, metadata.reencrypted])).toEqual([
      ["encryption.reencrypt.start", undefined],
      ["encryption.reencrypt.complete", total - 1],
      ["encryption.reencrypt.start", undefined],
      ["encryption.reencrypt.complete", 0],
    ]);
    expect(JSON.stringify(records)).not.toContain("note-");
  });
});
