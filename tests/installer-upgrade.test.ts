import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  INSTALLATION,
  Installation,
  removeScratch,
  repositoryRoot,
  SHARE,
} from "./backup-test-support.js";

/**
 * `ekklesia-install upgrade --plan` (ADR 0102 §5, slice S9-1): run by the installed release's own
 * installer, it checks the installation (the installed release's Doctor first), finds the target
 * (the newest release, or --to's), verifies it with the installation's kept verifier, clones its tag
 * where nothing runs it, and says in plain words what the upgrade will do, changing nothing. GitHub is
 * a local Git repository ($WORK/origin) whose tags are the releases; the release checks stand in for
 * the pinned verifier, and log what they were asked ($WORK/contacted).
 *
 * `ekklesia-install upgrade` itself (slice S9-2), below: once the operator confirms the plan, its
 * journal, the target kept, the restore point and the hand-over to the target's installer; that
 * installer's install run of the target, switched to its image and record; and every run that goes on
 * with an upgrade that stopped. The restore point's own tests are in installer-backup-quiesced.test.ts.
 */

afterAll(removeScratch);

const INSTALLED = "1".repeat(40);
const BASE = "b".repeat(40);
const REPOSITORY = "https://github.com/ZayinSoftware/Ekklesia";
/** The target's image, beside the installed one's (ekklesia-main:release-<id>). */
const TAG = `ekklesia-main:release-${INSTALLATION.slice(0, 8)}-upgrade`;
/** The target's own check of the modules: closed off, with nothing of the installation. */
const LOOKED_AT_MODULES = `docker run --rm --network none --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m --cap-drop ALL --security-opt no-new-privileges -e EKKLESIA_MODULES_DIR=/modules -v state/modules:/modules:ro --entrypoint node ${TAG} core/dist/cli/validate-modules.js`;

/** The installation: release 0.9.0 recorded, every step done, its saved answers and installer. */
const SETUP = [
  `INSTALLED=${INSTALLED} BASE=${BASE}`,
  'composition() { printf "kind=release\\nrevision=%s\\nversion=%s\\nmanifest-sha256=%s\\nrepository=%s\\ninstalled-as-prerelease=false\\n" "$INSTALLED" "${1:-0.9.0}" "$(printf %064d 0)" "' +
    REPOSITORY +
    '" >"$WORK/etc/composition"; }',
  "composition",
  'mkdir -p "$WORK/state/steps" "$WORK/state/modules"',
  'for step in "${STEPS[@]}"; do [[ "$step" == publish ]] || echo inputs=x >"$WORK/state/steps/$step"; done',
  'printf "INSTANCE=main\\nETC_ROOT=%s\\nSTATE_ROOT=%s\\nHOSTNAME=ekklesia.example.org\\nRELEASE_CA_FILE=%s\\n" "$WORK" "$WORK/state-root" "$WORK/ca.pem" >"$WORK/etc/answers"',
  'echo "-----BEGIN CERTIFICATE-----" >"$WORK/ca.pem"',
  'echo "installer=/srv/ekklesia-0.9.0/deploy/ekklesia-install" >"$WORK/etc/installed-with"',
  // As resolve_instance leaves them.
  'answers[INSTANCE]=main; answers[ETC_ROOT]="$WORK"; answers[STATE_ROOT]="$WORK/state-root"',
  // The release repository: a commit and tag per version, each stating its version.
  "release() {",
  '  mkdir -p "$WORK/origin"; git -C "$WORK/origin" init -q 2>/dev/null || true',
  // Made once: a later run of the same installation finds it made.
  '  ! git -C "$WORK/origin" rev-parse -q --verify "refs/tags/v$1" >/dev/null || return 0',
  '  printf \'{\\n  "name": "ekklesia",\\n  "version": "%s"\\n}\\n\' "${2:-$1}" >"$WORK/origin/package.json"',
  // Its installer too, which an upgrade keeps and hands over to (slice S9-2).
  '  mkdir -p "$WORK/origin/deploy"; printf "#!/usr/bin/env bash\\necho release %s\\n" "$1" >"$WORK/origin/deploy/ekklesia-install"',
  '  git -C "$WORK/origin" add package.json deploy/ekklesia-install',
  '  git -C "$WORK/origin" -c user.name=t -c user.email=t@example.org commit -q --allow-empty -m "$1"',
  '  git -C "$WORK/origin" tag "v$1"',
  "}",
  'tag_commit() { git -C "$WORK/origin" rev-parse "refs/tags/v$1^{commit}"; }',
  'contacted() { printf "%s\\n" "$*" >>"$WORK/contacted"; }',
  "release_git() {",
  "  shift",
  '  contacted "git $1"',
  '  case "$1" in',
  '  ls-remote) git ls-remote --tags --refs "$WORK/origin" "refs/tags/v*"; cat "$WORK/other-tags" 2>/dev/null || true ;;',
  '  clone) [[ ! -f "$WORK/moved" ]] || git -C "$WORK/origin" tag -f "$6" "$(cat "$WORK/moved")" >/dev/null',
  '    git clone --quiet --no-checkout --single-branch --branch "$6" "$WORK/origin" "$8" 2>/dev/null ;;',
  "  esac",
  "}",
  'release_refs() { contacted "refs $2"; local c; c="$(tag_commit "${2#v}")"; echo "$c $c"; }',
  "release_check() {",
  '  contacted "check $2 verify_only=$verify_only verify_target=$verify_target"',
  '  if [[ -f "$WORK/refuse" ]]; then checked="$(cat "$WORK/refuse")"; return 1; fi',
  `  checked="$(printf "authorization=verified\\nversion=%s\\ncommit=%s\\nprerelease=%s\\nmanifest-sha256=%s\\nbase=${BASE}\\nrepository=ZayinSoftware/Ekklesia\\nrun=42" "$2" "$(tag_commit "$2")" "$(cat "$WORK/prerelease" 2>/dev/null || echo false)" "$(printf %064d 1)")"`,
  "}",
  'release_history() { contacted "history $3"; }',
  // Compose, with the image it was given: the installed release's Doctor ($WORK/doctor's report,
  // exiting $WORK/doctor-status), and the target's module check and migration plan ($WORK/modules
  // and $WORK/migrations, exiting $WORK/<name>-status).
  "compose() {",
  '  contacted "compose ${EKKLESIA_IMAGE:+image=$EKKLESIA_IMAGE }$*"',
  '  local name=doctor; case "$*" in *"-T migrations") name=migrations ;; esac',
  '  said "$name"',
  "}",
  'said() { cat "$WORK/$1" 2>/dev/null || true; return "$(cat "$WORK/$1-status" 2>/dev/null || echo 0)"; }',
  'printf "Module validation passed (1 module installed).\\n" >"$WORK/modules"',
  'printf "Migration plan (24 applied, 1 pending, 0 approval-blocked):\\n- [applied] core:0023-earlier sha256=aa\\n- [pending] core:0024-next sha256=bb\\nInformational only: this plan is read-only.\\n" >"$WORK/migrations"',
  // Images by tag ($WORK/images/<tag>: their installation, build kind, version and commit labels),
  // and the build, from the clone it is given, of the commit verified.
  "docker() {",
  '  local file="$WORK/images/${!#}"',
  // The target's check of the modules, closed off.
  '  if [[ "$*" == *" core/dist/cli/validate-modules.js" ]]; then contacted "docker ${*//"$WORK/"/}"; said modules; return; fi',
  '  case "$1 ${2-}" in',
  // Docker answers: the run asks which images it is without, and which its containers have.
  '  "version " | "ps --all" | "volume ls") ;;',
  '  "image inspect") [[ -f "$file" ]] || return 1; [[ "$*" == *org.ekklesia.build* ]] && cat "$file" || cut -d " " -f 1 "$file" ;;',
  '  "image rm") contacted "image rm $3"; [[ ! -f "$WORK/image-rm-fails" ]] && rm -f "$file" ;;',
  // Object storage's volume, measured: $WORK/objects KiB (2048 unless it says), the arguments kept.
  '  "run --rm") [[ "${*: -2}" == "-sk /volume" ]] || { contacted "docker $*"; return 1; }',
  '    echo "$*" >"$WORK/measured"; [[ "$(cat "$WORK/objects" 2>/dev/null)" != fails ]] || return 1',
  '    printf "%s\\t/volume\\n" "$(cat "$WORK/objects" 2>/dev/null || echo 2048)" ;;',
  '  *) contacted "docker $*"; return 1 ;;',
  "  esac",
  "}",
  "build_composition_image() {",
  '  contacted "build ${1/#"$release_work"/WORK} $2 ${3/#"$release_work"/WORK} ${4#"$WORK/"} from $(git -C "$1" rev-parse HEAD) as $source_revision"',
  '  [[ ! -f "$WORK/build-fails" ]] || die "the image could not be built."',
  '  mkdir -p "$WORK/images"; echo "$install_id release ${WRONG_VERSION:-$release_version} $source_revision" >"$WORK/images/$2"',
  "}",
  'verify_backup_service() { contacted "backup service ${answers[BACKUP_SHARE]}"; return "$(cat "$WORK/backup-status" 2>/dev/null || echo 0)"; }',
  // restic in the backup service's client, for verify_backup_repositories (which is real): each
  // repository opens as recorded, unless $WORK/repository-<name> says it is missing (restic's 10),
  // that this host's key doesn't open it (12), or that it is another one.
  "restic_run() {",
  '  [[ "$1" != --within ]] || shift 2',
  '  contacted "restic $*"',
  '  case "$(cat "$WORK/repository-$1" 2>/dev/null || echo recorded)" in',
  '  recorded) printf \'{\\n  "version": 2,\\n  "id": "%s",\\n  "chunker_polynomial": "3dea92648f6e83"\\n}\\n\' "$(recorded_repository "$1")" ;;',
  '  another) printf \'{\\n  "version": 2,\\n  "id": "%s",\\n  "chunker_polynomial": "3dea92648f6e83"\\n}\\n\' "$(printf %064d 7)" ;;',
  "  missing) return 10 ;;",
  "  other-key) return 12 ;;",
  "  esac",
  "}",
  "add_ingress_overlay() { :; }; add_backup_overlay() { :; }",
  // Whether anything of the project isn't this installation's: $WORK/foreign says so.
  'refuse_foreign_resources() { [[ ! -f "$WORK/foreign" ]] || die "a Docker container of project $project exists that this installation did not create; nothing was changed."; }',
  // The installer's own functions these replace, kept for the tests that run them.
  'for real in preflight release_check installer_revision; do eval "installer_$(declare -f "$real")"; done',
  // This installer's checkout: $WORK/running-installer's commit, or the installed release's.
  'installer_revision() { cat "$WORK/running-installer" 2>/dev/null || echo "$INSTALLED"; }',
  'preflight() { echo "$builder_name" >"$WORK/preflight-builder"; }',
  "release 0.9.0",
  "release 0.9.2",
  "release 0.9.11",
  "release 0.10.0-rc.1",
  'printf "%s\\trefs/tags/v1.0.0-development\\n%s\\trefs/tags/vnext\\n%s\\trefs/tags/release-1\\n" "$BASE" "$BASE" "$BASE" >"$WORK/other-tags"',
  'printf "Ekklesia Doctor\\n\\nPlatform\\n  ✓ Build\\n\\nResult: READY\\n" >"$WORK/doctor"',
].join("\n");

/** Everything of the installation, by content, and the run's working directories under the root. */
const SNAPSHOT =
  'snapshot() { (cd "$WORK" && find etc state -type f -exec sha256sum {} + | sort; find . -maxdepth 1 -name ".main.release.*"); }';

async function installation(): Promise<Installation> {
  const created = await Installation.create();
  await created.recordDestination();
  // Its repositories, made and recorded by their identifiers.
  await writeFile(
    path.join(created.work, "etc", "backup", "repositories"),
    `computer=church-server\ndata=${"d1".repeat(32)}\nanchors=${"a2".repeat(32)}\n`,
  );
  return created;
}

async function plan(
  target: Installation,
  before: string,
  script = "upgrade_plan=1; command_upgrade",
): Promise<{ code: number | null; output: string }> {
  return target.run([SETUP, SNAPSHOT, before, script].join("\n"), { answers: {} });
}

/** What was asked of anyone, but for which Docker it is that answers (docker_known). */
async function contacted(target: Installation): Promise<string[]> {
  // The report only asks whether an update left a copy of the database behind (update_copy_left).
  return (await target.lines("contacted")).filter(
    (line) => !line.startsWith("docker info ") && !/^docker volume ls .*data-before-$/u.test(line),
  );
}

async function leftovers(target: Installation): Promise<string[]> {
  return (await readdir(target.work)).filter((name) => name.startsWith(".main.release."));
}

describe("an upgrade's plan (ADR 0102 §5, slice S9-1)", () => {
  it("plans the newest release, verified by the installed release's own verifier, and changes nothing", async () => {
    const target = await installation();
    const result = await plan(
      target,
      'snapshot >"$WORK/before"',
      'upgrade_plan=1; command_upgrade; tag_commit 0.9.11 >"$WORK/target"',
    );
    expect(result.code, result.output).toBe(0);
    await target.run(`${SNAPSHOT}\nsnapshot >"$WORK/after"`, { answers: {} });
    const commit = ((await target.read("target")) ?? "").trim();
    expect(result.output).toContain(
      `Upgrade plan for instance main (installation ${INSTALLATION})`,
    );
    expect(result.output).toContain(`  Installed:   release 0.9.0 (commit ${INSTALLED})`);
    expect(result.output).toContain(
      `  Upgrade to:  release 0.9.11 (commit ${commit}), the newest release`,
    );
    expect(result.output).toContain(
      "  Verified:    Release 0.9.11 verified: its release authorization was signed by ZayinSoftware/Ekklesia's release workflow on main (run 42), and its manifest, tag and release branch name commit",
    );
    expect(result.output).toContain(
      `  Answers:     the ones instance main was last installed with (${target.work}/etc/answers)`,
    );
    for (const line of [
      "  ✓ Its install is finished.",
      "  ✓ Its backups are set up: the upgrade starts from a restore point, a backup of everything, checked.",
      "  ✓ The installed release's Doctor passes, the audit's and the event log's protections included.",
      `  1. It checks release 0.9.11's tag out into ${target.work}/state/releases/0.9.11,`,
      "a rollback, to return to release 0.9.0. Until release 0.9.11 first changes",
      `Release 0.9.11's image: built, as ${TAG}. Checked with it, changing nothing:`,
      "  ✓ Release 0.9.11 accepts every installed module.",
      "  ✓ Release 0.9.11's migration plan for the database: 1 migration(s) to apply, which you confirm with the upgrade:\n      Migration plan (24 applied, 1 pending, 0 approval-blocked):\n      - [pending] core:0024-next sha256=bb\n",
      "  ✓ The backup service runs, and both backup repositories open with this host's keys, as the ones this installation recorded.",
      `Ready to upgrade. To upgrade, once you have read this plan:\n  sudo ${target.work}/ekklesia-install upgrade --instance main\n`,
      `Nothing of the installation was changed; release 0.9.11's image is kept, as ${TAG}, for the upgrade.`,
    ]) {
      expect(result.output).toContain(line);
    }
    expect(result.output).not.toContain("✗");
    // Only what the plan would apply: never the migrations applied already.
    expect(result.output).not.toContain("0023-earlier");
    // The prerelease, the development line and the other tags are left out; nothing older counts.
    expect(result.output).not.toContain("0.10.0-rc.1");
    // Doctor first, with the protections required; then the target, verified, then cloned; its image
    // built from the clone, of the commit verified; then the checks with that image, and the backups.
    expect(await contacted(target)).toEqual([
      "git ls-remote",
      "compose run --rm --no-deps -T migrate node core/dist/cli/doctor.js --require database.roles,database.privileges,database.owner-rights,audit.privileges,audit.worker,audit.capture,events.log",
      "refs v0.9.11",
      "check 0.9.11 verify_only=0 verify_target=1",
      `history ${commit}`,
      "git clone",
      `build WORK/target ${TAG} WORK/context state/logs/upgrade-image.log from ${commit} as ${commit}`,
      LOOKED_AT_MODULES,
      `compose image=${TAG} run --rm --no-deps -T migrations`,
      `backup service ${SHARE}`,
      "restic data cat config",
      "restic anchors cat config",
    ]);
    expect(await target.read(`images/${TAG}`)).toBe(`${INSTALLATION} release 0.9.11 ${commit}\n`);
    expect(await target.read("after")).toBe(await target.read("before"));
    expect(await leftovers(target)).toEqual([]);
    // Preflight judged the installation's builder, not a builder with no name.
    expect(await target.read("preflight-builder")).toBe("ekklesia-install\n");
  });

  it("verifies the target with the installation's kept verifier and trust state, never fresh ones", async () => {
    for (const [before, text] of [
      [
        'echo kept=now >"$WORK/etc/release-verification"',
        "/state/release-verification) are missing.",
      ],
      [
        "",
        "instance main keeps no release verifier and trust state (" +
          "${WORK}/etc/release-verification is missing), and an upgrade verifies the release it goes to only with the ones the installation kept, never with fresh ones (ADR 0108 §18).",
      ],
    ] as const) {
      const target = await installation();
      const result = await target.run(
        [
          before,
          'release_helper() { echo "HELPER $*" >>"$WORK/helper"; }',
          "verify_target=1 verify_only=0",
          "release_verifier",
          "echo FRESH-VERIFIER-STARTED",
        ].join("\n"),
        { answers: {} },
      );
      expect(result.code, before).toBe(1);
      expect(result.output, before).toContain(text.replace("${WORK}", target.work));
      expect(result.output, before).not.toContain("FRESH-VERIFIER-STARTED");
      expect(await target.read("helper"), before).toBeUndefined();
    }
  });

  it("hands the real release check a copy of the kept verifier and trust state, which it may renew, and keeps them unchanged", async () => {
    const KEPT = "state/release-verification";
    const ARCHIVE = "gh_9.9.9_linux_amd64.tar.gz";
    const HANDOFF = [
      'mkdir -p "$WORK/' + KEPT + '/verifier" "$WORK/' + KEPT + '/trust"',
      'echo pinned >"$WORK/' + KEPT + "/verifier/" + ARCHIVE + '"',
      'echo root-1 >"$WORK/' + KEPT + '/trust/root.json"',
      'echo kept=now >"$WORK/etc/release-verification"',
      // Its owner and mode are another test's; as the test's user they cannot be root's.
      "kept_verification_problem() { :; }",
      'kept() { (cd "$WORK/' +
        KEPT +
        '" && find . -printf "%y %m %p\\n" | sort && find . -type f -exec sha256sum {} + | sort); }',
      'kept >"$WORK/kept-before"',
      // The release helpers, by what they are given: `ensure` fetches the pinned archive into the
      // verifier directory when it is not there; `release` renews the trust state it is handed.
      "release_helper() {",
      '  local verifier="" trust=""',
      '  while [[ "$1" != -- ]]; do',
      '    if [[ "$1" == -v ]]; then',
      '      case "$2" in *:/run/release/verifier*) verifier="${2%%:/run/release/verifier*}" ;; *:/run/release/trust) trust="${2%:/run/release/trust}" ;; esac',
      "      shift",
      "    fi",
      "    shift",
      "  done",
      "  shift",
      '  case "$1" in',
      "  ensure)",
      '    [[ -f "$verifier/' + ARCHIVE + '" ]] || echo fetched >"$verifier/' + ARCHIVE + '"',
      '    echo "archive=' + ARCHIVE + '" ;;',
      "  release)",
      '    echo "verifier=${verifier#"$release_work/"} trust=${trust#"$release_work/"}" >>"$WORK/helper"',
      '    echo root-2 >"$trust/root.json"; echo cached >"$trust/cache"',
      '    if [[ -f "$WORK/refuse" ]]; then echo "release-authorization: AUTHORIZATION_REFUSED"; return 1; fi',
      '    echo "authorization=verified" ;;',
      "  esac",
      "}",
      'eval "$(declare -f installer_release_check | sed "1s/^installer_release_check /release_check /")"',
      "verify_target=1 verify_only=0",
    ].join("\n");
    const check =
      'if release_check https://github.com/ZayinSoftware/Ekklesia 0.9.11 ""; then echo "CHECKED $checked"; else echo "REFUSED $checked"; fi; kept >"$WORK/kept-after"';
    for (const [before, said] of [
      ["", "CHECKED authorization=verified"],
      ['touch "$WORK/refuse"', "REFUSED AUTHORIZATION_REFUSED"],
    ] as const) {
      const target = await installation();
      const result = await target.run([HANDOFF, before, check].join("\n"), { answers: {} });
      expect(result.code, result.output).toBe(0);
      expect(result.output, before).toContain(said);
      // The helper was handed this run's copies, and renewed one; the kept ones are as they were.
      expect(await target.read("helper"), before).toBe("verifier=kept-verifier trust=kept-trust\n");
      expect(await target.read("kept-after"), before).toBe(await target.read("kept-before"));
      expect(await target.read(`${KEPT}/trust/root.json`), before).toBe("root-1\n");
      expect(await leftovers(target), before).toEqual([]);
    }
    // A kept verifier without the pinned archive is never made up for with one fetched now.
    const lacking = await installation();
    const fetched = await lacking.run(
      [HANDOFF, `rm "$WORK/${KEPT}/verifier/${ARCHIVE}"`, 'kept >"$WORK/kept-before"', check].join(
        "\n",
      ),
      { answers: {} },
    );
    expect(fetched.code).toBe(1);
    expect(fetched.output).toContain(
      `this installation's kept release verifier (${lacking.work}/${KEPT}/verifier) does not hold the pinned verifier, ${ARCHIVE}; an upgrade verifies the release it goes to only with the one the installation kept.`,
    );
    expect(await lacking.read("helper")).toBeUndefined();
    expect(await lacking.read(`${KEPT}/verifier/${ARCHIVE}`)).toBeUndefined();
    // And an upgrade's plan never keeps the copy it verified with.
    const keeping = await installation();
    const kept = await keeping.run(
      [HANDOFF, check, "keep_release_verification", 'kept >"$WORK/kept-after"'].join("\n"),
      { answers: {} },
    );
    expect(kept.code, kept.output).toBe(0);
    expect(await keeping.read("kept-after")).toBe(await keeping.read("kept-before"));
  });

  it("refuses another installer by its checkout's commit, before anything runs Docker or is contacted", async () => {
    const checkout = [
      'checkout="$WORK/checkout"; git init -q "$checkout"',
      'echo one >"$checkout/file"; git -C "$checkout" add file',
      'git -C "$checkout" -c user.name=t -c user.email=t@example.org commit -q -m one',
      'eval "$(declare -f installer_installer_revision | sed "1s/^installer_installer_revision /installer_revision /")"',
      'eval "$(declare -f installer_preflight | sed "1s/^installer_preflight /preflight /")"',
      'docker() { contacted "docker $*"; return 1; }',
    ].join("\n");
    for (const [before, text] of [
      [
        "",
        "and instance main is release 0.9.0 (commit 1111111111111111111111111111111111111111). An upgrade is run by the installed release's own installer",
      ],
      [
        'echo changed >"$checkout/file"',
        "this installer's checkout has uncommitted changes, so it is not exactly the installed release's installer. Nothing was contacted or changed.",
      ],
      [
        'rm -rf "$checkout/.git"',
        "this installer's checkout has no commit. Nothing was contacted or changed.",
      ],
    ] as const) {
      const target = await installation();
      const result = await plan(target, [checkout, before].join("\n"));
      expect(result.code, before).toBe(1);
      expect(result.output, before).toContain(text);
      // Docker (the storage probe included) and GitHub were never reached.
      expect(await contacted(target), before).toEqual([]);
      expect(await target.read("preflight-builder"), before).toBeUndefined();
    }
  });

  it("neither plans nor begins while something of the project isn't this installation's", async () => {
    for (const script of [
      "upgrade_plan=1; command_upgrade",
      "confirm_name=main; command_upgrade",
    ]) {
      const target = await installation();
      const result = await plan(target, `touch "$WORK/foreign"`, script);
      expect(result.code, script).toBe(1);
      expect(result.output, script).toContain("that this installation did not create");
      expect(await target.exists("state/upgrade"), script).toBe(false);
    }
  });

  it("takes a prerelease as the newest only with PRERELEASE=yes, given for this run", async () => {
    const target = await installation();
    const result = await plan(target, "answers[PRERELEASE]=yes; upgrade_answers_file=given.env");
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("  Upgrade to:  release 0.10.0-rc.1 (commit ");
    expect(result.output).toContain(
      `the ones instance main was last installed with (${target.work}/etc/answers), with those in given.env in their place`,
    );
  });

  it("goes to the release --to names, and refuses an older one before contacting anything", async () => {
    const target = await installation();
    const named = await plan(target, 'upgrade_to=0.9.2; echo "$(tag_commit 0.9.2)" >/dev/null');
    expect(named.code, named.output).toBe(0);
    expect(named.output).toMatch(
      / {2}Upgrade to: {2}release 0\.9\.2 \(commit [0-9a-f]{40}\), as --to names/u,
    );
    expect(await contacted(target)).not.toContain("git ls-remote");

    for (const [to, installed, code, text] of [
      [
        "0.9.0-rc.1",
        "0.9.0",
        1,
        "release 0.9.0-rc.1 is older than release 0.9.0, the one installed",
      ],
      [
        "0.8.12",
        "0.9.0",
        1,
        "an upgrade never goes to an older release. Nothing was contacted or changed.",
      ],
      ["0.9.0", "0.9.0", 0, "Release 0.9.0 is installed already: there is nothing to upgrade."],
    ] as const) {
      const other = await installation();
      const result = await plan(other, `composition ${installed}; upgrade_to=${to}`);
      expect(result.code, to).toBe(code);
      expect(result.output, to).toContain(text);
      expect(await contacted(other), to).toEqual([]);
    }
  });

  it("says when the installed release is the newest, and verifies nothing", async () => {
    const target = await installation();
    const result = await plan(target, "composition 0.9.11");
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      `Release 0.9.11, the one installed, is the newest release in ${REPOSITORY} (a prerelease counts only with PRERELEASE=yes): there is nothing to upgrade to.`,
    );
    expect(await contacted(target)).toEqual(["git ls-remote"]);
  });

  it("lists what blocks the upgrade, with what to do, and still verifies the target", async () => {
    const target = await installation();
    const result = await plan(
      target,
      [
        'rm "$WORK/state/steps/owner" "$WORK/etc/backup/destination"',
        "printf 'Ekklesia Doctor\\n\\nAudit\\n  ✓ Store\\n  ✗ Capture: the account table is not captured\\n    It names: account_capture\\n  ! Sealing\\n    Not this one\\n\\nResult: NOT READY\\nRequired check not passed: audit.capture (failure)\\n' >\"$WORK/doctor\"",
        'echo 1 >"$WORK/doctor-status"',
      ].join("\n"),
    );
    expect(result.code).toBe(1);
    for (const line of [
      "  ✗ Its install is not finished: owner still to do. Run its install again with its installer",
      "  ✗ Its backups are not set up (BACKUP_SHARE=later), and an upgrade starts from a restore point",
      "  ✗ The installed release's Doctor does not pass.",
      "      ✗ Capture: the account table is not captured\n        It names: account_capture\n    Result: NOT READY\n    Required check not passed: audit.capture (failure)",
      "Release 0.9.11 verified:",
      "Not ready to upgrade: do what is marked ✗ above first, then plan again.",
    ]) {
      expect(result.output).toContain(line);
    }
    expect(result.output).not.toContain("Not this one");
    expect(result.output).not.toContain("✓ Store");
    expect(result.output).not.toContain("Ready to upgrade.");
    // The image and its checks still come, so that one plan says everything; with no backups set up,
    // there is no backup service to check.
    expect(result.output).toContain("  ✓ Release 0.9.11 accepts every installed module.");
    const calls = await contacted(target);
    expect(calls.some((call) => call.startsWith("build "))).toBe(true);
    expect(calls.some((call) => call.startsWith("backup service"))).toBe(false);
  });

  it("is run by the installed release's own installer, and names it to any other", async () => {
    const target = await installation();
    const other = "2".repeat(40);
    const result = await plan(target, `echo ${other} >"$WORK/running-installer"`);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `this installer is commit ${other}, and instance main is release 0.9.0 (commit ${INSTALLED}). An upgrade is run by the installed release's own installer`,
    );
    expect(result.output).toContain(
      "Run it with that installer: sudo /srv/ekklesia-0.9.0/deploy/ekklesia-install upgrade --plan --instance main. Nothing was contacted or changed.",
    );
    expect(await contacted(target)).toEqual([]);

    const unrecorded = await installation();
    const named = await plan(
      unrecorded,
      `rm "$WORK/etc/installed-with"; echo ${other} >"$WORK/running-installer"`,
    );
    expect(named.code).toBe(1);
    expect(named.output).toContain(
      'Run it with the installer of a checkout of that commit (verify-release, run from main, makes one: deploy/README.md, "Before a first install")',
    );
  });

  it("reads the saved answers beneath the given ones, and refuses answers that are not this installation's", async () => {
    const cases: [string, string][] = [
      [
        'rm "$WORK/etc/answers"',
        "instance main has no saved answers: its last install run was made by an installer from before they were kept, or did not finish. Give your answers file with --answers",
      ],
      [
        'sed -i "s/^INSTANCE=main$/INSTANCE=other/" "$WORK/etc/answers"',
        "/etc/answers does not name instance main under",
      ],
      [
        'sed -i "s#^STATE_ROOT=.*#STATE_ROOT=/var/lib/ekklesia#" "$WORK/etc/answers"',
        "where it is kept: its answers are not this installation's",
      ],
      [
        "answers[RELEASE]=0.9.2; upgrade_answers_file=given.env",
        "RELEASE in the answers names release 0.9.2, which is neither the one installed (0.9.0) nor the one --to names",
      ],
      [
        `answers[RELEASE_REPOSITORY]=${REPOSITORY}-mirror; upgrade_answers_file=given.env`,
        "An upgrade never changes an installation's trusted release source; nothing was contacted or changed.",
      ],
      [
        'echo RELEASE_CA_FILE=/nonexistent/ca.pem >>"$WORK/etc/answers"',
        "/etc/answers line 6: RELEASE_CA_FILE is given twice.",
      ],
    ];
    for (const [before, text] of cases) {
      const target = await installation();
      const result = await plan(target, before);
      expect(result.code, before).toBe(1);
      expect(result.output, before).toContain(text);
      expect(await contacted(target), before).toEqual([]);
    }
    // The installed release, or --to's, may be named; a given answer takes the saved one's place.
    const given = await installation();
    const result = await plan(
      given,
      'answers[RELEASE]=0.9.0; answers[RELEASE_CA_FILE]=/nonexistent/ca.pem; upgrade_answers_file="$WORK/given.env"',
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain("RELEASE_CA_FILE cannot be read.");
    const only = await installation();
    const alone = await plan(
      only,
      'rm "$WORK/etc/answers"; answers[RELEASE_CA_FILE]="$WORK/ca.pem"; upgrade_answers_file=given.env',
    );
    expect(alone.code, alone.output).toBe(0);
    expect(alone.output).toContain(
      "  Answers:     the answers file given (--answers); instance main has none saved",
    );
  });

  it("plans only a live release installation", async () => {
    for (const [before, text] of [
      [
        'sed -i "s/^kind=release$/kind=development/" "$WORK/etc/composition"',
        "instance main is a development installation: upgrading one, to a newer commit of its repository, comes with a later slice of ADR 0102 §5.",
      ],
      [
        'rm "$WORK/etc/composition"',
        "instance main records no composition yet: its install has not got as far as its image.",
      ],
      [
        'sed -i "/^version=/d" "$WORK/etc/composition"',
        "/etc/composition) names no release version and commit; nothing was contacted or changed.",
      ],
      ['echo "state=fenced" >"$WORK/state/fenced"', "instance main is fenced (since "],
      [
        'printf "result=verified\\nrun=r1\\n" >"$WORK/state/restore"',
        "instance main is a restore of run r1 that has not been taken over: only a live installation is upgraded.",
      ],
    ] as const) {
      const target = await installation();
      const result = await plan(target, before);
      expect(result.code, before).toBe(1);
      expect(result.output, before).toContain(text);
      expect(await contacted(target), before).toEqual([]);
    }
  });

  it("refuses a target whose authorization, clone or files are not the release verified, and leaves nothing", async () => {
    for (const [before, text] of [
      [
        'echo "AUTHORIZATION_REFUSED: the bundle does not verify" >"$WORK/refuse"',
        "release v0.9.11 was refused: its release authorization did not verify (AUTHORIZATION_REFUSED: the bundle does not verify). Nothing was made.",
      ],
      [
        'echo true >"$WORK/prerelease"',
        "release v0.9.11 is a prerelease, as its signed release manifest says: installing it needs PRERELEASE=yes",
      ],
      [
        'tag_commit 0.9.2 >"$WORK/moved"',
        "GitHub's tag v0.9.11 named another commit when it was cloned than when it was verified; nothing was checked out.",
      ],
      [
        "release 0.9.12 0.9.13",
        "release 0.9.12's files state version 0.9.13; nothing was changed.",
      ],
    ] as const) {
      const target = await installation();
      const result = await plan(target, `${before}; snapshot >"$WORK/before"`);
      expect(result.code, before).toBe(1);
      expect(result.output, before).toContain(text);
      expect(result.output, before).not.toContain("Upgrade plan for");
      await target.run(`${SNAPSHOT}\nsnapshot >"$WORK/after"`, { answers: {} });
      expect(await target.read("after"), before).toBe(await target.read("before"));
      expect(await leftovers(target), before).toEqual([]);
    }
  });
});

describe("an upgrade's plan builds the target's image and checks with it (ADR 0102 §5, slice S9-1)", () => {
  it("uses the image an earlier plan built of the same release and commit, and builds nothing", async () => {
    const target = await installation();
    const result = await plan(
      target,
      `mkdir -p "$WORK/images"; echo "${INSTALLATION} release 0.9.11 $(tag_commit 0.9.11)" >"$WORK/images/${TAG}"`,
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      `Release 0.9.11's image: built by an earlier plan, as ${TAG}. Checked with it, changing nothing:`,
    );
    const calls = await contacted(target);
    expect(calls.filter((call) => /^(build|image rm)/u.test(call))).toEqual([]);
    expect(calls).toContain(LOOKED_AT_MODULES);
  });

  it("replaces the image an earlier plan built of another release, and never touches one not its own", async () => {
    const stale = await installation();
    const replaced = await plan(
      stale,
      `mkdir -p "$WORK/images"; echo "${INSTALLATION} release 0.9.2 $(tag_commit 0.9.2)" >"$WORK/images/${TAG}"`,
    );
    expect(replaced.code, replaced.output).toBe(0);
    expect(replaced.output).toContain(`Release 0.9.11's image: built, as ${TAG}.`);
    const calls = await contacted(stale);
    expect(calls.indexOf(`image rm ${TAG}`)).toBeGreaterThan(-1);
    expect(calls.indexOf(`image rm ${TAG}`)).toBeLessThan(
      calls.findIndex((call) => call.startsWith("build ")),
    );

    for (const [before, text] of [
      [
        `mkdir -p "$WORK/images"; echo "another-installation release 0.9.11 $(tag_commit 0.9.11)" >"$WORK/images/${TAG}"`,
        `the image ${TAG} was not built by this installation; nothing was built, and it was left as it is. Find out where it came from, remove it (docker image rm ${TAG}), and plan again.`,
      ],
      [
        `mkdir -p "$WORK/images"; echo "${INSTALLATION} release 0.9.2 x" >"$WORK/images/${TAG}"; touch "$WORK/image-rm-fails"`,
        `the image ${TAG}, which an earlier plan built of another release, could not be removed; nothing was built.`,
      ],
      ['touch "$WORK/build-fails"', "the image could not be built."],
      [
        "WRONG_VERSION=0.9.12",
        "the image built for release 0.9.11 is not labelled as that release's; it is not used.",
      ],
    ] as const) {
      const target = await installation();
      const result = await plan(target, `${before}; snapshot >"$WORK/before"`);
      expect(result.code, before).toBe(1);
      expect(result.output, before).toContain(text);
      expect(result.output, before).not.toContain("Upgrade plan for");
      const calls = await contacted(target);
      expect(
        calls.filter((call) => call.startsWith("compose image=")),
        before,
      ).toEqual([]);
      if (before.includes("another-installation")) {
        expect(
          calls.filter((call) => /^(build|image rm)/u.test(call)),
          before,
        ).toEqual([]);
        expect(await target.read(`images/${TAG}`), before).toContain("another-installation");
      }
      await target.run(`${SNAPSHOT}\nsnapshot >"$WORK/after"`, { answers: {} });
      expect(await target.read("after"), before).toBe(await target.read("before"));
      expect(await leftovers(target), before).toEqual([]);
    }
  });

  it("blocks on a backup repository that is missing, that this host's key doesn't open, or that is another, though the service runs", async () => {
    for (const before of [
      'echo missing >"$WORK/repository-data"',
      'echo missing >"$WORK/repository-anchors"',
      'echo other-key >"$WORK/repository-data"',
      'echo other-key >"$WORK/repository-anchors"',
      'echo another >"$WORK/repository-anchors"',
      'rm "$WORK/etc/backup/repositories"',
    ]) {
      const target = await installation();
      const result = await plan(target, `${before}; snapshot >"$WORK/before"`);
      expect(result.code, before).toBe(1);
      expect(result.output, before).toContain(
        "  ✗ A backup repository is missing, does not open with this host's key, or is not the one this installation recorded, so the upgrade could not take its restore point: ekklesia-install status shows each repository, and deploy/README.md (The backup service) says what to do.",
      );
      expect(result.output, before).toContain(
        "Not ready to upgrade: do what is marked ✗ above first, then plan again.",
      );
      expect(result.output, before).not.toContain("The backup service runs");
      // The service's own check passed them: only the repositories' check refuses them.
      expect(await contacted(target), before).toContain(`backup service ${SHARE}`);
      await target.run(`${SNAPSHOT}\nsnapshot >"$WORK/after"`, { answers: {} });
      expect(await target.read("after"), before).toBe(await target.read("before"));
    }
  });

  it("measures the room on this host for the restore point's staged copy, and blocks when it lacks it", async () => {
    // Room enough: object storage's volume measured read-only, without a network or a capability but
    // the one that reads every file, and the share's own room left to the operator.
    const roomy = await installation();
    const result = await plan(roomy, "");
    expect(result.code, result.output).toBe(0);
    expect(result.output).toMatch(
      new RegExp(
        `  ✓ This host has room for the restore point: [0-9.]+ (GiB|MiB) free under ${roomy.work}/state, where a backup run first copies the objects, module storage and the configuration \\([0-9]+ MiB, with 1 GiB to spare\\)\\. The backup share's own room is yours to keep \\(its capacity protection\\): a restore point it has no room for stops the upgrade before it changes anything\\.\n`,
        "u",
      ),
    );
    const measured = (await roomy.read("measured"))?.trim();
    const image = (await roomy.run("pinned_postgres_image", { answers: {} })).output.trim();
    expect(image).toMatch(/^postgres:.*@sha256:[0-9a-f]{64}$/u);
    expect(measured).toBe(
      `run --rm --network none --read-only --cap-drop ALL --cap-add DAC_READ_SEARCH --security-opt no-new-privileges --mount type=volume,source=ekklesia-main_object-storage-data,target=/volume,readonly,volume-nocopy --entrypoint du ${image} -sk /volume`,
    );

    // Not enough: room for the copy, but not with 1 GiB to spare (half of it, and a little). The room
    // under the state directory is a fixed 4 GiB here: the real disk's changes while other test files
    // write to it (a whole MiB at a time) must not move the shortfall the plan names.
    const tight = await installation();
    const short = await plan(
      tight,
      [
        'df() { if [[ "$*" == "-Pk -- $WORK/state" ]]; then printf "Filesystem 1024-blocks Used Available Capacity Mounted on\\nscratch 8388608 4194304 4194304 50%% /\\n"; else command df "$@"; fi; }',
        `echo "$(( 4194304 - 524288 ))" >"$WORK/objects"; snapshot >"$WORK/before"`,
      ].join("\n"),
    );
    expect(short.code, short.output).toBe(1);
    expect(short.output).toMatch(
      new RegExp(
        // 512 MiB, and the module storage and configuration's few KiB, rounded up.
        `  ✗ This host has 4\\.0 GiB free under ${tight.work}/state, and a backup run first copies the objects, module storage and the configuration there: 3\\.5 GiB, with 1 GiB to spare\\. Free 51[3-9] MiB there, then plan again\\.\n`,
        "u",
      ),
    );
    expect(short.output).toContain(
      "Not ready to upgrade: do what is marked ✗ above first, then plan again.",
    );
    await tight.run(`${SNAPSHOT}\nsnapshot >"$WORK/after"`, { answers: {} });
    expect(await tight.read("after")).toBe(await tight.read("before"));

    // Not measured: never taken for room enough.
    for (const before of ['echo fails >"$WORK/objects"', 'rm -r "$WORK/state/modules"']) {
      const unknown = await installation();
      const result = await plan(unknown, before);
      expect(result.code, before).toBe(1);
      expect(result.output, before).toContain(
        `  ✗ How much room the restore point needs under ${unknown.work}/state, or has there, could not be measured (object storage's volume, module storage and the configuration, against what is free there), so whether it fits is not known. Check that the Docker daemon runs and that ${unknown.work}/state can be read, then plan again.`,
      );
      expect(result.output, before).not.toContain("room for the restore point:");
    }
  });

  it("lists what the target's checks block, with what to do, and changes nothing", async () => {
    const target = await installation();
    const result = await plan(
      target,
      [
        'printf "Module validation failed: example 0.1.0 needs a platform from 0.8.0 to 0.9.5\\n" >"$WORK/modules"',
        'echo 1 >"$WORK/modules-status"',
        'printf "Migration plan (24 applied, 1 pending, 1 approval-blocked):\\n- [applied] core:0023-earlier sha256=aa\\n- [pending] core:0024-next sha256=bb\\n- [approval-blocked] example:0002-drop sha256=cc\\n" >"$WORK/migrations"',
        'echo 1 >"$WORK/backup-status"',
        'snapshot >"$WORK/before"',
      ].join("\n"),
    );
    expect(result.code).toBe(1);
    for (const line of [
      "  ✗ Release 0.9.11 refuses an installed module, and would not start with it. An attended upgrade changes Core only: stay on release 0.9.0 until that module has a version release 0.9.11 accepts, or remove it first, which keeps its data. Its check said:\n      Module validation failed: example 0.1.0 needs a platform from 0.8.0 to 0.9.5\n",
      "  ✗ Release 0.9.11's migration plan has 1 migration(s) that need approval, which an upgrade never gives:\n      Migration plan (24 applied, 1 pending, 1 approval-blocked):\n      - [pending] core:0024-next sha256=bb\n      - [approval-blocked] example:0002-drop sha256=cc\n",
      "  ✗ The backup service is not running as installed, or does not reach the backup repositories, and the restore point needs it: ekklesia-install status says what is wrong.",
      "Not ready to upgrade: do what is marked ✗ above first, then plan again.",
    ]) {
      expect(result.output).toContain(line);
    }
    expect(result.output).not.toContain("0023-earlier");
    expect(result.output).not.toContain("Ready to upgrade.");
    await target.run(`${SNAPSHOT}\nsnapshot >"$WORK/after"`, { answers: {} });
    expect(await target.read("after")).toBe(await target.read("before"));

    // A plan that cannot be made, or read, is not a plan with nothing to apply.
    for (const [before, said] of [
      [
        'echo "the database could not be reached" >"$WORK/migrations"; echo 1 >"$WORK/migrations-status"',
        "the database could not be reached",
      ],
      ['echo "nothing like a plan" >"$WORK/migrations"', "nothing like a plan"],
      // A summary from a run that failed is not trusted either.
      [
        'echo "Migration plan (25 applied, 0 pending, 0 approval-blocked):" >"$WORK/migrations"; echo 1 >"$WORK/migrations-status"',
        "Migration plan (25 applied, 0 pending, 0 approval-blocked):",
      ],
    ] as const) {
      const other = await installation();
      const failed = await plan(other, before);
      expect(failed.code, before).toBe(1);
      expect(failed.output, before).toContain(
        `  ✗ Release 0.9.11's migration plan for the database could not be made, so what it would change is not known. It said:\n      ${said}\n`,
      );
    }
    const current = await installation();
    const none = await plan(
      current,
      'printf "Migration plan (25 applied, 0 pending, 0 approval-blocked):\\n- [applied] core:0024-next sha256=bb\\n" >"$WORK/migrations"',
    );
    expect(none.code, none.output).toBe(0);
    expect(none.output).toContain(
      "  ✓ Release 0.9.11's migration plan for the database: nothing to apply.\n",
    );
  });
});

describe("an install run keeps its answers for the upgrade", () => {
  it("keeps what it was given, without the one-run answers, beside the instance and its roots", async () => {
    const target = await installation();
    await writeFile(
      path.join(target.work, "given.env"),
      [
        "INSTANCE=main",
        "HOSTNAME=ekklesia.example.org",
        "STORAGE_HOSTNAME=storage.ekklesia.example.org",
        "CONFIRM_MIGRATIONS=yes",
        "COMPOSITION=release",
        "RELEASE=0.9.0",
        "PRERELEASE=yes",
        "TUNNEL_TOKEN_FILE=/root/token",
        "BACKUP_SHARE=//nas.example.org/backups",
        "BACKUP_SHARE_CREDENTIALS=/root/share.credentials",
        "LIMIT_API_MEMORY=1G",
        "",
      ].join("\n"),
    );
    const result = await target.run(
      [
        'load_answers "$WORK/given.env"',
        'answers[ETC_ROOT]="$WORK"; answers[STATE_ROOT]="$WORK/state-root"; answers[BUILDER]=ekklesia-install',
        "self_directory=/srv/ekklesia-0.9.0/deploy",
        "write_saved_answers",
      ].join("\n"),
      { answers: {} },
    );
    expect(result.code, result.output).toBe(0);
    expect(await target.read("etc/answers")).toBe(
      [
        "# The answers instance main was last installed with, kept by its install run for an upgrade.",
        "# To change one for an upgrade, give it alone in a file with upgrade --answers. No answer is a secret.",
        "INSTANCE=main",
        `ETC_ROOT=${target.work}`,
        `STATE_ROOT=${target.work}/state-root`,
        "BACKUP_SHARE=//nas.example.org/backups",
        "COMPOSITION=release",
        "HOSTNAME=ekklesia.example.org",
        "LIMIT_API_MEMORY=1G",
        "STORAGE_HOSTNAME=storage.ekklesia.example.org",
        "",
      ].join("\n"),
    );
    expect(await target.mode("etc/answers")).toBe("600");
    expect(await target.read("etc/installed-with")).toBe(
      "installer=/srv/ekklesia-0.9.0/deploy/ekklesia-install\n",
    );
    expect(await target.mode("etc/installed-with")).toBe("600");
    // What it keeps is itself an answers file, which an upgrade reads back.
    const read = await target.run(
      'declare -A kept=(); load_answers "$WORK/etc/answers" kept; echo "${kept[HOSTNAME]} ${#kept[@]}"',
      {
        answers: {},
      },
    );
    expect(read.output.trim()).toBe("ekklesia.example.org 8");
  });

  it("keeps an answer typed at a terminal as given, and a default as not", async () => {
    const source = await readFile(path.join(repositoryRoot, "deploy", "ekklesia-install"), "utf8");
    const answer = source.slice(
      source.indexOf("answer() {"),
      source.indexOf("resolve_instance() {"),
    );
    // Typed: given, like the answers file's. A default is the release's, so never kept.
    expect(answer).toMatch(
      /read -r -u "\$operator_input" -p "\$\{question\}: " value\n\s+given_answers\["\$key"\]=1/u,
    );
    expect(answer.indexOf("given_answers")).toBeGreaterThan(
      answer.indexOf('elif [[ -t "$operator_input" ]]'),
    );
    expect(answer.indexOf("given_answers")).toBeLessThan(answer.indexOf("else"));
  });

  it("is written once the install run has gone through its steps, before it reports", async () => {
    const source = await readFile(path.join(repositoryRoot, "deploy", "ekklesia-install"), "utf8");
    const install = source.slice(
      source.indexOf("command_install() {"),
      source.indexOf("command_status() {"),
    );
    expect(install.indexOf("write_saved_answers")).toBeGreaterThan(
      install.indexOf('for step in "${STEPS[@]}"; do'),
    );
    expect(install.indexOf("write_saved_answers")).toBeGreaterThan(
      install.indexOf("restore_taken_over"),
    );
    expect(install.indexOf("write_saved_answers")).toBeLessThan(
      install.lastIndexOf("if ((owner_pending)); then"),
    );
  });
});

const RUN = "20261214T120000Z-0a1b2c3d";
const PENDING = "- [pending] core:0024-next sha256=bb\n";
const MIGRATIONS = `1 sha256:${createHash("sha256").update(PENDING).digest("hex")}`;
const IMAGE = `ekklesia-main:release-${INSTALLATION.slice(0, 8)}`;
/** The next command every refusal names: the installed release's installer, with the saved answers. */
const next = (target: Installation) =>
  `sudo /srv/ekklesia-0.9.0/deploy/ekklesia-install upgrade --instance main --answers ${target.work}/etc/answers`;
/** The command that rolls the upgrade back (slice S9-3): the installed release's installer too. */
const rollbackCommand = (target: Installation) =>
  `sudo /srv/ekklesia-0.9.0/deploy/ekklesia-install rollback --instance main --answers ${target.work}/etc/answers`;

/** A journal, as an upgrade from 0.9.0 to 0.9.11 leaves it at a step; and the target's checkout, kept. */
const JOURNAL = [
  "journal() {",
  '  printf "from=0.9.0\\nfrom-revision=%s\\nfrom-manifest-sha256=%s\\nfrom-installed-as-prerelease=false\\n" "$INSTALLED" "$(printf %064d 0)" >"$WORK/state/upgrade"',
  `  printf "to=0.9.11\\nto-revision=%s\\nto-prerelease=%s\\nmigrations=${MIGRATIONS}\\nstarted=2026-12-14T12:00:00Z\\nstep=%s\\n" "$(tag_commit 0.9.11)" "\${2:-false}" "\${1:-install}" >>"$WORK/state/upgrade"`,
  `  [[ "\${1:-install}" == restore-point ]] || echo "run=${RUN}" >>"$WORK/state/upgrade"`,
  "}",
  "kept() {",
  '  mkdir -p "$WORK/state/releases"; git clone -q "$WORK/origin" "$WORK/state/releases/0.9.11" 2>/dev/null',
  '  git -C "$WORK/state/releases/0.9.11" checkout -q --detach "$(tag_commit 0.9.11)"',
  "}",
  'head_of() { git -C "$WORK/$1" rev-parse HEAD 2>/dev/null || echo none; }',
].join("\n");

/**
 * The restore point (backup_now upgrade), logged with where the upgrade stands: $WORK/restore-point-fails
 * names why it fails, and $WORK/resume-fails makes what it stopped not start again. And the hand-over,
 * which runs the target's installer in this one's place (its own test below), logged.
 */
const UPGRADE = [
  "backup_now() {",
  '  contacted "backup $1 step=$(recorded_upgrade step) kept=$(head_of "state/releases/$release_version")"',
  '  if [[ -f "$WORK/restore-point-fails" ]]; then',
  '    printf "run=x\\nkind=upgrade\\nresult=failed\\nreason=%s\\n" "$(cat "$WORK/restore-point-fails")" >"$WORK/state/backup-status"',
  '    backup_failed=1; resume_failed=0; [[ ! -f "$WORK/resume-fails" ]] || resume_failed=1; return 0',
  "  fi",
  `  printf "run=${RUN}\\nkind=upgrade\\nresult=succeeded\\n" >"$WORK/state/backup-status"`,
  `  printf "run=${RUN}\\nstopped=api audit\\nrestarting=\\n" >"$WORK/state/quiesced"`,
  "  backup_failed=0; resume_failed=0",
  "}",
  'upgrade_exec() { contacted "exec ${1#"$WORK/"} step=$(recorded_upgrade step) run=$(recorded_upgrade run)"; exit 0; }',
].join("\n");

async function upgrade(
  target: Installation,
  before: string,
  script = "command_upgrade",
): Promise<{ code: number | null; output: string }> {
  return target.run([SETUP, SNAPSHOT, JOURNAL, UPGRADE, before, script].join("\n"), {
    answers: {},
  });
}

/** The commit of a release's tag, as the test's GitHub has it (once a run has made it). */
async function commitOf(target: Installation, version: string): Promise<string> {
  const result = await target.run(
    `git -C "$WORK/origin" rev-parse "refs/tags/v${version}^{commit}" >"$WORK/commit"`,
    { answers: {} },
  );
  expect(result.code, result.output).toBe(0);
  return ((await target.read("commit")) ?? "").trim();
}

describe("an upgrade, once confirmed (ADR 0102 §5 steps 4 and 5, slice S9-2)", () => {
  it("writes its journal, keeps the target, takes the restore point, then hands over", async () => {
    const target = await installation();
    const result = await upgrade(
      target,
      'snapshot >"$WORK/before"',
      "confirm_name=main; command_upgrade",
    );
    expect(result.code, result.output).toBe(0);
    const commit = await commitOf(target, "0.9.11");
    expect(result.output).toContain("Ready to upgrade.\n");
    expect(result.output).toContain(
      "The upgrade stops the Dashboard and its API until it ends, and applies release 0.9.11's 1 migration(s) shown above.",
    );
    expect(result.output).toContain(
      "==> Upgrading instance main to release 0.9.11: the restore point. The Dashboard and its API stop now.",
    );
    // The plan first, as `upgrade --plan` makes it; then the restore point, with the journal written
    // and the target kept; then the hand-over, once the journal names the restore point.
    const log = await contacted(target);
    expect(log.slice(0, 2)).toEqual([
      "git ls-remote",
      "compose run --rm --no-deps -T migrate node core/dist/cli/doctor.js --require database.roles,database.privileges,database.owner-rights,audit.privileges,audit.worker,audit.capture,events.log",
    ]);
    expect(log.slice(-3)).toEqual([
      "restic anchors cat config",
      `backup upgrade step=restore-point kept=${commit}`,
      `exec state/releases/0.9.11 step=install run=${RUN}`,
    ]);
    expect(await target.lines("state/upgrade")).toEqual([
      "from=0.9.0",
      `from-revision=${INSTALLED}`,
      `from-manifest-sha256=${"0".repeat(64)}`,
      "from-installed-as-prerelease=false",
      "to=0.9.11",
      `to-revision=${commit}`,
      "to-prerelease=false",
      `migrations=${MIGRATIONS}`,
      expect.stringMatching(/^started=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u),
      "step=install",
      `run=${RUN}`,
    ]);
    expect(await target.mode("state/upgrade")).toBe("600");
    expect(await target.mode("state/releases")).toBe("700");
    // The kept checkout is exactly the commit verified, with nothing changed.
    const kept = await target.run(
      'git -C "$WORK/state/releases/0.9.11" rev-parse HEAD; git -C "$WORK/state/releases/0.9.11" status --porcelain',
      { answers: {} },
    );
    expect(kept.output.trim()).toBe(commit);
    // Nothing of the installation itself changed: its record is still release 0.9.0's.
    expect(await target.read("etc/composition")).toContain(`revision=${INSTALLED}\n`);
    expect(await target.exists("state/upgrade.answers")).toBe(false);
    expect(await leftovers(target)).toEqual([]);
  });

  it("changes nothing until the operator confirms the plan, and covers only the migrations it showed", async () => {
    for (const [before, text] of [
      [
        "",
        "upgrading needs your confirmation, once you have read the plan above: run it at a terminal, or give --confirm main. Nothing was changed.",
      ],
      ["confirm_name=other", "the name typed does not match; nothing was changed."],
      [
        "answers[CONFIRM_MIGRATIONS]=no; confirm_name=main",
        "CONFIRM_MIGRATIONS is no, and release 0.9.11 runs only once its 1 migration(s) are applied; nothing was changed.",
      ],
    ] as const) {
      const target = await installation();
      const result = await upgrade(
        target,
        ['snapshot >"$WORK/before"', before].join("\n"),
        'command_upgrade; echo NOT-REFUSED; snapshot >"$WORK/after"',
      );
      expect(result.code, before).toBe(1);
      expect(result.output, before).toContain("Ready to upgrade.\n");
      expect(result.output, before).toContain(text);
      await target.run(`${SNAPSHOT}\nsnapshot >"$WORK/after"`, { answers: {} });
      expect(await target.read("after"), before).toBe(await target.read("before"));
      expect(
        (await contacted(target)).filter((line) => /^(backup upgrade|exec) /u.test(line)),
      ).toEqual([]);
      expect(await target.exists("state/upgrade"), before).toBe(false);
      expect(await target.exists("state/releases"), before).toBe(false);
      expect(await leftovers(target), before).toEqual([]);
    }
    // With no migration to apply, the confirmation names none, and the journal holds none.
    const none = await installation();
    const result = await upgrade(
      none,
      'printf "Migration plan (25 applied, 0 pending, 0 approval-blocked):\\n" >"$WORK/migrations"; confirm_name=main',
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("The upgrade stops the Dashboard and its API until it ends.\n");
    expect(await none.lines("state/upgrade")).toContain("migrations=0 none");
  });

  it("keeps the answers file it was given, for every run that goes on with it", async () => {
    const target = await installation();
    const result = await upgrade(
      target,
      'printf "LIMIT_API_MEMORY=2G\\n" >"$WORK/given.env"; load_answers "$WORK/given.env"; upgrade_answers_file="$WORK/given.env"; confirm_name=main',
    );
    expect(result.code, result.output).toBe(0);
    expect(await target.read("state/upgrade.answers")).toBe("LIMIT_API_MEMORY=2G\n");
    expect(await target.mode("state/upgrade.answers")).toBe("600");
  });

  it("ends with nothing changed when the restore point fails, saying what to run once it is fixed", async () => {
    for (const [before, text] of [
      [
        "",
        "the restore point could not be taken (the backup share is not mounted with encryption required; nothing was backed up.), so the upgrade stopped before it changed anything: release 0.9.0 runs as before. Once that is fixed, run the upgrade again: ",
      ],
      [
        'touch "$WORK/resume-fails"',
        "the restore point could not be taken (the backup share is not mounted with encryption required; nothing was backed up.), so the upgrade stopped before it changed anything, but what it stopped did not start again: ekklesia-install status says what is wrong, and the next backup starts it again. Then run the upgrade again: ",
      ],
    ] as const) {
      const target = await installation();
      const result = await upgrade(
        target,
        [
          'echo "the backup share is not mounted with encryption required; nothing was backed up." >"$WORK/restore-point-fails"',
          'printf "LIMIT_API_MEMORY=2G\\n" >"$WORK/given.env"; upgrade_answers_file="$WORK/given.env"',
          "confirm_name=main",
          before,
        ].join("\n"),
      );
      expect(result.code, before).toBe(1);
      expect(result.output, before).toContain(`${text}${next(target)}.`);
      for (const file of ["state/upgrade", "state/upgrade.answers", "state/releases/0.9.11"]) {
        expect(await target.exists(file), `${before} ${file}`).toBe(false);
      }
      expect((await contacted(target)).filter((line) => line.startsWith("exec "))).toEqual([]);
      expect(await leftovers(target), before).toEqual([]);
    }
  });
});

describe("an upgrade that stopped goes on (ADR 0102 §5, slice S9-2)", () => {
  it("hands over again from the restore point on, planning and contacting nothing", async () => {
    for (const step of ["install", "database"]) {
      const target = await installation();
      const result = await upgrade(target, `journal ${step}; kept`);
      expect(result.code, result.output).toBe(0);
      expect(await contacted(target)).toEqual([
        `exec state/releases/0.9.11 step=${step} run=${RUN}`,
      ]);
    }
  });

  it("verifies and clones the target again when its kept checkout is gone or changed", async () => {
    for (const before of [
      "journal install",
      'journal install; kept; echo changed >>"$WORK/state/releases/0.9.11/package.json"',
      'journal install; kept; git -C "$WORK/state/releases/0.9.11" checkout -q --detach "$(tag_commit 0.9.2)"',
      'journal install; kept; echo added >"$WORK/state/releases/0.9.11/deploy/added"',
      // Its status cannot be read: never taken for a clean checkout.
      'journal install; kept; git -C "$WORK/state/releases/0.9.11" rev-parse HEAD >/dev/null; printf "not an index" >"$WORK/state/releases/0.9.11/.git/index"; if git -C "$WORK/state/releases/0.9.11" status --porcelain >/dev/null 2>&1; then exit 9; fi',
    ]) {
      const target = await installation();
      const result = await upgrade(target, before);
      expect(result.code, result.output).toBe(0);
      const commit = await commitOf(target, "0.9.11");
      expect(result.output, before).toContain(
        `Release 0.9.11's checkout, kept for the upgrade (${target.work}/state/releases/0.9.11), is gone or changed: verifying it and cloning it again.`,
      );
      expect(await contacted(target), before).toEqual([
        "refs v0.9.11",
        "check 0.9.11 verify_only=0 verify_target=1",
        `history ${commit}`,
        "git clone",
        `exec state/releases/0.9.11 step=install run=${RUN}`,
      ]);
      const kept = await target.run(
        'git -C "$WORK/state/releases/0.9.11" rev-parse HEAD; git -C "$WORK/state/releases/0.9.11" status --porcelain',
        { answers: {} },
      );
      expect(kept.output.trim(), before).toBe(commit);
      expect(await leftovers(target), before).toEqual([]);
    }
    // GitHub's tag no longer names the commit the upgrade began with: nothing more is done.
    const moved = await installation();
    const result = await upgrade(
      moved,
      'journal install; git -C "$WORK/origin" tag -f v0.9.11 "$(tag_commit 0.9.2)" >/dev/null',
    );
    expect(result.code).toBe(1);
    const began = (await moved.lines("state/upgrade")).find((line) =>
      line.startsWith("to-revision="),
    );
    expect(result.output).toContain(
      `GitHub's release 0.9.11 now names commit ${await commitOf(moved, "0.9.2")}, not ${began?.slice(12)}, the commit this upgrade verified and began with; nothing more was changed.`,
    );
    expect(await moved.exists("state/upgrade")).toBe(true);
    expect(await moved.exists("state/releases/0.9.11")).toBe(false);
    expect((await contacted(moved)).filter((line) => line.startsWith("exec "))).toEqual([]);
  });

  it("starts what an interrupted restore point stopped again, then begins again with the plan", async () => {
    const quiesced = `printf "run=${RUN}\\nstopped=api audit\\nrestarting=\\n" >"$WORK/state/quiesced"; compose_up() { contacted "up $*"; }`;
    const target = await installation();
    const result = await upgrade(target, `journal restore-point; kept; ${quiesced}`);
    // It plans again, and needs the operator's confirmation again.
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the upgrade to release 0.9.11 stopped while it took its restore point; starting what it stopped again, then planning it again.",
    );
    expect(result.output).toMatch(
      / {2}Upgrade to: {2}release 0\.9\.11 \(commit [0-9a-f]{40}\), the release the interrupted upgrade went to/u,
    );
    expect(result.output).toContain("upgrading needs your confirmation");
    const log = await contacted(target);
    expect(log.slice(0, 2)).toEqual([
      "up quiesce --no-deps --no-recreate audit",
      "up quiesce --no-deps --no-recreate api",
    ]);
    // Release 0.9.11 again, as the interrupted upgrade went to it: no newest release was looked for.
    expect(log).not.toContain("git ls-remote");
    for (const file of ["state/upgrade", "state/quiesced", "state/releases/0.9.11"]) {
      expect(await target.exists(file), file).toBe(false);
    }

    const confirmed = await installation();
    const again = await upgrade(
      confirmed,
      `journal restore-point; kept; ${quiesced}; confirm_name=main`,
    );
    expect(again.code, again.output).toBe(0);
    expect((await contacted(confirmed)).slice(-1)).toEqual([
      `exec state/releases/0.9.11 step=install run=${RUN}`,
    ]);

    // What it stopped will not start: nothing else is done, and the journal stays.
    const stuck = await installation();
    const refused = await upgrade(
      stuck,
      `journal restore-point; ${quiesced}; compose_up() { return 1; }; confirm_name=main`,
    );
    expect(refused.code).toBe(1);
    expect(refused.output).toContain(
      "what the interrupted restore point stopped did not start again; nothing else was done.",
    );
    expect(await stuck.exists("state/upgrade")).toBe(true);
    expect(await contacted(stuck)).toEqual([]);
  });

  it("goes on only with the installed release's installer, or the target's from the restore point on", async () => {
    const other = "2".repeat(40);
    for (const [before, text] of [
      [
        'journal restore-point; tag_commit 0.9.11 >"$WORK/running-installer"',
        "the upgrade of instance main to release 0.9.11 stopped while it took its restore point, and release 0.9.0's installer goes on from there: ",
      ],
      [
        `journal install; echo ${other} >"$WORK/running-installer"`,
        `this installer is commit ${other}, and instance main is being upgraded from release 0.9.0 (commit ${INSTALLED}) to release 0.9.11 (commit `,
      ],
    ] as const) {
      const target = await installation();
      const result = await upgrade(target, `${before}; snapshot >"$WORK/before"`);
      expect(result.code, before).toBe(1);
      expect(result.output, before).toContain(text);
      expect(result.output, before).toContain(next(target));
      await target.run(`${SNAPSHOT}\nsnapshot >"$WORK/after"`, { answers: {} });
      expect(await target.read("after"), before).toBe(await target.read("before"));
      expect(await contacted(target), before).toEqual([]);
    }
  });

  it("refuses a damaged journal, a plan, and another target while an upgrade is under way", async () => {
    for (const [before, text] of [
      [
        'journal install; sed -i "s/^step=.*/step=bogus/" "$WORK/state/upgrade"',
        "upgrade journal (",
      ],
      ['journal install; sed -i "/^to-revision=/d" "$WORK/state/upgrade"', "upgrade journal ("],
      ['journal install; sed -i "/^run=/d" "$WORK/state/upgrade"', "upgrade journal ("],
      [
        "journal install; upgrade_plan=1",
        "instance main is being upgraded, from release 0.9.0 to release 0.9.11: a plan is made only before an upgrade begins. Run the upgrade again to go on: ",
      ],
      [
        "journal install; upgrade_to=0.9.2",
        "instance main is being upgraded to release 0.9.11: --to may name only that release. Nothing was changed.",
      ],
    ] as const) {
      const target = await installation();
      const result = await upgrade(target, before);
      expect(result.code, before).toBe(1);
      expect(result.output, before).toContain(text);
      expect(await contacted(target), before).toEqual([]);
      expect(await target.exists("state/upgrade"), before).toBe(true);
    }
  });

  it("refuses every other command that would start or change the instance until the upgrade ends", async () => {
    const refusal = (target: Installation) =>
      `instance main is being upgraded, from release 0.9.0 to release 0.9.11, and nothing else starts or changes it until the upgrade ends: this command was refused, and nothing was changed. Run the upgrade again to go on: ${next(target)}; or roll it back: ${rollbackCommand(target)}.`;
    for (const command of [
      "command_backup",
      "backup_check=1; command_backup",
      'lock_file="$WORK/lock"; maintenance_due',
      "answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.ekklesia.example.org; command_install",
      "configure_breach_check=off; command_configure",
    ]) {
      const target = await installation();
      const result = await upgrade(
        target,
        `journal install; printf "run=${RUN}\\nstopped=api audit\\nrestarting=\\n" >"$WORK/state/quiesced"; compose_up() { contacted "up $*"; }; touch "$WORK/state/first-use" "$WORK/etc/first-use"`,
        command,
      );
      expect(result.code, command).toBe(1);
      expect(result.output, command).toContain(refusal(target));
      // Not even what the restore point stopped is started again: the upgrade goes on with it stopped.
      expect(await contacted(target), command).toEqual([]);
      expect(await target.exists("state/quiesced"), command).toBe(true);
    }
    // Wherever a fenced instance is refused, so is one being upgraded (but by the upgrade itself).
    const code = await readFile(path.join(repositoryRoot, "deploy", "ekklesia-install"), "utf8");
    const functions = code.split(/\n(?=[a-z_]+\(\) \{\n)/u);
    // Each function's own body: the comments after it belong to the next.
    const fenced = functions
      .map((chunk) => chunk.slice(0, chunk.indexOf("\n}\n") + 1))
      .filter((body) => body.includes("refuse_fenced_instance\n"));
    expect(fenced.length).toBeGreaterThan(10);
    for (const body of fenced) {
      const name = body.slice(0, body.indexOf("("));
      // The upgrade itself, and its rollback (slice S9-3).
      if (name === "command_upgrade" || name === "command_rollback") {
        expect(body).not.toContain("refuse_upgrading_instance");
        continue;
      }
      expect(body, name).toMatch(
        /refuse_fenced_instance\n\s+(\[\[ "\$proxy_client_action" == list \]\] \|\| )?refuse_upgrading_instance\n/u,
      );
    }
  });

  it("says in status where the upgrade stands, and what goes on with it", async () => {
    const target = await installation();
    const result = await upgrade(
      target,
      "",
      [
        "for step in restore-point install database; do journal $step; upgrade_status_words; echo; done",
        'sed -i "s/^step=.*/step=bogus/" "$WORK/state/upgrade"; upgrade_status_words; echo',
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    const begun = "from release 0.9.0 to release 0.9.11, begun 2026-12-14T12:00:00Z; ";
    const goOn = `. To go on: ${next(target)}`;
    expect(result.output.trim().split("\n")).toEqual([
      `${begun}it was taking its restore point, and may have the Dashboard and its API stopped${goOn}`,
      `${begun}release 0.9.11's installer is starting it, from restore point run ${RUN}; the database is not changed yet${goOn}`,
      `${begun}release 0.9.11's installer is changing the database, from restore point run ${RUN}${goOn}`,
      `${begun}its journal (${target.work}/state/upgrade) is damaged${goOn}`,
    ]);
    const code = await readFile(path.join(repositoryRoot, "deploy", "ekklesia-install"), "utf8");
    const status = code.slice(code.indexOf("command_status() {"));
    expect(status.slice(0, status.indexOf("\n}\n"))).toContain(
      '! upgrade_under_way || say "Upgrade:       UNDER WAY, $(upgrade_status_words)"',
    );
  });
});

describe("the hand-over to the target's installer (ADR 0102 §5, slice S9-2)", () => {
  it("runs it in the installer's place, with the operator's input, the instance and the upgrade's answers, and nothing else of this run", async () => {
    for (const [before, args] of [
      ["", "upgrade --instance main"],
      [
        'echo LIMIT_API_MEMORY=2G >"$WORK/state/upgrade.answers"',
        "upgrade --instance main --answers ${WORK}/state/upgrade.answers",
      ],
    ] as const) {
      const target = await installation();
      const result = await target.run(
        [
          SETUP,
          JOURNAL,
          "journal install; kept",
          before,
          // `bash`, as the hand-over finds it: what it was given, which descriptors it has, and its input.
          `printf '#!/bin/bash\\necho "$@" >"$WORK/exec-args"; ls /proc/$$/fd | sort -n | tr "\\\\n" " " >"$WORK/exec-fds"; cat >"$WORK/exec-input"\\n' >"$WORK/bin/bash"; chmod +x "$WORK/bin/bash"`,
          'exec {lock_fd}>>"$WORK/lock"; echo "$lock_fd $operator_input" >"$WORK/descriptors"',
          'release_work="$(mktemp -d "$WORK/.main.release.XXXXXXXX")"',
          'upgrade_exec "$WORK/state/releases/0.9.11"',
          "echo NOT-HANDED-OVER",
        ].join("\n"),
        { answers: {}, typed: ["typed by the operator"] },
      );
      expect(result.code, result.output).toBe(0);
      expect(result.output).not.toContain("NOT-HANDED-OVER");
      expect(result.output).toContain(
        `==> Release 0.9.11's installer goes on with the upgrade: ${target.work}/state/releases/0.9.11/deploy/ekklesia-install`,
      );
      expect((await target.read("exec-args"))?.trim()).toBe(
        `${target.work}/state/releases/0.9.11/deploy/ekklesia-install ${args.replace("${WORK}", target.work)}`,
      );
      // The operator's input is its standard input; the lock and the descriptor it was kept on are not
      // handed on (the target's installer takes the lock again).
      expect(await target.read("exec-input")).toBe("typed by the operator\n");
      const [lock, input] = ((await target.read("descriptors")) ?? "").trim().split(" ");
      const descriptors = ((await target.read("exec-fds")) ?? "").trim().split(" ");
      expect(descriptors).not.toContain(lock);
      expect(descriptors).not.toContain(input);
      expect(await leftovers(target)).toEqual([]);
    }
  });
});

describe("the target's installer ends the upgrade (ADR 0102 §5 steps 6 to 8, slice S9-2)", () => {
  /** The target's installer, its install run stubbed: what it was run with, and what it set. */
  const TARGET = [
    'journal install; kept; tag_commit 0.9.11 >"$WORK/running-installer"',
    'echo "STORAGE_HOSTNAME=storage.ekklesia.example.org" >>"$WORK/etc/answers"',
    `printf "run=${RUN}\\nstopped=api audit\\nrestarting=\\n" >"$WORK/state/quiesced"`,
    'mkdir -p "$WORK/state/releases/0.9.0" "$WORK/state/releases/.0.9.12.incoming" "$WORK/images"',
    `echo "$install_id release 0.9.0 $INSTALLED" >"$WORK/images/${IMAGE}-previous"`,
    "install_run() {",
    '  contacted "install_run upgrading=$upgrading release=${answers[RELEASE]} prerelease=${answers[PRERELEASE]-} limit=${answers[LIMIT_API_MEMORY]-} given=${given_answers[LIMIT_API_MEMORY]-}"',
    '  release_version=0.9.11; source_revision="$(tag_commit 0.9.11)"; composition_kind=release; release_prerelease=false',
    "}",
    "report_readiness() { echo READINESS; }; write_record() { contacted record; }",
    'self_directory="$WORK/state/releases/0.9.11/deploy"',
  ].join("\n");

  it("runs the install of its own release with the upgrade's answers, then records the upgrade and removes what it needed", async () => {
    const target = await installation();
    const result = await upgrade(
      target,
      [
        TARGET,
        'printf "LIMIT_API_MEMORY=2G\\n" >"$WORK/state/upgrade.answers"',
        // Given to this run: only the instance and its roots count; the upgrade's answers are its own.
        "answers[LIMIT_API_MEMORY]=9G",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    const commit = await commitOf(target, "0.9.11");
    expect(await contacted(target)).toEqual([
      "install_run upgrading=1 release=0.9.11 prerelease= limit=2G given=1",
      "record",
      `image rm ${IMAGE}-previous`,
    ]);
    expect(result.output).toContain(
      "Instance main: release 0.9.11's installer goes on with its upgrade from release 0.9.0.",
    );
    expect(result.output).toContain(
      `Instance main is upgraded to release 0.9.11: release 0.9.11 (commit ${commit}).`,
    );
    expect(result.output).toContain(
      `Its installer is now release 0.9.11's, checked out at ${target.work}/state/releases/0.9.11:\n  sudo ${target.work}/state/releases/0.9.11/deploy/ekklesia-install status --instance main\nREADINESS`,
    );
    expect(await target.lines("state/history")).toEqual([
      expect.stringMatching(
        new RegExp(
          `^upgrade \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ 0\\.9\\.0 0\\.9\\.11 ${RUN}$`,
          "u",
        ),
      ),
    ]);
    // Its answers and installer kept, as an install run keeps them, for the next upgrade.
    const saved = await target.lines("etc/answers");
    expect(saved).toContain("LIMIT_API_MEMORY=2G");
    expect(saved).toContain("STORAGE_HOSTNAME=storage.ekklesia.example.org");
    expect(saved.filter((line) => /^(RELEASE|PRERELEASE|COMPOSITION)=/u.test(line))).toEqual([]);
    expect(await target.read("etc/installed-with")).toBe(
      `installer=${target.work}/state/releases/0.9.11/deploy/ekklesia-install\n`,
    );
    for (const file of [
      "state/upgrade",
      "state/upgrade.answers",
      "state/quiesced",
      "state/releases/0.9.0",
      "state/releases/.0.9.12.incoming",
      `images/${IMAGE}-previous`,
    ]) {
      expect(await target.exists(file), file).toBe(false);
    }
    expect(await target.exists("state/releases/0.9.11/deploy/ekklesia-install")).toBe(true);
  });

  it("consents to the target only as the upgrade did, and records an upgrade in its history once", async () => {
    const target = await installation();
    const result = await upgrade(
      target,
      [
        TARGET,
        'journal install true; echo "install 2026-12-01T00:00:00Z" >"$WORK/state/history"',
        `echo "upgrade 2026-12-14T12:30:00Z 0.9.0 0.9.11 ${RUN}" >>"$WORK/state/history"`,
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect((await contacted(target))[0]).toBe(
      // A default is no answer given: never kept.
      "install_run upgrading=1 release=0.9.11 prerelease=yes limit=768M given=",
    );
    expect(await target.lines("state/history")).toEqual([
      "install 2026-12-01T00:00:00Z",
      `upgrade 2026-12-14T12:30:00Z 0.9.0 0.9.11 ${RUN}`,
    ]);
  });

  it("keeps the upgrade under way when its install run stops, and says what goes on with it", async () => {
    for (const [stub, text] of [
      [
        'install_run() { contacted install_run; die "the services did not become healthy."; }',
        "ekklesia-install: the services did not become healthy.\n",
      ],
      [
        "install_run() { contacted install_run; owner_pending=1; }",
        "release 0.9.11 runs, but its install run left a step that needs a terminal pending (the initial owner), so the upgrade has not ended: run it again at a terminal: ",
      ],
    ] as const) {
      const target = await installation();
      const result = await upgrade(target, [TARGET, stub].join("\n"));
      expect(result.code, stub).toBe(1);
      expect(result.output, stub).toContain(text);
      expect(result.output, stub).toContain(
        `ekklesia-install: the upgrade of instance main to release 0.9.11 has not ended (ekklesia-install status says where it stands). Once what is said above is put right, run it again to go on: ${next(target)}\n`,
      );
      expect(await contacted(target), stub).toEqual(["install_run"]);
      for (const file of ["state/upgrade", "state/quiesced", `images/${IMAGE}-previous`]) {
        expect(await target.exists(file), `${stub} ${file}`).toBe(true);
      }
    }
  });

  /**
   * Images by tag, each `<installation> release <version> <commit>`, its id its content's digest:
   * tagging copies one, removing a tag removes the file.
   */
  const IMAGES = [
    "docker() {",
    '  local file="$WORK/images/${!#}"',
    '  case "$1 $2" in',
    `  "image inspect") [[ -f "$file" ]] || return 1; if [[ "$*" == *"{{.Id}}"* ]]; then sha256sum "$file" | cut -c 1-12; else cat "$file"; fi ;;`,
    `  "image rm") contacted "rm \${3#"${IMAGE}"}"; rm "$file" ;;`,
    `  tag*) contacted "tag \${2#"${IMAGE}"} \${3#"${IMAGE}"}"; cp "$WORK/images/$2" "$WORK/images/$3" ;;`,
    '  *) contacted "docker $*"; return 1 ;;',
    "  esac",
    "}",
    'image() { echo "$install_id release $1 $(tag_commit $1)${2-}" >"$WORK/images/' +
      IMAGE +
      '${3-}"; }',
    'mkdir -p "$WORK/images"',
    'composition_kind=release; set_installation_id "$install_id"',
    'release_version=0.9.11; source_revision="$(tag_commit 0.9.11)"; release_manifest_sha256="$(printf %064d 1)"',
    `release_repository=${REPOSITORY}; release_prerelease=false`,
    "journal install",
    // Release 0.9.0's image is the one the record names, at INSTALLED.
    `from_image() { echo "$install_id release 0.9.0 $INSTALLED" >"$WORK/images/${IMAGE}$1"; }`,
    'images() { (cd "$WORK/images" && for f in *; do echo "${f#' +
      IMAGE +
      '} $(cut -d " " -f 3 "$f")"; done); }',
  ].join("\n");

  it("switches the installation to the target's image and record, keeping the installed one's image, once", async () => {
    const target = await installation();
    const result = await target.run(
      [
        SETUP,
        JOURNAL,
        IMAGES,
        'from_image ""; image 0.9.11 "" -upgrade',
        'upgrade_switch; images >"$WORK/after-first"; cp "$WORK/contacted" "$WORK/contacted-first"',
        'upgrade_switch; images >"$WORK/after-second"',
      ].join("\n"),
      { answers: {} },
    );
    expect(result.code, result.output).toBe(0);
    const commit = await commitOf(target, "0.9.11");
    expect(result.output).toContain(
      `    Release 0.9.11's image is now ${IMAGE}; release 0.9.0's is kept as ${IMAGE}-previous until the upgrade ends.`,
    );
    expect(await target.lines("contacted-first")).toEqual(
      [" -previous", "-upgrade ", "-upgrade"].map((line, index) =>
        index < 2 ? `tag ${line}` : `rm ${line}`,
      ),
    );
    expect(await target.lines("after-first")).toEqual([` 0.9.11`, "-previous 0.9.0"]);
    // Again, nothing more is done.
    expect(await target.lines("contacted")).toEqual(await target.lines("contacted-first"));
    expect(await target.lines("after-second")).toEqual(await target.lines("after-first"));
    expect(await target.read("etc/composition")).toBe(
      `kind=release\nrevision=${commit}\nversion=0.9.11\nmanifest-sha256=${"0".repeat(63)}1\nrepository=${REPOSITORY}\ninstalled-as-prerelease=false\n`,
    );
  });

  it("finishes a switch that was interrupted, and refuses one it cannot finish, changing nothing", async () => {
    for (const [before, tags] of [
      // The installed image kept, and nothing else.
      [
        'from_image ""; from_image -previous; image 0.9.11 "" -upgrade',
        ["tag -upgrade ", "rm -upgrade"],
      ],
      // The target's image in its place, its record not yet written.
      ['image 0.9.11 ""; from_image -previous; image 0.9.11 "" -upgrade', ["rm -upgrade"]],
      // Its record written, the -upgrade tag not yet removed.
      [
        'image 0.9.11 ""; from_image -previous; image 0.9.11 "" -upgrade; composition_content >"$WORK/etc/composition"',
        ["rm -upgrade"],
      ],
    ] as const) {
      const target = await installation();
      const result = await target.run(
        [SETUP, JOURNAL, IMAGES, before, "upgrade_switch", 'images >"$WORK/after"'].join("\n"),
        { answers: {} },
      );
      expect(result.code, `${before}\n${result.output}`).toBe(0);
      const done = (await target.lines("contacted")).filter(
        (line) => !line.startsWith("tag  -previous"),
      );
      expect(done, before).toEqual(tags);
      expect(await target.lines("after"), before).toEqual([" 0.9.11", "-previous 0.9.0"]);
      expect(await target.read("etc/composition"), before).toContain("version=0.9.11\n");
    }
    for (const [before, text] of [
      [
        'from_image ""',
        `release 0.9.11's image, which the upgrade's plan built as ${IMAGE}-upgrade, is gone or not that release's; nothing more was changed.`,
      ],
      [
        'from_image ""; image 0.9.2 "" -upgrade',
        `release 0.9.11's image, which the upgrade's plan built as ${IMAGE}-upgrade, is gone or not that release's; nothing more was changed.`,
      ],
      [
        'image 0.9.2 ""; image 0.9.11 "" -upgrade',
        `the image ${IMAGE} is neither release 0.9.0's nor release 0.9.11's; nothing more was changed.`,
      ],
      [
        'image 0.9.11 ""; image 0.9.11 "" -upgrade',
        `release 0.9.0's image is not kept as ${IMAGE}-previous, so it could not be started again; nothing more was changed.`,
      ],
      [
        'image 0.9.11 ""; from_image -previous; image 0.9.11 " another" -upgrade; composition_content >"$WORK/etc/composition"',
        `the image ${IMAGE}-upgrade is not the one ${IMAGE} names; it was left as it is. Nothing more was changed.`,
      ],
    ] as const) {
      const target = await installation();
      const result = await target.run(
        [
          SETUP,
          JOURNAL,
          IMAGES,
          before,
          'cat "$WORK/etc/composition" >"$WORK/record-before"',
          "upgrade_switch",
        ].join("\n"),
        { answers: {} },
      );
      expect(result.code, before).toBe(1);
      expect(result.output, before).toContain(text);
      expect(await target.read("contacted"), before).toBeUndefined();
      expect(await target.read("etc/composition"), before).toBe(await target.read("record-before"));
    }
  });

  it("holds its own composition to the journal's, and the record to the release it upgrades from or to", async () => {
    for (const [before, code, text] of [
      ["", 0, "CHECKED"],
      [
        'source_revision="$(tag_commit 0.9.11)"; composition_content >"$WORK/etc/composition"',
        0,
        "CHECKED",
      ],
      ["composition 0.9.2", 1, "instance main's composition record names 0.9.2 "],
      [
        'release_version=0.9.2; source_revision="$(tag_commit 0.9.2)"',
        1,
        "this run's composition, release 0.9.2 (commit ",
      ],
    ] as const) {
      const target = await installation();
      const result = await target.run(
        [
          SETUP,
          JOURNAL,
          "journal install",
          'composition_kind=release; release_version=0.9.11; source_revision="$(tag_commit 0.9.11)"; release_manifest_sha256="$(printf %064d 1)"',
          `release_repository=${REPOSITORY}`,
          before,
          "upgrade_composition_check && echo CHECKED",
        ].join("\n"),
        { answers: {} },
      );
      expect(result.code, before).toBe(code);
      expect(result.output, before).toContain(text);
    }
  });

  it("applies only the migrations shown when the upgrade was confirmed, without asking again", async () => {
    for (const [plan, code, text] of [
      [
        `Migration plan (24 applied, 1 pending, 0 approval-blocked):\\n${PENDING.trim()}\\n`,
        0,
        "APPLIED",
      ],
      [
        `Migration plan (24 applied, 2 pending, 0 approval-blocked):\\n${PENDING.trim()}\\n- [pending] core:0025-later sha256=cc\\n`,
        1,
        "the migrations release 0.9.11 would apply now are not the ones shown when the upgrade was confirmed (1 then, 2 now), so none was applied, and the upgrade stops here.",
      ],
      [
        "Migration plan (24 applied, 1 pending, 0 approval-blocked):\\n- [pending] core:0024-next sha256=dd\\n",
        1,
        "are not the ones shown when the upgrade was confirmed (1 then, 1 now)",
      ],
    ] as const) {
      const target = await installation();
      const result = await target.run(
        [
          SETUP,
          JOURNAL,
          "journal database",
          `printf "${plan}" >"$WORK/migrations"`,
          'mkdir -p "$WORK/state/logs"; release_version=0.9.11; upgrading=1',
          "act_migrations && echo APPLIED",
        ].join("\n"),
        { answers: {} },
      );
      expect(result.code, plan).toBe(code);
      expect(result.output, plan).toContain(text);
      const applied = (await contacted(target)).filter((line) => line.includes("apply-migrations"));
      expect(applied, plan).toEqual(
        code === 0
          ? ["compose run --rm --no-deps -T migrations node core/dist/cli/apply-migrations.js"]
          : [],
      );
    }
  });

  it("marks the first step that can write to PostgreSQL in the journal before it runs, and only that", async () => {
    // Each step, run as run_step runs it: its inputs changed, its act saying what the journal held.
    const stub = (step: string) => {
      const name = step.replaceAll("-", "_");
      return `inputs_${name}() { echo new; }; act_${name}() { contacted "${step} step=$(recorded_upgrade step)"; }; verify_${name}() { :; }`;
    };
    const steps = [
      ...["compose", "data-services", "cluster-isolation", "provision", "services", "ingress"].map(
        stub,
      ),
      "step_recorded_inputs() { echo old; }; mark_step() { :; }; write_record() { :; }",
    ].join("\n");
    const run = async (script: string) => {
      const target = await installation();
      const result = await target.run([SETUP, JOURNAL, steps, script].join("\n"), { answers: {} });
      return { target, result };
    };
    // Cluster isolation, run again, is the first: it revokes connections on the live cluster.
    const isolated = await run(
      [
        "journal install; upgrading=1; step_number=0",
        'for step in compose data-services cluster-isolation provision services ingress; do run_step "$step" "it"; done',
      ].join("\n"),
    );
    expect(isolated.result.code, isolated.result.output).toBe(0);
    expect(await contacted(isolated.target)).toEqual([
      "compose step=install",
      "data-services step=install",
      "cluster-isolation step=database",
      "provision step=database",
      "services step=database",
      "ingress step=database",
    ]);
    // Cluster isolation done already, and verified: provisioning is the first.
    const provisioned = await run(
      [
        "journal install; upgrading=1; step_number=0",
        'step_recorded_inputs() { [[ "$1" == cluster-isolation ]] && echo new || echo old; }',
        'for step in data-services cluster-isolation provision; do run_step "$step" "it"; done',
      ].join("\n"),
    );
    expect(provisioned.result.code, provisioned.result.output).toBe(0);
    expect(await contacted(provisioned.target)).toEqual([
      "data-services step=install",
      "provision step=database",
    ]);
    // Interrupted after cluster isolation, before provisioning: the journal and status say the
    // database may have changed, never that it has not.
    const interrupted = await run(
      [
        "journal install; upgrading=1; step_number=0",
        "export EKKLESIA_INSTALL_FAULT=provision:before",
        'for step in cluster-isolation provision; do run_step "$step" "it"; done',
      ].join("\n"),
    );
    expect(interrupted.result.code).not.toBe(0);
    expect(interrupted.result.output).toContain("fault injected at provision:before");
    expect(await contacted(interrupted.target)).toEqual(["cluster-isolation step=database"]);
    expect(await interrupted.target.lines("state/upgrade")).toContain("step=database");
    const status = await interrupted.target.run([SETUP, "upgrade_status_words"].join("\n"), {
      answers: {},
    });
    expect(status.output).toContain(
      `release 0.9.11's installer is changing the database, from restore point run ${RUN}`,
    );
    // An install run that is no upgrade's leaves an upgrade's journal as it is.
    const other = await run(
      ["journal install; upgrading=0; step_number=0", 'run_step provision "it"'].join("\n"),
    );
    expect(other.result.code, other.result.output).toBe(0);
    expect(await contacted(other.target)).toEqual(["provision step=install"]);
    // Every step the list names is an install step, in the order install runs them.
    const code = await readFile(path.join(repositoryRoot, "deploy", "ekklesia-install"), "utf8");
    const listed = /readonly UPGRADE_DATABASE_STEPS=\(([^)]*)\)/u.exec(code)?.[1]?.split(" ") ?? [];
    const order =
      /\nreadonly STEPS=\(([^)]*)\)/u.exec(code)?.[1]?.split(/\s+/u).filter(Boolean) ?? [];
    expect(listed).toEqual([
      "cluster-isolation",
      "provision",
      "migrations",
      "superuser-password",
      "services",
      "owner",
    ]);
    expect(listed.map((step) => order.indexOf(step))).toEqual(
      [...listed.map((step) => order.indexOf(step))].sort((a, b) => a - b),
    );
    expect(listed.every((step) => order.includes(step))).toBe(true);
  });

  it("ends only with Doctor passing the audit's and the event log's protections too", async () => {
    for (const [upgrading, gate] of [
      ["1", ",audit.capture,events.log"],
      ["0", ""],
    ] as const) {
      const target = await installation();
      const result = await target.run(
        [
          SETUP,
          'mkdir -p "$WORK/state/audit"; touch "$WORK/state/audit/checkpoints.json"',
          `upgrading=${upgrading}; act_doctor`,
        ].join("\n"),
        { answers: {} },
      );
      expect(result.code, result.output).toBe(0);
      expect(await contacted(target)).toEqual([
        `compose run --rm --no-deps -T migrate node core/dist/cli/doctor.js --require database.roles,database.privileges,database.owner-rights,audit.privileges,audit.worker${gate}`,
      ]);
    }
  });
});

describe("rolling an upgrade back (ADR 0102 §5, slice S9-3)", () => {
  /**
   * Images by tag, as the target's install run left them; release 0.9.0's install run, the in-place
   * restore (restore_attended, slice S8-5's own tests) and a terminal ($WORK/terminal), stubbed.
   */
  const ROLLBACK = [
    "docker() {",
    '  local file="$WORK/images/${!#}"',
    '  case "$1 $2" in',
    `  "image inspect") [[ -f "$file" ]] || return 1; if [[ "$*" == *"{{.Id}}"* ]]; then sha256sum "$file" | cut -c 1-12; else cat "$file"; fi ;;`,
    `  "image rm") contacted "rm \${3#"${IMAGE}"}"; rm "$file" ;;`,
    `  tag*) contacted "tag \${2#"${IMAGE}"} \${3#"${IMAGE}"}"; cp "$WORK/images/$2" "$WORK/images/$3" ;;`,
    '  *) contacted "docker $*"; return 1 ;;',
    "  esac",
    "}",
    'mkdir -p "$WORK/images"; set_installation_id "$install_id"',
    // Release 0.9.0's at INSTALLED, the commit the record and the journal name.
    'image() { echo "$install_id release $1 $([[ $1 == 0.9.0 ]] && echo "$INSTALLED" || tag_commit $1)" >"$WORK/images/' +
      IMAGE +
      '${2-}"; }',
    'images() { (cd "$WORK/images" && for f in *; do echo "${f#' +
      IMAGE +
      '} $(cut -d " " -f 3 "$f")"; done); }',
    // As the target's install run leaves it once switched: its image and record the installation's,
    // release 0.9.0's image kept as -previous.
    'switched() { image 0.9.11; image 0.9.0 -previous; composition 0.9.11; sed -i "s/^revision=.*/revision=$(tag_commit 0.9.11)/" "$WORK/etc/composition"; }',
    // Not switched: release 0.9.0's image as the installation's, the target's beside it (the plan's).
    "unswitched() { image 0.9.0; image 0.9.11 -upgrade; }",
    "install_run() {",
    '  contacted "install_run rolling_back=$rolling_back upgrading=$upgrading composition=$(recorded_composition version) prerelease=${answers[PRERELEASE]-} limit=${answers[LIMIT_API_MEMORY]-} rollback=$(recorded_upgrade rollback-way)"',
    '  [[ ! -f "$WORK/install-fails" ]] || die "the services did not become healthy."',
    "}",
    "restore_attended() {",
    '  contacted "restore $restore_mode run=$restore_run composition=$(recorded_composition version) image=$(cut -d " " -f 4 "$WORK/images/' +
      IMAGE +
      '") rollback=$(recorded_upgrade rollback-way) in_place_command=$in_place_command"',
    '  mkdir -p "$WORK/state/in-place"',
    '  printf "result=restored\\nrun=%s\\nreplaced=0a0b0c0d\\nupgrade-rollback=%s\\n" "$restore_run" "$(recorded_upgrade started)" >"$WORK/state/in-place/record"',
    "}",
    'recovery_attended() { [[ -f "$WORK/terminal" ]]; }',
    "owner_role_and_database() { echo ekklesia_owner ekklesia; }",
    "report_readiness() { echo READINESS; }; write_record() { contacted record; }",
    `printf "run=${RUN}\\nstopped=api audit\\nrestarting=\\n" >"$WORK/state/quiesced"`,
    'printf "LIMIT_API_MEMORY=2G\\n" >"$WORK/state/upgrade.answers"',
    // Made once: a rollback run again on the same installation finds the history the first left.
    '[[ -f "$WORK/state/history" ]] || echo "install 2026-12-01T00:00:00Z" >"$WORK/state/history"',
    'grep -q STORAGE_HOSTNAME "$WORK/etc/answers" || echo "STORAGE_HOSTNAME=storage.ekklesia.example.org" >>"$WORK/etc/answers"',
  ].join("\n");

  async function rollback(
    target: Installation,
    before: string,
    script = "confirm_name=main; command_rollback",
  ): Promise<{ code: number | null; output: string }> {
    return target.run([SETUP, SNAPSHOT, JOURNAL, ROLLBACK, before, script].join("\n"), {
      answers: {},
    });
  }

  const gone = [
    "state/upgrade",
    "state/upgrade.answers",
    "state/quiesced",
    "state/releases/0.9.11",
  ];

  it("starts the installed release again by its own install run, while the database is not changed", async () => {
    for (const [before, tags, previous] of [
      // The target's install run switched the installation: switched back, its image kept as -upgrade.
      ["journal install; kept; switched", ["tag  -upgrade", "tag -previous "], true],
      // It had not switched yet (or stopped between its two tags): nothing to switch back.
      ["journal install; kept; unswitched; image 0.9.0 -previous", [], true],
      // The restore point stopped before it was taken: no run.
      ["journal restore-point; kept; unswitched", [], false],
    ] as const) {
      const target = await installation();
      const result = await rollback(target, before);
      expect(result.code, `${before}\n${result.output}`).toBe(0);
      expect(await contacted(target), before).toEqual([
        ...tags,
        // Release 0.9.0's own install run, with its saved answers, never the upgrade's.
        "install_run rolling_back=1 upgrading=0 composition=0.9.0 prerelease= limit=768M rollback=restart",
        "record",
        // The installed release's image is the installation's again: its -previous tag alone goes.
        ...(previous ? ["rm -previous"] : []),
      ]);
      expect(result.output, before).toContain(
        "Rolling back instance main's upgrade to release 0.9.11: the upgrade has not changed its database, so release 0.9.0 starts again, with its data as it is.",
      );
      expect(result.output, before).toContain(
        "==> Rolling back instance main's upgrade to release 0.9.11: release 0.9.0 starts again.",
      );
      expect(result.output, before).toContain(
        `Instance main's upgrade to release 0.9.11 is rolled back: it runs release 0.9.0 again (commit ${INSTALLED}).`,
      );
      expect(result.output, before).toContain(
        `Release 0.9.11's image is kept as ${IMAGE}-upgrade, which an upgrade to it uses again; to remove it: docker image rm ${IMAGE}-upgrade`,
      );
      expect(result.output, before).toContain(
        "Rolled back: release 0.9.11, to release 0.9.0\nREADINESS",
      );
      const run = before.startsWith("journal restore-point") ? "-" : RUN;
      expect(await target.lines("state/history"), before).toEqual([
        "install 2026-12-01T00:00:00Z",
        expect.stringMatching(
          new RegExp(
            `^rollback \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ 0\\.9\\.0 0\\.9\\.11 ${run} restart$`,
            "u",
          ),
        ),
      ]);
      expect(await target.read("etc/composition"), before).toBe(
        `kind=release\nrevision=${INSTALLED}\nversion=0.9.0\nmanifest-sha256=${"0".repeat(64)}\nrepository=${REPOSITORY}\ninstalled-as-prerelease=false\n`,
      );
      const commit = await commitOf(target, "0.9.11");
      expect(await target.read(`images/${IMAGE}`), before).toContain(` 0.9.0 ${INSTALLED}\n`);
      expect(await target.read(`images/${IMAGE}-upgrade`), before).toContain(` 0.9.11 ${commit}\n`);
      expect(await target.exists(`images/${IMAGE}-previous`), before).toBe(false);
      for (const file of gone) expect(await target.exists(file), `${before} ${file}`).toBe(false);
      // Release 0.9.0's installer stays the installation's.
      expect(await target.read("etc/installed-with")).toBe(
        "installer=/srv/ekklesia-0.9.0/deploy/ekklesia-install\n",
      );
    }
  });

  it("restores the restore point in place, attended, once the upgrade has begun to change the database", async () => {
    const target = await installation();
    const result = await rollback(
      target,
      'journal database; kept; switched; touch "$WORK/terminal"',
    );
    expect(result.code, result.output).toBe(0);
    // Switched back before the restore, which checks the run's composition against the record's; the
    // journal names the way before anything is changed.
    expect(await contacted(target)).toEqual([
      "tag  -upgrade",
      "tag -previous ",
      `restore in-place run=${RUN} composition=0.9.0 image=${INSTALLED} rollback=in-place in_place_command=1`,
      "record",
      "rm -previous",
    ]);
    for (const line of [
      `Rolling back instance main's upgrade to release 0.9.11: the upgrade has begun to change its database, so release 0.9.0 starts again with its restore point, backup run ${RUN}, restored in place:`,
      `  - everything recorded since run ${RUN} was taken is lost from it; the upgrade stopped the Dashboard and its API then;`,
      "  - it is attended: R and R′ from recovery record 1 are typed at this terminal.",
      "A rollback is never undone: the upgrade does not go on once it is confirmed (you may upgrade again afterwards).",
      `==> Rolling back instance main's upgrade to release 0.9.11: release 0.9.0, with its restore point, run ${RUN}, restored in place.`,
      `Its restore point, backup run ${RUN}, was restored in place. What the upgrade left is kept aside: the database ekklesia_replaced_0a0b0c0d, the volume ekklesia-main_object-storage-data-replaced-0a0b0c0d and ${target.work}/state/modules.replaced-0a0b0c0d.`,
      // Once the rollback has ended, the restore's own command removes it.
      `Once you are satisfied with the installation, remove it: sudo /srv/ekklesia-0.9.0/deploy/ekklesia-install restore --mode in-place --instance main --answers ${target.work}/etc/answers --remove-replaced`,
    ]) {
      expect(result.output).toContain(line);
    }
    expect(await target.lines("state/history")).toEqual([
      "install 2026-12-01T00:00:00Z",
      expect.stringMatching(
        new RegExp(`^rollback \\S+ 0\\.9\\.0 0\\.9\\.11 ${RUN} in-place$`, "u"),
      ),
    ]);
    for (const file of gone) expect(await target.exists(file), file).toBe(false);
  });

  it("asks for the instance's name first, and at a terminal when it restores, changing nothing without it", async () => {
    for (const [before, script, text] of [
      [
        "journal install; kept; switched",
        "command_rollback",
        "Rolling back instance main's upgrade to release 0.9.11 needs the instance's name typed: --confirm main, or a terminal.",
      ],
      [
        "journal install; kept; switched",
        "confirm_name=other; command_rollback",
        "the name typed does not match; nothing was changed.",
      ],
      [
        "journal database; kept; switched",
        "confirm_name=main; command_rollback",
        "this rollback restores the upgrade's restore point in place, which is attended: it asks for R and R′ from recovery record 1, never kept on a host. Run it at a terminal; nothing was changed.",
      ],
    ] as const) {
      const target = await installation();
      const result = await rollback(
        target,
        `${before}; snapshot >"$WORK/before"`,
        `${script}; exit 0`,
      );
      expect(result.code, script).toBe(1);
      expect(result.output, script).toContain(text);
      await target.run(`${SNAPSHOT}\nsnapshot >"$WORK/after"`, { answers: {} });
      expect(await target.read("after"), script).toBe(await target.read("before"));
      expect(await contacted(target), script).toEqual([]);
    }
  });

  it("refuses with no upgrade under way, one recorded as done, another installer, a damaged journal or a fence", async () => {
    const other = "2".repeat(40);
    for (const [before, text] of [
      [
        "",
        "instance main has no upgrade under way, so there is nothing to roll back. An upgrade that has ended is not rolled back, and an in-place restore does not undo it: that restores only a run made by the release the installation runs now. Nothing was changed.",
      ],
      [
        `journal install; echo "upgrade 2026-12-14T12:30:00Z 0.9.0 0.9.11 ${RUN}" >>"$WORK/state/history"`,
        "instance main's upgrade to release 0.9.11 is recorded as done, and only its last steps are left: it is no longer rolled back. Run the upgrade again to finish it: ",
      ],
      [
        'journal install; tag_commit 0.9.11 >"$WORK/running-installer"',
        "only that release's installer rolls it back. Run: ",
      ],
      [
        `journal install; echo ${other} >"$WORK/running-installer"`,
        `this installer is commit ${other}, and instance main is being upgraded from release 0.9.0 (commit ${INSTALLED}): `,
      ],
      [
        'journal install; printf "rollback=2026-12-14T13:00:00Z\\nrollback-way=sideways\\n" >>"$WORK/state/upgrade"',
        "upgrade journal (",
      ],
      ['journal install; sed -i "/^started=/d" "$WORK/state/upgrade"', "upgrade journal ("],
      [
        'journal install; echo "at=2026-12-14T13:00:00Z" >"$WORK/state/fenced"',
        "instance main is fenced (since ",
      ],
    ] as const) {
      const target = await installation();
      const result = await rollback(
        target,
        `${before ? `${before}; ` : ""}kept; switched; snapshot >"$WORK/before"`,
      );
      expect(result.code, before).toBe(1);
      expect(result.output, before).toContain(text);
      await target.run(`${SNAPSHOT}\nsnapshot >"$WORK/after"`, { answers: {} });
      expect(await target.read("after"), before).toBe(await target.read("before"));
      expect(await contacted(target), before).toEqual([]);
    }
  });

  it("goes on with the way it began, and the upgrade never goes on once it has begun", async () => {
    const target = await installation();
    const begun =
      'printf "rollback=2026-12-14T13:00:00Z\\nrollback-way=restart\\n" >>"$WORK/state/upgrade"';
    const refused = await rollback(
      target,
      `journal install; kept; switched; ${begun}`,
      "command_upgrade",
    );
    expect(refused.code).toBe(1);
    expect(refused.output).toContain(
      `instance main's upgrade to release 0.9.11 is being rolled back, and a rollback is never undone by the upgrade: run the rollback again to finish it: ${rollbackCommand(target)}. Then upgrade again, if you choose. Nothing was changed.`,
    );
    const other = await rollback(target, "", "command_backup");
    expect(other.code).toBe(1);
    expect(other.output).toContain(
      `instance main's upgrade from release 0.9.0 to release 0.9.11 is being rolled back, and nothing else starts or changes it until the rollback ends: this command was refused, and nothing was changed. Run the rollback again to finish it: ${rollbackCommand(target)}.`,
    );
    const status = await rollback(target, "", "upgrade_status_words; echo; upgrade_stopped_note");
    expect(status.output).toContain(
      `from release 0.9.0 to release 0.9.11, begun 2026-12-14T12:00:00Z; being rolled back to release 0.9.0 (its database was not changed: release 0.9.0 starts again), from restore point run ${RUN}, since 2026-12-14T13:00:00Z. To finish it: ${rollbackCommand(target)}`,
    );
    expect(await contacted(target)).toEqual([]);
    // No confirmation again: it goes on, even from a journal now saying the database step.
    const goesOn = await rollback(
      target,
      'sed -i "s/^step=.*/step=database/" "$WORK/state/upgrade"',
      "command_rollback",
    );
    expect(goesOn.code, goesOn.output).toBe(0);
    expect(goesOn.output).toContain(
      "Instance main: going on with the rollback of its upgrade to release 0.9.11, begun 2026-12-14T13:00:00Z.",
    );
    expect((await contacted(target))[2]).toBe(
      "install_run rolling_back=1 upgrading=0 composition=0.9.0 prerelease= limit=768M rollback=restart",
    );
    expect(await target.exists("state/upgrade")).toBe(false);
  });

  it("finishes a rollback whose restore in place ended, without restoring again", async () => {
    const target = await installation();
    const result = await rollback(
      target,
      [
        "journal database; kept",
        "image 0.9.0; image 0.9.11 -upgrade",
        'printf "rollback=2026-12-14T13:00:00Z\\nrollback-way=in-place\\n" >>"$WORK/state/upgrade"',
        'mkdir -p "$WORK/state/in-place"',
        `printf "result=restored\\nrun=${RUN}\\nreplaced=0a0b0c0d\\nupgrade-rollback=2026-12-14T12:00:00Z\\n" >"$WORK/state/in-place/record"`,
      ].join("\n"),
      "command_rollback",
    );
    expect(result.code, result.output).toBe(0);
    expect(await contacted(target)).toEqual(["record"]);
    expect(result.output).toContain("Rolled back: release 0.9.11, to release 0.9.0");
  });

  it("keeps the rollback under way when it stops, and says what goes on with it", async () => {
    const target = await installation();
    const result = await rollback(
      target,
      'journal install; kept; switched; touch "$WORK/install-fails"',
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `ekklesia-install: the rollback of instance main's upgrade to release 0.9.11 has not ended (ekklesia-install status says where it stands). Once what is said above is put right, run it again to go on: ${rollbackCommand(target)}\n`,
    );
    expect(await target.read("state/upgrade")).toContain("rollback-way=restart\n");
    for (const file of gone) expect(await target.exists(file), file).toBe(true);
  });

  it("records each attempt's rollback once, by when it began, also with no restore point", async () => {
    const target = await installation();
    // An earlier attempt at the same upgrade, rolled back before it had a restore point too.
    const earlier = "rollback 2026-12-13T09:00:00Z 0.9.0 0.9.11 - restart";
    const stopped = await rollback(
      target,
      [
        `echo "${earlier}" >>"$WORK/state/history"`,
        "journal restore-point; kept; unswitched",
        "export EKKLESIA_INSTALL_FAULT=rollback:history",
      ].join("\n"),
    );
    expect(stopped.code, stopped.output).not.toBe(0);
    expect(stopped.output).toContain("fault injected at rollback:history");
    const begun = (await target.lines("state/upgrade")).find((line) =>
      line.startsWith("rollback="),
    );
    expect(begun).toMatch(/^rollback=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u);
    // This attempt's own line, by the moment its journal records: the earlier one does not stand
    // for it, though both name no run.
    const line = `rollback ${begun?.slice("rollback=".length)} 0.9.0 0.9.11 - restart`;
    expect(await target.lines("state/history")).toEqual([
      "install 2026-12-01T00:00:00Z",
      earlier,
      line,
    ]);
    // Run again, it goes on from its journal and does not record itself twice.
    const goesOn = await rollback(target, "", "command_rollback");
    expect(goesOn.code, goesOn.output).toBe(0);
    expect(goesOn.output).toContain(
      `Instance main: going on with the rollback of its upgrade to release 0.9.11, begun ${begun?.slice("rollback=".length)}.`,
    );
    expect(await target.lines("state/history")).toEqual([
      "install 2026-12-01T00:00:00Z",
      earlier,
      line,
    ]);
    expect(await target.exists("state/upgrade")).toBe(false);
  });

  it("switches back once, finishing one that was interrupted, and refuses one it cannot do", async () => {
    for (const [before, code, expected] of [
      // Interrupted after the target's image was kept as -upgrade.
      ["switched; image 0.9.11 -upgrade", 0, ["tag  -upgrade", "tag -previous "]],
      // Interrupted after the tag, before the record.
      ["switched; image 0.9.0; image 0.9.11 -upgrade", 0, []],
      [
        'switched; rm "$WORK/images/' + IMAGE + '-previous"',
        1,
        "release 0.9.0's image is not kept as " +
          IMAGE +
          "-previous, so it could not be started again; nothing more was changed.",
      ],
      [
        "switched; image 0.9.2",
        1,
        `the image ${IMAGE} is neither release 0.9.0's nor release 0.9.11's; nothing more was changed.`,
      ],
    ] as const) {
      const target = await installation();
      const result = await rollback(
        target,
        `journal install; kept; ${before}`,
        "rollback_switch_back; rollback_switch_back; images",
      );
      expect(result.code, `${before}\n${result.output}`).toBe(code);
      if (code === 0) {
        expect(await contacted(target), before).toEqual(expected);
        expect(await target.read("etc/composition"), before).toContain(
          `revision=${INSTALLED}\nversion=0.9.0\n`,
        );
      } else {
        expect(result.output, before).toContain(expected as string);
        expect(await target.read("etc/composition"), before).toContain("version=0.9.11\n");
      }
    }
  });

  it("puts the image step's record back too, so the installed release's own install run accepts it", async () => {
    // As the target's install run leaves it once past its image step: that step recorded for release
    // 0.9.11's composition (SETUP's `x`), or (killed before it) not recorded at all.
    const accepted = [
      "rollback_switch_back",
      `composition_kind=release release_version=0.9.0 source_revision="$INSTALLED" release_manifest_sha256="$(printf %064d 0)" release_repository=${REPOSITORY}`,
      "refuse_unintended_upgrade",
      'if [[ -e "$WORK/state/steps/image" ]]; then [[ "$(step_recorded_inputs image)" == "$(inputs_image)" ]] && echo "IMAGE STEP: 0.9.0"; else echo "IMAGE STEP: none"; fi',
    ].join("\n");
    for (const [before, expected] of [
      ["journal database; kept; switched", "IMAGE STEP: 0.9.0"],
      ['journal install; kept; switched; rm "$WORK/state/steps/image"', "IMAGE STEP: none"],
      // Switched back already, its record not: a rollback run again finishes it.
      ["journal database; kept; image 0.9.0; image 0.9.11 -upgrade", "IMAGE STEP: 0.9.0"],
    ] as const) {
      const target = await installation();
      const result = await rollback(target, before, accepted);
      expect(result.code, `${before}\n${result.output}`).toBe(0);
      expect(result.output, before).toContain(`${expected}\n`);
    }
  });

  it("is offered wherever the upgrade says what goes on, until the upgrade is recorded as done", async () => {
    const target = await installation();
    const result = await rollback(
      target,
      "journal install; kept; switched",
      "rollback_possible && echo possible; upgrade_stopped_note",
    );
    expect(result.output).toContain("possible\n");
    expect(result.output).toContain(
      `ekklesia-install: or roll it back to release 0.9.0: ${rollbackCommand(target)}\n`,
    );
    const done = await rollback(
      target,
      `echo "upgrade 2026-12-14T12:30:00Z 0.9.0 0.9.11 ${RUN}" >>"$WORK/state/history"`,
      "rollback_possible || echo impossible; upgrade_stopped_note",
    );
    expect(done.output).toContain("impossible\n");
    expect(done.output).not.toContain("roll it back");
    const code = await readFile(path.join(repositoryRoot, "deploy", "ekklesia-install"), "utf8");
    const status = code.slice(code.indexOf("command_status() {"));
    expect(status.slice(0, status.indexOf("\n}\n"))).toContain(
      'rollback_begun || ! rollback_possible || say "Roll back:     $(rollback_next_command)"',
    );
  });

  it("blocks an upgrade while what an in-place restore replaced is still kept aside", async () => {
    const target = await installation();
    const result = await plan(
      target,
      `mkdir -p "$WORK/state/in-place"; printf "result=restored\\nrun=${RUN}\\nreplaced=0a0b0c0d\\n" >"$WORK/state/in-place/record"`,
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `  ✗ What its in-place restore of run ${RUN} replaced is still kept aside, and rolling an upgrade back may restore in place again: once you are satisfied with the restored installation, remove it first (sudo /srv/ekklesia-0.9.0/deploy/ekklesia-install restore --mode in-place --instance main --answers ${target.work}/etc/answers --remove-replaced).`,
    );
  });
});
