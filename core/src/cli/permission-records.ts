import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isClassifiedManifest, moduleIdSchema, parsePermissionId } from "@ekklesia/contracts";
import {
  acceptPermissionExpansions,
  describePermissionRecords,
  type ManagementRestoration,
  type PermissionReactivationPlan,
  PermissionRecoveryError,
  type PermissionRecoverySelection,
  readActivePermissions,
  reactivatePermissionRecords,
  startFreshPermissionRecords,
} from "../authorization/index.js";
import { createValidatedPostgresClient } from "../database/index.js";
import { databaseRoleNames } from "../database/roles.js";
import {
  composeObservedPermissions,
  composePlatformPermissionRegistry,
  discoverModules,
  ModuleDiscoveryError,
} from "../modules/index.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";
import {
  databaseNameFromUrl,
  MIGRATION_DATABASE_URL_VARIABLE,
} from "./migration-command-support.js";
import { resolveCommandModulesDirectory } from "./modules-directory-environment.js";

/**
 * The host operator's recovery of suspended permission records (ADR 0087 §8, ADR 0089; Stage 2
 * plan, task 15a).
 *
 *   pnpm permissions:records
 *   pnpm permissions:reactivate -- --permission <permission-id> [--permission <id> ...]
 *   pnpm permissions:reactivate -- --module <module-id> [--module <id> ...]
 *   pnpm permissions:reactivate -- --core
 *   pnpm permissions:start-fresh -- --permission <permission-id> [--permission <id> ...]
 *   pnpm permissions:accept-expansion -- --permission <permission-id> [--permission <id> ...]
 *   ... add --dry-run to see what would change, and change nothing.
 *
 * Starting fresh and accepting an expansion are ADR 0076 §11's review decisions that widen or
 * remove access wholesale, so they are the host operator's (ADR 0093): starting fresh removes a
 * suspended permission from every role and revokes its grants, then reactivates it with no holders;
 * accepting approves an active permission's pending expansion exactly as recorded.
 *
 * The first lists every record that is not plainly active, and what recovery would do with each.
 * The second returns the selected `dormant` or `pending_review` records the installed software
 * declares to `active`, under what their approved and current declarations have in common; whatever
 * the current declaration adds stays pending until it is accepted (permissions:accept-expansion). There is no "everything": each
 * permission, module, or Core is named.
 *
 * One more is the installer's alone, and only reads (`deploy/ekklesia-install maintenance modules`, ADR
 * 0143 §8): `--active --module <module-id>` says on one line which of that module's permissions
 * authorize now, which it keeps right before it removes the module. It reads no manifest.
 *
 * Authorized by host access alone, like `migrations:apply`: it connects as the database's **owner**
 * role (`EKKLESIA_MIGRATION_DATABASE_URL`, or `DATABASE_URL` in single-role mode), never as the
 * runtime role, and needs no product Account, permission, or platform owner. The registry is
 * composed exactly as the API, Doctor, and `modules:validate` compose it: Core's declarations and
 * every installed module's manifest, disabled and blocked ones included. Never HTTP-exposed.
 */

class PermissionRecordsCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermissionRecordsCliError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

const usage =
  "Usage: pnpm permissions:records  |  pnpm permissions:reactivate -- (--permission <permission-id> | --module <module-id> | --core) ... [--dry-run]  |  pnpm permissions:start-fresh -- --permission <permission-id> ... [--dry-run]  |  pnpm permissions:accept-expansion -- --permission <permission-id> ... [--dry-run]";

const modes = {
  "--accept-expansion": "accept-expansion",
  "--active": "active",
  "--list": "list",
  "--reactivate": "reactivate",
  "--start-fresh": "start-fresh",
} as const;

interface ParsedArgs {
  readonly mode: (typeof modes)[keyof typeof modes];
  readonly selection: PermissionRecoverySelection;
  readonly dryRun: boolean;
}

/** One mode flag (set by the package script), then explicit selectors; nothing is defaulted. */
export function parsePermissionRecordsArgs(argv: readonly string[]): ParsedArgs {
  let mode: ParsedArgs["mode"] | undefined;
  const permissionIds: string[] = [];
  const moduleIds: string[] = [];
  let core = false;
  let dryRun = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag !== undefined && Object.hasOwn(modes, flag)) {
      if (mode !== undefined) {
        throw new PermissionRecordsCliError(usage);
      }
      mode = modes[flag as keyof typeof modes];
    } else if (flag === "--permission" || flag === "--module") {
      const value = argv[index + 1];
      index += 1;
      if (value === undefined) {
        throw new PermissionRecordsCliError(usage);
      }
      if (flag === "--permission") {
        try {
          permissionIds.push(parsePermissionId(value));
        } catch {
          throw new PermissionRecordsCliError("A --permission value is not a valid permission id.");
        }
      } else {
        const parsed = moduleIdSchema.safeParse(value);
        if (!parsed.success) {
          throw new PermissionRecordsCliError("A --module value is not a valid module id.");
        }
        moduleIds.push(parsed.data);
      }
    } else if (flag === "--core") {
      core = true;
    } else if (flag === "--dry-run") {
      dryRun = true;
    } else if (flag !== "--") {
      throw new PermissionRecordsCliError(usage);
    }
  }
  if (mode === undefined) {
    throw new PermissionRecordsCliError(usage);
  }
  const selected = permissionIds.length > 0 || moduleIds.length > 0 || core;
  if (mode === "list" ? selected || dryRun : !selected) {
    throw new PermissionRecordsCliError(usage);
  }
  if (mode === "active" && (moduleIds.length !== 1 || permissionIds.length > 0 || core || dryRun)) {
    throw new PermissionRecordsCliError(usage);
  }
  // Starting fresh and accepting an expansion change what people hold: each permission is named.
  if ((mode === "start-fresh" || mode === "accept-expansion") && (moduleIds.length > 0 || core)) {
    throw new PermissionRecordsCliError(
      "Starting fresh and accepting an expansion take --permission only: name each permission.",
    );
  }
  return Object.freeze({
    dryRun,
    mode,
    selection: Object.freeze({
      core,
      moduleIds: Object.freeze(moduleIds),
      permissionIds: Object.freeze(permissionIds),
    }),
  });
}

/**
 * The owner's connection, by the migration commands' rule (ADR 0084): the migration URL when set,
 * otherwise `DATABASE_URL`, but never a URL naming this database's runtime role. The database then
 * checks the session itself, before anything is written.
 */
function resolveOwnerDatabaseUrl(environment: NodeJS.ProcessEnv): string {
  const migrationUrl = environment[MIGRATION_DATABASE_URL_VARIABLE];
  const databaseUrl =
    migrationUrl !== undefined && migrationUrl.trim() !== ""
      ? migrationUrl
      : environment.DATABASE_URL;
  if (databaseUrl === undefined || databaseUrl.trim() === "") {
    throw new PermissionRecordsCliError(
      `Set ${MIGRATION_DATABASE_URL_VARIABLE} (or DATABASE_URL in single-role mode) to the database's owner connection.`,
    );
  }
  let user: string;
  try {
    user = decodeURIComponent(new URL(databaseUrl).username);
  } catch {
    throw new PermissionRecordsCliError("The database connection URL is not valid.");
  }
  if (user === databaseRoleNames(databaseNameFromUrl(databaseUrl)).runtime) {
    throw new PermissionRecordsCliError(
      `This command changes permission records as the database's owner role, never as the runtime role. Run it where ${MIGRATION_DATABASE_URL_VARIABLE} is set, for example the reference deployment's migrations service.`,
    );
  }
  return databaseUrl;
}

interface PackageVersion {
  readonly version?: unknown;
}

async function readPackageVersion(packagePath: string): Promise<string> {
  let packageData: PackageVersion;
  try {
    packageData = JSON.parse(await readFile(packagePath, "utf8")) as PackageVersion;
  } catch {
    throw new PermissionRecordsCliError("The repository package metadata could not be read.");
  }
  if (typeof packageData.version !== "string" || packageData.version.trim().length === 0) {
    throw new PermissionRecordsCliError("The repository package metadata could not be read.");
  }
  return packageData.version;
}

function owner(moduleId: string | null): string {
  return moduleId === null ? "Core" : `module ${moduleId}`;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** One sanitized line per plan: identifiers, states, and counts only, never a description. */
export function describePlan(plan: PermissionReactivationPlan): string {
  switch (plan.kind) {
    case "reactivate": {
      const facts = plan.facts;
      const dropped: string[] = [];
      if (facts.scopesDropped > 0) dropped.push(plural(facts.scopesDropped, "scope type"));
      if (facts.impliesDropped > 0) dropped.push(plural(facts.impliesDropped, "implies target"));
      if (facts.relationshipGrantsDropped) dropped.push("relationship grants");
      if (facts.activeBaseline !== facts.approvedBaseline) {
        dropped.push(`baseline ${facts.approvedBaseline} narrowed to ${facts.activeBaseline}`);
      }
      const pending: string[] = [];
      if (facts.scopesPending > 0) pending.push(plural(facts.scopesPending, "scope type"));
      if (facts.impliesPending > 0) pending.push(plural(facts.impliesPending, "implies target"));
      if (facts.relationshipGrantsPending) pending.push("relationship grants");
      if (facts.currentBaseline !== facts.activeBaseline && facts.expansionPending) {
        pending.push(`the looser baseline ${facts.currentBaseline}`);
      }
      const state = facts.fromState === "dormant" ? "dormant" : "pending review";
      return [
        `- ${plan.permissionId} (${owner(plan.after.moduleId)}), ${state}: active, baseline ${facts.activeBaseline}, ${plural(facts.scopesKept, "scope type")}, ${plural(facts.impliesKept, "implies target")}.`,
        dropped.length === 0 ? "" : ` No longer declared, so dropped: ${dropped.join(", ")}.`,
        facts.expansionPending
          ? ` Declared now and never approved, so left pending until accepted (pnpm permissions:accept-expansion): ${pending.join(", ")}.`
          : " Nothing is left pending.",
      ].join("");
    }
    case "already-active":
      return plan.expansionPending
        ? `- ${plan.permissionId}: active, with an expansion pending, accepted only by pnpm permissions:accept-expansion; nothing changes.`
        : `- ${plan.permissionId}: already active; nothing changes.`;
    case "not-registered":
      return `- ${plan.permissionId}: ${plan.state === "pending_review" ? "pending review" : plan.state}, and not declared by the installed software; it stays as it is.`;
    case "not-recorded":
      return `- ${plan.permissionId}: declared, with no record yet; the next API start records it as active.`;
    case "unknown":
      return `- ${plan.permissionId}: neither recorded nor declared; nothing changes.`;
    case "owner-changed":
      return `- ${plan.permissionId}: declared by another owner than its record's; refused, nothing changes.`;
  }
}

async function composeCurrentRegistry() {
  const repositoryRoot = process.cwd();
  const [platformVersion, moduleSdkVersion] = await Promise.all([
    readPackageVersion(path.join(repositoryRoot, "package.json")),
    readPackageVersion(path.join(repositoryRoot, "packages/module-sdk/package.json")),
  ]);
  // The same discovery the API starts from: every installed module's manifest, disabled and
  // blocked ones included, so enablement never decides what is registered. Manifest-only: no module
  // code runs. A package present but invalid fails here, as it fails the API's start, so nothing
  // is recovered from a broken deployment.
  const modules = await discoverModules({
    moduleSdkVersion,
    ...resolveCommandModulesDirectory(process.env, repositoryRoot),
    platformVersion,
  });
  try {
    composePlatformPermissionRegistry(modules);
  } catch {
    throw new PermissionRecordsCliError(
      "The installed modules' permission declarations do not compose into a valid registry (run pnpm modules:validate for the cause). Nothing was changed.",
    );
  }
  return {
    // Every installed module's scope types (ADR 0095 §3), for an accepted expansion's Accounts
    // count. The API counts only running modules' types, so this count is never smaller than what
    // the evaluator decides after the change.
    declaredScopeTypes: new Set(
      modules.flatMap((module) =>
        isClassifiedManifest(module.manifest)
          ? (module.manifest.scopeTypes as readonly { readonly id: string }[]).map(
              (scopeType) => scopeType.id,
            )
          : [],
      ),
    ),
    observed: composeObservedPermissions(modules),
  };
}

/**
 * Core management authority the operation restores, apart from the permissions' own holders (ADR
 * 0095 §3): counted with every installed module's scope types, so management at a disabled module's
 * types is counted too, as it takes effect once that module is enabled, with no further review.
 */
function printRestoration(
  restoration: ManagementRestoration,
  dryRun: boolean,
  startFresh: boolean,
): void {
  if (restoration.scopeTypes === 0) {
    console.log(
      "Core management (roles.assign, grants.manage): no scope type is newly approved, so none is restored.",
    );
    return;
  }
  const verb = dryRun ? "would restore" : "restores";
  console.log(
    `Core management (roles.assign, grants.manage) at ${plural(restoration.scopeTypes, "scope type")} newly approved: this ${verb} preserved scoped management for ${plural(restoration.accounts, "Account")}: roles.assign by ${plural(restoration.rolesAssign.assignments, "assignment")} and ${plural(restoration.rolesAssign.grants, "grant")}, grants.manage by ${plural(restoration.grantsManage.assignments, "assignment")} and ${plural(restoration.grantsManage.grants, "grant")}; ${plural(restoration.relationshipOnly.accounts, "more Account")} only by ${plural(restoration.relationshipOnly.grants, "relationship grant")}, which never delegates. Not restored: ${plural(restoration.ineffective.archivedRoleAssignments, "assignment")} of archived roles, ${plural(restoration.ineffective.deactivatedAccounts, "deactivated Account")}.`,
  );
  if (startFresh) {
    console.log(
      "Starting fresh discards the permissions' own holders only: the management above is not discarded. Revoke it separately if it should not return.",
    );
  }
  if (!dryRun) {
    console.log("Recorded as permission.management.restored.");
  }
}

async function connectAsOwner() {
  const databaseUrl = resolveOwnerDatabaseUrl(process.env);
  const transport = resolveExecutableDatabaseTransport(databaseUrl);
  const client = createValidatedPostgresClient(databaseUrl, { transport });
  try {
    await client.connect();
  } catch {
    throw new PermissionRecordsCliError(
      "Could not connect to the database. Nothing was changed; run pnpm doctor for the cause.",
    );
  }
  return client;
}

async function sayActive(moduleId: string): Promise<void> {
  const client = await connectAsOwner();
  try {
    const active = await readActivePermissions(client, moduleId);
    console.log(`Active permissions: ${active.length === 0 ? "none" : active.join(" ")}`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const args = parsePermissionRecordsArgs(process.argv.slice(2));
  const [onlyModule] = args.selection.moduleIds ?? [];
  if (args.mode === "active" && onlyModule !== undefined) {
    await sayActive(onlyModule);
    return;
  }
  const { declaredScopeTypes, observed } = await composeCurrentRegistry();
  const client = await connectAsOwner();
  try {
    if (args.mode === "list") {
      const plans = await describePermissionRecords(client, observed);
      if (plans.length === 0) {
        console.log("Every permission record is active, with nothing pending.");
        return;
      }
      console.log(`Permission records not plainly active (${plans.length}):`);
      for (const plan of plans) {
        console.log(describePlan(plan));
      }
      return;
    }
    if (args.mode === "start-fresh") {
      const report = await startFreshPermissionRecords(client, {
        correlationId: `cli-${randomUUID()}`,
        declaredScopeTypes,
        dryRun: args.dryRun,
        observed,
        permissionIds: args.selection.permissionIds ?? [],
      });
      console.log(
        args.dryRun
          ? `Would start ${plural(report.plans.length, "permission")} fresh (dry run; nothing was changed):`
          : `Started ${plural(report.plans.length, "permission")} fresh, recorded as permission.dormant.purge and permission.reactivate:`,
      );
      for (const plan of report.plans) {
        console.log(
          `- ${plan.permissionId} (${owner(plan.moduleId)}): removed from ${plural(plan.roles, "role")} (${plural(plan.assignments, "live assignment")} keep their roles), ${plural(plan.grants, "grant")} and ${plural(plan.relationshipGrants, "relationship grant")} revoked; active with no holder through a role or a grant (owners keep the bypass, devices are untouched).`,
        );
      }
      printRestoration(report.managementRestored, args.dryRun, true);
      return;
    }
    if (args.mode === "accept-expansion") {
      const report = await acceptPermissionExpansions(client, {
        correlationId: `cli-${randomUUID()}`,
        declaredScopeTypes,
        dryRun: args.dryRun,
        observed,
        permissionIds: args.selection.permissionIds ?? [],
      });
      console.log(
        args.dryRun
          ? `Would accept ${plural(report.plans.length, "expansion")} (dry run; nothing was changed):`
          : `Accepted ${plural(report.plans.length, "expansion")}, each recorded as permission.declaration.accept:`,
      );
      for (const plan of report.plans) {
        const baseline =
          plan.acceptedBaseline === plan.approvedBaseline
            ? `baseline ${plan.approvedBaseline}`
            : `baseline ${plan.approvedBaseline} loosened to ${plan.acceptedBaseline}`;
        console.log(
          `- ${plan.permissionId} (${owner(plan.moduleId)}): ${baseline}, ${plural(plan.scopesAdded, "scope type")} and ${plural(plan.impliesAdded, "implies target")} added${plan.relationshipGrantsAdded ? ", and its module may create relationship grants of it" : ""}; it names ${plural(plan.roles, "role")}, ${plural(plan.assignments, "live assignment")}, and ${plural(plan.grants, "live grant")}, and reaches ${plural(plan.accounts, "Account")} directly or through what implies it.`,
        );
      }
      printRestoration(report.managementRestored, args.dryRun, false);
      return;
    }
    const report = await reactivatePermissionRecords(client, {
      correlationId: `cli-${randomUUID()}`,
      declaredScopeTypes,
      dryRun: args.dryRun,
      observed,
      selection: args.selection,
    });
    const changes = report.plans.filter((plan) => plan.kind === "reactivate");
    const others = report.plans.filter((plan) => plan.kind !== "reactivate");
    if (changes.length === 0) {
      console.log("Nothing to reactivate; nothing was changed.");
    } else {
      console.log(
        args.dryRun
          ? `Would reactivate ${plural(changes.length, "permission record")} (dry run; nothing was changed):`
          : `Reactivated ${plural(changes.length, "permission record")}, each recorded as permission.reactivate:`,
      );
      for (const plan of changes) {
        console.log(describePlan(plan));
      }
    }
    if (others.length > 0) {
      console.log("Left as they are:");
      for (const plan of others) {
        console.log(describePlan(plan));
      }
    }
    if (changes.length > 0) {
      printRestoration(report.managementRestored, args.dryRun, false);
    }
  } finally {
    await client.end().catch(() => undefined);
  }
}

function reportCliError(error: unknown): void {
  if (error instanceof PermissionRecoveryError) {
    console.error(
      error.permission === undefined ? error.message : `${error.permission}: ${error.message}`,
    );
    return;
  }
  if (error instanceof PermissionRecordsCliError) {
    console.error(error.message);
    return;
  }
  if (error instanceof ModuleDiscoveryError) {
    console.error(error.message);
    for (const issue of error.issues) {
      const issuePath = issue.path ? ` (${issue.path})` : "";
      console.error(`[${issue.code}] ${issue.moduleDirectory}${issuePath}: ${issue.message}`);
    }
    console.error("Nothing was changed.");
    return;
  }
  console.error(
    "The permission records could not be read or changed. Run pnpm doctor for the cause.",
  );
}

function isDirectExecution(): boolean {
  const entrypoint = process.argv[1];
  return (
    entrypoint !== undefined && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href
  );
}

if (isDirectExecution()) {
  main().catch((error: unknown) => {
    reportCliError(error);
    process.exitCode = 1;
  });
}
