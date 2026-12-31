// The fake GitHub's REST API, upload host and release downloads (TEST-ONLY). Each handler answers
// with a Reply instead of writing to a socket, so the server can apply faults around it: an
// interruption after the write, or a stale copy of an earlier answer. Only the calls the release
// tooling, the installer and Signage's release tooling make are served; anything else is a 404.
import { createHash } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import {
  deleteRef,
  divergence,
  isAncestor,
  listRefs,
  objectType,
  readCommit,
  readTagObject,
  refTarget,
  resolveCommit,
  writeRef,
  writeTagObject,
} from "./git.ts";
import {
  type Actor,
  actorLabel,
  atLeast,
  canBypass,
  GitHubError,
  notAccessibleByIntegration,
  notFound,
  type Permission,
  permissionOf,
  type Release,
  type ReleaseAsset,
  type Repository,
  type Ruleset,
  recordActivity,
  refViolations,
  rulesetsFor,
  ruleViolationError,
  type UserAccount,
  validationFailed,
  ZERO_SHA,
} from "./model.ts";

export interface Origins {
  readonly api: string;
  readonly uploads: string;
  readonly web: string;
  readonly objects: string;
  readonly actions: string;
}

export interface RestRequest {
  readonly method: string;
  readonly url: URL;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
  readonly actor: Actor;
}

export interface Reply {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  /** JSON, or raw bytes. */
  readonly body?: unknown;
}

/** What the handlers need from the server's state. */
export interface RestState {
  readonly origins: Origins;
  readonly users: ReadonlyMap<string, UserAccount>;
  repository(owner: string, name: string): Repository | undefined;
  nextId(): number;
  /** A time later than every earlier event's (pushes, runs, pull request events). */
  stamp(): string;
  /** A short-lived URL on the objects host that serves `asset`'s bytes without credentials. */
  signedAssetUrl(asset: ReleaseAsset): string;
}

const json = (status: number, body: unknown, headers?: Record<string, string>): Reply =>
  headers === undefined ? { status, body } : { status, body, headers };
const noContent = (): Reply => ({ status: 204 });

function parseJson(request: RestRequest): Record<string, unknown> {
  if (request.body.length === 0) return {};
  try {
    const value: unknown = JSON.parse(request.body.toString("utf8"));
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  throw new GitHubError(400, "Problems parsing JSON");
}

const isIntegration = (actor: Actor) => actor.kind === "app" || actor.kind === "job";

/** The repository, if `actor` may read it; otherwise GitHub's 404. */
function readable(state: RestState, actor: Actor, owner: string, name: string): Repository {
  const repository = state.repository(owner, name);
  if (repository === undefined) throw notFound();
  if (!atLeast(permissionOf(repository, actor, state.users), "read")) throw notFound();
  return repository;
}

/** Refuses `actor` unless it may write: 401 without a token, 403 for an integration, else 404. */
function requireWrite(state: RestState, actor: Actor, repository: Repository): void {
  if (atLeast(permissionOf(repository, actor, state.users), "write")) return;
  if (actor.kind === "anonymous") throw new GitHubError(401, "Requires authentication");
  if (isIntegration(actor)) throw notAccessibleByIntegration();
  throw notFound();
}

function canWrite(state: RestState, actor: Actor, repository: Repository): boolean {
  return atLeast(permissionOf(repository, actor, state.users), "write");
}

/** Pages `items` as GitHub does: `per_page` (default 30, at most 100), `page`, and a Link header. */
function paginate<T>(
  request: RestRequest,
  origin: string,
  items: readonly T[],
): { page: T[]; headers: Record<string, string> } {
  const perPage = Math.min(
    Math.max(Number.parseInt(request.url.searchParams.get("per_page") ?? "30", 10) || 30, 1),
    100,
  );
  const page = Math.max(Number.parseInt(request.url.searchParams.get("page") ?? "1", 10) || 1, 1);
  const last = Math.max(Math.ceil(items.length / perPage), 1);
  const link = (target: number, rel: string) => {
    const url = new URL(`${origin}${request.url.pathname}${request.url.search}`);
    url.searchParams.set("per_page", String(perPage));
    url.searchParams.set("page", String(target));
    return `<${url.toString()}>; rel="${rel}"`;
  };
  const links: string[] = [];
  if (page > 1) links.push(link(page - 1, "prev"), link(1, "first"));
  if (page < last) links.push(link(page + 1, "next"), link(last, "last"));
  return {
    page: items.slice((page - 1) * perPage, page * perPage),
    headers: links.length === 0 ? {} : { link: links.join(", ") },
  };
}

function repositoryJson(state: RestState, repository: Repository, actor: Actor) {
  const permission: Permission = permissionOf(repository, actor, state.users);
  const role = actor.kind === "user" ? repository.collaborators.get(actor.login) : undefined;
  return {
    id: repository.id,
    node_id: `R_${repository.id}`,
    name: repository.name,
    full_name: repository.fullName,
    owner: { login: repository.owner, id: repository.ownerId, type: "Organization" },
    private: repository.visibility === "private",
    visibility: repository.visibility,
    default_branch: repository.defaultBranch,
    html_url: `${state.origins.web}/${repository.fullName}`,
    url: `${state.origins.api}/repos/${repository.fullName}`,
    clone_url: `${state.origins.web}/${repository.fullName}.git`,
    ...(actor.kind === "anonymous"
      ? {}
      : {
          permissions: {
            admin: permission === "admin",
            maintain: permission === "admin" || role === "maintain",
            push: atLeast(permission, "write"),
            triage: atLeast(permission, "write") || role === "triage",
            pull: atLeast(permission, "read"),
          },
        }),
  };
}

function refJson(state: RestState, repository: Repository, ref: string, sha: string) {
  const type = objectType(repository.gitDir, sha) ?? "commit";
  const kind = type === "tag" ? "tags" : "commits";
  return {
    ref,
    node_id: `REF_${Buffer.from(`${repository.fullName}:${ref}`).toString("base64url")}`,
    url: `${state.origins.api}/repos/${repository.fullName}/git/${ref}`,
    object: {
      type,
      sha,
      url: `${state.origins.api}/repos/${repository.fullName}/git/${kind}/${sha}`,
    },
  };
}

function untaggedName(release: Release): string {
  return `untagged-${createHash("sha1").update(String(release.id)).digest("hex").slice(0, 20)}`;
}

function assetJson(
  state: RestState,
  repository: Repository,
  release: Release,
  asset: ReleaseAsset,
) {
  const tag = release.draft ? untaggedName(release) : release.tagName;
  return {
    id: asset.id,
    node_id: `RA_${asset.id}`,
    url: `${state.origins.api}/repos/${repository.fullName}/releases/assets/${asset.id}`,
    browser_download_url: `${state.origins.web}/${repository.fullName}/releases/download/${tag}/${encodeURIComponent(asset.name)}`,
    name: asset.name,
    label: asset.label,
    state: "uploaded",
    content_type: asset.contentType,
    size: asset.bytes.length,
    digest: asset.digest,
    download_count: 0,
    created_at: asset.createdAt,
    updated_at: asset.createdAt,
    uploader: { login: asset.uploader },
  };
}

function releaseJson(state: RestState, repository: Repository, release: Release) {
  const base = `${state.origins.api}/repos/${repository.fullName}/releases/${release.id}`;
  const tag = release.draft ? untaggedName(release) : release.tagName;
  return {
    id: release.id,
    node_id: `RE_${release.id}`,
    url: base,
    assets_url: `${base}/assets`,
    upload_url: `${state.origins.uploads}/repos/${repository.fullName}/releases/${release.id}/assets{?name,label}`,
    html_url: `${state.origins.web}/${repository.fullName}/releases/tag/${tag}`,
    tarball_url: release.draft
      ? null
      : `${state.origins.api}/repos/${repository.fullName}/tarball/${release.tagName}`,
    zipball_url: release.draft
      ? null
      : `${state.origins.api}/repos/${repository.fullName}/zipball/${release.tagName}`,
    tag_name: release.tagName,
    target_commitish: release.targetCommitish,
    name: release.name,
    body: release.body,
    draft: release.draft,
    prerelease: release.prerelease,
    immutable: release.immutable,
    created_at: release.createdAt,
    published_at: release.publishedAt,
    author: { login: release.author },
    assets: release.assets.map((asset) => assetJson(state, repository, release, asset)),
  };
}

/** A release `actor` may see: a draft only with write access. */
function visibleRelease(
  state: RestState,
  actor: Actor,
  repository: Repository,
  id: number,
): Release {
  const release = repository.releases.find((candidate) => candidate.id === id);
  if (release === undefined || (release.draft && !canWrite(state, actor, repository)))
    throw notFound();
  return release;
}

const immutableRefusal = () =>
  validationFailed([
    { resource: "Release", code: "custom", message: "Cannot modify an immutable release." },
  ]);

/** Applies `change` to a ref after the rulesets and the immutable-release rule allow it. */
function changeRef(
  state: RestState,
  repository: Repository,
  actor: Actor,
  ref: string,
  oldSha: string,
  newSha: string,
): void {
  const fastForward =
    oldSha === ZERO_SHA || newSha === ZERO_SHA
      ? true
      : isAncestor(repository.gitDir, oldSha, newSha);
  const reasons = refViolations(
    repository,
    actor,
    { ref, oldSha, newSha, fastForward },
    state.users,
  );
  if (reasons.length > 0) throw ruleViolationError(reasons);
  if (newSha === ZERO_SHA) deleteRef(repository.gitDir, ref);
  else writeRef(repository.gitDir, ref, newSha);
  recordActivity(repository, { ref, oldSha, newSha, fastForward }, state.nextId(), state.stamp());
}

/** Publishes `release`: creates its tag when missing (through the rulesets, as `actor`). */
function publish(
  state: RestState,
  repository: Repository,
  actor: Actor,
  release: Release,
  makeLatest: unknown,
): void {
  if (repository.reservedTags.has(release.tagName)) throw reservedTagRefusal();
  if (
    repository.releases.some(
      (other) => other !== release && !other.draft && other.tagName === release.tagName,
    )
  ) {
    throw validationFailed([{ resource: "Release", code: "already_exists", field: "tag_name" }]);
  }
  const ref = `refs/tags/${release.tagName}`;
  if (refTarget(repository.gitDir, ref) === undefined) {
    const commit = resolveCommit(repository.gitDir, release.targetCommitish);
    if (commit === undefined) {
      throw validationFailed([{ resource: "Release", code: "invalid", field: "target_commitish" }]);
    }
    changeRef(state, repository, actor, ref, ZERO_SHA, commit);
  }
  release.draft = false;
  release.publishedAt = new Date().toISOString();
  release.immutable = repository.immutableReleases;
  if (!release.prerelease && makeLatest !== "false" && makeLatest !== false) {
    repository.latestReleaseId = release.id;
  }
}

const reservedTagRefusal = () =>
  validationFailed([
    {
      resource: "Release",
      code: "custom",
      field: "tag_name",
      message: "tag_name was used by an immutable release",
    },
  ]);

function stringField(body: Record<string, unknown>, name: string): string | undefined {
  const value = body[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string")
    throw validationFailed([{ resource: "Release", code: "invalid", field: name }]);
  return value;
}

function booleanField(body: Record<string, unknown>, name: string): boolean | undefined {
  const value = body[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean")
    throw validationFailed([{ resource: "Release", code: "invalid", field: name }]);
  return value;
}

type Handler = (
  state: RestState,
  request: RestRequest,
  match: RegExpMatchArray,
  repository: Repository,
) => Reply;

interface Route {
  readonly method: string;
  readonly pattern: RegExp;
  readonly handler: Handler;
}

const REPO = "/repos/([^/]+)/([^/]+)";

/**
 * A ruleset's time as GitHub writes it for this reader: in the zone of the request's `Time-Zone`
 * header, else in the user's own time zone, else in UTC, as an installation token reads it. So one
 * moment reads `2026-12-25T10:59:23.088-06:00` for a user in Chicago and `2026-12-25T16:59:23.088Z`
 * for the release App.
 */
function rulesetTime(stamp: string, request: RestRequest, users: RestState["users"]): string {
  const header = request.headers["time-zone"];
  const zone =
    (typeof header === "string" && header !== "" ? header : undefined) ??
    (request.actor.kind === "user" ? users.get(request.actor.login)?.timeZone : undefined);
  if (zone === undefined) return stamp;
  const moment = new Date(stamp);
  let parts: Record<string, string>;
  try {
    parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
        .formatToParts(moment)
        .map((part) => [part.type, part.value]),
    );
  } catch {
    return stamp;
  }
  const wall = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  const offset = Math.round((wall - (moment.getTime() - moment.getUTCMilliseconds())) / 60_000);
  const sign = offset < 0 ? "-" : "+";
  const pad = (value: number) => String(value).padStart(2, "0");
  const milliseconds = String(moment.getUTCMilliseconds()).padStart(3, "0");
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.${milliseconds}${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

/** Who owns a ruleset: the repository, or the organization it inherits the ruleset from. */
function rulesetSource(repository: Repository, ruleset: Ruleset): string {
  return ruleset.source_type === "Organization"
    ? (repository.fullName.split("/")[0] as string)
    : repository.fullName;
}

const routes: readonly Route[] = [
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}$`),
    handler: (state, request, _m, repository) =>
      json(200, repositoryJson(state, repository, request.actor)),
  },

  // Rules and rulesets.
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/rules/branches/(.+)$`),
    handler: (_state, _request, match, repository) => {
      const ref = `refs/heads/${decodeURIComponent(match[3] as string)}`;
      const rules = rulesetsFor(repository, ref).flatMap((ruleset) =>
        ruleset.rules.map((rule) => ({
          type: rule.type,
          ...(rule.parameters === undefined ? {} : { parameters: rule.parameters }),
          ruleset_source_type: ruleset.source_type,
          ruleset_source: rulesetSource(repository, ruleset),
          ruleset_id: ruleset.id,
        })),
      );
      return json(200, rules);
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/rulesets$`),
    handler: (state, request, _m, repository) => {
      const { page, headers } = paginate(
        request,
        state.origins.api,
        repository.rulesets.map((ruleset) => ({
          id: ruleset.id,
          name: ruleset.name,
          target: ruleset.target,
          source_type: ruleset.source_type,
          source: rulesetSource(repository, ruleset),
          enforcement: ruleset.enforcement,
          created_at: rulesetTime(ruleset.created_at, request, state.users),
          updated_at: rulesetTime(ruleset.updated_at, request, state.users),
        })),
      );
      return json(200, page, headers);
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/rulesets/([0-9]+)$`),
    handler: (state, request, match, repository) => {
      const ruleset = repository.rulesets.find((candidate) => candidate.id === Number(match[3]));
      if (ruleset === undefined) throw notFound();
      // GitHub shows the bypass list only to those who can edit the ruleset: the repository's
      // administrators for its own, the organization's owners for the organization's.
      const editor =
        ruleset.source_type === "Organization"
          ? request.actor.kind === "user" && state.users.get(request.actor.login)?.orgAdmin === true
          : permissionOf(repository, request.actor, state.users) === "admin";
      return json(200, {
        id: ruleset.id,
        name: ruleset.name,
        target: ruleset.target,
        source_type: ruleset.source_type,
        source: rulesetSource(repository, ruleset),
        enforcement: ruleset.enforcement,
        conditions: ruleset.conditions,
        rules: ruleset.rules,
        ...(editor ? { bypass_actors: ruleset.bypass_actors } : {}),
        current_user_can_bypass: canBypass(ruleset, request.actor, repository, state.users)
          ? "always"
          : "never",
        created_at: rulesetTime(ruleset.created_at, request, state.users),
        updated_at: rulesetTime(ruleset.updated_at, request, state.users),
      });
    },
  },

  // Checks, workflow runs and pull requests.
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/commits/([^/]+)/check-runs$`),
    handler: (state, request, match, repository) => {
      const sha = resolveCommit(repository.gitDir, decodeURIComponent(match[3] as string));
      if (sha === undefined)
        throw validationFailed(
          [{ resource: "Commit", code: "invalid", field: "ref" }],
          "No commit found for SHA",
        );
      const name = request.url.searchParams.get("check_name");
      const appId = request.url.searchParams.get("app_id");
      let runs = repository.checkRuns.filter(
        (run) =>
          run.head_sha === sha &&
          (name === null || run.name === name) &&
          (appId === null || String(run.app.id) === appId),
      );
      if ((request.url.searchParams.get("filter") ?? "latest") === "latest") {
        runs = runs.filter(
          (run) =>
            !runs.some(
              (other) =>
                other.name === run.name && other.app.id === run.app.id && other.id > run.id,
            ),
        );
      }
      runs = [...runs].sort((a, b) => b.id - a.id);
      const { page, headers } = paginate(request, state.origins.api, runs);
      return json(
        200,
        {
          total_count: runs.length,
          check_runs: page.map((run) => ({
            ...run,
            details_url: `${state.origins.web}/${repository.fullName}/runs/${run.id}`,
            app: {
              ...run.app,
              owner: { login: run.app.slug === "github-actions" ? "github" : run.app.slug },
            },
          })),
        },
        headers,
      );
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/actions/runs$`),
    handler: (state, request, _m, repository) => {
      const query = request.url.searchParams;
      const runs = repository.workflowRuns
        .filter(
          (run) =>
            (query.get("check_suite_id") === null ||
              String(run.check_suite_id) === query.get("check_suite_id")) &&
            (query.get("head_sha") === null || run.head_sha === query.get("head_sha")) &&
            (query.get("branch") === null || run.head_branch === query.get("branch")) &&
            (query.get("event") === null || run.event === query.get("event")),
        )
        .sort((a, b) => b.id - a.id);
      const { page, headers } = paginate(request, state.origins.api, runs);
      return json(
        200,
        {
          total_count: runs.length,
          workflow_runs: page.map((run) => workflowRunJson(state, repository, run)),
        },
        headers,
      );
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/actions/runs/([0-9]+)$`),
    handler: (state, _request, match, repository) => {
      const run = repository.workflowRuns.find((candidate) => candidate.id === Number(match[3]));
      if (run === undefined) throw notFound();
      return json(200, workflowRunJson(state, repository, run));
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/commits/([0-9a-f]{40})/pulls$`),
    handler: (state, request, match, repository) => {
      const sha = match[3] as string;
      const pulls = repository.pulls.filter(
        (pull) => pull.merge_commit_sha === sha || pull.head.sha === sha,
      );
      const { page, headers } = paginate(request, state.origins.api, pulls);
      return json(
        200,
        page.map((pull) => pullJson(state, repository, pull)),
        headers,
      );
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/pulls/([0-9]+)$`),
    handler: (state, _request, match, repository) => {
      const pull = repository.pulls.find((candidate) => candidate.number === Number(match[3]));
      if (pull === undefined) throw notFound();
      return json(200, pullJson(state, repository, pull));
    },
  },

  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/pulls$`),
    handler: (state, request, _m, repository) => {
      const query = request.url.searchParams;
      const wanted = query.get("state") ?? "open";
      const head = query.get("head");
      const pulls = repository.pulls.filter(
        (pull) =>
          (wanted === "all" || pull.state === wanted) &&
          (head === null || `${repository.owner}:${pull.head.ref}` === head) &&
          (query.get("base") === null || pull.base.ref === query.get("base")),
      );
      const { page, headers } = paginate(request, state.origins.api, pulls);
      return json(
        200,
        page.map((pull) => pullJson(state, repository, pull)),
        headers,
      );
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/issues/([0-9]+)/events$`),
    handler: (state, request, match, repository) => {
      const number = Number(match[3]);
      if (!repository.pulls.some((pull) => pull.number === number)) throw notFound();
      const events = repository.issueEvents.get(number) ?? [];
      const { page, headers } = paginate(request, state.origins.api, events);
      return json(200, page, headers);
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/activity$`),
    handler: (state, request, _m, repository) => {
      const query = request.url.searchParams;
      const ref = query.get("ref");
      const wanted = ref === null || ref.startsWith("refs/") ? ref : `refs/heads/${ref}`;
      const type = query.get("activity_type");
      const entries = repository.activity
        .filter(
          (entry) =>
            (wanted === null || entry.ref === wanted) &&
            (type === null || entry.activity_type === type),
        )
        .reverse();
      const { page, headers } = paginate(request, state.origins.api, entries);
      return json(200, page, headers);
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/compare/([0-9a-f]{40})\\.\\.\\.([0-9a-f]{40})$`),
    handler: (_state, _request, match, repository) => {
      const counts = divergence(repository.gitDir, match[3] as string, match[4] as string);
      if (counts === undefined) throw notFound();
      const status =
        counts.ahead === 0 && counts.behind === 0
          ? "identical"
          : counts.behind === 0
            ? "ahead"
            : counts.ahead === 0
              ? "behind"
              : "diverged";
      return json(200, { ahead_by: counts.ahead, behind_by: counts.behind, status });
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/actions/workflows/([^/]+)/runs$`),
    handler: (state, request, match, repository) => {
      const workflow = decodeURIComponent(match[3] as string);
      const query = request.url.searchParams;
      const runs = repository.workflowRuns
        .filter(
          (run) =>
            (/^[0-9]+$/u.test(workflow)
              ? String(run.workflow_id) === workflow
              : run.path.replace(/@.*$/u, "").split("/").pop() === workflow) &&
            (query.get("head_sha") === null || run.head_sha === query.get("head_sha")) &&
            (query.get("branch") === null || run.head_branch === query.get("branch")) &&
            (query.get("event") === null || run.event === query.get("event")),
        )
        .sort((a, b) => b.id - a.id);
      const { page, headers } = paginate(request, state.origins.api, runs);
      return json(
        200,
        {
          total_count: runs.length,
          workflow_runs: page.map((run) => workflowRunJson(state, repository, run)),
        },
        headers,
      );
    },
  },

  // Git database: refs, commits and annotated tags.
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/git/ref/(.+)$`),
    handler: (state, _request, match, repository) => {
      const ref = `refs/${match[3] as string}`;
      const sha = refTarget(repository.gitDir, ref);
      if (sha === undefined || !listRefs(repository.gitDir, ref).some((entry) => entry.ref === ref))
        throw notFound();
      return json(200, refJson(state, repository, ref, sha));
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/git/matching-refs/(.*)$`),
    handler: (state, _request, match, repository) => {
      const prefix = `refs/${match[3] as string}`;
      const refs = listRefs(repository.gitDir, "refs/").filter((entry) =>
        entry.ref.startsWith(prefix),
      );
      return json(
        200,
        refs.map((entry) => refJson(state, repository, entry.ref, entry.sha)),
      );
    },
  },
  {
    method: "POST",
    pattern: new RegExp(`^${REPO}/git/refs$`),
    handler: (state, request, _m, repository) => {
      requireWrite(state, request.actor, repository);
      const body = parseJson(request);
      const ref = body.ref;
      const sha = body.sha;
      if (typeof ref !== "string" || !/^refs\/[^/]+\/.+/.test(ref)) {
        throw new GitHubError(
          422,
          "Reference name must start with 'refs/' and have at least two slashes.",
        );
      }
      if (typeof sha !== "string" || objectType(repository.gitDir, sha) === undefined) {
        throw new GitHubError(422, "Object does not exist");
      }
      if (refTarget(repository.gitDir, ref) !== undefined)
        throw new GitHubError(422, "Reference already exists");
      changeRef(state, repository, request.actor, ref, ZERO_SHA, sha);
      return json(201, refJson(state, repository, ref, sha));
    },
  },
  {
    method: "PATCH",
    pattern: new RegExp(`^${REPO}/git/refs/(.+)$`),
    handler: (state, request, match, repository) => {
      requireWrite(state, request.actor, repository);
      const ref = `refs/${match[3] as string}`;
      const body = parseJson(request);
      const current = refTarget(repository.gitDir, ref);
      if (current === undefined) throw new GitHubError(422, "Reference does not exist");
      const sha = body.sha;
      if (typeof sha !== "string" || objectType(repository.gitDir, sha) === undefined) {
        throw new GitHubError(422, "Object does not exist");
      }
      if (body.force !== true && !isAncestor(repository.gitDir, current, sha)) {
        throw new GitHubError(422, "Update is not a fast forward");
      }
      changeRef(state, repository, request.actor, ref, current, sha);
      return json(200, refJson(state, repository, ref, sha));
    },
  },
  {
    method: "DELETE",
    pattern: new RegExp(`^${REPO}/git/refs/(.+)$`),
    handler: (state, request, match, repository) => {
      requireWrite(state, request.actor, repository);
      const ref = `refs/${match[3] as string}`;
      const current = refTarget(repository.gitDir, ref);
      if (current === undefined) throw new GitHubError(422, "Reference does not exist");
      changeRef(state, repository, request.actor, ref, current, ZERO_SHA);
      return noContent();
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/git/commits/([0-9a-f]{40})$`),
    handler: (state, _request, match, repository) => {
      const sha = match[3] as string;
      const commit = readCommit(repository.gitDir, sha);
      if (commit === undefined) throw notFound();
      return json(200, {
        sha,
        url: `${state.origins.api}/repos/${repository.fullName}/git/commits/${sha}`,
        tree: { sha: commit.tree },
        parents: commit.parents.map((parent) => ({ sha: parent })),
        message: commit.message,
      });
    },
  },
  {
    method: "POST",
    pattern: new RegExp(`^${REPO}/git/tags$`),
    handler: (state, request, _m, repository) => {
      requireWrite(state, request.actor, repository);
      const body = parseJson(request);
      const { tag, message, object, type } = body;
      if (typeof tag !== "string" || typeof message !== "string" || typeof object !== "string") {
        throw validationFailed([{ resource: "Tag", code: "missing_field" }]);
      }
      const objectKind = typeof type === "string" ? type : "commit";
      if (objectType(repository.gitDir, object) !== objectKind)
        throw new GitHubError(422, "Object does not exist");
      const tagger = (body.tagger ?? {}) as { name?: unknown; email?: unknown };
      const name = typeof tagger.name === "string" ? tagger.name : actorLabel(request.actor);
      const email = typeof tagger.email === "string" ? tagger.email : "noreply@example.invalid";
      let sha: string;
      try {
        sha = writeTagObject(repository.gitDir, {
          object,
          type: objectKind,
          tag,
          tagger: `${name} <${email}> ${Math.floor(Date.now() / 1000)} +0000`,
          message,
        });
      } catch {
        throw validationFailed([{ resource: "Tag", code: "invalid" }]);
      }
      return json(201, tagJson(state, repository, sha));
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/git/tags/([0-9a-f]{40})$`),
    handler: (state, _request, match, repository) =>
      json(200, tagJson(state, repository, match[3] as string)),
  },

  // Releases.
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/releases$`),
    handler: (state, request, _m, repository) => {
      const writer = canWrite(state, request.actor, repository);
      const releases = repository.releases
        .filter((release) => writer || !release.draft)
        .sort((a, b) => b.id - a.id);
      const { page, headers } = paginate(request, state.origins.api, releases);
      return json(
        200,
        page.map((release) => releaseJson(state, repository, release)),
        headers,
      );
    },
  },
  {
    method: "POST",
    pattern: new RegExp(`^${REPO}/releases$`),
    handler: (state, request, _m, repository) => {
      requireWrite(state, request.actor, repository);
      const body = parseJson(request);
      const tagName = stringField(body, "tag_name");
      if (tagName === undefined || tagName === "") {
        throw validationFailed([{ resource: "Release", code: "missing_field", field: "tag_name" }]);
      }
      if (repository.reservedTags.has(tagName)) throw reservedTagRefusal();
      const release: Release = {
        id: state.nextId(),
        tagName,
        targetCommitish: stringField(body, "target_commitish") ?? repository.defaultBranch,
        name: stringField(body, "name") ?? tagName,
        body: stringField(body, "body") ?? "",
        draft: booleanField(body, "draft") ?? false,
        prerelease: booleanField(body, "prerelease") ?? false,
        immutable: false,
        createdAt: new Date().toISOString(),
        publishedAt: null,
        author: actorLabel(request.actor),
        assets: [],
      };
      // Published at creation: the tag is made (or refused) before the release exists at all.
      if (!release.draft) {
        release.draft = true;
        publish(state, repository, request.actor, release, body.make_latest);
      }
      repository.releases.push(release);
      return json(201, releaseJson(state, repository, release));
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/releases/latest$`),
    handler: (state, _request, _m, repository) => {
      const release = repository.releases.find(
        (candidate) => candidate.id === repository.latestReleaseId,
      );
      if (release === undefined || release.draft) throw notFound();
      return json(200, releaseJson(state, repository, release));
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/releases/tags/(.+)$`),
    handler: (state, _request, match, repository) => {
      // Drafts are never found by tag, whoever asks.
      const tag = decodeURIComponent(match[3] as string);
      const release = repository.releases.find(
        (candidate) => !candidate.draft && candidate.tagName === tag,
      );
      if (release === undefined) throw notFound();
      return json(200, releaseJson(state, repository, release));
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/releases/([0-9]+)$`),
    handler: (state, request, match, repository) =>
      json(
        200,
        releaseJson(
          state,
          repository,
          visibleRelease(state, request.actor, repository, Number(match[3])),
        ),
      ),
  },
  {
    method: "PATCH",
    pattern: new RegExp(`^${REPO}/releases/([0-9]+)$`),
    handler: (state, request, match, repository) => {
      requireWrite(state, request.actor, repository);
      const release = visibleRelease(state, request.actor, repository, Number(match[3]));
      const body = parseJson(request);
      const tagName = stringField(body, "tag_name");
      const target = stringField(body, "target_commitish");
      const draft = booleanField(body, "draft");
      if (release.immutable) {
        const moved =
          (tagName !== undefined && tagName !== release.tagName) ||
          (target !== undefined && target !== release.targetCommitish) ||
          draft === true;
        if (moved) throw immutableRefusal();
      }
      if (
        tagName !== undefined &&
        tagName !== release.tagName &&
        repository.reservedTags.has(tagName)
      ) {
        throw reservedTagRefusal();
      }
      const before = { tagName: release.tagName, targetCommitish: release.targetCommitish };
      if (tagName !== undefined) release.tagName = tagName;
      // GitHub keeps a draft's tag only while every edit names it: an edit that leaves a draft a draft
      // without `tag_name` (its notes, its target) makes it `untagged-<hash>`, and a lookup by tag no
      // longer finds it. What an edit that publishes it without `tag_name` does is not known here;
      // the release tool names the tag in every edit, so it never relies on either.
      else if (release.draft && draft !== false) release.tagName = untaggedName(release);
      if (target !== undefined) release.targetCommitish = target;
      try {
        if (release.draft && draft === false) {
          publish(state, repository, request.actor, release, body.make_latest);
        } else if (!release.draft && draft === true) {
          release.draft = true;
          release.publishedAt = null;
          if (repository.latestReleaseId === release.id) repository.latestReleaseId = null;
        } else if (!release.draft && tagName !== undefined && tagName !== before.tagName) {
          const ref = `refs/tags/${release.tagName}`;
          if (refTarget(repository.gitDir, ref) === undefined) {
            const commit = resolveCommit(repository.gitDir, release.targetCommitish);
            if (commit === undefined) {
              throw validationFailed([
                { resource: "Release", code: "invalid", field: "target_commitish" },
              ]);
            }
            changeRef(state, repository, request.actor, ref, ZERO_SHA, commit);
          }
        }
      } catch (error) {
        release.tagName = before.tagName;
        release.targetCommitish = before.targetCommitish;
        throw error;
      }
      const name = stringField(body, "name");
      const notes = stringField(body, "body");
      const prerelease = booleanField(body, "prerelease");
      if (name !== undefined) release.name = name;
      if (notes !== undefined) release.body = notes;
      if (prerelease !== undefined) release.prerelease = prerelease;
      return json(200, releaseJson(state, repository, release));
    },
  },
  {
    method: "DELETE",
    pattern: new RegExp(`^${REPO}/releases/([0-9]+)$`),
    handler: (state, request, match, repository) => {
      requireWrite(state, request.actor, repository);
      const release = visibleRelease(state, request.actor, repository, Number(match[3]));
      // Deleting an immutable release keeps its tag and reserves the name for good.
      if (release.immutable) repository.reservedTags.add(release.tagName);
      repository.releases.splice(repository.releases.indexOf(release), 1);
      if (repository.latestReleaseId === release.id) repository.latestReleaseId = null;
      return noContent();
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/releases/([0-9]+)/assets$`),
    handler: (state, request, match, repository) => {
      const release = visibleRelease(state, request.actor, repository, Number(match[3]));
      const { page, headers } = paginate(request, state.origins.api, release.assets);
      return json(
        200,
        page.map((asset) => assetJson(state, repository, release, asset)),
        headers,
      );
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/releases/assets/([0-9]+)$`),
    handler: (state, request, match, repository) => {
      const { release, asset } = findAsset(state, request.actor, repository, Number(match[3]));
      if ((request.headers.accept ?? "").includes("application/octet-stream")) {
        return { status: 302, headers: { location: state.signedAssetUrl(asset) } };
      }
      return json(200, assetJson(state, repository, release, asset));
    },
  },
  {
    method: "DELETE",
    pattern: new RegExp(`^${REPO}/releases/assets/([0-9]+)$`),
    handler: (state, request, match, repository) => {
      requireWrite(state, request.actor, repository);
      const { release, asset } = findAsset(state, request.actor, repository, Number(match[3]));
      if (release.immutable) throw immutableRefusal();
      release.assets.splice(release.assets.indexOf(asset), 1);
      return noContent();
    },
  },

  // Artifact attestations (what actions/attest-build-provenance stores).
  {
    method: "POST",
    pattern: new RegExp(`^${REPO}/attestations$`),
    handler: (state, request, _m, repository) => {
      requireWrite(state, request.actor, repository);
      const bundle = parseJson(request).bundle;
      if (typeof bundle !== "object" || bundle === null) {
        throw validationFailed([
          { resource: "Attestation", code: "missing_field", field: "bundle" },
        ]);
      }
      const subjectDigests = attestedDigests(bundle as Record<string, unknown>);
      if (subjectDigests.length === 0)
        throw validationFailed([{ resource: "Attestation", code: "invalid", field: "bundle" }]);
      const attestation = {
        id: state.nextId(),
        bundle: bundle as Record<string, unknown>,
        subjectDigests,
        createdAt: new Date().toISOString(),
      };
      repository.attestations.push(attestation);
      return json(201, { id: attestation.id });
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${REPO}/attestations/(sha256:[0-9a-f]{64})$`),
    handler: (state, request, match, repository) => {
      // GitHub asks a token for Attestations: read here, and serves a public repository's store
      // without it to anyone, and to a job's own token with Contents only (measured on GitHub's
      // runners, #198). The release App's token, whose grant names Contents only, is refused, so the
      // tools never rely on it here.
      if (request.actor.kind === "app") throw notAccessibleByIntegration();
      const digest = match[3] as string;
      const found = repository.attestations.filter((attestation) =>
        attestation.subjectDigests.includes(digest),
      );
      if (found.length === 0) throw notFound();
      const { page, headers } = paginate(request, state.origins.api, found);
      return json(
        200,
        {
          attestations: page.map((attestation) => ({
            bundle: attestation.bundle,
            repository_id: repository.id,
          })),
        },
        headers,
      );
    },
  },
];

function workflowRunJson(
  state: RestState,
  repository: Repository,
  run: Repository["workflowRuns"][number],
) {
  const self = { id: repository.id, full_name: repository.fullName };
  return {
    ...run,
    html_url: `${state.origins.web}/${repository.fullName}/actions/runs/${run.id}`,
    repository: self,
    // The fake has no forks: every run is of a branch of this repository.
    head_repository: self,
    // GitHub lists a run's pull requests only while they are open.
    pull_requests: repository.pulls
      .filter(
        (pull) =>
          pull.state === "open" &&
          pull.head.sha === run.head_sha &&
          pull.head.ref === run.head_branch,
      )
      .map((pull) => ({ number: pull.number })),
  };
}

function pullJson(state: RestState, repository: Repository, pull: Repository["pulls"][number]) {
  const self = { full_name: repository.fullName };
  return {
    ...pull,
    head: { ...pull.head, repo: self },
    base: { ...pull.base, repo: self },
    // A listing states only when a pull request merged, never `merged` itself.
    merged_at: pull.merged ? pull.closed_at : null,
    url: `${state.origins.api}/repos/${repository.fullName}/pulls/${pull.number}`,
    html_url: `${state.origins.web}/${repository.fullName}/pull/${pull.number}`,
  };
}

function tagJson(state: RestState, repository: Repository, sha: string) {
  const tag = readTagObject(repository.gitDir, sha);
  if (tag === undefined) throw notFound();
  return {
    sha,
    url: `${state.origins.api}/repos/${repository.fullName}/git/tags/${sha}`,
    tag: tag.tag,
    message: tag.message,
    tagger: { name: tag.tagger.replace(/ <.*$/, "") },
    object: { sha: tag.object, type: tag.type },
  };
}

function findAsset(state: RestState, actor: Actor, repository: Repository, id: number) {
  for (const release of repository.releases) {
    const asset = release.assets.find((candidate) => candidate.id === id);
    if (asset === undefined) continue;
    if (release.draft && !canWrite(state, actor, repository)) break;
    return { release, asset };
  }
  throw notFound();
}

/** The `sha256:` digests a bundle's in-toto statement names, read from its DSSE envelope. */
export function attestedDigests(bundle: Record<string, unknown>): string[] {
  try {
    const envelope = bundle.dsseEnvelope as { payload?: unknown } | undefined;
    if (typeof envelope?.payload !== "string") return [];
    const statement = JSON.parse(Buffer.from(envelope.payload, "base64").toString("utf8")) as {
      subject?: Array<{ digest?: { sha256?: unknown } }>;
    };
    return (statement.subject ?? [])
      .map((subject) => subject.digest?.sha256)
      .filter((value): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value))
      .map((value) => `sha256:${value}`);
  } catch {
    return [];
  }
}

/** Answers one request to the API host. */
export function handleApi(state: RestState, request: RestRequest): Reply {
  for (const route of routes) {
    if (route.method !== request.method) continue;
    const match = request.url.pathname.match(route.pattern);
    if (match === null) continue;
    const repository = readable(
      state,
      request.actor,
      decodeURIComponent(match[1] as string),
      decodeURIComponent(match[2] as string),
    );
    return route.handler(state, request, match, repository);
  }
  throw notFound();
}

/** Answers one request to the upload host: `POST /repos/{owner}/{repo}/releases/{id}/assets?name=`. */
export function handleUpload(state: RestState, request: RestRequest): Reply {
  const match = request.url.pathname.match(
    /^\/repos\/([^/]+)\/([^/]+)\/releases\/([0-9]+)\/assets$/,
  );
  if (request.method !== "POST" || match === null) throw notFound();
  const repository = readable(
    state,
    request.actor,
    decodeURIComponent(match[1] as string),
    decodeURIComponent(match[2] as string),
  );
  requireWrite(state, request.actor, repository);
  const release = visibleRelease(state, request.actor, repository, Number(match[3]));
  const name = request.url.searchParams.get("name");
  if (name === null || name === "")
    throw validationFailed([{ resource: "ReleaseAsset", code: "missing_field", field: "name" }]);
  if (release.immutable) throw immutableRefusal();
  if (release.assets.some((asset) => asset.name === name)) {
    throw validationFailed([{ resource: "ReleaseAsset", code: "already_exists", field: "name" }]);
  }
  const asset: ReleaseAsset = {
    id: state.nextId(),
    name,
    label: request.url.searchParams.get("label") ?? "",
    contentType:
      typeof request.headers["content-type"] === "string"
        ? request.headers["content-type"]
        : "application/octet-stream",
    bytes: Buffer.from(request.body),
    digest: `sha256:${createHash("sha256").update(request.body).digest("hex")}`,
    createdAt: new Date().toISOString(),
    uploader: actorLabel(request.actor),
  };
  release.assets.push(asset);
  return json(201, assetJson(state, repository, release, asset));
}

/**
 * Answers the two pages of the web host that the setup line looks at: the front page, for GitHub's clock,
 * and `/{owner}/{repo}/releases/latest`, which leads to the newest full release, or to the list while
 * there is none.
 */
export function handlePage(state: RestState, request: RestRequest): Reply | undefined {
  const { pathname } = request.url;
  const match = pathname.match(/^\/([^/]+)\/([^/]+)\/releases\/latest$/);
  if (pathname !== "/" && match === null) return undefined;
  if (request.method !== "GET" && request.method !== "HEAD") throw notFound();
  if (match === null) {
    return {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: Buffer.from("<title>GitHub</title>"),
    };
  }
  const repository = readable(
    state,
    request.actor,
    decodeURIComponent(match[1] as string),
    decodeURIComponent(match[2] as string),
  );
  const release = repository.releases.find(({ id }) => id === repository.latestReleaseId);
  const releases = `${state.origins.web}/${repository.fullName}/releases`;
  return {
    status: 302,
    headers: { location: release === undefined ? releases : `${releases}/tag/${release.tagName}` },
  };
}

/** Answers `GET /{owner}/{repo}/releases/download/{tag}/{name}` on the web host: a redirect to the bytes. */
export function handleDownload(state: RestState, request: RestRequest): Reply | undefined {
  const match = request.url.pathname.match(
    /^\/([^/]+)\/([^/]+)\/releases\/download\/([^/]+)\/([^/]+)$/,
  );
  if (match === null) return undefined;
  if (request.method !== "GET" && request.method !== "HEAD") throw notFound();
  const repository = readable(
    state,
    request.actor,
    decodeURIComponent(match[1] as string),
    decodeURIComponent(match[2] as string),
  );
  const tag = decodeURIComponent(match[3] as string);
  const name = decodeURIComponent(match[4] as string);
  const release = repository.releases.find(
    (candidate) => !candidate.draft && candidate.tagName === tag,
  );
  const asset = release?.assets.find((candidate) => candidate.name === name);
  if (asset === undefined) throw notFound();
  return { status: 302, headers: { location: state.signedAssetUrl(asset) } };
}
