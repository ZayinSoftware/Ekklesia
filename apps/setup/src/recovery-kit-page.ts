import { type KitValue, type RecoveryKit, recoveryKitLine } from "@ekklesia/setup-link";

/**
 * The recovery kit's one page (ADR 0135 §7), as a PDF: made here from the kit's values alone, with the
 * fonts every PDF program has, so nothing is fetched and nothing else is stored. Black on white, for
 * paper. US Letter, with margins that leave it whole on A4 too.
 *
 * Those fonts have the letters of Western Europe. A value with any other one is not printed wrong or
 * in part: the page leaves a line to write it on by hand, and `byHand` says which, for the page in the
 * browser to say so. The line that carries the values for reading the file back has them all.
 */
export interface RecoveryKitPage {
  readonly pdf: Uint8Array;
  readonly byHand: readonly KitValue[];
}

const WIDTH = 612;
const HEIGHT = 792;
const MARGIN = 48;
const RIGHT = WIDTH - MARGIN;
const VALUE_LEFT = 172.5;
const VALUE_WIDTH = RIGHT - VALUE_LEFT;

const INK = "0.125 0.122 0.157";
const MUTED = "0.357 0.349 0.4";
const RULE = "0.859 0.855 0.89";
const PANEL = "0.945 0.945 0.965";

type Font = "regular" | "bold" | "mono" | "monoBold";
const FONTS: Readonly<Record<Font, { name: string; key: string }>> = {
  regular: { name: "Helvetica", key: "F1" },
  bold: { name: "Helvetica-Bold", key: "F2" },
  mono: { name: "Courier", key: "F3" },
  monoBold: { name: "Courier-Bold", key: "F4" },
};

/** Helvetica-Bold's widths, for the characters from the space to the tilde, in thousandths. */
const BOLD_WIDTHS = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667,
  611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556,
  278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];
const COURIER_WIDTH = 600;

function characterWidth(font: Font, character: string): number {
  if (font === "mono" || font === "monoBold") {
    return COURIER_WIDTH;
  }
  // An accented letter is as wide as the letter; anything else is taken as the widest.
  const [letter = ""] = character.normalize("NFD");
  return BOLD_WIDTHS[letter.charCodeAt(0) - 32] ?? 1000;
}

const width = (font: Font, size: number, value: string): number =>
  ([...value].reduce((sum, character) => sum + characterWidth(font, character), 0) * size) / 1000;

/** WinAnsi's characters between 0x80 and 0x9F; the rest of it is Latin-1. */
const WIN_ANSI = "€ ‚ƒ„…†‡ˆ‰Š‹Œ Ž  ‘’“”•–—˜™š›œ žŸ";

/** A character's byte in the fonts' encoding, or undefined when they can't show it. */
function encoded(character: string): number | undefined {
  const code = character.codePointAt(0) ?? 0;
  if ((code >= 0x20 && code <= 0x7e) || (code > 0xa0 && code <= 0xff && code !== 0xad)) {
    return code;
  }
  const place = WIN_ANSI.indexOf(character);
  return place < 0 ? undefined : 0x80 + place;
}

const printable = (value: string): boolean =>
  [...value].every((character) => encoded(character) !== undefined);

function literal(value: string): string {
  const characters = [...value].map((character) => {
    const byte = encoded(character) ?? 0x3f;
    return byte > 0x7e || "()\\".includes(character)
      ? `\\${byte.toString(8).padStart(3, "0")}`
      : character;
  });
  return `(${characters.join("")})`;
}

const at = (value: number): string => String(Math.round(value * 100) / 100);

/** What is drawn, from the top down; a PDF counts from the bottom, whose place is known at the end. */
class Drawing {
  readonly #operators: ((height: number) => string)[] = [];

  text(x: number, y: number, size: number, runs: [Font, string][], colour = INK, spacing = 0) {
    const shown = runs
      .map(([font, value]) => `/${FONTS[font].key} ${at(size)} Tf ${literal(value)} Tj`)
      .join(" ");
    this.#operators.push(
      (height) => `BT ${colour} rg ${at(spacing)} Tc ${at(x)} ${at(height - y)} Td ${shown} ET`,
    );
  }

  line(x: number, y: number, to: number, colour = RULE, thickness = 0.75) {
    this.path(
      [`${at(x)} @${at(y)} m ${at(to)} @${at(y)} l`],
      `${colour} RG ${at(thickness)} w`,
      "S",
    );
  }

  box(
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    paint: "S" | "f",
    colour: string,
  ) {
    // A quarter of a circle, as near as four curves come to one.
    const near = radius * 0.4477;
    const [right, bottom] = [x + w, y + h];
    const point = (px: number, py: number) => `${at(px)} @${at(py)}`;
    this.path(
      [
        `${point(x + radius, y)} m ${point(right - radius, y)} l`,
        `${point(right - near, y)} ${point(right, y + near)} ${point(right, y + radius)} c`,
        `${point(right, bottom - radius)} l`,
        `${point(right, bottom - near)} ${point(right - near, bottom)} ${point(right - radius, bottom)} c`,
        `${point(x + radius, bottom)} l`,
        `${point(x + near, bottom)} ${point(x, bottom - near)} ${point(x, bottom - radius)} c`,
        `${point(x, y + radius)} l`,
        `${point(x, y + near)} ${point(x + near, y)} ${point(x + radius, y)} c h`,
      ],
      `${colour} ${paint === "S" ? "RG 1.5 w" : "rg"}`,
      paint,
    );
  }

  path(segments: string[], style: string, paint: string) {
    const all = `q ${style} ${segments.join(" ")} ${paint} Q`;
    this.#operators.push((height) =>
      all.replace(/@(-?[\d.]+)/g, (_, y: string) => at(height - Number(y))),
    );
  }

  content(height: number): string {
    return this.#operators.map((operator) => operator(height)).join("\n");
  }
}

/** A value in as many lines as it takes: smaller first, then broken where a line is full. */
function fitted(font: Font, value: string): { size: number; lines: string[] } {
  const size =
    [12.75, 10.5].find((candidate) => width(font, candidate, value) <= VALUE_WIDTH) ?? 8.5;
  const lines = [""];
  for (const character of value) {
    const last = lines.length - 1;
    if (width(font, size, `${lines[last]}${character}`) > VALUE_WIDTH) {
      lines.push(character);
    } else {
      lines[last] += character;
    }
  }
  return { size, lines };
}

const MONTHS =
  "January February March April May June July August September October November December".split(
    " ",
  );
function day(made: string): string {
  const [year, month, date] = made.split("-");
  return `${MONTHS[Number(month) - 1] ?? month} ${Number(date)}, ${year}`;
}

export function recoveryKitPage(kit: RecoveryKit): RecoveryKitPage {
  const line = recoveryKitLine(kit);
  const drawing = new Drawing();
  const byHand: KitValue[] = [];

  drawing.text(MARGIN, 73, 28.5, [["bold", "Recovery kit"]]);
  drawing.box(441, 49.5, 123, 31, 6, "S", INK);
  drawing.text(449.5, 69.5, 12.75, [["bold", "CONFIDENTIAL"]], INK, 1);
  drawing.text(
    MARGIN,
    103,
    13.5,
    [["regular", "This kit unlocks your encrypted backups. Keep two copies in secure"]],
    MUTED,
  );
  drawing.text(MARGIN, 123, 13.5, [["regular", "locations away from this server."]], MUTED);

  drawing.box(MARGIN + 0.75, 151.5, RIGHT - MARGIN - 1.5, 120, 10.5, "S", INK);
  for (const [place, group] of (kit.code.match(/.{4}/g) ?? []).entries()) {
    const middle = 110 + (place % 4) * 130.7;
    drawing.text(middle - 29.5, place < 4 ? 196 : 241.5, 22.5, [["monoBold", group]], INK, 1.35);
  }

  let y = 294;
  const row = (label: string, value: string, kind?: KitValue) => {
    const font = kind === "password" ? "mono" : "bold";
    drawing.line(MARGIN, y, RIGHT);
    drawing.text(MARGIN, y + 23, 12.75, [["regular", label]], MUTED);
    if (kind && !printable(value)) {
      byHand.push(kind);
      drawing.text(VALUE_LEFT, y + 23, 10.5, [["regular", "Write it here by hand:"]], MUTED);
      drawing.line(VALUE_LEFT, y + 50, RIGHT, INK);
      y += 64;
      return;
    }
    const { size, lines } = fitted(font, value);
    let spaces = false;
    for (const [index, part] of lines.entries()) {
      const baseline = y + 23 + index * size * 1.35;
      drawing.text(VALUE_LEFT, baseline, size, [[font, part]]);
      for (const [place, character] of kind === "password" ? [...part].entries() : []) {
        if (character === " ") {
          spaces = true;
          spaceMark(drawing, VALUE_LEFT + width(font, size, part.slice(0, place)), baseline, size);
        }
      }
    }
    y += 37.5 + (lines.length - 1) * size * 1.35;
    if (spaces) {
      spaceMark(drawing, VALUE_LEFT, y - 1, 10.5);
      drawing.text(VALUE_LEFT + 9, y - 1, 10.5, [["regular", "is a space."]], MUTED);
      y += 13;
    }
  };
  if (kit.address !== undefined) {
    row("Address", kit.address, "address");
  }
  row("Backups are on", kit.share.split("/").filter(Boolean).join(" / "), "share");
  // Several servers can keep their backups there. The installer's own kit calls it this too.
  row("Computer's name", kit.computer);
  row("User name", kit.domain ? `${kit.domain}\\${kit.username}` : kit.username, "username");
  row("Password", kit.password, "password");
  row("Kit", `${kit.number}, made ${day(kit.made)}`);

  y += 24;
  drawing.box(MARGIN, y, RIGHT - MARGIN, 135, 10.5, "f", PANEL);
  const steps: [Font, string][][] = [
    [["bold", "If the server is lost"]],
    [
      ["regular", "1. On a new server, run the line at "],
      ["bold", "github.com/ZayinSoftware/Ekklesia"],
      ["regular", "."],
    ],
    [
      ["regular", "2. Choose "],
      ["bold", "Restore a backup"],
      ["regular", "."],
    ],
    [["regular", "3. Use this kit."]],
  ];
  for (const [index, runs] of steps.entries()) {
    drawing.text(MARGIN + 18, y + 30 + index * 28, 12.75, runs);
  }

  // Values as long as they may be make the page longer, never two pages.
  const height = Math.max(HEIGHT, y + 135 + MARGIN);
  return { pdf: document(line, height, drawing.content(height)), byHand };
}

/** An open box under the baseline, where a password has a space. */
function spaceMark(drawing: Drawing, x: number, y: number, size: number) {
  const [left, right, top, bottom] = [
    x + size * 0.08,
    x + size * 0.52,
    y - size * 0.12,
    y + size * 0.1,
  ];
  drawing.path(
    [
      `${at(left)} @${at(top)} m ${at(left)} @${at(bottom)} l`,
      `${at(right)} @${at(bottom)} l ${at(right)} @${at(top)} l`,
    ],
    `${MUTED} RG 0.75 w`,
    "S",
  );
}

/** A PDF of one page, with the kit's line beside its header. */
function document(line: string, height: number, content: string): Uint8Array {
  const fonts = Object.values(FONTS);
  const first = 5;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /Lang (en) /ViewerPreferences << /DisplayDocTitle true >> >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${WIDTH} ${at(height)}] /Contents 4 0 R /Resources << /Font << ${fonts
      .map(({ key }, index) => `/${key} ${first + index} 0 R`)
      .join(" ")} >> >> >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ...fonts.map(
      ({ name }) =>
        `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`,
    ),
    "<< /Title (Recovery kit) >>",
  ];
  let file = `%PDF-1.7\n%\xe2\xe3\xcf\xd3\n${line}\n`;
  const places: number[] = [];
  for (const [index, object] of objects.entries()) {
    places.push(file.length);
    file += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const table = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  file += places.map((place) => `${String(place).padStart(10, "0")} 00000 n \n`).join("");
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\n`;
  file += `startxref\n${table}\n%%EOF\n`;
  return Uint8Array.from(file, (character) => character.charCodeAt(0));
}
