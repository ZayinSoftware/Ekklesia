#!/usr/bin/env node
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { formatMessages } from "esbuild";
import { ModulePackError, type PackModuleOptions, packModule } from "./pack-module.js";

/**
 * `ekklesia-pack-module` — the canonical Ekklesia module packager (ADR 0049).
 *
 *   ekklesia-pack-module --module <built module directory> --target <any|linux-x64-glibc> --out <directory>
 *     --license-file <file> --source-revision <full commit id> [--repository <url>]
 *     [--previous-manifest <the last release's ekklesia.module.json>]
 *
 * Writes `<id>-<version>-<target>.tar.gz` and its `.sha256` line to the output directory, and nothing
 * else anywhere. Run it in the module's CI after building the module.
 */

class PackArgumentsError extends Error {}

const USAGE =
  "Usage: ekklesia-pack-module --module <directory> --target <any|linux-x64-glibc> --out <directory> --license-file <file> --source-revision <commit> [--repository <url>] [--previous-manifest <file>]";

const OPTIONS: Readonly<Record<string, keyof PackModuleOptions>> = Object.freeze({
  "--license-file": "licenseFile",
  "--module": "moduleDirectory",
  "--out": "outDirectory",
  "--previous-manifest": "previousManifestFile",
  "--repository": "repository",
  "--source-revision": "sourceRevision",
  "--target": "target",
});

export function parsePackModuleArguments(argv: readonly string[]): PackModuleOptions {
  const values = new Map<keyof PackModuleOptions, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const option = OPTIONS[argv[index] ?? ""];
    const value = argv[index + 1];
    if (
      option === undefined ||
      value === undefined ||
      value.startsWith("--") ||
      values.has(option)
    ) {
      throw new PackArgumentsError(USAGE);
    }
    values.set(option, value);
  }
  const required = [
    "licenseFile",
    "moduleDirectory",
    "outDirectory",
    "sourceRevision",
    "target",
  ] as const;
  if (required.some((option) => !values.has(option))) {
    throw new PackArgumentsError(USAGE);
  }
  const previousManifestFile = values.get("previousManifestFile");
  const repository = values.get("repository");
  return {
    licenseFile: values.get("licenseFile") ?? "",
    moduleDirectory: values.get("moduleDirectory") ?? "",
    outDirectory: values.get("outDirectory") ?? "",
    ...(previousManifestFile === undefined ? {} : { previousManifestFile }),
    ...(repository === undefined ? {} : { repository }),
    sourceRevision: values.get("sourceRevision") ?? "",
    target: values.get("target") ?? "",
  };
}

async function main(): Promise<number> {
  try {
    const result = await packModule(parsePackModuleArguments(process.argv.slice(2)));
    process.stdout.write(
      `Packed ${result.moduleId}@${result.version} (target ${result.target}): ${path.basename(result.archivePath)}, ${result.archiveBytes} bytes, ${result.fileCount} files\n`,
    );
    process.stdout.write(`sha256 ${result.sha256}\n`);
    return 0;
  } catch (error) {
    if (error instanceof PackArgumentsError) {
      process.stderr.write(`${error.message}\n`);
      return 64;
    }
    if (error instanceof ModulePackError) {
      process.stderr.write(`[${error.code}] ${error.message}\n`);
      if (error.diagnostics.length > 0) {
        const formatted = await formatMessages([...error.diagnostics], {
          color: false,
          kind: "error",
        });
        process.stderr.write(formatted.join(""));
      }
      return 1;
    }
    process.stderr.write("Module packaging failed unexpectedly.\n");
    return 1;
  }
}

function isDirectExecution(): boolean {
  const entrypoint = process.argv[1];
  // Run through the committed launcher, which imports this file, or directly.
  return (
    entrypoint !== undefined &&
    (import.meta.url === pathToFileURL(path.resolve(entrypoint)).href ||
      path.basename(entrypoint) === "ekklesia-pack-module.mjs" ||
      path.basename(entrypoint) === "ekklesia-pack-module")
  );
}

if (isDirectExecution()) {
  process.exitCode = await main();
}
