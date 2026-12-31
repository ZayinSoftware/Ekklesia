import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_EVENT_TYPES,
  ACCOUNT_LOOKUP_MAX_IDENTIFIERS,
  ACCOUNT_STATUSES,
  AUDIT_ACTION_METADATA_MAX_KEYS,
  accountEventPayloadSchemas,
  checkModuleRouteScopeDeclaration,
  isProtectedLevel,
  MODULE_DATA_ISSUE_CODES,
  MODULE_MANIFEST_FIRST_PLATFORM_VERSIONS,
  MODULE_MANIFEST_ISSUE_CODES,
  type ModuleManifestIssueCode,
  moduleManifestIssueCode,
  moduleManifestNavigation,
  PROTECTION_LEVELS,
  parseModuleManifest,
  parseModuleManifestV10,
  parseModuleRoutePath,
  permissionBaselineSchema,
  permissionDeclarationSchema,
  protectionLevelRank,
  SUPPORTED_MODULE_MANIFEST_VERSIONS,
  safeParseModuleManifest,
  safeParseModuleManifestV10,
  safeParseModuleManifestV11,
  safeParseModuleManifestV12,
} from "../src/index.js";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

type Json = Record<string, unknown>;

/** A version 10 manifest that uses every new field once, validly. */
function fullManifest(): Json {
  return {
    manifestVersion: 10,
    id: "people",
    name: "People",
    version: "1.0.0",
    compatibility: { platform: ">=0.2.10 <0.3.0", moduleSdk: ">=0.2.10 <0.3.0" },
    dependencies: { modules: { optional: { groups: "^1.0.0" } } },
    scopeTypes: [{ id: "people.ministry", description: "A ministry team." }],
    permissions: [
      {
        id: "people.directory.view",
        baseline: "authenticated",
        description: "See the member directory.",
        protection: "internal",
      },
      {
        id: "people.records.view",
        baseline: "restricted",
        description: "See people records.",
        protection: "internal",
        scopes: ["people.ministry", "groups.group"],
      },
      {
        id: "people.records.edit",
        baseline: "restricted",
        description: "Edit people records.",
        protection: "internal",
        scopes: ["people.ministry"],
        implies: ["people.records.view"],
        relationshipGrantable: true,
      },
      {
        id: "people.notes.view",
        baseline: "restricted",
        description: "Read pastoral notes.",
        protection: "sensitive",
        implies: ["people.directory.view"],
      },
      {
        id: "people.display.view",
        baseline: "restricted",
        description: "Show the welcome screen.",
        protection: "internal",
      },
    ],
    roleTemplates: [
      {
        id: "people.ministry-leader",
        name: "Ministry leader",
        description: "Edits the records of one ministry.",
        scopeType: "people.ministry",
        permissions: ["people.records.edit"],
      },
    ],
    storage: {
      buckets: [
        { id: "photos", description: "Directory photos.", protection: "internal" },
        { id: "notes", protection: "sensitive" },
      ],
    },
    entrypoints: {
      server: "./dist/server/index.js",
      ui: "./dist/ui/index.js",
      display: { artifact: "./dist/display/index.js", permission: "people.display.view" },
    },
    navigation: { icon: "users" },
    database: { abi: 1 },
    account: {
      displayNames: true,
      events: [
        { type: "core.account.created", version: 1 },
        { type: "core.account.deleted", version: 1 },
      ],
      postRegistrationSteps: [
        {
          id: "people.claim-person",
          description: "Find or create your Person record.",
          registrationIdentity: true,
        },
        { id: "people.household", description: "Confirm your household." },
      ],
    },
    audit: {
      actions: [
        {
          id: "people.notes.export",
          description: "Pastoral notes were exported.",
          protection: "sensitive",
          justification: true,
          metadata: {
            format: { type: "enum", values: ["csv", "pdf"] },
            count: { type: "count" },
            includesArchived: { type: "boolean" },
            exportId: { type: "identifier" },
          },
        },
      ],
    },
  };
}

function accountOf(manifest: Json): Json {
  return manifest.account as Json;
}

function auditActions(manifest: Json): Json[] {
  return (manifest.audit as Json).actions as Json[];
}

function permissions(manifest: Json): Json[] {
  return manifest.permissions as Json[];
}

function codesOf(input: unknown): ModuleManifestIssueCode[] {
  const result = safeParseModuleManifestV10(input);
  if (result.success) {
    return [];
  }
  return result.error.issues
    .map((issue) => moduleManifestIssueCode(issue))
    .filter((code): code is ModuleManifestIssueCode => code !== undefined);
}

/** Applies a change to a fresh full manifest and returns it. */
function withChange(change: (manifest: Json) => void): Json {
  const manifest = structuredClone(fullManifest());
  change(manifest);
  return manifest;
}

function permissionNamed(manifest: Json, id: string): Json {
  const found = permissions(manifest).find((permission) => permission.id === id);
  if (!found) throw new Error(`No permission ${id} in the fixture.`);
  return found;
}

/** What version 11 adds to version 10's rules. */
const VERSION_11_CODES: readonly ModuleManifestIssueCode[] = [
  "MANIFEST_PERMISSION_ROW_DUPLICATED",
  "MANIFEST_PERMISSION_ROW_WRITE_MUST_IMPLY_READ",
  "MANIFEST_EXTERNAL_CONNECTION_DUPLICATED",
  "MANIFEST_DATA_READABLE_BY_DUPLICATED",
  "MANIFEST_DATA_READABLE_BY_NOT_EARLIER",
];

/** The same module as a later version's manifest: each permission in a row of its own. */
function asLater(manifestVersion: 11 | 12, manifest: Json): Json {
  const { platform } = manifest.compatibility as { platform: string };
  const first = MODULE_MANIFEST_FIRST_PLATFORM_VERSIONS[manifestVersion];
  return {
    ...manifest,
    manifestVersion,
    compatibility: {
      moduleSdk: `>=${first} <0.3.0`,
      platform: platform.replace(">=0.2.10", `>=${first}`),
    },
    permissions: permissions(manifest).map((permission, index) => ({
      ...permission,
      label: `Row ${index}`,
      access: "read",
    })),
    externalConnections: [],
    dataReadableBy: [],
    ...(manifestVersion === 12 ? { content: [] } : {}),
  };
}

describe("manifest version 10: valid declarations", () => {
  it("validates a manifest that uses every new field", () => {
    const manifest = parseModuleManifestV10(fullManifest());
    expect(manifest.manifestVersion).toBe(10);
    expect(manifest.scopeTypes.map((scopeType) => scopeType.id)).toEqual(["people.ministry"]);
    expect(manifest.roleTemplates.map((template) => template.id)).toEqual([
      "people.ministry-leader",
    ]);
    expect(manifest.storage.buckets.map((bucket) => bucket.protection)).toEqual([
      "internal",
      "sensitive",
    ]);
    const edit = manifest.permissions.find((permission) => permission.id === "people.records.edit");
    expect(edit).toMatchObject({
      implies: ["people.records.view"],
      protection: "internal",
      relationshipGrantable: true,
      scopes: ["people.ministry"],
    });
  });

  it("defaults the optional metadata to today's meaning: unscoped, no implications, not relationship-grantable", () => {
    const manifest = parseModuleManifestV10(
      withChange((input) => {
        delete input.scopeTypes;
        delete input.roleTemplates;
        input.permissions = [
          {
            id: "people.directory.view",
            baseline: "restricted",
            description: "See the member directory.",
            protection: "internal",
          },
        ];
        input.entrypoints = { server: "./dist/server/index.js", ui: "./dist/ui/index.js" };
      }),
    );
    expect(manifest.permissions[0]).toEqual({
      baseline: "restricted",
      description: "See the member directory.",
      id: "people.directory.view",
      implies: [],
      protection: "internal",
      relationshipGrantable: false,
      scopes: [],
    });
    expect(manifest.scopeTypes).toEqual([]);
    expect(manifest.roleTemplates).toEqual([]);
  });

  it("accepts a chain of implications that never rises in protection", () => {
    const manifest = withChange((input) => {
      input.permissions = [
        ["people.a", "safeguarding", ["people.b"]],
        ["people.b", "sensitive", ["people.c"]],
        ["people.c", "internal", ["people.d"]],
        ["people.d", "internal", []],
      ].map(([id, protection, implies]) => ({
        id,
        baseline: "restricted",
        description: "A permission.",
        protection,
        implies,
      }));
      input.roleTemplates = [];
      input.entrypoints = { server: "./dist/server/index.js", ui: "./dist/ui/index.js" };
    });
    expect(codesOf(manifest)).toEqual([]);
    expect(safeParseModuleManifestV10(manifest).success).toBe(true);
  });

  it("reads its navigation exactly as version 9 does", () => {
    expect(moduleManifestNavigation(parseModuleManifestV10(fullManifest())).icon).toBe("users");
  });
});

describe("manifest version 10: protection levels and baselines", () => {
  for (const protection of PROTECTION_LEVELS) {
    for (const baseline of permissionBaselineSchema.options) {
      const allowed = !isProtectedLevel(protection) || baseline === "restricted";
      it(`${allowed ? "accepts" : "refuses"} a ${protection} permission with the ${baseline} baseline`, () => {
        const manifest = withChange((input) => {
          input.permissions = [
            {
              id: "people.records.view",
              baseline,
              description: "See people records.",
              protection,
            },
          ];
          input.roleTemplates = [];
          input.entrypoints = { server: "./dist/server/index.js", ui: "./dist/ui/index.js" };
        });
        expect(safeParseModuleManifestV10(manifest).success).toBe(allowed);
        expect(codesOf(manifest)).toEqual(
          allowed ? [] : ["MANIFEST_PERMISSION_PROTECTED_BASELINE_NOT_RESTRICTED"],
        );
      });
    }
  }

  it("orders the levels from public to safeguarding", () => {
    expect(PROTECTION_LEVELS.map(protectionLevelRank)).toEqual([0, 1, 2, 3]);
  });

  it("requires a protection level on every permission and every bucket", () => {
    const withoutPermissionLevel = withChange((input) => {
      delete permissionNamed(input, "people.directory.view").protection;
    });
    const result = safeParseModuleManifestV10(withoutPermissionLevel);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toContain(
      "permissions.0.protection",
    );

    const withoutBucketLevel = withChange((input) => {
      delete ((input.storage as Json).buckets as Json[])[0]?.protection;
    });
    const bucketResult = safeParseModuleManifestV10(withoutBucketLevel);
    expect(bucketResult.success).toBe(false);
    expect(bucketResult.error?.issues.map((issue) => issue.path.join("."))).toContain(
      "storage.buckets.0.protection",
    );
  });

  it("refuses a level that does not exist", () => {
    expect(
      safeParseModuleManifestV10(
        withChange((input) => {
          permissionNamed(input, "people.directory.view").protection = "secret";
        }),
      ).success,
    ).toBe(false);
  });
});

/** Every rule of ADRs 0076 and 0078 that version 10 enforces, with the change that breaks it. */
const invalidCases: readonly {
  readonly code: ModuleManifestIssueCode;
  readonly description: string;
  readonly change: (manifest: Json) => void;
}[] = [
  {
    code: "MANIFEST_COMPATIBILITY_PLATFORM_PRECEDES_MANIFEST_VERSION",
    description: "a platform range admitting a platform that cannot read version 10",
    change: (manifest) => {
      (manifest.compatibility as Json).platform = "^0.2.9";
    },
  },
  {
    code: "MANIFEST_PERMISSION_SCOPE_TYPE_DUPLICATED",
    description: "a scope type listed twice on one permission",
    change: (manifest) => {
      permissionNamed(manifest, "people.records.edit").scopes = [
        "people.ministry",
        "people.ministry",
      ];
    },
  },
  {
    code: "MANIFEST_PERMISSION_SCOPE_TYPE_UNDECLARED",
    description: "an own-namespace scope type that is not declared",
    change: (manifest) => {
      permissionNamed(manifest, "people.records.view").scopes = ["people.campus"];
      permissionNamed(manifest, "people.records.edit").scopes = [];
    },
  },
  {
    code: "MANIFEST_PERMISSION_SCOPE_TYPE_DEPENDENCY_MISSING",
    description: "another module's scope type without a dependency on that module",
    change: (manifest) => {
      permissionNamed(manifest, "people.records.view").scopes = ["calendar.event"];
    },
  },
  {
    code: "MANIFEST_PERMISSION_IMPLIES_DUPLICATED",
    description: "an implication listed twice",
    change: (manifest) => {
      permissionNamed(manifest, "people.records.edit").implies = [
        "people.records.view",
        "people.records.view",
      ];
    },
  },
  {
    code: "MANIFEST_PERMISSION_IMPLIES_FOREIGN_NAMESPACE",
    description: "an implication of another module's permission",
    change: (manifest) => {
      permissionNamed(manifest, "people.directory.view").implies = ["groups.members.view"];
    },
  },
  {
    code: "MANIFEST_PERMISSION_IMPLIES_FOREIGN_NAMESPACE",
    description: "an implication of a Core permission",
    change: (manifest) => {
      permissionNamed(manifest, "people.directory.view").implies = [
        "core.authorization.grants.manage",
      ];
    },
  },
  {
    code: "MANIFEST_PERMISSION_IMPLIES_UNDECLARED",
    description: "an implication of an own-namespace permission that is not declared",
    change: (manifest) => {
      permissionNamed(manifest, "people.directory.view").implies = ["people.everything"];
    },
  },
  {
    code: "MANIFEST_PERMISSION_IMPLIES_CYCLE",
    description: "a permission that implies itself",
    change: (manifest) => {
      permissionNamed(manifest, "people.directory.view").implies = ["people.directory.view"];
    },
  },
  {
    code: "MANIFEST_PERMISSION_IMPLIES_CYCLE",
    description: "a cycle through two permissions",
    change: (manifest) => {
      permissionNamed(manifest, "people.records.view").implies = ["people.records.edit"];
    },
  },
  {
    code: "MANIFEST_PERMISSION_IMPLIES_HIGHER_PROTECTION",
    description: "an internal permission implying a sensitive one",
    change: (manifest) => {
      permissionNamed(manifest, "people.directory.view").implies = ["people.notes.view"];
      permissionNamed(manifest, "people.notes.view").implies = [];
    },
  },
  {
    code: "MANIFEST_PERMISSION_IMPLIES_HIGHER_PROTECTION",
    description: "an upward implication part-way along a chain",
    change: (manifest) => {
      permissions(manifest).push(
        {
          id: "people.a",
          baseline: "restricted",
          description: "A.",
          protection: "public",
          implies: ["people.b"],
        },
        {
          id: "people.b",
          baseline: "restricted",
          description: "B.",
          protection: "public",
          implies: ["people.c"],
        },
        { id: "people.c", baseline: "restricted", description: "C.", protection: "safeguarding" },
      );
    },
  },
  {
    code: "MANIFEST_PERMISSION_IMPLIES_SCOPE_TYPE_NOT_ACCEPTED",
    description: "a scoped permission implying one that does not accept its scope type",
    change: (manifest) => {
      permissionNamed(manifest, "people.records.view").scopes = ["groups.group"];
    },
  },
  {
    code: "MANIFEST_SCOPE_TYPE_FOREIGN_NAMESPACE",
    description: "a scope type declared in another module's namespace",
    change: (manifest) => {
      (manifest.scopeTypes as Json[]).push({ id: "groups.team", description: "Not ours." });
    },
  },
  {
    code: "MANIFEST_SCOPE_TYPE_DUPLICATED",
    description: "a scope type declared twice",
    change: (manifest) => {
      (manifest.scopeTypes as Json[]).push({ id: "people.ministry", description: "Again." });
    },
  },
  {
    code: "MANIFEST_ROLE_TEMPLATE_FOREIGN_NAMESPACE",
    description: "a role template outside the module's namespace",
    change: (manifest) => {
      ((manifest.roleTemplates as Json[])[0] as Json).id = "core.administrator";
    },
  },
  {
    code: "MANIFEST_ROLE_TEMPLATE_DUPLICATED",
    description: "a role template declared twice",
    change: (manifest) => {
      (manifest.roleTemplates as Json[]).push(
        structuredClone((manifest.roleTemplates as Json[])[0] as Json),
      );
    },
  },
  {
    code: "MANIFEST_ROLE_TEMPLATE_PERMISSION_DUPLICATED",
    description: "a permission listed twice in a template",
    change: (manifest) => {
      ((manifest.roleTemplates as Json[])[0] as Json).permissions = [
        "people.records.edit",
        "people.records.edit",
      ];
    },
  },
  {
    code: "MANIFEST_ROLE_TEMPLATE_PERMISSION_FOREIGN_NAMESPACE",
    description: "a template containing a Core permission",
    change: (manifest) => {
      ((manifest.roleTemplates as Json[])[0] as Json).permissions = [
        "core.authorization.grants.manage",
      ];
    },
  },
  {
    code: "MANIFEST_ROLE_TEMPLATE_PERMISSION_UNDECLARED",
    description: "a template containing an undeclared own-namespace permission",
    change: (manifest) => {
      ((manifest.roleTemplates as Json[])[0] as Json).permissions = ["people.everything"];
    },
  },
  {
    code: "MANIFEST_ROLE_TEMPLATE_SCOPE_TYPE_UNDECLARED",
    description: "a template bound to an undeclared own scope type",
    change: (manifest) => {
      ((manifest.roleTemplates as Json[])[0] as Json).scopeType = "people.campus";
    },
  },
  {
    code: "MANIFEST_ROLE_TEMPLATE_SCOPE_TYPE_DEPENDENCY_MISSING",
    description: "a template bound to a scope type of a module that is not a dependency",
    change: (manifest) => {
      ((manifest.roleTemplates as Json[])[0] as Json).scopeType = "calendar.event";
    },
  },
  {
    code: "MANIFEST_ROLE_TEMPLATE_SCOPE_TYPE_NOT_ACCEPTED",
    description: "a scoped template containing a permission that does not accept its scope type",
    change: (manifest) => {
      ((manifest.roleTemplates as Json[])[0] as Json).permissions = ["people.directory.view"];
    },
  },
  {
    code: "MANIFEST_ROLE_TEMPLATE_PROTECTED_PERMISSION",
    description: "a template containing a protected permission",
    change: (manifest) => {
      const template = (manifest.roleTemplates as Json[])[0] as Json;
      delete template.scopeType;
      template.permissions = ["people.notes.view"];
    },
  },
  {
    code: "MANIFEST_DISPLAY_PERMISSION_PROTECTED",
    description: "a display entrypoint gated by a protected permission",
    change: (manifest) => {
      permissionNamed(manifest, "people.display.view").protection = "sensitive";
    },
  },
  {
    code: "MANIFEST_ACCOUNT_EVENT_UNKNOWN",
    description: "an event type the account contract does not define",
    change: (manifest) => {
      accountOf(manifest).events = [{ type: "core.account.signin", version: 1 }];
    },
  },
  {
    code: "MANIFEST_ACCOUNT_EVENT_UNKNOWN",
    description: "a subscription to another module's events",
    change: (manifest) => {
      accountOf(manifest).events = [{ type: "groups.member.added", version: 1 }];
    },
  },
  {
    code: "MANIFEST_ACCOUNT_EVENT_VERSION_UNKNOWN",
    description: "an account event version that does not exist",
    change: (manifest) => {
      accountOf(manifest).events = [{ type: "core.account.deleted", version: 2 }];
    },
  },
  {
    code: "MANIFEST_ACCOUNT_EVENT_DUPLICATED",
    description: "the same event type declared twice",
    change: (manifest) => {
      accountOf(manifest).events = [
        { type: "core.account.deleted", version: 1 },
        { type: "core.account.deleted", version: 1 },
      ];
    },
  },
  {
    code: "MANIFEST_ACCOUNT_EVENTS_REQUIRE_DATABASE_ABI",
    description: "account events on a module without Database ABI v1",
    change: (manifest) => {
      delete manifest.database;
    },
  },
  {
    code: "MANIFEST_POST_REGISTRATION_STEP_FOREIGN_NAMESPACE",
    description: "a post-registration step in another module's namespace",
    change: (manifest) => {
      accountOf(manifest).postRegistrationSteps = [
        { id: "core.verify-email", description: "Not ours." },
      ];
    },
  },
  {
    code: "MANIFEST_POST_REGISTRATION_STEP_DUPLICATED",
    description: "a post-registration step declared twice",
    change: (manifest) => {
      accountOf(manifest).postRegistrationSteps = [
        { id: "people.claim-person", description: "One." },
        { id: "people.claim-person", description: "Two." },
      ];
    },
  },
  {
    code: "MANIFEST_AUDIT_ACTION_FOREIGN_NAMESPACE",
    description: "an audit action in Core's namespace",
    change: (manifest) => {
      (auditActions(manifest)[0] as Json).id = "core.grant.create";
    },
  },
  {
    code: "MANIFEST_AUDIT_ACTION_FOREIGN_NAMESPACE",
    description: "an audit action in another module's namespace",
    change: (manifest) => {
      (auditActions(manifest)[0] as Json).id = "groups.member.removed";
    },
  },
  {
    code: "MANIFEST_AUDIT_ACTION_DUPLICATED",
    description: "an audit action declared twice",
    change: (manifest) => {
      auditActions(manifest).push(structuredClone(auditActions(manifest)[0] as Json));
    },
  },
  {
    code: "MANIFEST_AUDIT_METADATA_TOO_MANY_KEYS",
    description: "an audit action with more metadata keys than allowed",
    change: (manifest) => {
      (auditActions(manifest)[0] as Json).metadata = Object.fromEntries(
        Array.from({ length: AUDIT_ACTION_METADATA_MAX_KEYS + 1 }, (_, index) => [
          `key${index}`,
          { type: "count" },
        ]),
      );
    },
  },
  {
    code: "MANIFEST_AUDIT_METADATA_ENUM_VALUES_MISSING",
    description: "an enum metadata field without values",
    change: (manifest) => {
      (auditActions(manifest)[0] as Json).metadata = { format: { type: "enum" } };
    },
  },
  {
    code: "MANIFEST_AUDIT_METADATA_ENUM_VALUES_MISSING",
    description: "an enum metadata field with an empty value list",
    change: (manifest) => {
      (auditActions(manifest)[0] as Json).metadata = { format: { type: "enum", values: [] } };
    },
  },
  {
    code: "MANIFEST_AUDIT_METADATA_VALUES_NOT_ENUM",
    description: "values on a metadata field that is not an enum",
    change: (manifest) => {
      (auditActions(manifest)[0] as Json).metadata = {
        count: { type: "count", values: ["1"] },
      };
    },
  },
  {
    code: "MANIFEST_AUDIT_METADATA_ENUM_VALUE_DUPLICATED",
    description: "an enum value listed twice",
    change: (manifest) => {
      (auditActions(manifest)[0] as Json).metadata = {
        format: { type: "enum", values: ["csv", "csv"] },
      };
    },
  },
];

describe("manifest version 10: invalid and contradictory declarations", () => {
  for (const invalid of invalidCases) {
    it(`refuses ${invalid.description} with ${invalid.code}`, () => {
      const manifest = withChange(invalid.change);
      expect(safeParseModuleManifestV10(manifest).success).toBe(false);
      expect(codesOf(manifest)).toContain(invalid.code);
    });
  }

  it("covers every issue code it defines", () => {
    const covered = new Set(invalidCases.map((invalid) => invalid.code));
    covered.add("MANIFEST_PERMISSION_PROTECTED_BASELINE_NOT_RESTRICTED");
    // The rules of versions 11 and 12 have their own tests (module-manifest-v11 and -v12.test.ts).
    expect([...MODULE_MANIFEST_ISSUE_CODES].filter((code) => !covered.has(code))).toEqual([
      ...VERSION_11_CODES,
      ...MODULE_DATA_ISSUE_CODES,
    ]);
  });

  it.each([
    [11, safeParseModuleManifestV11],
    [12, safeParseModuleManifestV12],
  ] as const)("is refused for the same reasons as a version %i manifest", (version, read) => {
    expect(read(asLater(version, fullManifest())).error?.issues).toBeUndefined();
    for (const invalid of invalidCases) {
      const result = read(asLater(version, withChange(invalid.change)));
      expect(result.success, invalid.description).toBe(false);
      expect(result.error?.issues.map(moduleManifestIssueCode), invalid.description).toContain(
        invalid.code,
      );
    }
  });

  it("explains each failure in a message that names what to change", () => {
    const result = safeParseModuleManifestV10(
      withChange((manifest) => {
        permissionNamed(manifest, "people.directory.view").implies = ["people.notes.view"];
        permissionNamed(manifest, "people.notes.view").implies = [];
      }),
    );
    const issue = result.error?.issues.find(
      (candidate) =>
        moduleManifestIssueCode(candidate) === "MANIFEST_PERMISSION_IMPLIES_HIGHER_PROTECTION",
    );
    expect(issue?.path).toEqual(["permissions", 0, "implies", 0]);
    expect(issue?.message).toContain("people.notes.view");
    expect(issue?.message).toContain("sensitive");
  });

  it("returns no code for a shape error or an issue it did not raise", () => {
    const result = safeParseModuleManifestV10({ ...fullManifest(), name: "" });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => moduleManifestIssueCode(issue))).toEqual([
      undefined,
    ]);
    expect(moduleManifestIssueCode({ params: { code: "SOMETHING_ELSE" } })).toBeUndefined();
    expect(moduleManifestIssueCode({})).toBeUndefined();
  });
});

describe("manifest version 10: declaring metadata grants nothing", () => {
  it("refuses any field that would carry authority rather than describe a permission", () => {
    for (const field of ["grants", "owner", "administrative", "holders", "roles"]) {
      const manifest = withChange((input) => {
        permissionNamed(input, "people.directory.view")[field] = true;
      });
      expect(safeParseModuleManifestV10(manifest).success, field).toBe(false);
    }
    for (const field of ["grants", "assignments", "administrators", "roles"]) {
      expect(safeParseModuleManifestV10({ ...fullManifest(), [field]: [] }).success, field).toBe(
        false,
      );
    }
    expect(
      safeParseModuleManifestV10(
        withChange((input) => {
          ((input.roleTemplates as Json[])[0] as Json).assignTo = ["everyone"];
        }),
      ).success,
    ).toBe(false);
  });

  it("keeps the registered permission shape strict, so classified metadata cannot reach today's registry", () => {
    const classified = permissionNamed(fullManifest(), "people.records.edit");
    expect(permissionDeclarationSchema.safeParse(classified).success).toBe(false);
  });

  it("is still read by the loaded schema, with exactly what moduleManifestV10Schema reads", () => {
    expect(SUPPORTED_MODULE_MANIFEST_VERSIONS).toContain(10);
    const loaded = safeParseModuleManifest(fullManifest());
    expect(loaded.success).toBe(true);
    expect(loaded.success && loaded.data).toEqual(parseModuleManifestV10(fullManifest()));
    // The same rules refuse through either schema, so loading cannot be looser than the contract.
    const upward = fullManifest();
    permissionNamed(upward, "people.directory.view").implies = ["people.notes.view"];
    expect(safeParseModuleManifest(upward).success).toBe(false);
    expect(safeParseModuleManifestV10(upward).success).toBe(false);
  });
});

describe("older manifests are unchanged", () => {
  it.each([
    ["released-v8-signage-0.1.5.module.json", 8],
    ["released-v9-signage-0.2.0.module.json", 9],
  ])("parses the golden %s exactly as before", async (fixture, version) => {
    const input = JSON.parse(await readFile(path.join(fixtures, fixture), "utf8")) as Json;
    const manifest = parseModuleManifest(input);
    expect(manifest.manifestVersion).toBe(version);
    // Every field the released document declares is read back with the same value, and its
    // permissions keep exactly today's three fields.
    expect(manifest).toMatchObject(input);
    for (const permission of manifest.permissions) {
      expect(Object.keys(permission).sort()).toEqual(["baseline", "description", "id"]);
    }
    // A released document is never read as version 10.
    expect(safeParseModuleManifestV10(input).success).toBe(false);
  });

  it("refuses version 10's fields in a version 8 or 9 document instead of reinterpreting it", async () => {
    const input = JSON.parse(
      await readFile(path.join(fixtures, "released-v9-signage-0.2.0.module.json"), "utf8"),
    ) as Json;
    const classified = structuredClone(input);
    ((classified.permissions as Json[])[0] as Json).protection = "internal";
    expect(safeParseModuleManifest(classified).success).toBe(false);
    expect(safeParseModuleManifest({ ...input, scopeTypes: [] }).success).toBe(false);
    expect(safeParseModuleManifest({ ...input, roleTemplates: [] }).success).toBe(false);
  });
});

describe("route scope declarations", () => {
  const path = parseModuleRoutePath("/ministries/:ministryId/people");

  it("accepts a path-parameter scope of a type the permission accepts", () => {
    expect(
      checkModuleRouteScopeDeclaration({
        acceptedScopeTypes: ["people.ministry"],
        path,
        scope: { param: "ministryId", type: "people.ministry" },
      }),
    ).toEqual({ data: { param: "ministryId", type: "people.ministry" }, success: true });
  });

  it("accepts in-handler narrowing for a scoped permission", () => {
    expect(
      checkModuleRouteScopeDeclaration({
        acceptedScopeTypes: ["people.ministry"],
        path,
        scope: "in-handler",
      }),
    ).toEqual({ data: "in-handler", success: true });
  });

  it.each([
    [{ param: "ministryId" }, ["people.ministry"], "MODULE_ROUTE_SCOPE_INVALID"],
    ["anywhere", ["people.ministry"], "MODULE_ROUTE_SCOPE_INVALID"],
    [
      { param: "ministryId", type: "people.ministry", extra: true },
      ["people.ministry"],
      "MODULE_ROUTE_SCOPE_INVALID",
    ],
    ["in-handler", [], "MODULE_ROUTE_SCOPE_PERMISSION_UNSCOPED"],
    [
      { param: "ministryId", type: "people.ministry" },
      [],
      "MODULE_ROUTE_SCOPE_PERMISSION_UNSCOPED",
    ],
    [
      { param: "groupId", type: "people.ministry" },
      ["people.ministry"],
      "MODULE_ROUTE_SCOPE_PARAMETER_MISSING",
    ],
    [
      { param: "ministryId", type: "groups.group" },
      ["people.ministry"],
      "MODULE_ROUTE_SCOPE_TYPE_NOT_ACCEPTED",
    ],
  ])("refuses %j with accepted types %j as %s", (scope, acceptedScopeTypes, code) => {
    expect(checkModuleRouteScopeDeclaration({ acceptedScopeTypes, path, scope })).toEqual({
      code,
      success: false,
    });
  });
});

describe("manifest version 10: account and audit declarations", () => {
  it("composes them with the permission metadata in one manifest", () => {
    const manifest = parseModuleManifestV10(fullManifest());
    expect(manifest.account.displayNames).toBe(true);
    expect(manifest.account.events.map((event) => event.type)).toEqual([
      "core.account.created",
      "core.account.deleted",
    ]);
    expect(manifest.account.postRegistrationSteps).toEqual([
      {
        description: "Find or create your Person record.",
        id: "people.claim-person",
        registrationIdentity: true,
      },
      {
        description: "Confirm your household.",
        id: "people.household",
        registrationIdentity: false,
      },
    ]);
    expect(manifest.audit.actions[0]).toMatchObject({
      id: "people.notes.export",
      justification: true,
      protection: "sensitive",
      version: 1,
    });
    expect(Object.keys(manifest.audit.actions[0]?.metadata ?? {})).toEqual([
      "format",
      "count",
      "includesArchived",
      "exportId",
    ]);
  });

  it("defaults to requesting nothing, so it means exactly what the same version 9 manifest means", () => {
    const manifest = parseModuleManifestV10(
      withChange((input) => {
        delete input.account;
        delete input.audit;
      }),
    );
    expect(manifest.account).toEqual({
      displayNames: false,
      events: [],
      postRegistrationSteps: [],
    });
    expect(manifest.audit).toEqual({ actions: [] });
    expect(
      parseModuleManifestV10(
        withChange((input) => {
          input.audit = {
            actions: [{ id: "people.thing", description: "A.", protection: "internal" }],
          };
        }),
      ).audit.actions[0],
    ).toEqual({
      description: "A.",
      id: "people.thing",
      justification: false,
      metadata: {},
      protection: "internal",
      version: 1,
    });
  });

  it("accepts every account event type at version 1", () => {
    const manifest = withChange((input) => {
      accountOf(input).events = ACCOUNT_EVENT_TYPES.map((type) => ({ type, version: 1 }));
    });
    expect(codesOf(manifest)).toEqual([]);
  });

  it("accepts sixteen metadata keys and refuses a free-text value kind or a malformed key", () => {
    const sixteen = withChange((input) => {
      (auditActions(input)[0] as Json).metadata = Object.fromEntries(
        Array.from({ length: AUDIT_ACTION_METADATA_MAX_KEYS }, (_, index) => [
          `key${index}`,
          { type: "boolean" },
        ]),
      );
    });
    expect(safeParseModuleManifestV10(sixteen).success).toBe(true);
    for (const type of ["string", "text", "json", "object"]) {
      const freeText = withChange((input) => {
        (auditActions(input)[0] as Json).metadata = { note: { type } };
      });
      expect(safeParseModuleManifestV10(freeText).success, type).toBe(false);
    }
    for (const key of ["Bad", "has space", "with-dash", ""]) {
      const malformed = withChange((input) => {
        (auditActions(input)[0] as Json).metadata = { [key]: { type: "count" } };
      });
      expect(safeParseModuleManifestV10(malformed).success, key).toBe(false);
    }
  });

  it("requires a protection level on every audit action", () => {
    const result = safeParseModuleManifestV10(
      withChange((input) => {
        delete (auditActions(input)[0] as Json).protection;
      }),
    );
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toContain(
      "audit.actions.0.protection",
    );
  });
});

describe("manifest version 10: a request is not an authorization", () => {
  it("offers no way to ask for account data beyond what the contracts define", () => {
    for (const field of ["email", "signInEmail", "listAccounts", "search", "profile", "status"]) {
      const manifest = withChange((input) => {
        accountOf(input)[field] = true;
      });
      expect(safeParseModuleManifestV10(manifest).success, field).toBe(false);
    }
  });

  it("offers no way to grant, bypass, or require anything through the account declaration", () => {
    for (const field of ["permissions", "grants", "skipPermissionCheck", "principal"]) {
      const manifest = withChange((input) => {
        accountOf(input)[field] = true;
      });
      expect(safeParseModuleManifestV10(manifest).success, field).toBe(false);
    }
    const mandatoryStep = withChange((input) => {
      (accountOf(input).postRegistrationSteps as Json[])[0] = {
        id: "people.claim-person",
        description: "Required.",
        mandatory: true,
      };
    });
    expect(safeParseModuleManifestV10(mandatoryStep).success).toBe(false);
  });

  it("lets an audit declaration set neither its source, its module, its actor, nor its category", () => {
    for (const field of [
      "source",
      "moduleId",
      "actor",
      "category",
      "authority",
      "retentionClass",
      "outcome",
    ]) {
      const manifest = withChange((input) => {
        (auditActions(input)[0] as Json)[field] = "core";
      });
      expect(safeParseModuleManifestV10(manifest).success, field).toBe(false);
    }
    expect(
      safeParseModuleManifestV10(
        withChange((input) => {
          (input.audit as Json).read = true;
        }),
      ).success,
    ).toBe(false);
  });

  it("is read by the loaded schema, and refused in a version 9 document", async () => {
    const loaded = safeParseModuleManifest(fullManifest());
    expect(
      loaded.success && loaded.data.manifestVersion === 10 && loaded.data.audit.actions,
    ).toHaveLength(1);
    const input = JSON.parse(
      await readFile(path.join(fixtures, "released-v9-signage-0.2.0.module.json"), "utf8"),
    ) as Json;
    expect(safeParseModuleManifest({ ...input, account: {} }).success).toBe(false);
    expect(safeParseModuleManifest({ ...input, audit: {} }).success).toBe(false);
  });
});

describe("account event and lookup contracts", () => {
  it("validates version 1 payloads strictly: identifiers and change facts only", () => {
    expect(
      accountEventPayloadSchemas["core.account.deleted"].safeParse({ accountId: "user-1" }).success,
    ).toBe(true);
    expect(
      accountEventPayloadSchemas["core.account.deleted"].safeParse({
        accountId: "user-1",
        email: "someone@example.org",
      }).success,
    ).toBe(false);
    const changed = accountEventPayloadSchemas["core.account.identity-changed"];
    expect(changed.safeParse({ accountId: "user-1", changed: ["display-name"] }).success).toBe(
      true,
    );
    expect(changed.safeParse({ accountId: "user-1", changed: [] }).success).toBe(false);
    expect(
      changed.safeParse({ accountId: "user-1", changed: ["display-name", "display-name"] }).success,
    ).toBe(false);
    expect(
      changed.safeParse({ accountId: "user-1", changed: ["display-name"], displayName: "Kim" })
        .success,
    ).toBe(false);
  });

  it("states the lookup limits and statuses of ADR 0075", () => {
    expect(ACCOUNT_LOOKUP_MAX_IDENTIFIERS).toBe(100);
    expect(ACCOUNT_STATUSES).toEqual(["active", "deactivated", "absent"]);
    expect(ACCOUNT_EVENT_TYPES).toEqual([
      "core.account.created",
      "core.account.identity-changed",
      "core.account.deactivated",
      "core.account.reactivated",
      "core.account.deleted",
    ]);
  });
});
