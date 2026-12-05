// Small, valid package release trains (ADR 0053) for the publication tool's tests: the nine public
// package names, with their real dependencies on each other, in npm tarballs built here.
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import {
  artifactDigests,
  PACKAGE_TRAIN_MANIFEST,
  type PackageTrainManifest,
  PUBLIC_PACKAGES,
  serializeManifest,
  tarballName,
} from "../scripts/package-release.ts";

/** A minimal npm tarball: gzip of a ustar archive holding the given files under `package/`. */
export function npmTarball(files: Record<string, string>): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, contents] of Object.entries(files)) {
    const body = Buffer.from(contents);
    const header = Buffer.alloc(512);
    header.write(`package/${name}`, 0, "utf8");
    header.write("0000644\0", 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("00000000000\0", 136);
    header.write("        ", 148);
    header.write("0", 156);
    header.write("ustar\0", 257);
    header.write("00", 263);
    let checksum = 0;
    for (const byte of header) checksum += byte;
    header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148);
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

export const TRAIN_DEPENDENCIES: Readonly<Record<string, readonly string[]>> = {
  "@ekklesia/contracts": [],
  "@ekklesia/design-tokens": [],
  "@ekklesia/module-database": ["@ekklesia/contracts"],
  "@ekklesia/module-pack": ["@ekklesia/contracts", "@ekklesia/module-ui-build"],
  "@ekklesia/module-sdk": ["@ekklesia/contracts"],
  "@ekklesia/module-ui-build": ["@ekklesia/contracts"],
  "@ekklesia/module-ui-sdk": [],
  "@ekklesia/typescript-config": [],
  "@ekklesia/ui": ["@ekklesia/design-tokens"],
};

export function packageJsonFor(name: string, version: string): Record<string, unknown> {
  return {
    dependencies: Object.fromEntries(
      (TRAIN_DEPENDENCIES[name] ?? []).map((dependency) => [dependency, version]),
    ),
    license: "AGPL-3.0-only",
    name,
    version,
    ...(name === "@ekklesia/module-pack"
      ? { bin: { "ekklesia-pack-module": "./bin/ekklesia-pack-module.mjs" } }
      : {}),
  };
}

export interface FixtureTrain {
  readonly version: string;
  readonly revision: string;
  /** Changes every tarball's bytes, for a train of the same version with other contents. */
  readonly variant?: string;
  readonly mutate?: (
    files: Map<string, Buffer>,
    manifest: PackageTrainManifest,
  ) => PackageTrainManifest;
}

/** Writes a whole, valid release directory into `directory`, which must exist. */
export async function writeReleaseDirectory(
  directory: string,
  options: FixtureTrain,
): Promise<string> {
  const { revision, version } = options;
  const files = new Map<string, Buffer>();
  for (const entry of PUBLIC_PACKAGES) {
    files.set(
      tarballName(entry.name, version),
      npmTarball({
        "package.json": JSON.stringify(packageJsonFor(entry.name, version)),
        LICENSE: `AGPL${options.variant === undefined ? "" : ` ${options.variant}`}\n`,
      }),
    );
  }
  let manifest: PackageTrainManifest = {
    packageTrain: 1,
    packages: PUBLIC_PACKAGES.map((entry) => {
      const file = tarballName(entry.name, version);
      const data = files.get(file) as Buffer;
      return {
        file,
        name: entry.name,
        role: entry.role,
        size: data.length,
        version,
        ...artifactDigests(data),
      };
    }),
    source: { modified: false, revision },
    version,
  };
  files.set(
    "SHA256SUMS",
    Buffer.from(
      [...manifest.packages]
        .sort((left, right) => (left.file < right.file ? -1 : 1))
        .map((entry) => `${entry.sha256}  ${entry.file}\n`)
        .join(""),
    ),
  );
  manifest = options.mutate ? options.mutate(files, manifest) : manifest;
  files.set(PACKAGE_TRAIN_MANIFEST, Buffer.from(serializeManifest(manifest)));
  for (const [file, data] of files) await writeFile(path.join(directory, file), data);
  return directory;
}
