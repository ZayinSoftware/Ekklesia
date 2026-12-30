import { randomUUID } from "node:crypto";
import { chmod, copyFile, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { recordEncryptionKeyDestroyed } from "../src/encryption/audit.js";
import { encryptionKey } from "../src/encryption/cipher.js";
import { DESTRUCTION_DOMAIN, LEDGER_FIELD } from "../src/encryption/destruction-seal.js";
import type { HoldCheck } from "../src/encryption/index.js";
import {
  formatLedgerLines,
  LEDGER_HEADER,
  type LedgerEntry,
  type LedgerKeyEntry,
  ledgerHead,
  ledgerSeals,
  nextKeyEntry,
} from "../src/encryption/ledger-format.js";
import {
  appendLedgerCopy,
  type DestructionTarget,
  isDestructionDecided,
} from "../src/encryption/ledger-store.js";
import { type EncryptionQueryable, inKeyTransaction } from "../src/encryption/store.js";
import {
  contact,
  databaseCopy,
  deletePerson,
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
  person,
  personal,
  reads,
  runningService,
  sealsOf,
  stateOf,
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

/** An entry for `value`'s key, by somebody who can write to a copy and knows the format, but holds
 * no key of this installation's. It follows on from `entries` in every other way. */
function forged(entries: readonly LedgerEntry[], value: Kept): LedgerKeyEntry {
  return nextKeyEntry(
    ledgerHead(entries),
    {
      dataClass: "personal",
      domain: "person.contact",
      keyId: keyRef(value.envelope),
      owner: "module:people",
      purpose: "subject",
    },
    AT,
    ledgerSeals(encryptionKey(Buffer.alloc(32, 9))),
  );
}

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

/**
 * Holds as the registry will keep them (plan task 47): in the database, under one lock. Placing one asks,
 * under that lock, whether the destruction was decided.
 */
type Placing = "placed" | "too late" | "nothing left";

function holdRegistry(site: Installation) {
  const lock = (db: EncryptionQueryable) => db.query("SELECT pg_advisory_xact_lock(47)");
  const idOf = (target: DestructionTarget) =>
    target.kind === "subject" ? target.subject.id : target.recordId;
  const holds: HoldCheck = {
    covers: async (db, { target }) => {
      await lock(db);
      const { rows } = await db.query("SELECT 1 FROM test_hold WHERE id = $1", [idOf(target)]);
      return rows.length > 0;
    },
  };
  /** `keyId` is the key of what is to be held, for a registry that looks whether it is still there. */
  const place = async (target: DestructionTarget, keyId?: string): Promise<Placing> => {
    let answer: Placing = "too late";
    await inTransaction(site, async (db) => {
      await lock(db);
      const gone = "SELECT 1 FROM ekklesia_core_key WHERE id = $1 AND state = 'destroyed'";
      if (keyId !== undefined && (await db.query(gone, [keyId])).rows.length > 0) {
        answer = "nothing left";
      } else if (!(await isDestructionDecided(db, { domain: contact, target }))) {
        await db.query("INSERT INTO test_hold (id) VALUES ($1)", [idOf(target)]);
        answer = "placed";
      }
    });
    return answer;
  };
  return {
    create: () =>
      query(
        site.database.ownerUrl,
        "CREATE TABLE test_hold (id text PRIMARY KEY); GRANT ALL ON test_hold TO PUBLIC",
      ),
    holds,
    place,
    release: (id: string) =>
      query(site.database.runtimeUrl, "DELETE FROM test_hold WHERE id = $1", [id]),
  };
}

describe.sequential("a hold placed while a key is being destroyed (ADR 0168 §3)", () => {
  let site: Installation;
  let registry: ReturnType<typeof holdRegistry>;
  const subject = (id: string): DestructionTarget => ({ kind: "subject", subject: person(id) });

  beforeAll(async () => {
    site = await installation();
    registry = holdRegistry(site);
    await registry.create();
  }, 120_000);

  it("before it was decided: the hold counts, and nothing was entered", async () => {
    const ada = await keep(site, "ada", personal("ada"));
    const service = await runningService(site, { holds: registry.holds });
    await deletePerson(site, "ada", service);
    expect(await registry.place(subject("ada"))).toBe("placed");
    expect(await service.completeDestructions()).toEqual({ destroyed: [], held: 1 });
    expect(await opened(service.open(ada))).toBe("text of ada");
    expect(await listedKeys(site)).toEqual([]);

    await registry.release("ada");
    expect((await service.completeDestructions()).destroyed).toEqual([keyRef(ada.envelope)]);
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
    const before = await databaseCopy(site);
    expect(await stateOf(site, ben)).toBe("active");

    expect(await registry.place(subject("ben"))).toBe("too late");
    expect(await registry.place({ kind: "record", recordId: "ben-1" })).toBe("too late");
    // Others can still be held, and the same person's data in another domain.
    expect(await registry.place(subject("cat"))).toBe("placed");

    await chmod(ledgerFile(site), 0o600);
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
  });

  it("after the ledger, when the process was killed before it erased the key: too late as well", async () => {
    const dan = await keep(site, "dan", personal("dan"));
    await deletePerson(site, "dan");
    await killedAt(site, "LOCK TABLE ekklesia_core_destroyed_key IN SHARE MODE", [], async () =>
      expect((await listedKeys(site)).at(-1)).toBe(keyRef(dan.envelope)),
    );
    expect(await stateOf(site, dan)).toBe("active");
    expect(await registry.place(subject("dan"))).toBe("too late");
    expect(await opened(site.service({ holds: registry.holds }).open(dan))).toBe("shredded");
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
    for (const id of [...people].reverse()) {
      const value = kept.get(id) as Kept;
      answers.set(id, await registry.place(subject(id), keyRef(value.envelope)));
    }
    await finishing;
    const outcomes = new Set<string>();
    const [service] = services;
    for (const id of people) {
      const read = await opened(service?.open(kept.get(id) as Kept) as Promise<never>);
      outcomes.add(`${answers.get(id)}: ${read === "shredded" ? "destroyed" : "readable"}`);
    }
    expect(outcomes).toContain("placed: readable");
    for (const outcome of outcomes) {
      expect(["placed: readable", "too late: destroyed", "nothing left: destroyed"]).toContain(
        outcome,
      );
    }
    expect(outcomes.size).toBeGreaterThan(1);
  });
});
