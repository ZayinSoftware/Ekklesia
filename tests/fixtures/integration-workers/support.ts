// Fixture support for scripts/test-integration-workers.sh (issue #298). Each fixture suite records
// which cluster it reached, from inside its worker, so the lifecycle test can prove the assignment.
import { createHash } from "node:crypto";
import { readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

const records = process.env.FIXTURE_RECORDS ?? "";

export function suiteName(testPath: string | undefined): string {
  return path.basename(testPath ?? "unknown").replace(/\.integration\.ts$/u, "");
}

/** Runs one query on the worker's own cluster, as its administrator. */
export async function admin<T extends pg.QueryResultRow>(sql: string): Promise<T[]> {
  const client = new pg.Client({ connectionString: process.env.EKKLESIA_TEST_POSTGRES_ADMIN_URL });
  await client.connect();
  try {
    return (await client.query<T>(sql)).rows;
  } finally {
    await client.end();
  }
}

/** Records the cluster this worker reached: its identity, endpoint, and a digest of its password. */
export async function record(suite: string, extra: Record<string, unknown> = {}): Promise<void> {
  const url = new URL(process.env.EKKLESIA_TEST_POSTGRES_ADMIN_URL ?? "");
  const [row] = await admin<{ id: string }>(
    "SELECT system_identifier::text AS id FROM pg_control_system()",
  );
  const postgresUrls = Object.values(process.env).filter((value) =>
    value?.includes("postgresql://"),
  ).length;
  await writeFile(
    path.join(records, `${suite}.json`),
    JSON.stringify({
      cluster: row?.id,
      credential: createHash("sha256").update(url.password).digest("hex").slice(0, 16),
      endpoint: `${url.hostname}:${url.port}`,
      postgresUrls,
      suite,
      ...extra,
    }),
  );
}

/** Waits until `count` suites have recorded, across every worker. */
export async function barrier(count: number, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while ((await readdir(records)).filter((name) => name.endsWith(".json")).length < count) {
    if (Date.now() > deadline) {
      throw new Error(`only some of ${count} fixture suites recorded in time`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
