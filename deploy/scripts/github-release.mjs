// Reads from GitHub's fixed release origins only (ADR 0108 §11).
//
// - A release is read only from https://api.github.com/repos/<owner>/<repository>/releases/tags/<tag>,
//   anonymously, with no redirect: a renamed or moved repository is refused, never followed.
// - An asset is downloaded only from https://github.com/<owner>/<repository>/releases/download/<tag>/<file>,
//   following at most one redirect, over HTTPS, to exactly objects.githubusercontent.com or
//   release-assets.githubusercontent.com.
// - Nothing sends a credential, a cookie or anything else of the caller's. Sizes are limited while
//   the bytes stream, a connection idle for 30 s is abandoned, and a whole read must finish within its
//   deadline, however the server paces it.
//
// Certificates are validated against Node's CAs or, when a CA file is given (the installer's
// RELEASE_CA_FILE, which its tests use to reach a fake GitHub under the real host names), that file's
// CAs alone. Validation is never turned off. Every failure is one sanitized code.

import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import https from "node:https";

export const API_ORIGIN = "https://api.github.com";
export const GITHUB_ORIGIN = "https://github.com";
/** Where GitHub serves release assets from, after its one redirect. */
export const ASSET_HOSTS = Object.freeze([
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);
export const LIMITS = Object.freeze({
  /** A release as the API states it. */
  releaseBytes: 1024 * 1024,
  /** A connection idle this long is abandoned. */
  idleMs: 30_000,
  /** A whole read, with its redirect, must finish within this. */
  deadlineMs: 300_000,
});

export class GitHubReleaseError extends Error {
  /** `asset`: the asset concerned, one of the caller's own names. */
  constructor(code, asset) {
    super(code);
    this.code = code;
    this.asset = asset;
  }
}

const SEGMENT = /^[A-Za-z0-9._-]{1,100}$/u;
const TAG = /^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$/u;
const FILE = /^[A-Za-z0-9._+-]{1,200}$/u;
const DIGEST = /^sha256:([0-9a-f]{64})$/u;
const USER_AGENT = "ekklesia-install";

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** `<owner>/<repository>`, as GitHub names it: nothing else, and never a URL of another host. */
export function parseRepository(value) {
  const parts = typeof value === "string" ? value.split("/") : [];
  if (
    parts.length !== 2 ||
    !parts.every((part) => SEGMENT.test(part) && part !== "." && part !== "..")
  ) {
    throw new GitHubReleaseError("REPOSITORY_INVALID");
  }
  return Object.freeze({ owner: parts[0], name: parts[1] });
}

function checkTag(tag) {
  if (typeof tag !== "string" || !TAG.test(tag)) throw new GitHubReleaseError("TAG_INVALID");
}

function checkFile(file) {
  if (typeof file !== "string" || !FILE.test(file) || file.startsWith(".")) {
    throw new GitHubReleaseError("FILE_INVALID");
  }
}

/** The one URL a release is read from. */
export function releaseApiUrl(repository, tag) {
  const { owner, name } = parseRepository(repository);
  checkTag(tag);
  return `${API_ORIGIN}/repos/${owner}/${name}/releases/tags/${tag}`;
}

/** The one URL a release asset is downloaded from. */
export function releaseDownloadUrl(repository, tag, file) {
  const { owner, name } = parseRepository(repository);
  checkTag(tag);
  checkFile(file);
  return `${GITHUB_ORIGIN}/${owner}/${name}/releases/download/${tag}/${file}`;
}

/** The redirect GitHub may answer a download with: HTTPS to one of its asset hosts, nothing else. */
export function assetRedirect(location, from) {
  let target;
  try {
    target = new URL(location, from);
  } catch {
    throw new GitHubReleaseError("REDIRECT_REFUSED");
  }
  if (
    target.protocol !== "https:" ||
    target.username !== "" ||
    target.password !== "" ||
    target.port !== "" ||
    !ASSET_HOSTS.includes(target.hostname)
  ) {
    throw new GitHubReleaseError("REDIRECT_REFUSED");
  }
  return target;
}

/**
 * A release as GitHub's API states it, judged: the requested tag, published (never a draft),
 * immutable, and each wanted asset (`{ name, limit }`) listed exactly once, uploaded, with a SHA-256
 * digest and a size within its limit. Returns each wanted asset's `{ sha256, size }` by name.
 *
 * GitHub's pre-release flag is not read: whether a release is a pre-release comes only from its
 * signed release manifest (ADR 0108 §19, requirement 1). A release that is not yet immutable, as
 * right after it was published, is refused, never waited for.
 */
export function validateRelease(body, tag, wanted) {
  let release;
  try {
    release = JSON.parse(body);
  } catch {
    throw new GitHubReleaseError("RELEASE_MALFORMED");
  }
  if (
    !isRecord(release) ||
    release.tag_name !== tag ||
    typeof release.draft !== "boolean" ||
    !Array.isArray(release.assets)
  ) {
    throw new GitHubReleaseError("RELEASE_MALFORMED");
  }
  if (release.draft) throw new GitHubReleaseError("RELEASE_IS_DRAFT");
  if (release.immutable !== true) throw new GitHubReleaseError("RELEASE_NOT_IMMUTABLE");
  const found = new Map();
  for (const { name, limit } of wanted) {
    checkFile(name);
    const entries = release.assets.filter((asset) => isRecord(asset) && asset.name === name);
    if (entries.length === 0) throw new GitHubReleaseError("ASSET_MISSING", name);
    if (entries.length > 1) throw new GitHubReleaseError("ASSET_DUPLICATED", name);
    const asset = entries[0];
    if (asset.state !== "uploaded") throw new GitHubReleaseError("ASSET_INCOMPLETE", name);
    const digest = typeof asset.digest === "string" ? DIGEST.exec(asset.digest) : null;
    if (digest === null) throw new GitHubReleaseError("ASSET_UNDIGESTED", name);
    if (!Number.isSafeInteger(asset.size) || asset.size < 0) {
      throw new GitHubReleaseError("RELEASE_MALFORMED", name);
    }
    if (asset.size > limit) throw new GitHubReleaseError("TOO_LARGE", name);
    found.set(name, Object.freeze({ sha256: digest[1], size: asset.size }));
  }
  return found;
}

function tlsCode(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  return /CERT|SELF_SIGNED|UNABLE_TO|ALTNAME|TLS|SSL/u.test(code)
    ? "TLS_VERIFICATION_FAILED"
    : "UNREACHABLE";
}

function statusCode(status, headers) {
  if (status === 404) return "NOT_FOUND";
  if ((status === 403 || status === 429) && headers["x-ratelimit-remaining"] === "0") {
    return "RATE_LIMITED";
  }
  return "UNEXPECTED_STATUS";
}

/**
 * One GET. A redirect is returned, never followed. A body goes to `sink` (a writable: its `write`
 * returns false when it is behind, and it emits `drain`), or is returned, at most `limit` bytes.
 */
function request(url, { accept, ca, limit, signal, sink }) {
  return new Promise((resolve, reject) => {
    const outgoing = https.get(
      url,
      {
        agent: false,
        ca,
        headers: { accept: accept, "user-agent": USER_AGENT },
        signal,
        timeout: LIMITS.idleMs,
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          response.resume();
          resolve({ location: response.headers.location ?? "", status });
          return;
        }
        if (status !== 200) {
          response.resume();
          reject(new GitHubReleaseError(statusCode(status, response.headers)));
          return;
        }
        const declared = Number(response.headers["content-length"] ?? "0");
        if (declared > limit) {
          response.destroy();
          reject(new GitHubReleaseError("TOO_LARGE"));
          return;
        }
        const chunks = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size > limit) {
            response.destroy();
            reject(new GitHubReleaseError("TOO_LARGE"));
            return;
          }
          if (sink === undefined) {
            chunks.push(chunk);
          } else if (!sink.write(chunk)) {
            // Never more in memory than the writer is behind by.
            response.pause();
            sink.once("drain", () => response.resume());
          }
        });
        response.on("end", () =>
          resolve({ body: sink === undefined ? Buffer.concat(chunks) : undefined, size, status }),
        );
        response.on("error", () =>
          reject(new GitHubReleaseError(signal.aborted ? "TIMEOUT" : "TRANSFER_FAILED")),
        );
        // A body cut short, by the deadline or otherwise, never counts as an answer.
        response.on("close", () => {
          if (!response.complete) {
            reject(new GitHubReleaseError(signal.aborted ? "TIMEOUT" : "TRANSFER_FAILED"));
          }
        });
      },
    );
    outgoing.on("timeout", () => outgoing.destroy(new GitHubReleaseError("TIMEOUT")));
    outgoing.on("error", (error) =>
      reject(
        error instanceof GitHubReleaseError
          ? error
          : new GitHubReleaseError(signal.aborted ? "TIMEOUT" : tlsCode(error)),
      ),
    );
  });
}

const deadline = (deadlineMs) =>
  AbortSignal.timeout(Math.min(deadlineMs ?? LIMITS.deadlineMs, LIMITS.deadlineMs));

/**
 * The release `tag` of `repository`, read from the API and judged by `validateRelease`. `ca` is a CA
 * file's contents; `deadlineMs` shortens the read's deadline (tests), and never lengthens it.
 */
export async function readRelease({ repository, tag, wanted, ca, deadlineMs }) {
  const url = releaseApiUrl(repository, tag);
  let answer;
  try {
    answer = await request(url, {
      accept: "application/vnd.github+json",
      ca,
      limit: LIMITS.releaseBytes,
      signal: deadline(deadlineMs),
    });
  } catch (error) {
    if (error instanceof GitHubReleaseError && error.code === "NOT_FOUND") {
      throw new GitHubReleaseError("RELEASE_NOT_FOUND");
    }
    throw error;
  }
  // A renamed, transferred or moved repository answers with a redirect: never followed.
  if (answer.body === undefined) throw new GitHubReleaseError("REDIRECT_REFUSED");
  return validateRelease(answer.body.toString("utf8"), tag, wanted);
}

/** Downloads one asset: from its download path, through at most GitHub's one redirect. */
async function download(options, sink) {
  const { repository, tag, file, limit, ca, deadlineMs } = options;
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new GitHubReleaseError("LIMIT_INVALID");
  const url = releaseDownloadUrl(repository, tag, file);
  const signal = deadline(deadlineMs);
  const fetchOptions = { accept: "application/octet-stream", ca, limit, signal, sink };
  const first = await request(url, fetchOptions);
  if (first.location === undefined) return first;
  const target = assetRedirect(first.location, url);
  const second = await request(target.href, fetchOptions);
  if (second.location !== undefined) throw new GitHubReleaseError("REDIRECT_REFUSED");
  return second;
}

/**
 * One release asset's bytes, at most `limit` of them, in memory. `ca` is a CA file's contents;
 * `deadlineMs` shortens the whole download's deadline (tests), and never lengthens it.
 */
export async function downloadReleaseAsset(options) {
  return (await download(options)).body;
}

/**
 * One release asset, streamed to a new file at `path` (never one that exists), at most `limit`
 * bytes, never more of it in memory than the disk is behind by. Returns its `{ sha256, size }`. On
 * any failure the caller removes what was written.
 */
export async function saveReleaseAsset({ path, ...options }) {
  const hash = createHash("sha256");
  const file = createWriteStream(path, { flags: "wx", mode: 0o644 });
  let failed = false;
  file.on("error", () => {
    failed = true;
  });
  await new Promise((resolve, reject) => {
    file.once("open", resolve);
    file.once("error", () => reject(new GitHubReleaseError("WRITE_FAILED")));
  });
  const sink = {
    once: (event, listener) => file.once(event, listener),
    write: (chunk) => {
      hash.update(chunk);
      return file.write(chunk);
    },
  };
  try {
    const { size } = await download(options, sink);
    await new Promise((resolve, reject) => {
      file.end((error) =>
        error || failed ? reject(new GitHubReleaseError("WRITE_FAILED")) : resolve(),
      );
    });
    return Object.freeze({ sha256: hash.digest("hex"), size });
  } catch (error) {
    file.destroy();
    throw error;
  }
}
