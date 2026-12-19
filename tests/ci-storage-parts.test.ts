import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * The backup share's host suite (scripts/test-backup-share-host.sh) runs in CI as three parts at once,
 * one `storage-part` job each: as one job, beside the storage-encryption check, it took 19 to 25
 * minutes and grew with each recovery slice (#245). Branch protection still requires one check,
 * `storage-encryption`, which passes only when every part has. What must hold: every section runs in
 * a part, the sections a takeover starts from run in the proof and takeover parts, the tunnel part's
 * own installation comes last and needs none of them, the parts the workflow runs are the parts the
 * script has, and nothing lets `storage-encryption` pass without all of them.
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
  "timeout-minutes"?: number;
  strategy?: { "fail-fast"?: boolean; matrix?: { part?: string[] } };
  env?: Record<string, string>;
  steps: Step[];
}
const read = (file: string) => readFile(path.join(repositoryRoot, file), "utf8");
const workflow = async () =>
  (parse(await read(".github/workflows/ci.yml")) as { jobs: Record<string, Job> }).jobs;
const script = () => read("scripts/test-backup-share-host.sh");

const PARTS = ["proof", "takeover", "tunnel"];
/** The block of the sections that make installation A, which the proof and takeover parts run. */
const FROM_A = "starts from A";

/** Each numbered section of the script, with the block it is in (undefined: in none). */
function sectionsByPart(text: string): { section: number; part: string | undefined }[] {
  const sections: { section: number; part: string | undefined }[] = [];
  let open: string | undefined;
  for (const [index, line] of text.split("\n").entries()) {
    const opened = /^if (?:runs_part (\w+)|(starts_from_a)); then$/u.exec(line);
    const closed = /^fi # (\w+|starts from A)$/u.exec(line);
    if (opened) {
      expect(open, `line ${index + 1}: a part's block opened inside ${open}'s`).toBeUndefined();
      open = opened[1] ?? FROM_A;
    } else if (closed) {
      expect(closed[1], `line ${index + 1}: closes ${closed[1]}, not the open block`).toBe(open);
      open = undefined;
    }
    const section = /^# (\d+)\. /u.exec(line);
    if (section) sections.push({ section: Number(section[1]), part: open });
  }
  expect(open, "a part's block is never closed").toBeUndefined();
  return sections;
}

describe("the backup share suite's parts", () => {
  it("are the parts the script accepts, and it runs every part without one named", async () => {
    const text = await script();
    expect(text).toContain('part="${EKKLESIA_BACKUP_SHARE_PART:-all}"');
    expect(text).toContain("all | proof | takeover | tunnel) ;;");
    expect(text).toContain('runs_part() { [[ "$part" == all || "$part" == "$1" ]]; }');
    // Installation A is made for every part but the tunnel part, which makes its own.
    expect(text).toContain('starts_from_a() { [[ "$part" != tunnel ]]; }');
  });

  it("run sections 1 to 12 in the proof and takeover parts, 13 and 14 in the proof part, the takeover's in the takeover part, and the tunnel part's last", async () => {
    const sections = sectionsByPart(await script());
    expect(sections.map(({ section }) => section)).toEqual(
      Array.from({ length: sections.length }, (_, index) => index + 1),
    );
    const order = [FROM_A, "proof", "takeover", "tunnel"];
    let last = 0;
    for (const { section, part } of sections) {
      // Every section is in a block, and the blocks come in this order.
      expect(order, `section ${section}`).toContain(part);
      const at = order.indexOf(part as string);
      expect(at, `section ${section}: ${part} after ${order[last]}`).toBeGreaterThanOrEqual(last);
      last = at;
      // What a takeover starts from: the installation, its backups, its anchors.
      if (section <= 12) expect(part, `section ${section}`).toBe(FROM_A);
      else if (section <= 14) expect(part, `section ${section}`).toBe("proof");
      // A section added after the takeover builds on it, so it belongs to its part, before the
      // tunnel part's, which make an installation of their own.
      else expect(part, `section ${section}`).not.toBe(FROM_A);
    }
    for (const part of order)
      expect(
        sections.some((section) => section.part === part),
        part,
      ).toBe(true);
    expect((await script()).trimEnd().endsWith("\nfi # tunnel")).toBe(true);
  });

  it("make the tunnel part's installation from nothing of installation A's", async () => {
    const text = await script();
    const part = text.slice(text.indexOf("if runs_part tunnel; then"));
    // Its own share server, credentials and roots.
    expect(part).toContain('start_server "${servers[2]}" 127.0.0.3 required');
    expect(part).not.toMatch(
      /\$work\/(?:etc|ekklesia-backup-share|new-host|share(?:-new)?\.credentials)\b|church-server/u,
    );
    // Its BuildKit builder gets the CI mirror (#117), as the installer suite's do, before it installs.
    const mirror = part.indexOf('if [[ -n "${EKKLESIA_TEST_REGISTRY_MIRROR:-}" ]]; then');
    expect(mirror).toBeGreaterThan(-1);
    expect(part.slice(mirror)).toContain('"$managed_root/etc/.buildx/buildkitd.default.toml"');
    expect(mirror).toBeLessThan(part.indexOf("on_tunnel_host install"));
  });

  it("are the parts the workflow runs, one leg each, every leg to completion", async () => {
    const job = (await workflow())["storage-part"] as Job;
    expect([...(job.strategy?.matrix?.part ?? [])].sort()).toEqual(PARTS);
    expect(job.strategy?.["fail-fast"]).toBe(false);
    expect(job.name).toBe("storage-part (${{ matrix.part }})");
    expect(job.env?.EKKLESIA_BACKUP_SHARE_PART).toBe("${{ matrix.part }}");
  });

  it("run the backup share suite on each leg, as root with its part, and the storage-encryption check once", async () => {
    const job = (await workflow())["storage-part"] as Job;
    const running = (name: string) => job.steps.filter((step) => step.run?.includes(name));
    const [share] = running("scripts/test-backup-share-host.sh");
    expect(running("scripts/test-backup-share-host.sh")).toHaveLength(1);
    expect(share?.if).toBe("needs.queue-reuse.outputs.reuse != 'true'");
    // sudo keeps no environment of its own accord: without the part, every leg would run all of it;
    // without the mirror, the tunnel part's builder would pull past it.
    expect(share?.run).toBe(
      "sudo --preserve-env=EKKLESIA_BACKUP_SHARE_PART,EKKLESIA_TEST_REGISTRY_MIRROR bash scripts/test-backup-share-host.sh",
    );
    const [encryption] = running("scripts/test-storage-encryption-host.sh");
    expect(running("scripts/test-storage-encryption-host.sh")).toHaveLength(1);
    expect(encryption?.if).toBe(
      "matrix.part == 'proof' && needs.queue-reuse.outputs.reuse != 'true'",
    );
    // The tools both need, before either.
    const tools = job.steps.findIndex((step) => step.run?.includes("cifs-utils"));
    expect(tools).toBeGreaterThan(-1);
    expect(job.steps[tools]?.if).toBe("needs.queue-reuse.outputs.reuse != 'true'");
    expect(tools).toBeLessThan(job.steps.indexOf(encryption as Step));
    expect(tools).toBeLessThan(job.steps.indexOf(share as Step));
  });
});

describe("the required check `storage-encryption`", () => {
  it("waits for every part, and runs whatever they did, so it is never skipped", async () => {
    const check = (await workflow())["storage-encryption"] as Job;
    expect(check.needs).toBe("storage-part");
    // A skipped required check counts as passing; `!cancelled()` would skip it on cancellation.
    expect(check.if).toBe("always()");
  });

  it("passes only when every part succeeded", async () => {
    const check = (await workflow())["storage-encryption"] as Job;
    expect(check.steps).toHaveLength(1);
    const [step] = check.steps as [Step];
    expect(step.env?.PARTS).toBe("${{ needs.storage-part.result }}");
    expect(step.run).toContain('[[ "$PARTS" == success ]]');
  });

  it("starts nothing itself", async () => {
    const check = (await workflow())["storage-encryption"] as Job;
    expect(JSON.stringify(check.steps)).not.toMatch(/docker|test-|checkout|sudo/u);
  });
});
