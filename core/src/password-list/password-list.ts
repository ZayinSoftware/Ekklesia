/**
 * The bundled common-password list (ADR 0101 §4, decisions A1 and B): the most prevalent passwords
 * in Pwned Passwords, as SHA-1 hashes truncated to 8 bytes, sorted, in one file that ships in the
 * image. `scripts/password-list.ts` rebuilds it; `core/data/password-list/manifest.json` records how.
 *
 * - **Checked before use.** The file's length and SHA-256 must match the pin below, which is in
 *   source. Anything else (missing, unreadable, or different) is a failure, and setting a password is
 *   refused until the file is fixed and the process restarted. The list is never silently skipped.
 * - **Loaded once,** kept in memory, and looked up with no network.
 * - **Matched on the whole password** (NIST), case-insensitively as §4 defines it: as received, as
 *   its NFKC form, and as that form lower-cased.
 *
 * Only the file's location can be given, for tests, and it is always held to the same pin: there is
 * no setting, variable, or option that skips or weakens the list.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/** The format the build writes, recorded in the manifest. */
export const PASSWORD_LIST_FORMAT = "ekklesia-common-password-list/1";

/** Bytes per entry: a SHA-1 hash truncated to its first 8 bytes. */
export const PASSWORD_LIST_ENTRY_BYTES = 8;

/**
 * The pin: the list this source accepts. An update changes the file, its manifest, and this pin in
 * one reviewed pull request (`tests/password-list-pin.test.ts` proves the three agree).
 */
export const PASSWORD_LIST_PIN = Object.freeze({
  entries: 1_000_000,
  sha256: "424a7bda5fdad4a59ba8ac6eb1cb4e00e3ca437f1caf6f3d29ca397b2a41b587",
  source: "Pwned Passwords (Have I Been Pwned), SHA-1 range data",
  walkedOn: "2026-11-30",
});

/** Where the list ships: `core/data/password-list/`, beside `dist/` in the image. */
export const BUNDLED_PASSWORD_LIST_LOCATION: URL = new URL(
  "../../data/password-list/common-passwords.bin",
  import.meta.url,
);

export type PasswordListFailure = "missing" | "unreadable" | "damaged";

const FAILURE_DETAILS: Readonly<Record<PasswordListFailure, string>> = Object.freeze({
  damaged: "The common-password list doesn't match the version this release expects.",
  missing: "The common-password list is missing.",
  unreadable: "The common-password list couldn't be read.",
});

/** Why no password can be checked: fixed text, never a path or a cause. */
export class PasswordListUnavailableError extends Error {
  readonly failure: PasswordListFailure;
  readonly code = "PASSWORD_LIST_UNAVAILABLE";

  constructor(failure: PasswordListFailure) {
    super(FAILURE_DETAILS[failure]);
    this.name = "PasswordListUnavailableError";
    this.failure = failure;
    this.stack = `${this.name}: ${this.message}`;
  }
}

export interface PasswordList {
  readonly entries: number;
  /** Whether any of the candidate's variants (§4) is listed. */
  includes(candidate: string): boolean;
}

export type PasswordListStatus =
  | { readonly state: "ready"; readonly entries: number }
  | { readonly state: "failed"; readonly failure: PasswordListFailure };

const loaded = new Map<string, PasswordList | PasswordListFailure>();

function truncatedSha1(value: string): Buffer {
  return createHash("sha1").update(value, "utf8").digest().subarray(0, PASSWORD_LIST_ENTRY_BYTES);
}

function listOf(bytes: Buffer): PasswordList {
  const entries = bytes.length / PASSWORD_LIST_ENTRY_BYTES;
  const contains = (key: Buffer): boolean => {
    const high = key.readUInt32BE(0);
    const low = key.readUInt32BE(4);
    let start = 0;
    let end = entries - 1;
    while (start <= end) {
      const middle = (start + end) >>> 1;
      const offset = middle * PASSWORD_LIST_ENTRY_BYTES;
      const entryHigh = bytes.readUInt32BE(offset);
      const entryLow = bytes.readUInt32BE(offset + 4);
      if (entryHigh === high && entryLow === low) {
        return true;
      }
      if (entryHigh < high || (entryHigh === high && entryLow < low)) {
        start = middle + 1;
      } else {
        end = middle - 1;
      }
    }
    return false;
  };
  return Object.freeze({
    entries,
    includes(candidate: string): boolean {
      const normalized = candidate.normalize("NFKC");
      const variants = new Set([candidate, normalized, normalized.toLowerCase()]);
      for (const variant of variants) {
        if (contains(truncatedSha1(variant))) {
          return true;
        }
      }
      return false;
    },
  });
}

function read(location: URL): PasswordList | PasswordListFailure {
  let bytes: Buffer;
  try {
    bytes = readFileSync(location);
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? "missing" : "unreadable";
  }
  if (
    PASSWORD_LIST_PIN.entries < 1 ||
    bytes.length !== PASSWORD_LIST_PIN.entries * PASSWORD_LIST_ENTRY_BYTES ||
    createHash("sha256").update(bytes).digest("hex") !== PASSWORD_LIST_PIN.sha256
  ) {
    return "damaged";
  }
  return listOf(bytes);
}

function loadOnce(location: URL): PasswordList | PasswordListFailure {
  let state = loaded.get(location.href);
  if (state === undefined) {
    state = read(location);
    loaded.set(location.href, state);
  }
  return state;
}

/**
 * The list, loaded and checked once per process. Throws {@link PasswordListUnavailableError} when
 * it is missing, unreadable, or not the pinned list.
 */
export function loadPasswordList(location: URL = BUNDLED_PASSWORD_LIST_LOCATION): PasswordList {
  const state = loadOnce(location);
  if (typeof state === "string") {
    throw new PasswordListUnavailableError(state);
  }
  return state;
}

/** The same check, as a status, for startup and Doctor. Never throws. */
export function passwordListStatus(
  location: URL = BUNDLED_PASSWORD_LIST_LOCATION,
): PasswordListStatus {
  const state = loadOnce(location);
  return typeof state === "string"
    ? Object.freeze({ failure: state, state: "failed" })
    : Object.freeze({ entries: state.entries, state: "ready" });
}

/** The operator-facing explanation of a failure, for Doctor and the host commands. */
export function describePasswordListFailure(failure: PasswordListFailure): string {
  return FAILURE_DETAILS[failure];
}
