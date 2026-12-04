import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BUNDLED_PASSWORD_LIST_LOCATION,
  PASSWORD_LIST_ENTRY_BYTES,
  PASSWORD_LIST_FORMAT,
  PASSWORD_LIST_PIN,
} from "../src/password-list/index.js";

/**
 * ADR 0101 §4: the bundled list, its manifest, and the digest pinned in source are one version. An
 * update changes all three in one reviewed pull request; this test fails if any one is left behind.
 */
const manifest = JSON.parse(
  readFileSync(new URL("../data/password-list/manifest.json", import.meta.url), "utf8"),
) as {
  format: string;
  entries: number;
  bytes: number;
  sha256: string;
  source: { name: string; mode: string; ranges: number; walkFinishedAt: string; hashes: number };
  selection: { size: number; order: string; boundaryCount: number };
  encoding: { hash: string; bytesPerEntry: number; order: string };
};
const list = readFileSync(BUNDLED_PASSWORD_LIST_LOCATION);

describe("the bundled list, its manifest, and the pin (ADR 0101 §4)", () => {
  it("agree on the version: digest, entries, size, format, and walk date", () => {
    expect(createHash("sha256").update(list).digest("hex")).toBe(PASSWORD_LIST_PIN.sha256);
    expect(manifest.sha256).toBe(PASSWORD_LIST_PIN.sha256);
    expect(manifest.entries).toBe(PASSWORD_LIST_PIN.entries);
    expect(list.length).toBe(PASSWORD_LIST_PIN.entries * PASSWORD_LIST_ENTRY_BYTES);
    expect(manifest.bytes).toBe(list.length);
    expect(manifest.format).toBe(PASSWORD_LIST_FORMAT);
    expect(manifest.source.walkFinishedAt.slice(0, 10)).toBe(PASSWORD_LIST_PIN.walkedOn);
  });

  it("records how it was made: the source walked whole, the selection, and the encoding", () => {
    expect(manifest.source).toMatchObject({
      mode: "SHA-1",
      name: "Pwned Passwords",
      ranges: 16 ** 5,
    });
    expect(manifest.source.hashes).toBeGreaterThan(manifest.selection.size);
    expect(manifest.selection.order).toBe("count descending, then hash ascending");
    // Decision B: at most 1,000,000 entries.
    expect(manifest.selection.size).toBeGreaterThan(0);
    expect(manifest.selection.size).toBeLessThanOrEqual(1_000_000);
    expect(manifest.entries).toBeLessThanOrEqual(manifest.selection.size);
    expect(manifest.encoding).toMatchObject({ bytesPerEntry: 8, hash: "SHA-1" });
  });

  it("is sorted ascending without duplicates, so a lookup is one binary search", () => {
    let outOfOrder = 0;
    for (
      let offset = PASSWORD_LIST_ENTRY_BYTES;
      offset < list.length;
      offset += PASSWORD_LIST_ENTRY_BYTES
    ) {
      const previous = list.subarray(offset - PASSWORD_LIST_ENTRY_BYTES, offset);
      if (
        Buffer.compare(previous, list.subarray(offset, offset + PASSWORD_LIST_ENTRY_BYTES)) !== -1
      ) {
        outOfOrder += 1;
      }
    }
    expect(outOfOrder).toBe(0);
  });
});
