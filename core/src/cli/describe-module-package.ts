import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { type ModuleManifest, parseModuleManifest } from "@ekklesia/contracts";
import {
  describeModule,
  inspectModulePackage,
  type ModulePackageInspection,
  ModulePackageVerificationError,
} from "../modules/index.js";
import {
  moduleVerifierScratchDirectory,
  parseVerifyModulePackageArguments,
  readModulePackagePlatform,
} from "./verify-module-package.js";

/**
 * `describe-module-package` — checks an Ekklesia Module Package v1 archive without running any of its
 * code, and says what a person is asked about before it is installed (ADR 0143 §4).
 *
 *   node core/dist/cli/describe-module-package.js <archive> --sha256 <hex>
 *     [--extract-to <new directory>]            write the checked module directory there
 *     [--replaces <manifest>]                   the installed version's `ekklesia.module.json`: an update
 *                                               that leaves out what that one accounts for is refused
 *
 * Three lines on success, for the installer: `identity=<id> <version> <target>`, then `suits=yes` and the
 * module's description, or `suits=no` and what introduces it, when the package is sound but needs
 * another platform. A package that suits is
 * extracted; nothing is installed, and `verify-module-package` checks it again, and loads it, first.
 */
export function describeInspection(inspection: ModulePackageInspection): readonly string[] {
  const module = inspection.suits
    ? describeModule(inspection.manifest, inspection.target)
    : inspection.introduction;
  return [
    `identity=${module.id} ${module.version} ${inspection.target}`,
    `suits=${inspection.suits ? "yes" : "no"}`,
    `module=${JSON.stringify(module)}`,
  ];
}

async function readManifest(file: string): Promise<ModuleManifest> {
  return parseModuleManifest(JSON.parse(await readFile(file, "utf8")));
}

async function main(): Promise<void> {
  const { archivePath, expectedSha256, extractTo, replaces } = parseVerifyModulePackageArguments(
    process.argv.slice(2),
    ["--replaces"],
  );
  const executionScratchDirectory = moduleVerifierScratchDirectory(process.env);
  const inspection = await inspectModulePackage({
    archivePath,
    platform: await readModulePackagePlatform(process.cwd()),
    ...(executionScratchDirectory === undefined ? {} : { executionScratchDirectory }),
    ...(expectedSha256 === undefined ? {} : { expectedSha256 }),
    ...(extractTo === undefined ? {} : { extractTo }),
    ...(replaces === undefined ? {} : { replaces: await readManifest(replaces) }),
  });
  for (const line of describeInspection(inspection)) {
    console.log(line);
  }
}

function isDirectExecution(): boolean {
  const entrypoint = process.argv[1];
  return (
    entrypoint !== undefined && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href
  );
}

if (isDirectExecution()) {
  main().catch((error: unknown) => {
    if (error instanceof ModulePackageVerificationError) {
      console.error(`[${error.code}] ${error.message}`);
      if (error.issueCodes.length > 0) {
        console.error(`Module validation issues: ${error.issueCodes.join(", ")}`);
      }
    } else {
      console.error("The module package could not be described.");
    }
    process.exitCode = 1;
  });
}
