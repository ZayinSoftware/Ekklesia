import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import {
  alreadyPassed,
  COMMIT_UNDER_TEST_JOB,
  COMMIT_UNDER_TEST_TITLE,
  commandMessage,
  main,
  type ThisRun,
} from "../scripts/ci-already-passed.ts";
import { GITHUB_DOWNLOAD_ORIGINS, type GitHubEnvironment } from "../scripts/release-github.ts";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * ADR 0120: a merge queue run reuses a pull request run of CI only when that run passed every job
 * on exactly the files the queue would merge, and otherwise runs everything. Two things must hold.
 * The workflow wires the verdict so that it can only ever skip work on a `true` the decision itself
 * produced, and every required check is still reported by a job that ran. And the decision says
 * `true` only for a run it can prove tested the same tree: anything missing, different or unreadable
 * says `false`. These tests use a stubbed GitHub only, never a real host.
 */

const GUARD = "needs.commit-under-test.outputs.already_passed != 'true'";
const REUSED = "needs.commit-under-test.outputs.already_passed == 'true'";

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
  it("states the commit under test on every run, in the notice the decision reads back", async () => {
    const job = (await workflow())[COMMIT_UNDER_TEST_JOB] as Job;
    expect(job).toBeDefined();
    // Its check is named by its id: the decision finds it by that name.
    expect(job.name).toBeUndefined();
    expect(needsOf(job)).toEqual([]);
    expect(job.if).toBeUndefined();
    const [first] = job.steps;
    expect(first?.if).toBeUndefined();
    expect(first?.run).toBe(`echo "::notice title=${COMMIT_UNDER_TEST_TITLE}::\${GITHUB_SHA}"`);
  });

  it("decides only in a merge queue run, with read-only access to what it reads", async () => {
    const job = (await workflow())[COMMIT_UNDER_TEST_JOB] as Job;
    expect(job.permissions).toEqual({ actions: "read", checks: "read", contents: "read" });
    for (const step of job.steps.slice(1)) {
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
    expect(decide.env).toEqual({ GITHUB_TOKEN: "${{ github.token }}" });
  });

  it("says `true` only from a decision step that ran and passed", async () => {
    const job = (await workflow())[COMMIT_UNDER_TEST_JOB] as Job;
    expect(job.outputs?.already_passed).toBe(
      "${{ steps.decide.outcome == 'success' && steps.decide.outputs.already_passed == 'true' }}",
    );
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
      if (id === COMMIT_UNDER_TEST_JOB || id === "installer") continue;
      expect(needsOf(job), id).toContain(COMMIT_UNDER_TEST_JOB);
      // `!cancelled()`, so a failed decision runs everything rather than skipping a required check.
      expect(job.if, id).toMatch(
        /^\$\{\{ !cancelled\(\)( && needs\.package-release\.result == 'success')? \}\}$/u,
      );
    }
    // A run cancelled before its jobs start skips them, and a skipped required check counts as
    // passing: `installer` still runs then, and fails, because its parts did not pass.
    expect(jobs.installer?.if).toBe("always()");
    expect(needsOf(jobs.installer as Job)).toEqual(["installer-part"]);
    expect(needsOf(jobs["installer-part"] as Job)).toEqual([COMMIT_UNDER_TEST_JOB]);
  });

  it("runs every step of every other job unless the decision said `true`, and then only says so", async () => {
    const jobs = await workflow();
    for (const [id, job] of Object.entries(jobs)) {
      if (id === COMMIT_UNDER_TEST_JOB || id === "installer") continue;
      const [first, ...rest] = job.steps;
      expect(first?.if, id).toBe(REUSED);
      expect(first?.uses, id).toBeUndefined();
      expect(first?.env, id).toEqual({
        EVIDENCE: "${{ needs.commit-under-test.outputs.evidence }}",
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
      .filter((line) => line.includes("needs.commit-under-test.outputs."));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(
        /^ {8}if: /u.test(line) ||
          line === "          EVIDENCE: ${{ needs.commit-under-test.outputs.evidence }}",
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
const TESTED = "4".repeat(40);
const TREE = "5".repeat(40);
const OTHER_TREE = "6".repeat(40);
const OLD_MAIN = "7".repeat(40);
const RUN_ID = "900";
const WORKFLOW_ID = 77;

type Json = unknown;
interface Fake {
  own: Json;
  merged: Json;
  rules: Json;
  runs: Json[];
  jobs: Record<number, Json[]>;
  annotations: Record<number, Json[]>;
  commits: Record<string, Json>;
  failing?: string;
}

const run = (overrides: Record<string, unknown> = {}) => ({
  conclusion: "success",
  event: "pull_request",
  head_repository: { full_name: REPOSITORY },
  head_sha: HEAD,
  id: 800,
  path: ".github/workflows/ci.yml",
  repository: { full_name: REPOSITORY },
  status: "completed",
  workflow_id: WORKFLOW_ID,
  ...overrides,
});
const job = (id: number, name: string, overrides: Record<string, unknown> = {}) => ({
  conclusion: "success",
  id,
  name,
  status: "completed",
  ...overrides,
});
const commit = (sha: string, tree: string, parents: string[]) => ({
  parents: parents.map((parent) => ({ sha: parent })),
  sha,
  tree: { sha: tree },
});

function passingFake(): Fake {
  return {
    annotations: {
      1: [
        { annotation_level: "notice", message: TESTED, title: COMMIT_UNDER_TEST_TITLE },
        { annotation_level: "notice", message: "something else", title: "Another notice" },
      ],
    },
    commits: { [TESTED]: commit(TESTED, TREE, [OLD_MAIN, HEAD]) },
    jobs: {
      800: [
        job(1, COMMIT_UNDER_TEST_JOB),
        job(2, "verify"),
        job(3, "deploy-smoke (same-origin)"),
        job(4, "installer-part (builder)"),
        job(5, "installer"),
      ],
    },
    merged: commit(MERGED, TREE, [BASE, HEAD]),
    own: {
      conclusion: null,
      event: "merge_group",
      head_sha: MERGED,
      id: 900,
      path: ".github/workflows/ci.yml",
      status: "in_progress",
      workflow_id: WORKFLOW_ID,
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
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
      status: 200,
    });
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ authorization: headers.Authorization, url: url.toString() });
    expect(url.origin).toBe(API);
    expect(init?.method ?? "GET").toBe("GET");
    const route = `${url.pathname}${url.search}`;
    if (fake.failing !== undefined && route.startsWith(fake.failing)) {
      return new Response("secret body", { status: 500 });
    }
    const repo = `/repos/${REPOSITORY}`;
    if (route === `${repo}/actions/runs/${RUN_ID}`) return answer(fake.own);
    if (route === `${repo}/rules/branches/main`) return answer(fake.rules);
    if (
      route ===
      `${repo}/actions/workflows/${WORKFLOW_ID}/runs?event=pull_request&head_sha=${HEAD}&per_page=100`
    ) {
      return answer({ total_count: fake.runs.length, workflow_runs: fake.runs });
    }
    let match = /^\/repos\/Owner\/Repo\/git\/commits\/([0-9a-f]{40})$/u.exec(route);
    if (match !== null) {
      const sha = match[1] as string;
      const found = sha === MERGED ? fake.merged : fake.commits[sha];
      return found === undefined ? new Response("{}", { status: 404 }) : answer(found);
    }
    match = /^\/repos\/Owner\/Repo\/actions\/runs\/(\d+)\/jobs\?filter=latest&per_page=100$/u.exec(
      route,
    );
    if (match !== null) {
      const jobs = fake.jobs[Number(match[1])] ?? [];
      return answer({ jobs, total_count: jobs.length });
    }
    match = /^\/repos\/Owner\/Repo\/check-runs\/(\d+)\/annotations\?per_page=100$/u.exec(route);
    if (match !== null) return answer(fake.annotations[Number(match[1])] ?? []);
    throw new Error(`unexpected request: ${route}`);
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

describe("a queue run reuses a pull request run that passed on exactly its files", () => {
  it("reuses it, naming the run, the commit it tested and the shared tree", async () => {
    const { stubbed, verdict } = await decide();
    expect(verdict.alreadyPassed).toBe(true);
    expect(verdict.evidence).toEqual({
      headSha: HEAD,
      runId: 800,
      runUrl: `${WEB}/${REPOSITORY}/actions/runs/800`,
      testedCommit: TESTED,
      tree: TREE,
    });
    expect(verdict.reason).toContain("Run 800 passed every job");
    // The token went to the API host only, and only reads were made (the stub refuses anything else).
    for (const call of stubbed.calls) expect(call.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("never reuses one for a pull request's or main's own run, and reads nothing for them", async () => {
    for (const event of ["pull_request", "push", ""]) {
      const { stubbed, verdict } = await decide(undefined, { ...queueRun, event });
      expect(verdict.alreadyPassed, event).toBe(false);
      expect(stubbed.calls, event).toEqual([]);
    }
  });
});

describe("anything that does not prove the same files passed runs everything", () => {
  const refusals: [string, (fake: Fake) => void, ThisRun?][] = [
    // The files differ: main moved after the pull request's run.
    [
      "the tested commit has other files",
      (fake) => {
        fake.commits[TESTED] = commit(TESTED, OTHER_TREE, [OLD_MAIN, HEAD]);
      },
    ],
    // The queue's commit is not one pull request merged onto its base.
    [
      "the queue's commit has one parent",
      (fake) => {
        fake.merged = commit(MERGED, TREE, [BASE]);
      },
    ],
    [
      "the queue's commit has three parents",
      (fake) => {
        fake.merged = commit(MERGED, TREE, [BASE, HEAD, OLD_MAIN]);
      },
    ],
    [
      "the queue's commit is on another base",
      (fake) => {
        fake.merged = commit(MERGED, TREE, [OLD_MAIN, HEAD]);
      },
    ],
    [
      "the queue's commit cannot be read",
      (fake) => {
        fake.merged = undefined;
      },
    ],
    // This run is not what it says.
    [
      "this run is a pull request's run",
      (fake) => {
        fake.own = { ...(fake.own as object), event: "pull_request" };
      },
    ],
    [
      "this run is of another workflow",
      (fake) => {
        fake.own = { ...(fake.own as object), path: ".github/workflows/other.yml" };
      },
    ],
    [
      "this run is on another commit",
      (fake) => {
        fake.own = { ...(fake.own as object), head_sha: OLD_MAIN };
      },
    ],
    // No pull request run that counts.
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
    // The newest run decides.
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
    // Every job, in its latest attempt, passed, and every required check is one of them.
    [
      "a job was skipped",
      (fake) => {
        fake.jobs[800] = [
          ...(fake.jobs[800] ?? []),
          job(6, "storage-encryption", { conclusion: "skipped" }),
        ];
      },
    ],
    [
      "a job was cancelled",
      (fake) => {
        fake.jobs[800] = [
          ...(fake.jobs[800] ?? []),
          job(6, "image-build", { conclusion: "cancelled" }),
        ];
      },
    ],
    [
      "a job has not finished",
      (fake) => {
        fake.jobs[800] = [
          ...(fake.jobs[800] ?? []),
          job(6, "image-build", { conclusion: null, status: "in_progress" }),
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
    // What it tested must be stated once, and be a merge of the head with the same tree.
    [
      "it has no commit-under-test job",
      (fake) => {
        fake.jobs[800] = (fake.jobs[800] as { name: string }[]).filter(
          (entry) => entry.name !== COMMIT_UNDER_TEST_JOB,
        );
      },
    ],
    [
      "it states no commit",
      (fake) => {
        fake.annotations[1] = [];
      },
    ],
    [
      "it states two commits",
      (fake) => {
        fake.annotations[1] = [
          { annotation_level: "notice", message: TESTED, title: COMMIT_UNDER_TEST_TITLE },
          { annotation_level: "notice", message: HEAD, title: COMMIT_UNDER_TEST_TITLE },
        ];
      },
    ],
    [
      "its statement is not a commit",
      (fake) => {
        fake.annotations[1] = [
          {
            annotation_level: "notice",
            message: `${TESTED} and more`,
            title: COMMIT_UNDER_TEST_TITLE,
          },
        ];
      },
    ],
    [
      "its statement is a warning, not the notice",
      (fake) => {
        fake.annotations[1] = [
          { annotation_level: "warning", message: TESTED, title: COMMIT_UNDER_TEST_TITLE },
        ];
      },
    ],
    [
      "the commit it states cannot be read",
      (fake) => {
        fake.commits = {};
      },
    ],
    [
      "the commit it states is not a merge of the head",
      (fake) => {
        fake.commits[TESTED] = commit(TESTED, TREE, [OLD_MAIN, BASE]);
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

  it("writes `true` and the run's address when a run already passed", async () => {
    const { output, printed } = await step(passingFake());
    expect(output).toBe(`already_passed=true\nevidence=${WEB}/${REPOSITORY}/actions/runs/800\n`);
    expect(printed).toMatch(/^::notice title=Already passed on these files::Run 800 passed/u);
  });

  it("writes `false` when the files differ", async () => {
    const fake = passingFake();
    fake.commits[TESTED] = commit(TESTED, OTHER_TREE, [OLD_MAIN, HEAD]);
    const { output, printed } = await step(fake);
    expect(output).toBe("already_passed=false\nevidence=\n");
    expect(printed).toMatch(/^::notice title=Running every job::/u);
  });

  it("writes `false`, and fails nothing, when GitHub cannot be read", async () => {
    const fake = passingFake();
    fake.failing = `/repos/${REPOSITORY}/rules/`;
    const { output, printed } = await step(fake);
    expect(output).toBe("already_passed=false\nevidence=\n");
    expect(printed).toContain("GitHub could not be read, so everything runs.");
    expect(printed).toContain("failed with HTTP 500");
    expect(printed).not.toMatch(/secret body|ghs_/u);
  });

  it("writes `false` when the event names no base, or the environment is incomplete", async () => {
    const noBase = await step(passingFake(), { GITHUB_EVENT_PATH: undefined });
    expect(noBase.output).toBe("already_passed=false\nevidence=\n");
    const noApi = await step(undefined, { GITHUB_API_URL: undefined });
    expect(noApi.output).toBe("already_passed=false\nevidence=\n");
  });

  it("escapes its message, so nothing it prints can start another workflow command", () => {
    expect(commandMessage("a\n::stop-commands::x\r%")).toBe("a%0A::stop-commands::x%0D%25");
  });
});
