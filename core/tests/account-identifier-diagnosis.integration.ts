import { randomBytes } from "node:crypto";
import type { EkklesiaUserId } from "@ekklesia/contracts";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readAccountIdentifierDiagnosis } from "../src/account/identifier-diagnosis.js";
import { createValidatedPostgresPool } from "../src/database/index.js";
import { accountIdentifierChecks } from "../src/diagnostics/account-identifier-checks.js";
import type { DoctorReport } from "../src/diagnostics/doctor.js";
import { formatDoctorReport } from "../src/diagnostics/doctor-report.js";
import { createAccountStatusLookup } from "../src/events/account-status.js";
import {
  dropEventInstallations,
  type EventInstallation,
  eventInstallation,
  insertUser,
  rows,
} from "./support/event-installation.js";
import { asAccountsCreatedBefore0024 } from "./support/legacy-accounts.js";
import { adminDatabaseUrl, type DatabaseLocale } from "./support/restricted-database.js";

/**
 * ADR 0100's two early Doctor checks (step 273a) and the exact status lookup, against real
 * PostgreSQL, as the runtime role. Identifiers are built from code points.
 */

const cp = (...points: number[]) => String.fromCodePoint(...points);
const lookalike = (name: string) => `${cp(0xa0)}${name}`;

afterAll(dropEventInstallations);

/** An Account created before migration 0024, as the runtime role did (`./support/legacy-accounts.ts`). */
const insertLegacyUser = (install: EventInstallation, id: string) =>
  asAccountsCreatedBefore0024(install.owner, (client) => insertUser(client as Client, id));

describe("the early identifier diagnosis reads counts only, and changes nothing (ADR 0100, step 273a)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("identifier-diagnosis");
  }, 120_000);
  afterAll(async () => install?.close());

  it("counts the Accounts that modules built before 273b mishandle, in a UTF-8 database (273b)", async () => {
    await insertLegacyUser(install, "diag-a");
    await insertLegacyUser(install, lookalike("diag-a"));
    await insertLegacyUser(install, `diag-b${cp(0xa0)}`);
    await insertLegacyUser(install, cp(0x1f464).repeat(65));
    await insertLegacyUser(install, `diag-${cp(0xfffd)}`);
    const before = await rows<{ users: string; events: string; statuses: string }>(
      install.runtime,
      `SELECT (SELECT count(*) FROM ekklesia_core_user)::text AS users,
              (SELECT count(*) FROM ekklesia_core_event)::text AS events,
              (SELECT count(*) FROM ekklesia_core_account_status)::text AS statuses`,
    );
    const diagnosis = await readAccountIdentifierDiagnosis(install.pool);
    // Three valid identifiers an older module build trims or refuses; none outside the contract,
    // which migration 0013's capture check keeps any migrated database from holding.
    expect(diagnosis).toEqual({
      accounts: 5,
      // Migration 0024 replaced both capture functions, so the capture finding has retired.
      capture: { state: "not-applicable" },
      // [U+00A0]diag-a and diag-a, equal after trimming.
      confusable: { accounts: 2, counted: true, groups: 1 },
      encoding: "UTF8",
      olderModulesMishandle: 3,
      outsideContract: 0,
      outsideCreationRule: 4,
      scan: "complete",
    });
    // Read-only: every count is as it was.
    const after = await rows(
      install.runtime,
      `SELECT (SELECT count(*) FROM ekklesia_core_user)::text AS users,
              (SELECT count(*) FROM ekklesia_core_event)::text AS events,
              (SELECT count(*) FROM ekklesia_core_account_status)::text AS statuses`,
    );
    expect(after).toEqual(before);
    const checks = accountIdentifierChecks(diagnosis);
    expect(checks.map((check) => [check.id, check.status])).toEqual([
      ["postgresql.encoding", "pass"],
      ["accounts.identifiers", "warning"],
    ]);
    // No identifier appears in the output, only counts and fixed text.
    const text = JSON.stringify(checks);
    expect(text).not.toContain("diag-");
    expect(text).not.toContain(cp(0xa0));
  });

  it("reads every Account across pages, in byte order", async () => {
    const values = Array.from({ length: 1205 }, (_, index) => `diag-page-${index}`);
    await install.owner.query(
      `INSERT INTO ekklesia_core_user (id, name, email)
       SELECT v, 'Name', v || '@example.org' FROM unnest($1::text[]) AS v`,
      [values],
    );
    const diagnosis = await readAccountIdentifierDiagnosis(install.pool);
    expect(diagnosis).toEqual({
      accounts: 5 + 1205,
      capture: { state: "not-applicable" },
      confusable: { accounts: 2, counted: true, groups: 1 },
      encoding: "UTF8",
      olderModulesMishandle: 3,
      outsideContract: 0,
      outsideCreationRule: 4,
      scan: "complete",
    });
  });

  it("answers each Account of every pair a transform would merge with its own status, exactly (ADR 0100, step 273b)", async () => {
    // Pairs differing only by whitespace at an end, case, normalization, URL-sensitive characters,
    // and invisible ones; one of each pair deactivated directly, so no audit record is involved.
    const pairs: readonly (readonly [string, string])[] = [
      ["pair-a", lookalike("pair-a")],
      ["pair-b", `${cp(0xfeff)}pair-b`],
      ["Pair-C", "pair-c"],
      [`caf${cp(0xe9)}-pair`, `cafe${cp(0x301)}-pair`],
      ["pair/d", "pair%2Fd"],
      ["pair e", "pair+e"],
      ["pair-f", `pair-f${cp(0x200b)}`],
      [".", ".."],
      [`pair${cp(0x1b)}g`, `pair${cp(0x202e)}g`],
      [cp(0x1f464).repeat(128), `pair-h${cp(0xfffd)}`],
    ];
    for (const [active, deactivated] of pairs) {
      await insertLegacyUser(install, active);
      await insertLegacyUser(install, deactivated);
      await install.owner.query("INSERT INTO ekklesia_core_account_status (user_id) VALUES ($1)", [
        deactivated,
      ]);
    }
    const asked = pairs.flat() as EkklesiaUserId[];
    const results = await createAccountStatusLookup(install.pool).status(asked);
    expect(results).toEqual(
      pairs.flatMap(([active, deactivated]) => [
        { accountId: active, status: "active" },
        { accountId: deactivated, status: "deactivated" },
      ]),
    );
    // A value outside the contract is refused, never answered `absent`.
    for (const outside of ["a".repeat(129), `a${String.fromCharCode(0)}`, ""]) {
      await expect(
        createAccountStatusLookup(install.pool).status([outside as EkklesiaUserId]),
      ).rejects.toBeInstanceOf(TypeError);
    }
  });

  it("answers the status of an Account the old contract trimmed exactly, never `absent`", async () => {
    const results = await createAccountStatusLookup(install.pool).status([
      lookalike("diag-a"),
      "diag-a",
      lookalike("diag-missing"),
    ] as EkklesiaUserId[]);
    expect(results).toEqual([
      { accountId: lookalike("diag-a"), status: "active" },
      { accountId: "diag-a", status: "active" },
      { accountId: lookalike("diag-missing"), status: "absent" },
    ]);
  });
});

describe("a database that isn't UTF-8 is a fault Doctor reports, and never converts (ADR 0100, step 273a)", () => {
  const adminUrl = adminDatabaseUrl();
  const name = `ekk_sqlascii_${process.pid}_${randomBytes(3).toString("hex")}`;
  let admin: Client;

  beforeAll(async () => {
    admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(
      `CREATE DATABASE "${name}" ENCODING 'SQL_ASCII' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0`,
    );
  });
  afterAll(async () => {
    await admin?.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
    await admin?.end().catch(() => undefined);
  });

  it("reports the encoding as a failure, reads no identifier, and leaves the database as it was", async () => {
    const url = new URL(adminUrl);
    url.pathname = `/${name}`;
    // An Account table that holds identifiers, so a skip can't come from "not installed": an
    // invalid byte, and U+00A0 then "a", as SQL_ASCII keeps them, unchecked.
    const database = new Client({ connectionString: url.toString() });
    await database.connect();
    const stored = async () =>
      (
        await database.query<{ hex: string }>(
          `SELECT encode(convert_to(id, 'SQL_ASCII'), 'hex') AS hex FROM public.ekklesia_core_user ORDER BY 1`,
        )
      ).rows.map((row) => row.hex);
    try {
      await database.query(`CREATE TABLE public.ekklesia_core_user (id text PRIMARY KEY)`);
      await database.query(
        `INSERT INTO public.ekklesia_core_user (id) VALUES (E'a\\xffb'), (E'\\xc2\\xa0a'), ('plain')`,
      );
      const before = await stored();
      expect(before).toEqual(["61ff62", "706c61696e", "c2a061"]);

      const { close, pool } = createValidatedPostgresPool(url.toString());
      // Every statement the diagnosis runs, as written.
      const issued: string[] = [];
      const recording = {
        connect: async () => {
          const client = await pool.connect();
          return {
            query: (text: string, values?: unknown[]) => {
              issued.push(text);
              return client.query(text, values);
            },
            release: () => client.release(),
          };
        },
      } as unknown as Pool;
      try {
        const diagnosis = await readAccountIdentifierDiagnosis(recording);
        expect(diagnosis).toEqual({ encoding: "SQL_ASCII", scan: "not-utf8" });
        const checks = accountIdentifierChecks(diagnosis);
        expect(checks.map((check) => [check.id, check.status])).toEqual([
          ["postgresql.encoding", "failure"],
          ["accounts.identifiers", "skipped"],
        ]);
        expect(checks[1]?.details.join(" ")).toMatch(/can't be established reliably/u);
      } finally {
        await close();
      }
      // The encoding was read, and nothing else: no identifier, not even whether the table exists.
      expect(issued.some((text) => /ekklesia_core_user/u.test(text))).toBe(false);
      expect(issued.filter((text) => /^\s*SELECT/u.test(text))).toEqual([
        "SELECT pg_encoding_to_char(encoding) AS encoding FROM pg_database WHERE datname = current_database()",
      ]);
      expect(await stored()).toEqual(before);
    } finally {
      await database.end();
    }
    const [row] = (
      await admin.query<{ encoding: string }>(
        "SELECT pg_encoding_to_char(encoding) AS encoding FROM pg_database WHERE datname = $1",
        [name],
      )
    ).rows;
    expect(row?.encoding).toBe("SQL_ASCII");
  });
});

/** A superuser connection to one installation's database, for what a restore, or an operator with
 * that role, can do. Tests only. */
async function superuserFor(install: EventInstallation): Promise<Client> {
  const url = new URL(adminDatabaseUrl());
  url.pathname = `/${install.name}`;
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  return client;
}

/**
 * Loads Account rows as a restore of an earlier database does: the documented restore creates
 * triggers after loading the data, so rows this cluster's capture checks refuse, and genuinely
 * invalid pre-0013 ones, can exist. Core's capture triggers are `ENABLE ALWAYS` (so
 * `session_replication_role` doesn't bypass them); they are disabled and re-enabled as `ALWAYS`
 * inside one superuser transaction, so nothing else ever sees them off.
 */
const ACCOUNT_CAPTURE_TRIGGERS = [
  "ekklesia_core_user_audit_capture",
  "ekklesia_core_user_event_capture",
  // Migration 0024's creation rule: these rows were created before it (ADR 0100 §8).
  "ekklesia_core_user_identifier_creation_rule",
];
async function loadLegacyAccounts(
  install: EventInstallation,
  ids: readonly string[],
): Promise<void> {
  const superuser = await superuserFor(install);
  try {
    await superuser.query("BEGIN");
    // Before migration 0024 there is no creation rule to lift.
    const present = (
      await superuser.query<{ name: string }>(
        `SELECT tgname AS name FROM pg_trigger
          WHERE tgrelid = 'public.ekklesia_core_user'::regclass AND tgname = ANY($1) ORDER BY tgname`,
        [ACCOUNT_CAPTURE_TRIGGERS],
      )
    ).rows.map((row) => row.name);
    for (const trigger of present) {
      await superuser.query(`ALTER TABLE ekklesia_core_user DISABLE TRIGGER ${trigger}`);
    }
    for (const [index, id] of ids.entries()) {
      await superuser.query(
        "INSERT INTO ekklesia_core_user (id, name, email) VALUES ($1, $2, $3)",
        [id, `Legacy ${index}`, `legacy-${index}@example.org`],
      );
    }
    for (const trigger of present) {
      await superuser.query(`ALTER TABLE ekklesia_core_user ENABLE ALWAYS TRIGGER ${trigger}`);
    }
    await superuser.query("COMMIT");
    const modes = await superuser.query<{ mode: string }>(
      `SELECT tgenabled AS mode FROM pg_trigger
        WHERE tgrelid = 'public.ekklesia_core_user'::regclass AND tgname = ANY($1) ORDER BY tgname`,
      [ACCOUNT_CAPTURE_TRIGGERS],
    );
    expect(modes.rows.map((row) => row.mode)).toEqual(present.map(() => "A"));
  } catch (error) {
    await superuser.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await superuser.end();
  }
}

/** Every row count the diagnosis must leave as it was: Accounts, credentials, sessions, statuses,
 * authorization records, events, and the audit. Each is a number; a missing table fails the test. */
const STATE_TABLES = [
  "ekklesia_core_user",
  "ekklesia_core_account",
  "ekklesia_core_session",
  "ekklesia_core_account_status",
  "ekklesia_core_grant",
  "ekklesia_core_role_assignment",
  "ekklesia_core_platform_owner",
  "ekklesia_core_event",
  "ekklesia_core_event_deferred_stream",
  "ekklesia_core_security_audit",
] as const;
async function stateCounts(client: Client): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of STATE_TABLES) {
    // A fixed list of Core's own tables, so each name is a literal identifier here.
    const [row] = await rows<{ n: string }>(client, `SELECT count(*)::text AS n FROM "${table}"`);
    counts[table] = Number(row?.n);
    expect(Number.isInteger(counts[table]), table).toBe(true);
  }
  return counts;
}

describe("every finding at once, counted exactly, read-only, and shown as counts only (ADR 0100 §7, step 273d)", () => {
  let install: EventInstallation;
  // Built from code points; the same Accounts throughout.
  const generated = "Xq7Rk2mTz9LwB4nVp8sYc3dHf6gJh1aE";
  const valid = {
    // Created through Core's capture: valid identifiers this cluster's check accepts.
    captured: [
      generated,
      "-legacy", // outside the creation rule, still plain
      "a.b@c", // outside the creation rule
      ".", // outside the creation rule
      "x",
      `${cp(0xa0)}x`, // with x, equal after trimming; older modules trim it
      "X", // with x, equal after lowercasing: one group of three
      `caf${cp(0xe9)}`,
      `cafe${cp(0x301)}`, // with café, equal after NFC
      `c${cp(0x1b)}d`,
      `c${cp(0x202e)}d`,
      `r${cp(0xfffd)}`,
      cp(0x1f464).repeat(128), // older modules refuse it
    ],
    // Loaded as a restore would: whitespace at an end that this cluster's check refuses (U+0020 on
    // every measured locale; U+2000 and U+2002 on the reference image's libc en_US.utf8).
    restored: [
      "w ",
      `${cp(0x2000)}y`,
      `${cp(0x2002)}y`, // with [U+2000]y, equal after trimming and after NFC: one group, counted once
    ],
  };
  const invalid = ["", "z".repeat(129)]; // genuinely invalid, from before migration 0013

  beforeAll(async () => {
    // Before migration 0024, so the capture finding is among them: this release's Doctor reads an
    // installation that hasn't applied it yet.
    install = await eventInstallation("identifier-findings", "cluster-default", {
      throughMigration: "0023_relationship_grants",
    });
    for (const id of valid.captured) await insertLegacyUser(install, id);
    await loadLegacyAccounts(install, [...valid.restored, ...invalid]);
    // Several pages: filler identifiers inside the creation rule, with no finding.
    const filler = Array.from({ length: 2100 }, (_, index) => `f${String(index).padStart(5, "0")}`);
    await install.owner.query(
      `INSERT INTO ekklesia_core_user (id, name, email)
       SELECT v, 'Name', v || '@example.org' FROM unnest($1::text[]) AS v`,
      [filler],
    );
  }, 120_000);
  afterAll(async () => install?.close());

  it("counts each finding, overlapping, from one snapshot, issuing only reads", async () => {
    const before = await stateCounts(install.owner);
    // Not a vacuous comparison: the Accounts this suite loaded are counted.
    expect(before.ekklesia_core_user).toBe(
      valid.captured.length + valid.restored.length + invalid.length + 2100,
    );
    expect(before.ekklesia_core_event).toBeGreaterThan(0);
    expect(before.ekklesia_core_security_audit).toBeGreaterThan(0);
    const issued: string[] = [];
    const recording = {
      connect: async () => {
        const client = await install.pool.connect();
        return {
          query: (text: string, values?: unknown[]) => {
            issued.push(text);
            return client.query(text, values);
          },
          release: () => client.release(),
        };
      },
    } as unknown as Pool;
    const diagnosis = await readAccountIdentifierDiagnosis(recording);
    expect(diagnosis).toEqual({
      accounts: valid.captured.length + valid.restored.length + invalid.length + 2100,
      capture: { functions: ["status", "account"], refused: 3, state: "counted" },
      // {x, [U+00A0]x, X}, {café composed, decomposed}, {[U+2000]y, [U+2002]y}
      confusable: { accounts: 7, counted: true, groups: 3 },
      encoding: "UTF8",
      // [U+00A0]x and [U+2000]y and [U+2002]y and "w " are trimmed; 128 astral refused
      olderModulesMishandle: 5,
      outsideContract: 2,
      // everything valid but the generated id, x, X, and the filler
      outsideCreationRule: valid.captured.length + valid.restored.length - 3,
      scan: "complete",
    });
    // One read-only transaction, rolled back, issuing SELECTs only.
    expect(issued[0]).toBe("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    expect(issued.at(-1)).toBe("ROLLBACK");
    for (const text of issued.slice(1, -1)) expect(text).toMatch(/^\s*SELECT\b/u);
    expect(issued.filter((text) => /LIMIT 1000/u.test(text))).toHaveLength(3);
    expect(await stateCounts(install.owner)).toEqual(before);
  });

  it("shows the most serious finding, every other one beside it, and nothing derived from an identifier", async () => {
    const checks = accountIdentifierChecks(await readAccountIdentifierDiagnosis(install.pool));
    const accounts = checks.find((check) => check.id === "accounts.identifiers");
    expect(accounts?.status).toBe("failure");
    expect(accounts?.summary).toBe("2 Accounts outside the Account identifier contract");
    expect(accounts?.details).toHaveLength(7);
    const rendered = formatDoctorReport({
      checks: checks as unknown as DoctorReport["checks"],
      result: "not-ready",
    }).join("\n");
    expect(rendered).toMatch(/✗ 2 Accounts outside the Account identifier contract/u);
    expect(rendered).toMatch(
      /3 Accounts have valid identifiers that this database's capture checks refuse/u,
    );
    expect(rendered).toMatch(/3 groups of distinct Accounts \(7 Accounts\)/u);
    // No identifier, name, email, or anything derived from one (trimmed, NFC, lowercased).
    const forbidden = [...valid.captured, ...valid.restored, invalid[1] as string]
      .filter((id) => id.length > 1)
      .flatMap((id) => [id, id.trim(), id.normalize("NFC"), id.toLowerCase()])
      // Short ones (`w `, `x`) are fragments of ordinary words in the fixed text; the hidden
      // characters, emails, and names they carry are checked below instead.
      .filter((value) => value.length >= 4);
    for (const value of forbidden) expect(rendered, JSON.stringify(value)).not.toContain(value);
    expect(rendered).not.toMatch(/@example\.org|Legacy \d|Name /u);
    for (const hidden of [cp(0xa0), cp(0x2000), cp(0x2002), cp(0x1b), cp(0x202e), cp(0xfffd)]) {
      expect(rendered).not.toContain(hidden);
    }
  });
});

describe("an installation with no finding passes, saying only how many Accounts it checked (step 273d)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("identifier-clean");
  }, 120_000);
  afterAll(async () => install?.close());

  it("passes with generated identifiers only", async () => {
    for (let index = 0; index < 5; index += 1) {
      await insertLegacyUser(install, `Gen${index}Q7Rk2mTz9LwB4nVp8sYc3dHf6gJ`);
    }
    const accounts = accountIdentifierChecks(
      await readAccountIdentifierDiagnosis(install.pool),
    ).find((check) => check.id === "accounts.identifiers");
    expect(accounts).toMatchObject({
      details: ["5 Accounts checked."],
      status: "pass",
      summary: "Account identifiers handled exactly",
    });
  });
});

/**
 * The one finding the database itself decides: what this cluster's capture checks refuse (ADR 0100
 * design §10). Each locale configuration the investigation measured (design §2), its whitespace
 * class asserted first, then the diagnosis's count compared with what the real triggers refuse.
 */
const LOCALES: readonly {
  readonly locale: DatabaseLocale;
  readonly label: string;
  /** Code points this configuration's `[[:space:]]` holds, of those probed (design §2's table). */
  readonly space: readonly number[];
}[] = [
  { label: "libc C", locale: "libc-c", space: [0x09, 0x0d, 0x20] },
  {
    label: "libc en_US.utf8",
    locale: "libc-en-us",
    space: [0x09, 0x0d, 0x20, 0x85, 0x2000, 0x2006, 0x2008, 0x200a, 0x2028, 0x2029, 0x205f, 0x3000],
  },
  {
    label: "builtin C.UTF-8",
    locale: "builtin-c-utf8",
    space: [
      0x09, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2006, 0x2007, 0x2008, 0x200a, 0x2028, 0x2029,
      0x202f, 0x205f, 0x3000,
    ],
  },
];
const PROBED = [
  0x09, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2006, 0x2007, 0x2008, 0x200a, 0x2028, 0x2029,
  0x202f, 0x205f, 0x3000, 0x200b, 0xfeff, 0x61,
];
const EVENT_LOG_REFUSAL = /an Account identifier is not a valid account reference/u;

describe.each(LOCALES)("the capture finding on $label (ADR 0100 §10, step 273d)", ({
  locale,
  label,
  space,
}) => {
  let install: EventInstallation;
  // One identifier per whitespace character probed at an end, and two that no locale counts.
  const candidates = [
    `a${cp(0x20)}`,
    `${cp(0xa0)}b`,
    `c${cp(0x3000)}`,
    `${cp(0x2007)}d`,
    `e${cp(0x85)}`,
    `${cp(0x202f)}h`,
    `${cp(0xfeff)}f`,
    "g",
  ];
  beforeAll(async () => {
    // Before migration 0024, which retires the finding: the released capture functions.
    install = await eventInstallation(`capture-${locale}`, locale, {
      throughMigration: "0023_relationship_grants",
    });
    await loadLegacyAccounts(install, candidates);
  }, 120_000);
  afterAll(async () => install?.close());

  it(`classifies whitespace as the investigation measured for ${label}`, async () => {
    const measured = await rows<{ code: number; space: boolean }>(
      install.runtime,
      `SELECT c AS code, chr(c) ~ '[[:space:]]' AS space FROM unnest($1::int[]) AS c ORDER BY c`,
      [PROBED],
    );
    expect(measured.filter((row) => row.space).map((row) => row.code)).toEqual(
      [...space].sort((a, b) => a - b),
    );
  });

  it("counts exactly the valid identifiers the real capture triggers refuse here", async () => {
    // What the triggers do: a name change (migration 0013's capture) and a deactivation (0019's),
    // each in a transaction rolled back, so nothing is kept.
    const refusedBy = async (client: Client, statement: string, id: string): Promise<boolean> => {
      await client.query("BEGIN");
      try {
        await client.query(statement, [id]);
        return false;
      } catch (error) {
        return EVENT_LOG_REFUSAL.test(String((error as Error).message));
      } finally {
        await client.query("ROLLBACK");
      }
    };
    const byUpdate: string[] = [];
    const byStatus: string[] = [];
    for (const id of candidates) {
      if (
        await refusedBy(
          install.runtime,
          "UPDATE ekklesia_core_user SET name = name || '!' WHERE id = $1",
          id,
        )
      ) {
        byUpdate.push(id);
      }
      if (
        await refusedBy(
          install.owner,
          "INSERT INTO ekklesia_core_account_status (user_id) VALUES ($1)",
          id,
        )
      ) {
        byStatus.push(id);
      }
    }
    // Both functions apply the same condition.
    expect(byStatus).toEqual(byUpdate);
    // And it is this database's whitespace, at either end.
    const ends = (id: string) => [id.codePointAt(0) ?? 0, [...id].at(-1)?.codePointAt(0) ?? 0];
    expect(byUpdate).toEqual(
      candidates.filter((id) => ends(id).some((code) => space.includes(code))),
    );
    const diagnosis = await readAccountIdentifierDiagnosis(install.pool);
    expect(diagnosis).toMatchObject({
      capture: { functions: ["status", "account"], refused: byUpdate.length, state: "counted" },
      outsideContract: 0,
    });
    // JavaScript's trim() counts differently, whatever the locale: U+FEFF and U+202F are whitespace
    // to it, and U+0085 isn't. So this finding is the database's own answer, never trim()'s.
    expect(candidates.filter((id) => id.trim() !== id)).toEqual([
      `a${cp(0x20)}`,
      `${cp(0xa0)}b`,
      `c${cp(0x3000)}`,
      `${cp(0x2007)}d`,
      `${cp(0x202f)}h`,
      `${cp(0xfeff)}f`,
    ]);
  });

  it("stops counting once a capture function isn't the released one: never a stale or zero count", async () => {
    const superuser = await superuserFor(install);
    try {
      // Any change to the definition changes its digest, as 273e's replacement will.
      await superuser.query(
        "ALTER FUNCTION public.ekklesia_core_event_capture_user() SET work_mem = '64kB'",
      );
    } finally {
      await superuser.end();
    }
    const diagnosis = await readAccountIdentifierDiagnosis(install.pool);
    expect(diagnosis).toMatchObject({ capture: { state: "not-established" } });
    const accounts = accountIdentifierChecks(diagnosis).find(
      (check) => check.id === "accounts.identifiers",
    );
    expect(accounts?.status).toBe("warning");
    expect(accounts?.details.join(" ")).toMatch(/couldn't be established/u);
  });
});
