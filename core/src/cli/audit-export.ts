import { constants, promises as fs } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isSecurityAuditError } from "../audit/errors.js";
import { exportSecurityAudit } from "../audit/export.js";
import { readSecurityAuditHostEvidence } from "../audit/host-evidence.js";
import { createValidatedPostgresPool } from "../database/index.js";
import { loadHostConfiguration } from "../host/index.js";
import {
  AuditCommandUsageError,
  operatingSystemUser,
  parseAuditArguments,
  requireOperatorLabel,
  singleValue,
} from "./audit-arguments.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";

/**
 * `pnpm audit:export -- --out <file>|- --operator <label>` (ADR 0080 §9; plan task 12): the host
 * operator's full, verifiable export (`core/src/audit/export-format.ts`). `--out -` writes to
 * standard output, for `docker compose run --rm -T migrate … > export.jsonl`; a file is created with
 * mode 600 and never over an existing one. It records `audit.export` (counts only) with the export,
 * or nothing when the export could not be written whole; a file left by a failed export is removed.
 *
 * Kept off this server, apart from database backups, an export is an anchor. Verify it anywhere with
 * the standalone verifier: `node core/dist/cli/audit-verify-export.js <file> --public-key …`.
 */

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let out: string;
  let label: string;
  try {
    const parsed = parseAuditArguments(argv, { values: ["--out", "--operator"] });
    label = requireOperatorLabel(parsed);
    const target = singleValue(parsed, "--out");
    if (target === undefined) {
      throw new AuditCommandUsageError("--out <file> is required (- for standard output).");
    }
    out = target;
  } catch (error) {
    if (error instanceof AuditCommandUsageError) {
      console.error(error.message);
      console.error("Usage: pnpm audit:export -- --out <file>|- --operator <label>");
      return 64;
    }
    throw error;
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (typeof databaseUrl !== "string" || databaseUrl.trim() === "") {
    console.error("DATABASE_URL is not configured.");
    return 1;
  }
  const toStdout = out === "-";
  const path = toStdout ? undefined : resolve(out);
  let handle: fs.FileHandle | undefined;
  if (path !== undefined) {
    try {
      handle = await fs.open(
        path,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
    } catch {
      console.error("The export file could not be created (it may already exist).");
      return 1;
    }
  }
  const write = async (text: string) => {
    if (handle !== undefined) {
      await handle.write(text);
    } else if (!process.stdout.write(text)) {
      await new Promise<void>((done) => process.stdout.once("drain", done));
    }
  };
  const host = await readSecurityAuditHostEvidence(loadHostConfiguration(process.env).audit);
  const transport = resolveExecutableDatabaseTransport(databaseUrl);
  const { pool, close } = createValidatedPostgresPool(databaseUrl, {
    connectionTimeoutMs: 10_000,
    operationTimeoutMs: 600_000,
    transport,
  });
  let succeeded = false;
  try {
    const summary = await exportSecurityAudit(
      pool,
      write,
      { label, systemUser: operatingSystemUser() },
      host.publicKey.status === "ok"
        ? [
            {
              keyId: host.publicKey.keyId,
              publicKey: host.publicKey.rawPublicKey.toString("base64"),
            },
          ]
        : [],
    );
    if (handle !== undefined) {
      await handle.sync();
    }
    succeeded = true;
    console.error(
      `Exported ${summary.links} links, ${summary.records} records, and ${summary.checkpoints} checkpoints (head ${summary.head ?? "none"}); recorded audit.export ${summary.recordId}.`,
    );
    return 0;
  } catch (error) {
    console.error(
      isSecurityAuditError(error) ? error.message : "The security audit could not be exported.",
    );
    return 1;
  } finally {
    await handle?.close().catch(() => undefined);
    if (!succeeded && path !== undefined) {
      await fs.unlink(path).catch(() => undefined);
    }
    await close().catch(() => undefined);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      process.exitCode = 1;
    },
  );
}
