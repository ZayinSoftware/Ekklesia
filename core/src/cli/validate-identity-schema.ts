import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type AnyPgTable, getTableConfig } from "drizzle-orm/pg-core";
import { identityAdapterSchema } from "../identity/schema.js";

const execFileAsync = promisify(execFile);

interface ColumnShape {
  readonly dataType: string;
  readonly hasDefault: boolean;
  readonly notNull: boolean;
  readonly primary: boolean;
  readonly unique: boolean;
}

interface TableShape {
  readonly columns: Readonly<Record<string, ColumnShape>>;
  readonly foreignKeyColumnSets: readonly string[];
  readonly indexedColumnSets: readonly string[];
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function shapeOfTable(table: AnyPgTable): TableShape {
  const config = getTableConfig(table);
  const columns: Record<string, ColumnShape> = {};
  for (const column of config.columns) {
    columns[column.name] = {
      dataType: column.dataType,
      hasDefault: column.hasDefault,
      notNull: column.notNull,
      primary: column.primary,
      unique: column.isUnique,
    };
  }
  const foreignKeyColumnSets = config.foreignKeys
    .map((foreignKey) =>
      foreignKey
        .reference()
        .columns.map((column) => column.name)
        .sort(compareText)
        .join(","),
    )
    .sort(compareText);
  const indexedColumnSets = config.indexes
    .map((index) =>
      index.config.columns
        .map((column) => ("name" in column ? String(column.name) : "expression"))
        .sort(compareText)
        .join(","),
    )
    .sort(compareText);
  return { columns: Object.freeze(columns), foreignKeyColumnSets, indexedColumnSets };
}

function diffTableShape(model: string, expected: TableShape, actual: TableShape): string[] {
  const issues: string[] = [];
  const expectedColumns = new Set(Object.keys(expected.columns));
  const actualColumns = new Set(Object.keys(actual.columns));

  for (const name of [...expectedColumns].sort(compareText)) {
    if (!actualColumns.has(name)) {
      issues.push(`${model}: column "${name}" is missing from the generated schema.`);
      continue;
    }
    const expectedColumn = expected.columns[name];
    const actualColumn = actual.columns[name];
    if (JSON.stringify(expectedColumn) !== JSON.stringify(actualColumn)) {
      issues.push(
        `${model}: column "${name}" shape differs (checked-in ${JSON.stringify(expectedColumn)} vs generated ${JSON.stringify(actualColumn)}).`,
      );
    }
  }
  for (const name of [...actualColumns].sort(compareText)) {
    if (!expectedColumns.has(name)) {
      issues.push(`${model}: generated column "${name}" is missing from the checked-in schema.`);
    }
  }

  if (
    JSON.stringify(expected.foreignKeyColumnSets) !== JSON.stringify(actual.foreignKeyColumnSets)
  ) {
    issues.push(`${model}: foreign key column sets differ from the generated schema.`);
  }
  if (JSON.stringify(expected.indexedColumnSets) !== JSON.stringify(actual.indexedColumnSets)) {
    issues.push(`${model}: indexed column sets differ from the generated schema.`);
  }

  return issues;
}

async function resolveAuthCliEntry(): Promise<string> {
  const corePackageDirectory = path.resolve(fileURLToPath(import.meta.url), "..", "..", "..");
  const authPackageDirectory = path.join(corePackageDirectory, "node_modules", "auth");
  const authPackageJson = JSON.parse(
    await readFile(path.join(authPackageDirectory, "package.json"), "utf8"),
  ) as { readonly bin?: Readonly<Record<string, string>> };
  const binEntry = authPackageJson.bin?.auth;
  if (typeof binEntry !== "string" || binEntry.length === 0) {
    throw new Error("The pinned Better Auth CLI package does not declare a usable binary.");
  }
  return path.join(authPackageDirectory, binEntry);
}

async function main(): Promise<void> {
  const corePackageDirectory = path.resolve(fileURLToPath(import.meta.url), "..", "..", "..");
  const authCliEntry = await resolveAuthCliEntry();
  const generatorConfig = path.join(corePackageDirectory, "identity-schema-generator.config.ts");

  // Generated inside the core package (not the OS temp directory) so the generated file's
  // bare-specifier imports (e.g. "drizzle-orm") resolve against core/node_modules.
  const tempDirectory = await mkdtemp(path.join(corePackageDirectory, ".identity-schema-check-"));
  try {
    const generatedSchemaPath = path.join(tempDirectory, "generated-schema.ts");
    await execFileAsync(
      process.execPath,
      [
        authCliEntry,
        "generate",
        `--config=${generatorConfig}`,
        `--output=${generatedSchemaPath}`,
        "-y",
      ],
      { cwd: corePackageDirectory },
    );

    const generated = (await import(generatedSchemaPath)) as Readonly<
      Record<string, AnyPgTable | unknown>
    >;

    const issues: string[] = [];
    for (const model of Object.keys(
      identityAdapterSchema,
    ) as (keyof typeof identityAdapterSchema)[]) {
      const generatedTable = generated[model];
      if (!generatedTable || typeof generatedTable !== "object") {
        issues.push(`${model}: the pinned generator did not produce this core model.`);
        continue;
      }
      issues.push(
        ...diffTableShape(
          model,
          shapeOfTable(identityAdapterSchema[model]),
          shapeOfTable(generatedTable as AnyPgTable),
        ),
      );
    }

    if (issues.length > 0) {
      console.error("Identity schema drift detected against the pinned Better Auth generator:");
      for (const issue of issues) {
        console.error(`  - ${issue}`);
      }
      console.error(
        "Review the difference, update core/src/identity/schema.ts deliberately, and add a new forward-only Core migration.",
      );
      process.exitCode = 1;
      return;
    }

    console.log(
      "Identity schema matches the pinned Better Auth generator for user, session, account, and verification.",
    );
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

main().catch(() => {
  console.error("Identity schema validation failed before a comparison could be completed.");
  process.exitCode = 1;
});
