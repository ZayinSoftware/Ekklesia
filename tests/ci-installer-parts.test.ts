import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * The installer suite (scripts/test-installer.sh) runs in CI as six parts at once, one
 * `installer-part` job each: as one job it took 23 to 37 minutes and alone set how long CI took.
 * Branch protection still requires one check, `installer`, which passes only when every part has.
 * What must hold: every section of the suite runs in exactly one part, the parts the workflow runs
 * are the parts the script has, and nothing lets `installer` pass without all of them.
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
  env?: Record<string, string>;
  steps: Step[];
}
const read = (file: string) => readFile(path.join(repositoryRoot, file), "utf8");
const workflow = async () =>
  (parse(await read(".github/workflows/ci.yml")) as { jobs: Record<string, Job> }).jobs;
const script = () => read("scripts/test-installer.sh");

const PARTS = ["lifecycle", "builder", "tunnel", "managed", "remote", "releases"];
/** The leg that runs scripts/test-upgrade-host.sh as root on its runner, not a part of the suite. */
const UPGRADE = "upgrade";

/** Each `step` title of the script, with the part whose block it is in (undefined: in none). */
function stepsByPart(text: string): { title: string; part: string | undefined }[] {
  const steps: { title: string; part: string | undefined }[] = [];
  let open: string | undefined;
  for (const [index, line] of text.split("\n").entries()) {
    const opened = /^if runs_part (\w+); then$/u.exec(line);
    const closed = /^fi # (\w+)$/u.exec(line);
    if (opened) {
      expect(open, `line ${index + 1}: a part's block opened inside ${open}'s`).toBeUndefined();
      open = opened[1];
    } else if (closed) {
      expect(closed[1], `line ${index + 1}: closes ${closed[1]}, not the open block`).toBe(open);
      open = undefined;
    }
    const step = /^step "(.+)"$/u.exec(line);
    if (step) steps.push({ title: step[1] as string, part: open });
  }
  expect(open, "a part's block is never closed").toBeUndefined();
  return steps;
}

describe("the installer suite's parts", () => {
  it("are the parts the script accepts, and it runs every part without one named", async () => {
    const text = await script();
    expect(text).toContain('part="${EKKLESIA_INSTALLER_PART:-all}"');
    expect(text).toContain("all | lifecycle | builder | tunnel | managed | remote | releases) ;;");
    expect(text).toContain('runs_part() { [[ "$part" == all || "$part" == "$1" ]]; }');
  });

  it("put every section in exactly one part's block, past the setup every part does", async () => {
    const steps = stepsByPart(await script());
    expect(steps[0]).toEqual({
      title: "Building the harness and staging the commit under test",
      part: undefined,
    });
    // A section outside every block would run in every part, without the instances it needs.
    for (const { title, part } of steps.slice(1)) expect(PARTS, title).toContain(part);
    for (const part of PARTS) {
      expect(
        steps.some((step) => step.part === part),
        part,
      ).toBe(true);
    }
  });

  it("keep each instance in the part that makes it", async () => {
    const steps = stepsByPart(await script());
    const partOf = (prefix: string) => steps.find((step) => step.title.startsWith(prefix))?.part;
    expect(partOf("Instance A: killed at every step")).toBe("lifecycle");
    expect(partOf("Instance B: uninterrupted, beside A")).toBe("lifecycle");
    expect(partOf("Credentials, isolation and limits on instance A")).toBe("lifecycle");
    expect(partOf("Instance E:")).toBe("lifecycle");
    expect(partOf("The image builder:")).toBe("builder");
    expect(partOf("Releases: a disposable GitHub")).toBe("releases");
    expect(partOf("Release composition: verified")).toBe("releases");
    expect(partOf("First modules:")).toBe("releases");
    expect(partOf("Networking:")).toBe("releases");
    // Its own two installations, in the part with the fewest minutes (ADR 0104 §12, S3a part 2a).
    expect(partOf("A proxy on this host (PROXY=other)")).toBe("builder");
    // Its own part, since the builder part's sections leave no time for it; it makes H again there.
    expect(partOf("A proxy on another machine")).toBe("remote");
    // Its own part too: with it, the builder part took about 26 minutes and alone set how long CI
    // took. It makes H again there, as the remote part does.
    expect(partOf("An existing Cloudflare Tunnel")).toBe("tunnel");
    // Its own part: it builds its own instance's image, and talks to its own fake of Cloudflare's API.
    expect(partOf("A tunnel the installer makes")).toBe("managed");
    // Its own instance, P, in the remote part, which had minutes to spare (ADR 0112, S3b-2).
    expect(partOf("The managed proxy (ADR 0112)")).toBe("remote");
  });

  it("make H in the tunnel and remote parts when the builder part, which makes it, has not run", async () => {
    const text = await script();
    const blockOf = (part: string) => {
      const start = text.indexOf(`\nif runs_part ${part}; then\n`);
      expect(start, part).toBeGreaterThan(-1);
      return text.slice(start, text.indexOf(`\nfi # ${part}\n`, start));
    };
    // Outside every part's block, so a part run alone has it: the last block line before it closes one.
    const outsideEveryBlock = (at: number) =>
      text.lastIndexOf("\nfi # ", at) > text.lastIndexOf("\nif runs_part ", at);
    const helper = text.indexOf("\nmake_h_alone() {\n");
    expect(helper).toBeGreaterThan(-1);
    expect(outsideEveryBlock(helper)).toBe(true);
    for (const part of ["tunnel", "remote"]) {
      const block = blockOf(part);
      expect(block, part).toContain("if ! runs_part builder; then\n  make_h_alone\nfi\n");
      // Before the part's first use of H.
      expect(block.indexOf("make_h_alone"), part).toBeLessThan(block.indexOf('"$h"'));
    }
    // What the tunnel part takes from the builder part's PROXY=other section is outside every block.
    for (const shared of ['\nnginx_image="nginx:', "\nsocket_get() {\n"]) {
      const at = text.indexOf(shared);
      expect(at, shared).toBeGreaterThan(-1);
      expect(outsideEveryBlock(at), shared).toBe(true);
    }
  });

  it("are the parts the workflow runs, one leg each, every leg to completion", async () => {
    const job = (await workflow())["installer-part"] as Job;
    const legs = job.strategy?.matrix?.include ?? [];
    expect(legs.map((leg) => leg.part).sort()).toEqual([...PARTS, UPGRADE].sort());
    expect(job.strategy?.["fail-fast"]).toBe(false);
    expect(job.name).toBe("installer-part (${{ matrix.part }})");
    expect(job.env?.EKKLESIA_INSTALLER_PART).toBe("${{ matrix.part }}");
    expect(job.steps.some((step) => step.run === "bash scripts/test-installer.sh")).toBe(true);
  });

  it("run the suite on every leg but the upgrade's, and the upgrade's host proof on that leg alone", async () => {
    const job = (await workflow())["installer-part"] as Job;
    const running = (script: string) => job.steps.filter((step) => step.run?.includes(script));
    const [suite] = running("scripts/test-installer.sh");
    expect(running("scripts/test-installer.sh")).toHaveLength(1);
    expect(suite?.if).toBe(
      `matrix.part != '${UPGRADE}' && needs.queue-reuse.outputs.reuse != 'true'`,
    );
    const [host] = running("scripts/test-upgrade-host.sh");
    expect(running("scripts/test-upgrade-host.sh")).toHaveLength(1);
    expect(host?.if).toBe(
      `matrix.part == '${UPGRADE}' && needs.queue-reuse.outputs.reuse != 'true'`,
    );
    // As root, with what names its stacks as this job's, so the job's own sweep finds them.
    expect(host?.run).toBe(
      "sudo --preserve-env=GITHUB_RUN_ID,GITHUB_RUN_ATTEMPT,EKKLESIA_CI_JOB_KEY,EKKLESIA_TEST_REGISTRY_MIRROR bash scripts/test-upgrade-host.sh",
    );
    // The share's client, before it.
    const client = job.steps.findIndex((step) => step.run?.includes("cifs-utils"));
    expect(client).toBeGreaterThan(-1);
    expect(job.steps[client]?.if).toBe(host?.if);
    expect(client).toBeLessThan(job.steps.indexOf(host as Step));
    // The power cuts of ADR 0152 §7, as root too, once what makes their disks is there.
    const [plug] = running("scripts/test-update-power-cuts.sh");
    expect(running("scripts/test-update-power-cuts.sh")).toHaveLength(1);
    expect(plug?.if).toBe(host?.if);
    expect(plug?.run).toBe("sudo bash scripts/test-update-power-cuts.sh");
    expect(job.steps[client]?.run).toContain("xfsprogs");
    expect(client).toBeLessThan(job.steps.indexOf(plug as Step));
    // Every leg still ends with the sweep of its own stacks.
    expect(job.steps.at(-1)?.run).toBe("bash scripts/ci-sweep.sh --job");
    const hostScript = await read("scripts/test-upgrade-host.sh");
    expect(hostScript).toContain('project="$(ci_project_name up)"');
    expect(hostScript).toContain('instance="$(ci_job_prefix)"');
  });

  it("give each leg its own short stack name, so its builder names stay within 63 characters", async () => {
    const job = (await workflow())["installer-part"] as Job;
    const keys = (job.strategy?.matrix?.include ?? []).map((leg) => leg.key as string);
    expect(new Set(keys).size).toBe(PARTS.length + 1);
    // No longer than `installer`, the key the single job used.
    for (const key of keys) expect(key.length, key).toBeLessThanOrEqual("installer".length);
    expect(job.env?.EKKLESIA_CI_JOB_KEY).toBe("${{ matrix.key }}");
  });
});

describe("the required check `installer`", () => {
  it("waits for every part, and runs whatever they did, so it is never skipped", async () => {
    const installer = (await workflow()).installer as Job;
    expect(installer.needs).toBe("installer-part");
    // A skipped required check counts as passing; `!cancelled()` would skip it on cancellation.
    expect(installer.if).toBe("always()");
  });

  it("passes only when every part succeeded", async () => {
    const installer = (await workflow()).installer as Job;
    expect(installer.steps).toHaveLength(1);
    const [step] = installer.steps as [Step];
    expect(step.env?.PARTS).toBe("${{ needs.installer-part.result }}");
    expect(step.run).toContain('[[ "$PARTS" == success ]]');
  });

  it("starts nothing itself", async () => {
    const installer = (await workflow()).installer as Job;
    expect(JSON.stringify(installer.steps)).not.toMatch(/docker|test-installer|checkout/u);
  });
});
