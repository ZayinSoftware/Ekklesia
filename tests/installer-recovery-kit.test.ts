import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { INSTALLATION, Installation, removeScratch } from "./backup-test-support.js";
import {
  groupCheck,
  kitCode,
  kitGrouped,
  kitGroups,
  kitKeys,
  kitRecord,
} from "./recovery-kit-support.js";

/**
 * The recovery kit's code (ADR 0135 §7), the installer's own functions against an independent version
 * of them (recovery-kit-support.ts, on Node's HKDF and HMAC): the code's form and its randomness, the
 * check character that finds a wrong or a swapped one, how it may be typed, the four keys derived from
 * it, and its record on the backup share. installer-backup-recovery.test.ts makes and confirms one.
 */

afterAll(removeScratch);

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const KIT = kitCode("ABCDEFGHJKLMNPQRSTUVWXYZ");
const SHOW = 'printf "CODE %s\\n" "$kit_code"';
/** The terminal's descriptor, which only an attended step opens. */
const TERMINAL = 'exec {recovery_terminal}>>"$WORK/terminal"';

describe("the recovery kit's code", () => {
  it("has 8 groups of 4, three random characters and their check, and is another every time", async () => {
    const installation = await Installation.create();
    const { code, output } = await installation.run(
      'for i in {1..40}; do new_kit_code; echo; done; kit_grouped "$(new_kit_code)"',
    );
    expect(code, output).toBe(0);
    const lines = output.trim().split("\n");
    expect(lines.pop()).toMatch(/^([A-Z2-7]{4}-){7}[A-Z2-7]{4}$/u);
    expect(new Set(lines).size).toBe(40);
    for (const made of lines) {
      expect(made).toMatch(/^[A-Z2-7]{32}$/u);
      const random = kitGroups(made)
        .map((group) => group.slice(0, 3))
        .join("");
      expect(made).toBe(kitCode(random));
    }
    // Every character of the alphabet turns up in the random places: 960 of them.
    const seen = new Set(
      lines.flatMap((made) => kitGroups(made).flatMap((group) => [...group.slice(0, 3)])),
    );
    expect(seen.size).toBe(32);
  });

  it("is checked group by group as any other implementation would", async () => {
    const installation = await Installation.create();
    const cases = [...ALPHABET].flatMap((character) =>
      [`${character}AA`, `A${character}A`, `AA${character}`, `${character}7${character}`].map(
        (three, index) => [three, (ALPHABET.indexOf(character) + index) % 8] as const,
      ),
    );
    const { output } = await installation.run(
      cases.map(([three, place]) => `kit_group_check ${three} ${place}; echo`).join("\n"),
    );
    expect(output.trim().split("\n")).toEqual(
      cases.map(([three, place]) => groupCheck(three, place)),
    );
  });

  it("finds every wrong character, every two swapped in a group, and every two groups swapped", () => {
    const right = (group: string, place: number) =>
      groupCheck(group.slice(0, 3), place) === group[3];
    for (const [place, group] of kitGroups(KIT).entries()) {
      expect(right(group, place)).toBe(true);
      for (let at = 0; at < 4; at += 1) {
        for (const character of ALPHABET) {
          const typed = `${group.slice(0, at)}${character}${group.slice(at + 1)}`;
          expect(right(typed, place), typed).toBe(typed === group);
        }
        for (let other = at + 1; other < 4; other += 1) {
          const characters = [...group];
          [characters[at], characters[other]] = [characters[other] ?? "", characters[at] ?? ""];
          const typed = characters.join("");
          expect(right(typed, place), typed).toBe(typed === group);
        }
      }
      for (let other = 0; other < 8; other += 1) {
        expect(right(group, other), `${group} as group ${other + 1}`).toBe(other === place);
      }
    }
  });

  it("is read however a person types it: any case, hyphens or spaces or neither, and 0, 1 and 8 for letters", async () => {
    const installation = await Installation.create();
    const code = kitCode("OIBOIBABCDEFGHJKLMNPQRST");
    for (const typed of [
      code,
      kitGrouped(code),
      kitGrouped(code).toLowerCase(),
      kitGroups(code).join("  "),
      ` ${kitGrouped(code)} `,
      kitGrouped(code).replaceAll("O", "0").replaceAll("I", "1").replaceAll("B", "8"),
    ]) {
      const result = await installation.run(
        `${TERMINAL}\nkit_expected=1\nrecovery_key_ask data unused\n${SHOW}`,
        { typed: [typed] },
      );
      expect(result.output, typed).toContain(`CODE ${code}`);
    }
  });

  it("names the group that is wrong and asks for it alone, wherever a character was left out", async () => {
    const groups = kitGroups(KIT);
    const swapped = [...groups];
    [swapped[1], swapped[2]] = [groups[2] ?? "", groups[1] ?? ""];
    const installation = await Installation.create();
    const ask = `${TERMINAL}\nkit_expected=1\nrecovery_key_ask data unused\n${SHOW}`;
    for (const [typed, asked] of [
      // Group 6 short of a character, the others where they are.
      [[groups.with(5, (groups[5] ?? "").slice(1)).join("-"), groups[5]], [6]],
      // Two groups swapped: both are named.
      [
        [swapped.join(" "), groups[1], groups[2]],
        [2, 3],
      ],
      // Wrong again: asked again.
      [
        [groups.with(0, "AAAC").join("-"), "AAAD", groups[0]],
        [1, 1],
      ],
    ] as const) {
      const before = ((await installation.read("terminal")) ?? "").length;
      const result = await installation.run(ask, { typed: typed.map((line) => line ?? "") });
      expect(result.output).toContain(`CODE ${KIT}`);
      const terminal = ((await installation.read("terminal")) ?? "").slice(before);
      expect(
        Array.from(terminal.matchAll(/Type group (\d) again/gu), (match) => Number(match[1])),
      ).toEqual(asked);
      expect(terminal).not.toContain("whole code again");
    }
  });

  it("is asked for whole when it isn't a code at all, and given up after three more tries", async () => {
    const installation = await Installation.create();
    const ask = `${TERMINAL}\nkit_expected=1\nrecovery_key_ask data unused\n${SHOW}`;
    const right = await installation.run(ask, { typed: ["", "hello", KIT.slice(1), KIT] });
    expect(right.output).toContain(`CODE ${KIT}`);
    const refused = await installation.run(ask, { typed: ["a", "b", "c", "d", KIT] });
    expect(refused.code).toBe(1);
    expect(refused.output).toContain(
      "the recovery kit's code was not typed as a kit shows it. Nothing was changed by it",
    );
    expect(refused.output).not.toContain("CODE");
  });
});

describe("the keys a recovery kit gives", () => {
  it("are HKDF-SHA-256 of its code, one label each, in a recovery key's form", async () => {
    const installation = await Installation.create();
    for (const code of [KIT, kitCode("777222777222AAAZZZAAAZZZ")]) {
      const { output } = await installation.run(
        `kit_code=${code}\nfor label in data anchors keys keys-rest; do kit_key "$label"; echo; done`,
      );
      const keys = kitKeys(code);
      expect(output.trim().split("\n")).toEqual([keys.data, keys.anchors, keys.keys, keys.rest]);
      expect(new Set(Object.values(keys)).size).toBe(4);
      for (const key of Object.values(keys)) {
        expect(key).toMatch(/^[A-Z2-7]{40}$/u);
      }
    }
  });

  it("rest on an HMAC-SHA-256 that passes RFC 4231's tests", async () => {
    const installation = await Installation.create();
    const { output } = await installation.run(
      [
        `printf 'Hi There' | hmac_sha256 ${"0b".repeat(20)}`,
        "printf 'what do ya want for nothing?' | hmac_sha256 4a656665",
        `hex_bytes ${"dd".repeat(50)} | hmac_sha256 ${"aa".repeat(20)}`,
      ].join("\n"),
    );
    expect(output.trim().split("\n")).toEqual([
      "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
      "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe",
    ]);
  });

  it("never put the code or a key in a program's arguments", async () => {
    const installation = await Installation.create();
    // Every program the derivation runs, logged with its arguments.
    const logged = ["openssl", "base32", "od", "tr", "cut"].map(
      (program) =>
        `${program}() { echo "${program} $*" >>"$WORK/programs"; command ${program} "$@"; }`,
    );
    const { output } = await installation.run(
      `${logged.join("\n")}\nkit_code=${KIT}\nkit_key data`,
    );
    expect(output).toContain(kitKeys(KIT).data);
    const programs = (await installation.read("programs")) ?? "";
    expect(programs).toContain("openssl dgst -sha256 -r");
    expect(programs).not.toContain(KIT);
    expect(programs).not.toMatch(/[0-9a-f]{32}/u);
    expect(programs).not.toContain(kitKeys(KIT).data);
  });

  it("are asked for once in a run: every later key comes from the same code", async () => {
    const installation = await Installation.create();
    const keys = kitKeys(KIT);
    const result = await installation.run(
      [
        TERMINAL,
        'for name in data anchors keys; do recovery_key_ask "$name" "Type R from record 1: "; echo "$name $recovery_value"; done',
      ].join("\n"),
      { typed: [kitGrouped(KIT), "never asked"] },
    );
    expect(result.output).toBe(`data ${keys.data}\nanchors ${keys.anchors}\nkeys ${keys.keys}\n`);
    // Where no kit is known of, the prompt is a record's, and a kit's code is taken there all the same.
    expect(await installation.read("terminal")).toBe("Type R from record 1: ");
  });

  it("are typed one by one from two recovery records, which are never taken for a kit's code", async () => {
    const installation = await Installation.create();
    const R = "AAAAABBBBBCCCCCDDDDDEEEEEFFFFFGGGGGHHHHH";
    const result = await installation.run(
      `${TERMINAL}\nrecovery_key_ask data "R: "; echo "$recovery_value"; recovery_key_ask anchors "R′: "; echo "$recovery_value"; echo "kit:$kit_code"`,
      { typed: [R.replace(/(.{5})(?!$)/gu, "$1-").toLowerCase(), "WRONG1"] },
    );
    expect(result.output).toBe(`${R}\nWRONGI\nkit:\n`);
  });

  it("are asked for by name once a record's key is typed where a kit's code was expected", async () => {
    const installation = await Installation.create();
    const R = "AAAAABBBBBCCCCCDDDDDEEEEEFFFFFGGGGGHHHHH";
    const result = await installation.run(
      `${TERMINAL}\nkit_expected=1\nrecovery_key_ask data "Type R: "; recovery_key_ask anchors "Type R′: "; echo "$recovery_value kit:$kit_code"`,
      { typed: [R, R] },
    );
    expect(result.output).toBe(`${R} kit:\n`);
    expect(await installation.read("terminal")).toBe(
      "Type the code from the recovery kit (8 groups of 4): Type R′: ",
    );
  });

  it("come out of the guide's own command, which needs no Ekklesia", async () => {
    const guide = await readFile(new URL("../deploy/README.md", import.meta.url), "utf8");
    const command = /```sh\n(python3 -c '\nimport base64[^`]*)```/u.exec(guide)?.[1] ?? "";
    expect(command).toContain("ekklesia-recovery-kit-v1");
    const keys = kitKeys(KIT);
    for (const typed of [kitGrouped(KIT), KIT.toLowerCase().replace(/(.{4})/gu, "$1 ")]) {
      const output = execFileSync("bash", ["-c", command], {
        input: `${typed}\n`,
        encoding: "utf8",
      });
      expect(output).toBe(`Code: R ${keys.data}\nR′ ${keys.anchors}\nK ${keys.keys}\n`);
    }
  });
});

describe("the recovery kit's record", () => {
  const FIELDS = {
    kit: 3,
    made: "2026-12-25",
    installation: INSTALLATION,
    computer: "church-server",
    data: "a".repeat(64),
    anchors: "b".repeat(64),
    keys: "c".repeat(64),
    signingKey: "d".repeat(64),
  };
  const READ =
    'kit_record_find "$WORK/kits" && echo "KIT ${kit_record[kit]} ${kit_record[made]} ${kit_record[data]} ${kit_record[signing-key]}" || echo NONE';

  async function records(files: Record<string, string>): Promise<Installation> {
    const installation = await Installation.create();
    await mkdir(path.join(installation.work, "kits"));
    for (const [name, content] of Object.entries(files)) {
      await writeFile(path.join(installation.work, "kits", name), content);
    }
    return installation;
  }

  it("is found among others' by the kit it belongs to", async () => {
    const other = kitCode("ZYXWVUTSRQPNMLKJHGFEDCBA");
    const installation = await records({
      "kit-1": kitRecord(other, { ...FIELDS, kit: 1 }),
      "kit-2": "not a record\n",
      "kit-3": kitRecord(KIT, FIELDS),
      "kit-3.part": "torn",
      "kit-x": kitRecord(KIT, FIELDS),
    });
    const read = await installation.run(`kit_code=${KIT}\n${READ}`);
    expect(read.output).toBe(`KIT 3 2026-12-25 ${FIELDS.data} ${FIELDS.signingKey}\n`);
    expect((await installation.run('kit_records "$WORK/kits"')).output.trim().split("\n")).toEqual(
      ["kit-1", "kit-2", "kit-3"].map((name) => path.join(installation.work, "kits", name)),
    );
    expect((await installation.run(`kit_code=${other}\n${READ}`)).output).toContain("KIT 1 ");
  });

  it("is never taken for missing when the share could not be listed", async () => {
    const installation = await Installation.create();
    const { output } = await installation.run(
      [
        'mkdir -p "$WORK/kits"; : >"$WORK/kits/kit-2"; : >"$WORK/kits/kit-10"; : >"$WORK/kits/kit-2.part"',
        'kit_records "$WORK/kits"; echo "listed $?"',
        'kit_records "$WORK/none"; echo "no directory $?"',
        "find() { return 1; }",
        'kit_records "$WORK/kits" || echo "not listed $?"',
      ].join("\n"),
    );
    expect(output.replaceAll(/^.*\/kits\//gmu, "")).toBe(
      "kit-2\nkit-10\nlisted 0\nno directory 0\nnot listed 1\n",
    );
  });

  it("counts for nothing once anything of it was changed, cut off or added to", async () => {
    const record = kitRecord(KIT, FIELDS);
    for (const [what, changed] of [
      ["a repository", record.replace("b".repeat(64), "e".repeat(64))],
      ["the number", record.replace("kit=3", "kit=4")],
      ["a line added", record.replace("mac=", `signing-key=${"e".repeat(64)}\nmac=`)],
      ["cut off", record.slice(0, -10)],
      ["the heading", record.replace("record-v1", "record-v2")],
      ["too long", `${record}${"\n".repeat(3000)}`],
      ["empty", ""],
    ] as const) {
      const installation = await records({ "kit-3": changed });
      const read = await installation.run(`kit_code=${KIT}\n${READ}`);
      expect(read.code, what).toBe(0);
      expect(read.output, what).toBe("NONE\n");
    }
  });
});
