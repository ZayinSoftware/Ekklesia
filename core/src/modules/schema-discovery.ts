import { pathToFileURL } from "node:url";
import {
  type ModuleId,
  type ModuleSchemaMetadataDefinition,
  moduleTableLocalNameSchema,
  moduleTablePrefix,
  parseModuleSchemaMetadataDefinition,
} from "@ekklesia/contracts";
import {
  type DiscoveredModule,
  discoverModules,
  type ModuleDiscoveryOptions,
} from "./discovery.js";

export type ModuleSchemaDiscoveryIssueCode =
  | "MODULE_SCHEMA_CROSS_MODULE_FOREIGN_KEY"
  | "MODULE_SCHEMA_EXPORT_INVALID"
  | "MODULE_SCHEMA_FOREIGN_KEY_TARGET_MISSING"
  | "MODULE_SCHEMA_IMPORT_FAILED"
  | "MODULE_SCHEMA_MODULE_ID_MISMATCH"
  | "MODULE_SCHEMA_TABLE_DUPLICATE"
  | "MODULE_SCHEMA_TABLE_NAME_INVALID"
  | "MODULE_SCHEMA_TABLE_NAMESPACE_INVALID";

export interface ModuleSchemaDiscoveryIssue {
  readonly code: ModuleSchemaDiscoveryIssueCode;
  readonly message: string;
  readonly moduleId: ModuleId;
  readonly path?: string;
  readonly tableName?: string;
}

export interface DiscoveredModuleTable {
  readonly moduleId: ModuleId;
  readonly name: string;
}

export interface DiscoveredModuleSchema {
  readonly moduleId: ModuleId;
  readonly tables: readonly DiscoveredModuleTable[];
}

export interface ModuleSchemaAggregate {
  readonly discoveredModules: readonly DiscoveredModule[];
  readonly modules: readonly DiscoveredModuleSchema[];
  readonly tables: readonly DiscoveredModuleTable[];
}

interface LoadedModuleSchema {
  readonly definition: ModuleSchemaMetadataDefinition;
  readonly discovered: DiscoveredModule;
}

interface ModuleTableCandidate extends DiscoveredModuleTable {
  readonly foreignKeys: ModuleSchemaMetadataDefinition["tables"][number]["foreignKeys"];
  readonly path: string;
}

interface InspectedModuleSchema {
  readonly discovered: DiscoveredModule;
  readonly tables: readonly ModuleTableCandidate[];
}

export class ModuleSchemaDiscoveryError extends Error {
  readonly issues: readonly ModuleSchemaDiscoveryIssue[];

  constructor(issues: readonly ModuleSchemaDiscoveryIssue[]) {
    const sortedIssues = [...issues].sort(compareIssues);
    super(`Module schema discovery failed with ${sortedIssues.length} issue(s).`);
    this.name = "ModuleSchemaDiscoveryError";
    this.stack = `${this.name}: ${this.message}`;
    this.issues = Object.freeze(sortedIssues.map((issue) => Object.freeze({ ...issue })));
  }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareIssues(
  left: ModuleSchemaDiscoveryIssue,
  right: ModuleSchemaDiscoveryIssue,
): number {
  return (
    compareText(left.moduleId, right.moduleId) ||
    compareText(left.tableName ?? "", right.tableName ?? "") ||
    compareText(left.path ?? "", right.path ?? "") ||
    compareText(left.code, right.code) ||
    compareText(left.message, right.message)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defaultExport(moduleNamespace: unknown): unknown {
  return isRecord(moduleNamespace) ? moduleNamespace.default : undefined;
}

function issue(
  code: ModuleSchemaDiscoveryIssueCode,
  moduleId: ModuleId,
  message: string,
  details: Pick<ModuleSchemaDiscoveryIssue, "path" | "tableName"> = {},
): ModuleSchemaDiscoveryIssue {
  return { code, message, moduleId, ...details };
}

async function loadSchemaDefinitions(discoveredModules: readonly DiscoveredModule[]): Promise<{
  readonly issues: readonly ModuleSchemaDiscoveryIssue[];
  readonly loaded: readonly LoadedModuleSchema[];
}> {
  const issues: ModuleSchemaDiscoveryIssue[] = [];
  const loaded: LoadedModuleSchema[] = [];

  for (const discovered of discoveredModules) {
    const schemaEntrypoint = discovered.entrypoints.schema;
    if (!schemaEntrypoint) {
      continue;
    }

    let moduleNamespace: unknown;
    try {
      moduleNamespace = (await import(pathToFileURL(schemaEntrypoint).href)) as unknown;
    } catch {
      issues.push(
        issue(
          "MODULE_SCHEMA_IMPORT_FAILED",
          discovered.manifest.id,
          `Module ${discovered.manifest.id} schema entrypoint could not be imported.`,
        ),
      );
      continue;
    }

    let definition: ModuleSchemaMetadataDefinition;
    try {
      definition = parseModuleSchemaMetadataDefinition(defaultExport(moduleNamespace));
    } catch {
      issues.push(
        issue(
          "MODULE_SCHEMA_EXPORT_INVALID",
          discovered.manifest.id,
          `Module ${discovered.manifest.id} schema entrypoint has an invalid default export.`,
        ),
      );
      continue;
    }

    if (definition.moduleId !== discovered.manifest.id) {
      issues.push(
        issue(
          "MODULE_SCHEMA_MODULE_ID_MISMATCH",
          discovered.manifest.id,
          `Module ${discovered.manifest.id} schema definition does not match its manifest ID.`,
          { path: "moduleId" },
        ),
      );
      continue;
    }

    loaded.push({ definition, discovered });
  }

  return { issues, loaded };
}

function inspectTables(
  loadedSchemas: readonly LoadedModuleSchema[],
  issues: ModuleSchemaDiscoveryIssue[],
): readonly InspectedModuleSchema[] {
  const inspectedModules: InspectedModuleSchema[] = [];
  const firstTableByName = new Map<string, ModuleTableCandidate>();

  for (const loaded of loadedSchemas) {
    const moduleId = loaded.discovered.manifest.id;
    const tablePrefix = moduleTablePrefix(moduleId);
    const candidates = loaded.definition.tables.map((table, index): ModuleTableCandidate => {
      const path = `tables.${index}`;
      const candidate = { foreignKeys: table.foreignKeys, moduleId, name: table.name, path };
      if (!table.name.startsWith(tablePrefix)) {
        issues.push(
          issue(
            "MODULE_SCHEMA_TABLE_NAMESPACE_INVALID",
            moduleId,
            `Table ${table.name} is not namespaced for module ${moduleId}.`,
            { path, tableName: table.name },
          ),
        );
      } else if (
        !moduleTableLocalNameSchema.safeParse(table.name.slice(tablePrefix.length)).success
      ) {
        issues.push(
          issue(
            "MODULE_SCHEMA_TABLE_NAME_INVALID",
            moduleId,
            `Module ${moduleId} has an invalid local table name.`,
            { path },
          ),
        );
      }
      if (firstTableByName.has(table.name)) {
        issues.push(
          issue(
            "MODULE_SCHEMA_TABLE_DUPLICATE",
            moduleId,
            `Table ${table.name} is declared more than once.`,
            { path, tableName: table.name },
          ),
        );
      } else {
        firstTableByName.set(table.name, candidate);
      }
      return candidate;
    });
    inspectedModules.push({ discovered: loaded.discovered, tables: candidates });
  }

  return inspectedModules;
}

function inspectForeignKeys(
  inspectedModules: readonly InspectedModuleSchema[],
  issues: ModuleSchemaDiscoveryIssue[],
): void {
  for (const inspected of inspectedModules) {
    const moduleId = inspected.discovered.manifest.id;
    const ownedNames = new Set(inspected.tables.map((table) => table.name));
    for (const candidate of inspected.tables) {
      candidate.foreignKeys.forEach((foreignKey, foreignKeyIndex) => {
        const path = `${candidate.path}.foreignKeys.${foreignKeyIndex}`;
        if (!foreignKey.table.startsWith(moduleTablePrefix(moduleId))) {
          issues.push(
            issue(
              "MODULE_SCHEMA_CROSS_MODULE_FOREIGN_KEY",
              moduleId,
              `Table ${candidate.name} has a foreign key outside module ${moduleId}.`,
              { path, tableName: candidate.name },
            ),
          );
        } else if (!ownedNames.has(foreignKey.table)) {
          issues.push(
            issue(
              "MODULE_SCHEMA_FOREIGN_KEY_TARGET_MISSING",
              moduleId,
              `Table ${candidate.name} references a table not exported by module ${moduleId}.`,
              { path, tableName: candidate.name },
            ),
          );
        }
      });
    }
  }
}

function publishAggregate(
  discoveredModules: readonly DiscoveredModule[],
  inspectedModules: readonly InspectedModuleSchema[],
): ModuleSchemaAggregate {
  const modules = Object.freeze(
    inspectedModules.map((inspected) =>
      Object.freeze({
        moduleId: inspected.discovered.manifest.id,
        tables: Object.freeze(
          inspected.tables
            .map(({ moduleId, name }) => Object.freeze({ moduleId, name }))
            .sort((left, right) => compareText(left.name, right.name)),
        ),
      }),
    ),
  );
  const tables = Object.freeze(
    modules
      .flatMap((module) => module.tables)
      .sort((left, right) => compareText(left.name, right.name)),
  );

  return Object.freeze({ discoveredModules, modules, tables });
}

export async function discoverModuleSchemas(
  options: ModuleDiscoveryOptions,
): Promise<ModuleSchemaAggregate> {
  const discoveredModules = await discoverModules(options);
  const loaded = await loadSchemaDefinitions(discoveredModules);
  const issues = [...loaded.issues];
  const inspectedModules = inspectTables(loaded.loaded, issues);
  inspectForeignKeys(inspectedModules, issues);

  if (issues.length > 0) {
    throw new ModuleSchemaDiscoveryError(issues);
  }
  return publishAggregate(discoveredModules, inspectedModules);
}
