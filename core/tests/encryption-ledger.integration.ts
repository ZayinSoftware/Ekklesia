import { randomUUID } from "node:crypto";
import { chmod, copyFile, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { recordEncryptionKeyDestroyed } from "../src/encryption/audit.js";
import { encryptionKey } from "../src/encryption/cipher.js";
import { DESTRUCTION_DOMAIN, LEDGER_FIELD } from "../src/encryption/destruction-seal.js";
import type {
  DestructionTarget,
  EncryptionService,
  HoldCheck,
  HoldCoverage,
  KeyScope,
} from "../src/encryption/index.js";
import {
  formatLedgerLines,
  LEDGER_HEADER,
  type LedgerEntry,
  type LedgerKeyEntry,
  type LedgerSeals,
  ledgerHead,
  ledgerSeals,
  nextKeyEntry,
} from "../src/encryption/ledger-format.js";
import { appendLedgerCopy, HOLD_LOCK_NAMESPACE } from "../src/encryption/ledger-store.js";
import { type EncryptionQueryable, inKeyTransaction } from "../src/encryption/store.js";
import {
  contact,
  databaseCopy,
  deletePerson,
  deletion,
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
} from "./support/encryption-destruction.js";
import {
  auditRecords,
  backUpDatabase,
  type Installation,
  installation,
  keyRef,
  opened,
  privateDirectory,
  query,
  refusal,
  removeEncryptionInstallations,
} from "./support/encryption-installation.js";

/**
 * The list of destroyed keys can be trusted, and a destruction is decided once (ADR 0168), against real
 * PostgreSQL and a real key directory. An entry this installation did not write destroys nothing,
 * wherever it stands; and a legal hold that is placed while a key is being destroyed is either in time, or
 * is told that it came too late.
 */

afterAll(removeEncryptionInstallations, 120_000);

const AT = "2026-12-27T00:00:00.000Z";

const entryFor = (entries: readonly LedgerEntry[], value: Kept, seals: LedgerSeals) =>
  nextKeyEntry(
    ledgerHead(entries),
    {
      dataClass: "personal",
      domain: "person.contact",
      keyId: keyRef(value.envelope),
      owner: "module:people",
      purpose: "subject",
    },
    AT,
    seals,
  );

/** An entry for `value`'s key, by somebody who can write to a copy and knows the format, but holds
 * no key of this installation's. It follows on from `entries` in every other way. */
const forged = (entries: readonly LedgerEntry[], value: Kept): LedgerKeyEntry =>
  entryFor(entries, value, ledgerSeals(encryptionKey(Buffer.alloc(32, 9))));

/** `entries`, and one of this installation's own for each of `values`. */
const extendedBy = (
  entries: readonly LedgerEntry[],
  values: readonly Kept[],
  seals: LedgerSeals,
): readonly LedgerEntry[] =>
  values.reduce<readonly LedgerEntry[]>(
    (chain, value) => [...chain, entryFor(chain, value, seals)],
    entries,
  );

const inTransaction = async (
  site: Installation,
  work: (db: EncryptionQueryable) => Promise<void>,
) => {
  const client = await site.pool.connect();
  try {
    await inKeyTransaction(client, () => work(client));
  } finally {
    client.release();
  }
};

const alterations = async (site: Installation) =>
  (await auditRecords(site.database.runtimeUrl))
    .filter(({ action }) => action === "encryption.ledger.altered")
    .map(({ metadata }) => metadata);

describe.sequential("an entry this installation did not write (ADR 0168 §2)", () => {
  let site: Installation;
  let ada: Kept;
  let ben: Kept;
  let entries: readonly LedgerEntry[];

  beforeEach(async () => {
    site = await installation();
    ada = await keep(site, "ada", personal("ada"));
    ben = await keep(site, "ben", personal("ben"));
    await deletePerson(site, "ada");
    await site.service().completeDestructions();
    entries = await ledgerEntries(site);
  }, 120_000);

  const textWith = (added: readonly LedgerEntry[]) =>
    LEDGER_HEADER + formatLedgerLines([...entries, ...added]);

  const expectNothingLost = async () => {
    expect(await reads(site, ben)).toBe("text of ben");
    expect(await reads(site, ada)).toBe("shredded");
    expect(await ledgerEntries(site)).toEqual(entries);
    await expectCopiesMatch(site);
  };

  it("in the host's file: nothing is destroyed, and nothing is read until an operator acts", async () => {
    const good = path.join(await privateDirectory(), "good");
    await copyFile(ledgerFile(site), good);
    await writeFile(ledgerFile(site), textWith([forged(entries, ben)]), { mode: 0o600 });
    await expectUnavailable(site, ben, "ledger-altered", {
      action: "encryption.ledger.altered",
      metadata: { copy: "primary", sequence: 1 },
    });
    expect(await stateOf(site, ben)).toBe("active");
    expect((await diagnose(site)).ledger).toMatchObject({ file: "altered", state: "altered" });
    const shown = await ledgerCommand(site, ["show"]);
    expect(shown.output).toContain(
      "Key directory: altered. This installation wrote only the first 1 entry",
    );
    expect(shown.output).toContain("Not trusted: altered.");

    // The same file once more is no better copy. A good one is.
    const given = ["reconcile", "--operator", "ops", "--copy"];
    const same = await ledgerCommand(site, [...given, ledgerFile(site)]);
    expect(same).toMatchObject({ code: 1 });
    expect(same.output).toContain("ledger-altered");
    expect((await ledgerCommand(site, [...given, good])).code).toBe(0);
    await expectNothingLost();
    expect(await alterations(site)).toEqual([{ copy: "primary", sequence: 1 }]);
    // What was found is kept beside it.
    expect((await readdir(site.directory)).filter((name) => name.endsWith(".kept"))).toHaveLength(
      1,
    );
  });

  it("in the host's file, with no good copy: an operator goes on from what is its own", async () => {
    // In the middle this time, with an entry of its own after it that counts for nothing either.
    const strange = forged(entries, ben);
    const after = nextKeyEntry(
      strange,
      { ...strange, keyId: randomUUID() },
      AT,
      await sealsOf(site),
    );
    await writeFile(ledgerFile(site), textWith([strange, after]), { mode: 0o600 });
    const accepted = await ledgerCommand(site, ["reconcile", "--accept-gap", "--operator", "ops"]);
    expect(accepted.output).toContain("Accepted (altered), and recorded.");
    expect(accepted.output).toContain("no key was destroyed because of it");
    expect(accepted.code).toBe(0);
    await expectNothingLost();
    expect((await auditRecords(site.database.runtimeUrl)).at(-1)).toMatchObject({
      action: "encryption.ledger.gap-accepted",
      metadata: { problem: "altered", sequence: 1, sequenceBefore: 1 },
    });
  });

  it("in the database's copy: it is replaced, and that is recorded", async () => {
    await inTransaction(site, (db) => appendLedgerCopy(db, [forged(entries, ben)]));
    expect((await diagnose(site)).ledger).toMatchObject({
      copiesMatch: false,
      copyAltered: true,
      state: "verified",
      toDestroyAgain: 0,
    });
    await expectNothingLost();
    expect(await alterations(site)).toEqual([{ copy: "database", sequence: 1 }]);
    expect((await diagnose(site)).ledger).toMatchObject({ copiesMatch: true, copyAltered: false });
  });

  it("in the database's copy while a process runs: neither it nor the next one uses it", async () => {
    const running = await runningService(site);
    await inTransaction(site, (db) => appendLedgerCopy(db, [forged(entries, ben)]));
    await deletePerson(site, "nobody", running);
    expect(await running.completeDestructions()).toEqual({ destroyed: [], held: 0 });
    expect(await opened(running.open(ben))).toBe("text of ben");
    await expectNothingLost();
  });

  it("beside a true entry: columns that say something else than the entry count for nothing", async () => {
    // The entry is this installation's own; the column beside it names another key.
    await query(
      site.database.adminUrl,
      "UPDATE ekklesia_core_destroyed_key SET key_id = $1 WHERE seq = 1",
      [keyRef(ben.envelope)],
    );
    expect((await diagnose(site)).ledger).toMatchObject({ copiesMatch: false, toDestroyAgain: 0 });
    await expectNothingLost();
  });

  it("in a copy an operator gives: it is left out, and said", async () => {
    const copy = path.join(await privateDirectory(), "copy");
    await writeFile(copy, textWith([forged(entries, ben)]));
    const shown = await ledgerCommand(site, ["show", "--copy", copy]);
    expect(shown.output).toContain("Copy given: altered.");
    expect(shown.output).toContain("The copies agree.");
    const given = await ledgerCommand(site, ["reconcile", "--copy", copy, "--operator", "ops"]);
    expect(given.output).toContain("A copy held an entry this installation did not write.");
    expect(given.code).toBe(0);
    await expectNothingLost();
    expect(await alterations(site)).toEqual([{ copy: "supplied", sequence: 1 }]);
  });

  it("in the audit: it counts for nothing, and Doctor says so", async () => {
    await inTransaction(site, (db) => recordEncryptionKeyDestroyed(db, forged(entries, ben)));
    expect((await diagnose(site)).ledger).toMatchObject({
      state: "verified",
      toDestroyAgain: 0,
      unsealedRecords: 1,
    });
    const shown = await ledgerCommand(site, ["show"]);
    expect(shown.output).toContain(
      "Audit: 1 destroyed key recorded, and 1 not by this installation",
    );
    await expectNothingLost();
  });

  it("in every copy at once: nothing is destroyed", async () => {
    const strange = forged(entries, ben);
    await writeFile(ledgerFile(site), textWith([strange]), { mode: 0o600 });
    await inTransaction(site, async (db) => {
      await appendLedgerCopy(db, [strange]);
      await recordEncryptionKeyDestroyed(db, strange);
    });
    expect(await refusal(site.service().open(ben))).toBe("ENCRYPTION_UNAVAILABLE ledger-altered");
    expect(await stateOf(site, ben)).toBe("active");
  });

  it("written by another installation: none of its entries counts here", async () => {
    const other = await installation();
    await keep(other, "x", personal("x"));
    await deletePerson(other, "x");
    await other.service().completeDestructions();
    const own = path.join(await privateDirectory(), "own");
    await copyFile(ledgerFile(site), own);
    await copyFile(ledgerFile(other), ledgerFile(site));
    await chmod(ledgerFile(site), 0o600);
    await expectUnavailable(site, ben, "ledger-altered", {
      action: "encryption.ledger.altered",
      metadata: { copy: "primary", sequence: 1 },
    });
    const shown = await ledgerCommand(site, ["show"]);
    expect(shown.output).toContain("Key directory: altered. This installation wrote none of it");
    const mended = await ledgerCommand(site, ["reconcile", "--copy", own, "--operator", "ops"]);
    expect(mended.code).toBe(0);
    await expectNothingLost();
  });

  it("keeps the ledger's key in every backup, and applies a later destruction to a restored one", async () => {
    const backup = await backUpDatabase(site);
    await deletePerson(site, "ben");
    await site.service().completeDestructions();
    const later = await ledgerEntries(site);
    await backup.restore();
    expect(await stateOf(site, ben)).toBe("active");
    expect(await reads(site, ben)).toBe("shredded");
    expect(await ledgerEntries(site)).toEqual(later);
    await expectCopiesMatch(site);
    expect(await alterations(site)).toEqual([]);
  });

  it("without the ledger's key, trusts no entry, and starts again only when an operator accepts", async () => {
    await query(
      site.database.adminUrl,
      "DELETE FROM ekklesia_core_key WHERE purpose = 'lookup' AND domain = $1 AND field_id = $2",
      [DESTRUCTION_DOMAIN.id, LEDGER_FIELD],
    );
    await expectUnavailable(site, ben, "ledger-missing", {
      action: "encryption.ledger.rollback",
      metadata: { sequence: 0 },
    });
    // A process that starts makes no new one, and a copy of the ledger doesn't help.
    const file = await readFile(ledgerFile(site), "utf8");
    const copy = path.join(await privateDirectory(), "copy");
    await writeFile(copy, file);
    const refused = await ledgerCommand(site, ["reconcile", "--copy", copy, "--operator", "ops"]);
    expect(refused).toMatchObject({ code: 1 });
    expect(refused.output).toContain("ledger-missing");

    const accepted = await ledgerCommand(site, ["reconcile", "--accept-gap", "--operator", "ops"]);
    expect(accepted.code).toBe(0);
    expect(await reads(site, ada)).toBe("shredded");
    expect(await reads(site, ben)).toBe("text of ben");
    expect(await ledgerEntries(site)).toEqual([]);
    await deletePerson(site, "ben");
    expect(await reads(site, ben)).toBe("shredded");
    expect(await listedKeys(site)).toEqual([keyRef(ben.envelope)]);
    await expectCopiesMatch(site);
  });
});

/** Somebody changes what a process verified when it started, and that goes on running. */
describe.sequential("a ledger that changes while a process runs (ADR 0168 §2)", () => {
  let site: Installation;
  let ada: Kept;
  let ben: Kept;
  let cat: Kept;
  let clock: number;
  let records: unknown[];
  let running: EncryptionService;

  beforeEach(async () => {
    site = await installation();
    clock = Date.now();
    records = [];
    ada = await keep(site, "ada", personal("ada"));
    ben = await keep(site, "ben", personal("ben"));
    cat = await keep(site, "cat", personal("cat"));
    await deletePerson(site, "ada");
    running = await runningService(site, { now: () => clock, records });
    expect(await opened(running.open(ben))).toBe("text of ben");
  }, 120_000);

  /** The file, with one digit of its first entry's key changed. It is as long as before. */
  const changed = (text: string) =>
    text.replace(/ key ([0-9a-f])/u, (_, digit) => ` key ${digit === "0" ? "1" : "0"}`);

  /** What can happen to the host's file, and why encrypted data is then unavailable. */
  const changes: readonly (readonly [string, string, (file: string) => Promise<void>])[] = [
    [
      "a character is changed",
      "ledger-missing",
      async (file) => writeFile(file, changed(await readFile(file, "utf8"))),
    ],
    [
      "its last entry is replaced by one of the same length that somebody else wrote",
      "ledger-altered",
      async (file) => {
        const entry = forged([], ada);
        const text = LEDGER_HEADER + formatLedgerLines([entry]);
        expect(text).toHaveLength((await readFile(file, "utf8")).length);
        await writeFile(file, text);
      },
    ],
    ["it is lost", "ledger-missing", (file) => rm(file)],
    ["others can write to it", "provider-unavailable", (file) => chmod(file, 0o666)],
  ];

  it.each(
    changes,
  )("in the host's file, when %s: no key is destroyed (%s)", async (_, reason, change) => {
    const file = ledgerFile(site);
    const good = path.join(await privateDirectory(), "good");
    await copyFile(file, good);
    // The deletion is there, and the process has looked at everything a moment ago.
    await deletePerson(site, "ben", running);
    await change(file);
    const found = await readFile(file, "utf8").catch(() => undefined);

    expect(await refusal(running.completeDestructions())).toBe(`ENCRYPTION_UNAVAILABLE ${reason}`);
    expect(await stateOf(site, ben)).toBe("active");
    expect(await databaseCopy(site)).toHaveLength(1);
    expect(await readFile(file, "utf8").catch(() => undefined)).toBe(found);
    // It does not go on with what it held in memory either.
    if (reason.startsWith("ledger-")) {
      expect(await refusal(running.open(cat))).toBe(`ENCRYPTION_UNAVAILABLE ${reason}`);
    }
    expect(records).toHaveLength(1);

    await rm(file, { force: true });
    await copyFile(good, file);
    await chmod(file, 0o600);
    clock += 11_000;
    expect((await running.completeDestructions()).destroyed.length).toBeLessThanOrEqual(1);
    expect(await stateOf(site, ben)).toBe("destroyed");
    expect(await opened(running.open(cat))).toBe("text of cat");
    expect(await listedKeys(site)).toEqual([ada, ben].map(({ envelope }) => keyRef(envelope)));
    await expectCopiesMatch(site);
  });

  it.each(
    changes,
  )("is noticed within minutes when nothing is destroyed: %s (%s)", async (_, reason, change) => {
    await change(ledgerFile(site));
    clock += 4 * 60_000;
    expect(await opened(running.open(cat))).toBe("text of cat");
    clock += 61_000;
    expect(await refusal(running.open(cat))).toBe(`ENCRYPTION_UNAVAILABLE ${reason}`);
    expect(await refusal(running.seal({ ...cat, value: "x" }))).toBe(
      `ENCRYPTION_UNAVAILABLE ${reason}`,
    );
    expect(records).toHaveLength(1);
  });

  it("in the database's copy: it is mended before the next key is entered, and that is recorded", async () => {
    await inTransaction(site, async (db) => {
      await db.query("DELETE FROM ekklesia_core_destroyed_key");
      await appendLedgerCopy(db, [forged([], cat)]);
    });
    await deletePerson(site, "ben", running);
    expect((await running.completeDestructions()).destroyed).toEqual([keyRef(ben.envelope)]);
    expect(await opened(running.open(cat))).toBe("text of cat");
    expect(await listedKeys(site)).toEqual([ada, ben].map(({ envelope }) => keyRef(envelope)));
    await expectCopiesMatch(site);
    expect(await alterations(site)).toEqual([{ copy: "database", sequence: 1 }]);
  });

  it("erases what a newer file lists, once it finds that the file is a newer one", async () => {
    // Another host's copy of this installation went on, and its file is put in place here.
    const newer = extendedBy(await ledgerEntries(site), [cat], await sealsOf(site));
    await writeFile(ledgerFile(site), LEDGER_HEADER + formatLedgerLines(newer));
    clock += 5 * 60_000 + 1;
    expect(await opened(running.open(ben))).toBe("text of ben");
    expect(await stateOf(site, cat)).toBe("destroyed");
    expect(await opened(running.open(cat))).toBe("shredded");
    await expectCopiesMatch(site);
  });

  it("says that a key was destroyed only by what it verified, never by what a row says now", async () => {
    const entries = await ledgerEntries(site);
    // Rows of keys go missing: nothing but the ledger can say now what became of them.
    await query(site.database.adminUrl, "DELETE FROM ekklesia_core_key WHERE id = ANY ($1)", [
      [ada, ben].map(({ envelope }) => keyRef(envelope)),
    ]);
    const fresh = await runningService(site);
    const missing = "ENCRYPTION_KEY_MISSING";
    expect(await opened(fresh.open(ada))).toBe("shredded");
    expect(await refusal(fresh.open(ben))).toBe(missing);

    // Now somebody writes that Ben's key was destroyed, in every way that a row can say it.
    await inTransaction(site, (db) => appendLedgerCopy(db, [forged(entries, ben)]));
    expect(await refusal(fresh.open(ben))).toBe(missing);
    await query(site.database.adminUrl, "DELETE FROM ekklesia_core_destroyed_key WHERE seq = 2");
    await query(site.database.adminUrl, "UPDATE ekklesia_core_destroyed_key SET key_id = $1", [
      keyRef(ben.envelope),
    ]);
    expect(await refusal(fresh.open(ben))).toBe(missing);
    // Nor does an empty copy take back what is verified.
    await query(site.database.adminUrl, "DELETE FROM ekklesia_core_destroyed_key");
    expect(await opened(fresh.open(ada))).toBe("shredded");
    // An entry speaks for its own domain only.
    expect(await refusal(fresh.open({ ...ada, domain: notes }))).toBe("INTEGRITY_FAILURE");
    // And so it stays when the next process compares the copies.
    expect(await refusal(site.service().open(ben))).toBe(missing);
    await expectCopiesMatch(site);
  });
});

/**
 * Holds as the registry will keep them (plan task 47): in the database. Placing one asks what it can still
 * keep, which takes the registry's lock.
 */
function holdRegistry(site: Installation) {
  const idOf = (target: DestructionTarget) =>
    target.kind === "subject" ? target.subject.id : target.recordId;
  const holds: HoldCheck = {
    covers: async (db, { target }) => {
      const { rows } = await db.query("SELECT 1 FROM test_hold WHERE id = $1", [idOf(target)]);
      return rows.length > 0;
    },
  };
  /** Places a hold on each target for which there is something to keep, and says what it was told. */
  const placeAll = async (
    by: EncryptionService,
    targets: readonly DestructionTarget[],
    isolation = "READ COMMITTED",
  ): Promise<readonly HoldCoverage[]> => {
    let answers: readonly HoldCoverage[] = [];
    await inTransaction(site, async (db) => {
      await db.query(`SET TRANSACTION ISOLATION LEVEL ${isolation}`);
      answers = await by.holdCoverage(
        db,
        targets.map((target) => ({ domain: contact, target })),
      );
      for (const [index, target] of targets.entries()) {
        if (answers[index] === "what-remains" || answers[index] === "partly") {
          await db.query("INSERT INTO test_hold (id) VALUES ($1) ON CONFLICT DO NOTHING", [
            idOf(target),
          ]);
        }
      }
    });
    return answers;
  };
  const place = async (by: EncryptionService, target: DestructionTarget): Promise<HoldCoverage> => {
    const [answer] = await placeAll(by, [target]);
    return answer as HoldCoverage;
  };
  return {
    create: () =>
      query(
        site.database.ownerUrl,
        "CREATE TABLE test_hold (id text PRIMARY KEY); GRANT ALL ON test_hold TO PUBLIC",
      ),
    holds,
    place,
    placeAll,
    release: (id: string) =>
      query(site.database.runtimeUrl, "DELETE FROM test_hold WHERE id = $1", [id]),
  };
}

describe.sequential("a hold placed while a key is being destroyed (ADR 0168 §3)", () => {
  let site: Installation;
  let registry: ReturnType<typeof holdRegistry>;
  /** The process that places the holds: it has been running, and finishes nothing by itself. */
  let placing: EncryptionService;
  const subject = (id: string): DestructionTarget => ({ kind: "subject", subject: person(id) });
  const place = (target: DestructionTarget) => registry.place(placing, target);

  beforeAll(async () => {
    site = await installation();
    registry = holdRegistry(site);
    await registry.create();
    placing = await runningService(site, { holds: registry.holds });
  }, 120_000);

  it("before it was decided: the hold counts, and nothing was entered", async () => {
    const ada = await keep(site, "ada", personal("ada"));
    const service = await runningService(site, { holds: registry.holds });
    await deletePerson(site, "ada", service);
    expect(await place(subject("ada"))).toBe("what-remains");
    expect(await service.completeDestructions()).toEqual({ destroyed: [], held: 1 });
    expect(await opened(service.open(ada))).toBe("text of ada");
    expect(await listedKeys(site)).toEqual([]);

    await registry.release("ada");
    expect((await service.completeDestructions()).destroyed).toEqual([keyRef(ada.envelope)]);
    // Now that it is done, the hold could keep nothing, and says so, in every process.
    expect(await place(subject("ada"))).toBe("missing");
    expect(await registry.place(service, subject("ada"))).toBe("missing");
  });

  it("after it was decided, before the ledger: the hold is told that it comes too late", async () => {
    const ben = await keep(site, "ben", personal("ben"));
    const record = await keep(site, "ben-1", { kind: "record", subject: person("ben") });
    const cat = await keep(site, "cat", personal("cat"));
    const service = await runningService(site, { holds: registry.holds });
    await deletePerson(site, "ben", service);
    // The ledger's file cannot be written just now.
    await chmod(ledgerFile(site), 0o644);
    expect(await refusal(service.completeDestructions())).toMatch(/^ENCRYPTION_/u);
    // Nor can anyone tell just now what a hold would keep.
    expect(await refusal(place(subject("cat")))).toMatch(/^ENCRYPTION_UNAVAILABLE /u);
    await chmod(ledgerFile(site), 0o600);
    const before = await databaseCopy(site);
    expect(await stateOf(site, ben)).toBe("active");

    expect(await place(subject("ben"))).toBe("too-late");
    expect(await place({ kind: "record", recordId: "ben-1" })).toBe("too-late");
    // Others can still be held, and the same person's data in another domain.
    expect(await place(subject("cat"))).toBe("what-remains");

    // It goes on after a restart as well, and nobody asks again whether it may.
    const never: HoldCheck = {
      covers: async () => {
        throw new Error("The destruction was decided already.");
      },
    };
    const next = site.service({ holds: never });
    expect(await opened(next.open(cat))).toBe("text of cat");
    for (const gone of [ben, record]) expect(await opened(next.open(gone))).toBe("shredded");
    expect(await databaseCopy(site)).toHaveLength(before.length + 2);
    await expectCopiesMatch(site);
    expect(await place(subject("ben"))).toBe("missing");
    expect(await place({ kind: "record", recordId: "ben-1" })).toBe("missing");
  });

  it("after the ledger, when the process was killed before it erased the key: nothing is left to hold", async () => {
    const dan = await keep(site, "dan", personal("dan"));
    await deletePerson(site, "dan");
    await killedAt(site, "LOCK TABLE ekklesia_core_destroyed_key IN SHARE MODE", [], async () =>
      expect((await listedKeys(site)).at(-1)).toBe(keyRef(dan.envelope)),
    );
    expect(await stateOf(site, dan)).toBe("active");
    // Whoever is asked reads the ledger first, finds that entry, and finishes what it says.
    expect(await place(subject("dan"))).toBe("missing");
    expect(await stateOf(site, dan)).toBe("destroyed");
    expect(await opened(site.service({ holds: registry.holds }).open(dan))).toBe("shredded");
  });

  it("when one of a person's records is being destroyed: the hold keeps the rest, and says so", async () => {
    const eve = await keep(site, "eve", personal("eve"));
    const record = await keep(site, "eve-1", { kind: "record", subject: person("eve") });
    const service = await runningService(site, { holds: registry.holds });
    await deletion(site, { kind: "record", recordId: "eve-1" }, service);
    await chmod(ledgerFile(site), 0o644);
    expect(await refusal(service.completeDestructions())).toMatch(/^ENCRYPTION_/u);
    await chmod(ledgerFile(site), 0o600);
    expect(await place(subject("eve"))).toBe("partly");
    await service.completeDestructions();
    expect(await opened(service.open(eve))).toBe("text of eve");
    expect(await opened(service.open(record))).toBe("shredded");
    expect(await refusal(deletePerson(site, "eve", service))).toBe("ENCRYPTION_DESTRUCTION_HELD");
  });

  it("once one of a person's records is gone: only what remains, and each record speaks for itself", async () => {
    const record = (recordId: string): DestructionTarget => ({ kind: "record", recordId });
    const own: KeyScope = { kind: "record", subject: person("hal") };
    const hal = await keep(site, "hal", personal("hal"));
    const gone = await keep(site, "hal-1", own);
    const left = await keep(site, "hal-2", own);
    // This record's text is under the person's own key.
    const under = await keep(site, "hal-3", personal("hal"));
    const targets = [subject("hal"), record("hal-1"), record("hal-2"), record("hal-3")];
    const service = await runningService(site, { holds: registry.holds });
    await deletion(site, record("hal-1"), service);
    expect((await service.completeDestructions()).destroyed).toEqual([keyRef(gone.envelope)]);

    // The answer for the person counts what is there, and says no more. Whoever wants to keep that one
    // record asks for it, and learns that nothing keeps it.
    for (const by of [placing, service, site.service({ holds: registry.holds })]) {
      expect(await registry.placeAll(by, targets)).toEqual([
        "what-remains",
        "missing",
        "what-remains",
        "missing",
      ]);
      expect(await query(site.database.adminUrl, "SELECT id FROM test_hold ORDER BY id")).toEqual(
        expect.not.arrayContaining([{ id: "hal-1" }]),
      );
      for (const id of ["hal", "hal-2"]) await registry.release(id);
    }
    expect(await opened(service.open(gone))).toBe("shredded");
    for (const value of [hal, left, under]) {
      expect(await opened(service.open(value))).toBe(`text of ${value.recordId}`);
    }

    // And when the rest was decided as well, no answer says that anything stays.
    await deletePerson(site, "hal", service);
    await chmod(ledgerFile(site), 0o644);
    expect(await refusal(service.completeDestructions())).toMatch(/^ENCRYPTION_/u);
    await chmod(ledgerFile(site), 0o600);
    expect(await registry.placeAll(service, targets)).toEqual([
      "too-late",
      "missing",
      "too-late",
      "missing",
    ]);
    await service.completeDestructions();
    expect(new Set(await registry.placeAll(service, targets))).toEqual(new Set(["missing"]));
    expect(await reads(site, under)).toBe("shredded");
  });

  it.each([
    ["sees it", "ian", "READ COMMITTED", "too-late"],
    // This one would see the keys as they were before it waited.
    ["is refused", "ivy", "REPEATABLE READ", "ENCRYPTION_INPUT_INVALID"],
  ])("while it is being decided: the hold waits, and then %s", async (_, id, isolation, told) => {
    await keep(site, id, personal(id));
    const stop = stoppable();
    const service = await runningService(site, { holds: registry.holds, opened: stop.opened });
    // It has just read the ledger, so nothing but the holds' lock can make it wait.
    const other = await runningService(site);
    await deletePerson(site, id, service);
    const { reached, release } = stop.at("SET decided_at", { answered: true });
    const finishing = refusal(service.completeDestructions());
    await reached;
    const answered = registry.placeAll(other, [subject(id)], isolation).then(
      ([answer]) => answer,
      (error) => refusal(Promise.reject(error)),
    );
    await expect
      .poll(() =>
        query(
          site.database.adminUrl,
          "SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND classid = $1",
          [HOLD_LOCK_NAMESPACE],
        ),
      )
      .toHaveLength(1);
    // Nothing goes further than the decision.
    await chmod(ledgerFile(site), 0o644);
    release();
    expect(await answered).toBe(told);
    expect(await finishing).toMatch(/^ENCRYPTION_/u);
    await chmod(ledgerFile(site), 0o600);
    await service.completeDestructions();
    expect(await place(subject(id))).toBe("missing");
  });

  it("where no key was ever made: there is nothing that a hold on a key keeps", async () => {
    expect(await place(subject("fay"))).toBe("missing");
    // A deletion that covers no key is decided and completed like any other, and leaves nothing either.
    const service = await runningService(site, { holds: registry.holds });
    await deletePerson(site, "fay", service);
    expect(await service.completeDestructions()).toEqual({ destroyed: [], held: 0 });
    expect(await place(subject("fay"))).toBe("missing");
    // What the church keeps under a shared key has none of its own.
    await keep(site, "shared");
    expect(await place({ kind: "record", recordId: "shared" })).toBe("missing");
    expect(
      await query(site.database.adminUrl, "SELECT id FROM test_hold WHERE id = 'fay'"),
    ).toEqual([]);
  });

  it("refuses to say anything while the ledger cannot be trusted, or for nothing that has a key", async () => {
    await keep(site, "gil", personal("gil"));
    const good = path.join(await privateDirectory(), "good");
    await copyFile(ledgerFile(site), good);
    await rm(ledgerFile(site));
    const starting = site.service({ holds: registry.holds });
    expect(await refusal(registry.place(starting, subject("gil")))).toBe(
      "ENCRYPTION_UNAVAILABLE ledger-missing",
    );
    await copyFile(good, ledgerFile(site));
    await chmod(ledgerFile(site), 0o600);
    expect(await refusal(place(subject("")))).toBe("ENCRYPTION_INPUT_INVALID");
    expect(await place(subject("gil"))).toBe("what-remains");
  });

  it("at the same moment, many times over: never both a hold that counts and a key that is gone", async () => {
    const people = Array.from({ length: 24 }, (_, index) => `race-${index}`);
    const kept = new Map<string, Kept>();
    for (const id of people) kept.set(id, await keep(site, id, personal(id)));
    const services = [
      await runningService(site, { holds: registry.holds }),
      await runningService(site, { holds: registry.holds }),
    ];
    const deleting = await runningService(site);
    for (const id of people) await deletePerson(site, id, deleting);

    const finishing = Promise.all(services.map((service) => service.completeDestructions()));
    const answers = new Map<string, string>();
    // From the last one on, so that the two meet on the way.
    for (const id of [...people].reverse()) answers.set(id, await place(subject(id)));
    await finishing;
    const outcomes = new Set<string>();
    const [service] = services;
    for (const id of people) {
      const read = await opened(service?.open(kept.get(id) as Kept) as Promise<never>);
      outcomes.add(`${answers.get(id)}: ${read === "shredded" ? "destroyed" : "readable"}`);
    }
    expect(outcomes).toContain("what-remains: readable");
    for (const outcome of outcomes) {
      expect(["what-remains: readable", "too-late: destroyed", "missing: destroyed"]).toContain(
        outcome,
      );
    }
    expect(outcomes.size).toBeGreaterThan(1);
  });
});

describe.sequential("a hold placed after a restore (ADR 0168 §3)", () => {
  let site: Installation;
  let registry: ReturnType<typeof holdRegistry>;
  const ada: DestructionTarget = { kind: "subject", subject: person("ada") };

  beforeEach(async () => {
    site = await installation();
    registry = holdRegistry(site);
    await registry.create();
  }, 120_000);

  const starting = () => site.service({ holds: registry.holds });

  it("to before the deletion: the key that came back is erased first, and the hold keeps nothing", async () => {
    const value = await keep(site, "ada", personal("ada"));
    const backup = await backUpDatabase(site);
    await deletePerson(site, "ada");
    await site.service().completeDestructions();
    await backup.restore();
    // In the restored database the key looks like any other.
    expect(await stateOf(site, value)).toBe("active");
    expect(await registry.place(starting(), ada)).toBe("missing");
    expect(await stateOf(site, value)).toBe("destroyed");
  });

  it("to while the deletion waited: the same, whatever the restored database says is undecided", async () => {
    const value = await keep(site, "ada", personal("ada"));
    await deletePerson(site, "ada");
    const backup = await backUpDatabase(site);
    await site.service().completeDestructions();
    await backup.restore();
    expect(await registry.place(starting(), ada)).toBe("missing");
    expect(await reads(site, value)).toBe("shredded");
  });

  it("to while a decided destruction waited: it goes on, and no hold can stop it", async () => {
    const value = await keep(site, "ada", personal("ada"));
    const service = await runningService(site, { holds: registry.holds });
    await deletePerson(site, "ada", service);
    await chmod(ledgerFile(site), 0o644);
    expect(await refusal(service.completeDestructions())).toMatch(/^ENCRYPTION_/u);
    await chmod(ledgerFile(site), 0o600);
    const backup = await backUpDatabase(site);
    await backup.restore();
    expect(await listedKeys(site)).toEqual([]);
    expect(await registry.place(starting(), ada)).toBe("missing");
    expect(await listedKeys(site)).toEqual([keyRef(value.envelope)]);
  });

  it("while the process that is asked runs on: it reads the ledger again before it says anything", async () => {
    const value = await keep(site, "ada", personal("ada"));
    await keep(site, "ben", personal("ben"));
    const backup = await backUpDatabase(site);
    const warm = await runningService(site, { holds: registry.holds });
    expect(await opened(warm.open(value))).toBe("text of ada");
    await deletePerson(site, "ada", warm);
    expect((await warm.completeDestructions()).destroyed).toEqual([keyRef(value.envelope)]);
    // It verified everything a moment ago, and looks again only minutes later by itself.
    await backup.restore();
    expect(await stateOf(site, value)).toBe("active");
    expect(
      await registry.placeAll(warm, [ada, { kind: "subject", subject: person("ben") }]),
    ).toEqual(["missing", "what-remains"]);
    expect(await stateOf(site, value)).toBe("destroyed");
    expect(await opened(warm.open(value))).toBe("shredded");
  });

  it("of one row only, while the process runs on: what the ledger lists is nothing that stays", async () => {
    const own: KeyScope = { kind: "record", subject: person("ada") };
    const text = await keep(site, "ada", personal("ada"));
    const note = await keep(site, "ada-1", own);
    const warm = await runningService(site, { holds: registry.holds });
    await query(
      site.database.adminUrl,
      `CREATE TABLE test_kept AS SELECT * FROM ekklesia_core_key WHERE id = '${keyRef(note.envelope)}'`,
    );
    await deletion(site, { kind: "record", recordId: "ada-1" }, warm);
    await warm.completeDestructions();
    // Both copies of the ledger stay as they are, so nothing about them looks changed.
    await query(site.database.adminUrl, "DELETE FROM ekklesia_core_key WHERE id = $1", [
      keyRef(note.envelope),
    ]);
    await query(site.database.adminUrl, "INSERT INTO ekklesia_core_key SELECT * FROM test_kept");
    expect(await stateOf(site, note)).toBe("active");
    expect(await registry.placeAll(warm, [{ kind: "record", recordId: "ada-1" }, ada])).toEqual([
      "too-late",
      "partly",
    ]);
    // And it is erased again before anything else is read.
    expect(await opened(warm.open(note))).toBe("shredded");
    expect(await stateOf(site, note)).toBe("destroyed");
    expect(await opened(warm.open(text))).toBe("text of ada");
    expect(await registry.placeAll(warm, [{ kind: "record", recordId: "ada-1" }, ada])).toEqual([
      "missing",
      "what-remains",
    ]);
  });

  it("or not at all, when the ledger is lost while the process runs on: it says nothing", async () => {
    await keep(site, "ada", personal("ada"));
    await keep(site, "ben", personal("ben"));
    const warm = await runningService(site, { holds: registry.holds });
    await deletePerson(site, "ben", warm);
    await warm.completeDestructions();
    const good = path.join(await privateDirectory(), "good");
    await copyFile(ledgerFile(site), good);
    await rm(ledgerFile(site));
    expect(await refusal(registry.place(warm, ada))).toBe("ENCRYPTION_UNAVAILABLE ledger-missing");
    expect(await query(site.database.adminUrl, "SELECT id FROM test_hold")).toEqual([]);
    await copyFile(good, ledgerFile(site));
    await chmod(ledgerFile(site), 0o600);
    expect(await registry.place(warm, ada)).toBe("what-remains");
  });

  it("when nothing was destroyed since: the hold is in time", async () => {
    const value = await keep(site, "ada", personal("ada"));
    const backup = await backUpDatabase(site);
    await backup.restore();
    const service = starting();
    expect(await registry.place(service, ada)).toBe("what-remains");
    expect(await refusal(deletePerson(site, "ada", service))).toBe("ENCRYPTION_DESTRUCTION_HELD");
    expect(await opened(service.open(value))).toBe("text of ada");
  });
});
