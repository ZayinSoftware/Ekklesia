import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Installation, removeScratch } from "./backup-test-support.js";
import { kitCode, kitGrouped, kitKeys } from "./recovery-kit-support.js";

/**
 * Attended pruning, `maintenance prune` (ADR 0102 §11 "Retention and pruning"; decision B4; slice
 * S6c), with restic stubbed: the operator types R, which must open the data repository and be the key
 * this installation recorded as R; retention is by whole runs, in this host's local calendar, with
 * upgrade restore points kept for their own time; a run is complete only when its manifest names its
 * own snapshots, the listing and the manifests decoded and checked whole by backup-runs.mjs (run here
 * with this host's node in place of the installation's image); incomplete runs are removed and
 * snapshots that belong to no run are left; a live lock, an unreadable or malformed manifest or
 * listing, or a repository with no complete run removes nothing; nothing is removed until the operator types the
 * instance's name; and R reaches restic's standard input alone, never an argument or the output. Only
 * the data repository is ever given to restic. The real restic prunes a real repository, and a live
 * lock stops it, in scripts/test-backup-share-host.sh.
 */

afterAll(removeScratch);

const HEX = (character: string) => character.repeat(64);
const R = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGH";
const R_GROUPED = "abcde-fghij-klmno-pqrst-uvwxy-z2345-67abc-defgh";
const OTHER = "QRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVWX";
const KIT = kitCode("ABCDEFGHJKLMNPQRSTUVWXYZ");
const DAY = 86_400_000;

/** A run's identifier for a start time. */
function runId(at: Date, suffix: string): string {
  return `${at.toISOString().slice(0, 19).replace(/[-:]/gu, "")}Z-${suffix}`;
}

interface Snapshot {
  id: string;
  tags?: string[];
}

/** restic's `snapshots --json`, as 0.20 writes it: each object starts with its time. */
function snapshotsJson(snapshots: Snapshot[]): string {
  return JSON.stringify(
    snapshots.map((snapshot) => ({
      time: "2026-12-07T02:30:05.123456789-06:00",
      parent: HEX("9"),
      tree: HEX("8"),
      paths: ["/staging"],
      hostname: "church-server",
      username: "root",
      ...(snapshot.tags === undefined ? {} : { tags: snapshot.tags }),
      program_version: "restic 0.20.0",
      summary: { files_new: 1, data_added: 42 },
      id: snapshot.id,
      short_id: snapshot.id.slice(0, 8),
    })),
  );
}

/** A run's three parts, each its own snapshot. */
function run(id: string, kind: string, parts = ["database", "files", "manifest"]): Snapshot[] {
  return parts.map((part) => ({ id: partId(id, part), tags: runTags(id, part, kind) }));
}

/** The snapshot identifier of a run's part, as `run` makes it. */
function partId(id: string, part: string): string {
  return `${id.slice(-8)}${String(["database", "files", "manifest"].indexOf(part)).repeat(56)}`;
}

function runTags(id: string, part: string, kind: string): string[] {
  return [`ekklesia-run=${id}`, `ekklesia-part=${part}`, `ekklesia-kind=${kind}`];
}

/** A run as a backup made before #143 tagged it: its run and part alone, its kind (online) only in its manifest. */
function legacyRun(id: string): Snapshot[] {
  return ["database", "files", "manifest"].map((part) => ({
    id: partId(id, part),
    tags: [`ekklesia-run=${id}`, `ekklesia-part=${part}`],
  }));
}

/** A run's manifest, as backup_manifest writes it, naming the given database and files snapshots. */
function manifestJson(
  id: string,
  kind: string,
  database = partId(id, "database"),
  files = partId(id, "files"),
): string {
  return `${JSON.stringify({
    format: 1,
    run: id,
    kind,
    installation: "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b",
    instance: "main",
    ...(kind === "online"
      ? {}
      : { auditCheckpoints: `sha256:${HEX("5")}`, anchors: { through: "42", snapshot: HEX("a") } }),
    composition: {
      kind: "development",
      version: "0.2.0-development",
      revision: HEX("1").slice(0, 40),
    },
    startedAt: "2026-12-07T08:30:00Z",
    completedAt: "2026-12-07T08:31:00Z",
    parts: [
      {
        part: "database",
        snapshot: database,
        holds: ["database.dump"],
        checks: [{ check: "pg_restore --list", entries: 12 }],
      },
      {
        part: "files",
        snapshot: files,
        holds: ["objects", "configuration", "modules"],
        checks: [{ check: "files staged and backed up", files: 3 }],
        mail: "none",
      },
    ],
  })}\n`;
}

/** The manifest with its database and files parts the other way round. */
function reorderedParts(json: string): string {
  const manifest = JSON.parse(json) as { parts: unknown[] };
  manifest.parts.reverse();
  return `${JSON.stringify(manifest)}\n`;
}

/**
 * restic, stubbed at Compose: it must be given the data repository and the work directory alone, with
 * the password on standard input. R and OTHER open the repository; R's key is the one recorded.
 */
const STUBS = [
  "backups_set_up() { :; }; check_backup_transport() { printf encrypted; }",
  "backup_compose() {",
  "  local password args command id",
  '  password="$(cat)"',
  '  args="$*"',
  '  command="${args#*--password-file /dev/stdin }"',
  '  local expected="--profile prune run --rm --no-deps -T --volume $WORK/state-root/.backup/main/ekklesia-backups/church-server/ekklesia:/repository --volume $WORK/state/backup-prune/work:/work prune --password-file /dev/stdin "',
  '  [[ "$args" == "$expected"* ]] || { echo "UNEXPECTED $args" >>"$WORK/restic"; return 9; }',
  '  [[ -d "$WORK/state/backup-prune/work/cache" && -d "$WORK/state/backup-prune/work/tmp" ]] || return 9',
  '  echo "$command" >>"$WORK/restic"',
  '  echo "$password" >>"$WORK/passwords"',
  `  case "$password" in ${R} | ${kitKeys(KIT).data}) local key=${HEX("d")} ;; ${OTHER}) local key=${HEX("7")} ;; *) return 1 ;; esac`,
  '  [[ "${FAIL-}" != "${command%% *}" ]] || return 1',
  '  case "$command" in',
  `  "key list --json") printf '[{"current":false,"id":"%s","userName":"root"},{"current":true,"id":"%s","userName":"root"}]' ${HEX("c")} "$key" ;;`,
  '  "snapshots --json --host church-server") cat "$WORK/snapshots.json" ;;',
  '  "list locks") cat "$WORK/locks" 2>/dev/null || true ;;',
  '  "dump "*" /manifest.json") id="${command#dump }"; cat "$WORK/manifests/${id%% *}" 2>/dev/null || return 1 ;;',
  "  prune) echo 'this is restic prune, saying many things' ;;",
  "  esac",
  "}",
  // backup_runs' container: no network, read-only, nothing but the script mounted, the installation's
  // own image; the script itself runs here.
  "docker() {",
  '  echo "$*" >>"$WORK/docker"',
  '  local expected="run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true --label ${ID_LABEL}=${install_id} --label ${INSTANCE_LABEL}=main -v ${scripts_directory}/backup-runs.mjs:/check/backup-runs.mjs:ro --entrypoint node ekklesia-main:development-0f3c2a1b /check/backup-runs.mjs "',
  '  [[ "$*" == "$expected"* ]] || return 9',
  '  node "$checkout/deploy/scripts/backup-runs.mjs" "${@: -2}"',
  "}",
].join("\n");

async function configured(
  snapshots: Snapshot[],
  schedule = "keep-daily=14\nkeep-weekly=8\nkeep-monthly=12\nkeep-upgrade-days=365\n",
): Promise<Installation> {
  const installation = await Installation.create();
  await installation.recordDestination();
  const etc = path.join(installation.work, "etc", "backup");
  await writeFile(
    path.join(etc, "repositories"),
    `computer=church-server\ndata=${HEX("d")}\nanchors=${HEX("a")}\n`,
  );
  await writeFile(
    path.join(etc, "recovery"),
    `made=2026-12-01T10:00:00Z\ndata-key=${HEX("d")}\nanchors-key=${HEX("e")}\n`,
  );
  await writeFile(path.join(etc, "schedule"), `time=02:30\nwarn-hours=26\n${schedule}`);
  const repository = path.join(
    installation.work,
    "state-root/.backup/main/ekklesia-backups/church-server/ekklesia",
  );
  await mkdir(repository, { recursive: true });
  await writeFile(path.join(repository, "config"), "encrypted\n");
  await writeFile(path.join(installation.work, "snapshots.json"), snapshotsJson(snapshots));
  // Each manifest snapshot's manifest, naming its run's own parts.
  await mkdir(path.join(installation.work, "manifests"));
  for (const snapshot of snapshots) {
    const tag = (name: string) =>
      snapshot.tags?.find((entry) => entry.startsWith(`ekklesia-${name}=`))?.split("=")[1];
    const id = tag("run");
    if (id !== undefined && tag("part") === "manifest") {
      await writeManifest(installation, snapshot.id, manifestJson(id, tag("kind") ?? "online"));
    }
  }
  return installation;
}

async function writeManifest(installation: Installation, id: string, json: string): Promise<void> {
  await writeFile(path.join(installation.work, "manifests", id), json);
}

async function prune(
  installation: Installation,
  typed: string[] | undefined,
  settings = "",
): Promise<{ code: number | null; output: string }> {
  return installation.run(`${STUBS}\n${settings}\ncommand_maintenance_prune`, {
    ...(typed === undefined ? {} : { typed }),
  });
}

/** What restic was asked to do, in order. */
async function calls(installation: Installation): Promise<string[]> {
  return installation.lines("restic");
}

/** retention_plan alone, on `<run> <kind>` lines, with `now` and the time zone given. */
async function plan(
  runs: string[],
  keep: [number, number, number, number],
  now: Date,
  zone = "UTC",
): Promise<string[]> {
  const installation = await Installation.create();
  await writeFile(path.join(installation.work, "runs"), runs.map((line) => `${line}\n`).join(""));
  const result = await installation.run(
    `TZ=${zone} retention_plan ${keep.join(" ")} ${Math.floor(now.getTime() / 1000)} <"$WORK/runs" >"$WORK/plan"`,
  );
  expect(result.code, result.output).toBe(0);
  return installation.lines("plan");
}

describe("the retention plan", () => {
  const now = new Date("2026-12-07T12:00:00Z");
  const nightly = Array.from({ length: 400 }, (_, day) =>
    runId(new Date(Date.parse("2026-12-07T08:30:00Z") - day * DAY), "0a1b2c3d"),
  );

  it("keeps the newest run of each of the latest days, weeks and months, as restic's own --keep-* choose, and removes the rest", async () => {
    const result = await plan(
      nightly.map((id) => `${id} online`),
      [14, 8, 12, 365],
      now,
    );
    expect(result).toHaveLength(400);
    const kept = result.filter((line) => line.startsWith("keep "));
    const reasons = kept.flatMap((line) => (line.split(" ")[2] ?? "").split(","));
    expect(reasons.filter((reason) => reason === "daily")).toHaveLength(14);
    expect(reasons.filter((reason) => reason === "weekly")).toHaveLength(8);
    expect(reasons.filter((reason) => reason === "monthly")).toHaveLength(12);
    // Newest first, and the newest run is always kept.
    expect(result[0]).toBe(`keep ${nightly[0]} daily,weekly,monthly`);
    // The 14 latest days are the 14 newest runs; the 15th is kept only if it starts a week or month.
    for (const id of nightly.slice(0, 14)) {
      expect(kept.some((line) => line.startsWith(`keep ${id} `) && line.includes("daily"))).toBe(
        true,
      );
    }
    // A month's newest run: November's (the 30th) is also one of the 14 days; October's, the 31st,
    // is kept for its month alone (its week's newest run is 1 November).
    expect(kept).toContain(
      `keep ${runId(new Date("2026-11-30T08:30:00Z"), "0a1b2c3d")} daily,monthly`,
    );
    expect(kept).toContain(`keep ${runId(new Date("2026-10-31T08:30:00Z"), "0a1b2c3d")} monthly`);
    expect(kept).toContain(`keep ${runId(new Date("2026-11-01T08:30:00Z"), "0a1b2c3d")} weekly`);
    // 14 days, 8 weeks (6 more than the days reach) and 12 months (11 more): 14 + 6 + 10 or 11.
    expect(kept.length).toBeGreaterThanOrEqual(28);
    expect(kept.length).toBeLessThanOrEqual(31);
    expect(result.filter((line) => line.startsWith("remove "))).toHaveLength(400 - kept.length);
  });

  it("reads days in this host's local time zone, not UTC", async () => {
    // 01:00 UTC on 5 December is the evening of the 4th in Chicago; 07:00 UTC is the 5th there.
    const runs = ["20261205T010000Z-00000001 online", "20261205T070000Z-00000002 online"];
    expect(await plan(runs, [2, 0, 0, 0], now, "UTC")).toEqual([
      "keep 20261205T070000Z-00000002 daily",
      "remove 20261205T010000Z-00000001",
    ]);
    expect(await plan(runs, [2, 0, 0, 0], now, "America/Chicago")).toEqual([
      "keep 20261205T070000Z-00000002 daily",
      "keep 20261205T010000Z-00000001 daily",
    ]);
  });

  it("keeps an upgrade's restore point for its own time, beyond the days, weeks and months", async () => {
    const runs = [
      "20261207T083000Z-00000001 online",
      "20261201T083000Z-00000002 upgrade",
      "20251201T083000Z-00000003 upgrade",
      "20261130T083000Z-00000004 online",
    ];
    expect(await plan(runs, [1, 0, 0, 365], now)).toEqual([
      "keep 20261207T083000Z-00000001 daily",
      "keep 20261201T083000Z-00000002 upgrade",
      "remove 20261130T083000Z-00000004",
      "remove 20251201T083000Z-00000003",
    ]);
    expect(await plan(runs, [1, 0, 0, 0], now)).toContain("remove 20261201T083000Z-00000002");
  });

  it("is empty for no runs", async () => {
    expect(await plan([], [14, 8, 12, 365], now)).toEqual([]);
  });
});

describe("maintenance prune", () => {
  const today = new Date();
  const newest = runId(new Date(today.getTime() - 1 * DAY), "00000001");
  const middle = runId(new Date(today.getTime() - 2 * DAY), "00000002");
  const oldest = runId(new Date(today.getTime() - 3 * DAY), "00000003");
  const broken = runId(new Date(today.getTime() - 4 * DAY), "00000004");
  const snapshots = [
    ...run(newest, "quiesced"),
    ...run(middle, "online"),
    ...run(oldest, "online"),
    ...run(broken, "online", ["database"]),
    { id: HEX("f") },
    { id: HEX("b"), tags: ["holiday-photos"] },
  ];
  // Two days, no weeks or months: the oldest complete run goes.
  const twoDays = "keep-daily=2\nkeep-weekly=0\nkeep-monthly=0\nkeep-upgrade-days=365\n";
  /** Reading each run's manifest, newest first. */
  const dumps = (...ids: string[]) =>
    ids.map((id) => `dump ${partId(id, "manifest")} /manifest.json`);
  const listed = [
    "key list --json",
    "unlock",
    "list locks",
    "snapshots --json --host church-server",
  ];

  it("with R and the instance's name, removes the older and the incomplete runs whole, prunes and checks, and leaves what belongs to no run", async () => {
    const installation = await configured(snapshots, twoDays);
    const result = await prune(installation, [R_GROUPED, "main"]);
    expect(result.code, result.output).toBe(0);
    const ids = (id: string) => run(id, "online").map((snapshot) => snapshot.id);
    expect(await calls(installation)).toEqual([
      ...listed,
      ...dumps(newest, middle, oldest),
      `forget ${[...ids(oldest), ids(broken)[0]].join(" ")}`,
      "prune",
      "check",
    ]);
    expect(result.output).toContain("keeps     2 complete run(s)");
    expect(result.output).toContain(`            ${newest}  daily`);
    expect(result.output).toContain(`removes   1 older complete run(s)\n            ${oldest}`);
    expect(result.output).toContain(
      `removes   1 incomplete run(s), which are never a restore source\n            ${broken}  (a part is missing)`,
    );
    expect(result.output).toContain(
      "leaves    2 snapshot(s) of this computer that belong to no run",
    );
    expect(result.output).toContain(
      "Pruned: 2 complete run(s) kept, 1 older and 1 incomplete removed, and the data repository checked.",
    );
    // The listing, then the runs, each checked whole in the installation's own image.
    expect(
      (await installation.lines("docker")).map((line) => line.split(" ").slice(-2).join(" ")),
    ).toEqual(["snapshots church-server", "judge church-server"]);
    // R, as typed, reached restic's standard input every time, and nothing else.
    expect(new Set(await installation.lines("passwords"))).toEqual(new Set([R]));
    expect(result.output).not.toContain(R);
    expect((await installation.read("restic")) ?? "").not.toContain(R);
    // restic's own talk is not shown.
    expect(result.output).not.toContain("this is restic prune");
    const status = await installation.lines("state/backup-prune-status");
    expect(status[0]).toMatch(/^pruned=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u);
    expect(status.slice(1)).toEqual(["kept=2", "removed=1", "incomplete=1"]);
    expect(await installation.mode("state/backup-prune-status")).toBe("600");
    // Its work directory (restic's cache and temporary packs) is gone.
    expect(await installation.exists("state/backup-prune/work")).toBe(false);
    // The prompts went to the terminal, and the screen was cleared once R was typed.
    const terminal = (await installation.read("terminal")) ?? "";
    expect(terminal).toContain("Type R, the data repository's recovery key, from record 1");
    expect(terminal).toContain("\u001b[3J");
    expect(terminal).toContain("type the instance's name (main)");
  });

  it("keeps everything the retention keeps, and prunes and checks even when nothing is removed", async () => {
    const installation = await configured(run(newest, "online"));
    const result = await prune(installation, [R, "main"]);
    expect(result.code, result.output).toBe(0);
    expect(await calls(installation)).toEqual([...listed, ...dumps(newest), "prune", "check"]);
    expect(await installation.lines("state/backup-prune-status")).toContain("removed=0");
  });

  it("asks for the recovery kit's code where the installation has one", async () => {
    const installation = await configured(run(newest, "online"));
    const recovery = path.join(installation.work, "etc", "backup", "recovery");
    await writeFile(recovery, `${await installation.read("etc/backup/recovery")}kit=1\n`);
    const result = await prune(installation, [kitGrouped(KIT), "main"]);
    expect(result.code, result.output).toBe(0);
    expect(new Set(await installation.lines("passwords"))).toEqual(new Set([kitKeys(KIT).data]));
    const terminal = (await installation.read("terminal")) ?? "";
    expect(terminal).toContain("Type the code from the recovery kit (8 groups of 4): ");
    expect(terminal).not.toContain("record 1");
    expect((await prune(installation, undefined)).output).toContain(
      "pruning is attended: it asks for the recovery kit's code, which is never kept on this host.",
    );
  });

  it("removes nothing unless the instance's name is typed", async () => {
    const installation = await configured(snapshots, twoDays);
    const result = await prune(installation, [R, "yes"]);
    expect(result.code).toBe(1);
    expect(result.output).toContain("not confirmed; nothing was removed.");
    expect(await calls(installation)).toEqual([...listed, ...dumps(newest, middle, oldest)]);
    expect(await installation.exists("state/backup-prune-status")).toBe(false);
    expect(await installation.exists("state/backup-prune/work")).toBe(false);
  });

  it("counts a run complete only when its manifest is whole and names its own snapshots: a newer broken run never takes the last good run's place", async () => {
    // One day kept: an older run whose manifest holds, and a newer one, fully tagged, whose manifest
    // names a snapshot that is missing, another part's, another run's, or is not whole.
    const oneDay = "keep-daily=1\nkeep-weekly=0\nkeep-monthly=0\nkeep-upgrade-days=365\n";
    const good = manifestJson(newest, "online");
    const own = "its manifest does not name this run's own snapshots";
    const damaged = "its manifest is damaged";
    const cases: [string, string, string][] = [
      ["a missing database snapshot", manifestJson(newest, "online", HEX("e")), own],
      [
        "its own files snapshot as the database",
        manifestJson(newest, "online", partId(newest, "files")),
        own,
      ],
      [
        "another run's database snapshot",
        manifestJson(newest, "online", partId(middle, "database")),
        own,
      ],
      [
        "another run's identifier",
        manifestJson(middle, "online"),
        "its manifest names another run",
      ],
      ["a cut-off manifest", good.slice(0, 200), damaged],
      ["not a manifest", "{}\n", damaged],
      // Its beginning, its end, and its run and snapshot identifiers as they should be; its middle not.
      ["a byte in the middle damaged", good.replace('"startedAt"', '"start\u0000dAt"'), damaged],
      ["a field of the wrong type", good.replace('"entries":12', '"entries":"12"'), damaged],
      ["a field missing", good.replace('"holds":["database.dump"],', ""), damaged],
      [
        "a field no backup writes",
        good.replace('"instance":"main",', '"instance":"main","x":1,'),
        damaged,
      ],
      [
        "a key given twice",
        good.replace('"kind":"online",', '"kind":"online","kind":"upgrade",'),
        damaged,
      ],
      ["another check", good.replace('"pg_restore --list"', '"pg_dump"'), damaged],
      ["no entries", good.replace('"entries":12', '"entries":0'), damaged],
      ["its parts in another order", reorderedParts(good), damaged],
      ["written otherwise", `${JSON.stringify(JSON.parse(good), null, 2)}\n`, damaged],
      ["two documents", `${good}${good}`, damaged],
      [
        "a quiesced run with no audit checkpoint field",
        good.replace('"kind":"online"', '"kind":"quiesced"'),
        damaged,
      ],
      [
        "a quiesced run's anchors in another place",
        manifestJson(newest, "quiesced")
          .replace(`"anchors":{"through":"42","snapshot":"${HEX("a")}"},`, "")
          .replace('"parts":[', `"anchors":{"through":"42","snapshot":"${HEX("a")}"},"parts":[`),
        damaged,
      ],
      [
        "a quiesced run's anchors not as the backup writes them",
        manifestJson(newest, "quiesced").replace('"through":"42"', '"through":42'),
        damaged,
      ],
    ];
    for (const [label, json, why] of cases) {
      const installation = await configured(
        [...run(newest, "online"), ...run(middle, "online")],
        oneDay,
      );
      await writeManifest(installation, partId(newest, "manifest"), json);
      const result = await prune(installation, [R, "main"]);
      expect(result.code, `${label}: ${result.output}`).toBe(0);
      expect(result.output, label).toContain(
        `keeps     1 complete run(s)\n            ${middle}  daily`,
      );
      expect(result.output, label).toContain(
        `removes   1 incomplete run(s), which are never a restore source\n            ${newest}  (${why})`,
      );
      expect(
        (await calls(installation)).filter((call) => call.startsWith("forget")),
        label,
      ).toEqual([
        `forget ${run(newest, "online")
          .map((snapshot) => snapshot.id)
          .join(" ")}`,
      ]);
    }
  });

  it("prunes a repository whose older runs were tagged before #143 beside today's runs, judging each by its own manifest", async () => {
    // Two days kept: today's newest run and the newer of two runs an earlier installer made.
    const installation = await configured(
      [
        ...run(newest, "online"),
        ...legacyRun(middle),
        ...legacyRun(oldest),
        ...run(broken, "online", ["database"]),
      ],
      twoDays,
    );
    const result = await prune(installation, [R, "main"]);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      `keeps     2 complete run(s)\n            ${newest}  daily\n            ${middle}  daily`,
    );
    expect(result.output).toContain(`removes   1 older complete run(s)\n            ${oldest}`);
    expect(await calls(installation)).toEqual([
      ...listed,
      ...dumps(newest, middle, oldest),
      `forget ${[...legacyRun(oldest).map((snapshot) => snapshot.id), partId(broken, "database")].join(" ")}`,
      "prune",
      "check",
    ]);

    // Such a run is complete only by its own whole online manifest, naming its own snapshots.
    const oneDay = "keep-daily=1\nkeep-weekly=0\nkeep-monthly=0\nkeep-upgrade-days=365\n";
    for (const [json, why] of [
      [
        manifestJson(middle, "quiesced"),
        "its tags are an online backup's, and its manifest is not",
      ],
      [
        manifestJson(middle, "online", partId(oldest, "database")),
        "its manifest does not name this run's own snapshots",
      ],
      [
        manifestJson(middle, "online").replace('"entries":12', '"entries":"12"'),
        "its manifest is damaged",
      ],
    ] as const) {
      const legacy = await configured([...legacyRun(middle), ...legacyRun(oldest)], oneDay);
      await writeManifest(legacy, partId(middle, "manifest"), json);
      const pruned = await prune(legacy, [R, "main"]);
      expect(pruned.code, pruned.output).toBe(0);
      expect(pruned.output, why).toContain(
        `keeps     1 complete run(s)\n            ${oldest}  daily`,
      );
      expect(pruned.output, why).toContain(`            ${middle}  (${why})`);
    }
  });

  it("never prunes a repository with no complete run, which would leave nothing to restore from", async () => {
    const installation = await configured([
      ...run(newest, "online"),
      ...run(middle, "online", ["database"]),
    ]);
    await writeManifest(installation, partId(newest, "manifest"), "{}\n");
    const result = await prune(installation, [R, "main"]);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "no run in the data repository is complete, so it holds nothing to restore from; nothing was pruned. Run a backup first.",
    );
    expect(await calls(installation)).toEqual([...listed, ...dumps(newest)]);
    expect((await installation.read("terminal")) ?? "").not.toContain("type the instance's name");
  });

  it("takes a run's kind from its manifest, and counts a run with two manifests incomplete", async () => {
    const oneDay = "keep-daily=1\nkeep-weekly=0\nkeep-monthly=0\nkeep-upgrade-days=365\n";
    // Tagged online, but its manifest says it is an upgrade's restore point: kept as one.
    let installation = await configured(
      [...run(newest, "online"), ...run(middle, "online")],
      oneDay,
    );
    await writeManifest(installation, partId(middle, "manifest"), manifestJson(middle, "upgrade"));
    let result = await prune(installation, [R, "main"]);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`            ${middle}  upgrade`);
    // A second manifest snapshot for the newer run.
    const second = { id: HEX("6"), tags: runTags(newest, "manifest", "online") };
    installation = await configured(
      [...run(newest, "online"), second, ...run(middle, "online")],
      oneDay,
    );
    result = await prune(installation, [R, "main"]);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`            ${newest}  (it has more than one manifest)`);
    expect(result.output).toContain(`keeps     1 complete run(s)\n            ${middle}  daily`);
  });

  it("removes nothing when a manifest or the listing cannot be read", async () => {
    let installation = await configured(snapshots, twoDays);
    await rm(path.join(installation.work, "manifests", partId(middle, "manifest")));
    let result = await prune(installation, [R, "main"]);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `the manifest of run ${middle} could not be read; nothing was pruned.`,
    );
    expect(await calls(installation)).toEqual([...listed, ...dumps(newest, middle)]);
    expect(await installation.exists("terminal")).toBe(true);
    expect((await installation.read("terminal")) ?? "").not.toContain("type the instance's name");

    // Not one JSON array of this computer's whole snapshots, each with its run tags as a backup writes
    // them: some with the brackets and the count of identifiers a text match would look for intact.
    const whole = snapshotsJson(snapshots);
    const first = JSON.parse(whole) as Record<string, unknown>[];
    const changed = (change: (entry: Record<string, unknown>) => void) =>
      JSON.stringify(
        first.map((entry, index) => {
          const copy = { ...entry };
          if (index === 0) change(copy);
          return copy;
        }),
      );
    const listings: [string, string][] = [
      ["cut off", whole.slice(0, -1)],
      ["an identifier missing", whole.replace(/"id":"[0-9a-f]+",/u, "")],
      ["a stray comma in the middle", whole.replace('","paths":', '",,"paths":')],
      ["an identifier cut short", changed((entry) => (entry.id = String(entry.id).slice(1)))],
      [
        "an identifier not hexadecimal",
        changed((entry) => (entry.id = `X${String(entry.id).slice(1)}`)),
      ],
      ["a snapshot listed twice", JSON.stringify([...first, first[0]])],
      ["another computer's snapshot", changed((entry) => (entry.hostname = "office"))],
      [
        "tags that are not a list",
        changed((entry) => (entry.tags = (entry.tags as string[]).join(","))),
      ],
      [
        "a run tag given twice",
        changed((entry) => (entry.tags = [...(entry.tags as string[]), `ekklesia-run=${middle}`])),
      ],
      [
        "a run tag missing its part",
        changed((entry) => (entry.tags = (entry.tags as string[]).slice(0, 1))),
      ],
      [
        "a run tag not as a backup writes it",
        changed(
          (entry) =>
            (entry.tags = [
              "ekklesia-run=yesterday",
              "ekklesia-part=database",
              "ekklesia-kind=online",
            ]),
        ),
      ],
      ["an object, not an array", `{"snapshots":${whole}}`],
      ["a snapshot that is not an object", JSON.stringify([...first, '{"time":1}'])],
      ["nothing at all", ""],
    ];
    for (const [label, listing] of listings) {
      installation = await configured(snapshots, twoDays);
      await writeFile(path.join(installation.work, "snapshots.json"), listing);
      result = await prune(installation, [R, "main"]);
      expect(result.code, label).toBe(1);
      expect(result.output, label).toContain(
        "the data repository's snapshots could not be read whole; nothing was pruned.",
      );
      expect(await calls(installation), label).toEqual(listed);
    }
  });

  it("removes only stale locks, and a live one removes nothing (another computer may be restoring from it)", async () => {
    const installation = await configured(snapshots, twoDays);
    await writeFile(path.join(installation.work, "locks"), `${HEX("4")}\n`);
    const result = await prune(installation, [R, "main"]);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the data repository is locked by another restic (a restore or a check, perhaps from another computer), or by one stopped less than 30 minutes ago; nothing was pruned.",
    );
    // `unlock` without --remove-all, which would take a live lock too.
    expect(await calls(installation)).toEqual(["key list --json", "unlock", "list locks"]);
    expect(await installation.exists("state/backup-prune-status")).toBe(false);
    expect(await installation.exists("state/backup-prune/work")).toBe(false);
  });

  it("removes nothing when restic refuses to forget, as it does for a lock taken after the plan", async () => {
    const installation = await configured(snapshots, twoDays);
    const result = await prune(installation, [R, "main"], "FAIL=forget");
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "restic could not remove the runs' snapshots; run the prune again.",
    );
    expect((await calls(installation)).at(-1)).toMatch(/^forget /u);
    expect(await installation.exists("state/backup-prune-status")).toBe(false);
  });

  it("refuses a key that does not open the repository, and one that opens it but is not the recorded R", async () => {
    for (const [typed, message] of [
      [
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "R does not open the data repository on the share",
      ],
      [
        OTHER,
        "the key typed opens the data repository, but it is not R as this installation recorded it",
      ],
    ] as const) {
      const installation = await configured(snapshots, twoDays);
      const result = await prune(installation, [typed, "main"]);
      expect(result.code).toBe(1);
      expect(result.output).toContain(message);
      expect(result.output).toContain("nothing was pruned");
      expect(await calls(installation)).toEqual(["key list --json"]);
      expect(result.output).not.toContain(typed);
    }
  });

  it("is attended: it never asks for R without an operator at a terminal, or with shell tracing on", async () => {
    let installation = await configured(snapshots, twoDays);
    let result = await prune(installation, undefined);
    expect(result.code).toBe(1);
    expect(result.output).toContain("pruning is attended");
    expect(await installation.exists("restic")).toBe(false);

    installation = await configured(snapshots, twoDays);
    result = await prune(installation, [R, "main"], "set -x");
    expect(result.code).toBe(1);
    expect(result.output).toContain("pruning never runs with shell tracing on");
    expect(await installation.exists("restic")).toBe(false);
  });

  it("refuses before asking when the share is not encrypted, the repository is missing, or the retention is damaged", async () => {
    const cases: [string, string, string][] = [
      [
        "",
        "check_backup_transport() { printf plain; }",
        "the backup share is not mounted with encryption required",
      ],
      // Another computer's name: its repository is not there.
      ["computer=office", "", "the data repository is not on the share where it was made"],
      ["keep-daily=0", "", "the retention in the backup schedule"],
    ];
    for (const [change, settings, message] of cases) {
      const installation = await configured(
        snapshots,
        change.startsWith("keep-") ? `${change}\n` : undefined,
      );
      if (change.startsWith("computer=")) {
        await writeFile(path.join(installation.work, "etc/backup/repositories"), `${change}\n`);
      }
      const result = await prune(installation, [R, "main"], settings);
      expect(result.code).toBe(1);
      expect(result.output).toContain(message);
      expect(await installation.exists("terminal")).toBe(false);
      expect(await installation.exists("restic")).toBe(false);
    }
  });

  it("reads a schedule written before retention was in it with the defaults", async () => {
    const installation = await configured(run(newest, "online"), "");
    const result = await prune(installation, [R, "main"]);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "the newest complete run of each of the latest 14 days, 8 weeks and 12 months that have one, and every upgrade's restore point for 365 days",
    );
  });

  it("records nothing as pruned when restic's prune or check fails, and still removes its work directory", async () => {
    for (const failing of ["prune", "check"]) {
      const installation = await configured(snapshots, twoDays);
      const result = await prune(installation, [R, "main"], `FAIL=${failing}`);
      expect(result.code).toBe(1);
      expect(result.output).toContain(
        failing === "prune"
          ? "restic's prune did not complete; run the prune again."
          : "restic check found the data repository damaged after the prune.",
      );
      expect(await installation.exists("state/backup-prune-status")).toBe(false);
      expect(await installation.exists("state/backup-prune/work")).toBe(false);
    }
  });

  it("shows the retention and the last prune in status", async () => {
    const installation = await configured([], twoDays);
    let result = await installation.run(
      "retention_shown BACKUP_KEEP_DAILY; echo; retention_shown BACKUP_KEEP_MONTHLY; echo; backup_prune_lines",
    );
    expect(result.output).toBe("2\n0\n  last prune          never\n");
    await writeFile(
      path.join(installation.work, "state", "backup-prune-status"),
      "pruned=2026-12-07T10:00:00Z\nkept=2\nremoved=1\nincomplete=1\n",
    );
    result = await installation.run("backup_prune_lines");
    expect(result.output).toBe(
      "  last prune          2026-12-07T10:00:00Z: kept 2 complete run(s), removed 1 older and 1 incomplete\n",
    );
  });
});
