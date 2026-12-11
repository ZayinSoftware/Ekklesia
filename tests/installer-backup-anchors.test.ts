import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  Installation,
  REPOSITORIES,
  removeScratch,
  SERVICE,
  SHARE_DIRECTORY,
} from "./backup-test-support.js";

/**
 * The off-host anchors (ADR 0102 §14; decision B4; slice S7), with Docker and restic faked
 * (tests/fixtures/backup-service): the audit worker's checkpoint file, and the key's public half beside
 * it, copied to the anchors repository through the backup service with the anchors credential alone
 * and the audit directory read-only; one snapshot each time the file changed, none when it didn't;
 * every failure recorded with why, the last copy carried forward, and the next tick trying again; a
 * lock of its own, never the instance's; and a quiesced backup that copies the checkpoint its run is
 * taken at, or takes no run. The real uploader on a real share and timer is in
 * scripts/test-backup-share-host.sh.
 */

afterAll(removeScratch);

const INSTALLATION_ID = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const KEY_ID = "b".repeat(64);

/** A checkpoint file as the audit worker writes it: canonical JSON, checkpoints in ascending order. */
function checkpointFile(...sequences: number[]): string {
  const checkpoints = sequences.map((seq) => ({
    at: `2027-06-03T10:${String(seq).padStart(2, "0")}:00.123000Z`,
    keyId: KEY_ID,
    linkHash: String(seq % 10).repeat(64),
    seq: String(seq),
    signature: `${"A".repeat(86)}==`,
  }));
  return `${JSON.stringify({
    checkpoints,
    format: "ekklesia.security-audit.anchors.v1",
    installationId: INSTALLATION_ID,
    signingKeys: [{ keyId: KEY_ID, publicKey: "B".repeat(43) }],
  })}\n`;
}

async function prepared(): Promise<Installation> {
  const installation = await Installation.create();
  await installation.recordDestination();
  const result = await installation.run(`${SERVICE}\n${REPOSITORIES}`);
  expect(result.code, result.output).toBe(0);
  await mkdir(path.join(installation.work, "state", "audit"), { recursive: true });
  await writeFile(path.join(installation.work, "state", "audit", "signing-key.pub"), "PUBLIC\n");
  // Only what the anchors do is logged from here.
  await writeFile(path.join(installation.work, "docker-calls"), "");
  return installation;
}

async function writeCheckpoints(installation: Installation, ...sequences: number[]) {
  await writeFile(
    path.join(installation.work, "state", "audit", "checkpoints.json"),
    checkpointFile(...sequences),
  );
}

const ANCHORS = `${SHARE_DIRECTORY}/church-server-anchors/ekklesia/snapshots`;

async function anchorSnapshots(installation: Installation): Promise<string[]> {
  const directory = path.join(installation.work, ANCHORS);
  const names = await readdir(directory).catch(() => [] as string[]);
  return Promise.all(names.map((name) => readFile(path.join(directory, name), "utf8")));
}

async function status(installation: Installation): Promise<Record<string, string>> {
  return Object.fromEntries(
    (await installation.lines("state/anchors-status")).map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)];
    }),
  );
}

/** The restic calls that reached the anchors repository's credentials, as Docker saw them. */
async function anchorRuns(installation: Installation): Promise<string[]> {
  return (await installation.lines("docker-calls")).filter(
    (line) => line.includes(" run ") && line.includes("/credentials/anchors:/credentials:ro"),
  );
}

describe("checkpoint_head", () => {
  it("reads the newest checkpoint's sequence number and time from the canonical file", async () => {
    const installation = await Installation.create();
    await writeFile(path.join(installation.work, "file.json"), checkpointFile(3, 7, 12));
    await writeFile(path.join(installation.work, "none.json"), checkpointFile());
    const result = await installation.run(
      'checkpoint_head "$WORK/file.json"; echo "|$(checkpoint_head "$WORK/none.json")|"; echo "|$(checkpoint_head "$WORK/missing.json")|"',
    );
    expect(result.output).toBe("12 2027-06-03T10:12:00.123000Z\n||\n||\n");
  });
});

describe("anchors_upload", () => {
  it("copies the checkpoint file and the public key once each time it changed, read-only, with the anchors credential alone", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 3, 7);
    let result = await installation.run('anchors_upload && echo "UPLOADED $anchors_uploaded"');
    expect(result.code, result.output).toBe(0);
    const first = await status(installation);
    expect(first).toMatchObject({ result: "succeeded", through: "7" });
    expect(first.snapshot).toMatch(/^[0-9a-f]{64}$/u);
    expect(first["checkpoint-at"]).toBe("2027-06-03T10:07:00.123000Z");
    expect(first.digest).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(first["last-success"]).toBe(`${first.attempted} 7 2027-06-03T10:07:00.123000Z`);
    expect(result.output).toContain(`UPLOADED 7 ${first.snapshot}`);
    expect(await anchorSnapshots(installation)).toEqual([
      `== /audit/checkpoints.json\n${checkpointFile(3, 7)}== /audit/signing-key.pub\nPUBLIC\n`,
    ]);
    const [run, readBack] = await anchorRuns(installation);
    expect(run).toContain(`--volume ${installation.work}/state/audit:/audit:ro`);
    expect(run).toContain(
      "backup --json --host church-server --tag ekklesia-anchor /audit/checkpoints.json /audit/signing-key.pub",
    );
    // What is recorded is read back from the repository, with nothing of the host mounted.
    expect(readBack).toContain(`dump ${first.snapshot} /audit/checkpoints.json`);
    expect(readBack).not.toContain(":/audit");
    // Nothing of the data repository's or the keys repository's credentials reaches either.
    expect(`${run}\n${readBack}`).not.toMatch(/credentials\/(data|keys)/u);
    expect(await installation.exists("state/anchors-readback")).toBe(false);

    // Unchanged: nothing copied, and what the last copy holds is said.
    result = await installation.run('anchors_upload && echo "UPLOADED $anchors_uploaded"');
    expect(result.output).toContain(`UPLOADED 7 ${first.snapshot}`);
    expect(await anchorSnapshots(installation)).toHaveLength(1);
    expect(await anchorRuns(installation)).toHaveLength(2);

    // A new checkpoint: copied again, whole.
    await writeCheckpoints(installation, 3, 7, 8);
    expect((await installation.run("anchors_upload")).code).toBe(0);
    expect(await anchorSnapshots(installation)).toHaveLength(2);
    expect((await status(installation)).through).toBe("8");
  });

  it("copies nothing before the first checkpoint file, and a file with no checkpoint yet as such", async () => {
    const installation = await prepared();
    let result = await installation.run('anchors_upload && echo "UPLOADED [$anchors_uploaded]"');
    expect(result.output).toContain("UPLOADED []");
    expect(await installation.exists("state/anchors-status")).toBe(false);
    await writeCheckpoints(installation);
    result = await installation.run('anchors_upload && echo "UPLOADED [$anchors_uploaded]"');
    expect(result.output).toMatch(/UPLOADED \[- [0-9a-f]{64}\]/u);
    expect(await status(installation)).toMatchObject({ result: "succeeded", through: "-" });
  });

  it("records what the repository holds, read back, when the file changed while restic read it", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 3, 7);
    // The audit worker replaced the file between the digest and restic's read: the copy holds 8.
    await writeFile(path.join(installation.work, "held.json"), checkpointFile(3, 7, 8));
    let result = await installation.run(
      'export FAKE_DUMP_FILE="$WORK/held.json"; anchors_upload && echo "UPLOADED $anchors_uploaded"',
    );
    expect(result.code, result.output).toBe(0);
    const held = await status(installation);
    expect(held).toMatchObject({ result: "succeeded", through: "8" });
    expect(held.digest).toBe(
      `sha256:${(await installation.run('sha256sum <"$WORK/held.json" | cut -c1-64')).output.trim()}`,
    );
    expect(result.output).toContain(`UPLOADED 8 ${held.snapshot}`);
    // The file as it now is (7) is not what the copy holds: the next tick copies it.
    expect((await installation.run("anchors_upload")).code).toBe(0);
    expect(await anchorSnapshots(installation)).toHaveLength(2);
    expect(await status(installation)).toMatchObject({ result: "succeeded", through: "7" });

    // A copy that cannot be read back is a failed copy, and the next tick tries again.
    await writeCheckpoints(installation, 3, 7, 9);
    result = await installation.run(
      'export FAKE_DUMP_FILE="$WORK/missing.json"; anchors_upload || echo FAILED',
    );
    expect(result.output).toContain("FAILED");
    expect(await status(installation)).toMatchObject({
      result: "failed",
      reason:
        "the copy could not be read back from the anchors repository; the next tick tries again.",
      through: "7",
    });
    expect(await installation.exists("state/anchors-readback")).toBe(false);
    expect((await installation.run("anchors_upload")).code).toBe(0);
    expect(await status(installation)).toMatchObject({ result: "succeeded", through: "9" });
  });

  it("records why a copy failed, keeps the last copy, and tries again next time though the file is unchanged", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 3);
    expect((await installation.run("anchors_upload")).code).toBe(0);
    const copied = await status(installation);
    await writeCheckpoints(installation, 3, 4);
    // The backup service is down.
    await rm(path.join(installation.work, "fake", "running-label"));
    let result = await installation.run("anchors_upload || echo FAILED");
    expect(result.output).toContain("FAILED");
    const failed = await status(installation);
    expect(failed).toMatchObject({
      result: "failed",
      reason:
        "the backup service did not take the copy (it may be stopped, or the share unreachable); the next tick tries again.",
      through: "3",
      snapshot: copied.snapshot,
      "last-success": copied["last-success"],
    });
    // Back, with the file as it was when the copy failed: copied.
    await writeFile(path.join(installation.work, "fake", "running-label"), "x");
    result = await installation.run("anchors_upload");
    expect(result.code, result.output).toBe(0);
    expect(await status(installation)).toMatchObject({ result: "succeeded", through: "4" });
  });

  it("copies nothing from a share mounted without encryption, or a checkpoint file that is a link", async () => {
    let installation = await prepared();
    await writeCheckpoints(installation, 3);
    let result = await installation.run(
      "check_backup_transport() { printf not-encrypted; }; anchors_upload || echo FAILED",
    );
    expect(result.output).toContain("FAILED");
    expect((await status(installation)).reason).toBe(
      "the backup share is not mounted with encryption required; nothing was copied.",
    );
    expect(await anchorRuns(installation)).toEqual([]);

    installation = await prepared();
    await writeFile(path.join(installation.work, "elsewhere.json"), checkpointFile(3));
    await symlink(
      path.join(installation.work, "elsewhere.json"),
      path.join(installation.work, "state", "audit", "checkpoints.json"),
    );
    result = await installation.run("anchors_upload || echo FAILED");
    expect(result.output).toContain("FAILED");
    expect((await status(installation)).reason).toBe(
      "the checkpoint file is not a regular file; nothing was copied.",
    );
    expect(await anchorRuns(installation)).toEqual([]);
  });
});

describe("maintenance anchors", () => {
  const TICK = "command_maintenance_anchors; echo EXIT-0";

  it("copies, records, and rewrites the report while the instance's lock is free", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 5);
    const result = await installation.run(`lock_file="$WORK/instance.lock"\n${TICK}`);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("EXIT-0");
    expect(await anchorSnapshots(installation)).toHaveLength(1);
    const report = JSON.parse(
      (await installation.read("state/report/installation-report.json")) ?? "{}",
    );
    expect(report.backups.anchors).toEqual({
      lastAttempt: { result: "succeeded", at: (await status(installation)).attempted },
      lastCopy: { at: (await status(installation)).attempted, through: "5" },
    });
  });

  it("copies even while another run holds the instance's lock, and then leaves the report to it", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 5);
    const result = await installation.run(
      `lock_file="$WORK/instance.lock"; exec {held}>>"$lock_file"; flock -n "$held"\n( ${TICK} )`,
    );
    expect(result.code, result.output).toBe(0);
    expect(await anchorSnapshots(installation)).toHaveLength(1);
    const report = JSON.parse(
      (await installation.read("state/report/installation-report.json")) ?? "{}",
    );
    expect(report.backups?.anchors).toBeUndefined();
  });

  it("does nothing while another copy runs, or before the anchors repository is made", async () => {
    let installation = await prepared();
    await writeCheckpoints(installation, 5);
    let result = await installation.run(
      `lock_file="$WORK/instance.lock"; exec {held}>>"$WORK/state/anchors.lock"; flock -n "$held"\n( ${TICK} )`,
    );
    expect(result.output).toContain("being copied by another run");
    expect(result.output).toContain("EXIT-0");
    expect(await anchorSnapshots(installation)).toEqual([]);

    installation = await Installation.create();
    await installation.recordDestination();
    await mkdir(path.join(installation.work, "state", "audit"), { recursive: true });
    await writeCheckpoints(installation, 5);
    result = await installation.run(`lock_file="$WORK/instance.lock"\n${TICK}`);
    expect(result.output).toContain("EXIT-0");
    expect(await installation.exists("state/anchors-status")).toBe(false);
  });

  it("exits 1 with why when a copy fails, so the unit shows it", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 5);
    await rm(path.join(installation.work, "fake", "running-label"));
    const result = await installation.run(`lock_file="$WORK/instance.lock"\n${TICK}`);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "The off-host anchors were not copied: the backup service did not take the copy",
    );
    expect(result.output).not.toContain("EXIT-0");
  });

  it("shows the last copy and a failed try in status", async () => {
    const installation = await prepared();
    let result = await installation.run("backup_anchors_lines");
    expect(result.output).toBe(
      "  anchors             copied every 5 minutes when the checkpoint file changes; none yet\n",
    );
    await writeCheckpoints(installation, 5);
    await installation.run("anchors_upload");
    await rm(path.join(installation.work, "fake", "running-label"));
    await writeCheckpoints(installation, 5, 6);
    await installation.run("anchors_upload");
    result = await installation.run("backup_anchors_lines");
    const copied = await status(installation);
    expect(result.output).toBe(
      [
        `  anchors             copied every 5 minutes when the checkpoint file changes; last copy ${copied["last-success"]?.split(" ")[0]}: through checkpoint 5 (2027-06-03T10:05:00.123000Z), snapshot ${copied.snapshot?.slice(0, 8)}`,
        `  last anchors try    ${copied.attempted}: FAILED: the backup service did not take the copy (it may be stopped, or the share unreachable); the next tick tries again.`,
        "",
      ].join("\n"),
    );
  });
});

describe("the anchors in a quiesced backup (ADR 0102 §5 step 4)", () => {
  /**
   * quiesce_writers alone, its Docker calls stubbed: both writers run, and stop when asked; the
   * audit is sealed, the fence's watch and Core's checkpoint-file check are installer-backup-quiesced's.
   */
  const QUIESCE = [
    'one_shot_running() { :; }; writer_state() { [[ -e "$WORK/stopped-$1" ]] && printf stopped || printf running; }',
    'compose() { [[ "$1" != stop ]] || touch "$WORK/stopped-${*: -1}"; }',
    "wait_audit_sealed() { :; }; start_quiesce_watch() { :; }; checkpoint_file_check() { :; }",
    'mkdir -p -- "$WORK/staging"',
    'quiesce_writers 20270603T023000Z-0123abcd "$WORK/staging" && echo "ANCHORS [$quiesced_anchors]"',
  ].join("\n");

  it("copies the checkpoint the run is taken at, after the audit worker stopped, and names it for the manifest", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 9);
    const result = await installation.run(QUIESCE);
    expect(result.code, result.output).toBe(0);
    const copied = await status(installation);
    expect(result.output).toContain(`ANCHORS [9 ${copied.snapshot}]`);
    expect(await anchorSnapshots(installation)).toHaveLength(1);
    const manifest = await installation.run(
      `backup_kind=quiesced; quiesced_checkpoints=none; quiesced_anchors="9 ${copied.snapshot}"; backup_manifest r s d 1 f 2 m`,
    );
    expect(JSON.parse(manifest.output)).toMatchObject({
      kind: "quiesced",
      anchors: { through: "9", snapshot: copied.snapshot },
    });
    const none = await installation.run(
      "backup_kind=quiesced; quiesced_checkpoints=none; quiesced_anchors=; backup_manifest r s d 1 f 2 m",
    );
    expect(JSON.parse(none.output).anchors).toBeNull();
  });

  it("takes no run when the copy fails: nothing off the host would reach its state", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 9);
    await rm(path.join(installation.work, "fake", "running-label"));
    const result = await installation.run(QUIESCE);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      "the off-host anchors could not be copied before the run (the backup service did not take the copy",
    );
    expect(result.output).toContain("nothing was backed up.");
  });
});
