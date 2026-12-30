import path from "node:path";
import { pathToFileURL } from "node:url";
import { createIdentityDrizzleDatabase } from "../identity/index.js";
import { isOwnerSignIn } from "../identity/owner-sign-in-check.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";

/**
 * Says whether an address and password are a platform owner's, for the guided setup on an installed
 * server (ADR 0135 §8). `deploy/ekklesia-setup` runs it on the server, with the installation's own
 * connection, also while the API is stopped:
 *
 *   docker compose run --rm -T migrate node core/dist/cli/verify-owner-sign-in.js
 *
 * Both come on standard input, each ended by a NUL, and never as an argument. It says nothing of them.
 * Exit status: 0 they are; 3 they are not; 1 it could not be checked.
 */
export const NOT_AN_OWNER_EXIT_STATUS = 3;

const FAILED = "The owner's sign-in could not be checked.";

/** The address and the password of standard input. */
export function readOwnerSignIn(input: string): { email: string; password: string } | undefined {
  const [email, password, rest, ...more] = input.split("\0");
  return email && password && rest === "" && more.length === 0 ? { email, password } : undefined;
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  let typed = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    typed += chunk;
  }
  const signIn = readOwnerSignIn(typed);
  if (databaseUrl === undefined || signIn === undefined) {
    throw new Error(FAILED);
  }
  const identity = createIdentityDrizzleDatabase(databaseUrl, {
    connectionTimeoutMs: 10_000,
    operationTimeoutMs: 30_000,
    transport: resolveExecutableDatabaseTransport(databaseUrl),
  });
  try {
    process.exitCode = (await isOwnerSignIn(identity.db, signIn)) ? 0 : NOT_AN_OWNER_EXIT_STATUS;
  } finally {
    await identity.close().catch(() => undefined);
  }
}

const entrypoint = process.argv[1];
if (entrypoint !== undefined && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  main().catch(() => {
    // Never the caught value: it may carry the connection, SQL, or what was typed.
    console.error(FAILED);
    process.exitCode = 1;
  });
}
