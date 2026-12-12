/**
 * Has a pull request's CI run already passed on exactly the files the merge queue is about to test
 * (ADR 0120)?
 *
 * A merge queue entry is current `main` plus one pull request. When the pull request already
 * contained the latest `main`, that commit has byte for byte the files the pull request's own run
 * tested, under the same workflow file, and running the whole suite again tests nothing new. Every
 * pull request run states, on its `commit-under-test` job, the commit it checked out
 * (`GITHUB_SHA`, which for a pull request is GitHub's test merge, not the pull request's head). A
 * queue run reuses a pull request run only when all of these hold, and runs everything otherwise:
 *
 * - this is a `merge_group` run of `ci.yml`, on a merge commit of exactly two parents whose first is
 *   the group's base;
 * - the newest pull request run of `ci.yml` on the commit's second parent, the pull request's head,
 *   from a branch of this repository, completed and succeeded;
 * - every job of that run, in its latest attempt, succeeded, and every check `main` requires is one
 *   of them, reported by the GitHub Actions app;
 * - its `commit-under-test` job stated exactly one commit, that commit has the pull request's head
 *   as a parent, and its tree is this commit's tree.
 *
 * Anything that cannot be read or does not match runs everything: this never fails a run, it only
 * declines to skip one. Only Node's built-in modules and the release tooling's GitHub transport,
 * so the job installs nothing.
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

/** The job that states the commit under test, and in a queue run decides whether to reuse a run. */
export const COMMIT_UNDER_TEST_JOB = "commit-under-test";
/** The title of the notice that job leaves on every run: its message is the commit, nothing else. */
export const COMMIT_UNDER_TEST_TITLE = "Commit under test";

const SHA = /^[0-9a-f]{40}$/u;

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
  /** The commit it checked out: GitHub's test merge of the pull request's head. */
  readonly testedCommit: string;
  /** The pull request's head. */
  readonly headSha: string;
  /** The tree both commits have. */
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
  readonly repository?: { readonly full_name?: string } | null;
  readonly head_repository?: { readonly full_name?: string } | null;
}

interface JobJson {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
}

interface AnnotationJson {
  readonly annotation_level?: string;
  readonly title?: string | null;
  readonly message?: string | null;
}

interface CommitJson {
  readonly sha?: string;
  readonly tree?: { readonly sha?: string };
  readonly parents?: readonly { readonly sha?: string }[];
}

const no = (reason: string): Verdict => ({ alreadyPassed: false, reason });

/** A workflow command's message, escaped as GitHub reads it: a line break can never start a command. */
export const commandMessage = (text: string) =>
  text.replace(/%/gu, "%25").replace(/\r/gu, "%0D").replace(/\n/gu, "%0A");
const workflowPath = (run: RunJson) => run.path.replace(/@.*$/u, "");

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

  const own = await api<RunJson>(environment, "GET", `/actions/runs/${run.runId}`);
  if (
    own === undefined ||
    workflowPath(own) !== CI_WORKFLOW ||
    own.event !== "merge_group" ||
    own.head_sha !== run.commit
  ) {
    return no(`This run is not a merge queue run of ${CI_WORKFLOW} on ${run.commit}.`);
  }

  const merged = await commitOf(environment, run.commit);
  if (merged === undefined) return no(`${run.commit} cannot be read.`);
  const [base, head] = merged.parents;
  if (merged.parents.length !== 2 || base !== run.baseSha || head === undefined) {
    return no(
      "The queue's commit is not one pull request merged onto the queue's base, so there is no single pull request run to compare with.",
    );
  }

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
        candidate.repository?.full_name === environment.repository &&
        candidate.head_repository?.full_name === environment.repository,
    )
    .sort((a, b) => b.id - a.id);
  const newest = candidates[0];
  const short = head.slice(0, 8);
  if (newest === undefined) {
    return no(`No pull request run of ${CI_WORKFLOW} from this repository ran on ${short}.`);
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

  const stating = jobs.filter((job) => job.name === COMMIT_UNDER_TEST_JOB);
  if (stating.length !== 1) {
    return no(`Run ${newest.id} has no single ${COMMIT_UNDER_TEST_JOB} job to say what it tested.`);
  }
  const notices = (
    await pages<AnnotationJson>(
      environment,
      `/check-runs/${(stating[0] as JobJson).id}/annotations`,
    )
  ).filter(
    (annotation) =>
      annotation.annotation_level === "notice" && annotation.title === COMMIT_UNDER_TEST_TITLE,
  );
  const tested = notices.length === 1 ? (notices[0]?.message ?? "").trim() : undefined;
  if (tested === undefined || !SHA.test(tested)) {
    return no(`Run ${newest.id} does not state exactly one commit it tested.`);
  }

  const testedCommit = await commitOf(environment, tested);
  if (testedCommit === undefined)
    return no(`${tested}, which run ${newest.id} tested, cannot be read.`);
  if (!testedCommit.parents.includes(head)) {
    return no(`${tested}, which run ${newest.id} tested, is not a merge of ${short}.`);
  }
  if (testedCommit.tree !== merged.tree) {
    return no(
      `Run ${newest.id} tested other files (tree ${testedCommit.tree.slice(0, 8)}, not ${merged.tree.slice(0, 8)}): main has moved since, so everything runs.`,
    );
  }

  const runUrl = `${environment.serverUrl}/${environment.repository}/actions/runs/${newest.id}`;
  return {
    alreadyPassed: true,
    evidence: { headSha: head, runId: newest.id, runUrl, testedCommit: tested, tree: merged.tree },
    reason: `Run ${newest.id} passed every job on ${tested.slice(0, 8)}, whose files are exactly ${run.commit.slice(0, 8)}'s (tree ${merged.tree.slice(0, 8)}).`,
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
  const title = verdict.alreadyPassed ? "Already passed on these files" : "Running every job";
  console.log(`::notice title=${title}::${commandMessage(verdict.reason)}`);
  const output = variable("GITHUB_OUTPUT");
  if (output !== undefined) {
    await appendFile(
      output,
      `already_passed=${verdict.alreadyPassed ? "true" : "false"}\nevidence=${verdict.evidence?.runUrl ?? ""}\n`,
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
    // Even an output that cannot be written leaves `already_passed` unset, which runs everything.
    console.log("::notice title=Running every job::The verdict could not be recorded.");
  });
}
