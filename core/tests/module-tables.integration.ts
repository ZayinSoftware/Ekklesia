import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDatabaseProvisioningSql,
  databaseRoleMarker,
  moduleTablesRoleName,
} from "../src/database/index.js";

/**
 * `deploy/scripts/module-tables.sh` (ADR 0143 §5, §6) on a real PostgreSQL: every module's tables copied
 * before a change and put back, exactly, with every kind of object a module may own, beside Core's.
 * What it leaves is compared with what was there by dumping the whole database before and after.
 *
 * The script reaches the `postgres` service through Docker Compose, as an installation does, so this
 * suite starts a disposable project of its own, with no published port.
 */

const run = promisify(execFile);
const image = "postgres:18.4-alpine3.24";
const project = `ekklesia-module-tables-${randomBytes(4).toString("hex")}`;
const script = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../deploy/scripts/module-tables.sh",
);
const sha = (letter: string) => letter.repeat(64);

let root = "";
let compose: string[] = [];

/** A statement as the bootstrap superuser, over the container's socket. */
async function psql(sql: string): Promise<string> {
  const { stdout } = await run(
    "docker",
    [
      "compose",
      ...compose,
      "exec",
      "-T",
      "postgres",
      ...["psql", "-U", "boot", "-d", "church", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-c", sql],
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  return stdout.trim();
}

/** Everything in the database, but how far the history's own numbering has got. */
async function everything(): Promise<string> {
  const { stdout } = await run(
    "docker",
    [
      ...["compose", ...compose, "exec", "-T", "postgres"],
      ...["pg_dump", "-U", "boot", "-d", "church", "--restrict-key=test"],
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  return stdout.replace(/^.*ekklesia_core_migrations_applied_order_seq', \d+.*$/mu, "");
}

async function moduleTables(
  ...args: readonly string[]
): Promise<{ readonly status: number; readonly output: string }> {
  try {
    const { stdout, stderr } = await run("bash", [script, ...args, ...compose]);
    return { output: `${stdout}${stderr}`.trim(), status: 0 };
  } catch (error) {
    const failed = error as { code: number; stderr: string; stdout: string };
    return { output: `${failed.stdout}${failed.stderr}`.trim(), status: failed.code };
  }
}

/** What there is before any module was installed. */
const CORE = `
CREATE ROLE church_owner LOGIN;
CREATE ROLE church_runtime;
CREATE ROLE church_sealer;
ALTER SCHEMA public OWNER TO church_owner;
SET ROLE church_owner;
CREATE TABLE ekklesia_core_migrations (applied_order bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, identity text NOT NULL UNIQUE, module_id text NOT NULL, checksum text NOT NULL);
CREATE TABLE "user" (id text PRIMARY KEY);
CREATE FUNCTION ekklesia_core_touch() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
REVOKE ALL ON FUNCTION ekklesia_core_touch() FROM PUBLIC;
GRANT SELECT ON "user" TO church_runtime;
CREATE TYPE ekklesia_core_kind AS ENUM ('a','b');
INSERT INTO "user" VALUES ('u1');`;

const MODULES = `
SET ROLE church_owner;
INSERT INTO ekklesia_core_migrations(identity,module_id,checksum) VALUES ('people:0000_initial','people',repeat('a',64)),('roster:0000_initial','roster',repeat('b',64)),('calendar:0000_initial','calendar',repeat('c',64));
CREATE TABLE calendar_events (id int PRIMARY KEY, title text);
INSERT INTO calendar_events VALUES (1,'Sunday');
CREATE TABLE roster_items (id serial PRIMARY KEY, body text);
INSERT INTO roster_items(body) VALUES ('kept');
CREATE TYPE people_mood AS ENUM ('calm','glad');
CREATE DOMAIN people_code AS text CHECK (VALUE ~ '^[a-z]+$');
CREATE TYPE people_pair AS (l int, r int);
CREATE FUNCTION people_code_default() RETURNS text LANGUAGE sql AS $fn$SELECT 'abc'::text$fn$;
CREATE TABLE people_members (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL, mood people_mood DEFAULT 'calm', code people_code DEFAULT people_code_default(), moods people_mood[] , pair people_pair, leader bigint REFERENCES people_members(id), group_id int, data bytea, CONSTRAINT people_members_name CHECK (length(name)>0));
CREATE TABLE people_groups (id serial PRIMARY KEY, "Odd ""Name" text, owner bigint REFERENCES people_members(id));
ALTER TABLE people_members ADD FOREIGN KEY (group_id) REFERENCES people_groups(id);
CREATE SEQUENCE people_tickets START 100;
SELECT nextval('people_tickets');
CREATE INDEX odd_index_name ON people_members (lower(name)) WHERE leader IS NULL;
CREATE UNIQUE INDEX people_members_name_u ON people_members(name);
CREATE FUNCTION people_touch(m people_members) RETURNS int LANGUAGE sql AS 'SELECT 1';
CREATE FUNCTION people_trigger() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN NEW.name := NEW.name; RETURN NEW; END';
CREATE TRIGGER people_t BEFORE UPDATE ON people_members FOR EACH ROW EXECUTE FUNCTION people_trigger();
CREATE VIEW people_view WITH (security_invoker) AS SELECT m.id, g."Odd ""Name" FROM people_members m LEFT JOIN people_groups g ON g.id=m.group_id;
GRANT SELECT, INSERT, UPDATE, DELETE ON people_members, people_groups, calendar_events TO church_runtime;
GRANT USAGE, SELECT ON SEQUENCE people_tickets TO church_runtime;
GRANT UPDATE (body) ON roster_items TO church_sealer;
REVOKE ALL ON FUNCTION people_touch(people_members), people_trigger() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION people_touch(people_members) TO church_runtime;
REVOKE ALL ON TYPE people_mood FROM PUBLIC;
COMMENT ON FUNCTION people_code_default() IS 'a default';
COMMENT ON TYPE people_mood IS 'how they are';
COMMENT ON TABLE people_members IS 'who';
COMMENT ON COLUMN people_members.name IS 'what they are called';
INSERT INTO people_groups("Odd ""Name") VALUES ('x'),('y');
INSERT INTO people_members(name,leader,group_id,moods,pair,data) SELECT 'm'||i, CASE WHEN i>1 THEN 1 END, 1+(i%2), ARRAY['glad']::people_mood[], ROW(i,i)::people_pair, sha256(i::text::bytea) FROM generate_series(1,5000) i;`;

/** An update that changes what its module had in every way a migration may, and what every module wrote
 * as it started with it. */
const UPDATE = `
SET ROLE church_owner;
BEGIN;
ALTER TABLE people_members DROP COLUMN pair;
DROP TYPE people_pair;
DROP VIEW people_view;
ALTER TABLE people_members ADD COLUMN email text;
UPDATE people_members SET name=upper(name), email='x';
DELETE FROM people_groups WHERE id NOT IN (SELECT group_id FROM people_members);
CREATE TABLE people_new (id int PRIMARY KEY, m bigint REFERENCES people_members(id));
CREATE FUNCTION people_new_f() RETURNS int LANGUAGE sql AS 'SELECT 2';
SELECT nextval('people_tickets');
INSERT INTO ekklesia_core_migrations(identity,module_id,checksum) VALUES ('people:0001_email','people',repeat('d',64));
UPDATE calendar_events SET title = 'Withdrawn';
DELETE FROM roster_items;
COMMIT;`;

describe.sequential("the modules' tables, copied and put back (ADR 0143 §6)", () => {
  let before = "";
  /** What the first module's installation, undone, left of an installation without any. */
  let first = { after: "", before: "", kept: { output: "", status: 1 } };

  const directory = async (name: string) => {
    const made = path.join(root, name);
    await mkdir(made);
    return made;
  };
  const owner = ["church_owner", "church"] as const;
  const keep = (to: string) => moduleTables("keep", to, ...owner);
  const putBack = (from: string) => moduleTables("put-back", from, ...owner);

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "ekklesia-module-tables-"));
    const label = process.env.EKKLESIA_TEST_CI_LABEL ?? "";
    const file = path.join(root, "compose.yaml");
    await writeFile(
      file,
      JSON.stringify({
        networks: { default: label === "" ? {} : { labels: [label] } },
        services: {
          postgres: {
            environment: {
              POSTGRES_DB: "church",
              POSTGRES_HOST_AUTH_METHOD: "reject",
              POSTGRES_INITDB_ARGS: "--auth-local=trust",
              POSTGRES_PASSWORD: randomBytes(12).toString("hex"),
              POSTGRES_USER: "boot",
            },
            healthcheck: {
              interval: "1s",
              retries: 60,
              test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U boot -d church"],
            },
            image,
            ...(label === "" ? {} : { labels: [label] }),
            tmpfs: ["/var/lib/postgresql"],
          },
        },
      }),
    );
    compose = ["--project-name", project, "--file", file];
    await run("docker", ["compose", ...compose, "up", "--detach", "--wait"]);
    await psql(CORE);
    const none = await directory("none");
    first = { ...first, before: await everything(), kept: await keep(none) };
    await psql(MODULES);
    // Undone, with every module of the seed taken as installed by the change.
    await putBack(none);
    first = { ...first, after: await everything() };
    await psql(MODULES);
    before = await everything();
  }, 120_000);

  afterAll(async () => {
    await run("docker", ["compose", ...compose, "down", "--volumes", "--timeout", "1"]).catch(
      () => undefined,
    );
    await rm(root, { force: true, recursive: true });
  }, 60_000);

  it("copies nothing where no module ever had a table, and leaves nothing of the first one", () => {
    expect(first.kept).toEqual({ output: "Modules' tables copied: 0.", status: 0 });
    expect(first.after).toBe(first.before);
  });

  it("copies the modules' tables alone, and says how large they are", async () => {
    const kept = await directory("alone");
    expect(await keep(kept)).toEqual({ output: "Modules' tables copied: 4.", status: 0 });
    const list = await readFile(path.join(kept, "list"), "utf8");
    for (const table of ["people_members", "roster_items", "calendar_events"]) {
      expect(list).toContain(`TABLE DATA public ${table} `);
    }
    expect(list).toMatch(/TYPE public people_mood/u);
    expect(list).not.toMatch(/ekklesia_core|public user /u);
    expect((await stat(path.join(kept, "copy"))).mode & 0o077).toBe(0);
    const copy = await readFile(path.join(kept, "copy"));
    expect(copy.includes("ekklesia_core_migrations")).toBe(false);
    const { output } = await moduleTables("size");
    expect(Number(output)).toBeGreaterThan(100_000);
  }, 60_000);

  it("puts back exactly what a change changed, in every module, and nothing else", async () => {
    const kept = await directory("exactly");
    expect((await keep(kept)).status).toBe(0);
    await psql("ALTER TYPE people_mood ADD VALUE 'sad'");
    await psql(UPDATE);
    expect(await everything()).not.toBe(before);
    // Twice, as after an interruption.
    for (const _attempt of [1, 2]) {
      expect(await putBack(kept)).toEqual({
        output: "The modules' tables are as they were before the change.",
        status: 0,
      });
      expect(await everything()).toBe(before);
    }
  }, 60_000);

  it("takes out of the history only what was applied since the copy, whatever was applied before it", async () => {
    const earlier = await directory("earlier");
    expect((await keep(earlier)).status).toBe(0);
    // Applied by somebody else before the change, though the change would have applied it too.
    await psql(UPDATE);
    const updated = await everything();
    const kept = await directory("since");
    expect((await keep(kept)).status).toBe(0);
    expect((await readFile(path.join(kept, "history"), "utf8")).split("\n")).toEqual([
      `calendar:0000_initial@${sha("c")}`,
      `people:0000_initial@${sha("a")}`,
      `people:0001_email@${sha("d")}`,
      `roster:0000_initial@${sha("b")}`,
      "",
    ]);
    // The change got no further.
    expect((await putBack(kept)).status).toBe(0);
    expect(await everything()).toBe(updated);
    // It got further, in another module too.
    await psql(`SET ROLE church_owner;
      ALTER TABLE people_members ADD COLUMN phone text;
      ALTER TABLE calendar_events ADD COLUMN place text;
      INSERT INTO ekklesia_core_migrations (identity, module_id, checksum) VALUES
        ('people:0002_phone', 'people', '${sha("e")}'), ('calendar:0001_place', 'calendar', '${sha("f")}');`);
    expect((await putBack(kept)).status).toBe(0);
    expect(await everything()).toBe(updated);
    expect((await putBack(earlier)).status).toBe(0);
    expect(await everything()).toBe(before);
  }, 60_000);

  it("changes nothing when the history lost something that was applied before the change", async () => {
    const kept = await directory("lost");
    expect((await keep(kept)).status).toBe(0);
    const calendar = (checksum: string) =>
      psql(
        `UPDATE ekklesia_core_migrations SET checksum = '${checksum}' WHERE identity = 'calendar:0000_initial'`,
      );
    await calendar(sha("9"));
    const lost = await everything();
    const refused = await putBack(kept);
    expect(refused.status).not.toBe(0);
    expect(refused.output).toContain("the history is not what it was before the change");
    expect(await everything()).toBe(lost);
    await calendar(sha("c"));
    // Without what was kept of the history, nothing is known to be the change's.
    await rm(path.join(kept, "history"));
    expect((await putBack(kept)).status).toBe(1);
  }, 60_000);

  it("puts back what modules wrote as they started, without a migration, however often it is asked", async () => {
    const kept = await directory("started");
    expect((await keep(kept)).status).toBe(0);
    for (const _attempt of [1, 2]) {
      await psql(`UPDATE people_members SET name = upper(name), code = 'xyz';
        DELETE FROM people_groups WHERE id NOT IN (SELECT group_id FROM people_members);
        UPDATE calendar_events SET title = 'Withdrawn';
        SELECT nextval('people_tickets');`);
      expect(await everything()).not.toBe(before);
      expect(await putBack(kept)).toEqual({
        output: "The modules' tables are as they were before the change.",
        status: 0,
      });
      expect(await everything()).toBe(before);
    }
  }, 60_000);

  it("takes away what the first migrations of a module without tables made", async () => {
    const kept = await directory("first");
    expect((await keep(kept)).status).toBe(0);
    await psql(`SET ROLE church_owner;
      CREATE TABLE music_songs (id int PRIMARY KEY);
      INSERT INTO ekklesia_core_migrations (identity, module_id, checksum)
        VALUES ('music:0000_initial', 'music', '${sha("e")}');`);
    expect((await putBack(kept)).status).toBe(0);
    expect(await everything()).toBe(before);
  }, 60_000);

  it("changes nothing when something of Core's depends on a module's tables, or the copy is not whole", async () => {
    const kept = await directory("refused");
    expect((await keep(kept)).status).toBe(0);
    await psql(UPDATE);
    await psql(`SET ROLE church_owner;
      CREATE VIEW ekklesia_core_leaders AS SELECT id, name FROM people_members;`);
    const updated = await everything();
    // Known before a change changes anything: there would be no way back.
    const impossible = await keep(await directory("impossible"));
    expect(impossible.status).toBe(1);
    expect(impossible.output).toContain("Nothing was changed.");
    const refused = await putBack(kept);
    expect(refused.status).not.toBe(0);
    expect(refused.output).toContain(
      "something that is no module's depends on what the change changed",
    );
    expect(await everything()).toBe(updated);
    await psql("DROP VIEW ekklesia_core_leaders");

    const whole = await readFile(path.join(kept, "copy"));
    await writeFile(path.join(kept, "copy"), whole.subarray(0, whole.length - 4000));
    expect((await putBack(kept)).status).not.toBe(0);
    expect((await everything()).includes("people_new")).toBe(true);

    await writeFile(path.join(kept, "copy"), whole);
    expect((await putBack(kept)).status).toBe(0);
    expect(await everything()).toBe(before);
  }, 60_000);

  it("puts back tables that belong to their modules, which provisioning then gives them again (ADR 0153 §6)", async () => {
    // Core's roles and tables as provisioning knows them. Calendar was removed since, and left its table.
    await psql(`ALTER TABLE "user" RENAME TO ekklesia_core_user;
      ${(["owner", "runtime", "sealer"] as const)
        .map((role) => `COMMENT ON ROLE church_${role} IS '${databaseRoleMarker("church", role)}';`)
        .join("\n")}`);
    const provision = () =>
      psql(
        createDatabaseProvisioningSql({
          databaseName: "church",
          moduleDatabaseSecret: "0123456789abcdef".repeat(4),
          modulePrefixes: ["people_", "roster_"],
          ownerPassword: "owner-password-0123456789",
          runtimePassword: "runtime-password-0123456789",
          sealerPassword: "sealer-password-0123456789",
        }),
      );
    const owners = async () =>
      (
        await psql(`SELECT relname || ' ' || pg_get_userbyid(relowner) FROM pg_class
          WHERE relname IN ('calendar_events', 'people_members', 'roster_items', 'ekklesia_core_user') ORDER BY 1`)
      ).split("\n");
    await provision();
    const provisioned = await everything();
    const theirs = [
      `calendar_events ${moduleTablesRoleName("church", "calendar")}`,
      "ekklesia_core_user church_owner",
      `people_members ${moduleTablesRoleName("church", "people")}`,
      `roster_items ${moduleTablesRoleName("church", "roster")}`,
    ];
    expect(await owners()).toEqual(theirs);

    const kept = await directory("owned");
    expect(await keep(kept)).toEqual({ output: "Modules' tables copied: 4.", status: 0 });
    // Tried once already, in a transaction that was rolled back.
    expect(await everything()).toBe(provisioned);
    await psql(UPDATE.replace("SET ROLE church_owner;", ""));
    expect((await putBack(kept)).status).toBe(0);
    expect(await owners()).toEqual(theirs.map((row) => `${row.split(" ")[0]} church_owner`));
    await provision();
    expect(await owners()).toEqual(theirs);
    expect(await everything()).toBe(provisioned);
  }, 60_000);
});
