import { Client, Pool, type PoolConfig } from "pg";
import { type DatabaseTransportPolicy, databaseTlsConnectionOptions } from "./transport.js";

export type PostgresPoolErrorCode = "POSTGRES_POOL_CONFIGURATION_INVALID";

/** Never carries the offending connection string, host, or underlying driver error. */
export class PostgresPoolError extends Error {
  readonly code: PostgresPoolErrorCode;

  constructor(code: PostgresPoolErrorCode) {
    super("PostgreSQL pool configuration is invalid.");
    this.name = "PostgresPoolError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

const maximumPostgresTimeoutMs = 2_147_483_647;

export interface PostgresPoolOptions {
  readonly connectionTimeoutMs?: number;
  /** Bounds both `query_timeout` and `statement_timeout`: `connectionTimeoutMs` alone only bounds
   * establishing a connection, not a hung query already running on one. */
  readonly operationTimeoutMs?: number;
  /** The most connections a pool opens. Omitted, it is the driver's own default, 10. A dedicated
   * client ignores it. */
  readonly maxConnections?: number;
  /** The validated transport policy (`./transport.js`). Omitted only by isolated unit-test and
   * single-domain factories that connect to a disposable loopback database; every production
   * executable passes one explicitly. When omitted, no `ssl` option is set and the connection is
   * plaintext — exactly the pre-existing development behavior. */
  readonly transport?: DatabaseTransportPolicy;
}

export interface PostgresPoolHandle {
  readonly close: () => Promise<void>;
  readonly pool: Pool;
}

function validateConnectionString(connectionString: string): string {
  if (connectionString.trim().length === 0) {
    throw new PostgresPoolError("POSTGRES_POOL_CONFIGURATION_INVALID");
  }
  let protocol: string;
  try {
    protocol = new URL(connectionString).protocol;
  } catch {
    throw new PostgresPoolError("POSTGRES_POOL_CONFIGURATION_INVALID");
  }
  if (protocol !== "postgres:" && protocol !== "postgresql:") {
    throw new PostgresPoolError("POSTGRES_POOL_CONFIGURATION_INVALID");
  }
  return connectionString;
}

/** Mirrors the validation already used by `core/src/identity/database.ts`,
 * `core/src/authorization/database.ts`, and `core/src/migrations/postgres-database.ts`: an
 * explicit timeout must be a positive safe integer no larger than PostgreSQL's own maximum, or it
 * is rejected as invalid configuration rather than silently passed through to `pg`. */
function validateTimeout(value: unknown): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > maximumPostgresTimeoutMs
  ) {
    throw new PostgresPoolError("POSTGRES_POOL_CONFIGURATION_INVALID");
  }
  return value;
}

/**
 * Keeps a connection the server ends from becoming an unhandled Node.js error, on every client of
 * `pool`, whether it is idle or held by a caller.
 *
 * pg's own documentation requires an error listener on the pool: an idle client can be terminated by
 * the server (a database restart, a killed backend, a dropped network) after being returned to the
 * pool, and the pool reports that as an 'error' event on itself. The pool listens only on its idle
 * clients, though: while a caller holds one, from `pool.connect()` to `release()`, the client has no
 * listener at all, and pg reports the end of its connection as an 'error' event on that client,
 * whether it was between two queries or had just failed one (#229). Without a listener of its own,
 * one database restart during a transaction would crash the process.
 *
 * Nothing is hidden from the caller: the query in flight, and every later query on that client,
 * rejects, and the pool discards the client when it is released.
 */
export function guardPostgresPoolErrors(pool: Pool): void {
  pool.on("error", () => undefined);
  pool.on("connect", (client) => {
    client.on("error", () => undefined);
  });
}

/**
 * Ekklesia's one shared, validated `pg.Pool` constructor for a single physical database
 * connection meant to back more than one typed Drizzle view (for example Core's identity and
 * authorization schemas sharing one pool in `apps/api`) — one pool, one mandatory error listener,
 * one `close()`. Building the pool performs no network I/O until a query is issued, and this
 * function is only ever invoked by explicit caller code — never during module import.
 *
 * This does not replace `createIdentityDrizzleDatabase` or `createAuthorizationDrizzleDatabase`:
 * those remain independent, self-contained factories (each owns a private pool and its own
 * `close()`) for callers — tests included — that only need one domain. Use this function, plus
 * `createIdentityDrizzleView`/`createAuthorizationDrizzleView`, specifically when more than one
 * domain must share one physical connection pool.
 */
export function createValidatedPostgresPool(
  connectionString: string,
  options: PostgresPoolOptions = {},
): PostgresPoolHandle {
  const { maxConnections } = options;
  if (
    maxConnections !== undefined &&
    (!Number.isSafeInteger(maxConnections) || maxConnections < 1)
  ) {
    throw new PostgresPoolError("POSTGRES_POOL_CONFIGURATION_INVALID");
  }
  const pool = new Pool({
    ...validatedPostgresConfig(connectionString, options),
    ...(maxConnections === undefined ? {} : { max: maxConnections }),
  });
  guardPostgresPoolErrors(pool);

  return Object.freeze({
    close: () => pool.end(),
    pool,
  });
}

/**
 * A connection of its own, outside any pool, with exactly the validation and transport policy
 * `createValidatedPostgresPool` applies. For the few holders of a session-level lock (the security
 * audit sealer's claim, ADR 0080 §6): a lock taken on a pooled connection would outlive its holder
 * on a connection the pool hands to someone else. Not connected yet; the caller connects it, and
 * owns closing it.
 */
export function createValidatedPostgresClient(
  connectionString: string,
  options: PostgresPoolOptions = {},
): Client {
  const client = new Client(validatedPostgresConfig(connectionString, options));
  // As for the pool: a server-initiated termination must not become an unhandled error.
  client.on("error", () => undefined);
  return client;
}

function validatedPostgresConfig(
  connectionString: string,
  options: PostgresPoolOptions,
): PoolConfig {
  const validatedConnectionString = validateConnectionString(connectionString);
  const validatedConnectionTimeoutMs = validateTimeout(options.connectionTimeoutMs);
  const validatedOperationTimeoutMs = validateTimeout(options.operationTimeoutMs);
  // `databaseTlsConnectionOptions` also rejects a URL carrying its own TLS parameters, so the
  // pinned driver's `Object.assign({}, config, parse(connectionString))` precedence can never
  // silently replace the policy's `ssl` object with a weaker one.
  const ssl =
    options.transport === undefined
      ? undefined
      : databaseTlsConnectionOptions(validatedConnectionString, options.transport);
  const poolConfig: PoolConfig = {
    connectionString: validatedConnectionString,
    ...(ssl === undefined ? {} : { ssl }),
    ...(validatedConnectionTimeoutMs === undefined
      ? {}
      : { connectionTimeoutMillis: validatedConnectionTimeoutMs }),
    ...(validatedOperationTimeoutMs === undefined
      ? {}
      : {
          query_timeout: validatedOperationTimeoutMs,
          statement_timeout: validatedOperationTimeoutMs,
        }),
  };

  return poolConfig;
}
