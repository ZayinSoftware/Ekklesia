import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEkklesiaUserId } from "@ekklesia/contracts";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type AccountDirectoryEntry,
  AccountDirectoryError,
  AccountReadNotRecordedError,
  createAccountDirectory,
  deactivateAccount,
  recordAccountRead,
} from "../src/account/index.js";
import {
  createAuthorizationDrizzleView,
  createAuthorizationStore,
} from "../src/authorization/index.js";
import { normalizeSignInEmail } from "../src/identity/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";
import { asAccountsCreatedBefore0024 } from "./support/legacy-accounts.js";

/**
 * The administrative Account reads against PostgreSQL, as the restricted runtime role the API uses
 * (ADR 0097 §2–§3, ADR 0084): the directory's order, cursors, literal search, and status filter; one
 * Account's details; the exact-email lookup; the records written before an answer, with exactly the
 * approved fields; and Account status still unwritable by the runtime role (ADR 0088 §3).
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const name = `ekk_accounts_${process.pid}_${randomBytes(3).toString("hex")}`;
let url = "";
let reads: Pool;
let runtime: Client;

/** Display names chosen to test order, case, and literal search: `%`, `_`, and `\` included. */
const PEOPLE: readonly [id: string, name: string, email: string][] = [
  ["u_ann", "ann", "ann@example.test"],
  ["u_bob", "Bob", "bob.smith@example.test"],
  ["u_bea", "bea", "Bea@Example.test"],
  ["u_pct", "100% Sure", "percent@example.test"],
  ["u_und", "snake_case", "under@example.test"],
  ["u_bsl", "back\\slash", "slash@example.test"],
  ["u_zed", "Zed", "zed@example.test"],
  ["u_owner", "Olive Owner", "olive@example.test"],
  ["u_gone", "Gone Away", "gone@example.test"],
];

beforeAll(async () => {
  const restricted = await createRestrictedDatabase(name);
  url = restricted.runtimeUrl;
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-account-directory-"));
  try {
    await applyModuleMigrations({
      aggregate: await discoverAllMigrations({
        coreMigrationsDirectory,
        moduleDiscovery: {
          moduleSdkVersion: "0.1.0",
          modulesDirectory: modules,
          platformVersion: "0.1.0",
        },
      }),
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url),
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
  await assertRestrictedRuntime(url);
  runtime = new Client({ connectionString: url });
  await runtime.connect();
  for (const [id, displayName, email] of PEOPLE) {
    // Better Auth stores addresses lower-cased; one is stored as given, to prove the read is exact.
    await runtime.query(
      `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
         VALUES ($1, $2, $3, $4, now(), now())`,
      [id, displayName, id === "u_bea" ? email : normalizeSignInEmail(email), id !== "u_zed"],
    );
  }
  reads = new Pool({ connectionString: url });
  const store = createAuthorizationStore(createAuthorizationDrizzleView(reads));
  await store.grantPlatformOwner(parseEkklesiaUserId("u_owner"), { type: "system" });
  // The host operator deactivates one Account, as the owner role.
  const owner = new Client({ connectionString: ownerUrlFor(url) });
  await owner.connect();
  try {
    await deactivateAccount(owner, { accountId: "u_gone", actor: { kind: "operator" } });
  } finally {
    await owner.end();
  }
}, 120_000);

afterAll(async () => {
  await runtime?.end().catch(() => undefined);
  await reads?.end().catch(() => undefined);
  await dropRestrictedDatabase(name).catch(() => undefined);
}, 120_000);

const ids = (accounts: readonly AccountDirectoryEntry[]) => accounts.map((account) => account.id);

describe("the directory, read as the runtime role (ADR 0097 §2)", () => {
  it("lists every Account in display-name order ignoring case, then identifier, with only Account fields", async () => {
    const directory = createAccountDirectory({ queryable: reads });
    const page = await directory.list({ limit: 100, status: "all" });
    expect(ids(page.accounts)).toEqual([
      "u_pct",
      "u_ann",
      "u_bsl",
      "u_bea",
      "u_bob",
      "u_gone",
      "u_owner",
      "u_und",
      "u_zed",
    ]);
    expect(page.nextCursor).toBeNull();
    const olive = page.accounts.find((account) => account.id === "u_owner");
    expect(olive).toEqual({
      createdAt: expect.any(String),
      displayName: "Olive Owner",
      email: "olive@example.test",
      emailVerified: true,
      id: "u_owner",
      platformOwner: true,
      status: "active",
    });
    expect(page.accounts.find((account) => account.id === "u_gone")?.status).toBe("deactivated");
    expect(page.accounts.find((account) => account.id === "u_zed")?.emailVerified).toBe(false);
  });

  it("pages by an opaque cursor, the same order, nothing repeated or skipped, and no totals", async () => {
    const directory = createAccountDirectory({ queryable: reads });
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const result = await directory.list({
        ...(cursor === undefined ? {} : { cursor }),
        limit: 2,
        status: "all",
      });
      expect(Object.keys(result).sort()).toEqual(["accounts", "nextCursor"]);
      seen.push(...ids(result.accounts));
      if (result.nextCursor === null) break;
      cursor = result.nextCursor;
    }
    expect(seen).toEqual(ids((await directory.list({ limit: 100, status: "all" })).accounts));
    await expect(
      directory.list({ cursor: "not-a-cursor!", limit: 2, status: "all" }),
    ).rejects.toEqual(new AccountDirectoryError("ACCOUNT_DIRECTORY_CURSOR_INVALID"));
    // A crafted cursor whose identifier isn't valid UTF-8, or is outside the Account identifier
    // contract, is refused (ADR 0100), never read as U+FFFD and continued after another Account.
    const crafted = (...bytes: (string | readonly number[])[]) =>
      Buffer.concat(bytes.map((part) => Buffer.from(part as never))).toString("base64url");
    for (const cursor of [
      crafted('[2,"', [0x61, 0xff, 0x62], '"]'),
      crafted(`[2,"a\\u0000b"]`),
      crafted(`[2,"${"a".repeat(129)}"]`),
      crafted('[2,""]'),
    ]) {
      await expect(directory.list({ cursor, limit: 2, status: "all" })).rejects.toEqual(
        new AccountDirectoryError("ACCOUNT_DIRECTORY_CURSOR_INVALID"),
      );
    }
  });

  it("searches name and email anywhere, ignoring case, and reads %, _, and \\ as themselves", async () => {
    const directory = createAccountDirectory({ queryable: reads });
    const found = async (query: string) =>
      ids((await directory.list({ limit: 100, query, status: "all" })).accounts);
    expect(await found("SMITH")).toEqual(["u_bob"]);
    expect(await found("b")).toEqual(["u_bsl", "u_bea", "u_bob"]);
    expect(await found("example.TEST")).toHaveLength(PEOPLE.length);
    // Literal: never a pattern.
    expect(await found("0%")).toEqual(["u_pct"]);
    expect(await found("e_c")).toEqual(["u_und"]);
    expect(await found("k\\s")).toEqual(["u_bsl"]);
    expect(await found("%%")).toEqual([]);
    expect(await found("__")).toEqual([]);
  });

  it("filters by status", async () => {
    const directory = createAccountDirectory({ queryable: reads });
    expect(ids((await directory.list({ limit: 100, status: "deactivated" })).accounts)).toEqual([
      "u_gone",
    ]);
    expect(ids((await directory.list({ limit: 100, status: "active" })).accounts)).not.toContain(
      "u_gone",
    );
  });

  it("reads one Account, saying whether it is the only active platform owner", async () => {
    const directory = createAccountDirectory({ queryable: reads });
    expect(await directory.get(parseEkklesiaUserId("u_owner"))).toMatchObject({
      onlyActivePlatformOwner: true,
      platformOwner: true,
    });
    expect(await directory.get(parseEkklesiaUserId("u_ann"))).toMatchObject({
      onlyActivePlatformOwner: false,
      platformOwner: false,
    });
    expect(await directory.get(parseEkklesiaUserId("u_nobody"))).toBeUndefined();
  });
});

describe("the exact-email lookup (ADR 0097 §3)", () => {
  it("finds the one Account whose stored address equals the normalized one, and nothing partial", async () => {
    const directory = createAccountDirectory({ queryable: reads });
    expect(await directory.findBySignInEmail(normalizeSignInEmail("  ANN@example.test "))).toEqual({
      displayName: "ann",
      id: "u_ann",
      status: "active",
    });
    expect(await directory.findBySignInEmail("gone@example.test")).toMatchObject({
      status: "deactivated",
    });
    for (const partial of [
      "ann@example",
      "nn@example.test",
      "%@example.test",
      "_nn@example.test",
      "ann@example.tes_",
    ]) {
      expect(await directory.findBySignInEmail(partial), partial).toBeUndefined();
    }
  });
});

describe("the records written before an answer (ADR 0097 §2–§3)", () => {
  it("appends exactly the approved fields, as the runtime role, and never an address or a search text", async () => {
    for (const record of [
      { found: true, kind: "lookup" },
      { kind: "list", returned: 3, searched: true, statusFiltered: false },
      { account: "u_ann", kind: "detail" },
      { kind: "detail" },
    ] as const) {
      await recordAccountRead(reads, {
        actor: parseEkklesiaUserId("u_owner"),
        audit: { correlationId: "directory-test" },
        record: record as never,
      });
    }
    const rows = (
      await reads.query<{
        action: string;
        metadata: Record<string, unknown>;
        subject_account_id: string | null;
        target_kind: string | null;
        target_id: string | null;
        actor_id: string;
        retention_class: string;
        category: string;
        row: string;
      }>(
        `SELECT action, metadata, subject_account_id, target_kind, target_id, actor_id,
                retention_class, category, row_to_json(a)::text AS row
           FROM ekklesia_core_security_audit AS a
          WHERE correlation_id = 'directory-test' ORDER BY position`,
      )
    ).rows;
    expect(rows.map((row) => [row.action, row.metadata, row.subject_account_id])).toEqual([
      ["account.lookup", { found: true }, null],
      [
        "account.directory.read",
        { operation: "list", returned: 3, searched: true, statusFiltered: false },
        null,
      ],
      ["account.directory.read", { found: true, operation: "detail" }, "u_ann"],
      ["account.directory.read", { found: false, operation: "detail" }, null],
    ]);
    for (const row of rows) {
      expect(row.actor_id).toBe("u_owner");
      expect(row.category).toBe("account");
      expect(row.retention_class).toBe("administrative");
      expect(row.row).not.toContain("@example.test");
    }
    expect(rows[2]?.target_id).toBe("u_ann");
  });

  it("throws, so the caller answers nothing, when the record cannot be written", async () => {
    const closed = new Pool({ connectionString: url });
    await closed.end();
    await expect(
      recordAccountRead(closed, {
        actor: parseEkklesiaUserId("u_owner"),
        record: { found: false, kind: "lookup" },
      }),
    ).rejects.toBeInstanceOf(AccountReadNotRecordedError);
  });
});

describe("ADR 0088 §3, unchanged", () => {
  it("still refuses the runtime role any change to Account status", async () => {
    await expect(
      runtime.query("INSERT INTO ekklesia_core_account_status (user_id) VALUES ('u_ann')"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtime.query("DELETE FROM ekklesia_core_account_status WHERE user_id = 'u_gone'"),
    ).rejects.toMatchObject({ code: "42501" });
  });
});

/**
 * The cursor's round trip at the bounds of what can be stored (review of #264). Nothing bounds a
 * display name: the column is `text`, Better Auth's sign-up takes any string (`z.string()`, within
 * its 8 KiB body), and the initial-owner CLI takes `--name` as given. Identifiers are Better Auth's
 * 32 generated characters, and the database holds every one to 1 to 128 characters with no
 * surrounding whitespace, never changed (migration 0013). Every page's cursor must be accepted back,
 * and fit the directory's 16 KiB request body.
 */
describe("the cursor at the bounds of stored Accounts (review of #264)", () => {
  it("pages through every boundary Account, every cursor accepted back and small", async () => {
    // The characters this database's own `lower()` makes longer in UTF-8.
    const growing = (
      await runtime.query<{ c: number }>(
        `SELECT c FROM generate_series(1, 196607) AS c
          WHERE (c < 55296 OR c > 57343) AND octet_length(lower(chr(c))) > octet_length(chr(c))
          ORDER BY c`,
      )
    ).rows.map((row) => String.fromCodePoint(row.c));
    expect(growing.length).toBeGreaterThan(0);
    const BOUNDARY: readonly [id: string, name: string][] = [
      ["u_bnd_ascii", "A".repeat(4_000)],
      ["u_bnd_emoji", "😀".repeat(2_000)],
      ["u_bnd_cjk", "漢".repeat(2_600)],
      [
        "u_bnd_grow",
        growing
          .join("")
          .repeat(Math.ceil(4_000 / growing.length))
          .slice(0, 4_000),
      ],
      ["u_bnd_cli", "b".repeat(20_000)],
      ["U".repeat(64) + "x".repeat(64), "Boundary longest identifier"],
      // The contract's longest identifier, every character one JSON escapes: the largest cursor.
      ["\u0001".repeat(128), "Boundary escaped identifier"],
      ["u_bnd_short", "Bo"],
    ];
    // Stored Accounts, so one outside the creation rule is an Account an earlier release created.
    await asAccountsCreatedBefore0024(ownerUrlFor(url), async (client) => {
      for (const [id, displayName] of BOUNDARY) {
        await client.query(
          `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
             VALUES ($1, $2, $3, true, now(), now())`,
          [id, displayName, `${id.slice(0, 40).toLowerCase()}@boundary.test`],
        );
      }
    });
    // The case expansion is real here: the lower-cased name is longer than the name.
    const [grown] = (
      await runtime.query<{ before: number; after: number }>(
        `SELECT octet_length(name) AS before, octet_length(lower(name)) AS after
           FROM ekklesia_core_user WHERE id = 'u_bnd_grow'`,
      )
    ).rows;
    expect(grown?.after).toBeGreaterThan(grown?.before ?? Number.POSITIVE_INFINITY);

    const directory = createAccountDirectory({ queryable: reads });
    const all = ids(
      (await directory.list({ limit: 100, query: "@boundary.test", status: "all" })).accounts,
    );
    expect([...all].sort()).toEqual(BOUNDARY.map(([id]) => id).sort());
    const lengths: number[] = [];
    for (const limit of [1, 2, 3]) {
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < BOUNDARY.length + 1; page += 1) {
        const result = await directory.list({
          ...(cursor === undefined ? {} : { cursor }),
          limit,
          query: "@boundary.test",
          status: "all",
        });
        seen.push(...ids(result.accounts));
        if (result.nextCursor === null) break;
        lengths.push(result.nextCursor.length);
        cursor = result.nextCursor;
      }
      expect(seen, `limit ${limit}`).toEqual(all);
    }
    // Small enough for any request body, whatever the name each continues after: the escaped
    // identifier's is the largest a contract identifier can make.
    expect(Math.max(...lengths)).toBe(1_032);
  });

  it("can store no identifier the cursor's bound does not cover: the database refuses it (migrations 0013 and 0024)", async () => {
    // The event log's capture trigger, enabled ALWAYS, holds every Account identifier to 1 to 128
    // code points, so 128 escaped characters is the largest cursor. A new identifier is refused
    // earlier still, by migration 0024's creation rule; an Account created before 0024 is held to the
    // contract by the capture.
    const insert = `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
                      VALUES ($1, 'Outside', 'outside@outside.test', true, now(), now())`;
    for (const id of ["o".repeat(129), ""]) {
      await expect(runtime.query(insert, [id]), JSON.stringify(id)).rejects.toMatchObject({
        message:
          "ekklesia accounts: a new Account identifier must be a letter or digit, then up to 127 letters, digits, underscores, or hyphens",
      });
      await expect(
        asAccountsCreatedBefore0024(ownerUrlFor(url), (client) => client.query(insert, [id])),
        JSON.stringify(id),
      ).rejects.toMatchObject({
        message: expect.stringContaining("not a valid account reference"),
      });
    }
  });

  it("refuses a cursor whose identifier isn't valid UTF-8, even when the U+FFFD reading names an existing Account (ADR 0100)", async () => {
    // A lenient decoder would read `a`, 0xFF, `b` as `a`, U+FFFD, `b`, and continue the listing after
    // that Account. It exists here, so only strict decoding refuses the cursor.
    const replaced = `a${String.fromCodePoint(0xfffd)}b`;
    await asAccountsCreatedBefore0024(ownerUrlFor(url), (client) =>
      client.query(
        `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
           VALUES ($1, 'Replaced', 'replaced@cursor.test', true, now(), now())`,
        [replaced],
      ),
    );
    const directory = createAccountDirectory({ queryable: reads });
    const cursor = Buffer.concat([
      Buffer.from('[2,"'),
      Buffer.from([0x61, 0xff, 0x62]),
      Buffer.from('"]'),
    ]).toString("base64url");
    try {
      await expect(
        directory.list({ cursor, limit: 1, query: "@cursor.test", status: "all" }),
      ).rejects.toEqual(new AccountDirectoryError("ACCOUNT_DIRECTORY_CURSOR_INVALID"));
      // The same Account's own cursor, encoded by Core, still pages.
      const own = await directory.list({ limit: 1, query: "@cursor.test", status: "all" });
      expect(ids(own.accounts)).toEqual([replaced]);
    } finally {
      const owner = new Client({ connectionString: ownerUrlFor(url) });
      await owner.connect();
      try {
        await owner.query("DELETE FROM ekklesia_core_user WHERE id = $1", [replaced]);
      } finally {
        await owner.end();
      }
    }
  });

  it("refuses a cursor whose Account no longer exists, never answering an empty last page", async () => {
    for (const [id, displayName] of [
      ["u_stale_one", "Stale One"],
      ["u_stale_two", "Stale Two"],
    ] as const) {
      await runtime.query(
        `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
           VALUES ($1, $2, $3, true, now(), now())`,
        [id, displayName, `${id}@stale.test`],
      );
    }
    const directory = createAccountDirectory({ queryable: reads });
    const first = await directory.list({ limit: 1, query: "@stale.test", status: "all" });
    expect(ids(first.accounts)).toEqual(["u_stale_one"]);
    expect(first.nextCursor).not.toBeNull();
    const owner = new Client({ connectionString: ownerUrlFor(url) });
    await owner.connect();
    try {
      await owner.query("DELETE FROM ekklesia_core_user WHERE id = 'u_stale_one'");
    } finally {
      await owner.end();
    }
    await expect(
      directory.list({
        cursor: first.nextCursor as string,
        limit: 1,
        query: "@stale.test",
        status: "all",
      }),
    ).rejects.toEqual(new AccountDirectoryError("ACCOUNT_DIRECTORY_CURSOR_INVALID"));
  });
});
