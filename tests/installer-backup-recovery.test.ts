import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  Installation,
  REPOSITORIES,
  removeScratch,
  SERVICE,
  SHARE,
  SHARE_DIRECTORY,
  SHARE_PASSWORD,
} from "./backup-test-support.js";

/**
 * The installer's attended backup-recovery step (ADR 0102 §12; decision B3; slice S6a; terminal-only
 * records, decided 2026-12-06), with Docker and restic faked (tests/fixtures/backup-service): R, R′,
 * the keys repository's REST password and K are generated in memory and shown, one record at a time,
 * on the terminal alone, as two records with no credential on both; nothing is added until every value
 * has been typed back from both copies of its record; nothing of a record reaches a file, an argument
 * or the output; an interrupted run takes the values it still needs typed from the records, checked
 * against their check codes, finds a key already added, and never replaces what was confirmed; without
 * a terminal, or with shell tracing on, nothing is made; the signing key is backed up in the keys
 * repository alone; and discard refuses once there is a backup. That the keys repository and R read the repositories directly from
 * the share, without the server, is proved by scripts/test-backup-share-host.sh.
 */

afterAll(removeScratch);

const R = "AAAAABBBBBCCCCCDDDDDEEEEEFFFFFGGGGGHHHHH";
const R2 = "JJJJJKKKKKMMMMMNNNNNPPPPPQQQQQRRRRRSSSSS";
const KEYS_PASSWORD = "TTTTTUUUUUVVVVVWWWWWXXXXXYYYYYZZZZZ22222";
const K = "3333344444555556666677777AAAAABBBBBCCCCC";
const VALUES = [R, R2, KEYS_PASSWORD, K];

/** The check code, computed independently of the installer: RFC 4648 base32 of SHA-256's first bytes. */
function check(value: string): string {
  const digest = createHash("sha256").update(`ekklesia recovery check ${value}`).digest();
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const byte of digest.subarray(0, 5)) {
    bits += byte.toString(2).padStart(8, "0");
  }
  let code = "";
  for (let index = 0; index < 30; index += 5) {
    code += alphabet[Number.parseInt(bits.slice(index, index + 5), 2)];
  }
  return code;
}

const grouped = (value: string) => value.replace(/(.{5})(?!$)/gu, "$1-");
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const RECOVERY = "act_backup_recovery && verify_backup_recovery && echo RECOVERY-VERIFIED";
/** What enrolling them makes due (installer-backup-schedule.test.ts runs it). */
const FIRST_DUE = "first-backup=due\nfirst-check=due\n";
/** Enter, then record 1's values from each copy; Enter, then record 2's, the same way. */
const CONFIRMED = ["", R, R2, R, R2, "", KEYS_PASSWORD, K, KEYS_PASSWORD, K];

/** <function> as it is, then the run killed, as an interruption would end it. */
function killAfter(name: string): string {
  return [
    `eval "original_$(declare -f ${name})"`,
    `${name}() { original_${name} "$@"; kill -KILL "$$" "$BASHPID"; }`,
  ].join("\n");
}

/** The recovery record written, then the run killed before anything more. */
const killAfterRecord = [
  'eval "original_$(declare -f write_file)"',
  'write_file() { original_write_file "$@"; [[ "$1" != "$(backup_recovery_file)" ]] || kill -KILL "$$" "$BASHPID"; }',
].join("\n");

async function prepared(): Promise<Installation> {
  const installation = await Installation.create();
  await installation.recordDestination();
  const result = await installation.run(`${SERVICE}\n${REPOSITORIES}`);
  expect(result.code, result.output).toBe(0);
  return installation;
}

/** Every file under the installation's scratch directory but the terminal and what was typed. */
async function everyFile(installation: Installation): Promise<string> {
  const contents: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const at = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(at);
      } else if (
        !["terminal", "typed", "values"].includes(entry.name) ||
        directory !== installation.work
      ) {
        contents.push(at, await readFile(at, "utf8"));
      }
    }
  };
  await walk(installation.work);
  return contents.join("\n");
}

async function keyHashes(installation: Installation, repository: string): Promise<string[]> {
  const directory = path.join(installation.work, SHARE_DIRECTORY, repository, "ekklesia", "keys");
  return Promise.all(
    (await readdir(directory)).map(async (key) => readFile(path.join(directory, key), "utf8")),
  );
}

describe("the recovery keys and records", () => {
  it("are shown once, on the terminal, as two records with no credential on both", async () => {
    const installation = await prepared();
    const result = await installation.run(RECOVERY, { typed: CONFIRMED, values: VALUES });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("RECOVERY-VERIFIED");

    const terminal = (await installation.read("terminal")) ?? "";
    const [, first = "", second = ""] = terminal.split(/BACKUP RECOVERY RECORD [12] OF 2/u);
    // Record 1: the share, its account, the data and anchors repositories, R and R′.
    expect(first).toContain(SHARE);
    expect(first).toContain(SHARE_PASSWORD);
    expect(first).toContain("ekklesia-backups/church-server/ekklesia");
    expect(first).toContain("ekklesia-backups/church-server-anchors/ekklesia");
    expect(first).toContain(`${grouped(R)}     check code ${check(R)}`);
    expect(first).toContain(`${grouped(R2)}     check code ${check(R2)}`);
    // Record 2: the keys repository, its REST credential and K, and nothing that reaches the share.
    expect(second).toContain("church-server-keys");
    expect(second).toContain(`${grouped(KEYS_PASSWORD)}     check code ${check(KEYS_PASSWORD)}`);
    expect(second).toContain(`${grouped(K)}     check code ${check(K)}`);
    for (const value of [KEYS_PASSWORD, K]) {
      expect(first).not.toContain(grouped(value));
    }
    for (const value of [SHARE_PASSWORD, grouped(R), grouped(R2)]) {
      expect(second).not.toContain(value);
    }
    // The screen, and its scrollback, are cleared before the codes are typed back.
    expect(terminal.split("\u001b[3J").length).toBeGreaterThanOrEqual(7);
    expect(first.indexOf("\u001b[3J")).toBeLessThan(
      first.indexOf("R (data), as written on copy 1"),
    );
    expect(first).toContain("R′ (anchors), as written on copy 2");
    expect(second).toContain("K, as written on copy 2");
    expect(terminal.endsWith("\u001b[H\u001b[2J\u001b[3J")).toBe(true);

    // Nothing of a record anywhere else: no file, argument, or output.
    const files = await everyFile(installation);
    for (const value of VALUES) {
      for (const form of [value, grouped(value), sha256(value)]) {
        expect(result.output).not.toContain(form);
        if (form !== sha256(value)) {
          expect(files).not.toContain(form);
        }
      }
    }
  });

  it("adds R, R′ and K only after the codes, keeps only identifiers, and backs up the signing key alone", async () => {
    const installation = await prepared();
    expect((await installation.run(RECOVERY, { typed: CONFIRMED, values: VALUES })).code).toBe(0);
    expect(await keyHashes(installation, "church-server")).toContain(sha256(R));
    expect(await keyHashes(installation, "church-server")).toHaveLength(2);
    expect(await keyHashes(installation, "church-server-anchors")).toContain(sha256(R2));
    expect(await keyHashes(installation, "church-server-anchors")).toHaveLength(2);
    expect(await keyHashes(installation, "church-server-keys")).toEqual([sha256(K)]);
    const snapshots = path.join(SHARE_DIRECTORY, "church-server-keys", "ekklesia", "snapshots");
    const [snapshot] = await readdir(path.join(installation.work, snapshots));
    expect(await installation.read(path.join(snapshots, snapshot ?? ""))).toBe(
      await installation.read("etc/audit-key/signing-key.pem"),
    );
    // The keys REST user's bcrypt entry is all the host keeps of its credential.
    expect(
      (await installation.lines("etc/backup/service/htpasswd")).map((line) => line.split(":")[0]),
    ).toEqual(["church-server", "church-server-anchors", "church-server-keys"]);

    const recorded = (await installation.read("etc/backup/recovery")) ?? "";
    expect(recorded).toMatch(
      /^made=\d{4}-\d{2}-\d{2}\ndata-key=[0-9a-f]{64}\nanchors-key=[0-9a-f]{64}\nkeys-repository=[0-9a-f]{64}\nkeys-key=[0-9a-f]{64}\nsnapshot=[0-9a-f]{64}\nsigning-key=sha256:[0-9a-f]{64}\n$/u,
    );
    expect(await installation.mode("etc/backup/recovery")).toBe("600");
    // Backups can now be read without this host: the first one, and its check, are due.
    expect(await installation.read("state/maintenance")).toBe(FIRST_DUE);
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
    const backups = (await installation.record()).backups as { recovery?: Record<string, string> };
    expect(backups.recovery?.state).toBe("made");
    expect(recorded).toContain(`data-key=${backups.recovery?.dataKey}`);
    expect(recorded).toContain(`snapshot=${backups.recovery?.signingKeySnapshot}`);

    const status = await installation.run("backup_recovery_status");
    expect(status.output).toContain("R, R′ and the keys repository made");
    expect(status.output).toContain("signing key         backed up in the keys repository");
    expect(status.output).not.toContain("does not name");

    // A re-run verifies it again, and asks for nothing.
    const rerun = await installation.run("verify_backup_recovery && echo VERIFIED-AGAIN");
    expect(rerun.output).toContain("VERIFIED-AGAIN");
  });

  it("adds nothing until both copies match, showing the record again to correct a copy", async () => {
    const wrong = await prepared();
    const refused = await wrong.run(RECOVERY, {
      // Copy 1's R wrong; then copy 1 right and copy 2's R wrong; then copy 2's R wrong again.
      typed: ["", "WRONG1", "", R, R2, "AAAAA", "", "BBBBB"],
      values: VALUES,
    });
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain(
      "the values typed did not match the record shown; nothing was added",
    );
    const shown = (await wrong.read("terminal")) ?? "";
    expect(shown.split("BACKUP RECOVERY RECORD 1 OF 2")).toHaveLength(4);
    expect(shown).toContain(
      "What you typed is not R (data) on copy 1 as shown above (showing 1 of 3)",
    );
    expect(shown).toContain(
      "What you typed is not R (data) on copy 2 as shown above (showing 2 of 3)",
    );
    // A value that matched is not asked for again.
    expect(shown.split("R (data), as written on copy 1")).toHaveLength(3);
    expect(shown.split("R (data), as written on copy 2")).toHaveLength(3);
    expect(shown).not.toContain("BACKUP RECOVERY RECORD 2 OF 2");
    expect(await keyHashes(wrong, "church-server")).toHaveLength(1);
    expect(await wrong.exists(`${SHARE_DIRECTORY}/church-server-keys`)).toBe(false);
    expect(await wrong.exists("etc/backup/recovery.pending")).toBe(false);
    expect(await wrong.exists("etc/backup/recovery")).toBe(false);
    expect(await wrong.lines("etc/backup/service/htpasswd")).toHaveLength(2);

    const second = await prepared();
    const confirmed = await second.run(RECOVERY, {
      // Copy 2's R′ wrong, then right; typed as a person may, in lower case with spaces.
      typed: [
        "",
        R,
        R2,
        R,
        "WRONG1",
        "",
        grouped(R2).toLowerCase().replaceAll("-", " "),
        ...CONFIRMED.slice(5),
      ],
      values: VALUES,
    });
    expect(confirmed.code, confirmed.output).toBe(0);
    expect(await second.read("terminal")).toContain(
      "What you typed is not R′ (anchors) on copy 2 as shown above (showing 1 of 3)",
    );
    expect(await keyHashes(second, "church-server-anchors")).toContain(sha256(R2));
  });

  it("count as attended only with input from a terminal", async () => {
    const installation = await prepared();
    const installer = (await installation.read("installer.sh")) ?? "";
    const attended = installer.split("\n").find((line) => line.startsWith("recovery_attended() {"));
    expect(attended).toContain('[[ -t "$operator_input" ]]');
    const result = await installation.run(
      `${attended}\nrecovery_attended && echo ATTENDED || echo UNATTENDED`,
      { typed: [] },
    );
    expect(result.output).toContain("UNATTENDED");
    expect(await installation.exists("terminal")).toBe(false);
  });

  it("are never made with shell tracing on", async () => {
    const installation = await prepared();
    const result = await installation.run(`set -x\n${RECOVERY}`, {
      typed: CONFIRMED,
      values: VALUES,
    });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("the recovery keys are never made with shell tracing on");
    for (const value of VALUES) {
      expect(result.output).not.toContain(value);
    }
    expect(await installation.exists("terminal")).toBe(false);
    expect(await installation.exists("values-used")).toBe(false);
  });

  it("stays pending without a terminal, makes nothing, and says so", async () => {
    const installation = await prepared();
    const result = await installation.run(
      'act_backup_recovery && printf "pending=%s\\n" "$backup_recovery_pending"; verify_backup_recovery || echo NOT-VERIFIED',
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("pending=1");
    expect(result.output).toContain("need an operator at a terminal: this step stays pending");
    expect(result.output).toContain("NOT-VERIFIED");
    expect(await installation.exists("state/maintenance")).toBe(false);
    expect(await installation.exists("etc/backup/recovery")).toBe(false);
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
    expect(await installation.lines("etc/backup/service/htpasswd")).toHaveLength(2);
    expect(await keyHashes(installation, "church-server")).toHaveLength(1);
    const status = await installation.run("backup_recovery_status");
    expect(status.output).toContain(
      "PENDING: the recovery keys and records need a run of the installer at a terminal",
    );
  });

  it("finishes an interrupted run from values typed from the records, never replacing what was confirmed", async () => {
    const installation = await prepared();
    // The server won't restart with the keys REST user: R and R′ are in, the keys repository isn't.
    await writeFile(path.join(installation.work, "fake", "up-fails"), "");
    const interrupted = await installation.run(RECOVERY, { typed: CONFIRMED, values: VALUES });
    expect(interrupted.code).not.toBe(0);
    expect(await installation.read("etc/backup/recovery.pending")).toMatch(
      new RegExp(
        `^made=.*\\ndata-check=${check(R)}\\nanchors-check=${check(R2)}\\npassword-check=${check(KEYS_PASSWORD)}\\nkey-check=${check(K)}\\ndata-key=[0-9a-f]{64}\\nanchors-key=[0-9a-f]{64}\\n$`,
        "u",
      ),
    );
    const status = await installation.run("backup_recovery_status");
    expect(status.output).toContain("INTERRUPTED after the records of");
    await rm(path.join(installation.work, "fake", "up-fails"));

    // A value typed wrong three times: nothing more is added.
    const mistyped = await installation.run(RECOVERY, {
      typed: [grouped(R), grouped(R), grouped(R)],
      values: ["NEVERUSED"],
    });
    expect(mistyped.code).not.toBe(0);
    expect(mistyped.output).toContain("was not typed as recorded; nothing more was added");
    expect(await installation.exists(`${SHARE_DIRECTORY}/church-server-keys`)).toBe(false);

    // Typed as recorded (in lower case, with hyphens, as a person may): finished with the same values.
    const resumed = await installation.run(RECOVERY, {
      typed: [grouped(KEYS_PASSWORD).toLowerCase(), grouped(K)],
      values: ["NEVERUSED"],
    });
    expect(resumed.code, resumed.output).toBe(0);
    expect(await installation.read("terminal")).toContain(
      "An earlier run was interrupted after you confirmed its records",
    );
    expect(await installation.read("values-used")).toBe("4\n");
    expect(await keyHashes(installation, "church-server")).toHaveLength(2);
    expect(await keyHashes(installation, "church-server-keys")).toEqual([sha256(K)]);
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
  });

  it("writes the keys repository again when interrupted before keeping all it made, never sealing a record without the signing key's digest", async () => {
    const installation = await prepared();
    // Killed right after the keys repository was written, before its identifiers were kept.
    const killed = await installation.run(`${killAfter("keys_repository_write")}\n${RECOVERY}`, {
      typed: CONFIRMED,
      values: VALUES,
    });
    expect(killed.code).not.toBe(0);
    const pending = (await installation.read("etc/backup/recovery.pending")) ?? "";
    expect(pending).toMatch(/^anchors-key=[0-9a-f]{64}$/mu);
    expect(pending).not.toMatch(/^(keys-repository|keys-key|snapshot|signing-key)=/mu);
    expect(await installation.exists("etc/backup/recovery")).toBe(false);
    // As a run that kept the snapshot alone would leave it: still not finished.
    await writeFile(
      path.join(installation.work, "etc", "backup", "recovery.pending"),
      `${pending}snapshot=${"d".repeat(64)}\n`,
    );
    const resumed = await installation.run(RECOVERY, {
      typed: [KEYS_PASSWORD, K],
      values: ["NEVERUSED"],
    });
    expect(resumed.code, resumed.output).toBe(0);
    expect(resumed.output).toContain("RECOVERY-VERIFIED");
    const digest = (await installation.run('file_digest "$(signing_key_file)"')).output.trim();
    const recorded = (await installation.read("etc/backup/recovery")) ?? "";
    expect(recorded).toContain(`\nsigning-key=${digest}\n`);
    expect(recorded).not.toContain(`snapshot=${"d".repeat(64)}`);
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
    expect(await keyHashes(installation, "church-server-keys")).toEqual([sha256(K)]);
  });

  it("finishes a run interrupted after it wrote the record, asking for nothing", async () => {
    const installation = await prepared();
    // Killed right after the record was written, before the progress file was removed.
    const killed = await installation.run(`${killAfterRecord}\n${RECOVERY}`, {
      typed: CONFIRMED,
      values: VALUES,
    });
    expect(killed.code).not.toBe(0);
    const recorded = await installation.read("etc/backup/recovery");
    expect(recorded).toMatch(/\nsigning-key=sha256:[0-9a-f]{64}\n$/u);
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(true);
    expect(await installation.exists("state/maintenance")).toBe(false);
    expect(
      (await installation.run("verify_backup_recovery || echo NOT-VERIFIED")).output,
    ).toContain("NOT-VERIFIED");
    expect((await installation.run("backup_recovery_status")).output).toContain(
      "INTERRUPTED after the record was written; the next install run finishes it",
    );

    // A progress file that disagrees with the record: nothing is changed.
    const pendingFile = path.join(installation.work, "etc", "backup", "recovery.pending");
    const pending = (await installation.read("etc/backup/recovery.pending")) ?? "";
    await writeFile(pendingFile, pending.replace(/^snapshot=.*$/mu, `snapshot=${"e".repeat(64)}`));
    const disagreeing = await installation.run(RECOVERY);
    expect(disagreeing.code).not.toBe(0);
    expect(disagreeing.output).toContain("disagree; nothing was changed");
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(true);
    await writeFile(pendingFile, pending);

    // Without a terminal: it needs no value.
    const finished = await installation.run(RECOVERY);
    expect(finished.code, finished.output).toBe(0);
    expect(finished.output).toContain("it is finished now");
    expect(finished.output).toContain("RECOVERY-VERIFIED");
    expect(await installation.read("etc/backup/recovery")).toBe(recorded);
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
    expect(await installation.read("state/maintenance")).toBe(FIRST_DUE);
    expect(await installation.read("values-used")).toBe("4\n");
  });

  it("records R already in its repository instead of adding it twice", async () => {
    const installation = await prepared();
    // Interrupted after R was added, before its identifier was kept.
    const keys = path.join(installation.work, SHARE_DIRECTORY, "church-server", "ekklesia", "keys");
    await writeFile(path.join(keys, "a".repeat(64)), sha256(R));
    await writeFile(
      path.join(installation.work, "etc", "backup", "recovery.pending"),
      `made=2026-12-06\ndata-check=${check(R)}\nanchors-check=${check(R2)}\npassword-check=${check(KEYS_PASSWORD)}\nkey-check=${check(K)}\n`,
    );
    const resumed = await installation.run(RECOVERY, {
      typed: [R, R2, KEYS_PASSWORD, K],
    });
    expect(resumed.code, resumed.output).toBe(0);
    expect(await keyHashes(installation, "church-server")).toHaveLength(2);
    expect(await installation.read("etc/backup/recovery")).toContain(`data-key=${"a".repeat(64)}`);
  });

  it("reports every key the record doesn't name, and a signing key that changed since its backup", async () => {
    const installation = await prepared();
    expect((await installation.run(RECOVERY, { typed: CONFIRMED, values: VALUES })).code).toBe(0);
    // Listed first and last, and between: each is compared after a client run, which empties the
    // standard input it is given (once, only the first listed key was ever compared).
    for (const id of ["0", "b", "f"]) {
      await writeFile(
        path.join(
          installation.work,
          SHARE_DIRECTORY,
          "church-server",
          "ekklesia",
          "keys",
          id.repeat(64),
        ),
        sha256(`another ${id}`),
      );
    }
    const status = await installation.run("backup_recovery_status");
    for (const id of ["0", "b", "f"]) {
      expect(status.output).toContain(
        `data                a key the record does not name: ${id.repeat(8)}. Remove it at a terminal: ekklesia-install maintenance keys.`,
      );
    }
    expect(status.output.match(/a key the record does not name/g)).toHaveLength(3);

    await writeFile(
      path.join(installation.work, "etc", "audit-key", "signing-key.pem"),
      "a new key\n",
    );
    const changed = await installation.run(
      `verify_backup_recovery || echo NOT-VERIFIED\n${RECOVERY}`,
    );
    expect(changed.code).not.toBe(0);
    expect(changed.output).toContain("NOT-VERIFIED");
    expect(changed.output).toContain(
      "the audit signing key is not the one backed up in the keys repository",
    );
    expect((await installation.run("backup_recovery_status")).output).toContain(
      "CHANGED since its backup in the keys repository",
    );
  });

  it("are not made while backups are configured later", async () => {
    const installation = await Installation.create();
    const result = await installation.run(RECOVERY, {
      answers: { BACKUP_SHARE: "later" },
      typed: CONFIRMED,
      values: VALUES,
    });
    expect(result.code, result.output).toBe(0);
    expect(await installation.exists("terminal")).toBe(false);
    expect(await installation.exists("etc/backup")).toBe(false);
  });
});

describe("discard, once there is a backup (ADR 0102 §5)", () => {
  it("refuses with any snapshot, or when that can't be established, and not before", async () => {
    const installation = await prepared();
    const none = await installation.run("refuse_discard_with_backups && echo MAY-DISCARD");
    expect(none.output).toContain("MAY-DISCARD");

    await mkdir(
      path.join(installation.work, SHARE_DIRECTORY, "church-server", "ekklesia", "snapshots"),
      {
        recursive: true,
      },
    );
    await writeFile(
      path.join(
        installation.work,
        SHARE_DIRECTORY,
        "church-server",
        "ekklesia",
        "snapshots",
        "c".repeat(64),
      ),
      "a run",
    );
    const data = await installation.run("refuse_discard_with_backups && echo MAY-DISCARD");
    expect(data.code).not.toBe(0);
    expect(data.output).toContain("has backups in its data repository. It is never discarded");
    await rm(
      path.join(
        installation.work,
        SHARE_DIRECTORY,
        "church-server",
        "ekklesia",
        "snapshots",
        "c".repeat(64),
      ),
    );

    expect((await installation.run(RECOVERY, { typed: CONFIRMED, values: VALUES })).code).toBe(0);
    const keys = await installation.run("refuse_discard_with_backups && echo MAY-DISCARD");
    expect(keys.code).not.toBe(0);
    expect(keys.output).toContain(
      "audit signing key is backed up in its keys repository. It is never discarded",
    );

    await rm(path.join(installation.work, "fake", "running-label"));
    const stopped = await installation.run("refuse_discard_with_backups && echo MAY-DISCARD");
    expect(stopped.code).not.toBe(0);
    expect(stopped.output).toContain("cannot be established");

    await installation.mount("cifs", SHARE, "rw,vers=3.1.1");
    const unsealed = await installation.run("refuse_discard_with_backups && echo MAY-DISCARD");
    expect(unsealed.code).not.toBe(0);
    expect(unsealed.output).toContain(
      "the backup share is not-encrypted, so whether instance main has a backup cannot be established",
    );
  });

  it("refuses when the keys repository's files can't be read, before any record is kept", async () => {
    const installation = await prepared();
    const refuse = "refuse_discard_with_backups && echo MAY-DISCARD";
    // No keys repository: established by its parent's listing.
    expect((await installation.run(refuse)).output).toContain("MAY-DISCARD");
    // A listing of the share that fails (an I/O or permission error) is never read as nothing there.
    const failing = (pattern: string) =>
      `find() { [[ "$1" != ${pattern} ]] || return 1; command find "$@"; }\n${refuse}`;
    const unread = await installation.run(failing("*/ekklesia-backups"));
    expect(unread.code).not.toBe(0);
    expect(unread.output).toContain(
      "whether the keys repository holds the audit signing key's backup cannot be established",
    );

    // Killed after the signing key was backed up, before anything of it was kept on the host.
    await installation.run(`${killAfter("keys_repository_write")}\n${RECOVERY}`, {
      typed: CONFIRMED,
      values: VALUES,
    });
    expect(await installation.exists("etc/backup/recovery")).toBe(false);
    expect(await installation.read("etc/backup/recovery.pending")).not.toContain("snapshot=");
    const shown = await installation.run(refuse);
    expect(shown.code).not.toBe(0);
    expect(shown.output).toContain("audit signing key is backed up in its keys repository");
    for (const pattern of ["*/church-server-keys*", "*/snapshots"]) {
      const result = await installation.run(failing(pattern));
      expect(result.code, pattern).not.toBe(0);
      expect(result.output, pattern).toContain(
        "whether the keys repository holds the audit signing key's backup cannot be established",
      );
    }
    // Something there that is not a plain directory.
    const snapshots = path.join(
      installation.work,
      SHARE_DIRECTORY,
      "church-server-keys",
      "ekklesia",
      "snapshots",
    );
    await rm(snapshots, { recursive: true });
    await writeFile(snapshots, "");
    const odd = await installation.run(refuse);
    expect(odd.code).not.toBe(0);
    expect(odd.output).toContain("cannot be established");
  });

  it("never asks about backups an installation without repositories can't have", async () => {
    const installation = await Installation.create();
    const result = await installation.run("refuse_discard_with_backups && echo MAY-DISCARD", {
      answers: { BACKUP_SHARE: "later" },
    });
    expect(result.output).toContain("MAY-DISCARD");
    expect(await installation.exists("docker-calls")).toBe(false);
  });
});
