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
 */

afterAll(removeScratch);

const INSTALLED = "1".repeat(40);
const BASE = "b".repeat(40);
const REPOSITORY = "https://github.com/ZayinSoftware/Ekklesia";
/** The target's image, beside the installed one's (ekklesia-main:release-<id>). */
const TAG = `ekklesia-main:release-${INSTALLATION.slice(0, 8)}-upgrade`;

/** The installation: release 0.9.0 recorded, every step done, its saved answers and installer. */
const SETUP = [
  `INSTALLED=${INSTALLED} BASE=${BASE}`,
  'composition() { printf "kind=release\\nrevision=%s\\nversion=%s\\nmanifest-sha256=%s\\nrepository=%s\\ninstalled-as-prerelease=false\\n" "$INSTALLED" "${1:-0.9.0}" "$(printf %064d 0)" "' +
    REPOSITORY +
    '" >"$WORK/etc/composition"; }',
  "composition",
  'mkdir -p "$WORK/state/steps"',
  'for step in "${STEPS[@]}"; do [[ "$step" == publish ]] || echo inputs=x >"$WORK/state/steps/$step"; done',
  'printf "INSTANCE=main\\nETC_ROOT=%s\\nSTATE_ROOT=%s\\nHOSTNAME=ekklesia.example.org\\nRELEASE_CA_FILE=%s\\n" "$WORK" "$WORK/state-root" "$WORK/ca.pem" >"$WORK/etc/answers"',
  'echo "-----BEGIN CERTIFICATE-----" >"$WORK/ca.pem"',
  'echo "installer=/srv/ekklesia-0.9.0/deploy/ekklesia-install" >"$WORK/etc/installed-with"',
  // As resolve_instance leaves them.
  'answers[INSTANCE]=main; answers[ETC_ROOT]="$WORK"; answers[STATE_ROOT]="$WORK/state-root"',
  // The release repository: a commit and tag per version, each stating its version.
  "release() {",
  '  mkdir -p "$WORK/origin"; git -C "$WORK/origin" init -q 2>/dev/null || true',
  '  printf \'{\\n  "name": "ekklesia",\\n  "version": "%s"\\n}\\n\' "${2:-$1}" >"$WORK/origin/package.json"',
  '  git -C "$WORK/origin" add package.json',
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
  '  local name=doctor; case "$*" in *validate-modules.js) name=modules ;; *"-T migrations") name=migrations ;; esac',
  '  cat "$WORK/$name" 2>/dev/null || true; return "$(cat "$WORK/$name-status" 2>/dev/null || echo 0)"',
  "}",
  'printf "Module validation passed (1 module installed).\\n" >"$WORK/modules"',
  'printf "Migration plan (24 applied, 1 pending, 0 approval-blocked):\\n- [applied] core:0023-earlier sha256=aa\\n- [pending] core:0024-next sha256=bb\\nInformational only: this plan is read-only.\\n" >"$WORK/migrations"',
  // Images by tag ($WORK/images/<tag>: their installation, build kind, version and commit labels),
  // and the build, from the clone it is given, of the commit verified.
  "docker() {",
  '  local file="$WORK/images/${!#}"',
  '  case "$1 $2" in',
  '  "image inspect") [[ -f "$file" ]] || return 1; [[ "$*" == *org.ekklesia.build* ]] && cat "$file" || cut -d " " -f 1 "$file" ;;',
  '  "image rm") contacted "image rm $3"; [[ ! -f "$WORK/image-rm-fails" ]] && rm -f "$file" ;;',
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
  script = "command_upgrade",
): Promise<{ code: number | null; output: string }> {
  return target.run([SETUP, SNAPSHOT, before, script].join("\n"), { answers: {} });
}

async function contacted(target: Installation): Promise<string[]> {
  return target.lines("contacted");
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
      'command_upgrade; tag_commit 0.9.11 >"$WORK/target"',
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
      "  ✓ Release 0.9.11's migration plan for the database: 1 migration(s) to apply, once you confirm them during the upgrade:\n      Migration plan (24 applied, 1 pending, 0 approval-blocked):\n      - [pending] core:0024-next sha256=bb\n",
      "  ✓ The backup service runs, and both backup repositories open with this host's keys, as the ones this installation recorded.",
      "Ready to upgrade.",
      `Nothing of the installation was changed; release 0.9.11's image is kept,\nas ${TAG}, for the upgrade.`,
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
      `compose image=${TAG} run --rm --no-deps -T migrate node core/dist/cli/validate-modules.js`,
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
    expect(calls).toContain(
      `compose image=${TAG} run --rm --no-deps -T migrate node core/dist/cli/validate-modules.js`,
    );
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
      "  ✗ Release 0.9.11 refuses an installed module, and would not start with it. An upgrade changes Core only: stay on release 0.9.0 until that module has a version release 0.9.11 accepts. Its check said:\n      Module validation failed: example 0.1.0 needs a platform from 0.8.0 to 0.9.5\n",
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
