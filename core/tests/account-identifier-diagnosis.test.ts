import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import {
  AccountIdentifierDiagnosisError,
  LOCALE_DEPENDENT_CAPTURE_FUNCTIONS,
  readAccountIdentifierDiagnosis,
} from "../src/account/identifier-diagnosis.js";
import { EXPECTED_EVENT_LOG_FUNCTIONS } from "../src/audit/integrity.js";

/** What the current release expects of a capture function, as `pg_proc` would answer for it. */
const expectedDigest = (name: string): string =>
  EXPECTED_EVENT_LOG_FUNCTIONS.find((entry) => entry.signature === `${name}()`)?.sha256 ?? "";

/** The released, locale-dependent capture functions, as `pg_proc` would answer for them. */
const RELEASED_CAPTURE = Object.entries(LOCALE_DEPENDENT_CAPTURE_FUNCTIONS).map(
  ([name, digest]) => ({
    digest,
    name,
  }),
);

/**
 * A pool whose one client answers each statement Doctor runs, and keeps every statement it ran. The
 * database's own whitespace test is stood in for by `spaceAtEnd` (U+0020 at an end, as every locale
 * measured classifies it), and the deployed capture functions by `capture`.
 */
function fakePool(
  encoding: string,
  ids: readonly string[] = [],
  capture: readonly { name: string; digest: string }[] = RELEASED_CAPTURE,
  spaceAtEnd: (id: string) => boolean = (id) => id.startsWith(" ") || id.endsWith(" "),
) {
  const issued: string[] = [];
  let released = 0;
  const pool = {
    connect: async () => ({
      query: async (text: string, values?: unknown[]) => {
        issued.push(text);
        if (text.includes("pg_encoding_to_char")) return { rows: [{ encoding }] };
        if (text.includes("to_regclass")) return { rows: [{ installed: true }] };
        if (text.includes("pg_proc")) return { rows: capture };
        if (text.includes("ekklesia_core_user")) {
          const after = values?.[0] as string | null;
          const sorted = [...ids].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
          const page = sorted
            .filter(
              (id) => after === null || Buffer.compare(Buffer.from(id), Buffer.from(after)) > 0,
            )
            .slice(0, 1000);
          return { rows: page.map((id) => ({ id, space_at_end: spaceAtEnd(id) })) };
        }
        return { rows: [] };
      },
      release: () => {
        released += 1;
      },
    }),
  } as unknown as Pool;
  return { issued, pool, released: () => released };
}

describe("the early identifier diagnosis reads identifiers only from a UTF-8 database (ADR 0100, step 273a)", () => {
  it("reads the encoding, and nothing else, when the database isn't UTF-8", async () => {
    for (const encoding of ["SQL_ASCII", "LATIN1", "WIN1252"]) {
      const fake = fakePool(encoding, ["a", `${String.fromCharCode(0xa0)}a`]);
      expect(await readAccountIdentifierDiagnosis(fake.pool)).toEqual({
        encoding,
        scan: "not-utf8",
      });
      expect(fake.issued.some((text) => /to_regclass|ekklesia_core_user/u.test(text))).toBe(false);
      expect(fake.issued.at(-1)).toBe("ROLLBACK");
      expect(fake.released()).toBe(1);
    }
  });

  it("counts every Account in a UTF-8 database, by kind, the kinds overlapping (ADR 0100, steps 273b and 273d)", async () => {
    const nbsp = String.fromCharCode(0xa0);
    const fake = fakePool("UTF8", [
      "a",
      `${nbsp}a`, // valid; a module built before 273b trims it; outside the creation rule; confusable with a
      String.fromCodePoint(0x1f464).repeat(65), // valid; one built before 273b refuses it
      "a".repeat(129), // outside the contract: only a row from before migration 0013
      ".", // valid; outside the creation rule
      "A", // confusable with a, by lowercasing
      "a ", // valid; the capture refuses it (U+0020 at an end); confusable with a
      "Xq7Rk2mTz9LwB4nVp8sYc3dHf6gJh1aE", // generated: no finding
    ]);
    expect(await readAccountIdentifierDiagnosis(fake.pool)).toEqual({
      accounts: 8,
      capture: { functions: ["status", "account"], refused: 1, state: "counted" },
      confusable: { accounts: 4, counted: true, groups: 1 },
      encoding: "UTF8",
      olderModulesMishandle: 3,
      outsideContract: 1,
      outsideCreationRule: 4,
      scan: "complete",
    });
    // Only identifiers and the database's whitespace answer are read; never another column.
    const pageQueries = fake.issued.filter(
      (text) => text.includes("ekklesia_core_user") && !text.includes("to_regclass"),
    );
    for (const text of pageQueries) {
      expect(text).toMatch(/^\s*SELECT id,/u);
      expect(text).not.toMatch(/name|email/u);
    }
  });

  it("reads the capture finding from the deployed functions: released, replaced as expected, or unknown (ADR 0100, step 273d)", async () => {
    const ids = ["a ", "b"];
    // A digest neither released nor expected: unknown.
    const replaced = RELEASED_CAPTURE.map(({ name }) => ({ digest: "f".repeat(64), name }));
    const unknown = (await readAccountIdentifierDiagnosis(
      fakePool("UTF8", ids, replaced).pool,
    )) as {
      capture: unknown;
    };
    expect(unknown.capture).toEqual({ state: "not-established" });
    const absent = (await readAccountIdentifierDiagnosis(fakePool("UTF8", ids, []).pool)) as {
      capture: unknown;
    };
    expect(absent.capture).toEqual({ state: "not-applicable" });
    // Only the account-status function still the released one: counted, for deactivation only.
    const statusOnly = (await readAccountIdentifierDiagnosis(
      fakePool("UTF8", ids, [
        RELEASED_CAPTURE.find((f) => f.name.endsWith("account_status")) as never,
      ]).pool,
    )) as { capture: unknown };
    expect(statusOnly.capture).toEqual({ functions: ["status"], refused: 1, state: "counted" });
    // A duplicate, or a digest the release doesn't expect, can't be read as anything.
    const duplicate = (await readAccountIdentifierDiagnosis(
      fakePool("UTF8", ids, [...RELEASED_CAPTURE, RELEASED_CAPTURE[0] as never]).pool,
    )) as { capture: unknown };
    expect(duplicate.capture).toEqual({ state: "not-established" });
  });

  it("keeps the released, locale-dependent digests frozen, apart from the corrected ones the release expects (ADR 0100, step 273e)", () => {
    // Migration 0024 replaced both functions, so the release expects new digests. The frozen ones stay
    // exactly what migrations 0013 and 0019 created (the integration suite computes them from a
    // database migrated through 0023), so the finding recognizes the old functions and only them.
    expect(LOCALE_DEPENDENT_CAPTURE_FUNCTIONS).toEqual({
      ekklesia_core_event_capture_account_status:
        "e59a3ffb7649f2a1441aad33cf6c429fa153813ebdb40b3a8db376fa03b28a3c",
      ekklesia_core_event_capture_user:
        "a9b5a91cb6969ffda0ac39646dc196d392682910803532b49fe6fc3a6189aac3",
    });
    for (const [name, digest] of Object.entries(LOCALE_DEPENDENT_CAPTURE_FUNCTIONS)) {
      const expected = EXPECTED_EVENT_LOG_FUNCTIONS.find(
        (entry) => entry.signature === `${name}()`,
      )?.sha256;
      expect(expected, name).toMatch(/^[0-9a-f]{64}$/u);
      expect(expected, name).not.toBe(digest);
    }
  });

  it("reads each transition state of migration 0024's replacement exactly, never as zero when unknown (ADR 0100, step 273e)", async () => {
    const ids = ["a ", "b"];
    const released = (name: string) =>
      RELEASED_CAPTURE.find((entry) => entry.name === name) as { name: string; digest: string };
    const corrected = (name: string) => ({ digest: expectedDigest(name), name });
    const user = "ekklesia_core_event_capture_user";
    const status = "ekklesia_core_event_capture_account_status";
    const read = async (capture: readonly { name: string; digest: string }[]) =>
      (
        (await readAccountIdentifierDiagnosis(fakePool("UTF8", ids, capture).pool)) as {
          capture: unknown;
        }
      ).capture;

    // Both as released (before 0024): counted, both operations' sets.
    expect(await read([released(status), released(user)])).toEqual({
      functions: ["status", "account"],
      refused: 1,
      state: "counted",
    });
    // Both corrected (0024 applied): the finding retires.
    expect(await read([corrected(status), corrected(user)])).toEqual({ state: "not-applicable" });
    // One of each: only the remaining released one's operations.
    expect(await read([corrected(status), released(user)])).toEqual({
      functions: ["account"],
      refused: 1,
      state: "counted",
    });
    expect(await read([released(status), corrected(user)])).toEqual({
      functions: ["status"],
      refused: 1,
      state: "counted",
    });
    // An unexpected function: unknown, whatever the other is.
    for (const other of [released(status), corrected(status)]) {
      expect(await read([other, { digest: "0".repeat(64), name: user }])).toEqual({
        state: "not-established",
      });
    }
    // A missing function refuses nothing; the other still decides (integrity reports the absence).
    expect(await read([corrected(status)])).toEqual({ state: "not-applicable" });
    expect(await read([released(user)])).toEqual({
      functions: ["account"],
      refused: 1,
      state: "counted",
    });
  });

  it("reads every Account across pages, and groups a pair split by a page boundary", async () => {
    const filler = Array.from({ length: 1500 }, (_, index) => `p${String(index).padStart(4, "0")}`);
    // `P1200` sorts before every `p…` in byte order, on the first page; `p1200` lands on the second.
    const fake = fakePool("UTF8", [...filler, "P1200"]);
    const diagnosis = (await readAccountIdentifierDiagnosis(fake.pool)) as {
      accounts: number;
      confusable: unknown;
    };
    expect(diagnosis.accounts).toBe(1501);
    expect(diagnosis.confusable).toEqual({ accounts: 2, counted: true, groups: 1 });
    expect(fake.issued.filter((text) => /LIMIT 1000/u.test(text))).toHaveLength(2);
  });

  it("says confusable groups weren't counted past its bound, and keeps every other count complete", async () => {
    const fake = fakePool("UTF8", ["a", "A", " a", "b ", "c"]);
    const diagnosis = await readAccountIdentifierDiagnosis(fake.pool, { confusableLimit: 4 });
    expect(diagnosis).toMatchObject({
      accounts: 5,
      capture: { refused: 2, state: "counted" },
      confusable: { counted: false, limit: 4 },
      outsideCreationRule: 2,
    });
  });

  it("fails closed, sanitized, when the encoding can't be read", async () => {
    const pool = {
      connect: async () => ({
        query: async () => ({ rows: [] }),
        release: () => undefined,
      }),
    } as unknown as Pool;
    await expect(readAccountIdentifierDiagnosis(pool)).rejects.toBeInstanceOf(
      AccountIdentifierDiagnosisError,
    );
  });
});
