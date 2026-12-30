import { createHash, createHmac, type KeyObject, timingSafeEqual } from "node:crypto";
import { boundData } from "./cipher.js";
import { encryptionUnavailable } from "./errors.js";
import type { StoredKeyPurpose } from "./key-wrapping.js";

/**
 * The destroyed-key ledger's durable format (ADR 0081 §9; ADR 0168 §1). Text, one entry on each line,
 * so that a person can read it, and a copy's chain can be checked without Ekklesia:
 *
 * ```text
 * ekklesia-destroyed-keys 1
 * <seq> <time> key <key id> <purpose> <owner> <domain> <class> <previous hash> <hash> <seal>
 * <seq> <time> gap <first missing seq> <last missing seq> <missing head> <previous hash> <hash> <seal>
 * ```
 *
 * - `hash` is the SHA-256, in hex, of everything before it on the line, under a label of its own.
 *   `previous hash` is the hash of the entry before it, 64 zeros for the first, so entries form a chain:
 *   one changed, dropped, or put elsewhere breaks every entry after it.
 * - `seal` is the HMAC-SHA-256, in hex, of `hash`, under the ledger's own key. The chain shows that
 *   nothing was changed; the seal shows that this installation wrote it. **An entry whose seal does not
 *   verify is never applied**, however well it fits the chain.
 * - `seq` counts from 1 with no break, except across a `gap`: the entries an operator accepted as
 *   lost. A gap entry takes the number after the last one it covers.
 * - **An entry says what was destroyed, never whose it was**: no subject, no record, no value.
 *
 * Every byte is a published format: a change needs a new version in the first line, never an edit.
 */
export const LEDGER_HEADER = "ekklesia-destroyed-keys 1\n";
export const LEDGER_GENESIS_HASH = "0".repeat(64);
export const LEDGER_LINE_MAX_LENGTH = 1_000;

/** What is entered for one destroyed key. */
export interface DestroyedKey {
  readonly keyId: string;
  readonly purpose: StoredKeyPurpose;
  readonly owner: string;
  readonly domain: string;
  readonly dataClass: string;
}

interface EntryBase {
  readonly seq: number;
  /** ISO 8601, UTC, with milliseconds. */
  readonly at: string;
  readonly previous: string;
  readonly hash: string;
  /** Shows that this installation wrote the entry (`LedgerSeals`). */
  readonly seal: string;
  /** The entry as it is stored, without its line end. */
  readonly line: string;
}

export interface LedgerKeyEntry extends EntryBase, DestroyedKey {
  readonly kind: "key";
}

export interface LedgerGapEntry extends EntryBase {
  readonly kind: "gap";
  readonly missingFrom: number;
  readonly missingThrough: number;
  /** The hash the last missing entry is known by. */
  readonly missingHead: string;
}

export type LedgerEntry = LedgerKeyEntry | LedgerGapEntry;

/** A point a ledger must reach: the entry `seq`, with this hash (ADR 0081 §9, step 3). */
export interface LedgerHead {
  readonly seq: number;
  readonly hash: string;
}

/** Makes and checks the seals of one installation's ledger. */
export interface LedgerSeals {
  /** False when the ledger's key is missing or does not open: then nothing in any copy can be told from
   * what somebody else wrote. */
  readonly usable: boolean;
  /** The seal of the entry with this hash. Throws when this installation has no key to make it with. */
  make(hash: string): string;
  verify(entry: Pick<LedgerEntry, "hash" | "seal">): boolean;
}

/** Seals made with `key`, or none that verifies. */
export function ledgerSeals(key: KeyObject | undefined): LedgerSeals {
  const mac = (hash: string): Buffer => {
    if (key === undefined) throw encryptionUnavailable("ledger-missing");
    return createHmac("sha256", key)
      .update(boundData("ekklesia:destroyed-key-seal:v1", [hash]))
      .digest();
  };
  return Object.freeze({
    make: (hash: string) => mac(hash).toString("hex"),
    usable: key !== undefined,
    verify: ({ hash, seal }: Pick<LedgerEntry, "hash" | "seal">) => {
      const given = Buffer.from(seal, "hex");
      return key !== undefined && given.length === 32 && timingSafeEqual(mac(hash), given);
    },
  });
}

function hashOf(unhashed: string): string {
  return createHash("sha256")
    .update(boundData("ekklesia:destroyed-key:v1", [unhashed]))
    .digest("hex");
}

function entryLine(
  unhashed: string,
  seals: LedgerSeals,
): { readonly hash: string; readonly seal: string; readonly line: string } {
  const hash = hashOf(unhashed);
  const seal = seals.make(hash);
  return { hash, line: `${unhashed} ${hash} ${seal}`, seal };
}

/** The head of a chain: 0 and the genesis hash when it is empty. */
export function ledgerHead(entries: readonly LedgerEntry[]): LedgerHead {
  const last = entries.at(-1);
  return last === undefined
    ? { hash: LEDGER_GENESIS_HASH, seq: 0 }
    : { hash: last.hash, seq: last.seq };
}

/** The entry that follows `head` for one destroyed key. */
export function nextKeyEntry(
  head: LedgerHead,
  key: DestroyedKey,
  at: string,
  seals: LedgerSeals,
): LedgerKeyEntry {
  const seq = head.seq + 1;
  const { dataClass, domain, keyId, owner, purpose } = key;
  return Object.freeze({
    at,
    dataClass,
    domain,
    keyId,
    kind: "key",
    owner,
    previous: head.hash,
    purpose,
    seq,
    ...entryLine(
      `${seq} ${at} key ${keyId} ${purpose} ${owner} ${domain} ${dataClass} ${head.hash}`,
      seals,
    ),
  });
}

/** The entry that records that everything after `head`, through `missing`, was accepted as lost. */
export function gapEntry(
  head: LedgerHead,
  missing: LedgerHead,
  at: string,
  seals: LedgerSeals,
): LedgerGapEntry {
  const seq = missing.seq + 1;
  const missingFrom = head.seq + 1;
  return Object.freeze({
    at,
    kind: "gap",
    missingFrom,
    missingHead: missing.hash,
    missingThrough: missing.seq,
    previous: head.hash,
    seq,
    ...entryLine(
      `${seq} ${at} gap ${missingFrom} ${missing.seq} ${missing.hash} ${head.hash}`,
      seals,
    ),
  });
}

const SEQ = "([1-9][0-9]{0,14})";
const TIME = "([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z)";
const UUID = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";
const HASH = "([0-9a-f]{64})";
const DOTTED = "([a-z][a-z0-9-]*(?:[.][a-z][a-z0-9-]*)*)";
const keyLine = new RegExp(
  `^(${SEQ} ${TIME} key ${UUID} (domain|data|subject|record|object|lookup) (core|module:[a-z][a-z0-9-]*) ${DOTTED} (personal|sensitive|safeguarding) ${HASH}) ${HASH} ${HASH}$`,
  "u",
);
const gapLine = new RegExp(
  `^(${SEQ} ${TIME} gap ${SEQ} ${SEQ} ${HASH} ${HASH}) ${HASH} ${HASH}$`,
  "u",
);

/** Reads one line and checks its own hash, or `undefined`. Neither its place in a chain nor its seal is
 * checked here: `readLedgerLines` does. */
export function parseLedgerLine(line: string): LedgerEntry | undefined {
  if (line.length <= LEDGER_LINE_MAX_LENGTH) {
    const key = keyLine.exec(line);
    if (key !== null && hashOf(key[1] as string) === key[10]) {
      return Object.freeze({
        at: key[3] as string,
        dataClass: key[8] as string,
        domain: key[7] as string,
        hash: key[10],
        keyId: key[4] as string,
        kind: "key",
        line,
        owner: key[6] as string,
        previous: key[9] as string,
        purpose: key[5] as StoredKeyPurpose,
        seal: key[11] as string,
        seq: Number(key[2]),
      });
    }
    const gap = gapLine.exec(line);
    if (gap !== null && hashOf(gap[1] as string) === gap[8]) {
      return Object.freeze({
        at: gap[3] as string,
        hash: gap[8],
        kind: "gap",
        line,
        missingFrom: Number(gap[4]),
        missingHead: gap[6] as string,
        missingThrough: Number(gap[5]),
        previous: gap[7] as string,
        seal: gap[9] as string,
        seq: Number(gap[2]),
      });
    }
  }
  return undefined;
}

/** Whether `entry` may follow `head`. */
export function ledgerEntryFollows(head: LedgerHead, entry: LedgerEntry): boolean {
  if (entry.previous !== head.hash) return false;
  return entry.kind === "key"
    ? entry.seq === head.seq + 1
    : entry.missingFrom === head.seq + 1 &&
        entry.missingThrough >= entry.missingFrom &&
        entry.seq === entry.missingThrough + 1;
}

/** What a copy's entries were found to be:
 *
 * - `verified`: a whole chain from the first entry on, and this installation wrote each;
 * - `damaged`: a line is not an entry, or does not follow the one before it;
 * - `altered`: a line is an entry in its place, and this installation did not write it. */
export type LedgerTextState = "verified" | "damaged" | "altered";

export interface ReadLedgerEntries {
  readonly state: LedgerTextState;
  /** The entries this installation wrote, from the first on, up to the first line that is not one. */
  readonly entries: readonly LedgerEntry[];
}

export function readLedgerLines(lines: readonly string[], seals: LedgerSeals): ReadLedgerEntries {
  const entries: LedgerEntry[] = [];
  let state: LedgerTextState = "verified";
  for (const line of lines) {
    const entry = parseLedgerLine(line);
    if (entry === undefined || !ledgerEntryFollows(ledgerHead(entries), entry)) state = "damaged";
    else if (!seals.verify(entry)) state = "altered";
    else entries.push(entry);
    if (state !== "verified") break;
  }
  return Object.freeze({ entries: Object.freeze(entries), state });
}

export interface ParsedLedger extends ReadLedgerEntries {
  /** How many of the text's bytes `entries` are, with the first line. */
  readonly bytes: number;
}

/**
 * Reads a ledger's text. A last line without its line end is one whose writing was interrupted: nothing
 * was destroyed on its account yet, so it is left out, not a damage.
 */
export function parseLedger(text: string, seals: LedgerSeals): ParsedLedger {
  if (!text.startsWith(LEDGER_HEADER)) {
    return Object.freeze({ bytes: 0, entries: Object.freeze([]), state: "damaged" });
  }
  const whole = text.slice(LEDGER_HEADER.length, text.lastIndexOf("\n") + 1);
  const read = readLedgerLines(whole.split("\n").slice(0, -1), seals);
  return Object.freeze({
    ...read,
    bytes: LEDGER_HEADER.length + formatLedgerLines(read.entries).length,
  });
}

/** Whether a text is a ledger with a whole chain, whoever wrote it. */
export function isLedgerText(text: string): boolean {
  const anyone: LedgerSeals = { make: () => "", usable: true, verify: () => true };
  return parseLedger(text, anyone).state === "verified";
}

export function formatLedgerLines(entries: readonly LedgerEntry[]): string {
  return entries.map((entry) => `${entry.line}\n`).join("");
}

/** `<seq>:<hash>`, as an operator keeps it. */
export function formatLedgerHead(head: LedgerHead): string {
  return `${head.seq}:${head.hash}`;
}

export function parseLedgerHead(text: string): LedgerHead | undefined {
  const match = new RegExp(`^${SEQ}:${HASH}$`, "u").exec(text);
  return match === null ? undefined : { hash: match[2] as string, seq: Number(match[1]) };
}
