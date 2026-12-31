import {
  ACCOUNT_LOOKUP_MAX_IDENTIFIERS,
  type EkklesiaUserId,
  type ModuleDatabaseQueryable,
  type ModuleId,
  isModuleRelationshipGrantError,
  type PermissionId,
} from "@ekklesia/contracts";
import type { Client, Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { deactivateAccount } from "../src/account/index.js";
import {
  appendSecurityAuditRecordWith,
  SECURITY_AUDIT_TEXT_MAX_LENGTH,
} from "../src/audit/index.js";
import {
  createAuthorizationDrizzleView,
  createModuleRelationshipGrants,
  createRelationshipGrantWriter,
  RELATIONSHIP_GRANT_SOURCE_REF_MAX_LENGTH,
  reconcilePermissionRecords,
  recordInstalledScopeTypes,
} from "../src/authorization/index.js";
import {
  PERMISSION_RECORD_LOCK_TIMEOUT_MS,
  suspendedAmong,
} from "../src/authorization/suspension.js";
import {
  moduleLoginRoleMarker,
  moduleLoginRoleName,
  sqlIdentifier,
} from "../src/database/index.js";
import { createAccountStatusLookup } from "../src/events/account-status.js";
import {
  createModuleDatabaseExecutor,
  runCoreWorkInModuleTransaction,
  runModuleDeliveryTransaction,
} from "../src/modules/index.js";
import {
  connect,
  dropEventInstallations,
  type EventInstallation,
  errorOf,
  eventInstallation,
  insertUser,
  renameUser,
  rows,
} from "./support/event-installation.js";
import { createMarkedLogin, type MarkedLogin } from "./support/module-login.js";
import { adminUrlFor, moduleUrlFor } from "./support/restricted-database.js";

/**
 * Core's part of a module's transaction, as database functions (ADR 0153 §4, migration 0030), on real
 * PostgreSQL. `relationship-grants.integration.ts` and the dispatcher's suites hold what these functions
 * do through Core; this suite holds what only the functions decide:
 *
 * - on a module's own login, which has no right to any of Core's tables, they work, take the module from
 *   the login, and refuse everyone else;
 * - they decide and record exactly as the code they replaced.
 */

const READ = "people.records.read";
const ada = "u_ada";
const sam = "u_sam";
const lee = "u_lee";
const GRANT = "SELECT outcome, grant_id FROM ekklesia_core_module_grant_create($1, $2, $3, $4, $5)";
const GRANT_AS =
  "SELECT outcome, grant_id FROM ekklesia_core_module_grant_create_as($1, $2, $3, $4, $5, $6)";
const REVOKE = "SELECT ekklesia_core_module_grant_revoke($1, $2, $3) AS revoked";
const WAIT = PERMISSION_RECORD_LOCK_TIMEOUT_MS;

let install: EventInstallation;
let admin: Client;
/** The two modules' own logins, as provisioning makes them. */
let people: { readonly role: string; readonly url: string };
let other: typeof people;
let peoplePool: Pool;
const strangers: MarkedLogin[] = [];
const clients: Client[] = [];

async function open(url: string): Promise<Client> {
  const client = await connect(url);
  clients.push(client);
  return client;
}

/** A session of a role that may execute the functions, and is no module's login. */
async function stranger(marker: string): Promise<Client> {
  const created = await createMarkedLogin(install.url, marker);
  strangers.push(created);
  return open(created.url);
}

/** A permission's record, as the startup comparison and a review leave one. */
async function permission(
  id: string,
  input: {
    readonly state?: string | undefined;
    readonly implies?: readonly string[];
    readonly scopes?: readonly string[];
    readonly relationship?: boolean;
  } = {},
): Promise<void> {
  const module = id.split(".")[0] as string;
  const pending = input.state === "pending_review";
  await admin.query(
    `INSERT INTO ekklesia_core_permission_record
       (permission_id, module_id, state, approved_baseline, approved_scopes, approved_implies,
        approved_description, approved_module_version, approved_relationship_grantable,
        pending_baseline, pending_scopes, pending_implies, pending_description, pending_module_version)
     VALUES ($1, $2, $3, 'restricted', $4, $5, 'x', '1.0.0', $6, $7, $8, $8, $9, $9)
     ON CONFLICT (permission_id) DO UPDATE
       SET state = excluded.state, approved_scopes = excluded.approved_scopes,
           approved_implies = excluded.approved_implies,
           approved_relationship_grantable = excluded.approved_relationship_grantable,
           pending_baseline = excluded.pending_baseline, pending_scopes = excluded.pending_scopes,
           pending_implies = excluded.pending_implies,
           pending_description = excluded.pending_description,
           pending_module_version = excluded.pending_module_version`,
    [
      id,
      module,
      input.state ?? "active",
      input.scopes ?? [],
      input.implies ?? [],
      input.relationship ?? true,
      pending ? "restricted" : null,
      pending ? [] : null,
      pending ? "x" : null,
    ],
  );
}

beforeAll(async () => {
  install = await eventInstallation("module_functions", "cluster-default", {
    modules: ["people", "other"],
  });
  admin = await connect(adminUrlFor(install.url));
  for (const id of [ada, sam, lee]) await insertUser(install.runtime, id);
  await install.owner.query("CREATE TABLE people_membership (id text PRIMARY KEY)");
  await install.owner.query("CREATE TABLE other_thing (id text PRIMARY KEY)");
  await permission(READ, { scopes: ["people.team"] });
  await permission("other.things.read");
  await recordInstalledScopeTypes(
    createAuthorizationDrizzleView(install.pool),
    new Set(["people.team"]),
  );
  const loginOf = (moduleId: string) => ({
    role: moduleLoginRoleName(install.name, moduleId),
    url: moduleUrlFor(install.url, moduleId),
  });
  people = loginOf("people");
  other = loginOf("other");
  await install.owner.query(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON people_membership TO ${sqlIdentifier(people.role)};
     GRANT SELECT, INSERT, UPDATE, DELETE ON other_thing TO ${sqlIdentifier(other.role)}`,
  );
  peoplePool = install.modulePool("people");
}, 120_000);

// A login has only so many sessions (ADR 0153 §3).
afterEach(async () => {
  for (const client of clients.splice(0)) await client.end().catch(() => undefined);
});

afterAll(async () => {
  await admin?.end().catch(() => undefined);
  await install?.close();
  await dropEventInstallations();
  for (const created of strangers) await created.drop();
}, 120_000);

const grantsUnder = (sourceRef: string) =>
  rows<{ id: string; user_id: string; created_by_actor_id: string; revoked: boolean }>(
    admin,
    `SELECT id, user_id, created_by_actor_id, revoked_at IS NOT NULL AS revoked
       FROM ekklesia_core_grant WHERE source_ref = $1 ORDER BY created_at`,
    [sourceRef],
  );

const unattributed = async () =>
  (
    await rows<{ n: number }>(
      admin,
      `SELECT count(*)::int AS n FROM ekklesia_core_security_audit
        WHERE action = 'database.change.unattributed'
          AND metadata ->> 'table' = 'ekklesia_core_grant'`,
    )
  )[0]?.n;

describe.sequential("a module's own login (ADR 0153 §4)", () => {
  it("gives and takes back access with the module's own change, together or not at all", async () => {
    const executor = createModuleDatabaseExecutor(peoplePool, { moduleId: "people" as ModuleId });
    const joinTeam = (id: string) => async (tx: ModuleDatabaseQueryable) => {
      await tx.query({ text: "INSERT INTO people_membership (id) VALUES ($1)", values: [id] });
      return runCoreWorkInModuleTransaction(tx, "people" as ModuleId, async (session) => {
        const result = await session.query(GRANT, [ada, READ, "people.team:youth", id, WAIT]);
        return result.rows[0]?.outcome;
      });
    };
    expect(await executor.transaction(joinTeam("m1"))).toBe("created");
    expect(await grantsUnder("people:m1")).toMatchObject([
      { created_by_actor_id: "people", revoked: false, user_id: ada },
    ]);
    // Asked again, it finds the grant and writes nothing.
    const direct = await open(people.url);
    expect(await rows(direct, GRANT, [ada, READ, "people.team:youth", "m1", WAIT])).toMatchObject([
      { outcome: "existing" },
    ]);

    await errorOf(() =>
      executor.transaction(async (tx) => {
        expect(await joinTeam("m2")(tx)).toBe("created");
        throw new Error("the module changed its mind");
      }),
    );
    expect(await rows(direct, "SELECT id FROM people_membership")).toEqual([{ id: "m1" }]);
    expect(await grantsUnder("people:m2")).toEqual([]);

    expect(await rows(direct, REVOKE, ["m1", null, WAIT])).toEqual([{ revoked: 1 }]);
    expect(await grantsUnder("people:m1")).toMatchObject([{ revoked: true }]);
    // The capture triggers run when the module's transaction commits, and accept both records.
    expect(await unattributed()).toBe(0);
  });

  it("can't reach Core's tables, another module's, or the forms that take a module's name", async () => {
    const direct = await open(people.url);
    for (const [text, values] of [
      ["SELECT 1 FROM ekklesia_core_user", []],
      ["SELECT 1 FROM ekklesia_core_grant", []],
      ["SELECT 1 FROM ekklesia_core_permission_record", []],
      ["SELECT 1 FROM ekklesia_core_event_consumer", []],
      ["INSERT INTO ekklesia_core_installed_scope_type VALUES ('people.team2')", []],
      ["SELECT 1 FROM other_thing", []],
      [GRANT_AS, ["other", ada, "other.things.read", null, "x", WAIT]],
      ["SELECT ekklesia_core_module_grant_revoke_as('other', 'x', NULL, 100)", []],
      ["SELECT * FROM ekklesia_core_module_account_status_as('other', '{}')", []],
      ["SELECT ekklesia_core_event_acknowledge(1, 1, 'x', 1, true)", []],
      ["SELECT ekklesia_core_security_audit_append('{}')", []],
      ["SELECT ekklesia_core_module_of_session()", []],
    ] as [string, unknown[]][]) {
      expect((await errorOf(() => direct.query(text, values))).code, text).toBe("42501");
    }
  });

  it("acts as the module its login names: another module's permission and grants are out of reach", async () => {
    const asPeople = await open(people.url);
    const asOther = await open(other.url);
    expect(await rows(asPeople, GRANT, [sam, READ, null, "shared", WAIT])).toMatchObject([
      { outcome: "created" },
    ]);
    // People's permission, asked for by Other, under the reference People used.
    expect(await rows(asOther, GRANT, [sam, READ, null, "shared", WAIT])).toEqual([
      { grant_id: null, outcome: "not-relationship-grantable" },
    ]);
    expect(await rows(asOther, REVOKE, ["shared", null, WAIT])).toEqual([{ revoked: 0 }]);
    expect(await rows(asOther, REVOKE, ["shared", READ, WAIT])).toEqual([{ revoked: 0 }]);
    expect(await grantsUnder("people:shared")).toMatchObject([{ revoked: false }]);
  });

  it("refuses every session that isn't a module's of this database, and the marker can't be changed", async () => {
    const sessions = [
      // The owner role and a superuser may execute anything of Core's, but neither is a module.
      install.owner,
      admin,
      await stranger("a person's own note"),
      await stranger(`ekklesia database role v1; purpose=runtime; database=${install.name}`),
      await stranger(moduleLoginRoleMarker("another", "people")),
      // A database name that tries to pass for the rest of a marker.
      await stranger(
        `ekklesia database role v1; purpose=runtime; database=x; module=people; database=${install.name}`,
      ),
    ];
    for (const [index, client] of sessions.entries()) {
      for (const [text, values] of [
        [GRANT, [ada, READ, null, "stranger", WAIT]],
        [REVOKE, ["stranger", null, WAIT]],
        ["SELECT * FROM ekklesia_core_module_account_status($1)", [[ada]]],
        ["SELECT ekklesia_core_module_event_acknowledge(1, 1, 'x', 1)", []],
        ["SELECT ekklesia_core_module_event_replay_acknowledge(1, 1, 'x', 1)", []],
        ["SELECT ekklesia_core_module_event_reconcile_fence(1, 1, 1, NULL, false)", []],
      ] as [string, unknown[]][]) {
        const error = await errorOf(() => client.query(text, values));
        expect([index, error.code, error.message]).toEqual([
          index,
          "42501",
          "ekklesia module functions: this session is not signed in as a module",
        ]);
      }
    }
    // The runtime role may not execute them at all.
    expect(
      (await errorOf(() => install.runtime.query(GRANT, [ada, READ, null, "x", WAIT]))).code,
    ).toBe("42501");

    // Neither the login nor the owner role can say that it is another module, and a superuser that acts
    // as a login without opening its session isn't that module.
    const comment = `COMMENT ON ROLE ${sqlIdentifier(people.role)} IS 'x'`;
    const direct = await open(people.url);
    expect((await errorOf(() => direct.query(comment))).code).toBe("42501");
    expect((await errorOf(() => install.owner.query(comment))).code).toBe("42501");
    expect((await errorOf(() => direct.query(`SET ROLE ${sqlIdentifier(other.role)}`))).code).toBe(
      "42501",
    );
    await admin.query("BEGIN");
    await admin.query(`SET LOCAL ROLE ${sqlIdentifier(people.role)}`);
    expect((await errorOf(() => admin.query(REVOKE, ["x", null, WAIT]))).code).toBe("42501");
    await admin.query("ROLLBACK");
  });

  it("answers the same as the form that takes the module's id, for each outcome", async () => {
    await permission("people.records.hidden", { relationship: false });
    await permission("people.records.asleep", { state: "dormant" });
    await permission("people.records.leads", { implies: ["people.records.asleep"] });
    await permission("people.records.far", { scopes: ["people.team", "gone.place"] });
    const direct = await open(people.url);
    const outcomes: string[] = [];
    for (const [account, wanted, scope] of [
      [lee, READ, null],
      [lee, READ, "people.team:a"],
      [lee, "people.records.hidden", null],
      [lee, "people.records.unknown", null],
      [lee, "other.things.read", null],
      [lee, "core.authorization.grants.manage", null],
      [lee, "people.records.asleep", null],
      [lee, "people.records.leads", null],
      [lee, READ, "people.team"],
      [lee, READ, "people.team:"],
      [lee, READ, ":a"],
      [lee, READ, "people.room:a"],
      [lee, READ, `people.team:${"x".repeat(200)}`],
      // Approved for this permission, but no installed module owns the type any more.
      [lee, "people.records.far", "gone.place:a"],
      ["u_nobody", READ, null],
    ] as const) {
      const values = [account, wanted, scope, "same", WAIT];
      const answer = async (client: Client, text: string, given: unknown[]) => {
        await client.query("BEGIN");
        const [row] = await rows<{ outcome: string; grant_id: string | null }>(client, text, given);
        await client.query("ROLLBACK");
        return row;
      };
      const own = await answer(direct, GRANT, values);
      const named = await answer(install.owner, GRANT_AS, ["people", ...values]);
      expect([wanted, scope, named?.outcome]).toEqual([wanted, scope, own?.outcome]);
      expect(own?.grant_id === null).toBe(own?.outcome !== "created");
      outcomes.push(own?.outcome as string);
    }
    expect(outcomes).toEqual([
      "created",
      "created",
      "not-relationship-grantable",
      "not-relationship-grantable",
      "not-relationship-grantable",
      "not-relationship-grantable",
      "permission-suspended",
      "permission-suspended",
      "scope-not-accepted",
      "scope-not-accepted",
      "scope-not-accepted",
      "scope-not-accepted",
      "scope-not-accepted",
      "scope-not-accepted",
      "account-not-found",
    ]);
  });

  it("refuses arguments outside the contract, a longer wait than Core's, and any other isolation", async () => {
    const direct = await open(people.url);
    const invalid: [string, unknown[]][] = [
      ...[
        null,
        "",
        " x",
        "x ",
        "a\nb",
        "a\u0085b",
        "x".repeat(RELATIONSHIP_GRANT_SOURCE_REF_MAX_LENGTH + 1),
      ].flatMap((ref): [string, unknown[]][] => [
        [GRANT, [ada, READ, null, ref, WAIT]],
        [REVOKE, [ref, null, WAIT]],
      ]),
      ...[null, 0, -1, WAIT + 1].flatMap((wait): [string, unknown[]][] => [
        [GRANT, [ada, READ, null, "x", wait]],
        [REVOKE, ["x", null, wait]],
      ]),
      [GRANT, [null, READ, null, "x", WAIT]],
      [GRANT, [ada, null, null, "x", WAIT]],
      ["SELECT * FROM ekklesia_core_module_account_status(NULL)", []],
    ];
    // Whatever the session says about how a backslash in SQL text is read.
    for (const standard of ["on", "off"]) {
      await direct.query(`SET standard_conforming_strings = ${standard}`);
      for (const [text, values] of invalid) {
        const error = await errorOf(() => direct.query(text, values));
        expect([text, values, error.code]).toEqual([text, values, "22023"]);
      }
    }
    await direct.query("RESET standard_conforming_strings");
    // The longest reference, and a character that is no control character, are fine.
    const longest = "é".repeat(RELATIONSHIP_GRANT_SOURCE_REF_MAX_LENGTH);
    expect(await rows(direct, REVOKE, [longest, null, WAIT])).toEqual([{ revoked: 0 }]);

    for (const isolation of ["REPEATABLE READ", "SERIALIZABLE"]) {
      for (const [text, values] of [
        [GRANT, [ada, READ, null, "x", WAIT]],
        [REVOKE, ["x", null, WAIT]],
      ] as [string, unknown[]][]) {
        await direct.query(`BEGIN ISOLATION LEVEL ${isolation}`);
        expect((await errorOf(() => direct.query(text, values))).code).toBe("55000");
        await direct.query("ROLLBACK");
      }
    }
  });

  /**
   * A source reference and a scope are held to one contract, whoever checks them: `sourceRefOf` and
   * `scopeOf` for a module's code, the functions for its own login. So a grant made one way can always be
   * named the other way.
   */
  describe("reads a source reference and a scope exactly as Core's code does", () => {
    const grants = createModuleRelationshipGrants({
      moduleId: "people" as ModuleId,
      writer: createRelationshipGrantWriter({ access: "logins" }),
    });
    /** What a module gets through its code. */
    const throughCode = (work: (tx: ModuleDatabaseQueryable) => Promise<string>) =>
      createModuleDatabaseExecutor(peoplePool, { moduleId: "people" as ModuleId })
        .transaction(work)
        .catch((error: unknown) => {
          if (
            isModuleRelationshipGrantError(error) &&
            error.code === "MODULE_RELATIONSHIP_GRANT_REQUEST_INVALID"
          ) {
            return "invalid";
          }
          throw error;
        });
    const grantThroughCode = (sourceRef: string, scope: string | undefined) =>
      throughCode(async (tx) => {
        const result = await grants.grant(tx, {
          account: ada,
          permission: READ,
          sourceRef,
          ...(scope === undefined ? {} : { scope }),
        });
        if (result.outcome === "granted") return result.created ? "created" : "existing";
        return result.outcome === "refused" ? result.reason : result.outcome;
      });
    const revokeThroughCode = (sourceRef: string) =>
      throughCode(async (tx) => {
        const result = await grants.revoke(tx, { sourceRef });
        return result.outcome === "revoked" ? `revoked ${result.revoked}` : result.outcome;
      });
    /** The same through a function: 22023 is an invalid argument. */
    const throughFunction = async (client: Client, text: string, values: unknown[]) => {
      try {
        const [row] = await rows<{ outcome?: string; revoked?: number }>(client, text, values);
        return row?.outcome ?? `revoked ${row?.revoked}`;
      } catch (error) {
        if ((error as { code?: string }).code === "22023") return "invalid";
        throw error;
      }
    };

    const TYPE = "people.team:";
    const FACE = "\u{1f600}"; // one character, two UTF-16 units
    const LAST = "\u{10ffff}";
    const EDGE = "\uffff"; // the last character of one unit
    /** `prefix` and then text of exactly `units` UTF-16 units, ending in `end`. */
    const filled = (units: number, end: string, prefix = "") =>
      `${prefix}${"x".repeat(units - prefix.length - end.length)}${end}`;
    const named = (value: string | undefined) =>
      value === undefined
        ? "none"
        : `${value.length} units: ${JSON.stringify(value.replace(/x{5,}/gu, "x…x")).replace(
            /[^\x20-\x7e…]/gu,
            (character) => `\\u{${character.codePointAt(0)?.toString(16)}}`,
          )}`;

    /** Each source reference with whether the contract takes it. */
    const references: [string, boolean][] = [
      ["\u00e9quipe", true],
      ["\u00a0", false],
      ["a\u00a0b", true],
      ["a\u3000b", true],
      ["a\ufeffb", true],
      ["a\u2028b", true],
      ["\u200bx\u200b", true], // no whitespace, by Unicode or JavaScript
      ["\u180ex\u180e", true],
      ["a\u0085", false], // a control character
      ["a\tb", false],
      ["a\u007fb", false],
      ...[
        "\u00a0",
        "\u1680",
        "\u2003",
        "\u2028",
        "\u2029",
        "\u202f",
        "\u205f",
        "\u3000",
        "\ufeff",
      ].flatMap((space): [string, boolean][] => [
        [`${space}m`, false],
        [`m${space}`, false],
      ]),
      ...["\u00e9", EDGE, FACE, LAST].flatMap((end): [string, boolean][] => [
        [filled(RELATIONSHIP_GRANT_SOURCE_REF_MAX_LENGTH, end), true],
        [filled(RELATIONSHIP_GRANT_SOURCE_REF_MAX_LENGTH + 1, end), false],
      ]),
      [FACE.repeat(RELATIONSHIP_GRANT_SOURCE_REF_MAX_LENGTH / 2), true],
      [FACE.repeat(RELATIONSHIP_GRANT_SOURCE_REF_MAX_LENGTH / 2 + 1), false],
      [FACE.repeat(RELATIONSHIP_GRANT_SOURCE_REF_MAX_LENGTH), false],
    ];

    /** Each scope with what a grant at it answers. A record holds 200 units, the contract takes 256. */
    const scopes: [string, string][] = [
      ["", "invalid"],
      [`${TYPE}\u00e9`, "created"],
      [`${TYPE}a\u00a0b`, "created"],
      [`${TYPE}a\u0085`, "created"], // no rule against a control character in a scope
      [`${TYPE}a\nb`, "created"],
      [`${TYPE}\u200b`, "created"],
      ...[
        " ",
        "\t",
        "\n",
        "\u00a0",
        "\u1680",
        "\u2003",
        "\u2028",
        "\u202f",
        "\u205f",
        "\u3000",
        "\ufeff",
      ].flatMap((space): [string, string][] => [
        [space, "invalid"],
        [`${space}${TYPE}a`, "invalid"],
        [`${TYPE}a${space}`, "invalid"],
      ]),
      ...["\u00e9", EDGE, FACE, LAST].flatMap((end): [string, string][] => [
        [filled(SECURITY_AUDIT_TEXT_MAX_LENGTH, end, TYPE), "created"],
        [filled(SECURITY_AUDIT_TEXT_MAX_LENGTH + 1, end, TYPE), "scope-not-accepted"],
        [filled(256, end, TYPE), "scope-not-accepted"],
        [filled(257, end, TYPE), "invalid"],
      ]),
      [`${TYPE}${FACE.repeat(94)}`, "created"], // 200 units, 106 characters
      [`${TYPE}${FACE.repeat(95)}`, "scope-not-accepted"], // 202 units, 107 characters
      [`${TYPE}${FACE.repeat(122)}`, "scope-not-accepted"], // 256 units
      [`${TYPE}${FACE.repeat(123)}`, "invalid"], // 258 units, 135 characters
      // Too long comes before a type nobody has, and what is no scope at all before both.
      [filled(SECURITY_AUDIT_TEXT_MAX_LENGTH + 1, "x"), "scope-not-accepted"],
      [filled(257, "x"), "invalid"],
    ];

    it("takes and refuses the same source references, and takes back under one way what was given under the other", async () => {
      const direct = await open(people.url);
      for (const [sourceRef, valid] of references) {
        const created = valid ? "created" : "invalid";
        const revoked = valid ? "revoked 1" : "invalid";
        const own = [ada, READ, null, sourceRef, WAIT];
        expect({
          "given by its code": await grantThroughCode(sourceRef, undefined),
          "found by its login": await throughFunction(direct, GRANT, own),
          "taken back by its login": await throughFunction(direct, REVOKE, [sourceRef, null, WAIT]),
          "given by its login": await throughFunction(direct, GRANT, own),
          "found by its code": await grantThroughCode(sourceRef, undefined),
          "taken back by its code": await revokeThroughCode(sourceRef),
          "with the module's id": await throughFunction(install.owner, GRANT_AS, [
            "people",
            ...own,
          ]),
          "and taken back": await throughFunction(
            install.owner,
            "SELECT ekklesia_core_module_grant_revoke_as('people', $1, NULL, $2) AS revoked",
            [sourceRef, WAIT],
          ),
          sourceRef: named(sourceRef),
        }).toEqual({
          "given by its code": created,
          "found by its login": valid ? "existing" : "invalid",
          "taken back by its login": revoked,
          "given by its login": created,
          "found by its code": valid ? "existing" : "invalid",
          "taken back by its code": revoked,
          "with the module's id": created,
          "and taken back": revoked,
          sourceRef: named(sourceRef),
        });
      }
    });

    it("takes and refuses the same scopes, keeps each one unchanged, and records it", async () => {
      const direct = await open(people.url);
      for (const [index, [scope, answer]] of scopes.entries()) {
        const refs = [0, 1, 2].map((way) => `scope-${index}-${way}`) as [string, string, string];
        expect({
          "its code": await grantThroughCode(refs[0], scope),
          "its login": await throughFunction(direct, GRANT, [ada, READ, scope, refs[1], WAIT]),
          "the module's id": await throughFunction(install.owner, GRANT_AS, [
            "people",
            ada,
            READ,
            scope,
            refs[2],
            WAIT,
          ]),
          scope: named(scope),
        }).toEqual({
          "its code": answer,
          "its login": answer,
          "the module's id": answer,
          scope: named(scope),
        });
        const kept = await rows<{ scope: string; recorded: string }>(
          admin,
          `SELECT g.scope, a.scope AS recorded
             FROM ekklesia_core_grant AS g
             JOIN ekklesia_core_security_audit AS a
               ON a.target_id = g.id::text AND a.action = 'grant.relationship.create'
            WHERE g.source_ref = ANY ($1)`,
          [refs.map((ref) => `people:${ref}`)],
        );
        expect(kept).toEqual(
          answer === "created" ? refs.map(() => ({ recorded: scope, scope })) : [],
        );
      }
      expect(await unattributed()).toBe(0);
    });

    it("agrees on every single character, at either end", async () => {
      // The surrogates are no characters, and PostgreSQL keeps no U+0000.
      const characters = [
        ...Array.from({ length: 0xffff }, (_, n) => n + 1).filter((n) => n < 0xd800 || n > 0xdfff),
        0x10000,
        0x1f600,
        0x10ffff,
      ];
      await admin.query(`
        CREATE FUNCTION pg_temp.refused(p_source_ref text, p_scope text) RETURNS boolean
        LANGUAGE plpgsql AS $$
        BEGIN
          PERFORM ekklesia_core_module_grant_check('people', p_source_ref, p_scope, 1);
          RETURN false;
        EXCEPTION WHEN invalid_parameter_value THEN
          RETURN true;
        END;
        $$`);
      const refused = await rows<{ n: number; reference: boolean; scope: boolean; units: number }>(
        admin,
        `SELECT n, ekklesia_core_module_text_length(chr(n)) AS units,
                pg_temp.refused('x' || chr(n), NULL) OR pg_temp.refused(chr(n) || 'x', NULL) AS reference,
                pg_temp.refused('x', 'x' || chr(n)) OR pg_temp.refused('x', chr(n) || 'x') AS scope
           FROM unnest($1::integer[]) AS n ORDER BY n`,
        [characters],
      );
      const trimmed = (n: number) => String.fromCodePoint(n).trim() === "";
      expect(refused.filter((row) => row.scope).map((row) => row.n)).toEqual(
        characters.filter(trimmed),
      );
      expect(refused.filter((row) => row.reference).map((row) => row.n)).toEqual(
        characters.filter((n) => trimmed(n) || /\p{Cc}/u.test(String.fromCodePoint(n))),
      );
      expect(refused.filter((row) => row.units !== String.fromCodePoint(row.n).length)).toEqual([]);
    }, 60_000);
  });

  it("waits no longer than asked, and leaves the module's own lock_timeout alone", async () => {
    await install.owner.query("BEGIN");
    await install.owner.query(
      "LOCK TABLE ekklesia_core_permission_record IN SHARE ROW EXCLUSIVE MODE",
    );
    const direct = await open(people.url);
    await direct.query("SET lock_timeout = '4321ms'");
    const started = Date.now();
    const error = await errorOf(() => direct.query(GRANT, [ada, READ, null, "wait", 100]));
    expect(error.code).toBe("55P03");
    expect(Date.now() - started).toBeLessThan(3_000);
    await install.owner.query("ROLLBACK");
    expect(await rows(direct, "SHOW lock_timeout")).toEqual([{ lock_timeout: "4321ms" }]);
    expect(await rows(direct, GRANT, [ada, READ, null, "wait", 100])).toMatchObject([
      { outcome: "created" },
    ]);
    expect(await rows(direct, "SHOW lock_timeout")).toEqual([{ lock_timeout: "4321ms" }]);
  });
});

/** A consumer of the module's, claimed, reconciled, and with an open window. */
async function delivering(moduleId: string) {
  const value = async (text: string, values: unknown[] = []) =>
    (await rows<{ value: unknown }>(install.runtime, `SELECT ${text} AS value`, values))[0]?.value;
  const id = (await value("ekklesia_core_event_register_consumer($1, 'account-events')", [
    moduleId,
  ])) as number;
  await install.second.query("SELECT pg_advisory_lock(1500000011, $1::integer)", [id]);
  const [claimed] = await rows<{ generation: string }>(
    install.second,
    "SELECT ekklesia_core_event_claim($1)::text AS generation",
    [id],
  );
  const generation = claimed?.generation as string;
  return { generation, id, value };
}

describe.sequential("a module's own login and account events (ADR 0085 §4, ADR 0153 §4)", () => {
  const ACKNOWLEDGE = "SELECT ekklesia_core_module_event_acknowledge($1, $2, $3, $4)";
  const REPLAYED = "SELECT ekklesia_core_module_event_replay_acknowledge($1, $2, $3, $4)";
  const FENCE = "SELECT ekklesia_core_module_event_reconcile_fence($1, $2, $3, $4, $5)";

  it("fences its own reconciliation, then acknowledges its own events, with its own rows; another module's login can do neither", async () => {
    const { generation, id, value } = await delivering("people");
    const asPeople = await open(people.url);
    const asOther = await open(other.url);

    await value("ekklesia_core_event_begin_reconciliation($1, $2)", [id, generation]);
    const [attempt] = await rows<{ n: number }>(
      install.runtime,
      "SELECT reconcile_attempts AS n FROM ekklesia_core_event_consumer WHERE id = $1",
      [id],
    );
    for (const lock of [false, true]) {
      await asPeople.query(FENCE, [id, generation, attempt?.n, null, lock]);
      // The very same call, from another module: as if the consumer didn't exist.
      expect(
        (await errorOf(() => asOther.query(FENCE, [id, generation, attempt?.n, null, lock]))).code,
      ).toBe("E1N01");
    }
    // Every check of the function behind it still decides.
    expect(
      (
        await errorOf(() =>
          asPeople.query(FENCE, [id, generation, (attempt?.n ?? 0) + 1, null, true]),
        )
      ).code,
    ).toBe("E1S01");
    await value("ekklesia_core_event_finish_reconciliation($1, $2)", [id, generation]);

    await renameUser(install.runtime, ada, "Ada the first");
    await renameUser(install.runtime, sam, "Sam the first");
    await value("ekklesia_core_event_begin_window($1, $2)", [id, generation]);
    const events = await rows<{ stream: string; version: string }>(
      install.runtime,
      `SELECT stream, max(stream_version)::text AS version FROM ekklesia_core_event
        WHERE stream LIKE '%u_ada' OR stream LIKE '%u_sam' GROUP BY stream ORDER BY stream COLLATE "C"`,
    );
    const [first, second] = events;
    const acknowledged = [id, generation, first?.stream, first?.version];
    expect((await errorOf(() => asOther.query(ACKNOWLEDGE, acknowledged))).code).toBe("E1N01");
    // Not the window's next event, although it is the module's own consumer.
    expect(
      (
        await errorOf(() =>
          asPeople.query(ACKNOWLEDGE, [id, generation, second?.stream, second?.version]),
        )
      ).code,
    ).toBe("E1W01");

    // With the module's own work, through Core's delivery transaction on the module's login.
    const executor = createModuleDatabaseExecutor(peoplePool, { moduleId: "people" as ModuleId });
    const deliver = (row: string, fail: boolean) =>
      runModuleDeliveryTransaction(executor, {
        complete: async (session) => {
          await session.query(ACKNOWLEDGE, acknowledged);
          if (fail) throw new Error("the connection was lost");
        },
        deadlineMs: 10_000,
        work: (tx) =>
          tx.query({ text: "INSERT INTO people_membership (id) VALUES ($1)", values: [row] }),
      });
    const state = async () => ({
      key: (
        await rows<{ window_key: unknown }>(
          install.runtime,
          "SELECT window_key FROM ekklesia_core_event_consumer WHERE id = $1",
          [id],
        )
      )[0]?.window_key,
      rows: await rows(admin, "SELECT id FROM people_membership WHERE id LIKE 'event-%'"),
    });
    const before = await state();
    await errorOf(() => deliver("event-1", true));
    expect(await state()).toEqual(before);
    await deliver("event-2", false);
    expect(await state()).toEqual({
      key: [first?.stream, first?.version],
      rows: [{ id: "event-2" }],
    });

    // The second event fails, is set aside, and is acknowledged in a replay.
    await value(
      "ekklesia_core_event_defer($1, $2, $3, $4::bigint, 'handler-failed', clock_timestamp())",
      [id, generation, second?.stream, second?.version],
    );
    await value("ekklesia_core_event_complete_window($1, $2)", [id, generation]);
    const replayed = [id, generation, second?.stream, second?.version];
    expect((await errorOf(() => asOther.query(REPLAYED, replayed))).code).toBe("E1N01");
    await asPeople.query(REPLAYED, replayed);
    expect(
      await rows(
        admin,
        "SELECT 1 FROM ekklesia_core_event_deferred_stream WHERE consumer_id = $1",
        [id],
      ),
    ).toEqual([]);
    // No such consumer at all.
    expect((await errorOf(() => asPeople.query(ACKNOWLEDGE, [999, 1, "x", 1]))).code).toBe("E1N01");
  });

  it("reads the state of Accounts in the module's transaction, only for a module that declares account events", async () => {
    await insertUser(install.runtime, "u_gone");
    await deactivateAccount(install.owner, {
      accountId: "u_gone" as EkklesiaUserId,
      actor: { kind: "operator" },
    } as Parameters<typeof deactivateAccount>[1]);
    const asked = [ada, "u_gone", "u_never", ada] as EkklesiaUserId[];
    const expected = [
      { accountId: ada, status: "active" },
      { accountId: "u_gone", status: "deactivated" },
      { accountId: "u_never", status: "absent" },
      { accountId: ada, status: "active" },
    ];
    // On Core's own connection, from the tables; for a module, from the function: on its login, or on
    // the one role that does everything.
    const moduleId = "people" as ModuleId;
    for (const lookup of [
      createAccountStatusLookup(install.runtime),
      createAccountStatusLookup(peoplePool, { access: "logins", moduleId }),
      createAccountStatusLookup(install.owner, { access: "shared", moduleId }),
    ]) {
      expect(await lookup.status(asked)).toEqual(expected);
    }
    // On the module's login, in its transaction: what the transaction will commit against.
    const direct = await open(people.url);
    const STATUS =
      'SELECT * FROM ekklesia_core_module_account_status($1) ORDER BY account_id COLLATE "C"';
    await direct.query("BEGIN");
    const present = [
      { account_id: ada, deactivated: false },
      { account_id: "u_gone", deactivated: true },
    ];
    expect(await rows(direct, STATUS, [asked])).toEqual(present);
    await install.runtime.query("DELETE FROM ekklesia_core_user WHERE id = 'u_gone'");
    expect(await rows(direct, STATUS, [asked])).toEqual(present.slice(0, 1));
    await direct.query("COMMIT");

    // Exactly the contract's limit, and Other has no account events.
    const many = Array.from({ length: ACCOUNT_LOOKUP_MAX_IDENTIFIERS + 1 }, (_, n) => `u_${n}`);
    expect(await rows(direct, STATUS, [many.slice(1)])).toEqual([]);
    expect((await errorOf(() => direct.query(STATUS, [many]))).code).toBe("22023");
    const asOther = await open(other.url);
    expect((await errorOf(() => asOther.query(STATUS, [[ada]]))).code).toBe("42501");
  });
});

describe.sequential("the functions decide and record as Core's own code does", () => {
  it("finds a suspended permission through the approved `implies` exactly as `suspendedAmong` does, for random permissions", async () => {
    // A small, repeatable generator, so a failure names the same permissions again.
    let seed = 20_261_228;
    const random = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * n);
    };
    const ids = [
      ...Array.from({ length: 7 }, (_, n) => `graph.p${n}.read`),
      // Another owner's, which an `implies` may name but never reaches.
      "stranger.p0.read",
      "stranger.p1.read",
    ];
    const session = {
      execute: async (query: Parameters<Parameters<typeof suspendedAmong>[0]["execute"]>[0]) => {
        const { PgDialect } = await import("drizzle-orm/pg-core");
        const { sql: text, params } = new PgDialect().sqlToQuery(query);
        return install.owner.query(text, params as unknown[]);
      },
    };
    const seen = { created: 0, "permission-suspended": 0 };
    for (let round = 0; round < 40; round += 1) {
      for (const id of ids) {
        const implies = ids.filter((target) => target !== id && random(4) === 0);
        // Named but recorded nowhere: it yields nothing.
        if (random(3) === 0) implies.push("graph.unknown.read");
        await permission(id, {
          implies,
          state: ["active", "active", "active", "active", "dormant", "pending_review"][random(6)],
        });
      }
      for (const id of ids.slice(0, 7)) {
        await install.owner.query("BEGIN");
        const suspended = await suspendedAmong(session, [id]);
        const [row] = await rows<{ outcome: keyof typeof seen }>(install.owner, GRANT_AS, [
          "graph",
          ada,
          id,
          null,
          "graph",
          WAIT,
        ]);
        await install.owner.query("ROLLBACK");
        const outcome = suspended === undefined ? "created" : "permission-suspended";
        expect([round, id, row?.outcome]).toEqual([round, id, outcome]);
        seen[outcome] += 1;
      }
    }
    // Both answers came up often enough to mean something.
    expect(Math.min(seen.created, seen["permission-suspended"])).toBeGreaterThan(40);
  });

  it("writes the record that Core's writer would write, for both actions", async () => {
    // The two ways a module reaches the functions: with its own login, and where one role does all.
    const ways = [
      {
        session: await open(people.url),
        writer: createRelationshipGrantWriter({ access: "logins" }),
      },
      { session: install.owner, writer: createRelationshipGrantWriter({ access: "shared" }) },
    ];
    const long = `people.team:${"y".repeat(240)}`;
    const newest = async () =>
      (
        await rows<Record<string, unknown>>(
          admin,
          `SELECT to_jsonb(a) - ARRAY['id', 'xid', 'position', 'occurred_at', 'target_id'] AS record,
                  target_id
             FROM ekklesia_core_security_audit AS a WHERE action LIKE 'grant.relationship.%'
            ORDER BY position DESC LIMIT 1`,
        )
      )[0];
    const changes = ways.flatMap((way, index) => [
      { ...way, scope: undefined, sourceRef: `record-${index}` },
      { ...way, scope: "people.team:youth", sourceRef: `record-${index}-scoped` },
    ]);
    for (const { scope, session, sourceRef, writer } of changes) {
      await session.query("BEGIN");
      const { grantId } = await writer.grant(session, "people" as ModuleId, {
        account: lee as EkklesiaUserId,
        permission: READ as PermissionId,
        ...(scope === undefined ? {} : { scope }),
        sourceRef,
      });
      await session.query("COMMIT");
      const given = await newest();
      expect(given?.target_id).toBe(grantId);
      // An earlier release could keep a scope longer than a record holds; only its row has it (#253).
      if (scope !== undefined) {
        await admin.query("UPDATE ekklesia_core_grant SET scope = $2 WHERE id = $1", [
          grantId,
          long,
        ]);
      }
      await session.query("BEGIN");
      expect(await writer.revoke(session, "people" as ModuleId, { sourceRef })).toEqual({
        revoked: 1,
      });
      await session.query("COMMIT");
      const taken = await newest();
      expect(taken?.target_id).toBe(grantId);

      for (const [record, action] of [
        [given, "grant.relationship.create"],
        [taken, "grant.relationship.revoke"],
      ] as const) {
        await admin.query("BEGIN");
        await appendSecurityAuditRecordWith(admin, {
          action,
          actor: { id: "people", kind: "module" },
          permissionId: READ,
          scope: action === "grant.relationship.create" ? (scope ?? null) : null,
          subjectAccountId: lee,
          targetId: grantId,
        });
        expect(record).toEqual(await newest());
        await admin.query("ROLLBACK");
      }
    }
    // The changes made by hand above, one for each way, are the only ones that no record describes.
    expect(await unattributed()).toBe(2);
  });

  it("keeps exactly the scope types of the installed modules, writing only a change, with the permission records", async () => {
    const db = createAuthorizationDrizzleView(install.pool);
    const kept = () =>
      rows<{ scope_type: string; xmin: string }>(
        admin,
        "SELECT scope_type, xmin::text FROM ekklesia_core_installed_scope_type ORDER BY scope_type",
      );
    const before = await kept();
    expect(before.map((row) => row.scope_type)).toEqual(["people.team"]);
    await recordInstalledScopeTypes(db, new Set(["people.team"]));
    expect(await kept()).toEqual(before);
    await recordInstalledScopeTypes(db, new Set(["rooms.room", "people.team"]));
    expect(await kept()).toMatchObject([before[0], { scope_type: "rooms.room" }]);
    await recordInstalledScopeTypes(db, new Set(["rooms.room"]));
    expect((await kept()).map((row) => row.scope_type)).toEqual(["rooms.room"]);
    await recordInstalledScopeTypes(db, new Set());
    expect(await kept()).toEqual([]);

    // A start's comparison writes them, the first one that takes nobody's access away included
    // (ADR 0143 §6), in one transaction with the records: a failure leaves both.
    const input = { actor: { kind: "system" }, observed: [], onlyNew: true } as const;
    await reconcilePermissionRecords(db, {
      ...input,
      installedScopeTypes: new Set(["people.team"]),
    });
    expect((await kept()).map((row) => row.scope_type)).toEqual(["people.team"]);
    await reconcilePermissionRecords(db, input);
    expect((await kept()).map((row) => row.scope_type)).toEqual(["people.team"]);
    await errorOf(() =>
      reconcilePermissionRecords(db, {
        ...input,
        installedScopeTypes: new Set(["rooms.room"]),
        observed: [
          {
            declaration: {
              baseline: "nonsense" as "restricted",
              description: "x",
              implies: [],
              moduleVersion: "1.0.0",
              scopes: [],
            },
            moduleId: "rooms",
            permissionId: "rooms.rooms.read",
          },
        ],
      }),
    );
    expect((await kept()).map((row) => row.scope_type)).toEqual(["people.team"]);
  });
});
