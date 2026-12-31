import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SECURITY_AUDIT_FUNCTION_DIGEST_SQL } from "../src/audit/index.js";
import { CORE_FUNCTION_MANIFEST, CORE_TRIGGER_MANIFEST } from "../src/database/privileges.js";
import {
  ACCOUNT_ID_CREATION_PATTERN,
  meetsAccountIdCreationRule,
} from "../src/identity/account-identifier.js";

/**
 * Migration 0024 (ADR 0100 §8; #273, step 273e) read as text, beside the migrations whose functions it
 * replaces. Its behaviour against PostgreSQL, on each locale, through upgrades and real backups and
 * restores, is `account-identifier-alignment.integration.ts`.
 */

const drizzle = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "drizzle");
const read = (file: string) => readFile(path.join(drizzle, file), "utf8");
const MIGRATION = "0024_account_identifier_alignment.sql";

/** The identifier condition each released capture function has, and the contract's that replaces it. */
const RELEASED_CONDITION =
  "  IF account_id IS NULL OR length(account_id) NOT BETWEEN 1 AND 128\n" +
  "     OR account_id ~ '^[[:space:]]' OR account_id ~ '[[:space:]]$' THEN\n";
const CONTRACT_CONDITION =
  "  IF account_id IS NULL OR length(account_id) NOT BETWEEN 1 AND 128 THEN\n";

/** One function's whole `CREATE [OR REPLACE] FUNCTION … $$;` statement. */
function functionStatement(sql: string, name: string, replace: boolean): string {
  const head = `${replace ? "CREATE OR REPLACE FUNCTION" : "CREATE FUNCTION"} "${name}"() RETURNS trigger\n`;
  const start = sql.indexOf(head);
  expect(start, name).toBeGreaterThanOrEqual(0);
  expect(sql.indexOf(head, start + 1), name).toBe(-1);
  return sql.slice(start, sql.indexOf("\n$$;\n", start) + "\n$$;\n".length);
}

const occurrences = (text: string, part: string) => text.split(part).length - 1;

describe("migration 0024 replaces both capture functions with only their identifier condition changed", () => {
  for (const [released, name] of [
    ["0013_event_log.sql", "ekklesia_core_event_capture_user"],
    ["0019_account_status.sql", "ekklesia_core_event_capture_account_status"],
  ] as const) {
    it(`${name}: the released text byte for byte, header and comments included, but the condition`, async () => {
      const before = functionStatement(await read(released), name, false);
      const after = functionStatement(await read(MIGRATION), name, true);
      expect(occurrences(before, RELEASED_CONDITION)).toBe(1);
      expect(occurrences(after, CONTRACT_CONDITION)).toBe(1);
      expect(after).not.toContain("[[:space:]]");
      expect(after).toBe(
        before
          .replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION")
          .replace(RELEASED_CONDITION, CONTRACT_CONDITION),
      );
      // The definer state and the fixed search path are restated, so CREATE OR REPLACE keeps them.
      expect(after.split("AS $$")[0]).toContain(
        "LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp",
      );
    });
  }

  it("records both replaced functions' new digests with the checker's expression, the digest table's refusal lifted only around them", async () => {
    const sql = await read(MIGRATION);
    const start = sql.indexOf(
      'ALTER TABLE "ekklesia_core_security_audit_function" DISABLE TRIGGER "ekklesia_core_security_audit_function_refuse_change";',
    );
    const end = sql.indexOf(
      'ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";',
    );
    expect(start).toBeGreaterThan(sql.lastIndexOf("$$;"));
    expect(end).toBeGreaterThan(start);
    expect(sql.slice(end)).toMatch(/refuse_change";\n$/u);
    expect(occurrences(sql, "DISABLE TRIGGER")).toBe(1);
    const lifted = sql.slice(start, end);
    expect(occurrences(lifted, SECURITY_AUDIT_FUNCTION_DIGEST_SQL)).toBe(3);
    for (const signature of [
      "ekklesia_core_event_capture_user()",
      "ekklesia_core_event_capture_account_status()",
    ]) {
      expect(lifted).toContain(
        ` WHERE r.name = '${signature}'\n   AND p.oid = to_regprocedure('${signature}');`,
      );
    }
    expect(lifted).toContain("(VALUES ('ekklesia_core_account_identifier_creation_rule()'))");
    // Nothing else is written there: one insert, two updates, and no other statement.
    const statements = lifted
      .split("--> statement-breakpoint")
      .map((part) => part.replace(/^--.*$/gmu, "").trim())
      .filter((part) => part !== "");
    expect(statements.map((part) => part.split(/\s/u)[0])).toEqual([
      "ALTER",
      "INSERT",
      "UPDATE",
      "UPDATE",
    ]);
  });
});

describe("migration 0024 refuses a database that isn't UTF-8 before it changes anything", () => {
  it("checks the encoding in its first statement, and refuses without converting anything", async () => {
    const sql = await read(MIGRATION);
    const statements = sql.split("--> statement-breakpoint").map((part) => part.trim());
    const first = (statements[0] ?? "").replace(/^--.*$/gmu, "").trim();
    expect(first).toMatch(
      /^DO \$\$\nBEGIN\n {2}IF pg_catalog\.getdatabaseencoding\(\) <> 'UTF8' THEN/u,
    );
    expect(first).toMatch(/RAISE EXCEPTION 'ekklesia accounts: this database''s encoding is %/u);
    expect(sql).not.toMatch(/\bconvert\b(?!_to)|SET client_encoding|ALTER DATABASE/iu);
  });
});

describe("migration 0024's creation rule (ADR 0100 §3)", () => {
  const creation = async () =>
    functionStatement(
      await read(MIGRATION),
      "ekklesia_core_account_identifier_creation_rule",
      false,
    );

  it("is a plain BEFORE INSERT row trigger on the Account table, ENABLE ALWAYS, listed with Core's triggers and functions, with no EXECUTE for any role", async () => {
    const sql = await read(MIGRATION);
    expect(sql).toContain(
      'CREATE TRIGGER "ekklesia_core_user_identifier_creation_rule" BEFORE INSERT ON "ekklesia_core_user" FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_account_identifier_creation_rule"();',
    );
    expect(sql).toContain(
      'ALTER TABLE "ekklesia_core_user" ENABLE ALWAYS TRIGGER "ekklesia_core_user_identifier_creation_rule";',
    );
    expect(sql).toContain(
      "REVOKE EXECUTE ON FUNCTION ekklesia_core_account_identifier_creation_rule() FROM PUBLIC;",
    );
    expect(occurrences(sql, "CREATE TRIGGER")).toBe(1);
    expect(sql).not.toMatch(/\bGRANT\b/u);
    expect(CORE_TRIGGER_MANIFEST).toContain(
      "ekklesia_core_user.ekklesia_core_user_identifier_creation_rule",
    );
    expect(CORE_FUNCTION_MANIFEST["ekklesia_core_account_identifier_creation_rule()"]).toEqual({
      moduleExecute: false,
      runtimeExecute: false,
      sealerExecute: false,
      securityDefiner: false,
    });
    const header = (await creation()).split("AS $$")[0] as string;
    expect(header).toBe(
      'CREATE FUNCTION "ekklesia_core_account_identifier_creation_rule"() RETURNS trigger\nLANGUAGE plpgsql SET search_path = pg_catalog, pg_temp ',
    );
  });

  it("writes out every permitted character, with no class and no range, compared in the C collation", async () => {
    const body = await creation();
    const match = /NEW\.id COLLATE "C" ~ '(\^\[([^\]]+)\]\[([^\]]+)\]\{0,127\}\$)'/u.exec(body);
    expect(match).not.toBeNull();
    const [, , first, rest] = match as unknown as [string, string, string, string];
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    expect(first).toBe(letters);
    expect(rest).toBe(`${letters}_-`);
    // `-` only last in the second list, so never a range; no POSIX class and no escape anywhere.
    expect(first).not.toContain("-");
    expect(rest.indexOf("-")).toBe(rest.length - 1);
    expect(body).not.toMatch(/\[\[:|\\[a-z]/u);
    expect(occurrences(body, "COLLATE")).toBe(1);
  });

  it("lists exactly the characters the application's creation rule permits", async () => {
    const body = await creation();
    const [, first, rest] = /~ '\^\[([^\]]+)\]\[([^\]]+)\]/u.exec(body) as unknown as [
      string,
      string,
      string,
    ];
    // Every code point of the Basic Multilingual Plane's first block and well beyond, one at a time.
    for (let code = 0; code <= 0x3000; code += 1) {
      const character = String.fromCodePoint(code);
      expect(first.includes(character), `first ${code.toString(16)}`).toBe(
        meetsAccountIdCreationRule(character),
      );
      expect(rest.includes(character), `rest ${code.toString(16)}`).toBe(
        meetsAccountIdCreationRule(`a${character}`),
      );
    }
    expect(ACCOUNT_ID_CREATION_PATTERN.source).toBe("^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$");
  });

  it("fires on insert only, so an existing Account's update and deletion are never checked against it", async () => {
    const sql = await read(MIGRATION);
    const triggers = [...sql.matchAll(/CREATE TRIGGER "([a-z_]+)" ([A-Z ]+?) ON /gu)];
    expect(triggers.map((match) => [match[1], match[2]])).toEqual([
      ["ekklesia_core_user_identifier_creation_rule", "BEFORE INSERT"],
    ]);
    const body = (await creation()).split("AS $$")[1] as string;
    expect(body).not.toMatch(/TG_OP|OLD\.|UPDATE|DELETE/u);
  });

  it("changes no row but the digest table's: outside function bodies, no other insert, update, or delete", async () => {
    const outside = (await read(MIGRATION)).replace(/AS \$\$[\s\S]*?\n\$\$;\n/gu, "AS $$ … $$;\n");
    const writes = [
      ...outside.matchAll(/^(INSERT INTO|UPDATE|DELETE FROM|TRUNCATE) "?([a-z_]+)"?/gmu),
    ];
    expect(writes.map((match) => match[2])).toEqual([
      "ekklesia_core_security_audit_function",
      "ekklesia_core_security_audit_function",
      "ekklesia_core_security_audit_function",
    ]);
  });
});
