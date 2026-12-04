/**
 * Builds the bundled common-password list (ADR 0101 §4, decisions A1 and B) from Pwned Passwords'
 * SHA-1 range data: one complete walk of every hash range, keeping the most prevalent hashes, then
 * a selection of the N most prevalent, truncated to 8 bytes and sorted, with a manifest.
 *
 * Everything here is deterministic for a given corpus: the order ranges arrive in, the parallelism,
 * and retries change nothing in the output. The range source is injected, so tests run the whole
 * build over a small fixture corpus without any network.
 *
 * Nothing here ever sees a password. The source publishes only hashes and counts.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Pwned Passwords' range endpoint (SHA-1 mode). Every one of its 16^5 prefixes answers 200. */
export const PWNED_PASSWORDS_RANGE_URL = "https://api.pwnedpasswords.com/range/";

/** The SHA-1 digest length, and the stored truncation (ADR 0101 §4: 8 bytes). */
export const SHA1_BYTES = 20;
export const LIST_ENTRY_BYTES = 8;

/** The list's format identifier, recorded in its manifest and checked by Core's loader. */
export const LIST_FORMAT = "ekklesia-common-password-list/1";

/** A range source: the body of one range response, for an upper-case hexadecimal prefix. */
export type RangeSource = (prefix: string) => Promise<RangeResponse>;

export interface RangeResponse {
  readonly status: number;
  readonly body: string;
  /** The response's `ETag`, recorded per range to show when each range last changed. */
  readonly etag?: string;
}

export class PasswordListBuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PasswordListBuildError";
  }
}

/** Every prefix of `length` hexadecimal digits beginning with `first`, in order. */
export function prefixesOf(first: string, length: number): string[] {
  const rest = length - 1;
  const count = 16 ** rest;
  return Array.from(
    { length: count },
    (_, index) =>
      `${first}${rest === 0 ? "" : index.toString(16).toUpperCase().padStart(rest, "0")}`,
  );
}

const HEX = "0123456789ABCDEF";

const SHAPES = new Map<number, RegExp>();

/** One response's whole shape: lines of `suffix:count`, LF or CRLF, an optional final newline. */
function shapeOf(suffixLength: number): RegExp {
  let shape = SHAPES.get(suffixLength);
  if (shape === undefined) {
    const line = `[0-9A-F]{${suffixLength}}:[1-9][0-9]{0,14}`;
    shape = new RegExp(`^(?:${line}\\r?\\n)*${line}(?:\\r?\\n)?$`, "u");
    SHAPES.set(suffixLength, shape);
  }
  return shape;
}

/**
 * Parses and validates one range response. Every line must be a hash suffix of the right length
 * and a positive count, the suffixes strictly ascending, and the range non-empty. Anything else is
 * an error, never a skipped line, so a short or damaged response can't pass unnoticed. Padding
 * (count 0) is never requested, so a zero count is an error too. `visit` sees every line, but only
 * once the whole response has validated, so nothing from a bad response is ever kept.
 */
export function parseRange(
  prefix: string,
  body: string,
  visit: (suffix: string, count: number) => void,
): { readonly hashes: number; readonly occurrences: number } {
  const suffixLength = SHA1_BYTES * 2 - prefix.length;
  if (!shapeOf(suffixLength).test(body)) {
    throw new PasswordListBuildError(
      `Range ${prefix}: the response is empty or not lines of "suffix:count".`,
    );
  }
  const lines: [string, number][] = [];
  let occurrences = 0;
  let previous = "";
  for (let start = 0; start < body.length; ) {
    let end = body.indexOf("\n", start);
    if (end === -1) {
      end = body.length;
    }
    const lineEnd = body.charCodeAt(end - 1) === 13 ? end - 1 : end;
    const suffix = body.slice(start, start + suffixLength);
    if (suffix <= previous) {
      throw new PasswordListBuildError(`Range ${prefix}: suffixes are not strictly ascending.`);
    }
    previous = suffix;
    const count = Number(body.slice(start + suffixLength + 1, lineEnd));
    occurrences += count;
    lines.push([suffix, count]);
    start = end + 1;
  }
  for (const [suffix, count] of lines) {
    visit(suffix, count);
  }
  return { hashes: lines.length, occurrences };
}

/**
 * The K most prevalent hashes, kept deterministically: a higher count wins, and between equal
 * counts the lower hash wins, so the result never depends on arrival order.
 */
export class TopHashes {
  readonly capacity: number;
  #size = 0;
  readonly #hashes: Uint8Array;
  readonly #counts: Float64Array;
  /** A binary heap of slots, the least prevalent at the root. */
  readonly #heap: Int32Array;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new PasswordListBuildError("The kept size must be a positive integer.");
    }
    this.capacity = capacity;
    this.#hashes = new Uint8Array(capacity * SHA1_BYTES);
    this.#counts = new Float64Array(capacity);
    this.#heap = new Int32Array(capacity);
  }

  get size(): number {
    return this.#size;
  }

  /** The count a new hash must reach to be considered once the structure is full. */
  get floor(): number {
    return this.#size < this.capacity ? 0 : (this.#counts[this.#heap[0] as number] as number);
  }

  #compareHashes(a: Uint8Array, slot: number): number {
    const base = slot * SHA1_BYTES;
    for (let index = 0; index < SHA1_BYTES; index += 1) {
      const difference = (a[index] as number) - (this.#hashes[base + index] as number);
      if (difference !== 0) {
        return difference;
      }
    }
    return 0;
  }

  /** Whether the slot `a` is less prevalent than slot `b` (it would be dropped first). */
  #weaker(a: number, b: number): boolean {
    const ca = this.#counts[a] as number;
    const cb = this.#counts[b] as number;
    if (ca !== cb) {
      return ca < cb;
    }
    return this.#compareHashes(this.#hashes.subarray(a * SHA1_BYTES, (a + 1) * SHA1_BYTES), b) > 0;
  }

  #siftUp(position: number): void {
    const heap = this.#heap;
    let child = position;
    while (child > 0) {
      const parent = (child - 1) >> 1;
      if (!this.#weaker(heap[child] as number, heap[parent] as number)) {
        break;
      }
      [heap[child], heap[parent]] = [heap[parent] as number, heap[child] as number];
      child = parent;
    }
  }

  #siftDown(position: number): void {
    const heap = this.#heap;
    let parent = position;
    for (;;) {
      const left = parent * 2 + 1;
      const right = left + 1;
      let weakest = parent;
      if (left < this.#size && this.#weaker(heap[left] as number, heap[weakest] as number)) {
        weakest = left;
      }
      if (right < this.#size && this.#weaker(heap[right] as number, heap[weakest] as number)) {
        weakest = right;
      }
      if (weakest === parent) {
        return;
      }
      [heap[parent], heap[weakest]] = [heap[weakest] as number, heap[parent] as number];
      parent = weakest;
    }
  }

  /** Offers one hash (20 bytes) with its count. */
  offer(hash: Uint8Array, count: number): void {
    if (this.#size < this.capacity) {
      const slot = this.#size;
      this.#hashes.set(hash, slot * SHA1_BYTES);
      this.#counts[slot] = count;
      this.#heap[slot] = slot;
      this.#size += 1;
      this.#siftUp(slot);
      return;
    }
    const root = this.#heap[0] as number;
    const rootCount = this.#counts[root] as number;
    if (count < rootCount || (count === rootCount && this.#compareHashes(hash, root) >= 0)) {
      return;
    }
    this.#hashes.set(hash, root * SHA1_BYTES);
    this.#counts[root] = count;
    this.#siftDown(0);
  }

  /** The kept hashes, most prevalent first, ties by ascending hash. */
  sorted(): { readonly hashes: Uint8Array; readonly counts: Float64Array } {
    const order = Array.from({ length: this.#size }, (_, slot) => slot);
    order.sort((a, b) => (this.#weaker(a, b) ? 1 : this.#weaker(b, a) ? -1 : 0));
    const hashes = new Uint8Array(this.#size * SHA1_BYTES);
    const counts = new Float64Array(this.#size);
    order.forEach((slot, index) => {
      hashes.set(
        this.#hashes.subarray(slot * SHA1_BYTES, (slot + 1) * SHA1_BYTES),
        index * SHA1_BYTES,
      );
      counts[index] = this.#counts[slot] as number;
    });
    return { counts, hashes };
  }
}

/** A snapshot record: 20 hash bytes and an 8-byte big-endian count. */
const SNAPSHOT_RECORD_BYTES = SHA1_BYTES + 8;

export function encodeSnapshot(sorted: {
  readonly hashes: Uint8Array;
  readonly counts: Float64Array;
}): Buffer {
  const buffer = Buffer.alloc(sorted.counts.length * SNAPSHOT_RECORD_BYTES);
  for (let index = 0; index < sorted.counts.length; index += 1) {
    const base = index * SNAPSHOT_RECORD_BYTES;
    buffer.set(sorted.hashes.subarray(index * SHA1_BYTES, (index + 1) * SHA1_BYTES), base);
    buffer.writeBigUInt64BE(BigInt(sorted.counts[index] as number), base + SHA1_BYTES);
  }
  return buffer;
}

export function decodeSnapshot(buffer: Buffer): {
  readonly hashes: Uint8Array;
  readonly counts: Float64Array;
} {
  if (buffer.length % SNAPSHOT_RECORD_BYTES !== 0) {
    throw new PasswordListBuildError("A snapshot file has a partial record.");
  }
  const size = buffer.length / SNAPSHOT_RECORD_BYTES;
  const hashes = new Uint8Array(size * SHA1_BYTES);
  const counts = new Float64Array(size);
  for (let index = 0; index < size; index += 1) {
    const base = index * SNAPSHOT_RECORD_BYTES;
    hashes.set(buffer.subarray(base, base + SHA1_BYTES), index * SHA1_BYTES);
    counts[index] = Number(buffer.readBigUInt64BE(base + SHA1_BYTES));
  }
  return { counts, hashes };
}

/**
 * What a walk's result depends on besides the corpus: the prefix length, how many hashes are kept,
 * and which hashes are counted for the measurement. Every chunk and the walk record them; a resume
 * reuses a chunk only when they are exactly the same, since a chunk kept with a smaller `keep`, for
 * example, can't rank what it never kept.
 */
export interface WalkParameters {
  readonly prefixLength: number;
  readonly keep: number;
  /** SHA-256 of the sorted, distinct hashes asked about, one per line; `null` when none. */
  readonly countHashesSha256: string | null;
}

export function walkParametersOf(options: {
  readonly prefixLength: number;
  readonly keep: number;
  readonly countHashes?: readonly string[];
}): WalkParameters {
  if (
    !Number.isInteger(options.prefixLength) ||
    options.prefixLength < 1 ||
    options.prefixLength > 5
  ) {
    throw new PasswordListBuildError("The prefix length must be 1 to 5 hexadecimal digits.");
  }
  if (!Number.isInteger(options.keep) || options.keep < 1) {
    throw new PasswordListBuildError("--keep must be a positive integer.");
  }
  return Object.freeze({
    countHashesSha256:
      options.countHashes === undefined
        ? null
        : sha256(Buffer.from([...new Set(options.countHashes)].sort().join("\n"), "utf8")),
    keep: options.keep,
    prefixLength: options.prefixLength,
  });
}

function sameParameters(a: unknown, b: WalkParameters): boolean {
  if (typeof a !== "object" || a === null) {
    return false;
  }
  const recorded = a as Partial<WalkParameters>;
  return (
    recorded.prefixLength === b.prefixLength &&
    recorded.keep === b.keep &&
    recorded.countHashesSha256 === b.countHashesSha256
  );
}

function describeParameters(parameters: WalkParameters): string {
  return `prefix length ${parameters.prefixLength}, --keep ${parameters.keep}, ${
    parameters.countHashesSha256 === null ? "no --count-hashes" : "a --count-hashes file"
  }`;
}

/**
 * The invariants every snapshot keeps, checked before anything is built from one: whole records,
 * at most `maxRecords` of them, every count positive, ordered by count descending then hash
 * ascending with no hash twice, and, for a chunk, every hash in that chunk.
 */
export function validateSnapshot(
  buffer: Buffer,
  expect: { readonly maxRecords: number; readonly records?: number; readonly firstDigit?: string },
): { readonly hashes: Uint8Array; readonly counts: Float64Array } {
  const snapshot = decodeSnapshot(buffer);
  const size = snapshot.counts.length;
  if (size > expect.maxRecords) {
    throw new PasswordListBuildError(
      `The snapshot holds ${size} hashes, more than the ${expect.maxRecords} kept.`,
    );
  }
  if (expect.records !== undefined && size !== expect.records) {
    throw new PasswordListBuildError(
      `The snapshot holds ${size} hashes, not the ${expect.records} its walk recorded.`,
    );
  }
  const seen = new Set<string>();
  for (let index = 0; index < size; index += 1) {
    const count = snapshot.counts[index] as number;
    const hash = Buffer.from(
      snapshot.hashes.subarray(index * SHA1_BYTES, (index + 1) * SHA1_BYTES),
    );
    if (!Number.isSafeInteger(count) || count < 1) {
      throw new PasswordListBuildError("The snapshot has a count that isn't a positive integer.");
    }
    if (
      expect.firstDigit !== undefined &&
      hash.toString("hex")[0]?.toUpperCase() !== expect.firstDigit
    ) {
      throw new PasswordListBuildError(
        `The snapshot has a hash outside chunk ${expect.firstDigit}.`,
      );
    }
    const key = hash.toString("base64");
    if (seen.has(key)) {
      throw new PasswordListBuildError("The snapshot holds a hash twice.");
    }
    seen.add(key);
    if (index > 0) {
      const previousCount = snapshot.counts[index - 1] as number;
      const previous = Buffer.from(
        snapshot.hashes.subarray((index - 1) * SHA1_BYTES, index * SHA1_BYTES),
      );
      if (
        previousCount < count ||
        (previousCount === count && Buffer.compare(previous, hash) >= 0)
      ) {
        throw new PasswordListBuildError(
          "The snapshot isn't ordered by count descending, then hash ascending.",
        );
      }
    }
  }
  return snapshot;
}

/** The prevalence bands the measurement and the manifest report (ADR 0101 §4). */
const BANDS = [
  ["1", 1, 1],
  ["2-9", 2, 9],
  ["10-99", 10, 99],
  ["100-999", 100, 999],
  ["1000+", 1000, Number.POSITIVE_INFINITY],
] as const;

export interface ChunkResult {
  readonly first: string;
  readonly ranges: number;
  readonly hashes: number;
  readonly occurrences: number;
  readonly bands: Record<string, number>;
  /** Each range's ETag, in prefix order, when the source gave one. */
  readonly etags: readonly string[];
  /** Counts found for the hashes asked about, by full upper-case hexadecimal hash. */
  readonly counted: Record<string, number>;
  readonly retries: number;
  readonly startedAt: string;
  readonly finishedAt: string;
  /** The parameters this chunk was walked with; a resume reuses it only under the same ones. */
  readonly parameters: WalkParameters;
}

export interface WalkOptions {
  readonly source: RangeSource;
  readonly workDirectory: string;
  /** Hexadecimal digits per prefix: 5 for Pwned Passwords; fewer for a fixture. */
  readonly prefixLength: number;
  readonly keep: number;
  readonly parallel: number;
  /** Full upper-case hexadecimal SHA-1 hashes to report counts for (a measurement aid only). */
  readonly countHashes?: readonly string[];
  readonly maxAttempts?: number;
  readonly backoffMilliseconds?: number;
  readonly now?: () => Date;
  readonly log?: (line: string) => void;
}

async function fetchValidated(
  prefix: string,
  options: WalkOptions,
  visit: (suffix: string, count: number) => void,
): Promise<{ hashes: number; occurrences: number; etag: string; retries: number }> {
  const attempts = options.maxAttempts ?? 8;
  const backoff = options.backoffMilliseconds ?? 1000;
  let lastError = "";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await options.source(prefix);
      if (response.status !== 200) {
        throw new PasswordListBuildError(`Range ${prefix}: HTTP ${response.status}.`);
      }
      const totals = parseRange(prefix, response.body, visit);
      return { ...totals, etag: response.etag ?? "", retries: attempt - 1 };
    } catch (error) {
      lastError = error instanceof Error ? error.message : "an unknown failure";
      if (attempt < attempts) {
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(backoff * 2 ** (attempt - 1), 60_000)),
        );
      }
    }
  }
  throw new PasswordListBuildError(
    `Range ${prefix} failed ${attempts} times; the walk stops (last: ${lastError}).`,
  );
}

/**
 * Walks one chunk (every prefix beginning with one hexadecimal digit) and writes its result. A chunk
 * is written whole or not at all, so an interrupted walk resumes at the first missing chunk.
 */
export async function walkChunk(first: string, options: WalkOptions): Promise<ChunkResult> {
  const now = options.now ?? (() => new Date());
  const prefixes = prefixesOf(first, options.prefixLength);
  const top = new TopHashes(options.keep);
  const bands: Record<string, number> = Object.fromEntries(BANDS.map(([name]) => [name, 0]));
  const etags = new Array<string>(prefixes.length).fill("");
  const done = new Uint8Array(prefixes.length);
  const wanted = new Map<string, string[]>();
  for (const hash of options.countHashes ?? []) {
    const prefix = hash.slice(0, options.prefixLength);
    if (prefix.startsWith(first)) {
      wanted.set(prefix, [...(wanted.get(prefix) ?? []), hash.slice(options.prefixLength)]);
    }
  }
  const counted: Record<string, number> = {};
  const hash = new Uint8Array(SHA1_BYTES);
  let hashes = 0;
  let occurrences = 0;
  let retries = 0;
  let next = 0;
  const startedAt = now().toISOString();
  const worker = async (): Promise<void> => {
    while (next < prefixes.length) {
      const index = next;
      next += 1;
      const prefix = prefixes[index] as string;
      const asked = new Set(wanted.get(prefix) ?? []);
      const result = await fetchValidated(prefix, options, (suffix, count) => {
        for (const [name, low, high] of BANDS) {
          if (count >= low && count <= high) {
            bands[name] = (bands[name] as number) + 1;
            break;
          }
        }
        if (asked.has(suffix)) {
          counted[`${prefix}${suffix}`] = count;
        }
        if (count >= top.floor) {
          hash.set(Buffer.from(`${prefix}${suffix}`, "hex"));
          top.offer(hash, count);
        }
      });
      if (done[index] === 1) {
        throw new PasswordListBuildError(`Range ${prefix} was walked twice.`);
      }
      done[index] = 1;
      etags[index] = result.etag;
      hashes += result.hashes;
      occurrences += result.occurrences;
      retries += result.retries;
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.parallel) }, worker));
  if (done.some((flag) => flag !== 1)) {
    throw new PasswordListBuildError(`Chunk ${first}: a range was never walked.`);
  }
  const result: ChunkResult = {
    bands,
    counted,
    etags,
    finishedAt: now().toISOString(),
    first,
    hashes,
    occurrences,
    parameters: walkParametersOf(options),
    ranges: prefixes.length,
    retries,
    startedAt,
  };
  const chunkDirectory = join(options.workDirectory, "chunks");
  mkdirSync(chunkDirectory, { recursive: true });
  const snapshot = encodeSnapshot(top.sorted());
  // Written to temporary names and renamed, the summary last: a chunk counts as done only once its
  // summary exists, and its summary pins its snapshot's digest.
  writeFileSync(join(chunkDirectory, `${first}.bin.partial`), snapshot);
  renameSync(join(chunkDirectory, `${first}.bin.partial`), join(chunkDirectory, `${first}.bin`));
  const summary = { ...result, snapshotSha256: sha256(snapshot) };
  writeFileSync(join(chunkDirectory, `${first}.json.partial`), `${JSON.stringify(summary)}\n`);
  renameSync(join(chunkDirectory, `${first}.json.partial`), join(chunkDirectory, `${first}.json`));
  options.log?.(
    `chunk ${first}: ${prefixes.length} ranges, ${hashes} hashes, ${retries} retries, ${result.startedAt} to ${result.finishedAt}`,
  );
  return result;
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export interface WalkSummary {
  readonly prefixLength: number;
  readonly ranges: number;
  readonly hashes: number;
  readonly occurrences: number;
  readonly bands: Record<string, number>;
  readonly retries: number;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly kept: number;
  readonly snapshotSha256: string;
  /** The parameters the walk ran with. A walk written before they were recorded has none. */
  readonly parameters?: WalkParameters;
}

/**
 * A finished chunk, reused only when it was walked with exactly these parameters, its snapshot is
 * the one its summary pins, and the snapshot keeps every invariant. Anything else is refused, never
 * re-ranked: a different `keep`, in particular, would silently give an incomplete ranking.
 */
function reusedChunk(
  first: string,
  chunkDirectory: string,
  parameters: WalkParameters,
): ChunkResult {
  const summary = JSON.parse(
    readFileSync(join(chunkDirectory, `${first}.json`), "utf8"),
  ) as Partial<ChunkResult & { snapshotSha256: string }>;
  if (!sameParameters(summary.parameters, parameters)) {
    throw new PasswordListBuildError(
      summary.parameters === undefined
        ? `Chunk ${first} records no walk parameters, so it can't be reused. Use a new work directory.`
        : `Chunk ${first} was walked with ${describeParameters(summary.parameters as WalkParameters)}, not ${describeParameters(parameters)}. Use a new work directory.`,
    );
  }
  const snapshot = readFileSync(join(chunkDirectory, `${first}.bin`));
  if (sha256(snapshot) !== summary.snapshotSha256) {
    throw new PasswordListBuildError(`Chunk ${first}'s snapshot doesn't match its summary.`);
  }
  if (summary.first !== first || summary.ranges !== 16 ** (parameters.prefixLength - 1)) {
    throw new PasswordListBuildError(`Chunk ${first}'s summary doesn't describe chunk ${first}.`);
  }
  validateSnapshot(snapshot, { firstDigit: first, maxRecords: parameters.keep });
  return summary as ChunkResult;
}

/**
 * Walks every range, chunk by chunk, resuming at the first chunk without a summary, then merges the
 * chunks into one snapshot of the `keep` most prevalent hashes. Exactly 16^prefixLength ranges are
 * walked, each once.
 */
export async function walk(options: WalkOptions): Promise<WalkSummary> {
  const parameters = walkParametersOf(options);
  const chunkDirectory = join(options.workDirectory, "chunks");
  const results: ChunkResult[] = [];
  for (const first of HEX) {
    const summaryFile = join(chunkDirectory, `${first}.json`);
    if (existsSync(summaryFile)) {
      results.push(reusedChunk(first, chunkDirectory, parameters));
      options.log?.(`chunk ${first}: already walked with the same parameters, reused`);
      continue;
    }
    results.push(await walkChunk(first, options));
  }
  const expectedRanges = 16 ** options.prefixLength;
  const ranges = results.reduce((sum, result) => sum + result.ranges, 0);
  if (ranges !== expectedRanges) {
    throw new PasswordListBuildError(`Walked ${ranges} ranges, not ${expectedRanges}.`);
  }
  const top = new TopHashes(options.keep);
  for (const first of HEX) {
    const chunk = decodeSnapshot(readFileSync(join(chunkDirectory, `${first}.bin`)));
    for (let index = 0; index < chunk.counts.length; index += 1) {
      top.offer(
        chunk.hashes.subarray(index * SHA1_BYTES, (index + 1) * SHA1_BYTES),
        chunk.counts[index] as number,
      );
    }
  }
  const snapshot = encodeSnapshot(top.sorted());
  writeFileSync(join(options.workDirectory, "snapshot.bin"), snapshot);
  const bands: Record<string, number> = {};
  for (const result of results) {
    for (const [name, value] of Object.entries(result.bands)) {
      bands[name] = (bands[name] ?? 0) + value;
    }
  }
  const counted = Object.assign({}, ...results.map((result) => result.counted));
  if (options.countHashes !== undefined) {
    writeFileSync(join(options.workDirectory, "counted.json"), `${JSON.stringify(counted)}\n`);
  }
  writeFileSync(
    join(options.workDirectory, "etags.txt"),
    `${results.flatMap((result) => result.etags).join("\n")}\n`,
  );
  const summary: WalkSummary = {
    bands,
    finishedAt: results
      .map((result) => result.finishedAt)
      .sort()
      .at(-1) as string,
    hashes: results.reduce((sum, result) => sum + result.hashes, 0),
    kept: top.size,
    occurrences: results.reduce((sum, result) => sum + result.occurrences, 0),
    parameters,
    prefixLength: options.prefixLength,
    ranges,
    retries: results.reduce((sum, result) => sum + result.retries, 0),
    snapshotSha256: sha256(snapshot),
    startedAt: results.map((result) => result.startedAt).sort()[0] as string,
  };
  writeFileSync(join(options.workDirectory, "walk.json"), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
}

export interface ListManifest {
  readonly format: typeof LIST_FORMAT;
  readonly source: {
    readonly name: string;
    readonly publisher: string;
    readonly rangeUrl: string;
    readonly mode: "SHA-1";
    readonly terms: string;
    readonly walkStartedAt: string;
    readonly walkFinishedAt: string;
    readonly ranges: number;
    readonly hashes: number;
    readonly occurrences: number;
  };
  readonly selection: {
    readonly order: string;
    readonly size: number;
    readonly boundaryCount: number;
    readonly tiedAtBoundaryLeftOut: number;
    /** The validated snapshot the list was selected from (`walk.json`'s `snapshotSha256`). */
    readonly snapshotSha256: string;
  };
  readonly encoding: {
    readonly hash: "SHA-1";
    readonly bytesPerEntry: typeof LIST_ENTRY_BYTES;
    readonly order: string;
    readonly duplicates: string;
  };
  readonly entries: number;
  readonly bytes: number;
  readonly sha256: string;
}

/**
 * Selects the `size` most prevalent hashes of a snapshot, truncates each to 8 bytes, and sorts
 * them ascending without duplicates: the list file. Its manifest records how it was made.
 */
export function selectList(
  snapshot: { readonly hashes: Uint8Array; readonly counts: Float64Array },
  size: number,
  walkSummary: WalkSummary,
): { readonly list: Buffer; readonly manifest: ListManifest } {
  if (!Number.isInteger(size) || size < 1 || size > snapshot.counts.length) {
    throw new PasswordListBuildError(
      `The size must be between 1 and the snapshot's ${snapshot.counts.length} hashes.`,
    );
  }
  const boundaryCount = snapshot.counts[size - 1] as number;
  let tied = 0;
  for (let index = size; index < snapshot.counts.length; index += 1) {
    if (snapshot.counts[index] !== boundaryCount) {
      break;
    }
    tied += 1;
  }
  if (tied > 0 && size + tied === snapshot.counts.length) {
    throw new PasswordListBuildError(
      "Every hash past the cut shares the boundary count, so the snapshot may be too short to tell how many tie. Keep more.",
    );
  }
  const truncated: Buffer[] = [];
  for (let index = 0; index < size; index += 1) {
    truncated.push(
      Buffer.from(
        snapshot.hashes.subarray(index * SHA1_BYTES, index * SHA1_BYTES + LIST_ENTRY_BYTES),
      ),
    );
  }
  truncated.sort(Buffer.compare);
  const unique = truncated.filter(
    (entry, index) => index === 0 || !entry.equals(truncated[index - 1] as Buffer),
  );
  const list = Buffer.concat(unique);
  const manifest: ListManifest = {
    bytes: list.length,
    encoding: {
      bytesPerEntry: LIST_ENTRY_BYTES,
      duplicates: "removed after truncation",
      hash: "SHA-1",
      order: "ascending, as unsigned bytes",
    },
    entries: unique.length,
    format: LIST_FORMAT,
    selection: {
      boundaryCount,
      order: "count descending, then hash ascending",
      size,
      snapshotSha256: walkSummary.snapshotSha256,
      tiedAtBoundaryLeftOut: tied,
    },
    sha256: sha256(list),
    source: {
      hashes: walkSummary.hashes,
      mode: "SHA-1",
      name: "Pwned Passwords",
      occurrences: walkSummary.occurrences,
      publisher: "Have I Been Pwned",
      rangeUrl: `${PWNED_PASSWORDS_RANGE_URL}{prefix}`,
      ranges: walkSummary.ranges,
      terms:
        "Have I Been Pwned's terms of use: Pwned Passwords may be used for any lawful purpose, including within commercial products; no attribution is required.",
      walkFinishedAt: walkSummary.finishedAt,
      walkStartedAt: walkSummary.startedAt,
    },
  };
  return { list, manifest };
}

/** The list file and manifest names, as Core's loader expects them. */
export const LIST_FILE = "common-passwords.bin";
export const MANIFEST_FILE = "manifest.json";

/** Reads a finished walk's `walk.json`, refusing one that doesn't describe a whole walk. */
export function readWalkSummary(workDirectory: string): WalkSummary {
  let summary: Partial<WalkSummary>;
  try {
    summary = JSON.parse(
      readFileSync(join(workDirectory, "walk.json"), "utf8"),
    ) as Partial<WalkSummary>;
  } catch {
    throw new PasswordListBuildError("The work directory has no readable walk.json; walk first.");
  }
  const prefixLength = summary.prefixLength;
  if (
    typeof prefixLength !== "number" ||
    !Number.isInteger(prefixLength) ||
    prefixLength < 1 ||
    prefixLength > 5 ||
    summary.ranges !== 16 ** prefixLength ||
    !Number.isSafeInteger(summary.kept) ||
    (summary.kept as number) < 1 ||
    !Number.isSafeInteger(summary.hashes) ||
    (summary.hashes as number) < (summary.kept as number) ||
    !Number.isSafeInteger(summary.occurrences) ||
    typeof summary.snapshotSha256 !== "string" ||
    !/^[0-9a-f]{64}$/u.test(summary.snapshotSha256) ||
    typeof summary.startedAt !== "string" ||
    typeof summary.finishedAt !== "string"
  ) {
    throw new PasswordListBuildError("walk.json doesn't describe a whole walk.");
  }
  if (summary.parameters !== undefined) {
    const { countHashesSha256, keep } = summary.parameters as Partial<WalkParameters>;
    if (
      summary.parameters.prefixLength !== prefixLength ||
      !Number.isSafeInteger(keep) ||
      (keep as number) < (summary.kept as number) ||
      !(countHashesSha256 === null || /^[0-9a-f]{64}$/u.test(String(countHashesSha256)))
    ) {
      throw new PasswordListBuildError("walk.json's parameters don't describe its walk.");
    }
  }
  return summary as WalkSummary;
}

/**
 * Selects the list from a finished walk, after checking it: `walk.json` describes a whole walk,
 * `snapshot.bin` is exactly the snapshot it pins (SHA-256), and the snapshot keeps every invariant.
 * Only then are the list and its manifest written, each to a temporary name and renamed, so a
 * damaged or mismatched snapshot never produces a new list or manifest.
 */
export function selectFromWork(
  workDirectory: string,
  size: number,
  outDirectory: string,
): ListManifest {
  const summary = readWalkSummary(workDirectory);
  let snapshotBytes: Buffer;
  try {
    snapshotBytes = readFileSync(join(workDirectory, "snapshot.bin"));
  } catch {
    throw new PasswordListBuildError("The work directory has no readable snapshot.bin.");
  }
  if (sha256(snapshotBytes) !== summary.snapshotSha256) {
    throw new PasswordListBuildError("snapshot.bin isn't the snapshot walk.json pins (SHA-256).");
  }
  const snapshot = validateSnapshot(snapshotBytes, {
    maxRecords: summary.parameters?.keep ?? summary.kept,
    records: summary.kept,
  });
  const { list, manifest } = selectList(snapshot, size, summary);
  mkdirSync(outDirectory, { recursive: true });
  const listFile = join(outDirectory, LIST_FILE);
  const manifestFile = join(outDirectory, MANIFEST_FILE);
  writeFileSync(`${listFile}.partial`, list);
  writeFileSync(`${manifestFile}.partial`, `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(`${listFile}.partial`, listFile);
  renameSync(`${manifestFile}.partial`, manifestFile);
  return manifest;
}

/** The real source: Pwned Passwords over HTTPS, with a generic, accurate User-Agent. */
export function pwnedPasswordsSource(userAgent = "password-list-builder"): RangeSource {
  return async (prefix) => {
    const response = await fetch(`${PWNED_PASSWORDS_RANGE_URL}${prefix}`, {
      headers: { "User-Agent": userAgent },
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    const etag = response.headers.get("etag");
    return {
      body: await response.text(),
      ...(etag === null ? {} : { etag }),
      status: response.status,
    };
  };
}
