import { Client, Pool, type PoolClient } from "pg";

/**
 * Accounts created before migration 0024 (ADR 0100 §3 and §8; #273, step 273e): a **test fixture**,
 * never a production path. From 0024 the creation rule refuses every new identifier outside it, for
 * every role and every import, with no exception. A test that needs an existing Account whose
 * identifier is outside the rule, as an earlier release could create, holds it the way such an Account
 * came to be: the Account table's owner lifts that one trigger for one transaction, inserts, and
 * restores it `ENABLE ALWAYS` before committing. Every other trigger, the capture included, fires as
 * for any insert, and the integrity check finds the trigger as released afterwards.
 *
 * Where the release history itself is what a test is about, it migrates through 0023 first instead
 * (`account-identifier-alignment.integration.ts`).
 *
 * `owner` is a connection as the database's owner role, or its URL; `work` runs on that connection,
 * inside the transaction.
 */
export async function asAccountsCreatedBefore0024<T>(
  owner: Client | Pool | string,
  work: (client: Client | PoolClient) => Promise<T>,
): Promise<T> {
  const client: Client | PoolClient =
    typeof owner === "string"
      ? new Client({ connectionString: owner })
      : owner instanceof Pool
        ? await owner.connect()
        : owner;
  if (typeof owner === "string") {
    client.on("error", () => undefined);
    await (client as Client).connect();
  }
  try {
    await client.query("BEGIN");
    try {
      // A database migrated only through 0023 has no creation rule to lift.
      const rule = await client.query(
        `SELECT 1 FROM pg_catalog.pg_trigger
          WHERE tgrelid = 'public.ekklesia_core_user'::regclass
            AND tgname = 'ekklesia_core_user_identifier_creation_rule'`,
      );
      const lifted = rule.rows.length > 0;
      if (lifted) {
        await client.query(
          'ALTER TABLE "ekklesia_core_user" DISABLE TRIGGER "ekklesia_core_user_identifier_creation_rule"',
        );
      }
      const result = await work(client);
      if (lifted) {
        // The audit's capture is deferred, and PostgreSQL alters no table with pending trigger
        // events, so it fires now rather than at commit; it records exactly what it would have.
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
        await client.query(
          'ALTER TABLE "ekklesia_core_user" ENABLE ALWAYS TRIGGER "ekklesia_core_user_identifier_creation_rule"',
        );
      }
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  } finally {
    if (typeof owner === "string") {
      await (client as Client).end().catch(() => undefined);
    } else if (owner instanceof Pool) {
      (client as PoolClient).release();
    }
  }
}
