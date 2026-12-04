// Reads a published release's metadata for the installer (ADR 0102 §4, slice S2a): whether the
// release is a draft or a prerelease, and its package-train manifest, checked for shape. The
// installer runs it in a digest-pinned Node container on the host's network, the same view `git` has:
//
//   node release-metadata.mjs <repository URL> <tag> [<CA file>]
//
// <repository URL> is https://<host>[:<port>]/<owner>/<repository>. It prints `name=value` lines:
//
//   draft=false  prerelease=true|false
//   manifest-sha256=<hex>  manifest-version=<version>  manifest-revision=<commit>
//   manifest-modified=false|true  manifest-packages=<count>
//
// and exits 0, or prints one sanitized line, `release-metadata: <CODE>`, and exits 1.
//
// Trust: HTTPS only, validated against the system's CAs or, when a CA file is given, that file's CAs
// alone; validation is never turned off. Releases are not independently signed: trust ends at the
// release server and its TLS (#204). It sends no credential, no cookie and nothing else, reads at most
// a bounded amount, gives up on a connection idle for 30 s and on a whole read that takes longer than
// 2 minutes, however its server paces it, follows a redirect only within the same origin, and never
// fetches a URL a response names: the manifest is downloaded from the release server's own download
// path.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import https from "node:https";

export const MANIFEST_NAME = "ekklesia-package-train.json";
export const LIMITS = Object.freeze({
  releaseBytes: 1024 * 1024,
  manifestBytes: 1024 * 1024,
  redirects: 3,
  /** A connection idle this long is abandoned. */
  timeoutMs: 30_000,
  /** The whole read, both requests and every redirect, must finish within this. */
  deadlineMs: 120_000,
});

export class ReleaseMetadataError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const SEGMENT = /^[A-Za-z0-9._-]{1,100}$/u;
const HOST = /^[A-Za-z0-9.-]{1,253}$/u;
const TAG = /^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$/u;
const HEX40 = /^[0-9a-f]{40}$/u;
const HEX64 = /^[0-9a-f]{64}$/u;

/** The repository URL, parsed and restricted: https, a host and optional port, owner and name. */
export function parseRepository(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ReleaseMetadataError("REPOSITORY_INVALID");
  }
  const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    !HOST.test(url.hostname.replace(/^\[|\]$/gu, "")) ||
    segments.length !== 2 ||
    !segments.every((segment) => SEGMENT.test(segment)) ||
    value.endsWith("/")
  ) {
    throw new ReleaseMetadataError("REPOSITORY_INVALID");
  }
  return Object.freeze({ origin: url.origin, owner: segments[0], name: segments[1] });
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The release API's answer for one tag: a published (non-draft) release that carries the manifest. */
export function validateRelease(body, tag) {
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
  const manifests = release.assets.filter(
    (asset) => isPlainObject(asset) && asset.name === MANIFEST_NAME,
  );
  if (manifests.length !== 1) throw new ReleaseMetadataError("MANIFEST_MISSING");
  return Object.freeze({ prerelease: release.prerelease });
}

/** The package-train manifest (docs/development/releases.md, "The release manifest"), by shape. */
export function validateManifest(bytes) {
  let manifest;
  try {
    manifest = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    throw new ReleaseMetadataError("MANIFEST_MALFORMED");
  }
  const packagesValid =
    isPlainObject(manifest) &&
    Array.isArray(manifest.packages) &&
    manifest.packages.length > 0 &&
    manifest.packages.every(
      (entry) =>
        isPlainObject(entry) &&
        typeof entry.file === "string" &&
        typeof entry.name === "string" &&
        typeof entry.integrity === "string" &&
        typeof entry.version === "string" &&
        typeof entry.sha256 === "string" &&
        HEX64.test(entry.sha256) &&
        entry.version === manifest.version,
    );
  if (
    !packagesValid ||
    manifest.packageTrain !== 1 ||
    typeof manifest.version !== "string" ||
    !TAG.test(`v${manifest.version}`) ||
    !isPlainObject(manifest.source) ||
    typeof manifest.source.modified !== "boolean" ||
    typeof manifest.source.revision !== "string" ||
    !HEX40.test(manifest.source.revision)
  ) {
    throw new ReleaseMetadataError("MANIFEST_MALFORMED");
  }
  return Object.freeze({
    modified: manifest.source.modified,
    packages: manifest.packages.length,
    revision: manifest.source.revision,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    version: manifest.version,
  });
}

/** GET within one origin: bounded, timed, redirects only within the origin, no credential. The
 * signal is the whole read's deadline; a request it ends is a `TIMEOUT`, whatever it was doing. */
function get(url, origin, limit, ca, signal, redirects = 0) {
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
          resolve(get(next.href, origin, limit, ca, signal, redirects + 1));
          return;
        }
        if (status === 404) {
          response.resume();
          reject(new ReleaseMetadataError("NOT_FOUND"));
          return;
        }
        if (status !== 200) {
          response.resume();
          reject(new ReleaseMetadataError("UNEXPECTED_STATUS"));
          return;
        }
        const chunks = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size > limit) {
            response.destroy();
            reject(new ReleaseMetadataError("TOO_LARGE"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => resolve(Buffer.concat(chunks)));
        response.on("error", () =>
          reject(new ReleaseMetadataError(signal.aborted ? "TIMEOUT" : "TRANSFER_FAILED")),
        );
        // A body cut short, by the deadline or otherwise, never counts as an answer.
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

/** `options.deadlineMs` shortens the whole read's deadline (tests); it never lengthens it. */
export async function readReleaseMetadata(repositoryUrl, tag, caFile, options = {}) {
  if (!TAG.test(tag)) throw new ReleaseMetadataError("TAG_INVALID");
  const repository = parseRepository(repositoryUrl);
  const ca = caFile ? readFileSync(caFile) : undefined;
  const signal = AbortSignal.timeout(
    Math.min(options.deadlineMs ?? LIMITS.deadlineMs, LIMITS.deadlineMs),
  );
  const base = `${repository.origin}`;
  const path = `${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}`;
  const releaseBody = await get(
    `${base}/api/v1/repos/${path}/releases/tags/${encodeURIComponent(tag)}`,
    repository.origin,
    LIMITS.releaseBytes,
    ca,
    signal,
  ).catch((error) => {
    throw error.code === "NOT_FOUND" ? new ReleaseMetadataError("RELEASE_NOT_FOUND") : error;
  });
  const release = validateRelease(releaseBody.toString("utf8"), tag);
  // The server's own download path, on the same origin: never a URL the response names.
  const manifestBytes = await get(
    `${base}/${path}/releases/download/${encodeURIComponent(tag)}/${MANIFEST_NAME}`,
    repository.origin,
    LIMITS.manifestBytes,
    ca,
    signal,
  ).catch((error) => {
    throw error.code === "NOT_FOUND" ? new ReleaseMetadataError("MANIFEST_MISSING") : error;
  });
  return Object.freeze({ release, manifest: validateManifest(manifestBytes) });
}

async function main(args) {
  if (args.length < 2 || args.length > 3) {
    console.error("release-metadata: USAGE");
    return 64;
  }
  try {
    const { release, manifest } = await readReleaseMetadata(args[0], args[1], args[2]);
    console.log(
      [
        "draft=false",
        `prerelease=${release.prerelease}`,
        `manifest-sha256=${manifest.sha256}`,
        `manifest-version=${manifest.version}`,
        `manifest-revision=${manifest.revision}`,
        `manifest-modified=${manifest.modified}`,
        `manifest-packages=${manifest.packages}`,
      ].join("\n"),
    );
    return 0;
  } catch (error) {
    console.error(
      `release-metadata: ${error instanceof ReleaseMetadataError ? error.code : "FAILED"}`,
    );
    return 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
