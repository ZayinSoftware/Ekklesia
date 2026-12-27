import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
let work: string;

beforeEach(async () => {
  work = await mkdtemp(path.join(tmpdir(), "ekklesia-installer-power-cut-"));
  await Promise.all(
    ["bin", "etc", "state/main/steps"].map((at) => mkdir(path.join(work, at), { recursive: true })),
  );
  await writeFile(path.join(work, "boot"), "this-start\n");
  await writeFile(path.join(work, "leases"), "ID CREATED AT LABELS\n");
  await writeFile(
    path.join(work, "bin", "ctr"),
    [
      "#!/bin/bash",
      `[[ "$1 $2 $3" == "--namespace moby leases" ]] || exit 1`,
      `case "$4" in ls) cat "${work}/leases" ;; rm) printf 'let go of %s\\n' "$6" >>"${work}/did" ;; esac`,
      "",
    ].join("\n"),
  );
  await chmod(path.join(work, "bin", "ctr"), 0o755);
});
afterEach(() => rm(work, { force: true, recursive: true }));

const FAKES = `
export PATH="$WORK/bin:$PATH"
boot_id_file="$WORK/boot"
lock_file="$WORK/.main.lock"
etc_root="$WORK/etc" state_directory="$WORK/state/main" instance=main image_tag=ekklesia-main:release-1
checkout="$CHECKOUT"
sed() { if [[ "\${*: -1}" == /proc/stat ]]; then echo ${BOOT}; else command sed "$@"; fi; }
sync() { printf 'sync %s\\n' "$*" >>"$WORK/did"; }
builder_state() { echo absent; }
dns_image_tag() { return 1; }
docker() { printf 'docker %s\\n' "$*" >>"$WORK/did"; }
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
const says = (content: string) => writeFile(path.join(work, FILE), content);
/** What is said there, or nothing once that file is gone. */
const said = () => readFile(path.join(work, FILE), "utf8").catch(() => undefined);
const BEGIN = 'docker_work_begins "$(docker_work_file)"';

describe("Docker's work when the power failed", () => {
  it("is known by the start of the server it began in, until it is done", async () => {
    expect(await run(`${BEGIN}; cat "$WORK/${FILE}"; ${BEGIN}`)).toEqual({
      code: 0,
      out: expect.stringMatching(/^this-start \d+\n$/u),
    });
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

  it("is made again: every image it may have left half saved, and the hold on what it was downloading", async () => {
    await says(`the-start-before ${BOOT - 600}\n`);
    await writeFile(
      path.join(work, "leases"),
      [
        "ID CREATED AT LABELS",
        `555658268-p_nh ${at(-60)} containerd.io/gc.expire=${at(28_740)},moby/prune.images=true `,
        `846577424-DxpU ${at(60)} containerd.io/gc.expire=${at(28_860)},moby/prune.images=true `,
        `a2b5b62775b575e0404e3565d0a5bc4b ${at(-60)} - `,
        `1l2ilt5os9ygu78hlk7op4uuz ${at(-60)} containerd.io/gc.flat=${at(-60)} `,
        "",
      ].join("\n"),
    );
    const { code, out } = await run(`${BEGIN} ekklesia-setup:1; cat "$WORK/${FILE}"`);
    expect(code, out).toBe(0);
    expect(out).toMatch(/^This server went off while Docker was at work.*\nthis-start \d+\n$/u);
    // One that someone began since then goes on, and what containers and builds use is not touched.
    expect((await did()).filter((line) => line.startsWith("let go"))).toEqual([
      "let go of 555658268-p_nh",
    ]);
    const images = await removed();
    const compose = await Promise.all(
      ["compose.yaml", "compose.backup.yaml", "compose.proxy.yaml", "compose.tunnel.yaml"].map(
        (file) => readFile(path.join(checkout, "deploy", file), "utf8"),
      ),
    );
    const pinned = Array.from(
      compose.join("\n").matchAll(/^\s*image: ([^$\s]\S*@sha256:[0-9a-f]{64})$/gmu),
      ([, image]) => image,
    );
    expect(pinned.length).toBeGreaterThan(5);
    const installer = await readFile(path.join(checkout, "deploy", "ekklesia-install"), "utf8");
    expect(new Set(images)).toEqual(
      new Set([
        "ekklesia-setup:1",
        "ekklesia-main:release-1",
        BUILDKIT.exec(installer)?.[1],
        ...pinned,
      ]),
    );
    // Never by force: what a container uses was on the disk before the container was made.
    expect((await did()).join("\n")).not.toContain("image rm -");
  });

  it("is still known after another run had the lock, which the server starts by itself", async () => {
    await says(`the-start-before ${BOOT - 600}\n`);
    const { code, out } = await run(
      `( take_lock; note_lock_holder "$MODULES_RUN" )\ntake_lock\n${BEGIN}`,
    );
    expect(code, out).toBe(0);
    expect(out).toContain("This server went off while Docker was at work");
    expect((await removed()).length).toBeGreaterThan(5);
  });

  it("keeps the installation's own image once that is recorded as done", async () => {
    await says(`the-start-before ${BOOT - 600}\n`);
    await writeFile(path.join(work, "state", "main", "steps", "image"), "inputs=abc\n");
    await run(BEGIN);
    const images = await removed();
    expect(images).not.toContain("ekklesia-main:release-1");
    expect(images.length).toBeGreaterThan(5);
  });

  it.each([
    ["its own", "ours", BOOT - 9000, true],
    ["a cache it was only beginning with", "orphaned-cache", BOOT - 500, true],
    ["a cache from before", "orphaned-cache", BOOT - 700, false],
    ["another's", "foreign", BOOT - 500, false],
    ["another installation's", "another-root", BOOT - 500, false],
  ])("starts with a new builder, but leaves what it didn't make: %s", async (_what, state, made, goes) => {
    await says(`the-start-before ${BOOT - 600}\n`);
    const created = new Date(made * 1000).toISOString();
    const { code, out } = await run(
      [
        `builder_state() { echo ${state}; }`,
        `docker() { printf 'docker %s\\n' "$*" >>"$WORK/did"; [[ "$1 $2" != "volume inspect" ]] || echo ${created}; }`,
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
    await says(`the-start-before ${BOOT - 600}\n`);
    await run(
      `builder_state() { echo ours; }; exec 8>>"$WORK/etc/.builder.ekklesia-install.lock"; flock 8; ${BEGIN}`,
    );
    expect((await did()).join("\n")).not.toContain("buildx_buildkit");
  });

  it("goes on where Docker keeps its images another way, or answers nothing", async () => {
    await says(`the-start-before ${BOOT - 600}\n`);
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
    expect(await said()).toMatch(/^this-start \d+\n$/u);
  });

  it.each([
    ["with nothing there yet", ""],
    ["with everything of its own", "id"],
  ])("is over once the instance is discarded, %s", async (_what, id) => {
    await says(`this-start ${BOOT + 60}\n`);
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

describe("what a container is made from", () => {
  it("is on the disk first, while there may be something to download", async () => {
    await run(
      'compose() { docker compose "$@"; }; docker_at_work=1; images_on_disk compose --no-deps --force-recreate api audit',
    );
    expect(await did()).toEqual([
      "docker compose pull --quiet --policy missing --include-deps api audit",
      "sync ",
    ]);
  });

  it("holds up no start once the installation is there", async () => {
    await run('compose() { docker compose "$@"; }; images_on_disk compose api');
    expect(await did()).toEqual([]);
  });

  it("leaves it to the start to say what could not be downloaded", async () => {
    const { code } = await run(
      "compose() { return 18; }; docker_at_work=1; images_on_disk compose api",
    );
    expect(code).toBe(0);
    expect(await did()).toEqual([]);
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
