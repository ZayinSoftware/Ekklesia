import { readdirSync, readFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { INSTALLATION_LOGO_MAX_BYTES } from "../src/installation/logo-checks.js";
import {
  checkPngLogo,
  PNG_ANCILLARY_MAX_INFLATED_BYTES,
  PNG_ANCILLARY_MAX_TOTAL_INFLATED_BYTES,
  PNG_LOGO_MAX_DIMENSION,
} from "../src/installation/logo-png.js";

/**
 * ADR 0102 §9: a PNG logo is checked for its structure, its decoded dimensions, and what each
 * compressed part inflates to, without decoding pixels. Every file here is built in the test, so each
 * case changes exactly one thing about an otherwise valid image.
 */

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Uint8Array = Buffer.alloc(0)): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

interface HeaderFields {
  width?: number;
  height?: number;
  bitDepth?: number;
  colourType?: number;
  interlace?: number;
}

function ihdr(fields: HeaderFields = {}): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(fields.width ?? 2, 0);
  data.writeUInt32BE(fields.height ?? 2, 4);
  data[8] = fields.bitDepth ?? 8;
  data[9] = fields.colourType ?? 6;
  data[10] = 0;
  data[11] = 0;
  data[12] = fields.interlace ?? 0;
  return chunk("IHDR", data);
}

/** Raw scanlines for an 8-bit RGBA image: filter byte 0, then zeroed pixels. */
function rgbaRows(width: number, height: number, filter = 0): Buffer {
  const row = Buffer.alloc(1 + width * 4);
  row[0] = filter;
  return Buffer.concat(Array.from({ length: height }, () => row));
}

function png(...chunks: Buffer[]): Buffer {
  return Buffer.concat([SIGNATURE, ...chunks]);
}

function validPng(width = 2, height = 2): Buffer {
  return png(
    ihdr({ height, width }),
    chunk("IDAT", deflateSync(rgbaRows(width, height))),
    chunk("IEND"),
  );
}

function reason(bytes: Uint8Array): string {
  const result = checkPngLogo(bytes);
  return result.ok ? "accepted" : result.reason;
}

describe("a valid PNG", () => {
  it("accepts a small RGBA image", () => {
    expect(checkPngLogo(validPng())).toEqual({ ok: true });
  });

  it("accepts the largest dimensions, and an image split across several IDAT chunks", () => {
    const compressed = deflateSync(rgbaRows(PNG_LOGO_MAX_DIMENSION, 1));
    const half = Math.floor(compressed.length / 2);
    const bytes = png(
      ihdr({ height: 1, width: PNG_LOGO_MAX_DIMENSION }),
      chunk("IDAT", compressed.subarray(0, half)),
      chunk("IDAT", compressed.subarray(half)),
      chunk("IEND"),
    );
    expect(reason(bytes)).toBe("accepted");
  });

  it("accepts an indexed image with its palette, and ordinary ancillary chunks", () => {
    const row = Buffer.from([0, 0b0001_1011]);
    const bytes = png(
      ihdr({ bitDepth: 2, colourType: 3, height: 2, width: 4 }),
      chunk("PLTE", Buffer.alloc(4 * 3)),
      chunk("tRNS", Buffer.from([0, 255])),
      chunk("pHYs", Buffer.alloc(9)),
      chunk("tEXt", Buffer.from("Software\0Example", "latin1")),
      chunk("zTXt", Buffer.concat([Buffer.from("Comment\0\0", "latin1"), deflateSync("text")])),
      chunk("IDAT", deflateSync(Buffer.concat([row, row]))),
      chunk("IEND"),
    );
    expect(reason(bytes)).toBe("accepted");
  });

  it("accepts an Adam7-interlaced image, sized pass by pass", () => {
    // A 3×3 8-bit greyscale image has passes 1 (1×1), 2 and 3 (none), 4 (1×1), 5 (2×1), 6 (1×2)
    // and 7 (3×1): rows of 2, 2, 3, 2, 2 and 4 bytes, filter bytes included.
    const passes = Buffer.alloc(15);
    const header = ihdr({ bitDepth: 8, colourType: 0, height: 3, interlace: 1, width: 3 });
    expect(reason(png(header, chunk("IDAT", deflateSync(passes)), chunk("IEND")))).toBe("accepted");
    // One byte more or less than the passes imply is not the image the header describes.
    for (const length of [14, 16]) {
      const bytes = png(header, chunk("IDAT", deflateSync(Buffer.alloc(length))), chunk("IEND"));
      expect(reason(bytes)).toBe("png-image-data");
    }
  });

  it("accepts what real encoders write: every colour type, low and high bit depths, interlaced", () => {
    // Written by ImageMagick and Pillow, not by this test, so the check is proven against encoders
    // that were not written to agree with it.
    const directory = new URL("fixtures/installation-logo/", import.meta.url);
    const files = readdirSync(directory).filter((name) => name.endsWith(".png"));
    expect(files.length).toBeGreaterThanOrEqual(7);
    for (const name of files) {
      expect([name, checkPngLogo(readFileSync(new URL(name, directory)))]).toEqual([
        name,
        { ok: true },
      ]);
    }
  });
});

describe("size and signature", () => {
  it("refuses an empty file and one over the size limit", () => {
    expect(checkPngLogo(Buffer.alloc(0))).toMatchObject({ code: "INSTALLATION_LOGO_TOO_LARGE" });
    const oversized = Buffer.concat([validPng(), Buffer.alloc(INSTALLATION_LOGO_MAX_BYTES)]);
    expect(checkPngLogo(oversized)).toMatchObject({ code: "INSTALLATION_LOGO_TOO_LARGE" });
  });

  it("refuses a file that is not a PNG", () => {
    expect(checkPngLogo(Buffer.from("<svg/>"))).toMatchObject({
      code: "INSTALLATION_LOGO_UNSUPPORTED_TYPE",
    });
  });
});

describe("structure", () => {
  it("refuses a chunk whose checksum does not match", () => {
    const bytes = validPng();
    bytes.writeUInt8((bytes.readUInt8(bytes.length - 20) ^ 0xff) & 0xff, bytes.length - 20);
    expect(reason(bytes)).toBe("png-checksum");
  });

  it("refuses a truncated file and a chunk longer than the file", () => {
    const bytes = validPng();
    expect(reason(bytes.subarray(0, bytes.length - 12))).toBe("png-end");
    expect(reason(bytes.subarray(0, bytes.length - 3))).toBe("png-truncated");
    const long = Buffer.from(bytes);
    long.writeUInt32BE(1_000_000, SIGNATURE.length + 25);
    expect(reason(long)).toBe("png-chunk-length");
  });

  it("refuses a file that does not start with IHDR, or has a second one", () => {
    expect(reason(png(chunk("IDAT", deflateSync(rgbaRows(2, 2))), ihdr(), chunk("IEND")))).toBe(
      "png-header",
    );
    expect(
      reason(png(ihdr(), ihdr(), chunk("IDAT", deflateSync(rgbaRows(2, 2))), chunk("IEND"))),
    ).toBe("png-header");
  });

  it("refuses an invalid bit depth for the colour type, and a zero dimension", () => {
    expect(
      reason(
        png(
          ihdr({ bitDepth: 4, colourType: 6 }),
          chunk("IDAT", deflateSync(rgbaRows(2, 2))),
          chunk("IEND"),
        ),
      ),
    ).toBe("png-header");
    expect(
      reason(png(ihdr({ width: 0 }), chunk("IDAT", deflateSync(Buffer.alloc(0))), chunk("IEND"))),
    ).toBe("png-header");
  });

  it("refuses anything after IEND, a non-empty IEND, and a missing IEND", () => {
    expect(reason(Buffer.concat([validPng(), chunk("tEXt", Buffer.from("a\0b"))]))).toBe(
      "png-data-after-end",
    );
    expect(
      reason(
        png(ihdr(), chunk("IDAT", deflateSync(rgbaRows(2, 2))), chunk("IEND", Buffer.from([0]))),
      ),
    ).toBe("png-end");
    expect(reason(png(ihdr(), chunk("IDAT", deflateSync(rgbaRows(2, 2)))))).toBe("png-end");
  });

  it("refuses image data split by another chunk", () => {
    const compressed = deflateSync(rgbaRows(2, 2));
    const bytes = png(
      ihdr(),
      chunk("IDAT", compressed.subarray(0, 4)),
      chunk("tEXt", Buffer.from("a\0b")),
      chunk("IDAT", compressed.subarray(4)),
      chunk("IEND"),
    );
    expect(reason(bytes)).toBe("png-image-data-split");
  });

  it("refuses an indexed image without a palette, and a palette where none is allowed", () => {
    const row = Buffer.from([0, 0]);
    expect(
      reason(
        png(
          ihdr({ colourType: 3, height: 1, width: 1 }),
          chunk("IDAT", deflateSync(row)),
          chunk("IEND"),
        ),
      ),
    ).toBe("png-palette");
    expect(
      reason(
        png(
          ihdr({ colourType: 0, height: 1, width: 1 }),
          chunk("PLTE", Buffer.alloc(3)),
          chunk("IDAT", deflateSync(row)),
          chunk("IEND"),
        ),
      ),
    ).toBe("png-palette");
  });

  it("refuses an unknown critical chunk, and APNG animation", () => {
    expect(
      reason(
        png(
          ihdr(),
          chunk("ZZZZ", Buffer.alloc(1)),
          chunk("IDAT", deflateSync(rgbaRows(2, 2))),
          chunk("IEND"),
        ),
      ),
    ).toBe("png-unknown-critical-chunk");
    const animated = png(
      ihdr(),
      chunk("acTL", Buffer.alloc(8)),
      chunk("IDAT", deflateSync(rgbaRows(2, 2))),
      chunk("IEND"),
    );
    expect(checkPngLogo(animated)).toMatchObject({
      code: "INSTALLATION_LOGO_UNSAFE",
      reason: "png-animation",
    });
  });

  it("refuses a chunk type that is not four letters", () => {
    expect(
      reason(
        png(
          ihdr(),
          chunk("t3Xt", Buffer.alloc(1)),
          chunk("IDAT", deflateSync(rgbaRows(2, 2))),
          chunk("IEND"),
        ),
      ),
    ).toBe("png-chunk-type");
  });
});

describe("decoded size and resource limits", () => {
  it("refuses dimensions over the limit, whatever the file's size", () => {
    const bytes = png(
      ihdr({ height: 1, width: PNG_LOGO_MAX_DIMENSION + 1 }),
      chunk("IDAT", deflateSync(rgbaRows(PNG_LOGO_MAX_DIMENSION + 1, 1))),
      chunk("IEND"),
    );
    expect(checkPngLogo(bytes)).toMatchObject({
      code: "INSTALLATION_LOGO_TOO_COMPLEX",
      reason: "png-dimensions",
    });
  });

  it("refuses image data that inflates past what the header describes (a decompression bomb)", () => {
    // 64 MiB of zeros compresses to about 64 KiB; only 2×2 pixels' worth may be inflated.
    const bomb = deflateSync(Buffer.alloc(64 * 1024 * 1024), { level: 9 });
    expect(bomb.length).toBeLessThan(INSTALLATION_LOGO_MAX_BYTES);
    expect(reason(png(ihdr(), chunk("IDAT", bomb), chunk("IEND")))).toBe("png-image-data");
  });

  it("refuses image data shorter than the header describes, and corrupt image data", () => {
    expect(reason(png(ihdr(), chunk("IDAT", deflateSync(rgbaRows(2, 1))), chunk("IEND")))).toBe(
      "png-image-data",
    );
    expect(reason(png(ihdr(), chunk("IDAT", Buffer.from("not deflate")), chunk("IEND")))).toBe(
      "png-image-data",
    );
  });

  it("refuses a row with an unknown filter type", () => {
    expect(reason(png(ihdr(), chunk("IDAT", deflateSync(rgbaRows(2, 2, 5))), chunk("IEND")))).toBe(
      "png-row-filter",
    );
  });

  it("refuses a compressed ancillary chunk that inflates past its bound", () => {
    const bomb = deflateSync(Buffer.alloc(PNG_ANCILLARY_MAX_INFLATED_BYTES + 1), { level: 9 });
    for (const ancillary of [
      chunk("zTXt", Buffer.concat([Buffer.from("Comment\0\0", "latin1"), bomb])),
      chunk("iCCP", Buffer.concat([Buffer.from("profile\0\0", "latin1"), bomb])),
      chunk("iTXt", Buffer.concat([Buffer.from("Comment\0\x01\0en\0\0", "latin1"), bomb])),
    ]) {
      const bytes = png(
        ihdr(),
        ancillary,
        chunk("IDAT", deflateSync(rgbaRows(2, 2))),
        chunk("IEND"),
      );
      expect(checkPngLogo(bytes)).toMatchObject({
        code: "INSTALLATION_LOGO_TOO_COMPLEX",
        reason: "png-ancillary-inflate",
      });
    }
  });

  it("refuses compressed ancillary chunks that each fit but together inflate past the file's budget", () => {
    // Three chunks, each just inside its own bound, are more than the whole file may inflate.
    const share = deflateSync(Buffer.alloc(PNG_ANCILLARY_MAX_INFLATED_BYTES), { level: 9 });
    const ancillary = Array.from({ length: 3 }, () =>
      chunk("zTXt", Buffer.concat([Buffer.from("Comment\0\0", "latin1"), share])),
    );
    expect(3 * PNG_ANCILLARY_MAX_INFLATED_BYTES).toBeGreaterThan(
      PNG_ANCILLARY_MAX_TOTAL_INFLATED_BYTES,
    );

    const bytes = png(
      ihdr(),
      ...ancillary,
      chunk("IDAT", deflateSync(rgbaRows(2, 2))),
      chunk("IEND"),
    );
    expect(bytes.length).toBeLessThanOrEqual(INSTALLATION_LOGO_MAX_BYTES);
    expect(checkPngLogo(bytes)).toMatchObject({
      code: "INSTALLATION_LOGO_TOO_COMPLEX",
      reason: "png-ancillary-inflate-total",
    });
  });

  it("refuses many small compressed chunks once their total passes the budget", () => {
    // 64 KiB each: no single chunk is anywhere near its own bound.
    const small = deflateSync(Buffer.alloc(64 * 1024), { level: 9 });
    const count = PNG_ANCILLARY_MAX_TOTAL_INFLATED_BYTES / (64 * 1024) + 1;
    const ancillary = Array.from({ length: count }, (_, index) =>
      chunk("zTXt", Buffer.concat([Buffer.from(`Note${index}\0\0`, "latin1"), small])),
    );

    const bytes = png(
      ihdr(),
      ...ancillary,
      chunk("IDAT", deflateSync(rgbaRows(2, 2))),
      chunk("IEND"),
    );
    expect(bytes.length).toBeLessThanOrEqual(INSTALLATION_LOGO_MAX_BYTES);
    expect(reason(bytes)).toBe("png-ancillary-inflate-total");
  });

  it("accepts compressed ancillary chunks whose total stays within the budget", () => {
    const share = deflateSync(Buffer.alloc(PNG_ANCILLARY_MAX_TOTAL_INFLATED_BYTES / 4), {
      level: 9,
    });
    const ancillary = Array.from({ length: 4 }, (_, index) =>
      chunk("zTXt", Buffer.concat([Buffer.from(`Note${index}\0\0`, "latin1"), share])),
    );

    expect(
      checkPngLogo(
        png(ihdr(), ...ancillary, chunk("IDAT", deflateSync(rgbaRows(2, 2))), chunk("IEND")),
      ),
    ).toEqual({ ok: true });
  });

  it("refuses a malformed compressed ancillary chunk", () => {
    const bytes = png(
      ihdr(),
      chunk("zTXt", Buffer.from("no separator", "latin1")),
      chunk("IDAT", deflateSync(rgbaRows(2, 2))),
      chunk("IEND"),
    );
    expect(reason(bytes)).toBe("png-ancillary-chunk");
  });

  it("refuses more chunks than any logo needs", () => {
    const many = Array.from({ length: 4100 }, () => chunk("tEXt", Buffer.from("a\0b")));
    const bytes = png(ihdr(), ...many, chunk("IDAT", deflateSync(rgbaRows(2, 2))), chunk("IEND"));
    expect(bytes.length).toBeLessThan(INSTALLATION_LOGO_MAX_BYTES);
    expect(reason(bytes)).toBe("png-chunk-count");
  });
});

describe("a refusal", () => {
  it("never throws, whatever the bytes", () => {
    for (let length = 0; length < 80; length += 1) {
      const bytes = validPng().subarray(0, length);
      expect(() => checkPngLogo(bytes)).not.toThrow();
    }
  });
});
