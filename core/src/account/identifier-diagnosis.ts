import type { Pool, PoolClient } from "pg";
import { isEkklesiaUserId } from "@ekklesia/contracts";
import {
  EXPECTED_EVENT_LOG_FUNCTIONS,
  SECURITY_AUDIT_FUNCTION_DIGEST_SQL,
} from "../audit/integrity.js";
import {
  meetsAccountIdCreationRule,
  olderModuleContractsMishandle,
} from "../identity/account-identifier.js";
import {
  CONFUSABLE_GROUPING_DEFAULT_LIMIT,
  type ConfusableGroupCount,
  ConfusableGroups,
} from "./confusable-groups.js";

/**
 * What `pnpm doctor` reads for ADR 0100's Account identifier diagnosis (steps 273a, 273b, and 273d):
 * the database's encoding, and how many Accounts have each kind of identifier finding. **Counts
 * only:** no identifier, name, or address is ever returned, logged, or kept.
 *
 * Read-only by construction: one `READ ONLY`, `REPEATABLE READ` transaction, rolled back, that runs
 * only `SELECT`s, so every count comes from one snapshot. It never changes an identifier, a status, an
 * authorization record, an event, or the encoding.
 *
 * The findings overlap: one Account can be outside the creation rule, confusable with another, and
 * mishandled by older modules at once. Each count answers its own question; none is a share of
 * another, and they are never added up.
 */
export type AccountIdentifierDiagnosis =
  /**
   * The database isn't UTF-8, so what an identifier's bytes mean can't be established reliably. A
   * `SQL_ASCII` database stores bytes unchecked: reading an identifier that isn't UTF-8 fails
   * outright, which would hide the encoding fault behind an unreadable database, and one that is
   * may still not be what was written. No identifier was read, and none is counted.
   */
  | { readonly scan: "not-utf8"; readonly encoding: string }
  /** UTF-8, before Core's Account table exists. */
  | { readonly scan: "not-installed"; readonly encoding: "UTF8" }
  /** UTF-8, every Account read. */
  | {
      readonly scan: "complete";
      readonly encoding: "UTF8";
      /** Accounts read. */
      readonly accounts: number;
      /** Accounts whose identifier is outside the Account identifier contract: a fault. Only a row
       * inserted directly before migration 0013 can be one (empty, or over 128 code points). */
      readonly outsideContract: number;
      /** Accounts whose identifier is valid, and handled exactly by Core, but that a module built
       * before 273b trims or refuses (ADR 0100 design §9). */
      readonly olderModulesMishandle: number;
      /** Accounts whose valid identifier is outside the rule for new identifiers
       * (`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`): informational, they stay valid. */
      readonly outsideCreationRule: number;
      /** Groups of distinct Accounts whose valid identifiers are equal after trimming, NFC, or
       * lowercasing (`./confusable-groups.ts` defines the grouping), or why they weren't counted. */
      readonly confusable: ConfusableGroupCount;
      /** Accounts whose valid identifier this database's capture checks refuse (migrations 0013 and
       * 0019 as released, until migration 0024 replaces them). */
      readonly capture: CaptureRestriction;
    };

/**
 * What this database's Account capture checks refuse (ADR 0100 design §10). Migration 0013's capture
 * function (`ekklesia_core_event_capture_user`) and migration 0019's
 * (`ekklesia_core_event_capture_account_status`) refuse an identifier with a character the
 * **database** classifies as whitespace (`[[:space:]]`, which depends on how the database was
 * initialized) at either end, so such an Account's name and email changes and deletion (0013), and
 * its deactivation and reactivation (0019), are refused.
 *
 * The finding is read from the functions actually deployed, by their digest:
 * - `counted`: at least one of them is the released, locale-dependent one, and `refused` valid
 *   identifiers fail its condition here;
 * - `not-applicable`: neither is (absent, or replaced by the definition this release expects, as
 *   migration 0024 does). So the finding retires itself once 0024 is applied, and no released
 *   migration is edited. An absent function refuses nothing; Doctor's integrity checks report it
 *   missing;
 * - `not-established`: one is neither, so what it checks is unknown, and the finding says so rather
 *   than count zero. Doctor's integrity checks report the change itself.
 *
 * With one function released and the other replaced, only the released one's operations are
 * counted as refused.
 */
export type CaptureRestriction =
  | {
      readonly state: "counted";
      readonly refused: number;
      /** Which locale-dependent functions are deployed: `account` (0013) and `status` (0019). */
      readonly functions: readonly ("account" | "status")[];
    }
  | { readonly state: "not-applicable" }
  | { readonly state: "not-established" };

/**
 * The digests (`SECURITY_AUDIT_FUNCTION_DIGEST_SQL`) of the capture functions as migrations 0013 and
 * 0019 created them, with the locale-dependent identifier condition. Frozen here on purpose:
 * `EXPECTED_EVENT_LOG_FUNCTIONS` names what the current release expects, which migration 0024 changed
 * when it replaced both functions; these stay the released definitions, so the finding recognizes
 * them, and only them, whatever the release expects.
 */
export const LOCALE_DEPENDENT_CAPTURE_FUNCTIONS = Object.freeze({
  ekklesia_core_event_capture_account_status:
    "e59a3ffb7649f2a1441aad33cf6c429fa153813ebdb40b3a8db376fa03b28a3c",
  ekklesia_core_event_capture_user:
    "a9b5a91cb6969ffda0ac39646dc196d392682910803532b49fe6fc3a6189aac3",
} as const);

type CaptureFunctionName = keyof typeof LOCALE_DEPENDENT_CAPTURE_FUNCTIONS;
const CAPTURE_FUNCTION_ROLE: Readonly<Record<CaptureFunctionName, "account" | "status">> =
  Object.freeze({
    ekklesia_core_event_capture_account_status: "status",
    ekklesia_core_event_capture_user: "account",
  });

/** What the current release expects of each capture function, by name. */
function expectedCaptureDigest(name: CaptureFunctionName): string | undefined {
  return EXPECTED_EVENT_LOG_FUNCTIONS.find((entry) => entry.signature === `${name}()`)?.sha256;
}

/** A read that failed. Sanitized: it carries no driver message, query, or value. */
export class AccountIdentifierDiagnosisError extends Error {
  constructor() {
    super("The Account identifiers could not be read safely.");
    this.name = "AccountIdentifierDiagnosisError";
  }
}

export interface AccountIdentifierDiagnosisOptions {
  /** The most Accounts grouped for confusable identifiers; past it, they aren't counted. */
  readonly confusableLimit?: number;
}

/** Identifiers read per round trip. Only identifiers are read, never another column. */
const PAGE_SIZE = 1000;

/** How the deployed capture functions decide the finding (see `CaptureRestriction`). */
async function captureFunctions(client: PoolClient): Promise<
  | { readonly state: "applies"; readonly functions: readonly ("account" | "status")[] }
  | {
      readonly state: "not-applicable" | "not-established";
    }
> {
  const names = Object.keys(LOCALE_DEPENDENT_CAPTURE_FUNCTIONS) as CaptureFunctionName[];
  const deployed = await client.query<{ name: string; digest: string }>(
    `SELECT p.proname AS name, ${SECURITY_AUDIT_FUNCTION_DIGEST_SQL} AS digest
       FROM pg_catalog.pg_proc AS p JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY($1::text[])`,
    [names],
  );
  const functions: ("account" | "status")[] = [];
  for (const name of names) {
    const rows = deployed.rows.filter((row) => row.name === name);
    if (rows.length === 0) continue;
    if (rows.length > 1) return { state: "not-established" };
    const digest = rows[0]?.digest;
    if (digest === LOCALE_DEPENDENT_CAPTURE_FUNCTIONS[name]) {
      functions.push(CAPTURE_FUNCTION_ROLE[name]);
    } else if (digest === undefined || digest !== expectedCaptureDigest(name)) {
      return { state: "not-established" };
    }
  }
  return functions.length > 0 ? { functions, state: "applies" } : { state: "not-applicable" };
}

export async function readAccountIdentifierDiagnosis(
  pool: Pool,
  options: AccountIdentifierDiagnosisOptions = {},
): Promise<AccountIdentifierDiagnosis> {
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch {
    throw new AccountIdentifierDiagnosisError();
  }
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    const encoding = await client.query<{ encoding: string }>(
      "SELECT pg_encoding_to_char(encoding) AS encoding FROM pg_database WHERE datname = current_database()",
    );
    const encodingName = encoding.rows[0]?.encoding;
    if (typeof encodingName !== "string") {
      throw new AccountIdentifierDiagnosisError();
    }
    if (encodingName !== "UTF8") {
      // Nothing more is read: a count from identifiers whose bytes can't be trusted would mislead.
      return Object.freeze({ encoding: encodingName, scan: "not-utf8" });
    }
    const installed = await client.query<{ installed: boolean }>(
      "SELECT to_regclass('public.ekklesia_core_user') IS NOT NULL AS installed",
    );
    if (installed.rows[0]?.installed !== true) {
      return Object.freeze({ encoding: "UTF8", scan: "not-installed" });
    }
    const capture = await captureFunctions(client);
    let accounts = 0;
    let outsideContract = 0;
    let olderModulesMishandle = 0;
    let outsideCreationRule = 0;
    let captureRefused = 0;
    const confusable = new ConfusableGroups(
      options.confusableLimit ?? CONFUSABLE_GROUPING_DEFAULT_LIMIT,
    );
    // Keyset pages in byte order, so every row is read once, whatever the collation. Beside each
    // identifier, the database answers whether its capture condition sees whitespace at an end: the
    // same test, in the database's own default collation, that the capture functions' identifier
    // variable uses. That one answer is the database's by design; everything else is computed here,
    // independent of its locale.
    let after: string | null = null;
    for (;;) {
      const page: { rows: { id: string; space_at_end: boolean }[] } = await client.query<{
        id: string;
        space_at_end: boolean;
      }>(
        `SELECT id,
                (id COLLATE "default" ~ '^[[:space:]]' OR id COLLATE "default" ~ '[[:space:]]$') AS space_at_end
           FROM "public"."ekklesia_core_user"
          WHERE $1::text IS NULL OR id COLLATE "C" > $1::text COLLATE "C"
          ORDER BY id COLLATE "C" LIMIT ${PAGE_SIZE}`,
        [after],
      );
      for (const row of page.rows) {
        accounts += 1;
        if (!isEkklesiaUserId(row.id)) {
          // A fault, reported as such; it takes part in no other finding.
          outsideContract += 1;
          continue;
        }
        if (olderModuleContractsMishandle(row.id)) olderModulesMishandle += 1;
        if (!meetsAccountIdCreationRule(row.id)) outsideCreationRule += 1;
        // A valid identifier is 1 to 128 code points, which `length()` counts in UTF-8, so the
        // capture condition refuses it exactly when the database sees whitespace at an end.
        if (row.space_at_end === true) captureRefused += 1;
        confusable.add(row.id);
      }
      if (page.rows.length < PAGE_SIZE) break;
      after = page.rows[page.rows.length - 1]?.id ?? null;
    }
    return Object.freeze({
      accounts,
      capture:
        capture.state === "applies"
          ? Object.freeze({
              functions: Object.freeze([...capture.functions]),
              refused: captureRefused,
              state: "counted" as const,
            })
          : Object.freeze({ state: capture.state }),
      confusable: confusable.result(),
      encoding: "UTF8",
      olderModulesMishandle,
      outsideContract,
      outsideCreationRule,
      scan: "complete",
    });
  } catch {
    throw new AccountIdentifierDiagnosisError();
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}
