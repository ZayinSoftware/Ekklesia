import type { Dirent } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  describeCompatibilityVersion,
  isClassifiedManifest,
  isProtectedLevel,
  isVersionCompatible,
  type ModuleCapabilityDeclaration,
  type ModuleManifest,
  type ModuleManifestIssueCode,
  moduleManifestIssueCode,
  type PermissionId,
  safeParseModuleManifest,
  semanticVersionSchema,
} from "@ekklesia/contracts";
import {
  PROTECTED_LEVEL_REFUSAL_MESSAGES,
  type ProtectedLevelRefusalReason,
  type ProtectionEnvironment,
  protectedLevelRefusal,
} from "../authorization/protection.js";
import { overlappingModules } from "../database/module-roles.js";
import { claimsCoreDatabaseNamespace, isReservedModuleId } from "./reserved-ids.js";

export const MODULE_MANIFEST_FILENAME = "ekklesia.module.json";

/**
 * The only manifest entrypoint that resolves to a directory rather than a compiled file.
 *
 * Every other entrypoint is an executable build artifact, so the compiled-ESM rule is expressed as
 * "not a directory entrypoint" rather than as a list of the entrypoints it covers. An allowlist is
 * what let `jobs` and, before it, `ui` be added to the manifest and silently escape this check;
 * defaulting a new entrypoint to *stricter* validation is the safer failure mode.
 */
const DIRECTORY_ENTRYPOINTS: ReadonlySet<string> = new Set(["migrations"]);

/** Whether an entrypoint must reference compiled ESM JavaScript (ADR 0006's production loading
 * boundary): true for every entrypoint that is a file rather than a directory. */
function isCompiledEntrypoint(entrypointName: string): boolean {
  return !DIRECTORY_ENTRYPOINTS.has(entrypointName);
}

export type ModuleDiscoveryIssueCode =
  | "DISCOVERY_CONFIGURATION_INVALID"
  | "MODULE_CAPABILITY_INCOMPATIBLE"
  | "MODULE_CAPABILITY_MISSING"
  | "MODULE_DATABASE_UNDECLARED"
  | "MODULE_DEPENDENCY_CYCLE"
  | "MODULE_DEPENDENCY_INCOMPATIBLE"
  | "MODULE_DEPENDENCY_MISSING"
  | "MODULE_DIRECTORY_INVALID"
  | "MODULE_ENTRYPOINT_INVALID"
  | "MODULE_ENTRYPOINT_MISSING"
  | "MODULE_ID_DUPLICATE"
  | "MODULE_ID_OVERLAP"
  | "MODULE_ID_RESERVED"
  | "MODULE_MANIFEST_INVALID"
  | "MODULE_MANIFEST_MISSING"
  | "MODULE_PACKAGE_INVALID"
  | "MODULE_PACKAGE_MISSING"
  | "MODULE_PACKAGE_NAME_DUPLICATE"
  | "MODULE_PLATFORM_INCOMPATIBLE"
  | "MODULE_PROTECTION_LEVEL_UNAVAILABLE"
  | "MODULE_SDK_INCOMPATIBLE"
  | "MODULE_VERSION_MISMATCH"
  | "MODULES_DIRECTORY_INVALID"
  | "MODULES_DIRECTORY_UNREADABLE";

export interface ModuleDiscoveryIssue {
  readonly code: ModuleDiscoveryIssueCode;
  readonly message: string;
  readonly moduleDirectory: string;
  readonly moduleId?: string;
  readonly path?: string;
  /** For `MODULE_MANIFEST_INVALID`: the manifest rule that refused it, when the rule has a stable
   * code (`MODULE_MANIFEST_ISSUE_CODES`), so diagnostics can name it without matching the message. */
  readonly rule?: ModuleManifestIssueCode;
}

/**
 * One declared browser contribution, with its artifact resolved and validated exactly like every
 * other compiled entrypoint (ADR 0041). Discovery never imports or evaluates it, and never learns
 * what it renders.
 */
export interface ResolvedModuleContribution {
  readonly id: string;
  readonly version: string;
  readonly capability: string;
  readonly capabilityRange: string;
  readonly artifactPath: string;
}

export interface ResolvedModuleEntrypoints {
  readonly server: string;
  readonly schema?: string;
  readonly migrations?: string;
  readonly jobs?: string;
  /** A module's primary presentation artifact (ADR 0021), resolved and validated exactly like the
   * other executable entrypoints. Discovery never imports or evaluates browser artifacts. */
  readonly ui?: string;
  /** The independently mountable full-viewport artifact and its statically declared access policy.
   * `artifactPath` is canonical and package-contained; `permission` already matched one of this
   * module's own manifest declarations during manifest parsing. */
  readonly display?: {
    readonly artifactPath: string;
    readonly permission: PermissionId;
  };
}

// Branded primitives (`PermissionId`, `ModuleId`, ...) are `string & {brand}` intersection types,
// which structurally satisfy `T extends object` — without this check first, the mapped-type
// branch below would incorrectly expand a branded string into `String.prototype`'s member shape
// and lose the brand entirely, rather than leaving an already-immutable primitive untouched.
type DeepReadonly<T> = T extends string | number | boolean | bigint | symbol | null | undefined
  ? T
  : T extends (...arguments_: never[]) => unknown
    ? T
    : T extends readonly (infer Item)[]
      ? readonly DeepReadonly<Item>[]
      : T extends object
        ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
        : T;

export type ReadonlyModuleManifest = DeepReadonly<ModuleManifest>;

/** Something that a module uses only if it is there, and that is there in a version it doesn't fit. */
export interface ModuleLinkOff {
  readonly kind: "module" | "capability";
  readonly id: string;
  /** The version that is installed, and the one the module declares. */
  readonly version: string;
  readonly range: string;
}

export interface DiscoveredModule {
  readonly directory: string;
  /** Declared browser contributions, in manifest order, each resolved to a canonical artifact path
   * inside this module package. Empty for a module that contributes nothing. */
  readonly contributions: readonly ResolvedModuleContribution[];
  readonly entrypoints: ResolvedModuleEntrypoints;
  /** Its optional dependencies that are off: for this module they are not there, as when they are not installed (ADR
   * 0176 §5). Present only when there are any. */
  readonly linksOff?: readonly ModuleLinkOff[];
  readonly manifest: ReadonlyModuleManifest;
  readonly manifestPath: string;
  readonly packageName: string;
}

export interface ModuleDiscoveryOptions {
  readonly moduleSdkVersion: string;
  readonly modulesDirectory: string;
  /**
   * True when an operator configured the directory explicitly (`EKKLESIA_MODULES_DIR`, ADR 0048).
   * A configured directory that is missing, not a directory, or not an absolute path then fails
   * discovery closed rather than reading as zero modules: a mistyped mount must never quietly start
   * the platform with nothing installed. False or omitted keeps the development default lenient,
   * where a checkout with no `modules/` simply has no modules.
   */
  readonly modulesDirectoryRequired?: boolean;
  readonly platformVersion: string;
  /**
   * True when a module is looked at on its own, before it is installed: a required module or
   * capability that is not beside it is then no issue, as only the modules it is installed with can
   * answer that. Anything that runs modules, or decides whether an installation may, leaves it out.
   */
  readonly requirementsAnsweredLater?: boolean;
  /**
   * Which rules for protected levels apply (`protectedLevelRefusal`). Omitted, it is production, so
   * nothing is relaxed by omission. While the owner bypass exists the environment changes nothing:
   * protected levels are refused everywhere.
   */
  readonly environment?: ProtectionEnvironment;
}

/** The one sanitized message for an unusable configured modules directory. It never carries the
 * value: a path is machine detail, and a misplaced value could be anything at all. */
export const MODULES_DIRECTORY_INVALID_MESSAGE = "EKKLESIA_MODULES_DIR must be an absolute path.";

/**
 * Whether a configured modules directory is usable as given: a non-empty absolute path with no
 * surrounding whitespace and no NUL byte. Deliberately strict rather than forgiving, because
 * trimming or resolving a near-miss would silently pick a directory the operator did not name.
 */
export function isUsableModulesDirectoryPath(value: string): boolean {
  return (
    value.length > 0 &&
    value.trim() === value &&
    !value.includes("\u0000") &&
    path.isAbsolute(value)
  );
}

interface ModulePackageData {
  name: string;
  version: string;
}

interface ModuleCandidate {
  contributions: readonly ResolvedModuleContribution[];
  directory: string;
  directoryName: string;
  entrypoints: ResolvedModuleEntrypoints;
  manifest: ModuleManifest;
  manifestPath: string;
  packageName: string;
}

interface CapabilityProvider {
  candidate: ModuleCandidate;
  declaration: ModuleCapabilityDeclaration;
}

export class ModuleDiscoveryError extends Error {
  readonly issues: readonly ModuleDiscoveryIssue[];

  constructor(issues: readonly ModuleDiscoveryIssue[]) {
    const sortedIssues = [...issues].sort(compareIssues);
    super(`Module discovery failed with ${sortedIssues.length} issue(s).`);
    this.name = "ModuleDiscoveryError";
    this.stack = `${this.name}: ${this.message}`;
    this.issues = freezeRecursively(sortedIssues);
  }
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function compareIssues(left: ModuleDiscoveryIssue, right: ModuleDiscoveryIssue): number {
  return (
    compareText(left.moduleDirectory, right.moduleDirectory) ||
    compareText(left.code, right.code) ||
    compareText(left.path ?? "", right.path ?? "") ||
    compareText(left.message, right.message)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function freezeRecursively<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const nestedValue of Object.values(value)) {
    freezeRecursively(nestedValue);
  }
  Object.freeze(value);
  return value;
}

function errorCode(error: unknown): string | undefined {
  if (isRecord(error) && typeof error.code === "string") {
    return error.code;
  }
  return undefined;
}

function issuePath(pathParts: readonly PropertyKey[]): string {
  return pathParts.map(String).join(".");
}

function pathIsInside(parent: string, candidate: string): boolean {
  const relativePath = path.relative(parent, candidate);
  return (
    relativePath === "" ||
    (relativePath !== ".." &&
      !relativePath.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativePath))
  );
}

async function readJson(pathname: string): Promise<unknown> {
  return JSON.parse(await readFile(pathname, "utf8")) as unknown;
}

function validatePackageData(
  input: unknown,
  directoryName: string,
  issues: ModuleDiscoveryIssue[],
): ModulePackageData | undefined {
  if (!isRecord(input)) {
    issues.push({
      code: "MODULE_PACKAGE_INVALID",
      message: "package.json must contain a JSON object.",
      moduleDirectory: directoryName,
    });
    return undefined;
  }

  const name = input.name;
  const version = input.version;
  const packageType = input.type;
  const layer = isRecord(input.ekklesia) ? input.ekklesia.layer : undefined;
  let validPackage = true;

  if (typeof name !== "string" || name.length === 0) {
    validPackage = false;
    issues.push({
      code: "MODULE_PACKAGE_INVALID",
      message: "package.json must declare a non-empty package name.",
      moduleDirectory: directoryName,
      path: "name",
    });
  }
  if (semanticVersionSchema.safeParse(version).success === false) {
    validPackage = false;
    issues.push({
      code: "MODULE_PACKAGE_INVALID",
      message: "package.json must declare a strict semantic version.",
      moduleDirectory: directoryName,
      path: "version",
    });
  }
  if (packageType !== "module") {
    validPackage = false;
    issues.push({
      code: "MODULE_PACKAGE_INVALID",
      message: 'package.json must declare "type": "module".',
      moduleDirectory: directoryName,
      path: "type",
    });
  }
  if (layer !== "module") {
    validPackage = false;
    issues.push({
      code: "MODULE_PACKAGE_INVALID",
      message: 'package.json must declare "ekklesia.layer": "module".',
      moduleDirectory: directoryName,
      path: "ekklesia.layer",
    });
  }

  if (!validPackage || typeof name !== "string" || typeof version !== "string") {
    return undefined;
  }
  return { name, version };
}

interface ResolvedModuleArtifacts {
  readonly contributions: readonly ResolvedModuleContribution[];
  readonly entrypoints: ResolvedModuleEntrypoints;
}

async function resolveEntrypoints(
  moduleDirectory: string,
  directoryName: string,
  manifest: ModuleManifest,
  issues: ModuleDiscoveryIssue[],
): Promise<ResolvedModuleArtifacts | undefined> {
  const resolved: Partial<Record<keyof ModuleManifest["entrypoints"], string>> = {};
  const resolvedContributions = new Map<string, string>();
  const canonicalModuleDirectory = await realpath(moduleDirectory);
  const { display, ...ordinaryEntrypoints } = manifest.entrypoints;
  const ordinaryConfiguredEntrypoints = Object.entries(ordinaryEntrypoints)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([entrypointName, relativeEntrypoint]) => ({
      entrypointName,
      issuePath: `entrypoints.${entrypointName}`,
      relativeEntrypoint,
    }));
  // A contribution artifact is resolved through the identical loop as every other compiled
  // entrypoint, deliberately: the path, symlink, containment, extension, and file-kind protections
  // are one implementation, so a contribution can never quietly receive weaker checks than
  // `entrypoints.ui` (ADR 0041).
  const configuredContributions = manifest.contributions.map((contribution, index) => ({
    entrypointName: `contribution:${contribution.id}`,
    issuePath: `contributions.${index}.artifact`,
    relativeEntrypoint: contribution.artifact,
  }));
  const configuredEntrypoints = [
    ...ordinaryConfiguredEntrypoints,
    ...(display === undefined
      ? []
      : [
          {
            entrypointName: "display",
            issuePath: "entrypoints.display.artifact",
            relativeEntrypoint: display.artifact,
          },
        ]),
    ...configuredContributions,
  ];
  let entrypointCollision = false;

  if (display !== undefined) {
    const configuredDisplayPath = path.resolve(moduleDirectory, display.artifact);
    for (const ordinary of ordinaryConfiguredEntrypoints) {
      if (path.resolve(moduleDirectory, ordinary.relativeEntrypoint) === configuredDisplayPath) {
        entrypointCollision = true;
        issues.push({
          code: "MODULE_ENTRYPOINT_INVALID",
          message: `display must not resolve to the same configured file as ${ordinary.entrypointName}.`,
          moduleDirectory: directoryName,
          moduleId: manifest.id,
          path: "entrypoints.display.artifact",
        });
      }
    }
  }

  for (const {
    entrypointName,
    issuePath: entrypointIssuePath,
    relativeEntrypoint,
  } of configuredEntrypoints) {
    if (
      isCompiledEntrypoint(entrypointName) &&
      ![".js", ".mjs"].includes(path.extname(relativeEntrypoint).toLowerCase())
    ) {
      issues.push({
        code: "MODULE_ENTRYPOINT_INVALID",
        message: `${entrypointName} must reference compiled ESM JavaScript with a .js or .mjs extension.`,
        moduleDirectory: directoryName,
        moduleId: manifest.id,
        path: entrypointIssuePath,
      });
      continue;
    }
    const configuredPath = path.resolve(moduleDirectory, relativeEntrypoint);
    if (!pathIsInside(moduleDirectory, configuredPath)) {
      issues.push({
        code: "MODULE_ENTRYPOINT_INVALID",
        message: `${entrypointName} resolves outside its module directory.`,
        moduleDirectory: directoryName,
        moduleId: manifest.id,
        path: entrypointIssuePath,
      });
      continue;
    }

    try {
      const canonicalEntrypoint = await realpath(configuredPath);
      if (!pathIsInside(canonicalModuleDirectory, canonicalEntrypoint)) {
        issues.push({
          code: "MODULE_ENTRYPOINT_INVALID",
          message: `${entrypointName} resolves through a link outside its module directory.`,
          moduleDirectory: directoryName,
          moduleId: manifest.id,
          path: entrypointIssuePath,
        });
        continue;
      }
      const entrypointStats = await stat(canonicalEntrypoint);
      const hasExpectedKind = DIRECTORY_ENTRYPOINTS.has(entrypointName)
        ? entrypointStats.isDirectory()
        : entrypointStats.isFile();
      if (!hasExpectedKind) {
        issues.push({
          code: "MODULE_ENTRYPOINT_INVALID",
          message: DIRECTORY_ENTRYPOINTS.has(entrypointName)
            ? `${entrypointName} must resolve to a directory.`
            : `${entrypointName} must resolve to a file.`,
          moduleDirectory: directoryName,
          moduleId: manifest.id,
          path: entrypointIssuePath,
        });
        continue;
      }
      if (entrypointName.startsWith("contribution:")) {
        resolvedContributions.set(
          entrypointName.slice("contribution:".length),
          canonicalEntrypoint,
        );
      } else {
        resolved[entrypointName as keyof ModuleManifest["entrypoints"]] = canonicalEntrypoint;
      }
    } catch (error) {
      const code = errorCode(error);
      issues.push({
        code: code === "ENOENT" ? "MODULE_ENTRYPOINT_MISSING" : "MODULE_ENTRYPOINT_INVALID",
        message:
          code === "ENOENT"
            ? `${entrypointName} does not exist at ${relativeEntrypoint}.`
            : `${entrypointName} could not be resolved at ${relativeEntrypoint}${
                code ? ` (${code})` : ""
              }.`,
        moduleDirectory: directoryName,
        moduleId: manifest.id,
        path: entrypointIssuePath,
      });
    }
  }

  if (resolved.display !== undefined) {
    for (const [entrypointName, canonicalEntrypoint] of Object.entries(resolved)) {
      if (entrypointName !== "display" && canonicalEntrypoint === resolved.display) {
        entrypointCollision = true;
        issues.push({
          code: "MODULE_ENTRYPOINT_INVALID",
          message: `display must not resolve through a link to the same file as ${entrypointName}.`,
          moduleDirectory: directoryName,
          moduleId: manifest.id,
          path: "entrypoints.display.artifact",
        });
      }
    }
  }

  // A contribution artifact must be its own file. Two declarations resolving to one path — through
  // a link, since the manifest already rejects two identical declared paths — would make one
  // contribution silently serve another's bytes, and the loader's identity check would then reject
  // whichever one lost.
  const canonicalContributionPaths = new Map<string, string>();
  for (const [contributionId, canonicalPath] of resolvedContributions) {
    const claimedBy = canonicalContributionPaths.get(canonicalPath);
    if (claimedBy !== undefined || Object.values(resolved).includes(canonicalPath)) {
      entrypointCollision = true;
      issues.push({
        code: "MODULE_ENTRYPOINT_INVALID",
        message: `contribution ${contributionId} must not resolve to the same file as ${claimedBy ?? "another entrypoint"}.`,
        moduleDirectory: directoryName,
        moduleId: manifest.id,
        path: "contributions",
      });
      continue;
    }
    canonicalContributionPaths.set(canonicalPath, contributionId);
  }

  if (
    !resolved.server ||
    entrypointCollision ||
    resolvedContributions.size !== manifest.contributions.length
  ) {
    return undefined;
  }

  const contributions = manifest.contributions.map((contribution) =>
    Object.freeze({
      artifactPath: resolvedContributions.get(contribution.id) as string,
      capability: contribution.capability,
      capabilityRange: contribution.capabilityRange,
      id: contribution.id,
      version: contribution.version,
    }),
  );

  const entrypoints: ResolvedModuleEntrypoints = {
    server: resolved.server,
    ...(resolved.schema ? { schema: resolved.schema } : {}),
    ...(resolved.migrations ? { migrations: resolved.migrations } : {}),
    ...(resolved.jobs ? { jobs: resolved.jobs } : {}),
    ...(resolved.ui ? { ui: resolved.ui } : {}),
    ...(resolved.display && display
      ? {
          display: {
            artifactPath: resolved.display,
            permission: display.permission,
          },
        }
      : {}),
  };

  return { contributions: Object.freeze(contributions), entrypoints };
}

/**
 * Whether a module brings tables or migrations without declaring the database contract they need. Such a
 * module once got a shared connection, which can't be held to its own tables (ADR 0153 §7).
 */
export function hasUndeclaredDatabase(manifest: ModuleManifest): boolean {
  return (
    manifest.database === undefined &&
    (manifest.entrypoints.schema !== undefined || manifest.entrypoints.migrations !== undefined)
  );
}

/**
 * Refuses every protected level (`sensitive`, `safeguarding`) a manifest of version 10 or later
 * declares while this platform cannot protect it (ADR 0078 implementation step 1, Stage 2 plan
 * decision D5): on a permission, a storage bucket, or an audit action. Each is named with its path,
 * so the author can see exactly what to change, and nothing else about the module is accepted in the
 * meantime: like every discovery issue, this refuses the module as a whole.
 *
 * Versions 8 and 9 declare no levels, so they are never refused here; their permissions are
 * unclassified, which ADR 0078 already treats as `sensitive` wherever access would widen.
 */
function refuseProtectedLevels(
  manifest: ModuleManifest,
  directoryName: string,
  reason: ProtectedLevelRefusalReason,
  issues: ModuleDiscoveryIssue[],
): void {
  if (!isClassifiedManifest(manifest)) return;
  const declared: { path: string; name: string; level: Parameters<typeof isProtectedLevel>[0] }[] =
    [
      ...manifest.permissions.map((permission, index) => ({
        level: permission.protection,
        name: `Permission ${permission.id}`,
        path: `permissions.${index}.protection`,
      })),
      ...manifest.storage.buckets.map((bucket, index) => ({
        level: bucket.protection,
        name: `Storage bucket ${bucket.id}`,
        path: `storage.buckets.${index}.protection`,
      })),
      ...manifest.audit.actions.map((action, index) => ({
        level: action.protection,
        name: `Audit action ${action.id}`,
        path: `audit.actions.${index}.protection`,
      })),
    ];
  for (const entry of declared) {
    if (!isProtectedLevel(entry.level)) continue;
    issues.push({
      code: "MODULE_PROTECTION_LEVEL_UNAVAILABLE",
      message: `${entry.name} is declared "${entry.level}". ${PROTECTED_LEVEL_REFUSAL_MESSAGES[reason]} Install a release of this module that does not declare it.`,
      moduleDirectory: directoryName,
      moduleId: manifest.id,
      path: entry.path,
    });
  }
}

async function scanModuleDirectory(
  modulesDirectory: string,
  directoryName: string,
  issues: ModuleDiscoveryIssue[],
  protectedLevels: ProtectedLevelRefusalReason | undefined,
): Promise<ModuleCandidate | undefined> {
  const moduleDirectory = path.join(modulesDirectory, directoryName);
  const packagePath = path.join(moduleDirectory, "package.json");
  const manifestPath = path.join(moduleDirectory, MODULE_MANIFEST_FILENAME);
  const canonicalModuleDirectory = await realpath(moduleDirectory);
  let canonicalManifestPath: string | undefined;
  let packageInput: unknown;
  let manifestInput: unknown;
  let packageLoaded = false;
  let manifestLoaded = false;

  try {
    const canonicalPackagePath = await realpath(packagePath);
    if (!pathIsInside(canonicalModuleDirectory, canonicalPackagePath)) {
      issues.push({
        code: "MODULE_PACKAGE_INVALID",
        message: "package.json must not resolve outside its module directory.",
        moduleDirectory: directoryName,
      });
    } else {
      packageInput = await readJson(canonicalPackagePath);
      packageLoaded = true;
    }
  } catch (error) {
    const code = errorCode(error);
    issues.push({
      code: code === "ENOENT" ? "MODULE_PACKAGE_MISSING" : "MODULE_PACKAGE_INVALID",
      message:
        code === "ENOENT"
          ? "package.json is missing."
          : `package.json could not be read or parsed${code ? ` (${code})` : ""}.`,
      moduleDirectory: directoryName,
    });
  }

  try {
    canonicalManifestPath = await realpath(manifestPath);
    if (!pathIsInside(canonicalModuleDirectory, canonicalManifestPath)) {
      issues.push({
        code: "MODULE_MANIFEST_INVALID",
        message: `${MODULE_MANIFEST_FILENAME} must not resolve outside its module directory.`,
        moduleDirectory: directoryName,
      });
    } else {
      manifestInput = await readJson(canonicalManifestPath);
      manifestLoaded = true;
    }
  } catch (error) {
    const code = errorCode(error);
    issues.push({
      code: code === "ENOENT" ? "MODULE_MANIFEST_MISSING" : "MODULE_MANIFEST_INVALID",
      message:
        code === "ENOENT"
          ? `${MODULE_MANIFEST_FILENAME} is missing.`
          : `${MODULE_MANIFEST_FILENAME} could not be read or parsed${code ? ` (${code})` : ""}.`,
      moduleDirectory: directoryName,
    });
  }

  if (!packageLoaded || !manifestLoaded || !canonicalManifestPath) {
    return undefined;
  }

  const packageData = validatePackageData(packageInput, directoryName, issues);
  const parsedManifest = safeParseModuleManifest(manifestInput);
  if (!parsedManifest.success) {
    for (const validationIssue of parsedManifest.error.issues) {
      const rule = moduleManifestIssueCode(validationIssue);
      issues.push({
        code: "MODULE_MANIFEST_INVALID",
        message: validationIssue.message,
        moduleDirectory: directoryName,
        path: issuePath(validationIssue.path),
        ...(rule === undefined ? {} : { rule }),
      });
    }
  }

  if (!packageData || !parsedManifest.success) {
    return undefined;
  }

  const manifest = parsedManifest.data;
  if (packageData.version !== manifest.version) {
    issues.push({
      code: "MODULE_VERSION_MISMATCH",
      message: `package.json version ${packageData.version} does not match manifest version ${manifest.version}.`,
      moduleDirectory: directoryName,
      moduleId: manifest.id,
      path: "version",
    });
  }

  if (isReservedModuleId(manifest.id)) {
    // A module's id is a stable URL identifier: its page is `/<module-id>` (ADR 0057) and its
    // settings `/settings/<module-id>` (ADR 0061), beside the platform's own pages in both.
    issues.push({
      code: "MODULE_ID_RESERVED",
      message: `Module ID ${manifest.id} is reserved for the platform's own pages and routes.`,
      moduleDirectory: directoryName,
      moduleId: manifest.id,
      path: "id",
    });
  } else if (claimsCoreDatabaseNamespace(manifest.id)) {
    // A module's table prefix comes from its id, and this one would overlap Core's own tables.
    issues.push({
      code: "MODULE_ID_RESERVED",
      message: `Module ID ${manifest.id} is reserved: its table prefix would overlap the platform's own database namespace.`,
      moduleDirectory: directoryName,
      moduleId: manifest.id,
      path: "id",
    });
  }

  if (hasUndeclaredDatabase(manifest)) {
    issues.push({
      code: "MODULE_DATABASE_UNDECLARED",
      message: `Module ${manifest.id} has database tables but does not declare "database": { "abi": 1 }. Update it to a version that does.`,
      moduleDirectory: directoryName,
      moduleId: manifest.id,
      path: "database",
    });
  }

  if (protectedLevels !== undefined) {
    refuseProtectedLevels(manifest, directoryName, protectedLevels, issues);
  }

  const artifacts = await resolveEntrypoints(moduleDirectory, directoryName, manifest, issues);
  if (!artifacts) {
    return undefined;
  }

  return {
    contributions: artifacts.contributions,
    directory: canonicalModuleDirectory,
    directoryName,
    entrypoints: artifacts.entrypoints,
    manifest,
    manifestPath: canonicalManifestPath,
    packageName: packageData.name,
  };
}

function addGraphEdge(
  dependencyId: string,
  dependentId: string,
  dependents: Map<string, Set<string>>,
  indegrees: Map<string, number>,
): void {
  const targets = dependents.get(dependencyId);
  if (!targets || targets.has(dependentId)) {
    return;
  }
  targets.add(dependentId);
  indegrees.set(dependentId, (indegrees.get(dependentId) ?? 0) + 1);
}

function nodeParticipatesInCycle(node: string, graph: ReadonlyMap<string, Set<string>>): boolean {
  const visited = new Set<string>();
  const pending = [...(graph.get(node) ?? [])];
  while (pending.length > 0) {
    const candidate = pending.pop();
    if (!candidate) {
      continue;
    }
    if (candidate === node) {
      return true;
    }
    if (visited.has(candidate)) {
      continue;
    }
    visited.add(candidate);
    pending.push(...(graph.get(candidate) ?? []));
  }
  return false;
}

function topologicalModuleIds(
  modulesById: ReadonlyMap<string, ModuleCandidate>,
  dependents: Map<string, Set<string>>,
  indegrees: Map<string, number>,
  issues: ModuleDiscoveryIssue[],
): string[] {
  const ready = [...modulesById.keys()]
    .filter((moduleId) => indegrees.get(moduleId) === 0)
    .sort(compareText);
  const ordered: string[] = [];

  while (ready.length > 0) {
    const moduleId = ready.shift();
    if (!moduleId) {
      break;
    }
    ordered.push(moduleId);
    for (const dependentId of [...(dependents.get(moduleId) ?? [])].sort(compareText)) {
      const nextIndegree = (indegrees.get(dependentId) ?? 0) - 1;
      indegrees.set(dependentId, nextIndegree);
      if (nextIndegree === 0) {
        ready.push(dependentId);
        ready.sort(compareText);
      }
    }
  }

  if (ordered.length !== modulesById.size) {
    const cycleMembers = [...modulesById.keys()]
      .filter((moduleId) => nodeParticipatesInCycle(moduleId, dependents))
      .sort(compareText);
    issues.push({
      code: "MODULE_DEPENDENCY_CYCLE",
      message: `Module dependency cycle contains: ${cycleMembers.join(", ")}.`,
      moduleDirectory: cycleMembers.join(","),
    });
  }

  return ordered;
}

export async function discoverModules(
  options: ModuleDiscoveryOptions,
): Promise<readonly DiscoveredModule[]> {
  const issues: ModuleDiscoveryIssue[] = [];
  for (const [versionName, version] of [
    ["platformVersion", options.platformVersion],
    ["moduleSdkVersion", options.moduleSdkVersion],
  ] as const) {
    if (!semanticVersionSchema.safeParse(version).success) {
      issues.push({
        code: "DISCOVERY_CONFIGURATION_INVALID",
        message: `${versionName} must be a strict semantic version, received ${version}.`,
        moduleDirectory: ".",
        path: versionName,
      });
    }
  }
  if (options.modulesDirectoryRequired && !isUsableModulesDirectoryPath(options.modulesDirectory)) {
    issues.push({
      code: "MODULES_DIRECTORY_INVALID",
      message: MODULES_DIRECTORY_INVALID_MESSAGE,
      moduleDirectory: ".",
    });
  }
  if (issues.length > 0) {
    throw new ModuleDiscoveryError(issues);
  }
  const protectedLevels = protectedLevelRefusal(options.environment ?? "production");

  let directoryEntries: Dirent[];
  try {
    directoryEntries = await readdir(options.modulesDirectory, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT" && !options.modulesDirectoryRequired) {
      return Object.freeze([]);
    }
    throw new ModuleDiscoveryError([
      {
        code: "MODULES_DIRECTORY_UNREADABLE",
        message: `The configured modules directory could not be read${
          errorCode(error) ? ` (${errorCode(error)})` : ""
        }.`,
        moduleDirectory: ".",
      },
    ]);
  }

  const visibleEntries = directoryEntries
    .filter((entry) => !entry.name.startsWith("."))
    .sort((left, right) => compareText(left.name, right.name));
  const directoryNames: string[] = [];
  for (const entry of visibleEntries) {
    if (entry.isSymbolicLink()) {
      issues.push({
        code: "MODULE_DIRECTORY_INVALID",
        message: "Module directories must not be symbolic links.",
        moduleDirectory: entry.name,
      });
    } else if (entry.isDirectory()) {
      directoryNames.push(entry.name);
    }
  }
  const candidates: ModuleCandidate[] = [];
  for (const directoryName of directoryNames) {
    const candidate = await scanModuleDirectory(
      options.modulesDirectory,
      directoryName,
      issues,
      protectedLevels,
    );
    if (candidate) {
      candidates.push(candidate);
    }
  }

  const duplicateIds = new Set<string>();
  const duplicatePackageNames = new Set<string>();
  const firstById = new Map<string, ModuleCandidate>();
  const firstByPackageName = new Map<string, ModuleCandidate>();
  for (const candidate of candidates) {
    const existingId = firstById.get(candidate.manifest.id);
    if (existingId) {
      duplicateIds.add(candidate.manifest.id);
      issues.push({
        code: "MODULE_ID_DUPLICATE",
        message: `Module ID ${candidate.manifest.id} is also declared by ${existingId.directoryName}.`,
        moduleDirectory: candidate.directoryName,
        moduleId: candidate.manifest.id,
        path: "id",
      });
    } else {
      firstById.set(candidate.manifest.id, candidate);
    }

    const existingPackage = firstByPackageName.get(candidate.packageName);
    if (existingPackage) {
      duplicatePackageNames.add(candidate.packageName);
      issues.push({
        code: "MODULE_PACKAGE_NAME_DUPLICATE",
        message: `Package name ${candidate.packageName} is also used by ${existingPackage.directoryName}.`,
        moduleDirectory: candidate.directoryName,
        moduleId: candidate.manifest.id,
        path: "name",
      });
    } else {
      firstByPackageName.set(candidate.packageName, candidate);
    }
  }

  const modulesById = new Map(
    candidates
      .filter(
        (candidate) =>
          !duplicateIds.has(candidate.manifest.id) &&
          !duplicatePackageNames.has(candidate.packageName),
      )
      .map((candidate) => [candidate.manifest.id, candidate] as const),
  );

  for (const { shorter, longer } of overlappingModules([...modulesById.keys()], [])) {
    // Whose a table is must be plain from its name (ADR 0153): `signage_extra_rows` could be either's.
    issues.push({
      code: "MODULE_ID_OVERLAP",
      message: `Module ID ${longer} begins with ${shorter}, which is installed too, so their tables' names could not be told apart. Install only one of them.`,
      moduleDirectory: modulesById.get(longer)?.directoryName ?? longer,
      moduleId: longer,
      path: "id",
    });
  }

  const capabilityProviders = new Map<string, CapabilityProvider>();
  for (const candidate of modulesById.values()) {
    // Checked for every installed module, enabled or not, before enablement is consulted (ADR 0028):
    // an incompatible package is never loaded, registered, or given permissions. The message names
    // what was declared, what is running, and the recovery, because disabling cannot reach it.
    const named = `${candidate.manifest.id} ${candidate.manifest.version} (manifest version ${candidate.manifest.manifestVersion})`;
    const recovery = `Install a release of ${candidate.manifest.id} that supports it, or remove ${candidate.manifest.id} from module storage (its data is kept). Disabling it does not help: compatibility is checked before enablement.`;
    if (!isVersionCompatible(options.platformVersion, candidate.manifest.compatibility.platform)) {
      issues.push({
        code: "MODULE_PLATFORM_INCOMPATIBLE",
        message: `${named} requires platform ${candidate.manifest.compatibility.platform}; this platform is ${describeCompatibilityVersion(options.platformVersion)}. ${recovery}`,
        moduleDirectory: candidate.directoryName,
        moduleId: candidate.manifest.id,
        path: "compatibility.platform",
      });
    }
    if (
      !isVersionCompatible(options.moduleSdkVersion, candidate.manifest.compatibility.moduleSdk)
    ) {
      issues.push({
        code: "MODULE_SDK_INCOMPATIBLE",
        message: `${named} requires Module SDK ${candidate.manifest.compatibility.moduleSdk}; this platform provides ${describeCompatibilityVersion(options.moduleSdkVersion)}. ${recovery}`,
        moduleDirectory: candidate.directoryName,
        moduleId: candidate.manifest.id,
        path: "compatibility.moduleSdk",
      });
    }

    for (const declaration of candidate.manifest.capabilities) {
      capabilityProviders.set(declaration.id, { candidate, declaration });
    }
  }

  const dependents = new Map<string, Set<string>>();
  const indegrees = new Map<string, number>();
  for (const moduleId of modulesById.keys()) {
    dependents.set(moduleId, new Set());
    indegrees.set(moduleId, 0);
  }

  // What a module requires in a version that isn't there refuses the set. What it uses only if it is there never does:
  // that link is off, orders nothing, and closes no circle (ADR 0176 §5).
  const linksOff = new Map<string, ModuleLinkOff[]>();
  for (const candidate of modulesById.values()) {
    const off: ModuleLinkOff[] = [];
    linksOff.set(candidate.manifest.id, off);
    for (const dependencyKind of ["required", "optional"] as const) {
      for (const [dependencyId, versionRange] of Object.entries(
        candidate.manifest.dependencies.modules[dependencyKind],
      )) {
        const dependency = modulesById.get(dependencyId);
        if (!dependency) {
          if (dependencyKind === "required" && !options.requirementsAnsweredLater) {
            issues.push({
              code: "MODULE_DEPENDENCY_MISSING",
              message: `Required module ${dependencyId} is not installed.`,
              moduleDirectory: candidate.directoryName,
              moduleId: candidate.manifest.id,
              path: `dependencies.modules.${dependencyKind}.${dependencyId}`,
            });
          }
          continue;
        }
        if (!isVersionCompatible(dependency.manifest.version, versionRange)) {
          if (dependencyKind === "optional") {
            off.push({
              id: dependencyId,
              kind: "module",
              range: versionRange,
              version: dependency.manifest.version,
            });
            continue;
          }
          issues.push({
            code: "MODULE_DEPENDENCY_INCOMPATIBLE",
            message: `${dependencyId} ${dependency.manifest.version} does not satisfy ${versionRange}.`,
            moduleDirectory: candidate.directoryName,
            moduleId: candidate.manifest.id,
            path: `dependencies.modules.${dependencyKind}.${dependencyId}`,
          });
        }
        addGraphEdge(dependencyId, candidate.manifest.id, dependents, indegrees);
      }
    }

    for (const dependencyKind of ["required", "optional"] as const) {
      for (const [capability, versionRange] of Object.entries(
        candidate.manifest.dependencies.capabilities[dependencyKind],
      )) {
        const provider = capabilityProviders.get(capability);
        if (!provider) {
          if (dependencyKind === "required" && !options.requirementsAnsweredLater) {
            issues.push({
              code: "MODULE_CAPABILITY_MISSING",
              message: `Required capability ${capability} is not installed.`,
              moduleDirectory: candidate.directoryName,
              moduleId: candidate.manifest.id,
              path: `dependencies.capabilities.${dependencyKind}.${capability}`,
            });
          }
          continue;
        }
        const moduleOff =
          dependencyKind === "optional"
            ? off.find(({ id, kind }) => kind === "module" && id === provider.candidate.manifest.id)
            : undefined;
        const fits = isVersionCompatible(provider.declaration.version, versionRange);
        if (dependencyKind === "optional" && (moduleOff !== undefined || !fits)) {
          off.push({
            id: capability,
            kind: "capability",
            range: versionRange,
            version: provider.declaration.version,
          });
          continue;
        }
        if (!fits) {
          issues.push({
            code: "MODULE_CAPABILITY_INCOMPATIBLE",
            message: `Capability ${capability} ${provider.declaration.version} does not satisfy ${versionRange}.`,
            moduleDirectory: candidate.directoryName,
            moduleId: candidate.manifest.id,
            path: `dependencies.capabilities.${dependencyKind}.${capability}`,
          });
        }
        addGraphEdge(provider.candidate.manifest.id, candidate.manifest.id, dependents, indegrees);
      }
    }
  }

  const orderedIds = topologicalModuleIds(modulesById, dependents, indegrees, issues);
  if (issues.length > 0) {
    throw new ModuleDiscoveryError(issues);
  }

  return Object.freeze(
    orderedIds.map((moduleId) => {
      const candidate = modulesById.get(moduleId);
      if (!candidate) {
        throw new Error(`Internal discovery error: ${moduleId} was not indexed.`);
      }
      const { directoryName: _directoryName, ...discoveredModule } = candidate;
      const off = linksOff.get(moduleId) ?? [];
      return freezeRecursively({
        ...discoveredModule,
        ...(off.length === 0 ? {} : { linksOff: off }),
      });
    }),
  );
}
