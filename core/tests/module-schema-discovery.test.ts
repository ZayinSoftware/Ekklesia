import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  discoverModuleSchemas,
  ModuleDiscoveryError,
  ModuleSchemaDiscoveryError,
  type ModuleSchemaDiscoveryIssueCode,
} from "../src/modules/index.js";

interface SchemaModuleFixture {
  readonly manifest?: Record<string, unknown>;
  readonly packageJson?: Record<string, unknown>;
  readonly schemaSource?: string;
  readonly serverSource?: string;
}

/** A schema entrypoint's plain metadata (ADR 0050): `{ name: [tables its foreign keys name] }`. */
function schemaSource(moduleId: string, tables: Readonly<Record<string, readonly string[]>>) {
  return `export default ${JSON.stringify({
    moduleId,
    tables: Object.entries(tables).map(([name, foreignKeys]) => ({
      foreignKeys: foreignKeys.map((table) => ({ table })),
      name,
    })),
  })};`;
}

const temporaryDirectories: string[] = [];
const eventSymbols: symbol[] = [];

afterEach(async () => {
  const globalValues = globalThis as unknown as Record<PropertyKey, unknown>;
  for (const symbol of eventSymbols.splice(0)) {
    delete globalValues[symbol];
  }
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

async function createModulesDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-schema-"));
  temporaryDirectories.push(directory);
  return directory;
}

function manifestFor(
  id: string,
  options: {
    dependencies?: Record<string, unknown>;
    schema?: string | false;
  } = {},
): Record<string, unknown> {
  return {
    manifestVersion: 8,
    id,
    name: `${id} module`,
    version: "0.1.0",
    compatibility: { platform: "^0.1.0", moduleSdk: "^0.1.0" },
    ...(options.dependencies ? { dependencies: options.dependencies } : {}),
    capabilities: [],
    permissions: [],
    ...(options.schema === false ? {} : { database: { abi: 1 } }),
    entrypoints: {
      server: "./dist/server/index.js",
      ...(options.schema === false ? {} : { schema: options.schema ?? "./dist/schema/index.js" }),
    },
  };
}

async function createSchemaModule(
  modulesDirectory: string,
  id: string,
  fixture: SchemaModuleFixture = {},
): Promise<void> {
  const moduleDirectory = path.join(modulesDirectory, id);
  await mkdir(path.join(moduleDirectory, "dist/server"), { recursive: true });
  if (fixture.schemaSource !== undefined) {
    await mkdir(path.join(moduleDirectory, "dist/schema"), { recursive: true });
  }
  await Promise.all([
    writeFile(
      path.join(moduleDirectory, "package.json"),
      JSON.stringify(
        fixture.packageJson ?? {
          name: `@test/module-${id}`,
          version: "0.1.0",
          type: "module",
          ekklesia: { layer: "module" },
        },
      ),
    ),
    writeFile(
      path.join(moduleDirectory, "ekklesia.module.json"),
      JSON.stringify(fixture.manifest ?? manifestFor(id)),
    ),
    writeFile(
      path.join(moduleDirectory, "dist/server/index.js"),
      fixture.serverSource ?? `export default { id: ${JSON.stringify(id)}, version: "0.1.0" };`,
    ),
    ...(fixture.schemaSource === undefined
      ? []
      : [writeFile(path.join(moduleDirectory, "dist/schema/index.js"), fixture.schemaSource)]),
  ]);
}

function createGlobalEventRecorder(): { events: string[]; expression: string } {
  const key = `ekklesia.schema.test.${eventSymbols.length}.${Date.now()}.${Math.random()}`;
  const symbol = Symbol.for(key);
  const events: string[] = [];
  (globalThis as unknown as Record<PropertyKey, unknown>)[symbol] = events;
  eventSymbols.push(symbol);
  return { events, expression: `globalThis[Symbol.for(${JSON.stringify(key)})]` };
}

function discoveryOptions(modulesDirectory: string) {
  return {
    moduleSdkVersion: "0.1.0",
    modulesDirectory,
    platformVersion: "0.1.0",
  };
}

async function captureSchemaError(modulesDirectory: string): Promise<ModuleSchemaDiscoveryError> {
  try {
    await discoverModuleSchemas(discoveryOptions(modulesDirectory));
  } catch (error) {
    if (error instanceof ModuleSchemaDiscoveryError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected module schema discovery to fail.");
}

function issueCodes(error: ModuleSchemaDiscoveryError): ModuleSchemaDiscoveryIssueCode[] {
  return error.issues.map((issue) => issue.code);
}

describe("module schema discovery", () => {
  it("loads ABI-v1 schema entrypoints as plain metadata without importing an ORM", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createSchemaModule(modulesDirectory, "calendar", {
      schemaSource: `
        export default {
          moduleId: "calendar",
          tables: [
            { name: "calendar_events", foreignKeys: [] },
            { name: "calendar_attendees", foreignKeys: [{ table: "calendar_events" }] }
          ]
        };
      `,
    });

    const aggregate = await discoverModuleSchemas(discoveryOptions(modulesDirectory));

    expect(aggregate.tables.map((table) => table.name)).toEqual([
      "calendar_attendees",
      "calendar_events",
    ]);
  });

  it("aggregates ABI-v1 prefix, duplicate, cross-module FK, missing target, and malformed errors", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createSchemaModule(modulesDirectory, "alpha", {
      schemaSource: `export default {
        moduleId: "alpha",
        tables: [
          { name: "wrong_records", foreignKeys: [] },
          { name: "alpha_records", foreignKeys: [{ table: "beta_records" }] },
          { name: "alpha_records", foreignKeys: [{ table: "alpha_missing" }] }
        ]
      };`,
    });
    await createSchemaModule(modulesDirectory, "malformed", {
      schemaSource: `export default { moduleId: "malformed", tables: [{ name: "malformed_rows", unknown: true }] };`,
    });

    const error = await captureSchemaError(modulesDirectory);

    expect(issueCodes(error)).toEqual(
      expect.arrayContaining([
        "MODULE_SCHEMA_CROSS_MODULE_FOREIGN_KEY",
        "MODULE_SCHEMA_EXPORT_INVALID",
        "MODULE_SCHEMA_FOREIGN_KEY_TARGET_MISSING",
        "MODULE_SCHEMA_TABLE_DUPLICATE",
        "MODULE_SCHEMA_TABLE_NAMESPACE_INVALID",
      ]),
    );
  });

  it("returns a frozen empty aggregate without importing module servers", async () => {
    const modulesDirectory = await createModulesDirectory();
    const recorder = createGlobalEventRecorder();
    await createSchemaModule(modulesDirectory, "server-only", {
      manifest: manifestFor("server-only", { schema: false }),
      serverSource: `${recorder.expression}.push("server-imported"); export default { id: "server-only", version: "0.1.0" };`,
    });

    const aggregate = await discoverModuleSchemas(discoveryOptions(modulesDirectory));

    expect(aggregate.discoveredModules).toHaveLength(1);
    expect(aggregate.modules).toEqual([]);
    expect(aggregate.tables).toEqual([]);
    expect(recorder.events).toEqual([]);
    expect(Object.isFrozen(aggregate)).toBe(true);
    expect(Object.isFrozen(aggregate.tables)).toBe(true);
  });

  it("completes all static module discovery before importing any schema code", async () => {
    const modulesDirectory = await createModulesDirectory();
    const recorder = createGlobalEventRecorder();
    await createSchemaModule(modulesDirectory, "valid", {
      schemaSource: `${recorder.expression}.push("schema-imported"); export default {};`,
    });
    await createSchemaModule(modulesDirectory, "missing-schema");

    let discoveryError: ModuleDiscoveryError | undefined;
    try {
      await discoverModuleSchemas(discoveryOptions(modulesDirectory));
    } catch (error) {
      if (error instanceof ModuleDiscoveryError) {
        discoveryError = error;
      } else {
        throw error;
      }
    }
    expect(discoveryError?.issues).toContainEqual(
      expect.objectContaining({
        code: "MODULE_ENTRYPOINT_MISSING",
        moduleId: "missing-schema",
        path: "entrypoints.schema",
      }),
    );
    expect(recorder.events).toEqual([]);
  });

  it("loads and aggregates module tables deterministically", async () => {
    const modulesDirectory = await createModulesDirectory();
    const recorder = createGlobalEventRecorder();
    await createSchemaModule(modulesDirectory, "calendar", {
      manifest: manifestFor("calendar", {
        dependencies: { modules: { required: { people: "^0.1.0" } } },
      }),
      schemaSource: `${recorder.expression}.push("calendar:schema");
        ${schemaSource("calendar", { calendar_locations: ["calendar_events"], calendar_events: [] })}`,
      serverSource: 'throw new Error("server entrypoint must remain unloaded");',
    });
    await createSchemaModule(modulesDirectory, "people", {
      schemaSource: `${recorder.expression}.push("people:schema");
        ${schemaSource("people", { people_records: [], people_notes: ["people_records"] })}`,
    });

    const aggregate = await discoverModuleSchemas(discoveryOptions(modulesDirectory));

    expect(recorder.events).toEqual(["people:schema", "calendar:schema"]);
    expect(aggregate.modules.map((module) => module.moduleId)).toEqual(["people", "calendar"]);
    expect(aggregate.modules[0]?.tables).toEqual([
      { moduleId: "people", name: "people_notes" },
      { moduleId: "people", name: "people_records" },
    ]);
    expect(aggregate.tables.map((table) => table.name)).toEqual([
      "calendar_events",
      "calendar_locations",
      "people_notes",
      "people_records",
    ]);
    expect(Object.isFrozen(aggregate.modules)).toBe(true);
    expect(Object.isFrozen(aggregate.modules[0])).toBe(true);
    expect(Object.isFrozen(aggregate.modules[0]?.tables)).toBe(true);
    expect(Object.isFrozen(aggregate.tables[0])).toBe(true);
  });

  it("aggregates import, export, and ownership-marker failures without leaking details", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createSchemaModule(modulesDirectory, "alpha", {
      schemaSource: 'throw new Error("database-password at /machine/private/path");',
    });
    await createSchemaModule(modulesDirectory, "beta", {
      schemaSource: 'export default { moduleId: "beta", tables: { rows: {} } };',
    });
    await createSchemaModule(modulesDirectory, "gamma", {
      schemaSource: schemaSource("wrong", { gamma_rows: [] }),
    });

    const error = await captureSchemaError(modulesDirectory);

    expect(issueCodes(error)).toEqual([
      "MODULE_SCHEMA_IMPORT_FAILED",
      "MODULE_SCHEMA_EXPORT_INVALID",
      "MODULE_SCHEMA_MODULE_ID_MISMATCH",
    ]);
    const report = `${error.message}\n${error.stack}\n${JSON.stringify(error.issues)}`;
    expect(report).not.toContain("database-password");
    expect(report).not.toContain("/machine/private/path");
    expect(report).not.toContain(modulesDirectory);
  });

  it("rejects a module with tables that declares no database, before importing any of its code", async () => {
    const modulesDirectory = await createModulesDirectory();
    const recorder = createGlobalEventRecorder();
    const { database: _database, ...undeclared } = manifestFor("example");
    await createSchemaModule(modulesDirectory, "example", {
      manifest: undeclared,
      schemaSource: `${recorder.expression}.push("schema"); ${schemaSource("example", { example_records: [] })}`,
    });

    await expect(discoverModuleSchemas(discoveryOptions(modulesDirectory))).rejects.toMatchObject({
      issues: [{ code: "MODULE_DATABASE_UNDECLARED", moduleId: "example", path: "database" }],
      name: "ModuleDiscoveryError",
    });
    expect(recorder.events).toEqual([]);
  });

  it("rejects a local table name that is not valid, without repeating it", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createSchemaModule(modulesDirectory, "example", {
      schemaSource: schemaSource("example", { example_1records: [] }),
    });

    const error = await captureSchemaError(modulesDirectory);
    expect(issueCodes(error)).toEqual(["MODULE_SCHEMA_TABLE_NAME_INVALID"]);
    expect(JSON.stringify(error.issues)).not.toContain("1records");
  });

  it("rejects duplicate physical names across module namespaces", async () => {
    const modulesDirectory = await createModulesDirectory();
    for (const moduleId of ["bar", "foo"]) {
      await createSchemaModule(modulesDirectory, moduleId, {
        schemaSource: schemaSource(moduleId, { foo_rows: [] }),
      });
    }

    const error = await captureSchemaError(modulesDirectory);
    expect(error.issues).toEqual([
      expect.objectContaining({
        code: "MODULE_SCHEMA_TABLE_NAMESPACE_INVALID",
        moduleId: "bar",
        tableName: "foo_rows",
      }),
      expect.objectContaining({
        code: "MODULE_SCHEMA_TABLE_DUPLICATE",
        moduleId: "foo",
        tableName: "foo_rows",
      }),
    ]);
  });

  it("reads no table of two modules that could both name it rightly: discovery refuses the pair (ADR 0153)", async () => {
    const modulesDirectory = await createModulesDirectory();
    for (const moduleId of ["foo", "foo-bar"]) {
      await createSchemaModule(modulesDirectory, moduleId, {
        schemaSource: schemaSource(moduleId, { foo_bar_rows: [] }),
      });
    }

    await expect(
      discoverModuleSchemas({
        moduleSdkVersion: "0.1.0",
        modulesDirectory,
        platformVersion: "0.1.0",
      }),
    ).rejects.toMatchObject({
      issues: [{ code: "MODULE_ID_OVERLAP", moduleId: "foo-bar" }],
      name: "ModuleDiscoveryError",
    });
  });

  it("rejects cross-module and omitted local foreign-key targets", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createSchemaModule(modulesDirectory, "people", {
      schemaSource: schemaSource("people", { people_records: [] }),
    });
    await createSchemaModule(modulesDirectory, "calendar", {
      manifest: manifestFor("calendar", {
        dependencies: { modules: { required: { people: "^0.1.0" } } },
      }),
      schemaSource: schemaSource("calendar", {
        calendar_attendees: ["calendar_private"],
        calendar_events: ["people_records"],
      }),
    });

    const error = await captureSchemaError(modulesDirectory);

    expect(issueCodes(error)).toEqual([
      "MODULE_SCHEMA_FOREIGN_KEY_TARGET_MISSING",
      "MODULE_SCHEMA_CROSS_MODULE_FOREIGN_KEY",
    ]);
  });

  it("produces schema diagnostics independent of the absolute modules path", async () => {
    const firstModulesDirectory = await createModulesDirectory();
    const secondModulesDirectory = await createModulesDirectory();
    for (const modulesDirectory of [firstModulesDirectory, secondModulesDirectory]) {
      await createSchemaModule(modulesDirectory, "broken", {
        schemaSource: 'throw new Error("secret at /machine/schema/path");',
      });
    }

    const [firstError, secondError] = await Promise.all([
      captureSchemaError(firstModulesDirectory),
      captureSchemaError(secondModulesDirectory),
    ]);

    expect(firstError.issues).toEqual(secondError.issues);
    expect(firstError.stack).toBe(secondError.stack);
  });
});
