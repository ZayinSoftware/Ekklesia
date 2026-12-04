import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * CI runs `verify` first, alone in its workflow, and every other job after it (issue #180): while
 * `verify`'s unit suites ran beside the image builds and browser smokes, the runner's CPUs saturated
 * and correct tests timed out. Behind `verify` the jobs are independent of each other, so this holds
 * every other dependency to the genuine ones (a job that consumes another's artifact, and the
 * required check that judges the installer suite's parts), every job that consumes something to the
 * job that produces it, and the whole graph free of cycles.
 */

interface Step {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
}
interface Job {
  needs?: string | string[];
  outputs?: Record<string, string>;
  steps: Step[];
}
const text = () => readFile(path.join(repositoryRoot, ".github/workflows/ci.yml"), "utf8");
const jobs = async () => (parse(await text()) as { jobs: Record<string, Job> }).jobs;
const needsOf = (job: Job): string[] => (job.needs === undefined ? [] : [job.needs].flat());

/** Every job a job waits for, directly or through another job; throws on a cycle. */
function ancestorsOf(
  all: Record<string, Job>,
  id: string,
  path: readonly string[] = [],
): Set<string> {
  if (path.includes(id)) {
    throw new Error(`dependency cycle: ${[...path, id].join(" -> ")}`);
  }
  const found = new Set<string>();
  for (const parent of needsOf(all[id] as Job)) {
    found.add(parent);
    for (const ancestor of ancestorsOf(all, parent, [...path, id])) {
      found.add(ancestor);
    }
  }
  return found;
}

describe("CI runs verify first, then the rest in parallel", () => {
  it("starts verify on its own: it waits for nothing", async () => {
    expect(needsOf((await jobs()).verify as Job)).toEqual([]);
  });

  it("makes every other job wait for verify, directly or through the job it consumes", async () => {
    const all = await jobs();
    for (const id of Object.keys(all)) {
      if (id !== "verify") {
        expect([...ancestorsOf(all, id)], id).toContain("verify");
      }
    }
  });

  it("has no dependency cycle, and every job it names exists", async () => {
    const all = await jobs();
    for (const [id, job] of Object.entries(all)) {
      for (const parent of needsOf(job)) {
        expect(Object.keys(all), `${id} needs ${parent}`).toContain(parent);
      }
      expect(() => ancestorsOf(all, id), id).not.toThrow();
    }
  });

  it("keeps every other dependency genuine: an artifact consumer, and the installer's judge", async () => {
    const dependencies = Object.fromEntries(
      Object.entries(await jobs())
        .map(([id, job]) => [id, needsOf(job).filter((parent) => parent !== "verify")] as const)
        .filter(([, parents]) => parents.length > 0),
    );
    expect(dependencies).toEqual({
      "package-publication": ["package-release"],
      installer: ["installer-part"],
    });
  });

  it("makes every job that downloads an artifact wait for the job that uploads it", async () => {
    const all = await jobs();
    const uploads = new Map<string, string>();
    for (const [id, job] of Object.entries(all)) {
      for (const step of job.steps) {
        if (step.uses?.startsWith("actions/upload-artifact"))
          uploads.set(String(step.with?.name), id);
      }
    }
    expect(uploads.size).toBeGreaterThan(0);
    for (const [id, job] of Object.entries(all)) {
      for (const step of job.steps) {
        if (!step.uses?.startsWith("actions/download-artifact")) continue;
        const producer = uploads.get(String(step.with?.name));
        expect(producer, `${id} downloads ${String(step.with?.name)}`).toBeDefined();
        expect(needsOf(job), id).toContain(producer);
      }
    }
  });

  it("uses another job's outputs only from a job it waits for", async () => {
    for (const [id, job] of Object.entries(await jobs())) {
      const used = JSON.stringify(job).match(/needs\.([a-z0-9-]+)\./gu) ?? [];
      for (const reference of used) {
        const producer = reference.slice("needs.".length, -1);
        expect(needsOf(job), `${id} uses needs.${producer}`).toContain(producer);
      }
    }
  });

  it("still runs verify as a job of its own that every pull request must pass", async () => {
    const verify = (await jobs()).verify as Job;
    expect(verify.steps.flatMap((step) => step.run ?? [])).toContain("pnpm ci:verify");
  });

  it("lists the longest jobs first, because the runner starts jobs in file order", async () => {
    const order = Object.keys(await jobs());
    // The two halves of the split smoke (~5-6 min) and release-automation (~3 min) lead; the
    // sub-minute jobs come last.
    expect(order.indexOf("deploy-smoke-split")).toBeLessThan(order.indexOf("infrastructure-smoke"));
    expect(order.indexOf("release-automation")).toBeLessThan(order.indexOf("image-build"));
    expect(order.indexOf("migration-smoke")).toBeLessThan(order.indexOf("deploy-smoke"));
  });
});
