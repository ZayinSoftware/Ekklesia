import { encode } from "uqr";

/** What a QR code needs around it to be found, in modules. */
const QUIET = 4;
/** Black on white, whatever the terminal's own colours are: a camera can miss a code that is not. */
const DARK_ON_LIGHT = "\u001b[38;5;16;48;5;231m";
const AS_IT_WAS = "\u001b[0m";

/** A QR code for a terminal: two rows of modules to a line, because a character is twice as high as wide. */
export function qrText(link: string): string {
  const { data } = encode(link, { border: QUIET, ecc: "L" });
  const lines: string[] = [];
  for (let row = 0; row < data.length; row += 2) {
    const line = (data[row] ?? []).map((upper, column) => {
      const lower = data[row + 1]?.[column] ?? false;
      return upper ? (lower ? "█" : "▀") : lower ? "▄" : " ";
    });
    lines.push(`  ${DARK_ON_LIGHT}${line.join("")}${AS_IT_WAS}\n`);
  }
  return lines.join("");
}
