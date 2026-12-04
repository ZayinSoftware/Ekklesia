import { describe, expect, it } from "vitest";
import {
  evaluateNewPassword,
  PASSWORD_MAX_CODE_POINTS,
  PASSWORD_MIN_CODE_POINTS,
  type PasswordEvaluationContext,
  type PasswordInstallationContext,
  passwordContextWords,
} from "../src/identity/password-policy.js";

/**
 * ADR 0101's local policy, as one function: length in code points of the NFKC form (§3), the
 * predictable-password rules (§5), and the expected constructions (§5, decision C). The bundled list
 * (pull request 2) and the breach check (pull request 3) are not part of it yet.
 */

const NOT_CONFIGURED: PasswordInstallationContext = {
  churchName: { state: "not-configured" },
  domains: { state: "not-configured" },
};

const GRACE: PasswordInstallationContext = {
  churchName: { state: "present", value: "Grace Church" },
  domains: { state: "present", value: ["app.gracechurch.org", "gracechurch.org"] },
};

function context(
  installation: PasswordInstallationContext = NOT_CONFIGURED,
  account = { email: "pat@example.org", name: "Pat Example" },
): PasswordEvaluationContext {
  return { account, installation };
}

async function verdict(candidate: string, evaluationContext = context()): Promise<string> {
  const evaluation = await evaluateNewPassword(candidate, evaluationContext);
  return evaluation.accepted ? "accepted" : evaluation.code;
}

describe("length, in code points of the NFKC form (ADR 0101 §3)", () => {
  it("refuses 14 and accepts 15; accepts 128 and refuses 129", async () => {
    const words = "correct horse battery staple ";
    const of = (length: number): string => words.repeat(10).slice(0, length);
    expect(PASSWORD_MIN_CODE_POINTS).toBe(15);
    expect(PASSWORD_MAX_CODE_POINTS).toBe(128);
    expect(await verdict(of(14))).toBe("PASSWORD_TOO_SHORT");
    expect(await verdict(of(15))).toBe("accepted");
    expect(await verdict(of(128))).toBe("accepted");
    expect(await verdict(of(129))).toBe("PASSWORD_TOO_LONG");
  });

  it("counts an emoji as one character, not two UTF-16 units", async () => {
    const emoji = [
      "😀",
      "🎉",
      "🌍",
      "🍀",
      "🚲",
      "🎻",
      "🦉",
      "🌋",
      "🧭",
      "🪁",
      "🎈",
      "🐢",
      "🌵",
      "🧩",
      "🍉",
    ];
    // 14 emoji are 28 UTF-16 units: still 14 characters, one short.
    expect(await verdict(emoji.slice(0, 14).join(""))).toBe("PASSWORD_TOO_SHORT");
    expect(await verdict(emoji.join(""))).toBe("accepted");
  });

  it("counts after NFKC, the form Better Auth hashes: a combining mark joins its letter", async () => {
    // "café" with a combining acute: 15 code points as typed, 14 after NFKC composes the é.
    const combiningAcute = String.fromCodePoint(0x0301);
    const decomposed = `my cafe${combiningAcute} is ope`;
    expect([...decomposed].length).toBe(15);
    expect(await verdict(decomposed)).toBe("PASSWORD_TOO_SHORT");
  });

  it("never trims, so surrounding spaces count and are kept", async () => {
    expect(await verdict("  fourteen chars")).toBe("accepted");
  });
});

describe("predictable passwords (ADR 0101 §5)", () => {
  const pat = { email: "pat.smith@gracechurch.org", name: "Pat Smith" };

  it("refuses the sign-in address itself, and its local part (ADR 0079's address rule)", async () => {
    const long = { email: "pat.smith.longer@gracechurch.org", name: "" };
    expect(await verdict("pat.smith.longer@gracechurch.org", context(NOT_CONFIGURED, long))).toBe(
      "PASSWORD_PREDICTABLE",
    );
    expect(await verdict("pat.smith.longer", context(NOT_CONFIGURED, long))).toBe(
      "PASSWORD_PREDICTABLE",
    );
  });

  it("refuses passwords made entirely of context words, with a bounded decoration", async () => {
    const graceContext = context(GRACE, pat);
    for (const candidate of [
      "GraceChurch2015!",
      "Gr4c3Church2015",
      "gracechurch.org.2015",
      "PatSmithGraceChurch",
      "smith-grace-church!",
      "ekklesia-gracechurch",
    ]) {
      expect(await verdict(candidate, graceContext), candidate).toBe("PASSWORD_PREDICTABLE");
    }
  });

  it("never refuses because of a substring: a passphrase holding context words passes", async () => {
    const graceContext = context(GRACE, pat);
    for (const candidate of [
      "grace church choir sings at dawn",
      "Pat walks to Grace Church on Sundays",
      "gracechurch picnic in the orchard",
    ]) {
      expect(await verdict(candidate, graceContext), candidate).toBe("accepted");
    }
  });

  it("allows at most 6 digits and 3 symbols of decoration at the two ends together, never part of it", async () => {
    const graceContext = context(GRACE, pat);
    expect(await verdict("GraceChurch123456", graceContext)).toBe("PASSWORD_PREDICTABLE");
    expect(await verdict("GraceChurch1234567", graceContext)).toBe("accepted");
    expect(await verdict("!!!GraceChurch12", graceContext)).toBe("PASSWORD_PREDICTABLE");
    expect(await verdict("!!!!GraceChurch", graceContext)).toBe("accepted");
    // Counted across both ends combined: 6 digits and 3 symbols in all, and no more.
    expect(await verdict("123GraceChurch!!!456", graceContext)).toBe("PASSWORD_PREDICTABLE");
    expect(await verdict("123GraceChurch!!!4567", graceContext)).toBe("accepted");
    expect(await verdict("!!GraceChurch!!2015", graceContext)).toBe("accepted");
    // A substitution at a word's edge is the word's, and the rest of the decoration is still bounded.
    expect(await verdict("GraceChurch.0rg123456", graceContext)).toBe("PASSWORD_PREDICTABLE");
    expect(await verdict("GraceChurch.0rg1234567", graceContext)).toBe("accepted");
  });

  it("reads `@` as an `a`, as well as nothing (approved on review of pull request 1)", async () => {
    const graceContext = context(GRACE, pat);
    for (const candidate of [
      "Gr@ceChurch2015!",
      "gr@ce@church@2015",
      "Gr@cePat@Smith!!",
      // `@` still reads as nothing, as the comparison form removes it, so none of these is lost.
      "@@@@GraceChurch@@@@",
      "@!!!GraceChurch2015",
      "Grace@@Church2015",
    ]) {
      expect(await verdict(candidate, graceContext), candidate).toBe("PASSWORD_PREDICTABLE");
    }
    for (const candidate of ["lantern@bicycle@tangerine", "meet me @ grace church at dawn"]) {
      expect(await verdict(candidate, graceContext), candidate).toBe("accepted");
    }
  });

  it("keeps catching passwords built from the sign-in address, its `@` included", async () => {
    for (const installation of [GRACE, NOT_CONFIGURED]) {
      for (const candidate of [
        "pat.smith@gracechurch.org",
        "Pat.Smith@GraceChurch.org!",
        "PatSmith@GraceChurch",
        "pat.smith@gracechurch2015",
        "smith@gracechurch.org",
        "P@tSmith@Gr@ceChurch",
      ]) {
        expect(await verdict(candidate, context(installation, pat)), candidate).toBe(
          "PASSWORD_PREDICTABLE",
        );
      }
    }
  });

  it("treats a word's own edge characters as the word's, not as decoration", async () => {
    const graceContext = context(GRACE, pat);
    // A substitution at the start or end of a context word.
    expect(await verdict("3kklesiaGrace2015", graceContext)).toBe("PASSWORD_PREDICTABLE");
    expect(await verdict("$mithGraceChurch$", graceContext)).toBe("PASSWORD_PREDICTABLE");
    const anna = context(GRACE, { email: "anna.lee@example.org", name: "Anna Lee" });
    expect(await verdict("LeeGraceChurchAnn4", anna)).toBe("PASSWORD_PREDICTABLE");
    expect(await verdict("@nnaLeeGraceChurch", anna)).toBe("PASSWORD_PREDICTABLE");
    expect(await verdict("4nnaLee!GraceChurch12", anna)).toBe("accepted");
    // Digits that belong to a context word, followed by decoration.
    const john = context(NOT_CONFIGURED, { email: "john1985@example.org", name: "" });
    expect(await verdict("John1985John1985!", john)).toBe("PASSWORD_PREDICTABLE");
    expect(await verdict("!!John1985Example1985", john)).toBe("PASSWORD_PREDICTABLE");
  });

  it("uses only the sources that are present: an absent church name adds no words", async () => {
    const elsewhere = { email: "pat@example.org", name: "Pat" };
    expect(await verdict("GraceChurch2015!!", context(NOT_CONFIGURED, elsewhere))).toBe("accepted");
    expect(
      await verdict(
        "GraceChurch2015!!",
        context(
          {
            churchName: { state: "present", value: "Grace Church" },
            domains: { state: "not-configured" },
          },
          elsewhere,
        ),
      ),
    ).toBe("PASSWORD_PREDICTABLE");
  });

  it("takes words of at least 3 characters, the Account's first, and at most 32", () => {
    const words = passwordContextWords(context(GRACE, pat));
    expect(words.slice(0, 3)).toEqual(["patsmith", "pat", "smith"]);
    expect(words).toContain("gracechurch");
    expect(words).toContain("ekklesia");
    expect(words.every((word) => [...word].length >= 3)).toBe(true);
    const many = Array.from({ length: 40 }, (_, index) => `host${index}.example.org`);
    expect(
      passwordContextWords(
        context({
          churchName: { state: "not-configured" },
          domains: { state: "present", value: many },
        }),
      ).length,
    ).toBe(32);
  });
});

describe("expected constructions (ADR 0101 §5, decision C), refused as common", () => {
  it.each([
    "passwordpassword",
    "abcabcabcabcabc",
    "aaaaaaaaaaaaaaa",
    "               ",
    "correct horse correct horse",
    "abcdefghijklmnop",
    "123456789012345",
    "543210987654321",
    "qwertyuiopasdfgh",
    "zyxwvutsrqponmlk",
    // Nothing but whitespace and separators, repeating or not (approved on review of pull request 1).
    "._-._-._-._-._-.",
    " - _ . - _ . - _ @ . - ",
    "\t\t.\t\t-\t\t_\t\t.\t\t-",
  ])("refuses %j", async (candidate) => {
    expect(await verdict(candidate)).toBe("PASSWORD_COMMON");
  });

  it.each([
    "correct horse battery staple",
    "tangerine bicycle lantern",
    "k7#Qv9!mZ2&pL4@x",
  ])("accepts %j", async (candidate) => {
    expect(await verdict(candidate)).toBe("accepted");
  });
});

describe("what an evaluation carries", () => {
  it("a refusal names a code, a reason class, and a message, never the password", async () => {
    const candidate = "passwordpassword";
    const evaluation = await evaluateNewPassword(candidate, context());
    expect(evaluation).toEqual({
      accepted: false,
      code: "PASSWORD_COMMON",
      message: "This password is commonly used. Choose another.",
      reason: "common",
    });
    expect(JSON.stringify(evaluation)).not.toContain(candidate);
  });
});
