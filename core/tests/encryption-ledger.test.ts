import { chmod, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encryptionKey } from "../src/encryption/cipher.js";
import { isEncryptionError } from "../src/encryption/errors.js";
import { createLedgerFile, LEDGER_FILE, readLedgerFile } from "../src/encryption/ledger-file.js";
import {
  formatLedgerHead,
  formatLedgerLines,
  gapEntry,
  LEDGER_GENESIS_HASH,
  LEDGER_HEADER,
  type LedgerEntry,
  type LedgerKeyEntry,
  ledgerHead,
  nextKeyEntry,
  parseLedger,
  parseLedgerHead,
  parseLedgerLine,
  verifyLedgerChain,
} from "../src/encryption/ledger-format.js";
import {
  acceptLedgerGap,
  compareLedgerCopies,
  type LedgerCopy,
} from "../src/encryption/ledger-reconcile.js";
import { lookupToken, normalizeLookupValue } from "../src/encryption/lookup.js";

const AT = "2026-12-27T01:02:03.456Z";

function keyId(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

/** Entries for keys `from`, `from + 1`, …, going on from `chain`. */
function extended(chain: readonly LedgerEntry[], count: number, from: number): LedgerEntry[] {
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
      ),
    );
  }
  return entries;
}

const keysOf = (entries: readonly LedgerEntry[]) =>
  entries.flatMap((entry) => (entry.kind === "key" ? [entry.keyId] : []));

describe("the destroyed-key ledger's format (ADR 0081 §9)", () => {
  const chain = extended([], 3, 1);

  it("is a published format: these exact bytes, for good", () => {
    // A change here breaks every ledger already written. It needs a new version, not a new fixture.
    // Each hash was computed apart from this code, from the format alone.
    expect(LEDGER_HEADER + formatLedgerLines([chain[0] as LedgerEntry])).toBe(
      `ekklesia-destroyed-keys 1\n1 ${AT} key ${keyId(1)} subject module:people person.contact personal ${LEDGER_GENESIS_HASH} f1d54c1be4e3bd84347fe3af5a7db0f2adfbfe23bce9b364fd671ef3f8cece1b\n`,
    );
    const gap = gapEntry({ hash: "ab".repeat(32), seq: 4 }, { hash: "cd".repeat(32), seq: 6 }, AT);
    expect(gap.line).toBe(
      `7 ${AT} gap 5 6 ${"cd".repeat(32)} ${"ab".repeat(32)} a0c379c8365682d1460fe7b89b6b78a066cd848649367e2cef26f9911f48279f`,
    );
  });

  it("reads back what it writes, and drops only a last line cut short", () => {
    const text = LEDGER_HEADER + formatLedgerLines(chain);
    expect(parseLedger(text)).toEqual({ bytes: text.length, entries: chain });
    expect(parseLedger(LEDGER_HEADER).entries).toEqual([]);
    const cut = `${text}${formatLedgerLines(extended(chain, 1, 9).slice(-1)).slice(0, -1)}`;
    expect(parseLedger(cut)).toEqual({ bytes: text.length, entries: chain });
  });

  it("finds any entry changed, dropped, repeated, or put elsewhere", () => {
    const lines = formatLedgerLines(chain).split("\n").slice(0, -1) as [string, string, string];
    const broken: Record<string, string[]> = {
      changed: [lines[0], lines[1].replace("personal", "sensitive"), lines[2]],
      dropped: [lines[0], lines[2]],
      moved: [lines[1], lines[0], lines[2]],
      "not from the start": [lines[1], lines[2]],
      repeated: [lines[0], lines[0], lines[1]],
      "with an empty line": [lines[0], "", lines[1]],
      "with another entry": [lines[0], formatLedgerLines(extended([], 2, 50)).split("\n")[1] ?? ""],
    };
    for (const [what, content] of Object.entries(broken)) {
      expect(() => parseLedger(`${LEDGER_HEADER}${content.join("\n")}\n`), what).toThrow(
        "A copy of the destroyed-key ledger is damaged.",
      );
    }
    for (const text of ["", "ekklesia-destroyed-keys 2\n", formatLedgerLines(chain)]) {
      expect(() => parseLedger(text)).toThrow();
    }
    expect(() => parseLedgerLine("x".repeat(100_000))).toThrow();
  });

  it("goes on after a gap an operator accepted, from its number", () => {
    const gap = gapEntry(ledgerHead(chain), { hash: "cd".repeat(32), seq: 7 }, AT);
    expect(gap).toMatchObject({ missingFrom: 4, missingThrough: 7, seq: 8 });
    const after = extended([...chain, gap], 1, 20);
    expect(after.at(-1)?.seq).toBe(9);
    expect(parseLedger(LEDGER_HEADER + formatLedgerLines(after)).entries).toEqual(after);
    // A break in the numbers without one is damage.
    expect(() => verifyLedgerChain([...chain, after.at(-1) as LedgerEntry])).toThrow();
  });

  it("names a key and its domain, and never whose key it was", () => {
    // The whole line, taken apart: number, time, kind, key, purpose, owner, domain, class, two hashes.
    expect(chain[0]?.line.split(" ")).toHaveLength(10);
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
    entries: readonly LedgerEntry[] | "damaged" | "missing",
  ): LedgerCopy =>
    typeof entries === "string"
      ? { entries: [], name, state: entries }
      : { entries, name, state: "verified" };
  const compare = (
    primary: Parameters<typeof copy>[1],
    database: Parameters<typeof copy>[1],
    more: {
      audit?: readonly LedgerEntry[];
      supplied?: readonly LedgerEntry[];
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
    const accepted = acceptLedgerGap(behind, AT);
    expect(accepted.map(({ kind, seq }) => [kind, seq])).toEqual([
      ["key", 1],
      ["key", 2],
      ["gap", 6],
      ["key", 7],
    ]);
    expect(keysOf(accepted)).toEqual([keyId(1), keyId(2), keyId(5)]);
    expect(verifyLedgerChain(accepted)).toEqual(accepted);
    // From then on it is whole: the same audit records, and the head that was lost, no longer object.
    expect(
      compare(accepted, accepted, { audit: chain.slice(4), heads: [ledgerHead(chain)] }),
    ).toMatchObject({ chain: accepted, problem: undefined });
    // An older copy of before is a shorter one, and the lost part, found after all, is not forgotten.
    expect(compare(accepted, old).problem).toBeUndefined();

    const other = extended(old, 2, 90);
    const forked = acceptLedgerGap(compare(chain, other), AT);
    expect(new Set(keysOf(forked))).toEqual(new Set([1, 2, 3, 4, 5, 90, 91].map(keyId)));
    expect(compare(forked, forked, { audit: other.slice(3) }).problem).toBeUndefined();
  });
});

describe("the ledger's file", () => {
  const directories: string[] = [];
  const chain = extended([], 3, 1);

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
    expect(await file.size()).toBeUndefined();
    let bytes = await file.replace([], new Date(AT));
    expect((await stat(path.join(at, LEDGER_FILE))).mode & 0o777).toBe(0o600);
    bytes = await file.append(bytes, chain.slice(0, 2));
    bytes = await file.append(bytes, chain.slice(2));
    expect(await file.read()).toEqual({ bytes, entries: chain, size: bytes, state: "verified" });
    expect(await file.size()).toBe(bytes);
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
    const read = await file.read();
    expect(read).toMatchObject({ bytes: whole, size: whole + 40, state: "verified" });
    await file.append(whole, chain.slice(2));
    expect(await file.read()).toMatchObject({ entries: chain });
  });

  it("tells a damaged file from a missing one, and refuses one others could have written", async () => {
    const at = await directory();
    const file = createLedgerFile(at);
    const name = path.join(at, LEDGER_FILE);
    await file.replace(chain, new Date(AT));
    const text = await readFile(name, "utf8");
    for (const content of ["", text.replace("personal", "sensitive"), text.slice(30)]) {
      await writeFile(name, content);
      expect(await file.read()).toEqual({ state: "damaged" });
    }
    await writeFile(name, text);
    await chmod(name, 0o644);
    await expect(file.read()).rejects.toMatchObject({ code: "ENCRYPTION_LEDGER_UNSAFE" });
    await expect(file.append(text.length, [])).rejects.toMatchObject({
      code: "ENCRYPTION_LEDGER_UNSAFE",
    });
    // A copy an operator gives may be anyone's: its chain is what vouches for it.
    expect(await readLedgerFile(name, { any: true })).toMatchObject({ entries: chain });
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
