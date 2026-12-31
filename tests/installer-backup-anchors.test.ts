import { createHash } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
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
 * it, staged, read whole by Core's checkpoint reader, and copied to the anchors repository through the
 * backup service with the anchors credential alone and the staged copy read-only; one snapshot each
 * time the file changed, none when it didn't; a copy counted only once read back the same; every
 * failure recorded with why, the last copy carried forward, and the next tick trying again; a lock of
 * its own, never the instance's; and a quiesced backup that copies the very checkpoint file its run is
 * taken at, afresh, or takes no run. The fake Docker answers Core's reader from `checkpoint-lines`,
 * and refuses a file not listed there as Core refuses a file it can't read whole (Core's own reader on
 * damaged files: core/tests/audit-checkpoint-file-cli.test.ts). The real uploader and reader on a real
 * share and timer are in scripts/test-backup-share-host.sh.
 */

afterAll(removeScratch);

const INSTALLATION_ID = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const KEY_ID = "b".repeat(64);

/** A checkpoint file as the audit worker writes it: canonical JSON, checkpoints in ascending order. */
function checkpointFile(...sequences: number[]): string {
  return checkpointFileOf(INSTALLATION_ID, ...sequences);
}

/** Another installation's. */
const OTHER_INSTALLATION = "1a2b3c4d-5e6f-4a0b-8c1d-2e3f4a5b6c7d";

function checkpointFileOf(installationId: string, ...sequences: number[]): string {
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
    installationId,
    signingKeys: [{ keyId: KEY_ID, publicKey: "B".repeat(43) }],
  })}\n`;
}

/** The installation's image, as set_installation_id names it: Core's reader runs from it. */
const IMAGE = "image_tag=ekklesia-main:development-0f3c2a1b";

function run(installation: Installation, script: string) {
  return installation.run(`${IMAGE}\n${script}`);
}

async function prepared(): Promise<Installation> {
  const installation = await Installation.create();
  await installation.recordDestination();
  const result = await run(installation, `${SERVICE}\n${REPOSITORIES}`);
  expect(result.code, result.output).toBe(0);
  await mkdir(path.join(installation.work, "state", "audit"), { recursive: true });
  await writeFile(path.join(installation.work, "state", "audit", "signing-key.pub"), "PUBLIC\n");
  // Only what the anchors do is logged from here.
  await writeFile(path.join(installation.work, "docker-calls"), "");
  await writeFile(path.join(installation.work, "checkpoint-lines"), "");
  // The installation's own audit signing key's public half (the audit-key step).
  await mkdir(path.join(installation.work, "etc", "audit-key"), { recursive: true });
  await writeFile(path.join(installation.work, PUBLIC_KEY), OWN_KEY);
  return installation;
}

const sha256 = (content: string) => createHash("sha256").update(content).digest("hex");

const PUBLIC_KEY = "etc/audit-key/signing-key.pem.pub";
const OWN_KEY = "-----BEGIN PUBLIC KEY-----\nthis installation's\n-----END PUBLIC KEY-----\n";
const OTHER_KEY = "-----BEGIN PUBLIC KEY-----\nanother installation's\n-----END PUBLIC KEY-----\n";

/**
 * Core's reader's line for a checkpoint file, as checkpointFile writes it: the newest, or none; and
 * the key that signed it (this installation's own, unless said), or none (`null`).
 */
async function readable(
  installation: Installation,
  content: string,
  sequences: number[],
  options: { installationId?: string; signer?: string | null } = {},
) {
  const { installationId = INSTALLATION_ID, signer = OWN_KEY } = options;
  const newest = sequences.at(-1);
  const line =
    newest === undefined
      ? `empty ${installationId}`
      : `ok ${installationId} ${newest} ${String(newest % 10).repeat(64)}`;
  await appendFile(
    path.join(installation.work, "checkpoint-lines"),
    `${sha256(content)} ${signer === null ? "-" : sha256(signer)} ${line}\n`,
  );
}

/** The audit worker writes its checkpoint file, one Core's reader takes. */
async function writeCheckpoints(installation: Installation, ...sequences: number[]) {
  const content = checkpointFile(...sequences);
  await readable(installation, content, sequences);
  await writeFile(path.join(installation.work, "state", "audit", "checkpoints.json"), content);
}

/** What Core's reader was given: each copy's digest and path, and the key's path. */
async function checks(installation: Installation): Promise<string[]> {
  return installation.lines("checkpoint-checks").catch(() => [] as string[]);
}

const STAGED = "state/anchors-staging";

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

describe("anchors_upload", () => {
  it("copies a checked copy of the checkpoint file and the public key once each time it changed, read-only, with the anchors credential alone", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 3, 7);
    let result = await run(installation, 'anchors_upload && echo "UPLOADED $anchors_uploaded"');
    expect(result.code, result.output).toBe(0);
    const first = await status(installation);
    expect(first).toMatchObject({
      result: "succeeded",
      through: "7",
      digest: `sha256:${sha256(checkpointFile(3, 7))}`,
    });
    expect(first.snapshot).toMatch(/^[0-9a-f]{64}$/u);
    expect(first["checkpoint-at"]).toBeUndefined();
    expect(first["last-success"]).toBe(`${first.attempted} 7`);
    expect(result.output).toContain(`UPLOADED 7 ${first.snapshot}`);
    expect(await anchorSnapshots(installation)).toEqual([
      `== /audit/checkpoints.json\n${checkpointFile(3, 7)}== /audit/signing-key.pub\nPUBLIC\n`,
    ]);
    expect(first.installation).toBe(INSTALLATION_ID);
    // Core's reader read the staged copy, the one restic was given, before anything was copied,
    // with this installation's own public key.
    expect(await checks(installation)).toEqual([
      `${sha256(checkpointFile(3, 7))} ${installation.work}/${STAGED}/checkpoints.json ${installation.work}/${PUBLIC_KEY}`,
    ]);
    const calls = await installation.lines("docker-calls");
    const checked = calls.findIndex((line) => line.includes("audit-checkpoint-file.js"));
    expect(checked).toBeGreaterThanOrEqual(0);
    expect(calls[checked]).toContain(
      `-v ${installation.work}/${PUBLIC_KEY}:/check/signing-key.pem.pub:ro `,
    );
    expect(calls[checked]).toMatch(
      / core\/dist\/cli\/audit-checkpoint-file\.js \/check\/checkpoints\.json --key \/check\/signing-key\.pem\.pub$/u,
    );
    expect(checked).toBeLessThan(calls.findIndex((line) => line.includes("ekklesia-anchor")));
    const [upload, readBack] = await anchorRuns(installation);
    expect(upload).toContain(`--volume ${installation.work}/${STAGED}:/audit:ro`);
    expect(upload).not.toContain("state/audit:");
    expect(upload).toContain(
      "backup --json --host church-server --tag ekklesia-anchor /audit/checkpoints.json /audit/signing-key.pub",
    );
    // The copy is read back from the repository, with nothing of the host mounted.
    expect(readBack).toContain(`dump ${first.snapshot} /audit/checkpoints.json`);
    expect(readBack).not.toContain(":/audit");
    // Nothing of the data repository's or the keys repository's credentials reaches either.
    expect(`${upload}\n${readBack}`).not.toMatch(/credentials\/(data|keys)/u);
    expect(await installation.exists("state/anchors-readback")).toBe(false);
    expect(await installation.exists(STAGED)).toBe(false);

    // Unchanged: nothing copied or checked, and nothing named as copied by this call.
    result = await run(installation, 'anchors_upload && echo "UPLOADED [$anchors_uploaded]"');
    expect(result.output).toContain("UPLOADED []");
    expect(await anchorSnapshots(installation)).toHaveLength(1);
    expect(await anchorRuns(installation)).toHaveLength(2);
    expect(await checks(installation)).toHaveLength(1);

    // A new checkpoint: copied again, whole.
    await writeCheckpoints(installation, 3, 7, 8);
    expect((await run(installation, "anchors_upload")).code).toBe(0);
    expect(await anchorSnapshots(installation)).toHaveLength(2);
    expect((await status(installation)).through).toBe("8");
  });

  it("copies nothing before the first checkpoint file, and a file with no checkpoint yet as such", async () => {
    const installation = await prepared();
    let result = await run(installation, 'anchors_upload && echo "UPLOADED [$anchors_uploaded]"');
    expect(result.output).toContain("UPLOADED []");
    expect(await installation.exists("state/anchors-status")).toBe(false);
    await writeCheckpoints(installation);
    result = await run(installation, 'anchors_upload && echo "UPLOADED [$anchors_uploaded]"');
    expect(result.output).toMatch(/UPLOADED \[- [0-9a-f]{64}\]/u);
    expect(await status(installation)).toMatchObject({ result: "succeeded", through: "-" });
  });

  it("copies what was checked, though the audit worker replaces the file meanwhile", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 3, 7);
    // The worker replaces its file once the copy was checked, while restic reads.
    await readable(installation, checkpointFile(3, 7, 8), [3, 7, 8]);
    await writeFile(path.join(installation.work, "next.json"), checkpointFile(3, 7, 8));
    const result = await run(
      installation,
      [
        'eval "checked_$(declare -f checkpoint_file_check)"',
        'checkpoint_file_check() { checked_checkpoint_file_check "$@"; cp -- "$WORK/next.json" "$WORK/state/audit/checkpoints.json"; }',
        'anchors_upload && echo "UPLOADED $anchors_uploaded"',
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    const copied = await status(installation);
    expect(copied).toMatchObject({
      result: "succeeded",
      through: "7",
      digest: `sha256:${sha256(checkpointFile(3, 7))}`,
    });
    expect(result.output).toContain(`UPLOADED 7 ${copied.snapshot}`);
    expect(await anchorSnapshots(installation)).toEqual([
      `== /audit/checkpoints.json\n${checkpointFile(3, 7)}== /audit/signing-key.pub\nPUBLIC\n`,
    ]);
    // The file as it now is (8) is not what the copy holds: the next tick copies it.
    expect((await run(installation, "anchors_upload")).code).toBe(0);
    expect(await anchorSnapshots(installation)).toHaveLength(2);
    expect(await status(installation)).toMatchObject({ result: "succeeded", through: "8" });
  });

  it("counts a copy only once it is read back the same, and keeps the last copy until then", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 3, 7);
    expect((await run(installation, "anchors_upload")).code).toBe(0);
    const copied = await status(installation);

    // The repository gives back other bytes than were copied: a failed copy, though Core's reader
    // would take what it gave.
    await writeCheckpoints(installation, 3, 7, 8);
    await writeFile(path.join(installation.work, "held.json"), checkpointFile(3, 7, 9));
    await readable(installation, checkpointFile(3, 7, 9), [3, 7, 9]);
    let result = await run(
      installation,
      'export FAKE_DUMP_FILE="$WORK/held.json"; anchors_upload || echo "FAILED [$anchors_uploaded]"',
    );
    expect(result.output).toContain("FAILED []");
    expect(await status(installation)).toMatchObject({
      result: "failed",
      reason:
        "the copy read back from the anchors repository is not the file that was copied; the next tick tries again.",
      through: "7",
      digest: copied.digest,
      snapshot: copied.snapshot,
      "last-success": copied["last-success"],
    });
    expect(await installation.exists("state/anchors-readback")).toBe(false);
    expect(await installation.exists(STAGED)).toBe(false);

    // A copy that cannot be read back is a failed copy too.
    result = await run(
      installation,
      'export FAKE_DUMP_FILE="$WORK/missing.json"; anchors_upload || echo FAILED',
    );
    expect(result.output).toContain("FAILED");
    expect(await status(installation)).toMatchObject({
      result: "failed",
      reason:
        "the copy could not be read back from the anchors repository; the next tick tries again.",
      through: "7",
      snapshot: copied.snapshot,
    });
    expect(await installation.exists("state/anchors-readback")).toBe(false);

    // The next tick, the file unchanged, tries again.
    expect((await run(installation, "anchors_upload")).code).toBe(0);
    expect(await status(installation)).toMatchObject({
      result: "succeeded",
      through: "8",
      digest: `sha256:${sha256(checkpointFile(3, 7, 8))}`,
    });
  });

  it("copies nothing of a file Core's reader refuses, though its newest checkpoint's fields still read, and keeps the last copy", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 3, 7);
    expect((await run(installation, "anchors_upload")).code).toBe(0);
    const copied = await status(installation);

    // A torn file: its checkpoints, and the newest's fields, read as before, and more after them.
    const torn = `${checkpointFile(3, 7, 8).trimEnd()}{"checkpoints":[\n`;
    expect(torn).toContain(
      '"linkHash":"8888888888888888888888888888888888888888888888888888888888888888","seq":"8"',
    );
    await writeFile(path.join(installation.work, "state", "audit", "checkpoints.json"), torn);
    let result = await run(installation, 'anchors_upload || echo "FAILED [$anchors_uploaded]"');
    expect(result.output).toContain("FAILED []");
    const refused = await status(installation);
    expect(refused).toMatchObject({
      result: "failed",
      reason:
        "the platform's checkpoint reader refused the checkpoint file (anchor-file-invalid); nothing was copied, and the last copy stands.",
      through: "7",
      digest: copied.digest,
      snapshot: copied.snapshot,
      "last-success": copied["last-success"],
    });
    expect(await anchorSnapshots(installation)).toHaveLength(1);
    expect(await anchorRuns(installation)).toHaveLength(2);
    expect(await installation.exists(STAGED)).toBe(false);
    // Doctor's report still gives the last copy, through 7.
    result = await run(installation, "backup_anchors_json");
    expect(result.output).toContain(`"lastCopy":{"at":"${copied.attempted}","through":"7"}`);

    // Unchanged, it is read again next tick, and refused again: never taken as copied.
    expect((await run(installation, "anchors_upload || echo FAILED")).output).toContain("FAILED");
    expect(await checks(installation)).toHaveLength(3);
    expect(await anchorSnapshots(installation)).toHaveLength(1);

    // A reader that could not run at all is no reading either.
    await writeFile(path.join(installation.work, "fake", "checkpoint-reader-down"), "");
    await writeCheckpoints(installation, 3, 7, 8);
    expect((await run(installation, "anchors_upload || echo FAILED")).output).toContain("FAILED");
    expect(await status(installation)).toMatchObject({
      result: "failed",
      reason:
        "the checkpoint file could not be read with the platform's checkpoint reader; nothing was copied, and the next tick tries again.",
      through: "7",
      snapshot: copied.snapshot,
    });
    expect(await anchorSnapshots(installation)).toHaveLength(1);

    // Whole again: copied.
    await rm(path.join(installation.work, "fake", "checkpoint-reader-down"));
    expect((await run(installation, "anchors_upload")).code).toBe(0);
    expect(await status(installation)).toMatchObject({ result: "succeeded", through: "8" });
  });

  it("copies nothing of a valid file another installation's key signed, though it is further along, and keeps the last copy", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 3, 7);
    expect((await run(installation, "anchors_upload")).code).toBe(0);
    const copied = await status(installation);
    const refusal =
      "the checkpoint file's newest checkpoint is not signed with this installation's own audit signing key; nothing was copied, and the last copy stands.";

    // Whole, validly signed by its own installation's key, and at sequence 50.
    const foreign = checkpointFileOf(OTHER_INSTALLATION, 3, 7, 50);
    await readable(installation, foreign, [3, 7, 50], {
      installationId: OTHER_INSTALLATION,
      signer: OTHER_KEY,
    });
    // Unsigned, and naming this installation.
    const unsigned = checkpointFile(3, 7, 51);
    await readable(installation, unsigned, [3, 7, 51], { signer: null });
    for (const content of [foreign, unsigned]) {
      await writeFile(path.join(installation.work, "state", "audit", "checkpoints.json"), content);
      const result = await run(installation, 'anchors_upload || echo "FAILED [$anchors_uploaded]"');
      expect(result.output).toContain("FAILED []");
      expect(await status(installation)).toMatchObject({
        result: "failed",
        reason: refusal,
        through: "7",
        installation: INSTALLATION_ID,
        digest: copied.digest,
        snapshot: copied.snapshot,
        "last-success": copied["last-success"],
      });
      expect(await anchorSnapshots(installation)).toHaveLength(1);
      expect(await installation.exists(STAGED)).toBe(false);
    }
    // Doctor's report still gives the last copy, through 7, never 50.
    const report = await run(installation, "backup_anchors_json");
    expect(report.output).toContain(`"lastCopy":{"at":"${copied.attempted}","through":"7"}`);
    expect(report.output).not.toContain('"through":"50"');

    // A quiesced run's copy is held to the same.
    await writeFile(path.join(installation.work, "state", "audit", "checkpoints.json"), foreign);
    const quiesced = await run(
      installation,
      'anchors_upload "$WORK/state/audit/checkpoints.json" || echo FAILED',
    );
    expect(quiesced.output).toContain("FAILED");
    expect((await status(installation)).reason).toBe(refusal);
    expect(await anchorSnapshots(installation)).toHaveLength(1);
  });

  it("binds every copy to the installation the first signed copy named", async () => {
    const installation = await prepared();
    // Before the first checkpoint: copied as such, nothing to bind yet.
    await writeCheckpoints(installation);
    expect((await run(installation, "anchors_upload")).code).toBe(0);
    expect(await status(installation)).toMatchObject({ result: "succeeded", through: "-" });
    expect((await status(installation)).installation).toBeUndefined();
    await writeCheckpoints(installation, 3);
    expect((await run(installation, "anchors_upload")).code).toBe(0);
    const copied = await status(installation);
    expect(copied).toMatchObject({
      result: "succeeded",
      through: "3",
      installation: INSTALLATION_ID,
    });

    // Signed with this installation's key for another installation's audit (a key copied between
    // installations), or another installation's file with no checkpoint yet: neither is this one's.
    const signedForOther = checkpointFileOf(OTHER_INSTALLATION, 3, 60);
    await readable(installation, signedForOther, [3, 60], { installationId: OTHER_INSTALLATION });
    const emptyOther = checkpointFileOf(OTHER_INSTALLATION);
    await readable(installation, emptyOther, [], { installationId: OTHER_INSTALLATION });
    for (const content of [signedForOther, emptyOther]) {
      await writeFile(path.join(installation.work, "state", "audit", "checkpoints.json"), content);
      expect((await run(installation, "anchors_upload || echo FAILED")).output).toContain("FAILED");
      expect(await status(installation)).toMatchObject({
        result: "failed",
        reason:
          "the checkpoint file names another installation than the earlier copies; nothing was copied, and the last copy stands.",
        through: "3",
        installation: INSTALLATION_ID,
        snapshot: copied.snapshot,
      });
    }
    expect(await anchorSnapshots(installation)).toHaveLength(2);
    // This installation's again: copied.
    await writeCheckpoints(installation, 3, 4);
    expect((await run(installation, "anchors_upload")).code).toBe(0);
    expect(await status(installation)).toMatchObject({
      result: "succeeded",
      through: "4",
      installation: INSTALLATION_ID,
    });
  });

  it("copies nothing while the installation's own public key is missing", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 3);
    await rm(path.join(installation.work, PUBLIC_KEY));
    expect((await run(installation, "anchors_upload || echo FAILED")).output).toContain("FAILED");
    expect((await status(installation)).reason).toBe(
      `this installation's audit signing key has no public half (${installation.work}/${PUBLIC_KEY}), so no copy can be shown to be its own; nothing was copied.`,
    );
    expect(await checks(installation)).toEqual([]);
    expect(await anchorRuns(installation)).toEqual([]);
  });

  it("records why a copy failed, keeps the last copy, and tries again next time though the file is unchanged", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 3);
    expect((await run(installation, "anchors_upload")).code).toBe(0);
    const copied = await status(installation);
    await writeCheckpoints(installation, 3, 4);
    // The backup service is down.
    await rm(path.join(installation.work, "fake", "running-label"));
    let result = await run(installation, "anchors_upload || echo FAILED");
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
    result = await run(installation, "anchors_upload");
    expect(result.code, result.output).toBe(0);
    expect(await status(installation)).toMatchObject({ result: "succeeded", through: "4" });
  });

  it("copies nothing from a share mounted without encryption, or a checkpoint file that is a link", async () => {
    let installation = await prepared();
    await writeCheckpoints(installation, 3);
    let result = await run(
      installation,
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
    result = await run(installation, "anchors_upload || echo FAILED");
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
    const result = await run(installation, `lock_file="$WORK/instance.lock"\n${TICK}`);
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
    const result = await run(
      installation,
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
    let result = await run(
      installation,
      `lock_file="$WORK/instance.lock"; exec {held}>>"$WORK/state/anchors.lock"; flock -n "$held"\n( ${TICK} )`,
    );
    expect(result.output).toContain("being copied by another run");
    expect(result.output).toContain("EXIT-0");
    expect(await anchorSnapshots(installation)).toEqual([]);

    installation = await Installation.create();
    await installation.recordDestination();
    await mkdir(path.join(installation.work, "state", "audit"), { recursive: true });
    await writeCheckpoints(installation, 5);
    result = await run(installation, `lock_file="$WORK/instance.lock"\n${TICK}`);
    expect(result.output).toContain("EXIT-0");
    expect(await installation.exists("state/anchors-status")).toBe(false);
  });

  it("exits 1 with why when a copy fails, so the unit shows it", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 5);
    await rm(path.join(installation.work, "fake", "running-label"));
    const result = await run(installation, `lock_file="$WORK/instance.lock"\n${TICK}`);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "The off-host anchors were not copied: the backup service did not take the copy",
    );
    expect(result.output).not.toContain("EXIT-0");
  });

  it("reads a status an earlier version wrote, with the newest checkpoint's time", async () => {
    const installation = await prepared();
    const snapshot = "5".repeat(64);
    await writeFile(
      path.join(installation.work, "state", "anchors-status"),
      [
        "attempted=2027-06-03T10:10:00Z",
        "result=succeeded",
        `digest=sha256:${"e".repeat(64)}`,
        `snapshot=${snapshot}`,
        "through=5",
        "checkpoint-at=2027-06-03T10:05:00.123000Z",
        "last-success=2027-06-03T10:10:00Z 5 2027-06-03T10:05:00.123000Z",
        "",
      ].join("\n"),
    );
    let result = await run(installation, "backup_anchors_lines; backup_anchors_json");
    expect(result.output).toBe(
      [
        "  anchors             copied every 5 minutes when the checkpoint file changes; last copy 2027-06-03T10:10:00Z: through checkpoint 5, snapshot 55555555",
        '"anchors":{"lastAttempt":{"result":"succeeded","at":"2027-06-03T10:10:00Z"},"lastCopy":{"at":"2027-06-03T10:10:00Z","through":"5"}},',
      ].join("\n"),
    );
    // A failure after it carries the last copy forward.
    await rm(path.join(installation.work, "fake", "running-label"));
    await writeCheckpoints(installation, 5, 6);
    await run(installation, "anchors_upload");
    expect(await status(installation)).toMatchObject({
      result: "failed",
      through: "5",
      snapshot,
      "last-success": "2027-06-03T10:10:00Z 5 2027-06-03T10:05:00.123000Z",
    });
    result = await run(installation, "backup_anchors_lines");
    expect(result.output).toContain(
      "last copy 2027-06-03T10:10:00Z: through checkpoint 5, snapshot 55555555",
    );
  });

  it("shows the last copy and a failed try in status", async () => {
    const installation = await prepared();
    let result = await run(installation, "backup_anchors_lines");
    expect(result.output).toBe(
      "  anchors             copied every 5 minutes when the checkpoint file changes; none yet\n",
    );
    await writeCheckpoints(installation, 5);
    await run(installation, "anchors_upload");
    await rm(path.join(installation.work, "fake", "running-label"));
    await writeCheckpoints(installation, 5, 6);
    await run(installation, "anchors_upload");
    result = await run(installation, "backup_anchors_lines");
    const copied = await status(installation);
    expect(result.output).toBe(
      [
        `  anchors             copied every 5 minutes when the checkpoint file changes; last copy ${copied["last-success"]?.split(" ")[0]}: through checkpoint 5, snapshot ${copied.snapshot?.slice(0, 8)}`,
        `  last anchors try    ${copied.attempted}: FAILED: the backup service did not take the copy (it may be stopped, or the share unreachable); the next tick tries again.`,
        "",
      ].join("\n"),
    );
  });
});

describe("the anchors in a quiesced backup (ADR 0102 §5 step 4)", () => {
  /**
   * quiesce_writers alone, its Docker calls stubbed: both writers run, and stop when asked; the
   * audit is sealed, the fence's watch is installer-backup-quiesced's. Core's reader is the fake
   * Docker's, for the run's copy and the anchors' staged copy alike.
   */
  const QUIESCE = [
    'one_shot_running() { :; }; writer_state() { [[ -e "$WORK/stopped-$1" ]] && printf stopped || printf running; }',
    'compose() { [[ "$1" != stop ]] || touch "$WORK/stopped-${*: -1}"; }',
    "wait_audit_sealed() { :; }; start_quiesce_watch() { :; }",
    'mkdir -p -- "$WORK/staging"',
    'quiesce_writers 20270603T023000Z-0123abcd "$WORK/staging" && echo "ANCHORS [$quiesced_anchors] [$quiesced_checkpoints]"',
  ].join("\n");

  it("copies the checkpoint the run is taken at, after the audit worker stopped, and names it for the manifest", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 9);
    const result = await run(installation, QUIESCE);
    expect(result.code, result.output).toBe(0);
    const copied = await status(installation);
    expect(result.output).toContain(
      `ANCHORS [9 ${copied.snapshot}] [sha256:${sha256(checkpointFile(9))}]`,
    );
    expect(copied.digest).toBe(`sha256:${sha256(checkpointFile(9))}`);
    expect(await anchorSnapshots(installation)).toHaveLength(1);
    const manifest = await run(
      installation,
      `backup_kind=quiesced; quiesced_checkpoints=none; quiesced_anchors="9 ${copied.snapshot}"; backup_manifest r s d 1 f 2 m`,
    );
    expect(JSON.parse(manifest.output)).toMatchObject({
      kind: "quiesced",
      anchors: { through: "9", snapshot: copied.snapshot },
    });
    const none = await run(
      installation,
      "backup_kind=quiesced; quiesced_checkpoints=none; quiesced_anchors=; backup_manifest r s d 1 f 2 m",
    );
    expect(JSON.parse(none.output).anchors).toBeNull();
  });

  it("copies the run's own staged bytes afresh, never the live file or a snapshot the status remembers", async () => {
    const installation = await prepared();
    await writeCheckpoints(installation, 9);
    // The timer copied this very file before: its snapshot is gone from the repository since.
    expect((await run(installation, "anchors_upload")).code).toBe(0);
    const remembered = await status(installation);
    await rm(path.join(installation.work, ANCHORS, remembered.snapshot ?? ""));
    await rm(path.join(installation.work, ANCHORS, "..", "files", remembered.snapshot ?? ""), {
      recursive: true,
    });
    expect(await anchorSnapshots(installation)).toEqual([]);
    // And the live file is replaced once the run staged its copy (it takes the anchors' lock next).
    await writeFile(path.join(installation.work, "next.json"), checkpointFile(9, 10));
    const result = await run(
      installation,
      [
        'take_anchors_lock() { cp -- "$WORK/next.json" "$WORK/state/audit/checkpoints.json"; }',
        QUIESCE,
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    const copied = await status(installation);
    expect(copied.snapshot).not.toBe(remembered.snapshot);
    expect(result.output).toContain(
      `ANCHORS [9 ${copied.snapshot}] [sha256:${sha256(checkpointFile(9))}]`,
    );
    // What the repository holds is the run's copy, read back the same.
    expect(await anchorSnapshots(installation)).toEqual([
      `== /audit/checkpoints.json\n${checkpointFile(9)}== /audit/signing-key.pub\nPUBLIC\n`,
    ]);
    const [upload] = await anchorRuns(installation);
    expect(upload).toContain(`--volume ${installation.work}/${STAGED}:/audit:ro`);
    expect(await installation.read(`${STAGED}/checkpoints.json`)).toBeUndefined();
  });

  it("takes no run when the copy fails, is read back otherwise, or is refused: nothing off the host would reach its state", async () => {
    let installation = await prepared();
    await writeCheckpoints(installation, 9);
    await rm(path.join(installation.work, "fake", "running-label"));
    let result = await run(installation, QUIESCE);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      "the off-host anchors could not be copied before the run (the backup service did not take the copy",
    );
    expect(result.output).toContain("nothing was backed up.");
    expect(result.output).not.toContain("ANCHORS");

    installation = await prepared();
    await writeCheckpoints(installation, 9);
    await writeFile(path.join(installation.work, "held.json"), checkpointFile(9, 10));
    result = await run(installation, `export FAKE_DUMP_FILE="$WORK/held.json"\n${QUIESCE}`);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      "the off-host anchors could not be copied before the run (the copy read back from the anchors repository is not the file that was copied",
    );
    expect(result.output).not.toContain("ANCHORS");

    installation = await prepared();
    const torn = `${checkpointFile(9).trimEnd()}{\n`;
    await writeFile(path.join(installation.work, "state", "audit", "checkpoints.json"), torn);
    result = await run(installation, QUIESCE);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      "the off-host anchors could not be copied before the run (the platform's checkpoint reader refused the checkpoint file (anchor-file-invalid)",
    );
    expect(await anchorSnapshots(installation)).toEqual([]);
  });

  it("copies nothing, and names nothing, when the audit has no checkpoint file", async () => {
    const installation = await prepared();
    const result = await run(installation, QUIESCE);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("ANCHORS [] [none]");
    expect(await anchorRuns(installation)).toEqual([]);
  });
});
