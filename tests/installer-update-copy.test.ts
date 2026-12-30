import { chmod, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  INSTALLATION,
  Installation,
  removeScratch,
  repositoryRoot,
} from "./backup-test-support.js";

/**
 * The local copy an update can go back to (ADR 0152 §7), each of the installer's own functions run with
 * Docker stubbed: what is copied and what never is; the journal naming the copy before it is begun and
 * calling it good only once it was compared; which database counts after an interruption, by the
 * journal's step alone; the configuration and records put back exactly, with what is unchanged left
 * alone; a copy that isn't what it was never put back; and only the copy the journal names removed. The
 * same functions with a real PostgreSQL, real volumes and power cuts: scripts/test-update-power-cuts.sh.
 */

afterAll(removeScratch);

const LIVE = "ekklesia-main_postgres-data";
const DIGEST = "a".repeat(64);
const CLUSTER = "7724950627601735725 1 0/29E4800";
const CONTROL = [
  "pg_control version number:            1800",
  "Database system identifier:           7724950627601735725",
  "Database cluster state:               shut down",
  "Latest checkpoint location:           0/29E4800",
  "Latest checkpoint's TimeLineID:       1",
];

/** Docker's volumes are files named after them; every action on one is recorded in $WORK/calls. */
const SETUP = [
  'mkdir -p "$state_directory/logs"',
  'install() { local a=(); while (($#)); do case "$1" in -o | -g) shift 2 ;; *) a+=("$1"); shift ;; esac; done; command install "${a[@]}"; }',
  'call() { printf "%s\\n" "$*" >>"$WORK/calls"; }',
  'compose() { call "COMPOSE $*$([[ -z "$(recorded_upgrade began)" ]] || echo " (began)")"; }',
  "writer_state() { echo stopped; }",
  'volume_exists() { [[ -f "$WORK/volume-$1" ]]; }',
  'docker() { case "$1 ${2-}" in',
  '  "volume create") call "CREATE ${*: -1}"; : >"$WORK/volume-${*: -1}" ;;',
  '  "volume rm") call "REMOVE $3"; rm "$WORK/volume-$3" ;;',
  "  esac; }",
  'in_place_volume_shell() { cat "$WORK/control"; }',
  `in_place_volume_digest() { cat "$WORK/digest-$1" 2>/dev/null || echo ${DIGEST}; }`,
  `in_place_volume_copy() { call "COPY $1 $2 (step=$(recorded_upgrade step))"; volume_copied=${DIGEST}; }`,
  'in_place_volume_empty() { call "EMPTY $1 (step=$(recorded_upgrade step))"; }',
].join("\n");

async function installation(step: string, more: readonly string[] = []): Promise<Installation> {
  const made = await Installation.create();
  const at = (file: string) => path.join(made.work, file);
  await writeFile(
    at("state/upgrade"),
    `${["from=0.2.15", "to=0.2.16", `step=${step}`, ...more].join("\n")}\n`,
  );
  await writeFile(at(`volume-${LIVE}`), "");
  await writeFile(at("control"), `${CONTROL.join("\n")}\n`);
  await mkdir(at("etc/env"));
  await writeFile(at("etc/composition"), "version=0.2.15\n");
  await writeFile(at("etc/env/ekklesia.env"), "PASSWORD=old\n");
  await chmod(at("etc/env/ekklesia.env"), 0o600);
  await symlink("env/ekklesia.env", at("etc/link"));
  await mkdir(at("state/steps"), { recursive: true });
  await writeFile(at("state/steps/migrations"), "inputs=old\n");
  await writeFile(at("state/history"), "upgrade earlier\n");
  await mkdir(at("state/modules/example"), { recursive: true });
  await writeFile(at("state/modules/example/bundle.js"), "old\n");
  await writeFile(at("state/claims"), "generation=4\n");
  return made;
}

/** What the update's new release changes, in every way there is to change it. */
async function change(made: Installation): Promise<void> {
  const at = (file: string) => path.join(made.work, file);
  await writeFile(at("etc/composition"), "version=0.2.16\n");
  await writeFile(at("etc/env/ekklesia.env"), "PASSWORD=new\n");
  await chmod(at("etc/env"), 0o700);
  await rm(at("etc/link"));
  await mkdir(at("etc/link"));
  await writeFile(at("etc/link/inside"), "a directory where a link was\n");
  await writeFile(at("etc/.of-the-new-release"), "new\n");
  await rm(at("state/steps"), { recursive: true });
  await writeFile(at("state/steps"), "a file where a directory was\n");
  await rm(at("state/history"));
  await mkdir(at("state/nobody-knows-this-name"));
  // Not the update's: the server's place among others, which goes on meanwhile.
  await writeFile(at("state/claims"), "generation=5\n");
}

const settings = (made: Installation) =>
  made.run(`${SETUP}\nupdate_settings_digest "$etc_directory" "$state_directory"`);

describe("what an update copies (ADR 0152 §7)", () => {
  /**
   * Every name the installer uses under <STATE_ROOT>/<instance>. A new one goes back with an update that is
   * undone unless UPDATE_STAYS says otherwise, so it has to be put on one side here on purpose: does it say
   * what this release had installed, or something that goes on whatever becomes of the update?
   */
  const GOES_BACK = [
    "anchors-readback",
    "anchors-status",
    "audit",
    "audit.part",
    "backup-check-status",
    "backup-keys-status",
    "backup-prune-status",
    "backup-share-left",
    "backup-transport",
    "certificates.failure",
    "fenced",
    "history",
    "in-place",
    "installation.json",
    "mail",
    "module-access",
    "module-change",
    "module-change.journal",
    "modules",
    "modules.replaced-",
    "move",
    "release-verification",
    "report",
    "restore",
    "restore-anchors",
    "restore-check",
    "restore-key",
    "restore-owner",
    "restore-sessions",
    "restore-suspect",
    "restore-suspect-key.pem.pub",
    "rotate",
    "steps",
    "storage-encryption.inspection",
    "storage-encryption.pending",
  ];

  it("has a side for every name the installer uses in an instance's state directory", async () => {
    const installer = await readFile(
      path.join(repositoryRoot, "deploy", "ekklesia-install"),
      "utf8",
    );
    const names = new Set<string>();
    for (const [, name] of installer.matchAll(
      /(?:\$state_directory|\$\{state_directory(?::\?)?\})"?\/([a-z][\w.-]*)/gu,
    )) {
      names.add(name as string);
    }
    for (const [, format] of installer.matchAll(
      /printf '%s\/([a-z][^'/]*)[^']*' "\$state_directory"/gu,
    )) {
      names.add((format as string).replace(/%s.*$/u, ""));
    }
    const { output } = await (await Installation.create()).run(
      `printf '%s\\n' "\${UPDATE_STAYS[@]}"`,
    );
    const stays = output.trim().split("\n");
    expect(stays.filter((name) => GOES_BACK.includes(name))).toEqual([]);
    expect([...names].filter((name) => !stays.includes(name)).sort()).toEqual(GOES_BACK);
    // Nothing is left on the list that the installer no longer has.
    expect(stays.filter((name) => !names.has(name))).toEqual([]);
  });

  it("compares names, types, owners, modes, links and bytes, but not a directory's size, which an exact copy can differ in", async () => {
    const made = await Installation.create();
    const { code, output } = await made.run(
      [
        'cd "$WORK"; for tree in one two; do mkdir -p $tree/sub; echo words >$tree/sub/file; ln -s sub/file $tree/link; done',
        // On ext4 a directory that held many entries stays large.
        "for ((n = 0; n < 600; n++)); do : >one/sub/a-rather-long-name-for-a-file-$n; done; rm one/sub/a-rather-*",
        'same() { [[ "$(tree_digest one)" == "$(tree_digest two)" ]] && echo same || echo different; }',
        "same",
        "echo Words >two/sub/file; same; echo words >two/sub/file; same",
        "chmod 750 two/sub; same; chmod 750 one/sub; same",
        "ln -sfn sub two/link; same; ln -sfn sub/file two/link; same",
        "mkdir two/more; same",
        "tree_digest nowhere 2>/dev/null || echo unreadable",
      ].join("\n"),
    );
    expect(code, output).toBe(0);
    expect(output.trim().split("\n")).toEqual([
      "same",
      "different",
      "same",
      "different",
      "same",
      "different",
      "same",
      "different",
      "unreadable",
    ]);
  });
});

describe("making the copy", () => {
  it("names it in the journal before it is begun, and calls it good last, with what it was compared by", async () => {
    const made = await installation("restore-point");
    const { code, output } = await made.run(`${SETUP}\nupdate_copy_make`);
    expect(code, output).toBe(0);
    const journal = await made.lines("state/upgrade");
    const copy = journal.find((line) => line.startsWith("copy="))?.slice("copy=".length);
    expect(copy).toMatch(/^[0-9a-f]{8}$/u);
    expect(await made.lines("calls")).toEqual([
      "COMPOSE run --rm --no-deps -T migrate node core/dist/cli/kept-session.js take",
      // The mark is made while PostgreSQL still runs, and last before it stops.
      "COMPOSE stop --timeout 300 postgres (began)",
      `CREATE ${LIVE}-before-${copy}`,
      `COPY ${LIVE} ${LIVE}-before-${copy} (step=copying)`,
    ]);
    expect(journal).toContain("step=trial");
    expect(journal).toContain(`copy-database=${DIGEST}`);
    expect(journal).toContain(`copy-cluster=${CLUSTER}`);
    expect(journal).toContain(`copy-settings=${(await settings(made)).output.trim()}`);
    expect(await made.mode("state/upgrade-copy")).toBe("700");
    expect(await made.read("state/upgrade-copy/etc/env/ekklesia.env")).toBe("PASSWORD=old\n");
    expect(await made.read("state/upgrade-copy/state/history")).toBe("upgrade earlier\n");
    for (const file of ["claims", "upgrade", "logs"]) {
      expect(await made.exists(`state/upgrade-copy/state/${file}`), file).toBe(false);
    }
  });

  it.each([
    ["PostgreSQL still runs", "writer_state() { echo running; }", "could not be stopped"],
    [
      "PostgreSQL didn't shut down cleanly",
      'sed -i "s/shut down/in production/" "$WORK/control"',
      "did not shut down cleanly",
    ],
    [
      "the volume's copy differs",
      "in_place_volume_copy() { return 1; }",
      "could not be copied whole",
    ],
    [
      "the settings' copy differs",
      'sync() { [[ "$*" != "--file-system "* ]] || echo late >>"$etc_directory/composition"; }',
      "is not what it was copied from",
    ],
    [
      "another's container has the volume",
      "docker() { [[ $1 == ps ]] && echo abc; }",
      "could not be removed",
    ],
    ["the volume is gone", `rm "$WORK/volume-${LIVE}"`, "is gone"],
  ])("never calls it good when %s", async (_, stub, words) => {
    const made = await installation("restore-point");
    const { code, output } = await made.run(`${SETUP}\n${stub}\nupdate_copy_make`);
    expect(code).toBe(1);
    expect(output).toContain(words);
    const journal = await made.lines("state/upgrade");
    expect(journal).not.toContain("step=trial");
    expect(journal.some((line) => line.startsWith("copy-database="))).toBe(false);
  });

  it("removes the unfinished copy its journal names before it makes another, and no other", async () => {
    const made = await installation("copying", ["copy=0a1b2c3d"]);
    await writeFile(path.join(made.work, `volume-${LIVE}-before-0a1b2c3d`), "");
    await writeFile(path.join(made.work, `volume-${LIVE}-before-99999999`), "");
    const { code, output } = await made.run(`${SETUP}\nupdate_copy_make`);
    expect(code, output).toBe(0);
    expect((await made.lines("calls"))[0]).toBe(`REMOVE ${LIVE}-before-0a1b2c3d`);
    expect(await made.exists(`volume-${LIVE}-before-99999999`)).toBe(true);
  });
});

describe("going back", () => {
  it("puts the configuration and the records back exactly, and leaves alone what is unchanged and what isn't the update's", async () => {
    const made = await installation("restore-point");
    const before = (await settings(made)).output;
    expect((await made.run(`${SETUP}\nupdate_copy_make`)).code).toBe(0);
    const module = await stat(path.join(made.work, "state/modules/example/bundle.js"));
    await change(made);
    expect((await settings(made)).output).not.toBe(before);
    await rm(path.join(made.work, "calls"));
    const { code, output } = await made.run(`${SETUP}\nupdate_go_back`);
    expect(code, output).toBe(0);
    expect((await settings(made)).output).toBe(before);
    expect(await made.read("etc/env/ekklesia.env")).toBe("PASSWORD=old\n");
    expect(await made.mode("etc/env/ekklesia.env")).toBe("600");
    expect(await made.exists("etc/.of-the-new-release")).toBe(false);
    expect(await made.exists("state/nobody-knows-this-name")).toBe(false);
    expect(await made.read("state/claims")).toBe("generation=5\n");
    // Something that runs may have a file open or mounted, so one that is the same stays the same file.
    expect((await stat(path.join(made.work, "state/modules/example/bundle.js"))).ino).toBe(
      module.ino,
    );
    const copy = (await made.read("state/upgrade"))?.match(/^copy=(.*)$/mu)?.[1];
    expect(await made.lines("calls")).toEqual([
      `EMPTY ${LIVE} (step=undoing)`,
      `COPY ${LIVE}-before-${copy} ${LIVE} (step=undoing)`,
    ]);
    expect(await made.lines("state/upgrade")).toContain("step=restored");
    // The copy stays until what runs from it was checked.
    expect(await made.exists(`volume-${LIVE}-before-${copy}`)).toBe(true);
  });

  it("begins again from the start when putting back was cut off, and does nothing twice once it is done", async () => {
    const made = await installation("restore-point");
    const before = (await settings(made)).output;
    expect((await made.run(`${SETUP}\nupdate_copy_make`)).code).toBe(0);
    await change(made);
    const cut = await made.run(
      `${SETUP}\nupdate_settings_put_back() { update_put_back "$1" "$2"; return 1; }\nupdate_go_back`,
    );
    expect(cut.code).toBe(1);
    expect(await made.lines("state/upgrade")).toContain("step=undoing");
    expect((await made.run(`${SETUP}\nupdate_go_back`)).code).toBe(0);
    expect((await settings(made)).output).toBe(before);
    await rm(path.join(made.work, "calls"));
    expect((await made.run(`${SETUP}\nupdate_go_back`)).code).toBe(0);
    expect(await made.exists("calls")).toBe(false);
  });

  it("never reads a copy the journal doesn't call good: the original counts, and the unfinished copy goes", async () => {
    const made = await installation("copying", ["copy=0a1b2c3d"]);
    await writeFile(path.join(made.work, `volume-${LIVE}-before-0a1b2c3d`), "");
    await mkdir(path.join(made.work, "state/upgrade-copy/etc"), { recursive: true });
    await writeFile(path.join(made.work, "state/upgrade-copy/etc/composition"), "looks complete\n");
    const before = (await settings(made)).output;
    const { code, output } = await made.run(`${SETUP}\nupdate_go_back`);
    expect(code, output).toBe(0);
    expect(await made.lines("calls")).toEqual([`REMOVE ${LIVE}-before-0a1b2c3d`]);
    expect((await settings(made)).output).toBe(before);
    expect(await made.exists("state/upgrade-copy")).toBe(false);
  });

  it.each([
    [
      "the database's",
      'echo other >"$WORK/digest-$(update_copy_volume)"',
      "the copy of the database",
    ],
    [
      "the settings'",
      'echo other >"$(update_copy_directory)/etc/composition"',
      "the copy of the configuration and records",
    ],
  ])("empties nothing when %s copy isn't what it was", async (_, damage, words) => {
    const made = await installation("restore-point");
    expect((await made.run(`${SETUP}\nupdate_copy_make`)).code).toBe(0);
    await change(made);
    const changed = (await settings(made)).output;
    await rm(path.join(made.work, "calls"));
    const { code, output } = await made.run(`${SETUP}\n${damage}\nupdate_go_back`);
    expect(code).toBe(1);
    expect(output).toContain(words);
    expect(output).toContain("nothing was put back");
    expect(await made.exists("calls")).toBe(false);
    expect((await settings(made)).output).toBe(changed);
  });

  it("refuses once the update is decided", async () => {
    const made = await installation("decided", ["copy=0a1b2c3d"]);
    const { code, output } = await made.run(`${SETUP}\nupdate_go_back`);
    expect(code).toBe(1);
    expect(output).toContain("does not say that an update is on trial");
    expect(await made.exists("calls")).toBe(false);
  });
});

describe("the volume's other users, and room for the copy", () => {
  it("removes what this installation left on a volume, and refuses to go on with another's", async () => {
    const containers = (labels: string) =>
      [
        SETUP,
        'docker() { case "$1" in',
        '  ps) [[ -f "$WORK/removed" ]] || echo 0123456789abcdef ;;',
        `  inspect) echo ${JSON.stringify(labels)} ;;`,
        '  rm) call "$*"; : >"$WORK/removed" ;;',
        "  esac; }",
        `update_volume_free ${LIVE} && echo free || echo used`,
      ].join("\n");
    // The installation's own service, and a copy that a killed run of the installer left running.
    for (const labels of ["ekklesia-main ", " main"]) {
      const made = await Installation.create();
      expect((await made.run(containers(labels))).output.trim()).toBe("free");
      expect(await made.lines("calls")).toEqual(["rm --force 0123456789abcdef"]);
    }
    const made = await Installation.create();
    const { output } = await made.run(containers("ekklesia-other other"));
    expect(output).toContain("which is not this installation's");
    expect(output.trim().endsWith("used")).toBe(true);
    expect(await made.exists("calls")).toBe(false);
  });

  it("wants room for the copy, for as much again that the update may add, and some to spare", async () => {
    const made = await installation("restore-point");
    const room = async (free: number) =>
      made.run(
        `${SETUP}\nvolume_room() { echo "5242880 ${free}"; }\ndu() { echo "1024 x"; }\nupdate_copy_room && echo room`,
      );
    expect((await room(2 * 5242880 + 1024 + 1048576)).output.trim()).toBe("room");
    const short = await room(5242880);
    expect(short.code).toBe(1);
    expect(short.output).toBe(
      "the filesystem Docker keeps its volumes on has 5.0 GiB free, and an update keeps a copy of the database (5.0 GiB) there while it can still be undone: free 6.0 GiB there",
    );
  });

  it("labels the copy as the installation's, so discarding the installation removes it too", async () => {
    const made = await installation("restore-point");
    const { code } = await made.run(
      `${SETUP}\ndocker() { [[ "$1 $2" != "volume create" ]] || printf '%s\\n' "$*" >>"$WORK/created"; }\nupdate_copy_make`,
    );
    expect(code).toBe(0);
    expect((await made.lines("created"))[0]).toContain(
      `--label com.docker.compose.project=ekklesia-main --label org.ekklesia.install.id=${INSTALLATION} --label org.ekklesia.install.instance=main`,
    );
  });
});
