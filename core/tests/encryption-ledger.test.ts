import { chmod, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encryptionKey } from "../src/encryption/cipher.js";
import { isEncryptionError } from "../src/encryption/errors.js";
import {
  createLedgerFile,
  LEDGER_FILE,
  ledgerFileMark,
  readLedgerFile,
} from "../src/encryption/ledger-file.js";
import {
  formatLedgerHead,
  formatLedgerLines,
  gapEntry,
  isLedgerText,
  LEDGER_GENESIS_HASH,
  LEDGER_HEADER,
  type LedgerEntry,
  type LedgerKeyEntry,
  ledgerHead,
  ledgerSeals,
  nextKeyEntry,
  parseLedger,
  parseLedgerHead,
  parseLedgerLine,
} from "../src/encryption/ledger-format.js";
import {
  acceptLedgerGap,
  compareLedgerCopies,
  type LedgerCopy,
} from "../src/encryption/ledger-reconcile.js";
import { lookupToken, normalizeLookupValue } from "../src/encryption/lookup.js";

const AT = "2026-12-27T01:02:03.456Z";
const seals = ledgerSeals(encryptionKey(Buffer.alloc(32, 7)));
/** Somebody who knows the format, and not the key. */
const strangers = ledgerSeals(encryptionKey(Buffer.alloc(32, 8)));

function keyId(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

/** Entries for keys `from`, `from + 1`, …, going on from `chain`. */
function extended(
  chain: readonly LedgerEntry[],
  count: number,
  from: number,
  by = seals,
): LedgerEntry[] {
  const entries = [...chain];
  for (let index = 0; index < count; index += 1) {
    entries.push(
      nextKeyEntry(
        ledgerHead(entries),
        {
          dataClass: "personal",
          domain: "person.contact",
          keyId: keyId(from + index),
          owner: "module:people",
          purpose: "subject",
        },
        AT,
        by,
      ),
    );
  }
  return entries;
}

const keysOf = (entries: readonly LedgerEntry[]) =>
  entries.flatMap((entry) => (entry.kind === "key" ? [entry.keyId] : []));

describe("the destroyed-key ledger's format (ADR 0081 §9, ADR 0168 §1)", () => {
  const chain = extended([], 3, 1);
  const textOf = (entries: readonly LedgerEntry[]) => LEDGER_HEADER + formatLedgerLines(entries);

  it("is a published format: these exact bytes, for good", () => {
    // A change here breaks every ledger already written. It needs a new version, not a new fixture.
    // Each hash and seal was computed apart from this code, from the format alone.
    expect(LEDGER_HEADER + formatLedgerLines([chain[0] as LedgerEntry])).toBe(
      `ekklesia-destroyed-keys 1\n1 ${AT} key ${keyId(1)} subject module:people person.contact personal ${LEDGER_GENESIS_HASH} f1d54c1be4e3bd84347fe3af5a7db0f2adfbfe23bce9b364fd671ef3f8cece1b 675c4b31ecfbc14398d822f2be05b5708aaf0e9ccabae3ea13838b94ff0c639f\n`,
    );
    const before = { hash: "ab".repeat(32), seq: 4 };
    const gap = gapEntry(before, { hash: "cd".repeat(32), seq: 6 }, AT, seals);
    expect(gap.line).toBe(
      `7 ${AT} gap 5 6 ${"cd".repeat(32)} ${"ab".repeat(32)} a0c379c8365682d1460fe7b89b6b78a066cd848649367e2cef26f9911f48279f d1ca01dd4e26226c36405d7499e5b989ddcc313d3b8af54e59f5290ae07e46b3`,
    );
  });

  it("reads back what it writes, and drops only a last line cut short", () => {
    const text = textOf(chain);
    const whole = { bytes: text.length, entries: chain, state: "verified" };
    expect(parseLedger(text, seals)).toEqual(whole);
    expect(parseLedger(LEDGER_HEADER, seals)).toMatchObject({ entries: [], state: "verified" });
    const cut = `${text}${formatLedgerLines(extended(chain, 1, 9).slice(-1)).slice(0, -1)}`;
    expect(parseLedger(cut, seals)).toEqual(whole);
  });

  it("finds any entry changed, dropped, repeated, or put elsewhere, and keeps those before it", () => {
    const lines = formatLedgerLines(chain).split("\n").slice(0, -1) as [string, string, string];
    const other = formatLedgerLines(extended([], 2, 50)).split("\n")[1] ?? "";
    const broken: Record<string, readonly [content: string[], whole: number]> = {
      changed: [[lines[0], lines[1].replace("personal", "sensitive"), lines[2]], 1],
      dropped: [[lines[0], lines[2]], 1],
      moved: [[lines[1], lines[0], lines[2]], 0],
      "not from the start": [[lines[1], lines[2]], 0],
      repeated: [[lines[0], lines[0], lines[1]], 1],
      "with an empty line": [[lines[0], "", lines[1]], 1],
      "with another entry": [[lines[0], lines[1], other], 2],
      "without its seal": [[lines[0], lines[1].slice(0, -65), lines[2]], 1],
    };
    for (const [what, [content, whole]] of Object.entries(broken)) {
      const text = `${LEDGER_HEADER}${content.join("\n")}\n`;
      expect(parseLedger(text, seals), what).toEqual({
        bytes: textOf(chain.slice(0, whole)).length,
        entries: chain.slice(0, whole),
        state: "damaged",
      });
      expect(isLedgerText(text), what).toBe(false);
    }
    for (const text of ["", "ekklesia-destroyed-keys 2\n", formatLedgerLines(chain)]) {
      expect(parseLedger(text, seals)).toEqual({ bytes: 0, entries: [], state: "damaged" });
    }
    expect(parseLedgerLine("x".repeat(100_000))).toBeUndefined();
  });

  it("tells an entry somebody else wrote from its own, however well it fits", () => {
    const added = textOf(extended(chain, 2, 50, strangers));
    const own = { bytes: textOf(chain).length, entries: chain };
    // Nothing but the seal is wrong with it.
    expect(isLedgerText(added)).toBe(true);
    expect(parseLedger(added, seals)).toEqual({ ...own, state: "altered" });
    // The same for an entry of its own after that one, and for a seal taken from another entry.
    const after = extended(extended(chain, 1, 50, strangers), 1, 60);
    expect(parseLedger(textOf(after), seals)).toEqual({ ...own, state: "altered" });
    const [first, second] = chain as [LedgerEntry, LedgerEntry];
    const moved = textOf([first, second]).replace(second.seal, first.seal);
    expect(parseLedger(moved, seals)).toMatchObject({ entries: [first], state: "altered" });
    expect(parseLedger(textOf(extended([], 3, 1, strangers)), seals)).toMatchObject({
      entries: [],
      state: "altered",
    });
  });

  it("neither seals nor believes anything without its key", () => {
    const none = ledgerSeals(undefined);
    expect([none.usable, seals.usable]).toEqual([false, true]);
    expect(chain.some((entry) => none.verify(entry))).toBe(false);
    expect(() => extended([], 1, 1, none)).toThrow("temporarily unavailable");
  });

  it("goes on after a gap an operator accepted, from its number", () => {
    const gap = gapEntry(ledgerHead(chain), { hash: "cd".repeat(32), seq: 7 }, AT, seals);
    expect(gap).toMatchObject({ missingFrom: 4, missingThrough: 7, seq: 8 });
    const after = extended([...chain, gap], 1, 20);
    expect(after.at(-1)?.seq).toBe(9);
    expect(parseLedger(textOf(after), seals)).toMatchObject({ entries: after, state: "verified" });
    // A break in the numbers without one is damage.
    const broken = [...chain, after.at(-1) as LedgerEntry];
    expect(parseLedger(textOf(broken), seals).state).toBe("damaged");
  });

  it("names a key and its domain, and never whose key it was", () => {
    // The whole line, taken apart: number, time, kind, key, purpose, owner, domain, class, two hashes,
    // and the seal.
    expect(chain[0]?.line.split(" ")).toHaveLength(11);
    expect(Object.keys(chain[0] as object).sort()).toEqual(
      [
        "at",
        "dataClass",
        "domain",
        "hash",
        "keyId",
        "kind",
        "line",
        "owner",
        "previous",
        "purpose",
        "seal",
        "seq",
      ].sort(),
    );
  });

  it("writes a head an operator can keep, and reads only that", () => {
    const head = ledgerHead(chain);
    expect(parseLedgerHead(formatLedgerHead(head))).toEqual(head);
    for (const text of ["", "3", `3:${"a".repeat(63)}`, `0:${head.hash}`, `3:${head.hash} `]) {
      expect(parseLedgerHead(text)).toBeUndefined();
    }
  });
});

describe("comparing the ledger's copies (ADR 0081 §9)", () => {
  const chain = extended([], 5, 1);
  const copy = (
    name: LedgerCopy["name"],
    entries: readonly LedgerEntry[] | "damaged" | "missing" | { altered: readonly LedgerEntry[] },
  ): LedgerCopy =>
    typeof entries === "string"
      ? { entries: [], name, state: entries }
      : "altered" in entries
        ? { entries: entries.altered, name, state: "altered" }
        : { entries, name, state: "verified" };
  const compare = (
    primary: Parameters<typeof copy>[1],
    database: Parameters<typeof copy>[1],
    more: {
      audit?: readonly LedgerEntry[];
      supplied?: Parameters<typeof copy>[1];
      heads?: readonly { seq: number; hash: string }[];
    } = {},
  ) =>
    compareLedgerCopies({
      audit: (more.audit ?? []) as readonly LedgerKeyEntry[],
      copies: [
        copy("primary", primary),
        copy("database", database),
        ...(more.supplied === undefined ? [] : [copy("supplied", more.supplied)]),
      ],
      heads: more.heads ?? [],
    });

  it("goes on with the longest copy when one is behind, or the database's was restored", () => {
    for (const [primary, database] of [
      [chain, chain],
      [chain, chain.slice(0, 2)],
      [chain, []],
      [chain, "damaged"],
      [chain.slice(0, 3), chain],
      [[], chain],
    ] as const) {
      expect(compare(primary, database)).toMatchObject({ chain, problem: undefined });
    }
  });

  it("is not trusted while no copy outside the database can be read", () => {
    for (const state of ["missing", "damaged"] as const) {
      expect(compare(state, chain)).toMatchObject({ chain, problem: "missing" });
      expect(compare(state, []).problem).toBe("missing");
      // A copy an operator gives is one outside the database.
      expect(compare(state, chain.slice(0, 1), { supplied: chain })).toMatchObject({
        chain,
        problem: undefined,
      });
    }
  });

  it("leaves an altered copy out, and never goes on with what follows its own entries", () => {
    // Whoever wrote to the database's copy, or to one an operator gives, stops nothing.
    for (const end of [0, 2, 5]) {
      const altered = { altered: chain.slice(0, end) };
      expect(compare(chain, altered)).toEqual({
        altered: ["database"],
        chain,
        missingThrough: undefined,
        problem: undefined,
        unlisted: [],
      });
      expect(compare(chain, chain, { supplied: altered })).toMatchObject({
        altered: ["supplied"],
        chain,
        problem: undefined,
      });
      // The host's own copy is another matter, even when the database's shows what is missing.
      expect(compare(altered, chain)).toMatchObject({
        altered: ["primary"],
        chain,
        problem: "altered",
      });
      // Until a copy from elsewhere stands in for it.
      expect(compare(altered, chain, { supplied: chain })).toMatchObject({
        altered: ["primary"],
        chain,
        problem: undefined,
      });
    }
    // A destruction that is known and in no copy matters more than who altered one.
    expect(
      compare({ altered: chain.slice(0, 2) }, [], { heads: [ledgerHead(chain)] }).problem,
    ).toBe("behind");
  });

  it("finds a rollback of every copy by the audit's records, a copy given, or a head", () => {
    const old = chain.slice(0, 2);
    // The audit's entries follow on, so nothing is missing and the copies are simply behind.
    expect(compare(old, old, { audit: chain })).toMatchObject({ chain, problem: undefined });
    // Only a later one is known: what is between is not.
    expect(compare(old, old, { audit: chain.slice(4) })).toMatchObject({
      chain: old,
      missingThrough: { seq: 5 },
      problem: "behind",
      unlisted: [{ keyId: keyId(5) }],
    });
    expect(compare(old, old, { heads: [ledgerHead(chain)] })).toMatchObject({
      missingThrough: ledgerHead(chain),
      problem: "behind",
      unlisted: [],
    });
    expect(compare(chain, old, { heads: [ledgerHead(old), ledgerHead(chain)] }).problem).toBe(
      undefined,
    );
  });

  it("finds a fork wherever it shows, and never picks a side", () => {
    const other = extended(chain.slice(0, 2), 2, 90);
    expect(compare(chain, other)).toMatchObject({
      problem: "forked",
      unlisted: [{ keyId: keyId(90) }, { keyId: keyId(91) }],
    });
    expect(compare(other, chain).problem).toBe("forked");
    expect(compare(chain, chain, { audit: other.slice(3) }).problem).toBe("forked");
    expect(compare(chain, chain, { supplied: other }).problem).toBe("forked");
    expect(compare(chain, chain, { heads: [ledgerHead(other)] }).problem).toBe("forked");
    // A file emptied, and started again: a fork too, however short.
    expect(compare(extended([], 1, 70), chain).problem).toBe("forked");
  });

  it("keeps every destruction anything names once an operator accepts what is lost", () => {
    const old = chain.slice(0, 2);
    const behind = compare(old, old, { audit: chain.slice(4) });
    const accepted = acceptLedgerGap(behind, AT, seals);
    expect(accepted.map(({ kind, seq }) => [kind, seq])).toEqual([
      ["key", 1],
      ["key", 2],
      ["gap", 6],
      ["key", 7],
    ]);
    expect(keysOf(accepted)).toEqual([keyId(1), keyId(2), keyId(5)]);
    const text = LEDGER_HEADER + formatLedgerLines(accepted);
    expect(parseLedger(text, seals)).toMatchObject({ entries: accepted, state: "verified" });
    // From then on it is whole: the same audit records, and the head that was lost, no longer object.
    expect(
      compare(accepted, accepted, { audit: chain.slice(4), heads: [ledgerHead(chain)] }),
    ).toMatchObject({ chain: accepted, problem: undefined });
    // An older copy of before is a shorter one, and the lost part, found after all, is not forgotten.
    expect(compare(accepted, old).problem).toBeUndefined();

    const other = extended(old, 2, 90);
    const forked = acceptLedgerGap(compare(chain, other), AT, seals);
    expect(new Set(keysOf(forked))).toEqual(new Set([1, 2, 3, 4, 5, 90, 91].map(keyId)));
    expect(compare(forked, forked, { audit: other.slice(3) }).problem).toBeUndefined();
  });
});

describe("the ledger's file", () => {
  const directories: string[] = [];
  const chain = extended([], 3, 1);
  const present = (entries: readonly LedgerEntry[]) => ({
    state: "present",
    text: LEDGER_HEADER + formatLedgerLines(entries),
  });

  async function directory(): Promise<string> {
    const made = await mkdtemp(path.join(tmpdir(), "ekklesia-ledger-"));
    await chmod(made, 0o700);
    directories.push(made);
    return made;
  }

  afterEach(async () => {
    for (const made of directories.splice(0)) await rm(made, { force: true, recursive: true });
  });

  it("only grows, private to its user, and is never deleted when it is replaced", async () => {
    const at = await directory();
    const file = createLedgerFile(at);
    expect(await file.read()).toEqual({ state: "missing" });
    let mark = await file.replace([], new Date(AT));
    expect((await stat(path.join(at, LEDGER_FILE))).mode & 0o777).toBe(0o600);
    mark = await file.append(mark, chain.slice(0, 2));
    mark = await file.append(mark, chain.slice(2));
    expect(await file.read()).toEqual(present(chain));
    expect(mark).toEqual(ledgerFileMark(present(chain).text));
    expect(await readdir(at)).toEqual([LEDGER_FILE]);

    const before = await readFile(path.join(at, LEDGER_FILE), "utf8");
    await file.replace(chain.slice(0, 1), new Date(AT));
    const kept = (await readdir(at)).find((name) => name.endsWith(".kept")) as string;
    expect(kept).toMatch(/^destroyed-keys-20261227T010203Z-[0-9a-f]{4}\.kept$/u);
    expect(await readFile(path.join(at, kept), "utf8")).toBe(before);
    expect(await readdir(at)).toHaveLength(2);
  });

  it("writes over a line that was cut short, and never over a whole one", async () => {
    const at = await directory();
    const file = createLedgerFile(at);
    const whole = await file.replace(chain.slice(0, 2), new Date(AT));
    const text = await readFile(path.join(at, LEDGER_FILE), "utf8");
    await writeFile(path.join(at, LEDGER_FILE), `${text}${chain[2]?.line.slice(0, 40)}`);
    const cut = await file.read();
    expect(cut).toEqual({ state: "present", text: text + chain[2]?.line.slice(0, 40) });
    expect(ledgerFileMark(present(chain).text, whole.bytes)).toEqual(whole);
    await file.append(whole, chain.slice(2));
    expect(await file.read()).toEqual(present(chain));
  });

  it("writes nothing after what changed since it was verified, whatever its length", async () => {
    const at = await directory();
    const file = createLedgerFile(at);
    const name = path.join(at, LEDGER_FILE);
    const verified = await file.replace(chain.slice(0, 2), new Date(AT));
    const text = await readFile(name, "utf8");
    for (const changed of [
      // One character, in an entry that is not the last one.
      text.replace(/ key ([0-9a-f])/u, (_, digit) => ` key ${digit === "0" ? "1" : "0"}`),
      text.slice(0, -1),
      "",
    ]) {
      await writeFile(name, changed);
      await expect(file.append(verified, chain.slice(2))).rejects.toMatchObject({
        code: "ENCRYPTION_LEDGER_CHANGED",
      });
      expect(await readFile(name, "utf8")).toBe(changed);
    }
    await writeFile(name, text);
    await file.append(verified, chain.slice(2));
    expect(await file.read()).toEqual(present(chain));
  });

  it("refuses a file others could have written, and reads any an operator gives", async () => {
    const at = await directory();
    const file = createLedgerFile(at);
    const name = path.join(at, LEDGER_FILE);
    await file.replace(chain, new Date(AT));
    const text = await readFile(name, "utf8");
    // Any content is only read here. One no ledger can have never comes back as one.
    await writeFile(name, Buffer.from([0xff, 0xfe, 0x00]));
    expect(await file.read()).toEqual({ state: "present", text: "\u00ff\u00fe\u0000" });
    await writeFile(name, text);
    await chmod(name, 0o644);
    await expect(file.read()).rejects.toMatchObject({ code: "ENCRYPTION_LEDGER_UNSAFE" });
    await expect(file.append(ledgerFileMark(text), [])).rejects.toMatchObject({
      code: "ENCRYPTION_LEDGER_UNSAFE",
    });
    // A copy an operator gives may be anyone's: its seals are what vouch for it.
    expect(await readLedgerFile(name, { any: true })).toEqual(present(chain));
    await rm(name);
    await symlink("/dev/null", name);
    await expect(file.read()).rejects.toMatchObject({ code: "ENCRYPTION_LEDGER_UNSAFE" });
    await expect(readLedgerFile(at, { any: true })).rejects.toMatchObject({
      code: "ENCRYPTION_LEDGER_UNSAFE",
    });
  });
});

describe("lookup tokens (ADR 0081 §5)", () => {
  const key = encryptionKey(Buffer.alloc(32, 3));
  const place = { field: "email", owner: "module:people" };

  it("is a published format: these exact bytes, for good", () => {
    expect(lookupToken(key, keyId(1), place, "ada@example.org")).toBe(
      `ekt1.${keyId(1)}.WmYWRcrTUPWxte5mY_kwQQh-_Vy1qvg8j3yUVljh9jc`,
    );
  });

  it("differs by owner, field, key, and value", () => {
    const token = lookupToken(key, keyId(1), place, "ada@example.org");
    const others = [
      lookupToken(key, keyId(1), { ...place, field: "phone" }, "ada@example.org"),
      lookupToken(key, keyId(1), { ...place, owner: "module:roster" }, "ada@example.org"),
      lookupToken(encryptionKey(Buffer.alloc(32, 4)), keyId(1), place, "ada@example.org"),
      lookupToken(key, keyId(1), place, "ada@example.com"),
    ];
    expect(new Set([token, ...others]).size).toBe(5);
  });

  it("compares spellings of one value as equal, and nothing else", () => {
    for (const spelling of [" Ada@Example.org", "ADA@EXAMPLE.ORG\n", "ａda@example.org"]) {
      expect(normalizeLookupValue(spelling)).toBe("ada@example.org");
    }
    // One letter, written as one character or as two.
    expect(normalizeLookupValue("Zoe\u0308")).toBe(normalizeLookupValue("ZO\u00cb"));
    expect(normalizeLookupValue("zoe")).not.toBe(normalizeLookupValue("zoë"));
    for (const value of ["", "  \n", "x".repeat(1_001), "\ud800", 5, undefined]) {
      let caught: unknown;
      try {
        normalizeLookupValue(value);
      } catch (error) {
        caught = error;
      }
      expect(isEncryptionError(caught, "ENCRYPTION_INPUT_INVALID")).toBe(true);
    }
  });
});
