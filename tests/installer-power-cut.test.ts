import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
let work: string;

beforeEach(async () => {
  work = await mkdtemp(path.join(tmpdir(), "ekklesia-installer-power-cut-"));
  await Promise.all(
    ["bin", "etc", "state/main/steps"].map((at) => mkdir(path.join(work, at), { recursive: true })),
  );
  await writeFile(path.join(work, "boot"), "this-start\n");
  await writeFile(path.join(work, "layers"), "");
  await writeFile(
    path.join(work, "bin", "ctr"),
    [
      "#!/bin/bash",
      `cd "${work}/containerd" 2>/dev/null || exit 1`,
      '[[ "$1 $2" == "--namespace moby" ]] || exit 1',
      'case "$3 $4" in',
      '"content ls") cat content ;;',
      '"content get") cat "blobs/$5" ;;',
      '"snapshots --snapshotter") [[ "$5" == overlayfs ]] || exit 1',
      '  case "$6" in',
      '  ls) echo "KEY PARENT KIND"; cat snapshots/*/line 2>/dev/null ;;',
      '  info) cat "snapshots/$7/info" ;;',
      // What something else stands on is not removed.
      `  rm) grep -qxF -- "$7" snapshots/*/parent && exit 1; rm -r "snapshots/$7"; printf 'layer %s\\n' "$7" >>"${work}/did" ;;`,
      "  esac ;;",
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
boot_id_file="$WORK/boot"
lock_file="$WORK/.main.lock"
etc_root="$WORK/etc" state_directory="$WORK/state/main" instance=main image_tag=ekklesia-main:release-1
install_id=${INSTALLATION}
checkout="$CHECKOUT"
sed() { if [[ "\${*: -1}" == /proc/stat ]]; then echo ${BOOT}; else command sed "$@"; fi; }
sync() { printf 'sync %s\\n' "$*" >>"$WORK/did"; }
builder_state() { echo absent; }
dns_image_tag() { return 1; }
# Docker has the images that are named in a file. Looking for one is no work.
docker() {
  case "$1 \${2-}" in
  "image inspect")
    if [[ "$3" == --format ]]; then command sed -n "\${!#}p" "$WORK/layers"; else grep -qxF -- "$3" "$WORK/images" 2>/dev/null; fi
    return ;;
  "version "*) return 0 ;;
  "info "*) echo overlayfs; return ;;
  # Every image by its number, whose line in that file has its layers.
  "image ls") awk '{ print NR }' "$WORK/layers"; return ;;
  esac
  printf 'docker %s\\n' "$*" >>"$WORK/did"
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
  writeFile(path.join(work, FILE), [`the-start-before ${BOOT - 600}`, ...missing, ""].join("\n"));
const has = (...images: string[]) =>
  writeFile(path.join(work, "images"), images.map((image) => `${image}\n`).join(""));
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
/** One layer in containerd: when it was made, for which image as Docker wrote it, and on which layer. */
async function layer(
  name: string,
  { made = -60, image, on }: { made?: number; image?: string; on?: string } = {},
): Promise<string> {
  const folder = path.join(work, "containerd", "snapshots", name);
  await mkdir(folder, { recursive: true });
  const kind = name.startsWith("extract-") ? "Active" : "Committed";
  await writeFile(path.join(folder, "line"), `${name}  ${on ?? ""}  ${kind}    \n`);
  await writeFile(path.join(folder, "parent"), `${on ?? "none"}\n`);
  await writeFile(
    path.join(folder, "info"),
    JSON.stringify(
      {
        Kind: kind,
        Name: name,
        Labels: image && {
          "containerd.io/snapshot.ref": name,
          "containerd.io/snapshot/cri.image-ref": image,
        },
        Created: at(made).replace("Z", ".474556262Z"),
        Updated: at(made),
      },
      null,
      4,
    ),
  );
  return name;
}
/** The description of an image that was built or loaded: its labels, and its layers' own digests. */
async function described(digest: string, labels: Record<string, string>, ...diffs: string[]) {
  const folder = path.join(work, "containerd", "blobs");
  await mkdir(folder, { recursive: true });
  await writeFile(
    path.join(folder, digest),
    JSON.stringify({ config: { Labels: labels }, rootfs: { diff_ids: diffs, type: "layers" } }),
  );
  await appendFile(path.join(work, "containerd", "content"), `${digest}\t1.229kB\t39 seconds\t-\n`);
}
const digest = (of: string) => `sha256:${createHash("sha256").update(of).digest("hex")}`;
/** What is said there, or nothing once that file is gone. */
const said = () => readFile(path.join(work, FILE), "utf8").catch(() => undefined);
/** The images that are said to be missing there. */
const missing = async () => ((await said()) ?? "").split("\n").slice(1).filter(Boolean).sort();
const OWN = "ekklesia-main:release-1";
const BEGIN = 'docker_work_begins "$(docker_work_file)"';

describe("Docker's work when the power failed", () => {
  it("is known by the start of the server it began in, until it is done", async () => {
    expect((await run(`${BEGIN}; ${BEGIN}`)).code).toBe(0);
    expect(await said()).toMatch(/^this-start \d+\n/u);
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

  it("names none while Docker can't say what it has", async () => {
    await run(`docker() { return 1; }; ${BEGIN}`);
    expect(await said()).toMatch(/^this-start \d+\n$/u);
  });

  it("is made again: every image it was without", async () => {
    const [another, half, ...others] = await pinned();
    await cutOff(half as string, OWN, "ekklesia-setup:1");
    await has(another as string, half as string, "postgres:18", "somebody/website:latest");
    const { code, out } = await run(`${BEGIN} ekklesia-setup:1`);
    expect(code, out).toBe(0);
    expect(out).toMatch(/^This server went off while Docker was at work.*\n$/u);
    expect((await removed()).sort()).toEqual([half, OWN, "ekklesia-setup:1"].sort());
    // Never by force: what a container uses was on the disk before the container was made.
    expect((await did()).join("\n")).not.toContain("image rm -");
    // Nothing that is Docker's as a whole: its own builder's cache, and all images without a container.
    expect((await did()).join("\n")).not.toContain("prune");
    // This work begins with what is there now.
    expect(await said()).toMatch(/^this-start \d+\n/u);
    expect(await missing()).toEqual([...others, OWN, "ekklesia-setup:1"].sort());
  });

  /** The layers that are taken away, and anything else that containerd is asked to change. */
  const taken = async () => (await did()).filter((line) => /^(?:layer|ctr) /u.test(line));

  it("takes away the layers of its own downloads, and none of one that was cut off beside them", async () => {
    const [half, whole] = (await pinned()) as [string, string];
    await cutOff(half, whole);
    const image = `docker.io/library/half@${half.split("@")[1]}`;
    const lowest = await layer(digest("half 1"), { image });
    const upper = await layer(digest("half 2"), { image, on: lowest });
    const cut = await layer(`extract-24992511-5o1e ${digest("half 3")}`, { image, on: upper });
    // Somebody's, in the same seconds: by its name, and one with a digest of its own.
    const theirs = await layer(digest("theirs"), { image: "docker.io/library/node:22-alpine" });
    await layer(`extract-94664126-HCCr ${digest("theirs 2")}`, {
      image: "docker.io/library/node:22-alpine",
      on: theirs,
    });
    await layer(digest("other"), { image: `docker.io/library/half@${digest("another half")}` });
    // One that nobody can say the image of.
    await layer(digest("unknown"));
    // Its own, but whole: from before that work, begun since this start, of an image that Docker has, and
    // under a container.
    await layer(digest("before"), { image, made: -660 });
    await layer(digest("since"), { image, made: 60 });
    await layer(digest("there"), { image });
    await writeFile(path.join(work, "layers"), `${digest("there")} \n`);
    await layer("0a1b2c-init", { on: await layer(digest("used"), { image }) });
    const { code, out } = await run(BEGIN);
    expect(code, out).toBe(0);
    // The highest first. No download is ended, whoever began it, and nothing else is asked of containerd.
    const order = await taken();
    expect(order.toSorted()).toEqual([cut, upper, lowest].map((name) => `layer ${name}`).sort());
    expect(order.at(-1)).toBe(`layer ${lowest}`);
  });

  it("takes away the layers of what it built, which name no image", async () => {
    await cutOff(OWN);
    const chain = (...diffs: string[]) =>
      diffs.reduce((below, diff) => (below === "" ? diff : digest(`${below} ${diff}`)), "");
    const [base, own, page, site] = ["base", "own", "page", "site"].map(digest) as [
      string,
      string,
      string,
      string,
    ];
    await described(digest("a"), { "org.ekklesia.install.id": INSTALLATION }, base, own);
    await described(digest("b"), { "org.ekklesia.build": "setup" }, base, page);
    await described(digest("c"), { "org.ekklesia.install.id": "f".repeat(32) }, site);
    await described(digest("d"), {}, site, own);
    await layer(base);
    await layer(chain(base, own), { on: base });
    await layer(chain(base, page), { on: base });
    await layer(chain(site), {});
    await layer(chain(site, own), { on: site });
    const { code, out } = await run(BEGIN);
    expect(code, out).toBe(0);
    const order = await taken();
    expect(order.toSorted()).toEqual(
      [base, chain(base, own), chain(base, page)].map((name) => `layer ${name}`).sort(),
    );
    expect(order.at(-1)).toBe(`layer ${base}`);
  });

  it("takes no layer away while Docker can't say which its images have", async () => {
    const [half] = (await pinned()) as [string];
    await cutOff(half);
    await layer(digest("half"), { image: `docker.io/library/half@${half.split("@")[1]}` });
    await rm(path.join(work, "layers"));
    expect((await run(BEGIN)).code).toBe(0);
    expect(await removed()).toEqual([half]);
    expect(await taken()).toEqual([]);
  });

  it("is still known after another run had the lock, which the server starts by itself", async () => {
    await cutOff(OWN);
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
        `docker() { printf 'docker %s\\n' "$*" >>"$WORK/did"; [[ "$1 \${2-}" != "volume inspect" ]] || echo ${created}; }`,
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
    expect(await said()).toMatch(/^this-start \d+\n/u);
  });

  it.each([
    ["with nothing there yet", ""],
    ["with everything of its own", "id"],
  ])("is over once the instance is discarded, %s", async (_what, id) => {
    await writeFile(path.join(work, FILE), `this-start ${BOOT + 60}\n`);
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
