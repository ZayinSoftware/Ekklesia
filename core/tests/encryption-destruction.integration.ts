import { randomUUID } from "node:crypto";
import { copyFile, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DESTRUCTION_DOMAIN } from "../src/encryption/destruction-seal.js";
import { sealEnvelope } from "../src/encryption/envelope.js";
import {
  type DestructionTarget,
  type EncryptionService,
  type HoldCheck,
  type KeyScope,
  startKeyDestructionWorker,
} from "../src/encryption/index.js";
import { KEYRING_LIMITS } from "../src/encryption/keyring.js";
import {
  formatLedgerHead,
  type LedgerEntry,
  ledgerHead,
  nextKeyEntry,
} from "../src/encryption/ledger-format.js";
import { rotateRootKey } from "../src/encryption/root-key.js";
import {
  agesDeletions,
  contact,
  databaseCopy,
  deletePerson,
  deletion,
  destroyedInAudit,
  destroyingProcess,
  diagnose,
  expectCopiesMatch,
  expectUnavailable,
  type Kept,
  keep,
  killedAt,
  ledgerCommand,
  ledgerEntries,
  ledgerFile,
  listedKeys,
  notes,
  person,
  personal,
  reads,
  runningService,
  sealsOf,
  stateOf,
  stoppable,
  writingProcess,
} from "./support/encryption-destruction.js";
import {
  attempt,
  auditRecords,
  backUpDatabase,
  type Installation,
  installation,
  keyRef,
  opened,
  operator,
  privateDirectory,
  query,
  refusal,
  removeEncryptionInstallations,
} from "./support/encryption-installation.js";

/**
 * Destroying keys against real PostgreSQL, a real key directory, and processes that are killed (ADR
 * 0081 §8 and §9; ADR 0083 §1; migration 0029; plan task 51). A key is destroyed for a deletion that
 * committed, once, and for nothing else; it stays destroyed when a backup from before is restored; and
 * a ledger that forgot a destruction, or disagrees with another copy, makes encrypted data unavailable
 * until an operator decides.
 */

afterAll(removeEncryptionInstallations, 120_000);

describe.sequential("destroying the keys of what was deleted", () => {
  let site: Installation;

  beforeAll(async () => {
    site = await installation();
  }, 120_000);

  it("shreds one person's data and nobody else's, and a note about both stays readable", async () => {
    const ada = await keep(site, "ada", personal("ada"));
    const adasRecord = await keep(site, "ada-1", { kind: "record", subject: person("ada") });
    const adasFile = await keep(site, "ada-2", { kind: "object", subject: person("ada") });
    const ben = await keep(site, "ben", personal("ben"));
    const both = await keep(site, "both", { kind: "record" });
    const shared = await keep(site, "shared");
    const elsewhere = await keep(site, "ada", personal("ada"), notes);
    // Another kind of subject with the same id is not Ada.
    const household = await keep(site, "home", {
      kind: "subject",
      subject: { id: "ada", type: "household" },
    });

    const running = site.service();
    expect(await opened(running.open(ada))).toBe("text of ada");
    await deletePerson(site, "ada");
    const pass = await running.completeDestructions();
    expect(new Set(pass.destroyed)).toEqual(
      new Set([ada, adasRecord, adasFile].map((value) => keyRef(value.envelope))),
    );
    for (const service of [running, site.service()]) {
      for (const gone of [ada, adasRecord, adasFile]) {
        expect(await opened(service.open(gone))).toBe("shredded");
      }
      for (const kept of [ben, both, shared, elsewhere, household]) {
        expect(await opened(service.open(kept))).toBe(`text of ${kept.recordId}`);
      }
      // A shredded value is still only where it was sealed.
      expect(await refusal(service.open({ ...ada, domain: notes }))).toBe("INTEGRITY_FAILURE");
    }

    await expectCopiesMatch(site);
    const entries = await ledgerEntries(site);
    const audited = await destroyedInAudit(site);
    expect(audited.map((metadata) => [metadata.keyId, metadata.sequence])).toEqual(
      entries.map((entry) => [entry.kind === "key" ? entry.keyId : "", entry.seq]),
    );
    expect(audited[0]).toEqual({
      chainHead: entries[0]?.hash,
      dataClass: "personal",
      destroyedAt: entries[0]?.at,
      domain: "module:people:person.contact",
      holdCheck: "no-hold",
      keyId: keyRef(ada.envelope),
      previousHead: "0".repeat(64),
      purpose: "subject",
      seal: entries[0]?.seal,
      sequence: 1,
    });
  });

  it("leaves a tombstone, and no trace of whose the key was anywhere it wrote", async () => {
    const id = `person-${randomUUID()}`;
    const recordId = `record-${randomUUID()}`;
    const one = await keep(site, recordId, { kind: "record", subject: person(id) });
    await deletePerson(site, id);
    await site.service().completeDestructions();
    const [row] = await query<Record<string, unknown>>(
      site.database.adminUrl,
      "SELECT * FROM ekklesia_core_key WHERE id = $1",
      [keyRef(one.envelope)],
    );
    expect(row).toMatchObject({
      check_value: null,
      domain: "person.contact",
      owner: "module:people",
      purpose: "record",
      record_id: null,
      state: "destroyed",
      subject_id: null,
      subject_type: null,
      wrapped_key: null,
    });
    expect(row?.destroyed_at).toBeInstanceOf(Date);
    const everything = JSON.stringify([
      await query(
        site.database.adminUrl,
        `SELECT (SELECT json_agg(k) FROM ekklesia_core_key k) AS keys,
                (SELECT json_agg(d) FROM ekklesia_core_key_destruction d) AS destructions,
                (SELECT json_agg(e) FROM ekklesia_core_destroyed_key e) AS ledger,
                (SELECT json_agg(a) FROM ekklesia_core_security_audit a) AS audit`,
      ),
      await readFile(ledgerFile(site), "utf8"),
    ]);
    expect(everything).toContain(keyRef(one.envelope));
    expect(everything).not.toContain(id);
    expect(everything).not.toContain(recordId);
    // The database itself refuses a tombstone that says whose it was, or keeps the key.
    for (const change of [
      "subject_type = 'person', subject_id = 'x'",
      "wrapped_key = 'ekw1.x.y'",
    ]) {
      expect(
        await attempt(
          site.database.adminUrl,
          `UPDATE ekklesia_core_key SET ${change} WHERE state = 'destroyed'`,
        ),
      ).toBe("23514");
    }
  });

  it("leaves none of it in PostgreSQL's own statistics, which a copy of its files would hold", async () => {
    // ANALYZE runs while the keys are there, and while a deletion waits.
    const waiting = await runningService(site);
    const ids = Array.from({ length: 3 }, () => `person-${randomUUID()}`);
    for (const id of ids) {
      await keep(site, `record-${randomUUID()}`, { kind: "record", subject: person(id) });
      await deletePerson(site, id, waiting);
    }
    const kept = () =>
      query<{ column: string }>(
        site.database.adminUrl,
        `SELECT tablename || '.' || attname AS column FROM pg_stats
          WHERE tablename IN ('ekklesia_core_key', 'ekklesia_core_key_destruction')`,
      ).then((rows) => rows.map(({ column }) => column));
    await query(site.database.adminUrl, "ANALYZE ekklesia_core_key, ekklesia_core_key_destruction");
    expect(await kept()).toEqual(
      expect.arrayContaining(["ekklesia_core_key.domain", "ekklesia_core_key_destruction.id"]),
    );
    for (const column of [
      "ekklesia_core_key.wrapped_key",
      "ekklesia_core_key.check_value",
      "ekklesia_core_key.subject_id",
      "ekklesia_core_key.record_id",
      "ekklesia_core_key_destruction.token",
      "ekklesia_core_key_destruction.sealed_target",
    ]) {
      expect(await kept()).not.toContain(column);
    }
    // And no Core table, of today or later, has a wrapped key, a sealed value, or the token of one that
    // ANALYZE samples.
    expect(
      await query(
        site.database.adminUrl,
        `WITH texts AS (
           SELECT c.relname, a.attname, a.attstattarget, a.attname ~ '^(sealed|wrapped)_' AS secret
             FROM pg_attribute AS a JOIN pg_class AS c ON c.oid = a.attrelid
            WHERE c.relkind = 'r' AND c.relname LIKE 'ekklesia_core_%' AND a.atttypid = 'text'::regtype)
         SELECT relname || '.' || attname AS column FROM texts AS t
          WHERE t.attstattarget IS DISTINCT FROM 0 AND (t.secret OR (t.attname = 'token'
            AND EXISTS (SELECT 1 FROM texts AS s WHERE s.relname = t.relname AND s.secret)))`,
      ),
    ).toEqual([]);
    await waiting.completeDestructions();
  });

  it("destroys one record's key, or one object's, by itself", async () => {
    const [record, object, other] = [
      await keep(site, "r1", { kind: "record" }),
      await keep(site, "o1", { kind: "object" }),
      await keep(site, "r2", { kind: "record" }),
    ];
    await deletion(site, { kind: "record", recordId: "r1" });
    // An object with the record's id is not that record.
    await deletion(site, { kind: "record", recordId: "o1" });
    await site.service().completeDestructions();
    expect(await reads(site, record)).toBe("shredded");
    expect(await reads(site, object)).toBe("text of o1");
    expect(await reads(site, other)).toBe("text of r2");
    await deletion(site, { kind: "object", recordId: "o1" });
    await site.service().completeDestructions();
    expect(await reads(site, object)).toBe("shredded");
  });

  it("does nothing when the deletion rolls back: the data stays readable", async () => {
    const cat = await keep(site, "cat", personal("cat"));
    const before = [await readFile(ledgerFile(site), "utf8"), await destroyedInAudit(site)];
    const client = await site.pool.connect();
    await client.query("BEGIN");
    await site.service().requestDestruction(client, {
      deletionId: randomUUID(),
      domain: contact,
      target: { kind: "subject", subject: person("cat") },
    });
    // Another process looks for work before it is decided, and finds none.
    expect(await site.service().completeDestructions()).toEqual({ destroyed: [], held: 0 });
    await client.query("ROLLBACK");
    client.release();
    expect(await site.service().completeDestructions()).toEqual({ destroyed: [], held: 0 });
    expect(await reads(site, cat)).toBe("text of cat");
    expect(await stateOf(site, cat)).toBe("active");
    expect([await readFile(ledgerFile(site), "utf8"), await destroyedInAudit(site)]).toEqual(
      before,
    );
    // It can still be written to as well.
    await keep(site, "cat-2", personal("cat"));
  });

  it("encrypts nothing new for a person once their deletion committed", async () => {
    await keep(site, "dan", personal("dan"));
    await deletePerson(site, "dan");
    const late = (scope: KeyScope) =>
      refusal(
        site.service({ holds: heldForNow }).seal({
          domain: contact,
          field: "text",
          recordId: "late",
          scope,
          value: "x",
        }),
      );
    // Held, so that the deletion stays pending while these try.
    expect(await late(personal("dan"))).toBe("ENCRYPTION_KEY_DESTROYED");
    expect(await late({ kind: "record", subject: person("dan") })).toBe("ENCRYPTION_KEY_DESTROYED");
    expect(await late(personal("eve"))).toBe("accepted");
    await site.service().completeDestructions();
  });

  it("waits for a key that is being made as the person is deleted, and destroys that one too", async () => {
    const gil = await keep(site, "gil", personal("gil"));
    const late = randomUUID();
    // What a process does that began to make a key just before the deletion: it holds the domain
    // key's row until its new key is stored.
    const writer = new Client({ connectionString: site.database.adminUrl });
    await writer.connect();
    try {
      await writer.query("BEGIN");
      const { rowCount } = await writer.query(
        "SELECT id FROM ekklesia_core_key WHERE purpose = 'domain' AND state = 'active' AND owner = $1 AND domain = $2 FOR UPDATE",
        [contact.owner, contact.id],
      );
      expect(rowCount).toBe(1);
      await deletePerson(site, "gil");
      const pass = site.service().completeDestructions();
      await expect
        .poll(
          () =>
            query(
              site.database.adminUrl,
              "SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
            ),
          { timeout: 10_000 },
        )
        .toHaveLength(1);
      await writer.query(
        `INSERT INTO ekklesia_core_key
         SELECT (jsonb_populate_record(k, jsonb_build_object('id', $1::text, 'version', 2, 'state', 'retired', 'retired_at', now()))).*
           FROM ekklesia_core_key AS k WHERE id = $2`,
        [late, keyRef(gil.envelope)],
      );
      await writer.query("COMMIT");
      await pass;
      expect(
        await query(
          site.database.adminUrl,
          "SELECT DISTINCT state FROM ekklesia_core_key WHERE id = ANY ($1)",
          [[keyRef(gil.envelope), late]],
        ),
      ).toEqual([{ state: "destroyed" }]);
      expect(await listedKeys(site)).toEqual(expect.arrayContaining([keyRef(gil.envelope), late]));
    } finally {
      await writer.end();
    }
  });

  it("asks for a deletion's keys once, however often it is asked", async () => {
    const fay = await keep(site, "fay", personal("fay"));
    const before = (await ledgerEntries(site)).length;
    await deletePerson(site, "fay");
    await deletePerson(site, "fay");
    await site.service().completeDestructions();
    await deletePerson(site, "fay");
    await deletePerson(site, "nobody");
    await site.service().completeDestructions();
    expect(await reads(site, fay)).toBe("shredded");
    expect(await ledgerEntries(site)).toHaveLength(before + 1);
    await expectCopiesMatch(site);
  });

  it("refuses a request that names no deletion, or nothing that can have a key", async () => {
    const request = (given: { deletionId?: string; target?: DestructionTarget }) =>
      refusal(
        site.service().requestDestruction(site.pool, {
          deletionId: given.deletionId ?? randomUUID(),
          domain: contact,
          target: given.target ?? { kind: "record", recordId: "never" },
        }),
      );
    expect(await request({ deletionId: "Ada's account" })).toBe("ENCRYPTION_INPUT_INVALID");
    expect(await request({ target: { kind: "record", recordId: "" } })).toBe(
      "ENCRYPTION_INPUT_INVALID",
    );
    expect(
      await request({ target: { kind: "subject", subject: { id: "x", type: "Not a type" } } }),
    ).toBe("ENCRYPTION_INPUT_INVALID");
  });

  it("shows of what waits only that something does, since when, and whether it is held", async () => {
    const deletionId = randomUUID();
    const targets = {
      hal: { kind: "subject", subject: person("hal") },
      "record-of-hal": { kind: "record", recordId: "record-of-hal" },
    } as const;
    const service = await runningService(site, { holds: heldForNow });
    const asking = await runningService(site);
    for (const [target, domain] of [
      [targets.hal, contact],
      [targets.hal, notes],
      [targets["record-of-hal"], contact],
      // The same once more, which adds nothing.
      [targets.hal, contact],
    ] as const) {
      await asking.requestDestruction(site.pool, { deletionId, domain, target });
    }
    expect(await service.completeDestructions()).toEqual({ destroyed: [], held: 3 });

    const waiting = await query<Record<string, unknown>>(
      site.database.adminUrl,
      "SELECT * FROM ekklesia_core_key_destruction WHERE completed_at IS NULL",
    );
    expect(waiting).toHaveLength(3);
    for (const row of waiting) {
      expect(row).toEqual({
        completed_at: null,
        decided_at: null,
        held_at: expect.any(Date),
        id: expect.any(String),
        keys_destroyed: null,
        requested_at: expect.any(Date),
        sealed_target: expect.stringMatching(/^ekx1\./u),
        token: expect.stringMatching(/^ekt1\./u),
      });
    }
    // Neither whose nor which kind of record it is, nor that three belong together.
    expect(new Set(waiting.map(({ token }) => token)).size).toBe(3);
    const everything = JSON.stringify(waiting);
    for (const told of ["hal", "person", "people", "contact", "notes", "record", deletionId]) {
      expect(everything).not.toContain(told);
    }

    await asking.completeDestructions();
    expect(
      await query(
        site.database.adminUrl,
        "SELECT DISTINCT token IS NULL AS forgotten, sealed_target FROM ekklesia_core_key_destruction",
      ),
    ).toEqual([{ forgotten: false, sealed_target: null }]);
    // Nor does the token stay for longer than somebody may still be working with what was deleted.
    await agesDeletions(site);
    await asking.completeDestructions();
    expect(
      await query(
        site.database.adminUrl,
        "SELECT DISTINCT token, sealed_target FROM ekklesia_core_key_destruction",
      ),
    ).toEqual([{ sealed_target: null, token: null }]);
  });

  it("finishes what waited while every key above it was replaced", async () => {
    const ida = await keep(site, "ida", personal("ida"));
    const deleting = await runningService(site);
    await deletePerson(site, "ida", deleting);
    const keyring = site.keyring({ holds: heldForNow });
    const replaced = await keyring.rotateDomain(DESTRUCTION_DOMAIN, {
      operator,
      replaceKeys: true,
    });
    expect(replaced.version).toBe(2);
    const { directory, pool } = site;
    await rotateRootKey({ directory, environment: "development", operator, pool });
    expect(
      await refusal(
        site.service({ holds: heldForNow }).seal({ ...ida, scope: personal("ida"), value: "x" }),
      ),
    ).toBe("ENCRYPTION_KEY_DESTROYED");
    expect((await deleting.completeDestructions()).destroyed).toEqual([keyRef(ida.envelope)]);
    expect(await reads(site, ida)).toBe("shredded");
  });

  it("is done by the API's own worker, when nobody else did it", async () => {
    const gus = await keep(site, "gus", personal("gus"));
    await deletePerson(site, "gus");
    const lines: string[] = [];
    const worker = startKeyDestructionWorker({
      intervalMs: 20,
      log: (line) => lines.push(line),
      service: site.service(),
    });
    await expect.poll(() => stateOf(site, gus)).toBe("destroyed");
    await worker.stop();
    expect(lines).toEqual([]);
  });

  it("lets the runtime role neither delete a request, nor empty a tombstone away", async () => {
    const { runtimeUrl } = site.database;
    expect(await attempt(runtimeUrl, "DELETE FROM ekklesia_core_key_destruction")).toBe("42501");
    expect(await attempt(runtimeUrl, "UPDATE ekklesia_core_destroyed_key SET entry = 'x'")).toBe(
      "42501",
    );
    expect(await attempt(runtimeUrl, "TRUNCATE ekklesia_core_destroyed_key")).toBe("42501");
    expect(await attempt(runtimeUrl, "DELETE FROM ekklesia_core_reencryption_job")).toBe("42501");
  });

  it("destroys nothing in production, where legal holds cannot be checked yet", async () => {
    const asked = () =>
      refusal(
        site.service({ environment: "production" }).requestDestruction(site.pool, {
          deletionId: randomUUID(),
          domain: contact,
          target: { kind: "record", recordId: "r2" },
        }),
      );
    expect(await asked()).toBe("ENCRYPTION_UNAVAILABLE not-activated");
    await query(
      site.database.adminUrl,
      "INSERT INTO ekklesia_core_encryption_setup (recovery_kit_copies, key_set_backup_recorded_at, signing_key_recorded_at, activated_at) VALUES (2, now(), now(), now())",
    );
    expect(await asked()).toBe("ENCRYPTION_DESTRUCTION_UNAVAILABLE");
    expect(
      await query(
        site.database.adminUrl,
        "SELECT 1 FROM ekklesia_core_key_destruction WHERE completed_at IS NULL",
      ),
    ).toEqual([]);
  });
});

/** Holds as the registry will answer (plan task 47): in the database, read in the caller's own
 * transaction. */
const heldForNow: HoldCheck = { covers: async () => true };
const noHolds: HoldCheck = { covers: async () => false };

describe.sequential("legal holds (ADR 0083 §1)", () => {
  let site: Installation;
  const held = new Set<string>();
  const holds: HoldCheck = {
    covers: async (_db, { target }) => target.kind === "subject" && held.has(target.subject.id),
  };

  beforeAll(async () => {
    site = await installation();
  }, 120_000);

  it("refuses the deletion's request while a hold covers the data", async () => {
    held.add("ada");
    const ada = await keep(site, "ada", personal("ada"));
    expect(await refusal(deletePerson(site, "ada", site.service({ holds })))).toBe(
      "ENCRYPTION_DESTRUCTION_HELD",
    );
    await site.service({ holds }).completeDestructions();
    expect(await opened(site.service({ holds }).open(ada))).toBe("text of ada");
  });

  it("keeps the key when the hold comes after the deletion, says so, and destroys it when released", async () => {
    const ben = await keep(site, "ben", personal("ben"));
    const cat = await keep(site, "cat", personal("cat"));
    const deleting = await runningService(site);
    await deletePerson(site, "ben", deleting);
    await deletePerson(site, "cat", deleting);
    held.add("ben");
    // A process that starts now, as after a crash, and one that is asked again.
    const service = site.service({ holds });
    expect(await opened(service.open(ben))).toBe("text of ben");
    expect(await opened(service.open(cat))).toBe("shredded");
    expect(await service.completeDestructions()).toEqual({ destroyed: [], held: 1 });
    expect(await listedKeys(site)).toEqual([keyRef(cat.envelope)]);
    expect((await diagnose(site)).destructions).toEqual({ held: 1, overdue: 0, pending: 0 });

    held.delete("ben");
    expect(await service.completeDestructions()).toEqual({
      destroyed: [keyRef(ben.envelope)],
      held: 0,
    });
    expect(await opened(service.open(ben))).toBe("shredded");
    expect((await diagnose(site)).destructions).toEqual({ held: 0, overdue: 0, pending: 0 });
  });
});

describe.sequential("what a process still holds when another deletes (ADR 0168 §4)", () => {
  let site: Installation;

  beforeAll(async () => {
    site = await installation();
  }, 120_000);

  const writing = (service: EncryptionService, id: string, scope: KeyScope = personal(id)) =>
    refusal(
      service.seal({ domain: contact, field: "text", recordId: `${id}-new`, scope, value: "x" }),
    );
  const keysOf = async (id: string) =>
    query(site.database.adminUrl, "SELECT state FROM ekklesia_core_key WHERE subject_id = $1", [
      id,
    ]);

  it("encrypts nothing more under it, from the moment the deletion commits", async () => {
    const holding = await runningService(site, { holds: heldForNow });
    const deleting = await runningService(site, { holds: noHolds });
    const record: KeyScope = { kind: "record", subject: person("ada") };
    expect(await writing(holding, "ada")).toBe("accepted");
    expect(await writing(holding, "ada", record)).toBe("accepted");
    expect(await writing(holding, "ben")).toBe("accepted");
    const ada = await keep(site, "ada", personal("ada"));
    // A deletion that rolls back is none.
    const client = await site.pool.connect();
    try {
      await client.query("BEGIN");
      await deleting.requestDestruction(client, {
        deletionId: randomUUID(),
        domain: contact,
        target: { kind: "subject", subject: person("ada") },
      });
      expect(await writing(holding, "ada")).toBe("accepted");
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    expect(await writing(holding, "ada")).toBe("accepted");

    await deletePerson(site, "ada", deleting);
    // The keys are still there: a hold may yet keep them. They are only read with.
    expect(await writing(holding, "ada")).toBe("ENCRYPTION_KEY_DESTROYED");
    expect(await writing(holding, "ada", record)).toBe("ENCRYPTION_KEY_DESTROYED");
    expect(await opened(holding.open(ada))).toBe("text of ada");
    expect(await writing(holding, "ben")).toBe("accepted");

    await deleting.completeDestructions();
    for (const service of [holding, deleting, site.service()]) {
      expect(await writing(service, "ada")).toBe("ENCRYPTION_KEY_DESTROYED");
      expect(await writing(service, "ada", record)).toBe("ENCRYPTION_KEY_DESTROYED");
    }
    // Nobody made a key for a person who is gone.
    expect(await keysOf("ada")).toEqual([]);
    expect(await keysOf("ben")).toHaveLength(1);
  });

  it("forgets a destroyed key it held when it next wanted to encrypt with it", async () => {
    const holding = await runningService(site);
    const deleting = await runningService(site);
    const cat = await keep(site, "cat", personal("cat"));
    expect(await writing(holding, "cat")).toBe("accepted");
    await deletePerson(site, "cat", deleting);
    await deleting.completeDestructions();
    expect(await writing(holding, "cat")).toBe("ENCRYPTION_KEY_DESTROYED");
    expect(await opened(holding.open(cat))).toBe("shredded");
  });

  it("asks about everything at once, and refuses only what was deleted", async () => {
    const holding = await runningService(site);
    const people = Array.from({ length: 40 }, (_, index) => `many-${index}`);
    for (const id of people) expect(await writing(holding, id)).toBe("accepted");
    const gone = people.filter((_, index) => index % 4 === 0);
    const deleting = await runningService(site);
    for (const id of gone) await deletePerson(site, id, deleting);
    // Some of their keys are destroyed already, and some deletions only committed.
    await deleting.completeDestructions();
    const late = people.filter((_, index) => index % 4 === 1);
    for (const id of late) await deletePerson(site, id, deleting);
    const answers = await Promise.all(people.map((id) => writing(holding, id)));
    expect(answers).toEqual(
      people.map((id) =>
        gone.includes(id) || late.includes(id) ? "ENCRYPTION_KEY_DESTROYED" : "accepted",
      ),
    );
    await deleting.completeDestructions();
  });

  it("can write about the same id anew once the deletion is forgotten, under a new key", async () => {
    const service = await runningService(site);
    const old = await keep(site, "dan", personal("dan"));
    await deletePerson(site, "dan", service);
    await service.completeDestructions();
    await agesDeletions(site);
    expect(await writing(service, "dan")).toBe("ENCRYPTION_KEY_DESTROYED");
    await service.completeDestructions();
    const again = await keep(site, "dan", personal("dan"));
    expect(keyRef(again.envelope)).not.toBe(keyRef(old.envelope));
    expect(await reads(site, again)).toBe("text of dan");
    expect(await reads(site, old)).toBe("shredded");
    // And the next deletion is one of its own.
    await deletePerson(site, "dan", service);
    await service.completeDestructions();
    expect(await reads(site, again)).toBe("shredded");
  });

  describe("when the deletion commits in the middle of encrypting something", () => {
    const place = (id: string) => ({ field: "text", owner: contact.owner, recordId: id });
    const target = (id: string) => ({ purpose: "subject", subject: person(id) }) as const;
    const reservedFor = async (id: string) =>
      Number(
        (
          await query<{ uses: string }>(
            site.database.adminUrl,
            "SELECT coalesce(sum(uses_reserved), 0) AS uses FROM ekklesia_core_key WHERE subject_id = $1",
            [id],
          )
        )[0]?.uses,
      );
    let deleting: EncryptionService;

    beforeAll(async () => {
      deleting = await runningService(site);
    });

    it.each([
      ["before a byte of it was encrypted", "before"],
      ["when all of it was encrypted", "after"],
    ] as const)("%s, under a key and uses held in memory: it is thrown away", async (_, when) => {
      const id = `memory-${when}`;
      const keyring = site.keyring();
      const encrypting = (gate?: { reach: () => void; released: Promise<void> }) =>
        keyring.encrypt(contact, target(id), async ({ id: keyId, key }) => {
          const seal = () => sealEnvelope(key, keyId, place(id), "x");
          if (when === "before") {
            gate?.reach();
            await gate?.released;
            return seal();
          }
          const sealed = seal();
          gate?.reach();
          await gate?.released;
          return sealed;
        });
      expect(await refusal(encrypting())).toBe("accepted");
      const reserved = await reservedFor(id);
      const reached = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      const meanwhile = refusal(encrypting({ reach: reached.resolve, released: released.promise }));
      await reached.promise;
      await deletePerson(site, id, deleting);
      released.resolve();
      expect(await meanwhile).toBe("ENCRYPTION_KEY_DESTROYED");
      // It had needed no new uses: nothing but the last question could have stopped it.
      expect(await reservedFor(id)).toBe(reserved);
      expect(await refusal(encrypting())).toBe("ENCRYPTION_KEY_DESTROYED");
      await deleting.completeDestructions();
    });

    it.each([
      // Each stops after its own look at the deletions, which found none.
      ["uses are reserved", "SET uses_reserved", true],
      ["the person's first key is made", "INSERT INTO ekklesia_core_key", false],
    ] as const)("while %s: whoever asked for that and whoever joined are refused", async (_, statement, known) => {
      const id = known ? "refill" : "first";
      if (known) await keep(site, id, personal(id));
      const stop = stoppable();
      const holding = await runningService(site, { opened: stop.opened });
      // The domain's own keys are there, so that it stops at this person's.
      expect(await writing(holding, `${id}-other`)).toBe("accepted");
      const before = await reservedFor(id);
      const { reached, release } = stop.at(statement);
      const both = Promise.all([writing(holding, id), writing(holding, id)]);
      await reached;
      await deletePerson(site, id, deleting);
      release();
      expect(await both).toEqual(["ENCRYPTION_KEY_DESTROYED", "ENCRYPTION_KEY_DESTROYED"]);
      // One of them reserved for both.
      expect(await reservedFor(id)).toBe(before + KEYRING_LIMITS.block);
      expect(await writing(holding, `${id}-other`)).toBe("accepted");
      await deleting.completeDestructions();
      expect(await keysOf(id)).toEqual([]);
    });

    it("after the last question was answered: it is handed out, and goes with the key", async () => {
      const stop = stoppable();
      const holding = await runningService(site, { opened: stop.opened });
      expect(await writing(holding, "last")).toBe("accepted");
      const { reached, release } = stop.at("AS deleted", { answered: true });
      const value = { domain: contact, field: "text", recordId: "last-new" };
      const sealing = holding.seal({ ...value, scope: personal("last"), value: "x" });
      await reached;
      // The answer was given before this, and the value was encrypted before the question.
      await deletePerson(site, "last", deleting);
      release();
      const envelope = await sealing;
      await deleting.completeDestructions();
      expect(await reads(site, { ...value, envelope })).toBe("shredded");
      expect(await writing(holding, "last")).toBe("ENCRYPTION_KEY_DESTROYED");
    });

    it("and is rolled back in the end: nothing was deleted, and nothing is refused", async () => {
      const stop = stoppable();
      const holding = await runningService(site, { opened: stop.opened });
      expect(await writing(holding, "undone")).toBe("accepted");
      const { reached, release } = stop.at("AS deleted");
      const sealing = writing(holding, "undone");
      await reached;
      const client = await site.pool.connect();
      try {
        await client.query("BEGIN");
        await deleting.requestDestruction(client, {
          deletionId: randomUUID(),
          domain: contact,
          target: { kind: "subject", subject: person("undone") },
        });
        release();
        expect(await sealing).toBe("accepted");
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    });
  });

  it("holds for processes that go on writing while the person is deleted", async () => {
    const eve = await keep(site, "eve", personal("eve"));
    const writers = [1, 2, 3].map(() => writingProcess(site, "eve"));
    await Promise.all(writers.map(({ warm }) => warm));
    const deleting = await runningService(site);
    await deletePerson(site, "eve", deleting);
    const committed = Date.now();
    await deleting.completeDestructions();
    for (const { ended } of writers) {
      const { accepted, envelopes, refused } = await ended;
      expect(refused.code).toBe("ENCRYPTION_KEY_DESTROYED");
      expect(accepted.length).toBeGreaterThan(0);
      // Whatever began after the deletion had committed was refused.
      expect(accepted.filter((began) => began > committed)).toEqual([]);
      // And what began before is as unreadable as everything else about that person.
      expect(new Set(envelopes.map(keyRef))).toEqual(new Set([keyRef(eve.envelope)]));
    }
    expect(await reads(site, eve)).toBe("shredded");
    expect(await keysOf("eve")).toEqual([]);
  }, 90_000);
});

describe.sequential("a deletion and what finishes deletions, at the same time", () => {
  /** As the registry will hold them (plan task 47): under one lock, until the transaction ends. */
  const locking: HoldCheck = {
    covers: async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(47)");
      return false;
    },
  };

  it("never wait for each other for ever: finishing gives way, and goes on afterwards", async () => {
    const site = await installation();
    let clock = Date.now();
    const service = await runningService(site, {
      holds: locking,
      limits: { destructionLockMs: 500 },
      now: () => clock,
    });
    const ada = await keep(site, "ada", personal("ada"));
    const ben = await keep(site, "ben", personal("ben"));
    const cat = await keep(site, "cat", personal("cat"));
    await deletePerson(site, "ada", service);

    const client = await site.pool.connect();
    try {
      const ask = (id: string) =>
        service.requestDestruction(client, {
          deletionId: randomUUID(),
          domain: contact,
          target: { kind: "subject", subject: person(id) },
        });
      await client.query("BEGIN");
      await ask("ben");
      // Ada's deletion is finished on the connection that opens keys, and waits for the lock this
      // transaction holds. Cat's request then needs that connection, because the keys are due again.
      const finishing = refusal(service.completeDestructions());
      clock += 6 * 60_000;
      await ask("cat");
      expect(await finishing).toBe("ENCRYPTION_UNAVAILABLE database");
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    expect(new Set((await service.completeDestructions()).destroyed)).toEqual(
      new Set([ada, ben, cat].map(({ envelope }) => keyRef(envelope))),
    );
  });
});

describe.sequential("a request that was changed (ADR 0081 §9)", () => {
  it("lets nothing encrypted be read, because nobody can say whose keys must go", async () => {
    const site = await installation();
    const deleting = await runningService(site);
    const cat = await keep(site, "cat", personal("cat"));
    await deletePerson(site, "ada", deleting);
    await deletePerson(site, "ben", deleting);
    const { adminUrl } = site.database;
    const rows = await query<{ id: string; token: string; sealed_target: string }>(
      adminUrl,
      "SELECT id, token, sealed_target FROM ekklesia_core_key_destruction ORDER BY requested_at",
    );
    const [ada, ben] = rows;
    if (ada === undefined || ben === undefined) throw new Error("Two deletions wait.");
    const change = (column: "token" | "sealed_target", value: string) =>
      query(adminUrl, `UPDATE ekklesia_core_key_destruction SET ${column} = $2 WHERE id = $1`, [
        ada.id,
        value,
      ]);
    for (const [column, value] of [
      // Another row's, and one of the right form that no key made.
      ["sealed_target", ben.sealed_target],
      ["token", `${ada.token.slice(0, -4)}AAAA`],
    ] as const) {
      await change(column, value);
      expect(await refusal(site.service().open(cat))).toBe("ENCRYPTION_UNAVAILABLE key-corrupt");
      await change(column, ada[column]);
    }
    expect(await reads(site, cat)).toBe("text of cat");
    expect((await diagnose(site)).destructions).toEqual({ held: 0, overdue: 0, pending: 0 });
  });
});

describe.sequential("a process killed while it destroys a key (ADR 0083 §1)", () => {
  let site: Installation;

  beforeAll(async () => {
    site = await installation();
  }, 120_000);

  it("after the deletion committed, before the ledger: the key is destroyed at the next start, once", async () => {
    const ada = await keep(site, "ada", personal("ada"));
    await deletePerson(site, "ada");
    await killedAt(
      site,
      "SELECT id FROM ekklesia_core_key WHERE purpose = 'domain' AND domain = 'person.contact' FOR UPDATE",
      [],
      async () => expect(await listedKeys(site)).toEqual([]),
    );
    expect(await stateOf(site, ada)).toBe("active");
    // The next process to use any key finishes it first, whatever it came to read.
    expect(await reads(site, ada)).toBe("shredded");
    expect(await listedKeys(site)).toEqual([keyRef(ada.envelope)]);
    await expectCopiesMatch(site);
    expect(await destroyedInAudit(site)).toMatchObject([
      { keyId: keyRef(ada.envelope), sequence: 1 },
    ]);
  });

  it("after the ledger, before the key was erased: it is erased, and entered once", async () => {
    const ben = await keep(site, "ben", personal("ben"));
    await deletePerson(site, "ben");
    await killedAt(
      site,
      "LOCK TABLE ekklesia_core_destroyed_key IN SHARE MODE",
      [],
      // Flushed to disk already, and the database has nothing of it yet.
      async () => expect((await listedKeys(site)).at(-1)).toBe(keyRef(ben.envelope)),
    );
    expect(await stateOf(site, ben)).toBe("active");
    expect(await databaseCopy(site)).toHaveLength(1);
    expect((await diagnose(site)).ledger).toMatchObject({
      copiesMatch: false,
      state: "verified",
      toDestroyAgain: 1,
    });

    expect(await reads(site, ben)).toBe("shredded");
    const listed = await listedKeys(site);
    expect(listed.filter((id) => id === keyRef(ben.envelope))).toHaveLength(1);
    await expectCopiesMatch(site);
    expect((await destroyedInAudit(site)).at(-1)).toMatchObject({
      keyId: keyRef(ben.envelope),
      sequence: 2,
    });
    expect((await diagnose(site)).ledger).toMatchObject({ copiesMatch: true, toDestroyAgain: 0 });
  });

  it("while a line was being written: the cut line counts for nothing, and is written again", async () => {
    const cat = await keep(site, "cat", personal("cat"));
    const file = ledgerFile(site);
    await writeFile(file, `${await readFile(file, "utf8")}3 2026-12-27T00:00`, { mode: 0o600 });
    // Nothing was destroyed on its account.
    expect(await reads(site, cat)).toBe("text of cat");
    await deletePerson(site, "cat");
    expect(await reads(site, cat)).toBe("shredded");
    expect(await listedKeys(site)).toHaveLength(3);
    await expectCopiesMatch(site);
  });

  it("while several processes finish the same deletions: one entry for each key", async () => {
    const people = ["dan", "eve", "fay", "gus"];
    const values = [];
    for (const id of people) values.push(await keep(site, id, personal(id)));
    const deleting = await runningService(site);
    for (const id of people) await deletePerson(site, id, deleting);
    const outputs = await Promise.all(
      Array.from({ length: 4 }, () => destroyingProcess(site).ended),
    );
    expect(outputs).toEqual(Array.from({ length: 4 }, () => "completed\n"));
    for (const value of values) expect(await reads(site, value)).toBe("shredded");
    const listed = await listedKeys(site);
    expect(listed).toHaveLength(3 + people.length);
    expect(new Set(listed).size).toBe(listed.length);
    await expectCopiesMatch(site);
    expect(await destroyedInAudit(site)).toHaveLength(listed.length);
  }, 60_000);
});

describe.sequential("restoring a backup (ADR 0081 §9)", () => {
  let site: Installation;
  let ada: Kept;
  let ben: Kept;
  let cat: Kept;

  beforeEach(async () => {
    site = await installation();
    ada = await keep(site, "ada", personal("ada"));
    ben = await keep(site, "ben", personal("ben"));
    cat = await keep(site, "cat", personal("cat"));
    await deletePerson(site, "ada");
    await site.service().completeDestructions();
  }, 120_000);

  it("destroys again, before anything is read, what a restored database brought back", async () => {
    const backup = await backUpDatabase(site);
    await deletePerson(site, "ben");
    await site.service().completeDestructions();
    await backup.restore();
    // The database is as it was: Ben's key is there, and its copy of the ledger does not know.
    expect(await stateOf(site, ben)).toBe("active");
    expect(await databaseCopy(site)).toHaveLength(1);
    expect((await diagnose(site)).ledger).toMatchObject({
      copiesMatch: false,
      destroyedKeys: 2,
      state: "verified",
      toDestroyAgain: 1,
    });

    // The first thing asked for is Ben's own data.
    expect(await reads(site, ben)).toBe("shredded");
    expect(await stateOf(site, ben)).toBe("destroyed");
    expect(await reads(site, ada)).toBe("shredded");
    expect(await reads(site, cat)).toBe("text of cat");
    await expectCopiesMatch(site);
    expect(
      (await auditRecords(site.database.runtimeUrl))
        .filter(({ action }) => action === "encryption.ledger.reconcile")
        .map(({ metadata }) => [metadata.databaseRepaired, metadata.keysErased]),
    ).toEqual([
      [true, 0],
      [false, 1],
    ]);
  });

  it("finishes the deletion a backup was taken in the middle of, before anything is read", async () => {
    await deletePerson(site, "ben");
    const backup = await backUpDatabase(site);
    await site.service().completeDestructions();
    await backup.restore();
    expect(await reads(site, ben)).toBe("shredded");
    expect(await listedKeys(site)).toEqual([ada, ben].map(({ envelope }) => keyRef(envelope)));
    await expectCopiesMatch(site);
  });

  it("goes on from the database's copy when the key directory's is the older one", async () => {
    const old = path.join(await privateDirectory(), "old");
    await copyFile(ledgerFile(site), old);
    await deletePerson(site, "ben");
    await site.service().completeDestructions();
    await copyFile(old, ledgerFile(site));
    expect(await listedKeys(site)).toHaveLength(1);
    expect(await reads(site, ben)).toBe("shredded");
    expect(await reads(site, cat)).toBe("text of cat");
    expect(await listedKeys(site)).toHaveLength(2);
    await expectCopiesMatch(site);
  });

  it("notices when its file goes back in time while it runs", async () => {
    const running = site.service();
    const old = path.join(await privateDirectory(), "old");
    await copyFile(ledgerFile(site), old);
    await deletePerson(site, "ben");
    await running.completeDestructions();
    await copyFile(old, ledgerFile(site));
    await deletePerson(site, "cat", running);
    expect(await listedKeys(site)).toHaveLength(1);
    // It compares the copies again before it enters anything, which mends the file first.
    expect(await running.completeDestructions()).toEqual({
      destroyed: [keyRef(cat.envelope)],
      held: 0,
    });
    expect(await opened(running.open(cat))).toBe("shredded");
    expect(await listedKeys(site)).toEqual([ada, ben, cat].map(({ envelope }) => keyRef(envelope)));
    await expectCopiesMatch(site);
  });

  it("serves nothing encrypted when the ledger's file is lost, until its copy is given", async () => {
    const copy = path.join(await privateDirectory(), "copy");
    await rename(ledgerFile(site), copy);
    await expectUnavailable(site, cat, "ledger-missing", {
      action: "encryption.ledger.rollback",
      metadata: { sequence: 1 },
    });
    // A damaged file is no better than none.
    await writeFile(ledgerFile(site), "ekklesia-destroyed-keys 1\nnot an entry\n", { mode: 0o600 });
    await expectUnavailable(site, cat, "ledger-missing", {
      action: "encryption.ledger.rollback",
      metadata: { sequence: 1 },
    });

    const shown = await ledgerCommand(site, ["show", "--copy", copy]);
    expect(shown.output).toContain("Key directory: damaged");
    expect(shown.output).toContain("Database: 1 entry");
    expect(shown.output).toContain("The copies agree.");
    const mended = await ledgerCommand(site, ["reconcile", "--copy", copy, "--operator", "ops"]);
    expect(mended.output).toContain(
      `The ledger's newest entry is ${formatLedgerHead(ledgerHead(await ledgerEntries(site)))}.`,
    );
    expect(mended.code).toBe(0);
    expect(await reads(site, cat)).toBe("text of cat");
    expect(await reads(site, ada)).toBe("shredded");
    // The damaged file is kept beside it.
    expect((await readdir(site.directory)).filter((name) => name.endsWith(".kept"))).toHaveLength(
      1,
    );
  });

  /** Puts the key directory's file and the database's copy back to their first entry, after two more
   * destructions. Only the audit still knows those. Returns the ledger as it was. */
  const rollBackBothCopies = async () => {
    const old = path.join(await privateDirectory(), "old");
    await copyFile(ledgerFile(site), old);
    await keep(site, "dan", personal("dan"));
    for (const id of ["ben", "dan"]) {
      await deletePerson(site, id);
      await site.service().completeDestructions();
    }
    const entries = await ledgerEntries(site);
    expect(entries).toHaveLength(3);
    await copyFile(old, ledgerFile(site));
    await query(site.database.adminUrl, "DELETE FROM ekklesia_core_destroyed_key WHERE seq > 1");
    return entries;
  };

  it("goes on from the audit's records when every copy is older", async () => {
    const entries = await rollBackBothCopies();
    expect(await reads(site, cat)).toBe("text of cat");
    expect(await reads(site, ben)).toBe("shredded");
    expect(await ledgerEntries(site)).toEqual(entries);
    await expectCopiesMatch(site);
  });

  it("serves nothing encrypted when every copy is behind a destruction the audit recorded", async () => {
    const [, second, third] = await rollBackBothCopies();
    // The audit's record of the second is gone too, as an old one is once it is pruned.
    await query(
      site.database.adminUrl,
      `ALTER TABLE ekklesia_core_security_audit DISABLE TRIGGER USER;
       DELETE FROM ekklesia_core_security_audit WHERE metadata->>'chainHead' = '${second?.hash}';
       ALTER TABLE ekklesia_core_security_audit ENABLE TRIGGER USER`,
    );
    await expectUnavailable(site, cat, "ledger-behind", {
      action: "encryption.ledger.rollback",
      metadata: {
        missingThrough: 3,
        sequence: 1,
      },
    });

    // An operator who holds the newest head cannot be told the ledger is whole either.
    const head = formatLedgerHead(third as LedgerEntry);
    const refused = await ledgerCommand(site, ["reconcile", "--head", head, "--operator", "ops"]);
    expect(refused).toMatchObject({ code: 1 });
    expect(refused.output).toContain("ledger-behind");
    const accepted = await ledgerCommand(site, ["reconcile", "--accept-gap", "--operator", "ops"]);
    expect(accepted.output).toContain("Accepted (behind), and recorded.");
    expect(accepted.output).toContain("Entries 2 to 3 are in no copy.");
    expect(accepted.code).toBe(0);
    expect((await ledgerEntries(site)).map(({ kind, seq }) => [kind, seq])).toEqual([
      ["key", 1],
      ["gap", 4],
      ["key", 5],
    ]);
    expect((await auditRecords(site.database.runtimeUrl)).at(-1)).toMatchObject({
      action: "encryption.ledger.gap-accepted",
      actor_kind: "operator",
      metadata: { missingThrough: 3, problem: "behind", sequence: 5, sequenceBefore: 1 },
    });
    // It is whole from here on, for the next start too.
    expect(await site.service().status()).toEqual({ state: "available" });
    await expectCopiesMatch(site);
    await deletePerson(site, "late");
    await site.service().completeDestructions();
    expect(await site.service().status()).toEqual({ state: "available" });
  });

  it("serves nothing encrypted when two copies disagree, and then keeps what either destroyed", async () => {
    // Someone started the file again: it lists another key where the database lists Ada's.
    const [first] = await ledgerEntries(site);
    const forged = nextKeyEntry(
      ledgerHead([]),
      {
        dataClass: "personal",
        domain: "person.contact",
        keyId: keyRef(ben.envelope),
        owner: "module:people",
        purpose: "subject",
      },
      "2026-12-27T00:00:00.000Z",
      await sealsOf(site),
    );
    const lines = (await readFile(ledgerFile(site), "utf8")).replace(
      first?.line ?? "none",
      forged.line,
    );
    await writeFile(ledgerFile(site), lines, { mode: 0o600 });
    await expectUnavailable(site, cat, "ledger-forked", {
      action: "encryption.ledger.fork",
      metadata: { sequence: 1 },
    });

    const accepted = await ledgerCommand(site, ["reconcile", "--accept-gap", "--operator", "ops"]);
    expect(accepted.code).toBe(0);
    expect(new Set(await listedKeys(site))).toEqual(
      new Set([ada, ben].map(({ envelope }) => keyRef(envelope))),
    );
    for (const gone of [ada, ben]) expect(await reads(site, gone)).toBe("shredded");
    expect(await reads(site, cat)).toBe("text of cat");
  });

  it("refuses a command that is not one, or a copy that is no ledger", async () => {
    const other = path.join(await privateDirectory(), "notes");
    await writeFile(other, "notes");
    for (const args of [
      [],
      ["mend"],
      ["reconcile"],
      ["reconcile", "--operator", "ops", "--copy", other],
      ["reconcile", "--operator", "ops", "--copy", `${other}-none`],
      ["reconcile", "--operator", "ops", "--head", "12"],
    ]) {
      expect((await ledgerCommand(site, args)).code, args.join(" ")).toBe(64);
    }
    await rm(other);
  });
});
