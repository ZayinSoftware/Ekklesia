import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * PostgreSQL readiness (issue #177).
 *
 * On a fresh volume the postgres image first runs a temporary server that listens only on the Unix
 * socket, before POSTGRES_DB exists. A socket `pg_isready` calls that server ready, so `up --wait`
 * returned before the database existed, and the upgrade smoke's restore failed with `database
 * "ekklesia" does not exist`. These are the Docker-free halves of the fix; the behaviour against a
 * real PostgreSQL held inside its first start is `scripts/test-postgres-readiness.sh`, which CI runs.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const execFileAsync = promisify(execFile);
const helper = path.join(repositoryRoot, "scripts", "lib", "postgres-readiness.sh");

async function source(relativePath: string): Promise<string> {
  return readFile(path.join(repositoryRoot, relativePath), "utf8");
}

async function postgresHealthCheck(relativePath: string): Promise<string> {
  const compose = parse(await source(relativePath)) as {
    services: Record<string, { healthcheck?: { test?: string[] } }>;
  };
  const test = compose.services.postgres?.healthcheck?.test ?? [];
  expect(test[0], relativePath).toBe("CMD-SHELL");
  expect(test, relativePath).toHaveLength(2);
  return test[1] ?? "";
}

describe("the PostgreSQL health checks", () => {
  it.each([
    "deploy/compose.yaml",
    "infrastructure/compose.yaml",
  ])("%s checks over TCP, which only the real server listens on", async (file) => {
    const check = await postgresHealthCheck(file);
    expect(check).toMatch(/^pg_isready -h 127\.0\.0\.1 /u);
    // Still the service's own user and database, from the container's environment (`$$` is
    // Compose's escape: the container's shell expands them, not Compose).
    expect(check).toMatch(/-U "?\$\$\{POSTGRES_USER\}"?/u);
    expect(check).toMatch(/-d "?\$\$\{POSTGRES_DB\}"?/u);
  });

  it("is exercised against a real first start in CI", async () => {
    const workflow = parse(await source(".github/workflows/ci.yml")) as {
      jobs: Record<string, { steps: { run?: string }[] }>;
    };
    const runs = workflow.jobs["infrastructure-smoke"]?.steps.map((step) => step.run ?? "") ?? [];
    expect(runs).toContain("bash scripts/test-postgres-readiness.sh");
  });
});

describe("the upgrade smoke's restore", () => {
  it("waits for the database itself, over TCP, before restoring into it", async () => {
    const deploy = await source("scripts/smoke-deploy.sh");
    expect(deploy).toContain('source "$repository_root/scripts/lib/postgres-readiness.sh"');
    const wait = deploy.indexOf("postgres_wait_for_database 90 ekklesia ekklesia");
    const restore = deploy.indexOf('<"$upgrade_fixture/database.sql"');
    expect(wait).toBeGreaterThan(0);
    expect(restore).toBeGreaterThan(wait);
    // Nothing between the wait and the restore that could hand the socket back to a starting server.
    expect(deploy.slice(wait, restore)).not.toMatch(/\bup\b|\brestart\b|\bstart\b/u);
  });
});

describe("postgres_wait_for_database", () => {
  let directory: string | undefined;

  afterEach(async () => {
    if (directory) {
      await rm(directory, { force: true, recursive: true });
      directory = undefined;
    }
  });

  /**
   * Runs the real helper under bash with a fake `docker compose` that answers each `exec` from a
   * script of outputs (the last one repeats), and records the arguments it was given.
   */
  async function waitWith(
    answers: readonly { output: string; status: number }[],
    attempts: number,
  ): Promise<{ calls: string[]; status: number; stderr: string }> {
    directory = await mkdtemp(path.join(tmpdir(), "postgres-readiness-"));
    const fake = path.join(directory, "compose");
    const answerFile = path.join(directory, "answers.json");
    const callFile = path.join(directory, "calls");
    await writeFile(answerFile, JSON.stringify(answers));
    await writeFile(
      fake,
      `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(callFile)}, JSON.stringify(process.argv.slice(2)) + "\\n");
const answers = JSON.parse(fs.readFileSync(${JSON.stringify(answerFile)}, "utf8"));
const made = fs.readFileSync(${JSON.stringify(callFile)}, "utf8").trim().split("\\n").length;
const answer = answers[Math.min(made, answers.length) - 1];
process.stdout.write(answer.output);
process.exit(answer.status);
`,
    );
    await chmod(fake, 0o755);
    const script = `source "$1"; postgres_wait_for_database "$2" app_user app_db "$3"`;
    let status = 0;
    let stderr = "";
    try {
      ({ stderr } = await execFileAsync("bash", [
        "-c",
        script,
        "wait",
        helper,
        String(attempts),
        fake,
      ]));
    } catch (error) {
      const failed = error as { code?: number; stderr?: string };
      status = failed.code ?? -1;
      stderr = failed.stderr ?? "";
    }
    const calls = (await readFile(callFile, "utf8")).trim().split("\n");
    return { calls, status, stderr };
  }

  it("keeps waiting while the database does not exist, and returns once it answers", async () => {
    const result = await waitWith(
      [
        { output: 'psql: error: FATAL:  database "app_db" does not exist', status: 2 },
        { output: "app_db", status: 0 },
      ],
      5,
    );
    expect(result.status).toBe(0);
    expect(result.calls).toHaveLength(2);
  });

  it("asks the container for the named database over TCP, with the password only in the container", async () => {
    const result = await waitWith([{ output: "app_db", status: 0 }], 3);
    expect(result.status).toBe(0);
    const call = JSON.parse(result.calls[0] ?? "[]") as string[];
    expect(call.slice(0, 3)).toEqual(["exec", "-T", "postgres"]);
    const inner = call.join(" ");
    expect(inner).toContain("--host 127.0.0.1");
    expect(call.slice(-2)).toEqual(["app_user", "app_db"]);
    // The container's own variable, expanded by the container's shell, never a value from here.
    expect(inner).toContain('PGPASSWORD="${POSTGRES_PASSWORD:-}"');
    expect(inner).toContain("--no-password");
  });

  it("does not take a running server's answer for another database as success", async () => {
    const result = await waitWith([{ output: "postgres", status: 0 }], 2);
    expect(result.status).toBe(1);
  });

  it.each([
    [
      'connection to server at "127.0.0.1", port 5432 failed: Connection refused',
      "nothing is accepting TCP connections yet",
    ],
    ['FATAL:  database "app_db" does not exist', "that database does not exist"],
    ['FATAL:  role "app_user" does not exist', "refused the credentials"],
    ['FATAL:  password authentication failed for user "app_user"', "refused the credentials"],
    ["FATAL:  the database system is starting up", "still starting up or shutting down"],
    ['service "postgres" is not running', "container is not running"],
    ["something else entirely", "an unexpected error"],
  ])("fails within its bound, saying what to check: %s", async (output, reason) => {
    const result = await waitWith([{ output, status: 2 }], 2);
    expect(result.status).toBe(1);
    expect(result.calls).toHaveLength(2);
    expect(result.stderr).toContain('"app_db" as "app_user" over TCP after 2 attempts');
    expect(result.stderr).toContain(reason);
    // psql's own message is classified, not repeated.
    expect(result.stderr).not.toContain(output);
  });
});
