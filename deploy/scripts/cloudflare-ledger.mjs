// The record of what the installation made at Cloudflare (ADR 0109 §4, §5, §7; slice S3c part 1):
// every creation attempt, before it is sent, and the id it produced; each generation's primary tunnel
// once selected; the ingress the installation last wrote; and its DNS records. It never holds a token.
//
// It is Ekklesia's only knowledge of what it made, so it is kept like the journal:
//   - written atomically: a temporary name beside it, synced, renamed, and the directory synced;
//   - validated, whole and strictly, on every read: a ledger that is missing where one is expected,
//     damaged, too large, or not exactly its format stops every remote operation (ADR 0109 §5);
//   - root's, mode 600, in a root-only directory. The tunnel's guard never reads it.
//
// The states of an attempt (a tunnel or a record):
//   intended    recorded before the request was sent. Read later, it may have landed: unresolved.
//   created     Cloudflare answered with the id, recorded; not yet read back.
//   confirmed   read back by id with the expected properties.
//   unresolved  sent, and its outcome not established. A negative lookup never resolves it (§7).
//   refused     Cloudflare refused the request: nothing was made.
//   removed     deleted, and confirmed gone.

import { randomBytes } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";

export const LEDGER_FORMAT = "ekklesia-cloudflare-ledger";
export const LEDGER_VERSION = 1;
export const LEDGER_MAX_BYTES = 262_144;
export const STATES = Object.freeze([
  "intended",
  "created",
  "confirmed",
  "unresolved",
  "refused",
  "removed",
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const HEX32 = /^[0-9a-f]{32}$/u;
const MOMENT = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{3})?Z$/u;
const LABEL = "[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?";
const HOST_NAME = new RegExp(`^${LABEL}(\\.${LABEL})+$`, "u");

/** A nonce of 128 random bits, 32 hex characters (ADR 0109 §4). */
export function newNonce(random = randomBytes) {
  return random(16).toString("hex");
}

/** The name of a tunnel attempt: `ekklesia-<installation id>-<nonce>`, 78 characters. */
export function tunnelName(installation, nonce) {
  return `ekklesia-${installation}-${nonce}`;
}

/** The comment of a record attempt: `ekklesia:<installation id>:<nonce>`, 78 characters. */
export function recordComment(installation, nonce) {
  return `ekklesia:${installation}:${nonce}`;
}

/** emptyLedger: a new ledger, with no generation yet. */
export function emptyLedger({ installation, account, zone }) {
  return {
    format: LEDGER_FORMAT,
    version: LEDGER_VERSION,
    installation,
    account,
    zone,
    generations: [],
  };
}

/** emptyGeneration <number>: a generation with nothing made yet. */
export function emptyGeneration(generation) {
  return { generation, primary: null, tunnels: [], ingress: null, records: [] };
}

class LedgerError extends Error {}

function check(condition, what) {
  if (!condition) throw new LedgerError(what);
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function exactKeys(value, keys, what) {
  check(isObject(value), what);
  const actual = Object.keys(value);
  check(actual.length === keys.length && keys.every((key, i) => actual[i] === key), what);
}

function validRules(rules) {
  return (
    Array.isArray(rules) &&
    rules.length > 0 &&
    rules.length <= 64 &&
    rules.every(
      (rule) =>
        isObject(rule) &&
        typeof rule.service === "string" &&
        Object.keys(rule).every((key) =>
          ["hostname", "path", "service", "originRequest"].includes(key),
        ),
    )
  );
}

function validateAttempt(attempt, kind, installation) {
  const keys =
    kind === "tunnel"
      ? ["nonce", "name", "intended", "state", "id"]
      : ["nonce", "hostname", "comment", "intended", "state", "id"];
  exactKeys(attempt, keys, `a ${kind} attempt`);
  check(HEX32.test(attempt.nonce), `a ${kind} attempt's nonce`);
  check(MOMENT.test(attempt.intended), `a ${kind} attempt's intent time`);
  check(STATES.includes(attempt.state), `a ${kind} attempt's state`);
  if (kind === "tunnel") {
    check(attempt.name === tunnelName(installation, attempt.nonce), "a tunnel attempt's name");
    check(attempt.id === null || UUID.test(attempt.id), "a tunnel's id");
  } else {
    check(HOST_NAME.test(attempt.hostname), "a record's host name");
    check(attempt.comment === recordComment(installation, attempt.nonce), "a record's comment");
    check(attempt.id === null || HEX32.test(attempt.id), "a record's id");
  }
  // An id exactly where the state says one is known.
  const needsId = attempt.state === "created" || attempt.state === "confirmed";
  const hasNoId = attempt.state === "intended" || attempt.state === "refused";
  check(!needsId || attempt.id !== null, `a ${kind} attempt's id`);
  check(!hasNoId || attempt.id === null, `a ${kind} attempt's id`);
}

/**
 * validateLedger <value> [expected]: throws unless the value is exactly a ledger, and, where given,
 * this installation's, account's and zone's.
 */
export function validateLedger(value, expected = {}) {
  exactKeys(
    value,
    ["format", "version", "installation", "account", "zone", "generations"],
    "the ledger",
  );
  check(value.format === LEDGER_FORMAT, "the ledger's format");
  check(value.version === LEDGER_VERSION, "the ledger's version");
  check(UUID.test(value.installation), "the ledger's installation");
  check(HEX32.test(value.account) && HEX32.test(value.zone), "the ledger's account or zone");
  for (const key of ["installation", "account", "zone"]) {
    check(expected[key] === undefined || expected[key] === value[key], `the ledger's ${key}`);
  }
  check(Array.isArray(value.generations), "the ledger's generations");
  let previous = 0;
  for (const generation of value.generations) {
    exactKeys(
      generation,
      ["generation", "primary", "tunnels", "ingress", "records"],
      "a generation",
    );
    check(
      Number.isInteger(generation.generation) && generation.generation > previous,
      "a generation's number",
    );
    previous = generation.generation;
    check(Array.isArray(generation.tunnels) && Array.isArray(generation.records), "a generation");
    const nonces = new Set();
    for (const attempt of generation.tunnels) {
      validateAttempt(attempt, "tunnel", value.installation);
      check(!nonces.has(attempt.nonce), "a repeated nonce");
      nonces.add(attempt.nonce);
    }
    for (const attempt of generation.records) {
      validateAttempt(attempt, "record", value.installation);
      check(!nonces.has(attempt.nonce), "a repeated nonce");
      nonces.add(attempt.nonce);
    }
    const ids = generation.tunnels.filter((t) => t.id !== null).map((t) => t.id);
    check(new Set(ids).size === ids.length, "a tunnel recorded twice");
    // A record is made only for the generation's primary, and points at it: removal reconciles it by
    // the primary's id, which the ledger keeps once the primary is removed.
    check(
      generation.primary !== null || generation.records.length === 0,
      "a record with no primary",
    );
    if (generation.primary !== null) {
      const primary = generation.tunnels.find((t) => t.nonce === generation.primary);
      // Selected only once confirmed; it stays recorded once removed.
      check(
        primary !== undefined && (primary.state === "confirmed" || primary.state === "removed"),
        "the generation's primary",
      );
    }
    if (generation.ingress !== null) {
      exactKeys(generation.ingress, ["state", "rules", "previous", "version"], "the ingress");
      check(["intended", "confirmed"].includes(generation.ingress.state), "the ingress's state");
      check(validRules(generation.ingress.rules), "the ingress's rules");
      check(
        generation.ingress.previous === null || validRules(generation.ingress.previous),
        "the ingress's previous rules",
      );
      check(
        generation.ingress.version === null || Number.isInteger(generation.ingress.version),
        "the ingress's version",
      );
      check(generation.primary !== null, "an ingress with no primary");
    }
  }
  return value;
}

/** isLedgerError <error>: the ledger failed its validation. */
export function isLedgerError(error) {
  return error instanceof LedgerError;
}

/**
 * readLedger <file> [expected]: the ledger, validated, or null when it does not exist (ENOENT alone).
 * A link, a file that is not regular, one too large, unreadable or damaged: throws.
 */
export async function readLedger(file, expected = {}) {
  let handle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw new LedgerError("the ledger could not be opened");
  }
  try {
    const status = await handle.stat();
    check(status.isFile() && status.nlink === 1, "the ledger is not a regular file");
    check(status.size <= LEDGER_MAX_BYTES, "the ledger is larger than allowed");
    const content = await handle.readFile();
    check(content.length <= LEDGER_MAX_BYTES, "the ledger is larger than allowed");
    let parsed;
    try {
      parsed = JSON.parse(content.toString("utf8"));
    } catch {
      throw new LedgerError("the ledger is not JSON");
    }
    return validateLedger(parsed, expected);
  } finally {
    await handle.close();
  }
}

/**
 * writeLedger <file> <ledger>: validated first, then written atomically: a temporary name beside it,
 * mode 600, synced; renamed over the ledger; the directory synced.
 */
export async function writeLedger(file, ledger) {
  validateLedger(ledger);
  const content = `${JSON.stringify(ledger, null, 2)}\n`;
  if (Buffer.byteLength(content) > LEDGER_MAX_BYTES) {
    throw new LedgerError("the ledger would be larger than allowed");
  }
  const temporary = `${file}.next`;
  await fs.rm(temporary, { force: true });
  const handle = await fs.open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(temporary, file);
  const directory = await fs.open(path.dirname(file), constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}
