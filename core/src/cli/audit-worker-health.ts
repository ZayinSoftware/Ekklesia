import { statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  AUDIT_WORKER_HEARTBEAT_FILE,
  evaluateAuditWorkerReadiness,
  readAuditWorkerStatus,
} from "../audit/worker-status.js";

/**
 * The audit worker's container healthcheck (ADR 0084 P4): `node core/dist/cli/audit-worker-health.js`.
 *
 * - `--liveness`: the process is alive (its heartbeat is less than two minutes old).
 * - default, readiness: alive, and both the sealer and the checkpoint signer finished a pass recently
 *   without stopping (`core/src/audit/worker-status.ts`). A worker that is running but whose sealing
 *   or signing has stopped is reported unhealthy, with one fixed line saying which. Behind the
 *   installer's closed door (ADR 0152 §6): alive, and it could begin.
 *
 * It reads two files in the container's own `/tmp` and nothing else: no database, no key.
 */
export function main(argv: readonly string[] = process.argv.slice(2), now = new Date()): number {
  let alive = false;
  try {
    alive = now.getTime() - statSync(AUDIT_WORKER_HEARTBEAT_FILE).mtimeMs < 120_000;
  } catch {
    alive = false;
  }
  if (!alive) {
    console.error("The audit worker is not alive.");
    return 1;
  }
  if (argv.includes("--liveness")) {
    return 0;
  }
  const readiness = evaluateAuditWorkerReadiness(readAuditWorkerStatus(), now);
  for (const reason of readiness.reasons) {
    console.error(reason);
  }
  return readiness.ready ? 0 : 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
