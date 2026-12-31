// Git for the fake GitHub: bare repositories on disk, the ref operations its REST API performs, and
// Git's own smart HTTP server (`git http-backend`) behind the fake's web host, so clients clone, fetch
// and push with the real Git protocol. A push reaches the fake's rules through a pre-receive hook
// (pre-receive.ts), exactly where GitHub refuses one. TEST-ONLY.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOOK_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "pre-receive.ts");

function git(gitDir: string, args: readonly string[], input?: string): string {
  return execFileSync("git", ["--git-dir", gitDir, ...args], {
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    ...(input === undefined ? {} : { input }),
  }).trim();
}

/** Creates an empty bare repository that accepts pushes over HTTP and asks the fake's hook first. */
export function initBareRepository(gitDir: string, defaultBranch: string): void {
  mkdirSync(gitDir, { recursive: true });
  execFileSync("git", ["init", "--quiet", "--bare", `--initial-branch=${defaultBranch}`, gitDir]);
  git(gitDir, ["config", "http.receivepack", "true"]);
  git(gitDir, ["config", "receive.denyNonFastForwards", "false"]);
  // Partial clones, as GitHub serves them: a client may fetch commits without their trees.
  git(gitDir, ["config", "uploadpack.allowFilter", "true"]);
  const hook = path.join(gitDir, "hooks", "pre-receive");
  writeFileSync(hook, '#!/bin/sh\nexec "$FAKE_GITHUB_NODE" "$FAKE_GITHUB_HOOK_SCRIPT"\n');
  chmodSync(hook, 0o755);
}

/** The commit `revision` names, or undefined when it names none. */
export function resolveCommit(gitDir: string, revision: string): string | undefined {
  try {
    return git(gitDir, ["rev-parse", "--verify", "--quiet", `${revision}^{commit}`]);
  } catch {
    return undefined;
  }
}

/** The object a full ref points at, or undefined. */
export function refTarget(gitDir: string, ref: string): string | undefined {
  try {
    return git(gitDir, ["rev-parse", "--verify", "--quiet", ref]);
  } catch {
    return undefined;
  }
}

export function listRefs(gitDir: string, prefix: string): Array<{ ref: string; sha: string }> {
  const output = git(gitDir, ["for-each-ref", "--format=%(refname) %(objectname)", prefix]);
  return output === ""
    ? []
    : output.split("\n").map((line) => {
        const [ref, sha] = line.split(" ");
        return { ref: ref as string, sha: sha as string };
      });
}

export function isAncestor(gitDir: string, ancestor: string, descendant: string): boolean {
  try {
    git(gitDir, ["merge-base", "--is-ancestor", ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
}

/** How many commits each side has that the other lacks, or undefined when either is unknown. */
export function divergence(
  gitDir: string,
  base: string,
  head: string,
): { ahead: number; behind: number } | undefined {
  try {
    const [behind, ahead] = git(gitDir, [
      "rev-list",
      "--left-right",
      "--count",
      `${base}...${head}`,
    ])
      .trim()
      .split(/\s+/u)
      .map(Number);
    if (behind === undefined || ahead === undefined || Number.isNaN(behind + ahead))
      return undefined;
    return { ahead, behind };
  } catch {
    return undefined;
  }
}

export function writeRef(gitDir: string, ref: string, sha: string): void {
  git(gitDir, ["update-ref", ref, sha]);
}

export function deleteRef(gitDir: string, ref: string): void {
  git(gitDir, ["update-ref", "-d", ref]);
}

export interface GitHttpRequest {
  readonly projectRoot: string;
  /** `/<owner>/<name>.git/<service path>` under the project root. */
  readonly pathInfo: string;
  readonly query: string;
  /** Set when the request authenticated: Git enables receive-pack only for a named user. */
  readonly remoteUser: string | undefined;
  /** Passed through to the pre-receive hook. */
  readonly hookEnvironment: Readonly<Record<string, string>>;
}

/** Serves one smart HTTP request through `git http-backend` (a CGI program). */
export function serveGitHttp(
  request: IncomingMessage,
  response: ServerResponse,
  options: GitHttpRequest,
): Promise<void> {
  const environment: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    GIT_PROJECT_ROOT: options.projectRoot,
    GIT_HTTP_EXPORT_ALL: "1",
    PATH_INFO: options.pathInfo,
    QUERY_STRING: options.query,
    REQUEST_METHOD: request.method ?? "GET",
    CONTENT_TYPE: request.headers["content-type"] ?? "",
    REMOTE_ADDR: request.socket.remoteAddress ?? "127.0.0.1",
    FAKE_GITHUB_NODE: process.execPath,
    FAKE_GITHUB_HOOK_SCRIPT: HOOK_SCRIPT,
    ...options.hookEnvironment,
  };
  if (options.remoteUser !== undefined) environment.REMOTE_USER = options.remoteUser;
  const encoding = request.headers["content-encoding"];
  if (typeof encoding === "string") environment.HTTP_CONTENT_ENCODING = encoding;
  const protocol = request.headers["git-protocol"];
  if (typeof protocol === "string") environment.GIT_PROTOCOL = protocol;
  const length = request.headers["content-length"];
  if (typeof length === "string") environment.CONTENT_LENGTH = length;

  return new Promise((resolve) => {
    const child = spawn("git", ["http-backend"], {
      env: environment,
      stdio: ["pipe", "pipe", "pipe"],
    });
    request.pipe(child.stdin);
    let head = Buffer.alloc(0);
    let headersDone = false;
    child.stdout.on("data", (chunk: Buffer) => {
      if (headersDone) {
        response.write(chunk);
        return;
      }
      head = Buffer.concat([head, chunk]);
      const separator =
        head.indexOf("\r\n\r\n") >= 0 ? "\r\n\r\n" : head.indexOf("\n\n") >= 0 ? "\n\n" : undefined;
      if (separator === undefined) return;
      const end = head.indexOf(separator);
      const lines = head.subarray(0, end).toString("latin1").split(/\r?\n/);
      let status = 200;
      for (const line of lines) {
        const colon = line.indexOf(":");
        if (colon < 0) continue;
        const name = line.slice(0, colon).trim();
        const value = line.slice(colon + 1).trim();
        if (name.toLowerCase() === "status") status = Number.parseInt(value, 10);
        else response.setHeader(name, value);
      }
      response.writeHead(status);
      headersDone = true;
      const rest = head.subarray(end + separator.length);
      if (rest.length > 0) response.write(rest);
    });
    child.on("close", () => {
      if (!headersDone) response.writeHead(500).end();
      else response.end();
      resolve();
    });
    child.on("error", () => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
      resolve();
    });
  });
}

/** `commit`, `tag`, `tree` or `blob`, or undefined when `sha` names no object. */
export function objectType(gitDir: string, sha: string): string | undefined {
  try {
    return git(gitDir, ["cat-file", "-t", sha]);
  } catch {
    return undefined;
  }
}

export interface CommitObject {
  readonly tree: string;
  readonly parents: readonly string[];
  readonly message: string;
}

/** A commit's tree, parents and message, or undefined when `sha` is not a commit. */
export function readCommit(gitDir: string, sha: string): CommitObject | undefined {
  if (objectType(gitDir, sha) !== "commit") return undefined;
  const text = git(gitDir, ["cat-file", "commit", sha]);
  const split = text.indexOf("\n\n");
  const header = (split < 0 ? text : text.slice(0, split)).split("\n");
  return {
    tree: (header.find((line) => line.startsWith("tree ")) ?? "").slice(5),
    parents: header.filter((line) => line.startsWith("parent ")).map((line) => line.slice(7)),
    message: split < 0 ? "" : text.slice(split + 2),
  };
}

export interface TagObject {
  readonly object: string;
  readonly type: string;
  readonly tag: string;
  readonly tagger: string;
  readonly message: string;
}

/** Writes an annotated tag object (not a ref) and returns its sha. Git validates it (`mktag`). */
export function writeTagObject(
  gitDir: string,
  tag: Omit<TagObject, "tagger"> & { tagger: string },
): string {
  const content = `object ${tag.object}\ntype ${tag.type}\ntag ${tag.tag}\ntagger ${tag.tagger}\n\n${tag.message}`;
  return git(gitDir, ["mktag"], content.endsWith("\n") ? content : `${content}\n`);
}

export function readTagObject(gitDir: string, sha: string): TagObject | undefined {
  if (objectType(gitDir, sha) !== "tag") return undefined;
  const text = git(gitDir, ["cat-file", "tag", sha]);
  const split = text.indexOf("\n\n");
  const header = (split < 0 ? text : text.slice(0, split)).split("\n");
  const field = (name: string) =>
    (header.find((line) => line.startsWith(`${name} `)) ?? "").slice(name.length + 1);
  return {
    object: field("object"),
    type: field("type"),
    tag: field("tag"),
    tagger: field("tagger"),
    message: split < 0 ? "" : text.slice(split + 2),
  };
}
