import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { encodeEkklesiaUserId, isEkklesiaUserId, isPlainEkklesiaUserId } from "@ekklesia/contracts";
import {
  bootstrapPlatformOwner,
  createAuthorizationDrizzleDatabase,
  PlatformOwnerBootstrapError,
} from "../authorization/index.js";
import { accountIdentifierForDisplay } from "../identity/index.js";
import { parseBootstrapArguments } from "./account-arguments.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";
import { argumentExactness, argumentRefusal } from "./exact-arguments.js";

class BootstrapCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BootstrapCliError";
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const refusal = argumentRefusal(argumentExactness(argv), "an Account");
  if (refusal !== undefined) {
    throw new BootstrapCliError(refusal);
  }
  // Exactly the identifier given (ADR 0100 §2, §8): a literal one is taken unchanged, never decoded;
  // an encoded one is decoded strictly, once. The contract accepts it, or refuses it. It is never
  // another value, which could make another Account the platform owner.
  const parsed = parseBootstrapArguments(argv);
  if (!parsed.ok) {
    throw new BootstrapCliError(parsed.message);
  }
  const exactUserId = parsed.value.userId;
  if (!isEkklesiaUserId(exactUserId)) {
    throw new BootstrapCliError(
      "The provided user id can't be used exactly as given, so no Account was chosen. No changes were made.",
    );
  }

  // Read only when this command actually executes — never merely by importing this module (see
  // isDirectExecution() below) or any module it imports.
  const databaseUrl = process.env.DATABASE_URL;
  if (typeof databaseUrl !== "string" || databaseUrl.trim().length === 0) {
    throw new BootstrapCliError("DATABASE_URL is required.");
  }

  // Asserted before the connection is constructed, so an unsafe production transport never opens
  // a client at all.
  const transport = resolveExecutableDatabaseTransport(databaseUrl);
  const { close, db } = createAuthorizationDrizzleDatabase(databaseUrl, {
    connectionTimeoutMs: 10_000,
    operationTimeoutMs: 10_000,
    transport,
  });
  try {
    // One correlation id for this run (ADR 0080 §2), so its audit record can be found by it.
    await bootstrapPlatformOwner(db, {
      correlationId: `cli-${randomUUID()}`,
      userId: exactUserId,
    });
    // Shown safely (ADR 0099 decision 7): a hidden character as its code point, never raw on the
    // terminal; an identifier that isn't plain is also given by its encoded form, exactly.
    console.log(
      isPlainEkklesiaUserId(exactUserId)
        ? `Platform-owner bootstrap complete for user "${exactUserId}".`
        : `Platform-owner bootstrap complete for user "${accountIdentifierForDisplay(exactUserId)}" (encoded: ${encodeEkklesiaUserId(exactUserId)}).`,
    );
  } finally {
    await close().catch(() => undefined);
  }
}

function reportBootstrapCliError(error: unknown): void {
  if (error instanceof BootstrapCliError) {
    console.error(error.message);
    return;
  }
  if (error instanceof PlatformOwnerBootstrapError) {
    console.error(`[${error.code}] ${error.message}`);
    return;
  }
  console.error("Platform-owner bootstrap failed unexpectedly.");
}

function isDirectExecution(): boolean {
  const entrypoint = process.argv[1];
  return (
    entrypoint !== undefined && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href
  );
}

if (isDirectExecution()) {
  main().catch((error: unknown) => {
    reportBootstrapCliError(error);
    process.exitCode = 1;
  });
}
