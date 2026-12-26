import { describe, expect, it } from "vitest";
import {
  isKitCode,
  isKitGroup,
  LARGEST_KIT_FILE,
  type RecoveryKit,
  readKitGroups,
  readRecoveryKitFile,
  recoveryKitLine,
  wrongKitGroups,
} from "../src/index.js";

/** Codes `deploy/ekklesia-install` drew itself (its new_kit_code), so both hold the same rule. */
const CODES = [
  "OO47-WRQL-3JXO-VMSO-IQTH-XY3Q-GF3U-W272",
  "ZFHM-XBOQ-AYL3-U5HH-HKMM-FHE4-Y35E-4UIW",
  "6FB5-KI5B-QCT5-ZR4G-LBTR-5IYG-KCF6-S4B6",
];
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const [CODE = ""] = CODES;
const GROUPS = CODE.split("-");
const KIT: RecoveryKit = {
  code: CODE.replaceAll("-", ""),
  number: 1,
  made: "2026-12-25",
  address: "church.example.org",
  share: "//church-nas/backups",
  computer: "church-server",
  username: "backups",
  password: " l'été (зима) \\ 1 ",
  domain: "CHURCH",
};
const file = (content: string) => new TextEncoder().encode(content);
const carrying = (value: unknown) =>
  file(
    `%PDF-1.7\n%recovery-kit-v1 ${Buffer.from(JSON.stringify(value)).toString("base64")}\nrest\n`,
  );

describe("a kit's code, typed", () => {
  it("is taken as the installer draws it", () => {
    for (const code of CODES) {
      expect(isKitCode(code.replaceAll("-", ""))).toBe(true);
      expect(wrongKitGroups(readKitGroups(code))).toEqual([]);
    }
  });

  it("names the group with any one wrong character, or two swapped ones", () => {
    for (const [place, group] of GROUPS.entries()) {
      for (let index = 0; index < 4; index += 1) {
        for (const character of ALPHABET) {
          const typed = group.slice(0, index) + character + group.slice(index + 1);
          expect(isKitGroup(typed, place)).toBe(typed === group);
        }
        const [one = "", other = ""] = [group[index], group[index + 1]];
        if (other !== "" && one !== other) {
          const swapped = group.slice(0, index) + other + one + group.slice(index + 2);
          expect(isKitGroup(swapped, place)).toBe(false);
        }
      }
      for (let elsewhere = 0; elsewhere < 8; elsewhere += 1) {
        expect(isKitGroup(group, elsewhere)).toBe(elsewhere === place);
      }
    }
  });

  it("forgives spaces, small letters, hyphens and lookalikes, and keeps the groups apart", () => {
    const typed = CODE.toLowerCase().replaceAll("o", "0").replaceAll("i", "1");
    expect(readKitGroups(`  ${typed} `)).toEqual(GROUPS);
    expect(readKitGroups(CODE.replaceAll("-", ""))).toEqual(GROUPS);
    expect(readKitGroups(CODE.replaceAll("-", "\n"))).toEqual(GROUPS);
    // A character left out of the third group moves no other.
    const short = readKitGroups(CODE.replace("3JXO", "3JX"));
    expect(short[2]).toBe("3JX");
    expect(wrongKitGroups(short)).toEqual([2]);
    expect(wrongKitGroups([])).toHaveLength(8);
    expect(isKitCode(CODE)).toBe(false);
  });
});

describe("a kit's file", () => {
  it("gives back every value it carries, whatever is around the line", () => {
    const line = recoveryKitLine(KIT);
    expect(line).not.toContain("\n");
    for (const around of [`%PDF-1.7\n${line}\nmore`, `%PDF-1.7\r\n${line}\r\nmore`]) {
      expect(readRecoveryKitFile(file(around))).toEqual(KIT);
    }
    const { address: _address, domain: _domain, ...least } = KIT;
    expect(readRecoveryKitFile(file(recoveryKitLine(least)))).toEqual(least);
  });

  it("is nothing else: another file, a damaged one, or values no kit holds", () => {
    const line = recoveryKitLine(KIT);
    for (const other of [
      file(""),
      file("%PDF-1.7\nsaved again by another program"),
      file(line.slice(0, -9)),
      file(`text ${line}`),
      new Uint8Array(LARGEST_KIT_FILE + 1),
      carrying(null),
      carrying([]),
      carrying({ ...KIT, code: KIT.code.replace("O", "P") }),
      carrying({ ...KIT, number: 0 }),
      carrying({ ...KIT, made: "yesterday" }),
      carrying({ ...KIT, share: "church-nas" }),
      carrying({ ...KIT, share: "//church-nas/" }),
      carrying({ ...KIT, computer: "" }),
      carrying({ ...KIT, username: undefined }),
      // One line each, so a file can't add an option to the login's.
      carrying({ ...KIT, password: "secret\ndomain=other" }),
      carrying({ ...KIT, password: "p".repeat(513) }),
    ]) {
      expect(readRecoveryKitFile(other)).toBeUndefined();
    }
    expect(readRecoveryKitFile(carrying(KIT))).toEqual(KIT);
  });

  it("is never made from values it could not be read back from", () => {
    for (const wrong of [
      { ...KIT, code: CODE },
      { ...KIT, password: "a\nb" },
    ]) {
      expect(() => recoveryKitLine(wrong)).toThrow("not as a kit holds them");
    }
  });
});
