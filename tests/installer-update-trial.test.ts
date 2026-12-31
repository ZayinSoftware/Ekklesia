import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  INSTALLATION,
  Installation,
  removeScratch,
  repositoryRoot,
} from "./backup-test-support.js";

/**
 * An update on trial (ADR 0152 §1, §4 to §8): the installer's own functions with Docker, Compose, the
 * backup and an install run's steps stubbed. Which release is tried and which goes the attended way; what
 * runs before the decision and what waits for it; that a service says for itself when it stops and starts,
 * also one this installer has never heard of; that nobody is answered before a change has its end; and
 * which way every step of the journal ends. The same in a real installation, cut off at each point:
 * scripts/test-installer.sh and scripts/test-upgrade-host.sh.
 */

afterAll(removeScratch);

const FROM = "1".repeat(40);
const TO = "2".repeat(40);
const DIGEST = "a".repeat(64);
const RUN = "20261230T020000Z-0a1b2c3d";
const UPDATE_START = "org.ekklesia.update-start";
const UPDATE_STOP = "org.ekklesia.update-stop";

/**
 * Docker's containers are files, `$WORK/containers/<id>`, of `key=value` lines: service, state, started,
 * restarts, health, networks, and the two labels a service says its part in an update with. What changes one
 * is recorded in $WORK/calls, with whether the door is open.
 */
const SETUP = [
  'mkdir -p "$state_directory/logs" "$WORK/containers" "$(module_told_directory)" "$(module_asked_directory)"',
  'install() { local a=(); while (($#)); do case "$1" in -o | -g) shift 2 ;; *) a+=("$1"); shift ;; esac; done; command install "${a[@]}"; }',
  'door() { [[ -e "$(module_door_file)" ]] && echo closed || echo open; }',
  'call() { printf "%s\\n" "$*" >>"$WORK/calls"; }',
  'of() { sed -n "s/^$2=//p" "$WORK/containers/$1" 2>/dev/null; }',
  'put() { sed -i "s/^$2=.*/$2=$3/" "$WORK/containers/$1"; }',
  'container() { printf "service=%s\\nstate=%s\\nstarted=%s\\nrestarts=0\\nhealth=%s\\nnetworks=%s\\nstart=%s\\nstop=%s\\n" "$2" "${3:-running}" "${4:-then}" "${5-healthy}" "${6:-data}" "${7-}" "${8-}" >"$WORK/containers/$1"; }',
  "docker() {",
  '  local verb="$1" id file filter all="" format="" only=() words=()',
  "  shift",
  '  case "$verb" in',
  "  ps)",
  '    while (($#)); do case "$1" in',
  '      --all) all=1 ;; --filter) only+=("$2"); shift ;; --format) format="$2"; shift ;; esac; shift; done',
  '    for file in "$WORK"/containers/*; do',
  '      [[ -f "$file" ]] || continue; id="${file##*/}"',
  '      [[ -n "$all" || "$(of "$id" state)" == running ]] || continue',
  '      for filter in "${only[@]}"; do case "$filter" in',
  '        id=*) [[ "$id" == "${filter#id=}" ]] || continue 2 ;;',
  '        label=com.docker.compose.service=*) [[ "$(of "$id" service)" == "${filter##*=}" ]] || continue 2 ;;',
  `        label=${UPDATE_START}=*) [[ "$(of "$id" start)" == "\${filter##*=}" ]] || continue 2 ;;`,
  `        label=${UPDATE_STOP}) [[ -n "$(of "$id" stop)" ]] || continue 2 ;;`,
  "      esac; done",
  '      case "$format" in',
  `      *${UPDATE_STOP}*) echo "$(of "$id" stop) $(of "$id" service) $id" ;;`,
  '      *service*) of "$id" service ;;',
  '      *) echo "$id" ;;',
  "      esac",
  "    done ;;",
  "  inspect)",
  '    format="$2" id="$3"; [[ -f "$WORK/containers/$id" ]] || return 1',
  '    case "$format" in',
  '    *Networks*) of "$id" networks ;;',
  '    *Health*) echo "$(of "$id" state) $(of "$id" health)" ;;',
  '    *RestartCount*) of "$id" restarts ;;',
  '    *Id*StartedAt*) echo "$id $(of "$id" started)" ;;',
  '    *StartedAt*) of "$id" started ;;',
  '    *) of "$id" state ;;',
  "    esac ;;",
  // Each is this installation's, unless $WORK/foreign-<id> has other labels: its id, project and instance.
  "  container)",
  '    id="${*: -1}"; [[ -f "$WORK/containers/$id" ]] || return 1',
  '    cat "$WORK/foreign-$id" 2>/dev/null || echo "$install_id|$project|$instance" ;;',
  "  network)",
  '    case "$1" in',
  '    inspect) [[ "$4" == egress ]] && echo false || echo true ;;',
  '    disconnect) call "CUT $(of "$3" service) from $2 ($(of "$3" state))"; put "$3" networks "$(of "$3" networks | sed "s/ *$2//")" ;;',
  '    connect) call "WAY-OUT $3 to $4 door=$(door)"; put "${*: -1}" networks "$(of "${*: -1}" networks) ${*: -2:1}" ;;',
  "    esac ;;",
  '  start) call "START $(of "$1" service) door=$(door)"; put "$1" state running ;;',
  '  restart) call "RESTART $1" ;;',
  '  stop) call "STOP $(of "$3" service) $2" ;;',
  '  rm) shift; for id in "$@"; do call "REMOVE $id"; [[ -f "$WORK/keeps-$id" ]] || rm -f "$WORK/containers/$id"; done ;;',
  "  esac",
  "}",
  "compose() {",
  '  case "$*" in',
  '  config) cat "$WORK/compose.yaml" ;;',
  '  "up --no-start"*) call "MAKE ${*:4}"; local s; for s in "${@:4}"; do [[ -f "$WORK/containers/$s-new" ]] || container "$s-new" "$s" created now healthy "data egress" trial; done ;;',
  '  *"kept-session.js take") [[ ! -f "$WORK/take-fails" ]] || return 1; cat "$WORK/session" 2>/dev/null || true ;;',
  '  *"kept-session.js verify") cat >"$WORK/shown"; return "$(cat "$WORK/kept-status" 2>/dev/null || echo 0)" ;;',
  '  *) call "COMPOSE $*" ;;',
  "  esac",
  "}",
  'module_waiting() { cat "$WORK/waiting"; }',
  'module_api_up() { if [[ -e "$(module_door_file)" ]]; then module_started_attempt="$(module_waiting)"; else healthy api; fi; }',
  "healthy() { return 0; }",
  "images_on_disk() { :; }",
  "without_lock() { :; }",
  'doctor_agrees() { call "DOCTOR but for: $1, ${compose_args[*]: -2:1}"; [[ ! -f "$WORK/doctor-fails" ]]; }',
  // The copy itself: tests/installer-update-copy.test.ts.
  'update_copy_drop() { call "DROP door=$(door)"; rm -rf "$(update_copy_directory)"; }',
  'update_copy_put_back() { call "PUT-BACK door=$(door)"; upgrade_journal_set step restored; }',
  'claims_expected() { return 0; }; refuse_claimed_elsewhere() { call "CLAIMS door=$(door)"; }',
  'remove_run_files() { :; }; ensure_release_work() { release_work="$WORK/work"; mkdir -p "$release_work"; }',
  // The steps of an install run, and what comes before them.
  ...[
    "preflight",
    "resolve_composition",
    "resolve_first_use",
    "resolve_network_answers",
    "resolve_backup_answers",
    "add_backup_overlay",
    "resolve_modules",
    "refuse_foreign_directories",
    "refuse_foreign_resources",
    "take_hostnames_lock",
    "upgrade_composition_check",
    "update_composition",
    "write_record",
  ].map((name) => `${name}() { :; }`),
  'upgrade_switch() { call "SWITCH to the new"; }; rollback_switch_back() { call "SWITCH back"; }',
  'install_step() { call "STEP $1 door=$(door)"; [[ ! -f "$WORK/step-fails" || "$(cat "$WORK/step-fails")" != "$1" ]] || die "$1 failed."; }',
  "rollback_answers() { :; }; image_id() { echo same; }; previous_image_tag() { echo previous; }",
  `installer_revision() { cat "$WORK/revision" 2>/dev/null || echo ${FROM}; }`,
  "require_data_volumes() { :; }",
].join("\n");

const JOURNAL = [
  "way=trial",
  "from=0.2.15",
  "to=0.2.16",
  `from-revision=${FROM}`,
  `to-revision=${TO}`,
  `to-manifest-sha256=${DIGEST}`,
  "started=2026-12-30T02:00:00Z",
];
const COPY = [
  `run=${RUN}`,
  "copy=0a1b2c3d",
  "began=2026-12-30T02:01:00Z",
  `copy-database=${DIGEST}`,
  `copy-settings=sha256:${DIGEST}`,
  "copy-cluster=7724950627601735725 1 0/29E4800",
];

async function installation(step: string, more: readonly string[] = COPY): Promise<Installation> {
  const made = await Installation.create();
  const at = (file: string) => path.join(made.work, file);
  await writeFile(at("state/upgrade"), `${[...JOURNAL, `step=${step}`, ...more].join("\n")}\n`);
  await writeFile(at("etc/composition"), "version=0.2.15\n");
  await mkdir(at("state/upgrade-copy"), { recursive: true });
  await writeFile(at("waiting"), "running api-new now");
  return made;
}

const CLOSE = "module_close_door";
const run = (made: Installation, script: string) => made.run(`${SETUP}\n${script}`);
const calls = (made: Installation) => made.lines("calls");
const journal = async (made: Installation) =>
  Object.fromEntries(
    (await made.lines("state/upgrade")).map((line) => {
      const [key = "", ...value] = line.split("=");
      return [key, value.join("=")];
    }),
  );
const list = async (name: string) => {
  const { output } = await (await Installation.create()).run(`printf '%s\\n' "\${${name}[@]}"`);
  return output.trim().split("\n");
};

describe("what runs before the decision (ADR 0152 §5)", () => {
  it("has a side for every step of an install run", async () => {
    const trial = await list("UPDATE_TRIAL_STEPS");
    const later = await list("UPDATE_LATER_STEPS");
    // A new step is put on one side here on purpose: does the copy take back whatever it does, and does it
    // stay inside this installation? Then it may be tried. If not, it waits until the update stays.
    expect([...trial, ...later].sort()).toEqual((await list("STEPS")).sort());
    expect(trial.at(-1)).toBe("doctor");
    for (const step of ["ingress", "tunnel", "backup-schedule", "publish"]) {
      expect(later).toContain(step);
    }
  });

  it("says in the Compose file which services start with it, for each one of the platform's own", async () => {
    const compose = await readFile(path.join(repositoryRoot, "deploy", "compose.yaml"), "utf8");
    const made = await Installation.create();
    await writeFile(path.join(made.work, "compose.yaml"), compose);
    const { output } = await run(made, "update_trial_services");
    expect(output.trim().split("\n").sort()).toEqual([
      "api",
      "audit",
      "object-storage",
      "postgres",
    ]);
  });
});

describe("which way an update goes (ADR 0152 §4 and §14)", () => {
  const IMAGES = (postgres: string, storage: string) =>
    `services:\n  postgres:\n    image: ${postgres}\n  object-storage:\n    image: ${storage}\n`;
  const OLD = IMAGES("postgres:18.4@sha256:aa", "store:4@sha256:bb");

  it.each([
    ["the release says that it was tried from here", "", OLD, "trial"],
    ["it states nothing", "update=missing", OLD, "attended: it doesn't say what an update"],
    [
      "it wasn't tried from this version",
      "update-from=0.2.14",
      OLD,
      "attended: it wasn't tried as",
    ],
    [
      "it says what a trial can't take back",
      "update-attended=it changes the backup's format",
      OLD,
      "attended: it changes the backup's format",
    ],
    [
      "it brings another PostgreSQL and says nothing of it",
      "",
      IMAGES("postgres:18.5@sha256:cc", "store:4@sha256:bb"),
      "attended: it brings another postgres",
    ],
    [
      "it brings another PostgreSQL, whose data the one before opens",
      "update-opens=postgres",
      IMAGES("postgres:18.5@sha256:cc", "store:4@sha256:bb"),
      "trial",
    ],
    [
      "it brings a new major version of PostgreSQL, whatever it says",
      "update-opens=postgres",
      IMAGES("postgres:19.0@sha256:cc", "store:4@sha256:bb"),
      "attended: it brings a new major version of PostgreSQL",
    ],
  ])("when %s", async (_, says, compose, way) => {
    const made = await Installation.create();
    const at = (file: string) => path.join(made.work, file);
    for (const [tree, content] of [
      ["here", OLD],
      ["there", compose],
    ] as const) {
      await mkdir(at(`${tree}/deploy`), { recursive: true });
      await writeFile(at(`${tree}/deploy/compose.yaml`), content);
    }
    await writeFile(at("etc/answers"), "INSTANCE=main\n");
    const facts = says.startsWith("update=")
      ? says
      : ["update=stated", says.startsWith("update-from=") ? "" : "update-from=0.2.15", says]
          .filter((line) => line !== "")
          .join("\\n");
    const { code, output } = await made.run(
      `checkout="$WORK/here" installed_version=0.2.15 release_version=0.2.16 release_update=$'${facts.replaceAll("'", "\\'")}'
update_choose_way "$WORK/there"; echo "$update_way\${update_way_words:+: $update_way_words}"`,
    );
    expect(code, output).toBe(0);
    expect(output.trim().startsWith(way), output).toBe(true);
    if (way === "trial") expect(output.trim()).toBe("trial");
  });
});

describe("a service says for itself when it stops and starts (ADR 0152 §6)", () => {
  it("stops one it has never heard of, in its order and with its time, and starts them again when undone", async () => {
    const made = await installation("restore-point", []);
    const { code, output } = await run(
      made,
      `container c1 copier running then healthy data trial "20 90"; container c2 pump running then healthy data "" "3 5"
container c3 api; update_stop_others`,
    );
    expect(code, output).toBe(0);
    expect(await calls(made)).toEqual(["STOP pump 5", "REMOVE c2", "STOP copier 90", "REMOVE c1"]);
    expect((await journal(made)).stopped).toBe("pump copier");
    // The installed release's own install run starts them; its services step isn't done before they are ready.
    const again = await run(
      made,
      `update_stopped_runs && echo ready || echo not-ready
container c4 copier; container c5 pump; update_stopped_runs && echo ready`,
    );
    expect(again.output.trim().split("\n")).toEqual(["not-ready", "ready"]);
  });

  it.each([
    ["soon", "doesn't say in"],
    ["1", "doesn't say in"],
    ["1 60", "could not be stopped"],
  ])("stops nothing further when a service says %j and stays", async (label, words) => {
    const made = await installation("restore-point", []);
    await writeFile(path.join(made.work, "keeps-c1"), "");
    const { code, output } = await run(
      made,
      `container c1 copier running then healthy data trial "${label}"; update_stop_others`,
    );
    expect(code).toBe(1);
    expect(output).toContain(words);
  });

  it("stops nothing at all when one of them isn't this installation's", async () => {
    const made = await installation("restore-point", []);
    await writeFile(path.join(made.work, "foreign-c1"), "another-id|ekklesia-main|main\n");
    const { code, output } = await run(
      made,
      `container c1 copier running then healthy data trial "20 90"; container c2 pump running then healthy data "" "3 5"; update_stop_others`,
    );
    expect(code).toBe(1);
    expect(output).toContain("container c1 of project ekklesia-main doesn't say that it is");
    expect(await calls(made).catch(() => [])).toEqual([]);
  });

  const TRIED = `cat >"$WORK/compose.yaml" <<'FILE'
name: ekklesia-main
services:
  api:
    labels:
      ${UPDATE_START}: trial
    networks:
      data: null
  later:
    environment:
      ${UPDATE_START}: trial
    labels:
      ${UPDATE_STOP}: 1 10
  tried:
    labels:
      ${UPDATE_START}: trial
networks:
  data: null
FILE`;

  it("starts what says so and nothing else, without a way out of this host until the update stays", async () => {
    const made = await installation("trial");
    const { code, output } = await run(
      made,
      `${TRIED}\n${CLOSE}\nupgrading=1 update_trying=1\nupdate_start_services`,
    );
    expect(code, output).toBe(0);
    expect(await calls(made)).toEqual([
      "MAKE api tried",
      "CUT api from egress (created)",
      "CUT tried from egress (created)",
      "START api door=closed",
      "START tried door=closed",
    ]);
    // Written down, so whoever goes on gives back exactly that, and only once.
    expect((await journal(made)).cut).toBe("api/egress tried/egress");
    const decided = await run(made, "update_ways_out; update_ways_out");
    expect(decided.code, decided.output).toBe(0);
    expect((await calls(made)).slice(5)).toEqual([
      "WAY-OUT api to egress door=closed",
      "WAY-OUT tried to egress door=closed",
    ]);
  });

  it.each([
    [
      "ends again and again",
      'without_lock() { put tried-new restarts "$(($(of tried-new restarts) + 1))"; }',
    ],
    ["is never healthy", ""],
  ])("ends the trial when one %s", async (_, stub) => {
    const made = await installation("trial");
    const file = path.join(made.work, "installer.sh");
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace(
        "readonly UPDATE_START_SECONDS=300",
        "readonly UPDATE_START_SECONDS=5",
      ),
    );
    const { code, output } = await run(
      made,
      `${TRIED}\n${CLOSE}\n${stub}\ncontainer tried-new tried created now starting "data egress" trial\nupdate_start_services`,
    );
    expect(code).toBe(1);
    expect(output).toContain("service tried did not become ready");
    expect((await journal(made)).reason).toBe("NOT_STARTED");
  });
});

describe("somebody who was signed in still is (ADR 0152 §5, step 6)", () => {
  const COOKIE = "__Secure-better-auth.session_token=Vr4x.c2lnbmF0dXJl%3D";
  const DOCTOR =
    "release_version=0.2.16; answers[PROXY]=existing; update_services_ready() { :; }; update_doctor";

  it("keeps the cookie for root alone beside the copy, and shows it to the new release, never to anybody", async () => {
    const made = await installation("copying");
    await writeFile(path.join(made.work, "session"), `${COOKIE}\n`);
    const taken = await run(made, 'update_session_take "$(update_copy_directory)/session"');
    expect(taken.code, taken.output).toBe(0);
    expect(await made.read("state/upgrade-copy/session")).toBe(COOKIE);
    expect(await made.mode("state/upgrade-copy/session")).toBe("600");
    const tried = await run(made, DOCTOR);
    expect(tried.code, tried.output).toBe(0);
    expect(await made.read("shown")).toBe(COOKIE);
    for (const said of [taken.output, tried.output, ...(await calls(made))]) {
      expect(said).not.toContain("Vr4x");
    }
    expect(await made.read("state/upgrade")).not.toContain("Vr4x");
  });

  it("asks nothing when nobody was", async () => {
    const made = await installation("copying");
    await run(made, 'update_session_take "$(update_copy_directory)/session"');
    expect(await made.read("state/upgrade-copy/session")).toBe("");
    const { code, output } = await run(made, DOCTOR);
    expect(code, output).toBe(0);
    expect(await made.exists("shown")).toBe(false);
  });

  it.each([
    ["3", "everybody would have to sign in again"],
    ["1", "could not be checked"],
  ])("ends the trial when the new release answers %s", async (status, words) => {
    const made = await installation("trial");
    await writeFile(path.join(made.work, "state/upgrade-copy/session"), COOKIE);
    await writeFile(path.join(made.work, "kept-status"), status);
    const { code, output } = await run(made, DOCTOR);
    expect(code).toBe(1);
    expect(output).toContain(words);
    expect(output).not.toContain("Vr4x");
    expect((await journal(made)).reason).toBe("NOT_WELL");
  });

  it("copies nothing when the installed release can't say", async () => {
    const made = await installation("copying");
    await writeFile(path.join(made.work, "take-fails"), "");
    const { code, output } = await run(
      made,
      'update_session_take "$(update_copy_directory)/session"',
    );
    expect(code).toBe(1);
    expect(output).toContain("nothing was copied");
    expect((await journal(made)).reason).toBe("FAILED");
  });

  it("is asked by the new release's Doctor, without a way out of this host", async () => {
    const made = await installation("trial", [...COPY, "failed=storage.encryption"]);
    const { code, output } = await run(made, DOCTOR);
    expect(code, output).toBe(0);
    expect(await calls(made)).toEqual(["DOCTOR but for: storage.encryption audit.worker, --file"]);
    expect(await made.read("work/trial.yaml")).toContain("egress: !reset null");
    await writeFile(path.join(made.work, "doctor-fails"), "");
    expect((await run(made, DOCTOR)).code).toBe(1);
    expect((await journal(made)).reason).toBe("NOT_WELL");
  });
});

/** The installed release's installer, trying the new one's: the real child, with its lock and its limit. */
describe("the installed release's installer tries the new one's (ADR 0152 §1)", () => {
  const TRY = [
    "kept_release_intact() { [[ ! -f $WORK/changed ]]; }",
    'exec {lock_fd}>"$WORK/lock"; lock_file="$WORK/lock"; flock -n "$lock_fd"',
    'update_try; echo "tried=$update_tried"',
  ].join("\n");

  async function trying(child: string): Promise<Installation> {
    const made = await installation("trial");
    const file = path.join(made.work, "installer.sh");
    const installer = (await readFile(file, "utf8"))
      .replace("readonly UPDATE_TRIAL_SECONDS=3600", "readonly UPDATE_TRIAL_SECONDS=2")
      .replace("readonly UPDATE_KILL_SECONDS=30", "readonly UPDATE_KILL_SECONDS=1")
      .replace("readonly UPDATE_END_SECONDS=120", "readonly UPDATE_END_SECONDS=2");
    await writeFile(file, installer);
    const kept = path.join(made.work, "state/releases/0.2.16/deploy");
    await mkdir(kept, { recursive: true });
    await writeFile(path.join(kept, "ekklesia-install"), `#!/usr/bin/env bash\n${child}\n`);
    return made;
  }

  it("gives it its own lock and the process that waits, and nothing to read", async () => {
    const made = await trying(
      'echo "$*"; cat; readlink "/proc/self/fd/$5"; kill -0 "$7" && echo waited-for',
    );
    const { code, output } = await run(made, TRY);
    expect(code, output).toBe(0);
    expect(output).toMatch(/^upgrade --instance main --holding \d+ --trial \d+/mu);
    expect(output).toContain(`${made.work}/lock\nwaited-for\ntried=0`);
    expect((await journal(made)).reason).toBeUndefined();
  });

  it("knows no other end as well than its own word", async () => {
    for (const child of ["exit 1", "kill -9 $$"]) {
      const made = await trying(child);
      const { code, output } = await run(made, TRY);
      expect(code, output).toBe(0);
      expect(output, child).toMatch(/tried=[1-9]/u);
      // Why is the child's to say; that it took too long isn't true.
      expect((await journal(made)).reason).toBeUndefined();
    }
  });

  it("ends one that takes too long, and says so", async () => {
    const made = await trying("trap '' TERM; while :; do sleep 0.1; done");
    const { code, output } = await run(made, TRY);
    expect(code, output).toBe(0);
    expect(output).toMatch(/wasn't ready within[\s\S]*tried=[1-9]/u);
    expect((await journal(made)).reason).toBe("TIME");
  });

  it("takes nothing for well while something of the trial still runs, and begins no second one beside it", async () => {
    const made = await trying("(exec sleep 6) >/dev/null 2>&1 & exit 0");
    const first = await run(made, TRY);
    expect(first.output).toContain("something the trial began still runs");
    expect(first.output).toContain("tried=1");
    // Its instance's lock is still held, too: whoever comes next waits for that first.
    const second = await run(made, TRY.replaceAll("$WORK/lock", "$WORK/lock2"));
    expect(second.output).toContain("an earlier trial still runs");
    expect(second.output).toContain("tried=1");
  });

  it("tries nothing but the release that was verified", async () => {
    const made = await trying("exit 0");
    await writeFile(path.join(made.work, "changed"), "");
    const { output } = await run(made, TRY);
    expect(output).toContain("so it was not tried");
    expect(output).toContain("tried=1");
  });
});

describe("the new release's installer only tries (ADR 0152 §5)", () => {
  const TRIAL = `current=x; update_trying=1 update_parent=$$ source_revision=${TO}
upgrade_resume_answers() { :; }; resolve_install_answers() { :; }; update_trial_run`;

  it("runs the steps that can be taken back, behind the door, and says which API it saw", async () => {
    const made = await installation("trial");
    await writeFile(path.join(made.work, "revision"), TO);
    const { code, output } = await run(
      made,
      `${CLOSE}\nmodule_started_attempt="running api-new now"\n${TRIAL}`,
    );
    expect(code, output).toBe(0);
    expect(await calls(made)).toEqual([
      "SWITCH to the new",
      ...(await list("UPDATE_TRIAL_STEPS")).map((step) => `STEP ${step} door=closed`),
    ]);
    const { checked, step, decided } = await journal(made);
    expect({ checked, step, decided }).toEqual({ checked: "running api-new now", step: "trial" });
  });

  it("starts the services as this release's own backup overlay says, and makes none where there is none", async () => {
    const STEP = `install_step() { call "$1 $(sed -n 's/^    command: .*api.*/api/p;s/^as before$/before/p' "$(backup_overlay_file)" 2>/dev/null)"; }`;
    const steps = await list("UPDATE_TRIAL_STEPS");
    const first = steps.indexOf("data-services");
    expect(first).toBeLessThan(steps.indexOf("services"));
    for (const backups of [true, false]) {
      const made = await installation("trial");
      await writeFile(path.join(made.work, "revision"), TO);
      const before = backups
        ? 'mkdir -p "$etc_directory/env"; : >"$etc_directory/env/ekklesia.env"; ensure_backup_storage_identity; ensure_backup_identities; echo "as before" >"$(backup_overlay_file)"'
        : ":";
      const { code, output } = await run(
        made,
        `${CLOSE}\n${before}\n${STEP}\nmodule_started_attempt=x\n${TRIAL}\nif cmp -s "$(backup_overlay_file)" <(backup_overlay_content); then echo CURRENT; fi`,
      );
      expect(output.includes("CURRENT"), output).toBe(backups);
      expect(code, output).toBe(0);
      expect((await calls(made)).slice(1)).toEqual(
        steps.map((step, at) => `${step} ${backups ? (at < first ? "before" : "api") : ""}`),
      );
    }
  });

  it.each([
    ["the door is open", "module_open_door", TO],
    ["it is another commit", CLOSE, "3".repeat(40)],
    ["nothing is on trial", `${CLOSE}; upgrade_journal_set step decided`, TO],
  ])("tries nothing when %s", async (_, before, revision) => {
    const made = await installation("trial");
    await writeFile(path.join(made.work, "revision"), revision);
    const { code, output } = await run(made, `${before}\n${TRIAL}`);
    expect(code).toBe(1);
    expect(output).toContain("nothing was changed");
    expect(await calls(made)).toEqual([]);
  });

  it("ends when the installer that began it is gone", async () => {
    const made = await installation("trial");
    const { code, output } = await run(
      made,
      "sleep 0 & gone=$!; wait $gone; update_parent=$gone; update_still_wanted",
    );
    expect(code).toBe(1);
    expect(output).toContain("so it ends too");
  });

  it("holds the very lock it was given, and never takes one for a trial", async () => {
    const made = await installation("trial");
    const script = (holding: string, before = "") =>
      [
        'lock_file="$WORK/lock"; note_lock_holder() { :; }; take_lock() { echo taken; }',
        'exec {given}>"$WORK/lock" {other}>"$WORK/other"; flock -n "$given"',
        before,
        `update_holding=${holding}; update_take_lock && echo "holds \${lock_fd:-nothing given}"`,
      ].join("\n");
    expect((await run(made, script('"$given"'))).output).toMatch(/^holds \d+/u);
    expect((await run(made, script('""'))).output).toMatch(/^taken\nholds nothing given/u);
    expect((await run(made, script('"$other"'))).output).toContain("isn't instance main's lock");
    expect((await run(made, script('""', "update_trying=1"))).output).toContain(
      "only tried by the installed release's installer",
    );
  });
});

describe("the decision (ADR 0152 §5, step 7)", () => {
  const RUNS = `${CLOSE}; container api-new api running now healthy data trial; container p postgres running then healthy data trial`;

  it("is one line of the journal, over what was checked and still runs", async () => {
    const made = await installation("trial", [...COPY, "checked=running api-new now"]);
    const { code, output } = await run(made, `${RUNS}; update_decide`);
    expect(code, output).toBe(0);
    const { step, decided } = await journal(made);
    expect(step).toBe("decided");
    expect(decided).toMatch(/^2\d{3}-/u);
  });

  it.each([
    [
      "another start of the API",
      'echo "running api-new later" >"$WORK/waiting"',
      "had been checked",
    ],
    ["an API that is gone", "module_waiting() { return 1; }", "had been checked"],
    ["a service that has ended", "put p state exited", "postgres was not ready any more"],
    ["a trial that said nothing", "upgrade_journal_set checked ''", "had been checked"],
  ])("isn't made over %s", async (_, change, words) => {
    const made = await installation("trial", [...COPY, "checked=running api-new now"]);
    const { code, output } = await run(made, `${RUNS}; ${change}; update_decide`);
    expect(code).toBe(1);
    expect(output).toContain(words);
    const { step, reason } = await journal(made);
    expect({ step, reason }).toEqual({ step: "trial", reason: "NOT_STARTED" });
  });

  it("is brought forward: the copy goes, the ways out come back, the end is written, then the door opens", async () => {
    const made = await installation("decided", [...COPY, "cut=api/egress"]);
    const { code, output } = await run(
      made,
      `${CLOSE}; container a api
fault_point() { [[ "$1" != update ]] || call "POINT $2 door=$(door) ended=$(recorded_upgrade ended)"; }
upgrade_hand_off() { call "HAND-OFF step=$(recorded_upgrade step)"; exit 0; }
update_go_on`,
    );
    expect(code, output).toBe(0);
    expect(await calls(made)).toEqual([
      "DROP door=closed",
      "POINT copy-gone door=closed ended=",
      "WAY-OUT api to egress door=closed",
      "POINT ways-out door=closed ended=",
      "POINT answering door=open ended=decided",
      "HAND-OFF step=finishing",
    ]);
  });

  it("stays decided when it can't be brought forward yet, and nothing goes back", async () => {
    const made = await installation("decided", [...COPY, "cut=api/egress"]);
    const { code, output } = await run(made, `${CLOSE}; update_go_on`);
    expect(code).toBe(1);
    expect(output).toContain("stays, but it doesn't answer yet");
    const { step, ended } = await journal(made);
    expect({ step, ended }).toEqual({ step: "decided" });
    expect((await calls(made)).filter((line) => /PUT-BACK|door=open/u.test(line))).toEqual([]);
  });
});

describe("undoing (ADR 0152 §8)", () => {
  const UNDO = "claims_old_off=0; update_undo";
  const STEPS = [
    "directories",
    "image",
    "modules",
    "tls",
    "secrets",
    "audit-key",
    "compose",
    "data-services",
    "cluster-isolation",
    "provision",
    "migrations",
    "superuser-password",
  ].map((step) => `STEP ${step} door=closed`);
  /** The installed release's own install run, which opens the door once PostgreSQL runs on what came back. */
  const RETURNS = ["SWITCH back", ...STEPS, "STEP services door=open", "STEP doctor door=open"];

  async function undoing(step: string, more: readonly string[] = COPY): Promise<Installation> {
    const made = await installation(step, more);
    await writeFile(
      path.join(made.work, "state/upgrade-copy/containers"),
      "p then\nstorage then\n",
    );
    return made;
  }
  const RUNNING = `${CLOSE}; container p postgres; container storage object-storage; container api-new api; container tried-new tried; container x migrate exited`;

  it.each([
    ["trial", ["REMOVE api-new", "REMOVE tried-new", "REMOVE x", "PUT-BACK door=closed"]],
    ["undoing", ["REMOVE api-new", "REMOVE tried-new", "REMOVE x", "PUT-BACK door=closed"]],
    ["restored", []],
  ])("from the step %s, ends with the installed release and answers nobody before that", async (step, first) => {
    const made = await undoing(step);
    const { code, output } = await run(made, `${RUNNING}; ${UNDO}`);
    expect(code, output).toBe(0);
    expect(await calls(made)).toEqual([
      ...first,
      "DROP door=closed",
      "CLAIMS door=closed",
      ...RETURNS,
    ]);
    // The journal goes last, and the history says how it ended.
    expect(await made.exists("state/upgrade")).toBe(false);
    expect((await made.lines("state/history")).at(-1)).toMatch(
      new RegExp(`^undone 2\\S+Z 0\\.2\\.15 0\\.2\\.16 ${RUN} INTERRUPTED$`, "u"),
    );
  });

  it("leaves a container alone that isn't this installation's, and puts nothing back beside it", async () => {
    for (const labels of [
      "another-id|ekklesia-main|main",
      "|ekklesia-main|",
      `${INSTALLATION}|ekklesia-main|other`,
    ]) {
      const made = await undoing("trial");
      await writeFile(path.join(made.work, "foreign-tried-new"), `${labels}\n`);
      const { code, output } = await run(made, `${RUNNING}; ${UNDO}`);
      expect(code, labels).toBe(1);
      expect(output).toContain(
        "container tried-new of project ekklesia-main doesn't say that it is",
      );
      expect(await calls(made).catch(() => []), labels).toEqual([]);
      expect(await made.exists("containers/tried-new"), labels).toBe(true);
      expect((await journal(made)).step, labels).toBe("trial");
      // Once it is gone, the same run ends as it should.
      await rm(path.join(made.work, "containers/tried-new"));
      expect((await run(made, UNDO)).code, labels).toBe(0);
    }
  });

  it("puts the waiting page where the new API was before it removes the rest", async () => {
    const made = await undoing("trial");
    const { code, output } = await run(
      made,
      `waiting_page_stand() { call "PAGE"; }; waiting_page_say() { call "SAYS $*"; }; ${RUNNING}; ${UNDO}`,
    );
    expect(code, output).toBe(0);
    const said = await calls(made);
    const removed = said.filter((line) => line.startsWith("REMOVE"));
    expect(removed.length).toBeGreaterThan(1);
    expect(new Set(removed).size).toBe(removed.length);
    expect(said.slice(0, 5)).toEqual([
      "SAYS undoing stopping",
      "REMOVE api-new",
      "PAGE",
      "SAYS undoing putting-back",
      removed[1],
    ]);
    expect(said.indexOf("PUT-BACK door=closed")).toBeGreaterThan(
      said.indexOf(removed.at(-1) ?? ""),
    );
  });

  it("calls no copy good while a container of the project isn't this installation's", async () => {
    const made = await installation("copying");
    const note = 'update_note_containers "$WORK/noted" && echo noted || echo refused';
    const containers = "container p postgres; container q other";
    expect((await run(made, `${containers}; ${note}`)).output.trim()).toBe("noted");
    expect(await made.read("noted")).toBe("p then\nq then\n");
    await writeFile(path.join(made.work, "foreign-q"), "|ekklesia-main|\n");
    expect((await run(made, note)).output.trim()).toBe("refused");
  });

  it("answers at once when nothing of the database was changed yet", async () => {
    for (const step of ["restore-point", "copying"]) {
      const made = await undoing(step, step === "copying" ? ["copy=0a1b2c3d", `run=${RUN}`] : []);
      const { code, output } = await run(
        made,
        `resume_failed=0; resume_interrupted() { call "RESUME door=$(door)"; }; ${RUNNING}; ${UNDO}`,
      );
      expect(code, output).toBe(0);
      const said = await calls(made);
      expect(said.slice(0, said.indexOf("SWITCH back")), step).toEqual([
        step === "copying" ? "DROP door=closed" : "RESUME door=closed",
        "DROP door=closed",
        "CLAIMS door=closed",
      ]);
      expect(said.filter((line) => line.startsWith("STEP") && !line.endsWith("open"))).toEqual([]);
    }
  });

  it("writes that the change went back before the door opens, for a change that began", async () => {
    const made = await undoing("trial");
    const { code, output } = await run(
      made,
      `${RUNNING}; module_open_door() { call "OPENS ended=$(recorded_upgrade ended)"; rm -f "$(module_door_file)"; }; ${UNDO}`,
    );
    expect(code, output).toBe(0);
    const said = await calls(made);
    expect(said[said.indexOf("OPENS ended=went-back") - 1]).toBe(
      "STEP superuser-password door=closed",
    );
  });

  it("starts what ran all along once more only if it has started again since, on what the trial wrote", async () => {
    const made = await undoing("trial");
    const { code, output } = await run(
      made,
      `${RUNNING}; container storage object-storage running later; ${UNDO}`,
    );
    expect(code, output).toBe(0);
    const said = await calls(made);
    expect(said.filter((line) => line.startsWith("RESTART"))).toEqual(["RESTART storage"]);
    expect(said.indexOf("RESTART storage")).toBe(said.indexOf("PUT-BACK door=closed") + 1);
  });

  it.each([
    ["a container of the trial stays", 'touch "$WORK/keeps-api-new"', "could not be removed"],
    [
      "what ran before isn't known",
      'rm "$(update_copy_directory)/containers"',
      "nothing was put back",
    ],
    ["another server is in charge", "refuse_claimed_elsewhere() { die elsewhere; }", "elsewhere"],
    ["a step of the installed release fails", 'echo data-services >"$WORK/step-fails"', "failed."],
  ])("opens no door and keeps its journal when %s", async (_, stub, words) => {
    const made = await undoing("trial");
    const { code, output } = await run(made, `${RUNNING}; ${stub}; ${UNDO}`);
    expect(code).toBe(1);
    expect(output).toContain(words);
    expect(await made.exists("state/upgrade")).toBe(true);
    expect(await made.exists("state/module-requests/told/closed")).toBe(true);
    // Done again once that is right, it ends as ever.
    await rm(path.join(made.work, "step-fails"), { force: true });
    if (!words.includes("nothing was put back") && !words.includes("removed")) {
      const again = await run(made, `${RUNNING}; ${UNDO}`);
      expect(again.code, again.output).toBe(0);
      expect(await made.exists("state/upgrade")).toBe(false);
    }
  });

  it("says why in the words of the journal, the first that was given", async () => {
    const made = await undoing("trial", [...COPY, "reason=NOT_WELL"]);
    const { output } = await run(made, `${RUNNING}; update_because TIME; ${UNDO}`);
    expect(output).toContain("something in it was not right");
    expect((await made.lines("state/history")).at(-1)).toMatch(/ NOT_WELL$/u);
  });
});

describe("an update from its start to its end", () => {
  const SELF = [
    'self_directory="$WORK/installed/deploy"; release_version=0.2.16; update_stand_by() { call "STAND-BY"; }',
    'update_ways_back() { call "WAYS-BACK"; }',
    'update_try() { call "TRY"; update_tried=0; }',
    'update_decide() { call "DECIDE"; upgrade_journal_set step decided; }',
    'update_go_on() { call "GO-ON"; exit 0; }',
    'update_exec() { call "EXEC ${1#"$WORK/"} reason=$(recorded_upgrade reason)"; exit 1; }',
  ].join("\n");

  it.each([
    ["all is well", "", ["WAYS-BACK", "TRY", "DECIDE", "GO-ON"]],
    [
      "a way back can't be made",
      "update_ways_back() { update_because BACKUP; die no; }",
      ["EXEC installed/deploy/ekklesia-install reason=BACKUP"],
    ],
    [
      "the trial fails",
      "update_try() { update_tried=1; }",
      ["WAYS-BACK", "EXEC installed/deploy/ekklesia-install reason=FAILED"],
    ],
    [
      "somebody stops it while it is tried, though it went well",
      "update_try() { update_tried=0 update_stopping=1; }",
      ["WAYS-BACK", "EXEC installed/deploy/ekklesia-install reason=STOPPED"],
    ],
    [
      "the last look finds something",
      "update_decide() { update_unwell NOT_STARTED no; }",
      ["WAYS-BACK", "TRY", "EXEC installed/deploy/ekklesia-install reason=NOT_STARTED"],
    ],
    [
      "somebody stops it just as it is decided",
      'update_decide() { upgrade_journal_set step decided; }; update_try() { update_tried=0; }; trap "" INT; update_decide',
      ["WAYS-BACK", "GO-ON"],
    ],
  ])("when %s", async (_, stub, expected) => {
    const made = await installation("restore-point", []);
    await run(made, `${SELF}\n${stub}\nupdate_run`);
    expect(await calls(made)).toEqual(["STAND-BY", ...expected]);
  });

  /** Whoever finds one that was cut off: `upgrade` at a terminal, or this host by itself. */
  const RESUME = [
    'update_keep() { call "KEEP"; }; upgrade_target_run() { call "TARGET"; }',
    'update_go_on() { call "GO-ON"; exit 0; }; update_undo() { call "UNDO"; }',
    "upgrade_journal_check; update_resume",
  ].join("\n");

  it.each([
    ["restore-point", FROM, ["UNDO"]],
    ["copying", FROM, ["UNDO"]],
    ["trial", FROM, ["UNDO"]],
    ["undoing", FROM, ["UNDO"]],
    ["restored", FROM, ["UNDO"]],
    ["decided", FROM, ["GO-ON"]],
    ["finishing", FROM, ["GO-ON"]],
    ["decided", TO, ["KEEP", "TARGET"]],
    ["finishing", TO, ["KEEP", "TARGET"]],
    // Before the decision, the new release's installer has nothing to say.
    ["trial", TO, []],
    ["copying", TO, []],
    ["decided", "3".repeat(40), []],
  ])("goes on from the step %s as commit %s…", async (step, revision, expected) => {
    const made = await installation(step);
    await writeFile(path.join(made.work, "revision"), revision);
    const { output } = await run(made, RESUME);
    expect(await calls(made), output).toEqual(expected);
    if (expected.length === 0) expect(output).toContain("Nothing was changed");
  });

  it.each([
    ["trial", "copy-database", ""],
    ["trial", "copy-database", "sha256:short"],
    ["undoing", "copy-settings", ""],
    ["trial", "copy-cluster", ""],
    ["copying", "copy", "../../etc"],
    ["decided", "copy", ""],
    ["trial", "to-manifest-sha256", ""],
    ["install", "copy", "0a1b2c3d"],
  ])("does nothing by a journal at %s whose %s is %j", async (step, key, value) => {
    const made = await installation(step);
    const { code, output } = await run(made, `upgrade_journal_set ${key} "${value}"\n${RESUME}`);
    expect(code).toBe(1);
    expect(output).toContain("is damaged");
    expect(await calls(made)).toEqual([]);
  });

  it("goes on by itself with the installed release's installer and its lock, from wherever this runs", async () => {
    const made = await installation("trial");
    const installer = path.join(made.work, "installed.sh");
    await writeFile(installer, 'echo "ran $*"\nrm "$WORK/state/upgrade"\nexit 1\n');
    await chmod(installer, 0o644);
    await writeFile(path.join(made.work, "etc/installed-with"), `installer=${installer}\n`);
    const { code, output } = await run(
      made,
      'exec {lock_fd}>"$WORK/lock"; update_go_on_by_itself; echo "status=$?"',
    );
    expect(code, output).toBe(0);
    // Undone as it should be is as good an end as any.
    expect(output).toMatch(/ran upgrade --instance main --holding \d+[\s\S]*status=0/u);
  });

  it("changes nothing by itself when that installer is gone", async () => {
    const made = await installation("trial");
    await writeFile(
      path.join(made.work, "etc/installed-with"),
      "installer=/nowhere/ekklesia-install\n",
    );
    const { code, output } = await run(made, "update_go_on_by_itself");
    expect(code).toBe(1);
    expect(output).toContain("Nothing was changed");
    expect(await made.exists("state/upgrade")).toBe(true);
  });
});
