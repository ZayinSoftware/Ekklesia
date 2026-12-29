import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  Installation,
  REPOSITORIES,
  removeScratch,
  SERVICE,
  SHARE,
  SHARE_DIRECTORY,
  SIGNING_KEY,
} from "./backup-test-support.js";
import { kitCode, kitGrouped, kitKeys, recoveryCheck } from "./recovery-kit-support.js";

/**
 * A new recovery kit in place of the one there is, or of the two recovery records before it,
 * `maintenance kit` (ADR 0135 §7), with Docker and restic faked (tests/fixtures/backup-service). What
 * there was is never asked for; it keeps working until the new kit has opened every repository on the
 * share; then its keys, its keys repository and its record are removed, and nothing else is. A run
 * stopped anywhere goes on with the new kit's code, or makes another when that is lost. The new code
 * reaches the terminal alone. What another server restores from the share meanwhile is
 * tests/installer-new-kit-restore.test.ts's. scripts/test-backup-share-host.sh makes one with the real restic, on a
 * real share, and restores with it.
 */

afterAll(removeScratch);

const OLD = kitCode("ABCDEFGHJKLMNPQRSTUVWXYZ");
const NEW = kitCode("ZYXWVUTSRQPNMLKJHGFEDCBA");
const THIRD = kitCode("234567ABCDEFGHJKLMNPQRST");
const R = "AAAAABBBBBCCCCCDDDDDEEEEEFFFFFGGGGGHHHHH";
const R2 = "JJJJJKKKKKMMMMMNNNNNPPPPPQQQQQRRRRRSSSSS";
const KEYS_PASSWORD = "TTTTTUUUUUVVVVVWWWWWXXXXXYYYYYZZZZZ22222";
const K = "3333344444555556666677777AAAAABBBBBCCCCC";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const enrolled = (kit: string) => ({ typed: ["", kitGrouped(kit)], kit });
const NEW_KIT = [
  // What the run needs of an installed instance: no fence, upgrade or rotation is under way.
  "refuse_fenced_instance() { :; }; refuse_upgrading_instance() { :; }; refuse_rotating_instance() { :; }",
  'backup_runs() { node "$checkout/deploy/scripts/backup-runs.mjs" "$@" 2>/dev/null; }',
  "command_maintenance_kit",
].join("\n");
const NEXT = "etc/backup/recovery.new-kit";

/** <function> as it is, then the run killed, as an interruption would end it. */
const killAfter = (name: string, when = "true") =>
  [
    `eval "original_$(declare -f ${name})"`,
    `${name}() { original_${name} "$@"; ! ${when} || kill -KILL "$$" "$BASHPID"; }`,
  ].join("\n");

async function prepared(): Promise<Installation> {
  const installation = await Installation.create();
  await installation.recordDestination();
  const result = await installation.run(`${SERVICE}\n${REPOSITORIES}`);
  expect(result.code, result.output).toBe(0);
  return installation;
}

/** An installation whose backups are set up with kit 1. */
async function withKit(): Promise<Installation> {
  const installation = await prepared();
  const result = await installation.run(
    "act_backup_recovery && verify_backup_recovery",
    enrolled(OLD),
  );
  expect(result.code, result.output).toBe(0);
  return installation;
}

const directory = (installation: Installation, repository: string, name = "ekklesia") =>
  path.join(installation.work, SHARE_DIRECTORY, repository, name);

/** Whether a key opens a repository, or one of that name beside it: by the hash of each of its keys. */
async function opens(
  installation: Installation,
  repository: string,
  key: string,
  name?: string,
): Promise<boolean> {
  const keys = path.join(directory(installation, repository, name), "keys");
  const hashes = await Promise.all(
    (await readdir(keys)).map((file) => readFile(path.join(keys, file), "utf8")),
  );
  return hashes.includes(sha256(key));
}

/** What a kit, or two records' keys, open of the three repositories, the keys repository of that name. */
async function opened(
  installation: Installation,
  keys: { data: string; anchors: string; keys: string },
  name = "ekklesia",
): Promise<boolean[]> {
  return [
    await opens(installation, "church-server", keys.data),
    await opens(installation, "church-server-anchors", keys.anchors),
    await opens(installation, "church-server-keys", keys.keys, name),
  ];
}
const ALL = [true, true, true];
const NONE = [false, false, false];

const entries = async (installation: Installation, ...at: string[]) =>
  (
    await readdir(path.join(installation.work, SHARE_DIRECTORY, "church-server-keys", ...at))
  ).sort();

/** The new kit alone opens everything, and nothing of what it replaced, or of the change, is left. */
async function expectReplaced(
  installation: Installation,
  kit: string,
  number: number,
  replaced: { data: string; anchors: string; keys: string }[],
): Promise<void> {
  const place = `ekklesia-${number}`;
  expect(await opened(installation, kitKeys(kit), place)).toEqual(ALL);
  for (const keys of replaced) {
    expect(await opened(installation, keys, place)).toEqual(NONE);
  }
  // Beside the new kit's, each has this host's own key alone.
  for (const repository of ["church-server", "church-server-anchors"]) {
    expect(await readdir(path.join(directory(installation, repository), "keys"))).toHaveLength(2);
  }
  expect(await entries(installation)).toEqual([place, "kits"]);
  expect(await entries(installation, "kits")).toEqual([`kit-${number}`]);
  const [snapshot = ""] = await entries(installation, place, "snapshots");
  expect(
    await readFile(
      path.join(directory(installation, "church-server-keys", place), "snapshots", snapshot),
      "utf8",
    ),
  ).toBe(SIGNING_KEY);
  expect(await installation.exists(NEXT)).toBe(false);
  const recovery = await installation.lines("etc/backup/recovery");
  expect(recovery).toContain(`kit=${number}`);
  expect(recovery).toContain(`keys-place=${place}`);
  const after = await installation.run(
    `verify_backup_recovery && echo VERIFIED\n${NEW_KIT.split("\n")[1]}\nbackup_recovery_status`,
  );
  expect(after.output).toContain("VERIFIED");
  expect(after.output).toContain(`recovery kit ${number}, made `);
  expect(after.output).not.toMatch(/does not name|MISSING|NOT FINISHED|NOT REMOVED/u);
}

describe("a new recovery kit", () => {
  it("replaces the old one without asking for it: the old opens nothing, the new everything", async () => {
    const installation = await withKit();
    const before = await installation.read("terminal");
    const result = await installation.run(NEW_KIT, enrolled(NEW));
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("Recovery kit 2 opens every backup.");
    expect(result.output).toContain("Recovery kit 1 opens nothing any more: destroy its copies.");
    await expectReplaced(installation, NEW, 2, [kitKeys(OLD)]);

    const terminal = ((await installation.read("terminal")) ?? "").slice(before?.length ?? 0);
    expect(terminal).toContain("RECOVERY KIT 2: CONFIDENTIAL");
    expect(terminal.split("Type ")).toHaveLength(2);
    // The new code is on the terminal alone, once.
    expect(terminal.split(kitGrouped(NEW))).toHaveLength(2);
    for (const file of ["docker-calls", "restic-calls", "etc/backup/recovery"]) {
      const content = (await installation.read(file)) ?? "";
      for (const secret of [NEW, kitGrouped(NEW), ...Object.values(kitKeys(NEW))]) {
        expect(content).not.toContain(secret);
        expect(result.output).not.toContain(secret);
      }
    }
    // Its keys were added through the append-only service, and removed from the share itself.
    const calls = await installation.lines("restic-calls");
    expect(calls.filter((call) => call.includes("key add "))).toHaveLength(4);
    expect(calls.filter((call) => call.includes("key remove"))).toHaveLength(2);
    expect(await installation.exists("state/backup-keys/work")).toBe(false);
    // The installation's record says which kit it is.
    const backups = (await installation.record()).backups as { recovery?: { kit?: number } };
    expect(backups.recovery?.kit).toBe(2);
  });

  it("takes the place of two recovery records too", async () => {
    const installation = await prepared();
    await writeFile(
      path.join(installation.work, "etc", "backup", "recovery.pending"),
      `made=2026-12-06\ndata-check=${recoveryCheck(R)}\nanchors-check=${recoveryCheck(R2)}\npassword-check=${recoveryCheck(KEYS_PASSWORD)}\nkey-check=${recoveryCheck(K)}\n`,
    );
    const records = await installation.run("act_backup_recovery && verify_backup_recovery", {
      typed: [R, R2, KEYS_PASSWORD, K],
    });
    expect(records.code, records.output).toBe(0);
    const keys = { data: R, anchors: R2, keys: K };
    expect(await opened(installation, keys)).toEqual(ALL);
    const result = await installation.run(NEW_KIT, enrolled(NEW));
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "The two recovery records open nothing any more: destroy their copies.",
    );
    await expectReplaced(installation, NEW, 1, [keys]);
  });

  it("changes nothing until its code was typed back, or when the share holds another host's repositories", async () => {
    const installation = await withKit();
    const recovery = await installation.read("etc/backup/recovery");
    const wrong = await installation.run(NEW_KIT, {
      typed: ["", kitGrouped(OLD), "", kitGrouped(OLD), "", kitGrouped(OLD)],
      kit: NEW,
    });
    expect(wrong.code).toBe(1);
    expect(wrong.output).toContain("nothing was added, and the kit was thrown away");
    const plain = await installation.run(
      `check_backup_transport() { printf not-encrypted; }\n${NEW_KIT}`,
      enrolled(NEW),
    );
    expect(plain.output).toContain("not mounted with encryption required; nothing was changed.");
    expect(await installation.exists(NEXT)).toBe(false);
    expect(await installation.read("etc/backup/recovery")).toBe(recovery);
    expect(await opened(installation, kitKeys(OLD))).toEqual(ALL);
    expect(await entries(installation)).toEqual(["ekklesia", "kits"]);
    expect(await opens(installation, "church-server", kitKeys(NEW).data)).toBe(false);
  });

  it("is attended, and waits for the first kit to be finished", async () => {
    const installation = await withKit();
    for (const [script, options, text] of [
      [NEW_KIT, {}, "a new recovery kit is attended"],
      [`set -x\n${NEW_KIT}`, enrolled(NEW), "never made with shell tracing on"],
    ] as const) {
      const result = await installation.run(script, options);
      expect(result.code).toBe(1);
      expect(result.output).toContain(text);
      expect(result.output).not.toContain(NEW);
    }
    const pending = await prepared();
    const result = await pending.run(NEW_KIT, enrolled(NEW));
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "has no finished recovery kit to replace: run the installer at a terminal first.",
    );
  });

  /** Where a run can be stopped, and whether its record, which puts the new kit in use, is kept by then. */
  const STOPS: [name: string, stop: string, inUse: boolean][] = [
    ["once the new kit was confirmed", killAfter("new_kit_made"), false],
    ["once its first key was added", killAfter("recovery_key_add"), false],
    ["once the first key was recorded", killAfter("recovery_progress_add"), false],
    ["once its keys repository was written", killAfter("keys_repository_write"), false],
    ["once it had opened everything", killAfter("kit_opens_everything"), false],
    ["while its record was written", killAfter("sync", '[[ "$*" == */kits/kit-2.part ]]'), false],
    ["once its record was written", killAfter("kit_record_keep"), false],
    [
      "once that was recorded",
      killAfter("recovery_progress_add", '[[ "$1" == kit-record ]]'),
      true,
    ],
    ["once the installation's record named it", killAfter("write_recovery_record"), true],
    ["once the old keys were removed", killAfter("repository_keys_remove"), true],
    ["once the old records were removed", killAfter("remove_other_kit_records"), true],
    ["once the old keys repository was removed", killAfter("remove_other_keys_repositories"), true],
  ];
  const stoppable = 'sync() { command sync "$@"; }';

  it.each(STOPS)("stopped %s, goes on with its code", async (_name, stop, inUse) => {
    const installation = await withKit();
    const stopped = await installation.run(`${stoppable}\n${stop}\n${NEW_KIT}`, enrolled(NEW));
    expect(stopped.code, stopped.output).not.toBe(0);
    expect(await installation.exists(NEXT)).toBe(true);
    if (!inUse) {
      expect(await opened(installation, kitKeys(OLD))).toEqual(ALL);
      const status = await installation.run("backup_recovery_status");
      expect(status.output).toContain("recovery kit 1, made ");
      expect(status.output).toContain("kit 2 is NOT FINISHED, and what it replaces keeps working");
    } else {
      expect(await opened(installation, kitKeys(NEW), "ekklesia-2")).toEqual(ALL);
      const status = await installation.run("backup_recovery_status");
      expect(status.output).toContain("kit 2 works, but what it replaces is NOT REMOVED yet");
    }
    // An install run meanwhile finds a whole kit in use, the old one or the new, and has nothing to do.
    const install = await installation.run("verify_backup_recovery && echo WHOLE");
    expect(install.output).toBe("WHOLE\n");
    const next = (await installation.read(NEXT)) ?? "";
    for (const secret of [NEW, ...Object.values(kitKeys(NEW))]) {
      expect(next).not.toContain(secret);
    }
    // A wrong kit is not taken for it.
    const result = await installation.run(NEW_KIT, {
      typed: [kitGrouped(THIRD), kitGrouped(NEW)],
      kit: THIRD,
    });
    expect(result.code, result.output).toBe(0);
    expect(await installation.lines("kits-made")).toHaveLength(2);
    await expectReplaced(installation, NEW, 2, [kitKeys(OLD), kitKeys(THIRD)]);
  });

  it.each(STOPS)("stopped %s and then lost, is replaced as well", async (_name, stop) => {
    const installation = await withKit();
    await installation.run(`${stoppable}\n${stop}\n${NEW_KIT}`, enrolled(NEW));
    const result = await installation.run(NEW_KIT, {
      typed: ["", "", kitGrouped(THIRD)],
      kit: THIRD,
    });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("Recovery kit 3 opens every backup.");
    // A key added just before the run was stopped, and not recorded, is the one thing left to
    // maintenance keys: status names it.
    if (_name === "once its first key was added") {
      const status = await installation.run("backup_recovery_status");
      expect(status.output.match(/a key the record does not name/gu)).toHaveLength(1);
      expect(await opened(installation, kitKeys(OLD), "ekklesia-3")).toEqual(NONE);
      expect(await opened(installation, kitKeys(THIRD), "ekklesia-3")).toEqual(ALL);
      return;
    }
    await expectReplaced(installation, THIRD, 3, [kitKeys(OLD), kitKeys(NEW)]);
  });

  describe("given in a file, as setup's page does", () => {
    const given = (kit: string, made = "2026-12-20") =>
      [
        `( umask 077; printf 'code=%s\\nmade=%s\\n' ${kit} ${made} >"$WORK/kit" )`,
        'kit_file="$WORK/kit"',
        NEW_KIT,
      ].join("\n");

    it("asks nothing, and says nothing of its code", async () => {
      const installation = await withKit();
      const before = await installation.read("terminal");
      const number = await installation.run("new_kit_number");
      expect(number.output).toBe("2");
      const result = await installation.run(given(NEW));
      expect(result.code, result.output).toBe(0);
      expect(result.output).toContain("Recovery kit 1 opens nothing any more: destroy its copies.");
      await expectReplaced(installation, NEW, 2, [kitKeys(OLD)]);
      expect(await installation.lines("etc/backup/recovery")).toContain("made=2026-12-20");
      expect(await installation.read("terminal")).toBe(before);
      for (const secret of [NEW, kitGrouped(NEW), ...Object.values(kitKeys(NEW))]) {
        expect(result.output).not.toContain(secret);
      }
      // Asked for once more, because nobody was told that it was done: nothing is left to do.
      const recovery = await installation.read("etc/backup/recovery");
      const again = await installation.run(given(NEW));
      expect(again.code, again.output).toBe(0);
      expect(again.output).toContain("Recovery kit 2 is in place already.");
      expect(await installation.read("etc/backup/recovery")).toBe(recovery);
      expect((await installation.run("new_kit_number")).output).toBe("3");
    });

    it("goes on with the kit a stopped run was given, or replaces that with another", async () => {
      for (const [kit, number] of [
        [NEW, 2],
        [THIRD, 3],
      ] as const) {
        const installation = await withKit();
        const stopped = await installation.run(
          `${killAfter("kit_opens_everything")}\n${given(NEW)}`,
        );
        expect(stopped.code, stopped.output).not.toBe(0);
        expect(await installation.exists(NEXT)).toBe(true);
        const result = await installation.run(given(kit));
        expect(result.code, result.output).toBe(0);
        const replaced = kit === NEW ? [kitKeys(OLD)] : [kitKeys(OLD), kitKeys(NEW)];
        await expectReplaced(installation, kit, number, replaced);
      }
    });

    it("changes nothing with a file that is no kit's", async () => {
      const installation = await withKit();
      for (const [script, text] of [
        [given(NEW, "today"), "--kit names a file without the day the kit was made."],
        [given("AAAA"), "--kit names a file that holds no recovery kit's code."],
      ] as const) {
        const result = await installation.run(script);
        expect(result.code).toBe(1);
        expect(result.output).toContain(text);
      }
      expect(await installation.exists(NEXT)).toBe(false);
      expect(await opened(installation, kitKeys(OLD))).toEqual(ALL);
    });
  });

  it("waits for a lock that a cut-off backup left, and then finishes by itself", async () => {
    const installation = await withKit();
    for (const repository of ["church-server", "church-server-anchors"]) {
      await writeFile(path.join(directory(installation, repository), "locks"), "c0ffee\n");
    }
    // restic calls the first stale after three looks, and the second is as old as that one.
    const result = await installation.run(
      [
        `sleep() {
          echo "$1" >>"$WORK/slept"
          [[ "$(wc -l <"$WORK/slept")" != 3 ]] || : >"$WORK/${SHARE_DIRECTORY}/church-server/ekklesia/locks"
          [[ "$(wc -l <"$WORK/slept")" != 5 ]] || : >"$WORK/${SHARE_DIRECTORY}/church-server-anchors/ekklesia/locks"
        }`,
        NEW_KIT,
      ].join("\n"),
      enrolled(NEW),
    );
    expect(result.code, result.output).toBe(0);
    expect(await installation.lines("slept")).toEqual(Array(5).fill("30"));
    const said = result.output
      .split("\n")
      .filter((line) => / repository is (?:still locked|free)/u.test(line));
    expect(said).toEqual([
      "The data repository is still locked, by a backup that was cut off or by another computer. Waiting up to 35 minutes for it.",
      "The data repository is free.",
      "The anchors repository is still locked, by a backup that was cut off or by another computer. Waiting up to 33 minutes for it.",
      "The anchors repository is free.",
    ]);
    await expectReplaced(installation, NEW, 2, [kitKeys(OLD)]);
  });

  it("removes nothing while another computer holds a lock, and finishes later", async () => {
    const installation = await withKit();
    const locks = path.join(directory(installation, "church-server"), "locks");
    await writeFile(locks, "c0ffee\n");
    const locked = await installation.run(
      `sleep() { echo "$1" >>"$WORK/slept"; }\n${NEW_KIT}`,
      enrolled(NEW),
    );
    expect(locked.code).toBe(1);
    // Longer than restic needs to call a lock stale that nothing renews.
    expect(await installation.lines("slept")).toHaveLength(70);
    expect(locked.output).toContain("Run maintenance kit again once it has finished.");
    expect(await opened(installation, kitKeys(NEW), "ekklesia-2")).toEqual(ALL);
    expect(await opened(installation, kitKeys(OLD))).toEqual(ALL);
    await writeFile(locks, "");
    const result = await installation.run(NEW_KIT, { typed: [kitGrouped(NEW)], kit: THIRD });
    expect(result.code, result.output).toBe(0);
    await expectReplaced(installation, NEW, 2, [kitKeys(OLD)]);
  });

  it("leaves a key that is neither kit's to maintenance keys, which waits for it", async () => {
    const installation = await withKit();
    const keys = path.join(directory(installation, "church-server"), "keys");
    const stranger = "f".repeat(64);
    await writeFile(path.join(keys, stranger), sha256("another host's"));
    await installation.run(`${killAfter("kit_opens_everything")}\n${NEW_KIT}`, enrolled(NEW));
    const waits = await installation.run(
      `${NEW_KIT.split("\n").slice(0, 2).join("\n")}\ncommand_maintenance_keys`,
      { typed: [kitGrouped(OLD), "main"] },
    );
    expect(waits.code).toBe(1);
    expect(waits.output).toContain("a new recovery kit is not finished");
    const result = await installation.run(NEW_KIT, { typed: [kitGrouped(NEW)] });
    expect(result.code, result.output).toBe(0);
    expect(await readdir(keys)).toContain(stranger);
    expect(await readdir(keys)).toHaveLength(3);
  });

  it("takes no place there is on the share, and removes no keys repository through a link, nor the one in use", async () => {
    const installation = await withKit();
    const outside = path.join(installation.work, "outside");
    await mkdir(outside);
    await writeFile(path.join(outside, "kept"), "kept");
    // One a server left when it was lost, and a link: neither place is taken, nor is a record's.
    await mkdir(directory(installation, "church-server-keys", "ekklesia-2"));
    await symlink(outside, directory(installation, "church-server-keys", "ekklesia-4"));
    await writeFile(directory(installation, "church-server-keys", "kits/kit-3"), "another's");
    const result = await installation.run(NEW_KIT, enrolled(NEW));
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("Recovery kit 5 opens every backup.");
    expect(await entries(installation)).toEqual(["ekklesia-4", "ekklesia-5", "kits"]);
    expect(await entries(installation, "kits")).toEqual(["kit-5"]);
    expect(await installation.read("outside/kept")).toBe("kept");
    for (const place of ["ekklesia-4", "ekklesia-5", "kits", "../church-server"]) {
      const refused = await installation.run(`remove_keys_repository ${place}`);
      expect(refused.code, place).toBe(1);
      expect(refused.output).toContain("is not a keys repository a new kit replaces");
    }
    expect(await opened(installation, kitKeys(NEW), "ekklesia-5")).toEqual(ALL);
    // Whatever place it is in, discard finds the signing key's copy.
    const discard = await installation.run("keys_repository_snapshots");
    expect(discard.output).toBe("");
    expect(discard.code).toBe(1);
    await rm(directory(installation, "church-server-keys", "ekklesia-4"));
    expect((await installation.run("keys_repository_snapshots")).output).toBe("some");
  });

  it("is a command that can be given, like every other maintenance the usage names", async () => {
    const installation = await Installation.create();
    const usage = await installation.run("usage 0");
    const named = [...usage.output.matchAll(/ekklesia-install maintenance ([a-z-]+)/gu)].map(
      ([, subject]) => subject,
    );
    expect(named).toContain("kit");
    for (const subject of new Set(named)) {
      const result = await installation.run(
        `command_maintenance() { printf 'given: %s' "$maintenance_subject"; }\nmain maintenance ${subject} --instance main`,
      );
      expect(result.output).toBe(`given: ${subject}`);
      const kit = await installation.run(
        `command_maintenance() { printf 'given: %s' "$kit_file"; }\nmain maintenance ${subject} --instance main --kit K`,
      );
      expect(kit.output.startsWith("given: K")).toBe(subject === "kit");
    }
  });

  it("shows the installation's address, share and computer, as the first kit does", async () => {
    const installation = await withKit();
    await mkdir(path.join(installation.work, "etc", "env"), { recursive: true });
    await writeFile(
      path.join(installation.work, "etc", "env", "ekklesia.env"),
      "EKKLESIA_IDENTITY_BASE_URL=https://church.example.org\nS3_DELIVERY_ENDPOINT=https://storage.church.example.org\n",
    );
    const result = await installation.run(NEW_KIT, enrolled(NEW));
    expect(result.code, result.output).toBe(0);
    const kit = ((await installation.read("terminal")) ?? "").split("RECOVERY KIT 2")[1] ?? "";
    expect(kit).toContain("https://church.example.org, made ");
    expect(kit).toContain(`Backup place:     ${SHARE}`);
    expect(kit).toContain("Computer's name:  church-server");
  });
});
