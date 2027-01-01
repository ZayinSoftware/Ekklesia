import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadHostConfiguration } from "../host/index.js";
import {
  createIdentityConfig,
  createIdentityDrizzleDatabase,
  switchOffIdentityTelemetry,
} from "../identity/index.js";
import { isSessionKept, takeKeptSession } from "../identity/kept-session.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";

/**
 * Whether people stay signed in through an update of the platform (ADR 0152 §5, step 6). The installer
 * runs it on the server, with the installation's own configuration, while nobody is answered:
 *
 *   docker compose run --rm -T migrate node core/dist/cli/kept-session.js take
 *   docker compose run --rm -T migrate node core/dist/cli/kept-session.js verify
 *
 * `take`, with the installed release, prints the cookie of somebody who is signed in, or nothing when
 * nobody is. `verify`, with the new release, reads that cookie on standard input. It says nothing else of
 * either, and changes nothing. Exit status: 0 done, or still signed in; 3 signed out; 1 it could not be
 * checked.
 */
export const SIGNED_OUT_EXIT_STATUS = 3;

const FAILED = "Whether people stay signed in could not be checked.";

async function main(args: readonly string[]): Promise<void> {
  switchOffIdentityTelemetry(process.env);
  const [command] = args;
  const databaseUrl = process.env.DATABASE_URL;
  if (
    databaseUrl === undefined ||
    args.length !== 1 ||
    (command !== "take" && command !== "verify")
  ) {
    throw new Error(FAILED);
  }
  const host = loadHostConfiguration(process.env);
  const config = createIdentityConfig(host.identity, { environment: host.environment });
  let cookie = "";
  if (command === "verify") {
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) {
      cookie += chunk;
    }
    if (cookie.trim() === "") {
      throw new Error(FAILED);
    }
  }
  const identity = createIdentityDrizzleDatabase(databaseUrl, {
    connectionTimeoutMs: 10_000,
    operationTimeoutMs: 30_000,
    transport: resolveExecutableDatabaseTransport(databaseUrl),
  });
  try {
    if (command === "take") {
      const taken = await takeKeptSession(identity.db, config);
      if (taken !== undefined) {
        console.log(taken);
      }
    } else if (!(await isSessionKept(identity.db, config, cookie.trim()))) {
      process.exitCode = SIGNED_OUT_EXIT_STATUS;
    }
  } finally {
    await identity.close().catch(() => undefined);
  }
}

const entrypoint = process.argv[1];
if (entrypoint !== undefined && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  main(process.argv.slice(2)).catch(() => {
    // Never the caught value: it may carry the connection, SQL, or the cookie.
    console.error(FAILED);
    process.exitCode = 1;
  });
}
