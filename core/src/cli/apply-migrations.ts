import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { formatMigrationApplyReport } from "./migration-report.js";
import {
  assertApplyConnection,
  discoverRepositoryMigrations,
  resolveMigrationConnection,
} from "./migration-command-support.js";
import { reportMigrationCommandError } from "./migration-command-errors.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  type MigrationApproval,
  type MigrationApprovalProvider,
} from "../migrations/index.js";

/**
 * `apply-migrations` applies every pending migration, in one transaction.
 *
 *   node core/dist/cli/apply-migrations.js [--approve <module>:<migration>@<sha256>]... [--only-approved]
 *
 * A destructive migration is applied only with an approval of exactly it: its identity and checksum,
 * as the plan shows them. `--approve` states one that was given; without it, a plan with a destructive
 * migration is refused whole, as always. `--only-approved` says that the approvals are the whole plan:
 * the pending migrations are exactly those, or nothing is applied, also when an approved one, or every
 * one, is no longer pending. It is how the installer hands on the owner's approval of a module's plan
 * (ADR 0143 §4).
 */
const APPROVAL = /^([a-z][a-z0-9-]{0,63}):([A-Za-z0-9_-]{1,200})@([0-9a-f]{64})$/u;

class ApplyArgumentsError extends Error {}

export interface ApplyArguments {
  readonly approvals: readonly MigrationApproval[];
  readonly onlyApproved: boolean;
}

export function parseApplyArguments(argv: readonly string[]): ApplyArguments {
  const approvals: MigrationApproval[] = [];
  const onlyApproved = argv.at(-1) === "--only-approved";
  const stated = onlyApproved ? argv.slice(0, -1) : argv;
  for (let index = 0; index < stated.length; index += 2) {
    const [, moduleId, tag, checksum] =
      (stated[index] === "--approve" && APPROVAL.exec(stated[index + 1] ?? "")) || [];
    if (moduleId === undefined || tag === undefined || checksum === undefined) {
      throw new ApplyArgumentsError(
        "Usage: apply-migrations [--approve <module>:<migration>@<sha256>]... [--only-approved]",
      );
    }
    approvals.push({ checksum, identity: `${moduleId}:${tag}`, moduleId });
  }
  return { approvals: Object.freeze(approvals), onlyApproved };
}

async function main(): Promise<void> {
  const stated = parseApplyArguments(process.argv.slice(2));
  const approvals: MigrationApprovalProvider = { getApprovals: async () => stated.approvals };
  const aggregate = await discoverRepositoryMigrations();
  // Split-role mode uses the owner role's own connection; single-role mode uses DATABASE_URL, as
  // before (ADR 0084). Never one as a fallback for the other.
  const connection = resolveMigrationConnection(aggregate);
  assertApplyConnection(connection);
  const databaseUrl = connection.databaseUrl;
  // Resolved and asserted before any client exists: an unsafe production transport fails
  // here rather than after opening a connection.
  const transport =
    typeof databaseUrl === "string" ? resolveExecutableDatabaseTransport(databaseUrl) : undefined;
  const database = createPostgresMigrationDatabase(databaseUrl, {
    ...(transport === undefined ? {} : { transport }),
  });
  const result = await applyModuleMigrations({
    aggregate,
    approvals,
    database,
    exactPlan: stated.onlyApproved,
    // One correlation id for this run, on every `migrations.apply` record it writes (ADR 0080 §2).
    operatorRun: { correlationId: `cli-${randomUUID()}` },
    ...(connection.privileges === undefined ? {} : { privileges: connection.privileges }),
  });

  for (const line of formatMigrationApplyReport(result)) {
    console.log(line);
  }
}

function isDirectExecution(): boolean {
  const entrypoint = process.argv[1];
  return (
    entrypoint !== undefined && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href
  );
}

if (isDirectExecution()) {
  main().catch((error: unknown) => {
    if (error instanceof ApplyArgumentsError) {
      console.error(error.message);
      process.exitCode = 64;
      return;
    }
    reportMigrationCommandError(error);
    process.exitCode = 1;
  });
}
