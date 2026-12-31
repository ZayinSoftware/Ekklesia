import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Installation, removeScratch } from "./backup-test-support.js";
import { kitCode, kitGrouped, kitKeys } from "./recovery-kit-support.js";

/**
 * Removing the keys the recovery record does not name, `maintenance keys` (ADR 0102 §15 "The backup
 * service": the old host's keys are removed in maintenance; slice S12-3b), with restic stubbed at
 * Compose. The operator types R and then R′, each of which must open its repository directly on the
 * share and be the key this installation recorded; this host's own unattended keys, read first through
 * the backup service, are never removed, nor is the recovery key; nothing is removed until the
 * operator types the instance's name; R and R′ reach restic's standard input alone, never an argument
 * or the output. The real restic removes an old host's real keys in scripts/test-backup-share-host.sh.
 */

afterAll(removeScratch);

const HEX = (character: string) => character.repeat(64);
const R = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGH";
const R_GROUPED = "abcde-fghij-klmno-pqrst-uvwxy-z2345-67abc-defgh";
const R_PRIME = "QRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVWX";
const OTHER = "MNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRST";
const KIT = kitCode("ABCDEFGHJKLMNPQRSTUVWXYZ");

/** Each repository's keys: R or R′ (recorded), this host's own, and an old host's. */
const KEYS = {
  data: { recovery: HEX("d"), own: HEX("c"), old: HEX("1") },
  anchors: { recovery: HEX("e"), own: HEX("b"), old: HEX("2") },
};

const SHARE = "$WORK/state-root/.backup/main/ekklesia-backups";
const WORK_DIRECTORY = "$WORK/state/backup-keys/work";

/**
 * restic, stubbed at Compose: given one repository on the share and the work directory alone, with
 * the password on standard input. `$WORK/keys-<repository>` holds its keys as `<id> <password>`
 * lines (`-` for a key no one types); the line whose password was given is the current key, and each
 * was added on the day its first hex digit names (plus one). `$WORK/listing-<repository>` and
 * `$WORK/listing-after-<repository>`, when there, are what `key list --json` prints in its place,
 * before a key is removed and after; `$WORK/locks-<repository>` is what `list locks` prints. Each call
 * also records whether the anchors' lock was free. backup-runs.mjs runs as itself, without a container.
 */
const STUBS = [
  "backups_set_up() { :; }; check_backup_transport() { printf encrypted; }",
  'backup_runs() { node "$checkout/deploy/scripts/backup-runs.mjs" "$@" 2>/dev/null; }',
  `repository_unattended_key() { case "$1" in data) printf ${KEYS.data.own} ;; anchors) printf ${KEYS.anchors.own} ;; esac; }`,
  "backup_compose() {",
  "  local password args command repository keys id line current",
  '  password="$(cat)"',
  '  args="$*"',
  '  command="${args#*--password-file /dev/stdin }"',
  '  case "$args" in',
  `  "--profile prune run --rm --no-deps -T --volume ${SHARE}/church-server/ekklesia:/repository --volume ${WORK_DIRECTORY}:/work prune --password-file /dev/stdin "*) repository=data ;;`,
  `  "--profile prune run --rm --no-deps -T --volume ${SHARE}/church-server-anchors/ekklesia:/repository --volume ${WORK_DIRECTORY}:/work prune --password-file /dev/stdin "*) repository=anchors ;;`,
  '  *) echo "UNEXPECTED $args" >>"$WORK/restic"; return 9 ;;',
  "  esac",
  `  [[ -d "${WORK_DIRECTORY}/cache" && -d "${WORK_DIRECTORY}/tmp" ]] || return 9`,
  '  echo "$repository $command" >>"$WORK/restic"',
  '  echo "$password" >>"$WORK/passwords"',
  '  flock -n "$WORK/state/anchors.lock" true && echo "anchors lock free" >>"$WORK/restic"',
  '  keys="$WORK/keys-$repository"',
  '  current="$(awk -v p="$password" \'$2 == p { print $1 }\' "$keys")"',
  '  [[ -n "$current" ]] || return 12',
  '  [[ -z "${FAIL-}" || "$repository $command" != "$FAIL"* ]] || return 1',
  '  case "$command" in',
  '  "key list --json")',
  '    if [[ -e "$WORK/removed" && -e "$WORK/listing-after-$repository" ]]; then cat "$WORK/listing-after-$repository"; return; fi',
  '    if [[ ! -e "$WORK/removed" && -e "$WORK/listing-$repository" ]]; then cat "$WORK/listing-$repository"; return; fi',
  "    printf '['",
  '    line=""',
  "    while read -r id _; do",
  `      line+="$(printf '{"current":%s,"id":"%s","userName":"root","hostName":"4f2a9c1d0e3b","created":"2026-12-%s 10:00:00"}' "$([[ "$id" == "$current" ]] && echo true || echo false)" "$id" "$(printf %02d $((16#\${id:0:1} + 1)))" | tr -d '\\n'),"`,
  '    done <"$keys"',
  "    printf '%s]' \"${line%,}\"",
  "    ;;",
  "  unlock) ;;",
  '  "list locks") cat "$WORK/locks-$repository" 2>/dev/null || true ;;',
  '  "key remove "*)',
  '    id="${command#key remove }"',
  '    : >"$WORK/removed"',
  '    [[ "$id" != "$current" ]] || { echo "refusing to remove key currently used" >&2; return 1; }',
  '    [[ "${KEEP-}" == "$id" ]] || sed -i "/^$id /d" "$keys"',
  "    ;;",
  '  *) echo "fake restic: not faked: $command" >&2; return 1 ;;',
  "  esac",
  "}",
].join("\n");

async function configured(
  keys: { data: string[]; anchors: string[] } = {
    data: [
      `${KEYS.data.recovery} ${R}`,
      `${KEYS.data.own} -`,
      `${KEYS.data.old} -`,
      `${HEX("a")} ${OTHER}`,
    ],
    anchors: [
      `${KEYS.anchors.old} -`,
      `${KEYS.anchors.recovery} ${R_PRIME}`,
      `${KEYS.anchors.own} -`,
    ],
  },
): Promise<Installation> {
  const installation = await Installation.create();
  await installation.recordDestination();
  const etc = path.join(installation.work, "etc", "backup");
  await writeFile(
    path.join(etc, "repositories"),
    `computer=church-server\ndata=${HEX("7")}\nanchors=${HEX("8")}\n`,
  );
  await writeFile(
    path.join(etc, "recovery"),
    `made=2026-12-01T10:00:00Z\ndata-key=${KEYS.data.recovery}\nanchors-key=${KEYS.anchors.recovery}\n`,
  );
  for (const repository of ["church-server", "church-server-anchors"]) {
    const directory = path.join(
      installation.work,
      "state-root/.backup/main/ekklesia-backups",
      repository,
      "ekklesia",
    );
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "config"), "encrypted\n");
  }
  await writeFile(
    path.join(installation.work, "keys-data"),
    keys.data.map((line) => `${line}\n`).join(""),
  );
  await writeFile(
    path.join(installation.work, "keys-anchors"),
    keys.anchors.map((line) => `${line}\n`).join(""),
  );
  return installation;
}

/** The installation's recovery kit in place of its records: the kit's keys in each repository. */
async function withKit(installation: Installation): Promise<void> {
  const keys = kitKeys(KIT);
  for (const [repository, record, kit] of [
    ["data", R, keys.data],
    ["anchors", R_PRIME, keys.anchors],
  ] as const) {
    const file = path.join(installation.work, `keys-${repository}`);
    await writeFile(
      file,
      ((await installation.read(`keys-${repository}`)) ?? "").replace(record, kit),
    );
  }
  const recovery = path.join(installation.work, "etc", "backup", "recovery");
  await writeFile(recovery, `${await installation.read("etc/backup/recovery")}kit=1\n`);
}

async function removeKeys(
  installation: Installation,
  typed: string[] | undefined,
  settings = "",
): Promise<{ code: number | null; output: string }> {
  return installation.run(`${STUBS}\n${settings}\ncommand_maintenance_keys`, {
    ...(typed === undefined ? {} : { typed }),
  });
}

/** The ids each repository still has. */
async function left(installation: Installation, repository: "data" | "anchors"): Promise<string[]> {
  return (await installation.lines(`keys-${repository}`)).map((line) => line.split(" ")[0] ?? "");
}

describe("maintenance keys", () => {
  it("asks for the recovery kit's code once, where the installation has one, and never for R or R′", async () => {
    const installation = await configured();
    await withKit(installation);
    const result = await removeKeys(installation, [kitGrouped(KIT), "main"]);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("Kept: the recovery kit's keys and this host's own keys.");
    expect(await left(installation, "data")).toEqual([KEYS.data.recovery, KEYS.data.own]);
    expect(await left(installation, "anchors")).toEqual([KEYS.anchors.recovery, KEYS.anchors.own]);
    const terminal = (await installation.read("terminal")) ?? "";
    expect(terminal.split("Type the code from the recovery kit")).toHaveLength(2);
    expect(terminal).not.toContain("record 1");
    expect(result.output).not.toContain(kitGrouped(KIT));

    const other = await configured();
    await withKit(other);
    const refused = await removeKeys(other, [kitCode("ZYXWVUTSRQPNMLKJHGFEDCBA"), "main"]);
    expect(refused.code).toBe(1);
    expect(refused.output).toContain(
      "this recovery kit does not open the data repository on the share: it is another installation's, or an older one; nothing was removed.",
    );
    const unattended = await removeKeys(other, undefined);
    expect(unattended.output).toContain(
      "removing keys is attended: it asks for the recovery kit's code, never kept on this host.",
    );
  });

  it("with R, R′ and the instance's name, removes every key the record does not name but this host's own, and reads both repositories back", async () => {
    const installation = await configured();
    const result = await removeKeys(installation, [R_GROUPED, R_PRIME.toLowerCase(), "main"]);
    expect(result.code, result.output).toBe(0);
    expect(await installation.lines("restic")).toEqual([
      "data key list --json",
      "anchors key list --json",
      // Stale locks only, in both repositories, before a key is removed from either.
      "data unlock",
      "data list locks",
      "anchors unlock",
      "anchors list locks",
      `data key remove ${KEYS.data.old}`,
      `data key remove ${HEX("a")}`,
      `anchors key remove ${KEYS.anchors.old}`,
      "data key list --json",
      "anchors key list --json",
    ]);
    expect(await left(installation, "data")).toEqual([KEYS.data.recovery, KEYS.data.own]);
    expect(await left(installation, "anchors")).toEqual([KEYS.anchors.recovery, KEYS.anchors.own]);
    // Each shown, by its short identifier and when it was added, before the name is asked.
    expect(result.output).toContain("  data    2 key(s)");
    expect(result.output).toContain(
      `            ${KEYS.data.old.slice(0, 8)}, added 2026-12-02 10:00:00`,
    );
    expect(result.output).toContain(
      `            ${HEX("a").slice(0, 8)}, added 2026-12-11 10:00:00`,
    );
    expect(result.output).toContain("  anchors 1 key(s)");
    expect(result.output).toContain(
      "Kept: R, R′ and this host's own keys. Remove the others only once the host that holds them is fenced or gone",
    );
    expect(result.output).toContain(
      "Removed 3 key(s) the record did not name: 2 from the data repository and 1 from the anchors repository.",
    );
    expect(result.output).not.toContain(KEYS.data.own.slice(0, 8));
    // R and R′ went to restic's standard input alone, R only to the data repository, R′ only to the
    // anchors repository; neither is in the output or any argument.
    expect(await installation.lines("passwords")).toEqual([
      R,
      R_PRIME,
      R,
      R,
      R_PRIME,
      R_PRIME,
      R,
      R,
      R_PRIME,
      R,
      R_PRIME,
    ]);
    for (const value of [R, R_PRIME]) {
      expect(result.output).not.toContain(value);
      expect((await installation.read("restic")) ?? "").not.toContain(value);
    }
    // The anchors' lock is held throughout, and the screen cleared after each key is typed.
    expect(await installation.read("restic")).not.toContain("anchors lock free");
    expect(((await installation.read("terminal")) ?? "").split("\u001b[3J")).toHaveLength(3);
    const status = await installation.lines("state/backup-keys-status");
    expect(status[0]).toMatch(/^removed=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u);
    expect(status.slice(1)).toEqual(["data=2", "anchors=1"]);
    expect(await installation.mode("state/backup-keys-status")).toBe("600");
    expect(await installation.exists("state/backup-keys/work")).toBe(false);
  });

  it("removes nothing unless the instance's name is typed", async () => {
    const installation = await configured();
    const result = await removeKeys(installation, [R, R_PRIME, "yes"]);
    expect(result.code).toBe(1);
    expect(result.output).toContain("not confirmed; nothing was removed.");
    expect(await installation.lines("restic")).toEqual([
      "data key list --json",
      "anchors key list --json",
    ]);
    expect(await left(installation, "data")).toHaveLength(4);
    expect(await installation.exists("state/backup-keys-status")).toBe(false);
    expect(await installation.exists("state/backup-keys/work")).toBe(false);
  });

  it("refuses a key that opens nothing, and one that opens its repository but is not the one recorded", async () => {
    const cases: [string[], string, string[]][] = [
      [
        ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"],
        "R does not open the data repository on the share. Check it against record 1; nothing was removed.",
        ["data key list --json"],
      ],
      [
        [OTHER],
        "the key typed opens the data repository, but it is not R as this installation recorded it; nothing was removed.",
        ["data key list --json"],
      ],
      [
        [R, R],
        "R′ does not open the anchors repository on the share",
        ["data key list --json", "anchors key list --json"],
      ],
    ];
    for (const [typed, message, calls] of cases) {
      const installation = await configured();
      const result = await removeKeys(installation, [...typed, "main"]);
      expect(result.code).toBe(1);
      expect(result.output).toContain(message);
      expect(await installation.lines("restic")).toEqual(calls);
      for (const value of typed) expect(result.output).not.toContain(value);
      expect(await left(installation, "data")).toHaveLength(4);
      expect(await installation.exists("state/backup-keys/work")).toBe(false);
    }
  });

  it("never removes this host's own key: it reads it first, and refuses a share where it is missing", async () => {
    // Unreadable through the backup service: nothing is asked.
    let installation = await configured();
    let result = await removeKeys(
      installation,
      [R, R_PRIME, "main"],
      "repository_unattended_key() { :; }",
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "this host's own key in the data repository could not be read through the backup service (is it running?); nothing was removed.",
    );
    expect(await installation.exists("restic")).toBe(false);
    expect(await installation.exists("terminal")).toBe(false);

    // Not among the repository's keys on the share: not where this host backs up.
    installation = await configured({
      data: [`${KEYS.data.recovery} ${R}`, `${KEYS.data.old} -`],
      anchors: [`${KEYS.anchors.recovery} ${R_PRIME}`, `${KEYS.anchors.own} -`],
    });
    result = await removeKeys(installation, [R, R_PRIME, "main"]);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "this host's own key is not among the data repository's keys on the share, so the share is not where this host backs up; nothing was removed.",
    );
    expect(await installation.lines("restic")).toEqual(["data key list --json"]);
  });

  it("says so, and asks no name, when there is nothing to remove", async () => {
    const installation = await configured({
      data: [`${KEYS.data.own} -`, `${KEYS.data.recovery} ${R}`],
      anchors: [`${KEYS.anchors.recovery} ${R_PRIME}`, `${KEYS.anchors.own} -`],
    });
    const result = await removeKeys(installation, [R, R_PRIME]);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "Neither repository has a key the record does not name: each holds its recovery key and this host's own. Nothing was removed.",
    );
    expect(result.output).not.toContain("type the instance's name");
    expect(await installation.lines("restic")).toEqual([
      "data key list --json",
      "anchors key list --json",
    ]);
    const status = await installation.lines("state/backup-keys-status");
    expect(status.slice(1)).toEqual(["data=0", "anchors=0"]);
    expect(status[0]).toMatch(/^checked=/u);
  });

  it("records nothing as removed when a removal fails or a removed key is still listed", async () => {
    for (const [settings, message] of [
      [
        "FAIL='anchors key remove'",
        `restic could not remove key ${KEYS.anchors.old.slice(0, 8)} from the anchors repository; run maintenance keys again.`,
      ],
      [
        `KEEP=${KEYS.data.old}`,
        `key ${KEYS.data.old.slice(0, 8)} is still in the data repository after its removal; run maintenance keys again.`,
      ],
    ] as const) {
      const installation = await configured();
      const result = await removeKeys(installation, [R, R_PRIME, "main"], settings);
      expect(result.code).toBe(1);
      expect(result.output).toContain(message);
      expect(await installation.exists("state/backup-keys-status")).toBe(false);
      expect(await installation.exists("state/backup-keys/work")).toBe(false);
      expect(await left(installation, "data")).toContain(KEYS.data.own);
    }
  });

  it("removes only stale locks, and a live lock in either repository removes no key from either (review of #173)", async () => {
    const listed = ["data key list --json", "anchors key list --json"];
    const data = ["data unlock", "data list locks"];
    const anchors = ["anchors unlock", "anchors list locks"];
    const cases: [string, string, string, string[]][] = [
      [
        "locks-data",
        "",
        "the data repository is locked by another restic (a restore or a check, perhaps from another computer), or by one stopped less than 30 minutes ago; nothing was removed.",
        [...listed, ...data],
      ],
      [
        "locks-anchors",
        "",
        "the anchors repository is locked by another restic (a restore or a check, perhaps from another computer), or by one stopped less than 30 minutes ago; nothing was removed.",
        [...listed, ...data, ...anchors],
      ],
      [
        "",
        "FAIL='data unlock'",
        "restic could not clear the data repository's stale locks; nothing was removed.",
        [...listed, "data unlock"],
      ],
      [
        "",
        "FAIL='anchors list locks'",
        "the anchors repository's locks could not be listed; nothing was removed.",
        [...listed, ...data, ...anchors],
      ],
    ];
    for (const [locked, settings, message, calls] of cases) {
      const installation = await configured();
      if (locked !== "") await writeFile(path.join(installation.work, locked), `${HEX("4")}\n`);
      const result = await removeKeys(installation, [R, R_PRIME, "main"], settings);
      expect(result.code, message).toBe(1);
      expect(result.output, message).toContain(message);
      // `unlock` without --remove-all, which would take a live lock too, and no key removed.
      expect(await installation.lines("restic"), message).toEqual(calls);
      expect(await left(installation, "data"), message).toHaveLength(4);
      expect(await left(installation, "anchors"), message).toHaveLength(3);
      expect(await installation.exists("state/backup-keys-status"), message).toBe(false);
      expect(await installation.exists("state/backup-keys/work"), message).toBe(false);
    }
  });

  it("reads each list of keys whole, before it removes any and when it reads them back (review of #173)", async () => {
    const key = (id: string, current = false, extra: Record<string, unknown> = {}) => ({
      current,
      id,
      userName: "root",
      hostName: "4f2a9c1d0e3b",
      created: "2026-12-02 10:00:00",
      ...extra,
    });
    // Each still holds R's key (current) and this host's own, so only reading it whole tells.
    const kept = [key(KEYS.data.recovery, true), key(KEYS.data.own)];
    const whole = JSON.stringify([...kept, key(KEYS.data.old)]);
    const torn: [string, string][] = [
      ["cut short", whole.slice(0, -40)],
      ["an entry restic would not list", JSON.stringify([...kept, { current: false, id: "abc" }])],
      [
        "a field restic does not write",
        JSON.stringify([...kept, key(KEYS.data.old, false, { note: "x" })]),
      ],
      ["two current keys", JSON.stringify([...kept, key(KEYS.data.old, true)])],
      ["a key twice", JSON.stringify([...kept, key(KEYS.data.own)])],
      ["no time", JSON.stringify([...kept, key(KEYS.data.old, false, { created: "soon" })])],
      ["not a list", JSON.stringify({ keys: kept })],
    ];
    for (const [what, listing] of torn) {
      const before = await configured();
      await writeFile(path.join(before.work, "listing-data"), listing);
      let result = await removeKeys(before, [R, R_PRIME, "main"]);
      expect(result.code, what).toBe(1);
      expect(result.output, what).toContain(
        "the data repository's keys, as restic listed them, could not be read whole; nothing was removed.",
      );
      expect(await before.lines("restic"), what).toEqual(["data key list --json"]);
      expect(await left(before, "data"), what).toHaveLength(4);
      expect(await before.exists("state/backup-keys-status"), what).toBe(false);

      // Read back after the removal: the old keys are gone from the repository, but a list that is not
      // whole never shows it, and nothing is recorded as removed.
      const after = await configured();
      await writeFile(path.join(after.work, "listing-after-data"), listing);
      result = await removeKeys(after, [R, R_PRIME, "main"]);
      expect(result.code, what).toBe(1);
      expect(result.output, what).toContain(
        "the data repository's keys, as restic listed them after the removal, could not be read whole; run maintenance keys again.",
      );
      expect(await after.lines("restic"), what).toContain(`data key remove ${KEYS.data.old}`);
      expect(await after.exists("state/backup-keys-status"), what).toBe(false);
      expect(result.output, what).not.toContain("Removed ");
    }
  });

  it("is attended: it never asks for R without an operator at a terminal, or with shell tracing on", async () => {
    let installation = await configured();
    let result = await removeKeys(installation, undefined);
    expect(result.code).toBe(1);
    expect(result.output).toContain("removing keys is attended");
    expect(await installation.exists("restic")).toBe(false);

    installation = await configured();
    result = await removeKeys(installation, [R, R_PRIME, "main"], "set -x");
    expect(result.code).toBe(1);
    expect(result.output).toContain("removing keys never runs with shell tracing on");
    expect(await installation.exists("restic")).toBe(false);
  });

  it("refuses before asking when the share is not encrypted, a repository is missing, or the record names no anchors key", async () => {
    const cases: [string, string, string][] = [
      [
        "",
        "check_backup_transport() { printf plain; }",
        "the backup share is not mounted with encryption required; nothing was removed.",
      ],
      [
        "anchors-directory",
        "",
        "the anchors repository is not on the share where it was made (ekklesia-backups/church-server-anchors/ekklesia); nothing was removed.",
      ],
      ["anchors-key", "", "names no anchors key; nothing was removed."],
    ];
    for (const [change, settings, message] of cases) {
      const installation = await configured();
      if (change === "anchors-directory") {
        await rm(
          path.join(
            installation.work,
            "state-root/.backup/main/ekklesia-backups/church-server-anchors/ekklesia/config",
          ),
        );
      }
      if (change === "anchors-key") {
        await writeFile(
          path.join(installation.work, "etc/backup/recovery"),
          `made=2026-12-01T10:00:00Z\ndata-key=${KEYS.data.recovery}\n`,
        );
      }
      const result = await removeKeys(installation, [R, R_PRIME, "main"], settings);
      expect(result.code).toBe(1);
      expect(result.output).toContain(message);
      expect(await installation.exists("terminal")).toBe(false);
      expect(await installation.exists("restic")).toBe(false);
    }
  });

  it("refuses a fenced instance", async () => {
    const installation = await configured();
    await writeFile(
      path.join(installation.work, "state", "fenced"),
      "state=fenced\nat=2026-12-08T05:00:00Z\n",
    );
    const result = await removeKeys(installation, [R, R_PRIME, "main"]);
    expect(result.code).toBe(1);
    expect(result.output).toContain("instance main is fenced (since 2026-12-08T05:00:00Z)");
    expect(await installation.exists("restic")).toBe(false);
  });

  it("shows the last removal in status, and points at it for each key the record does not name", async () => {
    const installation = await configured();
    await writeFile(
      path.join(installation.work, "state", "backup-keys-status"),
      "removed=2026-12-08T06:00:00Z\ndata=1\nanchors=1\n",
    );
    const result = await installation.run(
      `${STUBS}\nrepository_keys() { case "$1" in data) printf '%s\\n' ${KEYS.data.recovery} ${KEYS.data.own} ${KEYS.data.old} ;; anchors) printf '%s\\n' ${KEYS.anchors.recovery} ${KEYS.anchors.own} ;; esac; }\nbackup_recovery_status`,
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      `  data                a key the record does not name: ${KEYS.data.old.slice(0, 8)}. Remove it at a terminal: ekklesia-install maintenance keys.`,
    );
    expect(result.output).toContain(
      "  old keys removed    2026-12-08T06:00:00Z: 1 from data, 1 from anchors, at a terminal",
    );
  });
});

describe("key_list_lines", () => {
  it("reads restic's key list whole: the current key first, then the others with when each was added", async () => {
    const installation = await Installation.create();
    const key = (id: string, current: boolean, hostName: string, created: string) => ({
      current,
      id,
      userName: "root",
      hostName,
      created,
    });
    const keys = [
      key(HEX("1"), false, 'odd"{host', "2026-12-06 00:00:00"),
      key(HEX("2"), true, "x", "2026-12-05 00:00:00"),
      key(HEX("3"), false, "x", "2026-12-07 00:00:00"),
    ];
    await writeFile(path.join(installation.work, "listing"), `${JSON.stringify(keys)}\n`);
    const stub =
      'backup_runs() { node "$checkout/deploy/scripts/backup-runs.mjs" "$@" 2>/dev/null; }';
    const result = await installation.run(`${stub}\nkey_list_lines <"$WORK/listing"`);
    expect(result.code, result.output).toBe(0);
    expect(result.output.split("\n")).toEqual([
      `${HEX("2")}\tcurrent`,
      `${HEX("1")}\t2026-12-06 00:00:00`,
      `${HEX("3")}\t2026-12-07 00:00:00`,
      "",
    ]);
    // An entry it can't read fails the whole list, with nothing on the output.
    await writeFile(
      path.join(installation.work, "listing"),
      JSON.stringify([...keys, { current: false, id: "abc", userName: "root" }]),
    );
    const torn = await installation.run(`${stub}\nkey_list_lines <"$WORK/listing"`);
    expect(torn.code).not.toBe(0);
    expect(torn.output).toBe("");
  });
});
