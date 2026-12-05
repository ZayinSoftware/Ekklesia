import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * What the privileged Release Ekklesia workflow (ADR 0070) may and may not do, read from the file
 * itself: these are the properties that keep a release safe, so they are tested, not just written.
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

  it("takes the version (required) and optional title, notes, pre-release, dry-run, and module-override inputs", async () => {
    const inputs = (await workflow()).on.workflow_dispatch?.inputs ?? {};
    expect(Object.keys(inputs)).toEqual([
      "version",
      "title",
      "notes",
      "prerelease",
      "dry_run",
      "allow_incompatible_modules",
    ]);
    // Empty refuses any release a first-party module excludes (#153): an override is always explicit.
    expect(inputs.allow_incompatible_modules?.required).toBe(false);
    expect(inputs.allow_incompatible_modules?.default).toBeUndefined();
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
  it("gives the prepare job a read-only token and no secret at all", async () => {
    const release = await workflow();
    expect(release.permissions).toEqual({ contents: "read" });
    const prepare = release.jobs.prepare as Job;
    expect(prepare.permissions).toBeUndefined();
    expect(JSON.stringify(prepare)).not.toContain("secrets.");
  });

  it("asks for write access in the publish job alone", async () => {
    const { jobs } = await workflow();
    // id-token: npm trusted publishing and Sigstore provenance sign with the job's own ID token.
    expect(jobs.publish?.permissions).toEqual({ contents: "write", "id-token": "write" });
    expect(Object.keys(jobs)).toEqual(["prepare", "publish"]);
  });

  it("gives the stage-only npm token to the publishing step and nothing else", async () => {
    const publish = (await workflow()).jobs.publish as Job;
    const holders = publish.steps.filter((step) =>
      JSON.stringify(step).includes("NPM_STAGE_TOKEN"),
    );
    expect(holders).toHaveLength(1);
    expect(holders[0]?.name).toBe("Publish the packages");
    expect(holders[0]?.env?.NPM_STAGE_TOKEN).toBe("${{ secrets.NPM_STAGE_TOKEN }}");
    expect(holders[0]?.run).not.toMatch(/release\.ts/u);
  });

  it("gives the release token only to the two steps that write to the repository", async () => {
    const publish = (await workflow()).jobs.publish as Job;
    const holders = publish.steps
      .filter((step) => JSON.stringify(step).includes("EKKLESIA_RELEASE_TOKEN"))
      .map((step) => step.name);
    expect(holders).toEqual([
      "Record the release commit and prepare the draft release",
      "Tag, publish the release, and verify it",
    ]);
    for (const step of publish.steps.filter((entry) =>
      entry.env?.RELEASE_TOKEN?.includes("secrets."),
    )) {
      // Always with the job token as the fallback, never alone.
      expect(step.env?.RELEASE_TOKEN).toBe("${{ secrets.EKKLESIA_RELEASE_TOKEN || github.token }}");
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
    for (const input of ["version", "title", "notes", "prerelease", "dry_run"]) {
      expect(text).toContain(`\${{ inputs.${input} }}`);
    }
  });
});

describe("the order that keeps a release consistent", () => {
  const names = async (job: "prepare" | "publish") =>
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
    expect(step.env).toEqual({
      RELEASE_ALLOW_INCOMPATIBLE_MODULES: "${{ inputs.allow_incompatible_modules }}",
      RELEASE_VERSION: "${{ inputs.version }}",
    });
  });

  it("installs with a frozen lockfile and runs the same gate CI runs, from the release commit", async () => {
    const prepare = (await workflow()).jobs.prepare as Job;
    const runs = prepare.steps.map((step) => step.run ?? "").join("\n");
    expect(runs).toContain("pnpm install --frozen-lockfile");
    expect(runs).toContain("pnpm verify");
    expect(runs).toMatch(/pnpm test:package-release --keep release-prepared\/package-train/u);
    expect(runs).toContain('git checkout --quiet --detach "$RELEASE_COMMIT"');
  });

  it("records (reversibly) before it publishes, and tags only after publishing", async () => {
    const order = await names("publish");
    const at = (name: string) => order.indexOf(name);
    expect(at("Record the release commit and prepare the draft release")).toBeLessThan(
      at("Publish the packages"),
    );
    expect(at("Publish the packages")).toBeLessThan(at("Tag, publish the release, and verify it"));
    expect(at("Tag, publish the release, and verify it")).toBeLessThan(
      at("Keep the release report"),
    );
  });

  it("publishes the exact train the gate proved, against the release commit and its manifest hash", async () => {
    const publish = (await workflow()).jobs.publish as Job;
    const step = publish.steps.find((entry) => entry.name === "Publish the packages") as Step;
    for (const option of [
      "--revision",
      "--manifest-sha256",
      "--classification",
      "--out publication-record.json",
      "--version",
    ]) {
      expect(step.run).toContain(option);
    }
    expect(step.run).not.toContain("--allow-http");
    expect(step.env?.TRAIN_REVISION).toBe("${{ needs.prepare.outputs.commit }}");
    expect(step.env?.MANIFEST_SHA256).toBe("${{ needs.prepare.outputs.manifest_sha256 }}");
  });

  it("never builds or installs in the privileged job", async () => {
    const publish = (await workflow()).jobs.publish as Job;
    const runs = publish.steps.map((step) => step.run ?? "").join("\n");
    expect(runs).not.toMatch(/pnpm|npm (?:install|ci|run|pack)|package-release\.ts/u);
    expect(stepsOf(publish).join("\n")).not.toContain("setup-pnpm");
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
  it("refuses every run in the first step of prepare, before anything is checked out", async () => {
    const release = await workflow();
    const first = release.jobs.prepare?.steps[0];
    expect(first?.name).toBe("Publishing is not enabled on GitHub yet");
    expect(first?.run).toContain("exit 1");
  });
});
