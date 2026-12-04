import { crc32, inflateSync } from "node:zlib";
import {
  INSTALLATION_LOGO_MAX_BYTES,
  type InstallationLogoCheck,
  LOGO_ACCEPTED,
  refuseLogo,
} from "./logo-checks.js";

/**
 * A PNG logo's check (ADR 0102 §9): the whole file's structure, its decoded size, and every
 * compressed part, so a small file cannot stand for a huge image or a decompression bomb.
 *
 * The file is read chunk by chunk, never decoded into pixels:
 * - the signature, then chunks whose lengths fit the file and whose checksums match;
 * - `IHDR` first, with a width and height each at most {@link PNG_LOGO_MAX_DIMENSION} and a valid
 *   bit depth and colour type; `PLTE` where the colour type needs it and nowhere it is forbidden;
 *   one unbroken run of `IDAT`; `IEND` last, empty, with nothing after it;
 * - no other critical chunk, and none of APNG's animation chunks;
 * - the image data inflated, bounded by exactly the size its header implies, and refused unless it
 *   is exactly that size with a valid filter on every row;
 * - each compressed ancillary chunk (`iCCP`, `zTXt`, a compressed `iTXt`) inflated within
 *   {@link PNG_ANCILLARY_MAX_INFLATED_BYTES}, and all of them together within
 *   {@link PNG_ANCILLARY_MAX_TOTAL_INFLATED_BYTES}, so many small chunks can't add up to a large
 *   amount of decompression either.
 */

/** The largest width and height accepted, in pixels. A logo never needs more. */
export const PNG_LOGO_MAX_DIMENSION = 2048;

/** No file this small needs more chunks; the bound keeps the walk short. */
const PNG_MAX_CHUNKS = 4096;

/** The most a compressed ancillary chunk may inflate to. */
export const PNG_ANCILLARY_MAX_INFLATED_BYTES = 1024 * 1024;

/** The most all of a file's compressed ancillary chunks may inflate to together. */
export const PNG_ANCILLARY_MAX_TOTAL_INFLATED_BYTES = 2 * 1024 * 1024;

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Allowed bit depths for each colour type (PNG 11.2.2). */
const BIT_DEPTHS: Readonly<Record<number, readonly number[]>> = Object.freeze({
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
});

/** Samples per pixel for each colour type. */
const CHANNELS: Readonly<Record<number, number>> = Object.freeze({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 });

/** APNG's animation chunks: a logo is a still image. */
const ANIMATION_CHUNKS = new Set(["acTL", "fcTL", "fdAT"]);

/** Adam7's seven passes: x start, y start, x step, y step. */
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

interface Header {
  readonly width: number;
  readonly height: number;
  readonly bitDepth: number;
  readonly colourType: number;
  readonly interlaced: boolean;
}

/** One pass (or the whole image) of `width × height`: its rows' byte length, filter byte included. */
function passRows(width: number, height: number, bitsPerPixel: number): readonly number[] {
  if (width === 0 || height === 0) {
    return [];
  }
  const rowBytes = 1 + Math.ceil((width * bitsPerPixel) / 8);
  return Array.from({ length: height }, () => rowBytes);
}

/** Every row's byte length in the order the inflated data holds them. */
function expectedRows(header: Header): readonly number[] {
  const bitsPerPixel = (CHANNELS[header.colourType] ?? 0) * header.bitDepth;
  if (!header.interlaced) {
    return passRows(header.width, header.height, bitsPerPixel);
  }
  return ADAM7.flatMap(([xStart, yStart, xStep, yStep]) =>
    passRows(
      Math.max(0, Math.ceil((header.width - xStart) / xStep)),
      Math.max(0, Math.ceil((header.height - yStart) / yStep)),
      bitsPerPixel,
    ),
  );
}

function isLetter(byte: number): boolean {
  return (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a);
}

function inflateWithin(data: Uint8Array, maxBytes: number): Buffer | undefined {
  try {
    return inflateSync(data, { maxOutputLength: maxBytes });
  } catch {
    return undefined;
  }
}

/** A compressed ancillary chunk's compressed part, or `undefined` when it has none. */
function compressedPart(type: string, data: Uint8Array): Uint8Array | null | undefined {
  // iCCP: profile name (1–79 bytes), NUL, compression method 0, then the compressed profile.
  // zTXt: keyword, NUL, compression method 0, then the compressed text.
  if (type === "iCCP" || type === "zTXt") {
    const end = data.indexOf(0);
    if (end < 1 || end > 79 || data[end + 1] !== 0) {
      return null;
    }
    return data.subarray(end + 2);
  }
  // iTXt: keyword, NUL, compression flag, compression method, language, NUL, translated keyword,
  // NUL, then the text, compressed only when the flag is 1.
  if (type === "iTXt") {
    const end = data.indexOf(0);
    if (end < 1 || end > 79) {
      return null;
    }
    const flag = data[end + 1];
    const method = data[end + 2];
    if ((flag !== 0 && flag !== 1) || method !== 0) {
      return null;
    }
    const languageEnd = data.indexOf(0, end + 3);
    const keywordEnd = languageEnd < 0 ? -1 : data.indexOf(0, languageEnd + 1);
    if (keywordEnd < 0) {
      return null;
    }
    return flag === 1 ? data.subarray(keywordEnd + 1) : undefined;
  }
  return undefined;
}

/** Checks one PNG file. Never throws: anything unexpected is a refusal. */
export function checkPngLogo(bytes: Uint8Array): InstallationLogoCheck {
  if (bytes.length === 0 || bytes.length > INSTALLATION_LOGO_MAX_BYTES) {
    return refuseLogo("INSTALLATION_LOGO_TOO_LARGE", "png-size");
  }
  if (bytes.length < SIGNATURE.length || SIGNATURE.some((byte, i) => bytes[i] !== byte)) {
    return refuseLogo("INSTALLATION_LOGO_UNSUPPORTED_TYPE", "png-signature");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = SIGNATURE.length;
  let header: Header | undefined;
  let paletteSeen = false;
  let idatState: "none" | "open" | "closed" = "none";
  let ended = false;
  let chunks = 0;
  let ancillaryInflated = 0;
  const idat: Uint8Array[] = [];

  while (offset < bytes.length) {
    chunks += 1;
    if (chunks > PNG_MAX_CHUNKS) {
      return refuseLogo("INSTALLATION_LOGO_TOO_COMPLEX", "png-chunk-count");
    }
    if (ended) {
      return refuseLogo("INSTALLATION_LOGO_INVALID", "png-data-after-end");
    }
    if (offset + 12 > bytes.length) {
      return refuseLogo("INSTALLATION_LOGO_INVALID", "png-truncated");
    }
    const length = view.getUint32(offset);
    const typeBytes = bytes.subarray(offset + 4, offset + 8);
    if (length > 0x7fffffff || offset + 12 + length > bytes.length) {
      return refuseLogo("INSTALLATION_LOGO_INVALID", "png-chunk-length");
    }
    if (!typeBytes.every(isLetter) || ((typeBytes[2] ?? 0) & 0x20) !== 0) {
      return refuseLogo("INSTALLATION_LOGO_INVALID", "png-chunk-type");
    }
    const type = String.fromCharCode(...typeBytes);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (
      crc32(bytes.subarray(offset + 4, offset + 8 + length)) !== view.getUint32(offset + 8 + length)
    ) {
      return refuseLogo("INSTALLATION_LOGO_INVALID", "png-checksum");
    }
    offset += 12 + length;

    if (header === undefined) {
      if (type !== "IHDR" || length !== 13) {
        return refuseLogo("INSTALLATION_LOGO_INVALID", "png-header");
      }
      const width = view.getUint32(data.byteOffset - bytes.byteOffset);
      const height = view.getUint32(data.byteOffset - bytes.byteOffset + 4);
      const [bitDepth, colourType, compression, filter, interlace] = data.subarray(8, 13);
      if (
        bitDepth === undefined ||
        colourType === undefined ||
        !(BIT_DEPTHS[colourType] ?? []).includes(bitDepth) ||
        compression !== 0 ||
        filter !== 0 ||
        (interlace !== 0 && interlace !== 1) ||
        width === 0 ||
        height === 0
      ) {
        return refuseLogo("INSTALLATION_LOGO_INVALID", "png-header");
      }
      if (width > PNG_LOGO_MAX_DIMENSION || height > PNG_LOGO_MAX_DIMENSION) {
        return refuseLogo("INSTALLATION_LOGO_TOO_COMPLEX", "png-dimensions");
      }
      header = { bitDepth, colourType, height, interlaced: interlace === 1, width };
      continue;
    }

    if (idatState === "open" && type !== "IDAT") {
      idatState = "closed";
    }
    switch (type) {
      case "IHDR":
        return refuseLogo("INSTALLATION_LOGO_INVALID", "png-header");
      case "PLTE":
        if (
          paletteSeen ||
          idatState !== "none" ||
          header.colourType === 0 ||
          header.colourType === 4 ||
          length === 0 ||
          length % 3 !== 0 ||
          length / 3 > (header.colourType === 3 ? 2 ** header.bitDepth : 256)
        ) {
          return refuseLogo("INSTALLATION_LOGO_INVALID", "png-palette");
        }
        paletteSeen = true;
        break;
      case "IDAT":
        if (idatState === "closed") {
          return refuseLogo("INSTALLATION_LOGO_INVALID", "png-image-data-split");
        }
        if (header.colourType === 3 && !paletteSeen) {
          return refuseLogo("INSTALLATION_LOGO_INVALID", "png-palette");
        }
        idatState = "open";
        idat.push(data);
        break;
      case "IEND":
        if (length !== 0 || idatState === "none") {
          return refuseLogo("INSTALLATION_LOGO_INVALID", "png-end");
        }
        ended = true;
        break;
      default: {
        if (ANIMATION_CHUNKS.has(type)) {
          return refuseLogo("INSTALLATION_LOGO_UNSAFE", "png-animation");
        }
        // An unknown critical chunk can't be skipped (its first letter is upper case).
        if (((typeBytes[0] ?? 0) & 0x20) === 0) {
          return refuseLogo("INSTALLATION_LOGO_INVALID", "png-unknown-critical-chunk");
        }
        const compressed = compressedPart(type, data);
        if (compressed === null) {
          return refuseLogo("INSTALLATION_LOGO_INVALID", "png-ancillary-chunk");
        }
        if (compressed !== undefined) {
          const remaining = PNG_ANCILLARY_MAX_TOTAL_INFLATED_BYTES - ancillaryInflated;
          const bound = Math.min(PNG_ANCILLARY_MAX_INFLATED_BYTES, remaining);
          const inflated = bound < 1 ? undefined : inflateWithin(compressed, bound);
          if (inflated === undefined) {
            return refuseLogo(
              "INSTALLATION_LOGO_TOO_COMPLEX",
              remaining >= PNG_ANCILLARY_MAX_INFLATED_BYTES
                ? "png-ancillary-inflate"
                : "png-ancillary-inflate-total",
            );
          }
          ancillaryInflated += inflated.length;
        }
      }
    }
  }

  if (header === undefined || !ended) {
    return refuseLogo("INSTALLATION_LOGO_INVALID", "png-end");
  }

  const rows = expectedRows(header);
  const expected = rows.reduce((total, row) => total + row, 0);
  const inflated = inflateWithin(Buffer.concat(idat), expected);
  if (inflated === undefined || inflated.length !== expected) {
    return refuseLogo("INSTALLATION_LOGO_INVALID", "png-image-data");
  }
  let position = 0;
  for (const row of rows) {
    if ((inflated[position] ?? 255) > 4) {
      return refuseLogo("INSTALLATION_LOGO_INVALID", "png-row-filter");
    }
    position += row;
  }
  return LOGO_ACCEPTED;
}
