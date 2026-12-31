import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ACCOUNT_LOOKUP_MAX_IDENTIFIERS, authorizationScopeSchema } from "@ekklesia/contracts";
import { describe, expect, it } from "vitest";
import {
  EXPECTED_MODULE_FUNCTIONS,
  SECURITY_AUDIT_FUNCTION_DIGEST_SQL,
  SECURITY_AUDIT_INTEGRITY_EXPECTATIONS,
  SECURITY_AUDIT_TEXT_MAX_LENGTH,
} from "../src/audit/index.js";
import { RELATIONSHIP_GRANT_SOURCE_REF_MAX_LENGTH } from "../src/authorization/index.js";
import { PERMISSION_RECORD_LOCK_TIMEOUT_MS } from "../src/authorization/suspension.js";
import { CORE_FUNCTION_MANIFEST } from "../src/database/index.js";

/**
 * Migration 0030's functions, as text (ADR 0153 §4): what each may be, who may call it, and the bounds it
 * shares with Core's code. What they do is `module-transaction-functions.integration.ts`'s.
 */

const migration = () =>
  readFile(
    path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../drizzle/0030_module_transaction_functions.sql",
    ),
    "utf8",
  );

async function createdFunctions() {
  return [
    ...(await migration()).matchAll(
      /CREATE FUNCTION "([a-z_]+)"\(([^)]*)\)([^$]*?)\$\$([\s\S]*?)\$\$;/gu,
    ),
  ].map((match) => ({
    body: match[4] as string,
    header: match[3] as string,
    name: match[1] as string,
    parameters: match[2] as string,
  }));
}

const entryOf = (name: string) =>
  Object.entries(CORE_FUNCTION_MANIFEST).find(([key]) => key.startsWith(`${name}(`))?.[1];

/** The forms that take the module's id: only the role that owns them may, where one role does everything. */
const NAMED = [
  "ekklesia_core_module_account_status_as",
  "ekklesia_core_module_grant_create_as",
  "ekklesia_core_module_grant_revoke_as",
];
/** The forms for a module's own login. */
const OWN = [
  "ekklesia_core_module_account_status",
  "ekklesia_core_module_event_acknowledge",
  "ekklesia_core_module_event_reconcile_fence",
  "ekklesia_core_module_event_replay_acknowledge",
  "ekklesia_core_module_grant_create",
  "ekklesia_core_module_grant_revoke",
];

describe("migration 0030's functions (ADR 0153 §4)", () => {
  it("creates exactly the functions the protection check expects, takes them from PUBLIC, and records each digest", async () => {
    const sql = await migration();
    const names = (await createdFunctions()).map((fn) => fn.name).sort();
    expect(names).toEqual(
      EXPECTED_MODULE_FUNCTIONS.map((expected) => expected.signature.split("(")[0]).sort(),
    );
    expect(sql).toContain(SECURITY_AUDIT_FUNCTION_DIGEST_SQL);
    for (const expected of EXPECTED_MODULE_FUNCTIONS) {
      expect(expected.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(sql).toContain(`('${expected.signature}')`);
      expect(sql).toContain(`REVOKE EXECUTE ON FUNCTION ${expected.signature} FROM PUBLIC;`);
      expect(SECURITY_AUDIT_INTEGRITY_EXPECTATIONS.functions).toContain(expected);
    }
  });

  it("lets modules' logins call the forms that take the module from the session, and nobody but the owner the rest", async () => {
    for (const fn of await createdFunctions()) {
      const entry = entryOf(fn.name);
      expect(fn.header, fn.name).toContain("SET search_path = pg_catalog, public, pg_temp");
      const definer = [...NAMED, ...OWN].includes(fn.name);
      expect(fn.header.includes("SECURITY DEFINER"), fn.name).toBe(definer);
      expect(entry?.securityDefiner, fn.name).toBe(definer);
      expect(entry?.moduleExecute, fn.name).toBe(OWN.includes(fn.name));
      expect(entry?.runtimeExecute, fn.name).toBe(false);
      expect(entry?.sealerExecute, fn.name).toBe(false);
    }
  });

  it("takes the module from the session, never from an argument, in every form for a login", async () => {
    const functions = (await createdFunctions()).filter((fn) => OWN.includes(fn.name));
    expect(functions).toHaveLength(OWN.length);
    for (const fn of functions) {
      expect(fn.parameters, fn.name).not.toContain("module");
      expect(fn.body, fn.name).toMatch(
        /ekklesia_core_module_(?:of_session"\(\)|own_consumer"\(p_consumer\))/u,
      );
    }
    const own = (await createdFunctions()).find(
      (fn) => fn.name === "ekklesia_core_module_own_consumer",
    );
    expect(own?.body).toContain('"public"."ekklesia_core_module_of_session"()');
  });

  it("states the bounds Core's code states", async () => {
    const byName = new Map((await createdFunctions()).map((fn) => [fn.name, fn]));
    const check = byName.get("ekklesia_core_module_grant_check")?.body;
    const measured = (name: string) => `"public"."ekklesia_core_module_text_length"(${name})`;
    expect(check).toContain(
      `${measured("p_source_ref")} NOT BETWEEN 1 AND ${RELATIONSHIP_GRANT_SOURCE_REF_MAX_LENGTH}`,
    );
    const longestScope = authorizationScopeSchema.maxLength;
    expect(longestScope).toBe(256);
    expect(check).toContain(`${measured("p_scope")} NOT BETWEEN 1 AND ${longestScope}`);
    expect(byName.get("ekklesia_core_module_grant_create_as")?.body).toContain(
      `${measured("p_scope")} > ${SECURITY_AUDIT_TEXT_MAX_LENGTH}`,
    );
    expect(byName.get("ekklesia_core_module_grant_record")?.body).toContain(
      `${measured("p_scope")} <= ${SECURITY_AUDIT_TEXT_MAX_LENGTH}`,
    );
    expect(check).toContain(`p_wait_ms NOT BETWEEN 1 AND ${PERMISSION_RECORD_LOCK_TIMEOUT_MS}`);
    for (const name of NAMED.filter((named) => named.includes("relationship"))) {
      expect(byName.get(name)?.header).toContain(
        `SET lock_timeout = '${PERMISSION_RECORD_LOCK_TIMEOUT_MS / 1000}s'`,
      );
    }
    expect(byName.get("ekklesia_core_module_account_status_as")?.body).toContain(
      `cardinality(p_accounts) > ${ACCOUNT_LOOKUP_MAX_IDENTIFIERS}`,
    );
  });
});
