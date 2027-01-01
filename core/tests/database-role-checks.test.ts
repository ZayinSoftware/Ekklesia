import { describe, expect, it } from "vitest";
import type { DatabaseRoleDiagnosis } from "../src/database/index.js";
import {
  DATABASE_ROLE_CHECK_LISTED,
  type DatabaseRoleCheckOptions,
  databaseRoleChecks,
  ownerRightsFindings,
} from "../src/diagnostics/database-role-checks.js";
import { healthyDatabaseRoleDiagnosis } from "./support/database-role-diagnosis-fixture.js";

const options: DatabaseRoleCheckOptions = {
  migrationCredentialInEnvironment: false,
  modulePrefixes: ["signage_"],
};

function checks(
  diagnosis: DatabaseRoleDiagnosis,
  overrides: Partial<DatabaseRoleCheckOptions> = {},
) {
  const all = databaseRoleChecks(diagnosis, { ...options, ...overrides });
  const named = (id: string) => all.find((check) => check.id === id);
  return {
    modules: named("database.modules"),
    ownerRights: named("database.owner-rights"),
    privileges: named("database.privileges"),
    roles: named("database.roles"),
  };
}

const healthy = healthyDatabaseRoleDiagnosis("ekklesia", ["signage"]);

describe("database.roles", () => {
  it("passes for the derived runtime role, with the derived owner and sealer beside it", () => {
    const { roles } = checks(healthy);
    expect(roles).toMatchObject({
      status: "pass",
      summary: "Owner, runtime, sealer, and backup roles separated",
    });
    expect(roles?.details.join(" ")).toContain("ekklesia_runtime");
    expect(roles?.details.join(" ")).toContain("ekklesia_owner");
    expect(roles?.details.join(" ")).toContain("ekklesia_sealer");
    expect(roles?.details.join(" ")).toContain("Backups run as ekklesia_backup: read-only");
  });

  describe("the backup role (ADR 0102 §6, slice S1a)", () => {
    const backup = healthy.backup as NonNullable<typeof healthy.backup>;
    const withBackup = (overrides: Partial<typeof backup>) =>
      checks({ ...healthy, backup: { ...backup, ...overrides } }).roles;

    it("warns, never fails, when an installation made before it has none", () => {
      // As an earlier installation is: no backup role, so no CONNECT for one either.
      const absent = checks({
        ...healthy,
        backup: undefined,
        grants: healthy.grants.filter((grant) => grant.grantee !== healthy.expected.backup),
      });
      expect(absent.roles).toMatchObject({ status: "warning", summary: "No backup role" });
      expect(absent.roles?.details.join(" ")).toContain("backup.env, EKKLESIA_BACKUP_DATABASE_URL");
      // Nor does database.privileges expect its CONNECT.
      expect(absent.privileges?.status).toBe("pass");
    });

    it("fails for any attribute beyond reading", () => {
      for (const [attribute, label] of [
        ["superuser", "SUPERUSER"],
        ["createDatabase", "CREATEDB"],
        ["createRole", "CREATEROLE"],
        ["replication", "REPLICATION"],
        ["bypassRowSecurity", "BYPASSRLS"],
      ] as const) {
        const check = withBackup({ [attribute]: true });
        expect(check?.status, attribute).toBe("failure");
        expect(check?.details.join(" ")).toContain(`The backup role has ${label}.`);
      }
    });

    it("fails for any membership but an inherited, unsettable, ungrantable pg_read_all_data", () => {
      const membership = {
        admin: false,
        grantor: "postgres",
        inherit: true,
        role: "pg_read_all_data",
        set: false,
      };
      for (const memberships of [
        [{ ...membership, set: true }],
        [{ ...membership, admin: true }],
        [{ ...membership, inherit: false }],
        [membership, { ...membership, role: "pg_write_all_data" }],
        [membership, { ...membership, role: "ekklesia_runtime" }],
        [],
      ]) {
        expect(withBackup({ memberships })?.status, JSON.stringify(memberships)).toBe("failure");
      }
      expect(
        withBackup({ memberships: [{ ...membership, set: true }] })?.details.join(" "),
      ).toContain("settable (SET ROLE)");
      expect(withBackup({ memberships: [] })?.details.join(" ")).toContain(
        "is not a member of pg_read_all_data",
      );
      // Below PostgreSQL 16 the options cannot be held or read.
      expect(withBackup({ memberships: undefined })?.details.join(" ")).toContain(
        "needs PostgreSQL 16 or later",
      );
    });

    it("fails an unsafe grant of pg_read_all_data that a safe one from another grantor stands beside", () => {
      const safe = {
        admin: false,
        grantor: "postgres",
        inherit: true,
        role: "pg_read_all_data",
        set: false,
      };
      for (const unsafe of [
        { ...safe, grantor: "reporting_admin", set: true },
        { ...safe, grantor: "reporting_admin", admin: true },
        { ...safe, grantor: "reporting_admin", inherit: false },
      ]) {
        // In either order: the safe grant never hides the unsafe one.
        for (const memberships of [
          [safe, unsafe],
          [unsafe, safe],
        ]) {
          const check = withBackup({ memberships });
          expect(check?.status, JSON.stringify(memberships)).toBe("failure");
          expect(check?.details.join(" ")).toContain(
            "granted by reporting_admin must be inherited",
          );
        }
      }
      // Two safe grants from different grantors are still safe.
      expect(
        withBackup({ memberships: [safe, { ...safe, grantor: "reporting_admin" }] })?.status,
      ).toBe("pass");
    });

    it("fails for large objects it cannot read, or may write, and for lo_compat_privileges", () => {
      const unreadable = withBackup({ unreadableLargeObjects: 2 });
      expect(unreadable?.status).toBe("failure");
      expect(unreadable?.details.join(" ")).toContain(
        "2 large object(s) exist that the backup role cannot read",
      );
      expect(unreadable?.details.join(" ")).toContain("no complete backup can be made");
      const writable = withBackup({
        writable: [
          { kind: "large object", object: "434343", privilege: "UPDATE" },
          {
            kind: "setting",
            object: "lo_compat_privileges",
            privilege: "have every large object (it is on)",
          },
        ],
      });
      expect(writable?.status).toBe("failure");
      expect(writable?.details.join(" ")).toContain(
        "The backup role may UPDATE on large object 434343.",
      );
      expect(writable?.details.join(" ")).toContain(
        "may have every large object (it is on) on setting lo_compat_privileges",
      );
    });

    it("fails when a role is a member of it, it owns anything, or a default privilege names it", () => {
      expect(withBackup({ members: ["reporting"] })?.status).toBe("failure");
      expect(withBackup({ ownedObjects: 1 })?.details.join(" ")).toContain(
        "The backup role owns 1 object(s)",
      );
      expect(withBackup({ defaultPrivileges: 2 })?.details.join(" ")).toContain(
        "2 default-privilege entries grant the backup role",
      );
    });

    it("fails for anything the catalogs say it may do beyond reading, a module's routine included", () => {
      const check = withBackup({
        writable: [
          { kind: "table", object: "ekklesia_core_user", privilege: "INSERT" },
          { kind: "sequence", object: "signage_slide_id_seq", privilege: "USAGE" },
          { kind: "database", object: "ekklesia", privilege: "TEMPORARY" },
          {
            kind: "routine",
            object: "signage_touch()",
            privilege: "EXECUTE (SECURITY DEFINER)",
          },
        ],
      });
      expect(check?.status).toBe("failure");
      expect(check?.details.join(" ")).toContain("may do more than read: 4 privilege(s)");
      expect(check?.details.join(" ")).toContain(
        "The backup role may EXECUTE (SECURITY DEFINER) on routine signage_touch().",
      );
    });

    it("warns when it lacks the marker provisioning records", () => {
      expect(withBackup({ marked: false })).toMatchObject({
        status: "warning",
        summary: "Database roles not provisioned by Ekklesia",
      });
    });
  });

  it("fails while the sealer role is missing or holds a dangerous attribute (P4)", () => {
    const missing = checks({ ...healthy, sealer: undefined }).roles;
    expect(missing).toMatchObject({ status: "failure", summary: "Database roles misconfigured" });
    expect(missing?.details.join(" ")).toContain("The sealer role ekklesia_sealer does not exist");
    const elevated = checks({
      ...healthy,
      sealer: { ...(healthy.sealer as NonNullable<typeof healthy.sealer>), createRole: true },
    }).roles;
    expect(elevated?.status).toBe("failure");
    expect(elevated?.details.join(" ")).toContain("The sealer role has CREATEROLE.");
    const member = checks({
      ...healthy,
      sealer: {
        ...(healthy.sealer as NonNullable<typeof healthy.sealer>),
        memberOf: ["ekklesia_runtime"],
      },
    }).roles;
    expect(member?.details.join(" ")).toContain("The sealer role is a member of ekklesia_runtime.");
  });

  it("fails when another role is a member OF the sealer role (P4)", () => {
    const stranger = checks({
      ...healthy,
      sealer: { ...(healthy.sealer as NonNullable<typeof healthy.sealer>), members: ["reporting"] },
    }).roles;
    expect(stranger?.status).toBe("failure");
    expect(stranger?.details.join(" ")).toContain(
      "reporting is a member of the sealer role, so it reaches everything the sealer role may do.",
    );
    const two = checks({
      ...healthy,
      sealer: {
        ...(healthy.sealer as NonNullable<typeof healthy.sealer>),
        members: ["a_role", "b_role"],
      },
    }).roles;
    expect(two?.details.join(" ")).toContain("a_role, b_role are members of the sealer role");
  });

  it("fails when another role is a member OF the owner role (#235)", () => {
    const roles = checks({
      ...healthy,
      owner: { ...(healthy.owner as NonNullable<typeof healthy.owner>), members: ["reporting"] },
    }).roles;
    expect(roles?.status).toBe("failure");
    expect(roles?.details.join(" ")).toContain(
      "reporting is a member of the owner role, so it reaches everything the owner role may do.",
    );
  });

  it("fails when another role is a member OF the runtime role, as Doctor's own session reads it (#235)", () => {
    const roles = checks({
      ...healthy,
      session: { ...healthy.session, members: ["reporting", "dashboard_reader"] },
    }).roles;
    expect(roles?.status).toBe("failure");
    expect(roles?.details.join(" ")).toContain(
      "reporting, dashboard_reader are members of the runtime role, so they reach everything the runtime role may do.",
    );
  });

  it("passes when none of the three roles has a member (#235)", () => {
    expect(checks(healthy).roles?.status).toBe("pass");
    expect(healthy.owner?.members).toEqual([]);
    expect(healthy.session.members).toEqual([]);
    expect(healthy.sealer?.members).toEqual([]);
  });

  it("fails when this process holds the sealer's credential (P4)", () => {
    const roles = databaseRoleChecks(healthy, {
      migrationCredentialInEnvironment: false,
      modulePrefixes: [],
      sealerCredentialInEnvironment: true,
    })[0];
    expect(roles?.status).toBe("failure");
    expect(roles?.details.join(" ")).toContain(
      "EKKLESIA_SEALER_DATABASE_URL is in this process's environment",
    );
  });

  it("fails when this process holds the backup role's credential (ADR 0102 §6)", () => {
    const roles = databaseRoleChecks(healthy, {
      backupCredentialInEnvironment: true,
      migrationCredentialInEnvironment: false,
      modulePrefixes: [],
    })[0];
    expect(roles?.status).toBe("failure");
    expect(roles?.details.join(" ")).toContain(
      "EKKLESIA_BACKUP_DATABASE_URL is in this process's environment",
    );
  });

  it("warns, never passes, while one superuser does everything on an unconverted installation (D6)", () => {
    const { roles, privileges } = checks({
      ...healthy,
      owner: undefined,
      runtime: undefined,
      session: { ...healthy.session, name: "ekklesia", sessionUser: "ekklesia", superuser: true },
    });
    expect(roles).toMatchObject({ status: "warning", summary: "One database role, a superuser" });
    expect(privileges).toMatchObject({ status: "skipped" });
  });

  it("fails, never warns, when a converted installation runs as a superuser: unfinished or recovery mode", () => {
    const { roles } = checks({
      ...healthy,
      session: { ...healthy.session, name: "ekklesia", sessionUser: "ekklesia", superuser: true },
    });
    expect(roles).toMatchObject({
      status: "failure",
      summary: "Converted installation running as a superuser",
    });
    expect(roles?.details.join(" ")).toContain("recovery mode");
  });

  it("fails when the owner role's credential is in this process", () => {
    expect(checks(healthy, { migrationCredentialInEnvironment: true }).roles?.status).toBe(
      "failure",
    );
    expect(
      checks(
        { ...healthy, session: { ...healthy.session, superuser: true } },
        { migrationCredentialInEnvironment: true },
      ).roles?.status,
    ).toBe("failure");
  });

  it("fails for any other role, an owning or privileged runtime role, a switched role, or a missing owner", () => {
    const variants: DatabaseRoleDiagnosis[] = [
      { ...healthy, session: { ...healthy.session, name: "ekklesia_owner" } },
      { ...healthy, session: { ...healthy.session, createRole: true } },
      { ...healthy, session: { ...healthy.session, memberOf: ["pg_read_server_files"] } },
      { ...healthy, session: { ...healthy.session, sessionUser: "someone_else" } },
      { ...healthy, ownedBySession: [{ kind: "relation", object: "public.signage_x" }] },
      { ...healthy, owner: undefined },
      { ...healthy, owner: healthy.owner && { ...healthy.owner, superuser: true } },
    ];
    for (const variant of variants) {
      expect(checks(variant).roles?.status).toBe("failure");
    }
  });

  it("warns when the roles were not made by provisioning", () => {
    expect(
      checks({ ...healthy, runtime: healthy.runtime && { ...healthy.runtime, marked: false } })
        .roles?.status,
    ).toBe("warning");
  });
});

describe("database.modules (ADR 0153)", () => {
  const signage = healthy.moduleLogins[0] as DatabaseRoleDiagnosis["moduleLogins"][number];
  const tried = (refused: readonly string[]) => ({
    moduleSignIns: { kind: "tried", refused } as const,
  });

  it("passes when every installed module has its login, says what that protects against, and never calls it isolation", () => {
    const { modules } = checks(healthy, tried([]));
    expect(modules).toMatchObject({
      status: "pass",
      summary: "Each module has a database login of its own",
    });
    const text = modules?.details.join(" ") ?? "";
    expect(text).toContain("signage: each reaches its own tables");
    expect(text).toContain("does not stop a module written to do harm");
    expect(text).not.toMatch(/isolat|sandbox/iu);
  });

  it("has nothing to say without a module, whatever the secret", () => {
    const { modules } = checks(healthyDatabaseRoleDiagnosis(), {
      modulePrefixes: [],
      moduleSignIns: { kind: "secret-missing" },
    });
    expect(modules).toMatchObject({
      details: [],
      status: "pass",
      summary: "No module needs a database login",
    });
  });

  it("fails for a module without a login, with a closed or unbounded one, or with a right beyond its own", () => {
    for (const [diagnosis, problem] of [
      [{ ...healthy, moduleLogins: [] }, "has no database login of its own"],
      [
        { ...healthy, moduleLogins: [{ ...signage, login: false }] },
        "its database login is closed",
      ],
      [
        { ...healthy, moduleLogins: [{ ...signage, connectionLimit: -1 }] },
        "must be bounded to 10 sessions",
      ],
      [
        { ...healthy, moduleLogins: [{ ...signage, superuser: true }] },
        "The signage module's role has SUPERUSER.",
      ],
    ] as const) {
      const { modules } = checks(diagnosis);
      expect(modules?.status, problem).toBe("failure");
      expect(modules?.details.join(" ")).toContain(problem);
      expect(modules?.details.at(-1)).toContain("Provision the database roles again");
    }
  });

  it("fails when an installed module's tables could be another's, a removed one's included", () => {
    const { modules, privileges } = checks({
      ...healthy,
      retainedModules: ["signage", "signage-extra"],
    });
    expect(modules).toMatchObject({
      status: "failure",
      summary: "Two modules' tables can't be told apart",
    });
    const line =
      "Modules signage and signage-extra: a table named signage_extra_… could be either's.";
    expect(modules?.details).toContain(line);
    expect(privileges?.status).toBe("failure");
    expect(privileges?.details).toContain(line);
    // Of two removed ones, neither is installed for the other's tables to reach.
    const withRemoved = healthyDatabaseRoleDiagnosis("ekklesia", [
      "signage",
      "songs",
      "songs-import",
    ]);
    expect(
      checks({
        ...withRemoved,
        moduleLogins: healthy.moduleLogins,
        retainedModules: ["signage", "songs", "songs-import"],
      }).modules?.status,
    ).toBe("pass");
  });

  it("fails while a removed module's login is still open, and not once it is closed", () => {
    const left = { ...signage, moduleId: "calendar", name: "ekklesia_module_calendar" };
    const open = checks({ ...healthy, moduleLogins: [signage, left] }).modules;
    expect(open?.status).toBe("failure");
    expect(open?.details.join(" ")).toContain(
      "Module calendar is not installed, but its database login is still open.",
    );
    expect(
      checks({ ...healthy, moduleLogins: [signage, { ...left, login: false }] }).modules?.status,
    ).toBe("pass");
  });

  it("fails when the secret is missing or malformed, or the database refuses a module", () => {
    for (const [moduleSignIns, problem] of [
      [{ kind: "secret-missing" }, "EKKLESIA_MODULE_DATABASE_SECRET is not set"],
      [{ kind: "secret-invalid" }, "is not 64 lowercase hexadecimal digits"],
      [tried(["signage"]).moduleSignIns, "Module signage could not sign in to the database."],
    ] as const) {
      const { modules } = checks(healthy, { moduleSignIns });
      expect(modules?.status, problem).toBe("failure");
      expect(modules?.details.join(" ")).toContain(problem);
    }
  });

  it("warns when the server has fewer connections than everything together may open", () => {
    const { modules } = checks({ ...healthy, availableConnections: 34 }, tried([]));
    expect(modules).toMatchObject({
      status: "warning",
      summary: "Not enough database connections",
    });
    expect(modules?.details[0]).toContain("35 connections. The server has 34.");
    expect(checks({ ...healthy, availableConnections: 35 }, tried([])).modules?.status).toBe(
      "pass",
    );
  });

  it("is skipped while one role does everything, and says what that means", () => {
    const superuser = { ...healthy.session, name: "ekklesia", superuser: true };
    const { modules } = checks({
      ...healthy,
      moduleLogins: [],
      owner: undefined,
      runtime: undefined,
      sealer: undefined,
      session: { ...superuser, sessionUser: "ekklesia" },
    });
    expect(modules).toMatchObject({
      status: "skipped",
      summary: "Modules share the one database role",
    });
  });
});

describe("database.privileges", () => {
  it("passes on exactly the manifest for both roles, and says the audit worker is separated (P4)", () => {
    const { privileges } = checks(healthy);
    expect(privileges?.status).toBe("pass");
    const text = privileges?.details.join("\n") ?? "";
    expect(text).toContain("Strict form (ADR 0084 §5, P2)");
    expect(text).toContain("Audit worker separated (ADR 0084 §6, P4): only ekklesia_sealer");
    expect(text).not.toContain("Transitional until P4");
    expect(text).not.toContain("Separation from sealing is not complete.");
  });

  it("fails on a sealer grant missing, or one given to the runtime role (P4)", () => {
    const linkInsert = (grantee: string) => ({
      grantee,
      kind: "table",
      object: "public.ekklesia_core_security_audit_link",
      privilege: "INSERT",
    });
    const without = checks({
      ...healthy,
      grants: healthy.grants.filter(
        (grant) => !(grant.grantee === "ekklesia_sealer" && grant.privilege === "INSERT"),
      ),
    }).privileges;
    expect(without?.status).toBe("failure");
    expect(without?.details.join(" ")).toContain(
      "Missing: INSERT on table public.ekklesia_core_security_audit_link for ekklesia_sealer.",
    );
    const leaked = checks({
      ...healthy,
      grants: [...healthy.grants, linkInsert("ekklesia_runtime")],
    }).privileges;
    expect(leaked?.status).toBe("failure");
    expect(leaked?.details.join(" ")).toContain(
      "Not in the manifest: INSERT on table public.ekklesia_core_security_audit_link for ekklesia_runtime.",
    );
    const rebaseline = checks({
      ...healthy,
      grants: [
        ...healthy.grants,
        {
          grantee: "ekklesia_runtime",
          kind: "routine",
          object: "public.ekklesia_core_security_audit_rebaseline(bigint)",
          privilege: "EXECUTE",
        },
      ],
    }).privileges;
    expect(rebaseline?.details.join(" ")).toContain(
      "Not in the manifest: EXECUTE on routine public.ekklesia_core_security_audit_rebaseline(bigint) for ekklesia_runtime.",
    );
  });

  it("fails on an extra privilege, never a pass", () => {
    const { privileges } = checks({
      ...healthy,
      grants: [
        ...healthy.grants,
        {
          grantee: "ekklesia_runtime",
          kind: "table",
          object: "public.ekklesia_core_user",
          privilege: "TRUNCATE",
        },
      ],
    });
    expect(privileges?.status).toBe("failure");
    expect(privileges?.details).toContain(
      "Not in the manifest: TRUNCATE on table public.ekklesia_core_user for ekklesia_runtime.",
    );
  });

  it("fails on a missing privilege, a PUBLIC grant, or a grant to another role", () => {
    const missing = checks({
      ...healthy,
      grants: healthy.grants.filter(
        (grant) =>
          !(grant.object === "public.ekklesia_core_session" && grant.privilege === "SELECT"),
      ),
    }).privileges;
    expect(missing?.details).toContain(
      "Missing: SELECT on table public.ekklesia_core_session for ekklesia_runtime.",
    );
    for (const grantee of ["PUBLIC", "other_installation_runtime"]) {
      const extra = checks({
        ...healthy,
        grants: [
          ...healthy.grants,
          { grantee, kind: "database", object: "ekklesia", privilege: "TEMPORARY" },
        ],
      }).privileges;
      expect(extra?.status).toBe("failure");
    }
  });

  it("grants a module's tables, sequences, invoker views, and invoker functions by its prefix only", () => {
    const withModule: DatabaseRoleDiagnosis = {
      ...healthy,
      relations: [
        ...healthy.relations,
        {
          kind: "r",
          name: "signage_items",
          owner: "ekklesia_owner",
          schema: "public",
          securityInvoker: false,
        },
        {
          kind: "S",
          name: "signage_items_id_seq",
          owner: "ekklesia_owner",
          schema: "public",
          securityInvoker: false,
        },
        {
          kind: "v",
          name: "signage_view",
          owner: "ekklesia_owner",
          schema: "public",
          securityInvoker: true,
        },
      ],
    };
    const { privileges } = checks(withModule);
    expect(privileges?.status).toBe("failure");
    expect(privileges?.details.filter((line) => line.startsWith("Missing:"))).toHaveLength(10);
  });

  it("fails on a wrong owner, a setting, or a default privilege", () => {
    for (const variant of [
      {
        ...healthy,
        relations: [
          ...healthy.relations,
          {
            kind: "r",
            name: "signage_x",
            owner: "ekklesia",
            schema: "public",
            securityInvoker: false,
          },
        ],
      },
      { ...healthy, settings: ["role: search_path"] },
      { ...healthy, settings: ["database: ekklesia.audit_attributed"] },
      { ...healthy, defaultPrivilegeEntries: 1 },
    ] as DatabaseRoleDiagnosis[]) {
      expect(checks(variant).privileges?.status).toBe("failure");
    }
  });

  it("lists at most twenty problems of a kind, and counts the rest", () => {
    const { privileges } = checks({ ...healthy, grants: [] });
    const missing = privileges?.details.filter((line) => line.startsWith("Missing:")) ?? [];
    expect(missing).toHaveLength(DATABASE_ROLE_CHECK_LISTED);
    expect(privileges?.details.some((line) => /^… and \d+ more\.$/u.test(line))).toBe(true);
  });
});

describe("database.owner-rights (D10)", () => {
  it("passes when nothing runs with the owner's privileges, and states what it cannot see", () => {
    const { ownerRights } = checks(healthy);
    expect(ownerRights?.status).toBe("pass");
    expect(ownerRights?.details.join(" ")).toContain("Not covered");
  });

  it("finds every kind of owner-rights object and path, and fails", () => {
    const routine = (
      signature: string,
      extra: Partial<DatabaseRoleDiagnosis["routines"][number]>,
    ) => ({
      kind: "f",
      name: signature.slice(0, signature.indexOf("(")),
      owner: "ekklesia_owner",
      schema: "public",
      securityDefiner: false,
      setsRole: false,
      signature,
      ...extra,
    });
    const findings = ownerRightsFindings(
      {
        ...healthy,
        executionPaths: [
          {
            function: "signage_key(integer)",
            object: "signage_idx",
            path: "index-expression",
            table: "signage_items",
          },
          {
            function: "signage_s(integer)",
            object: "signage_stats",
            path: "statistics-expression",
            table: "signage_items",
          },
          {
            function: "signage_log()",
            object: "signage_t",
            path: "cascade-trigger",
            table: "signage_child",
          },
          {
            function: "signage_d()",
            object: "col",
            path: "cascade-default",
            table: "signage_child",
          },
          { function: "signage_c()", object: "chk", path: "cascade-check", table: "signage_child" },
          {
            function: "ekklesia_core_security_audit_capture_session()",
            object: "ekklesia_core_session_audit_capture",
            path: "cascade-trigger",
            table: "ekklesia_core_session",
          },
        ],
        otherObjects: [
          { kind: "rule", object: "signage_r ON signage_items" },
          { kind: "operator", object: "=(character varying,character varying)" },
          { kind: "cast", object: "signage_kind AS text" },
        ],
        relations: [
          ...healthy.relations,
          {
            kind: "v",
            name: "signage_view",
            owner: "ekklesia_owner",
            schema: "public",
            securityInvoker: false,
          },
          {
            kind: "m",
            name: "signage_mat",
            owner: "ekklesia_owner",
            schema: "public",
            securityInvoker: false,
          },
          {
            kind: "r",
            name: "ekklesia_core_fake",
            owner: "ekklesia_owner",
            schema: "public",
            securityInvoker: false,
          },
        ],
        routines: [
          ...healthy.routines,
          routine("signage_definer()", { securityDefiner: true }),
          routine("signage_role()", { setsRole: true }),
          routine("signage_any(boolean)", { kind: "a" }),
          routine("lower(character varying)", {}),
          routine("ekklesia_core_fake()", {}),
        ],
        triggers: [
          ...healthy.triggers,
          { function: "signage_log()", table: "ekklesia_core_user", trigger: "signage_on_core" },
        ],
        types: [
          {
            kind: "domain",
            name: "signage_positive",
            object: "signage_positive",
            owner: "ekklesia_owner",
          },
        ],
      },
      ["signage_"],
    );
    const text = findings.join("\n");
    for (const expected of [
      "SECURITY DEFINER function public.signage_definer()",
      "Function public.signage_role() switches role",
      "Aggregate public.signage_any(boolean)",
      "Function public.lower(character varying) has no installed module's prefix",
      "Function public.ekklesia_core_fake() is in Core's namespace",
      "View public.signage_view is not security_invoker",
      "Materialized view public.signage_mat",
      "Relation public.ekklesia_core_fake is in Core's namespace",
      "Domain signage_positive",
      "Rule signage_r ON signage_items",
      "Operator =(character varying,character varying)",
      "Cast signage_kind AS text",
      "Index signage_idx on signage_items calls signage_key(integer)",
      "Statistics object signage_stats",
      "Trigger signage_t on signage_child",
      "Column default signage_child.col",
      "Check constraint chk on signage_child",
      "Trigger signage_on_core on Core table ekklesia_core_user",
    ]) {
      expect(text).toContain(expected);
    }
    // Core's own capture trigger, reached through Core's own cascade, is not a finding.
    expect(text).not.toContain("ekklesia_core_session_audit_capture");
    expect(
      checks({
        ...healthy,
        types: [{ kind: "range", name: "signage_r", object: "signage_r", owner: "ekklesia_owner" }],
      }).ownerRights?.status,
    ).toBe("failure");
  });
});
