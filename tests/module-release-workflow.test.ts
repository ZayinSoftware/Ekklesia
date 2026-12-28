import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * What a first-party module's release workflow may and may not do (ADR 0141), read from the one copy
 * every module keeps byte for byte. These are the properties that keep a release safe, and no module
 * repeats these tests, so they are proven here.
 */

interface Step {
  name: string;
  id?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  "continue-on-error"?: boolean;
  "working-directory"?: string;
}
interface Job {
  needs?: string | string[];
  "runs-on": string;
  "timeout-minutes": number;
  environment?: string;
  env?: Record<string, string>;
  if?: string;
  permissions: Record<string, string>;
  outputs?: Record<string, string>;
  steps: Step[];
}
interface Workflow {
  on: Record<string, { inputs: Record<string, { type: string; default?: unknown }> }>;
  permissions: Record<string, string>;
  concurrency: { group: string; "cancel-in-progress": boolean };
  env: Record<string, string>;
  jobs: Record<string, Job>;
}

const text = () =>
  readFile(path.join(repositoryRoot, "scripts/module-release/release.yml"), "utf8");
const workflow = async () => parse(await text()) as Workflow;
const jobOf = async (name: string) => {
  const job = (await workflow()).jobs[name];
  if (job === undefined) throw new Error(`no job ${name}`);
  return job;
};
/** The environment of a job that holds no secret: the approval's, or none. */
const waits = (name: string) => (APPROVALS.includes(name) ? "release" : undefined);
/** Where the only step whose script or action matches stands in its job. */
function at(job: Job, wanted: string | RegExp): number {
  const found = job.steps.flatMap((step, index) => {
    const what = `${step.uses ?? ""}\n${step.run ?? ""}`;
    return (typeof wanted === "string" ? what.includes(wanted) : wanted.test(what)) ? [index] : [];
  });
  expect(found, `steps matching ${wanted}`).toHaveLength(1);
  return found[0] as number;
}
/** These steps stand in this order. */
function inOrder(job: Job, ...wanted: (string | RegExp)[]) {
  const places = wanted.map((entry) => at(job, entry));
  expect(places, wanted.join(" < ")).toEqual([...places].sort((left, right) => left - right));
}

const APP_TOKEN = "${{ steps.app.outputs.token }}";
const MINT = "actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc";
const ATTEST = "actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6";
const FETCH_TOOL = "bash ci/fetch-platform.sh ci/release-tool.env build/release-tool";
const VERIFIER = 'node "$AUTHORIZATION" acquire';
const phase = (name: string) => new RegExp(`release\\.py" ${name}\\b`, "u");
/** The jobs that hold the release App's token, and the ones that wait for the maintainer (ADR 0159). */
const WRITERS = ["record", "finalize", "abandon"];
const APPROVALS = ["approve", "approve-abandon"];

describe("the release workflow every first-party module runs", () => {
  it("is started only by hand, never overlaps, and is never cancelled part way", async () => {
    const { on, concurrency } = await workflow();
    expect(Object.keys(on)).toEqual(["workflow_dispatch"]);
    expect(Object.keys(on.workflow_dispatch?.inputs ?? {})).toEqual([
      "version",
      "title",
      "notes",
      "prerelease",
      "dry_run",
      "abandon",
    ]);
    expect(concurrency).toEqual({ group: "release-module", "cancel-in-progress": false });
  });

  it("names no module, so every module can keep it unchanged", async () => {
    expect((await text()).toLowerCase()).not.toMatch(/signage|announcements|calendar|example/u);
  });

  it("gives no job a token that can write, and only authorize the right to sign", async () => {
    const { permissions, jobs } = await workflow();
    expect(permissions).toEqual({});
    const read = { contents: "read" };
    expect(
      Object.fromEntries(Object.entries(jobs).map(([name, job]) => [name, job.permissions])),
    ).toEqual({
      prepare: { ...read, checks: "read", actions: "read" },
      approve: {},
      record: read,
      verify: read,
      authorize: { ...read, "id-token": "write", attestations: "write" },
      finalize: read,
      "check-abandon": { ...read, actions: "read" },
      "approve-abandon": {},
      abandon: read,
    });
  });

  it("holds a secret only to mint the App's token, in the three jobs that write", async () => {
    const { jobs } = await workflow();
    for (const [name, job] of Object.entries(jobs)) {
      const writes = WRITERS.includes(name);
      expect(job.environment, name).toBe(writes ? "release-app" : waits(name));
      const holding = job.steps.filter((step) => JSON.stringify(step).includes("secrets."));
      expect(holding.map((step) => step.uses, name)).toEqual(writes ? [MINT] : []);
      if (!writes) {
        expect(JSON.stringify(job), name).not.toContain("steps.app.");
        continue;
      }
      expect(holding[0]?.with).toEqual({
        "client-id": "${{ vars.MODULE_RELEASE_APP_CLIENT_ID }}",
        "private-key": "${{ secrets.MODULE_RELEASE_APP_PRIVATE_KEY }}",
        "permission-contents": "write",
      });
      // Nothing but the release tool ever receives the token.
      const using = job.steps.filter((step) => JSON.stringify(step).includes("steps.app."));
      expect(using, name).toHaveLength(1);
      expect(using[0]?.env?.RELEASE_TOKEN).toBe(APP_TOKEN);
      expect(using[0]?.run).toMatch(phase(name));
    }
  });

  it("asks the maintainer once, after everything is proven and before anything is written or signed", async () => {
    const { jobs } = await workflow();
    const needs = (name: string) => [jobs[name]?.needs ?? []].flat();
    for (const name of ["record", "verify", "authorize", "finalize"]) {
      expect(needs(name), name).toContain("approve");
      expect(needs(name), name).not.toContain("approve-abandon");
    }
    expect(needs("approve")).toEqual(["prepare"]);
    expect(needs("abandon")).toEqual(["approve-abandon"]);
    expect(needs("approve-abandon")).toEqual(["check-abandon"]);
    // An approval holds nothing and runs nothing of the module's: the environment is all it is for.
    for (const name of APPROVALS) {
      const job = jobs[name] as Job;
      expect(job.permissions).toEqual({});
      expect(JSON.stringify(job)).not.toMatch(/secrets\.|vars\.|github\.token/u);
      for (const step of job.steps) {
        expect(step.uses, step.name).toBeUndefined();
        expect(step.run, step.name).toMatch(/^echo ".*"$/u);
      }
    }
    // The settings those two environments need are the maintainer's to make, so the guide names both.
    const guide = await readFile(
      path.join(repositoryRoot, "docs/module-development/releasing.md"),
      "utf8",
    );
    for (const environment of ["`release`", "`release-app`"]) {
      expect(guide).toContain(`| Environment ${environment} |`);
    }
  });

  it("fetches the pinned tool and checks who started the attempt before it holds a credential", async () => {
    for (const name of WRITERS) {
      inOrder(await jobOf(name), FETCH_TOOL, phase("actors"), VERIFIER, MINT, phase(name));
    }
    inOrder(
      await jobOf("authorize"),
      FETCH_TOOL,
      phase("actors"),
      phase("authorization find"),
      ATTEST,
      VERIFIER,
      phase("authorization verify"),
      "actions/upload-artifact@",
    );
    inOrder(await jobOf("verify"), FETCH_TOOL, phase("verify"));
  });

  it("runs the tool, the authorization code and the verifier only from the pinned release", async () => {
    const { env, jobs } = await workflow();
    expect(env).toEqual({
      TOOL: "build/release-tool/scripts/module-release",
      AUTHORIZATION: "build/release-tool/deploy/scripts/release-authorization.mjs",
    });
    for (const job of Object.values(jobs)) {
      for (const step of [job, ...job.steps]) {
        expect(Object.keys(step.env ?? {})).not.toContain("TOOL");
        expect(Object.keys(step.env ?? {})).not.toContain("AUTHORIZATION");
      }
      for (const { run = "" } of job.steps) {
        expect(run).not.toContain("GITHUB_ENV");
        for (const [, script] of run.matchAll(/python3 (\S+)/gu)) {
          expect(script).toMatch(/^"\$TOOL\/release(?:_assets)?\.py"$/u);
        }
      }
    }
  });

  it("calls only the module's files that its guide says a module must have", async () => {
    const { jobs } = await workflow();
    const called = Object.entries(jobs).flatMap(([name, job]) =>
      job.steps.flatMap(({ run = "" }) =>
        [...run.matchAll(/\bci\/[a-z-]+\.(?:sh|env)\b|\bpnpm verify\b/gu)].map(([file]) => ({
          name,
          file,
        })),
      ),
    );
    const files = [...new Set(called.map(({ file }) => file))].sort();
    expect(files).toEqual([
      "ci/fetch-platform.sh",
      "ci/integration.sh",
      "ci/package.sh",
      "ci/release-tool.env",
      "pnpm verify",
    ]);
    const guide = await readFile(
      path.join(repositoryRoot, "docs/module-development/releasing.md"),
      "utf8",
    );
    const [, section = ""] = guide.split("\n## Taking up the release tool\n");
    const contract = section.slice(0, section.indexOf("\n## "));
    for (const file of [...files, ".github/workflows/release.yml", "ci/platform.env"]) {
      expect(contract, file).toContain(file);
    }
    // The module's own commands run only where no credential can write.
    const own = called.filter(({ file }) => /integration|package|verify/u.test(file));
    expect(new Set(own.map(({ name }) => name))).toEqual(new Set(["prepare"]));
  });

  it("never puts an input, or any other expression, into shell text", async () => {
    for (const job of Object.values((await workflow()).jobs)) {
      for (const step of job.steps) {
        expect(step.run ?? "", step.name).not.toContain("${{");
      }
    }
  });

  it("pins every action by commit, and leaves no credential in a checkout", async () => {
    for (const job of Object.values((await workflow()).jobs)) {
      expect(job["runs-on"]).toBe("ubuntu-24.04");
      for (const step of job.steps) {
        expect(step["continue-on-error"], step.name).toBeUndefined();
        if (step.uses === undefined) continue;
        expect(step.uses).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/u);
        if (step.uses.startsWith("actions/checkout@")) {
          expect(step.with?.["persist-credentials"]).toBe(false);
        }
        expect(step.uses).not.toContain("actions/cache");
        expect(step.with ?? {}).not.toHaveProperty("cache");
      }
    }
  });

  it("proves the release commit before anything is written: planned, checked, packaged once, installed, sealed", async () => {
    const prepare = await jobOf("prepare");
    inOrder(
      prepare,
      FETCH_TOOL,
      VERIFIER,
      phase("plan"),
      phase("commit"),
      'git checkout --quiet --detach "$RELEASE_COMMIT"',
      phase("check"),
      "pnpm install --frozen-lockfile",
      "pnpm verify",
      "bash ci/package.sh build/release-assets",
      'release_assets.py" verify-package',
      "bash ci/integration.sh",
      "ekklesia-corresponding-source verify",
      phase("seal"),
      "actions/upload-artifact@",
    );
    const packaged = prepare.steps[at(prepare, "bash ci/package.sh")];
    expect(packaged?.env?.MODULE_SOURCE_REVISION).toBe("${{ steps.commit.outputs.commit }}");
    for (const user of ['release_assets.py" verify-package', "bash ci/integration.sh"]) {
      expect(prepare.steps[at(prepare, user)]?.env?.EXPECTED_PACKAGE_SHA256).toBe(
        "${{ steps.package.outputs.sha256 }}",
      );
    }
    const swept = prepare.steps[at(prepare, "ci-sweep.sh --job")];
    expect(swept?.if).toBe("always()");
    expect(prepare.env?.EKKLESIA_CI_JOB_KEY).toBe("module-release");
  });

  it("runs the redistribution gate on the package it built and on the one the draft served", async () => {
    for (const name of ["prepare", "verify"]) {
      const job = await jobOf(name);
      const gate = job.steps[at(job, "ekklesia-corresponding-source verify")];
      expect(gate?.if).toBeUndefined();
      for (const given of ["--package", "--source", "--metadata"]) {
        expect(gate?.run).toContain(given);
      }
    }
    const verify = await jobOf("verify");
    expect(verify.steps[at(verify, "ekklesia-corresponding-source verify")]?.run).toContain(
      "build/release-recorded/files",
    );
  });

  it("releases only from main, never from a dry run, and each job only after the one that proves it", async () => {
    const { jobs } = await workflow();
    expect(
      Object.fromEntries(Object.entries(jobs).map(([name, job]) => [name, job.needs])),
    ).toEqual({
      prepare: undefined,
      approve: "prepare",
      record: ["prepare", "approve"],
      verify: ["prepare", "approve", "record"],
      authorize: ["prepare", "approve", "record", "verify"],
      finalize: ["prepare", "approve", "record", "verify", "authorize"],
      "check-abandon": undefined,
      "approve-abandon": "check-abandon",
      abandon: "approve-abandon",
    });
    expect(jobs.prepare?.if).toBe("${{ !inputs.abandon }}");
    expect(jobs.approve?.if).toBe(
      "needs.prepare.outputs.mode == 'release' && github.ref == 'refs/heads/main'",
    );
    // No condition of their own: GitHub skips each when a job it needs was skipped or failed.
    for (const name of [
      "record",
      "verify",
      "authorize",
      "finalize",
      "approve-abandon",
      "abandon",
    ]) {
      expect(jobs[name]?.if, name).toBeUndefined();
    }
    // An abandon is refused, a dry run among them, before the maintainer is asked and with a token
    // that can only read.
    const checked = jobs["check-abandon"] as Job;
    expect(checked.if).toBe("${{ inputs.abandon && github.ref == 'refs/heads/main' }}");
    inOrder(checked, FETCH_TOOL, phase("check-abandon"));
    const check = checked.steps[at(checked, phase("check-abandon"))];
    expect(check?.if).toBeUndefined();
    expect(check?.env).toMatchObject({
      RELEASE_TOKEN: "${{ github.token }}",
      RELEASE_DRY_RUN: "${{ inputs.dry_run }}",
    });
  });

  it("trusts what an earlier job handed on only at the digest that job reported", async () => {
    const digests = {
      RELEASE_MANIFEST_SHA256: "${{ needs.prepare.outputs.release_manifest_sha256 }}",
      RELEASE_NOTES_SHA256: "${{ needs.prepare.outputs.release_notes_sha256 }}",
    };
    expect((await jobOf("prepare")).outputs).toMatchObject({
      release_manifest_sha256: "${{ steps.seal.outputs.release_manifest_sha256 }}",
      release_notes_sha256: "${{ steps.seal.outputs.release_notes_sha256 }}",
    });
    for (const [name, call] of [
      ["record", phase("record")],
      ["verify", phase("verify")],
      ["authorize", phase("authorization find")],
      ["authorize", phase("authorization verify")],
      ["finalize", phase("finalize")],
    ] as const) {
      const job = await jobOf(name);
      expect(job.steps[at(job, call)]?.env, `${call}`).toMatchObject(digests);
    }
    const finalize = await jobOf("finalize");
    expect(finalize.steps[at(finalize, phase("finalize"))]?.env).toMatchObject({
      AUTHORIZATION_SHA256: "${{ needs.authorize.outputs.authorization_sha256 }}",
      AUTHORIZED_MANIFEST_SHA256: "${{ needs.authorize.outputs.authorized_manifest_sha256 }}",
      RELEASE_AUTHORIZATION_RULESETS: "${{ vars.MODULE_RELEASE_AUTHORIZATION_RULESETS }}",
    });
  });

  it("signs a version only when no authorization of it exists, under the verifier's predicate type", async () => {
    const authorize = await jobOf("authorize");
    const signing = authorize.steps[at(authorize, ATTEST)];
    expect(signing?.if).toBe("steps.earlier.outputs.found == 'false'");
    expect(signing?.with?.["predicate-type"]).toBe("${{ steps.earlier.outputs.predicate_type }}");
    expect(JSON.stringify(authorize)).not.toContain("secrets.");
  });

  it("writes to GitHub only through the release tool", async () => {
    const whole = await text();
    expect(whole).not.toMatch(/git push|git tag|gh (?:api|release)|curl |npm publish/u);
    for (const job of Object.values((await workflow()).jobs)) {
      expect(job["timeout-minutes"]).toBeLessThanOrEqual(90);
    }
  });
});
