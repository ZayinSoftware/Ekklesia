// Fetches a first-party Module Package for the installer (ADR 0102 §8, slice S2b), from the module's
// own release, in the same digest-pinned Node container as release-metadata.mjs:
//
//   node module-package.mjs metadata <repository URL> <tag> <package file> [<CA file>]
//   node module-package.mjs download <repository URL> <tag> <package file> [<CA file>]
//
// `metadata` prints `draft=false` and `prerelease=true|false` for a published release that carries the
// package. `download` writes the package's bytes to standard output, and nothing else. Either prints
// one sanitized line, `module-package: <CODE>`, and exits 1 on any failure.
//
// It judges nothing about the package itself: the installer checks its SHA-256 against the operator's
// pin before anything opens it, and the image's own verifier does the rest (ADR 0049). Trust: HTTPS
// only, validated against the system's CAs or, given a CA file, that file's CAs alone. It sends no
// credential, follows a redirect only within the same origin, reads at most the package format's
// compressed limit, and gives up on a connection idle for 30 s and on a whole read longer than the
// deadline, however the server paces it.

import { readFileSync } from "node:fs";
import https from "node:https";
import {
  LIMITS as RELEASE_LIMITS,
  parseRepository,
  ReleaseMetadataError,
} from "./release-metadata.mjs";

export const LIMITS = Object.freeze({
  releaseBytes: RELEASE_LIMITS.releaseBytes,
  // The Module Package format's compressed limit (core/src/modules/module-package-archive.ts).
  packageBytes: 256 * 1024 * 1024,
  redirects: RELEASE_LIMITS.redirects,
  timeoutMs: RELEASE_LIMITS.timeoutMs,
  /** Metadata and download each: a package is up to 256 MiB. */
  deadlineMs: 15 * 60 * 1000,
});

const TAG = /^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$/u;
const PACKAGE_FILE =
  /^[a-z][a-z0-9-]{0,63}-[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?-[a-z0-9][a-z0-9-]{0,63}\.tar\.gz$/u;

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The release API's answer for one tag: published (not a draft), carrying exactly one such package. */
export function validateModuleRelease(body, tag, packageFile) {
  let release;
  try {
    release = JSON.parse(body);
  } catch {
    throw new ReleaseMetadataError("RELEASE_MALFORMED");
  }
  if (
    !isPlainObject(release) ||
    typeof release.draft !== "boolean" ||
    typeof release.prerelease !== "boolean" ||
    release.tag_name !== tag ||
    !Array.isArray(release.assets)
  ) {
    throw new ReleaseMetadataError("RELEASE_MALFORMED");
  }
  if (release.draft) throw new ReleaseMetadataError("RELEASE_IS_DRAFT");
  const packages = release.assets.filter(
    (asset) => isPlainObject(asset) && asset.name === packageFile,
  );
  if (packages.length !== 1) throw new ReleaseMetadataError("PACKAGE_MISSING");
  return Object.freeze({ prerelease: release.prerelease });
}

/**
 * GET within one origin, the body written to `out` (a writable: its `write` returns false when the
 * reader is behind, and it emits `drain`), at most `limit` bytes, no credential, redirects only within
 * the origin. The signal is the deadline.
 */
function stream(url, origin, limit, ca, signal, out, redirects = 0) {
  return new Promise((resolve, reject) => {
    const request = https.get(
      url,
      {
        ca,
        headers: {
          accept: "application/json, application/octet-stream",
          "user-agent": "ekklesia-install",
        },
        signal,
        timeout: LIMITS.timeoutMs,
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400 && response.headers.location) {
          response.resume();
          let next;
          try {
            next = new URL(response.headers.location, url);
          } catch {
            reject(new ReleaseMetadataError("REDIRECT_REFUSED"));
            return;
          }
          if (next.origin !== origin || redirects >= LIMITS.redirects) {
            reject(new ReleaseMetadataError("REDIRECT_REFUSED"));
            return;
          }
          resolve(stream(next.href, origin, limit, ca, signal, out, redirects + 1));
          return;
        }
        if (status !== 200) {
          response.resume();
          reject(new ReleaseMetadataError(status === 404 ? "NOT_FOUND" : "UNEXPECTED_STATUS"));
          return;
        }
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size > limit) {
            response.destroy();
            reject(new ReleaseMetadataError("TOO_LARGE"));
            return;
          }
          // Never more in memory than the reader is behind by: wait for it to drain.
          if (!out.write(chunk)) {
            response.pause();
            out.once("drain", () => response.resume());
          }
        });
        response.on("end", () => resolve(size));
        response.on("error", () =>
          reject(new ReleaseMetadataError(signal.aborted ? "TIMEOUT" : "TRANSFER_FAILED")),
        );
        response.on("close", () => {
          if (!response.complete) {
            reject(new ReleaseMetadataError(signal.aborted ? "TIMEOUT" : "TRANSFER_FAILED"));
          }
        });
      },
    );
    request.on("timeout", () => request.destroy(new ReleaseMetadataError("TIMEOUT")));
    request.on("error", (error) =>
      reject(
        error instanceof ReleaseMetadataError
          ? error
          : new ReleaseMetadataError(signal.aborted ? "TIMEOUT" : tlsCode(error)),
      ),
    );
  });
}

function tlsCode(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  return /CERT|SELF_SIGNED|UNABLE_TO|ALTNAME|TLS|SSL/u.test(code)
    ? "TLS_VERIFICATION_FAILED"
    : "UNREACHABLE";
}

function target(repositoryUrl, tag, packageFile, caFile, deadlineMs) {
  if (!TAG.test(tag)) throw new ReleaseMetadataError("TAG_INVALID");
  if (!PACKAGE_FILE.test(packageFile)) throw new ReleaseMetadataError("PACKAGE_NAME_INVALID");
  const repository = parseRepository(repositoryUrl);
  const path = `${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}`;
  return {
    ca: caFile ? readFileSync(caFile) : undefined,
    origin: repository.origin,
    path,
    signal: AbortSignal.timeout(Math.min(deadlineMs ?? LIMITS.deadlineMs, LIMITS.deadlineMs)),
  };
}

/** Whether the module's release v<version> is published, carries the package, and is a prerelease. */
export async function readModuleRelease(repositoryUrl, tag, packageFile, caFile, options = {}) {
  const { ca, origin, path, signal } = target(
    repositoryUrl,
    tag,
    packageFile,
    caFile,
    options.deadlineMs,
  );
  const chunks = [];
  const collect = { write: (chunk) => chunks.push(chunk) > 0, once: () => undefined };
  await stream(
    `${origin}/api/v1/repos/${path}/releases/tags/${encodeURIComponent(tag)}`,
    origin,
    LIMITS.releaseBytes,
    ca,
    signal,
    collect,
  ).catch((error) => {
    throw error.code === "NOT_FOUND" ? new ReleaseMetadataError("RELEASE_NOT_FOUND") : error;
  });
  return validateModuleRelease(Buffer.concat(chunks).toString("utf8"), tag, packageFile);
}

/** The package's bytes, to `out`, from the server's own download path: never a URL a response names. */
export async function downloadModulePackage(
  repositoryUrl,
  tag,
  packageFile,
  caFile,
  out,
  options = {},
) {
  const { ca, origin, path, signal } = target(
    repositoryUrl,
    tag,
    packageFile,
    caFile,
    options.deadlineMs,
  );
  return stream(
    `${origin}/${path}/releases/download/${encodeURIComponent(tag)}/${packageFile}`,
    origin,
    LIMITS.packageBytes,
    ca,
    signal,
    out,
  ).catch((error) => {
    throw error.code === "NOT_FOUND" ? new ReleaseMetadataError("PACKAGE_MISSING") : error;
  });
}

async function main(args) {
  const [mode, repository, tag, packageFile, caFile, ...rest] = args;
  if (!["metadata", "download"].includes(mode ?? "") || !packageFile || rest.length > 0) {
    console.error("module-package: USAGE");
    return 64;
  }
  try {
    if (mode === "metadata") {
      const release = await readModuleRelease(repository, tag, packageFile, caFile);
      console.log(`draft=false\nprerelease=${release.prerelease}`);
    } else {
      await downloadModulePackage(repository, tag, packageFile, caFile, process.stdout);
    }
    return 0;
  } catch (error) {
    console.error(
      `module-package: ${error instanceof ReleaseMetadataError ? error.code : "FAILED"}`,
    );
    return 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
