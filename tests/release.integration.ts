import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AUTHORIZATION_PREDICATE_TYPE } from "../deploy/scripts/release-authorization.mjs";
import { FakeGitHub, type Origins } from "../scripts/lib/fake-github/server.ts";
import { NpmStagingShim } from "../scripts/lib/npm-staging/shim.ts";
import { PUBLIC_PACKAGES } from "../scripts/package-release.ts";
import {
  EXIT_WAITING,
  packumentUrl,
  STAGE_TOKEN_VARIABLE,
  type StagingEvidence,
  stagePackageTrain,
} from "../scripts/publish-package-train.ts";
import type { ReleaseManifest, ReleaseState } from "../scripts/release.ts";
import { sha256 } from "../scripts/release.ts";
import type { ReleaseObject } from "../scripts/release-github.ts";
import { writeReleaseDirectory } from "./package-train-fixture.ts";
import {
  ci,
  MAINTAINER,
  OWNER,
  protect,
  REPOSITORY,
  runGit,
  standInBundle,
} from "./release-test-support.ts";

/**
 * The release automation (scripts/release.ts, .github/workflows/release.yml, ADR 0070, ADR 0108),
 * run as the workflow runs it: every phase a real process, in a checkout of the committed tree, against
 * an in-process fake GitHub whose repository has the real rulesets and the release App, and the npm
 * staging shim in front of a disposable Verdaccio, with the real npm CLI. Only the Actions runner is
 * absent. Started by scripts/test-release-automation.sh; never against the real GitHub or npm.
 *
 * The seeded repository is this tree at main's development version with the real earlier-releases
 * file, so its releases are 0.2.11 (the first publication, with the stage-only token), 0.2.12 (a
 * resumed run, with trusted publishing), an abandoned 0.2.13, a version someone published by hand
 * and the maintainer withdrew, and the first release of a new minor line, 0.3.0.
 */

const execFileAsync = promisify(execFile);

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is required: run this suite with scripts/test-release-automation.sh.`);
  }
  return value;
}
const work = required("EKKLESIA_TEST_WORK");
const seedTree = required("EKKLESIA_TEST_SEED");
const pnpmStore = required("EKKLESIA_TEST_PNPM_STORE");
const upstream = required("EKKLESIA_TEST_VERDACCIO_ORIGIN");
const upstreamToken = required("EKKLESIA_TEST_VERDACCIO_TOKEN");
const npmCli = required("EKKLESIA_TEST_NPM_CLI");

const NAMES = PUBLIC_PACKAGES.map((entry) => entry.name);
const OUTPUT = "release-prepared";

let github: FakeGitHub;
let origins: Origins;
let admin: string;
let app: { id: number; slug: string };
let shim: NpmStagingShim;
let registry: string;
let npmMaintainer: { token: string; otp: string };
let bootstrap: string;
/** Where "the reviewers" work: every change to main is pushed from here by the organization owner. */
let reviewers: string;
/** main's tip as the next run checks it out. */
let currentMain: string;
/**
 * The release environment's EKKLESIA_RELEASE_AUTHORIZATION_RULESETS: what `release.ts rulesets`
 * printed for the organization owner, the only kind of credential shown who may bypass a ruleset.
 */
let verifiedRulesets: string;

// ---------------------------------------------------------------------------------------------
// Processes, as the workflow runs them
// ---------------------------------------------------------------------------------------------

interface Outcome {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly outputs: Record<string, string>;
}

/** Only what a runner gives every step: nothing of the environment this suite itself runs in. */
const baseEnvironment = () => ({
  HOME: process.env.HOME ?? work,
  PATH: process.env.PATH ?? "",
  TMPDIR: tmpdir(),
});

async function run(
  command: string,
  args: readonly string[],
  options: { cwd: string; env?: Record<string, string> },
): Promise<Outcome> {
  const outputFile = path.join(await mkdtemp(path.join(work, "output-")), "GITHUB_OUTPUT");
  await writeFile(outputFile, "");
  let code = 0;
  let stdout = "";
  let stderr = "";
  try {
    ({ stdout, stderr } = await execFileAsync(command, [...args], {
      cwd: options.cwd,
      env: { ...baseEnvironment(), GITHUB_OUTPUT: outputFile, ...options.env },
      maxBuffer: 256 * 1024 * 1024,
    }));
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    code = typeof failure.code === "number" ? failure.code : 1;
    stdout = failure.stdout ?? "";
    stderr = failure.stderr ?? "";
  }
  const outputs = Object.fromEntries(
    (await readFile(outputFile, "utf8"))
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
  return { code, outputs, stderr, stdout };
}

const git = (cwd: string, args: readonly string[]) => runGit(cwd, args);
const host = () => origins.web.replace(/^http:\/\//u, "");
const adminRemote = () => `http://x-access-token:${admin}@${host()}/${REPOSITORY}.git`;
const publicRemote = () => `${origins.web}/${REPOSITORY}.git`;

/** A workflow run: its inputs, its id, and each job's own checkout and credentials. */
interface WorkflowRun {
  readonly version: string;
  readonly runId: string;
  readonly inputs: Record<string, string>;
  /** The prepare job's checkout. */
  readonly prepare: string;
  /** The publish and finalize jobs' checkout, once the prepare job handed its artifact on. */
  publish?: string;
  /** The prepare job's outputs. */
  outputs: Record<string, string>;
  /**
   * The Source commit the maintainer enters: what a dry run's summary names, main's tip when the run
   * starts, or, for a version already recorded, the base its first run's summary named.
   */
  readonly sourceCommit: string;
}

let runs = 0;

async function freshCheckout(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(work, prefix));
  // As actions/checkout does: the workflow's branch, no credential kept.
  await git(work, [
    "clone",
    "--quiet",
    "--no-tags",
    "--single-branch",
    "--branch",
    "main",
    publicRemote(),
    directory,
  ]);
  return directory;
}

async function newRun(version: string, inputs: Record<string, string> = {}): Promise<WorkflowRun> {
  runs += 1;
  // GitHub counts requests without a credential by the address they come from, and each run's jobs
  // run on their own runners. So each run starts with a fresh budget, as the installer's proof
  // allows for its many runs (scripts/lib/installer-github.ts), and a run that spends more than
  // GitHub allows still fails.
  github.resetRateLimits();
  const recorded = (await serverRefs())[`refs/heads/release/v${version}`];
  const sourceCommit =
    recorded === undefined
      ? currentMain
      : await git(github.repositoryState(REPOSITORY).gitDir, ["rev-parse", `${recorded}^`]);
  return {
    inputs,
    outputs: {},
    prepare: await freshCheckout("prepare-"),
    runId: String(1000 + runs),
    sourceCommit,
    version,
  };
}

/** The run's summary, which only the run writes and the maintainer reads. */
const summaryOf = (workflow: WorkflowRun) => path.join(work, `summary-${workflow.runId}.md`);

/**
 * The pinned verifier's stand-in, loaded into every release tool process: the disposable GitHub has
 * no Sigstore, so it checks everything of an authorization but the signature, which
 * `pnpm test:release-authorization` proves (release-automation-verifier.ts).
 */
const VERIFIER_STAND_IN = new URL("./release-automation-verifier.ts", import.meta.url).href;

function releaseEnvironment(
  workflow: WorkflowRun,
  token: string | undefined,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    EKKLESIA_PACKAGES_REGISTRY: registry,
    GITHUB_STEP_SUMMARY: summaryOf(workflow),
    GITHUB_API_URL: origins.api,
    GITHUB_REF: "refs/heads/main",
    GITHUB_REPOSITORY: REPOSITORY,
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_RUN_ID: workflow.runId,
    GITHUB_SERVER_URL: origins.web,
    GITHUB_SHA: currentMain,
    NODE_OPTIONS: `--import=${VERIFIER_STAND_IN}`,
    RELEASE_ACTOR: MAINTAINER,
    RELEASE_APP_ID: String(app.id),
    RELEASE_SETTLE_ATTEMPTS: "3",
    RELEASE_SETTLE_INTERVAL_MS: "100",
    RELEASE_SOURCE_COMMIT: workflow.sourceCommit,
    RELEASE_TRIGGERING_ACTOR: MAINTAINER,
    RELEASE_UPLOADS_URL: origins.uploads,
    RELEASE_VERSION: workflow.version,
    ...(token === undefined ? {} : { RELEASE_TOKEN: token }),
    ...workflow.inputs,
    ...extra,
  };
}

/** The prepare job's token: `contents: read` (and read access to checks), never a write. */
const jobToken = () =>
  github.issueJobCredentials({ contents: "read", repository: REPOSITORY }).token;
/** The release App's installation token, minted for one job. */
const appToken = () =>
  github.issueAppToken(app.slug, { contents: "write", repositories: [REPOSITORY] });

function release(
  workflow: WorkflowRun,
  command: string,
  options: {
    token?: string;
    flags?: readonly string[];
    env?: Record<string, string>;
    cwd?: string;
  } = {},
): Promise<Outcome> {
  const cwd = options.cwd ?? workflow.publish ?? workflow.prepare;
  return run("node", ["scripts/release.ts", command, ...(options.flags ?? [])], {
    cwd,
    env: releaseEnvironment(workflow, options.token, {
      ...(workflow.outputs.release_manifest_sha256 === undefined
        ? {}
        : { RELEASE_MANIFEST_SHA256: workflow.outputs.release_manifest_sha256 }),
      // As the workflow gives it: the job's own token, to read the attestation store (#198).
      ...(STORE_READERS.has(command) ? { RELEASE_STORE_TOKEN: jobToken() } : {}),
      ...options.env,
    }),
  });
}

/** The release tool's commands the workflow gives the job's own token to read the store with. */
const STORE_READERS: ReadonlySet<string> = new Set(["plan", "record", "evidence", "abandon"]);

/** `release.ts rulesets`, a repository administrator's step, never the workflow's, with `token`. */
function verifyRulesets(token: string): Promise<Outcome> {
  return run("node", ["scripts/release.ts", "rulesets"], {
    cwd: reviewers,
    env: {
      GITHUB_API_URL: origins.api,
      GITHUB_REPOSITORY: REPOSITORY,
      GITHUB_SERVER_URL: origins.web,
      RELEASE_APP_ID: String(app.id),
      RELEASE_TOKEN: token,
      RELEASE_UPLOADS_URL: origins.uploads,
    },
  });
}

/** The gate, reduced to building the train from the release commit in a clean worktree. */
async function gate(workflow: WorkflowRun, commit: string): Promise<void> {
  const tree = await mkdtemp(path.join(work, "gate-"));
  await git(workflow.prepare, ["worktree", "add", "--quiet", "--detach", tree, commit]);
  const install = await run(
    "pnpm",
    ["install", "--offline", "--frozen-lockfile", "--store-dir", pnpmStore, "--reporter=silent"],
    { cwd: tree },
  );
  expect(install.code, install.stderr).toBe(0);
  const build = await run(
    "node",
    ["scripts/package-release.ts", "--out", path.join(workflow.prepare, OUTPUT, "package-train")],
    { cwd: tree },
  );
  expect(build.code, build.stderr).toBe(0);
  await git(workflow.prepare, ["worktree", "remove", "--force", tree]);
}

/** The prepare job: plan, commit, gate, seal, then the artifact hand-over to a fresh checkout. */
async function prepareJob(workflow: WorkflowRun): Promise<Outcome> {
  const token = jobToken();
  const plan = await release(workflow, "plan", { token });
  if (plan.code !== 0) return plan;
  const commit = await release(workflow, "commit", { token });
  if (commit.code !== 0) return commit;
  if (workflow.outputs.dryRunOnly === "true") return commit;
  await gate(workflow, commit.outputs.commit as string);
  const seal = await release(workflow, "seal", {
    flags: ["--train", `${OUTPUT}/package-train`],
    token,
  });
  if (seal.code !== 0) return seal;
  workflow.outputs = { ...plan.outputs, ...seal.outputs };
  // The publish job checks the repository out afresh and downloads the artifact.
  workflow.publish = await freshCheckout("publish-");
  await cp(path.join(workflow.prepare, OUTPUT), path.join(workflow.publish, OUTPUT), {
    recursive: true,
  });
  return seal;
}

async function trainDirectory(workflow: WorkflowRun): Promise<string> {
  const state = await stateOf(workflow);
  return path.join(OUTPUT, state.trainDirectory);
}

async function stateOf(workflow: WorkflowRun): Promise<ReleaseState> {
  return JSON.parse(
    await readFile(
      path.join(workflow.publish ?? workflow.prepare, OUTPUT, "release-state.json"),
      "utf8",
    ),
  ) as ReleaseState;
}

/** The publish tool, as the publish job's step runs it. */
async function publishTool(
  workflow: WorkflowRun,
  phase: string,
  args: readonly string[],
  auth: "token" | "oidc",
): Promise<Outcome> {
  const job =
    auth === "oidc"
      ? github.issueJobCredentials({
          claims: { environment: "release" },
          contents: "read",
          repository: REPOSITORY,
        })
      : undefined;
  return run(
    "node",
    [
      "scripts/publish-package-train.ts",
      phase,
      "--release",
      await trainDirectory(workflow),
      "--registry",
      registry,
      "--version",
      workflow.outputs.version as string,
      "--revision",
      workflow.outputs.commit as string,
      "--manifest-sha256",
      workflow.outputs.manifest_sha256 as string,
      "--allow-http",
      ...args,
    ],
    {
      cwd: workflow.publish as string,
      env:
        job === undefined
          ? { [STAGE_TOKEN_VARIABLE]: bootstrap }
          : {
              ACTIONS_ID_TOKEN_REQUEST_TOKEN: job.idTokenRequestToken,
              ACTIONS_ID_TOKEN_REQUEST_URL: job.idTokenRequestUrl,
              GITHUB_ACTIONS: "true",
            },
    },
  );
}

const EVIDENCE = "staging-evidence.json";

/**
 * What the maintainer gives as Staging evidence when running a release again: the last SHA-256 the
 * earlier run's summary states for the evidence it kept (ADR 0108 §9), by version.
 */
const statedEvidence = new Map<string, string>();

async function lastStatedEvidence(workflow: WorkflowRun): Promise<string | undefined> {
  const summary = await readFile(summaryOf(workflow), "utf8").catch(() => "");
  const stated = [
    ...summary.matchAll(
      /^Staging evidence of \S+ kept in the draft .*SHA-256 `([0-9a-f]{64})`$/gmu,
    ),
  ];
  return stated.at(-1)?.[1];
}

/** The publish job's staging, then the approval job's wait: the evidence is restored from the draft
 * first and kept there after every phase, whatever the phase's outcome. publish finishes once the
 * evidence is kept; approval starts from the copy the run kept, as the workflow's approval job does. */
async function stageAndWait(
  workflow: WorkflowRun,
  auth: "token" | "oidc",
  token: string,
  waitSeconds = 2,
): Promise<{ stage: Outcome; wait?: Outcome }> {
  const dir = workflow.publish as string;
  const given = statedEvidence.get(workflow.version) ?? "";
  const pulled = await release(workflow, "evidence", {
    env: { EARLIER_EVIDENCE_SHA256: given },
    flags: ["pull", "--out", EVIDENCE],
    token,
  });
  expect(pulled.code, pulled.stderr).toBe(0);
  // As the workflow does: staging takes the evidence at the SHA-256 the restore checked.
  const earlier =
    pulled.outputs.present === "true"
      ? ["--evidence", EVIDENCE, "--evidence-sha256", pulled.outputs.sha256 as string]
      : [];
  if (pulled.outputs.present === "true") expect(pulled.outputs.sha256).toBe(given);
  const stage = await publishTool(
    workflow,
    "stage",
    ["--auth", auth, "--no-provenance", "--npm-cli", npmCli, ...earlier, "--out", EVIDENCE],
    auth,
  );
  const keep = async () => {
    if (
      await readFile(path.join(dir, EVIDENCE)).then(
        () => true,
        () => false,
      )
    ) {
      const pushed = await release(workflow, "evidence", {
        flags: ["push", "--file", EVIDENCE],
        token,
      });
      expect(pushed.code, pushed.stderr).toBe(0);
      const stated = await lastStatedEvidence(workflow);
      expect(stated).toBe(sha256(await readFile(path.join(dir, EVIDENCE))));
      statedEvidence.set(workflow.version, stated as string);
    }
  };
  await keep();
  if (stage.code !== 0) return { stage };
  // The approval job: the run's own copy of what publish kept decides which draft evidence it reads.
  const runCopy = path.join(dir, "release-staging-kept", EVIDENCE);
  await mkdir(path.dirname(runCopy), { recursive: true });
  await cp(path.join(dir, EVIDENCE), runCopy);
  const restored = await release(workflow, "evidence", {
    env: { RUN_KEPT_EVIDENCE: runCopy },
    flags: ["pull", "--out", EVIDENCE],
    token,
  });
  expect(restored.code, restored.stderr).toBe(0);
  expect(restored.outputs.sha256).toBe(sha256(await readFile(runCopy)));
  const wait = await publishTool(
    workflow,
    "await",
    [
      "--evidence",
      EVIDENCE,
      "--out",
      EVIDENCE,
      "--timeout-seconds",
      String(waitSeconds),
      "--interval-seconds",
      "1",
    ],
    auth,
  );
  await keep();
  return { stage, wait };
}

/**
 * The verify job, then finalize's promotion: every package byte for byte, then `latest` or `next`
 * moves forward only. The disposable registry has no Sigstore, so the provenance record stands in for
 * the one `scripts/verify-provenance.ts` writes; that tool is proved against signed bundles by its own
 * tests (`tests/verify-provenance.*`).
 */
async function verifyAndPromote(workflow: WorkflowRun, auth: "token" | "oidc") {
  await verifyRecords(workflow, auth);
  await authorizeAndKeep(workflow);
  await promote(workflow, auth);
}

/** The verify job's records, checked as finalize checks what the earlier jobs handed on. */
async function verifyRecords(workflow: WorkflowRun, auth: "token" | "oidc") {
  const verified = await publishTool(
    workflow,
    "verify",
    ["--out", "publication-record.json"],
    auth,
  );
  expect(verified.code, verified.stderr).toBe(0);
  const sealed = JSON.parse(
    await readFile(
      path.join(workflow.publish as string, OUTPUT, "ekklesia-release-manifest.json"),
      "utf8",
    ),
  ) as ReleaseManifest;
  await writeFile(
    path.join(workflow.publish as string, "provenance-record.json"),
    JSON.stringify({
      auditSignatures: "passed",
      packages: sealed.packages.map((entry, index) => ({
        integrity: entry.integrity,
        name: entry.name,
        provenance: {
          bundleSha256: sha256(`provenance of ${entry.name}@${entry.version}`),
          predicateType: "https://slsa.dev/provenance/v1",
          transparencyLogIndex: String(5000 + index),
        },
        run: { attempt: "1", id: workflow.runId },
        version: entry.version,
      })),
      provenanceRecord: 1,
      release: {
        base: workflow.outputs.base,
        commit: workflow.outputs.commit,
        releaseManifestSha256: workflow.outputs.release_manifest_sha256,
        version: workflow.version,
      },
    }),
  );
  // finalize checks every file the earlier jobs handed on, at the digests they reported.
  const dir = workflow.publish as string;
  const digest = async (file: string) => sha256(await readFile(path.join(dir, file)));
  const handed = await release(workflow, "artifacts", {
    env: {
      PROVENANCE_RECORD_SHA256: await digest("provenance-record.json"),
      PUBLICATION_RECORD_SHA256: await digest("publication-record.json"),
      STAGING_EVIDENCE_SHA256: await digest(EVIDENCE),
    },
    flags: [
      "--staging-evidence",
      EVIDENCE,
      "--publication-record",
      "publication-record.json",
      "--provenance-record",
      "provenance-record.json",
    ],
  });
  expect(handed.code, handed.stderr).toBe(0);
  const altered = await release(workflow, "artifacts", {
    env: { STAGING_EVIDENCE_SHA256: "0".repeat(64) },
    flags: ["--staging-evidence", EVIDENCE],
  });
  expect(altered.code).not.toBe(0);
  expect(altered.stderr).toContain("is not the file the job that wrote it reported");
}

/** finalize's promotion: `latest` or `next` moves forward only. */
async function promote(workflow: WorkflowRun, auth: "token" | "oidc") {
  const promoted = await publishTool(
    workflow,
    "promote",
    [
      "--auth",
      auth,
      "--classification",
      workflow.outputs.prerelease === "true" ? "prerelease" : "release",
      "--npm-cli",
      npmCli,
      ...(auth === "token" ? ["--deprecate-placeholders"] : []),
      "--out",
      "promotion-record.json",
    ],
    auth,
  );
  expect(promoted.code, promoted.stderr).toBe(0);
}

/** The files the release authorization covers beside the sealed release, as the later jobs hold them. */
const EVIDENCE_FLAGS = [
  "--staging-evidence",
  EVIDENCE,
  "--publication-record",
  "publication-record.json",
  "--provenance-record",
  "provenance-record.json",
];
const BUNDLE = "release-authorized/ekklesia-release-authorization.sigstore.json";
/** Where `authorization find` writes every file the release will carry, for the verifier. */
const RELEASE_FILES = "release-files";

const findAuthorization = (workflow: WorkflowRun) =>
  release(workflow, "authorization", {
    flags: [
      "find",
      ...EVIDENCE_FLAGS,
      "--bundle",
      BUNDLE,
      "--predicate",
      "authorization-predicate.json",
      "--subjects",
      "authorization-subjects.txt",
      "--files",
      RELEASE_FILES,
    ],
    token: jobToken(),
  });

/**
 * The authorize job, then finalize's first step (ADR 0108 §19, §20). The disposable GitHub has no
 * Sigstore, so a stand-in bundle carries the statement the release tool wrote, as `actions/attest`
 * would sign it and store it on GitHub; the pinned verifier that checks the real signature is proved
 * by `pnpm test:release-authorization`.
 */
async function authorizeAndKeep(workflow: WorkflowRun): Promise<void> {
  const dir = workflow.publish as string;
  const found = await findAuthorization(workflow);
  expect(found.code, found.stderr).toBe(0);
  expect(found.outputs.found).toBe("false");
  // This run's own release, every file of it, for the verifier.
  expect(found.outputs.manifest_sha256).toBe(workflow.outputs.release_manifest_sha256);
  for (const file of ["ekklesia-release-manifest.json", EVIDENCE, "provenance-record.json"]) {
    expect(await readFile(path.join(dir, RELEASE_FILES, file))).toEqual(
      await readFile(
        path.join(dir, file === "ekklesia-release-manifest.json" ? OUTPUT : ".", file),
      ),
    );
  }
  const subjects = (await readFile(path.join(dir, "authorization-subjects.txt"), "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => {
      const [digest, name] = line.split("  ");
      return { digest: { sha256: digest as string }, name: name as string };
    });
  const bundle = standInBundle({
    _type: "https://in-toto.io/Statement/v1",
    predicate: JSON.parse(await readFile(path.join(dir, "authorization-predicate.json"), "utf8")),
    predicateType: AUTHORIZATION_PREDICATE_TYPE,
    subject: subjects,
  });
  await mkdir(path.join(dir, "release-authorized"), { recursive: true });
  await writeFile(path.join(dir, BUNDLE), bundle);
  await adminApi("POST", "/attestations", { bundle: JSON.parse(bundle.toString("utf8")) });

  // A re-run of the job hands the stored authorization on and signs nothing (§20).
  const again = await findAuthorization(workflow);
  expect(again.code, again.stderr).toBe(0);
  expect(again.outputs.found).toBe("true");
  expect(again.stdout).toContain("found in the attestation store");

  const handed = await release(workflow, "artifacts", {
    env: {
      AUTHORIZATION_SHA256: sha256(await readFile(path.join(dir, BUNDLE))),
      AUTHORIZED_MANIFEST_SHA256: again.outputs.manifest_sha256 as string,
      PROVENANCE_RECORD_SHA256: sha256(await readFile(path.join(dir, "provenance-record.json"))),
      PUBLICATION_RECORD_SHA256: sha256(await readFile(path.join(dir, "publication-record.json"))),
      STAGING_EVIDENCE_SHA256: sha256(await readFile(path.join(dir, EVIDENCE))),
    },
    flags: [...EVIDENCE_FLAGS, "--authorization", BUNDLE],
  });
  expect(handed.code, handed.stderr).toBe(0);
  // Without the rulesets an administrator verified, nothing is kept.
  const unverified = await release(workflow, "authorization", {
    flags: ["keep", ...EVIDENCE_FLAGS, "--authorization", BUNDLE],
    token: appToken(),
  });
  expect(unverified.code).toBe(1);
  expect(unverified.stderr).toContain(
    "No repository administrator has verified the rulesets that protect",
  );
  const kept = await release(workflow, "authorization", {
    env: { RELEASE_AUTHORIZATION_RULESETS: verifiedRulesets },
    flags: ["keep", ...EVIDENCE_FLAGS, "--authorization", BUNDLE],
    token: appToken(),
  });
  expect(kept.code, kept.stderr).toBe(0);
  expect(kept.stdout).toContain(`kept on refs/heads/release-authorization/v${workflow.version}`);
  // Read first from now on: the kept copy.
  const fromKept = await findAuthorization(workflow);
  expect(fromKept.outputs.found).toBe("true");
  expect(fromKept.stdout).toContain("found in the kept copy");
}

const finalize = (workflow: WorkflowRun, token = appToken()) =>
  release(workflow, "finalize", {
    flags: [
      ...EVIDENCE_FLAGS,
      "--authorization",
      BUNDLE,
      "--promotion-record",
      "promotion-record.json",
    ],
    token,
  });

/** The maintainer, signed in to npm with two-factor authentication, approves or rejects. */
async function decide(stageId: string, decision: "approve" | "reject"): Promise<void> {
  const response = await fetch(
    `${registry}-/stage/${stageId}${decision === "approve" ? "/approve" : ""}`,
    {
      headers: { authorization: `Bearer ${npmMaintainer.token}`, "npm-otp": npmMaintainer.otp },
      method: decision === "approve" ? "POST" : "DELETE",
    },
  );
  await response.arrayBuffer();
  expect(response.status).toBe(200);
}
async function approvePending(version: string): Promise<void> {
  for (const stage of shim.stages()) {
    if (stage.version === version && stage.status === "pending") await decide(stage.id, "approve");
  }
}

/** The maintainer deprecates a version with the real npm and their own login (ADR 0108 §20). */
async function deprecateAsMaintainer(name: string, version: string): Promise<void> {
  const home = await mkdtemp(path.join(work, "npm-maintainer-"));
  const userconfig = path.join(home, ".npmrc");
  await writeFile(userconfig, `//${new URL(registry).host}/:_authToken=${npmMaintainer.token}\n`, {
    mode: 0o600,
  });
  const outcome = await run(
    process.execPath,
    [
      npmCli,
      "deprecate",
      `${name}@${version}`,
      `withdrawn: v${version} was not completed; use a later release`,
      "--otp",
      npmMaintainer.otp,
    ],
    {
      cwd: home,
      env: {
        HOME: home,
        npm_config_cache: path.join(home, "cache"),
        npm_config_registry: registry,
        npm_config_userconfig: userconfig,
      },
    },
  );
  expect(outcome.code, outcome.stderr).toBe(0);
}

/** The maintainer's record (ADR 0108 §20) lands on main through a reviewed pull request. */
const recordOnMain = (line: string) =>
  landOnMain("Record an unfinished release (#9)", async (directory) => {
    const file = path.join(directory, ".github/unfinished-releases.txt");
    const before = await readFile(file, "utf8").catch(() => "");
    await writeFile(file, `${before}${line}\n`);
  });

// ---------------------------------------------------------------------------------------------
// What the server and the registry hold
// ---------------------------------------------------------------------------------------------

async function adminApi<T>(method: string, route: string, body?: unknown): Promise<T> {
  const response = await fetch(`${origins.api}/repos/${REPOSITORY}${route}`, {
    body: body === undefined ? null : JSON.stringify(body),
    headers: { Authorization: `Bearer ${admin}`, "Content-Type": "application/json" },
    method,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status}`);
  return (text === "" ? undefined : JSON.parse(text)) as T;
}

/** The staging evidence the draft of v0.2.11 holds now, as the maintainer reads it. */
async function draftEvidence(): Promise<Buffer> {
  const draft = (await adminApi<ReleaseObject[]>("GET", "/releases")).find(
    (entry) => entry.tag_name === "v0.2.11" && entry.draft,
  ) as ReleaseObject;
  const asset = draft.assets.find((entry) => entry.name === EVIDENCE);
  const response = await fetch(`${origins.api}/repos/${REPOSITORY}/releases/assets/${asset?.id}`, {
    headers: { Accept: "application/octet-stream", Authorization: `Bearer ${admin}` },
  });
  expect(response.status).toBe(200);
  return Buffer.from(await response.arrayBuffer());
}

async function anonymousReleases(): Promise<ReleaseObject[]> {
  const response = await fetch(`${origins.api}/repos/${REPOSITORY}/releases?per_page=100`);
  expect(response.status).toBe(200);
  return (await response.json()) as ReleaseObject[];
}

async function serverRefs(): Promise<Record<string, string>> {
  const output = await git(work, ["ls-remote", publicRemote()]);
  return Object.fromEntries(
    output
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [sha, ref] = line.split(/\s+/u);
        return [ref as string, sha as string];
      }),
  );
}

async function packument(name: string) {
  const response = await fetch(packumentUrl(registry, name));
  if (response.status === 404) return undefined;
  expect(response.status).toBe(200);
  return (await response.json()) as {
    "dist-tags": Record<string, string>;
    versions: Record<string, { dist: { integrity: string } }>;
  };
}

/** Everything a failed or refused step must leave as it was. */
async function snapshot() {
  const packages: Record<string, string[]> = {};
  for (const name of NAMES)
    packages[name] = Object.keys((await packument(name))?.versions ?? {}).sort();
  return {
    packages,
    refs: await serverRefs(),
    releases: (await adminApi<ReleaseObject[]>("GET", "/releases?per_page=100"))
      .map(
        (entry) =>
          `${entry.tag_name}:${entry.draft ? "draft" : "published"}:${entry.assets.length}`,
      )
      .sort(),
    stages: shim.stages().map((stage) => `${stage.packageName}@${stage.version}:${stage.status}`),
  };
}

/** A reviewed pull request lands on main: the organization owner plays the reviewers. */
async function landOnMain(
  message: string,
  change: (directory: string) => Promise<void>,
  green = true,
) {
  await git(reviewers, ["pull", "--quiet", "--ff-only", "origin", "main"]);
  await change(reviewers);
  await git(reviewers, ["add", "--all"]);
  await git(reviewers, ["commit", "--quiet", "-m", message]);
  await git(reviewers, ["push", "--quiet", "origin", "main"]);
  const sha = await git(reviewers, ["rev-parse", "HEAD"]);
  if (green) ci({ github }, sha);
  currentMain = sha;
  return sha;
}

// ---------------------------------------------------------------------------------------------
// The repository, the App, and the registry
// ---------------------------------------------------------------------------------------------

beforeAll(async () => {
  github = new FakeGitHub({ root: path.join(work, "github") });
  origins = await github.start();
  // GitHub writes a ruleset's times in a person's own time zone, and in UTC for the release App.
  admin = github.addUser("org-owner", { orgAdmin: true, timeZone: "America/Chicago" }).token;
  github.addUser(MAINTAINER);
  github.addUser("a-writer");
  github.createRepository({ immutableReleases: true, name: "Ekklesia", owner: OWNER });
  github.setCollaborator(REPOSITORY, MAINTAINER, "admin");
  github.setCollaborator(REPOSITORY, "a-writer", "write");
  app = github.addApp("ekklesia-release");

  // This tree at main's development version, with the real earlier-releases file, in a history shaped
  // like GitHub's: a merge commit, a squash merge, and a merge commit again.
  reviewers = path.join(work, "reviewers");
  await cp(seedTree, reviewers, { recursive: true });
  await writeFile(
    path.join(reviewers, ".github/release-maintainers.txt"),
    `# The maintainers of this test repository.\n${MAINTAINER}\n`,
  );
  await git(reviewers, ["init", "--quiet", "--initial-branch=main"]);
  await git(reviewers, ["add", "--all"]);
  await git(reviewers, ["commit", "--quiet", "-m", "Initial import"]);
  for (const [number, title, squash] of [
    [1, "Prepare the release tooling", false],
    [2, "Smarter module navigation", true],
    [3, "Release automation", false],
  ] as const) {
    await git(reviewers, ["checkout", "--quiet", "-b", `feature-${number}`, "main"]);
    await writeFile(path.join(reviewers, `seed-note-${number}.txt`), `${title}\n`);
    await git(reviewers, ["add", "--all"]);
    await git(reviewers, ["commit", "--quiet", "-m", `Work for #${number}`]);
    await git(reviewers, ["checkout", "--quiet", "main"]);
    if (squash) {
      await git(reviewers, ["merge", "--quiet", "--squash", `feature-${number}`]);
      await git(reviewers, ["commit", "--quiet", "-m", `${title} (#${number})`]);
    } else {
      await git(reviewers, [
        "merge",
        "--quiet",
        "--no-ff",
        "-m",
        `Merge pull request #${number} from ${OWNER}/feature-${number}\n\n${title}`,
        `feature-${number}`,
      ]);
    }
  }
  await git(reviewers, ["remote", "add", "origin", adminRemote()]);
  await git(reviewers, ["push", "--quiet", "origin", "main"]);
  currentMain = await git(reviewers, ["rev-parse", "HEAD"]);
  protect({ app, github });
  ci({ github }, currentMain);
  // A repository administrator verifies the kept copy's rulesets with their own token and sets what
  // it prints as the release environment's variable (issue #179).
  const verified = await verifyRulesets(admin);
  expect(verified.code, verified.stderr).toBe(0);
  verifiedRulesets = verified.stdout.trim();

  const configuration = (await (
    await fetch(`${origins.actions}/.well-known/openid-configuration`)
  ).json()) as { issuer: string; jwks_uri: string };
  shim = new NpmStagingShim({
    oidc: { issuer: configuration.issuer, jwksUrl: configuration.jwks_uri },
    upstream,
    upstreamToken,
  });
  registry = `${await shim.start()}/`;
  npmMaintainer = shim.addMaintainer("maintainer");
  bootstrap = shim.issueStageOnlyToken("bootstrap", "@ekklesia");
}, 300_000);

afterAll(async () => {
  await shim?.stop();
  await github?.stop();
  await rm(path.join(work, "github"), { force: true, recursive: true }).catch(() => undefined);
});

// ---------------------------------------------------------------------------------------------
// Before anything is written
// ---------------------------------------------------------------------------------------------

describe("the protected main the release must work around", () => {
  it("refuses a push to main from the release App and from a job token: only reviewed merges land", async () => {
    const directory = await freshCheckout("direct-");
    await writeFile(path.join(directory, "direct.txt"), "direct\n");
    await git(directory, ["add", "direct.txt"]);
    await git(directory, [
      "-c",
      "user.name=x",
      "-c",
      "user.email=x@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "direct",
    ]);
    for (const token of [appToken(), jobToken()]) {
      const pushed = await run(
        "git",
        ["push", `http://x-access-token:${token}@${host()}/${REPOSITORY}.git`, "HEAD:main"],
        { cwd: directory },
      );
      expect(pushed.code).not.toBe(0);
    }
    expect((await serverRefs())["refs/heads/main"]).toBe(currentMain);
  });

  it("verifies the release refs' rulesets and the kept copy's only with an administrator's token, and prints only the record (#179)", async () => {
    // The release App's token and a job's are not shown who may bypass a ruleset: nothing to set.
    for (const token of [appToken(), jobToken()]) {
      const refused = await verifyRulesets(token);
      expect(refused.code).toBe(1);
      expect(refused.stdout).toBe("");
      expect(refused.stderr).toContain("This credential is not shown who may bypass");
    }
    // The administrator's: one line, the record each keep step is given.
    const verified = await verifyRulesets(admin);
    expect(verified.code, verified.stderr).toBe(0);
    expect(verified.stdout.trim()).toBe(verifiedRulesets);
    expect(verified.stdout.trim().split("\n")).toHaveLength(1);
    const record = JSON.parse(verifiedRulesets) as { holds: string[] }[];
    expect(record.flatMap((entry) => entry.holds).sort()).toEqual([
      "creation",
      "deletion",
      "update",
    ]);
    expect(verified.stderr).toContain(
      "Every v* tag, release/v* branch and release-authorization/v* branch is created only by the release App and never moved or deleted",
    );
    expect(verified.stderr).toContain(
      "Set the release environment's variable EKKLESIA_RELEASE_AUTHORIZATION_RULESETS",
    );

    // A release ruleset that covers only some versions: nothing to set, and the record is withheld.
    const tagsNeverMoved = github
      .repositoryState(REPOSITORY)
      .rulesets.find((ruleset) => ruleset.name === "release tags: never moved")?.id as number;
    github.updateRuleset(REPOSITORY, tagsNeverMoved, { include: ["refs/tags/v0.*"] });
    try {
      const partial = await verifyRulesets(admin);
      expect(partial.code).toBe(1);
      expect(partial.stdout).toBe("");
      expect(partial.stderr).toContain(
        'Ruleset "release tags: never moved" may protect only some of the v* tags',
      );
      expect(partial.stderr).toContain("Nothing to set was printed.");
    } finally {
      github.updateRuleset(REPOSITORY, tagsNeverMoved, { include: ["refs/tags/v*"] });
    }
  });
});

describe("what is refused before anything is written", () => {
  it.each([
    ["someone who is not a maintainer", { RELEASE_ACTOR: "a-writer" }, /"a-writer" is not listed/u],
    [
      "a writer re-running a maintainer's run",
      { RELEASE_TRIGGERING_ACTOR: "a-writer" },
      /triggered by "a-writer", who is not listed/u,
    ],
    ["a run from another branch", { GITHUB_REF: "refs/heads/feature-1" }, /runs only on main/u],
    ["a version with a v", { RELEASE_VERSION: "v0.2.11" }, /not a release version/u],
    [
      "a version made before the move to GitHub",
      { RELEASE_VERSION: "0.2.10" },
      /0\.2\.10 already exists as a release made before the move to GitHub/u,
    ],
    [
      "a skipped version",
      { RELEASE_VERSION: "0.2.12" },
      /next release of the 0\.2 line is 0\.2\.11/u,
    ],
    ["another line's version", { RELEASE_VERSION: "0.3.0" }, /not in the 0\.2 line/u],
  ])("refuses %s, and changes nothing", async (_label, env, message) => {
    const before = await snapshot();
    const workflow = await newRun("0.2.11");
    const outcome = await release(workflow, "plan", { env, token: jobToken() });
    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toMatch(message);
    expect(await snapshot()).toEqual(before);
  });

  it("refuses a main commit whose CI has not passed, and accepts it once it has", async () => {
    const sha = await landOnMain(
      "Docs (#4)",
      (directory) => writeFile(path.join(directory, "docs-4.txt"), "4\n"),
      false,
    );
    const workflow = await newRun("0.2.11");
    ci({ github }, sha, { conclusions: { installer: "failure" } });
    const refused = await release(workflow, "plan", { token: jobToken() });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/CI has not passed on .*"installer" is failure/su);
    ci({ github }, sha);
    const allowed = await release(workflow, "plan", { token: jobToken() });
    expect(allowed.code, allowed.stderr).toBe(0);
    expect(allowed.stdout).toMatch(/CI passed: main's push run on/u);
  });

  it("refuses when main moved after the run checked it out", async () => {
    const workflow = await newRun("0.2.11");
    const outcome = await release(workflow, "plan", {
      env: { GITHUB_SHA: "0".repeat(40) },
      token: jobToken(),
    });
    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toMatch(/main is at .* but this run checked out/u);
  });
});

describe("a dry run", () => {
  it("plans and makes the release commit with a read-only token, and changes nothing", async () => {
    const before = await snapshot();
    const workflow = await newRun("0.2.11", { RELEASE_DRY_RUN: "true" });
    workflow.outputs.dryRunOnly = "true";
    const outcome = await prepareJob(workflow);
    expect(outcome.code, outcome.stderr).toBe(0);
    expect(await snapshot()).toEqual(before);
  });
});

// ---------------------------------------------------------------------------------------------
// 0.2.11: the first publication
// ---------------------------------------------------------------------------------------------

describe("release 0.2.11: the first publication, with the stage-only token", () => {
  let workflow: WorkflowRun;
  let manifest: ReleaseManifest;

  it("prepares: plan, the release commit, the built train, and the sealed release manifest", async () => {
    workflow = await newRun("0.2.11");
    const outcome = await prepareJob(workflow);
    expect(outcome.code, outcome.stderr).toBe(0);
    expect(workflow.outputs).toMatchObject({
      mode: "release",
      prerelease: "true",
      version: "0.2.11",
    });
    const bytes = await readFile(
      path.join(workflow.publish as string, OUTPUT, "ekklesia-release-manifest.json"),
    );
    expect(sha256(bytes)).toBe(workflow.outputs.release_manifest_sha256);
    manifest = JSON.parse(bytes.toString("utf8")) as ReleaseManifest;
    expect(manifest).toMatchObject({
      base: currentMain,
      commit: workflow.outputs.commit,
      prerelease: true,
      repository: REPOSITORY,
      tag: "v0.2.11",
    });
    expect(manifest.packages.map((entry) => entry.name).sort()).toEqual([...NAMES].sort());
    expect(manifest.images.length).toBeGreaterThan(0);
    expect(manifest.main.ci?.kind).toBe("push");
  });

  it("refuses to record with a credential that cannot write, leaving nothing behind", async () => {
    const before = await snapshot();
    const outcome = await release(workflow, "record", { token: jobToken() });
    expect(outcome.code).toBe(1);
    expect(await snapshot()).toEqual(before);
  });

  it("refuses to finalize a release that was never recorded", async () => {
    const before = await snapshot();
    await writeFile(path.join(workflow.publish as string, "publication-record.json"), "{}");
    await writeFile(path.join(workflow.publish as string, "promotion-record.json"), "{}");
    await writeFile(path.join(workflow.publish as string, "provenance-record.json"), "{}");
    const outcome = await finalize(workflow);
    expect(outcome.code).toBe(1);
    expect(await snapshot()).toEqual(before);
  });

  it("records the complete draft, then the branch and the tag, all before anything reaches npm", async () => {
    const outcome = await release(workflow, "record", { token: appToken() });
    expect(outcome.code, outcome.stderr).toBe(0);
    const refs = await serverRefs();
    expect(refs["refs/heads/release/v0.2.11"]).toBe(workflow.outputs.commit);
    expect(refs["refs/tags/v0.2.11"]).toBe(workflow.outputs.commit);
    expect(refs["refs/heads/main"]).toBe(currentMain);
    const drafts = (await adminApi<ReleaseObject[]>("GET", "/releases")).filter(
      (entry) => entry.tag_name === "v0.2.11",
    );
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.draft).toBe(true);
    expect(drafts[0]?.assets.map((asset) => asset.name)).toContain(
      "ekklesia-release-manifest.json",
    );
    expect(await anonymousReleases()).toEqual([]);
    expect(shim.stages()).toEqual([]);
  });

  it("records again, and twice at once, without a second draft, branch, tag or asset", async () => {
    const before = await snapshot();
    const outcomes = await Promise.all([
      release(workflow, "record", { token: appToken() }),
      release(workflow, "record", { token: appToken() }),
    ]);
    for (const outcome of outcomes) expect(outcome.code, outcome.stderr).toBe(0);
    expect(await snapshot()).toEqual(before);
  });

  it("is interrupted while staging: what was staged is kept in the draft, and nothing is public", async () => {
    // npm refuses the token for one package part way through the train.
    shim.setDisallowTokens("@ekklesia/ui", true);
    const { stage } = await stageAndWait(workflow, "token", appToken());
    expect(stage.code).not.toBe(0);
    shim.setDisallowTokens("@ekklesia/ui", false);
    const staged = shim.stages().filter((entry) => entry.version === "0.2.11");
    expect(staged.length).toBeGreaterThan(0);
    expect(staged.length).toBeLessThan(NAMES.length);
    const evidence = JSON.parse(
      (await readFile(path.join(workflow.publish as string, EVIDENCE))).toString("utf8"),
    ) as StagingEvidence;
    expect(evidence.packages.filter((entry) => entry.state === "staged")).toHaveLength(
      staged.length,
    );
    for (const name of NAMES) expect((await packument(name))?.versions["0.2.11"]).toBeUndefined();
  });

  it("never resumes from evidence the draft holds at another SHA-256 than the earlier run's summary states (§9)", async () => {
    // Someone with Write swaps one well-formed stage ID in the draft's evidence: same train, same
    // sealed bytes, same digests.
    const kept = await readFile(path.join(workflow.publish as string, EVIDENCE));
    const stated = statedEvidence.get("0.2.11") as string;
    expect(sha256(kept)).toBe(stated);
    const evidence = JSON.parse(kept.toString("utf8")) as StagingEvidence;
    const victim = evidence.packages.find((entry) => entry.state === "staged")?.stageId as string;
    const swapped = Buffer.from(
      kept.toString("utf8").replace(victim, "0f0e0d0c-0b0a-4090-8070-605040302010"),
    );
    expect(swapped.equals(kept)).toBe(false);
    const putOnDraft = async (bytes: Uint8Array) => {
      const draft = (await adminApi<ReleaseObject[]>("GET", "/releases")).find(
        (entry) => entry.tag_name === "v0.2.11" && entry.draft,
      ) as ReleaseObject;
      const asset = draft.assets.find((entry) => entry.name === EVIDENCE);
      await adminApi("DELETE", `/releases/assets/${asset?.id}`);
      const response = await fetch(
        `${origins.uploads}/repos/${REPOSITORY}/releases/${draft.id}/assets?name=${EVIDENCE}`,
        { body: bytes, headers: { Authorization: `Bearer ${admin}` }, method: "POST" },
      );
      expect(response.status).toBe(201);
    };
    await putOnDraft(swapped);

    const fresh = await freshCheckout("publish-");
    await cp(path.join(workflow.publish as string, OUTPUT), path.join(fresh, OUTPUT), {
      recursive: true,
    });
    const job: WorkflowRun = { ...workflow, publish: fresh };
    const before = await snapshot();
    const summary = await readFile(summaryOf(workflow), "utf8");
    const pull = (given: string) =>
      release(job, "evidence", {
        env: { EARLIER_EVIDENCE_SHA256: given },
        flags: ["pull", "--out", EVIDENCE],
        token: appToken(),
      });
    const refused = await pull(stated);
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toMatch(/is not the one the earlier run kept/u);
    const unattended = await pull("");
    expect(unattended.code).not.toBe(0);
    expect(unattended.stderr).toMatch(/from an earlier run\. .*Staging evidence/u);
    expect(
      await readFile(path.join(fresh, EVIDENCE)).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    // The publication tool refuses the same bytes on its own, before npm runs.
    await writeFile(path.join(fresh, EVIDENCE), swapped);
    const staged = await publishTool(
      job,
      "stage",
      [
        ...["--auth", "token", "--no-provenance", "--npm-cli", npmCli, "--evidence", EVIDENCE],
        ...["--evidence-sha256", stated, "--out", "staged-again.json"],
      ],
      "token",
    );
    expect(staged.code).toBe(1);
    expect(staged.stderr).toMatch(/not the one the earlier run kept/u);
    // Nothing staged, nothing recommended, and no SHA-256 stated for the swapped bytes.
    expect(await snapshot()).toEqual(before);
    expect(await readFile(summaryOf(workflow), "utf8")).toBe(summary);
    expect(await lastStatedEvidence(workflow)).toBe(stated);
    // A rerun cannot be given another input, so the copy an earlier attempt of the run kept as its
    // own artifact decides, which nothing outside the run can write: the rerun puts it back on the
    // draft in place of the swapped copy, whatever the run's first input said, and resumes from it.
    // The new run below then finds the draft as the summary states it.
    const runCopy = path.join(fresh, "release-staging-kept", EVIDENCE);
    await mkdir(path.dirname(runCopy), { recursive: true });
    await writeFile(runCopy, kept);
    const resumed = await release(job, "evidence", {
      env: { EARLIER_EVIDENCE_SHA256: "f".repeat(64), RUN_KEPT_EVIDENCE: runCopy },
      flags: ["pull", "--out", "rerun-evidence.json"],
      token: appToken(),
    });
    expect(resumed.code, resumed.stderr).toBe(0);
    expect(resumed.outputs.sha256).toBe(stated);
    expect(resumed.stdout).toContain("was replaced with that copy");
    expect(resumed.stdout).toContain("at the copy this run kept earlier");
    expect(sha256(await draftEvidence())).toBe(stated);
  });

  it("is run again from a new job: it restores the evidence, stages only the rest, and waits for approval", async () => {
    // The job's own files are gone; only the artifact and the draft remain.
    const fresh = await freshCheckout("publish-");
    await cp(path.join(workflow.publish as string, OUTPUT), path.join(fresh, OUTPUT), {
      recursive: true,
    });
    workflow.publish = fresh;
    const before = shim.stages().length;
    const { stage, wait } = await stageAndWait(workflow, "token", appToken());
    expect(stage.code, stage.stderr).toBe(0);
    expect(wait?.code).toBe(EXIT_WAITING);
    const stages = shim.stages().filter((entry) => entry.version === "0.2.11");
    expect(stages).toHaveLength(NAMES.length);
    expect(new Set(stages.map((entry) => entry.packageName)).size).toBe(NAMES.length);
    expect(shim.stages().length - before).toBe(NAMES.length - before);
    expect(await anonymousReleases()).toEqual([]);
  });

  it("re-runs the approval job after keeping its evidence on the draft failed (#396)", async () => {
    // 0.2.13's release: the wait found every package approved, then keeping the evidence on the
    // draft failed, because GitHub refused a read once the runner's allowance for requests without a
    // credential was spent. The workflow still kept the new evidence as the run's own copy, so every
    // re-run found the draft behind that copy and refused it.
    await approvePending("0.2.11");
    const dir = workflow.publish as string;
    const runCopy = path.join(dir, "release-staging-kept", EVIDENCE);
    await mkdir(path.dirname(runCopy), { recursive: true });
    await cp(path.join(dir, EVIDENCE), runCopy);
    const restored = await release(workflow, "evidence", {
      env: { RUN_KEPT_EVIDENCE: runCopy },
      flags: ["pull", "--out", EVIDENCE],
      token: appToken(),
    });
    expect(restored.code, restored.stderr).toBe(0);
    const wait = await publishTool(
      workflow,
      "await",
      [
        "--evidence",
        EVIDENCE,
        "--out",
        EVIDENCE,
        "--timeout-seconds",
        "2",
        "--interval-seconds",
        "1",
      ],
      "token",
    );
    expect(wait.code, wait.stderr).toBe(0);
    const after = await readFile(path.join(dir, EVIDENCE));
    expect(sha256(after)).not.toBe(sha256(await draftEvidence()));
    // As 0.2.13's workflow read the store: without a credential, from an address whose allowance
    // was already spent.
    github.setAnonymousRateLimit(0);
    try {
      const pushed = await release(workflow, "evidence", {
        env: { RELEASE_STORE_TOKEN: "" },
        flags: ["push", "--file", EVIDENCE],
        token: appToken(),
      });
      expect(pushed.code).not.toBe(0);
      expect(pushed.stderr).toMatch(/HTTP 403/u);
    } finally {
      github.setAnonymousRateLimit(60);
    }
    // The run's copy is kept whatever the push did, as the workflow keeps it.
    await cp(path.join(dir, EVIDENCE), runCopy);
    expect(sha256(await draftEvidence())).not.toBe(sha256(after));

    // The re-run: a new job, with only the run's artifact and the draft.
    const fresh = await freshCheckout("approval-");
    await cp(path.join(dir, OUTPUT), path.join(fresh, OUTPUT), { recursive: true });
    const freshCopy = path.join(fresh, "release-staging-kept", EVIDENCE);
    await mkdir(path.dirname(freshCopy), { recursive: true });
    await cp(runCopy, freshCopy);
    const job: WorkflowRun = { ...workflow, publish: fresh };
    const rerun = await release(job, "evidence", {
      env: { RUN_KEPT_EVIDENCE: freshCopy },
      flags: ["pull", "--out", EVIDENCE],
      token: appToken(),
    });
    expect(rerun.code, rerun.stderr).toBe(0);
    expect(rerun.stdout).toContain("was replaced with that copy");
    expect(rerun.outputs.sha256).toBe(sha256(after));
    expect(sha256(await draftEvidence())).toBe(sha256(after));
    // Its own push then finds the draft as it is, and states the evidence for a later run.
    const kept = await release(job, "evidence", {
      flags: ["push", "--file", EVIDENCE],
      token: appToken(),
    });
    expect(kept.code, kept.stderr).toBe(0);
    expect(kept.stdout).toContain("unchanged");
    statedEvidence.set(workflow.version, sha256(after));
  });

  it("finishes once the maintainer approves on npm: verified, promoted, published and immutable", async () => {
    await approvePending("0.2.11");
    const { stage, wait } = await stageAndWait(workflow, "token", appToken());
    expect(stage.code, stage.stderr).toBe(0);
    expect(wait?.code, wait?.stderr).toBe(0);
    await verifyAndPromote(workflow, "token");
    const outcome = await finalize(workflow);
    expect(outcome.code, outcome.stderr).toBe(0);
    expect(outcome.stdout).toContain("Released v0.2.11");

    const [published] = await anonymousReleases();
    expect(published).toMatchObject({
      draft: false,
      immutable: true,
      prerelease: true,
      tag_name: "v0.2.11",
    });
    expect(published?.assets.map((asset) => asset.name)).toEqual(
      expect.arrayContaining([
        "ekklesia-release-manifest.json",
        EVIDENCE,
        "publication-record.json",
        "provenance-record.json",
        "ekklesia-release-authorization.sigstore.json",
      ]),
    );
    // Written after the authorization is signed, the promotion record is the run's, never the
    // release's.
    expect(published?.assets.map((asset) => asset.name)).not.toContain("promotion-record.json");
    // A pre-release never becomes GitHub's latest. On npm it moves `next`, and the deprecated
    // placeholder keeps `latest` until the first full release (ADR 0108 §7, option A).
    expect(github.repositoryState(REPOSITORY).latestReleaseId).toBeNull();
    for (const entry of manifest.packages) {
      const document = await packument(entry.name);
      expect(document?.versions["0.2.11"]?.dist.integrity).toBe(entry.integrity);
      expect(document?.["dist-tags"]).toMatchObject({ latest: "0.0.0-stage", next: "0.2.11" });
      expect(document?.versions["0.0.0-stage"]).toMatchObject({ deprecated: expect.any(String) });
    }
  });

  it("is safe to finalize again: it verifies and changes nothing", async () => {
    const before = await snapshot();
    const outcome = await finalize(workflow);
    expect(outcome.code, outcome.stderr).toBe(0);
    expect(await snapshot()).toEqual(before);
  });

  it("refuses to release 0.2.11 again", async () => {
    const again = await newRun("0.2.11");
    const outcome = await release(again, "plan", { token: jobToken() });
    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toMatch(/already released/u);
  });
});

// ---------------------------------------------------------------------------------------------
// 0.2.12: a run that dies is finished by the next one
// ---------------------------------------------------------------------------------------------

describe("release 0.2.12: a run that dies is finished by a new run, with trusted publishing", () => {
  let first: WorkflowRun;
  let second: WorkflowRun;

  it("prepares and records, then the run is lost before anything is staged", async () => {
    for (const name of NAMES) {
      shim.setTrustedPublisher(name, {
        environment: "release",
        repository: REPOSITORY,
        workflow: "release.yml",
      });
    }
    first = await newRun("0.2.12", { RELEASE_PRERELEASE: "false" });
    expect((await prepareJob(first)).code).toBe(0);
    const recorded = await release(first, "record", { token: appToken() });
    expect(recorded.code, recorded.stderr).toBe(0);
    // A maintainer refines the notes in the draft meanwhile, and a change lands on main. GitHub's
    // editor names the tag with every edit, as it must: an edit without it unbinds a draft's tag.
    const draft = (await adminApi<ReleaseObject[]>("GET", "/releases")).find(
      (entry) => entry.tag_name === "v0.2.12",
    ) as ReleaseObject;
    await adminApi("PATCH", `/releases/${draft.id}`, {
      body: "Written by a person.",
      tag_name: "v0.2.12",
    });
    await landOnMain("Later work (#5)", (directory) =>
      writeFile(path.join(directory, "later.txt"), "5\n"),
    );
  });

  it("a new run resumes from the recorded commit, not main's new tip, and is authorized", async () => {
    second = await newRun("0.2.12", { RELEASE_PRERELEASE: "false" });
    const prepared = await prepareJob(second);
    expect(prepared.code, prepared.stderr).toBe(0);
    expect(second.outputs.commit).toBe(first.outputs.commit);
    const recorded = await release(second, "record", { token: appToken() });
    expect(recorded.code, recorded.stderr).toBe(0);
    const waiting = await stageAndWait(second, "oidc", appToken());
    expect(waiting.wait?.code).toBe(EXIT_WAITING);
    await approvePending("0.2.12");
    const done = await stageAndWait(second, "oidc", appToken());
    expect(done.wait?.code, done.wait?.stderr).toBe(0);
    await verifyAndPromote(second, "oidc");
    // It is then lost before finalize published anything.
  });

  it("is finished by a third run with the release its authorization kept, not the third run's own (§20)", async () => {
    const third = await newRun("0.2.12", { RELEASE_PRERELEASE: "false" });
    const prepared = await prepareJob(third);
    expect(prepared.code, prepared.stderr).toBe(0);
    expect(third.outputs.commit).toBe(first.outputs.commit);
    const authorized = second.outputs.release_manifest_sha256 as string;
    expect(third.outputs.release_manifest_sha256).not.toBe(authorized);
    const keptRef = "refs/heads/release-authorization/v0.2.12";

    // record leaves the manifest the authorization signed on the draft, and only that one.
    const recorded = await release(third, "record", { token: appToken() });
    expect(recorded.code, recorded.stderr).toBe(0);
    const draft = (await adminApi<ReleaseObject[]>("GET", "/releases")).find(
      (entry) => entry.tag_name === "v0.2.12",
    );
    expect(
      draft?.assets
        .filter((asset) => asset.name === "ekklesia-release-manifest.json")
        .map((asset) => asset.digest),
    ).toEqual([`sha256:${authorized}`]);

    // publish restores the authorized evidence, finds every package published with the sealed
    // bytes, and keeps the evidence unchanged.
    const { stage, wait } = await stageAndWait(third, "oidc", appToken());
    expect(stage.code, stage.stderr).toBe(0);
    expect(wait?.code, wait?.stderr).toBe(0);
    expect(await readFile(summaryOf(third), "utf8")).toContain(
      `in the authorized evidence ${keptRef} keeps`,
    );

    // verify writes this run's own records. authorize hands on the kept authorization with the
    // kept files, which the verifier then checks: nothing new is signed.
    await verifyRecords(third, "oidc");
    const dir = third.publish as string;
    const found = await findAuthorization(third);
    expect(found.code, found.stderr).toBe(0);
    expect(found.outputs).toMatchObject({ found: "true", manifest_sha256: authorized });
    expect(found.stdout).toContain(
      `this run publishes the release manifest and files ${keptRef} keeps, not its own`,
    );
    expect(
      sha256(await readFile(path.join(dir, RELEASE_FILES, "ekklesia-release-manifest.json"))),
    ).toBe(authorized);

    // finalize: what authorize handed on, the kept copy found again, promotion, then publication.
    const digest = async (file: string) => sha256(await readFile(path.join(dir, file)));
    const handed = await release(third, "artifacts", {
      env: {
        AUTHORIZATION_SHA256: await digest(BUNDLE),
        AUTHORIZED_MANIFEST_SHA256: found.outputs.manifest_sha256 as string,
        PROVENANCE_RECORD_SHA256: await digest("provenance-record.json"),
        PUBLICATION_RECORD_SHA256: await digest("publication-record.json"),
        STAGING_EVIDENCE_SHA256: await digest(EVIDENCE),
      },
      flags: [...EVIDENCE_FLAGS, "--authorization", BUNDLE],
    });
    expect(handed.code, handed.stderr).toBe(0);
    const kept = await release(third, "authorization", {
      env: { RELEASE_AUTHORIZATION_RULESETS: verifiedRulesets },
      flags: ["keep", ...EVIDENCE_FLAGS, "--authorization", BUNDLE],
      token: appToken(),
    });
    expect(kept.code, kept.stderr).toBe(0);
    expect(kept.stdout).toContain(": found.");
    await promote(third, "oidc");
    const outcome = await finalize(third);
    expect(outcome.code, outcome.stderr).toBe(0);
    const published = (await anonymousReleases()).find((entry) => entry.tag_name === "v0.2.12");
    // It carries the manifest and the records the authorization covers, never the third run's.
    for (const [name, expected] of [
      ["ekklesia-release-manifest.json", authorized],
      [
        "provenance-record.json",
        sha256(await readFile(path.join(second.publish as string, "provenance-record.json"))),
      ],
    ] as const) {
      const asset = published?.assets.find((entry) => entry.name === name);
      const bytes = Buffer.from(
        await (await fetch(asset?.browser_download_url as string)).arrayBuffer(),
      );
      expect(sha256(bytes), name).toBe(expected);
    }
    expect(published).toMatchObject({
      body: "Written by a person.",
      immutable: true,
      prerelease: false,
    });
    expect(github.repositoryState(REPOSITORY).latestReleaseId).toBe(published?.id);
    // The first full release takes `latest` from the placeholder; `next` stays on the pre-release.
    for (const name of NAMES) {
      expect((await packument(name))?.["dist-tags"]).toMatchObject({
        latest: "0.2.12",
        next: "0.2.11",
      });
    }
    // Trusted publishing staged it: the stage-only token was never used for 0.2.12.
    expect(
      shim
        .stages()
        .filter((entry) => entry.version === "0.2.12")
        .every((entry) => entry.actorType === "oidc"),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// 0.2.13: abandoned while nothing is public (the attended recovery, ADR 0108 §20)
// ---------------------------------------------------------------------------------------------

describe("release 0.2.13: abandoned before the maintainer approved it", () => {
  let workflow: WorkflowRun;

  it("is staged and waiting, and while it is unresolved no other version starts", async () => {
    workflow = await newRun("0.2.13");
    expect((await prepareJob(workflow)).code).toBe(0);
    expect((await release(workflow, "record", { token: appToken() })).code).toBe(0);
    expect((await stageAndWait(workflow, "oidc", appToken())).wait?.code).toBe(EXIT_WAITING);
    const next = await newRun("0.2.14", { RELEASE_DRY_RUN: "true" });
    const plan = await release(next, "plan", { token: jobToken() });
    expect(plan.code).toBe(1);
    expect(plan.stderr).toMatch(/v0\.2\.13 is still unresolved/u);
  });

  it("deleting its draft by hand resolves nothing", async () => {
    const draft = (await adminApi<ReleaseObject[]>("GET", "/releases")).find(
      (entry) => entry.tag_name === "v0.2.13",
    ) as ReleaseObject;
    await adminApi("DELETE", `/releases/${draft.id}`);
    const next = await newRun("0.2.14", { RELEASE_DRY_RUN: "true" });
    expect((await release(next, "plan", { token: jobToken() })).stderr).toMatch(
      /v0\.2\.13 is still unresolved/u,
    );
    // Recording again makes the draft again. This job still holds its evidence and keeps it there.
    const again = await release(workflow, "record", { token: appToken() });
    expect(again.code, again.stderr).toBe(0);
    const kept = await release(workflow, "evidence", {
      flags: ["push", "--file", EVIDENCE],
      token: appToken(),
    });
    expect(kept.code, kept.stderr).toBe(0);
  });

  it("is abandoned only by a maintainer, only once main records it, and the staged submissions are named", async () => {
    const refused = await release(workflow, "abandon", {
      env: { RELEASE_TRIGGERING_ACTOR: "a-writer" },
      token: appToken(),
    });
    expect(refused.code).toBe(1);
    const unrecorded = await release(workflow, "abandon", { token: appToken() });
    expect(unrecorded.code).toBe(1);
    expect(unrecorded.stderr).toMatch(
      /0\.2\.13 is not recorded in \.github\/unfinished-releases\.txt/u,
    );
    // Step 2: the maintainer rejects what is pending. Step 4: the record lands on main.
    const pending = shim
      .stages()
      .filter((entry) => entry.version === "0.2.13" && entry.status === "pending");
    expect(pending.length).toBeGreaterThan(0);
    for (const stage of pending) await decide(stage.id, "reject");
    await recordOnMain("0.2.13 abandoned 2026-12-05 defect found during approval");
    // Step 5: the draft goes; the tag and the branch stay.
    const outcome = await release(workflow, "abandon", { token: appToken() });
    expect(outcome.code, outcome.stderr).toBe(0);
    expect(outcome.stdout).toContain("v0.2.13 is abandoned");
    for (const stage of pending) expect(outcome.stdout).toContain(stage.id);
    const refs = await serverRefs();
    expect(refs["refs/tags/v0.2.13"]).toBe(workflow.outputs.commit);
    expect(refs["refs/heads/release/v0.2.13"]).toBe(workflow.outputs.commit);
    expect(
      (await adminApi<ReleaseObject[]>("GET", "/releases")).some(
        (entry) => entry.tag_name === "v0.2.13",
      ),
    ).toBe(false);
  });

  it("spends the version: recording it again is refused, and 0.2.14 is next", async () => {
    const outcome = await release(workflow, "record", { token: appToken() });
    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toMatch(/was abandoned/u);
    const next = await newRun("0.2.14", { RELEASE_DRY_RUN: "true" });
    const plan = await release(next, "plan", { token: jobToken() });
    expect(plan.code, plan.stderr).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// A version published outside the workflow, then withdrawn (ADR 0108 §20)
// ---------------------------------------------------------------------------------------------

describe("a version someone published outside this workflow", () => {
  it("is never overwritten or tagged: the release for it is refused", async () => {
    // Someone stages a whole train of 0.2.14 by hand and the maintainer approves one package of it.
    const directory = await writeReleaseDirectory(await mkdtemp(path.join(work, "by-hand-")), {
      revision: "86ae907f59458508e3277666cdd214f5bd7c1078",
      version: "0.2.14",
    });
    const evidence = await stagePackageTrain({
      allowHttp: true,
      auth: { kind: "token", token: bootstrap },
      environment: { PATH: process.env.PATH ?? "" },
      npmCli,
      provenance: false,
      registry,
      releaseDirectory: directory,
      revision: "86ae907f59458508e3277666cdd214f5bd7c1078",
      version: "0.2.14",
    });
    const contracts = evidence.packages.find((entry) => entry.name === "@ekklesia/contracts");
    await decide(contracts?.stageId as string, "approve");
    for (const entry of evidence.packages) {
      if (entry.name !== "@ekklesia/contracts") await decide(entry.stageId as string, "reject");
    }
    const before = await snapshot();
    const workflow = await newRun("0.2.14");
    const outcome = await release(workflow, "plan", { token: jobToken() });
    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toMatch(
      /@ekklesia\/contracts already has version 0\.2\.14 on the registry/u,
    );
    expect(await snapshot()).toEqual(before);
  });

  it("stops every other version until the maintainer withdraws it, and is never recorded as abandoned", async () => {
    const next = await newRun("0.2.15", { RELEASE_DRY_RUN: "true" });
    expect((await release(next, "plan", { token: jobToken() })).stderr).toMatch(
      /v0\.2\.14 is still unresolved/u,
    );
    // A package of it is public, so "abandoned" is refused on every run.
    await recordOnMain("0.2.14 abandoned 2026-12-05 published outside the workflow");
    expect(
      (
        await release(await newRun("0.2.15", { RELEASE_DRY_RUN: "true" }), "plan", {
          token: jobToken(),
        })
      ).stderr,
    ).toMatch(/records 0\.2\.14 as abandoned, but @ekklesia\/contracts has it on npm/u);
    // Withdrawn, but not yet deprecated: still refused.
    await landOnMain("Withdraw 0.2.14 (#9)", async (directory) => {
      await writeFile(
        path.join(directory, ".github/unfinished-releases.txt"),
        "0.2.13 abandoned 2026-12-05 defect found during approval\n0.2.14 withdrawn 2026-12-05 published outside the workflow\n",
      );
    });
    expect(
      (
        await release(await newRun("0.2.15", { RELEASE_DRY_RUN: "true" }), "plan", {
          token: jobToken(),
        })
      ).stderr,
    ).toMatch(/@ekklesia\/contracts@0\.2\.14 is not deprecated/u);
    // Step 3: the maintainer deprecates it with their own login. The next version may start.
    await deprecateAsMaintainer("@ekklesia/contracts", "0.2.14");
    const plan = await release(await newRun("0.2.15", { RELEASE_DRY_RUN: "true" }), "plan", {
      token: jobToken(),
    });
    expect(plan.code, plan.stderr).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// 0.2.15: authorized, then published by a writer before finalize (ADR 0118)
// ---------------------------------------------------------------------------------------------

describe("release 0.2.15: authorized, then a writer publishes its draft before finalize (ADR 0118)", () => {
  let workflow: WorkflowRun;
  let early: ReleaseObject;
  const FIRST = NAMES[0] as string;
  /** main's record with 0.2.15's line, and any files, in place of whatever it said of 0.2.15. */
  const record0215 = (line: string, files: Record<string, Uint8Array> = {}) =>
    landOnMain("Record 0.2.15 (#9)", async (directory) => {
      const file = path.join(directory, ".github/unfinished-releases.txt");
      const kept = (await readFile(file, "utf8"))
        .split("\n")
        .filter((entry) => entry !== "" && !entry.startsWith("0.2.15 "));
      await writeFile(file, `${[...kept, line].join("\n")}\n`);
      for (const [name, bytes] of Object.entries(files)) {
        await mkdir(path.dirname(path.join(directory, name)), { recursive: true });
        await writeFile(path.join(directory, name), bytes);
      }
    });
  const planNext = async () =>
    release(await newRun("0.2.16", { RELEASE_DRY_RUN: "true" }), "plan", { token: jobToken() });

  it("is authorized, and a writer publishes its draft before finalize attaches the authorization", async () => {
    workflow = await newRun("0.2.15");
    expect((await prepareJob(workflow)).code).toBe(0);
    expect((await release(workflow, "record", { token: appToken() })).code).toBe(0);
    expect((await stageAndWait(workflow, "oidc", appToken())).wait?.code).toBe(EXIT_WAITING);
    await approvePending("0.2.15");
    expect((await stageAndWait(workflow, "oidc", appToken())).wait?.code).toBe(0);
    await verifyAndPromote(workflow, "oidc");
    const draft = (await adminApi<ReleaseObject[]>("GET", "/releases")).find(
      (entry) => entry.tag_name === "v0.2.15",
    ) as ReleaseObject;
    early = await adminApi<ReleaseObject>("PATCH", `/releases/${draft.id}`, { draft: false });
    expect(early).toMatchObject({ draft: false, immutable: true });
    expect(early.assets.map((asset) => asset.name)).not.toContain(
      "ekklesia-release-authorization.sigstore.json",
    );
    // finalize can no longer attach the authorization, and no installer accepts the release.
    const finalized = await finalize(workflow);
    expect(finalized.code).toBe(1);
    expect(finalized.stderr).toContain(
      "is missing from the published release, which can no longer change.",
    );
    const plan = await planNext();
    expect(plan.code).toBe(1);
    expect(plan.stderr).toMatch(/v0\.2\.15's published release does not finish it/u);
  });

  it("is never recorded as withdrawn: every run finds its authorization, by its packages on npm too", async () => {
    await record0215("0.2.15 withdrawn 2026-12-10 a writer published its draft");
    const plan = await planNext();
    expect(plan.code).toBe(1);
    expect(plan.stderr).toMatch(
      /records 0\.2\.15 as withdrawn, but v0\.2\.15 has a release authorization, so it is never abandoned or withdrawn\. Record it "unavailable" instead/u,
    );
    expect(plan.stderr).toContain("refs/heads/release-authorization/v0.2.15 keeps one.");
    expect(plan.stderr).toContain(
      `GitHub's attestation store holds one for ${FIRST}@0.2.15 as npm serves it.`,
    );
  });

  it("is recorded unavailable, naming the release the maintainer looked at, and the next version starts", async () => {
    const dir = workflow.publish as string;
    const digest = workflow.outputs.release_manifest_sha256 as string;
    const files = {
      ".github/release-authorizations/v0.2.15.manifest.json": await readFile(
        path.join(dir, OUTPUT, "ekklesia-release-manifest.json"),
      ),
      ".github/release-authorizations/v0.2.15.sigstore.json": await readFile(
        path.join(dir, BUNDLE),
      ),
    };
    const line = `0.2.15 unavailable 2026-12-10 sha256:${digest}`;
    // Without the release's ID, the record says nobody looked at it.
    await record0215(`${line} a writer published its draft`, files);
    const unnamed = await planNext();
    expect(unnamed.code).toBe(1);
    expect(unnamed.stderr).toContain(
      `a published release names v0.2.15 (release ${early.id}), and the record does not name it.`,
    );
    await record0215(`${line} release:${early.id} a writer published its draft`);
    const plan = await planNext();
    expect(plan.code, plan.stderr).toBe(0);
    // The early release is as the writer left it.
    const after = (await anonymousReleases()).find((entry) => entry.tag_name === "v0.2.15");
    expect(after?.assets.map((asset) => asset.digest).sort()).toEqual(
      early.assets.map((asset) => asset.digest).sort(),
    );
  });
});

// ---------------------------------------------------------------------------------------------
// 0.3.0: a new minor line
// ---------------------------------------------------------------------------------------------

describe("release 0.3.0: a minor line a reviewed pull request started on main (ADR 0082)", () => {
  it("is refused while main still develops the 0.2 line", async () => {
    const workflow = await newRun("0.3.0");
    const outcome = await release(workflow, "plan", { token: jobToken() });
    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toMatch(/not in the 0\.2 line/u);
  });

  it("is released by the version edit once main develops 0.3, and main keeps stating 0.3.0-development", async () => {
    await landOnMain("Start the 0.3 line (#6)", async (directory) => {
      const moved = await run("node", ["scripts/release-version.ts", "0.3"], { cwd: directory });
      expect(moved.code, moved.stderr).toBe(0);
    });
    const workflow = await newRun("0.3.0", { RELEASE_PRERELEASE: "false" });
    expect((await prepareJob(workflow)).code).toBe(0);
    expect((await release(workflow, "record", { token: appToken() })).code).toBe(0);
    expect((await stageAndWait(workflow, "oidc", appToken())).wait?.code).toBe(EXIT_WAITING);
    await approvePending("0.3.0");
    expect((await stageAndWait(workflow, "oidc", appToken())).wait?.code).toBe(0);
    await verifyAndPromote(workflow, "oidc");
    const outcome = await finalize(workflow);
    expect(outcome.code, outcome.stderr).toBe(0);
    const main = JSON.parse(
      await git(work, [
        "--git-dir",
        github.repositoryState(REPOSITORY).gitDir,
        "show",
        "main:package.json",
      ]),
    );
    expect(main.version).toBe("0.3.0-development");
    for (const name of NAMES) expect((await packument(name))?.["dist-tags"].latest).toBe("0.3.0");
  });
});

// ---------------------------------------------------------------------------------------------
// Afterwards
// ---------------------------------------------------------------------------------------------

describe("after every release above", () => {
  it("no release moved main, every tag was made once by the release App, and every release is immutable", async () => {
    const pushes = github.events().filter((event) => event.kind === "push");
    for (const push of pushes) {
      if (push.kind !== "push" || push.refused.length > 0) continue;
      if (push.ref === "refs/heads/main") expect(push.actor).toBe("org-owner");
      if (
        push.ref.startsWith("refs/tags/") ||
        push.ref.startsWith("refs/heads/release/") ||
        push.ref.startsWith("refs/heads/release-authorization/")
      ) {
        expect(push.actor).toBe(`${app.slug}[bot]`);
        expect(push.oldSha).toMatch(/^0+$/u);
      }
    }
    const releases = await anonymousReleases();
    expect(releases.map((entry) => entry.tag_name).sort()).toEqual([
      "v0.2.11",
      "v0.2.12",
      "v0.2.15",
      "v0.3.0",
    ]);
    for (const entry of releases) {
      expect(entry.immutable).toBe(true);
      // A writer published v0.2.15 before finalize: it carries no authorization, and main records
      // the version unavailable (ADR 0118).
      if (entry.tag_name === "v0.2.15") continue;
      const asset = entry.assets.find(
        (candidate) => candidate.name === "ekklesia-release-manifest.json",
      );
      const response = await fetch(asset?.browser_download_url as string);
      const sealed = JSON.parse(
        Buffer.from(await response.arrayBuffer()).toString("utf8"),
      ) as ReleaseManifest;
      expect(sealed.tag).toBe(entry.tag_name);
      expect(sealed.commit).toBe((await serverRefs())[`refs/tags/${entry.tag_name}`]);
      // Its authorization is the one kept beyond Write's reach (ADR 0108 §20).
      const bundle = entry.assets.find(
        (candidate) => candidate.name === "ekklesia-release-authorization.sigstore.json",
      );
      const signed = Buffer.from(
        await (await fetch(bundle?.browser_download_url as string)).arrayBuffer(),
      );
      const kept = await git(work, [
        "--git-dir",
        github.repositoryState(REPOSITORY).gitDir,
        "show",
        `refs/heads/release-authorization/${entry.tag_name}:ekklesia-release-authorization.sigstore.json`,
      ]);
      expect(sha256(`${kept}\n`)).toBe(sha256(signed));
    }
  });
});
