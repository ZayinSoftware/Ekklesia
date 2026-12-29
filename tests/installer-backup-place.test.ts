import { chmod, cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  Installation,
  REPOSITORIES,
  removeScratch,
  SERVICE,
  SHARE,
} from "./backup-test-support.js";
import { field } from "./claims-test-support.js";
import { kitCode, kitGrouped, kitKeys } from "./recovery-kit-support.js";

/**
 * Another login or address for the backup place there is, `maintenance share`, and leaving it for
 * another, `maintenance leave-share` (ADR 0135 §7), with Docker and restic faked
 * (tests/fixtures/backup-service) and systemd and mount.cifs standing in for shares that are
 * directories: each has the login it takes, and may answer at more than one address. The kit that
 * opened a place before opens it after, whatever is done and wherever it was interrupted; nothing on a
 * share is ever removed; and nothing goes to a place that is not this installation's own.
 */

afterAll(removeScratch);

const KIT = kitCode("ABCDEFGHJKLMNPQRSTUVWXYZ");
const SECOND = kitCode("ZYXWVUTSRQPNMLKJHGFEDCBA");
const MOVED = "//nas2.example.org/backups";
const OTHER = "//disk.example.org/church";
const COPY = "//new-nas.example.org/backups";
const LOGIN = "username=backup\npassword=Share-Passw0rd-x9\n";
const NEW_LOGIN = "username=keeper\npassword=another-Passw0rd\n";

/** Shares as directories below `shares/`, moved to the mount point while they are mounted there. */
const SYSTEMD = `#!/usr/bin/env bash
WORK="$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")/.." && pwd)"
point="$WORK/state-root/.backup/main"
printf '%s\\n' "$*" >>"$WORK/systemctl-calls"
for unit; do :; done
unmounted() {
  grep -qF " $point " "$WORK/mountinfo" || return 0
  [[ ! -e "$WORK/fake/busy" ]] || exit 1
  mv -- "$point" "$WORK/shares/$(cat "$WORK/fake/mounted")"
  mkdir -- "$point"
  grep -vF " $point " "$WORK/mountinfo" >"$WORK/mountinfo.next"
  mv -- "$WORK/mountinfo.next" "$WORK/mountinfo"
}
case "$1" in
daemon-reload | enable) ;;
start | restart)
  unmounted
  url="$(sed -n 's/^What=//p' "$WORK/systemd/$unit")"
  place="$("$WORK/bin/share-at" "$url" "$(sed -n 's/^Options=.*credentials=\\([^,]*\\),.*/\\1/p' "$WORK/systemd/$unit")")" || exit 1
  rmdir -- "$point"
  mv -- "$WORK/shares/$place" "$point"
  printf '%s' "$place" >"$WORK/fake/mounted"
  echo "100 25 0:50 / $point rw,relatime - cifs $url rw,vers=3.1.1,seal,soft" >>"$WORK/mountinfo"
  ;;
stop) unmounted ;;
disable) unmounted ;;
show)
  case "$2" in
  --property=FragmentPath) [[ ! -f "$WORK/systemd/$unit" ]] || printf '%s\\n' "$WORK/systemd/$unit" ;;
  --property=LoadState) [[ -f "$WORK/systemd/$unit" ]] && echo loaded || echo not-found ;;
  --property=ActiveState) echo inactive ;;
  esac
  ;;
*) exit 1 ;;
esac
`;
/** The directory a share's address leads to, when the login is the one it takes. */
const SHARE_AT = `#!/usr/bin/env bash
WORK="$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")/.." && pwd)"
place="$(sed -n "s|^$1 ||p" "$WORK/fake/addresses")"
[[ -n "$place" && ! -e "$WORK/fake/$place.gone" ]] || exit 1
cmp -s -- "$2" "$WORK/fake/$place.login" || exit 1
printf '%s' "$place"
`;
const MOUNT = `#!/usr/bin/env bash
WORK="$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")/.." && pwd)"
credentials="$(sed 's/.*credentials=\\([^,]*\\),.*/\\1/' <<<"$4")"
place="$("$WORK/bin/share-at" "$6" "$credentials")" || exit 1
rmdir -- "$7"
if [[ "$(cat "$WORK/fake/mounted")" == "$place" && ! -e "$WORK/shares/$place" ]]; then
  ln -s -- "$WORK/state-root/.backup/main" "$7"
else
  ln -s -- "$WORK/shares/$place" "$7"
fi
echo "101 25 0:51 / $7 rw,relatime - cifs $6 rw,vers=3.1.1,seal,soft" >>"$WORK/mountinfo"
`;
const UMOUNT = `#!/usr/bin/env bash
WORK="$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")/.." && pwd)"
rm -- "$2" && mkdir -- "$2"
grep -vF " $2 " "$WORK/mountinfo" >"$WORK/mountinfo.next"
mv -- "$WORK/mountinfo.next" "$WORK/mountinfo"
`;

const PREAMBLE = [
  'systemd_directory="$WORK/systemd"',
  "host_identity() { printf 'sha256:church'; }; uname() { echo church-server; }",
  'boot_id_file="$WORK/boot-id"; uptime_file="$WORK/uptime"',
  "without_lock() { :; }",
  "refuse_upgrading_instance() { :; }",
  "add_ingress_overlay() { :; }; add_backup_overlay() { :; }",
  'compose_up() { printf "%s overlay=%s\\n" "$*" "$([[ -e "$(backup_overlay_file)" ]] && echo yes || echo no)" >>"$WORK/compose-ups"; [[ ! -e "$WORK/fake/no-start" ]]; }',
].join("\n");

class Church {
  private constructor(readonly installation: Installation) {}

  get work(): string {
    return this.installation.work;
  }

  /** An installation whose backups go to `//nas.example.org/backups` and recovery kit 1 opens them. */
  static async create(): Promise<Church> {
    const church = new Church(await Installation.create());
    const { installation, work } = church;
    await installation.recordDestination();
    await chmod(path.join(work, "etc", "backup", "share.credentials"), 0o600);
    for (const directory of [
      "shares/nas",
      "shares/other",
      "systemd",
      "state/steps",
      "state/logs",
    ]) {
      await mkdir(path.join(work, directory), { recursive: true });
    }
    for (const [name, content] of [
      ["systemctl", SYSTEMD],
      ["share-at", SHARE_AT],
      ["mount", MOUNT],
      ["umount", UMOUNT],
    ] as const) {
      await writeFile(path.join(work, "bin", name), content);
      await chmod(path.join(work, "bin", name), 0o755);
    }
    for (const [name, content] of Object.entries({
      "fake/addresses": `${SHARE} nas\n${MOVED} nas\n${OTHER} other\n${COPY} copy\n`,
      "fake/nas.login": LOGIN,
      "fake/other.login": NEW_LOGIN,
      "fake/copy.login": NEW_LOGIN,
      "fake/mounted": "",
      "etc/answers": `INSTANCE=main\nBACKUP_COMPUTER=church-server\nBACKUP_SHARE=${SHARE}\nPROXY=caddy\n`,
      "etc/backup-storage.yaml": "services: {}\n",
      mountinfo: "",
      "boot-id": "5d0f1c6e-0000-4000-8000-000000000001\n",
      uptime: "20.00 10.00\n",
      "new-login": NEW_LOGIN,
    })) {
      await writeFile(path.join(work, name), content, { mode: 0o600 });
    }
    const made = await church.run(
      [
        'unit="$(recorded_backup unit)"; printf "%s\\n" "$unit" >"$(backup_unit_claim_file)"',
        'backup_unit_content >"$systemd_directory/$unit"; systemctl restart "$unit"',
        SERVICE,
        REPOSITORIES,
        'act_backup_recovery && verify_backup_recovery && claims_first && touch "$state_directory/steps/backup-recovery" "$state_directory/steps/object-storage"',
      ].join("\n"),
      { typed: ["", kitGrouped(KIT)], kit: KIT },
    );
    expect(made.code, made.output).toBe(0);
    return church;
  }

  run(script: string, options: Parameters<Installation["run"]>[1] = {}) {
    return this.installation.run(`${PREAMBLE}\n${script}`, options);
  }

  /** The command, with an answers file's lines. */
  share(answers: Record<string, string>, before = "") {
    return this.run(`${before}\ncommand_maintenance_share`, { answers });
  }
  /** The same, with every file of the place on another share, as someone copied it there. */
  async copied(): Promise<string> {
    const copy = path.join(this.work, "shares", "copy");
    await rm(copy, { force: true, recursive: true });
    await cp(path.join(this.work, "state-root", ".backup", "main"), copy, { recursive: true });
    return copy;
  }
  leave(answers: Record<string, string> = {}, before = "") {
    return this.run(`${before}\nconfirm_name=main\ncommand_maintenance_leave_share`, { answers });
  }

  async fake(name: string, content = ""): Promise<void> {
    await writeFile(path.join(this.work, "fake", name), content);
  }

  /** Every file of a share and what is in it, wherever it is now. */
  async holds(share: string): Promise<Map<string, string>> {
    const mounted = (await readFile(path.join(this.work, "mountinfo"), "utf8")) !== "";
    const root =
      mounted && (await readFile(path.join(this.work, "fake", "mounted"), "utf8")) === share
        ? path.join(this.work, "state-root", ".backup", "main")
        : path.join(this.work, "shares", share);
    const files = new Map<string, string>();
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) {
        const file = path.join(entry.parentPath, entry.name);
        files.set(path.relative(root, file), await readFile(file, "utf8"));
      }
    }
    return files;
  }

  /** The backups on a share: what a kit opens, without the claims beside them. */
  async backups(share: string): Promise<Map<string, string>> {
    return new Map([...(await this.holds(share))].filter(([file]) => !file.includes("claims/")));
  }

  async lastClaim(share: string): Promise<string> {
    const claims = [...(await this.holds(share))].filter(([file]) => file.endsWith(".claim"));
    return claims.sort(([left], [right]) => left.localeCompare(right)).at(-1)?.[1] ?? "";
  }
}

/** Whether an install run finds the backups set up and whole, as it verifies them. */
const place = (church: Church) =>
  church.run(
    'answers[BACKUP_SHARE]="$(recorded_backup share)"; verify_backup_repositories && verify_backup_recovery && echo "OPENS $(backup_transport)"',
    { answers: { BACKUP_COMPUTER: "church-server" } },
  );

describe("another login, or another address, for the same place", () => {
  it.each([
    ["a login", { BACKUP_SHARE_CREDENTIALS: "new-login" }, SHARE, NEW_LOGIN],
    ["an address", { BACKUP_SHARE: MOVED }, MOVED, LOGIN],
    ["both", { BACKUP_SHARE: MOVED, BACKUP_SHARE_CREDENTIALS: "new-login" }, MOVED, NEW_LOGIN],
  ])("takes %s, and the backups go on where they were", async (_, given, share, login) => {
    const church = await Church.create();
    const before = await church.backups("nas");
    await church.fake("nas.login", login);
    const answers: Record<string, string> = { ...given };
    if (answers.BACKUP_SHARE_CREDENTIALS !== undefined) {
      answers.BACKUP_SHARE_CREDENTIALS = path.join(church.work, "new-login");
    }
    const changed = await church.share(answers);
    expect(changed.code, changed.output).toBe(0);
    expect(changed.output).toContain(`Backups go to ${share} with that login.`);
    expect(await church.backups("nas")).toEqual(before);
    expect(await church.installation.read("etc/backup/share.credentials")).toBe(login);
    expect(await church.installation.mode("etc/backup/share.credentials")).toBe("600");
    expect(field((await church.installation.read("etc/backup/destination")) ?? "", "share")).toBe(
      share,
    );
    expect(await church.installation.lines("etc/answers")).toEqual([
      "INSTANCE=main",
      "BACKUP_COMPUTER=church-server",
      `BACKUP_SHARE=${share}`,
      "PROXY=caddy",
    ]);
    const after = await place(church);
    expect(after.output).toContain("OPENS encrypted");
    // Nothing of the trial is left, and the passwords are in no command and no output.
    expect(await church.installation.exists("state-root/.restore")).toBe(false);
    expect(changed.output).not.toContain("Passw0rd");
    expect(await church.installation.read("systemctl-calls")).not.toContain("Passw0rd");
  });

  it("refuses a login that does not open it, another place, and what it does not read", async () => {
    const church = await Church.create();
    const before = await church.holds("nas");
    const login = path.join(church.work, "new-login");
    for (const [answers, words] of [
      [{ BACKUP_SHARE_CREDENTIALS: login }, "could not be mounted with SMB 3 encryption"],
      [
        { BACKUP_SHARE: OTHER, BACKUP_SHARE_CREDENTIALS: login },
        "this installation's backups are not on that share. For another place, leave the one there is first",
      ],
      [{ BACKUP_SHARE: "later" }, "needs the new BACKUP_SHARE"],
      [{}, "needs the new BACKUP_SHARE"],
      [{ BACKUP_SHARE: MOVED, BACKUP_COMPUTER: "church-server" }, "BACKUP_COMPUTER is not one"],
    ] as const) {
      const refused = await church.share(answers);
      expect(refused.code, refused.output).toBe(1);
      expect(refused.output).toContain(words);
      expect(refused.output).toMatch(/nothing was changed/iu);
    }
    expect(await church.holds("nas")).toEqual(before);
    expect((await place(church)).output).toContain("OPENS encrypted");
    expect(await church.installation.exists("state-root/.restore")).toBe(false);
  });

  it("refuses a login that can't write there, and takes one when the place is full", async () => {
    const church = await Church.create();
    const before = await church.backups("nas");
    const says = (problem: string) => `dd() { echo "dd: failed: ${problem}" >&2; return 1; }`;
    const refused = await church.share({ BACKUP_SHARE: MOVED }, says("Permission denied"));
    expect(refused.code, refused.output).toBe(1);
    expect(refused.output).toContain(
      "a file could not be written to the backup share and removed again. Give its account permission to change files there; nothing was changed.",
    );
    const destination = (await church.installation.read("etc/backup/destination")) ?? "";
    expect(field(destination, "share")).toBe(SHARE);
    const changed = await church.share({ BACKUP_SHARE: MOVED }, says("No space left on device"));
    expect(changed.code, changed.output).toBe(0);
    expect(await church.backups("nas")).toEqual(before);
    expect((await place(church)).output).toContain("OPENS encrypted");
  });

  it("changes nothing while something still uses the place, and the backup service runs on", async () => {
    const church = await Church.create();
    const running = await church.installation.read("fake/running-label");
    expect(running).toBeTruthy();
    await church.fake("busy");
    const refused = await church.share({ BACKUP_SHARE: MOVED });
    expect(refused.code, refused.output).toBe(1);
    expect(refused.output).toContain("could not be stopped, so nothing was changed.");
    expect(await church.installation.read("fake/running-label")).toBe(running);
    const destination = (await church.installation.read("etc/backup/destination")) ?? "";
    expect(field(destination, "share")).toBe(SHARE);
    expect((await place(church)).output).toContain("OPENS encrypted");
  });

  it("takes another place only with all of this installation's on it, before anything is changed", async () => {
    const church = await Church.create();
    const { installation, work } = church;
    const RUN = "20261226T010000Z-0123abcd";
    const computer = "ekklesia-backups/church-server";
    const newest = "f".repeat(64);
    for (const [name, content] of Object.entries({
      [`state-root/.backup/main/${computer}/ekklesia/runs/${RUN}`]: newest,
      [`state-root/.backup/main/${computer}-anchors/ekklesia/snapshots/${newest}`]: "",
      "state/anchors-status": `result=succeeded\nsnapshot=${newest}\n`,
      "state/backup-status": `run=${RUN}\nresult=succeeded\nlast-success=${RUN} 2026-12-26T01:02:00Z\n`,
    })) {
      await mkdir(path.dirname(path.join(work, name)), { recursive: true });
      await writeFile(path.join(work, name), content);
    }
    const files = ["etc/backup/destination", "etc/backup/share.credentials", "etc/answers"];
    const before = await Promise.all(files.map((file) => installation.read(file)));
    const running = await installation.read("fake/running-label");
    const changing = async () =>
      (await installation.lines("systemctl-calls")).filter((call) => !call.startsWith("show "));
    const calls = await changing();
    const answers = {
      BACKUP_SHARE: COPY,
      BACKUP_SHARE_CREDENTIALS: path.join(work, "new-login"),
    };
    const anchors = `${computer}-anchors/ekklesia`;
    const keys = `${computer}-keys/ekklesia`;
    const kit = (await installation.lines("etc/backup/recovery")).map((line) => line.split("="));
    const kitKey = (of: string) => kit.find(([name]) => name === `${of}-key`)?.[1] ?? "";
    // The data repository's key file is there every time.
    for (const [gone, lacks] of [
      [anchors, "its anchors repository"],
      [`${anchors}/config`, "its anchors repository"],
      [`${computer}/ekklesia/config`, "its data repository"],
      [`${computer}/ekklesia/runs/${RUN}`, `its newest backup, run ${RUN}`],
      [`${anchors}/snapshots/${newest}`, "the newest copy of its audit checkpoints"],
      [`${anchors}/keys/${kitKey("anchors")}`, "the recovery kit's key of its anchors repository"],
      [keys, "what its recovery kit opens"],
      [`${computer}-keys/kits/kit-1`, "what its recovery kit opens"],
      ["ekklesia-claims", "its newest note of which server is in charge"],
    ] as const) {
      const copy = await church.copied();
      expect(await readdir(path.join(copy, path.dirname(gone))), gone).toContain(
        path.basename(gone),
      );
      await rm(path.join(copy, gone), { recursive: true });
      const refused = await church.share(answers);
      expect(refused.code, `${gone}: ${refused.output}`).toBe(1);
      expect(refused.output, gone).toContain(
        `only a part, or an older copy, of this installation's backups: ${lacks} is not there, or could not be read. The backups go on where they are. Nothing was changed.`,
      );
    }
    // Without the key by which the data repository is known, it is another place altogether.
    const without = await church.copied();
    await rm(path.join(without, computer, "ekklesia", "keys", kitKey("data")));
    expect((await church.share(answers)).output).toContain(
      "this installation's backups are not on that share. For another place, leave the one there",
    );
    // Another installation's repository where this one's should be.
    const copy = await church.copied();
    await writeFile(path.join(copy, anchors, "config"), "a".repeat(64));
    expect((await church.share(answers)).output).toContain("its anchors repository is not there");
    // The service, the mount, the login and the record are as they were: nothing was even stopped.
    expect(await Promise.all(files.map((file) => installation.read(file)))).toEqual(before);
    expect(await installation.read("fake/running-label")).toBe(running);
    expect(await changing()).toEqual(calls);
    expect(await installation.exists("state-root/.restore")).toBe(false);
    expect((await place(church)).output).toContain("OPENS encrypted");
    // One with all of it is the place.
    await church.copied();
    const changed = await church.share(answers);
    expect(changed.code, changed.output).toBe(0);
    expect((await place(church)).output).toContain("OPENS encrypted");
  });

  it("is finished by the same command after an interruption", async () => {
    const church = await Church.create();
    const answers = {
      BACKUP_SHARE: MOVED,
      BACKUP_SHARE_CREDENTIALS: path.join(church.work, "new-login"),
    };
    await church.fake("nas.login", NEW_LOGIN);
    const cut = await church.share(answers, "EKKLESIA_INSTALL_FAULT=maintenance:share-recorded");
    expect(cut.code).not.toBe(0);
    const again = await church.share(answers);
    expect(again.code, again.output).toBe(0);
    expect((await place(church)).output).toContain("OPENS encrypted");
  });
});

describe("leaving a place for another", () => {
  it("removes nothing there, says so there, and leaves this host as one without backups", async () => {
    const church = await Church.create();
    const before = await church.backups("nas");
    // A kit that was begun and never finished: whoever kept a copy of it has one that opens nothing.
    await writeFile(path.join(church.work, "etc/backup/recovery.new-kit"), "kit=2\n");
    const left = await church.leave({ BACKUP_SHARE: OTHER });
    expect(left.code, left.output).toBe(0);
    expect(left.output).toContain(
      `What is on ${SHARE} stays there, and recovery kit 1 opens it: keep the kit`,
    );
    expect(await church.backups("nas")).toEqual(before);
    const claim = await church.lastClaim("nas");
    expect(field(claim, "number")).toBe("2");
    expect(field(claim, "state")).toBe("in-charge");
    expect(field(claim, "reason")).toBe("left");
    expect(field(claim, "place")).toBe(OTHER);
    // The installation has no share: no mount, unit, service, timer, key or login of it.
    expect(await church.installation.read("mountinfo")).toBe("");
    expect(await readdir(path.join(church.work, "systemd"))).toEqual([]);
    expect(await readdir(path.join(church.work, "etc"))).not.toContain("backup");
    expect(await readdir(path.join(church.work, "etc"))).not.toContain("backup.left");
    expect(await church.installation.exists("etc/backup-storage.yaml")).toBe(false);
    expect(await church.installation.lines("compose-ups")).toEqual([
      "backup-job object-storage api audit overlay=no",
    ]);
    expect(await readdir(path.join(church.work, "state", "steps"))).toEqual(["object-storage"]);
    expect(await church.installation.lines("etc/answers")).toEqual([
      "INSTANCE=main",
      "PROXY=caddy",
      "BACKUP_SHARE=later",
    ]);
    // The claims' key stays: the next place's claims are this installation's own as well.
    expect(await church.installation.exists("etc/claims.key")).toBe(true);
    // Which kit opens what stayed behind is in every backup from now on, and shown.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a bash expansion, not a template
    const files = await church.run('echo "${BACKUP_CONFIGURATION_FILES[*]}"');
    expect(files.output).toContain("backup-places");
    const status = await church.run("backup_storage_status; first_kit_number");
    expect(status.output).toMatch(
      /^Backups: {7}not configured.*\n {2}earlier backups {5}until \S+Z on \/\/nas\.example\.org\/backups \(church-server\): recovery kit 1 opens them\..*\n3$/u,
    );
    // Once more changes nothing.
    const again = await church.leave();
    expect(again.output).toContain("has no backup share. Nothing was changed.");
  });

  it("needs the instance's name", async () => {
    const church = await Church.create();
    const before = await church.holds("nas");
    const refused = await church.run("confirm_name=other\ncommand_maintenance_leave_share", {
      answers: {},
    });
    expect(refused.code).toBe(1);
    expect(refused.output).toContain("the name typed does not match; nothing was changed.");
    expect(await church.holds("nas")).toEqual(before);
    expect((await place(church)).output).toContain("OPENS encrypted");
  });

  it.each([
    "leave-told",
    "leave-noted",
    "leave-places",
    "leave-gone",
  ])("is finished by the same command after an interruption at %s", async (fault) => {
    const church = await Church.create();
    const before = await church.backups("nas");
    const cut = await church.leave({}, `EKKLESIA_INSTALL_FAULT=maintenance:${fault}`);
    expect(cut.code).not.toBe(0);
    const other = await church.share({ BACKUP_SHARE: MOVED });
    if (fault === "leave-told") {
      // The share knows, and nothing of this installation has changed yet.
      expect(other.code, other.output).toBe(0);
    } else {
      // Nothing else is done to an installation that is halfway out.
      expect(other.output).toContain("instance main is leaving its backup share (since ");
    }
    const again = await church.leave();
    expect(again.code, again.output).toBe(0);
    expect(await church.backups("nas")).toEqual(before);
    expect(field(await church.lastClaim("nas"), "number")).toBe("2");
    expect(await church.installation.lines("etc/backup-places")).toHaveLength(1);
    expect(await readdir(path.join(church.work, "etc"))).not.toContain("backup");
    expect(field((await church.installation.read("state/backup-share-left")) ?? "", "state")).toBe(
      "left",
    );
  });

  /** The installation is as it was, and goes on looking at who is in charge. */
  const stays = async (church: Church, output: string) => {
    expect(output).toContain("The backups stay where they are, and nothing was changed.");
    expect(await church.installation.exists("state/backup-share-left")).toBe(false);
    expect(await church.installation.exists("etc/backup/destination")).toBe(true);
    expect(await church.installation.lines("etc/answers")).toContain(`BACKUP_SHARE=${SHARE}`);
    expect(await readdir(path.join(church.work, "systemd"))).toEqual(
      expect.arrayContaining([expect.stringMatching(/-claims\.timer$/u)]),
    );
    expect(await church.installation.read("fake/running-label")).toBeTruthy();
  };
  /** The claims' timer, which an install run makes with the schedule. */
  const WATCHED = [
    'install -d "$(maintenance_runner_directory)"; claims_unit_base >"$(claims_units_file)"',
    'claims_service_content >"$systemd_directory/$(claims_unit_base).service"',
    'claims_timer_content >"$systemd_directory/$(claims_unit_base).timer"',
  ].join("\n");

  it("leaves a place that doesn't answer only when a person says that it is gone", async () => {
    const church = await Church.create();
    expect((await church.run(WATCHED)).code).toBe(0);
    await church.run('systemctl stop "$(recorded_backup unit)"');
    await church.fake("nas.gone");
    const refused = await church.leave();
    expect(refused.code, refused.output).toBe(1);
    expect(refused.output).toContain("the backup share doesn't answer, so it can't be told that");
    expect(refused.output).toContain("run this with --share-gone");
    await stays(church, refused.output);
    const left = await church.leave({}, "share_gone=1");
    expect(left.code, left.output).toBe(0);
    expect(left.output).toContain("the share could not be told that the backups go elsewhere");
    expect(await readdir(path.join(church.work, "etc"))).not.toContain("backup");
    expect(await readdir(path.join(church.work, "systemd"))).toEqual([]);
    expect(await church.installation.read("etc/backup-places")).toMatch(
      /^\S+Z\t\/\/nas\.example\.org\/backups\tchurch-server\t1\n$/u,
    );
  });

  it("is mounted and says nothing any more: that one doesn't answer either", async () => {
    const church = await Church.create();
    expect((await church.run(WATCHED)).code).toBe(0);
    const DEAD = `eval "real_$(declare -f timeout || echo 'timeout() { command timeout "$@"; }')"
timeout() { [[ "$*" != *"/.backup/main"* || "$*" == *umount* ]] || return 124; real_timeout "$@"; }`;
    const refused = await church.leave({}, DEAD);
    expect(refused.code, refused.output).toBe(1);
    expect(refused.output).toContain("the backup share doesn't answer");
    await stays(church, refused.output);
    const left = await church.leave({}, `${DEAD}\nshare_gone=1`);
    expect(left.code, left.output).toBe(0);
  });

  it("changes nothing while one that answers is not told for certain, whatever is said of it", async () => {
    const church = await Church.create();
    expect((await church.run(WATCHED)).code).toBe(0);
    const before = await church.holds("nas");
    for (const [what, script, words] of [
      // It takes no new file: full, or the login may only read.
      [
        "no claim",
        "claims_create() { return 1; }",
        "could not be told that the backups go elsewhere",
      ],
      // It took the claim, and the answer whether it counts was lost.
      [
        "no answer",
        'eval "real_$(declare -f claims_read)"; claims_read() { [[ ! -e "$(claims_number_file 2 claim)" ]] && real_claims_read; }',
        "could not be told that the backups go elsewhere",
      ],
      // Its claims can't be read at all.
      [
        "unreadable",
        "claims_read() { return 1; }",
        "it can't be told from the backup share whether",
      ],
    ] as const) {
      const refused = await church.leave({}, `share_gone=1\n${script}`);
      expect(refused.code, `${what}: ${refused.output}`).toBe(1);
      expect(refused.output, what).toContain(words);
      await stays(church, refused.output);
    }
    for (const [file, content] of before) {
      expect((await church.holds("nas")).get(file), file).toBe(content);
    }
    // Whether the lost one counts is found out by the same command, which makes no second one.
    const left = await church.leave({ BACKUP_SHARE: OTHER });
    expect(left.code, left.output).toBe(0);
    expect(field(await church.lastClaim("nas"), "reason")).toBe("left");
    expect(field(await church.lastClaim("nas"), "number")).toBe("2");
  });

  it("changes nothing while a newer claim there can't be read, or there is none any more", async () => {
    for (const fault of ["damaged", "none"]) {
      const church = await Church.create();
      expect((await church.run(WATCHED)).code).toBe(0);
      const claims = path.join(church.work, "state-root", ".backup", "main", "ekklesia-claims");
      const [installation = ""] = await readdir(claims);
      if (fault === "none") {
        await rm(claims, { recursive: true });
      } else {
        await writeFile(path.join(claims, installation, "00000002.claim"), "damaged");
        await writeFile(path.join(claims, installation, "00000002.outcome"), "");
      }
      const refused = await church.leave({}, "share_gone=1");
      expect(refused.code, `${fault}: ${refused.output}`).toBe(1);
      expect(refused.output, fault).toMatch(
        /(can't be told from the backup share whether|no longer shows that) this server is (still )?in charge/u,
      );
      await stays(church, refused.output);
    }
  });

  it("makes the next place's kit with the next number, and coming back claims it again", async () => {
    const church = await Church.create();
    expect((await church.leave({ BACKUP_SHARE: OTHER })).code).toBe(0);
    const setUp = async (share: string, login: string, kit: string) => {
      const work = church.work;
      await mkdir(path.join(work, "etc", "backup"), { recursive: true });
      await writeFile(path.join(work, "etc", "backup", "share.credentials"), login);
      await writeFile(
        path.join(work, "etc", "backup", "destination"),
        `share=${share}\nmount-point=${work}/state-root/.backup/main\nunit=state\\x2droot-.backup-main.mount\n`,
      );
      await mkdir(path.join(work, "state-root", ".backup", "main"), { recursive: true });
      return await church.run(
        [
          'unit="$(recorded_backup unit)"; printf "%s\\n" "$unit" >"$(backup_unit_claim_file)"',
          'backup_unit_content >"$systemd_directory/$unit"; systemctl restart "$unit"',
          SERVICE,
          REPOSITORIES,
          "act_backup_recovery && verify_backup_recovery && claims_first",
        ].join("\n"),
        {
          typed: ["", kitGrouped(kit)],
          kit,
          answers: { BACKUP_SHARE: share, BACKUP_COMPUTER: "church-server" },
        },
      );
    };
    const next = await setUp(OTHER, NEW_LOGIN, SECOND);
    expect(next.code, next.output).toBe(0);
    expect(await church.installation.lines("etc/backup/recovery")).toContain("kit=2");
    expect(field(await church.lastClaim("other"), "reason")).toBe("backups");
    // Each kit opens its own place alone.
    const keys = async (share: string) =>
      [...(await church.holds(share)).keys()].filter((file) => file.includes("/keys/"));
    expect((await keys("nas")).length).toBeGreaterThan(0);
    expect(await keys("other")).not.toEqual(await keys("nas"));
    expect(kitKeys(KIT).data).not.toBe(kitKeys(SECOND).data);
    // Back to the first: another name for its repositories, and a claim after the one that left it.
    expect((await church.leave({ BACKUP_SHARE: SHARE })).code).toBe(0);
    expect(await church.installation.lines("etc/backup-places")).toHaveLength(2);
    const third = await church.run("first_kit_number");
    expect(third.output).toBe("3");
    await church.fake("mounted", "");
    const back = await church.run(
      [
        `mkdir -p "$WORK/etc/backup" "$WORK/state-root/.backup/main"; cp "$WORK/fake/nas.login" "$WORK/etc/backup/share.credentials"`,
        `printf 'share=${SHARE}\\nmount-point=%s\\nunit=u.mount\\n' "$(backup_mount_point)" >"$(backup_destination_file)"`,
        'backup_unit_content >"$systemd_directory/u.mount"; systemctl restart u.mount; claims_first',
      ].join("\n"),
    );
    expect(back.code, back.output).toBe(0);
    const claim = await church.lastClaim("nas");
    expect(field(claim, "number")).toBe("3");
    expect(field(claim, "reason")).toBe("backups");
  });

  it("is told to a restore from the place that was left", async () => {
    const church = await Church.create();
    expect((await church.leave()).code).toBe(0);
    const restore = (evenIfRunning: number) =>
      church.run(
        [
          "host_identity() { printf 'sha256:replacement'; }",
          'claims_open() { claims_root="$WORK/shares/nas"; }; claims_close() { :; }',
          `declare -A restore_chosen=([run]=r1 [completed]=2026-12-20T02:00:00Z [installation]="$install_id"); restore_even_if_running=${evenIfRunning}`,
          'restore_chosen_file() { cat "$WORK/etc/claims.key"; }',
          "restore_claims_check",
        ].join("\n"),
        { answers: { RESTORE_SHARE: SHARE, RESTORE_SHARE_CREDENTIALS: "/root/login" } },
      );
    const refused = await restore(0);
    expect(refused.code).toBe(1);
    expect(refused.output).toMatch(
      /server church-server has kept its backups on another share since \S+Z, so there are newer ones than these\./u,
    );
    const told = await restore(1);
    expect(told.code, told.output).toBe(0);
    expect(told.output).toContain("It would not stop by itself: keep it off for good.");
  });
});
