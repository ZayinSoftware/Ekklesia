import { access, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";

/**
 * What the packager knows about a package whose files were bundled: where it is, what it is called,
 * and whose code it is.
 *
 * - **Ekklesia-owned** (`ekklesiaOwned`): it identifies itself as a published Ekklesia
 *   module-development package (`isEkklesiaPackage`), wherever it was installed from: a workspace
 *   link or a registry copy under `node_modules` (ADR 0053). It is recorded under `incorporates`,
 *   never credited as third-party software.
 * - **Third-party** (`thirdParty`): anything else installed under a `node_modules` directory.
 * - Otherwise it is the module's own code, or a local package of the module's own repository.
 */
export interface BundledPackage {
  readonly root: string;
  readonly name: string;
  readonly version: string;
  readonly ekklesiaOwned: boolean;
  readonly thirdParty: boolean;
  readonly manifest: Readonly<Record<string, unknown>>;
}

/** The marker every published Ekklesia module-development package carries in its package.json. */
export const EKKLESIA_PACKAGE_DISTRIBUTION = "module-development";

/**
 * Whether a package is an Ekklesia module-development package: its name is in the `@ekklesia` scope
 * **and** its package.json says so explicitly (`"ekklesia": { "distribution": "module-development" }`).
 * Neither a path nor a scope name alone is enough.
 */
export function isEkklesiaPackage(manifest: Readonly<Record<string, unknown>>): boolean {
  const ekklesia = manifest.ekklesia;
  return (
    typeof manifest.name === "string" &&
    manifest.name.startsWith("@ekklesia/") &&
    isRecord(ekklesia) &&
    ekklesia.distribution === EKKLESIA_PACKAGE_DISTRIBUTION
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readManifest(directory: string): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed = JSON.parse(
      await readFile(path.join(directory, "package.json"), "utf8"),
    ) as unknown;
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Finds the package a bundled file belongs to: the nearest enclosing directory whose package.json
 * names a package and its version. Nested `package.json` files that only set a module type, as
 * some libraries ship in subdirectories, are skipped. */
export class BundledPackageIndex {
  readonly #byDirectory = new Map<string, BundledPackage | undefined>();

  async packageOf(file: string): Promise<BundledPackage | undefined> {
    let directory = path.dirname(await realpath(file).catch(() => file));
    const visited: string[] = [];
    let found: BundledPackage | undefined;
    for (;;) {
      if (this.#byDirectory.has(directory)) {
        found = this.#byDirectory.get(directory);
        break;
      }
      visited.push(directory);
      const manifest = await readManifest(directory);
      if (manifest && typeof manifest.name === "string" && typeof manifest.version === "string") {
        const ekklesiaOwned = isEkklesiaPackage(manifest);
        found = Object.freeze({
          ekklesiaOwned,
          manifest: Object.freeze(manifest),
          name: manifest.name,
          root: directory,
          thirdParty: !ekklesiaOwned && directory.split(path.sep).includes("node_modules"),
          version: manifest.version,
        });
        break;
      }
      const parent = path.dirname(directory);
      if (parent === directory) {
        break;
      }
      directory = parent;
    }
    for (const seen of visited) {
      this.#byDirectory.set(seen, found);
    }
    return found;
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

function declaresPlatform(manifest: Readonly<Record<string, unknown>>): boolean {
  return ["os", "cpu", "libc"].some((field) => manifest[field] !== undefined);
}

async function containsCompiledAddon(directory: string): Promise<boolean> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (
        entry.name !== "node_modules" &&
        (await containsCompiledAddon(path.join(directory, entry.name)))
      ) {
        return true;
      }
    } else if (entry.name.toLowerCase().endsWith(".node")) {
      return true;
    }
  }
  return false;
}

/** The installed package a dependency name resolves to from `root`, by Node's own directory walk. */
async function installedDependency(
  root: string,
  name: string,
): Promise<Record<string, unknown> | undefined> {
  let directory = root;
  for (;;) {
    if (path.basename(directory) !== "node_modules") {
      const manifest = await readManifest(path.join(directory, "node_modules", ...name.split("/")));
      if (manifest) {
        return manifest;
      }
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      return undefined;
    }
    directory = parent;
  }
}

/**
 * Whether a bundled package is native or platform-specific, which an `any` package may never
 * contain (ADR 0049): it declares an operating system, CPU, or C library; it is built with node-gyp;
 * it ships a compiled `.node` addon; or one of its installed dependencies declares a platform, as
 * packages that load a per-platform binary do.
 */
export async function isNativeOrPlatformSpecific(bundled: BundledPackage): Promise<boolean> {
  const manifest = bundled.manifest;
  if (declaresPlatform(manifest) || manifest.gypfile === true) {
    return true;
  }
  if (await exists(path.join(bundled.root, "binding.gyp"))) {
    return true;
  }
  if (await containsCompiledAddon(bundled.root)) {
    return true;
  }
  for (const field of ["dependencies", "optionalDependencies"]) {
    const dependencies = manifest[field];
    if (!isRecord(dependencies)) {
      continue;
    }
    for (const name of Object.keys(dependencies)) {
      const dependency = await installedDependency(bundled.root, name);
      if (dependency && declaresPlatform(dependency)) {
        return true;
      }
    }
  }
  return false;
}
