import type { EkklesiaUserId } from "@ekklesia/contracts";
import { type SecurityAuditRecordInput, securityAuditContextFields } from "@ekklesia/core/audit";
import type { AuthorizationPlatformOwnerPort } from "@ekklesia/core/authorization";
import type { BackupRequests } from "@ekklesia/core/backup";
import { backupStanding, type InstallationReportReading } from "@ekklesia/core/diagnostics";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import { Hono } from "hono";
import { getAuthorizedPrincipal, requireTrustedOrigin } from "./authorization-middleware.js";
import { CORE_MUTATION_MAX_BODY_BYTES, platformBodyLimit } from "./body-limits.js";
import { refuseCrossSite } from "./fetch-metadata.js";
import { requirePlatformOwner } from "./platform-owner-gate.js";
import { serviceAuditContext } from "./request-audit-context.js";

/**
 * "Back up now" (ADR 0167 §13): an owner asks this server for a backup, without waiting for the night's.
 *
 * The API can make none. It leaves this server one fixed request, and `installation-system-routes.ts`
 * says what becomes of it. It is the platform owner's alone, behind the cross-site refusal and a trusted
 * `Origin`, and asks for no password again: it reads nothing out, and changes nothing but the backups.
 *
 * - The request is recorded in the security audit before it is made. One that can't be recorded isn't.
 * - While one waits, or a backup is under way, that one is what was asked for, and nothing more is.
 *   Looking, recording and asking are one step, so two people who press at the same moment ask for one.
 */

export const INSTALLATION_BACKUP_PATH = "/api/v1/installation/backup";

export interface InstallationBackupOptions {
  readonly requests: BackupRequests;
  /** Reads the installation report afresh. */
  readonly readInstallationReport: () => Promise<InstallationReportReading>;
  /** Appends to the security audit. */
  readonly record: (record: SecurityAuditRecordInput) => Promise<unknown>;
  /** Tests only. */
  readonly now?: () => Date;
}

export interface CreateInstallationBackupRoutesOptions {
  readonly backup: InstallationBackupOptions;
  readonly runtime: EkklesiaIdentityRuntime;
  readonly platformOwners: AuthorizationPlatformOwnerPort;
  readonly trustedOrigins: ReadonlySet<string>;
}

export interface InstallationBackupResponse {
  readonly state: "waiting" | "running";
}

export function createInstallationBackupRoutes(
  options: CreateInstallationBackupRoutesOptions,
): Hono {
  const routes = new Hono();
  const { now = () => new Date(), readInstallationReport, record, requests } = options.backup;

  /** Everybody who asked so far, one after another. One API serves an installation. */
  let asked: Promise<unknown> = Promise.resolve();
  /** What is waiting or under way. If nothing is, this one, recorded as `entry` says. */
  const askOnce = async (
    entry: () => Promise<SecurityAuditRecordInput>,
  ): Promise<InstallationBackupResponse["state"]> => {
    // In this order: the report says that a backup is under way before the request for it is gone.
    if ((await requests.state()).state === "waiting") {
      return "waiting";
    }
    const standing = backupStanding(await readInstallationReport(), now().getTime());
    if (standing.runningSince !== undefined) {
      return "running";
    }
    await record(await entry());
    await requests.ask();
    return "waiting";
  };

  routes.post(
    INSTALLATION_BACKUP_PATH,
    refuseCrossSite,
    requireTrustedOrigin(options.trustedOrigins),
    platformBodyLimit(CORE_MUTATION_MAX_BODY_BYTES),
    requirePlatformOwner({ platformOwners: options.platformOwners, runtime: options.runtime }),
    async (c) => {
      c.header("Cache-Control", "no-store");
      if (!(await requests.listens())) {
        return c.json({ code: "BACKUP_UNAVAILABLE" }, 409);
      }
      try {
        const mine = () =>
          askOnce(async () => {
            // The owner gate admits only an authenticated Account.
            const { userId } = getAuthorizedPrincipal(c) as { readonly userId: EkklesiaUserId };
            return {
              action: "settings.backup.run",
              actor: { id: userId, kind: "account" },
              ...securityAuditContextFields(await serviceAuditContext(c, options.runtime, userId)),
            };
          });
        const turn = asked.then(mine, mine);
        asked = turn;
        return c.json({ state: await turn } satisfies InstallationBackupResponse, 202);
      } catch {
        return c.json({ code: "BACKUP_REQUEST_FAILED" }, 503);
      }
    },
  );

  return routes;
}
