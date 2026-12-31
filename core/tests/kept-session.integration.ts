import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hashPassword } from "better-auth/crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { TRUSTED_CLIENT_ADDRESS_HEADER } from "../src/identity/client-address.js";
import { createIdentityConfig, type IdentityConfig } from "../src/identity/config.js";
import type { IdentityDrizzleDatabase } from "../src/identity/database.js";
import { isSessionKept, takeKeptSession } from "../src/identity/kept-session.js";
import { createIdentityRuntime } from "../src/identity/runtime.js";
import { identityAdapterSchema } from "../src/identity/schema.js";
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

/**
 * Whether people stay signed in through an update of the platform (ADR 0152 §5, step 6), against real
 * PostgreSQL as the runtime role: the cookie made for the trial is the one the browser really holds, the
 * identity runtime itself judges it, and neither leaves anything changed.
 */

const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const command = path.join(repositoryRoot, "core/dist/cli/kept-session.js");
const tracked = new Set<string>();
const PASSWORD = "correct horse battery staple";
const HOUR = 60 * 60 * 1000;
let counter = 0;
let signIns = 0;

afterAll(async () => {
  for (const name of tracked) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

const secretOf = (letter: string) => `${letter.repeat(8)}-kept-session-secret-0123456789abcdef`;
const configOf = (baseUrl: string, secret = secretOf("a")): IdentityConfig =>
  createIdentityConfig(
    { baseUrl, secret, trustedOrigins: [baseUrl] },
    { environment: "development" },
  );

const AT_CHURCH = configOf("https://church.example.org");

interface Installation {
  readonly url: string;
  readonly db: IdentityDrizzleDatabase;
  readonly runtime: Client;
  close(): Promise<void>;
}

async function installation(label: string): Promise<Installation> {
  counter += 1;
  const name = `ekk_kept_${process.pid}_${counter}_${label}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-kept-session-"));
  try {
    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory: path.join(repositoryRoot, "core", "drizzle"),
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: modules,
        platformVersion: "0.1.0",
      },
    });
    await applyModuleMigrations({
      aggregate,
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url),
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
  await assertRestrictedRuntime(url);
  // One connection: a statement that left the transaction would wait for it forever and fail the test.
  const pool = new Pool({ connectionString: url, max: 1 });
  pool.on("error", () => undefined);
  const runtime = new Client({ connectionString: url });
  runtime.on("error", () => undefined);
  await runtime.connect();
  return {
    close: async () => {
      await runtime.end().catch(() => undefined);
      await pool.end().catch(() => undefined);
      await dropRestrictedDatabase(name);
      tracked.delete(name);
    },
    db: drizzle(pool, { schema: identityAdapterSchema }) as unknown as IdentityDrizzleDatabase,
    runtime,
    url,
  };
}

async function account(place: Installation, id: string): Promise<void> {
  await place.runtime.query(
    `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
       VALUES ($1, $1, $1 || '@example.test', true, now(), now())`,
    [id],
  );
  await place.runtime.query(
    `INSERT INTO ekklesia_core_account (id, account_id, provider_id, user_id, password, created_at, updated_at)
       VALUES ('a_' || $1, $1, 'credential', $1, $2, now(), now())`,
    [id, await hashPassword(PASSWORD)],
  );
}

/** Signs in as a browser does, and returns the session cookie it is given. */
async function signIn(place: Installation, config: IdentityConfig, id: string): Promise<string> {
  const response = await createIdentityRuntime({ config, db: place.db }).handleAuthRequest(
    new Request(`${config.baseUrl}/api/auth/sign-in/email`, {
      body: JSON.stringify({ email: `${id}@example.test`, password: PASSWORD }),
      headers: {
        "content-type": "application/json",
        origin: config.baseUrl,
        // Its own address each time: sign-ins from one address are limited.
        [TRUSTED_CLIENT_ADDRESS_HEADER]: `192.0.2.${++signIns}`,
      },
      method: "POST",
    }),
  );
  expect(response.status).toBe(200);
  const cookie = response.headers
    .getSetCookie()
    .map((header) => header.split(";")[0] ?? "")
    .find((pair) => pair.includes("session_token="));
  expect(cookie).toBeDefined();
  return cookie as string;
}

const sessions = async (place: Installation) =>
  (await place.runtime.query("SELECT * FROM ekklesia_core_session ORDER BY id")).rows;

describe("staying signed in through an update", () => {
  it.each([
    ["at a church's own address", AT_CHURCH, "__Secure-"],
    ["on a development machine", configOf("http://localhost:4310"), ""],
  ])("makes the very cookie the browser holds, %s", async (_where, config, prefix) => {
    const place = await installation("same");
    try {
      expect(await takeKeptSession(place.db, config)).toBeUndefined();
      await account(place, "u_ada");
      const held = await signIn(place, config, "u_ada");
      expect(held.startsWith(`${prefix}better-auth.session_token=`)).toBe(true);
      expect(await takeKeptSession(place.db, config)).toBe(held);
      expect(await isSessionKept(place.db, config, held)).toBe(true);
    } finally {
      await place.close();
    }
  });

  it("knows somebody who was signed out", async () => {
    const place = await installation("out");
    try {
      await account(place, "u_ada");
      await signIn(place, AT_CHURCH, "u_ada");
      const cookie = (await takeKeptSession(place.db, AT_CHURCH)) as string;
      // A new secret; another address, so another name for the cookie; a cookie that was changed.
      const { baseUrl } = AT_CHURCH;
      expect(await isSessionKept(place.db, configOf(baseUrl, secretOf("b")), cookie)).toBe(false);
      expect(await isSessionKept(place.db, configOf("http://localhost:4310"), cookie)).toBe(false);
      expect(await isSessionKept(place.db, AT_CHURCH, cookie.replace("=", "=x"))).toBe(false);
      expect(await isSessionKept(place.db, AT_CHURCH, cookie)).toBe(true);
      await place.runtime.query("DELETE FROM ekklesia_core_session");
      expect(await isSessionKept(place.db, AT_CHURCH, cookie)).toBe(false);
    } finally {
      await place.close();
    }
  });

  it("leaves the session as it was, though reading an old one makes it last longer", async () => {
    const place = await installation("same-row");
    try {
      await account(place, "u_ada");
      await signIn(place, AT_CHURCH, "u_ada");
      await place.runtime.query(
        `UPDATE ekklesia_core_session SET expires_at = now() + interval '2 days',
           created_at = now() - interval '5 days', updated_at = now() - interval '5 days'`,
      );
      const before = await sessions(place);
      const cookie = (await takeKeptSession(place.db, AT_CHURCH)) as string;
      expect(await isSessionKept(place.db, AT_CHURCH, cookie)).toBe(true);
      expect(await sessions(place)).toEqual(before);
      // The same read, by the API: this is what the transaction undoes.
      const runtime = createIdentityRuntime({ config: AT_CHURCH, db: place.db });
      await runtime.resolvePrincipal(new Headers({ cookie }));
      expect(await sessions(place)).not.toEqual(before);
    } finally {
      await place.close();
    }
  });

  it("takes only a session that outlives the update", async () => {
    const place = await installation("which");
    try {
      for (const id of ["u_ada", "u_bea", "u_cal"]) {
        await account(place, id);
        await signIn(place, AT_CHURCH, id);
      }
      const last = (id: string, until: Date) =>
        place.runtime.query("UPDATE ekklesia_core_session SET expires_at = $2 WHERE user_id = $1", [
          id,
          until,
        ]);
      const now = Date.now();
      await last("u_ada", new Date(now + 2 * HOUR));
      await last("u_bea", new Date(now + 20 * HOUR));
      await last("u_cal", new Date(now + 40 * HOUR));
      const token = async (id: string) =>
        (
          await place.runtime.query("SELECT token FROM ekklesia_core_session WHERE user_id = $1", [
            id,
          ])
        ).rows[0].token as string;
      expect(await takeKeptSession(place.db, AT_CHURCH)).toContain(await token("u_cal"));
      await place.runtime.query("DELETE FROM ekklesia_core_session WHERE user_id = 'u_cal'");
      expect(await takeKeptSession(place.db, AT_CHURCH)).toContain(await token("u_bea"));
      await place.runtime.query("DELETE FROM ekklesia_core_session WHERE user_id = 'u_bea'");
      expect(await takeKeptSession(place.db, AT_CHURCH)).toBeUndefined();
    } finally {
      await place.close();
    }
  });

  it("fails when it can't look, and never says signed out instead", async () => {
    const place = await installation("away");
    const owner = new Client({ connectionString: ownerUrlFor(place.url) });
    try {
      await owner.connect();
      await account(place, "u_ada");
      const cookie = await signIn(place, AT_CHURCH, "u_ada");
      await owner.query("ALTER TABLE ekklesia_core_session RENAME TO away");
      await expect(takeKeptSession(place.db, AT_CHURCH)).rejects.toThrow();
      await expect(isSessionKept(place.db, AT_CHURCH, cookie)).rejects.toThrow();
    } finally {
      await owner.end().catch(() => undefined);
      await place.close();
    }
  });

  it("is one command, which says no more than the cookie", async () => {
    const place = await installation("command");
    const run = (args: readonly string[], input = "", databaseUrl = place.url) => {
      const { status, stderr, stdout } = spawnSync(process.execPath, [command, ...args], {
        encoding: "utf8",
        env: {
          DATABASE_URL: databaseUrl,
          EKKLESIA_IDENTITY_BASE_URL: AT_CHURCH.baseUrl,
          EKKLESIA_IDENTITY_SECRET: AT_CHURCH.secret,
          EKKLESIA_IDENTITY_TRUSTED_ORIGINS: AT_CHURCH.baseUrl,
          NODE_ENV: "development",
          PATH: process.env.PATH ?? "",
        },
        input,
      });
      return { status, stderr, stdout };
    };
    const failed = {
      status: 1,
      stderr: "Whether people stay signed in could not be checked.\n",
      stdout: "",
    };
    try {
      expect(run(["take"])).toEqual({ status: 0, stderr: "", stdout: "" });
      await account(place, "u_ada");
      const held = await signIn(place, AT_CHURCH, "u_ada");
      expect(run(["take"])).toEqual({ status: 0, stderr: "", stdout: `${held}\n` });
      expect(run(["verify"], `${held}\n`)).toEqual({ status: 0, stderr: "", stdout: "" });
      expect(run(["verify"], "")).toEqual(failed);
      for (const args of [[], ["give"], ["take", "more"]]) {
        expect(run(args), args.join(" ")).toEqual(failed);
      }
      const nowhere = new URL(place.url);
      nowhere.port = "1";
      expect(run(["verify"], held, nowhere.href)).toEqual(failed);
      await place.runtime.query("DELETE FROM ekklesia_core_session");
      expect(run(["verify"], held)).toEqual({ status: 3, stderr: "", stdout: "" });
    } finally {
      await place.close();
    }
  });
});
