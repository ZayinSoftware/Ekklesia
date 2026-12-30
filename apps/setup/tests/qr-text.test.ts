import { encode } from "uqr";
import { describe, expect, it } from "vitest";
import { qrText } from "../src/index.js";

const LINK = "https://zayinsoftware.github.io/Ekklesia/#192.168.100.200/R3HNV6EC";
const COLOURS = "  \u001b[38;5;16;48;5;231m";
const NONE = "\u001b[0m";

describe("the QR code in the terminal", () => {
  const lines = qrText(LINK).split("\n").slice(0, -1);
  /** The modules a camera sees: each line is two rows of them. */
  const seen = lines.flatMap((line) => {
    const cells = [...line.slice(COLOURS.length, -NONE.length)];
    return [cells.map((cell) => "█▀".includes(cell)), cells.map((cell) => "█▄".includes(cell))];
  });

  it("is the link's, with the space around it that a camera needs", () => {
    const { data, size } = encode(LINK, { border: 4, ecc: "L" });
    expect(seen.slice(0, size)).toEqual(data);
    expect(seen.slice(size).flat()).not.toContain(true);
    expect(data.slice(0, 4).concat(data.slice(-4)).flat()).not.toContain(true);
  });

  it("fits the smallest usual terminal", () => {
    expect(lines.length).toBeLessThanOrEqual(24);
    expect(seen[0]?.length).toBeLessThanOrEqual(78);
  });

  it("is black on white on every line, and leaves the terminal's colours as they were", () => {
    for (const line of lines) {
      expect(line.startsWith(COLOURS)).toBe(true);
      expect(line.endsWith(NONE)).toBe(true);
    }
  });
});
