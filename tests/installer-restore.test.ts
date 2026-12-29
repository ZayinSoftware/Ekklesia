import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { INSTALLATION, Installation, removeScratch, SHARE } from "./backup-test-support.js";
import { kitCode, kitGrouped, kitGroups, kitKeys, kitRecord } from "./recovery-kit-support.js";

/**
 * A restore's plan, `restore --mode proof|takeover|in-place --plan` (ADR 0102 §15; slice S8-1), with
 * the kernel's mounts, Docker and restic faked: the share is mounted read-only with SMB 3 encryption
 * required, by the restore itself, and unmounted whatever happens; R and R′, typed from record 1, reach
 * restic's standard input alone, never an argument or the output; restic reads each repository
 * directly on the share, read-only, with no network, lock or cache; step 0 takes the newest complete
 * run, passing over a newer one whose manifest is missing, names a missing snapshot, or counts
 * otherwise than its parts hold, or the run --run names, which must be complete; and the mode decides
 * where it may restore. The real share and restic are in scripts/test-backup-share-host.sh.
 */

afterAll(removeScratch);

const R = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGH";
const R_TYPED = "abcde-fghij-klmno-pqrst-uvwxy-z2345-67abc-defgh";
const R_PRIME = "QRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVWX";
// What a restore past its plan also asks (S8-4a): K, from record 2, and the audit signing key's line.
const RESTORING = [R_TYPED, R_PRIME, "MNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRST", "ab".repeat(32)];
const OTHER_INSTALLATION = "9e8d7c6b-5a49-4382-a716-0f1e2d3c4b5a";
const REVISION = "0123456789abcdef0123456789abcdef01234567";
const COMPUTER = "church-server";
// A recovery kit, whose keys open the same repositories (ADR 0135 §7).
const KIT = kitCode("ABCDEFGHJKLMNPQRSTUVWXYZ");
const KIT_KEYS = kitKeys(KIT);

type Part = "database" | "files" | "manifest";

interface RunFixture {
  run: string;
  kind?: "online" | "quiesced" | "upgrade";
  installation?: string;
  /** The parts there are snapshots of; all three by default. */
  parts?: Part[];
  /** What the manifest counts, and what the parts hold, when they differ. */
  entries?: number;
  files?: number;
  holdsEntries?: number;
  holdsFiles?: number;
  brokenDump?: boolean;
  /** A quiesced run's anchors copy. */
  anchors?: { through: string; snapshot: string };
  /** A quiesced run's manifest as #143 wrote one, before S7: no anchors field. */
  beforeAnchors?: boolean;
  /** The manifest's bytes, in place of the run's own; or none restic can read. */
  manifestBytes?: string;
  unreadableManifest?: boolean;
  /** Tagged as a backup before #143 tagged its parts: run and part alone, no kind. */
  untagged?: boolean;
  /** The files snapshot's listing is another snapshot's. */
  foreignListing?: boolean;
}

function runId(at: string, suffix: string): string {
  return `${at.replace(/[-:]/gu, "")}Z-${suffix}`;
}

function snapshotId(run: string, part: Part): string {
  return `${run.slice(-8)}${String(["database", "files", "manifest"].indexOf(part) + 1).repeat(56)}`;
}

function manifest(fixture: RunFixture): string {
  const entries = fixture.entries ?? 12;
  const files = fixture.files ?? 3;
  const kind = fixture.kind ?? "online";
  const anchors =
    kind === "quiesced"
      ? `"auditCheckpoints":"sha256:${"c".repeat(64)}",${
          fixture.beforeAnchors === true
            ? ""
            : fixture.anchors === undefined
              ? '"anchors":null,'
              : `"anchors":{"through":"${fixture.anchors.through}","snapshot":"${fixture.anchors.snapshot}"},`
        }`
      : "";
  return (
    `{"format":1,"run":"${fixture.run}","kind":"${kind}","installation":"${fixture.installation ?? INSTALLATION}","instance":"main",` +
    anchors +
    `"composition":{"kind":"release","version":"0.2.11","revision":"${REVISION}"},` +
    `"startedAt":"2026-12-07T02:30:05Z","completedAt":"2026-12-07T02:31:40Z","parts":[` +
    `{"part":"database","snapshot":"${snapshotId(fixture.run, "database")}","holds":["database.dump"],` +
    `"checks":[{"check":"pg_restore --list","entries":${entries}}]},` +
    `{"part":"files","snapshot":"${snapshotId(fixture.run, "files")}","holds":["objects","configuration","modules"],` +
    `"checks":[{"check":"files staged and backed up","files":${files}}],"mail":"included"}]}\n`
  );
}

/** restic's `snapshots --json`, as 0.20 writes it: each object starts with its time. */
function snapshotsJson(snapshots: { id: string; time?: string; tags: string[] }[]): string {
  return JSON.stringify(
    snapshots.map((snapshot) => ({
      time: snapshot.time ?? "2026-12-07T02:30:05.123456789-06:00",
      tree: "8".repeat(64),
      paths: ["/staging"],
      hostname: COMPUTER,
      username: "root",
      tags: snapshot.tags,
      program_version: "restic 0.20.0",
      id: snapshot.id,
      short_id: snapshot.id.slice(0, 8),
    })),
  );
}

/** The fake restic and Docker, the kernel's mounts as a file, and mount and umount over it. */
const STUBS = [
  'unexpected() { echo "UNEXPECTED $*" >>"$WORK/unexpected"; return 9; }',
  "docker() {",
  '  local args="$*" repository command key dump',
  // Docker answers: the run asks which images it is without.
  '  [[ "$1" != version ]] || return 0',
  // Which Docker it is stays unknown here, so nothing is said of its work.
  '  [[ "$1" != info ]] || return 1',
  '  case "$1" in ps | volume | network | image) [[ -z "${DOCKER_LISTING_FAILS-}" ]] || return 1; cat "$WORK/resources" 2>/dev/null; return 0 ;; esac',
  '  [[ "$1" == run ]] || { unexpected "$args"; return 9; }',
  '  echo "$args" >>"$WORK/docker-calls"',
  '  if [[ "$args" == *" restic/restic:"* ]]; then',
  '    local pattern="--volume ([^ ]+)/ekklesia-backups/([a-z0-9-]+)/ekklesia:/repository:ro restic/restic:[^ ]+@sha256:[0-9a-f]{64} --no-lock --no-cache --password-file /dev/stdin --repo /repository (.*)$"',
  '    [[ "$args" == "run --rm -i --pull missing --network none --read-only --cap-drop ALL --security-opt no-new-privileges --init "* && "$args" =~ $pattern ]] ||',
  '      { unexpected "$args"; return 9; }',
  '    [[ "${BASH_REMATCH[1]}" == "$WORK/state-root/.restore/"* ]] || { unexpected "$args"; return 9; }',
  '    repository="${BASH_REMATCH[2]}"; command="${BASH_REMATCH[3]}"',
  '    key="$(cat)"; echo "$key" >>"$WORK/keys"',
  `    case "\${repository}:\${key}" in "${COMPUTER}:${R}" | "${COMPUTER}-anchors:${R_PRIME}" | "${COMPUTER}:${KIT_KEYS.data}" | "${COMPUTER}-anchors:${KIT_KEYS.anchors}") ;; *) return 12 ;; esac`,
  '    case "$command" in',
  // Each repository's config: its identifier, the digest of its name unless the fixture names another.
  `    "cat config") printf '{\\n  "version": 2,\\n  "id": "%s",\\n  "chunker_polynomial": "3c657535c4d6f5"\\n}\\n' "$(cat "$WORK/fixture/$repository.id" 2>/dev/null || printf %s "$repository" | sha256sum | cut -c 1-64)" ;;`,
  `    "snapshots --json --host ${COMPUTER}") cat "$WORK/fixture/data-snapshots.json" ;;`,
  `    "snapshots --json --host ${COMPUTER} --tag ekklesia-anchor") cat "$WORK/fixture/anchors-snapshots.json" ;;`,
  '    "ls --json "*) cat "$WORK/fixture/${command#ls --json }/ls" ;;',
  '    "dump "*) set -- $command; cat "$WORK/fixture/$2$3" ;;',
  '    *) unexpected "$command"; return 9 ;;',
  "    esac",
  // backup-runs.mjs, in the Node image deploy/Dockerfile pins: no network, read-only, unprivileged,
  // the script alone mounted; the script itself runs here.
  '  elif [[ "$args" == *" --entrypoint node node:"* ]]; then',
  '    local pattern="^run --rm -i --pull missing --network none --read-only --cap-drop ALL --security-opt no-new-privileges --init --user 65534:65534 --memory 512m --label [^ ]+=[a-z]+ --volume ([^ ]+)/backup-runs[.]mjs:/check/backup-runs[.]mjs:ro --entrypoint node (node:[^ ]+@sha256:[0-9a-f]{64}) /check/backup-runs[.]mjs (snapshots|describe|anchors|files) [^ ]+$"',
  '    [[ "$args" =~ $pattern && "${BASH_REMATCH[1]}" == "$scripts_directory" && "${BASH_REMATCH[2]}" == "$(pinned_node_image)" ]] ||',
  '      { unexpected "$args"; return 9; }',
  '    [[ "${BACKUP_RUNS_DOWN-}" != "${BASH_REMATCH[3]}" ]] || return 125',
  '    node "$checkout/deploy/scripts/backup-runs.mjs" "${@: -2}"',
  '  elif [[ "$args" == *" postgres:"* ]]; then',
  '    [[ "$args" == "run --rm -i --pull missing --network none --read-only --cap-drop ALL --security-opt no-new-privileges --init "*" --entrypoint sh postgres:"*" -c pg_restore --list && cat >/dev/null" ]] ||',
  '      { unexpected "$args"; return 9; }',
  '    dump="$(cat)"',
  '    [[ "$dump" != *BROKEN* ]] || return 1',
  "    printf '%s\\n' \"$dump\"",
  "  else",
  '    unexpected "$args"; return 9',
  "  fi",
  "}",
].join("\n");

const MOUNT = `#!/usr/bin/env bash
echo "$*" >>"$WORK/mount-calls"
[[ -z "\${MOUNT_FAIL-}" ]] || exit 32
point="\${*: -1}"; share="\${*: -2:1}"
cp -a "$WORK/share/." "$point/"
printf '300 25 0:70 / %s %s - cifs %s %s\\n' "$point" "\${MOUNT_OPTIONS:-ro,nosuid,nodev,noexec,relatime}" "$share" \\
  "\${MOUNT_SUPER:-ro,vers=3.1.1,cache=strict,username=backup,uid=0,noforceuid,gid=0,noforcegid,seal,soft}" >>"$WORK/mountinfo"
`;

const UMOUNT = `#!/usr/bin/env bash
echo "$*" >>"$WORK/umount-calls"
[[ -z "\${UMOUNT_FAIL-}" ]] || exit 32
point="\${*: -1}"
awk -v point="$point" '$5 != point' "$WORK/mountinfo" >"$WORK/mountinfo.next"
mv "$WORK/mountinfo.next" "$WORK/mountinfo"
find "$point" -mindepth 1 -delete
`;

interface Prepared {
  installation: Installation;
  credentials: string;
}

/**
 * A host with a backup share that holds these runs of church-server, and the anchors repository's
 * copies. `proof` (the default) is a host without the instance, `restored`; `in-place` is the
 * installation itself, `main`, with its backups set up.
 */
async function prepared(
  runs: RunFixture[],
  options: { anchors?: { id: string; time: string; through: string }[] | null } = {},
): Promise<Prepared> {
  const installation = await Installation.create();
  const work = installation.work;
  const fixture = path.join(work, "fixture");
  await mkdir(fixture, { recursive: true });
  const snapshots: { id: string; tags: string[] }[] = [
    // A snapshot of the computer that belongs to no run, as section 5 of the host test leaves one.
    { id: "f".repeat(64), tags: [] },
  ];
  for (const run of runs) {
    for (const part of run.parts ?? ["database", "files", "manifest"]) {
      const id = snapshotId(run.run, part);
      snapshots.push({
        id,
        tags:
          run.untagged === true
            ? [`ekklesia-run=${run.run}`, `ekklesia-part=${part}`]
            : [
                `ekklesia-run=${run.run}`,
                `ekklesia-kind=${run.kind ?? "online"}`,
                `ekklesia-part=${part}`,
              ],
      });
      await mkdir(path.join(fixture, id), { recursive: true });
      if (part === "manifest") {
        if (run.unreadableManifest !== true) {
          await writeFile(
            path.join(fixture, id, "manifest.json"),
            run.manifestBytes ?? manifest(run),
          );
        }
      } else if (part === "database") {
        const entries = run.holdsEntries ?? run.entries ?? 12;
        const lines = [";", "; Archive created at 2026-12-07 02:30:06 UTC", ";"];
        for (let index = 1; index <= entries; index += 1) {
          lines.push(`${index}; 2615 16385 SCHEMA - schema${index} owner`);
        }
        if (run.brokenDump === true) lines.push("BROKEN");
        await writeFile(path.join(fixture, id, "database.dump"), `${lines.join("\n")}\n`);
      } else {
        const count = run.holdsFiles ?? run.files ?? 3;
        const lines = [
          JSON.stringify({
            time: "2026-12-07T02:30:30Z",
            id: run.foreignListing === true ? "9".repeat(64) : id,
            struct_type: "snapshot",
            message_type: "snapshot",
          }),
          JSON.stringify({ name: "backup", type: "dir", path: "/backup", struct_type: "node" }),
        ];
        for (let index = 1; index <= count; index += 1) {
          lines.push(
            JSON.stringify({
              name: `f${index}`,
              type: "file",
              path: `/backup/objects/f${index}`,
              size: 5,
              struct_type: "node",
              message_type: "node",
            }),
          );
        }
        await writeFile(path.join(fixture, id, "ls"), `${lines.join("\n")}\n`);
      }
    }
  }
  await writeFile(path.join(fixture, "data-snapshots.json"), snapshotsJson(snapshots));
  const share = path.join(work, "share", "ekklesia-backups");
  await mkdir(path.join(share, COMPUTER, "ekklesia"), { recursive: true });
  await writeFile(path.join(share, COMPUTER, "ekklesia", "config"), "encrypted\n");
  const anchors = options.anchors === undefined ? [] : options.anchors;
  if (anchors !== null) {
    await mkdir(path.join(share, `${COMPUTER}-anchors`, "ekklesia"), { recursive: true });
    await writeFile(path.join(share, `${COMPUTER}-anchors`, "ekklesia", "config"), "encrypted\n");
    await writeFile(
      path.join(fixture, "anchors-snapshots.json"),
      snapshotsJson(
        anchors.map((anchor) => ({ id: anchor.id, time: anchor.time, tags: ["ekklesia-anchor"] })),
      ),
    );
    for (const anchor of anchors) {
      await mkdir(path.join(fixture, anchor.id, "audit"), { recursive: true });
      await writeFile(
        path.join(fixture, anchor.id, "audit", "checkpoints.json"),
        `{"checkpoints":[{"at":"2026-12-07T02:00:00.000000Z","keyId":"${"b".repeat(64)}","linkHash":"${"1".repeat(64)}","seq":"${anchor.through}","signature":"x"}],"format":"ekklesia.security-audit.anchors.v1"}\n`,
      );
    }
  }
  await writeFile(path.join(work, "bin", "mount"), MOUNT);
  await writeFile(path.join(work, "bin", "umount"), UMOUNT);
  await chmod(path.join(work, "bin", "mount"), 0o755);
  await chmod(path.join(work, "bin", "umount"), 0o755);
  const credentials = path.join(work, "restore.credentials");
  await writeFile(credentials, "username=reader\npassword=Read-0nly-Passw0rd\n");
  await chmod(credentials, 0o600);
  return { installation, credentials };
}

/** Recovery kit 1's record on the share, naming its repositories as the fake restic does. */
async function kitOnShare(
  installation: Installation,
  named: Partial<Record<"data" | "anchors", string>> = {},
): Promise<void> {
  const id = (name: string) => createHash("sha256").update(name).digest("hex");
  const kits = path.join(
    installation.work,
    "share",
    "ekklesia-backups",
    `${COMPUTER}-keys`,
    "kits",
  );
  await mkdir(kits, { recursive: true });
  await writeFile(
    path.join(kits, "kit-1"),
    kitRecord(KIT, {
      kit: 1,
      made: "2026-12-05",
      installation: INSTALLATION,
      computer: COMPUTER,
      data: id(COMPUTER),
      anchors: id(`${COMPUTER}-anchors`),
      keys: id(`${COMPUTER}-keys`),
      signingKey: "ab".repeat(32),
      ...named,
    }),
  );
}

interface Restore {
  mode?: "proof" | "takeover" | "in-place";
  run?: string;
  typed?: string[] | null;
  answers?: Record<string, string>;
  settings?: string;
}

/** command_restore, in plan mode. `proof` and `takeover` are for instance `restored`, new here. */
async function restore(
  { installation, credentials }: Prepared,
  { mode = "proof", run, typed = [R_TYPED, R_PRIME], answers, settings = "" }: Restore = {},
): Promise<{ code: number | null; output: string }> {
  const target =
    mode === "in-place"
      ? ""
      : [
          'instance=restored; project=ekklesia-restored; etc_directory="$WORK/new/etc/restored"',
          'state_directory="$WORK/new/state/restored"; install_id=""; installation_id() { :; }',
          'lock_file="$WORK/.restored.lock"',
        ].join("\n");
  return installation.run(
    [
      STUBS,
      target,
      `restore_mode=${mode}; restore_run=${run ?? ""}; restore_plan=1`,
      settings,
      "command_restore",
    ].join("\n"),
    {
      answers: answers ?? {
        RESTORE_SHARE: SHARE,
        RESTORE_SHARE_CREDENTIALS: credentials,
        RESTORE_COMPUTER: COMPUTER,
      },
      ...(typed === null ? {} : { typed }),
    },
  );
}

/** Nothing is mounted where the restore mounts, and its mount point is gone. */
async function unmounted(installation: Installation, instance = "restored"): Promise<void> {
  expect(await installation.read("mountinfo")).not.toContain(`/.restore/${instance} `);
  expect(await installation.exists(`state-root/.restore/${instance}`)).toBe(false);
  expect(await installation.exists("state-root/.restore")).toBe(false);
}

const NEWEST = runId("2026-12-08T02:30:05", "4d4d4d4d");
const OLDER = runId("2026-12-07T02:30:05", "3c3c3c3c");
const OLDEST = runId("2026-12-06T02:30:05", "2b2b2b2b");

describe("restore --plan: the share, read-only, without the backup service", () => {
  it("mounts the share read-only with encryption required, plans the newest complete run, and unmounts it", async () => {
    const host = await prepared([{ run: OLDER }, { run: NEWEST, entries: 20, files: 7 }], {
      anchors: [
        { id: "a".repeat(64), time: "2026-12-08T01:00:00.123456789Z", through: "41" },
        { id: "e".repeat(64), time: "2026-12-08T02:35:00.123456789Z", through: "57" },
      ],
    });
    const result = await restore(host);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      `Restore plan, proof mode, for instance restored: computer ${COMPUTER}'s backups on ${SHARE}.`,
    );
    expect(result.output).toContain(
      `  Run          ${NEWEST}, online: started 2026-12-07T02:30:05Z, completed 2026-12-07T02:31:40Z`,
    );
    expect(result.output).toContain(
      `  Made by      installation ${INSTALLATION} (instance main), release 0.2.11 (commit 0123456789ab)`,
    );
    expect(result.output).toContain(
      "  Database     snapshot 4d4d4d4d: its dump read whole, 20 entries, as its manifest counted",
    );
    expect(result.output).toContain(
      "  Files        snapshot 4d4d4d4d: 7 files (objects, configuration and module storage), as its manifest counted; Dashboard mail's settings included",
    );
    expect(result.output).toContain(
      "  Anchors      2 copies, the newest made 2026-12-08T02:35:00Z\n",
    );
    expect(result.output).toContain(
      "A proof restore would rebuild it here as instance restored, isolated",
    );
    expect(result.output).toContain("Nothing was changed: this is a plan.");
    expect(result.output).toContain(`Restore plan: run ${NEWEST}`);
    expect(result.output).not.toContain("Passed over");
    // Mounted read-only, sealed, SMB 3, with the operator's credentials file, where the restore names it.
    const [mount] = await host.installation.lines("mount-calls");
    expect(mount).toBe(
      `-t cifs -o ro,credentials=${host.credentials},vers=3,seal,uid=0,gid=0,forceuid,forcegid,file_mode=0400,dir_mode=0500,nosuid,nodev,noexec -- ${SHARE} ${host.installation.work}/state-root/.restore/restored`,
    );
    expect(await host.installation.lines("umount-calls")).toEqual([
      `-- ${host.installation.work}/state-root/.restore/restored`,
    ]);
    await unmounted(host.installation);
    // The other installation's share mount (the fixture's) is untouched.
    expect(await host.installation.read("mountinfo")).toContain("/state-root/.backup/main ");
    // R and R′ reached restic's standard input alone.
    const keys = await host.installation.lines("keys");
    expect(new Set(keys)).toEqual(new Set([R, R_PRIME]));
    const calls = (await host.installation.read("docker-calls")) ?? "";
    for (const value of [R, R_PRIME, R_TYPED, R_TYPED.toUpperCase()]) {
      expect(calls).not.toContain(value);
      expect(result.output).not.toContain(value);
    }
    expect(await host.installation.read("unexpected")).toBeUndefined();
    // The listings and manifests judged by backup-runs.mjs, in the pinned Node image, never as text.
    const judged = calls
      .split("\n")
      .filter((call) => call.includes(" --entrypoint node node:"))
      .map((call) => call.split(" /check/backup-runs.mjs ")[1]);
    expect(judged).toEqual([
      `snapshots ${COMPUTER}`,
      `describe ${COMPUTER}`,
      `files ${snapshotId(NEWEST, "files")}`,
      `anchors ${COMPUTER}`,
    ]);
    // Step 0 reads each repository's identifier from its config, with its own key: the repositories a
    // restore's record names, and the only ones it continues from.
    const configs = calls
      .split("\n")
      .filter((call) => call.endsWith(" --repo /repository cat config"))
      .map((call) => /\/ekklesia-backups\/([a-z0-9-]+)\/ekklesia:/u.exec(call)?.[1]);
    expect(configs).toEqual([COMPUTER, `${COMPUTER}-anchors`]);
    // Asked at the terminal, from record 1; nothing of the new instance was made.
    const terminal = (await host.installation.read("terminal")) ?? "";
    expect(terminal).toContain(
      "Type R, the data repository's recovery key, from recovery record 1",
    );
    expect(terminal).toContain(
      "Type R′, the anchors repository's recovery key, from recovery record 1",
    );
    expect(await host.installation.exists("new")).toBe(false);
  });

  it("stops, and unmounts, when a repository's identifier cannot be read from its config", async () => {
    for (const [repository, refusal] of [
      [
        COMPUTER,
        "the data repository's identifier could not be read from its config with R; nothing was changed.",
      ],
      [
        `${COMPUTER}-anchors`,
        "the anchors repository's identifier could not be read from its config with R′; nothing was changed.",
      ],
    ] as const) {
      const host = await prepared([{ run: OLDER }], {
        anchors: [{ id: "a".repeat(64), time: "2026-12-08T01:00:00.123456789Z", through: "41" }],
      });
      await writeFile(
        path.join(host.installation.work, "fixture", `${repository}.id`),
        "unreadable",
      );
      const result = await restore(host);
      expect(result.code, repository).toBe(1);
      expect(result.output, repository).toContain(refusal);
      expect(result.output, repository).not.toContain("Restore plan:");
      await unmounted(host.installation);
    }
  });

  it("plans a proof or takeover from any installation's run: the share's newest complete one", async () => {
    const newest = runId("2026-12-08T07:30:05", "a3a3a3a3");
    const host = await prepared([
      { run: OLDER },
      { run: newest, installation: OTHER_INSTALLATION },
    ]);
    const result = await restore(host, { mode: "takeover" });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      `  Made by      installation ${OTHER_INSTALLATION} (instance main)`,
    );
    expect(result.output).toContain(
      "A takeover would rebuild it here as instance restored, isolated",
    );
    expect(result.output).not.toContain("Passed over");
    expect(result.output).toContain(`Restore plan: run ${newest}`);
  });

  it("names why each newer run is passed over", async () => {
    const runs: RunFixture[] = [
      { run: OLDER, kind: "quiesced", anchors: { through: "41", snapshot: "a".repeat(64) } },
      { run: runId("2026-12-08T02:30:05", "5e5e5e5e"), parts: ["database", "files"] },
      { run: runId("2026-12-08T03:30:05", "6f6f6f6f"), parts: ["database", "manifest"] },
      { run: runId("2026-12-08T04:30:05", "70707070"), files: 3, holdsFiles: 2 },
      { run: runId("2026-12-08T05:30:05", "81818181"), entries: 12, holdsEntries: 11 },
      { run: runId("2026-12-08T06:30:05", "92929292"), brokenDump: true },
    ];
    const host = await prepared(runs, {
      anchors: [{ id: "a".repeat(64), time: "2026-12-07T02:31:00.5Z", through: "41" }],
    });
    const result = await restore(host);
    expect(result.code, result.output).toBe(0);
    const passed = result.output.split("\n").filter((line) => line.startsWith("  Passed over  "));
    expect(passed).toEqual([
      `  Passed over  ${runId("2026-12-08T06:30:05", "92929292")}: its database dump could not be read whole`,
      `  Passed over  ${runId("2026-12-08T05:30:05", "81818181")}: its database dump lists 11 entries, not the 12 its manifest counted`,
      `  Passed over  ${runId("2026-12-08T04:30:05", "70707070")}: its files snapshot holds 2 files, not the 3 its manifest counted`,
      `  Passed over  ${runId("2026-12-08T03:30:05", "6f6f6f6f")}: a part is missing`,
      `  Passed over  ${runId("2026-12-08T02:30:05", "5e5e5e5e")}: a part is missing`,
    ]);
    expect(result.output).toContain(`  Run          ${OLDER}, quiesced:`);
    expect(result.output).toContain(
      "  Anchors      1 copies, the newest made 2026-12-07T02:31:00Z; the run's own copy (aaaaaaaa, through link 41) is there",
    );
    expect(result.output).toContain(`Restore plan: run ${OLDER}`);
    await unmounted(host.installation);
  });

  it("judges each run as the prune does: a manifest not as a backup writes it is never a restore source", async () => {
    const at = (hour: string, suffix: string) => runId(`2026-12-08T${hour}:30:05`, suffix);
    const naming = at("03", "6f6f6f6f");
    const runs: RunFixture[] = [
      { run: OLDER },
      // One space more than a backup writes.
      {
        run: at("02", "5e5e5e5e"),
        manifestBytes: manifest({ run: at("02", "5e5e5e5e") }).replace(",", ", "),
      },
      {
        run: naming,
        manifestBytes: manifest({ run: naming }).replace(
          snapshotId(naming, "database"),
          snapshotId(OLDER, "database"),
        ),
      },
      { run: at("04", "70707070"), unreadableManifest: true },
      { run: at("05", "81818181"), foreignListing: true },
      { run: at("06", "92929292"), manifestBytes: manifest({ run: OLDER }) },
      // Tagged as a backup before #143, and its manifest a quiesced run's.
      { run: at("07", "a3a3a3a3"), untagged: true, kind: "quiesced" },
    ];
    const host = await prepared(runs);
    const result = await restore(host);
    expect(result.code, result.output).toBe(0);
    const passed = result.output.split("\n").filter((line) => line.startsWith("  Passed over  "));
    expect(passed).toEqual([
      `  Passed over  ${at("07", "a3a3a3a3")}: its tags are an online backup's, and its manifest is not`,
      `  Passed over  ${at("06", "92929292")}: its manifest names another run`,
      `  Passed over  ${at("05", "81818181")}: its files snapshot could not be listed`,
      `  Passed over  ${at("04", "70707070")}: its manifest could not be read`,
      `  Passed over  ${naming}: its manifest does not name this run's own snapshots`,
      `  Passed over  ${at("02", "5e5e5e5e")}: its manifest is damaged`,
    ]);
    expect(result.output).toContain(`Restore plan: run ${OLDER}`);
    expect(await host.installation.read("unexpected")).toBeUndefined();
    await unmounted(host.installation);
  });

  it("reads every run as earlier backups wrote them: tagged before #143, and quiesced before S7", async () => {
    const host = await prepared(
      [
        { run: OLDEST, untagged: true },
        { run: OLDER, kind: "quiesced", beforeAnchors: true },
      ],
      { anchors: [{ id: "a".repeat(64), time: "2026-12-07T02:31:00Z", through: "41" }] },
    );
    let result = await restore(host);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`  Run          ${OLDER}, quiesced: `);
    expect(result.output).toContain(
      "  Anchors      1 copies, the newest made 2026-12-07T02:31:00Z\n",
    );
    expect(result.output).not.toContain("Passed over");
    result = await restore(host, { run: OLDEST });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`  Run          ${OLDEST}, online: `);
    expect(result.output).toContain(`Restore plan: run ${OLDEST}`);
  });

  it("stops, and unmounts, when a listing is not whole or cannot be judged", async () => {
    const host = await prepared([{ run: OLDER }], {
      anchors: [{ id: "a".repeat(64), time: "2026-12-07T02:31:00Z", through: "41" }],
    });
    const fixture = path.join(host.installation.work, "fixture");
    let result = await restore(host, { settings: "BACKUP_RUNS_DOWN=describe" });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the data repository's runs could not be judged whole; nothing was changed.",
    );
    await unmounted(host.installation);
    await writeFile(
      path.join(fixture, "anchors-snapshots.json"),
      snapshotsJson([{ id: "a".repeat(64), tags: ["holiday-photos"] }]),
    );
    result = await restore(host);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the anchors repository's copies could not be read whole; nothing was changed.",
    );
    await unmounted(host.installation);
    // A snapshot whose run tags are not as a backup writes them.
    await writeFile(
      path.join(fixture, "data-snapshots.json"),
      snapshotsJson([
        { id: "b".repeat(64), tags: [`ekklesia-run=${OLDER}`, "ekklesia-part=dump"] },
      ]),
    );
    result = await restore(host);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the data repository's snapshots could not be read whole; nothing was changed.",
    );
    expect(result.output).not.toContain("Restore plan:");
    await unmounted(host.installation);
    expect(await host.installation.read("unexpected")).toBeUndefined();
  });

  it("takes the run --run names, and refuses one that is incomplete or not there", async () => {
    const incomplete = runId("2026-12-08T03:30:05", "6f6f6f6f");
    const host = await prepared([
      { run: OLDEST },
      { run: OLDER },
      { run: incomplete, parts: ["database", "manifest"] },
    ]);
    let result = await restore(host, { run: OLDEST });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`Restore plan: run ${OLDEST}`);
    result = await restore(host, { run: incomplete });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `run ${incomplete} is not a restore source: a part is missing. Nothing was changed.`,
    );
    await unmounted(host.installation);
    const absent = runId("2026-12-01T02:30:05", "01010101");
    result = await restore(host, { run: absent });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `the data repository holds no run ${absent} of computer ${COMPUTER}; nothing was changed.`,
    );
    await unmounted(host.installation);
  });

  it("refuses when no run is complete, and says the share holds no repository for another computer", async () => {
    let host = await prepared([{ run: OLDER, parts: ["database", "files"] }]);
    let result = await restore(host);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `the data repository holds no complete run of computer ${COMPUTER}, so nothing can be restored from it.`,
    );
    await unmounted(host.installation);
    host = await prepared([{ run: OLDER }]);
    result = await restore(host, {
      answers: {
        RESTORE_SHARE: SHARE,
        RESTORE_SHARE_CREDENTIALS: host.credentials,
        RESTORE_COMPUTER: "office-server",
      },
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the share holds no data repository for computer office-server (ekklesia-backups/office-server/ekklesia). Check RESTORE_COMPUTER.",
    );
    await unmounted(host.installation);
  });

  it("refuses R or R′ that does not open its repository, or anything not in a key's form, and unmounts", async () => {
    const host = await prepared([{ run: OLDER }], {
      anchors: [{ id: "a".repeat(64), time: "2026-12-07T02:31:00Z", through: "41" }],
    });
    let result = await restore(host, { typed: [R_PRIME, R_PRIME] });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "R does not open the data repository on the share. Check it against record 1; nothing was changed.",
    );
    await unmounted(host.installation);
    result = await restore(host, { typed: [R, R] });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "R′ does not open the anchors repository on the share. Check it against record 1; nothing was changed.",
    );
    await unmounted(host.installation);
    result = await restore(host, { typed: ["not-a-key", R_PRIME] });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "what was typed for R is not a recovery key: 40 letters and digits from 2 to 7, in groups of five, as record 1 shows it.",
    );
    expect(result.output).not.toContain("NOT-A-KEY");
    await unmounted(host.installation);
    for (const value of [R, R_PRIME]) expect(result.output).not.toContain(value);
  });

  it("asks for a recovery kit's code alone, once, when the share holds a kit's record, and reads the run with it", async () => {
    const host = await prepared([{ run: OLDER }], {
      anchors: [{ id: "a".repeat(64), time: "2026-12-08T01:00:00.123456789Z", through: "41" }],
    });
    await kitOnShare(host.installation);
    // Group 2 typed wrong, then alone.
    const groups = kitGroups(KIT);
    const result = await restore(host, {
      typed: [groups.with(1, "AAAA").join(" "), groups[1] ?? "", "never asked"],
    });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "Recovery kit 1, made 2026-12-05: its record on the share is this kit's.",
    );
    expect(result.output).toContain(`Restore plan: run ${OLDER}`);
    const terminal = (await host.installation.read("terminal")) ?? "";
    expect(terminal).toContain("Type the code from the recovery kit (8 groups of 4): ");
    expect(terminal).toContain("Group 2 is not right (attempt 1 of 3). Type group 2 again: ");
    expect(terminal).not.toContain("record 1");
    expect(terminal.split("Type ")).toHaveLength(3);
    // The keys it gives reached restic's standard input alone; its code reached nothing.
    expect(new Set(await host.installation.lines("keys"))).toEqual(
      new Set([KIT_KEYS.data, KIT_KEYS.anchors]),
    );
    const calls = (await host.installation.read("docker-calls")) ?? "";
    for (const value of [KIT, kitGrouped(KIT), ...Object.values(KIT_KEYS)]) {
      expect(calls).not.toContain(value);
      expect(result.output).not.toContain(value);
    }
    expect(await host.installation.read("unexpected")).toBeUndefined();
    await unmounted(host.installation);
  });

  it("refuses a kit that is not this computer's, or whose repositories are not the share's, and unmounts", async () => {
    const host = await prepared([{ run: OLDER }], {
      anchors: [{ id: "a".repeat(64), time: "2026-12-08T01:00:00.123456789Z", through: "41" }],
    });
    await kitOnShare(host.installation);
    let result = await restore(host, { typed: [kitCode("ZYXWVUTSRQPNMLKJHGFEDCBA")] });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `this recovery kit is not one for the backups of computer ${COMPUTER} on that share.`,
    );
    // Only the data repository was tried with it, to tell one that was never finished from another's.
    expect(await host.installation.lines("keys")).toHaveLength(1);
    await unmounted(host.installation);
    for (const repository of ["data", "anchors"] as const) {
      await kitOnShare(host.installation, { [repository]: "9".repeat(64) });
      result = await restore(host, { typed: [KIT] });
      expect(result.code, repository).toBe(1);
      expect(result.output, repository).toContain(
        "the repositories on the share are not the ones recovery kit 1 was made for",
      );
      await unmounted(host.installation);
    }
  });

  /** The kit as the setup page's visitor gave it: a file of root's, and nobody at a terminal. */
  async function givenKit(host: Prepared, code = KIT): Promise<string> {
    const file = path.join(host.installation.work, "given-kit");
    await writeFile(file, `code=${code}\n`, { mode: 0o600 });
    return `kit_file=${file}`;
  }

  const NETWORK = [
    "proxy=caddy",
    "origins=same",
    "private=yes",
    "hostnames=church-files.local church.local",
    "certificates=private-ca",
    "listen-address=192.168.1.10",
    "announce=yes",
  ];

  it("takes the kit the setup page was given, with nobody at a terminal, and writes what it found", async () => {
    const host = await prepared([{ run: OLDEST }, { run: OLDER }, { run: NEWEST, entries: 20 }], {
      anchors: [{ id: "a".repeat(64), time: "2026-12-08T01:00:00.123456789Z", through: "41" }],
    });
    await kitOnShare(host.installation);
    const kit = await givenKit(host);
    const facts = path.join(host.installation.work, "facts");
    const etc = path.join(
      host.installation.work,
      "fixture",
      snapshotId(NEWEST, "files"),
      "backup/configuration/etc",
    );
    await mkdir(path.join(etc, "env"), { recursive: true });
    await writeFile(path.join(etc, "network"), `${NETWORK.join("\n")}\n`);
    await writeFile(
      path.join(etc, "env", "ekklesia.env"),
      'AUTH_SECRET=never-shown\nEKKLESIA_IDENTITY_BASE_URL="https://church.local"\nS3_DELIVERY_ENDPOINT=https://church-files.local\n',
    );
    const settings = `${kit}; restore_facts_file=${facts}`;
    const result = await restore(host, { mode: "takeover", typed: null, settings });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`Restore plan: run ${NEWEST}`);
    expect((await stat(facts)).mode & 0o777).toBe(0o600);
    expect((await readFile(facts, "utf8")).trimEnd().split("\n")).toEqual([
      "old=none",
      `run=${NEWEST}`,
      "completed=2026-12-07T02:31:40Z",
      "composition=release",
      "version=0.2.11",
      `revision=${REVISION}`,
      `installation=${INSTALLATION}`,
      "anchors=whole",
      "hostname=church.local",
      "storage-hostname=church-files.local",
      ...NETWORK.map((line) => `network-${line}`),
      `other=${OLDER} 2026-12-07T02:31:40Z`,
      `other=${OLDEST} 2026-12-07T02:31:40Z`,
    ]);
    const calls = (await host.installation.read("docker-calls")) ?? "";
    for (const value of [KIT, kitGrouped(KIT), ...Object.values(KIT_KEYS)]) {
      expect(calls).not.toContain(value);
      expect(result.output).not.toContain(value);
      expect(await readFile(facts, "utf8")).not.toContain(value);
    }
    expect(`${await readFile(facts, "utf8")}${result.output}`).not.toContain("never-shown");
    await unmounted(host.installation);
    // Without the record of how it was reached, nothing is written.
    await rm(facts);
    await rm(path.join(etc, "network"));
    const unread = await restore(host, { mode: "takeover", typed: null, settings });
    expect(unread.code).toBe(1);
    expect(unread.output).toContain("'s record of how it was reached could not be read");
    expect(await host.installation.exists("facts")).toBe(false);
    await unmounted(host.installation);
  });

  it("refuses a given kit that is not this share's, without asking for anything", async () => {
    const host = await prepared([{ run: OLDER }], {
      anchors: [{ id: "a".repeat(64), time: "2026-12-08T01:00:00.123456789Z", through: "41" }],
    });
    const kit = await givenKit(host);
    // A share without any kit's record: at a terminal the signing key's line would be asked for.
    const unknown = await restore(host, { mode: "takeover", typed: null, settings: kit });
    expect(unknown.code).toBe(1);
    expect(unknown.output).toContain(
      `the share holds no recovery kit's record for the backups of computer ${COMPUTER}.`,
    );
    await unmounted(host.installation);
    await kitOnShare(host.installation);
    const other = await restore(host, {
      mode: "takeover",
      typed: null,
      settings: await givenKit(host, kitCode("ZYXWVUTSRQPNMLKJHGFEDCBA")),
    });
    expect(other.code).toBe(1);
    expect(other.output).toContain("this recovery kit is not one for the backups of computer");
    await unmounted(host.installation);
    // One another person could read, or one with a group that is not right: nothing is mounted.
    await rm(path.join(host.installation.work, "mount-calls"));
    const file = path.join(host.installation.work, "given-kit");
    await chmod(file, 0o644);
    expect(
      (await restore(host, { mode: "takeover", typed: null, settings: `kit_file=${file}` })).output,
    ).toContain("--kit must name a file of root's alone (mode 600), not a link.");
    const wrong = await givenKit(host, `AAAB${KIT.slice(4)}`);
    await chmod(file, 0o600);
    expect(
      (await restore(host, { mode: "takeover", typed: null, settings: wrong })).output,
    ).toContain("--kit names a file that holds no recovery kit's code.");
    expect(await host.installation.exists("mount-calls")).toBe(false);
  });

  it("restores with a given kit only once the old host is said to be off, by the instance's name", async () => {
    const host = await prepared([{ run: OLDER }]);
    const kit = await givenKit(host);
    const settings = `${kit}; restore_plan=0; restore_host_answers() { :; }; restore_mount() { die MOUNTED; }`;
    for (const [name, said] of [
      ["", "--confirm must name the instance, restored"],
      ["main", "--confirm must name the instance, restored"],
      ["restored", "MOUNTED"],
    ]) {
      const result = await restore(host, {
        mode: "takeover",
        typed: null,
        settings: `${settings}; confirm_name=${name}`,
      });
      expect(result.code).toBe(1);
      expect(result.output, name).toContain(said);
    }
  });

  it("takes --kit, --facts and --confirm only where they mean something", async () => {
    const host = await prepared([{ run: OLDER }]);
    const answers = path.join(host.installation.work, "given-answers");
    await writeFile(answers, "INSTANCE=restored\n", { mode: 0o600 });
    const given = async (options: string) =>
      (
        await host.installation.run(
          `command_restore() { echo "TAKEN $kit_file [$confirm_name] [$restore_facts_file]"; }\nmain restore ${options}`,
        )
      ).output;
    const file = `--answers ${answers} --mode`;
    expect(await given(`${file} takeover --kit K --confirm restored`)).toContain(
      "TAKEN K [restored] []",
    );
    expect(await given(`${file} takeover --kit K --plan --facts F`)).toContain("TAKEN K [] [F]");
    for (const refused of [
      `${file} takeover --kit K`,
      `${file} takeover --confirm restored`,
      `${file} takeover --kit K --plan --confirm restored`,
      `${file} takeover --kit K --facts F --confirm restored`,
      `${file} takeover --plan --facts F`,
      `${file} takeover --kit K --plan --compromised-from 2026-12-01T00:00Z`,
      `${file} proof --kit K --plan`,
      `${file} in-place --kit K --plan`,
    ]) {
      expect(await given(refused), refused).toContain("Usage: ekklesia-install");
    }
  });

  it("takes a kit's code where a record's key is asked for, when its record is gone from the share", async () => {
    const host = await prepared([{ run: OLDER }], {
      anchors: [{ id: "a".repeat(64), time: "2026-12-08T01:00:00.123456789Z", through: "41" }],
    });
    const result = await restore(host, { typed: [KIT] });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`Restore plan: run ${OLDER}`);
    const terminal = (await host.installation.read("terminal")) ?? "";
    expect(terminal).toContain("Type R, the data repository's recovery key");
    expect(terminal).not.toContain("Type R′");
    // One that opens nothing here is said to be another installation's.
    const other = await restore(host, { typed: [kitCode("ZYXWVUTSRQPNMLKJHGFEDCBA")] });
    expect(other.code).toBe(1);
    expect(other.output).toContain(
      "this recovery kit does not open the data repository on the share: it is another installation's, or an older one; nothing was changed.",
    );
  });

  it("reports the anchors repository as it is: none there, no copy yet, or the run's own copy missing", async () => {
    const quiesced: RunFixture = {
      run: OLDER,
      kind: "quiesced",
      anchors: { through: "41", snapshot: "d".repeat(64) },
    };
    let host = await prepared([quiesced], { anchors: null });
    let result = await restore(host);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "  Anchors      the share holds no anchors repository for this computer: a restore would stop at its anchors step",
    );
    host = await prepared([quiesced], { anchors: [] });
    result = await restore(host);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "  Anchors      no copy yet: a restore would stop at its anchors step",
    );
    host = await prepared([quiesced], {
      anchors: [{ id: "a".repeat(64), time: "2026-12-07T02:31:00Z", through: "41" }],
    });
    result = await restore(host);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "; the run's own copy (dddddddd) is missing: a restore would stop at its anchors step",
    );
  });
});

describe("restore --plan: where it may restore", () => {
  it("refuses a proof or takeover onto an instance that has anything on this host", async () => {
    const host = await prepared([{ run: OLDER }]);
    await mkdir(path.join(host.installation.work, "new", "etc", "restored"), { recursive: true });
    let result = await restore(host, { mode: "takeover" });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `${host.installation.work}/new/etc/restored exists. A takeover restore makes a new installation: name an instance that has nothing on this host.`,
    );
    expect(await host.installation.read("mount-calls")).toBeUndefined();
    const other = await prepared([{ run: OLDER }]);
    await writeFile(path.join(other.installation.work, "resources"), "abc123\n");
    result = await restore(other);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "Docker has containers, volumes or networks of project ekklesia-restored. A proof restore makes a new installation",
    );
    // An installation of that name, its first step done (S8-2b continues only a restore of its own).
    await mkdir(path.join(other.installation.work, "new", "state", "restored", "steps"), {
      recursive: true,
    });
    await writeFile(
      path.join(other.installation.work, "new", "state", "restored", "steps", "directories"),
      "inputs=sha256:1\n",
    );
    result = await restore(other, { settings: "installation_id() { printf '%s' 0f3c2a1b; }" });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "instance restored is installed on this host (installation 0f3c2a1b). A proof restore makes a new installation",
    );
    expect(await other.installation.read("mount-calls")).toBeUndefined();
  });

  it("stops before mounting anything when Docker cannot list what a proof or takeover would replace", async () => {
    // A listing that fails says nothing about what is there: it is never taken as an empty one.
    for (const mode of ["proof", "takeover"] as const) {
      const host = await prepared([{ run: OLDER }]);
      const result = await restore(host, { mode, settings: "export DOCKER_LISTING_FAILS=1" });
      expect(result.code, mode).toBe(1);
      expect(result.output).toContain(
        "Docker could not list project ekklesia-restored's containers, volumes, networks or image; nothing was changed.",
      );
      expect(result.output).not.toContain("Reading ");
      expect(await host.installation.read("mount-calls")).toBeUndefined();
      expect(await host.installation.read("terminal")).toBeUndefined();
    }
  });

  it("restores in place only an installation of its own, from its own share and computer", async () => {
    const host = await prepared([
      { run: OLDEST },
      { run: OLDER, installation: OTHER_INSTALLATION },
    ]);
    const etc = path.join(host.installation.work, "etc", "backup");
    await host.installation.recordDestination();
    await chmod(path.join(etc, "share.credentials"), 0o600);
    await writeFile(path.join(etc, "repositories"), `computer=${COMPUTER}\n`);
    let result = await restore(host, { mode: "in-place", answers: {} });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      `Restore plan, in-place mode, for instance main: computer ${COMPUTER}'s backups on ${SHARE}.`,
    );
    expect(result.output).toContain(
      `  Passed over  ${OLDER}: it is installation ${OTHER_INSTALLATION}'s, not this one's (${INSTALLATION})`,
    );
    expect(result.output).toContain(`Restore plan: run ${OLDEST}`);
    expect(result.output).toContain(
      "An in-place restore would replace instance main's data (its database, objects and module storage) with this run's",
    );
    // The instance's own copy of the share's credentials, by default.
    expect((await host.installation.lines("mount-calls"))[0]).toContain(
      `,credentials=${host.installation.work}/etc/backup/share.credentials,`,
    );
    await unmounted(host.installation, "main");
    for (const [key, value, message] of [
      [
        "RESTORE_SHARE",
        "//other.example.org/backups",
        "RESTORE_SHARE differs from the backup share instance main records",
      ],
      [
        "RESTORE_COMPUTER",
        "office-server",
        "RESTORE_COMPUTER differs from the name instance main's backups are made under",
      ],
    ] as const) {
      result = await restore(host, { mode: "in-place", answers: { [key]: value } });
      expect(result.code).toBe(1);
      expect(result.output).toContain(message);
    }
    const missing = await prepared([{ run: OLDER }]);
    result = await restore(missing, { mode: "in-place", answers: {} });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "instance main has no backups set up, so there is nothing to restore it from in place.",
    );
  });

  it("refuses a run without an operator at a terminal, before anything is mounted", async () => {
    const host = await prepared([{ run: OLDER }]);
    const result = await restore(host, { typed: null });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "a restore is attended: it asks for the recovery kit's code, or R and R′ from recovery record 1, which are never kept on a host.",
    );
    expect(await host.installation.read("mount-calls")).toBeUndefined();
  });

  it("refuses a credentials file anyone but root could read, or one in another form", async () => {
    const host = await prepared([{ run: OLDER }]);
    await chmod(host.credentials, 0o644);
    let result = await restore(host);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "RESTORE_SHARE_CREDENTIALS must be readable by root alone (mode 600 or 400), with one link.",
    );
    await chmod(host.credentials, 0o600);
    await writeFile(host.credentials, "username=reader\npassword=x\nvers=1.0\n");
    result = await restore(host);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "RESTORE_SHARE_CREDENTIALS must hold only username=, password= and domain= lines",
    );
    expect(await host.installation.read("mount-calls")).toBeUndefined();
  });
});

describe("restore --plan: the mount", () => {
  it("refuses a share mounted without encryption required or writable, and unmounts it", async () => {
    for (const settings of [
      "export MOUNT_SUPER=ro,vers=3.1.1,cache=strict,username=backup",
      "export MOUNT_OPTIONS=rw,nosuid,nodev,noexec,relatime",
      "export MOUNT_SUPER=ro,vers=2.1,seal",
    ]) {
      const host = await prepared([{ run: OLDER }]);
      const result = await restore(host, { settings });
      expect(result.code, settings).toBe(1);
      expect(result.output).toContain(
        "the backup share was not mounted read-only with SMB 3 encryption required by the client, so it was refused. Nothing was read.",
      );
      // The terminal is open before the share is mounted, and nothing was asked at it.
      expect((await host.installation.read("terminal")) ?? "").toBe("");
      await unmounted(host.installation);
    }
  });

  it("says why a mount failed, and leaves no mount point", async () => {
    const host = await prepared([{ run: OLDER }]);
    const result = await restore(host, { settings: "export MOUNT_FAIL=1" });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the backup share could not be mounted read-only. Check RESTORE_SHARE, the account in RESTORE_SHARE_CREDENTIALS",
    );
    await unmounted(host.installation);
  });

  it("unmounts first what an interrupted restore left, and never mounts over files or another mount", async () => {
    const host = await prepared([{ run: OLDER }]);
    const work = host.installation.work;
    const point = path.join(work, "state-root", ".restore", "restored");
    await mkdir(point, { recursive: true });
    const left = `400 25 0:80 / ${point} ro,relatime - cifs ${SHARE} ro,vers=3.1.1,seal\n`;
    await writeFile(
      path.join(work, "mountinfo"),
      `${(await host.installation.read("mountinfo")) ?? ""}${left}`,
    );
    let result = await restore(host);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      `The share is still mounted, read-only, at ${point} by a restore that was interrupted; it is unmounted first.`,
    );
    expect(await host.installation.lines("umount-calls")).toEqual([`-- ${point}`, `-- ${point}`]);
    await unmounted(host.installation);

    await mkdir(point, { recursive: true });
    const other = `401 25 0:81 / ${point} rw,relatime - ext4 /dev/sdb1 rw\n`;
    const before = `${(await host.installation.read("mountinfo")) ?? ""}${other}`;
    await writeFile(path.join(work, "mountinfo"), before);
    result = await restore(host);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `something the restore did not mount is mounted at ${point}; it was left mounted, and nothing was read.`,
    );
    // Refused on the way in, and left as it was on the way out: the restore unmounts only its own.
    expect(await host.installation.read("mountinfo")).toBe(before);
    expect(await host.installation.lines("umount-calls")).toHaveLength(2);
    await writeFile(path.join(work, "mountinfo"), before.replace(other, ""));
    // Whatever an entry's name, even line breaks alone, which a captured `ls` listing loses.
    for (const name of ["left-behind", "\n", "\n\n", " "]) {
      await writeFile(path.join(point, name), "x\n");
      result = await restore(host);
      expect(result.code, JSON.stringify(name)).toBe(1);
      expect(result.output, JSON.stringify(name)).toContain(
        `${point} holds files while nothing is mounted there`,
      );
      expect(await readdir(point), JSON.stringify(name)).toEqual([name]);
      await rm(path.join(point, name));
    }
    // One that cannot be listed is never taken for empty: nothing is mounted over it.
    result = await restore(host, {
      settings: 'find() { [[ "$1" == */.restore/restored ]] && return 1; command find "$@"; }',
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `${point} could not be listed, so whether it holds files is not known; nothing was mounted over it, and nothing was read.`,
    );
    expect(await host.installation.read("mountinfo")).toBe(before.replace(other, ""));
  });

  it("opens the terminal before it mounts: a terminal that cannot be opened stops it with nothing mounted", async () => {
    const host = await prepared([{ run: OLDER }]);
    const result = await restore(host, {
      settings: 'recovery_terminal_path="$WORK/no-terminal/tty"',
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the terminal could not be opened to ask for the recovery kit's code; nothing was read.",
    );
    expect(await host.installation.read("mount-calls")).toBeUndefined();
    await unmounted(host.installation);
  });

  it("unmounts what it mounted when interrupted, from the mount to the end of the plan", async () => {
    // Right after the share is mounted, before the plan starts: the restore itself is interrupted.
    const mounted =
      'eval "mounting_$(declare -f restore_mount)"; restore_mount() { mounting_restore_mount; kill -"$SIGNAL" "$$"; }';
    for (const signal of ["INT", "TERM", "HUP"]) {
      const host = await prepared([{ run: OLDER }]);
      const result = await restore(host, { settings: `SIGNAL=${signal}; ${mounted}` });
      expect(result.code, signal).toBe(130);
      expect(result.output).not.toContain("Step 0");
      expect(await host.installation.lines("mount-calls")).toHaveLength(1);
      expect(await host.installation.lines("umount-calls")).toHaveLength(1);
      expect(await host.installation.read("docker-calls")).toBeUndefined();
      expect((await host.installation.read("terminal")) ?? "").toBe("");
      await unmounted(host.installation);
    }
    // While the plan reads the share: the plan and the restore are interrupted together, as at a
    // terminal, and the plan is never shown.
    const host = await prepared([{ run: OLDER }]);
    const result = await restore(host, {
      settings: 'restore_read_anchors() { kill -INT "$$" "$BASHPID"; sleep 5; }',
    });
    expect(result.code).toBe(130);
    expect(result.output).toContain("Step 0: choosing the run");
    expect(result.output).not.toContain("Restore plan: run");
    expect(await host.installation.lines("umount-calls")).toHaveLength(1);
    await unmounted(host.installation);
  });

  it("never takes a mount table it cannot read for nothing mounted", async () => {
    // Before it mounts: what is at the mount point is not known, so nothing is mounted.
    let host = await prepared([{ run: OLDER }]);
    let result = await restore(host, { settings: 'mountinfo_file="$WORK/no-mountinfo"' });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `the kernel's mount table could not be read, so what is mounted at ${host.installation.work}/state-root/.restore/restored is not known; nothing was mounted, and nothing was read.`,
    );
    expect(await host.installation.read("mount-calls")).toBeUndefined();
    expect((await host.installation.read("terminal")) ?? "").toBe("");

    // At the end, once it has mounted: its own mount is still unmounted, but with the table unread
    // that is not confirmed, so the restore fails and says what to check.
    host = await prepared([{ run: OLDER }]);
    result = await restore(host, {
      settings:
        'eval "mounting_$(declare -f restore_mount)"; restore_mount() { mounting_restore_mount; mountinfo_file="$WORK/no-mountinfo"; }',
    });
    const point = `${host.installation.work}/state-root/.restore/restored`;
    expect(result.code).toBe(1);
    expect(result.output).toContain(`Restore plan: run ${OLDER}`);
    expect(result.output).toContain(
      `the kernel's mount table could not be read, so whether the backup share is still mounted at ${point} is not known: check it (findmnt ${point}), and unmount it if it is (umount ${point}).`,
    );
    expect(await host.installation.lines("umount-calls")).toEqual([`-- ${point}`]);
  });

  it("removes what a restore staged, and unmounts, whatever stops it", async () => {
    // Steps 1 to 6 (S8-2b) stage the run's files and the import's identity (and write_file's copy of it,
    // which an interrupted write leaves) under the mount's parent; whether they end, fail or are
    // interrupted, all are gone and the share is unmounted.
    const staging = [
      // Steps 7 to 9 (S8-3) are tested in installer-restore-isolated.test.ts.
      "restore_plan=0; restore_host_answers() { :; }; restore_isolated() { :; }",
      'restore_now() { mkdir -p "$(restore_files_directory)/backup/configuration"; printf \'x\\n\' >"$(restore_files_directory).log";',
      "  printf 'key\\n' >\"$(restore_credentials_file)\"; printf 'key\\n' >\"$(restore_credentials_file).next\"; echo staged; ENDING; }",
    ].join("\n");
    for (const [ending, code] of [
      [":", 0],
      ['die "stopped here."', 1],
      ['kill -INT "$$" "$BASHPID"; sleep 5', 130],
    ] as const) {
      const host = await prepared([{ run: OLDER }]);
      const result = await restore(host, {
        typed: RESTORING,
        settings: staging.replace("ENDING", () => ending),
      });
      expect(result.code, ending).toBe(code);
      expect(result.output, ending).toContain("staged");
      expect(await host.installation.lines("umount-calls"), ending).toHaveLength(1);
      expect(await host.installation.exists("state-root/.restore/restored.files"), ending).toBe(
        false,
      );
      expect(await host.installation.exists("state-root/.restore/restored.files.log"), ending).toBe(
        false,
      );
      expect(
        await host.installation.exists("state-root/.restore/restored.storage-credentials"),
        ending,
      ).toBe(false);
      expect(
        await host.installation.exists("state-root/.restore/restored.storage-credentials.next"),
        ending,
      ).toBe(false);
      await unmounted(host.installation);
    }
  });

  it("tries every removal, names what it could not remove, still unmounts, and fails", async () => {
    // The run's files cannot be removed; the log and the identity's file after them still are.
    const settings = [
      "restore_plan=0; restore_host_answers() { :; }",
      'restore_now() { mkdir -p "$(restore_files_directory)/backup/configuration"; printf \'x\\n\' >"$(restore_files_directory).log";',
      '  printf \'key\\n\' >"$(restore_credentials_file)"; echo "Restored: run done"; }',
      'rm() { [[ "${*: -1}" == */restored.files ]] && return 1; command rm "$@"; }',
    ].join("\n");
    const host = await prepared([{ run: OLDER }]);
    const result = await restore(host, { typed: RESTORING, settings });
    expect(result.code).toBe(1);
    const files = `${host.installation.work}/state-root/.restore/restored.files`;
    expect(result.output).toContain(
      `${files}, which the restore staged, could not be removed. It holds the run's backup data or the storage identity's keys: remove it (rm -rf ${files}).`,
    );
    expect(await host.installation.exists("state-root/.restore/restored.files")).toBe(true);
    expect(await host.installation.exists("state-root/.restore/restored.files.log")).toBe(false);
    expect(await host.installation.exists("state-root/.restore/restored.storage-credentials")).toBe(
      false,
    );
    expect(await host.installation.lines("umount-calls")).toHaveLength(1);
    expect(await host.installation.read("mountinfo")).not.toContain("/.restore/restored ");
  });

  it("says so when the share cannot be unmounted at the end", async () => {
    const host = await prepared([{ run: OLDER }]);
    const result = await restore(host, { settings: "export UMOUNT_FAIL=1" });
    expect(result.code).toBe(1);
    expect(result.output).toContain(`Restore plan: run ${OLDER}`);
    expect(result.output).toContain(
      `the backup share could not be unmounted from ${host.installation.work}/state-root/.restore/restored: unmount it`,
    );
  });
});
