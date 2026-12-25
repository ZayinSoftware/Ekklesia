import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  AUTHORIZATION_PREDICATE_TYPE,
  parseCommandLine,
} from "../deploy/scripts/release-authorization.mjs";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * What the privileged Release Ekklesia workflow (ADR 0070, ADR 0108) may and may not do, read from
 * the file itself: these are the properties that keep a release safe, so they are tested, not just
 * written.
 */

interface Step {
  name?: string;
  id?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  "continue-on-error"?: boolean;
}
interface Job {
  needs?: string | string[];
  "runs-on"?: string;
  environment?: string;
  env?: Record<string, string>;
  if?: string;
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  steps: Step[];
}
interface Workflow {
  name: string;
  on: Record<
    string,
    { inputs?: Record<string, { required?: boolean; default?: unknown; type?: string }> }
  >;
  permissions?: Record<string, string>;
  concurrency?: { group: string; "cancel-in-progress": boolean };
  env?: Record<string, string>;
  jobs: Record<string, Job>;
}

const read = (file: string) => readFile(path.join(repositoryRoot, file), "utf8");
const workflowText = () => read(".github/workflows/release.yml");
const workflow = async () => parse(await workflowText()) as Workflow;
const stepsOf = (job: Job) => job.steps.map((step) => JSON.stringify(step));
/** The jobs that hold a credential, and so run only verified code (ADR 0108 §8). */
const PRIVILEGED = ["publish", "approval", "finalize", "abandon"] as const;
const APP_TOKEN = "${{ steps.app.outputs.token }}";
const CREATE_APP_TOKEN = "actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc";
const ATTEST = "actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6";
const BUNDLE = "release-authorized/ekklesia-release-authorization.sigstore.json";
const AUTHORIZATION_CLI = "deploy/scripts/release-authorization.mjs";

/**
 * The arguments a step's script gives `node`, each call's in order: the script runs in bash as a job
 * runs it, in `cwd`, with a stand-in `node` that only records them.
 */
async function nodeCalls(script: string, cwd: string, env: Record<string, string>) {
  const capture = await mkdtemp(path.join(tmpdir(), "release-node-calls-"));
  try {
    const shim = `calls=0\nnode() { calls=$((calls + 1)); printf '%s\\0' "$@" >"$CAPTURE/$calls"; }\n`;
    execFileSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", shim + script], {
      cwd,
      env: { PATH: process.env.PATH ?? "", CAPTURE: capture, ...env },
      stdio: "pipe",
    });
    const calls = (await readdir(capture)).sort((a, b) => Number(a) - Number(b));
    return await Promise.all(
      calls.map(async (call) =>
        (await readFile(path.join(capture, call), "utf8")).split("\0").slice(0, -1),
      ),
    );
  } finally {
    await rm(capture, { force: true, recursive: true });
  }
}

describe("who can start a release, and from where", () => {
  it("is started only by hand: no pull request, push, schedule, or other workflow", async () => {
    const release = await workflow();
    expect(release.name).toBe("Release Ekklesia");
    expect(Object.keys(release.on)).toEqual(["workflow_dispatch"]);
  });

  it("takes the version (required) and optional title, notes, pre-release, dry-run, source commit, abandon, staging evidence and restage inputs", async () => {
    const inputs = (await workflow()).on.workflow_dispatch?.inputs ?? {};
    expect(Object.keys(inputs)).toEqual([
      "version",
      "title",
      "notes",
      "prerelease",
      "dry_run",
      "source_commit",
      "abandon",
      "evidence_sha256",
      "restage",
    ]);
    // A first run gives none: the draft's evidence is used only at a SHA-256 the maintainer gives.
    expect(inputs.evidence_sha256?.default).toBe("");
    // Nothing is staged again unless the maintainer names it (#139).
    expect(inputs.restage?.default).toBe("");
    expect(inputs.restage?.type).toBe("string");
    // Abandoning is never the default: a version is given up only when someone ticks it.
    expect(inputs.abandon?.default).toBe(false);
    expect(inputs.version?.required).toBe(true);
    expect(inputs.prerelease?.default).toBe(true);
    // A release is a release unless someone ticks Dry run.
    expect(inputs.dry_run?.default).toBe(false);
    // Optional on the form, so a dry run can be started first; the release tool refuses a release
    // without it (sourceCommitProblems).
    expect(inputs.source_commit).toMatchObject({ default: "", required: false, type: "string" });
  });

  it("publishes only from main, and only when the plan says this is a real release", async () => {
    const { jobs } = await workflow();
    expect(jobs.publish?.if).toContain("github.ref == 'refs/heads/main'");
    expect(jobs.publish?.if).toContain("needs.prepare.outputs.mode == 'release'");
    expect(jobs.publish?.needs).toBe("prepare");
  });

  it("abandons only from main, and then runs nothing else", async () => {
    const { jobs } = await workflow();
    expect(jobs.abandon?.if).toContain("inputs.abandon");
    expect(jobs.abandon?.if).toContain("github.ref == 'refs/heads/main'");
    expect(jobs.abandon?.needs).toBeUndefined();
    expect(jobs.prepare?.if).toBe("${{ !inputs.abandon }}");
  });

  it("never abandons in a dry run: it refuses before anything is checked out or any token minted (#183)", async () => {
    const abandon = (await workflow()).jobs.abandon as Job;
    const at = abandon.steps.findIndex((step) => step.name === "Refuse a dry run");
    // Right after the step that refuses while publishing is not enabled.
    expect(at).toBe(1);
    const refuse = abandon.steps[at] as Step;
    expect(refuse.if).toBe("${{ inputs.dry_run }}");
    const checkout = abandon.steps.findIndex((step) => step.uses?.startsWith("actions/checkout"));
    const credential = abandon.steps.findIndex((step) =>
      /secrets\.|github\.token|steps\.app\./u.test(JSON.stringify(step)),
    );
    expect(at).toBeLessThan(checkout);
    expect(at).toBeLessThan(credential);
    // Run as a job runs it, the step fails, and says why.
    const ran = spawnSync(
      "bash",
      ["--noprofile", "--norc", "-eo", "pipefail", "-c", refuse.run ?? ""],
      {
        encoding: "utf8",
      },
    );
    expect(ran.status).not.toBe(0);
    expect(ran.stdout).toContain(
      "::error::Abandon deletes the version's draft release, and a dry run changes nothing",
    );
    // The tool is told, and refuses it too, before it reads anything or needs a credential:
    // anything but a plain "no" is a dry run, since abandoning deletes.
    const step = abandon.steps.find((entry) => entry.name === "Abandon the version") as Step;
    expect(step.env?.RELEASE_DRY_RUN).toBe("${{ inputs.dry_run }}");
    const abandonWith = (dryRun: string) =>
      spawnSync(process.execPath, [path.join(repositoryRoot, "scripts/release.ts"), "abandon"], {
        cwd: repositoryRoot,
        encoding: "utf8",
        env: {
          // Nothing is reached: the addresses are unroutable and there is no credential.
          EKKLESIA_PACKAGES_REGISTRY: "http://127.0.0.1:9/",
          GITHUB_API_URL: "http://127.0.0.1:9",
          GITHUB_REPOSITORY: "ZayinSoftware/Ekklesia",
          GITHUB_SERVER_URL: "http://127.0.0.1:9",
          PATH: process.env.PATH ?? "",
          RELEASE_DRY_RUN: dryRun,
          RELEASE_UPLOADS_URL: "http://127.0.0.1:9",
          RELEASE_VERSION: "0.2.11",
        },
      });
    for (const value of ["true", "TRUE", " yes ", "1", "on", "maybe"]) {
      const ran = abandonWith(value);
      expect(ran.status, value).toBe(1);
      expect(ran.stderr, value).toContain(
        "Abandon deletes the version's draft release, and a dry run changes nothing: run Abandon without Dry run.",
      );
    }
    // Only a plain "no" gets past it, to the next refusal: here, that there is no credential.
    for (const value of ["", "false", "False", "0", "no"]) {
      const ran = abandonWith(value);
      expect(ran.status, value).toBe(1);
      expect(ran.stderr, value).not.toContain("a dry run changes nothing");
      expect(ran.stderr, value).toContain("Abandoning a release needs a credential.");
    }
  });

  it("checks both the actor and the user who triggered the attempt, before any credential is used", async () => {
    const { jobs } = await workflow();
    const plan = jobs.prepare?.steps.find((step) => step.id === "plan") as Step;
    expect(plan.env?.RELEASE_ACTOR).toBe("${{ github.actor }}");
    expect(plan.env?.RELEASE_TRIGGERING_ACTOR).toBe("${{ github.triggering_actor }}");
    const publish = jobs.publish as Job;
    const check = publish.steps.findIndex((step) => step.name === "Check who started this attempt");
    expect(publish.steps[check]?.run).toBe("node scripts/release.ts actors");
    for (const name of ["publish", "approval", "verify", "authorize", "finalize"]) {
      const job = jobs[name] as Job;
      const at = job.steps.findIndex((step) => step.name === "Check who started this attempt");
      const firstCredential = job.steps.findIndex((step) =>
        /secrets\.|github\.token|steps\.app\./u.test(JSON.stringify(step)),
      );
      expect(at, name).toBeGreaterThan(-1);
      expect(job.steps[at]?.run, name).toBe("node scripts/release.ts actors");
      if (firstCredential !== -1) expect(at, name).toBeLessThan(firstCredential);
    }
    expect(check).toBeGreaterThan(-1);
    // Every step that writes to the repository checks them again itself.
    for (const job of [jobs.publish, jobs.finalize, jobs.abandon] as Job[]) {
      for (const step of job.steps.filter((entry) =>
        /release\.ts (?:record|authorization keep|finalize|abandon)/u.test(entry.run ?? ""),
      )) {
        expect(step.env?.RELEASE_ACTOR, step.name).toBe("${{ github.actor }}");
        expect(step.env?.RELEASE_TRIGGERING_ACTOR, step.name).toBe(
          "${{ github.triggering_actor }}",
        );
      }
    }
  });

  it("never runs two releases at once, and never cancels one part way", async () => {
    const release = await workflow();
    expect(release.concurrency).toEqual({ "cancel-in-progress": false, group: "release-ekklesia" });
  });

  it("is the only workflow holding the publish secret, and CI holds none", async () => {
    // Comments may name the tools; no step may run them or hold a secret.
    const ci = (await read(".github/workflows/ci.yml")).replace(/^\s*#.*$/gmu, "");
    expect(ci).not.toContain("secrets.");
    expect(ci).not.toMatch(/node scripts\/release\.ts/u);
    expect(ci).not.toContain("publish-package-train.ts");
    // CI proves the release automation only against the disposable server its own job starts.
    expect(ci).toContain("bash scripts/test-release-automation.sh");
  });

  it("keeps CI off the release credentials: pull requests, the queue and pushes to main only, read-only, with no environment, secret or ID token", async () => {
    const ci = parse(await read(".github/workflows/ci.yml")) as Workflow;
    // Neither pull_request_target nor workflow_run: no CI run ever acts with this repository's own
    // permissions on code a pull request brought.
    expect(Object.keys(ci.on).sort()).toEqual(["merge_group", "pull_request", "push"]);
    expect(ci.on.push).toEqual({ branches: ["main"] });
    expect(ci.permissions).toEqual({ contents: "read" });
    for (const [name, job] of Object.entries(ci.jobs)) {
      expect(job.environment, name).toBeUndefined();
      for (const [scope, access] of Object.entries(job.permissions ?? {})) {
        expect(access, `${name}: ${scope}`).toBe("read");
      }
    }
    // The release environment admits main only; a workflow is a release path once it is on main,
    // so every workflow is the maintainer's to review (.github/CODEOWNERS).
    const owners = (await read(".github/CODEOWNERS"))
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    const all = owners.indexOf("* @jpeet1218");
    expect(all).toBeGreaterThanOrEqual(0);
    expect(owners.indexOf("/.github/workflows/ @jpeet1218")).toBeGreaterThan(all);
    expect(owners.indexOf("/.github/workflows/release.yml @jpeet1218")).toBeGreaterThan(all);
  });

  it("replaces the old Publish packages workflow: there is one privileged path to the registry", async () => {
    const files = await import("node:fs/promises").then((fs) =>
      fs.readdir(path.join(repositoryRoot, ".github/workflows")),
    );
    expect(files.sort()).toEqual(["ci.yml", "release.yml", "setup-page.yml"]);
    // The setup page's workflow can identify itself to GitHub Pages, and must stay unable to release:
    // no environment but Pages' own, no secret, no attestation and no registry (ADR 0135 §4).
    const page = await read(".github/workflows/setup-page.yml");
    const { jobs } = parse(page) as { jobs: Record<string, { environment?: { name: string } }> };
    const environments = Object.values(jobs).flatMap((job) => job.environment?.name ?? []);
    expect(environments).toEqual(["github-pages"]);
    expect(page.replace(/^\s*#.*$/gmu, "")).not.toMatch(/secrets\.|attest|npm publish|npmjs/u);
  });
});

describe("credentials", () => {
  it("grants nothing by default, and the prepare job only read access and no secret at all", async () => {
    const release = await workflow();
    expect(release.permissions).toEqual({});
    const prepare = release.jobs.prepare as Job;
    // checks, actions and pull-requests: CI evidence is checked by identity (ADR 0108 §3).
    expect(prepare.permissions).toEqual({
      actions: "read",
      checks: "read",
      contents: "read",
      "pull-requests": "read",
    });
    expect(JSON.stringify(prepare)).not.toContain("secrets.");
    expect(prepare.permissions).not.toHaveProperty("id-token");
  });

  it("gives no job write access to contents, an ID token only where npm or Sigstore needs one, and attestations only to authorize (ADR 0108 §1, §8)", async () => {
    const { jobs } = await workflow();
    expect(Object.keys(jobs)).toEqual([
      "prepare",
      "publish",
      "approval",
      "verify",
      "authorize",
      "finalize",
      "abandon",
    ]);
    // id-token: npm signs each package's provenance, and trusted publishing signs in and moves
    // dist-tags, with the job's own ID token; authorize signs the release authorization with it.
    expect(jobs.publish?.permissions).toEqual({ contents: "read", "id-token": "write" });
    // approval reads npm anonymously: no ID token.
    expect(jobs.approval?.permissions).toEqual({ contents: "read" });
    expect(jobs.verify?.permissions).toEqual({ contents: "read" });
    expect(jobs.authorize?.permissions).toEqual({
      attestations: "write",
      contents: "read",
      "id-token": "write",
    });
    expect(jobs.finalize?.permissions).toEqual({ contents: "read", "id-token": "write" });
    expect(jobs.abandon?.permissions).toEqual({ contents: "read" });
    for (const [name, job] of Object.entries(jobs)) {
      expect(job.permissions?.contents, name).toBe("read");
      if (name !== "authorize") expect(job.permissions, name).not.toHaveProperty("attestations");
    }
    const uncommented = (await workflowText()).replace(/^\s*#.*$/gmu, "");
    expect(uncommented.match(/attestations:/gu)).toHaveLength(1);
  });

  it("holds the release environment only in the jobs that need its secrets, and verify holds none", async () => {
    const { jobs } = await workflow();
    const holders = Object.entries(jobs)
      .filter(([, job]) => job.environment !== undefined)
      .map(([name, job]) => [name, job.environment]);
    expect(holders).toEqual([
      ["publish", "release"],
      ["approval", "release"],
      ["authorize", "release"],
      ["finalize", "release"],
      ["abandon", "release"],
    ]);
    // verify reads the registry anonymously: no secret, no ID token, no App token.
    const verify = JSON.stringify(jobs.verify);
    expect(verify).not.toMatch(/secrets\.|github\.token|steps\.app|id-token/u);
  });

  it("mints the release App's token only in publish, approval, finalize and abandon, for contents only", async () => {
    const { jobs } = await workflow();
    for (const [name, job] of Object.entries(jobs)) {
      const minting = job.steps.filter((step) =>
        step.uses?.startsWith("actions/create-github-app-token"),
      );
      if (!(PRIVILEGED as readonly string[]).includes(name)) {
        expect(minting, name).toEqual([]);
        expect(JSON.stringify(job), name).not.toContain("steps.app.");
        continue;
      }
      expect(minting, name).toHaveLength(1);
      const step = minting[0] as Step;
      expect(step.id, name).toBe("app");
      expect(step.uses?.split(" ")[0], name).toBe(CREATE_APP_TOKEN);
      expect(step.with, name).toEqual({
        "client-id": "${{ vars.EKKLESIA_RELEASE_APP_CLIENT_ID }}",
        "permission-contents": "write",
        "private-key": "${{ secrets.EKKLESIA_RELEASE_APP_PRIVATE_KEY }}",
      });
    }
    // The key never leaves the minting step.
    const holders = Object.values(jobs)
      .flatMap((job) => job.steps)
      .filter((step) => JSON.stringify(step).includes("EKKLESIA_RELEASE_APP_PRIVATE_KEY"));
    expect(holders.map((step) => step.name)).toEqual([
      "Mint the release App's token",
      "Mint the release App's token",
      "Mint the release App's token",
      "Mint the release App's token",
    ]);
  });

  it("gives the stage-only npm token to the staging and promoting steps and nothing else", async () => {
    const { jobs } = await workflow();
    const holders = Object.values(jobs)
      .flatMap((job) => job.steps)
      .filter((step) => JSON.stringify(step).includes("NPM_STAGE_TOKEN"));
    expect(holders.map((step) => step.name)).toEqual([
      "Stage the packages",
      "Promote the packages",
    ]);
    for (const step of holders) {
      expect(step.env?.NPM_STAGE_TOKEN).toBe("${{ secrets.NPM_STAGE_TOKEN }}");
      expect(step.env?.RELEASE_TOKEN).toBeUndefined();
      expect(step.run).not.toMatch(/release\.ts/u);
    }
  });

  it("gives the App's token only to the steps of the release tool that write to the repository", async () => {
    const { jobs } = await workflow();
    const holders = Object.values(jobs)
      .flatMap((job) => job.steps)
      .filter((step) => JSON.stringify(step).includes("steps.app.outputs.token"));
    expect(holders.map((step) => step.name)).toEqual([
      "Record the release on GitHub",
      "Restore the staging evidence",
      "Keep the staging evidence",
      "Restore the staging evidence",
      "Keep the staging evidence after approval",
      "Keep the authorization beyond Write's reach",
      "Publish the release and verify it",
      "Abandon the version",
    ]);
    for (const step of holders) {
      // The App's token alone: never the job's own token, never another secret.
      expect(step.env?.RELEASE_TOKEN).toBe(APP_TOKEN);
      expect(step.run).toMatch(
        /^node scripts\/release\.ts (?:record|evidence|authorization keep|finalize|abandon)/u,
      );
      expect(step.env?.NPM_STAGE_TOKEN).toBeUndefined();
    }
    // prepare reads with its own read-only token; no job with the App's token uses its own.
    for (const name of PRIVILEGED) {
      expect(JSON.stringify(jobs[name]), name).not.toMatch(/github\.token|EKKLESIA_RELEASE_TOKEN/u);
    }
    expect(await workflowText()).not.toContain("EKKLESIA_RELEASE_TOKEN");
  });

  it("lets authorize use its own token only to look for an earlier authorization, and to sign (ADR 0108 §1)", async () => {
    const authorize = (await workflow()).jobs.authorize as Job;
    const own = authorize.steps.filter((step) => JSON.stringify(step).includes("github.token"));
    expect(own.map((step) => step.name)).toEqual([
      "Look for an earlier authorization of this version",
    ]);
    expect(own[0]?.env?.RELEASE_TOKEN).toBe("${{ github.token }}");
    expect(own[0]?.run).toMatch(/^node scripts\/release\.ts authorization find /u);
    // actions/attest takes the job's token by default; it is given nothing else.
    const attest = authorize.steps.find((step) => step.uses?.startsWith("actions/attest")) as Step;
    expect(Object.keys(attest.with ?? {}).sort()).toEqual([
      "predicate-path",
      "predicate-type",
      "subject-checksums",
    ]);
    expect(JSON.stringify(authorize)).not.toMatch(/secrets\.|steps\.app\.|NPM_|npm-cli/u);
  });

  it("never lets a step checkout leave a credential in the repository", async () => {
    const { jobs } = await workflow();
    for (const [name, job] of Object.entries(jobs)) {
      for (const step of job.steps.filter((entry) => entry.uses?.startsWith("actions/checkout"))) {
        expect(step.with?.["persist-credentials"], name).toBe(false);
        expect(step.with?.["fetch-depth"], name).toBe(0);
      }
    }
  });

  it("runs every job on its own new GitHub-hosted machine, so nothing prepare's build ran is on a machine that holds a credential", async () => {
    for (const [name, job] of Object.entries((await workflow()).jobs)) {
      // A GitHub-hosted image gives each job a new virtual machine; a self-hosted runner would not.
      expect(job["runs-on"], name).toBe("ubuntu-24.04");
      expect(job, name).not.toHaveProperty("container");
      expect(job, name).not.toHaveProperty("services");
    }
  });

  it("gives prepare's token to no step that runs the build's code: only to the two steps before anything is installed", async () => {
    const prepare = (await workflow()).jobs.prepare as Job;
    expect(prepare.env).toBeUndefined();
    const holding = prepare.steps.filter((step) =>
      /github\.token|secrets\.|RELEASE_TOKEN|ACTIONS_/u.test(JSON.stringify(step)),
    );
    expect(holding.map((step) => step.name)).toEqual([
      "Check the release is allowed",
      "Make the release commit",
    ]);
    const names = prepare.steps.map((step) => step.name);
    for (const step of holding) {
      expect(names.indexOf(step.name)).toBeLessThan(names.indexOf("Install dependencies"));
    }
  });

  it("restores no cache when it sets up Node, whatever package.json names as its package manager", async () => {
    for (const [name, job] of Object.entries((await workflow()).jobs)) {
      for (const step of job.steps.filter((entry) =>
        entry.uses?.startsWith("actions/setup-node"),
      )) {
        expect(step.with, name).toEqual({
          "node-version-file": ".node-version",
          "package-manager-cache": false,
        });
      }
    }
  });

  it("runs, where a credential is, only this repository's scripts, which load Node's own modules and each other: no dependency's code (ADR 0108 §8)", async () => {
    const { jobs } = await workflow();
    const holders = Object.entries(jobs).filter(([, job]) => job.environment === "release");
    expect(holders.map(([name]) => name)).toEqual([
      "publish",
      "approval",
      "authorize",
      "finalize",
      "abandon",
    ]);
    // This repository's own files: tracked, or new and not ignored, so never a build output or a
    // dependency. (The release-shaped copy that tests/release-commit-independence.test.ts runs this
    // suite in has a fresh repository that tracks nothing yet.)
    const source = new Set(
      execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
        cwd: repositoryRoot,
        encoding: "utf8",
      })
        .split("\0")
        .filter(Boolean),
    );
    // What each step's script starts, in a job that holds a credential.
    const started = new Set<string>();
    const commands = new Set<string>();
    for (const [name, job] of holders) {
      for (const step of job.steps.filter((entry) => entry.run !== undefined)) {
        for (const match of (step.run as string).matchAll(
          /\b(node|bash)\s+(?!-)("?)([^\s"]+)\2(?:\s+([a-z-]+))?/gu,
        )) {
          const [, runner, , file, command] = match;
          expect(source.has(file as string), `${name}: ${step.name} runs ${file}`).toBe(true);
          started.add(`${runner} ${file}`);
          if (file === "scripts/release.ts") commands.add(command as string);
        }
      }
    }
    expect([...started].sort()).toEqual([
      "bash scripts/fetch-pinned-npm.sh",
      "node deploy/scripts/release-authorization.mjs",
      "node scripts/publish-package-train.ts",
      "node scripts/release.ts",
    ]);
    // The one release.ts command that loads built code, module-ranges, runs only in prepare.
    expect(commands.has("module-ranges")).toBe(false);

    // Every module those scripts load, followed through every import: Node's own, or one of this
    // repository's own files. A package from node_modules would fail here, and none is installed.
    const loadsAtRuntime = /^(?:import|export)\s*(?:\{|\*|"|[\w$]+\s*(?:,|from))/u;
    const seen = new Set<string>();
    const dynamic: string[] = [];
    const queue = [...started].filter((entry) => entry.startsWith("node ")).map((e) => e.slice(5));
    while (queue.length > 0) {
      const file = queue.shift() as string;
      if (seen.has(file)) continue;
      seen.add(file);
      const text = await read(file);
      const specifiers: string[] = [];
      // Static imports and re-exports: each starts a line and ends at its semicolon. `import type`
      // and `export type` are erased before the script runs.
      for (const start of text.matchAll(/^(?:import|export)\b[^;]*;/gmu)) {
        const statement = start[0];
        if (!loadsAtRuntime.test(statement)) continue;
        const from = /(?:\bfrom\s*|^import\s*)"([^"]+)"/u.exec(statement);
        // `export { name };` names this module's own; every import names where it loads from.
        if (from === null && statement.startsWith("export")) continue;
        expect(from, `${file}: ${statement}`).not.toBeNull();
        specifiers.push((from as RegExpExecArray)[1] as string);
      }
      // Dynamic loads: a literal one is followed like any import; any other is listed below.
      for (const call of text.matchAll(/\b(?:import|require)\s*\(\s*("[^"]*")?/gu)) {
        if (call[1] !== undefined) specifiers.push(JSON.parse(call[1]) as string);
        else {
          const line = text.slice(text.lastIndexOf("\n", call.index) + 1).split("\n")[0];
          dynamic.push(`${file}: ${line?.trim()}`);
        }
      }
      for (const specifier of specifiers) {
        if (specifier.startsWith("node:")) continue;
        expect(specifier, `${file} loads ${specifier}`).toMatch(/^\.\.?\//u);
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
        expect(source.has(target), `${file} loads ${target}`).toBe(true);
        queue.push(target);
      }
    }
    expect(seen.size).toBeGreaterThan(4);
    // The only load whose target is not written in the code: module-ranges' contracts package,
    // which only prepare builds and runs, and which no job that holds a credential has.
    expect(dynamic).toEqual(["scripts/release.ts: const contracts = (await import("]);
  });

  it("never prints a secret, or puts one in a command line", async () => {
    const text = await workflowText();
    expect(text).not.toMatch(/echo[^\n]*(?:secrets\.|TOKEN)/u);
    for (const step of Object.values((await workflow()).jobs).flatMap((job) => job.steps)) {
      expect(step.run ?? "", step.name).not.toMatch(/secrets\./u);
    }
  });
});

describe("inputs are data, never shell text", () => {
  it("interpolates no expression into any run script: what an earlier job hands on reaches a step only as an environment variable", async () => {
    // prepare runs the build's dependencies; were its outputs written into a later job's script,
    // they could become shell text in a job that holds a credential.
    for (const [name, job] of Object.entries((await workflow()).jobs)) {
      for (const step of job.steps) {
        expect(step.run ?? "", `${name}: ${step.name}`).not.toContain("${{");
      }
    }
  });

  it("passes every input through an environment variable, never into a run script", async () => {
    for (const [name, job] of Object.entries((await workflow()).jobs)) {
      for (const step of job.steps) {
        expect(step.run ?? "", `${name}: ${step.name}`).not.toMatch(
          /\$\{\{\s*(?:inputs|github\.event)\./u,
        );
      }
    }
    const text = await workflowText();
    for (const input of [
      "version",
      "title",
      "notes",
      "prerelease",
      "dry_run",
      "source_commit",
      "evidence_sha256",
      "restage",
    ]) {
      expect(text).toContain(`\${{ inputs.${input} }}`);
    }
  });

  it("checks the Source commit in prepare's plan, and again from the run's own inputs where publish records the release (ADR 0108 §3)", async () => {
    const { jobs } = await workflow();
    const readers = Object.entries(jobs).flatMap(([job, entry]) =>
      entry.steps
        .filter((step) => JSON.stringify(step).includes("inputs.source_commit"))
        .map((step) => [job, step.name, step.env?.RELEASE_SOURCE_COMMIT, step.run]),
    );
    expect(readers).toEqual([
      [
        "prepare",
        "Check the release is allowed",
        "${{ inputs.source_commit }}",
        "node scripts/release.ts plan",
      ],
      [
        "publish",
        "Record the release on GitHub",
        "${{ inputs.source_commit }}",
        "node scripts/release.ts record",
      ],
    ]);
    // Recording reads the input itself: never a value prepare handed on, which its build could set.
    const record = jobs.publish?.steps.find((step) => step.name === "Record the release on GitHub");
    expect(JSON.stringify(record?.env)).not.toMatch(/needs\.prepare\.outputs\.(?:base|commit)/u);
  });
});

describe("the order that keeps a release consistent", () => {
  const names = async (
    job: "prepare" | "publish" | "approval" | "verify" | "authorize" | "finalize" | "abandon",
  ) => ((await workflow()).jobs[job] as Job).steps.map((step) => step.name);

  it("plans, makes the commit, then checks it out and proves it before sealing anything", async () => {
    const order = await names("prepare");
    const at = (name: string) => order.indexOf(name);
    expect(at("Check the release is allowed")).toBeLessThan(at("Make the release commit"));
    expect(at("Make the release commit")).toBeLessThan(at("Check out the release commit"));
    expect(at("Check out the release commit")).toBeLessThan(at("Install dependencies"));
    expect(at("Install dependencies")).toBeLessThan(
      at("Check every first-party module admits the version"),
    );
    expect(at("Check every first-party module admits the version")).toBeLessThan(
      at("Verify the release tree"),
    );
    expect(at("Verify the release tree")).toBeLessThan(
      at("Build, reproduce, and consume the public package train"),
    );
    expect(at("Build, reproduce, and consume the public package train")).toBeLessThan(
      at("Seal what was proven"),
    );
    expect(at("Seal what was proven")).toBeLessThan(at("Hand the proven release on"));
  });

  it("checks first-party module ranges in prepare, before anything is recorded, with no secret", async () => {
    const prepare = (await workflow()).jobs.prepare as Job;
    const step = prepare.steps.find(
      (entry) => entry.name === "Check every first-party module admits the version",
    ) as Step;
    expect(step.run).toContain("node scripts/release.ts module-ranges");
    expect(step.env).toEqual({ RELEASE_VERSION: "${{ inputs.version }}" });
  });

  it("offers no way to override the module-ranges gate (ADR 0108 §12)", async () => {
    const text = await readFile(path.join(repositoryRoot, ".github/workflows/release.yml"), "utf8");
    // Every line that is not a comment: no input, variable or argument names an override.
    const code = text
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .join("\n");
    expect(code).not.toMatch(/incompatible|override|allow_/iu);
    const release = await workflow();
    for (const job of Object.values(release.jobs) as Job[]) {
      expect(JSON.stringify(job.env ?? {})).not.toMatch(/INCOMPATIBLE/u);
      for (const step of job.steps) {
        expect(JSON.stringify(step.env ?? {})).not.toMatch(/INCOMPATIBLE/u);
      }
    }
    const tool = await readFile(path.join(repositoryRoot, "scripts/release.ts"), "utf8");
    expect(tool).not.toMatch(/INCOMPATIBLE/u);
  });

  it("installs with a frozen lockfile and runs the same gate CI runs, from the release commit", async () => {
    const prepare = (await workflow()).jobs.prepare as Job;
    const runs = prepare.steps.map((step) => step.run ?? "").join("\n");
    expect(runs).toContain("pnpm install --frozen-lockfile");
    expect(runs).toContain("pnpm verify");
    expect(runs).toMatch(/pnpm test:package-release --keep release-prepared\/package-train/u);
    expect(runs).toContain('git checkout --quiet --detach "$RELEASE_COMMIT"');
  });

  it("shows the table of packages to approve on the run's page before the run waits for any approval: publish finishes first", async () => {
    // GitHub shows a job's summary on the run's page once the job has finished, not while it runs.
    // The table the maintainer approves against is written to publish's summary when the staged
    // evidence is kept, so the wait must be in a later job, which starts only once publish finished.
    const { jobs } = await workflow();
    const where = (pattern: RegExp) =>
      Object.entries(jobs).flatMap(([name, job]) =>
        job.steps
          .filter((step) => pattern.test(step.run ?? ""))
          .map((step) => [name, step.name] as const),
      );
    expect(where(/publish-package-train\.ts stage\b/u)).toEqual([
      ["publish", "Stage the packages"],
    ]);
    expect(where(/publish-package-train\.ts await\b/u)).toEqual([
      ["approval", "Wait for the maintainer's approval on npm"],
    ]);
    const publish = jobs.publish as Job;
    const staged = publish.steps.findIndex((step) => step.name === "Stage the packages");
    const table = publish.steps.findIndex((step) => step.name === "Keep the staging evidence");
    // `evidence push` writes the table (stagedPackagesSummary), after staging, in publish.
    expect(publish.steps[table]?.run).toBe(
      "node scripts/release.ts evidence push --file staging-evidence.json",
    );
    expect(table).toBeGreaterThan(staged);
    // Nothing in publish after it waits: only keeping the run's copy, and help when it failed.
    expect(publish.steps.slice(table + 1).map((step) => step.name)).toEqual([
      "Keep the staging evidence in this run",
      "Say how to finish a failed release",
    ]);
    const approval = jobs.approval as Job;
    expect(approval.needs).toEqual(["prepare", "publish"]);
    expect(approval.if).toBeUndefined();
    // The wait reads npm anonymously, and approval holds no npm credential and no ID token: only
    // the App's token, as publish held it while it waited before.
    const wait = approval.steps.find(
      (step) => step.name === "Wait for the maintainer's approval on npm",
    ) as Step;
    expect(wait.env).toBeUndefined();
    expect(JSON.stringify(approval)).not.toMatch(/NPM_STAGE_TOKEN|id-token|github\.token/u);
    expect(JSON.stringify(approval).match(/secrets\.[A-Z_]+/gu)).toEqual([
      "secrets.EKKLESIA_RELEASE_APP_PRIVATE_KEY",
    ]);
  });

  it("records the draft, the branch and the tag before anything reaches npm, and hands the evidence on", async () => {
    expect(await names("publish")).toEqual([
      "Check out repository",
      "Set up Node.js",
      "Check who started this attempt",
      "Receive the release the gate proved",
      "Receive the staging evidence this run kept",
      "Check what the earlier jobs handed on",
      "Fetch the pinned npm",
      "Mint the release App's token",
      "Record the release on GitHub",
      "Restore the staging evidence",
      "Stage the packages",
      "Keep the staging evidence",
      "Keep the staging evidence in this run",
      "Say how to finish a failed release",
    ]);
    expect(await names("approval")).toEqual([
      "Check out repository",
      "Set up Node.js",
      "Check who started this attempt",
      "Receive the release the gate proved",
      "Receive the staging evidence this run kept",
      "Check what the earlier jobs handed on",
      "Mint the release App's token",
      "Restore the staging evidence",
      "Wait for the maintainer's approval on npm",
      "Keep the staging evidence after approval",
      "Keep the staging evidence in this run after approval",
      "Hand the staging evidence on",
      "Keep the staging evidence for the later jobs",
      "Say how to finish a failed release",
    ]);
    const publish = (await workflow()).jobs.publish as Job;
    const record = publish.steps.find((step) => step.name === "Record the release on GitHub");
    expect(record?.run).toBe("node scripts/release.ts record");
    // The App's numeric ID, by which plan and record find it among the rulesets' bypass actors.
    expect(record?.env?.RELEASE_APP_ID).toBe("${{ vars.EKKLESIA_RELEASE_APP_ID }}");
  });

  it("verifies every package's bytes and provenance before anything moves (ADR 0108 §6)", async () => {
    expect(await names("verify")).toEqual([
      "Check out repository",
      "Set up Node.js",
      "Check who started this attempt",
      "Receive the release the gate proved",
      "Receive the staging evidence",
      "Check what the earlier jobs handed on",
      "Fetch the pinned npm",
      "Verify the published packages",
      "Verify the packages' provenance",
      "Hand the verification on",
      "Keep the verification for the later jobs",
    ]);
    const { jobs } = await workflow();
    expect(jobs.verify?.needs).toEqual(["prepare", "publish", "approval"]);
    const provenance = jobs.verify?.steps.find(
      (step) => step.name === "Verify the packages' provenance",
    ) as Step;
    for (const option of [
      "--release-manifest release-prepared/ekklesia-release-manifest.json",
      '--release-manifest-sha256 "$RELEASE_MANIFEST_SHA256"',
      "--evidence release-staged/staging-evidence.json",
      '--npm-cli "$NPM_CLI"',
      "--out release-verified/provenance-record.json",
    ]) {
      expect(provenance.run).toContain(option);
    }
    expect(provenance.run).toContain("node scripts/verify-provenance.ts");
    expect(provenance.env?.RELEASE_MANIFEST_SHA256).toBe(
      "${{ needs.prepare.outputs.release_manifest_sha256 }}",
    );
    const bytes = jobs.verify?.steps.find((step) => step.name === "Verify the published packages");
    expect(bytes?.run).toContain("node scripts/publish-package-train.ts verify");
    expect(bytes?.run).toContain("--out release-verified/publication-record.json");
    expect(jobs.verify?.outputs).toEqual({
      provenance_record_sha256: "${{ steps.verified.outputs.provenance_record_sha256 }}",
      publication_record_sha256: "${{ steps.verified.outputs.publication_record_sha256 }}",
    });
  });

  it("signs the release authorization once verify passed, and hands on only one that verifies (ADR 0108 §19, §20)", async () => {
    expect(await names("authorize")).toEqual([
      "Check out repository",
      "Set up Node.js",
      "Check who started this attempt",
      "Receive the release the gate proved",
      "Receive the staging evidence",
      "Receive the verification",
      "Check what the earlier jobs handed on",
      "Look for an earlier authorization of this version",
      "Sign the release authorization",
      "Take the signed bundle",
      "Fetch the pinned verifier",
      "Verify the authorization as an installer does",
      "Hand the authorization on",
      "Keep the authorization for finalize",
      "Say how to finish a failed release",
    ]);
    const authorize = (await workflow()).jobs.authorize as Job;
    expect(authorize.needs).toEqual(["prepare", "publish", "approval", "verify"]);
    const step = (name: string) => authorize.steps.find((entry) => entry.name === name) as Step;
    const evidence = [
      "--staging-evidence release-staged/staging-evidence.json",
      "--publication-record release-verified/publication-record.json",
      "--provenance-record release-verified/provenance-record.json",
    ];
    const find = step("Look for an earlier authorization of this version");
    expect(find.id).toBe("earlier");
    for (const option of [
      ...evidence,
      `--bundle ${BUNDLE}`,
      '--files "$RUNNER_TEMP/release-files"',
    ])
      expect(find.run).toContain(option);
    // Signed only when no authorization of the version exists, by the pinned action, as the
    // release authorization's own predicate type, over the subjects the release tool wrote.
    const sign = step("Sign the release authorization");
    expect(sign.if).toBe("steps.earlier.outputs.found == 'false'");
    expect(sign.uses?.split(" ")[0]).toBe(ATTEST);
    expect(sign.with).toEqual({
      "predicate-path": "${{ runner.temp }}/authorization-predicate.json",
      "predicate-type": AUTHORIZATION_PREDICATE_TYPE,
      "subject-checksums": "${{ runner.temp }}/authorization-subjects.txt",
    });
    expect(find.run).toContain('--predicate "$RUNNER_TEMP/authorization-predicate.json"');
    expect(find.run).toContain('--subjects "$RUNNER_TEMP/authorization-subjects.txt"');
    expect(step("Take the signed bundle").if).toBe("steps.earlier.outputs.found == 'false'");
    expect(step("Take the signed bundle").env?.SIGNED_BUNDLE).toBe(
      "${{ steps.attest.outputs.bundle-path }}",
    );
    // Whether signed now or handed on, it verifies as an installer verifies it, with the pinned
    // verifier and every file the release will carry, before anything is handed on.
    expect(step("Fetch the pinned verifier").run).toBe(
      'node deploy/scripts/release-authorization.mjs acquire "$RUNNER_TEMP/verifier.tar.gz"',
    );
    const verify = step("Verify the authorization as an installer does");
    expect(verify.if).toBeUndefined();
    // Every file the release will carry, from the one directory `find` wrote: this run's own, or
    // the kept copy's once an earlier run of the version was authorized (R6c).
    for (const option of [
      "node deploy/scripts/release-authorization.mjs verify",
      '--repository "$GITHUB_REPOSITORY" --version "$TRAIN_VERSION"',
      '--manifest "$RUNNER_TEMP/release-files/ekklesia-release-manifest.json"',
      `--bundle ${BUNDLE}`,
      'find "$RUNNER_TEMP/release-files" -mindepth 1 -maxdepth 1 -type f',
      "! -name ekklesia-release-manifest.json",
    ]) {
      expect(verify.run).toContain(option);
    }
    expect(verify.run).not.toContain("release-prepared");
    expect(verify.run).not.toContain("release-verified");
    expect(authorize.outputs).toEqual({
      authorization_sha256: "${{ steps.authorized.outputs.authorization_sha256 }}",
      authorized_manifest_sha256: "${{ steps.earlier.outputs.manifest_sha256 }}",
    });
  });

  it("gives the release authorization's command line only commands it accepts, and verifies with the archive it acquired (ADR 0108 §18)", async () => {
    // Every step that runs the release authorization's command line runs here as its job runs it,
    // and that file's own parser reads what it gives. The real command line then runs each `verify`
    // as given: it must get past its arguments to reading the release. So a command that file no
    // longer accepts fails here, on whichever tree is tested, and never first in a release.
    const root = await mkdtemp(path.join(tmpdir(), "release-cli-"));
    try {
      const runnerTemp = path.join(root, "runner-temp");
      const work = path.join(root, "work");
      const packages = path.join(work, "release-prepared/package-train/contracts");
      await mkdir(packages, { recursive: true });
      await mkdir(path.join(runnerTemp, "release-files"), { recursive: true });
      await writeFile(path.join(packages, "ekklesia-contracts-0.2.11.tgz"), "");
      await writeFile(path.join(runnerTemp, "release-files/SHA256SUMS"), "");
      const env = {
        GITHUB_OUTPUT: path.join(root, "output"),
        GITHUB_REPOSITORY: "ZayinSoftware/Ekklesia",
        GITHUB_STEP_SUMMARY: path.join(root, "summary"),
        RUNNER_TEMP: runnerTemp,
        TRAIN_VERSION: "0.2.11",
      };
      let verified = 0;
      for (const [name, job] of Object.entries((await workflow()).jobs)) {
        const acquired: string[] = [];
        for (const step of job.steps) {
          if (!step.run?.includes(AUTHORIZATION_CLI)) continue;
          const where = `${name}: ${step.name}`;
          const calls = await nodeCalls(step.run, work, env);
          expect(calls.length, where).toBeGreaterThan(0);
          for (const [script, ...argv] of calls) {
            expect(script, where).toBe(AUTHORIZATION_CLI);
            const line = parseCommandLine(argv);
            if (line.command === "acquire") {
              acquired.push(line.archive);
              continue;
            }
            // `ensure` and `release` are an installer's commands; the release workflow only verifies.
            expect(line.command, where).toBe("verify");
            if (line.command !== "verify") continue;
            // The archive it verifies with is the one an earlier step of the job acquired.
            expect(acquired, where).toContain(line.options.verifierArchive);
            const run = spawnSync(
              process.execPath,
              [path.join(repositoryRoot, AUTHORIZATION_CLI), ...argv],
              {
                cwd: work,
                encoding: "utf8",
                env: { PATH: process.env.PATH ?? "" },
              },
            );
            expect(run.status, where).toBe(1);
            expect(run.stderr.split("\n")[0], where).toBe(
              "release-authorization: MANIFEST_MISSING",
            );
            verified += 1;
          }
        }
      }
      expect(verified).toBeGreaterThan(0);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("keeps the authorization beyond Write's reach before anything moves, then publishes exactly what it covers", async () => {
    expect(await names("finalize")).toEqual([
      "Check out repository",
      "Set up Node.js",
      "Check who started this attempt",
      "Receive the release the gate proved",
      "Receive the staging evidence",
      "Receive the verification",
      "Receive the authorization",
      "Check what the earlier jobs handed on",
      "Fetch the pinned npm",
      "Mint the release App's token",
      "Keep the authorization beyond Write's reach",
      "Promote the packages",
      "Publish the release and verify it",
      "Keep the release report",
      "Say how to finish a failed release",
    ]);
    const finalize = (await workflow()).jobs.finalize as Job;
    expect(finalize.needs).toEqual(["prepare", "publish", "approval", "verify", "authorize"]);
    for (const name of [
      "Keep the authorization beyond Write's reach",
      "Publish the release and verify it",
    ]) {
      const step = finalize.steps.find((entry) => entry.name === name) as Step;
      for (const option of [
        "--staging-evidence release-staged/staging-evidence.json",
        "--publication-record release-verified/publication-record.json",
        "--provenance-record release-verified/provenance-record.json",
        `--authorization ${BUNDLE}`,
      ]) {
        expect(step.run, name).toContain(option);
      }
    }
    const publish = finalize.steps.find(
      (entry) => entry.name === "Publish the release and verify it",
    ) as Step;
    expect(publish.run).toContain("--promotion-record promotion-record.json");
    const keep = finalize.steps.find(
      (entry) => entry.name === "Keep the authorization beyond Write's reach",
    ) as Step;
    expect(keep.run).toMatch(/^node scripts\/release\.ts authorization keep /u);
    // The rulesets as a repository administrator verified them: the App's token is not shown who
    // may bypass a ruleset (issue #179). The workflow never verifies them itself.
    expect(keep.env?.RELEASE_AUTHORIZATION_RULESETS).toBe(
      "${{ vars.EKKLESIA_RELEASE_AUTHORIZATION_RULESETS }}",
    );
    for (const [name, job] of Object.entries((await workflow()).jobs) as [string, Job][]) {
      for (const step of job.steps) {
        expect(step.run ?? "", step.name).not.toMatch(/release\.ts rulesets/u);
        if (name !== "finalize" || step.name !== keep.name) {
          expect(step.env?.RELEASE_AUTHORIZATION_RULESETS, step.name).toBeUndefined();
        }
      }
    }
  });

  it("keeps the staging evidence in the draft whatever staging or waiting did, never after a cancel", async () => {
    const { jobs } = await workflow();
    const publish = jobs.publish as Job;
    for (const [job, name] of [
      ["publish", "Keep the staging evidence"],
      ["approval", "Keep the staging evidence after approval"],
    ] as const) {
      const step = jobs[job]?.steps.find((entry) => entry.name === name) as Step;
      expect(step.if).toBe("(success() || failure()) && hashFiles('staging-evidence.json') != ''");
      expect(step.run).toBe("node scripts/release.ts evidence push --file staging-evidence.json");
    }
    const stage = publish.steps.find((entry) => entry.name === "Stage the packages") as Step;
    expect(stage.run).toContain("--evidence staging-evidence.json");
  });

  it("resumes only from the draft's evidence at a SHA-256 the draft cannot set (§9)", async () => {
    // The draft can be changed by anyone with Write (§17). Its evidence is used only at the digest
    // of the copy an earlier attempt of this run kept, or else the one the maintainer gives from the
    // earlier run's summary, which only that run wrote: never on the draft's word.
    const publish = (await workflow()).jobs.publish as Job;
    const restore = publish.steps.find((entry) => entry.name === "Restore the staging evidence");
    expect(restore?.id).toBe("restore");
    expect(restore?.env?.EARLIER_EVIDENCE_SHA256).toBe("${{ inputs.evidence_sha256 }}");
    expect(restore?.env?.RUN_KEPT_EVIDENCE).toBe("release-staging-kept/staging-evidence.json");
    expect(restore?.run).toBe("node scripts/release.ts evidence pull --out staging-evidence.json");
    // Staging takes the earlier evidence only at the SHA-256 the restore checked.
    const stage = publish.steps.find((entry) => entry.name === "Stage the packages") as Step;
    expect(stage.env?.RESTORED_EVIDENCE_SHA256).toBe("${{ steps.restore.outputs.sha256 }}");
    // The only input staging reads is restage, below: never the evidence or its SHA-256.
    expect(JSON.stringify(stage).match(/inputs\.[a-z_]+/gu)).toEqual(["inputs.restage"]);
    const evidence = (stage.run ?? "").match(/--evidence [^\n)]*/gu) ?? [];
    expect(evidence).toEqual([
      '--evidence staging-evidence.json --evidence-sha256 "$RESTORED_EVIDENCE_SHA256"',
    ]);
  });

  it("stages again only the packages the maintainer names in restage, through the tool's checks (#139)", async () => {
    // A rejected submission would otherwise spend the version: the evidence says staged, npm no
    // longer holds it, and the tool stages it again only when the run names it. The names reach the
    // tool through an environment variable, and only when given; the tool refuses any that is not a
    // package of the train or that the evidence does not record as staged, and npm refuses while
    // it still holds the submission.
    const publish = (await workflow()).jobs.publish as Job;
    const stage = publish.steps.find((entry) => entry.name === "Stage the packages") as Step;
    expect(stage.env?.RESTAGE).toBe("${{ inputs.restage }}");
    const run = stage.run ?? "";
    expect(run).toContain('if [ -n "$RESTAGE" ]; then again=(--restage "$RESTAGE"); fi');
    expect(run.match(/--restage[^\n]*/gu)).toEqual(['--restage "$RESTAGE"); fi']);
    expect(run).toMatch(
      /publish-package-train\.ts stage [^\n]*"\$\{earlier\[@\]\}" \\\n\s+"\$\{again\[@\]\}" /u,
    );
    // No other job reads it: verifying, authorizing and finalizing work from what was staged.
    for (const [name, job] of Object.entries((await workflow()).jobs)) {
      for (const step of job.steps) {
        if (name === "publish" && step.name === "Stage the packages") continue;
        expect(JSON.stringify(step), `${name}: ${step.name}`).not.toContain("inputs.restage");
      }
    }
  });

  it("keeps each attempt's staging evidence as the run's own artifact, which a rerun reads (§9)", async () => {
    // A rerun keeps the run's first inputs, so it cannot be given the SHA-256 an earlier attempt
    // stated. That attempt's copy, which only the run can write, decides instead.
    const { jobs } = await workflow();
    const publish = jobs.publish as Job;
    const received = publish.steps.find(
      (entry) => entry.name === "Receive the staging evidence this run kept",
    ) as Step;
    expect(received.if).toBe("github.run_attempt != '1'");
    expect(received["continue-on-error"]).toBe(true);
    expect(received.uses).toMatch(/^actions\/download-artifact@[0-9a-f]{40}$/u);
    expect(received.with).toEqual({ name: "release-staging-kept", path: "release-staging-kept/" });
    // approval always starts from it: publish kept it before it finished. Like publish, it reads
    // the draft's evidence only at that copy's SHA-256.
    const approval = jobs.approval as Job;
    const fromPublish = approval.steps.find(
      (entry) => entry.name === "Receive the staging evidence this run kept",
    ) as Step;
    expect(fromPublish.if).toBeUndefined();
    expect(fromPublish["continue-on-error"]).toBeUndefined();
    expect(fromPublish.with).toEqual({
      name: "release-staging-kept",
      path: "release-staging-kept/",
    });
    const restore = approval.steps.find((entry) => entry.name === "Restore the staging evidence");
    expect(restore?.env).toEqual({
      RELEASE_TOKEN: APP_TOKEN,
      RUN_KEPT_EVIDENCE: "release-staging-kept/staging-evidence.json",
    });
    expect(restore?.run).toBe("node scripts/release.ts evidence pull --out staging-evidence.json");
    for (const [job, name] of [
      ["publish", "Keep the staging evidence in this run"],
      ["approval", "Keep the staging evidence in this run after approval"],
    ] as const) {
      const steps = (jobs[job] as Job).steps;
      const at = steps.findIndex((entry) => entry.name === name);
      const step = steps[at] as Step;
      // Right after the draft's copy is kept, whatever the steps before did.
      expect(steps[at - 1]?.run, name).toBe(
        "node scripts/release.ts evidence push --file staging-evidence.json",
      );
      expect(step.if, name).toBe(
        "(success() || failure()) && hashFiles('staging-evidence.json') != ''",
      );
      expect(step.uses, name).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/u);
      expect(step.with, name).toEqual({
        "if-no-files-found": "error",
        name: "release-staging-kept",
        overwrite: true,
        path: "staging-evidence.json",
        "retention-days": 90,
      });
    }
  });

  it("stages and promotes the exact train the gate proved, classified as the release manifest sealed it", async () => {
    const { jobs } = await workflow();
    const train = {
      MANIFEST_SHA256: "${{ needs.prepare.outputs.manifest_sha256 }}",
      TRAIN_REVISION: "${{ needs.prepare.outputs.commit }}",
      TRAIN_VERSION: "${{ needs.prepare.outputs.version }}",
    };
    expect(jobs.publish?.env).toEqual({
      ...train,
      RELEASE_BASE: "${{ needs.prepare.outputs.base }}",
    });
    expect(jobs.approval?.env).toEqual(train);
    expect(jobs.verify?.env).toEqual(train);
    expect(jobs.finalize?.env).toEqual({
      ...train,
      CLASSIFICATION:
        "${{ needs.prepare.outputs.prerelease == 'true' && 'prerelease' || 'release' }}",
    });
    // Never the input, which a later edit or rerun could change: the sealed classification.
    for (const name of ["publish", "approval", "verify", "finalize"]) {
      expect(JSON.stringify(jobs[name]), name).not.toContain("inputs.prerelease");
    }
    const steps = [
      ["publish", "Stage the packages"],
      ["approval", "Wait for the maintainer's approval on npm"],
      ["verify", "Verify the published packages"],
      ["finalize", "Promote the packages"],
    ] as const;
    for (const [job, name] of steps) {
      const step = jobs[job]?.steps.find((entry) => entry.name === name) as Step;
      for (const option of ["--revision", "--manifest-sha256", "--version"]) {
        expect(step.run, name).toContain(option);
      }
      expect(step.run, name).not.toContain("--allow-http");
    }
    const promote = jobs.finalize?.steps.find((entry) => entry.name === "Promote the packages");
    expect(promote?.run).toContain('--classification "$CLASSIFICATION"');
    expect(promote?.run).toContain("--out promotion-record.json");
  });

  it("stages nothing from a run whose commit is not the release's base (ADR 0108 §6)", async () => {
    const { jobs } = await workflow();
    expect(jobs.prepare?.outputs?.base).toBe("${{ steps.seal.outputs.base }}");
    const stage = jobs.publish?.steps.find((step) => step.name === "Stage the packages") as Step;
    expect(stage.run).toContain('--base "$RELEASE_BASE"');
  });

  it("checks every later job's artifacts against the digests the job that made them reported, before using them", async () => {
    const { jobs } = await workflow();
    expect(jobs.prepare?.outputs?.release_manifest_sha256).toBe(
      "${{ steps.seal.outputs.release_manifest_sha256 }}",
    );
    expect(jobs.publish?.outputs).toBeUndefined();
    expect(jobs.approval?.outputs).toEqual({
      evidence_sha256: "${{ steps.staged.outputs.evidence_sha256 }}",
    });
    const digests = {
      PROVENANCE_RECORD_SHA256: "${{ needs.verify.outputs.provenance_record_sha256 }}",
      PUBLICATION_RECORD_SHA256: "${{ needs.verify.outputs.publication_record_sha256 }}",
      RELEASE_MANIFEST_SHA256: "${{ needs.prepare.outputs.release_manifest_sha256 }}",
      STAGING_EVIDENCE_SHA256: "${{ needs.approval.outputs.evidence_sha256 }}",
    };
    const expected = {
      authorize: digests,
      finalize: {
        ...digests,
        AUTHORIZATION_SHA256: "${{ needs.authorize.outputs.authorization_sha256 }}",
        AUTHORIZED_MANIFEST_SHA256: "${{ needs.authorize.outputs.authorized_manifest_sha256 }}",
      },
      publish: { RELEASE_MANIFEST_SHA256: digests.RELEASE_MANIFEST_SHA256 },
      // The staging evidence it starts from is the run's own copy, as publish's restore takes it.
      approval: { RELEASE_MANIFEST_SHA256: digests.RELEASE_MANIFEST_SHA256 },
      verify: {
        RELEASE_MANIFEST_SHA256: digests.RELEASE_MANIFEST_SHA256,
        STAGING_EVIDENCE_SHA256: digests.STAGING_EVIDENCE_SHA256,
      },
    };
    for (const [name, env] of Object.entries(expected)) {
      const job = jobs[name] as Job;
      const at = job.steps.findIndex(
        (step) => step.name === "Check what the earlier jobs handed on",
      );
      const check = job.steps[at] as Step;
      expect(check.run, name).toMatch(/^node scripts\/release\.ts artifacts/u);
      expect(check.env, name).toEqual(env);
      // Every download comes before the check, and nothing else does but checkout and Node.
      const downloads = job.steps
        .map((step, index) => [step, index] as const)
        .filter(([step]) => step.uses?.startsWith("actions/download-artifact"));
      expect(downloads.length, name).toBe(
        { approval: 2, authorize: 3, finalize: 4, publish: 2, verify: 2 }[name],
      );
      for (const [, index] of downloads) expect(index, name).toBeLessThan(at);
      expect(at, name).toBe(downloads.length + 3);
    }
    for (const name of ["Record the release on GitHub", "Publish the release and verify it"]) {
      const step = [...(jobs.publish?.steps ?? []), ...(jobs.finalize?.steps ?? [])].find(
        (entry) => entry.name === name,
      ) as Step;
      expect(step.env?.RELEASE_MANIFEST_SHA256, name).toBe(
        "${{ needs.prepare.outputs.release_manifest_sha256 }}",
      );
    }
  });

  it("never builds, installs or restores a cache in a job after prepare (ADR 0108 §8, ADR 0124 §2)", async () => {
    const { jobs } = await workflow();
    for (const name of ["publish", "approval", "verify", "authorize", "finalize", "abandon"]) {
      const job = jobs[name] as Job;
      const runs = job.steps.map((step) => step.run ?? "").join("\n");
      expect(runs, name).not.toMatch(
        /pnpm|corepack|npm (?:install|ci|run|pack)|npx|package-release\.ts/u,
      );
      expect(stepsOf(job).join("\n"), name).not.toMatch(/setup-pnpm|actions\/cache|"cache"/u);
    }
  });

  it("runs only the npm checked against its published sha512 (ADR 0108 §8)", async () => {
    const { jobs } = await workflow();
    for (const name of ["publish", "verify", "finalize"]) {
      const job = jobs[name] as Job;
      const fetch = job.steps.find((step) => step.name === "Fetch the pinned npm") as Step;
      expect(fetch.id, name).toBe("npm");
      expect(fetch.run, name).toBe('bash scripts/fetch-pinned-npm.sh "$RUNNER_TEMP/pinned-npm"');
      // Every step that would run npm names the pinned one.
      for (const step of job.steps.filter((entry) =>
        /publish-package-train\.ts (?:stage|promote)|verify-provenance\.ts/u.test(entry.run ?? ""),
      )) {
        expect(step.run, step.name).toContain('--npm-cli "$NPM_CLI"');
        expect(step.env?.NPM_CLI, step.name).toBe("${{ steps.npm.outputs.npm_cli }}");
      }
    }
    const pinned = await read("scripts/lib/pinned-npm.sh");
    expect(pinned).toContain('PINNED_NPM_VERSION="11.21.3"');
    expect(pinned).toMatch(/PINNED_NPM_INTEGRITY="sha512-[A-Za-z0-9+/]{86}=="/u);
  });

  it("uses only the actions ADR 0108 §8 allows, and actions/attest only in authorize", async () => {
    const allowed = new Set([
      "actions/checkout",
      "actions/setup-node",
      "actions/upload-artifact",
      "actions/download-artifact",
      "actions/create-github-app-token",
    ]);
    for (const [name, job] of Object.entries((await workflow()).jobs)) {
      for (const step of job.steps.filter((entry) => entry.uses !== undefined)) {
        const action = step.uses?.split("@")[0] ?? "";
        if (name === "authorize" && action === "actions/attest") continue;
        expect(allowed.has(action), `${name}: ${step.uses}`).toBe(true);
      }
    }
    expect((await workflowText()).match(/uses: actions\/attest@/gu)).toHaveLength(1);
  });

  it("does nothing but report when it is a dry run", async () => {
    const prepare = (await workflow()).jobs.prepare as Job;
    const note = prepare.steps.find((step) => step.name === "Say what a dry run proved") as Step;
    expect(note.if).toBe("steps.plan.outputs.mode == 'dry-run'");
    // No step in prepare pushes, tags, publishes, or releases.
    const runs = prepare.steps.map((step) => step.run ?? "").join("\n");
    expect(runs).not.toMatch(/git push|publish-package-train|release\.ts (?:record|finalize)/u);
  });
});

describe("artifacts and actions", () => {
  it("pins every action by commit, and uses version 4 of the artifact actions", async () => {
    const text = await workflowText();
    const uses = [...text.matchAll(/uses: (\S+)@(\S+)/gu)];
    expect(uses.length).toBeGreaterThan(0);
    for (const use of uses) expect(use[2], use[1]).toMatch(/^[0-9a-f]{40}$/u);
    for (const use of text.matchAll(/uses: (actions\/(?:up|down)load-artifact)@\S+ # (\S+)/gu)) {
      expect(use[2], use[1]).toMatch(/^v4\./u);
    }
    for (const artifactPath of text.matchAll(/^\s+path: (\S+)$/gmu)) {
      expect(artifactPath[1]).not.toMatch(/^\.|\/\./u);
    }
  });

  it("hands each job's files on under one name each, and keeps a report", async () => {
    const text = await workflowText();
    // Made once, received by every later job that uses it.
    expect(text.match(/name: release-prepared/gu)).toHaveLength(6);
    expect(text.match(/name: release-staged/gu)).toHaveLength(4);
    expect(text.match(/name: release-verified/gu)).toHaveLength(3);
    expect(text.match(/name: release-authorized/gu)).toHaveLength(2);
    // The run's own copy of its staging evidence: kept after each change, read by a rerun.
    expect(text.match(/name: release-staging-kept/gu)).toHaveLength(4);
    expect(text).toContain("name: release-report");
  });

  it("holds the registry URL in one place", async () => {
    const release = await workflow();
    expect(release.env?.EKKLESIA_PACKAGES_REGISTRY).toBe("https://registry.npmjs.org/");
    expect((await workflowText()).match(/registry\.npmjs\.org/gu)).toHaveLength(1);
  });
});

describe("who may release", () => {
  it("lists maintainers in a reviewed file, and names the current maintainers", async () => {
    const lines = (await read(".github/release-maintainers.txt"))
      .split("\n")
      .map((line) => line.replace(/#.*$/u, "").trim())
      .filter(Boolean);
    expect(lines).toEqual(["jpeet1218"]);
  });
});

describe("while publishing is not enabled on GitHub", () => {
  /** A step's script, run as a job runs it, with `env` as its environment. */
  const runStep = (step: Step, env: Record<string, string>) =>
    spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run ?? ""], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", ...env },
    });

  it("guards the first step of every job that starts a run, before anything is checked out", async () => {
    const { jobs } = await workflow();
    const starting = Object.entries(jobs).filter(([, job]) => job.needs === undefined);
    expect(starting.map(([name]) => name)).toEqual(["prepare", "abandon"]);
    for (const [name, job] of starting) {
      expect(job.steps[0]?.name, name).toBe("Publishing is not enabled on GitHub yet");
      // Always run: whether it refuses is decided by the script, never by a condition that skips it.
      expect(job.steps[0]?.if, name).toBeUndefined();
      expect(job.steps[0]?.run, name).toContain("exit 1");
    }
  });

  it("lets only a dry run through prepare, and refuses every other value (ADR 0108 §16)", async () => {
    const prepare = (await workflow()).jobs.prepare as Job;
    const guard = prepare.steps[0] as Step;
    expect(guard.env).toEqual({ RELEASE_DRY_RUN: "${{ inputs.dry_run }}" });
    // GitHub writes a ticked boolean input as "true": only that passes.
    const passed = runStep(guard, { RELEASE_DRY_RUN: "true" });
    expect(passed.status).toBe(0);
    expect(passed.stdout).not.toContain("::error::");
    // An unticked box, a missing input, and anything GitHub would not write all refuse, so a real
    // run never passes, whatever reaches the step.
    for (const value of ["false", "", " true", "TRUE", "1", "yes", "true\n", "false true"]) {
      const refused = runStep(guard, { RELEASE_DRY_RUN: value });
      expect(refused.status, JSON.stringify(value)).not.toBe(0);
      expect(refused.stdout, JSON.stringify(value)).toContain(
        "::error::publishing is not enabled on GitHub yet",
      );
    }
    const unset = runStep(guard, {});
    expect(unset.status).not.toBe(0);
  });

  it("plans the run the guard let through as a dry run, which never reaches publish", async () => {
    const { jobs } = await workflow();
    const plan = (jobs.prepare as Job).steps.find((step) => step.id === "plan") as Step;
    // The same input the guard read: the tool takes "true" for a dry run, and a dry run's plan
    // writes mode `dry-run`, which publish (and so every later job) never runs on.
    expect(plan.env?.RELEASE_DRY_RUN).toBe("${{ inputs.dry_run }}");
    expect(jobs.publish?.if).toContain("needs.prepare.outputs.mode == 'release'");
    for (const name of ["approval", "verify", "authorize", "finalize"]) {
      expect(jobs[name]?.needs, name).toContain("publish");
    }
  });

  it("refuses every abandon run, whatever its inputs", async () => {
    const abandon = (await workflow()).jobs.abandon as Job;
    const guard = abandon.steps[0] as Step;
    for (const value of ["true", "false", ""]) {
      const refused = runStep(guard, { RELEASE_DRY_RUN: value });
      expect(refused.status, value).not.toBe(0);
      expect(refused.stdout, value).toContain("::error::publishing is not enabled on GitHub yet");
    }
  });
});
