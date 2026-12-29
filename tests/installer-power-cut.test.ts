import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * What the installer does about Docker after this server's power failed while Docker was at work. The
 * installer's functions are sourced; Docker and containerd are faked, and answer as Docker 29 and
 * containerd 2.2 did when both were killed in the middle of a download and the newest layers' folders
 * were taken away: "failed to stat parent", however often it was tried again.
 */
const checkout = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const BUILDKIT = /^readonly BUILDKIT_IMAGE="(.*)"$/mu;
/** When this server started, and a minute before and after that. */
const BOOT = 1_800_000_000;
const at = (seconds: number) =>
  new Date((BOOT + seconds) * 1000).toISOString().replace(/\.\d+Z$/u, "Z");
const INSTALLATION = "0123456789abcdef0123456789abcdef";
/** Docker's own name for itself, and its containerd's. */
const DOCKER = "66a86763-703e-4aba-85a9-3bd0c37ea301";
const CONTAINERD = "6b13ba0e-3fd9-48a6-a075-4bad8f7fa04f";
/** A part of an image, as containerd names it, and as Docker says it. */
const PART = "c789cfcee1a8";
let work: string;

beforeEach(async () => {
  work = await mkdtemp(path.join(tmpdir(), "ekklesia-installer-power-cut-"));
  await Promise.all(
    ["bin", "etc", "state/main/steps"].map((at) => mkdir(path.join(work, at), { recursive: true })),
  );
  await writeFile(path.join(work, "boot"), "this-start\n");
  await writeFile(path.join(work, "containerd.name"), CONTAINERD);
  await writeFile(
    path.join(work, "bin", "ctr"),
    [
      "#!/bin/bash",
      `[[ "$1 $2" == "--address ${work}/containerd.sock" ]] || exit 1`,
      `[[ "$3" != version ]] || { printf 'Server:\\n  UUID: %s\\n' "$(cat "${work}/containerd.name")"; exit; }`,
      `cd "${work}/containerd" 2>/dev/null || exit 1`,
      '[[ "$3 $4" == "--namespace moby" ]] || exit 1',
      "shift 2",
      'case "$3 $4" in',
      '"leases ls") echo "ID CREATED AT LABELS"; cat leases ;;',
      '"content ls") [[ "$5" == --quiet ]] || exit 1; cat parts 2>/dev/null; echo >>listed ;;',
      // containerd removes every layer that no hold, no image and no other layer needs, and no other.
      '"leases delete") [[ "$5" == --sync ]] || exit 1',
      `  printf 'ctr %s\\n' "\${*:3}" >>"${work}/did"`,
      '  for hold in "${@:6}"; do grep -v "^$hold " leases >left; mv left leases; done',
      '  while read -r hold rest; do cat "holds/$hold" 2>/dev/null; done <leases >needed',
      '  while more="$(while read -r name; do cat "layers/$name" 2>/dev/null; done <needed | grep -vxF -f needed)"; do echo "$more" >>needed; done',
      '  for name in $(ls layers); do grep -qxF "$name" needed || rm "layers/$name"; done ;;',
      `*) printf 'ctr %s\\n' "$*" >>"${work}/did"; exit 1 ;;`,
      "esac",
      "",
    ].join("\n"),
  );
  await chmod(path.join(work, "bin", "ctr"), 0o755);
});
afterEach(() => rm(work, { force: true, recursive: true }));

const FAKES = `
export PATH="$WORK/bin:$PATH"
boot_id_file="$WORK/boot" docker_downloads="$WORK/download"
lock_file="$WORK/.main.lock"
etc_root="$WORK/etc" state_directory="$WORK/state/main" instance=main image_tag=ekklesia-main:release-1
install_id=${INSTALLATION}
checkout="$CHECKOUT"
sed() { if [[ "\${*: -1}" == /proc/stat ]]; then echo ${BOOT}; else command sed "$@"; fi; }
sync() { printf 'sync %s\\n' "$*" >>"$WORK/did"; }
builder_state() { echo absent; }
dns_image_tag() { return 1; }
# Docker has the images that are named in a file, each with when it came. Looking for one is no work, and neither is
# saying who it is. A download has its holds, and those that others begin in this moment, before Docker says
# anything of it. Once the installer has looked at them, a part of it is there. It ends once the installer has said
# something to the disk again, or the server's power fails there.
docker() {
  local found
  case "$1 \${2-}" in
  "info "*) echo "${DOCKER} $WORK/docker $WORK/containerd.sock moby"; return ;;
  "volume create") [[ -f "$WORK/elsewhere" ]] || mkdir -p "$WORK/docker/volumes/$3"; return ;;
  "volume rm") [[ "$3" != ekklesia-here-* ]] || { rmdir "$WORK/docker/volumes/$3" 2>/dev/null; return; } ;;
  "image inspect")
    found="$(NAME="\${!#}" awk '$1 == ENVIRON["NAME"] { print; found = 1 } END { exit !found }' "$WORK/images" 2>/dev/null)" ||
      { echo "Error response from daemon: No such image: \${!#}" >&2; return 1; }
    [[ "$*" != *"{{.Metadata.LastTagTime.Unix}}"* ]] || echo "\${found#* }"
    return ;;
  "version "*) return 0 ;;
  esac
  printf 'docker %s\\n' "$*" >>"$WORK/did"
  [[ "$1 $2" != "image rm" ]] || { grep -vF -- "$3 " "$WORK/images" >"$WORK/left"; mv "$WORK/left" "$WORK/images"; }
  [[ "$1" == pull ]] || return 0
  [[ ! -f "$WORK/offline" ]] || return 1
  rm -f "$WORK/containerd/listed"
  [[ ! -f "$WORK/containerd/begins" ]] || cat "$WORK/containerd/begins" >>"$WORK/containerd/leases"
  echo "18: Pulling from library/something"
  if [[ -f "$WORK/containerd/leases" ]]; then
    until [[ -f "$WORK/containerd/listed" || -f "$WORK/silent" ]]; do command sleep 0.02; done
    if [[ -f "$WORK/nothing-comes" ]]; then
      [[ ! -f "$WORK/power-fails" ]] || kill -KILL $$
      echo "unauthorized" >&2
      return 1
    fi
    echo "${PART}: Pulling fs layer"
    echo "sha256:${PART}0000" >>"$WORK/containerd/parts"
    echo "${PART}: Download complete"
    until (($(grep -c "^sync -- $WORK/download" "$WORK/did") >= 2)); do command sleep 0.02; done
  fi
  cat "$WORK"/download.* >"$WORK/seen" 2>/dev/null
  [[ ! -f "$WORK/power-fails" ]] || { kill -KILL $$; exit; }
  echo "$2 $(date +%s)" >>"$WORK/images"
  echo "Status: Downloaded newer image"
}
`;

async function run(script: string): Promise<{ code: number; out: string }> {
  const installer = await readFile(path.join(checkout, "deploy", "ekklesia-install"), "utf8");
  const functions = path.join(work, "installer.sh");
  await writeFile(functions, installer.replace(/\nmain "\$@"\s*$/u, "\n"));
  return new Promise((resolve) => {
    execFile(
      "bash",
      [
        "-c",
        `source "${functions}"\nWORK=${JSON.stringify(work)} CHECKOUT=${JSON.stringify(checkout)}\n${FAKES}\n${script}`,
      ],
      { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } },
      (error, out, err) =>
        resolve({ code: error === null ? 0 : Number(error.code ?? 1), out: out + err }),
    );
  });
}

const did = async () =>
  (await readFile(path.join(work, "did"), "utf8").catch(() => "")).split("\n").filter(Boolean);
const removed = async () =>
  (await did()).flatMap((line) => /^docker image rm (.*)$/u.exec(line)?.[1] ?? []);
const FILE = ".main.docker-work";
/** An earlier start of the server had this work under way, and was without these images when it began. */
const cutOff = (...missing: string[]) =>
  writeFile(
    path.join(work, FILE),
    [`the-start-before ${BOOT - 600} ${DOCKER}`, ...missing, ""].join("\n"),
  );
/** Docker's images, as they came at that second, or a minute before the power failed. */
const has = (...images: (string | [string, number])[]) =>
  writeFile(
    path.join(work, "images"),
    images
      .map((image) => (typeof image === "string" ? [image, -120] : image) as [string, number])
      .map(([image, made]) => `${image} ${BOOT + made}\n`)
      .join(""),
  );
/** Every image that the installation is made of. */
async function pinned(): Promise<string[]> {
  const compose = await Promise.all(
    ["compose.yaml", "compose.backup.yaml", "compose.proxy.yaml", "compose.tunnel.yaml"].map(
      (file) => readFile(path.join(checkout, "deploy", file), "utf8"),
    ),
  );
  const installer = await readFile(path.join(checkout, "deploy", "ekklesia-install"), "utf8");
  const images = Array.from(
    compose.join("\n").matchAll(/^\s*image: ([^$\s]\S*@sha256:[0-9a-f]{64})$/gmu),
    ([, image]) => image as string,
  );
  return [...new Set([...images, BUILDKIT.exec(installer)?.[1] as string])].sort();
}
type Hold = { made?: number; ends?: boolean; layers?: string[] };
/** What containerd has under Docker: the layers, who holds which, and who will once a download begins. */
async function containerd({
  layers = {},
  holds,
  begins = {},
}: {
  /** Each layer, and the one it stands on. */
  layers?: Record<string, string>;
  /** Each hold: when it began, whether it ends by itself, and the layers it holds. */
  holds: Record<string, Hold>;
  begins?: Record<string, Hold>;
}): Promise<void> {
  const folder = path.join(work, "containerd");
  await Promise.all(
    ["holds", "layers"].map((name) => mkdir(path.join(folder, name), { recursive: true })),
  );
  const lines = (of: Record<string, Hold>) =>
    Object.entries(of)
      .map(
        ([name, { made = -60, ends = true }]) =>
          `${name} ${at(made)} ${ends ? `containerd.io/gc.expire=${at(made + 28_800)},moby/prune.images=true` : "-"}\n`,
      )
      .join("");
  await writeFile(path.join(folder, "leases"), lines(holds));
  await writeFile(path.join(folder, "begins"), lines(begins));
  for (const [name, { layers: held = [] }] of Object.entries({ ...holds, ...begins }))
    await writeFile(path.join(folder, "holds", name), held.map((layer) => `${layer}\n`).join(""));
  for (const [name, on] of Object.entries(layers))
    await writeFile(path.join(folder, "layers", name), on === "" ? "" : `${on}\n`);
}
/** The layers that containerd still has. */
const layersLeft = async () => (await readdir(path.join(work, "containerd", "layers"))).sort();
/** What is said there, or nothing once that file is gone. */
const said = () => readFile(path.join(work, FILE), "utf8").catch(() => undefined);
/** The images that are said to be missing there. */
const missing = async () => ((await said()) ?? "").split("\n").slice(1).filter(Boolean).sort();
const OWN = "ekklesia-main:release-1";
const BEGIN = 'docker_work_begins "$(docker_work_file)"';
/** What is said first there: the start of the server, when it began, and in which Docker. */
const BEGUN = new RegExp(`^this-start \\d+ ${DOCKER}\\n`, "u");
/** \`docker\`, but for what is done with it here. */
const but = (what: string) =>
  `eval "real_$(declare -f docker)"; docker() { ${what}; real_docker "$@"; }`;

describe("Docker's work when the power failed", () => {
  it("is known by the start of the server it began in, until it is done", async () => {
    expect((await run(`${BEGIN}; ${BEGIN}`)).code).toBe(0);
    expect(await said()).toMatch(BEGUN);
    expect(await removed()).toEqual([]);
    await run('docker_work_done "$(docker_work_file)"');
    expect(await said()).toBeUndefined();
    // Everything is on the disk before it counts as done.
    expect((await did()).at(-1)).toBe("sync ");
    // The server started again since, with nothing under way.
    await writeFile(path.join(work, "boot"), "another-start\n");
    await run(BEGIN);
    expect(await removed()).toEqual([]);
  });

  it("names the images it may make, and none that were there when it began", async () => {
    const [another, ...ours] = await pinned();
    expect(ours.length).toBeGreaterThan(5);
    // Nobody knows who had that one downloaded: another project may have, for a container of later.
    await has(another as string);
    await run(`${BEGIN} ekklesia-setup:1`);
    expect(await missing()).toEqual([...ours, OWN, "ekklesia-setup:1"].sort());
    // It was killed, in the same start of the server, once it had one more. What comes next adds its own.
    await has(another as string, ours[0] as string);
    await run(`${BEGIN} ekklesia-main:release-1-upgrade`);
    expect(new Set(await missing())).toEqual(
      new Set([...ours, OWN, "ekklesia-setup:1", "ekklesia-main:release-1-upgrade"]),
    );
  });

  it.each([
    ["Docker doesn't answer", "docker() { return 1; }"],
    ["it is another server's", 'touch "$WORK/elsewhere"'],
  ])("is left as it was said while %s", async (_what, how) => {
    await run(`${how}; ${BEGIN}`);
    expect(await said()).toBeUndefined();
    await cutOff(OWN);
    await has(OWN);
    const before = await said();
    await run(`${how}; ${BEGIN}; docker_work_done "$(docker_work_file)"`);
    expect(await removed()).toEqual([]);
    expect(await said()).toBe(before);
    // Its volume there didn't stay.
    expect((await did()).join("\n")).not.toContain("volume");
    // This server's own answers again.
    await rm(path.join(work, "elsewhere"), { force: true });
    await run(BEGIN);
    expect(await removed()).toEqual([OWN]);
  });

  it("is made again in no other Docker of this server", async () => {
    await cutOff(OWN);
    await has(OWN);
    const { code, out } = await run(
      `${but('[[ "$1" != info ]] || { echo "another $WORK/docker $WORK/containerd.sock moby"; return; }')}; ${BEGIN}`,
    );
    expect(code, out).toBe(0);
    expect(out).toBe("");
    expect(await removed()).toEqual([]);
    expect(await said()).toMatch(/^this-start \d+ another\n/u);
  });

  it("is made again: every image it was without", async () => {
    const [another, half, ...others] = await pinned();
    await cutOff(half as string, OWN, "ekklesia-setup:1");
    const theirs = ["postgres:18", "somebody/website:latest"];
    await has(another as string, half as string, OWN, "ekklesia-setup:1", ...theirs);
    const { code, out } = await run(`${BEGIN} ekklesia-setup:1`);
    expect(code, out).toBe(0);
    expect(out).toMatch(/^This server went off while Docker was at work.*\n$/u);
    expect((await removed()).sort()).toEqual([half, OWN, "ekklesia-setup:1"].sort());
    // Never by force: what a container uses was on the disk before the container was made.
    expect((await did()).join("\n")).not.toContain("image rm -");
    // Nothing that is everybody's: Docker's own builder's cache, and all images without a container.
    expect((await did()).join("\n")).not.toContain("prune");
    // This work begins with what is there now.
    expect(await said()).toMatch(BEGUN);
    expect(await missing()).toEqual([half, ...others, OWN, "ekklesia-setup:1"].sort());
  });

  it("leaves an image that came since the server's start", async () => {
    const [half, since] = (await pinned()) as [string, string];
    await cutOff(half, since);
    // Somebody else had the very same one downloaded: whole, and for a container that is still to come.
    await has([half, -60], [since, 60]);
    await run(BEGIN);
    expect(await removed()).toEqual([half]);
  });

  it.each([
    ["it says nothing", 'echo ""'],
    // As Docker writes a time out, which `date` can't read.
    ["it says something else", 'echo "2027-01-15 07:59:00.4178082 +0000 UTC"'],
    // What Docker has for a time that it never set, and what others take for that.
    ["the year 1", "echo -62135596800"],
    ["1970", "echo 0"],
    ["it doesn't answer this time", "return 1"],
  ])("leaves an image that Docker can't say the time of: %s", async (_what, answer) => {
    const [half, unknown] = (await pinned()) as [string, string];
    await cutOff(unknown, half);
    await has(half, unknown);
    const { code, out } = await run(
      `${but(`[[ "$*" != *LastTagTime*"${unknown}" ]] || { ${answer}; return; }`)}; ${BEGIN}`,
    );
    expect(code, out).toBe(0);
    expect(await removed()).toEqual([half]);
  });

  it("is still known after another run had the lock, which the server starts by itself", async () => {
    await cutOff(OWN);
    await has(OWN);
    const { code, out } = await run(
      `( take_lock; note_lock_holder "$MODULES_RUN" )\ntake_lock\n${BEGIN}`,
    );
    expect(code, out).toBe(0);
    expect(out).toContain("This server went off while Docker was at work");
    expect(await removed()).toEqual([OWN]);
  });

  it("keeps the installation's own image once that is recorded as done", async () => {
    const [half] = await pinned();
    await cutOff(half as string, OWN);
    await has(half as string, OWN);
    await writeFile(path.join(work, "state", "main", "steps", "image"), "inputs=abc\n");
    await run(BEGIN);
    expect(await removed()).toEqual([half]);
  });

  it.each([
    ["its own", "ours", BOOT - 9000, true],
    ["a cache it was only beginning with", "orphaned-cache", BOOT - 500, true],
    ["a cache from before", "orphaned-cache", BOOT - 700, false],
    ["another's", "foreign", BOOT - 500, false],
    ["another installation's", "another-root", BOOT - 500, false],
  ])("starts with a new builder, but leaves what it didn't make: %s", async (_what, state, made, goes) => {
    await cutOff();
    const created = new Date(made * 1000).toISOString();
    const { code, out } = await run(
      [
        `builder_state() { echo ${state}; }`,
        but(`[[ "$1 \${2-}" != "volume inspect" ]] || echo ${created}`),
        BEGIN,
        // Another run may build again.
        "builder_name=ekklesia-install; try_builder_lock && echo free",
      ].join("\n"),
    );
    expect(code, out).toBe(0);
    expect(out).toContain("free\n");
    const volume = "docker volume rm buildx_buildkit_ekklesia-install0_state";
    const container = "docker rm --force buildx_buildkit_ekklesia-install0";
    expect((await did()).includes(volume)).toBe(goes);
    expect((await did()).includes(container)).toBe(state === "ours");
  });

  it("leaves a builder alone that another installation is building with", async () => {
    await cutOff();
    await run(
      `builder_state() { echo ours; }; exec 8>>"$WORK/etc/.builder.ekklesia-install.lock"; flock 8; ${BEGIN}`,
    );
    expect((await did()).join("\n")).not.toContain("buildx_buildkit");
  });

  it("goes on where Docker keeps its images another way, or answers nothing", async () => {
    await cutOff();
    await rm(path.join(work, "bin", "ctr"));
    expect((await run(`type() { return 1; }; docker() { return 1; }; ${BEGIN}`)).code).toBe(0);
  });
});

describe("a run that Docker was at work for", () => {
  const install = (end: string) =>
    run(
      [
        "require_root() { :; }; resolve_install_answers() { :; }; installation_id() { :; }; set_installation_id() { :; }",
        'for name in restored fenced upgrading rotating; do eval "refuse_${name}_instance() { :; }"; done',
        `install_finish() { :; }; install_run() { ${end}; }`,
        "command_install",
      ].join("\n"),
    );

  it.each([
    ["refused to go on", "die 'the plan was not applied.'"],
    ["met with an error", "set -e; false"],
  ])("leaves nothing said when it %s", async (_what, end) => {
    expect((await install(end)).code).toBe(1);
    expect(await said()).toBeUndefined();
    // Everything is on the disk first, as when it is done.
    expect((await did()).at(-1)).toBe("sync ");
    // So nothing is made again after a restart of the server that was not a power cut.
    await writeFile(path.join(work, "boot"), "another-start\n");
    await run(BEGIN);
    expect(await removed()).toEqual([]);
  });

  it.each(["KILL", "TERM"])("leaves it said when it is ended (%s)", async (signal) => {
    await install(`kill -${signal} $$; sleep 1`);
    expect(await said()).toMatch(BEGUN);
  });

  it.each([
    ["with nothing there yet", ""],
    ["with everything of its own", "id"],
  ])("is over once the instance is discarded, %s", async (_what, id) => {
    await writeFile(path.join(work, FILE), `this-start ${BOOT + 60} ${DOCKER}\n`);
    const { code, out } = await run(
      [
        `state_root="$WORK/state"; etc_directory="$WORK/etc/main"; confirm_name=main; project=test`,
        `require_root() { :; }; installation_id() { echo "${id}"; }; set_installation_id() { install_id="$1"; }`,
        "for name in add_ingress_overlay add_backup_overlay refuse_foreign_directories refuse_foreign_resources managed_discard_check discard_backup_unit refuse_discard_with_backups volume_exists database_was_created write_cleanup_record recorded_network close_remote discard_remove_resources list_project_resources remove_maintenance_units remove_module_units remove_backup_service routing_endpoint_directory upgrade_image_tag previous_image_tag; do",
        '  eval "${name}() { :; }"',
        "done",
        "volume_exists() { return 1; }; database_was_created() { return 1; }; owned_directory() { return 0; }",
        id === "" ? 'rmdir "$state_directory/steps" "$state_directory"' : "",
        "command_discard",
      ].join("\n"),
    );
    expect(code, out).toBe(0);
    expect(await said()).toBeUndefined();
  });
});

describe("a download", () => {
  const LET_GO = "ctr leases delete --sync ours";
  const CANT_TELL = "it can't be told whose it is";
  const asked = async () => (await did()).filter((line) => line.startsWith("ctr "));
  /** What is said of downloads now, by the start of the server they began in. */
  const downloads = async () =>
    (await readdir(work)).flatMap((name) => /^download\.(.*)\.\w+$/u.exec(name)?.[1] ?? []);
  const layers = { shared: "", low: "shared", middle: "low", high: "middle", running: "" };
  /** Whatever else Docker is at: a container, which never ends, and somebody else's downloads. */
  const others: Record<string, Hold> = {
    api: { ends: false, layers: ["running"] },
    another: { layers: ["shared"], made: -30 },
  };
  const ours = { layers: ["high"], made: -40 };
  let image = "";
  beforeEach(async () => {
    image = (await pinned())[0] as string;
  });
  /** It was under way when the power failed, and the server has started again since. */
  async function cut(more: { begins?: Record<string, Hold>; before?: string } = {}) {
    await containerd({ layers, holds: others, begins: more.begins ?? { ours } });
    await writeFile(path.join(work, "power-fails"), "");
    if (more.before) await writeFile(path.join(work, "silent"), "");
    await run(`${more.before ?? ""}\ndocker_on_disk "${image}"`);
    await Promise.all(
      ["power-fails", "silent"].map((name) => rm(path.join(work, name), { force: true })),
    );
    expect(await downloads()).toEqual(["this-start"]);
    await writeFile(path.join(work, "boot"), "another-start\n");
    await rm(path.join(work, "did"));
  }

  it("says which of Docker's holds is its own, until all of it is on the disk", async () => {
    await containerd({ layers, holds: others, begins: { ours } });
    const { code, out } = await run(`docker_on_disk "${image}"`);
    expect(code, out).toBe(0);
    expect(await readFile(path.join(work, "seen"), "utf8")).toBe(
      `${image} ${DOCKER} ${CONTAINERD}\nours\n`,
    );
    expect((await did()).map((line) => line.replace(/\/.*$/u, "said"))).toEqual([
      "sync -- said",
      `docker pull ${image}`.replace(/\/.*$/u, "said"),
      "sync -- said",
      "sync ",
    ]);
    expect(await downloads()).toEqual([]);
    // It is there now.
    await rm(path.join(work, "did"));
    await run(`docker_on_disk "${image}"`);
    expect(await did()).toEqual([]);
  });

  it("is not on the disk when it failed, and nothing is said of it", async () => {
    await writeFile(path.join(work, "offline"), "");
    expect((await run(`docker_on_disk "${image}"`)).code).toBe(1);
    expect(await downloads()).toEqual([]);
  });

  it("that was cut off is let go of, and nobody else's is", async () => {
    // Somebody else's was cut off too, in the same minute: only a layer of it is there, which ours has as well,
    // and Docker has no image, no container and no content that would say so.
    await cut();
    const { code, out } = await run(BEGIN);
    expect(code, out).toBe(0);
    expect(out).toBe("");
    expect(await asked()).toEqual([LET_GO]);
    expect(await layersLeft()).toEqual(["running", "shared"]);
    expect(await downloads()).toEqual([]);
  });

  it("begins anew by itself, whatever it is for", async () => {
    await cut();
    await containerd({ layers, holds: { ...others, ours }, begins: { anew: {} } });
    const { code, out } = await run(`docker_on_disk "${image}"`);
    expect(code, out).toBe(0);
    expect((await did()).filter((line) => !line.startsWith("sync"))).toEqual([
      LET_GO,
      `docker pull ${image}`,
    ]);
  });

  it("leaves the same layer to somebody who takes it by now", async () => {
    await cut();
    await containerd({
      layers,
      holds: { ...others, ours, theirs: { layers: ["middle"], made: 5 } },
    });
    const { code, out } = await run(BEGIN);
    expect(code, out).toBe(0);
    expect(await asked()).toEqual([LET_GO]);
    // What it stands on too: containerd alone knows who has it.
    expect(await layersLeft()).toEqual(["low", "middle", "running", "shared"]);
  });

  it.each<[string, Parameters<typeof cut>[0]]>([
    ["somebody else's began with it", { begins: { ours, theirs: { layers: ["low"], made: -40 } } }],
    [
      "Docker didn't say what it held before",
      { before: 'ctr() { [[ "$*" != *"leases ls" || -f "$WORK/did" ]] && command ctr "$@"; }' },
    ],
    [
      "Docker doesn't say what it holds",
      { before: 'ctr() { [[ "$*" != *"leases ls" ]] && command ctr "$@"; }' },
    ],
    [
      "what it had finished may have been there before its hold was looked for",
      {
        before: `ctr() { [[ "$*" != *"content ls"* ]] || echo "sha256:${PART}0000"; command ctr "$@"; }`,
      },
    ],
  ])("is left alone when it can't be told whose it is: %s", async (_what, how) => {
    await cut(how);
    const { code, out } = await run(BEGIN);
    expect(code, out).toBe(0);
    expect(out).toContain(CANT_TELL);
    expect(await asked()).toEqual([]);
    expect(await layersLeft()).toEqual(Object.keys(layers).sort());
    // It says so once.
    expect((await run(BEGIN)).out).toBe("");
  });

  it.each([
    ["the power fails", true],
    ["it fails", false],
  ])("proves nothing by a new hold alone, which may be another's by then: %s", async (_what, power) => {
    // It has failed and let go before anybody could look, and somebody else's has just begun.
    await writeFile(path.join(work, "nothing-comes"), "");
    const theirs = { layers: ["high"], made: -40 };
    if (power) await cut({ begins: { theirs } });
    else {
      await containerd({ layers, holds: others, begins: { theirs } });
      expect((await run(`docker_on_disk "${image}"`)).code).toBe(1);
      expect(await downloads()).toEqual([]);
      await writeFile(path.join(work, "boot"), "another-start\n");
    }
    expect(await run(BEGIN)).toEqual({ code: 0, out: "" });
    expect(await asked()).toEqual([]);
    expect(await layersLeft()).toEqual(Object.keys(layers).sort());
    expect(await downloads()).toEqual([]);
  });

  it("is let go of only in the Docker and the containerd that it was in", async () => {
    await cut();
    const other = (id: string) =>
      but(
        `[[ "$1" != info ]] || { echo "${id} $WORK/docker $WORK/containerd.sock moby"; return; }`,
      );
    for (const how of [
      // DOCKER_HOST or DOCKER_CONTEXT names another server's, which may even have the same names.
      'touch "$WORK/elsewhere"',
      `rm "$WORK/elsewhere"; ${other("another")}`,
      `echo ${CONTAINERD.replace("6", "7")} >"$WORK/containerd.name"`,
      "type() { return 1; }",
    ]) {
      const { code, out } = await run(`${how}; docker_lets_go; ${BEGIN}`);
      expect(code, out).toBe(0);
      expect(await asked(), how).toEqual([]);
      expect(await removed()).toEqual([]);
      expect(await layersLeft()).toEqual(Object.keys(layers).sort());
      expect(await downloads(), how).toEqual(["this-start"]);
    }
    await writeFile(path.join(work, "containerd.name"), CONTAINERD);
    await run("docker_lets_go");
    expect(await asked()).toEqual([LET_GO]);
    expect(await downloads()).toEqual([]);
  });

  it("is not said where it is another server's", async () => {
    await writeFile(path.join(work, "elsewhere"), "");
    const { code, out } = await run(`docker_on_disk "${image}"`);
    expect(code, out).toBe(0);
    expect(await did()).toEqual([`docker pull ${image}`, "sync "]);
  });

  it("that had ended is made again only when it may be half saved", async () => {
    for (const [made, goes] of [
      [-30, [image]],
      [30, []],
    ] as const) {
      await cut();
      await has([image, made]);
      const { code, out } = await run(BEGIN);
      expect(code, out).toBe(0);
      // It had let go by itself.
      expect(await asked()).toEqual([]);
      expect(await removed()).toEqual(goes);
      expect(await downloads()).toEqual([]);
      await Promise.all(["boot", "did"].map((file) => rm(path.join(work, file))));
      await writeFile(path.join(work, "boot"), "this-start\n");
      await has();
    }
  });

  it("is looked at again later when Docker doesn't answer", async () => {
    await cut();
    const { code, out } = await run(
      `docker() { echo "Cannot connect to the Docker daemon" >&2; return 1; }; docker_lets_go`,
    );
    expect(code, out).toBe(0);
    expect(await asked()).toEqual([]);
    expect(await downloads()).toEqual(["this-start"]);
    await run("docker_lets_go");
    expect(await asked()).toEqual([LET_GO]);
  });

  it.each([
    ["nothing at all", ""],
    ["half a name", "postgres:18@sha"],
    ["half of who has it", `IMAGE ${DOCKER} ${CONTAINERD.slice(0, 8)}`],
    ["no hold yet", `IMAGE ${DOCKER} ${CONTAINERD}\n`],
    ["half a hold", `IMAGE ${DOCKER} ${CONTAINERD}\nou`],
  ])("lets nothing go by a word that was cut off too: %s", async (_what, words) => {
    await containerd({ layers, holds: { ...others, ours } });
    await writeFile(
      path.join(work, "download.the-start-before.abcdefgh"),
      words.replace("IMAGE", image),
    );
    const { code, out } = await run(BEGIN);
    expect(code, out).toBe(0);
    expect(await asked()).toEqual([]);
    expect(await downloads()).toEqual([]);
  });

  it("goes on where Docker keeps its images another way, and where nothing can be said", async () => {
    await rm(path.join(work, "bin", "ctr"));
    const { code, out } = await run(`type() { return 1; }; docker_on_disk "${image}"`);
    expect(code, out).toBe(0);
    expect(await readFile(path.join(work, "seen"), "utf8")).toBe(`${image} ${DOCKER} -\n`);
    await has();
    const silent = await run(
      `docker_downloads="$WORK/not/there"; docker() { [[ "$1" == pull ]] && echo Pulling; }; docker_on_disk "${image}"`,
    );
    expect(silent).toEqual({ code: 0, out: "" });
  });

  it("comes before everything that would begin one unsaid", async () => {
    const installer = await readFile(path.join(checkout, "deploy", "ekklesia-install"), "utf8");
    const functions = installer
      .split(/^(?=\w+\(\) \{$)/mu)
      .filter((of) => /--pull missing/u.test(of));
    expect(functions.length).toBeGreaterThan(5);
    for (const of of functions)
      expect(of).toMatch(/^ *docker_on_disk "\$image" \|\| true$[\s\S]*--pull missing/mu);
  });
});

describe("what a container is made from", () => {
  const PINNED = `postgres:18@sha256:${"a".repeat(64)}`;
  const DOWNLOADS = `docker_on_disk() { printf 'download %s\\n' "$1" >>"$WORK/did"; }`;
  const compose = `compose() { printf 'compose %s\\n' "$*" >>"$WORK/did"; printf '%s\\n' ${OWN} ${PINNED} ${PINNED}; }`;

  it("is on the disk first, while there may be something to download", async () => {
    await run(
      `${compose}; ${DOWNLOADS}; docker_at_work=1; images_on_disk compose --no-deps --force-recreate api audit`,
    );
    expect(await did()).toEqual(["compose config --images api audit", `download ${PINNED}`]);
  });

  it("holds up no start once the installation is there", async () => {
    await run(`${compose}; ${DOWNLOADS}; images_on_disk compose api`);
    expect(await did()).toEqual([]);
  });

  it("leaves it to the start to say what could not be downloaded", async () => {
    const failing = `${compose}; docker_on_disk() { return 1; }; docker_at_work=1; images_on_disk compose api`;
    expect((await run(failing)).code).toBe(0);
    expect(
      (await run("compose() { return 18; }; docker_at_work=1; images_on_disk compose api")).code,
    ).toBe(0);
  });

  it.each([
    "deploy/Dockerfile",
    "deploy/setup-connector.Dockerfile",
    "deploy/caddy-dns/Dockerfile",
  ])("shares no layer that was only half loaded with the next build: %s", async (file) => {
    const last = (await readFile(path.join(checkout, file), "utf8")).split(/^FROM /mu).at(-1) ?? "";
    // The first layer of its own is what that build made. The base it stands on is downloaded before.
    expect(/^(?:ADD|COPY|RUN|WORKDIR) .*$/mu.exec(last)?.[0]).toMatch(/^COPY --from=(?!.*@)/u);
    await run(`${DOWNLOADS}; docker_base_on_disk "$CHECKOUT/${file}"`);
    expect((await did()).join("\n")).toMatch(/^download [\w./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/u);
  });
});

it("records a step once the disk has what it did", async () => {
  const { code, out } = await run(
    [
      'inputs_thing() { echo 1; }; verify_thing() { echo verified >>"$WORK/did"; }; act_thing() { echo done >>"$WORK/did"; }',
      'mark_step() { echo recorded >>"$WORK/did"; }; write_record() { :; }; upgrading=0 step_number=0 fault_at=""',
      'run_step thing "a step"',
    ].join("\n"),
  );
  expect(code, out).toBe(0);
  expect(await did()).toEqual(["done", "verified", "sync ", "recorded"]);
});
