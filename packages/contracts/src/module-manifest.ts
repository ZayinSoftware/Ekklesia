import { z } from "zod";
import {
  type ClassifiedPermissionDeclaration,
  classifiedPermissionDeclarationSchema,
  isProtectedLevel,
  type PermissionBaseline,
  type PermissionDeclaration,
  type PlacedPermissionDeclaration,
  type ProtectionLevel,
  permissionDeclarationSchema,
  placedPermissionDeclarationSchema,
  protectionLevelRank,
  protectionLevelSchema,
} from "./authorization.js";
import {
  capabilityIdSchema,
  logicalBucketIdSchema,
  moduleIdSchema,
  namespaceOwnerOf,
  packageRelativePathSchema,
  permissionIdSchema,
  roleTemplateIdSchema,
  scopeTypeIdSchema,
} from "./identifiers.js";
import {
  ACCOUNT_EVENT_TYPES,
  ACCOUNT_EVENT_VERSIONS,
  isAccountEventType,
  type ModuleAccountDeclaration,
  moduleAccountDeclarationSchema,
} from "./module-account.js";
import {
  AUDIT_ACTION_METADATA_MAX_KEYS,
  type ModuleAuditDeclaration,
  moduleAuditDeclarationSchema,
} from "./module-audit.js";
import {
  type ModuleConfigurationDeclaration,
  moduleConfigurationDeclarationSchema,
} from "./module-configuration.js";
import {
  type ModuleContributionDeclaration,
  moduleContributionDeclarationSchema,
} from "./module-contribution.js";
import {
  externalRecipientFields,
  informationKindIdSchema,
  moduleContentDeclarationSchema,
  moduleDataDeclarationSchema,
} from "./module-data.js";
import { MODULE_DATA_ISSUE_CODES, refineModuleData } from "./module-data-rules.js";
import {
  EMPTY_MODULE_NAVIGATION,
  type ModuleNavigationDeclaration,
  moduleNavigationDeclarationSchema,
} from "./module-navigation.js";
import {
  MODULE_DEVELOPMENT_VERSION,
  isVersionBelow,
  lowestAdmittedVersion,
  semanticVersionRangeSchema,
  semanticVersionSchema,
} from "./versions.js";
import { visibleTextSchema } from "./visible-text.js";

const moduleVersionMapSchema = z.record(moduleIdSchema, semanticVersionRangeSchema);
const capabilityVersionMapSchema = z.record(capabilityIdSchema, semanticVersionRangeSchema);

const moduleDependenciesSchema = z
  .object({
    required: moduleVersionMapSchema.default(() => ({})),
    optional: moduleVersionMapSchema.default(() => ({})),
  })
  .strict()
  .default(() => ({ required: {}, optional: {} }));

const capabilityDependenciesSchema = z
  .object({
    required: capabilityVersionMapSchema.default(() => ({})),
    optional: capabilityVersionMapSchema.default(() => ({})),
  })
  .strict()
  .default(() => ({ required: {}, optional: {} }));

const dependenciesSchema = z
  .object({
    modules: moduleDependenciesSchema,
    capabilities: capabilityDependenciesSchema,
  })
  .strict()
  .default(() => ({
    modules: { required: {}, optional: {} },
    capabilities: { required: {}, optional: {} },
  }));

export const moduleCapabilityDeclarationSchema = z
  .object({
    id: capabilityIdSchema,
    version: semanticVersionSchema,
  })
  .strict();

export const moduleBucketDeclarationSchema = z
  .object({
    id: logicalBucketIdSchema,
    description: z.string().trim().min(1).max(240).optional(),
  })
  .strict();

const moduleStorageSchema = z
  .object({
    buckets: z.array(moduleBucketDeclarationSchema).default(() => []),
  })
  .strict()
  .default(() => ({ buckets: [] }));

/** The database contract Core delivers to this module. Omitted means the temporary ADR 0016
 * legacy facade; ABI v1 is the stable SQL boundary from ADR 0050. */
export const moduleDatabaseDeclarationSchema = z
  .object({
    abi: z.literal(1),
  })
  .strict();

/**
 * A module's optional full-viewport display UI. The artifact is kept beside its access policy so a
 * display can never be declared without saying which one of the module's own permissions protects
 * it. Core validates the reference against `permissions` below without executing module code.
 */
export const moduleDisplayEntrypointSchema = z
  .object({
    artifact: packageRelativePathSchema,
    permission: permissionIdSchema,
  })
  .strict();

/**
 * The compiled artifacts a module publishes for the platform to resolve. File entries are
 * package-relative paths to build output, never source: Core resolves and validates them statically
 * during discovery, and the manifest stays inert JSON (ADR 0006, ADR 0021).
 *
 * `ui` is a module's optional, host-neutral presentation entrypoint (ADR 0021). It is declared and
 * statically validated here and mounted by a compatible host. Its name is deliberately not
 * `dashboard`: a module's primary UI must be hostable by Ekklesia's application shell *and* by a
 * future standalone host. `display` is separate because full-viewport output and primary management
 * UI are distinct product experiences; both still use the same browser mount ABI.
 */
const entrypointsSchema = z
  .object({
    server: packageRelativePathSchema,
    schema: packageRelativePathSchema.optional(),
    migrations: packageRelativePathSchema.optional(),
    jobs: packageRelativePathSchema.optional(),
    ui: packageRelativePathSchema.optional(),
    display: moduleDisplayEntrypointSchema.optional(),
  })
  .strict();

function reportDuplicates(
  values: readonly string[],
  path: readonly (string | number)[],
  context: z.RefinementCtx,
  property?: string,
): void {
  const seen = new Set<string>();
  values.forEach((value, index) => {
    if (seen.has(value)) {
      context.addIssue({
        code: "custom",
        message: `${value} is declared more than once.`,
        path: [...path, index, ...(property ? [property] : [])],
      });
    }
    seen.add(value);
  });
}

/**
 * The manifest shapes Core accepts: **version 8 and version 9**, each read strictly as itself.
 *
 * Version 7's strict top-level object rejected `database`, so that ABI declaration moved the
 * manifest to version 8 (ADR 0050). Version 8's strict object likewise rejects `navigation`, so
 * module-declared Dashboard navigation — an icon and primary pages (ADR 0063) — is version 9.
 *
 * Unlike every earlier step, **version 8 stays accepted beside version 9** (ADR 0063). Released
 * modules were packaged, verified, and installed as version 8, and the navigation version adds one
 * optional field and changes the meaning of nothing a version 8 document says. Requiring every
 * installation's modules to be rebuilt just because Core gained navigation would break working
 * churches for no safety gain. The rule that made single-version acceptance matter still holds
 * exactly: `manifestVersion` selects one strict schema, so a document is only ever read as the one
 * version it declares — a version 8 document that names `navigation` is refused, never quietly
 * reinterpreted as version 9 — and nothing ever rewrites a released manifest, its package bytes, or
 * its digest.
 *
 * Configuration is declared **statically, in this inert document**, rather than registered by
 * executable module code, for one decisive reason: the platform validates a module's configuration
 * *before* deciding whether it may start, so an enabled module whose required configuration is
 * missing is reported as `blocked` with a structured reason instead of taking API startup down from
 * inside its own `start` hook. Discovery, `pnpm modules:validate`, and Doctor all read this without
 * importing a single line of module code, exactly as they always have.
 *
 * Version 10 classifies every permission and bucket, and adds the authorization, account, and audit
 * declarations of ADRs 0075, 0076, 0078, and 0080 (`moduleManifestV10Schema`, below). Core reads it
 * from the platform release that includes Stage 2 implementation plan task 5. A version 8 or 9
 * module keeps loading exactly as before: its permissions are **unclassified** (ADR 0078 §1).
 *
 * Version 11 says where each permission sits in the matrix a role is edited as (ADR 0128), which
 * outside services the module talks to, and which earlier versions can go on with its data (ADR 0143)
 * (`moduleManifestV11Schema`, below).
 *
 * Version 12 says what the module knows about people, and what it does with it (ADR 0156)
 * (`moduleManifestV12Schema`, below).
 *
 * Every other version fails validation: there is no conversion and no guessing. Version 7 and
 * earlier must be rebuilt; omitting `database` selects the legacy facade.
 */
export const SUPPORTED_MODULE_MANIFEST_VERSIONS = Object.freeze([8, 9, 10, 11, 12] as const);

/** The newest manifest version: what a new module declares, and what the template uses. */
export const MODULE_MANIFEST_VERSION = 12;

/**
 * The first platform release that reads each manifest version. A module's `compatibility.platform`
 * must never admit a platform older than this, because that platform refuses the manifest outright
 * (and a refused module stops the platform from starting). Version 10 is read from 0.2.10, the first
 * release after 0.2.9 that includes Stage 2 task 5: 0.2.9 published its contracts but refuses it.
 * Version 11 is read from 0.2.15, and version 12 from 0.2.17.
 */
export const MODULE_MANIFEST_FIRST_PLATFORM_VERSIONS: Readonly<
  Record<(typeof SUPPORTED_MODULE_MANIFEST_VERSIONS)[number], string>
> = Object.freeze({ 8: "0.2.0", 9: "0.2.6", 10: "0.2.10", 11: "0.2.15", 12: "0.2.17" });

/**
 * When a declared platform range admits a platform too old to read the manifest's version: the lowest
 * version it admits, and the first that reads the manifest. `undefined` when the range is honest.
 */
export function manifestPlatformRangePrecedesManifestVersion(manifest: {
  readonly manifestVersion: (typeof SUPPORTED_MODULE_MANIFEST_VERSIONS)[number];
  readonly compatibility: { readonly platform: string };
}): { readonly lowestAdmitted: string | undefined; readonly firstPlatform: string } | undefined {
  const firstPlatform = MODULE_MANIFEST_FIRST_PLATFORM_VERSIONS[manifest.manifestVersion];
  const lowestAdmitted = lowestAdmittedVersion(manifest.compatibility.platform);
  if (lowestAdmitted !== undefined && !isVersionBelow(lowestAdmitted, firstPlatform)) {
    return undefined;
  }
  return { firstPlatform, lowestAdmitted };
}

const manifestFields = {
  id: moduleIdSchema,
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(500).optional(),
  version: semanticVersionSchema,
  compatibility: z
    .object({
      platform: semanticVersionRangeSchema,
      moduleSdk: semanticVersionRangeSchema,
    })
    .strict(),
  dependencies: dependenciesSchema,
  capabilities: z.array(moduleCapabilityDeclarationSchema).default(() => []),
  permissions: z.array(permissionDeclarationSchema).default(() => []),
  /** What this module needs an operator to configure, and how to validate it (ADR 0029). Inert
   * data: declaring configuration never causes Core to read a database, contact a host, or run
   * module code during discovery. A module that needs nothing configured omits the field. */
  configuration: z.array(moduleConfigurationDeclarationSchema).default(() => []),
  storage: moduleStorageSchema,
  database: moduleDatabaseDeclarationSchema.optional(),
  /** Compiled browser renderers this module offers to capabilities **other** modules provide
   * (ADR 0041). Inert data: Core validates identity, compatibility, and the artifact path, and
   * never learns what a contribution renders. A module that contributes nothing omits the field. */
  contributions: z.array(moduleContributionDeclarationSchema).default(() => []),
  entrypoints: entrypointsSchema,
};

const manifestFieldsObject = z.object(manifestFields);

/**
 * The fields every manifest version shares, after parsing. Version 10 classifies its permissions
 * and buckets, so the shared rules see only what every version has: each permission's id and
 * baseline, and each bucket's id.
 */
type SharedManifestFields = Omit<
  z.output<typeof manifestFieldsObject>,
  "permissions" | "storage"
> & {
  readonly permissions: readonly { readonly id: string; readonly baseline: PermissionBaseline }[];
  readonly storage: { readonly buckets: readonly { readonly id: string }[] };
};

/** The cross-field rules every supported version obeys, identically. */
function refineManifest(manifest: SharedManifestFields, context: z.RefinementCtx): void {
  reportDuplicates(
    manifest.capabilities.map((capability) => capability.id),
    ["capabilities"],
    context,
    "id",
  );
  reportDuplicates(
    manifest.permissions.map((permission) => permission.id),
    ["permissions"],
    context,
    "id",
  );
  reportDuplicates(
    manifest.storage.buckets.map((bucket) => bucket.id),
    ["storage", "buckets"],
    context,
    "id",
  );
  // One namespace for every configuration key a module owns, so an ordinary key and a secret key
  // can never collide: a module cannot declare `apiToken` as both a defaultable string and a
  // deployment-supplied secret and leave the platform to guess which one a stored row means.
  reportDuplicates(
    manifest.configuration.map((declaration) => declaration.key),
    ["configuration"],
    context,
    "key",
  );

  manifest.capabilities.forEach((capability, index) => {
    if (!capability.id.startsWith(`${manifest.id}.`)) {
      context.addIssue({
        code: "custom",
        message: `Capability identifiers owned by this module must begin with ${manifest.id}.`,
        path: ["capabilities", index, "id"],
      });
    }
  });

  reportDuplicates(
    manifest.contributions.map((contribution) => contribution.id),
    ["contributions"],
    context,
    "id",
  );

  const ownedCapabilityIds = new Set(manifest.capabilities.map((capability) => capability.id));
  const contributionArtifacts = new Set<string>();
  manifest.contributions.forEach((contribution, index) => {
    // Namespacing is what makes a contribution id globally unique without a registry: module ids
    // are already unique, so two modules can never produce the same contribution id.
    if (!contribution.id.startsWith(`${manifest.id}.`)) {
      context.addIssue({
        code: "custom",
        message: `Contribution identifiers owned by this module must begin with ${manifest.id}.`,
        path: ["contributions", index, "id"],
      });
    }
    // A contribution extends *another* module's capability. Targeting one this module already
    // provides would be a module contributing to itself, which needs no platform mechanism at all
    // and would make the compatibility check meaningless.
    if (ownedCapabilityIds.has(contribution.capability)) {
      context.addIssue({
        code: "custom",
        message: "A browser contribution must target a capability another module provides.",
        path: ["contributions", index, "capability"],
      });
    }
    if (
      Object.entries(manifest.entrypoints).some(([entrypointName, configured]) =>
        entrypointName === "display"
          ? (configured as { artifact?: string } | undefined)?.artifact === contribution.artifact
          : configured === contribution.artifact,
      )
    ) {
      context.addIssue({
        code: "custom",
        message: "A contribution artifact must use a different path from every entrypoint.",
        path: ["contributions", index, "artifact"],
      });
    }
    if (contributionArtifacts.has(contribution.artifact)) {
      context.addIssue({
        code: "custom",
        message: "Two contributions must not declare the same artifact path.",
        path: ["contributions", index, "artifact"],
      });
    }
    contributionArtifacts.add(contribution.artifact);
  });

  manifest.permissions.forEach((permission, index) => {
    if (!permission.id.startsWith(`${manifest.id}.`)) {
      context.addIssue({
        code: "custom",
        message: `Permission identifiers owned by this module must begin with ${manifest.id}.`,
        path: ["permissions", index, "id"],
      });
    }
  });

  const display = manifest.entrypoints.display;
  if (display !== undefined) {
    const displayPermission = manifest.permissions.find(
      (permission) => permission.id === display.permission,
    );
    if (displayPermission === undefined) {
      context.addIssue({
        code: "custom",
        message: "A display entrypoint must reference a permission declared by this module.",
        path: ["entrypoints", "display", "permission"],
      });
    } else if (displayPermission.baseline === "public") {
      context.addIssue({
        code: "custom",
        message: "A display entrypoint permission must require an authenticated principal.",
        path: ["entrypoints", "display", "permission"],
      });
    }
    if (
      Object.entries(manifest.entrypoints).some(
        ([entrypointName, configured]) =>
          entrypointName !== "display" && configured === display.artifact,
      )
    ) {
      context.addIssue({
        code: "custom",
        message: "The display UI must use a different path from every other configured entrypoint.",
        path: ["entrypoints", "display", "artifact"],
      });
    }
  }

  for (const dependencyKind of ["required", "optional"] as const) {
    if (Object.hasOwn(manifest.dependencies.modules[dependencyKind], manifest.id)) {
      context.addIssue({
        code: "custom",
        message: "A module cannot depend on itself.",
        path: ["dependencies", "modules", dependencyKind, manifest.id],
      });
    }
  }

  for (const dependencyId of Object.keys(manifest.dependencies.modules.required)) {
    if (Object.hasOwn(manifest.dependencies.modules.optional, dependencyId)) {
      context.addIssue({
        code: "custom",
        message: `${dependencyId} cannot be both a required and optional module dependency.`,
        path: ["dependencies", "modules", "optional", dependencyId],
      });
    }
  }

  for (const dependencyKind of ["required", "optional"] as const) {
    for (const capability of Object.keys(manifest.dependencies.capabilities[dependencyKind])) {
      if (ownedCapabilityIds.has(capability)) {
        context.addIssue({
          code: "custom",
          message: "A module does not need to depend on a capability it owns.",
          path: ["dependencies", "capabilities", dependencyKind, capability],
        });
      }
    }
  }
  for (const capability of Object.keys(manifest.dependencies.capabilities.required)) {
    if (Object.hasOwn(manifest.dependencies.capabilities.optional, capability)) {
      context.addIssue({
        code: "custom",
        message: `${capability} cannot be both a required and optional capability dependency.`,
        path: ["dependencies", "capabilities", "optional", capability],
      });
    }
  }
}

const moduleManifestV8Schema = z
  .object({ manifestVersion: z.literal(8), ...manifestFields })
  .strict()
  .superRefine(refineManifest);

const moduleManifestV9Schema = z
  .object({
    manifestVersion: z.literal(9),
    ...manifestFields,
    /** The module's Dashboard navigation (ADR 0063): its Lucide icon and primary pages. Omitted,
     * the module is drawn with the generic icon and has one page, its root — exactly as a version 8
     * module. Only meaningful for a module with a primary UI. */
    navigation: moduleNavigationDeclarationSchema.optional(),
  })
  .strict()
  .superRefine((manifest, context) => {
    refineManifest(manifest, context);
    if (manifest.navigation !== undefined && manifest.entrypoints.ui === undefined) {
      context.addIssue({
        code: "custom",
        message: "Navigation can only be declared by a module with a primary UI (entrypoints.ui).",
        path: ["navigation"],
      });
    }
  });

/**
 * The stable codes manifest versions 10 to 12 attach to each rule they enforce beyond version 9's
 * (ADRs 0076, 0078, 0128, 0143, and 0156), so that tools, tests, and later Core diagnostics can name a
 * failure without matching its message. Each issue also carries a message that says what to change.
 * Shape errors (a missing required field, a wrong type) keep Zod's own issue code and path.
 */
export const MODULE_MANIFEST_ISSUE_CODES = Object.freeze([
  "MANIFEST_PERMISSION_PROTECTED_BASELINE_NOT_RESTRICTED",
  "MANIFEST_PERMISSION_SCOPE_TYPE_DUPLICATED",
  "MANIFEST_PERMISSION_SCOPE_TYPE_UNDECLARED",
  "MANIFEST_PERMISSION_SCOPE_TYPE_DEPENDENCY_MISSING",
  "MANIFEST_PERMISSION_IMPLIES_DUPLICATED",
  "MANIFEST_PERMISSION_IMPLIES_FOREIGN_NAMESPACE",
  "MANIFEST_PERMISSION_IMPLIES_UNDECLARED",
  "MANIFEST_PERMISSION_IMPLIES_CYCLE",
  "MANIFEST_PERMISSION_IMPLIES_HIGHER_PROTECTION",
  "MANIFEST_PERMISSION_IMPLIES_SCOPE_TYPE_NOT_ACCEPTED",
  "MANIFEST_SCOPE_TYPE_FOREIGN_NAMESPACE",
  "MANIFEST_SCOPE_TYPE_DUPLICATED",
  "MANIFEST_ROLE_TEMPLATE_FOREIGN_NAMESPACE",
  "MANIFEST_ROLE_TEMPLATE_DUPLICATED",
  "MANIFEST_ROLE_TEMPLATE_PERMISSION_DUPLICATED",
  "MANIFEST_ROLE_TEMPLATE_PERMISSION_FOREIGN_NAMESPACE",
  "MANIFEST_ROLE_TEMPLATE_PERMISSION_UNDECLARED",
  "MANIFEST_ROLE_TEMPLATE_SCOPE_TYPE_UNDECLARED",
  "MANIFEST_ROLE_TEMPLATE_SCOPE_TYPE_DEPENDENCY_MISSING",
  "MANIFEST_ROLE_TEMPLATE_SCOPE_TYPE_NOT_ACCEPTED",
  "MANIFEST_ROLE_TEMPLATE_PROTECTED_PERMISSION",
  "MANIFEST_DISPLAY_PERMISSION_PROTECTED",
  "MANIFEST_ACCOUNT_EVENT_UNKNOWN",
  "MANIFEST_ACCOUNT_EVENT_VERSION_UNKNOWN",
  "MANIFEST_ACCOUNT_EVENT_DUPLICATED",
  "MANIFEST_ACCOUNT_EVENTS_REQUIRE_DATABASE_ABI",
  "MANIFEST_POST_REGISTRATION_STEP_FOREIGN_NAMESPACE",
  "MANIFEST_POST_REGISTRATION_STEP_DUPLICATED",
  "MANIFEST_AUDIT_ACTION_FOREIGN_NAMESPACE",
  "MANIFEST_AUDIT_ACTION_DUPLICATED",
  "MANIFEST_AUDIT_METADATA_TOO_MANY_KEYS",
  "MANIFEST_AUDIT_METADATA_ENUM_VALUES_MISSING",
  "MANIFEST_AUDIT_METADATA_VALUES_NOT_ENUM",
  "MANIFEST_AUDIT_METADATA_ENUM_VALUE_DUPLICATED",
  "MANIFEST_COMPATIBILITY_PLATFORM_PRECEDES_MANIFEST_VERSION",
  "MANIFEST_PERMISSION_ROW_DUPLICATED",
  "MANIFEST_PERMISSION_ROW_WRITE_MUST_IMPLY_READ",
  "MANIFEST_EXTERNAL_CONNECTION_DUPLICATED",
  "MANIFEST_DATA_READABLE_BY_DUPLICATED",
  "MANIFEST_DATA_READABLE_BY_NOT_EARLIER",
  ...MODULE_DATA_ISSUE_CODES,
] as const);

export type ModuleManifestIssueCode = (typeof MODULE_MANIFEST_ISSUE_CODES)[number];

const moduleManifestIssueCodes: ReadonlySet<string> = new Set(MODULE_MANIFEST_ISSUE_CODES);

/** The stable code of a manifest validation issue, when a rule of version 10 or later raised it. */
export function moduleManifestIssueCode(issue: object): ModuleManifestIssueCode | undefined {
  const params = (issue as { readonly params?: unknown }).params;
  if (typeof params !== "object" || params === null) {
    return undefined;
  }
  const code = (params as { readonly code?: unknown }).code;
  return typeof code === "string" && moduleManifestIssueCodes.has(code)
    ? (code as ModuleManifestIssueCode)
    : undefined;
}

function addCodedIssue(
  context: z.RefinementCtx,
  code: ModuleManifestIssueCode,
  message: string,
  path: readonly (string | number)[],
): void {
  context.addIssue({ code: "custom", message, path: [...path], params: { code } });
}

/** A scope type a module declares (ADR 0076 §2): an id in its own namespace and a description. */
export const moduleScopeTypeDeclarationSchema = z
  .object({
    id: scopeTypeIdSchema,
    description: z.string().trim().min(1).max(240),
  })
  .strict();

/**
 * A role template a module ships (ADR 0076 §3). It is an **offer**: an administrator may install it
 * as an ordinary, fully editable role. Declaring one gives nobody anything. It may contain only the
 * module's own permissions, and, when bound to a scope type, only permissions that accept it.
 */
export const moduleRoleTemplateDeclarationSchema = z
  .object({
    id: roleTemplateIdSchema,
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(240),
    scopeType: scopeTypeIdSchema.optional(),
    permissions: z.array(permissionIdSchema).min(1),
  })
  .strict();

/** A version 10 storage bucket: version 9's bucket plus a required protection level, the highest
 * level of content the bucket may hold (ADR 0078 §7a). */
export const moduleClassifiedBucketDeclarationSchema = z
  .object({
    id: logicalBucketIdSchema,
    description: z.string().trim().min(1).max(240).optional(),
    protection: protectionLevelSchema,
  })
  .strict();

const moduleClassifiedStorageSchema = z
  .object({
    buckets: z.array(moduleClassifiedBucketDeclarationSchema).default(() => []),
  })
  .strict()
  .default(() => ({ buckets: [] }));

/** A bucket of version 12 also names the kind its files are (ADR 0156 §1). */
const moduleKindStorageSchema = z
  .object({
    buckets: z
      .array(
        moduleClassifiedBucketDeclarationSchema
          .extend({ kind: informationKindIdSchema.optional() })
          .strict(),
      )
      .default(() => []),
  })
  .strict()
  .default(() => ({ buckets: [] }));

interface ClassifiedManifestFields {
  readonly id: string;
  readonly dependencies: {
    readonly modules: {
      readonly required: Readonly<Record<string, string>>;
      readonly optional: Readonly<Record<string, string>>;
    };
  };
  readonly permissions: readonly ClassifiedPermissionDeclaration[];
  readonly scopeTypes: readonly { readonly id: string }[];
  readonly roleTemplates: readonly {
    readonly id: string;
    readonly scopeType?: string | undefined;
    readonly permissions: readonly string[];
  }[];
  readonly entrypoints: { readonly display?: { readonly permission: string } | undefined };
}

/**
 * Where a scope type may come from: the module's own declared scope types, or a scope type owned
 * by a module this one declares as a dependency (ADR 0076 §2). Returns the failure, if any.
 */
function scopeTypeProblem(
  manifest: ClassifiedManifestFields,
  declaredScopeTypes: ReadonlySet<string>,
  scopeType: string,
): "undeclared" | "dependency-missing" | undefined {
  const owner = namespaceOwnerOf(scopeType);
  if (owner === manifest.id) {
    return declaredScopeTypes.has(scopeType) ? undefined : "undeclared";
  }
  const { required, optional } = manifest.dependencies.modules;
  return Object.hasOwn(required, owner) || Object.hasOwn(optional, owner)
    ? undefined
    : "dependency-missing";
}

/**
 * Version 10's rules from ADR 0076 §2–§3 and ADR 0078 §1 and §7. None of them can make a
 * declaration grant anything: each one only refuses a declaration that is malformed, reaches
 * outside the module, or contradicts itself.
 */
function refineClassifiedManifest(
  manifest: ClassifiedManifestFields,
  context: z.RefinementCtx,
): void {
  const ownNamespace = `${manifest.id}.`;
  const permissionsById = new Map(
    manifest.permissions.map((permission) => [permission.id as string, permission]),
  );

  const declaredScopeTypes = new Set<string>();
  manifest.scopeTypes.forEach((scopeType, index) => {
    if (!scopeType.id.startsWith(ownNamespace)) {
      addCodedIssue(
        context,
        "MANIFEST_SCOPE_TYPE_FOREIGN_NAMESPACE",
        `Scope types declared by this module must begin with ${ownNamespace}`,
        ["scopeTypes", index, "id"],
      );
    }
    if (declaredScopeTypes.has(scopeType.id)) {
      addCodedIssue(
        context,
        "MANIFEST_SCOPE_TYPE_DUPLICATED",
        `${scopeType.id} is declared more than once.`,
        ["scopeTypes", index, "id"],
      );
    }
    declaredScopeTypes.add(scopeType.id);
  });

  manifest.permissions.forEach((permission, index) => {
    const at = ["permissions", index] as const;
    if (isProtectedLevel(permission.protection) && permission.baseline !== "restricted") {
      addCodedIssue(
        context,
        "MANIFEST_PERMISSION_PROTECTED_BASELINE_NOT_RESTRICTED",
        `A ${permission.protection} permission must have the restricted baseline, so that it is ` +
          "held only through a grant or role, never by baseline.",
        [...at, "baseline"],
      );
    }

    const seenScopes = new Set<string>();
    permission.scopes.forEach((scopeType, scopeIndex) => {
      if (seenScopes.has(scopeType)) {
        addCodedIssue(
          context,
          "MANIFEST_PERMISSION_SCOPE_TYPE_DUPLICATED",
          `${scopeType} is listed more than once.`,
          [...at, "scopes", scopeIndex],
        );
      }
      seenScopes.add(scopeType);
      const problem = scopeTypeProblem(manifest, declaredScopeTypes, scopeType);
      if (problem === "undeclared") {
        addCodedIssue(
          context,
          "MANIFEST_PERMISSION_SCOPE_TYPE_UNDECLARED",
          `${scopeType} is in this module's namespace but is not declared in scopeTypes.`,
          [...at, "scopes", scopeIndex],
        );
      } else if (problem === "dependency-missing") {
        addCodedIssue(
          context,
          "MANIFEST_PERMISSION_SCOPE_TYPE_DEPENDENCY_MISSING",
          `${scopeType} belongs to the ${namespaceOwnerOf(scopeType)} module, which this module ` +
            "must declare in dependencies.modules before accepting its scope types.",
          [...at, "scopes", scopeIndex],
        );
      }
    });

    const seenImplied = new Set<string>();
    permission.implies.forEach((impliedId, impliedIndex) => {
      const impliedAt = [...at, "implies", impliedIndex];
      if (seenImplied.has(impliedId)) {
        addCodedIssue(
          context,
          "MANIFEST_PERMISSION_IMPLIES_DUPLICATED",
          `${impliedId} is listed more than once.`,
          impliedAt,
        );
      }
      seenImplied.add(impliedId);
      if (!impliedId.startsWith(ownNamespace)) {
        addCodedIssue(
          context,
          "MANIFEST_PERMISSION_IMPLIES_FOREIGN_NAMESPACE",
          `A permission may imply only permissions of this module (${ownNamespace}*). To depend ` +
            "on another module's access, call that module's capability.",
          impliedAt,
        );
        return;
      }
      const implied = permissionsById.get(impliedId);
      if (implied === undefined) {
        addCodedIssue(
          context,
          "MANIFEST_PERMISSION_IMPLIES_UNDECLARED",
          `${impliedId} is not declared in this manifest's permissions.`,
          impliedAt,
        );
        return;
      }
      if (protectionLevelRank(implied.protection) > protectionLevelRank(permission.protection)) {
        addCodedIssue(
          context,
          "MANIFEST_PERMISSION_IMPLIES_HIGHER_PROTECTION",
          `A ${permission.protection} permission cannot imply ${impliedId}, which is ` +
            `${implied.protection}: holding a less protected permission must never yield a more ` +
            "protected one.",
          impliedAt,
        );
      }
      const impliedScopes = new Set(implied.scopes);
      const unaccepted = permission.scopes.filter((scopeType) => !impliedScopes.has(scopeType));
      if (unaccepted.length > 0) {
        addCodedIssue(
          context,
          "MANIFEST_PERMISSION_IMPLIES_SCOPE_TYPE_NOT_ACCEPTED",
          `${impliedId} must accept every scope type this permission accepts, because an ` +
            `implication carries its scope. Add ${unaccepted.join(", ")} to its scopes.`,
          impliedAt,
        );
      }
    });
  });

  reportImpliesCycles(manifest, permissionsById, context);

  const declaredTemplates = new Set<string>();
  manifest.roleTemplates.forEach((template, index) => {
    const at = ["roleTemplates", index] as const;
    if (!template.id.startsWith(ownNamespace)) {
      addCodedIssue(
        context,
        "MANIFEST_ROLE_TEMPLATE_FOREIGN_NAMESPACE",
        `Role templates declared by this module must begin with ${ownNamespace}`,
        [...at, "id"],
      );
    }
    if (declaredTemplates.has(template.id)) {
      addCodedIssue(
        context,
        "MANIFEST_ROLE_TEMPLATE_DUPLICATED",
        `${template.id} is declared more than once.`,
        [...at, "id"],
      );
    }
    declaredTemplates.add(template.id);

    if (template.scopeType !== undefined) {
      const problem = scopeTypeProblem(manifest, declaredScopeTypes, template.scopeType);
      if (problem === "undeclared") {
        addCodedIssue(
          context,
          "MANIFEST_ROLE_TEMPLATE_SCOPE_TYPE_UNDECLARED",
          `${template.scopeType} is in this module's namespace but is not declared in scopeTypes.`,
          [...at, "scopeType"],
        );
      } else if (problem === "dependency-missing") {
        addCodedIssue(
          context,
          "MANIFEST_ROLE_TEMPLATE_SCOPE_TYPE_DEPENDENCY_MISSING",
          `${template.scopeType} belongs to the ${namespaceOwnerOf(template.scopeType)} module, ` +
            "which this module must declare in dependencies.modules.",
          [...at, "scopeType"],
        );
      }
    }

    const seen = new Set<string>();
    template.permissions.forEach((permissionId, permissionIndex) => {
      const permissionAt = [...at, "permissions", permissionIndex];
      if (seen.has(permissionId)) {
        addCodedIssue(
          context,
          "MANIFEST_ROLE_TEMPLATE_PERMISSION_DUPLICATED",
          `${permissionId} is listed more than once.`,
          permissionAt,
        );
      }
      seen.add(permissionId);
      if (!permissionId.startsWith(ownNamespace)) {
        addCodedIssue(
          context,
          "MANIFEST_ROLE_TEMPLATE_PERMISSION_FOREIGN_NAMESPACE",
          `A role template may contain only this module's own permissions (${ownNamespace}*).`,
          permissionAt,
        );
        return;
      }
      const permission = permissionsById.get(permissionId);
      if (permission === undefined) {
        addCodedIssue(
          context,
          "MANIFEST_ROLE_TEMPLATE_PERMISSION_UNDECLARED",
          `${permissionId} is not declared in this manifest's permissions.`,
          permissionAt,
        );
        return;
      }
      if (template.scopeType !== undefined && !permission.scopes.includes(template.scopeType)) {
        addCodedIssue(
          context,
          "MANIFEST_ROLE_TEMPLATE_SCOPE_TYPE_NOT_ACCEPTED",
          `This template is bound to ${template.scopeType}, which ${permissionId} does not ` +
            "accept. A scoped role may contain only permissions that accept its scope type.",
          permissionAt,
        );
      }
      const protectedLevel = protectedLevelInClosure(permissionId, permissionsById);
      if (protectedLevel !== undefined) {
        addCodedIssue(
          context,
          "MANIFEST_ROLE_TEMPLATE_PROTECTED_PERMISSION",
          `${permissionId} is or implies a ${protectedLevel} permission. No role template may ` +
            "yield protected access; an administrator builds such roles deliberately.",
          permissionAt,
        );
      }
    });
  });

  const display = manifest.entrypoints.display;
  if (display !== undefined) {
    const displayPermission = permissionsById.get(display.permission);
    if (displayPermission !== undefined && isProtectedLevel(displayPermission.protection)) {
      addCodedIssue(
        context,
        "MANIFEST_DISPLAY_PERMISSION_PROTECTED",
        "A display entrypoint's permission must be public or internal: a display device may never " +
          "hold a protected permission.",
        ["entrypoints", "display", "permission"],
      );
    }
  }
}

/** The most protected level reachable from a permission through `implies`, if it is protected. */
function protectedLevelInClosure(
  permissionId: string,
  permissionsById: ReadonlyMap<string, ClassifiedPermissionDeclaration>,
): ProtectionLevel | undefined {
  let highest: ProtectionLevel | undefined;
  const visited = new Set<string>();
  const pending = [permissionId];
  while (pending.length > 0) {
    const current = pending.pop() as string;
    if (visited.has(current)) continue;
    visited.add(current);
    const permission = permissionsById.get(current);
    if (permission === undefined) continue;
    if (
      isProtectedLevel(permission.protection) &&
      (highest === undefined ||
        protectionLevelRank(permission.protection) > protectionLevelRank(highest))
    ) {
      highest = permission.protection;
    }
    pending.push(...permission.implies);
  }
  return highest;
}

/** Reports each `implies` cycle once, at the edge that closes it. */
function reportImpliesCycles(
  manifest: ClassifiedManifestFields,
  permissionsById: ReadonlyMap<string, ClassifiedPermissionDeclaration>,
  context: z.RefinementCtx,
): void {
  const indexById = new Map(
    manifest.permissions.map((permission, index) => [permission.id as string, index]),
  );
  const state = new Map<string, "visiting" | "done">();
  const visit = (permissionId: string): void => {
    state.set(permissionId, "visiting");
    const permission = permissionsById.get(permissionId);
    permission?.implies.forEach((impliedId, impliedIndex) => {
      if (!permissionsById.has(impliedId)) return;
      const impliedState = state.get(impliedId);
      if (impliedState === "visiting") {
        addCodedIssue(
          context,
          "MANIFEST_PERMISSION_IMPLIES_CYCLE",
          `Implying ${impliedId} here closes a cycle. Permission implications must form no loop.`,
          ["permissions", indexById.get(permissionId) as number, "implies", impliedIndex],
        );
      } else if (impliedState === undefined) {
        visit(impliedId);
      }
    });
    state.set(permissionId, "done");
  };
  for (const permission of manifest.permissions) {
    if (!state.has(permission.id)) visit(permission.id);
  }
}

interface AccountAndAuditFields {
  readonly id: string;
  readonly database?: { readonly abi: 1 } | undefined;
  readonly account: ModuleAccountDeclaration;
  readonly audit: ModuleAuditDeclaration;
}

/**
 * Version 10's rules from ADR 0075 §3–§7, ADR 0079 §5, and ADR 0080 §11. Like the authorization
 * rules, they only refuse: a declaration that names something this contract does not define,
 * reaches outside the module, or contradicts the rest of the manifest.
 */
function refineAccountAndAuditDeclarations(
  manifest: AccountAndAuditFields,
  context: z.RefinementCtx,
): void {
  const ownNamespace = `${manifest.id}.`;

  const seenEventTypes = new Set<string>();
  manifest.account.events.forEach((event, index) => {
    const at = ["account", "events", index] as const;
    if (seenEventTypes.has(event.type)) {
      addCodedIssue(
        context,
        "MANIFEST_ACCOUNT_EVENT_DUPLICATED",
        `${event.type} is declared more than once. A module consumes one version of each type.`,
        [...at, "type"],
      );
    }
    seenEventTypes.add(event.type);
    if (!isAccountEventType(event.type)) {
      addCodedIssue(
        context,
        "MANIFEST_ACCOUNT_EVENT_UNKNOWN",
        `${event.type} is not an account event. The account events are ` +
          `${ACCOUNT_EVENT_TYPES.join(", ")}.`,
        [...at, "type"],
      );
      return;
    }
    const versions: readonly number[] = ACCOUNT_EVENT_VERSIONS[event.type];
    if (!versions.includes(event.version)) {
      addCodedIssue(
        context,
        "MANIFEST_ACCOUNT_EVENT_VERSION_UNKNOWN",
        `${event.type} has no version ${event.version}. Declare one of: ${versions.join(", ")}.`,
        [...at, "version"],
      );
    }
  });
  if (manifest.account.events.length > 0 && manifest.database?.abi !== 1) {
    addCodedIssue(
      context,
      "MANIFEST_ACCOUNT_EVENTS_REQUIRE_DATABASE_ABI",
      "Account event handlers run inside a Database ABI v1 transaction. Declare database: { abi: 1 } " +
        "to consume account events.",
      ["account", "events"],
    );
  }

  const seenSteps = new Set<string>();
  manifest.account.postRegistrationSteps.forEach((step, index) => {
    const at = ["account", "postRegistrationSteps", index, "id"];
    if (!step.id.startsWith(ownNamespace)) {
      addCodedIssue(
        context,
        "MANIFEST_POST_REGISTRATION_STEP_FOREIGN_NAMESPACE",
        `Post-registration steps declared by this module must begin with ${ownNamespace}`,
        at,
      );
    }
    if (seenSteps.has(step.id)) {
      addCodedIssue(
        context,
        "MANIFEST_POST_REGISTRATION_STEP_DUPLICATED",
        `${step.id} is declared more than once.`,
        at,
      );
    }
    seenSteps.add(step.id);
  });

  const seenActions = new Set<string>();
  manifest.audit.actions.forEach((action, index) => {
    const at = ["audit", "actions", index] as const;
    if (!action.id.startsWith(ownNamespace)) {
      addCodedIssue(
        context,
        "MANIFEST_AUDIT_ACTION_FOREIGN_NAMESPACE",
        `Audit actions declared by this module must begin with ${ownNamespace}. A module records ` +
          "only its own actions, never Core's or another module's.",
        [...at, "id"],
      );
    }
    if (seenActions.has(action.id)) {
      addCodedIssue(
        context,
        "MANIFEST_AUDIT_ACTION_DUPLICATED",
        `${action.id} is declared more than once.`,
        [...at, "id"],
      );
    }
    seenActions.add(action.id);

    const fields = Object.entries(action.metadata);
    if (fields.length > AUDIT_ACTION_METADATA_MAX_KEYS) {
      addCodedIssue(
        context,
        "MANIFEST_AUDIT_METADATA_TOO_MANY_KEYS",
        `An audit action may declare at most ${AUDIT_ACTION_METADATA_MAX_KEYS} metadata keys.`,
        [...at, "metadata"],
      );
    }
    for (const [key, field] of fields) {
      const fieldAt = [...at, "metadata", key];
      if (field.type === "enum") {
        if (field.values === undefined || field.values.length === 0) {
          addCodedIssue(
            context,
            "MANIFEST_AUDIT_METADATA_ENUM_VALUES_MISSING",
            `The enum field ${key} must list its permitted values.`,
            [...fieldAt, "values"],
          );
        } else if (new Set(field.values).size !== field.values.length) {
          addCodedIssue(
            context,
            "MANIFEST_AUDIT_METADATA_ENUM_VALUE_DUPLICATED",
            `The enum field ${key} lists a value more than once.`,
            [...fieldAt, "values"],
          );
        }
      } else if (field.values !== undefined) {
        addCodedIssue(
          context,
          "MANIFEST_AUDIT_METADATA_VALUES_NOT_ENUM",
          `Only an enum field lists values. Remove values from ${key}, or make it an enum.`,
          [...fieldAt, "values"],
        );
      }
    }
  });
}

/** What versions 10 to 12 share beyond version 9: classified buckets, scope types, role templates,
 * and the account and audit declarations. Version 11 replaces `permissions` alone,
 * and version 12 `storage` too. */
const classifiedManifestFields = {
  ...manifestFields,
  permissions: z.array(classifiedPermissionDeclarationSchema).default(() => []),
  storage: moduleClassifiedStorageSchema,
  navigation: moduleNavigationDeclarationSchema.optional(),
  scopeTypes: z.array(moduleScopeTypeDeclarationSchema).default(() => []),
  roleTemplates: z.array(moduleRoleTemplateDeclarationSchema).default(() => []),
  account: moduleAccountDeclarationSchema,
  audit: moduleAuditDeclarationSchema,
};

const classifiedManifestFieldsObject = z.object(classifiedManifestFields);

/** Every rule of version 10, which later versions keep unchanged. */
function refineManifestV10(
  manifest: z.output<typeof classifiedManifestFieldsObject> & {
    readonly manifestVersion: 10 | 11 | 12;
  },
  context: z.RefinementCtx,
): void {
  refineManifest(manifest, context);
  if (manifest.navigation !== undefined && manifest.entrypoints.ui === undefined) {
    context.addIssue({
      code: "custom",
      message: "Navigation can only be declared by a module with a primary UI (entrypoints.ui).",
      path: ["navigation"],
    });
  }
  refineClassifiedManifest(manifest, context);
  refineAccountAndAuditDeclarations(manifest, context);
  // A version 10 or later module must not claim a platform that cannot read its manifest. Versions 8
  // and 9 are not refused for this (modules made from earlier templates declared `^0.2.0`, and
  // refusing them would stop installations that run them today); diagnostics report them instead.
  const precedes = manifestPlatformRangePrecedesManifestVersion(manifest);
  if (precedes !== undefined) {
    addCodedIssue(
      context,
      "MANIFEST_COMPATIBILITY_PLATFORM_PRECEDES_MANIFEST_VERSION",
      precedes.lowestAdmitted === undefined
        ? `compatibility.platform admits no platform version. Declare a range starting at ${precedes.firstPlatform} or later, such as ">=${precedes.firstPlatform} <0.3.0".`
        : `compatibility.platform admits ${precedes.lowestAdmitted}, but manifest version ${manifest.manifestVersion} is read only from ${precedes.firstPlatform}. Declare a range starting at ${precedes.firstPlatform} or later, such as ">=${precedes.firstPlatform} <0.3.0".`,
      ["compatibility", "platform"],
    );
  }
}

/**
 * **Manifest version 10**, as a contract only. It carries version 9's fields, with permissions and
 * buckets classified, plus:
 *
 * - the authorization metadata of ADR 0076 and ADR 0078: every permission declares `protection`,
 *   and may declare `scopes`, `implies`, and `relationshipGrantable`; every storage bucket declares
 *   `protection`; `scopeTypes` and `roleTemplates` declare the module's own scope types and role
 *   templates;
 * - `account` (ADR 0075 §7, ADR 0079 §5): the account contracts the module requests;
 * - `audit` (ADR 0080 §11): the security-audit actions the module may submit.
 *
 * Every addition is optional except the protection levels, and defaults to nothing.
 *
 * **Declaring grants nothing by itself.** Each part takes effect only with the Stage 2 task that
 * builds it: `scopes` and `implies` through the permission records and the evaluator (ADR 0087,
 * ADR 0090), and `scopes` on module routes and in-handler checks (ADR 0094); the account requests
 * through display names and account events (ADR 0075, ADR 0085, ADR 0088). `relationshipGrantable`,
 * role templates, and the audit requests are recorded and not yet acted on. Until the owner role is
 * retired and encryption is activated, Core refuses to load a module that declares a protected level
 * (`sensitive` or `safeguarding`) anywhere (ADR 0078, implementation sequence step 1).
 */
export const moduleManifestV10Schema = z
  .object({
    manifestVersion: z.literal(10),
    ...classifiedManifestFields,
  })
  .strict()
  .superRefine(refineManifestV10);

export const EXTERNAL_CONNECTION_NAME_MAX_LENGTH = 40;
export const EXTERNAL_CONNECTION_PURPOSE_MAX_LENGTH = 80;

/**
 * An outside service a module talks to (ROADMAP §3.5, ADR 0143): what it is, and what it is for, as
 * the owner reads it before installing the module. It is the module's own statement: it neither
 * allows nor stops anything.
 */
export const moduleExternalConnectionDeclarationSchema = z
  .object({
    id: z
      .string()
      .max(64)
      .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u),
    name: visibleTextSchema(EXTERNAL_CONNECTION_NAME_MAX_LENGTH),
    purpose: visibleTextSchema(EXTERNAL_CONNECTION_PURPOSE_MAX_LENGTH),
  })
  .strict();

/**
 * The row rule of ADR 0128 §2. A module's permissions with one label are one row of the role matrix:
 * at most one read box and one write box, and a write that stands beside a read implies it directly,
 * so that "Write includes Read" is what the evaluator decides and not only what the page shows.
 */
function refinePermissionRows(
  permissions: readonly PlacedPermissionDeclaration[],
  context: z.RefinementCtx,
): void {
  const rows = new Map<string, Partial<Record<"read" | "write", PlacedPermissionDeclaration>>>();
  permissions.forEach((permission, index) => {
    const row = rows.get(permission.label) ?? {};
    rows.set(permission.label, row);
    const taken = row[permission.access];
    if (taken !== undefined) {
      addCodedIssue(
        context,
        "MANIFEST_PERMISSION_ROW_DUPLICATED",
        `${taken.id} is already the ${permission.access} permission of "${permission.label}". Give one ` +
          "of them another label.",
        ["permissions", index, "access"],
      );
      return;
    }
    row[permission.access] = permission;
  });
  permissions.forEach((permission, index) => {
    const { read, write } = rows.get(permission.label) ?? {};
    if (permission !== write || read === undefined || write.implies.includes(read.id)) return;
    addCodedIssue(
      context,
      "MANIFEST_PERMISSION_ROW_WRITE_MUST_IMPLY_READ",
      `Write includes Read in "${permission.label}", so this permission must imply ${read.id}.`,
      ["permissions", index, "implies"],
    );
  });
}

/**
 * The rules of `dataReadableBy` (ADR 0143): exact versions, each named once and lower than the
 * module's own. A module's `main` states `0.0.0-development`, which is lower than every release, so
 * the order is not checked there: the release commit states the real version and is checked again.
 */
function refineDataReadableBy(
  manifest: { readonly version: string; readonly dataReadableBy: readonly string[] },
  context: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  manifest.dataReadableBy.forEach((version, index) => {
    if (seen.has(version)) {
      addCodedIssue(
        context,
        "MANIFEST_DATA_READABLE_BY_DUPLICATED",
        `${version} is listed more than once.`,
        ["dataReadableBy", index],
      );
    }
    seen.add(version);
    // An entry that is no exact version is refused as that, not also as a later one.
    if (
      manifest.version !== MODULE_DEVELOPMENT_VERSION &&
      semanticVersionSchema.safeParse(version).success &&
      !isVersionBelow(version, manifest.version)
    ) {
      addCodedIssue(
        context,
        "MANIFEST_DATA_READABLE_BY_NOT_EARLIER",
        `${version} is not earlier than this version, ${manifest.version}. Only a version that came ` +
          "before this one can be gone back to.",
        ["dataReadableBy", index],
      );
    }
  });
}

/**
 * **Manifest version 11**: version 10, with three additions, each required so that a module's author
 * has decided it. Nothing else about version 10 changes.
 *
 * - `permissions[].label` and `permissions[].access` (ADR 0128 §2): the row and the box each
 *   permission fills in the matrix a role is edited as.
 * - `externalConnections` (ADR 0143): the outside services the module talks to, for the owner to read
 *   before installing it. Empty when it talks to none.
 * - `dataReadableBy` (ADR 0143): the exact earlier versions of this module that can read, and go on
 *   working with, everything this version may have stored. Empty when none is proven to.
 *
 * As in version 10, declaring grants nothing.
 */
export const moduleManifestV11Schema = z
  .object({
    manifestVersion: z.literal(11),
    ...classifiedManifestFields,
    permissions: z.array(placedPermissionDeclarationSchema).default(() => []),
    externalConnections: z.array(moduleExternalConnectionDeclarationSchema),
    dataReadableBy: z.array(semanticVersionSchema),
  })
  .strict()
  .superRefine((manifest, context) => {
    refineManifestV10(manifest, context);
    refineManifestV11(manifest, context);
  });

/** Every rule that version 11 adds, which version 12 keeps unchanged. */
function refineManifestV11(
  manifest: {
    readonly version: string;
    readonly permissions: readonly PlacedPermissionDeclaration[];
    readonly externalConnections: readonly { readonly id: string }[];
    readonly dataReadableBy: readonly string[];
  },
  context: z.RefinementCtx,
): void {
  refinePermissionRows(manifest.permissions, context);
  const connections = new Set<string>();
  manifest.externalConnections.forEach((connection, index) => {
    if (connections.has(connection.id)) {
      addCodedIssue(
        context,
        "MANIFEST_EXTERNAL_CONNECTION_DUPLICATED",
        `${connection.id} is declared more than once.`,
        ["externalConnections", index, "id"],
      );
    }
    connections.add(connection.id);
  });
  refineDataReadableBy(manifest, context);
}

/** An outside service with what it gets to know about people (ADR 0156 §6). */
export const moduleExternalRecipientDeclarationSchema = moduleExternalConnectionDeclarationSchema
  .extend(externalRecipientFields)
  .strict();

/**
 * **Manifest version 12**: version 11, and what the module knows about people (ADR 0156). Nothing else about
 * version 11 changes.
 *
 * - `content`, required: where people can appear in what users write or upload. Empty when they can't. A module
 *   that keeps nothing else about people declares nothing more.
 * - `data`: the kinds of information it keeps, the tasks they are opened for, the map of where they stand and
 *   whom they are about, and the fields Ekklesia encrypts (ADR 0081).
 * - `externalConnections[]`: which kinds a service receives, what else it learns, where it is, and how long it
 *   keeps what it got.
 *
 * Declaring opens nothing. A module of an earlier version says nothing of all this, which isn't the same as
 * saying that it knows nothing.
 */
export const moduleManifestV12Schema = z
  .object({
    manifestVersion: z.literal(12),
    ...classifiedManifestFields,
    permissions: z.array(placedPermissionDeclarationSchema).default(() => []),
    storage: moduleKindStorageSchema,
    externalConnections: z.array(moduleExternalRecipientDeclarationSchema),
    dataReadableBy: z.array(semanticVersionSchema),
    data: moduleDataDeclarationSchema,
    content: z.array(moduleContentDeclarationSchema),
  })
  .strict()
  .superRefine((manifest, context) => {
    refineManifestV10(manifest, context);
    refineManifestV11(manifest, context);
    refineModuleData(manifest, (code, message, path) => {
      addCodedIssue(context, code, message, path);
    });
  });

/** Every manifest version Core loads, discriminated by `manifestVersion`. */
export const moduleManifestSchema = z.discriminatedUnion("manifestVersion", [
  moduleManifestV8Schema,
  moduleManifestV9Schema,
  moduleManifestV10Schema,
  moduleManifestV11Schema,
  moduleManifestV12Schema,
]);

export function parseModuleManifestV10(input: unknown): ModuleManifestV10 {
  return moduleManifestV10Schema.parse(input);
}

export function safeParseModuleManifestV10(input: unknown) {
  return moduleManifestV10Schema.safeParse(input);
}

export function parseModuleManifestV11(input: unknown): ModuleManifestV11 {
  return moduleManifestV11Schema.parse(input);
}

export function safeParseModuleManifestV11(input: unknown) {
  return moduleManifestV11Schema.safeParse(input);
}

export function parseModuleManifestV12(input: unknown): ModuleManifestV12 {
  return moduleManifestV12Schema.parse(input);
}

export function safeParseModuleManifestV12(input: unknown) {
  return moduleManifestV12Schema.safeParse(input);
}

/**
 * Whether a manifest classifies its permissions and buckets and may declare scope types, account
 * contracts, and audit actions: version 10 and every later one. Ask this rather than comparing the
 * version, so a later version never silently loses what version 10 brought.
 */
export function isClassifiedManifest<Manifest extends { readonly manifestVersion: number }>(
  manifest: Manifest,
): manifest is Extract<Manifest, { readonly manifestVersion: 10 | 11 | 12 }> {
  return manifest.manifestVersion >= 10;
}

/**
 * The navigation a manifest declares, normalized: version 8 declares none, so it gets no icon and
 * no pages, exactly like a version 9 manifest that omits the field. Read through this rather than
 * from the manifest, so no consumer branches on the version.
 */
export function moduleManifestNavigation(manifest: {
  readonly manifestVersion: number;
  readonly navigation?: ModuleNavigationDeclaration | undefined;
}): ModuleNavigationDeclaration {
  return manifest.manifestVersion >= 9 && manifest.navigation !== undefined
    ? manifest.navigation
    : EMPTY_MODULE_NAVIGATION;
}

export function parseModuleManifest(input: unknown): ModuleManifest {
  return moduleManifestSchema.parse(input);
}

export function safeParseModuleManifest(input: unknown) {
  return moduleManifestSchema.safeParse(input);
}

export type ModuleManifestInput = z.input<typeof moduleManifestSchema>;
export type ModuleManifest = z.output<typeof moduleManifestSchema>;
export type ModuleManifestV8 = z.output<typeof moduleManifestV8Schema>;
export type ModuleManifestV9 = z.output<typeof moduleManifestV9Schema>;
export type ModuleManifestV10Input = z.input<typeof moduleManifestV10Schema>;
export type ModuleManifestV10 = z.output<typeof moduleManifestV10Schema>;
export type ModuleManifestV11Input = z.input<typeof moduleManifestV11Schema>;
export type ModuleManifestV11 = z.output<typeof moduleManifestV11Schema>;
export type ModuleManifestV12Input = z.input<typeof moduleManifestV12Schema>;
export type ModuleManifestV12 = z.output<typeof moduleManifestV12Schema>;
export type ModuleExternalConnectionDeclaration = z.output<
  typeof moduleExternalConnectionDeclarationSchema
>;
export type ModuleExternalRecipientDeclaration = z.output<
  typeof moduleExternalRecipientDeclarationSchema
>;
export type ModuleScopeTypeDeclaration = z.output<typeof moduleScopeTypeDeclarationSchema>;
export type ModuleRoleTemplateDeclaration = z.output<typeof moduleRoleTemplateDeclarationSchema>;
export type ModuleClassifiedBucketDeclaration = z.output<
  typeof moduleClassifiedBucketDeclarationSchema
>;
export type ModuleBucketDeclaration = z.output<typeof moduleBucketDeclarationSchema>;
/** A module manifest's `contributions` array entry — the same `ModuleContributionDeclaration` shape
 * Core's publication registry consumes (`packages/contracts/src/module-contribution.ts`). */
export type ModuleManifestContributionDeclaration = ModuleContributionDeclaration;
export type ModuleDisplayEntrypoint = z.output<typeof moduleDisplayEntrypointSchema>;
/** A module manifest's `configuration` array entry — the same `ModuleConfigurationDeclaration` shape
 * Core's configuration resolver consumes (`packages/contracts/src/module-configuration.ts`), aliased
 * here for discoverability alongside the manifest's other per-field declaration types. */
export type ModuleManifestConfigurationDeclaration = ModuleConfigurationDeclaration;
export type ModuleCapabilityDeclaration = z.output<typeof moduleCapabilityDeclarationSchema>;
/** A module manifest's `permissions` array entry — the same `PermissionDeclaration` shape Core's
 * authorization registry consumes (`packages/contracts/src/authorization.ts`), aliased here for
 * discoverability alongside the manifest's other per-field declaration types. */
export type ModulePermissionDeclaration = PermissionDeclaration;
