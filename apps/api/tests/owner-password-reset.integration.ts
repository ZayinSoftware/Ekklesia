import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  createAuthorizationDrizzleDatabase,
  createInitialPlatformOwner,
} from "@ekklesia/core/authorization";
import {
  createBootstrapIdentityCreator,
  createIdentityDrizzleDatabase,
} from "@ekklesia/core/identity";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "@ekklesia/core/migrations";
import { Client, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { createApiRuntimeConfig } from "../src/config.js";
import { type RunningApi, startApi } from "../src/server.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
  restrictedDatabaseFor,
} from "./support/restricted-database.js";

/**
 * The owner's terminal reset (ADR 0117), as an operator runs it: the real compiled command, at a real
 * terminal (a pseudo-terminal from util-linux `script`), against an installation whose API runs with
 * **no mail configured at all**. The owner, locked out with no way to receive a reset link, gets a
 * new password, every session they held ends, nobody is signed in, and they then sign in normally
 * through the API. The command refuses a pipe, a password argument, and an Account that isn't an
 * owner, with nothing asked for and nothing changed. Core's own proofs of the reset are
 * `core/tests/owner-password-reset.integration.ts`.
 */

const NO_INSTALLATION_CONTEXT = {
  churchName: { state: "not-configured" },
  domains: { state: "not-configured" },
} as const;

const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const cliPath = path.join(repositoryRoot, "core", "dist", "cli", "reset-owner-password.js");
const tracked = new Set<string>();
let counter = 0;

const identityBaseUrl = "https://identity.example.test";
const dashboardOrigin = "https://dashboard.example.test";
const ownerEmail = "owner@example.test";
const oldPassword = "correct horse battery staple";
const newPassword = "tangerine bicycle lantern harbor";

afterAll(async () => {
  for (const name of tracked) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

async function rows<Row extends QueryResultRow>(
  url: string,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    return (await client.query<Row>(text, values)).rows;
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** A migrated installation with its initial owner, and another Account that isn't an owner. */
async function installation(label: string): Promise<string> {
  counter += 1;
  const name = `ekk_owner_reset_api_${counter}_${label}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-owner-reset-api-"));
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
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url),
    });
    await assertRestrictedRuntime(url);
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
  const authorization = createAuthorizationDrizzleDatabase(url);
  const identity = createIdentityDrizzleDatabase(url, {});
  try {
    const create = createBootstrapIdentityCreator(identity.db, NO_INSTALLATION_CONTEXT);
    await createInitialPlatformOwner(
      { authorizationDb: authorization.db, createIdentity: create, identityDb: identity.db },
      { email: ownerEmail, name: "Platform Owner", password: oldPassword },
    );
    await create({ email: "member@example.test", name: "Member", password: oldPassword });
  } finally {
    await Promise.all([
      authorization.close().catch(() => undefined),
      identity.close().catch(() => undefined),
    ]);
  }
  return url;
}

/** The production posture: public signup disabled, and no outbound mail configured at all. */
async function startApiWithoutMail(url: string): Promise<RunningApi> {
  return startApi(
    createApiRuntimeConfig(
      {
        databaseUrl: url,
        moduleDatabaseSecret: restrictedDatabaseFor(url).moduleDatabaseSecret,
        host: "127.0.0.1",
        identity: {
          baseUrl: identityBaseUrl,
          publicSignupEnabled: false,
          secret: "integration-test-secret-0123456789abcdefgh",
          trustedOrigins: [identityBaseUrl, dashboardOrigin],
        },
        port: 0,
      },
      { environment: "development" },
    ),
    { rateLimitOverride: { max: 1000, window: 1 } },
  );
}

function apiOrigin(running: RunningApi): string {
  const address = running.server.address();
  if (!address || typeof address !== "object") {
    throw new Error("The API integration server has no bound address.");
  }
  return `http://127.0.0.1:${address.port}`;
}

async function signIn(
  origin: string,
  password: string,
): Promise<{ status: number; cookie?: string }> {
  const response = await fetch(`${origin}/api/auth/sign-in/email`, {
    body: JSON.stringify({ email: ownerEmail, password }),
    headers: { "content-type": "application/json", origin: dashboardOrigin },
    method: "POST",
  });
  const setCookie = response.headers.get("set-cookie");
  const cookie = setCookie?.split(",")[0]?.split(";")[0]?.trim();
  return cookie === undefined ? { status: response.status } : { cookie, status: response.status };
}

async function principalKind(origin: string, cookie: string): Promise<string> {
  const response = await fetch(`${origin}/api/v1/principal`, { headers: { cookie } });
  return ((await response.json()) as { kind: string }).kind;
}

/** The command's environment: the test database, and no origins or breach check configured. */
function commandEnvironment(url: string): Record<string, string> {
  const environment: Record<string, string> = {
    ...(process.env as Record<string, string>),
    DATABASE_URL: url,
    NODE_ENV: "development",
    SHELL: "/bin/sh",
  };
  for (const name of [
    "EKKLESIA_IDENTITY_BASE_URL",
    "EKKLESIA_DASHBOARD_ORIGIN",
    "EKKLESIA_IDENTITY_TRUSTED_ORIGINS",
    "EKKLESIA_PASSWORD_BREACH_CHECK",
  ]) {
    delete environment[name];
  }
  return environment;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

interface TerminalRun {
  readonly code: number | null;
  readonly output: string;
}

/**
 * Runs the compiled command on a pseudo-terminal, as an operator at the server would. Each time a
 * password prompt appears, the next answer is typed, ending with Enter.
 */
async function runOnTerminal(
  url: string,
  args: readonly string[],
  answers: readonly string[],
): Promise<TerminalRun> {
  const command = [process.execPath, cliPath, ...args].map(shellQuote).join(" ");
  const child = spawn("script", ["-qefc", command, "/dev/null"], {
    env: commandEnvironment(url),
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  let answered = 0;
  const onOutput = (chunk: Buffer) => {
    output += chunk.toString("utf8");
    while (answered < answers.length && output.split("assword: ").length - 1 > answered) {
      child.stdin.write(`${answers[answered]}\r`);
      answered += 1;
    }
  };
  child.stdout.on("data", onOutput);
  child.stderr.on("data", onOutput);
  const code = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`the command did not finish: ${output}`));
    }, 60_000);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve(status);
    });
  });
  child.stdin.end();
  return { code, output };
}

const execFileAsync = promisify(execFile);

/** Runs the compiled command with standard input from a pipe: never a terminal. */
async function runPiped(
  url: string,
  args: readonly string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  const run = execFileAsync(process.execPath, [cliPath, ...args], { env: commandEnvironment(url) });
  run.child.stdin?.end(`${newPassword}\n${newPassword}\n`);
  try {
    const { stdout, stderr } = await run;
    return { code: 0, stderr, stdout };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failed.code ?? 1, stderr: failed.stderr ?? "", stdout: failed.stdout ?? "" };
  }
}

const operatorArgs = ["--reason", "lost-access", "--operator", "Pat at the server"];

async function ownerHash(url: string): Promise<string> {
  const [row] = await rows<{ password: string }>(
    url,
    `SELECT a.password FROM ekklesia_core_account a JOIN ekklesia_core_user u ON u.id = a.user_id
      WHERE u.email = $1 AND a.provider_id = 'credential'`,
    [ownerEmail],
  );
  return row?.password ?? "";
}

describe.sequential("the owner's terminal reset, with no mail (ADR 0117)", () => {
  it("gives a locked-out owner a new password at the terminal, ends their sessions, and leaves them to sign in normally", async () => {
    const url = await installation("reset");
    const api = await startApiWithoutMail(url);
    try {
      const origin = apiOrigin(api);
      const first = await signIn(origin, oldPassword);
      const second = await signIn(origin, oldPassword);
      expect([first.status, second.status]).toEqual([200, 200]);
      expect(await principalKind(origin, first.cookie ?? "")).toBe("authenticated");

      const run = await runOnTerminal(
        url,
        ["--email", ownerEmail, ...operatorArgs],
        [newPassword, newPassword],
      );
      expect(run.code, run.output).toBe(0);
      expect(run.output).toContain(`Reset the password of ${ownerEmail}. Ended 2 sessions`);
      expect(run.output).toContain("Nobody was signed in");
      // Typed without echo: the password never appears.
      expect(run.output).not.toContain(newPassword);

      // §6: every session the owner held ended.
      expect(await principalKind(origin, first.cookie ?? "")).toBe("anonymous");
      expect(await principalKind(origin, second.cookie ?? "")).toBe("anonymous");
      // §9: nobody was signed in; the owner signs in normally, with the new password only.
      const [sessions] = await rows<{ n: string }>(
        url,
        "SELECT count(*)::text AS n FROM ekklesia_core_session",
      );
      expect(sessions?.n).toBe("0");
      expect((await signIn(origin, oldPassword)).status).toBe(401);
      const after = await signIn(origin, newPassword);
      expect(after.status).toBe(200);
      expect(await principalKind(origin, after.cookie ?? "")).toBe("authenticated");

      // §7: the operator's records, never a trigger's.
      expect(
        await rows(
          url,
          `SELECT action, actor_kind, operator_label FROM ekklesia_core_security_audit
            WHERE action IN ('auth.password.reset.request', 'auth.password.changed', 'account.password.operator-reset')
            ORDER BY position`,
        ),
      ).toEqual([
        {
          action: "auth.password.reset.request",
          actor_kind: "operator",
          operator_label: "Pat at the server",
        },
        {
          action: "auth.password.changed",
          actor_kind: "operator",
          operator_label: "Pat at the server",
        },
        {
          action: "account.password.operator-reset",
          actor_kind: "operator",
          operator_label: "Pat at the server",
        },
      ]);
    } finally {
      await api.shutdown();
    }
  });

  it("refuses a pipe, a password argument, and an Account that isn't an owner, asking for nothing and changing nothing", async () => {
    const url = await installation("refusals");
    const before = await ownerHash(url);

    const piped = await runPiped(url, ["--email", ownerEmail, ...operatorArgs]);
    expect(piped.code).toBe(1);
    expect(piped.stderr).toContain("only from a terminal");
    expect(`${piped.stdout}${piped.stderr}`).not.toContain("assword: ");

    const argument = await runPiped(url, [
      "--email",
      ownerEmail,
      ...operatorArgs,
      "--password",
      newPassword,
    ]);
    expect(argument.code).toBe(1);
    expect(argument.stderr).toContain("--password is not supported");
    expect(argument.stderr).not.toContain(newPassword);

    const member = await runOnTerminal(
      url,
      ["--email", "member@example.test", ...operatorArgs],
      [newPassword, newPassword],
    );
    expect(member.code).toBe(1);
    expect(member.output).toContain("OWNER_PASSWORD_RESET_NOT_OWNER");
    expect(member.output).not.toContain("assword: ");

    expect(await ownerHash(url)).toBe(before);
    expect(
      await rows(
        url,
        "SELECT action FROM ekklesia_core_security_audit WHERE action = 'account.password.operator-reset'",
      ),
    ).toEqual([]);
  });
});
