import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SECURITY_AUDIT_CHECKPOINTER_LOCK_KEY,
  SECURITY_AUDIT_CHECKPOINTER_LOCK_NAMESPACE,
} from "../src/audit/checkpointer.js";
import { createDatabaseProvisioningSql, databaseRoleNames } from "../src/database/index.js";
import { readDatabaseRoleDiagnosis } from "../src/database/role-diagnosis.js";
import { databaseRoleChecks } from "../src/diagnostics/database-role-checks.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import { ciDockerLabel } from "./support/ci-docker-label.js";
import { assertRestrictedRuntime } from "./support/restricted-database.js";

/**
 * The backup role (ADR 0102 §6, Stage 2.5a slice S1a), on a real PostgreSQL 18 cluster of its own,
 * fully migrated, with a module's objects beside Core's:
 *
 * - provisioning makes it read-only: one inherited, unsettable membership of `pg_read_all_data`,
 *   `CONNECT` only, nothing owned;
 * - as itself it reads every table, and cannot write one, use a sequence, create anything, switch
 *   role, or run a privileged routine, Core's or the module's;
 * - `pg_dump` works as it, and a table with row-level security makes `pg_dump` fail loudly rather
 *   than be read around;
 * - Doctor fails every unsafe variation, each found from the catalogs, and provisioning again
 *   repairs it;
 * - an installation made before the backup role has none, which Doctor warns about, and provisioning
 *   without the credential leaves an existing one's password alone while restoring its shape.
 */

const run = promisify(execFile);
const image = "postgres:18.4-alpine3.24";
const instance = randomBytes(4).toString("hex");
const network = `ekklesia-backup-role-net-${instance}`;
const jobContainer = (process.env.EKKLESIA_TEST_JOB_CONTAINER ?? "").trim();
const containerized = jobContainer !== "";
const adminUser = "ekk_backup_admin";
const adminPassword = `admin-${randomBytes(12).toString("hex")}`;
const databaseName = `ekk_backup_${instance}`;
const roles = databaseRoleNames(databaseName);
const passwords = {
  backup: `backup-${randomBytes(12).toString("hex")}`,
  owner: `owner-${randomBytes(12).toString("hex")}`,
  runtime: `runtime-${randomBytes(12).toString("hex")}`,
  sealer: `sealer-${randomBytes(12).toString("hex")}`,
};
const modulePrefixes = ["probe_"];
const granter = `ekk_backup_granter_${instance}`;
const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);

const containers: string[] = [];
let networkCreated = false;
let jobAttached = false;

async function docker(args: readonly string[]): Promise<string> {
  const { stdout } = await run("docker", [...args], { maxBuffer: 64 * 1024 * 1024 });
  return stdout.trim();
}

let container = "";
let host = "";
let port = 5432;
const url = (user: string, password: string, database = databaseName) =>
  `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}`;
const admin = (database = databaseName) => url(adminUser, adminPassword, database);

async function query<T>(target: string, text: string, values: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: target });
  client.on("error", () => undefined);
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** The SQLSTATE a statement fails with, or `ok`. */
async function attempt(client: Client, text: string): Promise<string> {
  try {
    await client.query("SAVEPOINT attempt");
    await client.query(text);
    await client.query("RELEASE SAVEPOINT attempt");
    return "ok";
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT attempt");
    return String((error as { code?: unknown }).code ?? "unknown");
  }
}

async function provision(
  options: { database?: string; backup?: boolean; prefixes?: readonly string[] } = {},
) {
  const database = options.database ?? databaseName;
  await query(
    admin(database),
    createDatabaseProvisioningSql({
      databaseName: database,
      moduleDatabaseSecret: "0123456789abcdef".repeat(4),
      modulePrefixes: options.prefixes ?? modulePrefixes,
      ownerPassword: passwordOf("owner", database),
      runtimePassword: passwordOf("runtime", database),
      sealerPassword: passwordOf("sealer", database),
      ...(options.backup === false ? {} : { backupPassword: passwordOf("backup", database) }),
    }),
  );
}

/** Every role's password in this file is its fixed prefix and its own name, so each is distinct. */
const passwordOf = (role: "owner" | "runtime" | "sealer" | "backup", database = databaseName) =>
  `${passwords[role]}-${databaseRoleNames(database)[role]}`.slice(0, 64);

async function migrate(): Promise<void> {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-backup-role-no-modules-"));
  try {
    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: modules,
        platformVersion: "0.1.0",
      },
    });
    await applyModuleMigrations({
      aggregate,
      database: createPostgresMigrationDatabase(url(roles.owner, passwordOf("owner"))),
      operatorRun: { correlationId: `cli-backup-role-${instance}` },
      privileges: {
        databaseName,
        modulePrefixes,
        ownerRole: roles.owner,
        runtimeRole: roles.runtime,
        sealerRole: roles.sealer,
      },
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
}

const doctor = async (database = databaseName, prefixes = modulePrefixes) => {
  const names = databaseRoleNames(database);
  const [rolesCheck, , privileges] = databaseRoleChecks(
    await readDatabaseRoleDiagnosis(
      url(names.runtime, passwordOf("runtime", database), database),
      {},
    ),
    { migrationCredentialInEnvironment: false, modulePrefixes: prefixes },
  );
  return { privileges, roles: rolesCheck };
};

beforeAll(async () => {
  if (containerized) {
    await docker(["network", "create", ...ciDockerLabel(), network]);
    networkCreated = true;
    await docker(["network", "connect", network, jobContainer]);
    jobAttached = true;
  }
  container = `ekklesia-backup-role-${instance}`;
  await docker([
    "run",
    "-d",
    ...ciDockerLabel(),
    "--name",
    container,
    ...(containerized ? ["--network", network] : ["-p", "127.0.0.1::5432"]),
    "-e",
    `POSTGRES_USER=${adminUser}`,
    "-e",
    `POSTGRES_PASSWORD=${adminPassword}`,
    "-e",
    `POSTGRES_DB=${databaseName}`,
    image,
  ]);
  containers.push(container);
  host = container;
  if (!containerized) {
    const published = await docker(["port", container, "5432"]);
    const match = /^127\.0\.0\.1:(\d+)$/u.exec(published.split("\n")[0]?.trim() ?? "");
    if (!match) throw new Error("The disposable cluster's port is not bound to loopback.");
    host = "127.0.0.1";
    port = Number(match[1]);
  }
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      for (let confirmations = 0; confirmations < 2; confirmations += 1) {
        await query(admin(), "SELECT 1");
        // The entrypoint restarts the server once after initialization: confirm it stays up.
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
      break;
    } catch {
      if (Date.now() > deadline) throw new Error("The disposable cluster did not become ready.");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  await provision();
  await migrate();
  // A module's objects beside Core's: a table, a sequence it owns, a SECURITY INVOKER routine, and
  // a SECURITY DEFINER one, created by the owner as a module migration would, then reconciled.
  await query(
    url(roles.owner, passwordOf("owner")),
    `CREATE TABLE probe_notes (id bigserial PRIMARY KEY, body text NOT NULL);
     INSERT INTO probe_notes (body) VALUES ('kept');
     CREATE FUNCTION probe_count() RETURNS bigint LANGUAGE sql SECURITY INVOKER
       AS 'SELECT count(*) FROM probe_notes';
     CREATE FUNCTION probe_touch() RETURNS void LANGUAGE sql SECURITY DEFINER
       SET search_path = pg_catalog, public
       AS 'INSERT INTO public.probe_notes (body) VALUES (''touched'')';`,
  );
  await provision();
  await assertRestrictedRuntime(url(roles.runtime, passwordOf("runtime")));
}, 240_000);

afterAll(async () => {
  for (const name of containers) {
    await docker(["rm", "-f", "-v", name]).catch(() => undefined);
  }
  if (jobAttached)
    await docker(["network", "disconnect", network, jobContainer]).catch(() => undefined);
  if (networkCreated) await docker(["network", "rm", network]).catch(() => undefined);
});

const backupAs = () => url(roles.backup, passwordOf("backup"));

describe.sequential("the backup role (ADR 0102 §6, slice S1a)", () => {
  it("is provisioned read-only, and Doctor passes it", async () => {
    const [role] = await query<{
      login: boolean;
      inherit: boolean;
      super: boolean;
      bypass: boolean;
    }>(
      admin(),
      `SELECT r.rolcanlogin AS login, r.rolinherit AS inherit, r.rolsuper AS super,
              r.rolbypassrls AS bypass
         FROM pg_catalog.pg_roles AS r WHERE r.rolname = $1`,
      [roles.backup],
    );
    expect(role).toEqual({ bypass: false, inherit: false, login: true, super: false });
    expect(
      await query(
        admin(),
        `SELECT pg_catalog.pg_get_userbyid(m.roleid)::text AS role, m.inherit_option AS inherit,
                m.set_option AS "set", m.admin_option AS admin
           FROM pg_catalog.pg_auth_members AS m
          WHERE m.member = $1::regrole OR m.roleid = $1::regrole`,
        [roles.backup],
      ),
    ).toEqual([{ admin: false, inherit: true, role: "pg_read_all_data", set: false }]);
    const { privileges, roles: rolesCheck } = await doctor();
    expect(rolesCheck).toMatchObject({
      status: "pass",
      summary: "Owner, runtime, sealer, and backup roles separated",
    });
    expect(privileges?.status).toBe("pass");
  });

  it("reads every table, and cannot write one, use a sequence, create anything, switch role, or run a privileged routine", async () => {
    const tables = await query<{ name: string; column: string | null }>(
      admin(),
      `SELECT c.oid::regclass::text AS name,
              -- A column an UPDATE may assign: not an identity or a generated one, which refuse
              -- assignment before any privilege is checked.
              (SELECT quote_ident(a.attname) FROM pg_catalog.pg_attribute AS a
                WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                  AND a.attidentity = '' AND a.attgenerated = ''
                ORDER BY a.attnum LIMIT 1) AS column
         FROM pg_catalog.pg_class AS c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') ORDER BY 1`,
    );
    const sequences = await query<{ name: string }>(
      admin(),
      `SELECT c.oid::regclass::text AS name FROM pg_catalog.pg_class AS c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S' ORDER BY 1`,
    );
    const definers = await query<{ call: string; trigger: boolean; executable: boolean }>(
      admin(),
      `SELECT format('SELECT %s(%s)', p.oid::regproc,
                     (SELECT coalesce(string_agg('NULL::' || t::regtype::text, ', '), '')
                        FROM unnest(p.proargtypes) AS t)) AS call,
              p.prorettype = 'pg_catalog.trigger'::regtype AS trigger,
              pg_catalog.has_function_privilege($1, p.oid, 'EXECUTE') AS executable
         FROM pg_catalog.pg_proc AS p
        WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.prokind = 'f'
        ORDER BY 1`,
      [roles.backup],
    );
    expect(tables.length).toBeGreaterThan(20);
    expect(sequences.map((entry) => entry.name)).toContain("probe_notes_id_seq");
    expect(definers.map((entry) => entry.call)).toContain("SELECT probe_touch()");
    // No privileged routine, Core's or the module's, is executable by it, by the catalogs.
    expect(definers.filter((entry) => entry.executable)).toEqual([]);

    const client = new Client({ connectionString: backupAs() });
    client.on("error", () => undefined);
    await client.connect();
    try {
      await client.query("BEGIN");
      const outcomes: Record<string, string> = {};
      for (const table of tables) {
        outcomes[`select ${table.name}`] = await attempt(
          client,
          `SELECT 1 FROM ${table.name} LIMIT 1`,
        );
        outcomes[`insert ${table.name}`] = await attempt(
          client,
          `INSERT INTO ${table.name} DEFAULT VALUES`,
        );
        if (table.column !== null) {
          outcomes[`update ${table.name}`] = await attempt(
            client,
            `UPDATE ${table.name} SET ${table.column} = ${table.column} WHERE false`,
          );
        }
        outcomes[`delete ${table.name}`] = await attempt(
          client,
          `DELETE FROM ${table.name} WHERE false`,
        );
        outcomes[`truncate ${table.name}`] = await attempt(client, `TRUNCATE ${table.name}`);
      }
      for (const sequence of sequences) {
        outcomes[`nextval ${sequence.name}`] = await attempt(
          client,
          `SELECT nextval('${sequence.name}')`,
        );
        outcomes[`setval ${sequence.name}`] = await attempt(
          client,
          `SELECT setval('${sequence.name}', 1)`,
        );
      }
      for (const definer of definers.filter((entry) => !entry.trigger)) {
        outcomes[definer.call] = await attempt(client, definer.call);
      }
      outcomes["invoker module routine"] = await attempt(client, "SELECT probe_count()");
      outcomes["temporary table"] = await attempt(client, "CREATE TEMP TABLE scratch (v int)");
      outcomes["table in public"] = await attempt(client, "CREATE TABLE public.scratch (v int)");
      outcomes.schema = await attempt(client, "CREATE SCHEMA scratch");
      outcomes.function = await attempt(
        client,
        "CREATE FUNCTION public.scratch() RETURNS int LANGUAGE sql AS 'SELECT 1'",
      );
      outcomes["set role pg_read_all_data"] = await attempt(client, "SET ROLE pg_read_all_data");
      outcomes["set role runtime"] = await attempt(client, `SET ROLE "${roles.runtime}"`);
      outcomes["set session authorization"] = await attempt(
        client,
        `SET SESSION AUTHORIZATION "${roles.runtime}"`,
      );
      await client.query("ROLLBACK");

      for (const [action, outcome] of Object.entries(outcomes)) {
        if (action.startsWith("select ")) {
          expect(outcome, action).toBe("ok");
        } else {
          // 42501 insufficient_privilege, whatever the statement.
          expect(outcome, action).toBe("42501");
        }
      }
    } finally {
      await client.end().catch(() => undefined);
    }
    expect(await query(admin(), "SELECT body FROM probe_notes ORDER BY id")).toEqual([
      { body: "kept" },
    ]);
  });

  it("is enough for pg_dump, which never reads around row-level security", async () => {
    const dump = await docker([
      "exec",
      "-e",
      `PGPASSWORD=${passwordOf("backup")}`,
      container,
      "sh",
      "-c",
      `pg_dump -h 127.0.0.1 -U ${roles.backup} -d ${databaseName} -Fp --data-only -t probe_notes -t ekklesia_core_installation`,
    ]);
    expect(dump).toContain("COPY public.probe_notes");
    expect(dump).toContain("kept");
    expect(dump).toContain("COPY public.ekklesia_core_installation");
    // A table with row-level security: pg_dump refuses as a role that does not bypass it, loudly.
    await query(
      url(roles.owner, passwordOf("owner")),
      `CREATE TABLE probe_private (v int);
       ALTER TABLE probe_private ENABLE ROW LEVEL SECURITY;
       CREATE POLICY probe_private_none ON probe_private USING (false);`,
    );
    try {
      const refused = await run("docker", [
        "exec",
        "-e",
        `PGPASSWORD=${passwordOf("backup")}`,
        container,
        "pg_dump",
        "-h",
        "127.0.0.1",
        "-U",
        roles.backup,
        "-d",
        databaseName,
        "-t",
        "probe_private",
      ]).catch((error: { code?: number; stderr?: string }) => error);
      expect((refused as { code?: number }).code).not.toBe(0);
      expect(String((refused as { stderr?: string }).stderr)).toMatch(/row-level security/u);
    } finally {
      await query(url(roles.owner, passwordOf("owner")), "DROP TABLE probe_private");
    }
  });

  it("dumps the whole database, which restores as the owner the way deploy/README.md says", async () => {
    // A full custom-format dump, as the backup role: everything S6's backups will take.
    await docker([
      "exec",
      "-e",
      `PGPASSWORD=${passwordOf("backup")}`,
      container,
      "pg_dump",
      "-h",
      "127.0.0.1",
      "-U",
      roles.backup,
      "-d",
      databaseName,
      "-Fc",
      "-f",
      "/tmp/backup-role.dump",
    ]);
    // deploy/README.md, *Backups*: provision, restore as the owner with --no-owner
    // --no-privileges into an empty UTF-8 database, then provision again.
    const restored = `${databaseName}_restored`;
    const names = databaseRoleNames(restored);
    await query(admin(), `CREATE DATABASE "${restored}" TEMPLATE template0 ENCODING 'UTF8'`);
    try {
      await provision({ database: restored });
      await docker([
        "exec",
        "-e",
        `PGPASSWORD=${passwordOf("owner", restored)}`,
        container,
        "pg_restore",
        "-h",
        "127.0.0.1",
        "-U",
        names.owner,
        "-d",
        restored,
        "--no-owner",
        "--no-privileges",
        "--exit-on-error",
        "/tmp/backup-role.dump",
      ]);
      await provision({ database: restored });
      const digest = (database: string) =>
        query<{ tables: number; migrations: string; notes: string; installation: string }>(
          admin(database),
          `SELECT (SELECT count(*)::int FROM pg_catalog.pg_class
                    WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')) AS tables,
                  (SELECT md5(string_agg(identity || ':' || checksum, ',' ORDER BY applied_order))
                     FROM ekklesia_core_migrations) AS migrations,
                  (SELECT string_agg(body, ',' ORDER BY id) FROM probe_notes) AS notes,
                  (SELECT installation_id::text FROM ekklesia_core_installation) AS installation`,
        );
      expect(await digest(restored)).toEqual(await digest(databaseName));
    } finally {
      await query(admin(), `DROP DATABASE IF EXISTS "${restored}" WITH (FORCE)`);
      await query(
        admin(),
        `DROP ROLE IF EXISTS "${names.runtime}", "${names.sealer}", "${names.backup}", "${names.owner}"`,
      );
    }
  });

  it("records what PostgreSQL grants every role that can connect, the backup role included", async () => {
    // Not table, sequence, schema or routine privileges: what any role with CONNECT may do. Kept as
    // known outcomes, so a change in them is seen (the runtime role can do each of these too).
    const client = new Client({ connectionString: backupAs() });
    client.on("error", () => undefined);
    await client.connect();
    try {
      await client.query("BEGIN");
      // A large object: PostgreSQL lets any role create one.
      const largeObject = await attempt(client, "SELECT lo_from_bytea(0, '\\x00'::bytea)");
      // An advisory lock, in the namespace the audit worker's claims use: holding it delays the
      // worker's claim (Doctor's audit.worker and audit.sealing report a stall), and changes no data.
      const advisory = await attempt(
        client,
        `SELECT pg_try_advisory_xact_lock(${SECURITY_AUDIT_CHECKPOINTER_LOCK_NAMESPACE}, ${SECURITY_AUDIT_CHECKPOINTER_LOCK_KEY})`,
      );
      // A notification on any channel.
      const notify = await attempt(client, "NOTIFY probe_channel, 'hello'");
      await client.query("ROLLBACK");
      expect({ advisory, largeObject, notify }).toEqual({
        advisory: "ok",
        largeObject: "ok",
        notify: "ok",
      });
    } finally {
      await client.end().catch(() => undefined);
    }
  });

  it("fails Doctor for every unsafe variation, each found from the catalogs, and provisioning again repairs it", async () => {
    const tamperings: readonly { sql: string; expect: string; undo?: string }[] = [
      {
        expect: `The backup role may INSERT on table ekklesia_core_installation`,
        sql: `GRANT INSERT ON ekklesia_core_installation TO "${roles.backup}"`,
      },
      {
        expect: "The backup role is a member of pg_write_all_data",
        sql: `GRANT pg_write_all_data TO "${roles.backup}"`,
      },
      {
        expect: "settable (SET ROLE)",
        sql: `REVOKE pg_read_all_data FROM "${roles.backup}"; GRANT pg_read_all_data TO "${roles.backup}" WITH INHERIT TRUE, SET TRUE`,
      },
      {
        expect: "The backup role has BYPASSRLS.",
        sql: `ALTER ROLE "${roles.backup}" BYPASSRLS`,
      },
      {
        expect: "The backup role may EXECUTE (SECURITY DEFINER) on routine probe_touch()",
        sql: "GRANT EXECUTE ON FUNCTION probe_touch() TO PUBLIC",
      },
      {
        expect: "default-privilege entr",
        sql: `ALTER DEFAULT PRIVILEGES FOR ROLE "${roles.owner}" IN SCHEMA public GRANT SELECT ON TABLES TO "${roles.backup}"`,
        undo: `ALTER DEFAULT PRIVILEGES FOR ROLE "${roles.owner}" IN SCHEMA public REVOKE SELECT ON TABLES FROM "${roles.backup}"`,
      },
      {
        expect: "The backup role owns 1 object(s)",
        sql: `CREATE TABLE probe_owned (v int); ALTER TABLE probe_owned OWNER TO "${roles.backup}"`,
        undo: "DROP TABLE IF EXISTS probe_owned",
      },
      {
        expect: `${roles.runtime} is a member of the backup role`,
        sql: `GRANT "${roles.backup}" TO "${roles.runtime}"`,
      },
      {
        // A second grant of the same membership, from another grantor, settable: a safe grant
        // beside it must not hide it.
        expect: `granted by ${granter} must be inherited and neither settable nor grantable`,
        sql: `GRANT pg_read_all_data TO "${roles.backup}" WITH INHERIT TRUE, SET TRUE GRANTED BY "${granter}"`,
      },
      {
        // What any role that can connect may make: Doctor counts what it owns.
        expect: "The backup role owns 1 object(s)",
        sql: `DO $probe$ DECLARE made oid; BEGIN made := lo_from_bytea(0, '\\x00'::bytea);
              EXECUTE format('ALTER LARGE OBJECT %s OWNER TO %I', made, '${roles.backup}'); END $probe$`,
        undo: `SELECT lo_unlink(oid) FROM pg_catalog.pg_largeobject_metadata WHERE lomowner = '${roles.backup}'::regrole`,
      },
    ];
    await query(
      admin(),
      `CREATE ROLE "${granter}" NOLOGIN; GRANT pg_read_all_data TO "${granter}" WITH ADMIN TRUE`,
    );
    for (const tampering of tamperings) {
      await query(admin(), tampering.sql);
      const { roles: check } = await doctor();
      expect(check?.status, tampering.sql).toBe("failure");
      expect(check?.details.join(" "), tampering.sql).toContain(tampering.expect);
      if (tampering.undo !== undefined) await query(admin(), tampering.undo);
      await provision();
      expect((await doctor()).roles?.status, `after repairing: ${tampering.sql}`).toBe("pass");
    }
    await query(admin(), `DROP ROLE "${granter}"`);
  });

  it("the second grant is real: with it the backup role can SET ROLE pg_read_all_data", async () => {
    await query(
      admin(),
      `CREATE ROLE "${granter}" NOLOGIN; GRANT pg_read_all_data TO "${granter}" WITH ADMIN TRUE;
       GRANT pg_read_all_data TO "${roles.backup}" WITH INHERIT TRUE, SET TRUE GRANTED BY "${granter}"`,
    );
    try {
      const client = new Client({ connectionString: backupAs() });
      client.on("error", () => undefined);
      await client.connect();
      try {
        await client.query("SET ROLE pg_read_all_data");
        expect((await client.query("SELECT current_user AS who")).rows).toEqual([
          { who: "pg_read_all_data" },
        ]);
      } finally {
        await client.end().catch(() => undefined);
      }
    } finally {
      await provision();
      await query(admin(), `DROP ROLE "${granter}"`);
    }
    expect((await doctor()).roles?.status).toBe("pass");
  });

  describe("large objects, which pg_read_all_data does not cover", () => {
    const made = async (grant?: string): Promise<number> => {
      const [row] = await query<{ oid: number }>(
        admin(),
        `SELECT lo_from_bytea(0, convert_to('large object content', 'UTF8'))::int AS oid`,
      );
      const oid = row?.oid as number;
      await query(admin(), `ALTER LARGE OBJECT ${oid} OWNER TO "${roles.owner}"`);
      if (grant !== undefined) {
        await query(admin(), `GRANT ${grant} ON LARGE OBJECT ${oid} TO "${roles.backup}"`);
      }
      return oid;
    };
    const unlinkAll = () =>
      query(admin(), "SELECT lo_unlink(oid) FROM pg_catalog.pg_largeobject_metadata");

    it("fails Doctor for one it may write, owned by another role, and it can write it", async () => {
      const oid = await made("SELECT, UPDATE");
      try {
        await query(backupAs(), `SELECT lo_put(${oid}, 0, convert_to('X', 'UTF8'))`);
        expect(
          await query(admin(), `SELECT convert_from(lo_get(${oid}), 'UTF8') AS content`),
        ).toEqual([{ content: "Xarge object content" }]);
        const { roles: check } = await doctor();
        expect(check?.status).toBe("failure");
        expect(check?.details.join(" ")).toContain(
          `The backup role may UPDATE on large object ${oid}.`,
        );
      } finally {
        await unlinkAll();
      }
      expect((await doctor()).roles?.status).toBe("pass");
    });

    it("fails Doctor for one it cannot read, and pg_dump as it fails loudly rather than leave it out", async () => {
      const oid = await made();
      try {
        const { roles: check } = await doctor();
        expect(check?.status).toBe("failure");
        expect(check?.details.join(" ")).toContain(
          "1 large object(s) exist that the backup role cannot read",
        );
        const dumped = await run("docker", [
          "exec",
          "-e",
          `PGPASSWORD=${passwordOf("backup")}`,
          container,
          "pg_dump",
          "-h",
          "127.0.0.1",
          "-U",
          roles.backup,
          "-d",
          databaseName,
          "-Fc",
          "-f",
          "/tmp/backup-role-lo.dump",
        ]).catch((error: { code?: number; stderr?: string }) => error);
        expect((dumped as { code?: number }).code).not.toBe(0);
        expect(String((dumped as { stderr?: string }).stderr)).toContain(
          `permission denied for large object ${oid}`,
        );
      } finally {
        await unlinkAll();
      }
      expect((await doctor()).roles?.status).toBe("pass");
    });

    it("fails Doctor while lo_compat_privileges turns every large-object check off", async () => {
      await query(admin(), `ALTER DATABASE "${databaseName}" SET lo_compat_privileges = on`);
      try {
        const { roles: check } = await doctor();
        expect(check?.status).toBe("failure");
        expect(check?.details.join(" ")).toContain("lo_compat_privileges");
      } finally {
        await query(admin(), `ALTER DATABASE "${databaseName}" RESET lo_compat_privileges`);
      }
      expect((await doctor()).roles?.status).toBe("pass");
    });
  });

  it("is optional for an installation made before it, and provisioning without its credential keeps its password", async () => {
    const legacy = `${databaseName}_legacy`;
    const names = databaseRoleNames(legacy);
    await query(admin(), `CREATE DATABASE "${legacy}" TEMPLATE template0`);
    try {
      await provision({ backup: false, database: legacy, prefixes: [] });
      expect(
        await query(admin(), "SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1", [
          names.backup,
        ]),
      ).toEqual([]);
      expect((await doctor(legacy, [])).roles).toMatchObject({
        status: "warning",
        summary: "No backup role",
      });

      // Given the credential, provisioning creates it.
      await provision({ database: legacy, prefixes: [] });
      expect((await doctor(legacy, [])).roles?.status).toBe("pass");

      // Without it again, an existing backup role is kept, its password untouched, and its shape
      // restored: a membership added meanwhile is removed.
      await query(admin(legacy), `GRANT pg_write_all_data TO "${names.backup}"`);
      await provision({ backup: false, database: legacy, prefixes: [] });
      expect(
        await query(url(names.backup, passwordOf("backup", legacy), legacy), "SELECT 1 AS one"),
      ).toEqual([{ one: 1 }]);
      expect((await doctor(legacy, [])).roles?.status).toBe("pass");
    } finally {
      await query(admin(), `DROP DATABASE IF EXISTS "${legacy}" WITH (FORCE)`);
      await query(
        admin(),
        `DROP ROLE IF EXISTS "${names.runtime}", "${names.sealer}", "${names.backup}", "${names.owner}"`,
      );
    }
  });
});
