import { describe, expect, it } from "vitest";
import {
  ACCOUNT_RECOVERY_USAGE,
  ACCOUNT_STATUS_USAGE,
  BOOTSTRAP_USAGE,
  parseAccountRecoveryArguments,
  parseAccountStatusArguments,
  parseBootstrapArguments,
} from "../src/cli/account-arguments.js";

/**
 * The Account in a host command's arguments (ADR 0100 §8, step 273c): one option, literal or
 * encoded, once. Literal values are never decoded; encoded ones strictly; anything ambiguous or
 * conflicting is refused before a connection is made.
 */

const NBSP_A = `${String.fromCodePoint(0xa0)}a`;
const BOM_A = `${String.fromCodePoint(0xfeff)}a`;

describe("accounts:deactivate and accounts:reactivate", () => {
  it("takes --account literally, never decoding it", () => {
    for (const literal of ["u_sam", "Lg", "Okxn", "a%2Fb", NBSP_A, ".", "--x"]) {
      expect(parseAccountStatusArguments(["--deactivate", "--account", literal])).toEqual({
        ok: true,
        value: { accountId: literal, mode: "deactivate" },
      });
    }
    expect(parseAccountStatusArguments(["--", "--reactivate", "--account", "a"])).toEqual({
      ok: true,
      value: { accountId: "a", mode: "reactivate" },
    });
  });

  it("takes --account-encoded as the encoded form, decoded strictly", () => {
    for (const [encoded, accountId] of [
      ["Lg", "."],
      ["Li4", ".."],
      ["Okxn", ":Lg"],
      ["wqBh", NBSP_A],
      ["77u_YQ", BOM_A],
      ["YS9i", "a/b"],
    ] as const) {
      expect(parseAccountStatusArguments(["--reactivate", "--account-encoded", encoded])).toEqual({
        ok: true,
        value: { accountId, mode: "reactivate" },
      });
    }
  });

  it("refuses both options, either twice, neither, or another option", () => {
    for (const argv of [
      ["--deactivate", "--account", "a", "--account-encoded", "Lg"],
      ["--deactivate", "--account-encoded", "Lg", "--account", "."],
      ["--deactivate", "--account", "a", "--account", "a"],
      ["--deactivate", "--account-encoded", "Lg", "--account-encoded", "Lg"],
      ["--deactivate"],
      ["--account", "a"],
      ["--deactivate", "--reactivate", "--account", "a"],
      ["--deactivate", "--account", "a", "--force"],
      ["--deactivate", "--account"],
      ["--deactivate", "--account", ""],
      ["--deactivate", "--account-encoded"],
    ]) {
      expect(parseAccountStatusArguments(argv), argv.join(" ")).toEqual({
        message: ACCOUNT_STATUS_USAGE,
        ok: false,
      });
    }
  });

  it("refuses an encoded value that isn't one identifier's canonical form", () => {
    for (const encoded of ["Lh", "Lg==", "77u/YQ", "TGc", "YWJj", "%4Cg", "AA", "A".repeat(684)]) {
      const result = parseAccountStatusArguments(["--deactivate", "--account-encoded", encoded]);
      expect(result.ok, encoded).toBe(false);
      expect(result.ok ? "" : result.message, encoded).toMatch(
        /--account-encoded isn't an Account identifier's encoded form/u,
      );
    }
  });
});

describe("authorization:bootstrap-owner", () => {
  it("takes the literal pair as given, and the encoded pair decoded", () => {
    expect(parseBootstrapArguments(["--user-id", "Lg", "--confirm-user-id", "Lg"])).toEqual({
      ok: true,
      value: { encoded: false, userId: "Lg" },
    });
    expect(
      parseBootstrapArguments(["--", "--user-id-encoded", "Lg", "--confirm-user-id-encoded", "Lg"]),
    ).toEqual({ ok: true, value: { encoded: true, userId: "." } });
    expect(
      parseBootstrapArguments([
        "--confirm-user-id-encoded",
        "77u_YQ",
        "--user-id-encoded",
        "77u_YQ",
      ]),
    ).toEqual({ ok: true, value: { encoded: true, userId: BOM_A } });
  });

  it("never mixes the pairs, repeats a flag, or ignores another option", () => {
    for (const argv of [
      ["--user-id", ".", "--confirm-user-id-encoded", "Lg"],
      ["--user-id-encoded", "Lg", "--confirm-user-id", "."],
      ["--user-id-encoded", "Lg", "--confirm-user-id-encoded", "Lg", "--user-id", "."],
      ["--user-id", "a", "--user-id", "a", "--confirm-user-id", "a"],
      ["--user-id-encoded", "Lg"],
      ["--user-id-encode", "Lg", "--confirm-user-id-encoded", "Lg"],
      ["--user-id", "a", "--confirm-user-id", "a", "--force"],
      ["--user-id", "a", "--confirm-user-id"],
      [],
    ]) {
      expect(parseBootstrapArguments(argv), argv.join(" ")).toEqual({
        message: BOOTSTRAP_USAGE,
        ok: false,
      });
    }
  });

  it("refuses a pair that doesn't match as typed, and an encoded value that isn't canonical", () => {
    expect(parseBootstrapArguments(["--user-id", "a", "--confirm-user-id", "b"])).toMatchObject({
      message: expect.stringMatching(/--user-id and --confirm-user-id must match exactly/u),
      ok: false,
    });
    // `Lg` and `Lh` are two spellings: refused as a mismatch, never read as one Account.
    expect(
      parseBootstrapArguments(["--user-id-encoded", "Lg", "--confirm-user-id-encoded", "Lh"]),
    ).toMatchObject({
      message: expect.stringMatching(/--user-id-encoded and --confirm-user-id-encoded must match/u),
      ok: false,
    });
    for (const encoded of ["Lh", "Lg==", "77u/YQ", "TGc", "A".repeat(684)]) {
      expect(
        parseBootstrapArguments([
          "--user-id-encoded",
          encoded,
          "--confirm-user-id-encoded",
          encoded,
        ]),
        encoded,
      ).toMatchObject({
        message: expect.stringMatching(
          /--user-id-encoded isn't an Account identifier's encoded form/u,
        ),
        ok: false,
      });
    }
  });
});

describe("accounts:end-every-session and accounts:invalidate-passwords (ADR 0102 §15)", () => {
  it("takes one mode and --reason recovery, each once", () => {
    expect(parseAccountRecoveryArguments(["--end-every-session", "--reason", "recovery"])).toEqual({
      ok: true,
      value: { mode: "end-every-session", reason: "recovery" },
    });
    expect(
      parseAccountRecoveryArguments(["--", "--reason", "recovery", "--invalidate-passwords"]),
    ).toEqual({ ok: true, value: { mode: "invalidate-passwords", reason: "recovery" } });
  });

  it("refuses a missing, other, or repeated reason, two modes, none, or anything else", () => {
    for (const argv of [
      [],
      ["--end-every-session"],
      ["--end-every-session", "--reason"],
      ["--end-every-session", "--reason", ""],
      ["--end-every-session", "--reason", "Recovery"],
      ["--end-every-session", "--reason", "recovery "],
      ["--end-every-session", "--reason", "cleanup"],
      ["--end-every-session", "--reason", "recovery", "--reason", "recovery"],
      ["--end-every-session", "--invalidate-passwords", "--reason", "recovery"],
      ["--end-every-session", "--end-every-session", "--reason", "recovery"],
      ["--reason", "recovery"],
      ["--end-every-session", "--reason=recovery"],
      ["--end-every-session", "--reason", "recovery", "--account", "u_ann"],
    ]) {
      expect(parseAccountRecoveryArguments(argv), argv.join(" ")).toEqual({
        message: ACCOUNT_RECOVERY_USAGE,
        ok: false,
      });
    }
  });
});
