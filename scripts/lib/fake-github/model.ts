// The fake GitHub's state and the rules it enforces (ADR 0108 §15). TEST-ONLY: nothing here is used
// by an installation or by a real release. It models the parts of GitHub the release tooling, the
// installer and Signage's release tooling depend on, and the ways those parts refuse: who may read or
// write a repository, rulesets with their bypass actors (cumulative, as on GitHub), immutable releases
// and the tag names they reserve. It does not try to reproduce GitHub's error wording beyond what is
// documented; tools under test must decide from status codes and fields, never from message text.

/** What an actor may do in a repository. */
export type Permission = "none" | "read" | "write" | "admin";

/** A collaborator's role, as GitHub names them. */
export type RepositoryRoleName = "read" | "triage" | "write" | "maintain" | "admin";

/** The GitHub Actions app: check runs made by a workflow carry it (ADR 0108 §3). */
export const GITHUB_ACTIONS_APP = Object.freeze({ id: 15368, slug: "github-actions" });

/** GitHub's ids for repository roles in a ruleset's bypass list. */
export const REPOSITORY_ROLE_IDS: Readonly<Record<RepositoryRoleName, number>> = Object.freeze({
  read: 1,
  triage: 3,
  write: 4,
  maintain: 2,
  admin: 5,
});

const ROLE_RANK: Readonly<Record<RepositoryRoleName, number>> = Object.freeze({
  read: 1,
  triage: 2,
  write: 3,
  maintain: 4,
  admin: 5,
});

export const ZERO_SHA = "0000000000000000000000000000000000000000";

export interface UserAccount {
  readonly login: string;
  readonly id: number;
  /** An organization owner: matches an `OrganizationAdmin` bypass actor, and administers every repository. */
  readonly orgAdmin: boolean;
  /** The time zone GitHub knows for the user (an IANA name), which it writes a ruleset's times in. */
  readonly timeZone?: string;
}

export interface AppAccount {
  readonly slug: string;
  readonly id: number;
}

/** Who a request acts as, from its token (or none). */
export type Actor =
  | { readonly kind: "anonymous" }
  | { readonly kind: "user"; readonly login: string; readonly id: number }
  | {
      /** A GitHub App installation token. */
      readonly kind: "app";
      readonly slug: string;
      readonly appId: number;
      /** Full names (`owner/name`) the installation covers. */
      readonly repositories: readonly string[];
      readonly contents: "read" | "write";
    }
  | {
      /** A workflow job's `GITHUB_TOKEN`: the GitHub Actions app, on one repository. */
      readonly kind: "job";
      readonly repository: string;
      readonly contents: "read" | "write";
      readonly runId: number;
    };

export interface BypassActor {
  readonly actor_type: "OrganizationAdmin" | "RepositoryRole" | "Integration" | "DeployKey";
  readonly actor_id: number | null;
  readonly bypass_mode: "always" | "pull_request";
}

export interface RulesetRule {
  readonly type:
    | "creation"
    | "update"
    | "deletion"
    | "non_fast_forward"
    | "pull_request"
    | "required_status_checks";
  readonly parameters?: Readonly<Record<string, unknown>>;
}

export interface Ruleset {
  readonly id: number;
  readonly name: string;
  /**
   * "Organization" for one of the organization's rulesets that applies to the repository: GitHub
   * lists it among the repository's (`includes_parents`), and shows its bypass list only to those who
   * may edit it, the organization's owners.
   */
  readonly source_type: "Repository" | "Organization";
  readonly target: "branch" | "tag";
  readonly enforcement: "active" | "disabled" | "evaluate";
  readonly conditions: {
    readonly ref_name: { readonly include: readonly string[]; readonly exclude: readonly string[] };
  };
  readonly rules: readonly RulesetRule[];
  readonly bypass_actors: readonly BypassActor[];
  /** When it was made, and when it last changed, its bypass list included, as GitHub reports them. */
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CheckRun {
  readonly id: number;
  readonly name: string;
  readonly head_sha: string;
  readonly status: "queued" | "in_progress" | "completed";
  readonly conclusion: string | null;
  readonly app: { readonly id: number; readonly slug: string };
  readonly check_suite: { readonly id: number };
}

export interface WorkflowRun {
  readonly id: number;
  /** The workflow's id: one per workflow file. */
  readonly workflow_id: number;
  readonly name: string;
  readonly path: string;
  readonly event: string;
  readonly head_branch: string;
  readonly head_sha: string;
  readonly check_suite_id: number;
  readonly run_attempt: number;
  readonly status: "completed" | "in_progress" | "queued";
  readonly conclusion: string | null;
  readonly created_at: string;
}

export interface PullRequest {
  readonly number: number;
  readonly title: string;
  state: "open" | "closed";
  merged: boolean;
  merge_commit_sha: string | null;
  readonly head: { readonly ref: string; readonly sha: string };
  /** Changed by a retarget, which GitHub records as a `base_ref_changed` event. */
  base: { readonly ref: string };
  readonly created_at: string;
  closed_at: string | null;
}

/** A change of a branch, as the repository activity API reports it. */
export interface Activity {
  readonly id: number;
  readonly ref: string;
  readonly before: string;
  readonly after: string;
  readonly activity_type: "push" | "force_push" | "branch_creation" | "branch_deletion";
  readonly timestamp: string;
}

/** An issue timeline event GitHub records on a pull request. */
export interface IssueEvent {
  readonly id: number;
  readonly event: string;
  readonly created_at: string;
}

export interface ReleaseAsset {
  readonly id: number;
  readonly name: string;
  readonly label: string;
  readonly contentType: string;
  readonly bytes: Buffer;
  readonly digest: string;
  readonly createdAt: string;
  readonly uploader: string;
}

export interface Release {
  readonly id: number;
  tagName: string;
  targetCommitish: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  immutable: boolean;
  readonly createdAt: string;
  publishedAt: string | null;
  readonly author: string;
  readonly assets: ReleaseAsset[];
}

/** An artifact attestation stored through the attestations API: a Sigstore bundle and its subjects. */
export interface Attestation {
  readonly id: number;
  readonly bundle: Readonly<Record<string, unknown>>;
  /** `sha256:<hex>` for each subject of the attested statement. */
  readonly subjectDigests: readonly string[];
  readonly createdAt: string;
}

export interface Repository {
  readonly id: number;
  /** The owner's numeric id, which a release attestation's certificate names (ADR 0108 §18). */
  readonly ownerId: number;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  visibility: "public" | "private";
  readonly defaultBranch: string;
  /** The repository setting: a release published while it is on becomes immutable. */
  immutableReleases: boolean;
  readonly collaborators: Map<string, RepositoryRoleName>;
  readonly rulesets: Ruleset[];
  readonly checkRuns: CheckRun[];
  readonly workflowRuns: WorkflowRun[];
  readonly pulls: PullRequest[];
  /** Every change of a branch, oldest first. */
  readonly activity: Activity[];
  /** Pull request events by number. */
  readonly issueEvents: Map<number, IssueEvent[]>;
  readonly releases: Release[];
  /** The release `releases/latest` answers with: set when a release is published as latest. */
  latestReleaseId: number | null;
  readonly attestations: Attestation[];
  /** Tags once used by an immutable release that was deleted: never usable by a release again. */
  readonly reservedTags: Set<string>;
  /** The bare Git repository on disk. */
  readonly gitDir: string;
}

/** What a ref update is, as a ruleset sees it. */
export interface RefChange {
  readonly ref: string;
  readonly oldSha: string;
  readonly newSha: string;
  /** For an update: whether the new commit descends from the old one. */
  readonly fastForward: boolean;
}

/** An error GitHub would answer with: the status and the JSON body. */
export class GitHubError extends Error {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;

  constructor(status: number, message: string, extra: Readonly<Record<string, unknown>> = {}) {
    super(message);
    this.status = status;
    this.body = Object.freeze({
      message,
      documentation_url: "https://docs.github.com/rest",
      status: String(status),
      ...extra,
    });
  }
}

export const notFound = () => new GitHubError(404, "Not Found");

export function validationFailed(
  errors: readonly Readonly<Record<string, unknown>>[],
  message = "Validation Failed",
): GitHubError {
  return new GitHubError(422, message, { errors });
}

/** The refusal GitHub gives an integration (app or job token) that lacks a permission. */
export const notAccessibleByIntegration = () =>
  new GitHubError(403, "Resource not accessible by integration");

export function actorLabel(actor: Actor): string {
  switch (actor.kind) {
    case "anonymous":
      return "anonymous";
    case "user":
      return actor.login;
    case "app":
      return `${actor.slug}[bot]`;
    case "job":
      return "github-actions[bot]";
  }
}

/** What `actor` may do in `repository`. */
export function permissionOf(
  repository: Repository,
  actor: Actor,
  users: ReadonlyMap<string, UserAccount>,
): Permission {
  const publicRead: Permission = repository.visibility === "public" ? "read" : "none";
  switch (actor.kind) {
    case "anonymous":
      return publicRead;
    case "user": {
      if (users.get(actor.login)?.orgAdmin === true) return "admin";
      const role = repository.collaborators.get(actor.login);
      if (role === undefined) return publicRead;
      if (role === "admin") return "admin";
      return ROLE_RANK[role] >= ROLE_RANK.write ? "write" : "read";
    }
    case "app":
      return actor.repositories.includes(repository.fullName) ? actor.contents : publicRead;
    case "job":
      return actor.repository === repository.fullName ? actor.contents : publicRead;
  }
}

export function atLeast(permission: Permission, needed: Exclude<Permission, "none">): boolean {
  const rank: Record<Permission, number> = { none: 0, read: 1, write: 2, admin: 3 };
  return rank[permission] >= rank[needed];
}

/** A ruleset ref pattern (fnmatch, as GitHub documents it: `*` stops at `/`, `**` does not). */
function patternMatches(pattern: string, ref: string, repository: Repository): boolean {
  if (pattern === "~ALL") return true;
  if (pattern === "~DEFAULT_BRANCH") return ref === `refs/heads/${repository.defaultBranch}`;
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
      expression += character.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${expression}$`).test(ref);
}

/** The active rulesets that cover `ref` (refs/heads/... or refs/tags/...). */
export function rulesetsFor(repository: Repository, ref: string): Ruleset[] {
  const target = ref.startsWith("refs/heads/")
    ? "branch"
    : ref.startsWith("refs/tags/")
      ? "tag"
      : undefined;
  if (target === undefined) return [];
  return repository.rulesets.filter(
    (ruleset) =>
      ruleset.enforcement === "active" &&
      ruleset.target === target &&
      ruleset.conditions.ref_name.include.some((pattern) =>
        patternMatches(pattern, ref, repository),
      ) &&
      !ruleset.conditions.ref_name.exclude.some((pattern) =>
        patternMatches(pattern, ref, repository),
      ),
  );
}

/** Whether `actor` is on `ruleset`'s bypass list. */
export function canBypass(
  ruleset: Ruleset,
  actor: Actor,
  repository: Repository,
  users: ReadonlyMap<string, UserAccount>,
): boolean {
  return ruleset.bypass_actors.some((bypass) => {
    if (bypass.bypass_mode !== "always") return false;
    switch (bypass.actor_type) {
      case "OrganizationAdmin":
        return actor.kind === "user" && users.get(actor.login)?.orgAdmin === true;
      case "RepositoryRole": {
        if (actor.kind !== "user") return false;
        const role =
          users.get(actor.login)?.orgAdmin === true
            ? "admin"
            : repository.collaborators.get(actor.login);
        const wanted = (Object.keys(REPOSITORY_ROLE_IDS) as RepositoryRoleName[]).find(
          (name) => REPOSITORY_ROLE_IDS[name] === bypass.actor_id,
        );
        return role !== undefined && wanted !== undefined && ROLE_RANK[role] >= ROLE_RANK[wanted];
      }
      case "Integration":
        return (
          (actor.kind === "app" && actor.appId === bypass.actor_id) ||
          (actor.kind === "job" && bypass.actor_id === GITHUB_ACTIONS_APP.id)
        );
      case "DeployKey":
        return false;
      default:
        return false;
    }
  });
}

const RULE_MESSAGES: Readonly<Record<RulesetRule["type"], string>> = Object.freeze({
  creation: "Cannot create ref due to creations being restricted.",
  update: "Cannot update this protected ref.",
  deletion: "Cannot delete this protected ref.",
  non_fast_forward: "Cannot force-push to this branch",
  pull_request: "Changes must be made through a pull request.",
  required_status_checks: "Required status checks are expected.",
});

/**
 * Why GitHub would refuse `change` by `actor`, or an empty list. Rulesets apply cumulatively: a ref
 * covered by several is refused when any of them forbids the change and `actor` cannot bypass that
 * one, whatever the others allow. A tag that belongs to a published immutable release can never be
 * moved or deleted.
 */
export function refViolations(
  repository: Repository,
  actor: Actor,
  change: RefChange,
  users: ReadonlyMap<string, UserAccount>,
): string[] {
  const creating = change.oldSha === ZERO_SHA;
  const deleting = change.newSha === ZERO_SHA;
  const wanted = new Set<RulesetRule["type"]>();
  if (creating) {
    wanted.add("creation");
  } else if (deleting) {
    wanted.add("deletion");
  } else {
    wanted.add("update");
    wanted.add("pull_request");
    wanted.add("required_status_checks");
    if (!change.fastForward) wanted.add("non_fast_forward");
  }
  const reasons: string[] = [];
  for (const ruleset of rulesetsFor(repository, change.ref)) {
    if (canBypass(ruleset, actor, repository, users)) continue;
    for (const rule of ruleset.rules) {
      if (wanted.has(rule.type)) reasons.push(RULE_MESSAGES[rule.type]);
    }
  }
  if (!creating && change.ref.startsWith("refs/tags/")) {
    const tag = change.ref.slice("refs/tags/".length);
    if (repository.releases.some((release) => release.tagName === tag && release.immutable)) {
      reasons.push("Cannot change a tag that belongs to an immutable release.");
    }
  }
  return [...new Set(reasons)];
}

export function ruleViolationError(reasons: readonly string[]): GitHubError {
  return new GitHubError(422, `Repository rule violations found\n\n${reasons.join("\n")}\n\n`);
}

/** Records a change of a branch the way the repository activity API reports it; tags are not branches. */
export function recordActivity(
  repository: Repository,
  change: RefChange,
  id: number,
  timestamp: string,
): void {
  if (!change.ref.startsWith("refs/heads/")) return;
  const activityType =
    change.oldSha === ZERO_SHA
      ? "branch_creation"
      : change.newSha === ZERO_SHA
        ? "branch_deletion"
        : change.fastForward
          ? "push"
          : "force_push";
  repository.activity.push({
    activity_type: activityType,
    after: change.newSha,
    before: change.oldSha,
    id,
    ref: change.ref,
    timestamp,
  });
}
