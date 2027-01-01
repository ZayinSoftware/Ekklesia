import { describe, expect, it } from "vitest";
import {
  assertModuleDatabaseSecret,
  createDatabaseProvisioningSql,
  DatabaseRoleError,
  databaseRoleMarker,
  MODULE_LOGIN_CONNECTION_LIMIT,
  MODULE_POOL_CONNECTIONS,
  moduleDatabaseAccess,
  moduleDatabasePassword,
  moduleIdOfTablePrefix,
  moduleLoginRoleMarker,
  moduleLoginRoleName,
  moduleOfLoginMarker,
  moduleOfTablesMarker,
  moduleTablesRoleMarker,
  moduleTablesRoleName,
  overlappingModules,
  owningModulePrefix,
} from "../src/database/index.js";

const secret = "0123456789abcdef".repeat(4);
const runtimeUrl = "postgresql://ekklesia_runtime:runtime-password-012345@db.test:5432/ekklesia";

function codeOf(work: () => unknown): string | undefined {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(DatabaseRoleError);
    // Never the secret, a password, or the address.
    expect((error as Error).message).not.toMatch(/0123456789|password-0|db\.test/u);
    return (error as DatabaseRoleError).code;
  }
  return undefined;
}

describe("a module's database login (ADR 0153 §1 and §2)", () => {
  it("is named after its database and module, cut to PostgreSQL's length without a collision", () => {
    expect(moduleLoginRoleName("ekklesia", "signage")).toBe("ekklesia_module_signage");
    expect(moduleLoginRoleName("ekklesia", "signage-extra")).toBe("ekklesia_module_signage-extra");
    const long = "a".repeat(80);
    const first = moduleLoginRoleName("ekklesia", `${long}b`);
    const second = moduleLoginRoleName("ekklesia", `${long}c`);
    for (const name of [first, second]) {
      expect(Buffer.byteLength(name, "utf8")).toBeLessThanOrEqual(63);
      expect(name).toMatch(/^ekklesia_module_a+_[0-9a-f]{8}$/u);
    }
    expect(first).not.toBe(second);
  });

  it("carries a marker that only its own module and database read back", () => {
    const marker = moduleLoginRoleMarker("ekklesia", "signage-extra");
    expect(moduleOfLoginMarker("ekklesia", marker)).toBe("signage-extra");
    expect(moduleOfLoginMarker("another", marker)).toBeUndefined();
    for (const other of [
      databaseRoleMarker("ekklesia", "runtime"),
      marker.replace("signage-extra", "Signage"),
      `${marker} `,
      marker.replace("; database=ekklesia", ""),
      "",
    ]) {
      expect(moduleOfLoginMarker("ekklesia", other), other).toBeUndefined();
    }
  });

  it("gets a password of its own from the installation's secret: other modules, databases and secrets get others", () => {
    // Computed separately with Python's hmac.
    expect(moduleDatabasePassword(secret, "ekklesia", "signage")).toBe(
      "497b688b70567ed95b9358b4354c24ba5b6205b5cbadb60eda82f21a63b11297",
    );
    const passwords = [
      moduleDatabasePassword(secret, "ekklesia", "signage"),
      moduleDatabasePassword(secret, "ekklesia", "calendar"),
      moduleDatabasePassword(secret, "another", "signage"),
      moduleDatabasePassword("f".repeat(64), "ekklesia", "signage"),
    ];
    expect(new Set(passwords).size).toBe(passwords.length);
  });

  it("refuses a secret that isn't 64 lowercase hexadecimal digits, and a module id that isn't one, without repeating either", () => {
    for (const wrong of [undefined, "", secret.toUpperCase(), secret.slice(1), `${secret}\n`]) {
      expect(
        codeOf(() => assertModuleDatabaseSecret(wrong)),
        String(wrong),
      ).toBe("DATABASE_ROLE_SECRET_INVALID");
    }
    for (const wrong of ["", "Signage", "signage_extra", "x'; DROP ROLE y; --", "-signage"]) {
      expect(
        codeOf(() => moduleLoginRoleName("ekklesia", wrong)),
        wrong,
      ).toBe("DATABASE_ROLE_MODULE_INVALID");
    }
  });

  it("may have two pools' worth of sessions, so a restart isn't refused", () => {
    expect(MODULE_LOGIN_CONNECTION_LIMIT).toBe(2 * MODULE_POOL_CONNECTIONS);
  });
});

describe("the owner of a module's tables (ADR 0153 §1)", () => {
  it("is another role than the module's login, whatever the module is called", () => {
    expect(moduleTablesRoleName("ekklesia", "signage")).toBe("ekklesia_tables_signage");
    const long = "a".repeat(80);
    const names = [
      moduleTablesRoleName("ekklesia", `${long}b`),
      moduleTablesRoleName("ekklesia", `${long}c`),
      moduleLoginRoleName("ekklesia", `${long}b`),
    ];
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(Buffer.byteLength(name, "utf8")).toBeLessThanOrEqual(63);
    }
  });

  it("is never taken for a login, nor a login for it", () => {
    const owner = moduleTablesRoleMarker("ekklesia", "signage-extra");
    const login = moduleLoginRoleMarker("ekklesia", "signage-extra");
    expect(moduleOfTablesMarker("ekklesia", owner)).toBe("signage-extra");
    expect(moduleOfTablesMarker("another", owner)).toBeUndefined();
    expect(moduleOfTablesMarker("ekklesia", login)).toBeUndefined();
    expect(moduleOfLoginMarker("ekklesia", owner)).toBeUndefined();
  });
});

describe("which module an object belongs to", () => {
  it("is the only one whose prefix fits, and nobody when two do", () => {
    const prefixes = ["signage_", "signagery_", "calendar_", "signage_"];
    expect(owningModulePrefix("signage_slots", prefixes)).toBe("signage_");
    expect(owningModulePrefix("signagery_slots", prefixes)).toBe("signagery_");
    expect(owningModulePrefix("signagextra", prefixes)).toBeUndefined();
    expect(owningModulePrefix("ekklesia_core_user", prefixes)).toBeUndefined();
    expect(owningModulePrefix("signage_extra_slots", [...prefixes, "signage_extra_"])).toBe(
      undefined,
    );
    expect(moduleIdOfTablePrefix("signage_extra_")).toBe("signage-extra");
  });
});

describe("modules whose tables' names could not be told apart", () => {
  const found = (installed: readonly string[], recorded: readonly string[] = []) =>
    overlappingModules(installed, recorded).map(({ shorter, longer }) => `${shorter} ${longer}`);

  it("are those whose id continues another's after a hyphen, whichever is installed", () => {
    expect(found(["songs", "songs-import"])).toEqual(["songs songs-import"]);
    expect(found(["songs-import"], ["songs"])).toEqual(["songs songs-import"]);
    expect(found(["songs"], ["songs-import", "songs"])).toEqual(["songs songs-import"]);
    expect(found(["a-b", "a", "a-b-c"])).toEqual(["a a-b", "a a-b-c", "a-b a-b-c"]);
  });

  it("aren't those with the same first letters, one module twice, or two that are both removed", () => {
    expect(found(["songs", "songster", "song", "import-songs"])).toEqual([]);
    expect(found(["songs"], ["songs"])).toEqual([]);
    expect(found(["calendar"], ["songs", "songs-import"])).toEqual([]);
    expect(found([])).toEqual([]);
  });
});

describe("how the API reaches the database for modules (ADR 0153 §7)", () => {
  it("is as each module, on the same server and database, when Core signs in as the runtime role", () => {
    const access = moduleDatabaseAccess(`${runtimeUrl}?sslmode=verify-full`, secret);
    expect(access.kind).toBe("logins");
    const url = new URL(access.kind === "logins" ? access.urlFor("signage") : "");
    expect(url.username).toBe("ekklesia_module_signage");
    expect(url.password).toBe(moduleDatabasePassword(secret, "ekklesia", "signage"));
    expect(url.host).toBe("db.test:5432");
    expect(url.pathname).toBe("/ekklesia");
    expect(url.search).toBe("?sslmode=verify-full");
  });

  it("never falls back to the runtime role: without the secret, or with a malformed one, it refuses", () => {
    for (const missing of [undefined, ""]) {
      expect(codeOf(() => moduleDatabaseAccess(runtimeUrl, missing))).toBe(
        "DATABASE_ROLE_SECRET_MISSING",
      );
    }
    expect(codeOf(() => moduleDatabaseAccess(runtimeUrl, "short"))).toBe(
      "DATABASE_ROLE_SECRET_INVALID",
    );
  });

  it("is the one shared role where one role does everything", () => {
    for (const user of ["postgres", "ekklesia", "ekklesia_owner"]) {
      const url = `postgresql://${user}:runtime-password-012345@db.test:5432/ekklesia`;
      expect(moduleDatabaseAccess(url, undefined), user).toEqual({ kind: "shared" });
      expect(moduleDatabaseAccess(url, secret), user).toEqual({ kind: "shared" });
    }
  });

  it("reads a database name and a role name that need encoding in a URL", () => {
    const url = "postgresql://church%20db_runtime:runtime-password-012345@db.test/church%20db";
    const access = moduleDatabaseAccess(url, secret);
    const own = new URL(access.kind === "logins" ? access.urlFor("signage") : "");
    expect(decodeURIComponent(own.username)).toBe("church db_module_signage");
    expect(own.pathname).toBe("/church%20db");
  });
});

describe("provisioning modules' logins", () => {
  const sql = (modulePrefixes: readonly string[]) =>
    createDatabaseProvisioningSql({
      databaseName: "ekklesia",
      moduleDatabaseSecret: secret,
      modulePrefixes,
      ownerPassword: "owner-password-0123456789",
      runtimePassword: "runtime-password-0123456789",
      sealerPassword: "sealer-password-0123456789",
    });

  it("names each module's login, its marker and its bound, and carries no secret and no password", () => {
    const text = sql(["signage_", "signage_extra_"]);
    for (const id of ["signage", "signage-extra"]) {
      expect(text).toContain(`E'ekklesia_module_${id}'`);
      expect(text).toContain(`purpose=module; module=${id}; database=ekklesia`);
      expect(text).not.toContain(moduleDatabasePassword(secret, "ekklesia", id));
    }
    expect(text).toContain(`, ${MODULE_LOGIN_CONNECTION_LIMIT})`);
    expect(text).not.toContain(secret);
  });

  it("makes none without a module, and asks for PostgreSQL 18 only with one", () => {
    expect(sql([])).toContain("module_logins constant text[] := ARRAY[]::text[];");
    expect(sql([])).not.toContain("purpose=module; module=signage");
  });
});
