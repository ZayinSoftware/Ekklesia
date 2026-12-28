import { type RecoveryKit, readRecoveryKitFile } from "@ekklesia/setup-link";
import { describe, expect, it } from "vitest";
import { recoveryKitPage } from "../src/index.js";

const KIT: RecoveryKit = {
  code: "OO47WRQL3JXOVMSOIQTHXY3QGF3UW272",
  number: 2,
  made: "2026-12-05",
  address: "church.example.org",
  share: "//church-nas/backups",
  // As setup makes one: its end is random.
  computer: "church-k3vd",
  username: "backups",
  password: "maple-orbit-tin-47",
};

const latin1 = (pdf: Uint8Array) => new TextDecoder("latin1").decode(pdf);

/** What the page shows, in order: every string its content draws, as the fonts' encoding reads. */
function shown(pdf: Uint8Array): string[] {
  const file = latin1(pdf);
  const content = file.slice(file.indexOf("stream\n") + 7, file.indexOf("\nendstream"));
  return [...content.matchAll(/\(([^)]*)\) Tj/g)].map(([, value = ""]) =>
    new TextDecoder("windows-1252").decode(
      Uint8Array.from(
        value.replace(/\\(\d{3})/g, (_, octal: string) =>
          String.fromCharCode(Number.parseInt(octal, 8)),
        ),
        (character) => character.charCodeAt(0),
      ),
    ),
  );
}

/** The lowest place anything is drawn at, from the page's bottom edge. */
function lowest(pdf: Uint8Array): number {
  const content = latin1(pdf).slice(latin1(pdf).indexOf("stream\n"));
  const places = [...content.matchAll(/[\d.]+ (-?[\d.]+) (?:Td|m|l)\b/g)].map(([, y]) => Number(y));
  return Math.min(...places);
}

describe("the recovery kit's page", () => {
  it("shows the code, the place, its login and three steps, and is marked confidential", () => {
    const { byHand, pdf } = recoveryKitPage(KIT);
    expect(byHand).toEqual([]);
    expect(shown(pdf)).toEqual([
      "Recovery kit",
      "CONFIDENTIAL",
      "This kit unlocks your encrypted backups. Keep two copies in secure",
      "locations away from this server.",
      ...["OO47", "WRQL", "3JXO", "VMSO", "IQTH", "XY3Q", "GF3U", "W272"],
      ...["Address", "church.example.org"],
      ...["Backups are on", "church-nas / backups"],
      ...["Computer's name", "church-k3vd"],
      ...["User name", "backups"],
      ...["Password", "maple-orbit-tin-47"],
      ...["Kit", "2, made December 5, 2026"],
      "If the server is lost",
      ...["1. On a new server, run the line at ", "github.com/ZayinSoftware/Ekklesia", "."],
      ...["2. Choose ", "Restore a backup", "."],
      "3. Use this kit.",
    ]);
  });

  it("on paper alone has all that a restore asks for", () => {
    // Read from what is drawn, by a person, with nothing of the line that the file carries too.
    const page = shown(recoveryKitPage(KIT).pdf);
    const beside = (label: string) => page[page.indexOf(label) + 1] ?? "";
    const place = beside("Backups are on").replaceAll(" / ", "/");
    expect({
      code: page.filter((value) => /^[A-Z2-7]{4}$/.test(value)).join(""),
      computer: beside("Computer's name"),
      password: beside("Password"),
      share: `//${place}`,
      username: beside("User name"),
    }).toEqual({
      code: KIT.code,
      computer: KIT.computer,
      password: KIT.password,
      share: KIT.share,
      username: KIT.username,
    });
  });

  it("is a whole PDF of one page that reads back as the same kit", () => {
    const { pdf } = recoveryKitPage(KIT);
    const file = latin1(pdf);
    expect(file.startsWith("%PDF-1.7\n")).toBe(true);
    expect(file.endsWith("%%EOF\n")).toBe(true);
    const table = Number(/startxref\n(\d+)\n/.exec(file)?.[1]);
    expect(file.slice(table, table + 5)).toBe("xref\n");
    const places = [...file.slice(table).matchAll(/^(\d{10}) 00000 n $/gm)];
    expect(places).toHaveLength(9);
    for (const [index, [, place]] of places.entries()) {
      expect(file.slice(Number(place)).startsWith(`${index + 1} 0 obj\n`)).toBe(true);
    }
    const [, length, content = ""] =
      /<< \/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/.exec(file) ?? [];
    expect(Number(length)).toBe(content.length);
    expect(file.match(/\/Type \/Page /g)).toHaveLength(1);
    // Nothing to fetch, to run, or to say when and with what it was made.
    expect(file).not.toMatch(/\/(?:URI|JavaScript|JS|OpenAction|CreationDate|Producer)\b/);
    expect(readRecoveryKitFile(pdf)).toEqual(KIT);
  });

  it("prints a login as it is, with its spaces marked", () => {
    const password = " It's 1l|I O0 \\ (ok) €é";
    const { byHand, pdf } = recoveryKitPage({
      ...KIT,
      domain: "CHURCH",
      password,
      username: "Jürgen",
    });
    expect(byHand).toEqual([]);
    expect(shown(pdf)).toContain(password);
    expect(shown(pdf)).toContain("CHURCH\\Jürgen");
    expect(shown(pdf)).toContain("is a space.");
    expect(readRecoveryKitFile(pdf)?.password).toBe(password);
  });

  it("leaves a line for what its fonts can't print, says which, and still carries it", () => {
    for (const password of ["zażółć", "пароль", "密码", "no\u00a0break", "a\u00adb", "🔑"]) {
      const { byHand, pdf } = recoveryKitPage({ ...KIT, password });
      expect(byHand).toEqual(["password"]);
      const page = shown(pdf);
      expect(page[page.indexOf("Password") + 1]).toBe("Write it here by hand:");
      expect(page.join("")).not.toContain("?");
      expect(readRecoveryKitFile(pdf)?.password).toBe(password);
    }
    expect(
      recoveryKitPage({ ...KIT, address: "kościół.example", username: "Паша" }).byHand,
    ).toEqual(["address", "username"]);
  });

  it("keeps the longest values whole, on the one page", () => {
    const password = "Wx9-".repeat(128);
    const username = "W".repeat(256);
    const { byHand, pdf } = recoveryKitPage({
      ...KIT,
      address: `${"m".repeat(245)}.example`,
      password,
      username,
    });
    expect(byHand).toEqual([]);
    expect(shown(pdf).join("")).toContain(password);
    expect(shown(pdf).join("")).toContain(username);
    expect(latin1(pdf).match(/\/Type \/Page /g)).toHaveLength(1);
    expect(lowest(pdf)).toBeGreaterThanOrEqual(48);
    expect(lowest(recoveryKitPage(KIT).pdf)).toBeGreaterThanOrEqual(48);
  });

  it("leaves out an address there is none of", () => {
    const { address: _address, ...kit } = KIT;
    expect(shown(recoveryKitPage(kit).pdf)).not.toContain("Address");
  });
});
