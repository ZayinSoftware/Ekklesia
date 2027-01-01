import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * The backup share's host suite (scripts/test-backup-share-host.sh) runs the installer on instances
 * whose own timers tick beside it on real systemd: C's from its takeover's install on, then D's, and the
 * tunnel part's two installations' from their install runs on. A tick
 * holds the instance's lock (the anchors' one for a moment, the 15-minute one while it runs), and an
 * installer command that takes the lock then refuses at once (#250). Every such command goes through
 * one helper, `when_unlocked`, which runs it again only while that refusal is the only reason it
 * failed. An anchors tick the suite runs itself goes through it too: one that finds the timer's tick
 * copying does nothing and succeeds, before that copy is recorded (#292), so it is run again as well.
 * These tests run the helper as the script defines it, and pin that the suite uses it.
 */

const run = promisify(execFile);
const script = () =>
  readFile(path.join(repositoryRoot, "scripts/test-backup-share-host.sh"), "utf8");
const REFUSAL = (instance: string) =>
  `ekklesia-install: another run of the installer holds instance ${instance}'s lock.`;
const COPYING = "The off-host anchors are being copied by another run; the next tick tries again.";

/** The helper's definition, exactly as the script has it. */
async function helper(): Promise<string> {
  const definition = /^when_unlocked\(\) \{\n(?:.*\n)*?\}$/mu.exec(await script());
  expect(definition, "when_unlocked is not defined").not.toBeNull();
  return definition?.[0] ?? "";
}

let work: string | undefined;
afterEach(async () => {
  if (work) await rm(work, { recursive: true, force: true });
  work = undefined;
});

/**
 * when_unlocked run on a fake command that answers each call by `plan` (status and what it prints to
 * stderr), its last entry repeated; `sleep` records instead of sleeping.
 */
async function unlocked(plan: [number, string][], ...arguments_: string[]) {
  work = await mkdtemp(path.join(tmpdir(), "when-unlocked-"));
  await writeFile(
    path.join(work, "plan"),
    plan.map(([status, said]) => `${status}|${said}\n`).join(""),
  );
  await writeFile(path.join(work, "calls"), "");
  await writeFile(path.join(work, "sleeps"), "");
  const harness = `set -euo pipefail
work="$1"; shift
sleep() { printf '%s\\n' "$1" >>"$work/sleeps"; }
fake() {
  local line
  printf 'fake %s\\n' "$*" >>"$work/calls"
  line="$(sed -n "$(wc -l <"$work/calls")p" "$work/plan")"
  [[ -n "$line" ]] || line="$(tail -n 1 "$work/plan")"
  printf '%s\\n' "\${line#*|}" >&2
  return "\${line%%|*}"
}
${await helper()}
status=0
output="$(when_unlocked fake "$@")" || status=$?
printf 'status=%s\\n%s' "$status" "$output"
`;
  const { stdout } = await run("bash", ["-c", harness, "bash", work, ...arguments_]);
  const [first, ...rest] = stdout.split("\n");
  const lines = async (file: string) =>
    (await readFile(path.join(work as string, file), "utf8")).split("\n").filter(Boolean);
  return {
    status: Number(first?.replace("status=", "")),
    output: rest.join("\n"),
    calls: await lines("calls"),
    sleeps: await lines("sleeps"),
  };
}

describe("when_unlocked, as the backup share suite defines it", () => {
  it("runs a command refused for its instance's lock again, every 5 seconds, and gives what it said when it ran", async () => {
    const result = await unlocked(
      [
        [1, REFUSAL("taken")],
        [1, REFUSAL("taken")],
        [0, "Backed up: run 20261215T000000Z, complete and checked."],
      ],
      "backup",
      "--answers",
      "taken install.answers",
    );
    expect(result.status).toBe(0);
    expect(result.output).toBe("Backed up: run 20261215T000000Z, complete and checked.");
    expect(result.calls).toEqual(Array(3).fill("fake backup --answers taken install.answers"));
    expect(result.sleeps).toEqual(["5", "5"]);
  });

  it("waits for any instance's lock: D's as well as C's", async () => {
    const result = await unlocked([
      [1, REFUSAL("recovered")],
      [0, "done"],
    ]);
    expect([result.status, result.output, result.calls.length]).toEqual([0, "done", 2]);
  });

  it("never runs again a command that failed for any other reason, and gives its status and output", async () => {
    const result = await unlocked([
      [3, "ekklesia-install: the backup share is not mounted."],
      [0, "done"],
    ]);
    expect(result.status).toBe(3);
    expect(result.output).toBe("ekklesia-install: the backup share is not mounted.");
    expect(result.calls).toHaveLength(1);
    expect(result.sleeps).toEqual([]);
  });

  it("never runs again a command that succeeded, whatever it said", async () => {
    const result = await unlocked([[0, REFUSAL("taken")]]);
    expect([result.status, result.calls.length, result.sleeps.length]).toEqual([0, 1, 0]);
  });

  it("runs an anchors tick again while the timer's is copying, though it succeeds, until it ran itself (#292)", async () => {
    const result = await unlocked(
      [
        [0, COPYING],
        [0, COPYING],
        [0, ""],
      ],
      "maintenance",
      "anchors",
    );
    expect([result.status, result.output]).toEqual([0, ""]);
    expect(result.calls).toEqual(Array(3).fill("fake maintenance anchors"));
    expect(result.sleeps).toEqual(["5", "5"]);
    // What the installer says, word for word.
    const installer = await readFile(path.join(repositoryRoot, "deploy/ekklesia-install"), "utf8");
    expect(installer).toContain(`say "${COPYING}"`);
  });

  it("gives up after 5 minutes of refusals, or of another tick copying, and fails with what was said", async () => {
    for (const [status, said] of [
      [1, REFUSAL("taken")],
      [0, COPYING],
    ] as const) {
      const result = await unlocked([[status, said]]);
      expect(result.status).toBe(1);
      expect(result.output).toBe(said);
      expect(result.calls).toHaveLength(60);
      expect(result.sleeps.reduce((total, seconds) => total + Number(seconds), 0)).toBe(300);
      await rm(work as string, { recursive: true, force: true });
    }
  });
});

describe("the backup share suite's nightly timer", () => {
  it("is only set up when neither it nor the anchors' timer can tick before the section ends", async () => {
    // #304, #393: what a real tick does first, or holds the lock for, the section's own steps then miss.
    const text = await script();
    const section = text.slice(text.indexOf("\n# 8. The nightly backup's timer"));
    const wait = /^to_next_tick=.*\n.*\|\| sleep "\$to_next_tick"$/mu.exec(section);
    expect(wait?.index).toBeLessThan(section.indexOf("run_step backup-schedule"));
    const slept = async (now: number) => {
      const { stdout } = await run("bash", [
        "-c",
        `date() { echo ${now}; }; sleep() { echo "$1"; }\n${wait?.[0]}`,
      ]);
      return Number(stdout.trim());
    };
    const mark = 1_798_380_000;
    expect(mark % 300).toBe(0);
    // Set up right after a mark, or with two and a half minutes left. Otherwise it waits for the mark to pass.
    expect(await Promise.all([0, 1, 150, 151, 299].map((late) => slept(mark + late)))).toEqual([
      0, 0, 0, 149, 1,
    ]);
  });
});

describe("the backup share suite's takeover and tunnel parts", () => {
  /** The parts' lines, from the takeover part's block to the end, numbered as in the script. */
  async function takeoverPart() {
    const lines = (await script()).split("\n").map((text, index) => ({ line: index + 1, text }));
    const start = lines.findIndex(({ text }) => text === "if runs_part takeover; then");
    expect(start).toBeGreaterThan(-1);
    return lines.slice(start);
  }

  it("defines when_unlocked once, before any part's block, and waits for a lock nowhere else", async () => {
    const text = await script();
    const lines = text.split("\n");
    // Outside every part's block, so the tunnel part, which runs without the takeover's, has it too.
    const definition = lines.indexOf("when_unlocked() {") + 1;
    const firstBlock =
      lines.findIndex((line) => /^if (?:runs_part \w+|starts_from_a); then$/u.test(line)) + 1;
    expect(definition).toBeGreaterThan(0);
    expect(definition).toBeLessThan(firstBlock);
    const uses = (await takeoverPart()).filter(
      ({ text }) => /\bwhen_unlocked (?!<)/u.test(text) && !text.startsWith("#"),
    );
    expect(text.match(/^when_unlocked\(\) \{$/gmu)).toHaveLength(1);
    expect(uses.length).toBeGreaterThan(0);
    // One way to wait: no loop of its own around a command that may meet a tick.
    expect(text.match(/holds instance/gu)).toHaveLength(1);
  });

  it("runs every command that takes the lock of an instance whose timers tick, and every anchors tick there, through when_unlocked", async () => {
    const locking =
      /(?:installer" (?:backup|rotate|fence|ca-rotate|configure|upgrade|maintenance (?:anchors|keys|prune))[ "]|on_(?:new|recovered)_host (?:maintenance (?:keys|prune)|restore --mode in-place)|on_tunnel_host (?:install|backup|fence|tunnel-provision|maintenance) )/u;
    const commands = (await takeoverPart()).filter(({ text }) => locking.test(text));
    // C's first backup, its keys' removal, rotation, its last backup, D's first backup, the
    // in-place restore and the backups around it, and C's anchors ticks; the tunnel part's install
    // runs once its timers tick, anchors tick, backups, fence and tunnel-provision: all of them.
    expect(commands.length).toBeGreaterThanOrEqual(19);
    for (const { line, text } of commands) {
      expect(text, `line ${line}`).toMatch(
        /\bwhen_unlocked (?:bash "\$installer"|on_(?:new|recovered|tunnel)_host) /u,
      );
    }
  });
});
