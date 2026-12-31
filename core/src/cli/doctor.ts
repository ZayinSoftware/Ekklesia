import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { buildIdentity } from "../diagnostics/build-identity.js";
import {
  DOCTOR_USAGE,
  type DoctorOptions,
  diagnoseEkklesia,
  doctorExitCode,
  doctorFailuresLine,
  doctorRequirementOutcome,
  formatDoctorReport,
  parseDoctorArguments,
} from "../diagnostics/index.js";
import { type HostEnvironment, loadHostConfiguration } from "../host/index.js";
import { type ModulesDirectorySelection, resolveModulesDirectory } from "../modules/index.js";

interface ModuleSdkPackageDocument {
  readonly version?: unknown;
}

interface RootPackageDocument extends ModuleSdkPackageDocument {
  readonly engines?: {
    readonly node?: unknown;
  };
}

/**
 * Everything Doctor needs that comes from the repository itself rather than the deployment
 * environment, resolved by the caller so the environment mapping below stays pure and testable.
 */
export interface DoctorCommandMetadata {
  readonly moduleSdkVersion: string;
  readonly platformVersion: string;
  /** Where the platform is installed: Core's migrations live beneath it, and so does the
   * development default modules directory. Installed modules may live anywhere else. */
  readonly repositoryRoot: string;
  readonly runtimeRange: string;
  readonly runtimeVersion: string;
  /** The Git commit this build was made from, when known (ADR 0082). */
  readonly revision?: string | undefined;
}

async function readJson(pathname: string): Promise<unknown> {
  return JSON.parse(await readFile(pathname, "utf8")) as unknown;
}

function rootPackageDocument(value: unknown): RootPackageDocument {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Invalid workspace package metadata.");
  }
  return value as RootPackageDocument;
}

function requiredString(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError("Missing workspace package metadata.");
  }
  return value;
}

/**
 * The modules directory exactly as `startApi` would choose it. An unusable configured value is not
 * thrown here, because Doctor must still produce a report: it is handed on as a required directory
 * for discovery to refuse, which reports it as a sanitized module-discovery failure.
 */
function doctorModulesDirectory(
  configured: string | undefined,
  repositoryRoot: string,
): ModulesDirectorySelection {
  try {
    return resolveModulesDirectory({ configured, repositoryRoot });
  } catch {
    return { modulesDirectory: configured ?? "", modulesDirectoryRequired: true };
  }
}

/**
 * Turns one deployment environment into Doctor's inputs.
 *
 * Every infrastructure value comes from `loadHostConfiguration` — the same function `apps/api` calls
 * with the same environment — so `pnpm doctor` and `startApi` cannot disagree about what this
 * deployment is configured to use. Doctor previously read its own subset here and silently omitted
 * object storage and module secrets entirely, which made it report a correctly configured
 * installation as having neither.
 *
 * Everything is handed over **raw**. Doctor validates it and reports a sanitized code, so a
 * malformed value appears in the report — which is the whole reason an operator runs this command —
 * instead of throwing before a report exists.
 */
export function createDoctorOptions(
  environment: HostEnvironment,
  metadata: DoctorCommandMetadata,
): DoctorOptions {
  const host = loadHostConfiguration(environment);
  return {
    clientAddress: host.clientAddress,
    passwordBreachCheck: host.passwordBreachCheck,
    coreMigrationsDirectory: path.join(metadata.repositoryRoot, "core", "drizzle"),
    databaseEnvironment: host.environment,
    databaseTransport: host.databaseTransport,
    databaseUrl: host.databaseUrl,
    identityConfiguration: { ...host.identity, environment: host.environment },
    mailConfiguration: host.mail,
    mailDirectory: host.mailDirectory,
    moduleDiscovery: {
      moduleSdkVersion: metadata.moduleSdkVersion,
      ...doctorModulesDirectory(host.modulesDirectory, metadata.repositoryRoot),
      platformVersion: metadata.platformVersion,
    },
    moduleDatabaseSecret: host.moduleDatabaseSecret,
    moduleSecrets: host.moduleSecrets,
    runtimeRange: metadata.runtimeRange,
    runtimeVersion: metadata.runtimeVersion,
    storageConfiguration: host.storage,
    build: buildIdentity(metadata.platformVersion, metadata.revision),
    migrationCredentialInEnvironment: host.migrationCredentialPresent,
    sealerCredentialInEnvironment: host.sealerCredentialPresent,
    backupCredentialInEnvironment: host.backupCredentialPresent,
    auditEvidence: host.audit,
    encryptionKeyDirectory: host.encryptionKeyDirectory,
    installationReportFile: host.installationReportFile,
  };
}

/**
 * The revision this build was made from: the image's recorded one (`EKKLESIA_BUILD_REVISION`, set
 * from the image's `REVISION` build argument), or the checkout's own commit. Never a network call.
 */
async function buildRevision(repositoryRoot: string): Promise<string | undefined> {
  const recorded = process.env.EKKLESIA_BUILD_REVISION?.trim();
  if (recorded) return recorded;
  try {
    const { stdout } = await promisify(execFile)("git", ["rev-parse", "HEAD"], {
      cwd: repositoryRoot,
      timeout: 5_000,
    });
    return stdout.trim();
  } catch {
    return undefined;
  }
}

/**
 * Runs Doctor and prints its report. `args` are Doctor's own (`--require`, `--failures`, see
 * `doctor-requirements.ts`): a usage error prints the usage and exits 64 before anything is read.
 * Otherwise the exit code is 1 when the installation is not ready or a required check did not
 * pass, and 0 when it is ready (with or without warnings) and every required check passed.
 */
export async function runDoctorCommand(
  repositoryRoot = process.cwd(),
  args: readonly string[] = [],
): Promise<number> {
  const parsed = parseDoctorArguments(args);
  if (parsed.kind === "usage") {
    console.error(`${parsed.message} ${DOCTOR_USAGE}`);
    return 64;
  }
  const [rootValue, moduleSdkValue] = await Promise.all([
    readJson(path.join(repositoryRoot, "package.json")),
    readJson(path.join(repositoryRoot, "packages", "module-sdk", "package.json")),
  ]);
  const rootPackage = rootPackageDocument(rootValue);
  const moduleSdkPackage = rootPackageDocument(moduleSdkValue);

  const report = await diagnoseEkklesia(
    createDoctorOptions(process.env, {
      moduleSdkVersion: requiredString(moduleSdkPackage.version),
      platformVersion: requiredString(rootPackage.version),
      repositoryRoot,
      revision: await buildRevision(repositoryRoot),
      runtimeRange: requiredString(rootPackage.engines?.node),
      runtimeVersion: process.versions.node,
    }),
  );

  const requirement = doctorRequirementOutcome(report, parsed.required);
  console.log(
    [
      ...formatDoctorReport(report),
      ...requirement.lines,
      ...(parsed.failures ? [doctorFailuresLine(report)] : []),
    ].join("\n"),
  );
  const exitCode = doctorExitCode(report);
  return exitCode === 0 && !requirement.satisfied ? 1 : exitCode;
}

function isDirectExecution(): boolean {
  const entrypoint = process.argv[1];
  return (
    entrypoint !== undefined && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href
  );
}

if (isDirectExecution()) {
  runDoctorCommand(process.cwd(), process.argv.slice(2))
    .then((exitCode) => {
      process.exitCode = exitCode;
    })
    .catch(() => {
      console.error("Ekklesia Doctor failed before diagnostics could be composed.");
      process.exitCode = 1;
    });
}
