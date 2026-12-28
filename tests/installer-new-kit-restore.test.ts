import { chmod, cp, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  Installation,
  REPOSITORIES,
  removeScratch,
  repositoryRoot,
  SERVICE,
  SHARE_DIRECTORY,
  SIGNING_KEY,
  SIGNING_KEY_FINGERPRINT,
} from "./backup-test-support.js";
import { kitCode, kitGrouped, recoveryCheck } from "./recovery-kit-support.js";

/**
 * A server lost while it makes a new recovery kit (`maintenance kit`, ADR 0135 §7). A new server has
 * nothing of it: only the backup share, as it was at that moment, and the kits on paper. The share is
 * copied after every change the command makes there, each step of a removal included, and from each copy
 * the installer's own restore is run on an empty host with every kit there is: the kit's record, its
 * keys, and the keys repository's copy of the audit signing key, proved, by a proof and by a takeover.
 * At every one of them a kit, or the two recovery records, must restore. Choosing the run itself is
 * tests/installer-restore.test.ts's, and scripts/test-backup-share-host.sh does it with the real restic.
 */

afterAll(removeScratch);

const RUN = "20261207T023005Z-3c3c3c3c";
const FIRST = kitCode("ABCDEFGHJKLMNPQRSTUVWXYZ");
const SECOND = kitCode("ZYXWVUTSRQPNMLKJHGFEDCBA");
const THIRD = kitCode("234567ABCDEFGHJKLMNPQRST");
const R = "AAAAABBBBBCCCCCDDDDDEEEEEFFFFFGGGGGHHHHH";
const R2 = "JJJJJKKKKKMMMMMNNNNNPPPPPQQQQQRRRRRSSSSS";
const KEYS_PASSWORD = "TTTTTUUUUUVVVVVWWWWWXXXXXYYYYYZZZZZ22222";
const K = "3333344444555556666677777AAAAABBBBBCCCCC";

/** What a person types on the new server: a kit's code, or the two records' keys; then the key's line. */
const kit = (code: string) => [kitGrouped(code), SIGNING_KEY_FINGERPRINT];
const RECORDS = [R, R2, K, SIGNING_KEY_FINGERPRINT];
const enrolled = (code: string) => ({ typed: ["", kitGrouped(code)], kit: code });

const NOT_BUSY =
  "refuse_fenced_instance() { :; }; refuse_upgrading_instance() { :; }; refuse_rotating_instance() { :; }";
const NEW_KIT = [
  NOT_BUSY,
  'backup_runs() { node "$checkout/deploy/scripts/backup-runs.mjs" "$@" 2>/dev/null; }',
  "command_maintenance_kit",
].join("\n");

/** <function> as it is, then the run killed, as an interruption would end it. */
const killAfter = (name: string) =>
  [
    `eval "original_$(declare -f ${name})"`,
    `${name}() { original_${name} "$@"; kill -KILL "$$" "$BASHPID"; }`,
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
  const result = await installation.run("act_backup_recovery", enrolled(FIRST));
  expect(result.code, result.output).toBe(0);
  return installation;
}

/** One set up by release 0.2.11, with its two recovery records. */
async function withRecords(): Promise<Installation> {
  const installation = await prepared();
  await writeFile(
    path.join(installation.work, "etc", "backup", "recovery.pending"),
    `made=2026-12-06\ndata-check=${recoveryCheck(R)}\nanchors-check=${recoveryCheck(R2)}\npassword-check=${recoveryCheck(KEYS_PASSWORD)}\nkey-check=${recoveryCheck(K)}\n`,
  );
  const result = await installation.run("act_backup_recovery", {
    typed: [R, R2, KEYS_PASSWORD, K],
  });
  expect(result.code, result.output).toBe(0);
  return installation;
}

/** The share after each change a run of `maintenance kit` makes there, in order, as it was before first. */
async function moments(
  installation: Installation,
  options: Parameters<Installation["run"]>[1],
): Promise<string[]> {
  const at = path.join(installation.work, "moments");
  await mkdir(at);
  const bin = path.join(installation.work, "bin");
  await rename(path.join(bin, "restic"), path.join(bin, "restic-itself"));
  await writeFile(
    path.join(bin, "moment"),
    [
      "#!/usr/bin/env bash",
      `share="$WORK/${SHARE_DIRECTORY}"; last="$(ls "$WORK/moments" | tail -n 1)"`,
      '[[ -z "$last" ]] || ! diff -r -q "$WORK/moments/$last" "$share" >/dev/null 2>&1 || exit 0',
      'cp -a -- "$share" "$WORK/moments/$(printf %03d "$(ls "$WORK/moments" | wc -l)")"',
    ].join("\n"),
  );
  await writeFile(
    path.join(bin, "restic"),
    '#!/usr/bin/env bash\nstatus=0; "$WORK/bin/restic-itself" "$@" || status=$?; "$WORK/bin/moment"; exit "$status"\n',
  );
  for (const program of ["moment", "restic"]) {
    await chmod(path.join(bin, program), 0o755);
  }
  const result = await installation.run(
    [
      '"$WORK/bin/moment"',
      ...["mv", "mkdir", "sync"].map(
        (name) =>
          `${name}() { local status=0; command ${name} "$@" || status=$?; "$WORK/bin/moment"; return "$status"; }`,
      ),
      // A directory is removed one entry at a time, as an interruption could leave it.
      'rm() { local at entry status=0; for at; do [[ "$at" == */ekklesia-backups/* && -d "$at" && ! -L "$at" ]] || continue; for entry in "$at"/*; do command rm -rf -- "$entry"; "$WORK/bin/moment"; done; done; command rm "$@" || status=$?; "$WORK/bin/moment"; return "$status"; }',
      NEW_KIT,
    ].join("\n"),
    options,
  );
  expect(result.code, result.output).toBe(0);
  const found = (await readdir(at)).sort().map((name) => path.join(at, name));
  // Its keys, its repository and what is in it, its record, and what each removal takes away.
  expect(found.length).toBeGreaterThan(10);
  return found;
}

type Mode = "proof" | "takeover";

/** The installer's own restore on an empty host, from that share alone, with what is typed there. */
async function restored(
  share: string,
  typed: string[],
  mode: Mode,
): Promise<{ works: boolean; output: string; host: Installation }> {
  const host = await Installation.create();
  await mkdir(path.join(host.work, "state-root/.restore/restored"), { recursive: true });
  await cp(share, path.join(host.work, "state-root/.restore/restored/ekklesia-backups"), {
    recursive: true,
    preserveTimestamps: true,
  });
  const result = await host.run(
    [
      'instance=restored; project=ekklesia-restored; etc_directory="$WORK/new/etc/restored"',
      `state_directory="$WORK/new/state/restored"; restore_mode=${mode}; restore_chosen[run]=${RUN}`,
      'mkdir -p "$etc_directory/audit-key" "$state_directory"; chmod 700 "$etc_directory/audit-key"',
      'exec {recovery_terminal}>>"$recovery_terminal_path"',
      "pinned_restic_image() { echo restic; }; pinned_node_image() { echo node; }",
      `restore_runs() { node ${JSON.stringify(path.join(repositoryRoot, "deploy/scripts/backup-runs.mjs"))} "$@"; }`,
      // What chown would have given the image's user reads as the image's user's.
      'stat() { if [[ "$1 $2" == "-c %u %a" ]]; then command stat -c "1000 %a" "${@:3}"; else command stat "$@"; fi; }',
      // Step 0 opens each repository with its own key; the run it chooses there is not this test's.
      'opened() { restore_identities[$1]="$(restore_repository_identity "$2" "$3")" && [[ -n "${restore_identities[$1]}" ]] || die "$1 was not opened"; }',
      'restore_choose_run() { opened data "$restore_r" church-server; }',
      'restore_read_anchors() { opened anchors "$restore_r_prime" church-server-anchors; }',
      "restore_confirm_fenced() { :; }; restore_cleanup() { :; }; restore_release() { :; }; restore_isolated() { :; }",
      "restore_now() { act_restore_audit_key && verify_restore_audit_key && write_restore_record verified && echo RESTORED; }",
      "restore_mounted",
    ].join("\n"),
    { answers: { RESTORE_COMPUTER: "church-server" }, typed },
  );
  const works = result.code === 0 && result.output.includes("RESTORED");
  if (works && mode === "takeover") {
    expect(await host.read("new/etc/restored/audit-key/signing-key.pem")).toBe(SIGNING_KEY);
  }
  // Refused by the installer's own words, never by a command that failed.
  expect(works || /^ekklesia-install: /mu.test(result.output), result.output).toBe(true);
  return { works, output: result.output, host };
}

/** Whether each of `ways` restores from each moment, in every mode alike; and that one of them always does. */
async function matrix(shares: string[], ways: string[][], modes: Mode[]): Promise<boolean[][]> {
  const found: boolean[][] = [];
  for (const share of shares) {
    const results = await Promise.all(
      ways.map(async (typed) => {
        const each = await Promise.all(modes.map((mode) => restored(share, typed, mode)));
        const works = each.map((result) => result.works);
        expect(new Set(works).size, each.map((result) => result.output).join("\n")).toBe(1);
        return works.includes(true);
      }),
    );
    expect(results, share).toContain(true);
    found.push(results);
  }
  return found;
}

const recordThere = async (share: string, number: number): Promise<boolean> =>
  (
    await readdir(path.join(share, "church-server-keys", "kits")).catch((): string[] => [])
  ).includes(`kit-${number}`);

/** What there was works until the new kit's record is on the share, and the new kit from then on. */
async function expectHandedOver(
  shares: string[],
  ways: string[][],
  number: number,
  modes: Mode[] = ["proof", "takeover"],
): Promise<void> {
  const works = await matrix(shares, ways, modes);
  const before = works[0]?.slice(0, -1) ?? [];
  let both = 0;
  for (const [index, share] of shares.entries()) {
    const now = works[index] ?? [];
    if (await recordThere(share, number)) {
      expect(now.at(-1), share).toBe(true);
      both += now.slice(0, -1).includes(true) ? 1 : 0;
    } else {
      expect(now.slice(0, -1), share).toEqual(before);
    }
  }
  expect(before).toContain(true);
  // Both, once at least: nothing is removed by the change that puts the new kit in use.
  expect(both).toBeGreaterThan(0);
  expect(works.at(-1)).toEqual([...before.map(() => false), true]);
}

const TIMEOUT = 240_000;

describe("a server lost while it makes a new recovery kit", () => {
  it("is restored with the old kit until the new one is whole, and with the new one from then on", {
    timeout: TIMEOUT,
  }, async () => {
    const installation = await withKit();
    const shares = await moments(installation, enrolled(SECOND));
    await expectHandedOver(shares, [kit(FIRST), kit(SECOND)], 2);
  });

  it("is restored with the two recovery records until the kit that replaces them is whole", {
    timeout: TIMEOUT,
  }, async () => {
    const installation = await withRecords();
    const shares = await moments(installation, enrolled(SECOND));
    await expectHandedOver(shares, [RECORDS, kit(SECOND)], 1);
  });

  it.each([
    ["before its record was written", "kit_opens_everything"],
    ["once its record was written", "kit_record_keep"],
    ["once the old kit's keys were removed", "repository_keys_remove"],
  ])(
    "is restored with a kit that was there while another replaces one interrupted %s",
    { timeout: TIMEOUT },
    async (_name, stop) => {
      const installation = await withKit();
      const stopped = await installation.run(`${killAfter(stop)}\n${NEW_KIT}`, enrolled(SECOND));
      expect(stopped.code, stopped.output).not.toBe(0);
      const shares = await moments(installation, {
        typed: ["", "", kitGrouped(THIRD)],
        kit: THIRD,
      });
      await expectHandedOver(shares, [kit(FIRST), kit(SECOND), kit(THIRD)], 3, ["takeover"]);
    },
  );

  /** The new server, its backups going on in the repositories a takeover with that kit restored from. */
  async function takenOver(share: string, code: string): Promise<Installation> {
    const { works, output, host } = await restored(share, kit(code), "takeover");
    expect(works, output).toBe(true);
    const next = await Installation.create();
    await next.recordDestination();
    await cp(share, path.join(next.work, SHARE_DIRECTORY), { recursive: true });
    await writeFile(
      path.join(next.work, "state", "restore"),
      (await readFile(path.join(host.work, "new/state/restored/restore"), "utf8")).replace(
        "result=verified",
        "result=taken-over",
      ),
    );
    const adopted = await next.run(
      `${SERVICE}\n${REPOSITORIES}\nact_backup_recovery && verify_backup_recovery && echo RECOVERY-VERIFIED`,
      { typed: [kitGrouped(code), ""] },
    );
    expect(adopted.code, adopted.output).toBe(0);
    expect(adopted.output).toContain("RECOVERY-VERIFIED");
    return next;
  }

  /** <share>: the first moment with the new kit's record on it, or the last one without. */
  async function around(
    shares: string[],
    number: number,
  ): Promise<{ without: string; with: string }> {
    const there = await Promise.all(shares.map((share) => recordThere(share, number)));
    const first = there.indexOf(true);
    return { without: shares[first - 1] ?? "", with: shares[first] ?? "" };
  }

  it("goes on with the kit it was restored with, and the next kit takes no place the lost one left", {
    timeout: TIMEOUT,
  }, async () => {
    const lost = await withKit();
    const at = await around(await moments(lost, enrolled(SECOND)), 2);
    for (const [share, code, number, place] of [
      [at.without, FIRST, 1, "ekklesia"],
      [at.with, FIRST, 1, "ekklesia"],
      [at.with, SECOND, 2, "ekklesia-2"],
    ] as const) {
      const next = await takenOver(share, code);
      const recovery = await next.lines("etc/backup/recovery");
      expect(recovery).toContain(`kit=${number}`);
      expect(recovery).toContain(`keys-place=${place}`);
      const result = await next.run(NEW_KIT, enrolled(THIRD));
      expect(result.code, result.output).toBe(0);
      expect(result.output).toContain("Recovery kit 3 opens every backup.");
      const keys = path.join(next.work, SHARE_DIRECTORY, "church-server-keys");
      expect((await readdir(keys)).sort()).toEqual(["ekklesia-3", "kits"]);
      expect(await readdir(path.join(keys, "kits"))).toEqual(["kit-3"]);
      const left = path.join(next.work, SHARE_DIRECTORY);
      const works = await Promise.all(
        [FIRST, SECOND, THIRD].map(async (each) => restored(left, kit(each), "takeover")),
      );
      expect(works.map((each) => each.works)).toEqual([false, false, true]);
    }
  });
});
