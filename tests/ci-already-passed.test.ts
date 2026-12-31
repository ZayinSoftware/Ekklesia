import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import {
  alreadyPassed,
  commandMessage,
  commandProperty,
  main,
  modeOf,
  QUEUE_REUSE_JOB,
  type ThisRun,
} from "../scripts/ci-already-passed.ts";
import { GITHUB_DOWNLOAD_ORIGINS, type GitHubEnvironment } from "../scripts/release-github.ts";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * ADR 0120: a merge queue run may reuse a pull request run of CI only when GitHub's own records show
 * that run passed every job on exactly the files the queue would merge, and otherwise runs
 * everything. Three things must hold. The workflow wires the verdict so that it can only ever skip
 * work on a `true` the decision itself produced, and every required check is still reported by a job
 * that ran. The decision says `true` only when every record it reads agrees: anything missing,
 * different or unreadable says `false`. And reuse is on only because the verdict was first compared
 * with real queue runs (ADR 0120 §5). These tests use a stubbed GitHub only, never a real host.
 */

const GUARD = "needs.queue-reuse.outputs.reuse != 'true'";
const REUSED = "needs.queue-reuse.outputs.reuse == 'true'";
/** The required checks that only judge their parts, which run after the decision themselves. */
const AGGREGATES = ["verify", "installer", "storage-encryption"];

interface Step {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
}
interface Job {
  name?: string;
  needs?: string | string[];
  if?: string;
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  steps: Step[];
}
const read = (file: string) => readFile(path.join(repositoryRoot, file), "utf8");
const workflow = async () =>
  (parse(await read(".github/workflows/ci.yml")) as { jobs: Record<string, Job> }).jobs;
const needsOf = (job: Job): string[] => (job.needs === undefined ? [] : [job.needs].flat());

describe("the workflow takes the verdict only from the decision", () => {
  it("decides only in a merge queue run, with read-only access to what it reads", async () => {
    const job = (await workflow())[QUEUE_REUSE_JOB] as Job;
    expect(job).toBeDefined();
    expect(needsOf(job)).toEqual([]);
    expect(job.if).toBeUndefined();
    expect(job.permissions).toEqual({
      actions: "read",
      contents: "read",
      "pull-requests": "read",
    });
    expect(job.steps.length).toBe(3);
    for (const step of job.steps) {
      expect(step.if, step.name).toBe("github.event_name == 'merge_group'");
    }
    const checkout = job.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkout?.with?.["persist-credentials"]).toBe(false);
    const sparse = String(checkout?.with?.["sparse-checkout"]).trim().split("\n");
    expect(sparse.sort()).toEqual(
      [".node-version", "scripts/ci-already-passed.ts", "scripts/release-github.ts"].sort(),
    );
    const decide = job.steps.at(-1) as Step;
    expect(decide.id).toBe("decide");
    expect(decide.run).toBe("node scripts/ci-already-passed.ts");
    expect(Object.keys(decide.env ?? {}).sort()).toEqual(["GITHUB_TOKEN", "QUEUE_REUSE"]);
    expect(decide.env?.GITHUB_TOKEN).toBe("${{ github.token }}");
  });

  it("reuses a run, now that its reports have been compared with real queue runs", async () => {
    // ADR 0120 §5: `report` until 28 live queue verdicts, 8 of them reuses, had been checked against
    // the reused runs' own checkouts. Changing this setting is a reviewed change, either way.
    const decide = ((await workflow())[QUEUE_REUSE_JOB] as Job).steps.at(-1) as Step;
    expect(decide.env?.QUEUE_REUSE).toBe("reuse");
    expect(modeOf("report")).toBe("report");
    expect(modeOf("reuse")).toBe("reuse");
    for (const other of [undefined, "", "Reuse", "true", "reuse "])
      expect(modeOf(other)).toBe("report");
  });

  it("says `true` only from a decision step that ran and passed", async () => {
    const job = (await workflow())[QUEUE_REUSE_JOB] as Job;
    expect(job.outputs).toEqual({
      evidence: "${{ steps.decide.outputs.evidence }}",
      reuse: "${{ steps.decide.outcome == 'success' && steps.decide.outputs.reuse == 'true' }}",
    });
  });

  it("checks out everything the decision imports: Node's built-ins and the release tooling's transport", async () => {
    const imports = (text: string) =>
      [...text.matchAll(/^import[^;]*? from "([^"]+)";/gmsu)].map((match) => match[1] as string);
    for (const source of imports(await read("scripts/ci-already-passed.ts"))) {
      expect(source.startsWith("node:") || source === "./release-github.ts", source).toBe(true);
    }
    expect(imports(await read("scripts/release-github.ts"))).toEqual([]);
  });

  it("runs every other job after it, whatever its result, unless the run was cancelled", async () => {
    const jobs = await workflow();
    for (const [id, job] of Object.entries(jobs)) {
      if (id === QUEUE_REUSE_JOB || AGGREGATES.includes(id)) continue;
      expect(needsOf(job), id).toContain(QUEUE_REUSE_JOB);
      // `!cancelled()`, so a failed decision runs everything rather than skipping a required check.
      expect(job.if, id).toMatch(
        /^\$\{\{ !cancelled\(\)( && needs\.package-release\.result == 'success')? \}\}$/u,
      );
    }
    // A run cancelled before its jobs start skips them, and a skipped required check counts as
    // passing: `installer` still runs then, and fails, because its parts did not pass.
    expect(jobs.installer?.if).toBe("always()");
    expect(needsOf(jobs.installer as Job)).toEqual(["installer-part"]);
    expect(needsOf(jobs["installer-part"] as Job)).toEqual([QUEUE_REUSE_JOB]);
    // `storage-encryption` likewise, through the storage suites' parts.
    expect(jobs["storage-encryption"]?.if).toBe("always()");
    expect(needsOf(jobs["storage-encryption"] as Job)).toEqual(["storage-part"]);
    expect(needsOf(jobs["storage-part"] as Job)).toEqual([QUEUE_REUSE_JOB]);
    // `verify` likewise, through the parts of its gate.
    expect(jobs.verify?.if).toBe("always()");
    expect(needsOf(jobs.verify as Job)).toEqual(["verify-part"]);
    expect(needsOf(jobs["verify-part"] as Job)).toEqual([QUEUE_REUSE_JOB]);
  });

  it("runs every step of every other job unless the decision said `true`, and then only says so", async () => {
    const jobs = await workflow();
    for (const [id, job] of Object.entries(jobs)) {
      if (id === QUEUE_REUSE_JOB || AGGREGATES.includes(id)) continue;
      const [first, ...rest] = job.steps;
      expect(first?.if, id).toBe(REUSED);
      expect(first?.uses, id).toBeUndefined();
      expect(first?.env, id).toEqual({
        EVIDENCE: "${{ needs.queue-reuse.outputs.evidence }}",
      });
      expect(first?.run?.trim(), id).toBe(
        'echo "Not run again (ADR 0120): ${EVIDENCE} passed every job on exactly these files."',
      );
      expect(rest.length, id).toBeGreaterThan(0);
      for (const step of rest) {
        const condition = step.if ?? "";
        expect(
          condition === GUARD || condition.endsWith(` && ${GUARD}`),
          `${id}: ${step.name}`,
        ).toBe(true);
        // Nothing else may widen it: an `||` would let the step run, or not, around the guard.
        expect(condition, `${id}: ${step.name}`).not.toContain("||");
      }
    }
  });

  it("reads the verdict nowhere but in those conditions, and the evidence only to print it", async () => {
    const lines = (await read(".github/workflows/ci.yml"))
      .split("\n")
      .filter((line) => line.includes("needs.queue-reuse.outputs."));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(
        /^ {8}if: /u.test(line) ||
          line === "          EVIDENCE: ${{ needs.queue-reuse.outputs.evidence }}",
        line,
      ).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The decision, against a stubbed GitHub
// ---------------------------------------------------------------------------------------------

const API = "https://api.github.example";
const WEB = "https://github.example";
const REPOSITORY = "Owner/Repo";
const TOKEN = "ghs_stays-on-the-api-host";

const MERGED = "1".repeat(40);
const BASE = "2".repeat(40);
const HEAD = "3".repeat(40);
const TREE = "5".repeat(40);
const OTHER_TREE = "6".repeat(40);
const OLD_MAIN = "7".repeat(40);
const EARLIER_HEAD = "8".repeat(40);
const RUN_ID = "900";
const WORKFLOW_ID = 77;
const NUMBER = 42;
const BRANCH = "feature/x";

// The order of events in the passing case: the branch made, retargeted to main, the head pushed, its
// run, then the queue's run.
const CREATED = "2026-12-10T08:00:00Z";
const RETARGETED = "2026-12-10T09:00:00Z";
const PUSHED = "2026-12-10T10:00:00Z";
const RAN = "2026-12-10T10:00:05Z";
const QUEUED = "2026-12-10T12:00:00Z";

type Json = unknown;
interface Fake {
  own: Json;
  commits: Record<string, Json>;
  compare: Json;
  pull: Json;
  fromBranch: Json[];
  branchActivity: Json[];
  events: Json[];
  rewrites: Record<string, Json[]>;
  rules: Json;
  runs: Json[];
  jobs: Record<number, Json[]>;
  failing?: string;
}

const run = (overrides: Record<string, unknown> = {}) => ({
  conclusion: "success",
  created_at: RAN,
  event: "pull_request",
  head_branch: BRANCH,
  head_repository: { full_name: REPOSITORY },
  head_sha: HEAD,
  id: 800,
  path: ".github/workflows/ci.yml",
  pull_requests: [{ number: NUMBER }],
  repository: { full_name: REPOSITORY },
  status: "completed",
  workflow_id: WORKFLOW_ID,
  ...overrides,
});
const job = (name: string, overrides: Record<string, unknown> = {}) => ({
  conclusion: "success",
  name,
  status: "completed",
  ...overrides,
});
const commit = (sha: string, tree: string, parents: string[]) => ({
  parents: parents.map((parent) => ({ sha: parent })),
  sha,
  tree: { sha: tree },
});
const pull = (overrides: Record<string, unknown> = {}) => ({
  base: { ref: "main", repo: { full_name: REPOSITORY } },
  closed_at: null,
  head: { ref: BRANCH, repo: { full_name: REPOSITORY }, sha: HEAD },
  number: NUMBER,
  ...overrides,
});
const activity = (
  type: string,
  after: string,
  timestamp: string,
  ref = `refs/heads/${BRANCH}`,
) => ({
  activity_type: type,
  after,
  before: "0".repeat(40),
  ref,
  timestamp,
});

function passingFake(): Fake {
  return {
    branchActivity: [
      activity("push", HEAD, PUSHED),
      activity("push", EARLIER_HEAD, "2026-12-10T08:30:00Z"),
      activity("branch_creation", EARLIER_HEAD, CREATED),
    ],
    commits: {
      [HEAD]: commit(HEAD, TREE, [BASE]),
      [MERGED]: commit(MERGED, TREE, [BASE, HEAD]),
    },
    compare: { ahead_by: 1, behind_by: 0, status: "ahead" },
    events: [
      { created_at: CREATED, event: "labeled" },
      { created_at: RETARGETED, event: "base_ref_changed" },
      { created_at: "2026-12-10T11:00:00Z", event: "review_requested" },
    ],
    fromBranch: [pull()],
    jobs: {
      800: [
        job(QUEUE_REUSE_JOB),
        job("verify"),
        job("deploy-smoke (same-origin)"),
        job("installer-part (builder)"),
        job("installer"),
      ],
    },
    own: {
      conclusion: null,
      created_at: QUEUED,
      event: "merge_group",
      head_branch: `gh-readonly-queue/main/pr-${NUMBER}-${BASE}`,
      head_sha: MERGED,
      id: 900,
      path: ".github/workflows/ci.yml",
      status: "in_progress",
      workflow_id: WORKFLOW_ID,
    },
    pull: pull(),
    rewrites: {
      branch_deletion: [],
      // main's history was replaced once, long before: that does not matter now.
      force_push: [activity("force_push", OLD_MAIN, "2026-12-04T02:21:00Z", "refs/heads/main")],
    },
    rules: [
      {
        parameters: {
          required_status_checks: [
            { context: "verify", integration_id: 15368 },
            { context: "deploy-smoke (same-origin)", integration_id: 15368 },
            { context: "installer" },
          ],
        },
        type: "required_status_checks",
      },
      { type: "merge_queue" },
    ],
    runs: [run()],
  };
}

interface Stub {
  fetch: typeof fetch;
  calls: { url: string; authorization: string | undefined }[];
}

/** Answers exactly the requests the decision makes, from `fake`. Anything else is a test failure. */
function stub(fake: Fake): Stub {
  const calls: Stub["calls"] = [];
  const answer = (body: unknown) =>
    body === undefined
      ? new Response("{}", { status: 404 })
      : new Response(JSON.stringify(body), {
          headers: { "content-type": "application/json" },
          status: 200,
        });
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ authorization: headers.Authorization, url: url.toString() });
    expect(url.origin).toBe(API);
    expect(init?.method ?? "GET").toBe("GET");
    const route = url.pathname;
    const query = Object.fromEntries(url.searchParams);
    if (fake.failing !== undefined && `${route}${url.search}`.startsWith(fake.failing)) {
      return new Response("secret body", { status: 500 });
    }
    const repo = `/repos/${REPOSITORY}`;
    const listing = { per_page: "100" };
    if (route === `${repo}/actions/runs/${RUN_ID}`) return answer(fake.own);
    if (route === `${repo}/rules/branches/main`) return answer(fake.rules);
    if (route === `${repo}/compare/${BASE}...${HEAD}`) {
      expect(query).toEqual({ per_page: "1" });
      return answer(fake.compare);
    }
    if (route === `${repo}/pulls/${NUMBER}`) return answer(fake.pull);
    if (route === `${repo}/pulls`) {
      expect(query).toEqual({ ...listing, head: `Owner:${BRANCH}`, state: "all" });
      return answer(fake.fromBranch);
    }
    if (route === `${repo}/issues/${NUMBER}/events`) {
      expect(query).toEqual(listing);
      return answer(fake.events);
    }
    if (route === `${repo}/activity` && query.ref === `refs/heads/${BRANCH}`) {
      expect(query).toEqual({ ...listing, ref: `refs/heads/${BRANCH}` });
      return answer(fake.branchActivity);
    }
    if (route === `${repo}/activity` && query.ref === "refs/heads/main") {
      const type = query.activity_type as string;
      expect(query).toEqual({ ...listing, activity_type: type, ref: "refs/heads/main" });
      return answer(fake.rewrites[type]);
    }
    if (route === `${repo}/actions/workflows/${WORKFLOW_ID}/runs`) {
      expect(query).toEqual({ ...listing, event: "pull_request", head_sha: HEAD });
      return answer({ total_count: fake.runs.length, workflow_runs: fake.runs });
    }
    let match = /^\/repos\/Owner\/Repo\/git\/commits\/([0-9a-f]{40})$/u.exec(route);
    if (match !== null) return answer(fake.commits[match[1] as string]);
    match = /^\/repos\/Owner\/Repo\/actions\/runs\/(\d+)\/jobs$/u.exec(route);
    if (match !== null) {
      expect(query).toEqual({ ...listing, filter: "latest" });
      const jobs = fake.jobs[Number(match[1])] ?? [];
      return answer({ jobs, total_count: jobs.length });
    }
    throw new Error(`unexpected request: ${route}${url.search}`);
  }) as typeof fetch;
  return { calls, fetch: fetcher };
}

function environment(fetcher: typeof fetch): GitHubEnvironment {
  return {
    apiUrl: API,
    downloadOrigins: GITHUB_DOWNLOAD_ORIGINS,
    fetch: fetcher,
    repository: REPOSITORY,
    serverUrl: WEB,
    token: TOKEN,
    uploadsUrl: API,
  };
}

const queueRun: ThisRun = { baseSha: BASE, commit: MERGED, event: "merge_group", runId: RUN_ID };

async function decide(change: (fake: Fake) => void = () => undefined, thisRun = queueRun) {
  const fake = passingFake();
  change(fake);
  const stubbed = stub(fake);
  return { stubbed, verdict: await alreadyPassed(environment(stubbed.fetch), thisRun) };
}

const withOwn = (fake: Fake, overrides: Record<string, unknown>) => {
  fake.own = { ...(fake.own as object), ...overrides };
};

describe("a queue run may reuse a pull request run that passed on exactly its files", () => {
  it("reuses it, naming the run, the pull request, the head and the shared tree", async () => {
    const { stubbed, verdict } = await decide();
    expect(verdict.alreadyPassed).toBe(true);
    expect(verdict.evidence).toEqual({
      headSha: HEAD,
      pullRequest: NUMBER,
      runId: 800,
      runUrl: `${WEB}/${REPOSITORY}/actions/runs/800`,
      tree: TREE,
    });
    expect(verdict.reason).toContain("Run 800 of #42 passed every job");
    // The token went to the API host only, and only reads were made (the stub refuses anything else).
    for (const call of stubbed.calls) expect(call.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("still reuses it once the pull request is closed, when GitHub no longer lists it on the run", async () => {
    const { verdict } = await decide((fake) => {
      fake.runs = [run({ pull_requests: [] })];
    });
    expect(verdict.alreadyPassed).toBe(true);
  });

  it("still reuses it when the head is main itself plus nothing", async () => {
    const { verdict } = await decide((fake) => {
      fake.compare = { ahead_by: 0, behind_by: 0, status: "identical" };
    });
    expect(verdict.alreadyPassed).toBe(true);
  });

  it("still reuses it when an earlier pull request from the branch was closed before the head arrived", async () => {
    const { verdict } = await decide((fake) => {
      fake.fromBranch = [pull({ closed_at: "2026-12-09T00:00:00Z", number: 7 }), pull()];
    });
    expect(verdict.alreadyPassed).toBe(true);
  });

  it("goes by when the head first reached the branch, if it was pushed there again later", async () => {
    const { verdict } = await decide((fake) => {
      fake.branchActivity = [
        activity("force_push", HEAD, "2026-12-10T11:30:00Z"),
        activity("force_push", EARLIER_HEAD, "2026-12-10T11:00:00Z"),
        ...fake.branchActivity,
      ];
      // Retargeted after the head's second push but before its first: a run on the first push may
      // have merged it into another branch.
      fake.events = [{ created_at: "2026-12-10T11:15:00Z", event: "base_ref_changed" }];
    });
    expect(verdict.alreadyPassed).toBe(false);
    expect(verdict.reason).toContain("retargeted");
  });

  it("never reuses one for a pull request's or main's own run, and reads nothing for them", async () => {
    for (const event of ["pull_request", "push", ""]) {
      const { stubbed, verdict } = await decide(undefined, { ...queueRun, event });
      expect(verdict.alreadyPassed, event).toBe(false);
      expect(stubbed.calls, event).toEqual([]);
    }
  });
});

describe("anything GitHub's records do not show runs everything", () => {
  const refusals: [string, (fake: Fake) => void, ThisRun?][] = [
    // 1. The queue's commit is one pull request's head merged onto the queue's base.
    [
      "the queue's commit has one parent",
      (fake) => {
        fake.commits[MERGED] = commit(MERGED, TREE, [BASE]);
      },
    ],
    [
      "the queue's commit has three parents",
      (fake) => {
        fake.commits[MERGED] = commit(MERGED, TREE, [BASE, HEAD, OLD_MAIN]);
      },
    ],
    [
      "the queue's commit is on another base",
      (fake) => {
        fake.commits[MERGED] = commit(MERGED, TREE, [OLD_MAIN, HEAD]);
      },
    ],
    [
      "the queue's commit cannot be read",
      (fake) => {
        delete fake.commits[MERGED];
      },
    ],
    ["this run is a pull request's run", (fake) => withOwn(fake, { event: "pull_request" })],
    [
      "this run is of another workflow",
      (fake) => withOwn(fake, { path: ".github/workflows/other.yml" }),
    ],
    ["this run is on another commit", (fake) => withOwn(fake, { head_sha: OLD_MAIN })],
    ["this run's branch is not a queue's", (fake) => withOwn(fake, { head_branch: BRANCH })],
    [
      "this run's branch names another base",
      (fake) => withOwn(fake, { head_branch: `gh-readonly-queue/main/pr-${NUMBER}-${OLD_MAIN}` }),
    ],
    [
      "this run's branch is another branch's queue",
      (fake) => withOwn(fake, { head_branch: `gh-readonly-queue/release/pr-${NUMBER}-${BASE}` }),
    ],
    // 2. The head contains the base, so the files are the head's.
    [
      "main moved after the head (the head is behind the base)",
      (fake) => {
        fake.compare = { ahead_by: 3, behind_by: 2, status: "diverged" };
      },
    ],
    [
      "the head is only behind the base",
      (fake) => {
        fake.compare = { ahead_by: 0, behind_by: 1, status: "behind" };
      },
    ],
    [
      "the comparison says ahead but behind by one",
      (fake) => {
        fake.compare = { ahead_by: 1, behind_by: 1, status: "ahead" };
      },
    ],
    [
      "the comparison cannot be read",
      (fake) => {
        fake.compare = undefined;
      },
    ],
    [
      "the head has other files",
      (fake) => {
        fake.commits[HEAD] = commit(HEAD, OTHER_TREE, [BASE]);
      },
    ],
    [
      "the head cannot be read",
      (fake) => {
        delete fake.commits[HEAD];
      },
    ],
    // 3. The pull request, its branch, and no other pull request from it around this head.
    [
      "the pull request cannot be read",
      (fake) => {
        fake.pull = undefined;
      },
    ],
    [
      "the pull request is into another branch",
      (fake) => {
        fake.pull = pull({ base: { ref: "release", repo: { full_name: REPOSITORY } } });
      },
    ],
    [
      "the pull request is from a fork",
      (fake) => {
        fake.pull = pull({ head: { ref: BRANCH, repo: { full_name: "Someone/Repo" }, sha: HEAD } });
      },
    ],
    [
      "the pull request's head has moved on",
      (fake) => {
        fake.pull = pull({ head: { ref: BRANCH, repo: { full_name: REPOSITORY }, sha: OLD_MAIN } });
      },
    ],
    [
      "GitHub has no record of the head reaching the branch",
      (fake) => {
        fake.branchActivity = [activity("branch_creation", EARLIER_HEAD, CREATED)];
      },
    ],
    [
      "the only record of the head is on another branch",
      (fake) => {
        fake.branchActivity = [activity("push", HEAD, PUSHED, "refs/heads/other")];
      },
    ],
    [
      "the only record of the head is not a push",
      (fake) => {
        fake.branchActivity = [activity("branch_deletion", HEAD, PUSHED)];
      },
    ],
    [
      "the record of the head has no readable time",
      (fake) => {
        fake.branchActivity = [activity("push", HEAD, "yesterday-ish")];
      },
    ],
    [
      "GitHub does not list the pull request from its branch",
      (fake) => {
        fake.fromBranch = [];
      },
    ],
    [
      "another pull request from the branch is open",
      (fake) => {
        fake.fromBranch = [pull(), pull({ number: 43 })];
      },
    ],
    [
      "another pull request from the branch closed after the head arrived",
      (fake) => {
        fake.fromBranch = [pull(), pull({ closed_at: "2026-12-10T10:30:00Z", number: 43 })];
      },
    ],
    [
      "another pull request from the branch closed the moment the head arrived",
      (fake) => {
        fake.fromBranch = [pull(), pull({ closed_at: PUSHED, number: 43 })];
      },
    ],
    // 4. Retargeted only before the head arrived.
    [
      "the pull request was retargeted after the head arrived",
      (fake) => {
        fake.events = [{ created_at: "2026-12-10T10:00:02Z", event: "base_ref_changed" }];
      },
    ],
    [
      "the pull request was retargeted the moment the head arrived",
      (fake) => {
        fake.events = [{ created_at: PUSHED, event: "base_ref_changed" }];
      },
    ],
    [
      "a retarget has no readable time",
      (fake) => {
        fake.events = [{ created_at: null, event: "base_ref_changed" }];
      },
    ],
    // 5. main only moved forward since.
    [
      "main was force-pushed after the head arrived",
      (fake) => {
        fake.rewrites.force_push = [
          activity("force_push", OLD_MAIN, "2026-12-10T11:00:00Z", "refs/heads/main"),
        ];
      },
    ],
    [
      "main was deleted after the head arrived",
      (fake) => {
        fake.rewrites.branch_deletion = [
          activity("branch_deletion", "0".repeat(40), "2026-12-10T11:00:00Z", "refs/heads/main"),
        ];
      },
    ],
    // 6. The newest pull request run on the head, from the branch, passed every required check.
    [
      "main requires a check from another app",
      (fake) => {
        fake.rules = [
          {
            parameters: { required_status_checks: [{ context: "verify", integration_id: 1 }] },
            type: "required_status_checks",
          },
        ];
      },
    ],
    [
      "main requires no checks",
      (fake) => {
        fake.rules = [];
      },
    ],
    [
      "there is no pull request run",
      (fake) => {
        fake.runs = [];
      },
    ],
    [
      "the only run is from a fork",
      (fake) => {
        fake.runs = [run({ head_repository: { full_name: "Someone/Repo" } })];
      },
    ],
    [
      "the only run is from another branch",
      (fake) => {
        fake.runs = [run({ head_branch: "other" })];
      },
    ],
    [
      "the only run is of another workflow file",
      (fake) => {
        fake.runs = [run({ path: ".github/workflows/fake-ci.yml" })];
      },
    ],
    [
      "the only run is of another workflow",
      (fake) => {
        fake.runs = [run({ workflow_id: WORKFLOW_ID + 1 })];
      },
    ],
    [
      "the only run is a push run",
      (fake) => {
        fake.runs = [run({ event: "push" })];
      },
    ],
    [
      "the only run is a merge queue run",
      (fake) => {
        fake.runs = [run({ event: "merge_group" })];
      },
    ],
    [
      "the only run is on another head",
      (fake) => {
        fake.runs = [run({ head_sha: OLD_MAIN })];
      },
    ],
    [
      "the only run is this run",
      (fake) => {
        fake.runs = [run({ id: 900 })];
      },
    ],
    [
      "the only run started after this one",
      (fake) => {
        fake.runs = [run({ created_at: "2026-12-10T12:30:00Z" })];
      },
    ],
    // GitHub's record of the branch must cover the run: from when it first shows the head there.
    [
      "the newest run started before GitHub first records the head on the branch",
      (fake) => {
        fake.runs = [run({ created_at: "2026-12-10T09:59:59Z" })];
      },
    ],
    [
      "the branch's record is incomplete: it shows the head arriving only after the run started",
      (fake) => {
        fake.branchActivity = [activity("force_push", HEAD, "2026-12-10T11:30:00Z")];
      },
    ],
    [
      "the only run belongs to another pull request",
      (fake) => {
        fake.runs = [run({ pull_requests: [{ number: 43 }] })];
      },
    ],
    [
      "the newest run failed, though an older one passed",
      (fake) => {
        fake.runs = [run(), run({ conclusion: "failure", id: 801 })];
      },
    ],
    [
      "the newest run is still running",
      (fake) => {
        fake.runs = [run({ conclusion: null, id: 801, status: "in_progress" }), run()];
      },
    ],
    [
      "the newest run was cancelled",
      (fake) => {
        fake.runs = [run({ conclusion: "cancelled" })];
      },
    ],
    [
      "a job was skipped",
      (fake) => {
        fake.jobs[800] = [
          ...(fake.jobs[800] ?? []),
          job("storage-encryption", { conclusion: "skipped" }),
        ];
      },
    ],
    [
      "a job was cancelled",
      (fake) => {
        fake.jobs[800] = [
          ...(fake.jobs[800] ?? []),
          job("image-build", { conclusion: "cancelled" }),
        ];
      },
    ],
    [
      "a job has not finished",
      (fake) => {
        fake.jobs[800] = [
          ...(fake.jobs[800] ?? []),
          job("image-build", { conclusion: null, status: "in_progress" }),
        ];
      },
    ],
    [
      "the run lists no jobs",
      (fake) => {
        fake.jobs[800] = [];
      },
    ],
    [
      "a required check is not among its jobs",
      (fake) => {
        fake.jobs[800] = (fake.jobs[800] as { name: string }[]).filter(
          (entry) => entry.name !== "installer",
        );
      },
    ],
    // What this run is must be complete.
    ["this run names no base", () => undefined, { ...queueRun, baseSha: undefined }],
    ["this run's commit is not a commit", () => undefined, { ...queueRun, commit: "HEAD" }],
    ["this run's id is not a run", () => undefined, { ...queueRun, runId: "../1" }],
  ];

  for (const [what, change, thisRun] of refusals) {
    it(`runs everything when ${what}`, async () => {
      const { verdict } = await decide(change, thisRun);
      expect(verdict.alreadyPassed).toBe(false);
      expect(verdict.evidence).toBeUndefined();
      expect(verdict.reason.length).toBeGreaterThan(0);
    });
  }

  it("names the incomplete record when the branch's history starts after the run (#207)", async () => {
    const { verdict } = await decide((fake) => {
      fake.branchActivity = [activity("force_push", HEAD, "2026-12-10T11:30:00Z")];
    });
    expect(verdict.alreadyPassed).toBe(false);
    expect(verdict.reason).toMatch(
      /^Run 800 on [0-9a-f]{8} started before GitHub's first record of [0-9a-f]{8} reaching /u,
    );
  });

  it("reports a failing read without its body, header or token", async () => {
    const fake = passingFake();
    fake.failing = `/repos/${REPOSITORY}/actions/workflows/`;
    const error = await alreadyPassed(environment(stub(fake).fetch), queueRun).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toMatch(/failed with HTTP 500/u);
    expect(String(error)).not.toMatch(/secret body|ghs_/u);
  });
});

describe("the step hands the verdict on, and never fails the run", () => {
  const saved = { ...process.env };
  let directory: string | undefined;
  afterEach(async () => {
    process.env = { ...saved };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (directory !== undefined) await rm(directory, { force: true, recursive: true });
    directory = undefined;
  });

  async function step(fake: Fake | undefined, overrides: Record<string, string | undefined> = {}) {
    directory = await mkdtemp(path.join(tmpdir(), "ci-already-passed-"));
    const output = path.join(directory, "output");
    const event = path.join(directory, "event.json");
    await writeFile(output, "");
    await writeFile(event, JSON.stringify({ merge_group: { base_sha: BASE, head_sha: MERGED } }));
    process.env = {
      ...saved,
      GITHUB_API_URL: API,
      GITHUB_EVENT_NAME: "merge_group",
      GITHUB_EVENT_PATH: event,
      GITHUB_OUTPUT: output,
      GITHUB_REPOSITORY: REPOSITORY,
      GITHUB_RUN_ID: RUN_ID,
      GITHUB_SERVER_URL: WEB,
      GITHUB_SHA: MERGED,
      GITHUB_TOKEN: TOKEN,
      QUEUE_REUSE: "reuse",
    };
    for (const [name, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    if (fake !== undefined) vi.stubGlobal("fetch", stub(fake).fetch);
    const printed: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
    await main();
    return { output: await readFile(output, "utf8"), printed: printed.join("\n") };
  }

  it("in `reuse`, writes `true` and the run's address when a run already passed", async () => {
    const { output, printed } = await step(passingFake());
    expect(output).toBe(`reuse=true\nevidence=${WEB}/${REPOSITORY}/actions/runs/800\n`);
    expect(printed).toMatch(
      /^::notice title=Already passed on these files::Run 800 of #42 passed/u,
    );
  });

  it("in `report`, or anything but `reuse`, runs everything and says what it would have reused", async () => {
    for (const mode of ["report", undefined, "REUSE"]) {
      const { output, printed } = await step(passingFake(), { QUEUE_REUSE: mode });
      expect(output, String(mode)).toBe("reuse=false\nevidence=\n");
      expect(printed, String(mode)).toMatch(
        /^::notice title=Would reuse \(report only\)%2C running every job::Run 800 of #42 passed/u,
      );
    }
  });

  it("writes `false` when the files differ", async () => {
    const fake = passingFake();
    fake.compare = { ahead_by: 3, behind_by: 2, status: "diverged" };
    const { output, printed } = await step(fake);
    expect(output).toBe("reuse=false\nevidence=\n");
    expect(printed).toMatch(
      /^::notice title=Running every job::#42's head 33333333 does not contain/u,
    );
  });

  it("writes `false`, and fails nothing, when GitHub cannot be read", async () => {
    const fake = passingFake();
    fake.failing = `/repos/${REPOSITORY}/rules/`;
    const { output, printed } = await step(fake);
    expect(output).toBe("reuse=false\nevidence=\n");
    expect(printed).toContain("GitHub could not be read, so everything runs.");
    expect(printed).toContain("failed with HTTP 500");
    expect(printed).not.toMatch(/secret body|ghs_/u);
  });

  it("writes `false` when the event names no base, or the environment is incomplete", async () => {
    const noBase = await step(passingFake(), { GITHUB_EVENT_PATH: undefined });
    expect(noBase.output).toBe("reuse=false\nevidence=\n");
    const noApi = await step(undefined, { GITHUB_API_URL: undefined });
    expect(noApi.output).toBe("reuse=false\nevidence=\n");
  });

  it("escapes its message, so nothing it prints can start another workflow command", () => {
    expect(commandMessage("a\n::stop-commands::x\r%")).toBe("a%0A::stop-commands::x%0D%25");
  });

  it("escapes its title, so a comma or a colon cannot end it early", () => {
    // Unescaped, GitHub showed "Would reuse (report only)" and dropped the rest.
    expect(commandProperty("Would reuse (report only), running every job")).toBe(
      "Would reuse (report only)%2C running every job",
    );
    expect(commandProperty("a:b,c\n%")).toBe("a%3Ab%2Cc%0A%25");
  });
});
