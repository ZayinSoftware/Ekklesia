/**
 * GitHub's REST API as the release tooling uses it (ADR 0108): one transport with the credential
 * rules, main's protection record, the CI evidence of §3 (checked by identity, never by name), and
 * the ruleset pre-flight of §4. Only Node's built-in modules: the privileged release jobs install
 * nothing (§8).
 *
 * A credential is sent only to the configured API and upload hosts, and never across a redirect to
 * another origin. Only a read follows a redirect, and only to its own origin or to one of the
 * download origins the environment approves (GitHub's release storage, over HTTPS): a write, its
 * method and its body are never sent anywhere twice. Errors name the method, the path and the
 * status: never the token, a header, or a response body.
 */

export interface GitHubEnvironment {
  /** `Owner/Repo`. */
  readonly repository: string;
  /** The REST API, such as `https://api.github.com`, with no trailing slash. */
  readonly apiUrl: string;
  /** Where release assets are uploaded, such as `https://uploads.github.com`. */
  readonly uploadsUrl: string;
  /** The web host Git and release pages are served from, such as `https://github.com`. */
  readonly serverUrl: string;
  /** The job's token or the release App's token. Absent for anonymous use. */
  readonly token: string | undefined;
  /**
   * The origins a download may be redirected to besides its own, such as GitHub's release storage
   * (`GITHUB_DOWNLOAD_ORIGINS`). A redirect anywhere else is refused.
   */
  readonly downloadOrigins: readonly string[];
  readonly fetch: typeof fetch;
}

/**
 * Where GitHub serves a release asset after redirecting its download: the only origins, apart from
 * the one a read started on, that the release tooling follows a redirect to. Fixed here and HTTPS
 * only: no input or variable adds one.
 */
export const GITHUB_DOWNLOAD_ORIGINS: readonly string[] = Object.freeze([
  "https://release-assets.githubusercontent.com",
  "https://objects.githubusercontent.com",
]);

/** The GitHub Actions app: the only app whose check runs count as CI (§3). */
export const GITHUB_ACTIONS_APP_ID = 15368;
/** The workflow whose runs are CI. */
export const CI_WORKFLOW = ".github/workflows/ci.yml";

const API_VERSION = "2022-11-28";
const TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 3;
const MAX_PAGES = 50;

/** A failed request, described without the token, the headers, or the body. */
export class ServerError extends Error {
  readonly status: number;
  /** GitHub's validation code (`already_exists`, ...), when it sent one: a field, never free text. */
  readonly code: string | undefined;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ServerError";
    this.status = status;
    this.code = code;
  }
}

export interface RequestOptions {
  readonly json?: unknown;
  readonly body?: Uint8Array;
  readonly contentType?: string;
  readonly accept?: string;
  /** Send no credential, whatever the environment holds. */
  readonly anonymous?: boolean;
  /** Return a 404 instead of failing. */
  readonly accept404?: boolean;
}

const originOf = (url: string) => new URL(url).origin;

/** Whether `url` is one the credential may be sent to: the API host or the upload host. */
function credentialAllowed(environment: GitHubEnvironment, url: string): boolean {
  const origin = originOf(url);
  return origin === originOf(environment.apiUrl) || origin === originOf(environment.uploadsUrl);
}

/** Methods that read. Only these follow a redirect. */
const READS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Why a read may not follow a redirect from `from` to `to`, or undefined when it may. */
function redirectProblem(environment: GitHubEnvironment, from: URL, to: URL): string | undefined {
  // The offline tests' fake GitHub serves each of its hosts over plain HTTP on loopback, and its
  // downloads move between them. A real run starts on GitHub's HTTPS hosts, never on loopback, so
  // this never applies to one.
  const offline =
    from.protocol === "http:" &&
    to.protocol === "http:" &&
    LOOPBACK_HOSTS.has(from.hostname) &&
    LOOPBACK_HOSTS.has(to.hostname);
  if (offline) return undefined;
  if (to.origin !== from.origin && !environment.downloadOrigins.includes(to.origin)) {
    return "was redirected to a host that is not an approved download origin.";
  }
  if (to.protocol !== "https:") return "was redirected to a destination that is not HTTPS.";
  return undefined;
}

async function validationCode(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { errors?: { code?: unknown }[] };
    const code = body.errors?.[0]?.code;
    return typeof code === "string" && /^[a-z_]{1,40}$/u.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

export async function request(
  environment: GitHubEnvironment,
  method: string,
  url: string,
  options: RequestOptions = {},
): Promise<Response> {
  let current = url;
  let withCredential = options.anonymous !== true && environment.token !== undefined;
  for (let hop = 0; ; hop += 1) {
    const headers: Record<string, string> = {
      Accept: options.accept ?? "application/vnd.github+json",
      "User-Agent": "ekklesia-release",
      "X-GitHub-Api-Version": API_VERSION,
    };
    if (withCredential && credentialAllowed(environment, current)) {
      headers.Authorization = `Bearer ${environment.token}`;
    }
    let body: string | Uint8Array | null = options.body ?? null;
    if (options.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.json);
    } else if (options.body !== undefined) {
      headers["Content-Type"] = options.contentType ?? "application/octet-stream";
    }
    const where = `${method} ${new URL(current).pathname}`;
    let response: Response;
    try {
      response = await environment.fetch(current, {
        body,
        headers,
        method,
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new ServerError(`${where} could not reach the server.`, 0);
    }
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location !== null) {
      await response.body?.cancel().catch(() => undefined);
      // A write is never repeated elsewhere: its method and its body go to the URL it named, once.
      if (!READS.has(method.toUpperCase())) {
        throw new ServerError(
          `${where} was redirected, and a write never follows a redirect.`,
          response.status,
        );
      }
      if (hop >= MAX_REDIRECTS) throw new ServerError(`${where} redirected too often.`, 0);
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        throw new ServerError(`${where} was redirected to an address that is not a URL.`, 0);
      }
      const problem = redirectProblem(environment, new URL(current), next);
      if (problem !== undefined) throw new ServerError(`${where} ${problem}`, response.status);
      // GitHub's storage refuses a credential, and no other origin is sent one: once a read leaves
      // its origin, it carries none for the rest of the way.
      if (next.origin !== originOf(current)) withCredential = false;
      current = next.toString();
      continue;
    }
    if (options.accept404 === true && response.status === 404) return response;
    if (!response.ok) {
      const code = response.status === 422 ? await validationCode(response) : undefined;
      throw new ServerError(`${where} failed with HTTP ${response.status}.`, response.status, code);
    }
    return response;
  }
}

/** `route` under this repository, or under `repository` when given: `/releases` → `/repos/o/r/releases`. */
export const repositoryRoute = (repository: string, route: string) =>
  `/repos/${repository}${route}`;

/** A JSON call to the API. A 404 (with `accept404`) and a 204 return undefined. */
export async function api<T = unknown>(
  environment: GitHubEnvironment,
  method: string,
  route: string,
  options: RequestOptions & { repository?: string } = {},
): Promise<T | undefined> {
  const url = `${environment.apiUrl}${repositoryRoute(options.repository ?? environment.repository, route)}`;
  const response = await request(environment, method, url, options);
  if (response.status === 404 || response.status === 204) return undefined;
  const text = await response.text();
  return (text === "" ? undefined : JSON.parse(text)) as T;
}

function nextPage(environment: GitHubEnvironment, response: Response): string | undefined {
  const link = response.headers.get("link");
  if (link === null) return undefined;
  for (const part of link.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/u.exec(part);
    if (match === null) continue;
    const next = match[1] as string;
    // Only ever the API host: a Link header never sends the credential anywhere else.
    return originOf(next) === originOf(environment.apiUrl) ? next : undefined;
  }
  return undefined;
}

/**
 * Every item of a listing, following GitHub's `Link` header. `key` names the array in an object
 * answer (`check_runs`, `workflow_runs`). A listing longer than the page limit is a failure, never
 * silently cut short.
 */
export async function pages<T>(
  environment: GitHubEnvironment,
  route: string,
  options: { key?: string; repository?: string; anonymous?: boolean } = {},
): Promise<T[]> {
  const separator = route.includes("?") ? "&" : "?";
  let url: string | undefined =
    `${environment.apiUrl}${repositoryRoute(options.repository ?? environment.repository, route)}${separator}per_page=100`;
  const items: T[] = [];
  for (let page = 0; url !== undefined; page += 1) {
    if (page >= MAX_PAGES) {
      throw new ServerError(`GET ${new URL(url).pathname} has more pages than can be read.`, 0);
    }
    const response: Response = await request(environment, "GET", url, {
      ...(options.anonymous === true ? { anonymous: true } : {}),
    });
    const body = (await response.json()) as unknown;
    const list =
      options.key === undefined
        ? body
        : (body as Record<string, unknown> | null)?.[options.key as string];
    if (!Array.isArray(list)) {
      throw new ServerError(`GET ${new URL(url).pathname} did not answer with a list.`, 0);
    }
    items.push(...(list as T[]));
    url = nextPage(environment, response);
  }
  return items;
}

/**
 * The bytes of a published release's download, read without a credential. The URL must be on this
 * GitHub's web or API host; its redirect may lead only to an approved download origin.
 */
export async function anonymousBytes(
  environment: GitHubEnvironment,
  url: string,
): Promise<Uint8Array> {
  let origin: string;
  try {
    origin = originOf(url);
  } catch {
    throw new ServerError("A download address is not a URL.", 0);
  }
  if (origin !== originOf(environment.serverUrl) && origin !== originOf(environment.apiUrl)) {
    throw new ServerError(
      `GET ${new URL(url).pathname} is not a download from this GitHub, so it is not read.`,
      0,
    );
  }
  const response = await request(environment, "GET", url, {
    accept: "application/octet-stream",
    anonymous: true,
  });
  return new Uint8Array(await response.arrayBuffer());
}

// ---------------------------------------------------------------------------------------------
// Releases
// ---------------------------------------------------------------------------------------------

export interface ReleaseAsset {
  readonly id: number;
  readonly name: string;
  readonly size: number;
  /** `sha256:<hex>`, as GitHub computes it when the asset is uploaded. */
  readonly digest?: string | null;
  readonly browser_download_url: string;
}

export interface ReleaseObject {
  readonly id: number;
  readonly tag_name: string;
  readonly target_commitish?: string;
  readonly name: string | null;
  readonly body: string | null;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly immutable?: boolean;
  readonly html_url?: string;
  readonly upload_url?: string;
  readonly published_at?: string | null;
  readonly assets: readonly ReleaseAsset[];
}

/** Every release this credential can see: drafts only with write access. */
export function listReleases(
  environment: GitHubEnvironment,
  options: { repository?: string; anonymous?: boolean } = {},
): Promise<ReleaseObject[]> {
  return pages<ReleaseObject>(environment, "/releases", options);
}

/** An asset's bytes, through the API (a draft's assets are not downloadable by URL). */
export async function assetBytes(
  environment: GitHubEnvironment,
  assetId: number,
): Promise<Uint8Array> {
  const url = `${environment.apiUrl}${repositoryRoute(environment.repository, `/releases/assets/${assetId}`)}`;
  const response = await request(environment, "GET", url, { accept: "application/octet-stream" });
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Uploads one asset to a release. The upload URL comes from the configured upload host and this
 * repository, never from a URL an answer suggested.
 */
export async function uploadAsset(
  environment: GitHubEnvironment,
  releaseId: number,
  name: string,
  data: Uint8Array,
): Promise<ReleaseAsset> {
  const url = `${environment.uploadsUrl}${repositoryRoute(environment.repository, `/releases/${releaseId}/assets`)}?name=${encodeURIComponent(name)}`;
  const response = await request(environment, "POST", url, {
    body: data,
    contentType: "application/octet-stream",
  });
  return (await response.json()) as ReleaseAsset;
}

// ---------------------------------------------------------------------------------------------
// main's protection, and CI evidence by identity (§3)
// ---------------------------------------------------------------------------------------------

export interface BranchRule {
  readonly type: string;
  readonly parameters?: unknown;
  readonly ruleset_id?: number;
  readonly ruleset_source_type?: string;
  readonly ruleset_source?: string;
}

export interface RequiredCheck {
  readonly context: string;
  readonly integrationId: number | undefined;
}

export interface MainProtection {
  /** The active rules that cover main, as `rules/branches/main` states them. */
  readonly rules: readonly BranchRule[];
  readonly requiredChecks: readonly RequiredCheck[];
}

export async function mainProtection(environment: GitHubEnvironment): Promise<MainProtection> {
  const rules = (await api<BranchRule[]>(environment, "GET", "/rules/branches/main")) ?? [];
  const requiredChecks = new Map<string, RequiredCheck>();
  for (const rule of rules) {
    if (rule.type !== "required_status_checks") continue;
    const parameters = rule.parameters as {
      required_status_checks?: { context?: unknown; integration_id?: unknown }[];
    };
    for (const check of parameters?.required_status_checks ?? []) {
      if (typeof check.context !== "string") continue;
      requiredChecks.set(check.context, {
        context: check.context,
        integrationId: typeof check.integration_id === "number" ? check.integration_id : undefined,
      });
    }
  }
  return {
    requiredChecks: [...requiredChecks.values()].sort((a, b) => a.context.localeCompare(b.context)),
    rules: rules.map((rule) => ({
      type: rule.type,
      ...(rule.parameters === undefined ? {} : { parameters: rule.parameters }),
      ...(rule.ruleset_id === undefined ? {} : { ruleset_id: rule.ruleset_id }),
      ...(rule.ruleset_source_type === undefined
        ? {}
        : { ruleset_source_type: rule.ruleset_source_type }),
      ...(rule.ruleset_source === undefined ? {} : { ruleset_source: rule.ruleset_source }),
    })),
  };
}

interface CheckRunJson {
  readonly id: number;
  readonly name: string;
  readonly head_sha: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly app?: { readonly id?: number } | null;
  readonly check_suite?: { readonly id?: number } | null;
}

interface WorkflowRunJson {
  readonly id: number;
  readonly path: string;
  readonly event: string;
  readonly head_branch: string | null;
  readonly head_sha: string;
  readonly run_attempt?: number;
}

/** One required check as CI reported it: enough to find the run again. */
export interface CheckEvidence {
  readonly name: string;
  readonly checkRunId: number;
  readonly conclusion: string;
  readonly workflowRunId: number;
  readonly event: string;
  readonly headSha: string;
}

export interface CiEvidence {
  /** Whose run showed it: the commit's own push run, or the merged pull request's run (ADR 0071). */
  readonly kind: "push" | "pull_request";
  /** The commit being released. */
  readonly commit: string;
  /** The commit the checks ran on: the commit itself, or the pull request's head. */
  readonly checkedCommit: string;
  readonly pullRequest?: number;
  readonly checks: readonly CheckEvidence[];
}

export interface CiVerdict {
  readonly problems: string[];
  readonly evidence: CiEvidence | undefined;
  /** What showed CI passed, in words, for the run's log. */
  readonly description: string | undefined;
}

/** Conclusions that are a result against the change, not an absence of one. */
const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "startup_failure"]);

interface ChecksOutcome {
  readonly passed: CheckEvidence[];
  /** Required checks without a passing run of the right identity, with what was found. */
  readonly missing: string[];
  readonly failed: boolean;
}

/**
 * The required checks on `sha`, counted only when the GitHub Actions app ran them for a workflow
 * run of `ci.yml` of the expected event on this very commit (and, for a push, on main; and, when
 * `run` is given, in that workflow run only). A check of the same name from anything else is not
 * counted.
 */
async function checksOn(
  environment: GitHubEnvironment,
  sha: string,
  required: readonly RequiredCheck[],
  expected: { event: "push" | "pull_request"; branch?: string; run?: number },
  runs: Map<number, WorkflowRunJson | undefined>,
): Promise<ChecksOutcome> {
  const all = await pages<CheckRunJson>(environment, `/commits/${sha}/check-runs?filter=all`, {
    key: "check_runs",
  });
  const workflowRunOf = async (suite: number | undefined) => {
    if (suite === undefined) return undefined;
    if (!runs.has(suite)) {
      const found = await pages<WorkflowRunJson>(
        environment,
        `/actions/runs?check_suite_id=${suite}`,
        { key: "workflow_runs" },
      );
      runs.set(suite, found.length === 1 ? found[0] : undefined);
    }
    return runs.get(suite);
  };
  const passed: CheckEvidence[] = [];
  const missing: string[] = [];
  let failed = false;
  for (const check of required) {
    if (check.integrationId !== undefined && check.integrationId !== GITHUB_ACTIONS_APP_ID) {
      missing.push(
        `main requires "${check.context}" from app ${check.integrationId}; a release counts only checks the GitHub Actions app ran for ${CI_WORKFLOW}.`,
      );
      continue;
    }
    // Only runs of the right identity, newest first: the latest attempt decides.
    const candidates: { run: CheckRunJson; workflow: WorkflowRunJson }[] = [];
    for (const run of all.filter((entry) => entry.name === check.context)) {
      if (run.app?.id !== GITHUB_ACTIONS_APP_ID || run.head_sha !== sha) continue;
      const workflow = await workflowRunOf(run.check_suite?.id ?? undefined);
      if (
        workflow === undefined ||
        workflow.path.replace(/@.*$/u, "") !== CI_WORKFLOW ||
        workflow.event !== expected.event ||
        workflow.head_sha !== sha ||
        (expected.branch !== undefined && workflow.head_branch !== expected.branch) ||
        (expected.run !== undefined && workflow.id !== expected.run)
      ) {
        continue;
      }
      candidates.push({ run, workflow });
    }
    candidates.sort((a, b) => b.run.id - a.run.id);
    const latest = candidates[0];
    if (latest === undefined) {
      missing.push(`"${check.context}" has no ${expected.event} run of ${CI_WORKFLOW}`);
      continue;
    }
    if (latest.run.status !== "completed" || latest.run.conclusion !== "success") {
      if (FAILED_CONCLUSIONS.has(latest.run.conclusion ?? "")) failed = true;
      missing.push(
        `"${check.context}" is ${latest.run.status === "completed" ? latest.run.conclusion : latest.run.status}`,
      );
      continue;
    }
    passed.push({
      checkRunId: latest.run.id,
      conclusion: "success",
      event: latest.workflow.event,
      headSha: sha,
      name: check.context,
      workflowRunId: latest.workflow.id,
    });
  }
  return { failed, missing, passed };
}

interface PullJson {
  readonly number: number;
  readonly merged?: boolean;
  readonly merged_at?: string | null;
  readonly merge_commit_sha?: string | null;
  readonly head: { readonly sha: string };
  readonly base: { readonly ref: string };
}

// ---------------------------------------------------------------------------------------------
// Which files did a pull request run test? (ADR 0071, ADR 0120, #207)
// ---------------------------------------------------------------------------------------------

/** A workflow run as GitHub lists it, with what says whose run it is. */
export interface PullRequestRunJson {
  readonly id: number;
  readonly workflow_id: number;
  readonly path: string;
  readonly event: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly head_sha: string;
  readonly head_branch: string | null;
  readonly created_at: string;
  readonly repository?: { readonly full_name?: string } | null;
  readonly head_repository?: { readonly full_name?: string } | null;
  readonly pull_requests?: readonly { readonly number?: number }[] | null;
}

interface BranchPullJson {
  readonly number: number;
  readonly closed_at: string | null;
  readonly head: {
    readonly ref: string;
    readonly sha: string;
    readonly repo: { readonly full_name?: string } | null;
  };
  readonly base: { readonly ref: string; readonly repo: { readonly full_name?: string } | null };
}

interface ActivityJson {
  readonly activity_type: string;
  readonly before?: string;
  readonly after: string;
  readonly ref: string;
  readonly timestamp: string;
}

interface IssueEventJson {
  readonly event: string;
  readonly created_at: string;
}

interface CompareJson {
  readonly status?: string;
  readonly behind_by?: number;
}

const SHA = /^[0-9a-f]{40}$/u;
/** The activity that sets a branch to a commit. */
const SETS_BRANCH: ReadonlySet<string> = new Set(["push", "force_push", "branch_creation"]);
/** ...and, for main, a merge GitHub made itself. */
const SETS_MAIN: ReadonlySet<string> = new Set([...SETS_BRANCH, "pr_merge", "merge_queue_merge"]);

const workflowPathOf = (run: { readonly path: string }) => run.path.replace(/@.*$/u, "");
/** A GitHub time as milliseconds, or NaN, which every comparison refuses. */
const timeOf = (time: string | null | undefined) =>
  typeof time === "string" ? Date.parse(time) : NaN;
const ours = (
  environment: GitHubEnvironment,
  repo: { readonly full_name?: string } | null | undefined,
) => repo?.full_name === environment.repository;

/** The repository's activity on one branch, newest first, as GitHub recorded it. */
function activityOn(environment: GitHubEnvironment, branch: string, type?: string) {
  const ref = encodeURIComponent(`refs/heads/${branch}`);
  const filter = type === undefined ? "" : `&activity_type=${type}`;
  return pages<ActivityJson>(environment, `/activity?ref=${ref}${filter}`);
}

/** Does `head` contain `base` (GitHub's comparison: the head is not behind it)? */
export async function containsCommit(
  environment: GitHubEnvironment,
  head: string,
  base: string,
): Promise<boolean> {
  const comparison = await api<CompareJson>(
    environment,
    "GET",
    `/compare/${base}...${head}?per_page=1`,
    { accept404: true },
  );
  return (
    (comparison?.status === "ahead" || comparison?.status === "identical") &&
    comparison.behind_by === 0
  );
}

export type RunIntoMain =
  | {
      readonly reason?: undefined;
      /** The pull request's branch. */
      readonly branch: string;
      /** The newest of those runs created before `before`, if any. */
      readonly newest: PullRequestRunJson | undefined;
    }
  | { readonly reason: string };

/**
 * The newest pull request run of `ci.yml` on `head` for pull request `number`, created before
 * `before`, when GitHub's own records show that every pull request run on `head` since GitHub first
 * recorded `head` on its branch merged it into a `main` that `main` has only moved forward from since
 * (ADR 0120 conditions 3 to 5, and the run of condition 6). Those records say nothing about a run
 * created before that first record, so when the newest run is one, nothing counts (#207).
 *
 * A pull request run tests GitHub's test merge of the head into the pull request's base as it stood
 * when the run started, never the head itself, and GitHub never reports which commit that was. Nothing
 * a run says about itself is evidence (its output is written by the code it is judging), so every
 * fact here is one GitHub records:
 *
 * - `number` is a pull request from a branch of this repository into `main`, at `head`; every other
 *   pull request ever opened from that branch was closed before GitHub first received `head` on it;
 * - it was last retargeted before then, so every run on `head` merged it into `main`;
 * - `main` was neither force-pushed nor deleted since then, so every `main` such a run merged with is
 *   one that later `main`s contain.
 *
 * The caller still shows that `head` contains every `main` the run can have merged with, and judges
 * the run. Throws only when GitHub cannot be read.
 */
export async function pullRequestRunIntoMain(
  environment: GitHubEnvironment,
  input: {
    readonly number: number;
    readonly head: string;
    /** Only runs created before this time, in milliseconds. */
    readonly before: number;
    /** The workflow's id, when the caller knows it; otherwise `ci.yml` by name. */
    readonly workflow?: number;
    /** A run never to count (the caller's own). */
    readonly exclude?: number;
  },
): Promise<RunIntoMain> {
  const { head, number } = input;
  const short = head.slice(0, 8);
  const pull = await api<BranchPullJson>(environment, "GET", `/pulls/${number}`, {
    accept404: true,
  });
  if (
    pull === undefined ||
    pull.number !== number ||
    pull.base.ref !== "main" ||
    !ours(environment, pull.base.repo) ||
    !ours(environment, pull.head.repo) ||
    pull.head.sha !== head ||
    pull.head.ref === ""
  ) {
    return {
      reason: `#${number} is not a pull request from a branch of this repository into main at ${short}.`,
    };
  }
  const branch = pull.head.ref;
  const reached = (await activityOn(environment, branch))
    .filter(
      (entry) =>
        entry.ref === `refs/heads/${branch}` &&
        entry.after === head &&
        SETS_BRANCH.has(entry.activity_type),
    )
    .map((entry) => timeOf(entry.timestamp));
  if (reached.length === 0 || reached.some(Number.isNaN)) {
    return { reason: `GitHub has no record of when ${short} reached ${branch}.` };
  }
  const firstReached = Math.min(...reached);
  const owner = environment.repository.split("/")[0] as string;
  const fromBranch = await pages<BranchPullJson>(
    environment,
    `/pulls?head=${encodeURIComponent(`${owner}:${branch}`)}&state=all`,
  );
  if (!fromBranch.some((other) => other.number === number)) {
    return { reason: `GitHub does not list #${number} among the pull requests from ${branch}.` };
  }
  const other = fromBranch.find(
    (candidate) => candidate.number !== number && !(timeOf(candidate.closed_at) < firstReached),
  );
  if (other !== undefined) {
    return {
      reason: `#${other.number}, from the same branch, was open when or after ${short} reached it, so a run on ${short} may be its.`,
    };
  }

  // Every run on this head merged it into main: the last retarget came before the head did.
  const retargeted = (await pages<IssueEventJson>(environment, `/issues/${number}/events`))
    .filter((event) => event.event === "base_ref_changed")
    .map((event) => timeOf(event.created_at));
  if (retargeted.some((time) => !(time < firstReached))) {
    return {
      reason: `#${number} was retargeted after ${short} reached ${branch}, so a run on ${short} may have merged it into another branch.`,
    };
  }

  // main only moved forward since, so every main those runs merged with is in every later main.
  for (const type of ["force_push", "branch_deletion"]) {
    const rewrites = await activityOn(environment, "main", type);
    if (rewrites.some((entry) => !(timeOf(entry.timestamp) < firstReached))) {
      return { reason: `main was rewritten (${type}) after ${short} reached ${branch}.` };
    }
  }

  const workflow = input.workflow ?? CI_WORKFLOW.split("/").pop();
  const newest = (
    await pages<PullRequestRunJson>(
      environment,
      `/actions/workflows/${workflow}/runs?event=pull_request&head_sha=${head}`,
      { key: "workflow_runs" },
    )
  )
    .filter(
      (candidate) =>
        candidate.id !== input.exclude &&
        (input.workflow === undefined || candidate.workflow_id === input.workflow) &&
        workflowPathOf(candidate) === CI_WORKFLOW &&
        candidate.event === "pull_request" &&
        candidate.head_sha === head &&
        candidate.head_branch === branch &&
        ours(environment, candidate.repository) &&
        ours(environment, candidate.head_repository) &&
        timeOf(candidate.created_at) < input.before,
    )
    .sort((a, b) => b.id - a.id)[0];
  // Everything above holds from when GitHub first records the head on the branch, and only from
  // then: a run created earlier, which an incomplete record of the branch leaves possible, may have
  // been another pull request's or merged the head into another base. Older runs started earlier
  // still, so none of them counts either.
  if (newest !== undefined && !(timeOf(newest.created_at) >= firstReached)) {
    return {
      reason: `Run ${newest.id} on ${short} started before GitHub's first record of ${short} reaching ${branch}, so nothing shows what it merged.`,
    };
  }
  // GitHub lists a run's pull requests only while they are open; any it lists must be this one.
  if (newest !== undefined && (newest.pull_requests ?? []).some((l) => l.number !== number)) {
    return { reason: `Run ${newest.id} belongs to another pull request.` };
  }
  return { branch, newest };
}

/**
 * The run of merged pull request `pull` that tested exactly the files of `released`, when GitHub's
 * records show which files it tested (#207). The pull request's run tested its head merged into a
 * `main` the head may not contain; its files are the head's only when the head contains that `main`.
 * The records that show it:
 *
 * - `main` reached `released` from a commit the head contains (the repository's activity on main);
 * - every pull request run on the head merged it into `main`, which only moved forward since
 *   ({@link pullRequestRunIntoMain});
 * - the run counted is the newest of them created before `main` reached `released`, so the `main` it
 *   merged with is the head's or an older one, which the head contains too, and created after GitHub
 *   first records the head on its branch, from when the records above hold.
 */
async function releasedFilesRun(
  environment: GitHubEnvironment,
  released: string,
  pull: PullJson,
): Promise<{ run: PullRequestRunJson; branch: string } | { reason: string }> {
  const short = released.slice(0, 8);
  const head = pull.head.sha;
  const reachedMain = (await activityOn(environment, "main"))
    .filter(
      (entry) =>
        entry.ref === "refs/heads/main" &&
        entry.after === released &&
        SETS_MAIN.has(entry.activity_type),
    )
    .sort((a, b) => timeOf(a.timestamp) - timeOf(b.timestamp));
  const first = reachedMain[0];
  const before = first?.before;
  if (
    first === undefined ||
    reachedMain.some((entry) => Number.isNaN(timeOf(entry.timestamp))) ||
    before === undefined ||
    !SHA.test(before) ||
    /^0+$/u.test(before)
  ) {
    return { reason: `GitHub has no record of main moving to ${short} from an earlier commit.` };
  }
  if (!(await containsCommit(environment, head, before))) {
    return {
      reason: `its head ${head.slice(0, 8)} does not contain ${before.slice(0, 8)}, main just before ${short}, so its run may have tested other files.`,
    };
  }
  const into = await pullRequestRunIntoMain(environment, {
    before: timeOf(first.timestamp),
    head,
    number: pull.number,
  });
  if (into.reason !== undefined) return { reason: into.reason };
  if (into.newest === undefined) {
    return {
      reason: `no pull request run of ${CI_WORKFLOW} on ${head.slice(0, 8)} started before main reached ${short}.`,
    };
  }
  return { branch: into.branch, run: into.newest };
}

/**
 * Has CI passed on `sha`, the commit being released (ADR 0108 §3, ADR 0071)?
 *
 * Normally main's push run on that commit says so. A commit whose tree is byte-identical to the
 * files a merged pull request's run tested is exactly what that run tested, so that run counts too,
 * under the same identity rule, as long as the push run has not failed: a failed push run on
 * identical files is a contradiction to investigate, never something to override. Which files a
 * pull request run tested is read from GitHub's records, never assumed to be its head's (#207).
 */
export async function ciVerdict(
  environment: GitHubEnvironment,
  sha: string,
  protection: MainProtection,
  treeOf: (commit: string) => Promise<string | undefined>,
): Promise<CiVerdict> {
  const required = protection.requiredChecks;
  if (required.length === 0) {
    return {
      description: undefined,
      evidence: undefined,
      problems: [
        "main has no required status checks to read, so the release cannot tell whether CI passed.",
      ],
    };
  }
  const runs = new Map<number, WorkflowRunJson | undefined>();
  const own = await checksOn(environment, sha, required, { branch: "main", event: "push" }, runs);
  const short = sha.slice(0, 8);
  if (own.missing.length === 0) {
    return {
      description: `main's push run on ${short}`,
      evidence: { checkedCommit: sha, checks: own.passed, commit: sha, kind: "push" },
      problems: [],
    };
  }
  const pushProblems = [`CI has not passed on ${short}: ${own.missing.join("; ")}.`];
  if (own.failed) return { description: undefined, evidence: undefined, problems: pushProblems };

  const tree = await treeOf(sha);
  const pulls = await pages<PullJson>(environment, `/commits/${sha}/pulls`);
  const declined: string[] = [];
  for (const pull of pulls) {
    const merged = pull.merged === true || typeof pull.merged_at === "string";
    if (!merged || pull.base.ref !== "main") continue;
    if (pull.merge_commit_sha !== sha && pull.head.sha !== sha) continue;
    if (tree === undefined || (await treeOf(pull.head.sha)) !== tree) continue;
    const tested = await releasedFilesRun(environment, sha, pull);
    if ("reason" in tested) {
      declined.push(`Pull request #${pull.number}'s run does not count: ${tested.reason}`);
      continue;
    }
    const theirs = await checksOn(
      environment,
      pull.head.sha,
      required,
      { branch: tested.branch, event: "pull_request", run: tested.run.id },
      runs,
    );
    if (theirs.missing.length === 0) {
      return {
        description: `pull request #${pull.number}'s own run on ${pull.head.sha.slice(0, 8)}, whose files are exactly ${short}'s`,
        evidence: {
          checkedCommit: pull.head.sha,
          checks: theirs.passed,
          commit: sha,
          kind: "pull_request",
          pullRequest: pull.number,
        },
        problems: [],
      };
    }
    declined.push(
      `Pull request #${pull.number}'s run ${tested.run.id} does not count: ${theirs.missing.join("; ")}.`,
    );
  }
  return { description: undefined, evidence: undefined, problems: [...pushProblems, ...declined] };
}

/** A commit's tree, through the API: a pull request's head need not be in this checkout. */
export async function apiTreeOf(
  environment: GitHubEnvironment,
  commit: string,
): Promise<string | undefined> {
  const found = await api<{ tree?: { sha?: string } }>(
    environment,
    "GET",
    `/git/commits/${commit}`,
    {
      accept404: true,
    },
  ).catch(() => undefined);
  return found?.tree?.sha;
}

// ---------------------------------------------------------------------------------------------
// Rulesets: would one stop the release App before anything is written (§4)?
// ---------------------------------------------------------------------------------------------

/** A ruleset ref pattern, as GitHub documents it: `*` stops at `/`, `**` does not. */
export function refPatternMatches(pattern: string, ref: string, defaultBranch = "main"): boolean {
  if (pattern === "~ALL") return true;
  if (pattern === "~DEFAULT_BRANCH") return ref === `refs/heads/${defaultBranch}`;
  let expression = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index] as string;
    if (character === "*" && pattern[index + 1] === "*") {
      expression += ".*";
      index += 1;
    } else if (character === "*") {
      expression += "[^/]*";
    } else if (character === "?") {
      expression += "[^/]";
    } else {
      expression += character.replace(/[.+^${}()|[\]\\]/gu, "\\$&");
    }
  }
  return new RegExp(`^${expression}$`, "u").test(ref);
}

interface RulesetJson {
  readonly id: number;
  readonly name: string;
  readonly target?: string;
  readonly enforcement: string;
  /** "Organization" for one the repository inherits from its organization. */
  readonly source_type?: string;
  readonly conditions?: { ref_name?: { include?: string[]; exclude?: string[] } } | null;
  readonly rules?: readonly { type: string; parameters?: Record<string, unknown> }[];
  readonly bypass_actors?: readonly {
    actor_id: number | null;
    actor_type: string;
    bypass_mode?: string;
  }[];
  readonly current_user_can_bypass?: string;
}

/** Rules that stop a new ref from being created by anyone who cannot bypass them. */
function blocksCreation(rule: { type: string; parameters?: Record<string, unknown> }): boolean {
  switch (rule.type) {
    case "creation":
    case "required_signatures":
    case "required_deployments":
      return true;
    case "required_status_checks":
      return rule.parameters?.do_not_enforce_on_create !== true;
    default:
      return false;
  }
}

export interface RulesetVerdict {
  readonly problems: string[];
  readonly warnings: string[];
}

/**
 * Whether an active ruleset would stop the release App creating `refs` (the release branch and the
 * tag). With the App's own token GitHub says whether the caller can bypass; with another token the
 * bypass list is read when it is visible (to administrators only), and otherwise the question is
 * left to `record`, which is the proof (§4). Unreadable rulesets are a warning, never a pass.
 */
export async function rulesetVerdict(
  environment: GitHubEnvironment,
  refs: readonly string[],
  who: { readonly self: boolean; readonly appId: number | undefined },
): Promise<RulesetVerdict> {
  const problems: string[] = [];
  const warnings: string[] = [];
  let listed: RulesetJson[];
  try {
    listed = await pages<RulesetJson>(environment, "/rulesets?includes_parents=true");
  } catch {
    return { problems, warnings: ["The repository's rulesets could not be read."] };
  }
  for (const summary of listed) {
    if (summary.enforcement !== "active") continue;
    const ruleset = await api<RulesetJson>(environment, "GET", `/rulesets/${summary.id}`).catch(
      () => undefined,
    );
    if (ruleset === undefined) {
      warnings.push(`Ruleset "${summary.name}" could not be read.`);
      continue;
    }
    const include = ruleset.conditions?.ref_name?.include ?? [];
    const exclude = ruleset.conditions?.ref_name?.exclude ?? [];
    // A ruleset governs one kind of ref: `~ALL` in a tag ruleset is every tag, never a branch.
    const kind = ruleset.target === "tag" ? "refs/tags/" : "refs/heads/";
    const covered = refs.filter(
      (ref) =>
        ref.startsWith(kind) &&
        include.some((pattern) => refPatternMatches(pattern, ref)) &&
        !exclude.some((pattern) => refPatternMatches(pattern, ref)),
    );
    if (covered.length === 0 || !(ruleset.rules ?? []).some(blocksCreation)) continue;
    const named = `Ruleset "${ruleset.name}" restricts creating ${covered.join(" and ")}`;
    if (who.self && ruleset.current_user_can_bypass !== undefined) {
      if (ruleset.current_user_can_bypass !== "always") {
        problems.push(`${named}, and this credential cannot bypass it.`);
      }
      continue;
    }
    if (ruleset.bypass_actors !== undefined && who.appId !== undefined) {
      const bypasses = ruleset.bypass_actors.some(
        (actor) => actor.actor_type === "Integration" && actor.actor_id === who.appId,
      );
      if (!bypasses) problems.push(`${named}, and the release App is not a bypass actor.`);
      continue;
    }
    warnings.push(`${named}; whether the release App may bypass it is proved when it records.`);
  }
  return { problems, warnings };
}

/**
 * A class of release refs: every ref of one kind whose name is `prefix` followed by anything without
 * a `/`, as a ruleset's `v*` names them (fnmatch's `*` never matches `/`).
 */
interface ReleaseRefClass {
  readonly kind: "branch" | "tag";
  readonly prefix: string;
  readonly what: string;
}

/** The release tags and branches (ADR 0108 §4), and the kept copies of authorizations (§20). */
const RELEASE_REF_CLASSES: readonly ReleaseRefClass[] = [
  { kind: "tag", prefix: "refs/tags/v", what: "the v* tags" },
  { kind: "branch", prefix: "refs/heads/release/v", what: "the release/v* branches" },
  {
    kind: "branch",
    prefix: "refs/heads/release-authorization/v",
    what: "the release-authorization/v* branches",
  },
];

/** Where a pattern stops being literal: fnmatch's wildcards, classes and escapes. */
const PATTERN_SPECIAL = /[*?[\]\\]/u;

/**
 * Whether a ruleset pattern matches every ref of the class, by GitHub's documented rules alone: the
 * class's own pattern (`refs/tags/v*`), whose `*` matches any name without a `/`, or `~ALL`, every
 * ref of the ruleset's kind. Nothing else is taken to cover the class, even a pattern that would:
 * GitHub matches with Ruby's `File.fnmatch` in pathname mode, where what a wider form such as
 * `refs/tags/**` matches is not documented.
 */
function coversClass(pattern: string, refClass: ReleaseRefClass): boolean {
  return pattern === "~ALL" || pattern === `${refClass.prefix}*`;
}

/**
 * Whether a ruleset pattern could match any ref of the class: false only when its literal head, the
 * part before any wildcard, class or escape, rules that out whatever the rest matches. GitHub does
 * not document whether matching ignores case, so it is compared as if it might.
 */
function mayMatchClass(pattern: string, refClass: ReleaseRefClass): boolean {
  if (pattern === "~ALL") return true;
  // The default branch is main (refPatternMatches), which is never a release ref.
  const literal = (pattern === "~DEFAULT_BRANCH" ? "refs/heads/main" : pattern).toLowerCase();
  const prefix = refClass.prefix.toLowerCase();
  const special = literal.search(PATTERN_SPECIAL);
  const head = special === -1 ? literal : literal.slice(0, special);
  // A release ref has no `/` after its prefix, and a literal head is matched as it is written.
  if (head.startsWith(prefix)) return !head.slice(prefix.length).includes("/");
  // A literal ref that is not in the class, or a head that leaves the class's prefix.
  return special !== -1 && prefix.startsWith(head);
}

/**
 * A repository administrator's check of the rulesets that make the release refs what ADR 0108 says
 * they are: the v* tags and release/v* branches (§4) and the release-authorization/v* branches
 * (§20) are created only by the release App, and never moved or deleted, by anyone. Only someone
 * who may edit a ruleset is shown who may bypass it, so this needs an administrator's token; the
 * workflow cannot run it. Every way the configuration falls short is a problem, and a ruleset that
 * cannot be read, or whose bypass list is not shown, is never a pass. For each class of release refs:
 *
 * - some active ruleset restricts creating every one of them, with the release App as its only
 *   bypass actor, always;
 * - every active ruleset that could stop creating any of them lets the release App bypass it,
 *   always, or the release could never be recorded;
 * - active rulesets with no bypass actor at all restrict updating and deleting every one of them.
 *
 * A ruleset protects a class only when it names the whole class in a form whose coverage GitHub
 * documents (`coversClass`) and none of its exclusions could match a ref of it (`mayMatchClass`): a
 * ruleset that covers only some of them, or names them in any other form, is a problem, not a
 * partial pass. Only such a form excludes a whole class, too. Rulesets that are disabled or only evaluated stop nothing, so they count for
 * nothing; the organization's rulesets for this repository count like its own.
 */
export async function releaseRefRulesetProblems(
  environment: GitHubEnvironment,
  appId: number | undefined,
): Promise<string[]> {
  if (appId === undefined) return ["RELEASE_APP_ID must be the release App's numeric ID."];
  let listed: RulesetJson[];
  try {
    listed = await pages<RulesetJson>(environment, "/rulesets?includes_parents=true");
  } catch {
    return ["The repository's rulesets could not be read."];
  }
  const problems: string[] = [];
  const active: RulesetJson[] = [];
  for (const summary of listed) {
    if (summary.enforcement !== "active") continue;
    const ruleset = await api<RulesetJson>(environment, "GET", `/rulesets/${summary.id}`).catch(
      () => undefined,
    );
    if (ruleset === undefined) {
      problems.push(`Ruleset "${summary.name}" could not be read.`);
      continue;
    }
    // The listing and the ruleset are read one after the other: one switched off in between counts
    // for nothing, as it would if it had been read first.
    if (ruleset.enforcement === "active") active.push(ruleset);
  }
  const isTheApp = (actor: { actor_id: number | null; actor_type: string }) =>
    actor.actor_type === "Integration" && actor.actor_id === appId;
  for (const refClass of RELEASE_REF_CLASSES) {
    const { what } = refClass;
    let createdOnlyByTheApp = false;
    let neverUpdated = false;
    let neverDeleted = false;
    for (const ruleset of active) {
      const include = ruleset.conditions?.ref_name?.include ?? [];
      const exclude = ruleset.conditions?.ref_name?.exclude ?? [];
      if (
        ruleset.target !== refClass.kind ||
        !include.some((pattern) => mayMatchClass(pattern, refClass)) ||
        exclude.some((pattern) => coversClass(pattern, refClass))
      ) {
        continue;
      }
      const rules = ruleset.rules ?? [];
      if (rules.length === 0) continue;
      const bypass = ruleset.bypass_actors;
      if (!Array.isArray(bypass)) {
        // Only those who may edit a ruleset are shown its bypass list: for one the repository
        // inherits, the organization's owners.
        const editor =
          ruleset.source_type === "Organization"
            ? "an organization owner's"
            : "a repository administrator's";
        problems.push(
          `This credential is not shown who may bypass ruleset "${ruleset.name}", which covers ${what}: run this with ${editor}.`,
        );
        continue;
      }
      const types = new Set(rules.map((rule) => rule.type));
      const theAppAlways = bypass.some(
        (actor) =>
          isTheApp(actor) && (actor.bypass_mode === undefined || actor.bypass_mode === "always"),
      );
      if (rules.some(blocksCreation) && !theAppAlways) {
        problems.push(
          `Ruleset "${ruleset.name}" stops the release App creating ${what}: exclude them from it, or protect them only with the release rulesets.`,
        );
      }
      const createsOnlyByTheApp = types.has("creation") && bypass.length === 1 && theAppAlways;
      // An update rule that lets a branch take its upstream's commits moves it.
      const stopsUpdates = rules.some(
        (rule) => rule.type === "update" && rule.parameters?.update_allows_fetch_and_merge !== true,
      );
      const protects =
        createsOnlyByTheApp || (bypass.length === 0 && (stopsUpdates || types.has("deletion")));
      if (!protects) continue;
      const whole =
        include.some((pattern) => coversClass(pattern, refClass)) &&
        !exclude.some((pattern) => mayMatchClass(pattern, refClass));
      if (!whole) {
        problems.push(
          `Ruleset "${ruleset.name}" may protect only some of ${what}: a release ruleset counts only when it includes them all, as exactly ${refClass.prefix}* or ~ALL, and excludes none of them.`,
        );
        continue;
      }
      if (createsOnlyByTheApp) createdOnlyByTheApp = true;
      if (bypass.length === 0) {
        if (stopsUpdates) neverUpdated = true;
        if (types.has("deletion")) neverDeleted = true;
      }
    }
    if (!createdOnlyByTheApp) {
      problems.push(
        `No active ruleset stops anyone but the release App creating ${what}: one restricting creation, with the release App as its only bypass actor, is needed.`,
      );
    }
    if (!neverUpdated) {
      problems.push(`No active ruleset that nobody may bypass stops anyone moving ${what}.`);
    }
    if (!neverDeleted) {
      problems.push(`No active ruleset that nobody may bypass stops anyone deleting ${what}.`);
    }
  }
  return problems;
}
