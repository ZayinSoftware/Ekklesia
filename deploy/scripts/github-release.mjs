// Reads from GitHub's fixed release origins only (ADR 0108 §11). A download goes to
// https://github.com/<owner>/<repository>/releases/download/<tag>/<file>, follows at most one
// redirect, over HTTPS, to exactly objects.githubusercontent.com or
// release-assets.githubusercontent.com, and never sends a credential, a cookie or anything else of
// the caller's. Its size is limited while it streams, a connection idle for 30 s is abandoned, and
// the whole read must finish within its deadline, however the server paces it.
//
// Certificates are validated against Node's CAs or, when a CA file is given (the installer's
// RELEASE_CA_FILE, which its tests use to reach a fake GitHub under the real host names), that file's
// CAs alone. Validation is never turned off. Every failure is one sanitized code.

import https from "node:https";

export const GITHUB_ORIGIN = "https://github.com";
/** Where GitHub serves release assets from, after its one redirect. */
export const ASSET_HOSTS = Object.freeze([
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);
export const LIMITS = Object.freeze({
  /** A connection idle this long is abandoned. */
  idleMs: 30_000,
  /** A whole download, with its redirect, must finish within this. */
  deadlineMs: 300_000,
});

export class GitHubReleaseError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const SEGMENT = /^[A-Za-z0-9._-]{1,100}$/u;
const TAG = /^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$/u;
const FILE = /^[A-Za-z0-9._+-]{1,200}$/u;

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

/** The one URL a release asset is downloaded from. */
export function releaseDownloadUrl(repository, tag, file) {
  const { owner, name } = parseRepository(repository);
  if (!TAG.test(tag)) throw new GitHubReleaseError("TAG_INVALID");
  if (!FILE.test(file) || file.startsWith(".")) throw new GitHubReleaseError("FILE_INVALID");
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

function tlsCode(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  return /CERT|SELF_SIGNED|UNABLE_TO|ALTNAME|TLS|SSL/u.test(code)
    ? "TLS_VERIFICATION_FAILED"
    : "UNREACHABLE";
}

function request(url, { ca, limit, signal }) {
  return new Promise((resolve, reject) => {
    const outgoing = https.get(
      url,
      {
        agent: false,
        ca,
        headers: { accept: "application/octet-stream", "user-agent": "ekklesia-install" },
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
          reject(new GitHubReleaseError(status === 404 ? "NOT_FOUND" : "UNEXPECTED_STATUS"));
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
          chunks.push(chunk);
        });
        response.on("end", () => resolve({ body: Buffer.concat(chunks), status }));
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

/**
 * One release asset's bytes, at most `limit` of them. `ca` is a CA file's contents; `deadlineMs`
 * shortens the whole download's deadline (tests), and never lengthens it.
 */
export async function downloadReleaseAsset({ repository, tag, file, limit, ca, deadlineMs }) {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new GitHubReleaseError("LIMIT_INVALID");
  const url = releaseDownloadUrl(repository, tag, file);
  const signal = AbortSignal.timeout(Math.min(deadlineMs ?? LIMITS.deadlineMs, LIMITS.deadlineMs));
  const first = await request(url, { ca, limit, signal });
  if (first.body !== undefined) return first.body;
  const target = assetRedirect(first.location, url);
  const second = await request(target.href, { ca, limit, signal });
  if (second.body === undefined) throw new GitHubReleaseError("REDIRECT_REFUSED");
  return second.body;
}
