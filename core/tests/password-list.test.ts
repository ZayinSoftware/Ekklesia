import dns from "node:dns";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  BUNDLED_PASSWORD_LIST_LOCATION,
  loadPasswordList,
  PASSWORD_LIST_PIN,
  PasswordListUnavailableError,
  passwordListStatus,
} from "../src/password-list/index.js";
import {
  evaluateNewPassword,
  type PasswordEvaluationContext,
} from "../src/identity/password-policy.js";

/**
 * The bundled common-password list (ADR 0101 §4): listed passwords refused on the whole password,
 * with the case and NFKC variants §4 names; anything but the pinned list refusing every password;
 * and no network, ever.
 *
 * The listed passwords here were chosen independently of the effectiveness measurement's sample, and
 * each is one §5's rules accept, so the list, and nothing else, is what refuses it.
 */
const CONTEXT: PasswordEvaluationContext = {
  account: { email: "member@example.org", name: "Member" },
  installation: { churchName: { state: "not-configured" }, domains: { state: "not-configured" } },
};
const STRONG = "tangerine bicycle lantern";

/** Listed, in the form the corpus holds them. */
const LISTED_EXACT: readonly string[] = ["manchesterunited", "iloveyouforever", "qwertyuiop123456"];

const directory = mkdtempSync(join(tmpdir(), "password-list-"));
afterAll(() => {
  rmSync(directory, { force: true, recursive: true });
});

/** A copy of the bundled list at a fresh location, optionally changed. */
function copy(name: string, change: (bytes: Buffer) => Buffer = (bytes) => bytes): URL {
  const file = join(directory, name);
  writeFileSync(file, change(Buffer.from(readFileSync(BUNDLED_PASSWORD_LIST_LOCATION))));
  return pathToFileURL(file);
}

async function verdict(candidate: string, location?: URL): Promise<string> {
  const evaluation = await evaluateNewPassword(
    candidate,
    CONTEXT,
    location === undefined ? {} : { passwordListLocation: location },
  );
  return evaluation.accepted ? "accepted" : evaluation.code;
}

describe("the bundled list (ADR 0101 §4)", () => {
  it("loads once, with the pinned number of entries", () => {
    expect(passwordListStatus()).toEqual({ entries: PASSWORD_LIST_PIN.entries, state: "ready" });
    expect(loadPasswordList()).toBe(loadPasswordList());
    expect(PASSWORD_LIST_PIN.entries).toBeGreaterThan(0);
  });

  it.each(LISTED_EXACT)("refuses %j, which only the list catches", async (candidate) => {
    expect(loadPasswordList().includes(candidate)).toBe(true);
    expect(await verdict(candidate)).toBe("PASSWORD_COMMON");
  });

  it.each(
    LISTED_EXACT.flatMap((candidate) => [
      // Case variants: the lower-cased NFKC form is looked up.
      candidate.toUpperCase(),
      candidate[0]?.toUpperCase() + candidate.slice(1),
      // A compatibility form: full-width letters, which NFKC folds to ASCII.
      [...candidate]
        .map((character) =>
          /[a-z]/u.test(character)
            ? String.fromCodePoint((character.codePointAt(0) as number) - 0x61 + 0xff41)
            : character,
        )
        .join(""),
    ]),
  )("refuses the variant %j through §4's NFKC and lower-case forms", async (candidate) => {
    expect(await verdict(candidate)).toBe("PASSWORD_COMMON");
  });

  it.each([
    STRONG,
    "copper candle river stone",
    "Violet-Harbor-Maple-Orchard",
  ])("accepts %j, which no list of common passwords holds", async (candidate) => {
    expect(loadPasswordList().includes(candidate)).toBe(false);
    expect(await verdict(candidate)).toBe("accepted");
  });
});

describe("anything but the pinned list refuses every password (ADR 0101 §4)", () => {
  it.each([
    [
      "one byte changed",
      (bytes: Buffer) => {
        bytes[17] = (bytes[17] as number) ^ 0x01;
        return bytes;
      },
    ],
    ["one entry short", (bytes: Buffer) => bytes.subarray(0, bytes.length - 8)],
    ["one byte too many", (bytes: Buffer) => Buffer.concat([bytes, Buffer.from([0])])],
    ["empty", () => Buffer.alloc(0)],
  ] as const)("a list with %s is damaged", async (name, change) => {
    const location = copy(`${name.replaceAll(" ", "-")}.bin`, change);
    expect(passwordListStatus(location)).toEqual({ failure: "damaged", state: "failed" });
    // Before any rule: even a too-short password gets the list's failure, not a length refusal.
    for (const candidate of [STRONG, "short"]) {
      await expect(verdict(candidate, location)).rejects.toBeInstanceOf(
        PasswordListUnavailableError,
      );
    }
  });

  it("a missing list, and one that can't be read, are failures too", () => {
    expect(passwordListStatus(pathToFileURL(join(directory, "absent.bin")))).toEqual({
      failure: "missing",
      state: "failed",
    });
    // A directory where the file should be: present, but not readable as a file.
    expect(passwordListStatus(pathToFileURL(directory))).toEqual({
      failure: "unreadable",
      state: "failed",
    });
  });

  it("says what failed in fixed words, never with a path or a cause", () => {
    try {
      loadPasswordList(pathToFileURL(join(directory, "absent-too.bin")));
      throw new Error("expected a failure");
    } catch (error) {
      expect(error).toBeInstanceOf(PasswordListUnavailableError);
      const text = `${(error as Error).message} ${(error as Error).stack}`;
      expect(text).toBe(
        "The common-password list is missing. PasswordListUnavailableError: The common-password list is missing.",
      );
      expect(text).not.toContain(directory);
    }
  });
});

describe("no network (ADR 0101 §4)", () => {
  it("loads and looks up with every way out of the process refused", () => {
    const refused = () => {
      throw new Error("network used");
    };
    const spies = [
      vi.spyOn(globalThis, "fetch").mockImplementation(refused),
      vi.spyOn(net, "connect").mockImplementation(refused),
      vi.spyOn(net, "createConnection").mockImplementation(refused),
      vi.spyOn(dns, "lookup").mockImplementation(refused),
    ];
    try {
      // A fresh location, so the list is really read here rather than taken from the cache.
      const list = loadPasswordList(copy("offline.bin"));
      expect(list.entries).toBe(PASSWORD_LIST_PIN.entries);
      expect(list.includes(LISTED_EXACT[0] as string)).toBe(true);
      expect(list.includes(STRONG)).toBe(false);
      for (const spy of spies) {
        expect(spy).not.toHaveBeenCalled();
      }
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
    }
  });
});
