import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  AuthorizationError,
  ensureVerifier,
  fetchRelease,
  sha256,
  signerOf,
} from "../deploy/scripts/release-authorization.mjs";
import type { ReleaseObject } from "./release-github.ts";
import type { ModuleReleaseVerification, ModuleReleaseVerifier } from "./release-module-ranges.ts";

/**
 * The module-ranges gate's verifier (R3b; ADR 0108 §12, §18, §19 requirement 2). A first-party
 * module's GitHub release counts only once its release authorization verifies with the pinned
 * verifier, by the module's own repository's identity and required checks, exactly as an installer
 * verifies it: read from GitHub's fixed origins (§11), published and immutable, its Module Package
 * covered at the SHA-256 that was read. The compatibility ranges are then read from the module
 * manifest inside those verified bytes, never from release metadata. Anything else is unverified,
 * with a reason, and the gate stops.
 *
 * The verifier is fetched once, from the GitHub CLI's own release, and checked against its pin
 * before each use; Sigstore's trust root starts from the one the pinned verifier embeds and is
 * renewed only through Sigstore's TUF repository. Both live in `directory`, which is the run's own.
 */

/** The module manifest's path inside a Module Package (ADR 0049): `<module id>/ekklesia.module.json`. */
const MODULE_MANIFEST = "ekklesia.module.json";
const MODULE_MANIFEST_LIMIT = 1024 * 1024;
const MODULE_ID = "[a-z][a-z0-9]*(?:-[a-z0-9]+)*";
/** `any`, or a native `<platform>-<arch>[-<libc>]` target (packages/module-pack/src/native.ts). */
const TARGET = "any|[a-z0-9]+-[a-z0-9]+(?:-[a-z0-9]+)?";

/** The parts of the pinned verifier the gate uses; a test passes the harness's copy. */
export interface PinnedVerifierParts {
  readonly ensureVerifier: typeof ensureVerifier;
  readonly fetchRelease: typeof fetchRelease;
}

export interface ModulePackageName {
  readonly file: string;
  readonly id: string;
  readonly target: string;
}

/** The Module Packages of `version` among `names`: `<id>-<version>-<target>.tar.gz`. */
export function modulePackages(names: readonly string[], version: string): ModulePackageName[] {
  const escaped = version.replace(/[.+]/gu, (character) => `\\${character}`);
  const pattern = new RegExp(`^(${MODULE_ID})-${escaped}-(${TARGET})\\.tar\\.gz$`, "u");
  return names.flatMap((file) => {
    const match = pattern.exec(file);
    return match === null ? [] : [{ file, id: match[1] as string, target: match[2] as string }];
  });
}

/** An error, as a fixed code and the verifier's fixed reasons: never a path or a raw message. */
function reasonOf(error: unknown): string {
  if (error instanceof AuthorizationError) {
    return [error.code, ...error.problems].join(": ");
  }
  return "the verification failed";
}

/** `<id>/ekklesia.module.json` from a gzipped tar file, by the system's tar, bounded. */
function moduleManifestOf(file: string, id: string): Promise<Buffer | undefined> {
  return new Promise((resolve) => {
    const child = spawn("tar", ["-xzOf", file, "--", `${id}/${MODULE_MANIFEST}`], {
      env: { LC_ALL: "C", PATH: "/usr/bin:/bin" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let overflow = false;
    const timer = setTimeout(() => {
      overflow = true;
      child.kill("SIGKILL");
    }, 120_000);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MODULE_MANIFEST_LIMIT) {
        overflow = true;
        child.kill("SIGKILL");
        return;
      }
      chunks.push(chunk);
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(code === 0 && !overflow && size > 0 ? Buffer.concat(chunks) : undefined);
    });
  });
}

/**
 * A verifier for the gate, keeping the pinned verifier, Sigstore's trust state and each release's
 * files in `directory`: a private directory of this run's own, which the caller removes.
 */
export function pinnedModuleVerifier(options: {
  readonly directory: string;
  readonly parts?: PinnedVerifierParts;
}): ModuleReleaseVerifier {
  const parts = options.parts ?? { ensureVerifier, fetchRelease };
  const verifierDirectory = path.join(options.directory, "verifier");
  const trustState = path.join(options.directory, "trust");
  let archive: Promise<string> | undefined;
  const obtainVerifier = () => {
    archive ??= (async () => {
      await mkdir(verifierDirectory, { mode: 0o700, recursive: true });
      await mkdir(trustState, { mode: 0o700, recursive: true });
      const pinned = await parts.ensureVerifier(verifierDirectory);
      return path.join(verifierDirectory, pinned.file);
    })();
    return archive;
  };
  let releases = 0;

  return async (repository: string, release: ReleaseObject): Promise<ModuleReleaseVerification> => {
    const unverified = (reason: string): ModuleReleaseVerification => ({
      reason,
      verified: false,
    });
    const version = release.tag_name.slice(1);
    try {
      signerOf(repository);
    } catch {
      return unverified(
        `${repository} is not a repository whose release authorization this release can verify`,
      );
    }
    const candidates = modulePackages(
      release.assets.map((asset) => asset.name),
      version,
    );
    const [named] = candidates;
    if (candidates.length !== 1 || named === undefined) {
      return unverified("its release does not hold exactly one Module Package of its version");
    }
    let verifierArchive: string;
    try {
      verifierArchive = await obtainVerifier();
    } catch (error) {
      archive = undefined;
      return unverified(`the pinned verifier could not be obtained (${reasonOf(error)})`);
    }
    releases += 1;
    const out = path.join(options.directory, `release-${releases}`);
    await mkdir(out, { mode: 0o700 });
    try {
      let verified: Awaited<ReturnType<typeof fetchRelease>>;
      try {
        verified = await parts.fetchRelease({
          assets: [named.file],
          out,
          repository,
          trustState,
          verifierArchive,
          version,
        });
      } catch (error) {
        return unverified(reasonOf(error));
      }
      if (verified.repository !== repository || verified.version !== version) {
        return unverified("its verified release is another repository's or version's");
      }
      // The package's bytes, read once and used only at the SHA-256 they were verified at.
      const digest = verified.assets.find((asset) => asset.name === named.file)?.sha256;
      const bytes = await readFile(path.join(out, named.file)).catch(() => undefined);
      if (digest === undefined || bytes === undefined || sha256(bytes) !== digest) {
        return unverified("its Module Package is not the one its authorization covers");
      }
      const copy = path.join(out, `verified-${releases}.tar.gz`);
      await writeFile(copy, bytes, { flag: "wx", mode: 0o400 });
      const manifestBytes = await moduleManifestOf(copy, named.id);
      if (manifestBytes === undefined) {
        return unverified(`its Module Package holds no readable ${named.id}/${MODULE_MANIFEST}`);
      }
      let manifest: unknown;
      try {
        manifest = JSON.parse(manifestBytes.toString("utf8"));
      } catch {
        return unverified(`its Module Package's ${MODULE_MANIFEST} is not JSON`);
      }
      if (
        typeof manifest !== "object" ||
        manifest === null ||
        (manifest as { id?: unknown }).id !== named.id
      ) {
        return unverified(`its Module Package's ${MODULE_MANIFEST} is not module ${named.id}'s`);
      }
      return { manifest, manifestSha256: sha256(manifestBytes), verified: true };
    } finally {
      await rm(out, { force: true, recursive: true });
    }
  };
}
