import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { EARLY_RELEASE, INSTALLATION } from "./backup-test-support.js";
import {
  CLAIMS,
  claimFiles,
  field,
  moved as inCharge,
  outcomes,
  removeServers,
  type Server,
  STOPS,
} from "./claims-test-support.js";

/**
 * Moving an installation to another server, and cancelling it (ADR 0136 §3, §5): what a move needs
 * before anything stops; its order, last backup, check, claim, offline; that whatever interrupts it
 * leaves one server that can go on; and that a cancelled move and a new server's takeover never both
 * succeed. The backup, its check and the install run are stood in for: each logs its name.
 */

afterAll(removeServers);

const RUN = "20261226T010203Z-0a0b0c0d";

const STUBS = [
  STOPS,
  'require_root() { :; }; take_lock() { exec {lock_fd}>>"$lock_file"; flock -n "$lock_fd" || die busy; }',
  "step_recorded_inputs() { echo done; }; backups_set_up() { :; }; healthy() { [[ -z ${UNHEALTHY-} ]]; }",
  `anchors_upload() { printf 'result=succeeded\\nthrough=%s\\n' "$THROUGH" >"$(anchors_status_file)"; }`,
  "backup_share_free() { echo ${FREE-9999999999}; }",
  "act_doctor() { calls doctor; }; write_record() { :; }; report_readiness() { :; }",
  'backup_now() { calls "backup $1 hold=$backup_hold"; backup_failed=${FAIL_BACKUP:-0} resume_failed=0; echo "stopped=audit api" >"$(quiesced_file)"; meanwhile',
  `  printf 'run=${RUN}\\nstarted=2026-12-26T01:00:00Z\\ncompleted=2026-12-26T01:02:00Z\\nlast-success=${RUN} 2026-12-26T01:02:00Z\\n' >"$(backup_status_file)"; }`,
  // What happens elsewhere while it makes its backup.
  "meanwhile() { :; }",
  'start_quiesced_writers() { calls writers; rm -f -- "$(quiesced_file)"; }',
  'backup_check_now() { calls "check $([[ ! -f $(quiesced_file) ]] || echo stopped)"; check_failed=${FAIL_CHECK:-0}',
  `  printf 'run=${RUN}\\nstarted=2026-12-26T01:02:00Z\\ncompleted=2026-12-26T01:05:30Z\\nlast-pass=x\\n' >"$(backup_check_status_file)"; }`,
  // The share, once this server has let go of its own mount.
  'claims_open() { [[ -z ${AWAY-} ]] || return 1; claims_root="$(backup_mount_point)"; }; claims_close() { calls "share closed"; }',
  'load_saved_answers() { calls answers; }; resolve_install_answers() { :; }; install_run() { calls "install fence=$(recorded_fence state) move=$(recorded_move state)"; owner_pending=0 backup_recovery_pending=0; }',
].join("\n");
const MOVE = `${STUBS}\nconfirm_name=main; command_move`;
const CANCEL = `${STUBS}\nconfirm_name=main; move_cancel=1; command_move`;
/** What comes back is a release, with its own saved answers, and is checked as an install run checks it. */
const SAVED = [
  'eval "saved_$(declare -f load_saved_answers)"',
  STUBS,
  EARLY_RELEASE,
  "load_saved_answers() { saved_load_saved_answers; }",
  "step_recorded_inputs() { [[ $1 == image ]] || echo done; }",
  'install_run() { check_installed_release; calls "install $release_version prerelease=$release_prerelease at ${answers[HOSTNAME]}"; owner_pending=0 backup_recovery_pending=0; }',
].join("\n");
const CANCEL_RELEASE = `${SAVED}\nconfirm_name=main; move_cancel=1; command_move`;
/** An installer's run, up to its checks and steps. */
const INSTALL = `${STUBS}\nresolve_install_answers() { :; }; refuse_restored_instance() { :; }; docker_work_begins() { :; }; docker_work_done() { :; }; install_finish() { :; }; confirm_name=main; command_install`;
const CLAIMS_TICK = `${STUBS}\ncommand_maintenance_claims`;
/** What the 15 minutes' tick does first. */
const TICK = `${STUBS}\nresume_interrupted; echo "failed=$resume_failed"`;

const ID = "5e".repeat(32);
/** What an installation from before the kit keeps of its two recovery records. */
const RECORDS = [
  "made=2026-12-24",
  ...["data-key", "anchors-key", "keys-repository", "keys-key", "snapshot"].map(
    (name) => `${name}=${ID}`,
  ),
  `signing-key=sha256:${ID}`,
];
const KIT_RECORD = "ekklesia-recovery-kit=1\n";
/** And one with a kit, which was typed back, and has its own record on the share. */
const KIT = [
  ...RECORDS,
  "kit=2",
  `kit-record=sha256:${createHash("sha256").update(KIT_RECORD).digest("hex")}`,
  `kit-check=${ID}`,
];
const recovery = (server: Server, lines: readonly string[]) =>
  writeFile(
    path.join(server.installation.work, "etc", "backup", "recovery"),
    `${lines.join("\n")}\n`,
  );

/** A server in charge, its backups checked once, with its kit, and the server it is to move to. */
async function ready(): Promise<{ old: Server; new: Server; share: string }> {
  const both = await inCharge();
  const kits = (await both.old.run("kit_records_directory")).output.trim();
  await mkdir(kits, { recursive: true });
  await writeFile(path.join(kits, "kit-2"), KIT_RECORD);
  await recovery(both.old, KIT);
  await writeFile(
    path.join(both.old.installation.work, "state", "backup-check-status"),
    "last-pass=20261225 x\nstarted=2026-12-25T01:00:00Z\ncompleted=2026-12-25T01:04:00Z\n",
  );
  await writeFile(
    path.join(both.old.installation.work, "state", "anchors-status"),
    "result=succeeded\nthrough=48\n",
  );
  return both;
}

/** One that has moved away. */
async function away(): Promise<{ old: Server; new: Server; share: string }> {
  const both = await ready();
  const result = await both.old.run(MOVE);
  expect(result.code, result.output).toBe(0);
  await rm(path.join(both.old.installation.work, "calls"));
  return both;
}

/** The minute that a number without an outcome is waited for. */
const GIVES_UP = "without_lock() { :; }";
const claimed = (share: string, number: number) =>
  readFile(path.join(share, CLAIMS, `0000000${number}.claim`), "utf8");
const calls = (server: Server) => server.installation.lines("calls");

describe("a move", () => {
  it("makes the last backup, checks it, lets go, and only then goes offline", async () => {
    const { old, share } = await ready();
    const result = await old.run(MOVE);
    expect(result.code, result.output).toBe(0);
    expect(await calls(old)).toEqual([
      "doctor",
      "backup quiesced hold=1",
      "check stopped",
      "stop ekklesia-main stopping",
      "stop ekklesia-main_backup stopping",
      "anchors-lock",
      "stop ekklesia-main stopping",
      "stop ekklesia-main_backup stopping",
      "unmount stopping",
      "module units stopped",
      "timers stopped",
    ]);
    const claim = await claimed(share, 2);
    expect(field(claim, "state")).toBe("released");
    expect(field(claim, "reason")).toBe("move");
    expect(field(claim, "run")).toBe(RUN);
    expect(await old.installation.read("state/fenced")).toMatch(
      new RegExp(`^state=stopped\\n[\\s\\S]*\\nmoved=yes\\nrun=${RUN}\\n`, "u"),
    );
    // Nothing starts the writers again.
    expect(await old.installation.exists("state/quiesced")).toBe(false);
    expect(await old.installation.exists("state/move")).toBe(false);
    expect(result.output).toContain(
      `On the new server, restore the newest backup (run ${RUN}). Until it has taken over, this brings the installation back here: ekklesia-install move --cancel --instance main`,
    );
    const again = await old.run(MOVE);
    expect(again.code, again.output).toBe(0);
    expect(again.output).toContain("Instance main was already taken off this server");
    const other = await old.run("refuse_fenced_instance");
    expect(other.output).toContain("ekklesia-install move --cancel --instance main");
  });

  it("says how long it takes, and changes nothing, as a plan", async () => {
    const { old, share } = await ready();
    const result = await old.run(
      `${STUBS}\nmove_plan=1; move_facts_file="$WORK/facts"; command_move`,
    );
    expect(result.code, result.output).toBe(0);
    // The last check took four minutes, twice; ten for the new server; rounded up to five.
    expect(await old.installation.read("facts")).toBe("minutes=20\n");
    expect(result.output).toContain("for about 20 minutes in all until the new server runs.");
    expect(await calls(old)).toEqual(["doctor"]);
    expect(await claimFiles(share)).toEqual(["00000001.claim"]);
  });

  it("does not begin without what it needs, and stops nothing", async () => {
    const refusals: Array<[before: string, says: string]> = [
      ["step_recorded_inputs() { :; }", "install has not finished"],
      ["backups_set_up() { return 1; }", "has no backups set up"],
      ['rm -f "$(backup_check_status_file)"', "no backup of instance main was checked"],
      ['rm "$(kit_records_directory)/kit-2"', "recovery kit 2's record is missing"],
      ['echo >>"$(kit_records_directory)/kit-2"', "recovery kit 2's record is missing"],
      ["UNHEALTHY=1", "not all running and healthy"],
      ["backup_transport() { printf not-mounted; }", "the backup share cannot be reached"],
      ["FREE=4096", "the backup share has"],
      [
        'rm "$(anchors_status_file)"; THROUGH=-',
        "no audit checkpoint of this server beside its backups yet",
      ],
      ["act_doctor() { die Doctor; }", "Doctor"],
      [
        'rm -r "$(backup_mount_point)"/ekklesia-claims/* "$(claims_state_file)"',
        "does not say yet that this server is in charge",
      ],
      [
        'rm -r "$(backup_mount_point)"/ekklesia-claims/*',
        "a newer claim on the backup share is gone or can't be read",
      ],
      [
        'touch "$(backup_mount_point)/ekklesia-claims/$install_id/00000002.outcome"',
        "a newer claim on the backup share is gone or can't be read",
      ],
      ["confirm_name=other", "the name typed does not match"],
    ];
    for (const [before, says] of refusals) {
      const { old } = await ready();
      const refused = await old.run(`${STUBS}\nconfirm_name=main\n${before}\ncommand_move`);
      expect(refused.code, says).toBe(1);
      expect(refused.output).toContain(says);
      expect(await calls(old), says).not.toContain("backup quiesced hold=1");
      expect(await old.installation.exists("state/fenced"), says).toBe(false);
    }
  });

  it("does not begin without a recovery kit that was confirmed, as an installation from before it has none", async () => {
    const { old, share } = await ready();
    for (const [lines, whole] of [
      [RECORDS, "0"],
      // Cut off before the kit was in use.
      [[...RECORDS, "kit=2"], "1"],
      [[...RECORDS, `kit-check=${ID}`], "1"],
      [[], "1"],
    ] as const) {
      await recovery(old, lines);
      expect(
        (await old.run('recovery_record_whole "$(backup_recovery_file)" && echo 0 || echo 1'))
          .output,
      ).toBe(`${whole}\n`);
      for (const how of ["confirm_name=main", 'move_plan=1; move_facts_file="$WORK/facts"']) {
        const refused = await old.run(`${STUBS}\n${how}\ncommand_move`);
        expect(refused.code, how).toBe(1);
        expect(refused.output).toContain(
          "instance main has no recovery kit, which is what opens its backups on the new server: make one with ekklesia-install maintenance kit first",
        );
      }
    }
    // Nothing was looked at, stopped or claimed.
    expect(await calls(old)).toEqual([]);
    expect(await claimFiles(share)).toEqual(["00000001.claim"]);
    expect(await old.installation.exists("facts")).toBe(false);
    // With the kit that takes their place, it moves.
    await recovery(old, KIT);
    const result = await old.run(MOVE);
    expect(result.code, result.output).toBe(0);
  });

  it("copies an audit checkpoint now when the first is not there yet", async () => {
    const { old } = await ready();
    const before = 'rm "$(anchors_status_file)"; THROUGH=3';
    const result = await old.run(
      MOVE.replace("confirm_name=main;", `confirm_name=main; ${before};`),
    );
    expect(result.code, result.output).toBe(0);
    expect(await old.installation.read("state/anchors-status")).toContain("through=3\n");
  });

  it("goes on running here when the last backup, or its check, fails", async () => {
    for (const fails of ["FAIL_BACKUP=1", "FAIL_CHECK=1"]) {
      const { old, share } = await ready();
      const result = await old.run(
        MOVE.replace("confirm_name=main;", `confirm_name=main; ${fails};`),
      );
      expect(result.code, fails).toBe(1);
      expect(result.output).toContain(
        "and the installation runs here as before. Nothing was changed.",
      );
      expect((await calls(old)).at(-1)).toBe("writers");
      expect(await claimFiles(share)).toEqual(["00000001.claim"]);
      expect(await old.installation.exists("state/fenced")).toBe(false);
    }
  });

  it("starts nothing again once another server is in charge, whatever ends it", async () => {
    for (const fails of ["", "FAIL_BACKUP=1", "FAIL_CHECK=1"]) {
      const { old, new: next, share } = await ready();
      // The other one claims while the last backup is made.
      await next.claim("in-charge", "restore");
      const directory = path.join(share, CLAIMS);
      const aside = path.join(share, "aside");
      await mkdir(aside);
      for (const part of ["claim", "outcome"]) {
        await rename(path.join(directory, `00000002.${part}`), path.join(aside, part));
      }
      const claims = `meanwhile() { for part in claim outcome; do mv ${JSON.stringify(aside)}/$part ${JSON.stringify(directory)}/00000002.$part; done; }`;
      const result = await old.run(
        MOVE.replace("confirm_name=main;", `confirm_name=main; ${fails}\n${claims}\n`),
      );
      expect(result.code, fails).toBe(1);
      expect(result.output, fails).toMatch(
        /instance main is offline here, because server new-server has been in charge of it since \S+Z\. Nothing on it was deleted\./u,
      );
      expect(await calls(old), fails).not.toContain("writers");
      expect((await calls(old)).at(-1), fails).toBe("timers stopped");
      expect(await old.installation.read("state/fenced"), fails).toMatch(
        /^state=stopped\n[\s\S]*\nmoved=no\n/u,
      );
      expect(await old.installation.exists("state/move"), fails).toBe(false);
      expect((await claimFiles(share)).length, fails).toBe(2);
    }
  });

  it("stays stopped while a newer claim that came meanwhile can't be read, or none can", async () => {
    for (const [how, fails] of [
      ["damaged", ""],
      ["damaged", "FAIL_BACKUP=1"],
      ["damaged", "FAIL_CHECK=1"],
      ["away", ""],
      // What failed may be the share itself.
      ["away", "FAIL_BACKUP=1"],
      ["away", "FAIL_CHECK=1"],
    ] as const) {
      const { old, share } = await ready();
      const newer = path.join(share, CLAIMS, "00000002");
      const meanwhile = {
        away: 'touch "$WORK/away"',
        damaged: `printf damaged >${JSON.stringify(`${newer}.claim`)}; : >${JSON.stringify(`${newer}.outcome`)}`,
      }[how];
      const result = await old.run(
        MOVE.replace(
          "confirm_name=main;",
          `confirm_name=main; ${fails}\nmeanwhile() { ${meanwhile}; }\nbackup_transport() { if [[ -f "$WORK/away" ]]; then printf not-mounted; else printf encrypted; fi; }\n`,
        ),
      );
      expect(result.code, how).toBe(1);
      expect(result.output, how).toContain("==> [3/3] move-offline: this server stays stopped");
      expect(result.output, how).toContain(
        "it can't be told from the backup share whether this server is still in charge, so the installation stays stopped here until it can",
      );
      expect(await calls(old), how).not.toContain("writers");
      expect(await old.installation.read("state/move"), how).toMatch(/^state=releasing\n/u);
      // An installer's run, or any other command, starts it no more than the tick does.
      const unread = how === "away" ? "backup_transport() { printf not-mounted; }\n" : "";
      expect((await old.run(`${unread}${TICK}`)).output, how).toContain(
        "it stays stopped until it does",
      );
      const again = await old.run(`${unread}${INSTALL}`);
      expect(again.code, how).toBe(1);
      expect(again.output, how).toContain(
        "it can't be told from the backup share whether this server is still in charge, so what a move left stopped here stays stopped.",
      );
      expect((await old.run(`${unread}${STUBS}\nrefuse_fenced_instance`)).output, how).toContain(
        "that has not finished: run ekklesia-install move --instance main again. Nothing was changed.",
      );
      expect(await calls(old), how).not.toContain("writers");
      expect((await calls(old)).join(), how).not.toContain("install");
      // It starts once the claims say so, or a person who knows that no other server runs.
      if (how === "away") {
        expect((await old.run(TICK)).output).toContain("failed=0");
        expect((await calls(old)).at(-1)).toBe("writers");
        expect(await old.installation.exists("state/move")).toBe(false);
      } else {
        const told = INSTALL.replace("command_install", "claims_old_off=1; command_install");
        // One that shows that it runs is not off, whatever a person says.
        const alive = path.join(share, CLAIMS, `${"d".repeat(32)}.alive`);
        await writeFile(alive, "");
        const wrong = await old.run(told);
        expect(wrong.code).toBe(1);
        expect(wrong.output).toContain(
          "another server still gives signs of life on the backup share",
        );
        expect((await calls(old)).join()).not.toContain("install");
        await rm(alive);
        const unsaid = await old.run(
          `timeout() { [[ "$*" != *"*.alive"* ]] || return 124; command timeout "$@"; }\n${told}`,
        );
        expect(unsaid.code).toBe(1);
        expect(unsaid.output).toContain(
          "did not say whether another server still gives signs of life",
        );
        expect((await calls(old)).join()).not.toContain("install");
        const sure = await old.run(told);
        expect(sure.code, sure.output).toBe(0);
        expect((await calls(old)).at(-1)).toBe("install fence= move=");
      }
    }
  });

  it("says that it runs as before when the claims can't be read and nothing was stopped yet", async () => {
    for (const how of ["damaged", "away"]) {
      const { old, share } = await ready();
      const newer = path.join(share, CLAIMS, "00000002");
      const meanwhile =
        how === "away"
          ? 'touch "$WORK/away"'
          : `: >${JSON.stringify(`${newer}.claim`)}; : >${JSON.stringify(`${newer}.outcome`)}`;
      const result = await old.run(
        MOVE.replace(
          "confirm_name=main;",
          `confirm_name=main; FAIL_BACKUP=1\nmeanwhile() { rm "$(quiesced_file)"; ${meanwhile}; }\nbackup_transport() { if [[ -f "$WORK/away" ]]; then printf not-mounted; else printf encrypted; fi; }\n`,
        ),
      );
      expect(result.code, how).toBe(1);
      expect(result.output, how).toContain("and the installation runs here as before.");
      expect(await old.installation.exists("state/move"), how).toBe(false);
    }
  });

  it("starts nothing that the minute's look has begun to stop for another server", async () => {
    const { old, new: next } = await ready();
    const cut = await old.run(`EKKLESIA_INSTALL_FAULT=move:checked\n${MOVE}`);
    expect(cut.code).not.toBe(0);
    await next.claim("in-charge", "restore");
    const before = await old.run(TICK);
    expect(before.output).toContain("What the interrupted backup");
    expect(before.output).toContain("failed=1");
    const look = await old.run(`EKKLESIA_INSTALL_FAULT=claims-stop:containers\n${CLAIMS_TICK}`);
    expect(look.code).not.toBe(0);
    expect((await old.run(`${STUBS}\nresume_writers; echo "failed=$resume_failed"`)).output).toBe(
      "failed=1\n",
    );
    expect(await calls(old)).not.toContain("writers");
  });

  it("runs here as before when it stops before the claim", async () => {
    for (const fault of ["backup", "checked", "releasing"]) {
      const { old, share } = await ready();
      const cut = await old.run(`EKKLESIA_INSTALL_FAULT=move:${fault}\n${MOVE}`);
      expect(cut.code, fault).not.toBe(0);
      if (fault === "releasing") {
        // Only the share says that it is still in charge.
        const unread = await old.run(`backup_transport() { printf not-mounted; }\n${TICK}`);
        expect(unread.output).toContain("it stays stopped until it does");
        expect(await calls(old)).not.toContain("writers");
      }
      const next = await old.run(TICK);
      expect(next.output, fault).toContain("failed=0");
      expect((await calls(old)).at(-1), fault).toBe("writers");
      expect(await old.installation.exists("state/move"), fault).toBe(false);
      expect(await claimFiles(share), fault).toEqual(["00000001.claim"]);
    }
  });

  it("gives up the claim that it was cut off in, and runs here as before", async () => {
    for (const fault of ["number", "written"]) {
      const { old, new: next, share } = await ready();
      const cut = await old.run(`EKKLESIA_INSTALL_FAULT=claim:${fault}\n${MOVE}`);
      expect(cut.code, fault).not.toBe(0);
      // The share takes nothing: it stays offline.
      const refused = await old.run(
        `${GIVES_UP}\ntimeout() { [[ "$*" != *mkdir* ]] || return 1; command timeout "$@"; }\n${TICK}`,
      );
      expect(refused.output, fault).toContain("it stays stopped until it does");
      expect(await calls(old)).not.toContain("writers");
      const later = await old.run(`${GIVES_UP}\n${TICK}`);
      expect(later.output, fault).toContain("failed=0");
      expect((await calls(old)).at(-1), fault).toBe("writers");
      expect(await old.installation.exists("state/move"), fault).toBe(false);
      // Whatever had been written: no server ever reads that it let go.
      expect(await outcomes(share), fault).toEqual(["1 counts", "2 given up"]);
      const seen = await next.run(
        'claims_root="$(backup_mount_point)"; claims_read; echo "${claim[number]} ${claim[state]}"',
      );
      expect(seen.output, fault).toBe("1 in-charge\n");
    }
  });

  it("stays offline while a newer claim can't be read", async () => {
    const { old, new: next, share } = await ready();
    const cut = await old.run(`EKKLESIA_INSTALL_FAULT=move:releasing\n${MOVE}`);
    expect(cut.code).not.toBe(0);
    await next.claim("in-charge", "restore");
    await writeFile(path.join(share, CLAIMS, "00000002.claim"), "");
    const tick = await old.run(TICK);
    expect(tick.output).toContain("it stays stopped until it does");
    expect(await calls(old)).not.toContain("writers");
  });

  it("stops, and says who runs it, when another server takes over in the same moment", async () => {
    const { old, new: next } = await ready();
    await next.run("true");
    const result = await old.run(
      `claims_make() { claim[server]=other; claim[name]=new-server; claim[state]=in-charge; claim[number]=2; return 3; }\n${MOVE}`,
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain("server new-server has been in charge of instance main since");
    expect(result.output).toContain("It is offline now, and nothing on it was deleted.");
    expect((await calls(old)).at(-1)).toBe("timers stopped");
  });

  it("stays offline when it stops after the claim, and the next look finishes it", async () => {
    for (const fault of ["claim:decided", "move:released"]) {
      const { old } = await ready();
      const cut = await old.run(`EKKLESIA_INSTALL_FAULT=${fault}\n${MOVE}`);
      expect(cut.code, fault).not.toBe(0);
      await writeFile(
        path.join(old.installation.work, "state", "move"),
        `state=releasing\nrun=${RUN}\nat=2026-12-26T01:00:00Z\n`,
      );
      const tick = await old.run(TICK);
      expect(tick.output, fault).toContain("failed=1");
      expect(await calls(old), fault).not.toContain("writers");
      const look = await old.run(CLAIMS_TICK);
      expect(look.code, look.output).toBe(0);
      expect((await calls(old)).at(-1), fault).toBe("timers stopped");
      expect(await old.installation.read("state/fenced"), fault).toMatch(/^state=stopped\n/u);
      expect(await old.installation.exists("state/quiesced"), fault).toBe(false);
      expect(await old.installation.exists("state/move"), fault).toBe(false);
    }
  });
});

describe("a move cancelled", () => {
  it("claims first, then starts everything again with an install run", async () => {
    const { old, share } = await away();
    const result = await old.run(CANCEL);
    expect(result.code, result.output).toBe(0);
    const claim = await claimed(share, 3);
    expect(field(claim, "state")).toBe("in-charge");
    expect(field(claim, "reason")).toBe("cancel");
    expect(field(claim, "server")).toBe(await old.id());
    expect(await calls(old)).toEqual(["share closed", "answers", "install fence= move=cancelling"]);
    expect(await old.installation.exists("state/fenced")).toBe(false);
    expect(await old.installation.exists("state/move")).toBe(false);
    expect(result.output).toContain(
      "The move is cancelled: instance main runs on this server again, with everything it had.",
    );
    const nothing = await old.run(CANCEL);
    expect(nothing.code).toBe(1);
    expect(nothing.output).toContain("so there is nothing to cancel");
  });

  it("brings a release that was installed as an early version back without being told so again", async () => {
    const { old } = await away();
    const result = await old.run(CANCEL_RELEASE, {});
    expect(result.code, result.output).toBe(0);
    expect((await calls(old)).at(-1)).toBe("install 0.9.0 prerelease=true at hope.example");
    expect(result.output).toContain(
      "The move is cancelled: instance main runs on this server again",
    );
  });

  it("is finished when run again after its release was refused for that", async () => {
    const { old, share } = await away();
    // As release 0.2.14 left it: in charge again by its claim, and nothing started.
    const before = await old.run(`installed_release_consent() { :; }\n${CANCEL_RELEASE}`, {});
    expect(before.code).toBe(1);
    expect(before.output).toContain("release v0.9.0 is a prerelease");
    expect(await old.installation.exists("state/move")).toBe(true);
    const again = await old.run(CANCEL_RELEASE, {});
    expect(again.code, again.output).toBe(0);
    expect((await claimFiles(share)).length).toBe(3);
    expect(await old.installation.exists("state/move")).toBe(false);
  });

  it("is finished when run again, with one claim, wherever it was interrupted", async () => {
    for (const fault of ["cancelled", "cancelling", "returning"]) {
      const { old, share } = await away();
      const cut = await old.run(`EKKLESIA_INSTALL_FAULT=move:${fault}\n${CANCEL}`);
      expect(cut.code, fault).not.toBe(0);
      const again = await old.run(CANCEL);
      expect(again.code, again.output).toBe(0);
      expect((await calls(old)).at(-1), fault).toBe("install fence= move=cancelling");
      expect((await claimFiles(share)).length, fault).toBe(3);
      expect(await old.installation.exists("state/move"), fault).toBe(false);
    }
  });

  it("finishes a change of the modules that this server stopped in the middle of first", async () => {
    const { old } = await away();
    const journal = path.join(old.installation.work, "state", "module-change.journal");
    await writeFile(
      journal,
      "verb=remove\nmodule=signage\nstarted=2026-12-26T00:59:00Z\nstep=stopping\n",
    );
    const finish = (how: string) =>
      `${CANCEL.replace("confirm_name=main;", `confirm_name=main; move_finish_modules() { calls "modules fence=$(recorded_fence state)"; ${how}; };`)}`;
    const open = await old.run(finish("return 0"));
    expect(open.code).toBe(1);
    expect(open.output).toMatch(
      /stopped here in the middle of a change \(module signage being removed, begun \S+\), which could be neither finished nor undone yet \(see above\), so nothing more was started\. Run the same command again\./u,
    );
    expect(await old.installation.read("state/move")).toMatch(/^state=cancelling\n/u);
    expect((await calls(old)).at(-1)).toBe("modules fence=");
    const closed = await old.run(finish('rm -f -- "$(module_change_file)"'));
    expect(closed.code, closed.output).toBe(0);
    expect((await calls(old)).slice(-2)).toEqual([
      "modules fence=",
      "install fence= move=cancelling",
    ]);
    expect(await old.installation.exists("state/move")).toBe(false);
  });

  it("goes on after it was cut off only while the claims still say that this server is in charge", async () => {
    for (const fault of ["cancelling", "returning"]) {
      const { old, new: next, share } = await away();
      const cut = await old.run(`EKKLESIA_INSTALL_FAULT=move:${fault}\n${CANCEL}`);
      expect(cut.code, fault).not.toBe(0);
      const refused = async (script: string, says: string) => {
        const result = await old.run(script);
        expect(result.code, `${fault} ${says}`).toBe(1);
        expect(result.output, fault).toContain(says);
        expect((await calls(old)).join(), fault).not.toContain("install");
      };
      const UNKNOWN = "nothing shows that no other server has taken over";
      const resumed = fault === "returning" ? [CANCEL, INSTALL] : [CANCEL];
      // The share is away.
      for (const script of resumed)
        await refused(script.replace("main;", "main; AWAY=1;"), UNKNOWN);
      // The fence that a cancel hasn't lifted yet refuses an installer's run.
      if (fault === "cancelling") await refused(INSTALL, "stopped here on");
      // A newer claim can't be read.
      const newer = path.join(share, CLAIMS, "00000004");
      await writeFile(`${newer}.claim`, "damaged");
      await writeFile(`${newer}.outcome`, "");
      for (const script of resumed) await refused(script, UNKNOWN);
      expect(await old.installation.read("state/move"), fault).toMatch(/^state=cancelling\n/u);
      await rm(`${newer}.claim`);
      await rm(`${newer}.outcome`);
      // The share holds none any more.
      await rename(path.join(share, CLAIMS), path.join(share, "aside"));
      for (const script of resumed) await refused(script, UNKNOWN);
      await rename(path.join(share, "aside"), path.join(share, CLAIMS));
      // Another server took over meanwhile: what had begun to start is stopped for it.
      await next.claim("in-charge", "restore");
      await refused(
        resumed.at(-1) ?? "",
        "because server new-server has been in charge of it since",
      );
      expect(await old.installation.read("state/fenced"), fault).toMatch(
        /^state=stopped\n[\s\S]*name=new-server\n/u,
      );
      expect(await old.installation.exists("state/move"), fault).toBe(false);
    }
  });

  it("reads the claims by a mount of its own until its install run has the backup share again", async () => {
    const { old } = await ready();
    const open = [
      'mount() { echo "$*" >"$WORK/mounted"; }; claims_close() { :; }; claims_mount_transport() { printf encrypted; }',
      "backup_transport() { printf %s ${OWN-not-mounted}; }; backup_unit_state() { printf absent; }",
      'backup_mount_options() { :; }; timeout() { shift; "$@"; }',
      'claims_open //nas/backups /unused && echo "$claims_root"',
    ].join("\n");
    const result = await old.run(open);
    expect(result.output).toMatch(/\/state-root\/\.restore\/main\.claims\n$/u);
    expect(await old.installation.read("mounted")).toContain(` ${result.output.trim()}\n`);
    expect((await old.run(`OWN=encrypted\n${open}`)).output).toMatch(
      /\/state-root\/\.backup\/main\n$/u,
    );
  });

  it("is finished by an installer's run too, by the same claim", async () => {
    const { old, share } = await away();
    expect((await old.run(`EKKLESIA_INSTALL_FAULT=move:returning\n${CANCEL}`)).code).not.toBe(0);
    const result = await old.run(INSTALL);
    expect(result.code, result.output).toBe(0);
    expect((await calls(old)).at(-1)).toBe("install fence= move=cancelling");
    expect((await claimFiles(share)).length).toBe(3);
  });

  it("stays offline when it is cut off in the middle of its claim, and goes on when run again", async () => {
    for (const fault of ["number", "written", "decided"]) {
      const { old, share } = await away();
      const cut = await old.run(`EKKLESIA_INSTALL_FAULT=claim:${fault}\n${CANCEL}`);
      expect(cut.code, fault).not.toBe(0);
      expect(await calls(old), fault).not.toContain("answers");
      expect(await old.installation.read("state/fenced"), fault).toMatch(/^state=stopped\n/u);
      const again = await old.run(`${GIVES_UP}\n${CANCEL}`);
      expect(again.code, again.output).toBe(0);
      expect((await calls(old)).at(-1), fault).toBe("install fence= move=cancelling");
      // One that counts already is not made again.
      expect(await outcomes(share), fault).toEqual(
        fault === "decided"
          ? ["1 counts", "2 counts", "3 counts"]
          : ["1 counts", "2 counts", "3 given up", "4 counts"],
      );
      expect(field(await claimed(share, fault === "decided" ? 3 : 4), "reason"), fault).toBe(
        "cancel",
      );
    }
  });

  it("is refused while a newer claim can't be read", async () => {
    const { old, new: next, share } = await away();
    await next.claim("in-charge", "restore");
    await writeFile(path.join(share, CLAIMS, "00000003.claim"), "");
    const refused = await old.run(CANCEL);
    expect(refused.code).toBe(1);
    expect(refused.output).toContain(
      "newest note of who is in charge is gone or can't be read, so nothing shows that no other server has taken over. Nothing was changed.",
    );
    expect(await calls(old)).not.toContain("answers");
    expect((await claimFiles(share)).length).toBe(3);
  });

  it("is refused once the new server has taken over, or while the share cannot say", async () => {
    const { old, new: next, share } = await away();
    const unseen = await old.run(CANCEL.replace("move_cancel=1;", "move_cancel=1; AWAY=1;"));
    expect(unseen.code).toBe(1);
    expect(unseen.output).toContain("nothing shows that no other server has taken over");
    await next.claim("in-charge", "restore");
    const late = await old.run(CANCEL);
    expect(late.code).toBe(1);
    expect(late.output).toMatch(
      /server new-server has been in charge of instance main since \S+Z, so it does not run here\. The move can not be cancelled any more; nothing was changed\./u,
    );
    expect(await calls(old)).not.toContain("answers");
    expect(await old.installation.read("state/fenced")).toMatch(/^state=stopped\n/u);
    expect((await claimFiles(share)).length).toBe(3);
  });

  it("and a takeover at the same moment never both succeed, and one always does", async () => {
    const winners = new Set<string>();
    for (let round = 0; round < 8; round += 1) {
      const { old, new: next, share } = await away();
      await writeFile(
        path.join(next.installation.work, "state", "restore"),
        `mode=takeover\nrun=${RUN}\nclaim=2 released old-server\nresult=verified\n`,
      );
      const [back, over] = await Promise.all([
        old.run(CANCEL),
        next.run(`claims_open() { claims_root="$(backup_mount_point)"; }\nclaims_take_over`),
      ]);
      expect([back.code, over.code].sort(), `${back.output}\n${over.output}`).toEqual([0, 1]);
      expect((await claimFiles(share)).length).toBe(3);
      const winner = field(await claimed(share, 3), "server");
      expect(winner).toBe(await (back.code === 0 ? old : next).id());
      expect((await calls(old)).includes("answers")).toBe(back.code === 0);
      winners.add(back.code === 0 ? "cancel" : "takeover");
    }
    expect(winners.size).toBeGreaterThan(0);
  });

  it("opens the tunnel again only when the move closed it, the same one, on this server", async () => {
    const tunnel = (exposure: string, generation: number) =>
      [
        'recorded_network() { case "$1" in proxy) echo tunnel ;; tunnel) echo existing ;; esac; }',
        "tunnel_journal_valid() { :; }; tunnel_binding_matches() { [[ -z ${ELSEWHERE-} ]]; }",
        `journal_get() { case "$1" in exposure) echo ${exposure} ;; generation) echo ${generation} ;; fenced-at) echo then ;; esac; }`,
        'write_journal() { calls "journal $*"; }',
        'mkdir -p "$(tunnel_state_directory)"; : >"$(tunnel_state_directory)/fence"',
        "move_lift_tunnel_fence; fence_present && echo CLOSED || echo LIFTED",
      ].join("\n");
    const { old } = await ready();
    const fenced = path.join(old.installation.work, "state", "fenced");
    const recorded = "state=stopped\nmoved=yes\ntunnel=open\ntunnel-generation=3\n";
    await writeFile(fenced, recorded);
    const lifted = await old.run(`${STUBS}\n${tunnel("closing", 3)}`);
    expect(lifted.output).toContain("LIFTED");
    expect(await calls(old)).toEqual(["journal 3 closed - then"]);
    for (const [record, script] of [
      ["state=stopped\nmoved=yes\n", tunnel("closing", 3)],
      [recorded, tunnel("removed", 3)],
      [recorded, tunnel("closing", 4)],
      [recorded, `ELSEWHERE=1\n${tunnel("closing", 3)}`],
    ] as const) {
      await writeFile(fenced, record);
      const kept = await old.run(`${STUBS}\n${script}`);
      expect(kept.output).toContain("CLOSED");
      expect(kept.output).toContain("ekklesia-install tunnel-provision reopens it");
    }
  });
});

describe("the copy that stayed, started again with its own data", () => {
  const REPOSITORY = "ekklesia-backups/church-server/ekklesia";
  const IDENTIFIER = "d".repeat(64);
  const NAMES = "app.gracechurch.example files.gracechurch.example";
  /** The share's repository, which this server's own key opens; and who answers on the network. */
  const SEES = [
    STUBS,
    "restore_restic() {",
    '  [[ "$1" == host-key ]] || return 12',
    '  local at; at="$(restore_repository_directory "$2")"; shift 2',
    '  case "$1" in',
    // It leaves out one that it can't read, and says so on standard error alone.
    '  snapshots) printf "[%s]" "$(grep -h "^{" -- "$at"/snapshots/* | paste -sd, -)" ;;',
    '  cat) cat -- "$at/config" ;;',
    '  dump) cat -- "$at/manifests/$2" ;;',
    "  esac",
    "}",
    'restore_runs() { node "$checkout/deploy/scripts/backup-runs.mjs" "$@" 2>/dev/null; }',
    `recorded_network() { case "$1" in hostnames) echo "${NAMES}" ;; listen-address) echo 192.0.2.10 ;; announce) echo "\${ANNOUNCE-}" ;; tunnel) echo "\${TUNNEL-}" ;; esac; }`,
    'curl() { [[ -z "${ANSWERS-}" || "$*" != *$ANSWERS* ]] || printf 200; }',
    'pinned_node_image() { :; }; names_on_network() { [[ -z "${UNASKED-}" ]] || return 1; printf "%s" "${FOUND-}"; }',
  ].join("\n");
  const BACK = `${SEES}\nconfirm_name=main; move_cancel=1; move_back=1; command_move`;
  const OFF = `claims_old_off=1\n${BACK}`;
  const RESTORE_INSTEAD =
    "Restore the newest backup here instead, as an instance with another name. Nothing was changed.";

  /** A run on the share, as a backup leaves it there: its snapshots, and its manifest. */
  async function backedUp(share: string, run: string, parts = ["database", "files", "manifest"]) {
    const id = (part: string) => createHash("sha256").update(`${run} ${part}`).digest("hex");
    await mkdir(path.join(share, REPOSITORY, "snapshots"), { recursive: true });
    await mkdir(path.join(share, REPOSITORY, "manifests"), { recursive: true });
    for (const part of parts) {
      await writeFile(
        path.join(share, REPOSITORY, "snapshots", id(part)),
        `${JSON.stringify({
          time: "2026-12-26T01:01:00Z",
          tree: "8".repeat(64),
          paths: ["/staging"],
          hostname: "church-server",
          tags: [`ekklesia-run=${run}`, "ekklesia-kind=online", `ekklesia-part=${part}`],
          id: id(part),
        })}\n`,
      );
    }
    await writeFile(
      path.join(share, REPOSITORY, "manifests", id("manifest")),
      `${JSON.stringify({
        format: 1,
        run,
        kind: "online",
        installation: INSTALLATION,
        instance: "main",
        composition: { kind: "development", version: "", revision: "a".repeat(40) },
        startedAt: "2026-12-26T01:00:00Z",
        completedAt: "2026-12-26T01:02:00Z",
        parts: [
          {
            part: "database",
            snapshot: id("database"),
            holds: ["database.dump"],
            checks: [{ check: "pg_restore --list", entries: 12 }],
          },
          {
            part: "files",
            snapshot: id("files"),
            holds: ["objects", "configuration", "modules"],
            checks: [{ check: "files staged and backed up", files: 3 }],
            mail: "none",
          },
        ],
      })}\n`,
    );
    return path.join(share, REPOSITORY, "manifests", id("manifest"));
  }

  const long = async (share: string, server: Server) => {
    const before = new Date(Date.now() - 10 * 60_000);
    await utimes(path.join(share, CLAIMS, `${await server.id()}.alive`), before, before);
  };

  /** One that moved to a server that is gone by now: no sign of life for ten minutes. */
  async function gone(): Promise<{ old: Server; new: Server; share: string }> {
    const both = await away();
    const { old, new: next, share } = both;
    const backup = path.join(old.installation.work, "etc", "backup");
    await mkdir(path.join(backup, "credentials", "data"), { recursive: true });
    await writeFile(path.join(backup, "credentials", "data", "key"), "host-key");
    await writeFile(
      path.join(backup, "repositories"),
      `computer=church-server\ndata=${IDENTIFIER}\n`,
    );
    await backedUp(share, RUN);
    await writeFile(path.join(share, REPOSITORY, "config"), `{\n  "id": "${IDENTIFIER}"\n}\n`);
    const before = new Date(Date.now() - 20 * 60_000);
    const snapshots = path.join(share, REPOSITORY, "snapshots");
    for (const name of await readdir(snapshots))
      await utimes(path.join(snapshots, name), before, before);
    await next.claim("in-charge", "restore");
    await long(share, next);
    return both;
  }

  /** It refuses with these words, and nothing was started or claimed. */
  async function refuses(old: Server, share: string, words: string | RegExp, script = OFF) {
    const before = await claimFiles(share);
    const result = await old.run(script);
    expect(result.code, result.output).toBe(1);
    expect(result.output).toMatch(words);
    expect(await claimFiles(share)).toEqual(before);
    expect((await calls(old)) ?? []).not.toContain("answers");
    expect(await old.installation.read("state/fenced")).toMatch(/^state=stopped\n/u);
  }

  it("claims it from a server that is gone, once a person says that it is off", async () => {
    const { old, new: next, share } = await gone();
    await refuses(
      old,
      share,
      /server new-server gives no sign of life, which does not show that it is off\. Switch it off, and leave it off\. Then run this again with --old-server-off\./u,
      BACK,
    );
    await refuses(
      old,
      share,
      "the name typed does not match; nothing was changed.",
      OFF.replace("confirm_name=main;", "confirm_name=other;"),
    );
    // One that was cut off is no backup.
    await backedUp(share, "20261226T030000Z-0b0b0b0b", ["database", "files"]);
    const result = await old.run(OFF);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("with the data it had here.");
    expect((await calls(old)).slice(-2)).toEqual(["answers", "install fence= move=cancelling"]);
    const claim = await claimed(share, 4);
    expect(field(claim, "reason")).toBe("back");
    expect(field(claim, "server")).toBe(await old.id());
    expect(await old.installation.exists("state/fenced")).toBe(false);

    await next.run(CLAIMS_TICK);
    expect(await next.installation.read("state/fenced")).toContain("\nname=old-server\n");
  });

  it("is refused while that server runs, or an installation still answers", async () => {
    const { old, new: next, share } = await gone();
    // Silent on the share, and there all the same.
    for (const [given, where] of [
      ["ANSWERS=https://app.gracechurch.example/", "app\\.gracechurch\\.example"],
      [
        "ANSWERS=files.gracechurch.example:443:192.0.2.10",
        "files\\.gracechurch\\.example at 192\\.0\\.2\\.10",
      ],
      ["ANNOUNCE=yes; FOUND='church.local 192.0.2.20'", "church\\.local at 192\\.0\\.2\\.20"],
    ]) {
      await refuses(
        old,
        share,
        new RegExp(`the installation still answers: ${where}\\. Switch that server off`, "u"),
        `${given}\n${OFF}`,
      );
    }
    await refuses(
      old,
      share,
      "this server's network could not be asked whether another one answers",
      `ANNOUNCE=yes; UNASKED=1\n${OFF}`,
    );
    const alive = await next.run('claims_root="$(backup_mount_point)"; claims_alive');
    expect(alive.code, alive.output).toBe(0);
    await refuses(
      old,
      share,
      /server new-server, in charge since \S+Z, is still running\. Move the installation away from it there, then restore it here/u,
    );
  });

  it("is refused where the other server made a backup, whatever its clock says", async () => {
    const { old, share } = await gone();
    const newest = await backedUp(share, "20261227T010000Z-0c0c0c0c");
    await refuses(
      old,
      share,
      `there is a newer backup than this copy, run 20261227T010000Z-0c0c0c0c. ${RESTORE_INSTEAD}`,
    );
    // Its manifest is damaged: it may be a whole one.
    await writeFile(newest, "{}\n");
    await refuses(
      old,
      share,
      "there is a newer backup than this copy, run 20261227T010000Z-0c0c0c0c.",
    );

    const behind = await gone();
    await backedUp(behind.share, "20261225T010000Z-0c0c0c0c");
    await refuses(
      behind.old,
      behind.share,
      "there is a newer backup than this copy, run 20261225T010000Z-0c0c0c0c.",
    );
  });

  it("is refused where a clock was behind and what that server made can't be read either", async () => {
    const BEHIND = "20261225T010000Z-0c0c0c0c";
    const newer = `there is a newer backup than this copy, run ${BEHIND}. ${RESTORE_INSTEAD}`;
    const { old, share } = await gone();
    const manifest = await backedUp(share, BEHIND);
    await writeFile(manifest, "{}\n");
    await refuses(old, share, newer);
    await rm(manifest);
    await refuses(old, share, newer);
    // What says which run it is part of is damaged: it may be of any.
    const snapshots = path.join(share, REPOSITORY, "snapshots");
    await writeFile(path.join(snapshots, path.basename(manifest)), "damaged\n");
    await refuses(old, share, "the backups on the share could not be read");
    // And one that was only cut off on its way there is no backup.
    await rm(path.join(snapshots, path.basename(manifest)));
    await writeFile(path.join(snapshots, `${path.basename(manifest)}-tmp-1`), "cut");
    const result = await old.run(OFF);
    expect(result.code, result.output).toBe(0);
  });

  it("is refused where the share can't say what that server made", async () => {
    const { old, share } = await gone();
    const unread =
      "the backups on the share could not be read, so nothing shows that server new-server made none.";
    const config = path.join(share, REPOSITORY, "config");
    for (const other of [`{\n  "id": "${"e".repeat(64)}"\n}\n`, undefined]) {
      await (other === undefined ? rm(config) : writeFile(config, other));
      await refuses(old, share, `${unread} ${RESTORE_INSTEAD}`);
    }
    await writeFile(config, `{\n  "id": "${IDENTIFIER}"\n}\n`);
    // The other server took this one's key away.
    await refuses(old, share, unread, OFF.replace("== host-key", "== none"));

    // A server took over in between, and what it wrote can't be read.
    const between = await gone();
    await between.new.claim("in-charge", "restore");
    await long(between.share, between.new);
    await writeFile(path.join(between.share, CLAIMS, "00000003.claim"), "damaged\n");
    await refuses(
      between.old,
      between.share,
      "of which servers ran the installation since can't all be read, so nothing shows what those made.",
    );
    // Somebody took the claims away.
    await rm(path.join(between.share, CLAIMS), { recursive: true });
    await mkdir(path.join(between.share, CLAIMS));
    await refuses(
      between.old,
      between.share,
      "newest note of who is in charge is gone or can't be read, so nothing shows that no other server has taken over.",
    );
  });

  it("is refused where a server since keeps its backups somewhere else, also when another followed it", async () => {
    const { old, new: next, share } = await gone();
    await next.claim("in-charge", "left");
    await long(share, next);
    const words =
      /server new-server keeps its backups in another place since \S+Z, so nothing here shows how new they are\. Restore the newest one from there instead/u;
    await refuses(old, share, words);
    await next.claim("in-charge", "restore");
    await long(share, next);
    await refuses(old, share, words);
  });

  it("is refused where that server let go with everything, or its tunnel is needed", async () => {
    const { old, new: next, share } = await gone();
    await refuses(
      old,
      share,
      "the tunnel of this copy was replaced by the server that took over",
      `TUNNEL=managed\n${OFF}`,
    );
    await next.claim("released", "move");
    await refuses(
      old,
      share,
      /was moved away from server new-server on \S+Z, and its last backup \(run \S+\) has everything\. Restore the newest backup here instead/u,
    );
  });

  it("alone takes the word that the other server is off", async () => {
    const { old } = await ready();
    for (const given of ["", "--cancel "]) {
      const result = await old.run(`main move ${given}--old-server-off --instance main`);
      expect(result.code, result.output).toBe(64);
    }
  });
});

describe("a copy that stayed on its server, once the installation is back there", () => {
  const ID = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
  /** This server's installations: the one that stopped, and what a test adds to it. */
  const HERE = [
    'etc_root="$WORK/here/etc"; state_root="$WORK/here/state"; answers[PROXY]=caddy',
    `here() { mkdir -p "$etc_root/$1" "$state_root/$1"; printf 'instance=%s\\nid=%s\\n' "$1" "\${3:-${ID}}" >"$etc_root/$1/$MARKER_NAME"`,
    `  printf 'hostnames=grace.local grace-files.local\\nlisten-address=192.168.1.20\\n' >"$etc_root/$1/network"`,
    `  [[ -z "$2" ]] || printf 'state=stopped\\nclaim=%s\\n' "$2" >"$state_root/$1/fenced"; }`,
    'is() { instance="$1" project="ekklesia-$1" etc_directory="$etc_root/$1" state_directory="$state_root/$1" lock_file="$etc_root/.$1.lock"; }',
    "here main 3",
  ].join("\n");

  it("leaves its names and its address to the one that is back, and to no other", async () => {
    const { old } = await ready();
    const asks = `known_hostnames; known_listen_addresses; echo end`;
    const back = await old.run(`${HERE}\nis main-2; install_id=${ID}\n${asks}`);
    expect(back.output).toBe("end\n");
    const held = "grace.local main\ngrace-files.local main\n192.168.1.20 main\nend\n";
    for (const other of [
      `is other; install_id=11111111-2222-3333-4444-555555555555`,
      `is other; install_id=`,
      // One that runs keeps them, and so does one an operator fenced for good.
      `rm "$state_root/main/fenced"; is main-2; install_id=${ID}`,
      `echo state=fenced >"$state_root/main/fenced"; is main-2; install_id=${ID}`,
    ]) {
      expect((await old.run(`${HERE}\n${other}\n${asks}`)).output, other).toBe(held);
    }
  });

  it("knows which one is here in its place", async () => {
    const { old } = await ready();
    const says = async (before: string) =>
      (
        await old.run(
          `${HERE}\n${before}\nfor one in main main-2; do echo "$one=$(came_back_as "$one")"; done`,
        )
      ).output;
    expect(await says("")).toBe("main=\nmain-2=\n");
    expect(await says('here main-2 ""')).toBe("main=main-2\nmain-2=\n");
    // Both stopped: the one with the later claim was here last.
    expect(await says("here main-2 5")).toBe("main=main-2\nmain-2=\n");
    expect(await says("here main-2 5 11111111-2222-3333-4444-555555555555")).toBe(
      "main=\nmain-2=\n",
    );
  });

  it("is discarded only then, and once the one that is back has a backup that was checked", async () => {
    const { old } = await ready();
    const DISCARD = [
      STUBS,
      HERE,
      "refuse_foreign_directories() { :; }; refuse_foreign_resources() { :; }; discard_backup_unit() { :; }",
      "add_ingress_overlay() { :; }; add_backup_overlay() { :; }; list_project_resources() { :; }",
      'managed_discard_check() { calls cloudflare; }; refuse_discard_with_backups() { die "has backups"; }',
      "volume_exists() { :; }; start_account_fence() { calls accounts; }; remove_maintenance_units() { :; }",
      "remove_module_units() { :; }",
      "discard_remove_resources() { calls removed; }; remove_backup_service() { :; }; docker() { return 1; }",
      "is main; confirm_name=main",
    ].join("\n");
    const alone = await old.run(`${DISCARD}\ncommand_discard`);
    expect(alone.output).toContain("has backups");
    const early = await old.run(`${DISCARD}\nhere main-2 ""\ncommand_discard`);
    expect(early.code).toBe(1);
    expect(early.output).toContain(
      "is kept until a backup of main-2, which runs here now, was checked by restoring it. Nothing was removed.",
    );
    expect(await calls(old)).toEqual(["cloudflare"]);
    const result = await old.run(
      `${DISCARD}\nhere main-2 ""; echo "last-pass=20261227 x" >"$state_root/main-2/backup-check-status"\ncommand_discard; ls "$etc_root" "$state_root"`,
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("It runs here as main-2 now, whose backups are not touched.");
    expect(result.output).toMatch(/etc:\nmain-2\n[\s\S]*state:\nmain-2\n$/u);
    expect(await calls(old)).toEqual(["cloudflare", "removed"]);
  });
});
