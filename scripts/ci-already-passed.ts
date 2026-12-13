/**
 * Has a pull request's CI run already passed on exactly the files the merge queue is about to test
 * (ADR 0120)?
 *
 * A merge queue entry is a merge commit of the queue's base and one pull request's head. A pull
 * request run tests GitHub's test merge of that head into the pull request's base branch as it stood
 * then, and runs the workflow file of that test merge. When the head already contains the queue's
 * base, and the base branch was `main` and has only moved forward since, both merges have exactly the
 * head's files, the workflow file among them, and running the whole suite again tests nothing new.
 *
 * GitHub never reports which commit a pull request run tested, and nothing a run says about itself
 * is evidence (a run's own output is written by the code it is judging). So every fact here is one
 * GitHub records: the queue's commit and its parents, the pull request, every pull request from its
 * branch, when GitHub received each push of the head (the repository's activity), when the pull
 * request was retargeted (its events), whether `main` was ever rewritten, and the run's jobs. A queue
 * run may reuse a pull request run only when all of these hold, and runs everything otherwise:
 *
 * 1. this is a `merge_group` run of `ci.yml` on a merge commit of exactly two parents, the group's
 *    base and the head of the pull request the queue's branch names;
 * 2. the head contains the base (GitHub's comparison: the head is not behind it), and the head's tree
 *    is the queue commit's tree;
 * 3. that pull request is from a branch of this repository into `main`, and its head is still this
 *    head; every other pull request ever opened from that branch was closed before GitHub first
 *    received this head on it;
 * 4. the pull request was last retargeted before GitHub first received this head on its branch, so
 *    every run on this head merged it into `main`;
 * 5. `main` was neither force-pushed nor deleted since GitHub first received this head, so the `main`
 *    any of those runs merged with is contained in the base;
 * 6. the newest pull request run of `ci.yml` on this head, from that branch, created before this run,
 *    completed and succeeded, every job of its latest attempt succeeded (a re-run tests the commit its
 *    first attempt tested), and every check `main` requires is one of them, reported by the GitHub
 *    Actions app.
 *
 * Anything that cannot be read or does not match runs everything: this never fails a run, it only
 * declines to skip one. Only Node's built-in modules and the release tooling's GitHub transport, so
 * the job installs nothing.
 */

import { appendFile, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import {
  api,
  CI_WORKFLOW,
  GITHUB_ACTIONS_APP_ID,
  type GitHubEnvironment,
  mainProtection,
  pages,
} from "./release-github.ts";

/** The job that decides, in a queue run, whether to reuse a pull request run. */
export const QUEUE_REUSE_JOB = "queue-reuse";

/**
 * What the verdict does. `report` runs everything and says what it would have reused; `reuse` lets
 * the jobs reuse that run. Anything else is `report`.
 */
export type Mode = "report" | "reuse";
export const modeOf = (value: string | undefined): Mode => (value === "reuse" ? "reuse" : "report");

const SHA = /^[0-9a-f]{40}$/u;
const QUEUE_BRANCH = /^gh-readonly-queue\/main\/pr-([1-9][0-9]{0,9})-([0-9a-f]{40})$/u;
/** The activity that sets a branch to a commit. */
const SETS_BRANCH: ReadonlySet<string> = new Set(["push", "force_push", "branch_creation"]);

/** What this run is, as GitHub describes it to the job. */
export interface ThisRun {
  /** `GITHUB_EVENT_NAME`. */
  readonly event: string;
  /** `GITHUB_SHA`: for a queue run, the commit `main` would become. */
  readonly commit: string;
  /** `GITHUB_RUN_ID`. */
  readonly runId: string;
  /** The queue's `merge_group.base_sha`, from the event payload. */
  readonly baseSha: string | undefined;
}

export interface Evidence {
  /** The pull request run that passed. */
  readonly runId: number;
  readonly runUrl: string;
  readonly pullRequest: number;
  /** The pull request's head. */
  readonly headSha: string;
  /** The tree the head, its test merge, and the queue's commit all have. */
  readonly tree: string;
}

export interface Verdict {
  readonly alreadyPassed: boolean;
  readonly evidence?: Evidence;
  /** Why, in words, for the run's log and its summary. */
  readonly reason: string;
}

interface RunJson {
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

interface JobJson {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
}

interface CommitJson {
  readonly sha?: string;
  readonly tree?: { readonly sha?: string };
  readonly parents?: readonly { readonly sha?: string }[];
}

interface PullJson {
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
  readonly after: string;
  readonly ref: string;
  readonly timestamp: string;
}

interface EventJson {
  readonly event: string;
  readonly created_at: string;
}

interface CompareJson {
  readonly status?: string;
  readonly behind_by?: number;
}

const no = (reason: string): Verdict => ({ alreadyPassed: false, reason });

/** A workflow command's message, escaped as GitHub reads it: a line break can never start a command. */
export const commandMessage = (text: string) =>
  text.replace(/%/gu, "%25").replace(/\r/gu, "%0D").replace(/\n/gu, "%0A");
const workflowPath = (run: RunJson) => run.path.replace(/@.*$/u, "");
/** A GitHub time as milliseconds, or NaN, which every comparison refuses. */
const at = (time: string | null | undefined) => (typeof time === "string" ? Date.parse(time) : NaN);
const ours = (
  environment: GitHubEnvironment,
  repo: { readonly full_name?: string } | null | undefined,
) => repo?.full_name === environment.repository;

async function commitOf(environment: GitHubEnvironment, sha: string) {
  const found = await api<CommitJson>(environment, "GET", `/git/commits/${sha}`, {
    accept404: true,
  });
  const tree = found?.tree?.sha;
  const parents = (found?.parents ?? []).map((parent) => parent.sha ?? "");
  if (
    found?.sha !== sha ||
    tree === undefined ||
    !SHA.test(tree) ||
    !parents.every((p) => SHA.test(p))
  ) {
    return undefined;
  }
  return { parents, tree };
}

/** The repository's activity on one branch, newest first, as GitHub recorded it. */
function activityOn(environment: GitHubEnvironment, branch: string, type?: string) {
  const ref = encodeURIComponent(`refs/heads/${branch}`);
  const filter = type === undefined ? "" : `&activity_type=${type}`;
  return pages<ActivityJson>(environment, `/activity?ref=${ref}${filter}`);
}

/**
 * The decision itself. Throws only when GitHub cannot be read; the caller runs everything then.
 */
export async function alreadyPassed(
  environment: GitHubEnvironment,
  run: ThisRun,
): Promise<Verdict> {
  if (run.event !== "merge_group") {
    return no(
      `A ${run.event || "non-queue"} run tests everything; only the merge queue reuses a run.`,
    );
  }
  if (!SHA.test(run.commit) || run.baseSha === undefined || !SHA.test(run.baseSha)) {
    return no("This run does not name its commit and the queue's base.");
  }
  if (!/^[1-9][0-9]{0,19}$/u.test(run.runId)) return no("This run does not name its run.");

  // 1. The queue's commit: this run's, the group's base merged with one pull request's head.
  const own = await api<RunJson>(environment, "GET", `/actions/runs/${run.runId}`);
  const queueBranch = QUEUE_BRANCH.exec(own?.head_branch ?? "");
  if (
    own === undefined ||
    workflowPath(own) !== CI_WORKFLOW ||
    own.event !== "merge_group" ||
    own.head_sha !== run.commit ||
    queueBranch === null ||
    queueBranch[2] !== run.baseSha
  ) {
    return no(`This run is not a merge queue run of ${CI_WORKFLOW} on ${run.commit}.`);
  }
  const number = Number(queueBranch[1]);
  const merged = await commitOf(environment, run.commit);
  if (merged === undefined) return no(`${run.commit} cannot be read.`);
  const [base, head] = merged.parents;
  if (merged.parents.length !== 2 || base !== run.baseSha || head === undefined) {
    return no(
      "The queue's commit is not one pull request merged onto the queue's base, so there is no single pull request run to compare with.",
    );
  }
  const short = head.slice(0, 8);

  // 2. The head already contains the base, so merging adds nothing: the head's files are the queue's.
  const comparison = await api<CompareJson>(
    environment,
    "GET",
    `/compare/${base}...${head}?per_page=1`,
    { accept404: true },
  );
  if (
    (comparison?.status !== "ahead" && comparison?.status !== "identical") ||
    comparison.behind_by !== 0
  ) {
    return no(
      `#${number}'s head ${short} does not contain the queue's base ${base.slice(0, 8)}: main has moved since, so everything runs.`,
    );
  }
  const headCommit = await commitOf(environment, head);
  if (headCommit === undefined || headCommit.tree !== merged.tree) {
    return no(`${short}'s files are not exactly ${run.commit.slice(0, 8)}'s.`);
  }

  // 3. The pull request, its branch, and nothing else ever opened from that branch around this head.
  const pull = await api<PullJson>(environment, "GET", `/pulls/${number}`, { accept404: true });
  if (
    pull === undefined ||
    pull.number !== number ||
    pull.base.ref !== "main" ||
    !ours(environment, pull.base.repo) ||
    !ours(environment, pull.head.repo) ||
    pull.head.sha !== head ||
    pull.head.ref === ""
  ) {
    return no(
      `#${number} is not a pull request from a branch of this repository into main at ${short}.`,
    );
  }
  const branch = pull.head.ref;
  const reached = (await activityOn(environment, branch))
    .filter(
      (entry) =>
        entry.ref === `refs/heads/${branch}` &&
        entry.after === head &&
        SETS_BRANCH.has(entry.activity_type),
    )
    .map((entry) => at(entry.timestamp));
  if (reached.length === 0 || reached.some(Number.isNaN)) {
    return no(`GitHub has no record of when ${short} reached ${branch}.`);
  }
  const firstReached = Math.min(...reached);
  const owner = environment.repository.split("/")[0] as string;
  const fromBranch = await pages<PullJson>(
    environment,
    `/pulls?head=${encodeURIComponent(`${owner}:${branch}`)}&state=all`,
  );
  if (!fromBranch.some((other) => other.number === number)) {
    return no(`GitHub does not list #${number} among the pull requests from ${branch}.`);
  }
  const other = fromBranch.find(
    (candidate) => candidate.number !== number && !(at(candidate.closed_at) < firstReached),
  );
  if (other !== undefined) {
    return no(
      `#${other.number}, from the same branch, was open when or after ${short} reached it, so a run on ${short} may be its.`,
    );
  }

  // 4. Every run on this head merged it into main: the last retarget came before the head did.
  const retargeted = (await pages<EventJson>(environment, `/issues/${number}/events`))
    .filter((event) => event.event === "base_ref_changed")
    .map((event) => at(event.created_at));
  if (retargeted.some((time) => !(time < firstReached))) {
    return no(
      `#${number} was retargeted after ${short} reached ${branch}, so a run on ${short} may have merged it into another branch.`,
    );
  }

  // 5. main only moved forward since, so every main those runs merged with is inside the base.
  for (const type of ["force_push", "branch_deletion"]) {
    const rewrites = await activityOn(environment, "main", type);
    if (rewrites.some((entry) => !(at(entry.timestamp) < firstReached))) {
      return no(`main was rewritten (${type}) after ${short} reached ${branch}.`);
    }
  }

  // 6. The newest pull request run on this head, from that branch, passed every required check.
  const required = (await mainProtection(environment)).requiredChecks;
  if (required.length === 0)
    return no("main requires no checks, so nothing says what must have passed.");
  const otherApp = required.find(
    (check) => check.integrationId !== undefined && check.integrationId !== GITHUB_ACTIONS_APP_ID,
  );
  if (otherApp !== undefined) {
    return no(
      `main requires "${otherApp.context}" from another app, which this workflow cannot vouch for.`,
    );
  }
  const candidates = (
    await pages<RunJson>(
      environment,
      `/actions/workflows/${own.workflow_id}/runs?event=pull_request&head_sha=${head}`,
      { key: "workflow_runs" },
    )
  )
    .filter(
      (candidate) =>
        candidate.id !== own.id &&
        candidate.workflow_id === own.workflow_id &&
        workflowPath(candidate) === CI_WORKFLOW &&
        candidate.event === "pull_request" &&
        candidate.head_sha === head &&
        candidate.head_branch === branch &&
        ours(environment, candidate.repository) &&
        ours(environment, candidate.head_repository) &&
        at(candidate.created_at) < at(own.created_at),
    )
    .sort((a, b) => b.id - a.id);
  const newest = candidates[0];
  if (newest === undefined) {
    return no(
      `No pull request run of ${CI_WORKFLOW} from ${branch} ran on ${short} before this one.`,
    );
  }
  // GitHub lists a run's pull requests only while they are open; any it lists must be this one.
  if ((newest.pull_requests ?? []).some((listed) => listed.number !== number)) {
    return no(`Run ${newest.id} belongs to another pull request.`);
  }
  // The newest run decides, as it does for the pull request's own required checks.
  if (newest.status !== "completed" || newest.conclusion !== "success") {
    return no(
      `The newest pull request run on ${short}, ${newest.id}, is ${newest.status === "completed" ? newest.conclusion : newest.status}.`,
    );
  }
  const jobs = await pages<JobJson>(environment, `/actions/runs/${newest.id}/jobs?filter=latest`, {
    key: "jobs",
  });
  const unfinished = jobs.find((job) => job.status !== "completed" || job.conclusion !== "success");
  if (jobs.length === 0 || unfinished !== undefined) {
    return no(
      unfinished === undefined
        ? `Run ${newest.id} lists no jobs.`
        : `In run ${newest.id}, "${unfinished.name}" is ${unfinished.conclusion ?? unfinished.status}, not success.`,
    );
  }
  const names = new Set(jobs.map((job) => job.name));
  const absent = required.find((check) => !names.has(check.context));
  if (absent !== undefined) {
    return no(`Run ${newest.id} has no "${absent.context}", which main requires.`);
  }

  const runUrl = `${environment.serverUrl}/${environment.repository}/actions/runs/${newest.id}`;
  return {
    alreadyPassed: true,
    evidence: { headSha: head, pullRequest: number, runId: newest.id, runUrl, tree: merged.tree },
    reason: `Run ${newest.id} of #${number} passed every job on ${short} merged into main, whose files are exactly ${run.commit.slice(0, 8)}'s (tree ${merged.tree.slice(0, 8)}).`,
  };
}

function variable(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value === "" ? undefined : value;
}

/** The queue's base, from the event payload GitHub wrote for the job. */
async function baseShaFromEvent(): Promise<string | undefined> {
  const file = variable("GITHUB_EVENT_PATH");
  if (file === undefined) return undefined;
  try {
    const payload = JSON.parse(await readFile(file, "utf8")) as {
      merge_group?: { base_sha?: unknown };
    };
    const base = payload.merge_group?.base_sha;
    return typeof base === "string" ? base : undefined;
  } catch {
    return undefined;
  }
}

function environmentFromProcess(): GitHubEnvironment | undefined {
  const repository = variable("GITHUB_REPOSITORY");
  const serverUrl = variable("GITHUB_SERVER_URL")?.replace(/\/$/u, "");
  const apiUrl = variable("GITHUB_API_URL")?.replace(/\/$/u, "");
  if (repository === undefined || serverUrl === undefined || apiUrl === undefined) return undefined;
  return {
    apiUrl,
    // Nothing is downloaded or uploaded: the credential goes to the API host only.
    downloadOrigins: [],
    fetch,
    repository,
    serverUrl,
    token: variable("GITHUB_TOKEN"),
    uploadsUrl: apiUrl,
  };
}

/** Decides, prints why, and hands the verdict to the other jobs. Never fails the job. */
export async function main(): Promise<void> {
  let verdict: Verdict;
  const mode = modeOf(variable("QUEUE_REUSE"));
  const environment = environmentFromProcess();
  if (environment === undefined) {
    verdict = no("GITHUB_REPOSITORY, GITHUB_SERVER_URL and GITHUB_API_URL must be set.");
  } else {
    try {
      verdict = await alreadyPassed(environment, {
        baseSha: await baseShaFromEvent(),
        commit: variable("GITHUB_SHA") ?? "",
        event: variable("GITHUB_EVENT_NAME") ?? "",
        runId: variable("GITHUB_RUN_ID") ?? "",
      });
    } catch (error) {
      // The transport's errors name the method, the path and the status, never a token or a body.
      const what =
        error instanceof Error && error.name === "ServerError" ? ` ${error.message}` : "";
      verdict = no(`GitHub could not be read, so everything runs.${what}`);
    }
  }
  const reuse = verdict.alreadyPassed && mode === "reuse";
  const title = !verdict.alreadyPassed
    ? "Running every job"
    : reuse
      ? "Already passed on these files"
      : "Would reuse (report only), running every job";
  console.log(`::notice title=${title}::${commandMessage(verdict.reason)}`);
  const output = variable("GITHUB_OUTPUT");
  if (output !== undefined) {
    await appendFile(
      output,
      `reuse=${reuse ? "true" : "false"}\nevidence=${reuse ? (verdict.evidence?.runUrl ?? "") : ""}\n`,
    );
  }
}

function isDirectExecution(): boolean {
  const entrypoint = process.argv[1];
  return (
    entrypoint !== undefined && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href
  );
}

if (isDirectExecution()) {
  main().catch(() => {
    // Even an output that cannot be written leaves `reuse` unset, which runs everything.
    console.log("::notice title=Running every job::The verdict could not be recorded.");
  });
}
