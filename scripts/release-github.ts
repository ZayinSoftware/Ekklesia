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
 * run of `ci.yml` of the expected event on this very commit (and, for a push, on main). A check of
 * the same name from anything else is not counted.
 */
async function checksOn(
  environment: GitHubEnvironment,
  sha: string,
  required: readonly RequiredCheck[],
  expected: { event: "push" | "pull_request"; branch?: string },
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
        (expected.branch !== undefined && workflow.head_branch !== expected.branch)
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

/**
 * Has CI passed on `sha`, the commit being released (ADR 0108 §3, ADR 0071)?
 *
 * Normally main's push run on that commit says so. A commit whose tree is byte-identical to the
 * head of the pull request merged as it is exactly what that pull request's run tested, so that run
 * counts too, under the same identity rule, as long as the push run has not failed: a failed push
 * run on identical files is a contradiction to investigate, never something to override.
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
  for (const pull of pulls) {
    const merged = pull.merged === true || typeof pull.merged_at === "string";
    if (!merged || pull.base.ref !== "main") continue;
    if (pull.merge_commit_sha !== sha && pull.head.sha !== sha) continue;
    if (tree === undefined || (await treeOf(pull.head.sha)) !== tree) continue;
    const theirs = await checksOn(
      environment,
      pull.head.sha,
      required,
      { event: "pull_request" },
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
  }
  return { description: undefined, evidence: undefined, problems: pushProblems };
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
  readonly conditions?: { ref_name?: { include?: string[]; exclude?: string[] } } | null;
  readonly rules?: readonly { type: string; parameters?: Record<string, unknown> }[];
  readonly bypass_actors?: readonly { actor_id: number | null; actor_type: string }[];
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
