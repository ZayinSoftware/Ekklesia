import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  INSTALLATION,
  Installation,
  REPOSITORIES,
  removeScratch,
  SERVICE,
  SHARE_DIRECTORY,
  SHARE_PASSWORD,
  SIGNING_KEY_FINGERPRINT,
} from "./backup-test-support.js";
import {
  kitCode,
  kitGrouped,
  kitGroups,
  kitKeys,
  kitRecord,
  recoveryCheck,
} from "./recovery-kit-support.js";

/**
 * A takeover's backups (ADR 0102 §13 step 4, §15; slice S8-4b2), with Docker and restic faked
 * (tests/fixtures/backup-service): the repositories the run came from are kept, never made again. This
 * host's new unattended keys are added to them with R and R′, typed at a terminal from record 1 and
 * proved by opening each repository first; K, typed from record 2, is proved by opening the keys
 * repository before any record shows it; and records 1 and 2 are made again, with the same R, R′ and K
 * and this host's new share and keys REST passwords, confirmed as at enrollment. Nothing typed reaches
 * a file, an argument or the output; the old host's keys stay, and status lists them; an interrupted
 * run asks again only for what it did not finish. A takeover from a recovery kit (ADR 0135 §7) keeps
 * the kit: its code is typed once, and only the share's new password is shown, to write on it. scripts/test-backup-share-host.sh proves it end to
 * end on a real share, after a real takeover restore.
 */

afterAll(removeScratch);

const RUN = "20261208T023000Z-0f3c2a1b";
const R = "AAAAABBBBBCCCCCDDDDDEEEEEFFFFFGGGGGHHHHH";
const R2 = "JJJJJKKKKKMMMMMNNNNNPPPPPQQQQQRRRRRSSSSS";
const K = "3333344444555556666677777AAAAABBBBBCCCCC";
const NEW_KEYS_PASSWORD = "TTTTTUUUUUVVVVVWWWWWXXXXXYYYYYZZZZZ22222";
const OLD_UNATTENDED = "a".repeat(64);
const OLD_UNATTENDED_ANCHORS = "b".repeat(64);
const TYPED = [R, R2, K, NEW_KEYS_PASSWORD];

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const grouped = (value: string) => value.replace(/(.{5})(?!$)/gu, "$1-");
const ADOPT = `${SERVICE}\n${REPOSITORIES}`;
const RECOVERY = "act_backup_recovery && verify_backup_recovery && echo RECOVERY-VERIFIED";
/** Record 1 confirmed from both copies, then record 2. */
const CONFIRMED = ["", R, R2, R, R2, "", NEW_KEYS_PASSWORD, K, NEW_KEYS_PASSWORD, K];

interface OldRepository {
  id: string;
  keys: Record<string, string>;
}

/** A repository the old host made: its identifier, and each key's identifier by the value it opens. */
async function oldRepository(
  installation: Installation,
  name: string,
  passwords: Record<string, string>,
): Promise<OldRepository> {
  const directory = path.join(installation.work, SHARE_DIRECTORY, name, "ekklesia");
  await mkdir(path.join(directory, "keys"), { recursive: true });
  await mkdir(path.join(directory, "snapshots"), { recursive: true });
  const id = repositoryId(name);
  await writeFile(path.join(directory, "config"), id);
  const keys: Record<string, string> = {};
  for (const [label, password] of Object.entries(passwords)) {
    const key = sha256(`key ${name} ${label}`);
    await writeFile(path.join(directory, "keys", key), sha256(password));
    keys[label] = key;
  }
  await writeFile(
    path.join(directory, "snapshots", sha256(`snapshot ${name}`)),
    "the old host's\n",
  );
  return { id, keys };
}

async function keyHashes(installation: Installation, name: string): Promise<string[]> {
  const directory = path.join(installation.work, SHARE_DIRECTORY, name, "ekklesia", "keys");
  return Promise.all(
    (await readdir(directory)).map(async (key) => readFile(path.join(directory, key), "utf8")),
  );
}

/** The identifier of the repository oldRepository makes under that name. */
const repositoryId = (name: string) => sha256(`config ${name}`);

/**
 * Instance `main`'s restore record: taken over from run RUN of computer church-server, naming the
 * repositories its restore read the run from by their identifiers, the share's unless given others.
 */
function restoreRecord(
  identities: Partial<Record<"data" | "anchors" | "keys", string>> = {},
): string {
  const named = {
    data: repositoryId("church-server"),
    anchors: repositoryId("church-server-anchors"),
    keys: repositoryId("church-server-keys"),
    ...identities,
  };
  return [
    "mode=takeover",
    `run=${RUN}`,
    "installation=0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b",
    "computer=church-server",
    ...Object.entries(named)
      .filter(([, identity]) => identity !== "")
      .map(([repository, identity]) => `${repository}-repository=${identity}`),
    "result=taken-over",
    "at=2026-12-08T04:00:00Z",
    "checked=expected-truncation",
    "anchors=7",
    `key=${"c3".repeat(32)}`,
    "",
  ].join("\n");
}

/** Instance `main`, taken over from run RUN of computer church-server, whose repositories are on the share. */
async function takenOver(): Promise<{
  installation: Installation;
  data: OldRepository;
  anchors: OldRepository;
  keys: OldRepository;
}> {
  const installation = await Installation.create();
  await installation.recordDestination();
  await writeFile(path.join(installation.work, "state", "restore"), restoreRecord());
  const data = await oldRepository(installation, "church-server", {
    unattended: OLD_UNATTENDED,
    recovery: R,
  });
  const anchors = await oldRepository(installation, "church-server-anchors", {
    unattended: OLD_UNATTENDED_ANCHORS,
    recovery: R2,
  });
  const keys = await oldRepository(installation, "church-server-keys", { k: K });
  return { installation, data, anchors, keys };
}

/** Every file under the installation's scratch directory but what was typed, and the values. */
async function everyFile(installation: Installation): Promise<string> {
  const contents: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const at = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(at);
      } else if (!["typed", "values"].includes(entry.name) || directory !== installation.work) {
        contents.push(at, await readFile(at, "utf8"));
      }
    }
  };
  await walk(installation.work);
  return contents.join("\n");
}

describe("a takeover's backups", () => {
  it("continue in the run's repositories, this host's keys added with R and R′ typed and proved first", async () => {
    const { installation, data, anchors } = await takenOver();
    const result = await installation.run(`${ADOPT}\nbackup_adoption_due || echo ADOPTED`, {
      typed: [R, R2],
    });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("REPOSITORIES-VERIFIED");
    expect(result.output).toContain("ADOPTED");
    expect(result.output).toContain(
      `This host's keys are in the repositories run ${RUN} came from. The old host's keys stay in them until ekklesia-install maintenance keys removes them, at a terminal, once that host is fenced (status lists them).`,
    );
    // Never made again: the same repositories, recorded, each with the old keys and this host's.
    expect(await installation.exists(`${SHARE_DIRECTORY}/../../../inits`)).toBe(false);
    expect(await installation.read("etc/backup/repositories")).toBe(
      `computer=church-server\ndata=${data.id}\nanchors=${anchors.id}\n`,
    );
    for (const [name, old, recovery] of [
      ["church-server", OLD_UNATTENDED, R],
      ["church-server-anchors", OLD_UNATTENDED_ANCHORS, R2],
    ] as const) {
      const hashes = await keyHashes(installation, name);
      expect(hashes).toHaveLength(3);
      expect(hashes).toEqual(expect.arrayContaining([sha256(old), sha256(recovery)]));
    }
    const terminal = (await installation.read("terminal")) ?? "";
    expect(terminal).toContain(
      `Instance main is a takeover of run ${RUN}: its backups continue in the repositories that run came`,
    );
    expect(terminal).toContain("Type R, the data repository's recovery key, from record 1");
    expect(terminal).toContain("Type R′, the anchors repository's recovery key, from record 1");
    // Their check codes, so a later run accepts them typed again; never the values.
    expect(await installation.lines("etc/backup/recovery.pending")).toEqual([
      `adopted=${RUN}`,
      expect.stringMatching(/^data-check=[A-Z2-7]{6}$/u),
      expect.stringMatching(/^anchors-check=[A-Z2-7]{6}$/u),
    ]);
    const calls = `${(await installation.read("docker-calls")) ?? ""}${(await installation.read("restic-calls")) ?? ""}`;
    const files = await everyFile(installation);
    for (const value of [R, R2]) {
      expect(result.output).not.toContain(value);
      expect(calls).not.toContain(value);
      expect(files.replace(terminal, "")).not.toContain(value);
    }
    expect(calls).toContain(
      "key add --new-password-file /credentials/key --host church-server --user unattended",
    );
  });

  it("make records 1 and 2 again with the same R, R′ and K, proved, and this host's new passwords", async () => {
    const { installation, data, anchors, keys } = await takenOver();
    expect((await installation.run(ADOPT, { typed: [R, R2] })).code).toBe(0);
    // Another run: R and R′ typed again, checked against their codes; then K, proved; then the records.
    const result = await installation.run(RECOVERY, {
      typed: [R, R2, K, ...CONFIRMED],
      values: [NEW_KEYS_PASSWORD],
    });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("RECOVERY-VERIFIED");

    const recorded = (await installation.read("etc/backup/recovery")) ?? "";
    expect(recorded).toMatch(
      new RegExp(
        `^made=\\d{4}-\\d{2}-\\d{2}\\ndata-key=${data.keys.recovery}\\nanchors-key=${anchors.keys.recovery}\\nkeys-repository=${keys.id}\\nkeys-key=${keys.keys.k}\\nsnapshot=[0-9a-f]{64}\\nsigning-key=sha256:[0-9a-f]{64}\\nadopted=${RUN}\\nkeys-place=ekklesia\\n$`,
        "u",
      ),
    );
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
    // R and R′ were there already: no key added again. K's repository holds the signing key once more.
    expect(await keyHashes(installation, "church-server")).toHaveLength(3);
    expect(await keyHashes(installation, "church-server-anchors")).toHaveLength(3);
    expect(await keyHashes(installation, "church-server-keys")).toEqual([sha256(K)]);
    const snapshots = await readdir(
      path.join(installation.work, SHARE_DIRECTORY, "church-server-keys", "ekklesia", "snapshots"),
    );
    expect(snapshots).toHaveLength(2);

    const terminal = (await installation.read("terminal")) ?? "";
    expect(terminal).toContain(
      `Instance main took over the repositories of run ${RUN}. Records 1 and 2 are made again:`,
    );
    expect(terminal).toContain(
      "Destroy the old copies of both records once the new ones are checked: they hold the same keys.",
    );
    expect(terminal.indexOf("Type K, the keys repository's key, from record 2")).toBeLessThan(
      terminal.indexOf("BACKUP RECOVERY RECORD 1 OF 2"),
    );
    const [, first = "", second = ""] = terminal.split(/BACKUP RECOVERY RECORD [12] OF 2/u);
    expect(first).toContain(SHARE_PASSWORD);
    expect(first).toContain(grouped(R));
    expect(first).toContain(grouped(R2));
    expect(second).toContain(grouped(NEW_KEYS_PASSWORD));
    expect(second).toContain(grouped(K));
    // The keys repository's new REST user, with this host's new password.
    expect(
      (await installation.lines("etc/backup/service/htpasswd")).map((line) => line.split(":")[0]),
    ).toEqual(["church-server", "church-server-anchors", "church-server-keys"]);

    const files = (await everyFile(installation)).replace(terminal, "");
    const calls = `${(await installation.read("docker-calls")) ?? ""}${(await installation.read("restic-calls")) ?? ""}`;
    for (const value of TYPED) {
      for (const form of [value, grouped(value)]) {
        expect(result.output).not.toContain(form);
        expect(calls).not.toContain(form);
        expect(files).not.toContain(form);
      }
    }

    const status = await installation.run("backup_recovery_status");
    expect(status.output).toContain(
      `R, R′ and the keys repository taken over with run ${RUN}'s repositories; records made again`,
    );
    expect(status.output).toContain(
      `data                a key the record does not name: ${data.keys.unattended?.slice(0, 8)}. Remove it at a terminal: ekklesia-install maintenance keys.`,
    );
    expect(status.output).toContain(
      `anchors             a key the record does not name: ${anchors.keys.unattended?.slice(0, 8)}. Remove it at a terminal: ekklesia-install maintenance keys.`,
    );
    // Taken over for good: the next run adopts nothing.
    const again = await installation.run(
      `[[ -z "$(backup_takeover_run)" ]] && ${ADOPT} && echo NOTHING-ASKED`,
      { typed: [] },
    );
    expect(again.output).toContain("NOTHING-ASKED");
  });

  it("wait, before any key is asked for, while the share has no room for this host's keys", async () => {
    const { installation, data, anchors } = await takenOver();
    const full = `dd() { echo "dd: failed to open '\${1#of=}': No space left on device" >&2; return 1; }`;
    const waiting = await installation.run(`${full}\n${ADOPT}`, { typed: [R, R2] });
    expect(waiting.code).not.toBe(0);
    expect(waiting.output).toContain(
      "the backup share is full, and this server's keys have to be written there before its backups can go on. What was restored is kept. Free some room on the share, then run the installer again: it goes on from here.",
    );
    expect((await installation.read("terminal")) ?? "").not.toContain("Type R");
    expect(await installation.exists("etc/backup/repositories")).toBe(false);
    expect(await keyHashes(installation, "church-server")).toHaveLength(2);
    expect(await keyHashes(installation, "church-server-anchors")).toHaveLength(2);
    // With room again, the next run goes on.
    const result = await installation.run(ADOPT, { typed: [R, R2] });
    expect(result.code, result.output).toBe(0);
    expect(await installation.read("etc/backup/repositories")).toBe(
      `computer=church-server\ndata=${data.id}\nanchors=${anchors.id}\n`,
    );
  });

  it("take R and R′ from memory in the run that typed them", async () => {
    const { installation } = await takenOver();
    const result = await installation.run(`${ADOPT}\n${RECOVERY}`, {
      typed: [R, R2, K, ...CONFIRMED],
      values: [NEW_KEYS_PASSWORD],
    });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("RECOVERY-VERIFIED");
    const terminal = (await installation.read("terminal")) ?? "";
    expect(terminal.split("Type R, the data repository's recovery key")).toHaveLength(2);
    expect(terminal).not.toContain("Type R (record 1)");
  });

  it("add and record nothing in a repository the restore did not read, though R or R′ opens it", async () => {
    // The share holds, at the run's paths, repositories the restore never read (another share's, or
    // another opened by the same recovery key): each one's identifier differs from the record's.
    for (const [repository, typed, refusal] of [
      [
        "church-server",
        [R],
        `the data repository at /church-server/ekklesia is not the one run ${RUN} was restored from: its identifier differs from the one the restore read, though R opens it. Nothing was added or recorded; check BACKUP_SHARE.`,
      ],
      [
        "church-server-anchors",
        [R, R2],
        `the anchors repository at /church-server-anchors/ekklesia is not the one run ${RUN} was restored from: its identifier differs from the one the restore read, though R′ opens it. Nothing was added or recorded; check BACKUP_SHARE.`,
      ],
    ] as const) {
      const { installation } = await takenOver();
      await writeFile(
        path.join(installation.work, SHARE_DIRECTORY, repository, "ekklesia", "config"),
        sha256("another repository"),
      );
      const result = await installation.run(ADOPT, { typed: [...typed] });
      expect(result.code, repository).not.toBe(0);
      expect(result.output, repository).toContain(refusal);
      // Both repositories untouched: every typed key proved first, and nothing added to either.
      expect(await keyHashes(installation, "church-server"), repository).toHaveLength(2);
      expect(await keyHashes(installation, "church-server-anchors"), repository).toHaveLength(2);
      expect(await installation.exists("etc/backup/recovery.pending"), repository).toBe(false);
      expect(await installation.exists("etc/backup/repositories"), repository).toBe(false);
      expect(await installation.exists(`${SHARE_DIRECTORY}/../../../inits`), repository).toBe(
        false,
      );
    }
    // A restore record that names no repository it read binds the takeover to none: nothing is added.
    const { installation } = await takenOver();
    await writeFile(
      path.join(installation.work, "state", "restore"),
      restoreRecord({ anchors: "none" }),
    );
    const result = await installation.run(ADOPT, { typed: [R, R2] });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      `the restore of run ${RUN} records no anchors repository it read the run from, so the anchors repository at /church-server-anchors/ekklesia cannot be taken for that run's. Nothing was added or recorded`,
    );
    expect(await keyHashes(installation, "church-server")).toHaveLength(2);
    expect(await keyHashes(installation, "church-server-anchors")).toHaveLength(2);
  });

  it("verify the recorded repositories against the restore's until the records are made again", async () => {
    const { installation } = await takenOver();
    expect((await installation.run(ADOPT, { typed: [R, R2] })).code).toBe(0);
    // The record of the repositories this host's keys were added to, then the restore's naming another.
    await writeFile(
      path.join(installation.work, "state", "restore"),
      restoreRecord({ data: sha256("another repository") }),
    );
    const result = await installation.run(
      `verify_backup_repositories || echo UNVERIFIED\n${REPOSITORIES}`,
      { typed: [] },
    );
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("UNVERIFIED");
    expect(result.output).toContain(
      `the data repository at /church-server/ekklesia is not the one run ${RUN} was restored from: its identifier differs from the one the restore read, though this host's key opens it.`,
    );
    expect(result.output).not.toContain("REPOSITORIES-VERIFIED");
  });

  it("add nothing when R or R′ does not open its repository", async () => {
    const { installation } = await takenOver();
    const result = await installation.run(ADOPT, {
      typed: [R2, "not a key", `C${R.slice(1)}`.toLowerCase()],
    });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      "R was not typed as recorded: what was typed does not open the data repository. Nothing was added",
    );
    const terminal = (await installation.read("terminal")) ?? "";
    expect(terminal).toContain(
      "That is not R: it does not open the data repository (attempt 3 of 3).",
    );
    expect(await keyHashes(installation, "church-server")).toHaveLength(2);
    expect(await keyHashes(installation, "church-server-anchors")).toHaveLength(2);
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
    expect(await installation.exists("etc/backup/repositories")).toBe(false);
  });

  it("show no record until K opens the keys repository", async () => {
    const { installation } = await takenOver();
    expect((await installation.run(ADOPT, { typed: [R, R2] })).code).toBe(0);
    const result = await installation.run(RECOVERY, {
      typed: [R, R2, R, R2, R],
      values: [NEW_KEYS_PASSWORD],
    });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      "K was not typed as recorded: what was typed does not open the keys repository. Nothing more was added",
    );
    const terminal = (await installation.read("terminal")) ?? "";
    expect(terminal).toContain(
      "That is not K: it does not open the keys repository (attempt 3 of 3).",
    );
    expect(terminal).not.toContain("BACKUP RECOVERY RECORD");
    expect(await installation.exists("etc/backup/recovery")).toBe(false);
    expect((await installation.read("etc/backup/recovery.pending")) ?? "").not.toContain("made=");
  });

  it("show no record when K opens a keys repository the restore did not read", async () => {
    const { installation } = await takenOver();
    expect((await installation.run(ADOPT, { typed: [R, R2] })).code).toBe(0);
    await writeFile(
      path.join(installation.work, SHARE_DIRECTORY, "church-server-keys", "ekklesia", "config"),
      sha256("another repository"),
    );
    const result = await installation.run(RECOVERY, {
      typed: [R, R2, K],
      values: [NEW_KEYS_PASSWORD],
    });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      `the keys repository at /church-server-keys/ekklesia is not the one run ${RUN} was restored from: its identifier differs from the one the restore read, though K opens it.`,
    );
    expect((await installation.read("terminal")) ?? "").not.toContain("BACKUP RECOVERY RECORD");
    expect((await installation.read("etc/backup/recovery.pending")) ?? "").not.toContain("made=");
    expect(
      await readdir(
        path.join(
          installation.work,
          SHARE_DIRECTORY,
          "church-server-keys",
          "ekklesia",
          "snapshots",
        ),
      ),
    ).toHaveLength(1);
  });

  it("never make a keys repository, or write another, after an interruption once the records are confirmed", async () => {
    // Killed just after the records were confirmed and their progress saved, before anything was added.
    const confirmed = [
      'eval "original_$(declare -f recovery_progress_add)"',
      'recovery_progress_add() { original_recovery_progress_add "$@"; [[ "$1" != made ]] || kill -KILL "$$" "$BASHPID"; }',
      RECOVERY,
    ].join("\n");
    const keysDirectory = (installation: Installation) =>
      path.join(installation.work, SHARE_DIRECTORY, "church-server-keys");
    for (const change of ["gone", "another"] as const) {
      const { installation } = await takenOver();
      expect((await installation.run(ADOPT, { typed: [R, R2] })).code).toBe(0);
      const killed = await installation.run(confirmed, {
        typed: [R, R2, K, ...CONFIRMED],
        values: [NEW_KEYS_PASSWORD],
      });
      expect(killed.code, change).not.toBe(0);
      expect(await installation.read("etc/backup/recovery.pending"), change).toContain("made=");
      const { rm } = await import("node:fs/promises");
      if (change === "gone") {
        await rm(keysDirectory(installation), { recursive: true });
      } else {
        // Another repository K opens, at the same path.
        await writeFile(
          path.join(keysDirectory(installation), "ekklesia", "config"),
          sha256("another repository"),
        );
      }
      const resumed = await installation.run(RECOVERY, {
        typed: [R, R2, NEW_KEYS_PASSWORD, K],
      });
      expect(resumed.code, change).not.toBe(0);
      expect(resumed.output, change).toContain(
        change === "gone"
          ? `the keys repository run ${RUN} was restored from is gone from the share (/church-server-keys/ekklesia): a takeover's signing key is backed up only in it, and nothing was made in its place. Nothing was written`
          : `the keys repository at /church-server-keys/ekklesia is not the one run ${RUN} was restored from: its identifier differs from the one the restore read, though K opens it. Nothing was written`,
      );
      // No repository made in its place, nothing written to another, and no record.
      expect(await installation.exists(`${SHARE_DIRECTORY}/../../../inits`), change).toBe(false);
      if (change === "gone") {
        expect(await installation.exists(`${SHARE_DIRECTORY}/church-server-keys`), change).toBe(
          false,
        );
      } else {
        expect(
          await readdir(path.join(keysDirectory(installation), "ekklesia", "snapshots")),
          change,
        ).toHaveLength(1);
      }
      expect(await installation.exists("etc/backup/recovery"), change).toBe(false);
      expect(await installation.read("etc/backup/recovery.pending"), change).not.toContain(
        "keys-repository=",
      );
    }
  });

  it("never make records 1 and 2 anew for a takeover", async () => {
    const { installation } = await takenOver();
    expect((await installation.run(ADOPT, { typed: [R, R2] })).code).toBe(0);
    const { rm } = await import("node:fs/promises");
    await rm(path.join(installation.work, "etc/backup/recovery.pending"));
    const result = await installation.run(RECOVERY, { typed: [...CONFIRMED] });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      `instance main is a takeover of run ${RUN}: its recovery kit stays, or its records are made again with the R, R′ and K that run's repositories hold`,
    );
    expect((await installation.read("terminal")) ?? "").not.toContain("BACKUP RECOVERY RECORD");
    expect(await keyHashes(installation, "church-server")).toHaveLength(3);
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
  });

  it("need a terminal, and add nothing without one", async () => {
    const { installation } = await takenOver();
    expect(
      (await installation.run(`${SERVICE}\nbackup_adoption_due && echo DUE`)).output,
    ).toContain("DUE");
    const result = await installation.run(ADOPT);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      `instance main is a takeover of run ${RUN}: its backups continue in the repositories that run came from, and this host's keys are added to them with the recovery kit (or R and R′ from record 1), typed at a terminal.`,
    );
    expect(await keyHashes(installation, "church-server")).toHaveLength(2);
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
  });

  it("refuse a share without the run's repositories, and make none", async () => {
    const { installation } = await takenOver();
    await writeFile(
      path.join(installation.work, SHARE_DIRECTORY, "church-server-anchors", "ekklesia", "config"),
      "",
    );
    const { rm } = await import("node:fs/promises");
    await rm(path.join(installation.work, SHARE_DIRECTORY, "church-server-anchors"), {
      recursive: true,
    });
    const result = await installation.run(ADOPT, { typed: [R, R2] });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      `a takeover's backups continue in the repositories run ${RUN} came from, and the share holds no anchors repository at /church-server-anchors/ekklesia. Nothing was made`,
    );
    expect(await installation.exists(`${SHARE_DIRECTORY}/church-server-anchors`)).toBe(false);
    expect(await keyHashes(installation, "church-server")).toHaveLength(2);
  });

  it("ask again, after an interrupted run, only for what it did not finish", async () => {
    const { installation } = await takenOver();
    const failing = [
      "eval \"$(declare -f restic_run | sed '1s/restic_run/real_restic_run/')\"",
      'restic_run() { if [[ "$1" == anchors && " $* " == *" key add "* ]]; then return 1; fi; real_restic_run "$@"; }',
      ADOPT,
    ].join("\n");
    const interrupted = await installation.run(failing, { typed: [R, R2] });
    expect(interrupted.code).not.toBe(0);
    expect(interrupted.output).toContain(
      "this host's key could not be added to the anchors repository",
    );
    expect(await keyHashes(installation, "church-server")).toHaveLength(3);
    expect(await keyHashes(installation, "church-server-anchors")).toHaveLength(2);
    expect(await installation.read("etc/backup/recovery.pending")).toContain(`adopted=${RUN}`);

    await writeFile(path.join(installation.work, "terminal"), "");
    const resumed = await installation.run(`${ADOPT}\n${RECOVERY}`, {
      typed: [R2, R, K, ...CONFIRMED],
      values: [NEW_KEYS_PASSWORD],
    });
    expect(resumed.code, resumed.output).toBe(0);
    expect(resumed.output).toContain("RECOVERY-VERIFIED");
    const terminal = (await installation.read("terminal")) ?? "";
    expect(terminal).not.toContain("Type R, the data repository's recovery key");
    expect(terminal).toContain("Type R′, the anchors repository's recovery key");
    expect(terminal).toContain("Type R (record 1) from your record");
    expect(await keyHashes(installation, "church-server-anchors")).toHaveLength(3);
  });

  it("continue under the run's computer, and refuse another", async () => {
    const { installation } = await takenOver();
    const stubs = [
      "check_share_credentials() { :; }; resolve_backup_schedule() { :; }",
      'for program in systemd-escape; do printf "#!/bin/sh\\n" >"$WORK/bin/$program"; chmod 755 "$WORK/bin/$program"; done',
      'answers[BACKUP_SHARE_CREDENTIALS]="$WORK/share.credentials"',
    ].join("\n");
    const other = await installation.run(`${stubs}\nresolve_backup_answers`, {
      answers: { BACKUP_SHARE: "//nas.example.org/backups", BACKUP_COMPUTER: "other-server" },
    });
    expect(other.code).not.toBe(0);
    expect(other.output).toContain(
      `a takeover's backups continue in the repositories its run came from: BACKUP_COMPUTER must be church-server, run ${RUN}'s.`,
    );
    const unset = await installation.run(
      `${stubs}\nresolve_backup_answers && echo "computer=\${answers[BACKUP_COMPUTER]}"`,
      { answers: { BACKUP_SHARE: "//nas.example.org/backups" } },
    );
    expect(unset.code, unset.output).toBe(0);
    expect(unset.output).toContain("computer=church-server");
  });
});

describe("a takeover's backups, from a recovery kit", () => {
  const KIT = kitCode("ABCDEFGHJKLMNPQRSTUVWXYZ");
  const OTHER_KIT = kitCode("ZYXWVUTSRQPNMLKJHGFEDCBA");
  const KEYS = kitKeys(KIT);
  const KIT_RECORD = `${SHARE_DIRECTORY}/church-server-keys/kits/kit-3`;
  const RECORD = kitRecord(KIT, {
    kit: 3,
    made: "2026-12-05",
    installation: INSTALLATION,
    computer: "church-server",
    data: repositoryId("church-server"),
    anchors: repositoryId("church-server-anchors"),
    keys: repositoryId("church-server-keys"),
    signingKey: SIGNING_KEY_FINGERPRINT,
  });

  /** Instance `main`, taken over from run RUN with kit 3, whose repositories and record are on the share. */
  async function takenOverWithKit(): Promise<{
    installation: Installation;
    data: OldRepository;
    anchors: OldRepository;
    keys: OldRepository;
  }> {
    const installation = await Installation.create();
    await installation.recordDestination();
    await writeFile(path.join(installation.work, "state", "restore"), restoreRecord());
    const data = await oldRepository(installation, "church-server", {
      unattended: OLD_UNATTENDED,
      recovery: KEYS.data,
    });
    const anchors = await oldRepository(installation, "church-server-anchors", {
      unattended: OLD_UNATTENDED_ANCHORS,
      recovery: KEYS.anchors,
    });
    const keys = await oldRepository(installation, "church-server-keys", { k: KEYS.keys });
    await mkdir(path.dirname(path.join(installation.work, KIT_RECORD)), { recursive: true });
    await writeFile(path.join(installation.work, KIT_RECORD), RECORD);
    return { installation, data, anchors, keys };
  }

  it("continue with the same kit: its code typed once, and only the share's new password to write on it", async () => {
    const { installation, data, anchors, keys } = await takenOverWithKit();
    const result = await installation.run(`${ADOPT}\n${RECOVERY}`, {
      // The code; then Enter, once the new login is on the kit. Nothing else is asked.
      typed: [kitGrouped(KIT), "", "never asked"],
      kit: "NEVERMADE",
    });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("REPOSITORIES-VERIFIED");
    expect(result.output).toContain("RECOVERY-VERIFIED");
    expect(result.output).toContain("Recovery kit 3 opens every backup");

    const terminal = (await installation.read("terminal")) ?? "";
    expect(terminal.split("Type ")).toHaveLength(2);
    expect(terminal).toContain("RECOVERY KIT 3 KEEPS WORKING, with the same code.");
    expect(terminal).toContain("Write it on every copy of the kit:");
    expect(terminal).toContain(`Password:         ${SHARE_PASSWORD}`);
    expect(terminal).not.toContain("BACKUP RECOVERY RECORD");
    expect(terminal).not.toContain("CONFIDENTIAL");
    expect(terminal.endsWith("\u001b[H\u001b[2J\u001b[3J")).toBe(true);

    expect(await installation.read("etc/backup/recovery")).toMatch(
      new RegExp(
        `^made=2026-12-05\\ndata-key=${data.keys.recovery}\\nanchors-key=${anchors.keys.recovery}\\nkeys-repository=${keys.id}\\nkeys-key=${keys.keys.k}\\nsnapshot=[0-9a-f]{64}\\nsigning-key=sha256:[0-9a-f]{64}\\nkit=3\\nkit-record=sha256:${sha256(RECORD)}\\nkit-check=${recoveryCheck(KIT)}\\nadopted=${RUN}\\nkeys-place=ekklesia\\n$`,
        "u",
      ),
    );
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
    // The kit's record is as it was, and each repository has this host's key beside the kit's.
    expect(await installation.read(KIT_RECORD)).toBe(RECORD);
    expect(await keyHashes(installation, "church-server")).toHaveLength(3);
    expect(await keyHashes(installation, "church-server-anchors")).toHaveLength(3);
    expect(await keyHashes(installation, "church-server-keys")).toEqual([sha256(KEYS.keys)]);
    expect(await installation.exists("kits-made")).toBe(false);

    const files = (await everyFile(installation)).replace(terminal, "");
    const calls = `${(await installation.read("docker-calls")) ?? ""}${(await installation.read("restic-calls")) ?? ""}`;
    for (const value of [KIT, kitGrouped(KIT), ...Object.values(KEYS)]) {
      expect(result.output).not.toContain(value);
      expect(calls).not.toContain(value);
      expect(files).not.toContain(value);
    }
    const status = await installation.run("backup_recovery_status");
    expect(status.output).toContain(
      `recovery kit 3, made 2026-12-05, which came with run ${RUN}'s repositories; kept off this host`,
    );
    expect(status.output).toContain("a key the record does not name");
  });

  it("continue with the kit the setup page was given, with nobody at a terminal", async () => {
    const { installation } = await takenOverWithKit();
    const file = path.join(installation.work, "given-kit");
    const given = `kit_file=${file}`;
    await writeFile(file, `code=${OTHER_KIT}\n`, { mode: 0o600 });
    const refused = await installation.run(`${given}\n${ADOPT}`);
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain(
      "the recovery kit given does not open the data repository: it is another installation's, or an older one. Nothing was added.",
    );
    expect(await keyHashes(installation, "church-server")).toHaveLength(2);
    await writeFile(file, `code=${KIT}\n`);
    // Interrupted between the two steps: the second run has the same file.
    expect((await installation.run(`${given}\n${ADOPT}`)).code).toBe(0);
    const result = await installation.run(`${given}\n${RECOVERY}`);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("RECOVERY-VERIFIED");
    expect(await installation.read("etc/backup/recovery")).toContain(
      `kit=3\nkit-record=sha256:${sha256(RECORD)}\nkit-check=${recoveryCheck(KIT)}\nadopted=${RUN}\n`,
    );
    expect(await keyHashes(installation, "church-server")).toHaveLength(3);
    expect(await keyHashes(installation, "church-server-anchors")).toHaveLength(3);
    expect(await installation.read(KIT_RECORD)).toBe(RECORD);
    expect(await installation.read("terminal")).toBeUndefined();
  });

  it("ask for the kit again in another run, and take no other", async () => {
    const { installation } = await takenOverWithKit();
    expect((await installation.run(ADOPT, { typed: [KIT] })).code).toBe(0);
    expect(await installation.lines("etc/backup/recovery.pending")).toEqual([
      `adopted=${RUN}`,
      `kit-check=${recoveryCheck(KIT)}`,
    ]);
    expect((await installation.run("backup_recovery_status")).output).toContain(
      `TAKING OVER run ${RUN}'s repositories: a run of the installer at a terminal finishes it, with the recovery kit`,
    );
    const result = await installation.run(RECOVERY, { typed: [OTHER_KIT, KIT, ""] });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("RECOVERY-VERIFIED");
    expect(await installation.read("terminal")).toContain(
      "That is not this installation's recovery kit (attempt 1 of 3).",
    );
  });

  it("add nothing with a kit that opens neither repository, and ask for another", async () => {
    const { installation } = await takenOverWithKit();
    const refused = await installation.run(ADOPT, { typed: [OTHER_KIT, OTHER_KIT, OTHER_KIT] });
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain(
      "The recovery kit's code was not typed as recorded: what was typed does not open the data repository.",
    );
    expect(await keyHashes(installation, "church-server")).toHaveLength(2);
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
    const right = await installation.run(ADOPT, { typed: [OTHER_KIT, KIT] });
    expect(right.code, right.output).toBe(0);
    expect(await installation.read("terminal")).toContain(
      "That recovery kit does not open the data repository: it is another installation's, or an older one (attempt 1 of 3).",
    );
    expect(await keyHashes(installation, "church-server-anchors")).toHaveLength(3);
  });

  it("write the kit's record again when it is gone from the share", async () => {
    const { installation } = await takenOverWithKit();
    const { rm } = await import("node:fs/promises");
    await rm(path.join(installation.work, KIT_RECORD));
    // Asked for as record 1's R, since no kit is known of; the code is taken there.
    const result = await installation.run(`${ADOPT}\n${RECOVERY}`, {
      typed: [kitGroups(KIT).join(" "), ""],
    });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("RECOVERY-VERIFIED");
    const [made = ""] = await installation.lines("etc/backup/recovery");
    expect(await installation.read(KIT_RECORD.replace("kit-3", "kit-1"))).toBe(
      kitRecord(KIT, {
        kit: 1,
        made: made.replace("made=", ""),
        installation: INSTALLATION,
        computer: "church-server",
        data: repositoryId("church-server"),
        anchors: repositoryId("church-server-anchors"),
        keys: repositoryId("church-server-keys"),
        signingKey: SIGNING_KEY_FINGERPRINT,
      }),
    );
  });
});
