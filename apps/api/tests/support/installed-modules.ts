import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { type ModuleId, moduleTablePrefix } from "@ekklesia/contracts";
import { provisionForModules } from "./restricted-database.js";

/** The table prefix of each module in a directory, from its manifest. */
export async function installedPrefixes(modulesDirectory: string): Promise<readonly string[]> {
  const prefixes: string[] = [];
  for (const entry of await readdir(modulesDirectory)) {
    const manifest = await readFile(
      path.join(modulesDirectory, entry, "ekklesia.module.json"),
      "utf8",
    ).catch(() => undefined);
    if (manifest !== undefined) {
      prefixes.push(moduleTablePrefix((JSON.parse(manifest) as { id: ModuleId }).id));
    }
  }
  return prefixes;
}

/**
 * Gives every module in a directory its database login, as an installation does before it starts the API on
 * a changed set of modules (ADR 0153 §6). Without it the API refuses to start.
 */
export async function provisionInstalledModules(
  runtimeUrl: string,
  modulesDirectory: string,
): Promise<void> {
  await provisionForModules(runtimeUrl, await installedPrefixes(modulesDirectory));
}
