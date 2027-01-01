import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  INSTALLATION,
  Installation,
  REPOSITORIES,
  removeScratch,
  SERVICE,
  SHARE,
  SHARE_DIRECTORY,
  SHARE_PASSWORD,
  SIGNING_KEY,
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
 * The installer's attended backup-recovery step (ADR 0102 §12; ADR 0135 §7), with Docker and restic
 * faked (tests/fixtures/backup-service): one recovery kit, whose code gives R, R′, K and the keys
 * repository's REST password, made in memory and shown on the terminal alone; nothing is added until
 * the code has been typed back from the copy, and a wrong group is asked for again by its number;
 * nothing of the kit reaches a file, an argument or the output, but its record on the share, which
 * holds no secret; an interrupted run takes the code typed again, checked against its check code, finds
 * a key already added, and never replaces what was confirmed; without a terminal, or with shell tracing
 * on, nothing is made; the signing key is backed up in the keys repository alone; and discard refuses
 * once there is a backup. An enrollment interrupted with the two recovery records of an earlier
 * installer is finished with them. The code and its keys are checked against Node's own HKDF
 * (recovery-kit-support.ts). That the keys repository and R read the repositories directly from the
 * share, without the server, is proved by scripts/test-backup-share-host.sh.
 */

afterAll(removeScratch);

const KIT = kitCode("ABCDEFGHJKLMNPQRSTUVWXYZ");
const OTHER_KIT = kitCode("ZYXWVUTSRQPNMLKJHGFEDCBA");
const KEYS = kitKeys(KIT);
const R = "AAAAABBBBBCCCCCDDDDDEEEEEFFFFFGGGGGHHHHH";
const R2 = "JJJJJKKKKKMMMMMNNNNNPPPPPQQQQQRRRRRSSSSS";
const KEYS_PASSWORD = "TTTTTUUUUUVVVVVWWWWWXXXXXYYYYYZZZZZ22222";
const K = "3333344444555556666677777AAAAABBBBBCCCCC";

const grouped = (value: string) => value.replace(/(.{5})(?!$)/gu, "$1-");
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const RECOVERY = "act_backup_recovery && verify_backup_recovery && echo RECOVERY-VERIFIED";
/** What enrolling them makes due (installer-backup-schedule.test.ts runs it). */
const FIRST_DUE =
  /^first-backup-due=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\nfirst-backup=due\nfirst-check=due\n$/u;
/** Enter, then the code from the copy. */
const CONFIRMED = ["", kitGrouped(KIT)];
const ENROLLED = { typed: CONFIRMED, kit: KIT };
const KIT_RECORD = `${SHARE_DIRECTORY}/church-server-keys/kits/kit-1`;
/** The progress an earlier installer's interrupted enrollment left: two recovery records' check codes. */
const TWO_RECORDS = `made=2026-12-06\ndata-check=${recoveryCheck(R)}\nanchors-check=${recoveryCheck(R2)}\npassword-check=${recoveryCheck(KEYS_PASSWORD)}\nkey-check=${recoveryCheck(K)}\n`;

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

/** A field of the installation's recovery record. */
async function recorded(installation: Installation, field: string): Promise<string> {
  const lines = await installation.lines("etc/backup/recovery");
  return lines.find((line) => line.startsWith(`${field}=`))?.slice(field.length + 1) ?? "";
}

/** Kit 1's record, as this installation's share must hold it. */
async function expectedRecord(installation: Installation): Promise<string> {
  const repositories = Object.fromEntries(
    (await installation.lines("etc/backup/repositories")).map((line) => line.split("=")),
  ) as Record<string, string>;
  return kitRecord(KIT, {
    kit: 1,
    made: await recorded(installation, "made"),
    installation: INSTALLATION,
    computer: "church-server",
    data: repositories.data ?? "",
    anchors: repositories.anchors ?? "",
    keys: await recorded(installation, "keys-repository"),
    signingKey: SIGNING_KEY_FINGERPRINT,
  });
}

describe("the recovery kit", () => {
  it("is shown once, on the terminal alone: one code, and what a restore needs with it", async () => {
    const installation = await prepared();
    const result = await installation.run(RECOVERY, {
      ...ENROLLED,
      answers: {
        BACKUP_SHARE: SHARE,
        BACKUP_COMPUTER: "church-server",
        HOSTNAME: "church.example.org",
      },
    });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("RECOVERY-VERIFIED");
    expect(result.output).toContain("Recovery kit 1 opens every backup");

    const terminal = (await installation.read("terminal")) ?? "";
    const [before = "", kit = ""] = terminal.split("RECOVERY KIT 1: CONFIDENTIAL");
    expect(before).not.toContain(kitGrouped(KIT));
    expect(kit).toMatch(/^\nhttps:\/\/church\.example\.org, made \d{4}-\d{2}-\d{2}\.\n/u);
    expect(kit).toContain(
      "This kit unlocks your encrypted backups. Keep two copies in secure locations away from this server.",
    );
    for (const line of [
      `Code:             ${kitGrouped(KIT)}`,
      `Backup place:     ${SHARE}`,
      "Login:            backup",
      `Password:         ${SHARE_PASSWORD}`,
      "Computer's name:  church-server",
    ]) {
      expect(kit).toContain(line);
    }
    // One thing to keep: no key of a repository is shown, and none is asked for.
    for (const key of Object.values(KEYS)) {
      expect(terminal).not.toContain(key);
      expect(terminal).not.toContain(grouped(key));
    }
    // The screen, and its scrollback, are cleared before the code is typed back.
    expect(kit.indexOf("\u001b[3J")).toBeLessThan(kit.indexOf("Type the code from your copy"));
    expect(terminal.endsWith("\u001b[H\u001b[2J\u001b[3J")).toBe(true);

    // Nothing of it anywhere else: no file, argument, or output.
    const files = await everyFile(installation);
    for (const value of [KIT, ...Object.values(KEYS)]) {
      for (const form of [value, grouped(value), kitGrouped(value)]) {
        expect(result.output).not.toContain(form);
        expect(files).not.toContain(form);
      }
    }
    expect(files).not.toContain(sha256(KIT));
  });

  it("adds the keys it gives only after the code, keeps only identifiers, and backs up the signing key alone", async () => {
    const installation = await prepared();
    expect((await installation.run(RECOVERY, ENROLLED)).code).toBe(0);
    expect(await keyHashes(installation, "church-server")).toContain(sha256(KEYS.data));
    expect(await keyHashes(installation, "church-server")).toHaveLength(2);
    expect(await keyHashes(installation, "church-server-anchors")).toContain(sha256(KEYS.anchors));
    expect(await keyHashes(installation, "church-server-anchors")).toHaveLength(2);
    expect(await keyHashes(installation, "church-server-keys")).toEqual([sha256(KEYS.keys)]);
    const snapshots = path.join(SHARE_DIRECTORY, "church-server-keys", "ekklesia", "snapshots");
    const [snapshot] = await readdir(path.join(installation.work, snapshots));
    expect(await installation.read(path.join(snapshots, snapshot ?? ""))).toBe(SIGNING_KEY);
    // The keys REST user's bcrypt entry is all the host keeps of its credential.
    const htpasswd = await installation.lines("etc/backup/service/htpasswd");
    expect(htpasswd.map((line) => line.split(":")[0])).toEqual([
      "church-server",
      "church-server-anchors",
      "church-server-keys",
    ]);
    expect(htpasswd.at(-1)).toContain(sha256(KEYS.rest));

    const kept = (await installation.read("etc/backup/recovery")) ?? "";
    expect(kept).toMatch(
      /^made=\d{4}-\d{2}-\d{2}\ndata-key=[0-9a-f]{64}\nanchors-key=[0-9a-f]{64}\nkeys-repository=[0-9a-f]{64}\nkeys-key=[0-9a-f]{64}\nsnapshot=[0-9a-f]{64}\nsigning-key=sha256:[0-9a-f]{64}\nkit=1\nkit-record=sha256:[0-9a-f]{64}\nkit-check=[A-Z2-7]{6}\nkeys-place=ekklesia\n$/u,
    );
    expect(await installation.mode("etc/backup/recovery")).toBe("600");
    // Backups can now be read without this host: the first one, and its check, are due.
    expect(await installation.read("state/maintenance")).toMatch(FIRST_DUE);
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
    const backups = (await installation.record()).backups as { recovery?: Record<string, unknown> };
    expect(backups.recovery?.state).toBe("made");
    expect(backups.recovery?.kit).toBe(1);
    expect(kept).toContain(`data-key=${backups.recovery?.dataKey}`);
    expect(kept).toContain(`snapshot=${backups.recovery?.signingKeySnapshot}`);

    const status = await installation.run("backup_recovery_status");
    expect(status.output).toMatch(
      /recovery {12}recovery kit 1, made \d{4}-\d{2}-\d{2}; kept off this host/u,
    );
    expect(status.output).toContain("signing key         backed up in the keys repository");
    expect(status.output).not.toContain("does not name");
    expect(status.output).not.toContain("MISSING");

    // A re-run verifies it again, and asks for nothing.
    const rerun = await installation.run("verify_backup_recovery && echo VERIFIED-AGAIN");
    expect(rerun.output).toContain("VERIFIED-AGAIN");
  });

  it("leaves its record beside the repositories, which only the kit's code authenticates", async () => {
    const installation = await prepared();
    expect((await installation.run(RECOVERY, ENROLLED)).code).toBe(0);
    const record = (await installation.read(KIT_RECORD)) ?? "";
    expect(record).toBe(await expectedRecord(installation));
    expect(await recorded(installation, "kit-record")).toBe(`sha256:${sha256(record)}`);
    expect(await installation.exists(`${KIT_RECORD}.part`)).toBe(false);

    const read = (code: string) =>
      installation.run(
        `kit_code=${code}\nkit_record_find "$(kit_records_directory)" && echo "FOUND \${kit_record[kit]} \${kit_record[signing-key]}" || echo NOT-FOUND`,
      );
    expect((await read(KIT)).output).toContain(`FOUND 1 ${SIGNING_KEY_FINGERPRINT}`);
    expect((await read(OTHER_KIT)).output).toContain("NOT-FOUND");
    // One character of it changed: not the kit's any more.
    await writeFile(
      path.join(installation.work, KIT_RECORD),
      record.replace(SIGNING_KEY_FINGERPRINT, "0".repeat(64)),
    );
    expect((await read(KIT)).output).toContain("NOT-FOUND");
  });

  it("is written again on the share, with the kit alone, when its record is gone or was changed there", async () => {
    const installation = await prepared();
    expect((await installation.run(RECOVERY, ENROLLED)).code).toBe(0);
    const expected = await expectedRecord(installation);
    for (const damage of ["gone", "changed"]) {
      if (damage === "gone") {
        await rm(path.join(installation.work, KIT_RECORD));
      } else {
        await writeFile(
          path.join(installation.work, KIT_RECORD),
          expected.replace("kit=1", "kit=2"),
        );
      }
      const status = await installation.run(
        "backup_recovery_status; verify_backup_recovery || echo NOT-VERIFIED",
      );
      expect(status.output, damage).toContain("its record is MISSING from the share");
      expect(status.output, damage).toContain("NOT-VERIFIED");

      const unattended = await installation.run(
        'act_backup_recovery && printf "pending=%s\\n" "$backup_recovery_pending"',
      );
      expect(unattended.output, damage).toContain("pending=1");
      expect(unattended.output, damage).toContain("Writing it again needs the kit, at a terminal");

      const other = await installation.run(RECOVERY, { typed: [OTHER_KIT] });
      expect(other.code, damage).not.toBe(0);
      expect(other.output, damage).toContain("that is not recovery kit 1");

      const again = await installation.run(RECOVERY, { typed: [kitGrouped(KIT)] });
      expect(again.code, again.output).toBe(0);
      expect(again.output, damage).toContain("RECOVERY-VERIFIED");
      expect(await installation.read(KIT_RECORD), damage).toBe(expected);
      expect(await recorded(installation, "kit-record"), damage).toBe(`sha256:${sha256(expected)}`);
    }
    // No key was added for it, and no kit made.
    expect(await keyHashes(installation, "church-server")).toHaveLength(2);
    expect(await installation.read("kits-made")).toBe("made\n");
  });

  it("takes a kit that was kept and confirmed on the setup page, in place of one shown here", async () => {
    const installation = await prepared();
    const given = path.join(installation.work, "values");
    const enroll = `kit_file=${JSON.stringify(given)}\n${RECOVERY}`;
    const give = async (code: string, mode = 0o600, made = "made=2026-12-24\n") => {
      await rm(given, { force: true });
      await writeFile(given, `code=${code}\n${made}`, { mode });
      await chmod(given, mode);
    };
    // A file others may read, a link, and a code with a slip in it: nothing is made of any.
    await give(kitGrouped(KIT), 0o644);
    expect((await installation.run(enroll)).output).toContain("a file of root's alone");
    await give(kitGrouped(KIT));
    const link = path.join(installation.work, "typed");
    await symlink(given, link);
    expect(
      (await installation.run(`kit_file=${JSON.stringify(link)}\n${RECOVERY}`)).output,
    ).toContain("not a link");
    await rm(link);
    for (const code of ["", KIT.slice(1), kitGrouped(KIT).replace(/.$/u, "?"), `${KIT}AAAA`]) {
      await give(code);
      expect((await installation.run(enroll)).output, code).toContain(
        "holds no recovery kit's code",
      );
    }
    await give(kitGrouped(KIT), 0o600, "");
    expect((await installation.run(enroll)).output).toContain("without the day the kit was made");
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);

    // Stopped halfway, it goes on with the same kit alone.
    await give(kitGrouped(KIT));
    await installation.run(`${killAfter("keys_repository_write")}\n${enroll}`);
    expect(await installation.exists("etc/backup/recovery")).toBe(false);
    await give(kitGrouped(OTHER_KIT));
    expect((await installation.run(enroll)).output).toContain(
      "not the one an interrupted run confirmed",
    );
    await give(kitGrouped(KIT));
    const done = await installation.run(enroll);
    expect(done.code, done.output).toBe(0);
    expect(done.output).toContain("RECOVERY-VERIFIED");
    expect(done.output).not.toContain(kitGroups(KIT)[0]);
    expect(await installation.read(KIT_RECORD)).toBe(await expectedRecord(installation));
    // The day on the page the person has, not the day it was confirmed.
    expect(await recorded(installation, "made")).toBe("2026-12-24");
    expect(await keyHashes(installation, "church-server")).toContain(sha256(KEYS.data));
    // No kit was made here, and nothing was shown on a terminal.
    expect(await installation.exists("kits-made")).toBe(false);
    expect((await installation.read("terminal")) ?? "").toBe("");
    const files = await everyFile(installation);
    expect(files).not.toContain(KIT);
    expect(files).not.toContain(kitGrouped(KIT));
  });

  it("adds nothing until the code typed is the one shown, and asks again only for the groups that aren't", async () => {
    const [first = "", second = "", third = "", ...rest] = kitGroups(KIT);
    const wrong = await prepared();
    const refused = await wrong.run(RECOVERY, {
      // Group 3 wrong; still wrong; and again.
      typed: ["", [first, second, "AAAA", ...rest].join("-"), "", "AAAB", "", ""],
      kit: KIT,
    });
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain(
      "the code typed is not the one shown; nothing was added, and the kit was thrown away",
    );
    const shown = (await wrong.read("terminal")) ?? "";
    expect(shown.split("RECOVERY KIT 1: CONFIDENTIAL")).toHaveLength(4);
    expect(shown).toContain("Not as shown above: group 3 (showing 1 of 3). Correct your copies.");
    expect(shown).toContain("Not as shown above: group 3 (showing 2 of 3). Correct your copies.");
    // Groups that matched are not asked for again.
    expect(shown.split("Type the code from your copy")).toHaveLength(2);
    expect(shown.split("Type group 3 from your copy")).toHaveLength(3);
    expect(shown.split("from your copy: ")).toHaveLength(3);
    expect(await keyHashes(wrong, "church-server")).toHaveLength(1);
    expect(await wrong.exists(`${SHARE_DIRECTORY}/church-server-keys`)).toBe(false);
    expect(await wrong.exists("etc/backup/recovery.pending")).toBe(false);
    expect(await wrong.exists("etc/backup/recovery")).toBe(false);
    expect(await wrong.lines("etc/backup/service/htpasswd")).toHaveLength(2);

    const right = await prepared();
    const confirmed = await right.run(RECOVERY, {
      // Not a code at all; then two groups wrong, in lower case with spaces, as a person may type it.
      typed: [
        "",
        "yes",
        "",
        [first, "BBBB", third, "CCCC", ...rest.slice(1)].join(" ").toLowerCase(),
        "",
        second.toLowerCase(),
        rest[0] ?? "",
      ],
      kit: KIT,
    });
    expect(confirmed.code, confirmed.output).toBe(0);
    const terminal = (await right.read("terminal")) ?? "";
    expect(terminal).toContain("What you typed is not the code shown above (showing 1 of 3)");
    expect(terminal).toContain("Not as shown above: group 2, 4 (showing 2 of 3)");
    expect(await keyHashes(right, "church-server")).toContain(sha256(KEYS.data));
  });

  it("counts as attended only with input from a terminal", async () => {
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

  it("is never made with shell tracing on", async () => {
    const installation = await prepared();
    const result = await installation.run(`set -x\n${RECOVERY}`, ENROLLED);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("the recovery keys are never made with shell tracing on");
    for (const value of [KIT, ...Object.values(KEYS)]) {
      expect(result.output.replaceAll(`printf '%s' "${KIT}"`, "")).not.toContain(value);
    }
    expect(await installation.exists("terminal")).toBe(false);
    expect(await installation.exists("kits-made")).toBe(false);
  });

  it("stays pending without a terminal, makes nothing, and says so", async () => {
    const installation = await prepared();
    const result = await installation.run(
      'act_backup_recovery && printf "pending=%s\\n" "$backup_recovery_pending"; verify_backup_recovery || echo NOT-VERIFIED',
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("pending=1");
    expect(result.output).toContain(
      "The recovery kit needs an operator at a terminal: this step stays pending",
    );
    expect(result.output).toContain("NOT-VERIFIED");
    expect(await installation.exists("state/maintenance")).toBe(false);
    expect(await installation.exists("etc/backup/recovery")).toBe(false);
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
    expect(await installation.lines("etc/backup/service/htpasswd")).toHaveLength(2);
    expect(await keyHashes(installation, "church-server")).toHaveLength(1);
    const status = await installation.run("backup_recovery_status");
    expect(status.output).toContain(
      "PENDING: the recovery kit needs a run of the installer at a terminal",
    );
  });

  it("finishes an interrupted run with its code typed again, never replacing the kit that was confirmed", async () => {
    const installation = await prepared();
    // The server won't restart with the keys REST user: R and R′ are in, the keys repository isn't.
    await writeFile(path.join(installation.work, "fake", "up-fails"), "");
    const interrupted = await installation.run(RECOVERY, ENROLLED);
    expect(interrupted.code).not.toBe(0);
    expect(await installation.read("etc/backup/recovery.pending")).toMatch(
      new RegExp(
        `^made=.*\\nkit=1\\nkit-check=${recoveryCheck(KIT)}\\ndata-key=[0-9a-f]{64}\\nanchors-key=[0-9a-f]{64}\\n$`,
        "u",
      ),
    );
    const status = await installation.run("backup_recovery_status");
    expect(status.output).toMatch(/INTERRUPTED after recovery kit 1 \([\d-]+\) was confirmed/u);
    await rm(path.join(installation.work, "fake", "up-fails"));

    // Another kit, three times: nothing more is added.
    const other = await installation.run(RECOVERY, {
      typed: [OTHER_KIT, OTHER_KIT, OTHER_KIT],
      kit: "NEVERUSED",
    });
    expect(other.code).not.toBe(0);
    expect(other.output).toContain("was not typed as recorded; nothing more was added");
    expect(await installation.read("terminal")).toContain(
      "That is not this installation's recovery kit (attempt 1 of 3).",
    );
    expect(await installation.exists(`${SHARE_DIRECTORY}/church-server-keys`)).toBe(false);

    // Typed with a mistake in group 5, which is named and asked for alone: finished with the same kit.
    const groups = kitGroups(KIT);
    const resumed = await installation.run(RECOVERY, {
      typed: [
        groups.map((group, place) => (place === 4 ? `${group.slice(0, 3)}A` : group)).join(" "),
        (groups[4] ?? "").toLowerCase(),
      ],
      kit: "NEVERUSED",
    });
    expect(resumed.code, resumed.output).toBe(0);
    const terminal = (await installation.read("terminal")) ?? "";
    expect(terminal).toContain("An earlier run was interrupted after you confirmed recovery kit 1");
    expect(terminal).toContain("Group 5 is not right (attempt 1 of 3). Type group 5 again: ");
    expect(await installation.read("kits-made")).toBe("made\n");
    expect(await keyHashes(installation, "church-server")).toHaveLength(2);
    expect(await keyHashes(installation, "church-server-keys")).toEqual([sha256(KEYS.keys)]);
    expect(await installation.read(KIT_RECORD)).toBe(await expectedRecord(installation));
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
  });

  it("writes the keys repository again when interrupted before keeping all it made, never sealing a record without the signing key's digest", async () => {
    const installation = await prepared();
    // Killed right after the keys repository was written, before its identifiers were kept.
    const killed = await installation.run(
      `${killAfter("keys_repository_write")}\n${RECOVERY}`,
      ENROLLED,
    );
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
    const resumed = await installation.run(RECOVERY, { typed: [KIT], kit: "NEVERUSED" });
    expect(resumed.code, resumed.output).toBe(0);
    expect(resumed.output).toContain("RECOVERY-VERIFIED");
    const digest = (await installation.run('file_digest "$(signing_key_file)"')).output.trim();
    const kept = (await installation.read("etc/backup/recovery")) ?? "";
    expect(kept).toContain(`\nsigning-key=${digest}\n`);
    expect(kept).not.toContain(`snapshot=${"d".repeat(64)}`);
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
    expect(await keyHashes(installation, "church-server-keys")).toEqual([sha256(KEYS.keys)]);
  });

  it("writes its record again when interrupted before the installation kept what it wrote", async () => {
    const installation = await prepared();
    const killed = await installation.run(`${killAfter("kit_record_keep")}\n${RECOVERY}`, ENROLLED);
    expect(killed.code).not.toBe(0);
    expect(await installation.read("etc/backup/recovery.pending")).not.toContain("kit-record=");
    const resumed = await installation.run(RECOVERY, { typed: [KIT] });
    expect(resumed.code, resumed.output).toBe(0);
    expect(resumed.output).toContain("RECOVERY-VERIFIED");
    expect(await installation.read(KIT_RECORD)).toBe(await expectedRecord(installation));
  });

  it("finishes a run interrupted after it wrote the record, asking for nothing", async () => {
    const installation = await prepared();
    // Killed right after the record was written, before the progress file was removed.
    const killed = await installation.run(`${killAfterRecord}\n${RECOVERY}`, ENROLLED);
    expect(killed.code).not.toBe(0);
    const kept = await installation.read("etc/backup/recovery");
    expect(kept).toMatch(
      /\nkit=1\nkit-record=sha256:[0-9a-f]{64}\nkit-check=[A-Z2-7]{6}\nkeys-place=ekklesia\n$/u,
    );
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
    for (const changed of [
      pending.replace(/^snapshot=.*$/mu, `snapshot=${"e".repeat(64)}`),
      pending.replace(/^kit=1$/mu, "kit=2"),
    ]) {
      await writeFile(pendingFile, changed);
      const disagreeing = await installation.run(RECOVERY);
      expect(disagreeing.code).not.toBe(0);
      expect(disagreeing.output).toContain("disagree; nothing was changed");
      expect(await installation.exists("etc/backup/recovery.pending")).toBe(true);
    }
    await writeFile(pendingFile, pending);

    // Without a terminal: it needs no code.
    const finished = await installation.run(RECOVERY);
    expect(finished.code, finished.output).toBe(0);
    expect(finished.output).toContain("it is finished now");
    expect(finished.output).toContain("RECOVERY-VERIFIED");
    expect(await installation.read("etc/backup/recovery")).toBe(kept);
    expect(await installation.exists("etc/backup/recovery.pending")).toBe(false);
    expect(await installation.read("state/maintenance")).toMatch(FIRST_DUE);
    expect(await installation.read("kits-made")).toBe("made\n");
  });

  it("reports every key the record doesn't name, and a signing key that changed since its backup", async () => {
    const installation = await prepared();
    expect((await installation.run(RECOVERY, ENROLLED)).code).toBe(0);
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

  it("is not made while backups are configured later", async () => {
    const installation = await Installation.create();
    const result = await installation.run(RECOVERY, {
      ...ENROLLED,
      answers: { BACKUP_SHARE: "later" },
    });
    expect(result.code, result.output).toBe(0);
    expect(await installation.exists("terminal")).toBe(false);
    expect(await installation.exists("etc/backup")).toBe(false);
  });
});

describe("the two recovery records of an earlier installer", () => {
  it("finish the enrollment that was interrupted with them, and make no kit", async () => {
    const installation = await prepared();
    // Interrupted after R was added, before its identifier was kept.
    const keys = path.join(installation.work, SHARE_DIRECTORY, "church-server", "ekklesia", "keys");
    await writeFile(path.join(keys, "a".repeat(64)), sha256(R));
    await writeFile(path.join(installation.work, "etc", "backup", "recovery.pending"), TWO_RECORDS);
    expect((await installation.run("backup_recovery_status")).output).toContain(
      "INTERRUPTED after the records of 2026-12-06 were confirmed",
    );

    // A value typed wrong three times: nothing more is added.
    const mistyped = await installation.run(RECOVERY, {
      typed: [grouped(R2), grouped(R2), grouped(R2)],
      kit: "NEVERUSED",
    });
    expect(mistyped.code).not.toBe(0);
    expect(mistyped.output).toContain("was not typed as recorded; nothing more was added");
    expect(await keyHashes(installation, "church-server-anchors")).toHaveLength(1);

    // Typed as recorded (in lower case, with hyphens, as a person may).
    const resumed = await installation.run(RECOVERY, {
      typed: [grouped(R).toLowerCase(), R2, grouped(KEYS_PASSWORD), K],
      kit: "NEVERUSED",
    });
    expect(resumed.code, resumed.output).toBe(0);
    expect(resumed.output).toContain("RECOVERY-VERIFIED");
    expect(resumed.output).toContain("Keep the records' copies apart, off this host.");
    // R was in its repository already: recorded, never added twice.
    expect(await keyHashes(installation, "church-server")).toHaveLength(2);
    const kept = (await installation.read("etc/backup/recovery")) ?? "";
    expect(kept).toContain(`data-key=${"a".repeat(64)}`);
    expect(kept).not.toContain("kit");
    expect(await keyHashes(installation, "church-server-keys")).toEqual([sha256(K)]);
    expect(await installation.exists("kits-made")).toBe(false);
    expect(await installation.exists(`${SHARE_DIRECTORY}/church-server-keys/kits`)).toBe(false);
    const status = await installation.run("backup_recovery_status");
    expect(status.output).toContain(
      "R, R′ and the keys repository made 2026-12-06; the records are kept off this host",
    );
    const backups = (await installation.record()).backups as { recovery?: Record<string, unknown> };
    expect(backups.recovery).not.toHaveProperty("kit");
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

    expect((await installation.run(RECOVERY, ENROLLED)).code).toBe(0);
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
    await installation.run(`${killAfter("keys_repository_write")}\n${RECOVERY}`, ENROLLED);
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
