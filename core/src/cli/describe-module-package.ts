import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { type ModuleManifest, parseModuleManifest } from "@ekklesia/contracts";
import {
  describeModule,
  inspectModulePackage,
  MODULE_MANIFEST_FILENAME,
  type ModulePackageInspection,
  ModulePackageVerificationError,
  modulePermissions,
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
 *
 * For the installer, on success: `identity=<id> <version> <target>`, then `suits=yes`, the earlier versions
 * that can work with whatever this one stores (`readable-by=`, ADR 0143 §7), and the module's description;
 * or, when the package is sound but needs another platform, `suits=no`, whether that is a `needs=newer` or a
 * `needs=older` one, and what introduces the module. A package that suits is extracted; nothing is installed,
 * and `verify-module-package` checks it again, and loads it, first.
 *
 *   node core/dist/cli/describe-module-package.js --installed <module directory>
 *
 * says what a version that was installed here declares, from its manifest alone: `permissions=`, from which
 * follows who can use it once the owner goes back to it (ADR 0143 §8). What is there was checked against its
 * package before.
 */
export function describeInspection(inspection: ModulePackageInspection): readonly string[] {
  const module = inspection.suits
    ? describeModule(inspection.manifest, inspection.target)
    : inspection.introduction;
  return [
    `identity=${module.id} ${module.version} ${inspection.target}`,
    ...(inspection.suits
      ? ["suits=yes", `readable-by=${readableBy(inspection.manifest)}`]
      : ["suits=no", `needs=${inspection.needs}`]),
    `module=${JSON.stringify(module)}`,
  ];
}

/** Manifests before version 11 say nothing of it, so nothing can. */
function readableBy(manifest: ModuleManifest): string {
  return ("dataReadableBy" in manifest ? manifest.dataReadableBy : []).join(" ");
}

/** `--installed <module directory>`; `undefined` when it isn't that. */
export function installedModuleDirectory(argv: readonly string[]): string | undefined {
  const [option, directory, ...rest] = argv;
  return option === "--installed" && directory !== undefined && rest.length === 0
    ? directory
    : undefined;
}

export async function describeInstalledModule(directory: string): Promise<string> {
  const manifest = parseModuleManifest(
    JSON.parse(await readFile(path.join(directory, MODULE_MANIFEST_FILENAME), "utf8")),
  );
  return `permissions=${JSON.stringify(modulePermissions(manifest))}`;
}

async function main(): Promise<void> {
  const directory = installedModuleDirectory(process.argv.slice(2));
  if (directory !== undefined) {
    console.log(await describeInstalledModule(directory));
    return;
  }
  const { archivePath, expectedSha256, extractTo } = parseVerifyModulePackageArguments(
    process.argv.slice(2),
  );
  const executionScratchDirectory = moduleVerifierScratchDirectory(process.env);
  const inspection = await inspectModulePackage({
    archivePath,
    platform: await readModulePackagePlatform(process.cwd()),
    ...(executionScratchDirectory === undefined ? {} : { executionScratchDirectory }),
    ...(expectedSha256 === undefined ? {} : { expectedSha256 }),
    ...(extractTo === undefined ? {} : { extractTo }),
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
