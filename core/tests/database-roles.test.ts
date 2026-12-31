import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  assertDatabaseName,
  assertProvisionablePassword,
  CORE_FUNCTION_MANIFEST,
  CORE_TABLE_MANIFEST,
  CORE_TRIGGER_MANIFEST,
  createDatabaseProvisioningSql,
  createPrivilegeReconciliationSql,
  DatabaseRoleError,
  databaseRoleMarker,
  databaseRoleName,
  databaseRoleNames,
  dollarQuoteTag,
  isCoreObjectName,
  normalizeModulePrefixes,
  POSTGRES_IDENTIFIER_MAX_BYTES,
  scramSha256Verifier,
  sqlIdentifier,
  sqlLiteral,
} from "../src/database/index.js";

const bytes = (value: string) => new TextEncoder().encode(value).length;

describe("database role names (ADR 0084, D2)", () => {
  it("names each role <database>_<purpose>", () => {
    expect(databaseRoleNames("ekklesia")).toEqual({
      database: "ekklesia",
      owner: "ekklesia_owner",
      runtime: "ekklesia_runtime",
      sealer: "ekklesia_sealer",
      backup: "ekklesia_backup",
    });
  });

  it("keeps the plain form exactly up to PostgreSQL's 63-byte limit", () => {
    const database = "d".repeat(POSTGRES_IDENTIFIER_MAX_BYTES - "_runtime".length);
    expect(databaseRoleName(database, "runtime")).toBe(`${database}_runtime`);
    expect(bytes(databaseRoleName(database, "runtime"))).toBe(POSTGRES_IDENTIFIER_MAX_BYTES);
  });

  it("shortens a long name itself, with a hash of the whole name, never leaving it to PostgreSQL", () => {
    const database = "d".repeat(60);
    const hash = createHash("sha256").update(database).digest("hex").slice(0, 8);
    const runtime = databaseRoleName(database, "runtime");
    expect(runtime).toBe(`${"d".repeat(46)}_${hash}_runtime`);
    expect(bytes(runtime)).toBe(POSTGRES_IDENTIFIER_MAX_BYTES);
    expect(bytes(databaseRoleName(database, "owner"))).toBeLessThanOrEqual(63);
  });

  it("gives two long names that shorten to the same text different roles", () => {
    const first = `${"shared_prefix_".repeat(4)}first`;
    const second = `${"shared_prefix_".repeat(4)}secnd`;
    expect(databaseRoleName(first, "runtime")).not.toBe(databaseRoleName(second, "runtime"));
    expect(databaseRoleName(first, "runtime").slice(0, 40)).toBe(
      databaseRoleName(second, "runtime").slice(0, 40),
    );
  });

  it("never splits a multi-byte character when it shortens", () => {
    const database = "ü".repeat(31); // 62 bytes
    const runtime = databaseRoleName(database, "runtime");
    expect(bytes(runtime)).toBeLessThanOrEqual(63);
    expect(runtime.isWellFormed()).toBe(true);
    expect(runtime.startsWith("ü")).toBe(true);
    expect(runtime).not.toContain("�");
  });

  it("refuses a database name it cannot name roles after, without echoing it", () => {
    for (const invalid of ["", "a\u0000b", "tab\there", "x".repeat(64), "é".repeat(32), 7]) {
      let caught: unknown;
      try {
        assertDatabaseName(invalid);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(DatabaseRoleError);
      expect((caught as DatabaseRoleError).code).toBe("DATABASE_ROLE_DATABASE_NAME_INVALID");
      expect((caught as Error).message).not.toContain(String(invalid).slice(0, 5) || "∅");
    }
  });

  it("marks a role with its purpose and the full database name", () => {
    expect(databaseRoleMarker("ekklesia", "owner")).toBe(
      "ekklesia database role v1; purpose=owner; database=ekklesia",
    );
  });
});

describe("SQL text Core writes", () => {
  it("quotes identifiers and literals so no value can end them early", () => {
    expect(sqlIdentifier('a"b')).toBe('"a""b"');
    expect(sqlLiteral("it's")).toBe("E'it''s'");
    expect(sqlLiteral("back\\slash")).toBe("E'back\\\\slash'");
    expect(() => sqlIdentifier("nul\u0000")).toThrow(DatabaseRoleError);
    expect(() => sqlLiteral("nul\u0000")).toThrow(DatabaseRoleError);
  });

  it("chooses a dollar-quote tag absent from the body", () => {
    const body = "$ekklesia_x_0000000000000000$ and more";
    const tag = dollarQuoteTag(body, "ekklesia_x");
    expect(tag).toMatch(/^\$ekklesia_x_[0-9a-f]{16}\$$/u);
    expect(body.includes(tag)).toBe(false);
  });
});

describe("SCRAM-SHA-256 verifiers", () => {
  it("matches an independent computation for a fixed salt", () => {
    // Computed separately with Python's hashlib and hmac (RFC 5802 / RFC 7677).
    expect(
      scramSha256Verifier("correct-horse-battery-staple", Buffer.from([...Array(16).keys()])),
    ).toBe(
      "SCRAM-SHA-256$4096:AAECAwQFBgcICQoLDA0ODw==$kWNFaTEPbUt9WrpDQi/SVLi++w5hBzrJjZHv9AoFZlM=:thnlKrViH0JqoSdbWrksVs+mYMBgtGd1lhG9C8ym4xQ=",
    );
  });

  it("salts every verifier differently", () => {
    expect(scramSha256Verifier("correct-horse-battery-staple")).not.toBe(
      scramSha256Verifier("correct-horse-battery-staple"),
    );
  });

  it("refuses a password that is short, non-ASCII, or not printable, without echoing it", () => {
    for (const password of ["short", "ü".repeat(20), `${"a".repeat(20)}\n`, "x".repeat(1025)]) {
      expect(() => assertProvisionablePassword(password)).toThrow(
        "A database role password must be 16 to 1024 printable ASCII characters.",
      );
    }
  });
});

describe("the provisioning SQL", () => {
  const input = {
    databaseName: "ekklesia",
    moduleDatabaseSecret: "0123456789abcdef".repeat(4),
    modulePrefixes: ["signage_"],
    ownerPassword: "owner-password-0123456789",
    runtimePassword: "runtime-password-0123456789",
    sealerPassword: "sealer-password-0123456789",
  };

  it("carries verifiers, never a password, for the owner, runtime, and sealer roles (P4)", () => {
    const sql = createDatabaseProvisioningSql(input);
    expect(sql).not.toContain(input.ownerPassword);
    expect(sql).not.toContain(input.runtimePassword);
    expect(sql).not.toContain(input.sealerPassword);
    // Three roles and one installed module's login.
    expect(sql.match(/SCRAM-SHA-256\$4096:/gu)).toHaveLength(4);
    expect(sql).toContain("E'ekklesia_sealer'");
    expect(sql).toContain("purpose=sealer; database=ekklesia");
    expect(sql).toContain("GRANT CONNECT ON DATABASE %I TO %I, %I, %I");
  });

  it("provisions the backup role only with its credential, read-only through pg_read_all_data (ADR 0102 §6)", () => {
    const without = createDatabaseProvisioningSql(input);
    expect(without).toContain("backup_verifier constant text := NULL;");
    const withBackup = createDatabaseProvisioningSql({
      ...input,
      backupPassword: "backup-password-0123456789",
    });
    expect(withBackup).not.toContain("backup-password-0123456789");
    expect(withBackup.match(/SCRAM-SHA-256\$4096:/gu)).toHaveLength(5);
    expect(withBackup).toContain("E'ekklesia_backup'");
    expect(withBackup).toContain("purpose=backup; database=ekklesia");
    // Its one membership: inherited, never settable; and PostgreSQL 16 for those options.
    expect(withBackup).toContain("GRANT pg_read_all_data TO %I WITH INHERIT TRUE, SET FALSE");
    expect(withBackup).toContain("the backup role needs PostgreSQL 16 or later");
    // Without the credential an existing role keeps its password: no PASSWORD in that ALTER.
    expect(withBackup).toMatch(
      /ALTER ROLE %I WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT -1',\s+backup_role\);/u,
    );
  });

  it("is one transaction, guarded to the named database and a superuser", () => {
    const sql = createDatabaseProvisioningSql(input);
    expect(
      sql
        .trim()
        .split("\n")
        .filter((line) => line === "BEGIN;"),
    ).toHaveLength(1);
    expect(sql.trim().endsWith("COMMIT;")).toBe(true);
    expect(sql).toContain("run this as the bootstrap superuser");
    expect(sql).toContain("connected to a different database than the one named");
    expect(sql).toContain("was not provisioned for this database");
    expect(sql).toContain("NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS");
  });

  it("writes a hostile database name only as escaped literals", () => {
    const sql = createDatabaseProvisioningSql({ ...input, databaseName: "x'; DROP ROLE y; --" });
    expect(sql).toContain("E'x''; DROP ROLE y; --'");
    expect(sql).not.toMatch(/[^']'; DROP ROLE y/u);
  });
});

describe("the privilege manifest and its reconciliation", () => {
  it("lists only privileges the runtime role may hold, and keeps every audit table restricted", () => {
    for (const entry of Object.values(CORE_TABLE_MANIFEST)) {
      for (const privilege of entry.runtime) {
        expect(["SELECT", "INSERT", "UPDATE", "DELETE"]).toContain(privilege);
      }
    }
    // P2 and P4: the runtime role reads every audit table and writes none, directly. It appends
    // records through the definer function only.
    const audit = {
      ekklesia_core_installation: ["SELECT"],
      ekklesia_core_security_audit: ["SELECT"],
      ekklesia_core_security_audit_baseline: [],
      ekklesia_core_security_audit_checkpoint: ["SELECT"],
      ekklesia_core_security_audit_checkpointer: ["SELECT"],
      ekklesia_core_security_audit_function: ["SELECT"],
      ekklesia_core_security_audit_link: ["SELECT", "INSERT"],
      ekklesia_core_security_audit_sealer: ["SELECT"],
    } as const;
    for (const [name, sealer] of Object.entries(audit)) {
      expect(CORE_TABLE_MANIFEST[name]?.runtime, name).toEqual(["SELECT"]);
      // P4: exactly what the audit worker reads and writes, and nothing on any other table.
      expect(CORE_TABLE_MANIFEST[name]?.sealer, name).toEqual(sealer);
    }
    for (const [name, entry] of Object.entries(CORE_TABLE_MANIFEST)) {
      if (!(name in audit)) {
        expect(entry.sealer, name).toEqual([]);
      }
      if (name !== "ekklesia_core_security_audit_sealer") {
        expect(entry.sealerUpdateColumns, name).toBeUndefined();
      }
    }
    // The sealer row: UPDATE on the five progress columns, the sealer role's alone, never the
    // restore marker (P2, P4).
    expect(CORE_TABLE_MANIFEST.ekklesia_core_security_audit_sealer?.sealerUpdateColumns).toEqual([
      "done_snapshot",
      "target_snapshot",
      "window_key",
      "generation",
      "latest_snapshot",
    ]);
    for (const frozen of [
      // The event log (ADR 0085 §2.5): read-only to the runtime role, every table.
      "ekklesia_core_event",
      "ekklesia_core_event_stream",
      "ekklesia_core_event_consumer",
      "ekklesia_core_event_deferred_stream",
      "ekklesia_core_event_delivery",
      "ekklesia_core_security_audit_function",
      "ekklesia_core_installation",
      "ekklesia_core_authorization_audit",
      "ekklesia_core_migrations",
    ]) {
      expect(CORE_TABLE_MANIFEST[frozen]?.runtime).toEqual(["SELECT"]);
    }
  });

  it("gives no trigger function EXECUTE; the runtime role calls the transitions and the append function, the sealer role the append function and its own three (P2, P4)", () => {
    // ADR 0085 §4.2: the transitions the runtime role may call, each a definer. A new one is a
    // deliberate change here.
    const transitions = new Set([
      "ekklesia_core_event_acknowledge(integer, bigint, text, bigint, boolean)",
      "ekklesia_core_event_begin_reconciliation(integer, bigint)",
      "ekklesia_core_event_begin_stream_reconciliation(integer, bigint, text)",
      "ekklesia_core_event_begin_window(integer, bigint)",
      "ekklesia_core_event_claim(integer)",
      "ekklesia_core_event_complete_window(integer, bigint)",
      "ekklesia_core_event_defer(integer, bigint, text, bigint, text, timestamp with time zone)",
      "ekklesia_core_event_extend_deferral(integer, bigint, text, bigint)",
      "ekklesia_core_event_fence(integer, bigint)",
      "ekklesia_core_event_finish_reconciliation(integer, bigint)",
      "ekklesia_core_event_finish_stream_reconciliation(integer, bigint, text)",
      "ekklesia_core_event_operator_pause(integer, jsonb)",
      "ekklesia_core_event_operator_reconcile(integer, jsonb)",
      "ekklesia_core_event_operator_resume(integer, jsonb)",
      "ekklesia_core_event_operator_retry(integer, text, jsonb)",
      "ekklesia_core_event_operator_skip(integer, text, bigint, jsonb)",
      "ekklesia_core_event_prune(integer)",
      "ekklesia_core_event_rebaseline(text, jsonb)",
      "ekklesia_core_event_reconcile_failure(integer, bigint, text, timestamp with time zone)",
      "ekklesia_core_event_reconcile_fence(integer, bigint, integer, text, boolean)",
      "ekklesia_core_event_record_retention_snapshot()",
      "ekklesia_core_event_register_consumer(text, text)",
      "ekklesia_core_event_replay_acknowledge(integer, bigint, text, bigint)",
      "ekklesia_core_event_replay_failure(integer, bigint, text, bigint, text, timestamp with time zone)",
      "ekklesia_core_event_resume(integer, bigint, timestamp with time zone)",
      "ekklesia_core_event_stream_reconcile_failure(integer, bigint, text, text, timestamp with time zone)",
      // P2: the audit's one append function, which the sealer role also calls (P4).
      "ekklesia_core_security_audit_append(jsonb)",
    ]);
    // P4: the definers only the audit worker's sealer role may call.
    const sealerOnly = new Set([
      "ekklesia_core_security_audit_checkpointer_claim()",
      "ekklesia_core_security_audit_record_checkpoint(bigint, bigint, bytea, timestamp with time zone, text, bytea)",
      "ekklesia_core_security_audit_rebaseline(bigint)",
    ]);
    // Core's part of a module's transaction, by the module's id (ADR 0153 §4): nobody's but the owner's,
    // which is every caller where one role does everything.
    const ownerOnly = new Set([
      "ekklesia_core_module_account_status_as(text, text[])",
      "ekklesia_core_module_grant_create_as(text, text, text, text, text, integer)",
      "ekklesia_core_module_grant_revoke_as(text, text, text, integer)",
    ]);
    // The same for a module's own login, which takes the module from the session.
    const moduleLogins = new Set([
      "ekklesia_core_module_account_status(text[])",
      "ekklesia_core_module_event_acknowledge(integer, bigint, text, bigint)",
      "ekklesia_core_module_event_reconcile_fence(integer, bigint, integer, text, boolean)",
      "ekklesia_core_module_event_replay_acknowledge(integer, bigint, text, bigint)",
      "ekklesia_core_module_grant_create(text, text, text, text, integer)",
      "ekklesia_core_module_grant_revoke(text, text, integer)",
    ]);
    for (const [signature, entry] of Object.entries(CORE_FUNCTION_MANIFEST)) {
      // ADR 0085 §2: the capture functions are definers, and never executable by the runtime role:
      // the user table's, and the account-status table's (migration 0019, ADR 0088 §5).
      expect(entry.securityDefiner, signature).toBe(
        signature === "ekklesia_core_event_capture_user()" ||
          signature === "ekklesia_core_event_capture_account_status()" ||
          signature === "ekklesia_core_account_refuse_deactivated_session()" ||
          transitions.has(signature) ||
          ownerOnly.has(signature) ||
          moduleLogins.has(signature) ||
          sealerOnly.has(signature),
      );
      if (entry.securityDefiner) {
        // A definer runs as the owner: only the listed roles may call it.
        expect(entry.runtimeExecute, signature).toBe(transitions.has(signature));
      }
      expect(entry.moduleExecute, signature).toBe(moduleLogins.has(signature));
      expect(entry.sealerExecute, signature).toBe(
        sealerOnly.has(signature) || signature === "ekklesia_core_security_audit_append(jsonb)",
      );
      if (/_(capture_[a-z]+|refuse[a-z_]*|guard_insert)\(\)$/u.test(signature)) {
        expect(entry.runtimeExecute, signature).toBe(false);
      }
      if (/^ekklesia_core_(?:event|module)_/u.test(signature)) {
        // Only the listed ones; never the capture function, or a helper they call.
        expect(entry.runtimeExecute, signature).toBe(transitions.has(signature));
      }
    }
    for (const trigger of CORE_TRIGGER_MANIFEST) {
      expect(isCoreObjectName(trigger)).toBe(true);
    }
  });

  it("never lets a module prefix reach Core's namespace", () => {
    expect(
      normalizeModulePrefixes([
        "signage_",
        "ekklesia_",
        "ekklesia_core_",
        "e_",
        "signage_",
        "Bad_",
        "nounderscore",
      ]),
    ).toEqual(["e_", "signage_"]); // "e_" is a module "e": no Core name starts that way.
  });

  it("revokes from everyone but the owner, grants only the manifest, and runs as one block", () => {
    const sql = createPrivilegeReconciliationSql({
      databaseName: "ekklesia",
      modulePrefixes: ["signage_"],
      runtimeRole: "ekklesia_runtime",
      sealerRole: "ekklesia_sealer",
    });
    expect(sql).toContain("REVOKE ALL ON ROUTINE %s FROM PUBLIC, %I, %I CASCADE");
    expect(sql).toContain("E'ekklesia_sealer'");
    expect(sql).toContain("the sealer role does not exist");
    expect(sql).toContain("a.grantee <> c.relowner");
    expect(sql).toContain("E'ekklesia_runtime'");
    expect(sql).toContain("E'signage_'");
    expect(sql).toContain("security_invoker=true");
    expect(sql).toContain("NOT p.prosecdef");
    for (const [signature, entry] of Object.entries(CORE_FUNCTION_MANIFEST)) {
      if (entry.runtimeExecute) {
        expect(sql).toContain(`(${sqlLiteral(signature)}, E'ekklesia_runtime')`);
      } else {
        expect(sql).not.toContain(`(${sqlLiteral(signature)}, E'ekklesia_runtime')`);
      }
      if (entry.sealerExecute) {
        expect(sql).toContain(`(${sqlLiteral(signature)}, E'ekklesia_sealer')`);
      } else {
        expect(sql).not.toContain(`(${sqlLiteral(signature)}, E'ekklesia_sealer')`);
      }
    }
    // What every installed module's login may call, and nothing besides (ADR 0153 §4).
    const listed = /module_functions constant text\[\] := ARRAY\[(.*)\]::text\[\];/u.exec(sql)?.[1];
    expect(listed).toBe(
      Object.entries(CORE_FUNCTION_MANIFEST)
        .filter(([, entry]) => entry.moduleExecute)
        .map(([signature]) => sqlLiteral(signature))
        .join(", "),
    );
    expect(sql).toContain(
      "module_logins constant text[] := ARRAY[E'ekklesia_module_signage']::text[];",
    );
    expect(sql.match(/^DO \$ekklesia_privileges_[0-9a-f]{16}\$/mu)).not.toBeNull();
  });
});
