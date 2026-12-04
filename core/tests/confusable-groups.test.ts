import { describe, expect, it } from "vitest";
import { ConfusableGroups } from "../src/account/confusable-groups.js";

/**
 * Confusable groups (ADR 0100 design §7, step 273d): identifiers linked when trimming, NFC, or
 * lowercasing alone makes them equal; a group is a connected component, counted once. Identifiers
 * are built from code points.
 */

const cp = (...points: number[]) => String.fromCodePoint(...points);
const count = (identifiers: readonly string[], limit?: number) => {
  const groups = new ConfusableGroups(limit);
  for (const identifier of identifiers) groups.add(identifier);
  return groups.result();
};

describe("confusable groups", () => {
  it("links identifiers that one operation makes equal", () => {
    expect(count(["a", `${cp(0xa0)}a`])).toEqual({ accounts: 2, counted: true, groups: 1 }); // trim
    expect(count(["a", `a${cp(0xfeff)}`])).toEqual({ accounts: 2, counted: true, groups: 1 }); // trim
    expect(count([`caf${cp(0xe9)}`, `cafe${cp(0x301)}`])).toEqual({
      accounts: 2,
      counted: true,
      groups: 1,
    }); // NFC
    expect(count(["Ab", "ab"])).toEqual({ accounts: 2, counted: true, groups: 1 }); // lowercase
    // Lowercasing is locale-independent: U+0130 becomes `i` and U+0307.
    expect(count([cp(0x130), `i${cp(0x307)}`])).toEqual({ accounts: 2, counted: true, groups: 1 });
  });

  it("never links identifiers no single operation makes equal: no composite key", () => {
    // Trimming leaves `A`, lowercasing leaves the space: not linked, whatever their composition says.
    expect(count([" A", "a"])).toEqual({ accounts: 0, counted: true, groups: 0 });
    expect(count([`${cp(0xa0)}A`, "a"])).toEqual({ accounts: 0, counted: true, groups: 0 });
  });

  it("uses canonical composition only, never compatibility normalization or case folding", () => {
    expect(count([cp(0xfb01), "fi"])).toEqual({ accounts: 0, counted: true, groups: 0 }); // NFKC would
    expect(count([cp(0x2460), "1"])).toEqual({ accounts: 0, counted: true, groups: 0 }); // NFKC would
    expect(count(["ß", "ss", "SS"])).toEqual({ accounts: 2, counted: true, groups: 1 }); // ss and SS only
    expect(count([cp(0x212b), cp(0xc5)])).toEqual({ accounts: 2, counted: true, groups: 1 }); // Å sign: canonical
  });

  it("counts a group once, however many operations link its members", () => {
    // U+2000 is canonically U+2002, and both are whitespace: equal after trimming and after NFC.
    expect(count([`${cp(0x2000)}a`, `${cp(0x2002)}a`])).toEqual({
      accounts: 2,
      counted: true,
      groups: 1,
    });
    expect(count([`${cp(0x2000)}A`, `${cp(0x2002)}A`, `${cp(0x2002)}a`])).toEqual({
      accounts: 3,
      counted: true,
      groups: 1,
    });
  });

  it("joins identifiers through other Accounts: a connected component", () => {
    // ` a` links to `a` by trimming, and `a` to `A` by lowercasing: one group of three.
    expect(count([" a", "a", "A"])).toEqual({ accounts: 3, counted: true, groups: 1 });
    // Without the bridge, ` a` and `A` stay apart.
    expect(count([" a", "A"])).toEqual({ accounts: 0, counted: true, groups: 0 });
    expect(count([" a", "a", "A", "b", "B", "c", `${cp(0xa0)}c`, "d"])).toEqual({
      accounts: 7,
      counted: true,
      groups: 3,
    });
  });

  it("counts the same groups in any order", () => {
    const identifiers = [
      " a",
      "a",
      "A",
      "b",
      "B",
      "c",
      `${cp(0xa0)}c`,
      "d",
      `caf${cp(0xe9)}`,
      `cafe${cp(0x301)}`,
    ];
    const expected = count(identifiers);
    for (let rotation = 0; rotation < identifiers.length; rotation += 1) {
      const rotated = [...identifiers.slice(rotation), ...identifiers.slice(0, rotation)];
      expect(count(rotated)).toEqual(expected);
      expect(count([...rotated].reverse())).toEqual(expected);
    }
  });

  it("finds nothing among ordinary generated identifiers", () => {
    const generated = Array.from(
      { length: 2000 },
      (_, index) => `Xq7Rk2mTz9LwB4nVp8sYc3dH${String(index).padStart(8, "0")}`,
    );
    expect(count(generated)).toEqual({ accounts: 0, counted: true, groups: 0 });
  });

  it("claims nothing past its bound, and counts exactly at it", () => {
    expect(count(["a", "A", "b"], 3)).toEqual({ accounts: 2, counted: true, groups: 1 });
    expect(count(["a", "A", "b", "c"], 3)).toEqual({ counted: false, limit: 3 });
  });
});
