import type { ModuleRuntimeState, ModuleSecretSource } from "@ekklesia/contracts";
import type { AuthorizationPlatformOwnerPort } from "@ekklesia/core/authorization";
import type { BackupRefusal, BackupRequests } from "@ekklesia/core/backup";
import {
  type BuildIdentity,
  describeBuildIdentity,
  type InstallationReportReading,
  type InstallationSystemSummary,
  installationSystemSummary,
} from "@ekklesia/core/diagnostics";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import {
  type ModuleConfigurationStore,
  type ModuleLifecycleSnapshot,
  type ModuleLifecycleStore,
  type ModuleStorageAvailability,
  resolveModuleLifecycleView,
} from "@ekklesia/core/modules";
import type { SetupOpener } from "@ekklesia/core/setup";
import { Hono } from "hono";
import { refuseCrossSite } from "./fetch-metadata.js";
import { requirePlatformOwner } from "./platform-owner-gate.js";

/**
 * Settings → System (ADR 0130): the basic facts about this installation, for whoever may open System.
 * Read-only: it changes nothing, and nothing in it can be changed here.
 *
 * - **The version** this process runs, as Doctor names it (ADR 0082): a release's exact version, or a
 *   development build's with its revision, never mistaken for a release.
 * - **Each installed module**, by its own name and in its order, with its version, what this process did with it, and
 *   whether a restart is waiting: the boot snapshot against configuration as it stands now, exactly
 *   as the module lifecycle resource composes it.
 * - **Backups and certificates,** from the installer's report (ADR 0102 §16's one report), judged by
 *   Doctor's own checks and reduced to a state and a date (`installationSystemSummary`). The report is
 *   read on each request, so it is as current as the installer's last record of it. Without one, as in
 *   a manual deployment, both say they are not reported.
 * - **A backup that was asked for** (ADR 0167 §13): whether this server makes one when it is asked, and, until
 *   one begins, that it waits, or why it was refused.
 *
 * Only fixed states, dates, versions and module names leave here: no reason, path, run identifier or
 * caught error, so the Dashboard owns every word it shows.
 */

export const INSTALLATION_SYSTEM_PATH = "/api/v1/installation/system";

export interface InstallationSystemModuleView {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly state: ModuleRuntimeState;
  readonly restartRequired: boolean;
}

export interface InstallationSystemResponse extends InstallationSystemSummary {
  /** One line for a person, from {@link describeBuildIdentity}. */
  readonly version: string;
  /** `release`, or `development` for a build that is not one. */
  readonly channel: BuildIdentity["channel"];
  readonly modules: readonly InstallationSystemModuleView[];
  /** Whether this server can open the guided setup from here (ADR 0135 §8). */
  readonly setup: boolean;
  readonly backupNow: InstallationSystemBackupNow;
}

/** "Back up now" (ADR 0167 §13), which `installation-backup-routes.ts` asks for. */
export interface InstallationSystemBackupNow {
  /** Whether this server makes one when it is asked. */
  readonly offered: boolean;
  /** Since when one that was asked for has not begun. */
  readonly waitingSince?: string;
  readonly refused?: BackupRefusal;
}

export interface CreateInstallationSystemRoutesOptions {
  readonly runtime: EkklesiaIdentityRuntime;
  readonly platformOwners: AuthorizationPlatformOwnerPort;
  readonly build: BuildIdentity;
  /** Reads the installation report afresh: `readInstallationReportFile` with the configured file. */
  readonly readInstallationReport: () => Promise<InstallationReportReading>;
  readonly moduleLifecycle: {
    readonly snapshot: ModuleLifecycleSnapshot;
    readonly store: ModuleLifecycleStore;
  };
  readonly moduleConfiguration: {
    readonly secrets: ModuleSecretSource;
    readonly store: ModuleConfigurationStore;
  };
  readonly moduleStorage: ModuleStorageAvailability;
  readonly setup: Pick<SetupOpener, "listens">;
  readonly backupRequests: Pick<BackupRequests, "listens" | "state">;
  /** For tests: the clock the report's dates are judged against. */
  readonly now?: () => Date;
}

async function readBackupNow(
  requests: CreateInstallationSystemRoutesOptions["backupRequests"],
): Promise<InstallationSystemBackupNow> {
  if (!(await requests.listens())) {
    return { offered: false };
  }
  const request = await requests.state();
  return {
    offered: true,
    ...(request.state === "waiting" ? { waitingSince: request.since } : {}),
    ...(request.state === "refused" ? { refused: request.reason } : {}),
  };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function createInstallationSystemRoutes(
  options: CreateInstallationSystemRoutesOptions,
): Hono {
  const routes = new Hono();
  const requireOwner = requirePlatformOwner({
    platformOwners: options.platformOwners,
    runtime: options.runtime,
  });
  const names = new Map(
    options.moduleLifecycle.snapshot.discoveredModules.map((module) => [
      module.manifest.id,
      module.manifest.name,
    ]),
  );
  const now = options.now ?? (() => new Date());

  routes.get(INSTALLATION_SYSTEM_PATH, refuseCrossSite, requireOwner, async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Origin, Cookie");
    let modules: InstallationSystemModuleView[];
    try {
      const [configuration, settings] = await Promise.all([
        options.moduleLifecycle.store.readConfiguration(),
        options.moduleConfiguration.store.readSettings(),
      ]);
      modules = resolveModuleLifecycleView(
        options.moduleLifecycle.snapshot,
        configuration,
        { secrets: options.moduleConfiguration.secrets, settings },
        options.moduleStorage,
      ).map((view) => ({
        id: view.moduleId,
        name: names.get(view.moduleId) ?? view.moduleId,
        restartRequired: view.restartRequired,
        state: view.runtime.state,
        version: view.version,
      }));
      // By name, as a person looks for one; the id breaks a tie, so the order never depends on
      // discovery.
      modules.sort((left, right) =>
        left.name === right.name
          ? compareText(left.id, right.id)
          : compareText(left.name.toLowerCase(), right.name.toLowerCase()),
      );
    } catch {
      return c.json({ code: "INSTALLATION_SYSTEM_READ_FAILED" }, 503);
    }
    // Before the report, which says that a backup is under way before the request for it is gone.
    const backupNow = await readBackupNow(options.backupRequests);
    // The reader never throws for a missing, unusable or unreadable report: each is a reading. Anything
    // else it could throw is read as a report that can't be used, never as one that is fine.
    const reading: InstallationReportReading = await options
      .readInstallationReport()
      .catch(() => ({ kind: "unreadable", problem: "unreadable" }) as const);
    return c.json(
      {
        ...installationSystemSummary(reading, now()),
        backupNow,
        channel: options.build.channel,
        modules,
        setup: await options.setup.listens(),
        version: describeBuildIdentity(options.build),
      } satisfies InstallationSystemResponse,
      200,
    );
  });

  return routes;
}
