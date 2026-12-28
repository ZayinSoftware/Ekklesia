import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createVitest } from "vitest/node";
import { parse } from "yaml";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * `verify`'s gate (`pnpm ci:verify`) runs in CI as three parts at once, one `verify-part` job each: the
 * root test suite in two halves, and everything else. As one job it took 14 to 21 minutes, and its
 * 25-minute limit cancelled a run whose every test had passed until then (#244). Branch protection still
 * requires one check, `verify`, which passes only when every part has. What must hold: the parts together
 * are the whole gate, every test file is in exactly one half, and nothing lets `verify` pass without all
 * of them.
 */

interface Step {
  name?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
}
interface Job {
  name?: string;
  needs?: string | string[];
  if?: string;
  strategy?: { "fail-fast"?: boolean; matrix?: { include?: Record<string, string>[] } };
  steps: Step[];
}
const read = (file: string) => readFile(path.join(repositoryRoot, file), "utf8");
const workflow = async () =>
  (parse(await read(".github/workflows/ci.yml")) as { jobs: Record<string, Job> }).jobs;
const part = async () => (await workflow())["verify-part"] as Job;
const legs = async () => (await part()).strategy?.matrix?.include ?? [];
const shards = async () => (await legs()).flatMap((leg) => leg.shard ?? []);
const scripts = async () =>
  (JSON.parse(await read("package.json")) as { scripts: Record<string, string> }).scripts;

/** The root suite's files, as Vitest finds them with its own configuration, or one shard of them. */
async function rootTests(shard?: string): Promise<string[]> {
  const vitest = await createVitest("test", {
    config: path.join(repositoryRoot, "vitest.config.ts"),
    root: repositoryRoot,
    watch: false,
    ...(shard === undefined ? {} : { shard }),
  });
  try {
    const found = await vitest.globTestSpecifications();
    const files =
      shard === undefined
        ? found
        : await new vitest.config.sequence.sequencer(vitest).shard([...found]);
    return files.map((file) => path.relative(repositoryRoot, file.moduleId)).sort();
  } finally {
    await vitest.close();
  }
}

describe("the parts of the gate `verify` stands for", () => {
  it("are the whole gate: everything `pnpm verify` runs, the configuration checks, and the root tests", async () => {
    const all = await scripts();
    const steps = (name: string) => (all[name] as string).split(" && ");
    expect(steps("ci:verify")).toEqual(["pnpm ci:verify:code", "pnpm ci:verify:tests"]);
    // `pnpm test` is the workspaces' tests and the root's, and the parts run the one and the other.
    expect(all.test).toBe("turbo run test test:root");
    expect(steps("verify")).toContain("pnpm test");
    expect(steps("ci:verify:code")).toEqual([
      ...steps("verify").map((step) => (step === "pnpm test" ? "turbo run test" : step)),
      "pnpm infrastructure:config",
      "pnpm deploy:config",
    ]);
    expect(all["ci:verify:tests"]).toBe("turbo run test:root");
    expect(all["test:root"]).toBe("vitest run --config vitest.config.ts");
  });

  it("are one leg each, every leg to completion, and each runs its own part", async () => {
    const job = await part();
    const halves = await shards();
    expect(await legs()).toEqual([
      ...halves.map((_, index) => ({
        part: `tests-${index + 1}`,
        shard: `${index + 1}/${halves.length}`,
      })),
      { part: "code" },
    ]);
    expect(job.strategy?.["fail-fast"]).toBe(false);
    expect(job.name).toBe("verify-part (${{ matrix.part }})");
    const reuse = "needs.queue-reuse.outputs.reuse != 'true'";
    const running = (script: string) => job.steps.filter((step) => step.run?.includes(script));
    expect(running("ci:verify:code")).toEqual([
      expect.objectContaining({
        if: `matrix.part == 'code' && ${reuse}`,
        run: "pnpm ci:verify:code",
      }),
    ]);
    expect(running("ci:verify:tests")).toEqual([
      expect.objectContaining({
        env: { SHARD: "${{ matrix.shard }}" },
        if: `matrix.part != 'code' && ${reuse}`,
        run: 'pnpm ci:verify:tests -- --shard="$SHARD"',
      }),
    ]);
  });

  it("put every root test file in exactly one of the shards the workflow runs", async () => {
    const files = (await readdir(path.join(repositoryRoot, "tests"), { recursive: true }))
      .filter((file) => file.endsWith(".test.ts"))
      .map((file) => path.join("tests", file))
      .sort();
    expect(await rootTests()).toEqual(files);
    const divided: string[][] = [];
    for (const shard of await shards()) divided.push(await rootTests(shard));
    // Every file, and none twice: a list of all shards' files is the list of all files.
    expect(divided.flat().sort()).toEqual(files);
    for (const shard of divided) expect(shard.length).toBeGreaterThan(0);
  });
});

describe("the required check `verify`", () => {
  it("waits for every part, and runs whatever they did, so it is never skipped", async () => {
    const verify = (await workflow()).verify as Job;
    expect(verify.needs).toBe("verify-part");
    // A skipped required check counts as passing; `!cancelled()` would skip it on cancellation.
    expect(verify.if).toBe("always()");
  });

  it("passes only when every part succeeded, and does nothing else", async () => {
    const verify = (await workflow()).verify as Job;
    expect(verify.steps).toHaveLength(1);
    const [step] = verify.steps as [Step];
    expect(step.if).toBeUndefined();
    expect(step.env).toEqual({ PARTS: "${{ needs.verify-part.result }}" });
    expect(step.run?.trim().split("\n")).toEqual([
      'echo "verify-part: ${PARTS}"',
      '[[ "$PARTS" == success ]]',
    ]);
  });
});
