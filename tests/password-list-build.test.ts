import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  decodeSnapshot,
  LIST_ENTRY_BYTES,
  LIST_FORMAT,
  PasswordListBuildError,
  parseRange,
  prefixesOf,
  type RangeSource,
  SHA1_BYTES,
  selectFromWork,
  selectList,
  TopHashes,
  type WalkSummary,
  walk,
} from "../scripts/lib/password-list-build.ts";

/**
 * The list's build (ADR 0101 §4): every range validated, nothing skipped, and the same corpus always
 * giving the same list, whatever the order, the parallelism, or the retries. The source is a fixture
 * corpus of 256 ranges (two-digit prefixes), served with delays and injected faults; no network.
 */

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});
function workDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "password-list-build-"));
  directories.push(directory);
  return directory;
}

/** A deterministic fixture corpus: for each prefix, sorted suffixes with skewed, often tied counts. */
function fixtureCorpus(prefixLength: number): Map<string, string> {
  const corpus = new Map<string, string>();
  let seed = 0x2545f491;
  const random = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const suffixLength = 40 - prefixLength;
  for (const first of "0123456789ABCDEF") {
    for (const prefix of prefixesOf(first, prefixLength)) {
      const suffixes = new Set<string>();
      const entries = 5 + Math.floor(random() * 20);
      while (suffixes.size < entries) {
        let suffix = "";
        for (let index = 0; index < suffixLength; index += 1) {
          suffix += "0123456789ABCDEF"[Math.floor(random() * 16)];
        }
        suffixes.add(suffix);
      }
      // Counts cluster on a few values, so ties at any cut are common.
      const lines = [...suffixes]
        .sort()
        .map((suffix) => `${suffix}:${[1, 2, 3, 5, 8, 13, 13, 40][Math.floor(random() * 8)]}`);
      corpus.set(prefix, lines.join("\r\n"));
    }
  }
  return corpus;
}

const CORPUS = fixtureCorpus(2);
const FIXED_TIME = () => new Date("2026-11-30T00:00:00.000Z");

/** Serves the corpus with jitter; `faults` decides, per prefix and attempt, what goes wrong. */
function fixtureSource(
  faults: (prefix: string, attempt: number) => "ok" | "503" | "truncated" | "throw" = () => "ok",
): RangeSource & { calls: Map<string, number> } {
  const calls = new Map<string, number>();
  const source = (async (prefix: string) => {
    const attempt = (calls.get(prefix) ?? 0) + 1;
    calls.set(prefix, attempt);
    await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 3)));
    const body = CORPUS.get(prefix) as string;
    switch (faults(prefix, attempt)) {
      case "503":
        return { body: "", status: 503 };
      case "truncated":
        return { body: body.slice(0, body.length - 30), status: 200 };
      case "throw":
        throw new Error("fetch failed");
      default:
        return { body, etag: `"etag-${prefix}"`, status: 200 };
    }
  }) as RangeSource & { calls: Map<string, number> };
  source.calls = calls;
  return source;
}

function walkWith(source: RangeSource, directory: string, parallel: number, keep = 600) {
  return walk({
    backoffMilliseconds: 1,
    keep,
    now: FIXED_TIME,
    parallel,
    prefixLength: 2,
    source,
    workDirectory: directory,
  });
}

describe("one range response", () => {
  const suffix = (n: number) => n.toString(16).toUpperCase().padStart(35, "0");
  it("accepts LF or CRLF, with or without a final newline, and visits every line once validated", () => {
    for (const body of [`${suffix(1)}:3\n${suffix(2)}:1`, `${suffix(1)}:3\r\n${suffix(2)}:1\r\n`]) {
      const seen: [string, number][] = [];
      expect(parseRange("ABCDE", body, (s, c) => seen.push([s, c]))).toEqual({
        hashes: 2,
        occurrences: 4,
      });
      expect(seen).toEqual([
        [suffix(1), 3],
        [suffix(2), 1],
      ]);
    }
  });

  it.each([
    ["an empty response", ""],
    ["a lower-case suffix", `${suffix(1).toLowerCase().replace("0", "a")}:3`],
    ["a short suffix", `${suffix(1).slice(1)}:3`],
    ["a zero count (padding)", `${suffix(1)}:0`],
    ["a missing count", `${suffix(1)}:`],
    ["a cut-off last line", `${suffix(1)}:3\n${suffix(2).slice(0, 20)}`],
    ["suffixes out of order", `${suffix(2)}:3\n${suffix(1)}:1`],
    ["a repeated suffix", `${suffix(1)}:3\n${suffix(1)}:1`],
    ["an HTML page", "<html>Service Unavailable</html>"],
  ])("refuses %s, and visits nothing from it", (_, body) => {
    let visited = 0;
    expect(() => parseRange("ABCDE", body, () => (visited += 1))).toThrow(PasswordListBuildError);
    expect(visited).toBe(0);
  });
});

describe("keeping the most prevalent hashes", () => {
  it("keeps the same hashes, in the same order, whatever order they arrive in", () => {
    const offers = Array.from({ length: 400 }, (_, index) => ({
      count: [1, 5, 5, 9, 9, 9, 20][index % 7] as number,
      hash: createHash("sha1").update(`entry ${index}`).digest(),
    }));
    const results = [0, 1, 2].map((round) => {
      const top = new TopHashes(50);
      const order = [...offers];
      if (round === 1) {
        order.reverse();
      }
      if (round === 2) {
        order.sort((a, b) => Buffer.compare(a.hash, b.hash));
      }
      for (const { hash, count } of order) {
        top.offer(hash, count);
      }
      return top.sorted();
    });
    expect(Buffer.from(results[1]?.hashes ?? [])).toEqual(Buffer.from(results[0]?.hashes ?? []));
    expect(Buffer.from(results[2]?.hashes ?? [])).toEqual(Buffer.from(results[0]?.hashes ?? []));
    // Higher counts first; between equal counts, the lower hash first.
    const sorted = results[0] as { hashes: Uint8Array; counts: Float64Array };
    for (let index = 1; index < 50; index += 1) {
      const previous = sorted.counts[index - 1] as number;
      const current = sorted.counts[index] as number;
      expect(previous).toBeGreaterThanOrEqual(current);
      if (previous === current) {
        const a = Buffer.from(sorted.hashes.subarray((index - 1) * 20, index * 20));
        const b = Buffer.from(sorted.hashes.subarray(index * 20, (index + 1) * 20));
        expect(Buffer.compare(a, b)).toBeLessThan(0);
      }
    }
  });
});

describe("the walk over every range", () => {
  it("gives byte-identical snapshots at any parallelism, with retried faults", async () => {
    const quiet = workDirectory();
    const noisy = workDirectory();
    const faulty = fixtureSource((prefix, attempt) => {
      if (attempt > 2) {
        return "ok";
      }
      const kind = Number.parseInt(prefix, 16) % 5;
      return kind === 0 ? "503" : kind === 1 ? "truncated" : kind === 2 ? "throw" : "ok";
    });
    const first = await walkWith(fixtureSource(), quiet, 1);
    const second = await walkWith(faulty, noisy, 8);
    expect(first.ranges).toBe(256);
    expect(second).toEqual({ ...first, retries: second.retries });
    expect(second.retries).toBeGreaterThan(0);
    expect(readFileSync(join(noisy, "snapshot.bin"))).toEqual(
      readFileSync(join(quiet, "snapshot.bin")),
    );
    // Every range was asked for, and each counted once.
    expect([...faulty.calls.keys()].sort()).toEqual([...CORPUS.keys()].sort());
    const total = [...CORPUS.values()].reduce((sum, body) => sum + body.split("\r\n").length, 0);
    expect(first.hashes).toBe(total);
  });

  it("stops, rather than skipping, when a range keeps failing", async () => {
    const directory = workDirectory();
    const broken = fixtureSource((prefix) => (prefix === "7C" ? "truncated" : "ok"));
    await expect(
      walk({
        backoffMilliseconds: 1,
        keep: 600,
        maxAttempts: 3,
        now: FIXED_TIME,
        parallel: 4,
        prefixLength: 2,
        source: broken,
        workDirectory: directory,
      }),
    ).rejects.toThrow(/Range 7C failed 3 times/u);
    // The chunks before it are kept; chunk 7 and later aren't.
    const chunks = readdirSync(join(directory, "chunks")).filter((name) => name.endsWith(".json"));
    expect(chunks.sort()).toEqual(["0", "1", "2", "3", "4", "5", "6"].map((c) => `${c}.json`));
  });

  it("resumes at the first unfinished chunk and ends with the same snapshot", async () => {
    const fresh = workDirectory();
    await walkWith(fixtureSource(), fresh, 4);
    const resumed = workDirectory();
    await expect(
      walkWith(
        fixtureSource((prefix) => (prefix.startsWith("A") ? "503" : "ok")),
        resumed,
        4,
      ).catch(() => {
        throw new Error("interrupted");
      }),
    ).rejects.toThrow("interrupted");
    const second = fixtureSource();
    await walkWith(second, resumed, 4);
    // Chunks 0 to 9 were reused, not fetched again.
    expect([...second.calls.keys()].every((prefix) => "ABCDEF".includes(prefix[0] as string))).toBe(
      true,
    );
    expect(readFileSync(join(resumed, "snapshot.bin"))).toEqual(
      readFileSync(join(fresh, "snapshot.bin")),
    );
  }, 30_000);

  it("reports counts for hashes it was asked about, and nothing else", async () => {
    const directory = workDirectory();
    const [prefix, body] = [...CORPUS.entries()][17] as [string, string];
    const [suffix, count] = (body.split("\r\n")[3] as string).split(":") as [string, string];
    const absent = `${prefix}${"F".repeat(38)}`;
    await walk({
      countHashes: [`${prefix}${suffix}`, absent],
      keep: 600,
      now: FIXED_TIME,
      parallel: 4,
      prefixLength: 2,
      source: fixtureSource(),
      workDirectory: directory,
    });
    expect(JSON.parse(readFileSync(join(directory, "counted.json"), "utf8"))).toEqual({
      [`${prefix}${suffix}`]: Number(count),
    });
  });
});

describe("selecting the list", () => {
  it("takes the N most prevalent, truncated to 8 bytes, sorted, and records how it was made", async () => {
    const directory = workDirectory();
    const summary: WalkSummary = await walkWith(fixtureSource(), directory, 4);
    const snapshot = decodeSnapshot(readFileSync(join(directory, "snapshot.bin")));
    const { list, manifest } = selectList(snapshot, 250, summary);
    expect(manifest.format).toBe(LIST_FORMAT);
    expect(manifest.entries * LIST_ENTRY_BYTES).toBe(list.length);
    expect(manifest.sha256).toBe(createHash("sha256").update(list).digest("hex"));
    expect(manifest.selection.size).toBe(250);
    expect(manifest.selection.boundaryCount).toBe(snapshot.counts[249]);
    expect(manifest.source.ranges).toBe(256);
    // Sorted ascending, without duplicates, and exactly the top 250's truncated hashes.
    const entries = Array.from({ length: manifest.entries }, (_, index) =>
      list.subarray(index * 8, index * 8 + 8).toString("hex"),
    );
    expect(entries).toEqual([...new Set(entries)].sort());
    const top = Array.from({ length: 250 }, (_, index) =>
      Buffer.from(snapshot.hashes.subarray(index * SHA1_BYTES, index * SHA1_BYTES + 8)).toString(
        "hex",
      ),
    );
    expect(entries).toEqual([...new Set(top)].sort());
    // The same snapshot always selects the same bytes.
    expect(selectList(snapshot, 250, summary).list).toEqual(list);
  });

  it("refuses a size the snapshot can't decide", async () => {
    const directory = workDirectory();
    const summary = await walkWith(fixtureSource(), directory, 4, 100);
    const snapshot = decodeSnapshot(readFileSync(join(directory, "snapshot.bin")));
    expect(() => selectList(snapshot, 101, summary)).toThrow(PasswordListBuildError);
    expect(() => selectList(snapshot, 0, summary)).toThrow(PasswordListBuildError);
  });
});

/** An interrupted walk: chunks 0 to 9 finished with `keep`, chunk A refused. */
async function interruptedWalk(keep: number, countHashes?: readonly string[]): Promise<string> {
  const directory = workDirectory();
  await expect(
    walk({
      backoffMilliseconds: 1,
      ...(countHashes === undefined ? {} : { countHashes }),
      keep,
      maxAttempts: 1,
      now: FIXED_TIME,
      parallel: 4,
      prefixLength: 2,
      source: fixtureSource((prefix) => (prefix.startsWith("A") ? "503" : "ok")),
      workDirectory: directory,
    }),
  ).rejects.toThrow(/Range A/u);
  return directory;
}

function resume(directory: string, keep: number, countHashes?: readonly string[]) {
  return walk({
    backoffMilliseconds: 1,
    ...(countHashes === undefined ? {} : { countHashes }),
    keep,
    now: FIXED_TIME,
    parallel: 4,
    prefixLength: 2,
    source: fixtureSource(),
    workDirectory: directory,
  });
}

/** Rewrites one snapshot record order or content, keeping its file's digest honest. */
function rewrite(file: string, change: (records: Buffer[]) => Buffer[]): string {
  const bytes = readFileSync(file);
  const records = Array.from({ length: Math.floor(bytes.length / 28) }, (_, index) =>
    Buffer.from(bytes.subarray(index * 28, (index + 1) * 28)),
  );
  const changed = Buffer.concat(change(records));
  writeFileSync(file, changed);
  return createHash("sha256").update(changed).digest("hex");
}

describe("resuming a walk only under the same parameters (review of #312)", () => {
  it.each([
    ["a larger --keep", 900],
    ["a smaller --keep", 300],
  ])("refuses to resume with %s, and builds nothing", async (_, keep) => {
    const directory = await interruptedWalk(600);
    await expect(resume(directory, keep)).rejects.toThrow(
      new RegExp(
        `Chunk 0 was walked with prefix length 2, --keep 600, no --count-hashes, not prefix length 2, --keep ${keep}`,
        "u",
      ),
    );
    expect(existsSync(join(directory, "snapshot.bin"))).toBe(false);
    expect(existsSync(join(directory, "walk.json"))).toBe(false);
  });

  it("refuses to resume with a different --count-hashes", async () => {
    const asked = [`${"1".repeat(40)}`];
    const directory = await interruptedWalk(600, asked);
    await expect(resume(directory, 600, [`${"2".repeat(40)}`])).rejects.toThrow(
      /Chunk 0 was walked/u,
    );
    await expect(resume(directory, 600)).rejects.toThrow(/Chunk 0 was walked/u);
  });

  it("refuses a chunk that records no parameters, as an older walk's chunks don't", async () => {
    const directory = await interruptedWalk(600);
    const summaryFile = join(directory, "chunks", "0.json");
    const summary = JSON.parse(readFileSync(summaryFile, "utf8")) as Record<string, unknown>;
    delete summary.parameters;
    writeFileSync(summaryFile, `${JSON.stringify(summary)}\n`);
    await expect(resume(directory, 600)).rejects.toThrow(/Chunk 0 records no walk parameters/u);
  });

  it.each([
    [
      "out of order",
      (records: Buffer[]) => [records[1], records[0], ...records.slice(2)] as Buffer[],
    ],
    [
      "holding a hash from another chunk",
      (records: Buffer[]) => {
        const stray = Buffer.from(records[records.length - 1] as Buffer);
        stray[0] = 0xf0;
        return [...records.slice(0, -1), stray];
      },
    ],
  ])("refuses a reused chunk whose snapshot is %s, even with an honest digest", async (_, change) => {
    const directory = await interruptedWalk(600);
    const summaryFile = join(directory, "chunks", "0.json");
    const digest = rewrite(join(directory, "chunks", "0.bin"), change);
    const summary = JSON.parse(readFileSync(summaryFile, "utf8")) as Record<string, unknown>;
    writeFileSync(summaryFile, `${JSON.stringify({ ...summary, snapshotSha256: digest })}\n`);
    await expect(resume(directory, 600)).rejects.toThrow(PasswordListBuildError);
    expect(existsSync(join(directory, "snapshot.bin"))).toBe(false);
  });

  it("resumes under the same parameters and records them in walk.json", async () => {
    const directory = await interruptedWalk(600);
    const summary = await resume(directory, 600);
    expect(summary.parameters).toEqual({ countHashesSha256: null, keep: 600, prefixLength: 2 });
    expect(JSON.parse(readFileSync(join(directory, "walk.json"), "utf8")).parameters).toEqual(
      summary.parameters,
    );
  }, 30_000);
});

describe("selecting only from a validated snapshot (review of #312)", () => {
  /** A finished walk, and an output directory already holding a list and a manifest. */
  async function finishedWalk(): Promise<{ work: string; out: string }> {
    const work = workDirectory();
    await walkWith(fixtureSource(), work, 4);
    const out = join(workDirectory(), "list");
    mkdirSync(out);
    writeFileSync(join(out, "common-passwords.bin"), "the previous list");
    writeFileSync(join(out, "manifest.json"), "the previous manifest");
    return { out, work };
  }

  function unchanged(out: string): void {
    expect(readFileSync(join(out, "common-passwords.bin"), "utf8")).toBe("the previous list");
    expect(readFileSync(join(out, "manifest.json"), "utf8")).toBe("the previous manifest");
    expect(readdirSync(out).sort()).toEqual(["common-passwords.bin", "manifest.json"]);
  }

  it("writes the list and a manifest naming the snapshot it came from", async () => {
    const { out, work } = await finishedWalk();
    const manifest = selectFromWork(work, 250, out);
    const walked = JSON.parse(readFileSync(join(work, "walk.json"), "utf8")) as WalkSummary;
    expect(manifest.selection.snapshotSha256).toBe(walked.snapshotSha256);
    const snapshot = decodeSnapshot(readFileSync(join(work, "snapshot.bin")));
    expect(readFileSync(join(out, "common-passwords.bin"))).toEqual(
      selectList(snapshot, 250, walked).list,
    );
  });

  it("refuses a snapshot that isn't the one walk.json pins, and writes nothing", async () => {
    const { out, work } = await finishedWalk();
    const file = join(work, "snapshot.bin");
    const bytes = readFileSync(file);
    bytes[100] = (bytes[100] as number) ^ 0x01;
    writeFileSync(file, bytes);
    expect(() => selectFromWork(work, 250, out)).toThrow(/isn't the snapshot walk.json pins/u);
    unchanged(out);
  });

  it.each([
    [
      "out of order",
      (records: Buffer[]) => [records[1], records[0], ...records.slice(2)] as Buffer[],
    ],
    [
      "holding a hash twice",
      (records: Buffer[]) => [records[0], records[0], ...records.slice(2)] as Buffer[],
    ],
    [
      "with a zero count",
      (records: Buffer[]) => {
        const last = Buffer.from(records[records.length - 1] as Buffer);
        last.writeBigUInt64BE(0n, 20);
        return [...records.slice(0, -1), last];
      },
    ],
    ["one record short of what the walk kept", (records: Buffer[]) => records.slice(0, -1)],
    ["ending in a partial record", (records: Buffer[]) => [...records, Buffer.from([1, 2, 3])]],
  ])("refuses a snapshot %s, even when walk.json pins its digest, and writes nothing", async (_, change) => {
    const { out, work } = await finishedWalk();
    const digest = rewrite(join(work, "snapshot.bin"), change);
    const walkFile = join(work, "walk.json");
    const walked = JSON.parse(readFileSync(walkFile, "utf8")) as Record<string, unknown>;
    writeFileSync(walkFile, `${JSON.stringify({ ...walked, snapshotSha256: digest })}\n`);
    expect(() => selectFromWork(work, 250, out)).toThrow(PasswordListBuildError);
    unchanged(out);
  });

  it.each([
    ["the wrong number of ranges", { ranges: 255 }],
    ["more hashes kept than its --keep", { kept: 601 }],
    ["no snapshot digest", { snapshotSha256: undefined }],
  ])("refuses a walk.json with %s, and writes nothing", async (_, change) => {
    const { out, work } = await finishedWalk();
    const walkFile = join(work, "walk.json");
    const walked = JSON.parse(readFileSync(walkFile, "utf8")) as Record<string, unknown>;
    writeFileSync(walkFile, `${JSON.stringify({ ...walked, ...change })}\n`);
    expect(() => selectFromWork(work, 250, out)).toThrow(PasswordListBuildError);
    unchanged(out);
  });

  it("refuses a work directory without a finished walk", () => {
    const out = join(workDirectory(), "list");
    expect(() => selectFromWork(workDirectory(), 250, out)).toThrow(/no readable walk.json/u);
    expect(existsSync(out)).toBe(false);
  });
});
