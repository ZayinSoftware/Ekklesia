import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createAuthenticatedPrincipal } from "@ekklesia/contracts";
import { getTableName, is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { ekklesiaCoreUserPreference } from "../src/account/schema.js";
import { ekklesiaCoreUser } from "../src/identity/schema.js";

/**
 * The Account/Person boundary (ADR 0074), held structurally.
 *
 * Core owns the Account — a login identity. The People module owns the Person — the church's record of
 * a human — and the link between the two. The Account may still grow with Core-owned account data
 * (account status, security state); these checks do not freeze it. A failure in this file means a
 * change is about to put person data into Core, drop the Account's login identity, or put identity
 * data on the principal every module receives. Each of those needs an ADR that amends ADR 0074, not an
 * edit to this test.
 */
const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * Words that name real-world person data, which belongs to the People module (ADR 0074, roadmap
 * Stage 4). Matched against whole `_`-separated segments of a SQL or Drizzle identifier, so `address`
 * catches `postal_address` and `address_line` without matching a longer word that merely contains it.
 * `ip_address` contains the segment too, and is allowed explicitly below.
 */
const PERSON_DATA_SEGMENTS: ReadonlySet<string> = new Set([
  "person",
  "persons",
  "people",
  "household",
  "households",
  "phone",
  "phones",
  "mobile",
  "address",
  "addresses",
  "postal",
  "street",
  "birth",
  "birthday",
  "birthdate",
  "dob",
  "gender",
  "guardian",
  "guardians",
  "spouse",
  "marital",
  "relationship",
  "relationships",
  "emergency",
  "contact",
  "contacts",
  "emails",
]);

/**
 * Identifiers that contain a person-data word but are not person data. Adding to this list is a
 * boundary decision and should say why, as each entry does:
 * - `ip_address` is Better Auth's session network metadata (`ekklesia_core_session.ip_address`):
 *   about a connection, not a human.
 * - `relationship_grantable` is a permission's authorization metadata (ADR 0076 §4, ADR 0096 §7):
 *   whether its module may create *relationship grants* of it. It names a kind of grant, not a
 *   relationship between people, and holds a boolean, never anything about anyone.
 */
const ALLOWED_IDENTIFIER_FRAGMENTS: readonly string[] = ["ip_address", "relationship_grantable"];

/**
 * Field names that would put identity or personal data on the principal every module route handler
 * and module UI receives with no permission check. Display names reach modules only through a
 * permission-gated contract (Stage 2); the sign-in email and everything else need explicit
 * authorization. Person data never comes from Core at all.
 */
const PRINCIPAL_FORBIDDEN_WORDS: ReadonlySet<string> = new Set([
  ...PERSON_DATA_SEGMENTS,
  "email",
  "name",
  "username",
  "image",
  "avatar",
  "photo",
]);

/** `displayName` → `["display", "name"]`; `user_id` → `["user", "id"]`. */
function fieldWords(field: string): string[] {
  return field
    .replaceAll(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .toLowerCase()
    .split("_");
}

function forbiddenPrincipalWords(field: string): string[] {
  return fieldWords(field).filter((word) => PRINCIPAL_FORBIDDEN_WORDS.has(word));
}

function personDataSegments(identifier: string): string[] {
  let remaining = identifier.toLowerCase();
  for (const allowed of ALLOWED_IDENTIFIER_FRAGMENTS) {
    remaining = remaining.replaceAll(allowed, "");
  }
  return remaining.split("_").filter((segment) => PERSON_DATA_SEGMENTS.has(segment));
}

async function listFiles(directory: string, accept: (name: string) => boolean): Promise<string[]> {
  const results: string[] = [];
  const walk = async (current: string): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "dist") {
          continue;
        }
        await walk(full);
      } else if (accept(entry.name)) {
        results.push(full);
      }
    }
  };
  await walk(path.join(repositoryRoot, directory));
  return results.sort();
}

/** Strips block comments and whole-line `//` comments: prose explaining the rule quotes the words. */
function withoutComments(text: string): string {
  return text
    .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");
}

/** Every Drizzle table Core declares, found by importing each Core source file that calls `pgTable`. */
async function coreDrizzleTables(): Promise<PgTable[]> {
  const tables = new Map<string, PgTable>();
  const sources = await listFiles(
    path.join("core", "src"),
    (name) => name.endsWith(".ts") && !name.endsWith(".d.ts"),
  );
  for (const source of sources) {
    if (!(await readFile(source, "utf8")).includes("pgTable(")) {
      continue;
    }
    const exported: Record<string, unknown> = await import(pathToFileURL(source).href);
    for (const value of Object.values(exported)) {
      if (is(value, PgTable)) {
        tables.set(getTableName(value), value);
      }
    }
  }
  return [...tables.values()];
}

describe("the Account stays a login identity (ADR 0074)", () => {
  it("keeps the Account's login-identity columns, without freezing the Account", () => {
    // This is a floor, not a ceiling. Core-owned account data (account status first) may be added by
    // later decisions; what may never be added is person data, which the scans below reject in this
    // table and every other Core table.
    expect(getTableConfig(ekklesiaCoreUser).columns.map((column) => column.name)).toEqual(
      expect.arrayContaining(["id", "name", "email", "email_verified"]),
    );
  });

  it("finds the account tables the person-data scans below are meant to cover", async () => {
    const names = (await coreDrizzleTables()).map((table) => getTableName(table));
    expect(names).toEqual(
      expect.arrayContaining([
        getTableName(ekklesiaCoreUser),
        getTableName(ekklesiaCoreUserPreference),
      ]),
    );
  });
});

describe("Core stores no person data and no Account↔Person link (ADR 0074)", () => {
  it("names no person data in any identifier of any Core migration", async () => {
    const migrations = await listFiles(path.join("core", "drizzle"), (name) =>
      name.endsWith(".sql"),
    );
    // Fail closed: a moved or renamed migration directory must not turn this into a silent pass.
    expect(migrations.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const migration of migrations) {
      const sql = await readFile(migration, "utf8");
      // Drizzle quotes every identifier it emits: tables, columns, constraints, and indexes alike.
      for (const match of sql.matchAll(/"([A-Za-z0-9_]+)"/gu)) {
        const identifier = match[1] ?? "";
        if (personDataSegments(identifier).length > 0) {
          violations.push(`${path.basename(migration)}: ${identifier}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("names no person data in any Drizzle table or column Core declares", async () => {
    const tables = await coreDrizzleTables();
    // Fail closed, and prove discovery actually reached the identity schema.
    expect(tables.map((table) => getTableName(table))).toContain("ekklesia_core_user");

    const violations: string[] = [];
    for (const table of tables) {
      const config = getTableConfig(table);
      for (const identifier of [config.name, ...config.columns.map((column) => column.name)]) {
        if (personDataSegments(identifier).length > 0) {
          violations.push(`${config.name}: ${identifier}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("recognizes person data when it appears, so the checks above cannot pass vacuously", () => {
    for (const identifier of [
      "person_id",
      "ekklesia_core_person",
      "household_id",
      "phone_number",
      "postal_address",
      "secondary_emails",
      "emergency_contact",
      "date_of_birth",
    ]) {
      expect(personDataSegments(identifier), identifier).not.toEqual([]);
    }
    for (const identifier of ["ip_address", "email", "email_verified", "name", "user_id"]) {
      expect(personDataSegments(identifier), identifier).toEqual([]);
    }
    for (const field of ["displayName", "email", "phoneNumber", "personId", "avatarUrl"]) {
      expect(forbiddenPrincipalWords(field), field).not.toEqual([]);
    }
    for (const field of ["kind", "userId", "deviceId", "authenticatedAt"]) {
      expect(forbiddenPrincipalWords(field), field).toEqual([]);
    }
  });
});

describe("module-facing contracts carry an Account identifier and nothing more (ADR 0074)", () => {
  const MODULE_FACING_PACKAGES = [
    path.join("packages", "contracts", "src"),
    path.join("packages", "module-sdk", "src"),
    path.join("packages", "module-ui-sdk", "src"),
    path.join("packages", "module-database", "src"),
  ];

  it("exports no Person, People, or Household type or value", async () => {
    const violations: string[] = [];
    for (const directory of MODULE_FACING_PACKAGES) {
      const files = await listFiles(directory, (name) => /\.tsx?$/u.test(name));
      expect(files.length, directory).toBeGreaterThan(0);
      for (const file of files) {
        const code = withoutComments(await readFile(file, "utf8"));
        for (const match of code.matchAll(
          /export\s+(?:declare\s+)?(?:type|interface|const|let|function|class|enum)\s+(\w+)/gu,
        )) {
          const name = match[1] ?? "";
          if (/person|people|household/iu.test(name)) {
            violations.push(`${path.relative(repositoryRoot, file)}: ${name}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  // The principal reaches every module handler and module UI with no permission check, so it carries
  // an Account identifier and no identity or personal data. It is not frozen: a later decision may
  // add, say, authentication facts. Account facts a module may read (a permission-gated display name)
  // arrive through their own contract, never on the principal.
  it("gives the authenticated principal an Account identifier and no identity data", () => {
    const fields = Object.keys(createAuthenticatedPrincipal("account-boundary-test"));
    expect(fields).toEqual(expect.arrayContaining(["kind", "userId"]));
    expect(fields.flatMap((field) => forbiddenPrincipalWords(field))).toEqual([]);
  });

  it("gives module UI's authenticated principal an Account identifier and no identity data", async () => {
    const source = await readFile(
      path.join(repositoryRoot, "packages", "module-ui-sdk", "src", "host-context.ts"),
      "utf8",
    );
    const body = /export interface ModuleUiAuthenticatedPrincipal \{([\s\S]*?)\n\}/u.exec(
      withoutComments(source),
    )?.[1];
    expect(body, "ModuleUiAuthenticatedPrincipal was not found").toBeDefined();
    const fields = [...(body ?? "").matchAll(/readonly\s+(\w+)\??:/gu)].map(
      (match) => match[1] ?? "",
    );
    expect(fields).toEqual(expect.arrayContaining(["kind", "userId"]));
    expect(fields.flatMap((field) => forbiddenPrincipalWords(field))).toEqual([]);
  });
});
