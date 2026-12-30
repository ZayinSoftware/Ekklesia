import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { onPaper, readPaper } from "../scripts/paper.mjs";

describe("a recovery kit on paper", () => {
  // As pdftotext reads what pdftocairo printed, of a kit that recovery-kit-page.ts made.
  const page = `Recovery kit                                                          CONFIDENTIAL

This kit unlocks your encrypted backups. Keep two copies in secure
locations away from this server.




        OO47                        WRQL             3JXO                 VMSO

        IQTH                        XY3Q             GF3U                 W272


Address                  hope.local

Backups are on           10.213.183.2 / backups

Computer's name          church-k3vd

User name                CHURCH\\keeper

Password                 maple, orbit "tin"
                              is a space.


Kit                      2, made December 29, 2026




      If the server is lost

      1. On a new server, run the line at github.com/ZayinSoftware/Ekklesia.
`;

  it("is read as somebody reads it, with everything a restore needs", async () => {
    expect(readPaper(page)).toEqual(
      onPaper({
        address: "hope.local",
        code: "OO47WRQL3JXOVMSOIQTHXY3QGF3UW272",
        computer: "church-k3vd",
        domain: "CHURCH",
        number: 2,
        password: 'maple, orbit "tin"',
        share: "//10.213.183.2/backups",
        username: "keeper",
      }),
    );
    // What the page calls each of them.
    const drawn = await readFile(
      new URL("../../../apps/setup/src/recovery-kit-page.ts", import.meta.url),
      "utf8",
    );
    for (const label of ["Address", "Backups are on", "Computer's name", "User name", "Password"]) {
      expect(drawn).toContain(`row("${label}", `);
    }
  });

  it("is not enough when something is missing from the page, or there twice", () => {
    for (const line of [/ +IQTH.*\n/u, /Password .*\n/u, /Backups are on .*\n/u]) {
      expect(() => readPaper(page.replace(line, ""))).toThrow(/^the page /u);
      expect(() => readPaper(page.replace(line, (all) => all + all))).toThrow(/^the page /u);
    }
  });
});
