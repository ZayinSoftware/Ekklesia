import { createPublicKey } from "node:crypto";
import { writeFileSync } from "node:fs";
import { access, constants } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { writeSecurityAuditPublicKeyFile } from "../audit/checkpoint-file.js";
import {
  checkSecurityAuditStandby,
  startSecurityAuditCheckpointer,
} from "../audit/checkpointer.js";
import { SECURITY_AUDIT_DIR_ENV, SECURITY_AUDIT_SIGNING_KEY_ENV } from "../audit/host-evidence.js";
import { startSecurityAuditSealer } from "../audit/sealer.js";
import {
  isSecurityAuditSigningKeyError,
  loadSecurityAuditSigningKey,
  type SecurityAuditSigningKey,
} from "../audit/signing-key.js";
import { waitBehindInstallerDoor } from "../audit/worker-door.js";
import {
  AUDIT_WORKER_HEARTBEAT_FILE,
  createAuditWorkerStatusWriter,
} from "../audit/worker-status.js";
import { createValidatedPostgresClient, createValidatedPostgresPool } from "../database/index.js";
import { installerDoorIsClosed } from "../host/installer-door.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";
import {
  resolveSealerConnection,
  type SealerConnection,
  SealerConnectionError,
  verifySealerSession,
} from "./sealer-connection.js";

/**
 * The audit worker (ADR 0084 §6, P4; #197; Stage 2 implementation plan, task 12):
 * `node core/dist/cli/audit-worker.js`, the reference deployment's `audit` service.
 *
 * It does the audit's two jobs, and nothing else runs them in a converted installation:
 * - **the sealer** (`core/src/audit/sealer.ts`): seals committed records into the chain, checks
 *   every audit protection first, and re-baselines after a restore onto another cluster;
 * - **the checkpoint signer** (`core/src/audit/checkpointer.ts`): checkpoints the sealed chain,
 *   signs each checkpoint with the key mounted only here, and keeps the host's checkpoint file.
 *
 * Each holds its own claim (a session advisory lock on a dedicated connection, with a generation
 * fence), so a second worker waits, and one whose claim is superseded cannot commit stale progress.
 * A worker killed outright loses its locks with its connections, and the next one claims and
 * continues. On `SIGTERM` or `SIGINT` the sealer finishes its pass and releases its claim, then the
 * signer checkpoints what was sealed and releases its own, then the pool closes.
 *
 * It loads no module code (a test holds its import graph to that), and reads no identity, storage,
 * mail, or module secret. Its database connection (`resolveSealerConnection`):
 * - `EKKLESIA_SEALER_DATABASE_URL`: the sealer role's, `<database>_sealer` (ADR 0084 P4), which can
 *   insert links, move only the sealer's progress, and call the re-baseline and the checkpoint
 *   functions, and nothing more;
 * - otherwise `DATABASE_URL`, in single-role mode only (an installation not yet converted). The
 *   runtime role's or the owner's URL is refused: nothing falls back to another credential.
 *
 * - `EKKLESIA_AUDIT_SIGNING_KEY_FILE` (optional): the private key. If set and unusable (missing,
 *   unsafe permissions, wrong owner, not Ed25519), the worker **refuses to start** rather than sign
 *   nothing silently. If unset, checkpoints are recorded unsigned, which Doctor reports.
 * - `EKKLESIA_AUDIT_DIR` (optional): where the checkpoint file is kept, outside the database's backup
 *   set, with the key's public half (`signing-key.pub`) beside it. If unset, no file is written,
 *   which Doctor reports.
 * - `EKKLESIA_MODULE_REQUESTS_DIR` (optional): where this server's installer closes the door while it
 *   tries a change that it can still undo (ADR 0152 §6). The worker then checks that it could begin,
 *   says so, and seals, signs and writes nothing until the door is open. One that already works goes on
 *   when the door closes: a change of modules leaves it running, and a platform update replaces it.
 *
 * Liveness and readiness are separate files (`core/src/audit/worker-status.ts`); the container's
 * healthcheck (`audit-worker-health.js`) is unhealthy while either job has stopped.
 */

function log(line: string): void {
  console.error(line);
}

/** The liveness file: written at start and every 30 s while the process runs. */
export { AUDIT_WORKER_HEARTBEAT_FILE };

/** How long the worker waits between attempts to reach the database before it starts. */
export const AUDIT_WORKER_VERIFY_RETRY_MS = 5_000;

type StartCheck = "verified" | "refused" | "stopped";

/**
 * Checks the connected session (`verifySealerSession`) before either job starts, so a credential
 * that reaches the wrong role never seals or signs anything. A database that cannot be reached yet
 * is retried, as the jobs themselves would; a wrong role is refused at once. SIGTERM or SIGINT while
 * waiting stops the worker cleanly.
 */
async function checkSessionBeforeStarting(
  connect: () => Promise<{
    query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
    end: () => Promise<void>;
  }>,
  connection: SealerConnection,
): Promise<StartCheck> {
  let stopped = false;
  let wake: (() => void) | undefined;
  const onStop = () => {
    stopped = true;
    wake?.();
  };
  process.once("SIGTERM", onStop);
  process.once("SIGINT", onStop);
  let waiting = false;
  try {
    while (!stopped) {
      heartbeat();
      let client: Awaited<ReturnType<typeof connect>> | undefined;
      try {
        client = await connect();
        const session = client;
        await verifySealerSession(
          { query: (text, values) => session.query(text, values) },
          connection,
        );
        return "verified";
      } catch (error) {
        if (error instanceof SealerConnectionError) {
          log(`The audit worker will not start: ${error.message}`);
          return "refused";
        }
        if (!waiting) {
          log(
            "The audit worker cannot connect to the database yet: it is not reachable, or it refused this credential. The worker keeps trying, and checks which role it connects as before it starts.",
          );
          waiting = true;
        }
      } finally {
        await client?.end().catch(() => undefined);
      }
      await new Promise<void>((resolveWait) => {
        wake = resolveWait;
        // Referenced on purpose: while it waits, this timer is all that keeps the process alive.
        setTimeout(resolveWait, AUDIT_WORKER_VERIFY_RETRY_MS);
      });
      wake = undefined;
    }
    return "stopped";
  } finally {
    process.removeListener("SIGTERM", onStop);
    process.removeListener("SIGINT", onStop);
  }
}

/** Waits while the installer keeps the door closed (`waitBehindInstallerDoor`), or until it is stopped. */
async function waitForInstaller(
  pool: Parameters<typeof checkSecurityAuditStandby>[0]["pool"],
  directory: string | null,
  status: ReturnType<typeof createAuditWorkerStatusWriter>,
): Promise<"open" | "stopped"> {
  const stopping = new AbortController();
  const onStop = () => stopping.abort();
  process.once("SIGTERM", onStop);
  process.once("SIGINT", onStop);
  try {
    return await waitBehindInstallerDoor({
      isClosed: () => installerDoorIsClosed(process.env.EKKLESIA_MODULE_REQUESTS_DIR),
      check: () => checkSecurityAuditStandby({ pool, directory }),
      record: (outcome) => {
        heartbeat();
        status.waiting(outcome);
      },
      log,
      signal: stopping.signal,
    });
  } finally {
    process.removeListener("SIGTERM", onStop);
    process.removeListener("SIGINT", onStop);
  }
}

function heartbeat(): void {
  try {
    writeFileSync(AUDIT_WORKER_HEARTBEAT_FILE, `${new Date().toISOString()}\n`);
  } catch {
    // No writable /tmp outside the container: the healthcheck is the file's only reader.
  }
}

export async function main(): Promise<number> {
  let connection: SealerConnection;
  try {
    connection = resolveSealerConnection(process.env);
  } catch (error) {
    log(
      error instanceof SealerConnectionError
        ? `The audit worker will not start: ${error.message}`
        : "The audit worker will not start: its database connection is not configured correctly.",
    );
    return 1;
  }
  const databaseUrl = connection.databaseUrl;
  log(
    connection.mode === "sealer"
      ? "The audit worker connects as the sealer role (ADR 0084 P4)."
      : "The audit worker connects with DATABASE_URL: single-role mode, an installation not yet converted to the database roles (ADR 0084).",
  );
  const keyPath = process.env[SECURITY_AUDIT_SIGNING_KEY_ENV]?.trim();
  let signingKey: SecurityAuditSigningKey | null = null;
  if (keyPath !== undefined && keyPath !== "") {
    try {
      signingKey = await loadSecurityAuditSigningKey(keyPath);
    } catch (error) {
      log(
        isSecurityAuditSigningKeyError(error)
          ? `The audit worker will not start: ${error.message} (${error.code}).`
          : "The audit worker will not start: the signing key could not be loaded.",
      );
      return 1;
    }
    log(`Audit signing key loaded: fingerprint ${signingKey.keyId}.`);
  } else {
    log(
      `No audit signing key is configured (${SECURITY_AUDIT_SIGNING_KEY_ENV}): checkpoints will be recorded UNSIGNED, which proves nothing against anyone who can write the database.`,
    );
  }
  const directory = process.env[SECURITY_AUDIT_DIR_ENV]?.trim() || null;
  if (directory === null) {
    log(
      `No audit directory is configured (${SECURITY_AUDIT_DIR_ENV}): no checkpoint file will be kept, so there is no anchor outside the database.`,
    );
  }

  const cannotWrite = "The audit worker will not start: it cannot write to the audit directory.";
  if (directory !== null) {
    try {
      await access(directory, constants.W_OK);
    } catch {
      log(cannotWrite);
      return 1;
    }
  }

  const transport = resolveExecutableDatabaseTransport(databaseUrl);
  const options = { connectionTimeoutMs: 10_000, operationTimeoutMs: 300_000, transport };
  const { pool, close } = createValidatedPostgresPool(databaseUrl, options);
  const connect = async () => {
    const client = createValidatedPostgresClient(databaseUrl, options);
    try {
      await client.connect();
    } catch (error) {
      await client.end().catch(() => undefined);
      throw error;
    }
    return client;
  };
  const started = await checkSessionBeforeStarting(connect, connection);
  if (started !== "verified") {
    await close().catch(() => undefined);
    return started === "refused" ? 1 : 0;
  }
  log(
    connection.mode === "sealer"
      ? "The audit worker's session is the sealer role."
      : "The audit worker's session is on a database not converted to the database roles.",
  );
  const status = createAuditWorkerStatusWriter();
  heartbeat();
  if ((await waitForInstaller(pool, directory, status)) === "stopped") {
    await close().catch(() => undefined);
    return 0;
  }
  if (signingKey !== null && directory !== null) {
    // The public half, beside the checkpoint file, for Doctor and verification (which never mount
    // the key's directory). Written only by this process, from the key it holds.
    try {
      await writeSecurityAuditPublicKeyFile(
        directory,
        createPublicKey(signingKey.privateKey).export({ format: "pem", type: "spki" }).toString(),
      );
    } catch {
      log(cannotWrite);
      await close().catch(() => undefined);
      return 1;
    }
  }
  const sealer = startSecurityAuditSealer({
    pool,
    connect,
    log,
    onPass: (outcome) => status.record("sealer", outcome),
  });
  const checkpointer = startSecurityAuditCheckpointer({
    pool,
    connect,
    signingKey,
    directory,
    log,
    onPass: (outcome) => status.record("checkpointer", outcome),
  });

  return new Promise<number>((resolveExit) => {
    let stopping = false;
    const stop = () => {
      if (stopping) {
        return;
      }
      stopping = true;
      status.stopping();
      log(
        "The audit worker is stopping: sealing finishes its pass, then a final checkpoint covers what was sealed.",
      );
      // The sealer first, so the signer's final checkpoint covers its last links; each releases its
      // claim before the pool closes.
      sealer
        .stop()
        .catch(() => undefined)
        .then(() => checkpointer.stop())
        .catch(() => undefined)
        .finally(() => {
          close()
            .catch(() => undefined)
            .finally(() => resolveExit(0));
        });
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    // Keeps the event loop alive (both jobs' timers are unreferenced), and says so.
    const keepAlive = setInterval(heartbeat, 30_000);
    process.once("exit", () => clearInterval(keepAlive));
  });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => {
      process.exit(code);
    },
    () => {
      log("The audit worker stopped on an unexpected error.");
      process.exit(1);
    },
  );
}
