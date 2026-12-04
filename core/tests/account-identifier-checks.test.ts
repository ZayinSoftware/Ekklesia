import { describe, expect, it } from "vitest";
import {
  accountIdentifierChecks,
  skippedAccountIdentifierChecks,
  unavailableAccountIdentifierChecks,
} from "../src/diagnostics/account-identifier-checks.js";

const byId = (checks: ReturnType<typeof accountIdentifierChecks>) =>
  Object.fromEntries(checks.map((check) => [check.id, check]));

/** A complete scan with no finding, to override field by field. */
const clean = {
  accounts: 3,
  capture: { functions: ["account", "status"], refused: 0, state: "counted" },
  confusable: { accounts: 0, counted: true, groups: 0 },
  encoding: "UTF8",
  olderModulesMishandle: 0,
  outsideContract: 0,
  outsideCreationRule: 0,
  scan: "complete",
} as const;
const identifiers = (overrides: Record<string, unknown>) =>
  byId(accountIdentifierChecks({ ...clean, ...overrides } as never))["accounts.identifiers"];

describe("Doctor's Account identifier checks (ADR 0100 §7, steps 273a, 273b, 273d, and 273e)", () => {
  it("passes a UTF-8 database with no finding, saying only how many Accounts it checked", () => {
    const checks = byId(accountIdentifierChecks(clean));
    expect(checks["postgresql.encoding"]).toMatchObject({
      status: "pass",
      summary: "Database encoding UTF-8",
    });
    expect(checks["accounts.identifiers"]).toMatchObject({
      details: ["3 Accounts checked."],
      status: "pass",
      summary: "Account identifiers handled exactly",
    });
    // No zero-count line for any finding.
    expect(identifiers({ capture: { state: "not-applicable" } })?.details).toEqual([
      "3 Accounts checked.",
    ]);
  });

  it("passes with a line for identifiers outside the creation rule: they stay valid, and no identifier change is required; #267's restriction is gone", () => {
    const accounts = identifiers({ accounts: 10, outsideCreationRule: 4 });
    expect(accounts?.status).toBe("pass");
    expect(accounts?.summary).toBe("Account identifiers handled exactly");
    expect(accounts?.details).toEqual([
      "4 Accounts have valid identifiers outside the rule for new identifiers. They remain valid. No identifier changes are required. One with a character other than a letter, digit, `_`, or `-` is named by its encoded form in URLs and host commands.",
      "10 Accounts checked.",
    ]);
    // Audited operations no longer refuse them (#267, ADR 0099), so Doctor no longer says so.
    expect(accounts?.details.join(" ")).not.toMatch(/#267|audited operations|\._:@\/-/u);
  });

  it("passes with a line for confusable groups, counted once each, with where to review them, and no claim of harm", () => {
    const accounts = identifiers({
      accounts: 9,
      confusable: { accounts: 5, counted: true, groups: 2 },
    });
    expect(accounts?.status).toBe("pass");
    const text = accounts?.details.join(" ") ?? "";
    expect(text).toMatch(
      /^2 groups of distinct Accounts \(5 Accounts\), each connected through the approved comparisons: identifiers equal after trimming whitespace, NFC normalization, or lowercasing, directly or through another in the group\./u,
    );
    expect(text).toMatch(/They are separate Accounts\./u);
    expect(text).toMatch(
      /could have reached another, so their access may be worth reviewing in Settings → Accounts/u,
    );
    expect(text).not.toMatch(/were reached|was attributed|merge|rename|deactivate|delete/u);
    expect(
      identifiers({ confusable: { accounts: 2, counted: true, groups: 1 } })?.details[0],
    ).toMatch(/^1 group of distinct Accounts \(2 Accounts\)/u);
  });

  it("warns about Accounts this database's capture checks refuse, naming what stays refused until migration 0024 replaces the checks", () => {
    const both = identifiers({
      capture: { functions: ["account", "status"], refused: 2, state: "counted" },
    });
    expect(both?.status).toBe("warning");
    expect(both?.summary).toBe("2 Accounts whose changes this database refuses");
    expect(both?.details[0]).toBe(
      "2 Accounts have valid identifiers that this database's capture checks refuse, because the database counts a character at an end as whitespace: their name and email changes, deletion, and deactivation or reactivation are refused while those checks are the released ones. Migration 0024 replaces them.",
    );
    expect(
      identifiers({ capture: { functions: ["account"], refused: 1, state: "counted" } })
        ?.details[0],
    ).toMatch(
      /^1 Account has a valid identifier .*: their name and email changes, and deletion are refused/u,
    );
    expect(
      identifiers({ capture: { functions: ["status"], refused: 1, state: "counted" } })?.details[0],
    ).toMatch(
      /: their deactivation and reactivation are refused while that check is the released one\. Migration 0024 replaces it\.$/u,
    );
    // Retired once the capture functions no longer depend on the locale: no line at all.
    expect(identifiers({ capture: { state: "not-applicable" } })?.status).toBe("pass");
  });

  it("warns, never reports a zero, when the capture finding or the grouping couldn't be established", () => {
    const unknown = identifiers({ capture: { state: "not-established" } });
    expect(unknown?.status).toBe("warning");
    expect(unknown?.summary).toBe("Account capture restriction not established");
    expect(unknown?.details[0]).toMatch(
      /couldn't be established: a capture function isn't one Core released/u,
    );
    const bounded = identifiers({ confusable: { counted: false, limit: 100000 } });
    expect(bounded?.status).toBe("warning");
    expect(bounded?.summary).toBe("Confusable Account identifiers not counted");
    expect(bounded?.details[0]).toBe(
      "Confusable identifiers weren't counted: there are more than 100000 Accounts, past Doctor's bound for that comparison. The other counts are complete.",
    );
  });

  it("reports Accounts that older module builds mishandle as a compatibility warning that persists, with what to do (ADR 0100, step 273b)", () => {
    const accounts = identifiers({ accounts: 10, olderModulesMishandle: 1 });
    expect(accounts?.status).toBe("warning");
    expect(accounts?.summary).toBe("1 Account that modules built before 273b mishandle");
    const text = accounts?.details.join(" ") ?? "";
    // Core handles them exactly now, so they are never called refused.
    expect(text).toMatch(/Core handles it exactly/u);
    expect(text).not.toMatch(/refused by|can't be administered|anonymous/u);
    expect(text).toMatch(/a module built before 273b trims or refuses/u);
    expect(text).toMatch(/turned off, and turn each back on once it is \(ADR 0100, decision 9\)/u);
    // It promises nothing about a later release restoring them.
    expect(text).not.toMatch(/restore|will be fixed/u);
  });

  it("names the most serious finding in the status and summary, and keeps every finding listed, faults first", () => {
    const all = identifiers({
      accounts: 20,
      capture: { functions: ["account", "status"], refused: 1, state: "counted" },
      confusable: { accounts: 3, counted: true, groups: 1 },
      olderModulesMishandle: 3,
      outsideContract: 2,
      outsideCreationRule: 6,
    });
    expect(all?.status).toBe("failure");
    expect(all?.summary).toBe("2 Accounts outside the Account identifier contract");
    const lines = all?.details ?? [];
    expect(lines[0]).toMatch(
      /installation fault.*reviewed procedure; nothing is repaired automatically/u,
    );
    expect(lines[1]).toMatch(
      /^1 Account has a valid identifier that this database's capture checks refuse/u,
    );
    expect(lines[2]).toMatch(
      /^3 Accounts have identifiers that a module built before 273b trims or refuses/u,
    );
    expect(lines[3]).toMatch(/turned off/u);
    expect(lines[4]).toMatch(/^1 group of distinct Accounts \(3 Accounts\)/u);
    expect(lines[5]).toMatch(
      /^6 Accounts have valid identifiers outside the rule for new identifiers/u,
    );
    expect(lines[6]).toBe("20 Accounts checked.");
    expect(lines).toHaveLength(7);
    // The counts overlap, so nothing is added up into a total.
    expect(lines.join(" ")).not.toMatch(
      /\b(1[0-9]|9) (Accounts|findings) (in all|in total|affected)/u,
    );
    // Two warnings without a fault: a count of warnings, every line kept.
    const two = identifiers({
      capture: { functions: ["account"], refused: 1, state: "counted" },
      olderModulesMishandle: 1,
    });
    expect(two?.status).toBe("warning");
    expect(two?.summary).toBe("2 Account identifier warnings");
    expect(two?.details).toHaveLength(4);
  });

  it("reports a database that isn't UTF-8 as a fault, and says Core never converts it", () => {
    const checks = byId(accountIdentifierChecks({ encoding: "SQL_ASCII", scan: "not-utf8" }));
    expect(checks["postgresql.encoding"]?.status).toBe("failure");
    expect(checks["postgresql.encoding"]?.details.join(" ")).toMatch(/SQL_ASCII/u);
    expect(checks["postgresql.encoding"]?.details.join(" ")).toMatch(/never converts/u);
    expect(checks["postgresql.encoding"]?.details.join(" ")).toMatch(
      /new database created as UTF-8/u,
    );
  });

  it("skips the Account count when the database isn't UTF-8: its result can't be established reliably", () => {
    const checks = byId(accountIdentifierChecks({ encoding: "LATIN1", scan: "not-utf8" }));
    expect(checks["accounts.identifiers"]).toMatchObject({ status: "skipped" });
    expect(checks["accounts.identifiers"]?.details.join(" ")).toMatch(
      /can't be established reliably/u,
    );
    // Never a pass, and never a count, whatever an earlier read might have suggested.
    expect(JSON.stringify(checks["accounts.identifiers"])).not.toMatch(/checked|refused/u);
  });

  it("skips the Account count before Core's Account table exists", () => {
    const checks = byId(accountIdentifierChecks({ encoding: "UTF8", scan: "not-installed" }));
    expect(checks["accounts.identifiers"]?.status).toBe("skipped");
    expect(checks["postgresql.encoding"]?.status).toBe("pass");
  });

  it("is skipped without a database, and fails closed when it can't read one", () => {
    expect(skippedAccountIdentifierChecks("no database").map((check) => check.status)).toEqual([
      "skipped",
      "skipped",
    ]);
    expect(unavailableAccountIdentifierChecks().map((check) => [check.id, check.status])).toEqual([
      ["postgresql.encoding", "failure"],
      ["accounts.identifiers", "skipped"],
    ]);
  });

  it("never carries an identifier: its output is fixed text and counts", () => {
    const text = JSON.stringify(
      accountIdentifierChecks({
        ...clean,
        accounts: 7,
        capture: { functions: ["account"], refused: 1, state: "counted" },
        confusable: { accounts: 2, counted: true, groups: 1 },
        olderModulesMishandle: 2,
        outsideContract: 1,
        outsideCreationRule: 3,
      }),
    );
    expect(text).not.toMatch(/userId|accountId/u);
  });
});
