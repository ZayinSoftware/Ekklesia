import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { SecurityAuditFormatError } from "../src/audit/checkpoint-format.js";
import { SECURITY_AUDIT_EXPORT_MAX_LINE_BYTES } from "../src/audit/export-format.js";
import { readSecurityAuditExportLines } from "../src/audit/export-lines.js";

/**
 * The export's line reader (#274) against the one it replaces. Node's `readline`, as both readers
 * used it before (`createReadStream(path, { encoding: "utf8" })`, `crlfDelay: Infinity`), is kept here
 * as an oracle: on every input that holds none of the deliberate differences, the two yield the same
 * lines, however the bytes are chunked. The deliberate differences are pinned by name below.
 */

const limit = SECURITY_AUDIT_EXPORT_MAX_LINE_BYTES;
const utf8 = (text: string) => Buffer.from(text, "utf8");

async function* chunks(parts: readonly Uint8Array[]): AsyncGenerator<Uint8Array> {
  for (const part of parts) {
    yield part;
  }
}

/** The bytes cut at the given offsets. */
function cut(bytes: Uint8Array, at: readonly number[]): Uint8Array[] {
  const points = [
    ...new Set([0, ...at.filter((n) => n > 0 && n < bytes.length), bytes.length]),
  ].sort((a, b) => a - b);
  return points.slice(1).map((end, index) => bytes.subarray(points[index], end));
}

async function lines(parts: readonly Uint8Array[]): Promise<string[]> {
  const found: string[] = [];
  for await (const line of readSecurityAuditExportLines(chunks(parts))) {
    found.push(line);
  }
  return found;
}

/** The earlier reader: the stream's UTF-8 decoder, then readline. */
async function readlineLines(parts: readonly Uint8Array[]): Promise<string[]> {
  const stream = new Readable({ read() {} });
  stream.setEncoding("utf8");
  for (const part of parts) {
    stream.push(Buffer.from(part));
  }
  stream.push(null);
  const found: string[] = [];
  for await (const line of createInterface({
    input: stream,
    crlfDelay: Number.POSITIVE_INFINITY,
  })) {
    found.push(line);
  }
  return found;
}

async function refusal(parts: readonly Uint8Array[]): Promise<string> {
  try {
    await lines(parts);
  } catch (error) {
    return error instanceof SecurityAuditFormatError ? error.code : `other: ${String(error)}`;
  }
  return "accepted";
}

let seed = 0x274;
function next(): number {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed;
}
const pick = <T>(from: readonly T[]): T => from[next() % from.length] as T;

describe("the export's line reader agrees with the earlier one wherever it should (#274)", () => {
  it("yields the same lines as readline on generated exports, under any chunking", async () => {
    // Characters of every UTF-8 length, JSON's own, and whitespace readline doesn't split at.
    const alphabet = [
      "a",
      "Z",
      "0",
      "{",
      "}",
      '"',
      ":",
      ",",
      " ",
      "\t",
      "é",
      "漢",
      "😀",
      "\u0085",
      " ",
    ];
    for (let round = 0; round < 300; round += 1) {
      const count = next() % 6;
      const body = Array.from({ length: count }, () =>
        Array.from({ length: next() % 40 }, () => pick(alphabet)).join(""),
      );
      const separator = pick(["\n", "\r\n"]);
      const ending = pick(["", "\n", "\r\n", "\r"]);
      const text = body.join(separator) + (count > 0 ? ending : "");
      const bytes = utf8(text);
      const at = Array.from({ length: next() % 8 }, () => next() % (bytes.length + 1));
      const parts = cut(bytes, at);
      expect(await lines(parts), JSON.stringify(text)).toEqual(await readlineLines(parts));
    }
  });

  it("keeps the supported final-line behaviour: a final LF, CRLF, or CR adds no line; a line without one is read; an empty file has none; blank lines are yielded for the consumer to skip", async () => {
    for (const [text, expected] of [
      ["", []],
      ["\n", [""]],
      ["a", ["a"]],
      ["a\n", ["a"]],
      ["a\r\n", ["a"]],
      ["a\r", ["a"]],
      ["a\n\nb", ["a", "", "b"]],
      ["a\r\n\r\nb\r\n", ["a", "", "b"]],
    ] as const) {
      expect(await lines([utf8(text)]), JSON.stringify(text)).toEqual(expected);
      expect(await readlineLines([utf8(text)]), JSON.stringify(text)).toEqual(expected);
    }
  });

  it("keeps a byte-order mark, so JSON refuses it as it did", async () => {
    expect(await lines([utf8('﻿{"type":"end"}\n')])).toEqual(['﻿{"type":"end"}']);
    expect(await readlineLines([utf8('﻿{"type":"end"}\n')])).toEqual(['﻿{"type":"end"}']);
  });
});

describe("the deliberate differences, each by name (#274)", () => {
  it("U+2028 and U+2029 are ordinary characters: they never end a line, readline's did", async () => {
    for (const separator of [" ", " ", "  "]) {
      const text = `{"id":"a${separator}b"}\n{"id":"c"}\n`;
      expect(await lines([utf8(text)])).toEqual([`{"id":"a${separator}b"}`, '{"id":"c"}']);
      expect((await readlineLines([utf8(text)])).length).toBeGreaterThan(2);
    }
  });

  it("refuses a CR anywhere but before an LF or at the file's end; readline ended a line there", async () => {
    for (const text of ["a\rb\n", '{"type":\r"end"}\n', "a\r\rb\n", "a\r\r\n", "x\ny\rz"]) {
      expect(await refusal([utf8(text)]), JSON.stringify(text)).toBe("export-line-invalid");
    }
    expect(await readlineLines([utf8("a\rb\n")])).toEqual(["a", "b"]);
  });

  it("refuses malformed UTF-8, never substituting U+FFFD as readline's decoder did", async () => {
    for (const bytes of [
      [0x61, 0xff, 0x62, 0x0a],
      [0x61, 0xc3, 0x0a], // a sequence cut by the LF
      [0x61, 0xe2, 0x80, 0x0a], // U+2028 cut short
      [0xed, 0xa0, 0x80, 0x0a], // a lone surrogate's encoding
      [0xc0, 0xaf, 0x0a], // an overlong encoding
      [0x61, 0xe2, 0x80], // cut short at the end of the file
    ]) {
      expect(await refusal([Uint8Array.from(bytes)]), JSON.stringify(bytes)).toBe(
        "export-line-invalid",
      );
    }
    expect(await readlineLines([Uint8Array.from([0x61, 0xff, 0x62, 0x0a])])).toEqual(["a�b"]);
  });

  it("refuses a decoded string rather than trust a substitution already made", async () => {
    const source = (async function* () {
      yield "already decoded" as unknown as Uint8Array;
    })();
    await expect(
      (async () => {
        for await (const _ of readSecurityAuditExportLines(source)) {
          // nothing
        }
      })(),
    ).rejects.toThrow(TypeError);
  });
});

describe("chunk boundaries never change a line (#274)", () => {
  const text = '{"a":"x y z","b":"é漢😀"}\r\n{"c":1}\n';
  const bytes = utf8(text);
  const expected = ['{"a":"x y z","b":"é漢😀"}', '{"c":1}'];
  const offsetOf = (needle: string) => bytes.indexOf(utf8(needle));

  it("splits inside U+2028 and U+2029, inside every other multibyte character, between CR and LF, and on either side of an LF", async () => {
    const cuts: Record<string, number[]> = {
      "inside U+2028 (after its first byte)": [offsetOf(" ") + 1],
      "inside U+2028 (before its last byte)": [offsetOf(" ") + 2],
      "inside U+2029": [offsetOf(" ") + 1, offsetOf(" ") + 2],
      "inside é": [offsetOf("é") + 1],
      "inside 漢": [offsetOf("漢") + 1, offsetOf("漢") + 2],
      "inside 😀": [offsetOf("😀") + 1, offsetOf("😀") + 2, offsetOf("😀") + 3],
      "between CR and LF": [offsetOf("\r\n") + 1],
      "just before an LF": [offsetOf("\r\n") + 1, bytes.lastIndexOf(0x0a)],
      "just after an LF": [offsetOf("\r\n") + 2],
    };
    for (const [name, at] of Object.entries(cuts)) {
      expect(await lines(cut(bytes, at)), name).toEqual(expected);
    }
  });

  it("reads a record spread over one-byte chunks, and several records in one chunk", async () => {
    expect(
      await lines(
        cut(
          bytes,
          Array.from({ length: bytes.length }, (_, i) => i),
        ),
      ),
    ).toEqual(expected);
    const many = utf8(`${'{"n":1}\n'.repeat(50)}{"n":2}`);
    expect(await lines([many])).toEqual([...Array(50).fill('{"n":1}'), '{"n":2}']);
  });
});

describe("the 1 MiB line bound, as before, now enforced while streaming (#274)", () => {
  const filled = (count: number, character = "a") => utf8(character.repeat(count));

  it("accepts a line of exactly the bound, and refuses one byte more, counting bytes, not characters", async () => {
    expect((await lines([filled(limit), utf8("\n")]))[0]?.length).toBe(limit);
    expect(await refusal([filled(limit + 1), utf8("\n")])).toBe("export-line-too-large");
    // A CRLF's CR is not counted, as readline did not count it.
    expect((await lines([filled(limit), utf8("\r\n")]))[0]?.length).toBe(limit);
    expect(await refusal([filled(limit + 1), utf8("\r\n")])).toBe("export-line-too-large");
    // The final line, with no LF, is bounded the same way.
    expect((await lines([filled(limit)]))[0]?.length).toBe(limit);
    expect(await refusal([filled(limit + 1)])).toBe("export-line-too-large");
    expect((await lines([filled(limit), utf8("\r")]))[0]?.length).toBe(limit);
    // Three-byte characters: the bound is in bytes.
    const third = Math.floor(limit / 3);
    expect(
      (await lines([filled(third, "漢"), filled(limit - third * 3), utf8("\n")]))[0],
    ).toHaveLength(third + (limit - third * 3));
    expect(await refusal([filled(third + 1, "漢"), utf8("\n")])).toBe(
      third * 3 + 3 > limit ? "export-line-too-large" : "accepted",
    );
  });

  it("refuses a line that never ends as soon as it passes the bound, holding no more than the bound, a CR, and one chunk", async () => {
    let read = 0;
    // Three times the bound, so a reader that waited for the line's end would read it all.
    const endless = (async function* () {
      const piece = new Uint8Array(65_536).fill(0x61);
      while (read < 3 * limit) {
        read += piece.length;
        yield piece;
      }
    })();
    await expect(
      (async () => {
        for await (const _ of readSecurityAuditExportLines(endless)) {
          // nothing
        }
      })(),
    ).rejects.toMatchObject({ code: "export-line-too-large" });
    expect(read).toBeLessThanOrEqual(limit + 1 + 65_536);
  });
});

describe("the stream's own behaviour is kept (#274)", () => {
  it("passes a read failure on unchanged, never as a format error", async () => {
    const failure = new Error("disk");
    const failing = (async function* () {
      yield utf8('{"a":1}\n');
      throw failure;
    })();
    const seen: string[] = [];
    await expect(
      (async () => {
        for await (const line of readSecurityAuditExportLines(failing)) {
          seen.push(line);
        }
      })(),
    ).rejects.toBe(failure);
    expect(seen).toEqual(['{"a":1}']);
  });

  it("closes the stream when the reader stops early or a line is refused, and decodes nothing it wasn't asked for", async () => {
    const early = Readable.from([utf8('{"a":1}\n{"b":2}\n'), Uint8Array.from([0xff, 0x0a])], {
      objectMode: false,
    });
    for await (const line of readSecurityAuditExportLines(early)) {
      expect(line).toBe('{"a":1}');
      break;
    }
    expect(early.destroyed).toBe(true);

    const refused = Readable.from([utf8("ok\n"), Uint8Array.from([0xff, 0x0a]), utf8("never\n")], {
      objectMode: false,
    });
    await expect(
      (async () => {
        for await (const _ of readSecurityAuditExportLines(refused)) {
          // nothing
        }
      })(),
    ).rejects.toMatchObject({ code: "export-line-invalid" });
    expect(refused.destroyed).toBe(true);
  });
});
