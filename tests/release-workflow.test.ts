import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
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
}
interface Job {
  needs?: string | string[];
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

describe("who can start a release, and from where", () => {
  it("is started only by hand: no pull request, push, schedule, or other workflow", async () => {
    const release = await workflow();
    expect(release.name).toBe("Release Ekklesia");
    expect(Object.keys(release.on)).toEqual(["workflow_dispatch"]);
  });

  it("takes the version (required) and optional title, notes, pre-release, dry-run, abandon and staging evidence inputs", async () => {
    const inputs = (await workflow()).on.workflow_dispatch?.inputs ?? {};
    expect(Object.keys(inputs)).toEqual([
      "version",
      "title",
      "notes",
      "prerelease",
      "dry_run",
      "abandon",
      "evidence_sha256",
    ]);
    // A first run gives none: the draft's evidence is used only at a SHA-256 the maintainer gives.
    expect(inputs.evidence_sha256?.default).toBe("");
    // Abandoning is never the default: a version is given up only when someone ticks it.
    expect(inputs.abandon?.default).toBe(false);
    expect(inputs.version?.required).toBe(true);
    expect(inputs.prerelease?.default).toBe(true);
    // A release is a release unless someone ticks Dry run.
    expect(inputs.dry_run?.default).toBe(false);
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

  it("checks both the actor and the user who triggered the attempt, before any credential is used", async () => {
    const { jobs } = await workflow();
    const plan = jobs.prepare?.steps.find((step) => step.id === "plan") as Step;
    expect(plan.env?.RELEASE_ACTOR).toBe("${{ github.actor }}");
    expect(plan.env?.RELEASE_TRIGGERING_ACTOR).toBe("${{ github.triggering_actor }}");
    const publish = jobs.publish as Job;
    const check = publish.steps.findIndex((step) => step.name === "Check who started this attempt");
    expect(publish.steps[check]?.run).toBe("node scripts/release.ts actors");
    const firstCredential = publish.steps.findIndex((step) =>
      /secrets\.|github\.token/u.test(JSON.stringify(step)),
    );
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(firstCredential);
    // Every step that writes to the repository checks them again itself.
    for (const job of [jobs.publish, jobs.abandon] as Job[]) {
      for (const step of job.steps.filter((entry) =>
        /release\.ts (?:record|finalize|abandon)/u.test(entry.run ?? ""),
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

  it("replaces the old Publish packages workflow: there is one privileged path to the registry", async () => {
    const files = await import("node:fs/promises").then((fs) =>
      fs.readdir(path.join(repositoryRoot, ".github/workflows")),
    );
    expect(files.sort()).toEqual(["ci.yml", "release.yml"]);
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

  it("asks for write access only in the jobs that write, and an ID token only where npm needs one", async () => {
    const { jobs } = await workflow();
    expect(Object.keys(jobs)).toEqual(["prepare", "publish", "abandon"]);
    // id-token: npm trusted publishing signs in with the job's own ID token.
    expect(jobs.publish?.permissions).toEqual({ contents: "write", "id-token": "write" });
    expect(jobs.abandon?.permissions).toEqual({ contents: "write" });
    // Nothing signs a release authorization yet (ADR 0108 §19 lands with the attestations).
    expect(await workflowText()).not.toMatch(/attestations:/u);
  });

  it("gives the stage-only npm token to the staging and promoting steps and nothing else", async () => {
    const { jobs } = await workflow();
    const holders = Object.values(jobs)
      .flatMap((job) => job.steps)
      .filter((step) => JSON.stringify(step).includes("NPM_STAGE_TOKEN"));
    expect(holders.map((step) => step.name)).toEqual([
      "Stage the packages",
      "Verify and promote the packages",
    ]);
    for (const step of holders) {
      expect(step.env?.NPM_STAGE_TOKEN).toBe("${{ secrets.NPM_STAGE_TOKEN }}");
      expect(step.env?.RELEASE_TOKEN).toBeUndefined();
      expect(step.run).not.toMatch(/release\.ts/u);
    }
  });

  it("gives the release token only to the steps of the release tool that write to the repository", async () => {
    const { jobs } = await workflow();
    const holders = Object.values(jobs)
      .flatMap((job) => job.steps)
      .filter((step) => JSON.stringify(step).includes("EKKLESIA_RELEASE_TOKEN"));
    expect(holders.map((step) => step.name)).toEqual([
      "Record the release on GitHub",
      "Restore the staging evidence",
      "Keep the staging evidence",
      "Keep the staging evidence after approval",
      "Publish the release and verify it",
      "Abandon the version",
    ]);
    for (const step of holders) {
      // Always with the job token as the fallback, never alone.
      expect(step.env?.RELEASE_TOKEN).toBe("${{ secrets.EKKLESIA_RELEASE_TOKEN || github.token }}");
      expect(step.run).toMatch(/^node scripts\/release\.ts (?:record|evidence|finalize|abandon)/u);
      expect(step.env?.NPM_STAGE_TOKEN).toBeUndefined();
    }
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

  it("never prints a secret, or puts one in a command line", async () => {
    const text = await workflowText();
    expect(text).not.toMatch(/echo[^\n]*(?:secrets\.|TOKEN)/u);
    for (const step of Object.values((await workflow()).jobs).flatMap((job) => job.steps)) {
      expect(step.run ?? "", step.name).not.toMatch(/secrets\./u);
    }
  });
});

describe("inputs are data, never shell text", () => {
  it("passes every input through an environment variable, never into a run script", async () => {
    for (const [name, job] of Object.entries((await workflow()).jobs)) {
      for (const step of job.steps) {
        expect(step.run ?? "", `${name}: ${step.name}`).not.toMatch(
          /\$\{\{\s*(?:inputs|github\.event)\./u,
        );
      }
    }
    const text = await workflowText();
    for (const input of ["version", "title", "notes", "prerelease", "dry_run", "evidence_sha256"]) {
      expect(text).toContain(`\${{ inputs.${input} }}`);
    }
  });
});

describe("the order that keeps a release consistent", () => {
  const names = async (job: "prepare" | "publish" | "abandon") =>
    ((await workflow()).jobs[job] as Job).steps.map((step) => step.name);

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

  it("records the draft, the branch and the tag before anything reaches npm, and publishes the release last", async () => {
    const order = await names("publish");
    expect(order).toEqual([
      "Check out repository",
      "Set up Node.js",
      "Check who started this attempt",
      "Receive the release the gate proved",
      "Record the release on GitHub",
      "Restore the staging evidence",
      "Stage the packages",
      "Keep the staging evidence",
      "Wait for the maintainer's approval on npm",
      "Keep the staging evidence after approval",
      "Verify and promote the packages",
      "Publish the release and verify it",
      "Keep the release report",
      "Say how to finish a failed release",
    ]);
    const publish = (await workflow()).jobs.publish as Job;
    const record = publish.steps.find((step) => step.name === "Record the release on GitHub");
    expect(record?.run).toBe("node scripts/release.ts record");
    const finalize = publish.steps.find(
      (step) => step.name === "Publish the release and verify it",
    );
    expect(finalize?.run).toContain("--publication-record publication-record.json");
    expect(finalize?.run).toContain("--promotion-record promotion-record.json");
  });

  it("keeps the staging evidence in the draft whatever staging or waiting did, never after a cancel", async () => {
    const publish = (await workflow()).jobs.publish as Job;
    for (const name of ["Keep the staging evidence", "Keep the staging evidence after approval"]) {
      const step = publish.steps.find((entry) => entry.name === name) as Step;
      expect(step.if).toBe("(success() || failure()) && hashFiles('staging-evidence.json') != ''");
      expect(step.run).toBe("node scripts/release.ts evidence push --file staging-evidence.json");
    }
    const stage = publish.steps.find((entry) => entry.name === "Stage the packages") as Step;
    expect(stage.run).toContain("--evidence staging-evidence.json");
  });

  it("resumes only from the draft's evidence at the SHA-256 the maintainer gives from the earlier run's summary (§9)", async () => {
    // The draft can be changed by anyone with Write (§17). Its evidence is used only at the digest
    // the earlier run's summary states, which only that run wrote: never on the draft's word, and
    // never given a new SHA-256 in this run's summary without it.
    const publish = (await workflow()).jobs.publish as Job;
    const restore = publish.steps.find((entry) => entry.name === "Restore the staging evidence");
    expect(restore?.env?.EARLIER_EVIDENCE_SHA256).toBe("${{ inputs.evidence_sha256 }}");
    expect(restore?.run).toBe("node scripts/release.ts evidence pull --out staging-evidence.json");
    const stage = publish.steps.find((entry) => entry.name === "Stage the packages") as Step;
    expect(stage.env?.EARLIER_EVIDENCE_SHA256).toBe("${{ inputs.evidence_sha256 }}");
    const evidence = (stage.run ?? "").match(/--evidence [^\n)]*/gu) ?? [];
    expect(evidence).toEqual([
      '--evidence staging-evidence.json --evidence-sha256 "$EARLIER_EVIDENCE_SHA256"',
    ]);
  });

  it("stages and promotes the exact train the gate proved, classified as the release manifest sealed it", async () => {
    const publish = (await workflow()).jobs.publish as Job;
    expect(publish.env).toEqual({
      CLASSIFICATION:
        "${{ needs.prepare.outputs.prerelease == 'true' && 'prerelease' || 'release' }}",
      MANIFEST_SHA256: "${{ needs.prepare.outputs.manifest_sha256 }}",
      TRAIN_REVISION: "${{ needs.prepare.outputs.commit }}",
      TRAIN_VERSION: "${{ needs.prepare.outputs.version }}",
    });
    // Never the input, which a later edit or rerun could change: the sealed classification.
    expect(JSON.stringify(publish)).not.toContain("inputs.prerelease");
    for (const name of [
      "Stage the packages",
      "Wait for the maintainer's approval on npm",
      "Verify and promote the packages",
    ]) {
      const step = publish.steps.find((entry) => entry.name === name) as Step;
      for (const option of ["--revision", "--manifest-sha256", "--version"]) {
        expect(step.run, name).toContain(option);
      }
      expect(step.run, name).not.toContain("--allow-http");
    }
    const promote = publish.steps.find((entry) => entry.name === "Verify and promote the packages");
    expect(promote?.run).toContain('--classification "$CLASSIFICATION"');
    expect(promote?.run).toContain("--out publication-record.json");
    expect(promote?.run).toContain("--out promotion-record.json");
  });

  it("checks every later job's artifact against the release manifest prepare sealed", async () => {
    const { jobs } = await workflow();
    expect(jobs.prepare?.outputs?.release_manifest_sha256).toBe(
      "${{ steps.seal.outputs.release_manifest_sha256 }}",
    );
    for (const name of ["Record the release on GitHub", "Publish the release and verify it"]) {
      const step = jobs.publish?.steps.find((entry) => entry.name === name) as Step;
      expect(step.env?.RELEASE_MANIFEST_SHA256, name).toBe(
        "${{ needs.prepare.outputs.release_manifest_sha256 }}",
      );
    }
  });

  it("never builds or installs in a privileged job", async () => {
    const { jobs } = await workflow();
    for (const job of [jobs.publish, jobs.abandon] as Job[]) {
      const runs = job.steps.map((step) => step.run ?? "").join("\n");
      expect(runs).not.toMatch(/pnpm|npm (?:install|ci|run|pack)|package-release\.ts/u);
      expect(stepsOf(job).join("\n")).not.toContain("setup-pnpm");
    }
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

  it("hands the proven release between jobs under one name, and keeps a report", async () => {
    const text = await workflowText();
    expect(text.match(/name: release-prepared/gu)).toHaveLength(2);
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
  it("refuses every run in the first step of every job that starts one, before anything is checked out", async () => {
    const { jobs } = await workflow();
    const starting = Object.entries(jobs).filter(([, job]) => job.needs === undefined);
    expect(starting.map(([name]) => name)).toEqual(["prepare", "abandon"]);
    for (const [name, job] of starting) {
      expect(job.steps[0]?.name, name).toBe("Publishing is not enabled on GitHub yet");
      expect(job.steps[0]?.run, name).toContain("exit 1");
    }
  });
});
